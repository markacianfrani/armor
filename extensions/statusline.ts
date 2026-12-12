/**
 * Minimal Footer Extension
 *
 * ▎██░░░░░░░ 23%              armor · main · gpt-5.4 · ████░░│██░░░░
 *
 * Left:  colored accent marker + context bar + percentage
 * Right: cwd · branch · model · [usage bars from provider extensions]
 *
 * Context threshold colors:
 *   <40% green  <60% yellow  <80% orange  80%+ red
 *
 * ── Usage provider contract ──
 *
 * Provider extensions (e.g. statusline-codex.ts) publish usage data
 * via ctx.ui.setStatus() and this footer renders it as bars.
 *
 * To add a new provider, create extensions/statusline-<provider>.ts:
 *
 *   1. Match your provider:  model.provider === "<provider-name>"
 *   2. Fetch usage data from your provider's API
 *   3. Publish:  ctx.ui.setStatus("usage:<provider>", JSON.stringify(data))
 *   4. Clear:    ctx.ui.setStatus("usage:<provider>", undefined)
 *
 * Data shape (JSON):
 *
 *   {
 *     "windows": [
 *       { "usedPercent": 61, "resetAt": 1749235200 },  // unix seconds, optional
 *       { "usedPercent": 18 }
 *     ]
 *   }
 *
 * Windows are rendered left-to-right as bars separated by │.
 * At ≥85% used, the reset countdown is appended to the bar: █████░ ⧖ 4d7h
 */

import { basename } from "node:path";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

// ── ANSI helpers ──

function rgb(hex: string): string {
  const red = parseInt(hex.slice(1, 3), 16);
  const green = parseInt(hex.slice(3, 5), 16);
  const blue = parseInt(hex.slice(5, 7), 16);
  return `${red};${green};${blue}`;
}

function fg(hex: string, text: string): string {
  return `\u001B[38;2;${rgb(hex)}m${text}\u001B[0m`;
}

// ── Colors (flexoki) ──

// base-600
const DIM = "#6F6E69";
// base-400
const CWD = "#9F9D96";

function contextColor(pct: number): string {
  if (pct < 40) {
    return "#879A39";
  }
  if (pct < 60) {
    return "#D0A215";
  }
  if (pct < 80) {
    return "#DA702C";
  }
  return "#D14D41";
}

// ── Context bar ──

function clampBarPercent(percent: number): number {
  if (!Number.isFinite(percent)) {
    return 0;
  }
  return Math.max(0, Math.min(percent, 100));
}

function renderBar(percent: number): string {
  const color = contextColor(percent);
  const barWidth = 10;
  const safePercent = clampBarPercent(percent);
  const filled = Math.round((safePercent / 100) * barWidth);
  return fg(color, "▎") + fg(color, "█".repeat(filled)) + fg(DIM, "░".repeat(barWidth - filled));
}

function renderContextPercent(percent: number | null): string {
  if (percent === null) {
    return fg(contextColor(0), "—");
  }
  const color = contextColor(percent);
  return fg(color, `${Math.round(percent)}%`);
}

function renderLeft(percent: number | null): string {
  const pctVal = percent ?? 0;
  return `${renderBar(pctVal)} ${renderContextPercent(percent)}`;
}

// ── Usage rendering (generic, reads from provider extension statuses) ──

interface UsageWindow {
  /** Percentage used (0-100). Required for bar rendering. */
  usedPercent?: number;
  /** Unix seconds when the window resets. Optional. */
  resetAt?: number;
  /**
   * Text label to render instead of a bar (e.g. "$0.20").
   * When present and usedPercent is absent, the label is rendered as colored text.
   * When both are present, the bar is rendered with the label appended.
   */
  label?: string;
}

interface UsageData {
  windows: UsageWindow[];
}

const COUNTDOWN_THRESHOLD = 85;

function formatCountdown(resetAt: number | undefined): string | undefined {
  if (resetAt === undefined) {
    return undefined;
  }
  const ms = resetAt * 1000 - Date.now();
  if (ms <= 0) {
    return undefined;
  }
  const mins = Math.ceil(ms / 60_000);
  if (mins < 60) {
    return `${mins}m`;
  }
  const hours = Math.floor(mins / 60);
  const minutes = mins % 60;
  if (hours < 24) {
    return minutes > 0 ? `${hours}h${minutes}m` : `${hours}h`;
  }
  // Weekly and spend windows reset days out, where "103h15m" is unreadable.
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}d${remHours}h` : `${days}d`;
}

function renderWindow(window: UsageWindow, barWidth: number): string {
  // Label-only mode (no percentage) — e.g. "$0.20", "∞"
  if (window.usedPercent === undefined && window.label !== undefined) {
    return fg(DIM, window.label);
  }

  // Both bar and label — bar + label
  if (window.usedPercent !== undefined && window.label !== undefined) {
    const pct = clampBarPercent(Math.round(window.usedPercent));
    const color = contextColor(pct);
    const filled = Math.round((pct / 100) * barWidth);
    const bar = fg(color, "█".repeat(filled)) + fg(DIM, "░".repeat(barWidth - filled));
    return bar + fg(DIM, ` ${window.label}`);
  }

  // Bar-only mode (no label)
  if (window.usedPercent === undefined) {
    // Shouldn't happen — label-only case is handled above
    return "";
  }

  const pct = clampBarPercent(Math.round(window.usedPercent));
  const color = contextColor(pct);
  const filled = Math.round((pct / 100) * barWidth);
  const bar = fg(color, "█".repeat(filled)) + fg(DIM, "░".repeat(barWidth - filled));

  // Past the threshold a bar alone stops being informative, so the reset
  // countdown is shown alongside it rather than replacing it.
  if (pct >= COUNTDOWN_THRESHOLD) {
    const countdown = formatCountdown(window.resetAt);
    if (countdown !== undefined) {
      return `${bar} ${fg(color, `⧖ ${countdown}`)}`;
    }
  }

  return bar;
}

function renderUsageSegment(data: UsageData, maxWidth: number): string {
  const { windows } = data;
  if (windows.length === 0) {
    return "";
  }

  const div = fg(DIM, "│");

  if (windows.length >= 2) {
    const [first, second] = windows;
    const full = renderWindow(first, 6) + div + renderWindow(second, 6);
    if (visibleWidth(full) <= maxWidth) {
      return full;
    }

    const med = renderWindow(first, 5) + div + renderWindow(second, 5);
    if (visibleWidth(med) <= maxWidth) {
      return med;
    }

    const sm = renderWindow(first, 4) + div + renderWindow(second, 4);
    if (visibleWidth(sm) <= maxWidth) {
      return sm;
    }
  }

  const [single] = windows;
  const one = renderWindow(single, 6);
  if (visibleWidth(one) <= maxWidth) {
    return one;
  }

  const tiny = renderWindow(single, 4);
  if (visibleWidth(tiny) <= maxWidth) {
    return tiny;
  }

  return "";
}

type JsonValue = string | number | boolean | null | JsonValue[] | JsonObject;

interface JsonObject {
  [key: string]: JsonValue;
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readProp(target: JsonObject, key: string): JsonValue | undefined {
  return target[key];
}

function isUsageWindow(value: unknown): value is UsageWindow {
  if (!isJsonObject(value)) {
    return false;
  }
  const usedPercent = readProp(value, "usedPercent");
  const resetAt = readProp(value, "resetAt");
  const label = readProp(value, "label");
  const usedPercentOk = usedPercent === undefined || typeof usedPercent === "number";
  const resetAtOk = resetAt === undefined || typeof resetAt === "number";
  const labelOk = label === undefined || typeof label === "string";
  return usedPercentOk && resetAtOk && labelOk;
}

function parseUsageData(value: string): UsageData | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return undefined;
  }

  if (!isJsonObject(parsed)) {
    return undefined;
  }

  const windows = readProp(parsed, "windows");
  if (!Array.isArray(windows) || windows.length === 0) {
    return undefined;
  }

  const validWindows: UsageWindow[] = [];
  for (const entry of windows) {
    if (!isUsageWindow(entry)) {
      return undefined;
    }
    validWindows.push(entry);
  }

  return { windows: validWindows };
}

function parseUsageStatus(
  statuses: ReadonlyMap<string, string>,
  provider: string | undefined,
): UsageData | undefined {
  if (provider === undefined || provider === "") {
    return undefined;
  }

  const value = statuses.get(`usage:${provider}`);
  if (value === undefined || value === "") {
    return undefined;
  }

  return parseUsageData(value);
}

/**
 * Plain-text segment published by a provider extension as `router:<provider>`.
 *
 * Where `usage:<provider>` draws bars, this is free text for state that is not a percentage —
 * `hybrid/auto` publishes which lane answered (`heavy · decision 54% · $0.42`).
 */
function parseRouterSegment(
  statuses: ReadonlyMap<string, string>,
  provider: string | undefined,
): string | undefined {
  if (provider === undefined || provider === "") {
    return undefined;
  }

  const value = statuses.get(`router:${provider}`);
  if (value === undefined) {
    return undefined;
  }

  const text = value.trim();
  return text === "" ? undefined : text;
}

// ── Right side layout ──

function renderRight(
  branch: string | null,
  model: string,
  cwd: string,
  segment: string | undefined,
  usage: UsageData | undefined,
  maxWidth: number,
): string {
  const sep = ` ${fg(DIM, "·")} `;
  const cwdPart = fg(CWD, cwd);
  const modelPart = fg(DIM, model);
  const sepW = visibleWidth(sep);

  // The router segment shares the dim treatment of the model. It gets a fixed share of the bar,
  // not a fraction: lane names and reasons are short, and `heavy · decision 54% · $0.42` fits.
  const halfWidth = Math.floor(maxWidth / 2);
  const segmentWidth = Math.max(10, Math.min(36, halfWidth));
  const segmentText = segment === undefined ? "" : truncateToWidth(segment, segmentWidth, "…");
  const segmentPart = segmentText === "" ? "" : fg(DIM, segmentText);

  const baseStr = cwdPart + sep + modelPart + (segmentPart ? sep + segmentPart : "");
  const baseW = visibleWidth(baseStr);

  let usagePart = "";
  if (usage) {
    const budget = maxWidth - baseW - sepW;
    if (budget > 4) {
      usagePart = renderUsageSegment(usage, budget);
    }
  }

  const tail = [modelPart, segmentPart, usagePart].filter(Boolean).join(sep);

  if (branch === null || branch === "") {
    return truncateToWidth(cwdPart + sep + tail, maxWidth);
  }

  const usedW = visibleWidth(cwdPart + sep + tail) + sepW;
  const available = maxWidth - usedW;
  const branchText = available > 3 ? truncateToWidth(branch, available, "...") : "";

  if (!branchText) {
    return truncateToWidth(cwdPart + sep + tail, maxWidth);
  }

  return truncateToWidth(cwdPart + sep + fg(DIM, branchText) + sep + tail, maxWidth);
}

function padBetween(left: string, right: string, width: number): string {
  const contentW = visibleWidth(left) + 1 + visibleWidth(right);
  return " ".repeat(Math.max(1, width - contentW));
}

// ── Extension ──

// The footer below calls this; exported so the right-hand layout can be rendered in isolation.
export { renderRight };

export default function statusline(pi: ExtensionAPI) {
  pi.on("session_start", (_event, ctx) => {
    ctx.ui.setFooter((tui, _theme, footerData) => {
      const unsub = footerData.onBranchChange(() => {
        tui.requestRender();
      });

      return {
        dispose: unsub,
        invalidate() {},
        render(width: number): string[] {
          const percent = ctx.getContextUsage()?.percent ?? null;
          const branch = footerData.getGitBranch();
          const model = ctx.model?.id.split("/").pop() ?? "?";
          const dir = basename(ctx.cwd);

          const statuses = footerData.getExtensionStatuses();
          const usage = parseUsageStatus(statuses, ctx.model?.provider);
          const segment = parseRouterSegment(statuses, ctx.model?.provider);

          const left = renderLeft(percent);
          const leftW = visibleWidth(left);
          const right = renderRight(branch, model, dir, segment, usage, width - leftW - 1);
          const pad = padBetween(left, right, width);

          return [truncateToWidth(left + pad + right, width)];
        },
      };
    });
  });
}
