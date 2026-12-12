/**
 * Syncs pi theme with system appearance (dark/light mode).
 *
 * macOS:   Reads the global AppleInterfaceStyle preference with `defaults`.
 * Linux:   Reads Omarchy theme state (~/.config/omarchy/current/theme/light.mode),
 *          falling back to gsettings color-scheme if Omarchy isn't present.
 *
 * Automatically discovers the dark/light pair from loaded themes.
 * If the current theme is "flexoki-dark", it switches to "flexoki-light" and vice versa.
 * Works with any <base>-dark / <base>-light naming convention.
 *
 * Auto-discovered from ~/.pi/agent/extensions/
 *
 * Cost model: this extension runs once per pi session, and people run many
 * sessions at once, so the steady-state cost must be ~zero. Appearance is read
 * by watching the preference file and only probing when it actually changes;
 * between changes the only work is one stat() every DETECT_INTERVAL_MS.
 *
 * Do not poll with `osascript` here. Every osascript invocation launches System
 * Events and triggers an Accessibility/TCC evaluation, so N sessions polling on
 * a timer turns into a fork + TCC storm that starves WindowServer (observed:
 * 19 sessions at 2s intervals = ~600 spawns/min and a frozen, black screen).
 */

import { exec } from "node:child_process";
import { watch } from "node:fs";
import { access, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

interface ExecOptions {
  timeout?: number;
}

/**
 * Promise form of `exec`, resolving with stdout. Wrapped in a void-returning
 * arrow so exec's child-process value never lands in promisify's void slot.
 */
const execAsync = promisify(
  (
    command: string,
    options: ExecOptions,
    done: (error: Error | null, stdout: string) => void,
  ): void => {
    exec(command, options, done);
  },
);

/** Whether `path` exists; `access` signals absence by throwing. */
async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

const { platform } = process;
const OMARCHY_THEME_DIR = join(homedir(), ".config", "omarchy", "current", "theme");
const MAC_PREFS_DIR = join(homedir(), "Library", "Preferences");
const MAC_PREFS_FILE = ".GlobalPreferences.plist";

/** How often to re-check the appearance file's mtime. One stat(), no spawn. */
const DETECT_INTERVAL_MS = 15_000;
/** cfprefsd rewrites the plist a few times per change; coalesce those writes. */
const DEBOUNCE_MS = 500;

function findThemePair(themes: { name: string }[]): { dark: string; light: string } | null {
  const names = themes.map((theme) => theme.name);
  const darkTheme = names.find((name) => name.endsWith("-dark"));
  if (darkTheme === undefined) {
    return null;
  }
  const base = darkTheme.slice(0, -5);
  const lightTheme = names.find((name) => name === `${base}-light`);
  if (lightTheme === undefined) {
    return null;
  }
  return { dark: darkTheme, light: lightTheme };
}

/** Reads stderr off a rejected exec() without trusting the error's shape. */
function stderrOf(error: unknown): string {
  if (typeof error !== "object" || error === null) {
    return "";
  }
  if (!("stderr" in error)) {
    return "";
  }
  return typeof error.stderr === "string" ? error.stderr : "";
}

/**
 * Reads the current system appearance.
 * Returns null when it cannot be determined, so callers keep the current theme
 * instead of guessing and flipping the UI to the wrong variant.
 */
async function probeSystemDark(): Promise<boolean | null> {
  if (platform === "darwin") {
    // `defaults` reads the preference plist directly: no System Events, no TCC
    // evaluation, ~1ms. Cheap enough to run on every actual change.
    try {
      const stdout = await execAsync("defaults read -g AppleInterfaceStyle", { timeout: 2000 });
      return stdout.trim() === "Dark";
    } catch (error) {
      // The key is simply absent while the system is in light mode.
      return stderrOf(error).includes("does not exist") ? false : null;
    }
  }

  // Linux: prefer Omarchy, fallback to gsettings
  if (await pathExists(join(OMARCHY_THEME_DIR, "light.mode"))) {
    return false;
  }
  if (await pathExists(join(OMARCHY_THEME_DIR, "ghostty.conf"))) {
    return true;
  }
  try {
    const stdout = await execAsync("gsettings get org.gnome.desktop.interface color-scheme", {});
    return stdout.trim() !== "'prefer-light'";
  } catch {
    return null;
  }
}

/** Cheap fingerprint of the appearance state; -1 when it cannot be read. */
async function appearanceStamp(): Promise<number> {
  const path =
    platform === "darwin"
      ? join(MAC_PREFS_DIR, MAC_PREFS_FILE)
      : join(OMARCHY_THEME_DIR, "light.mode");
  try {
    const stats = await stat(path);
    return stats.mtimeMs;
  } catch {
    return -1;
  }
}

export default function systemTheme(pi: ExtensionAPI) {
  let intervalId: ReturnType<typeof setInterval> | null = null;
  let debounceId: ReturnType<typeof setTimeout> | null = null;
  let watcher: ReturnType<typeof watch> | null = null;

  pi.on("session_start", async (_event, ctx) => {
    const pair = findThemePair(ctx.ui.getAllThemes());
    if (!pair) {
      return;
    }

    let currentIsDark = (await probeSystemDark()) ?? true;
    ctx.ui.setTheme(currentIsDark ? pair.dark : pair.light);

    let lastStamp = await appearanceStamp();

    const sync = async (): Promise<void> => {
      const next = await probeSystemDark();
      if (next === null || next === currentIsDark) {
        return;
      }
      currentIsDark = next;
      ctx.ui.setTheme(next ? pair.dark : pair.light);
    };

    const check = async (): Promise<void> => {
      const stamp = await appearanceStamp();
      if (stamp === lastStamp) {
        return;
      }
      lastStamp = stamp;
      void sync();
    };

    // Watch the containing directory rather than the file: cfprefsd replaces the
    // plist by atomic rename, which silently breaks a watch on the file itself.
    const watchTarget = platform === "darwin" ? MAC_PREFS_DIR : OMARCHY_THEME_DIR;
    const watchFilter = platform === "darwin" ? MAC_PREFS_FILE : null;
    if (await pathExists(watchTarget)) {
      try {
        watcher = watch(watchTarget, { persistent: false }, (_eventName, filename) => {
          if (watchFilter !== null && String(filename) !== watchFilter) {
            return;
          }
          if (debounceId) {
            return;
          }
          debounceId = setTimeout(() => {
            debounceId = null;
            void check();
          }, DEBOUNCE_MS);
        });
      } catch {
        watcher = null;
      }
    }

    // Safety net for missed events; costs one stat() and spawns nothing.
    intervalId = setInterval(() => {
      void check();
    }, DETECT_INTERVAL_MS);
  });

  pi.on("session_shutdown", () => {
    if (intervalId) {
      clearInterval(intervalId);
      intervalId = null;
    }
    if (debounceId) {
      clearTimeout(debounceId);
      debounceId = null;
    }
    if (watcher) {
      watcher.close();
      watcher = null;
    }
  });
}
