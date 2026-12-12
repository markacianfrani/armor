import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AutocompleteProvider } from "@earendil-works/pi-tui";

const HERDR_COMMAND_TIMEOUT_MS = 10_000;
/** Label written at creation, replaced once a session-derived name arrives. */
const TAB_PLACEHOLDER_LABEL = "fork";

/** The only knob: point at a non-default local model server. Everything else is discovered. */
const LOCAL_MODEL_BASE_URL_ENV = "LOCAL_MODEL_BASE_URL";
const LOCAL_MODEL_DEFAULT_PORT = 8000;
const MODEL_PROBE_TIMEOUT_MS = 250;
const MODEL_NAME_TIMEOUT_MS = 1500;
const NAME_MAX_CHARS = 40;
const NAME_MAX_WORDS = 5;
const FIRST_MESSAGE_CHARS = 500;
const LAST_MESSAGE_CHARS = 300;
/** Below this much real request text there is nothing worth asking a model. */
const MIN_REQUEST_CHARS = 8;

type HerdrDestination = "pane" | "tab";
/** Which Herdr is hosting this Pi: the terminal multiplexer TUI or the desktop app. */
type HerdrHost = "tui" | "gui";

/** What a fork produced, so the tab it opened can be renamed afterwards. */
interface ForkTarget {
  host: HerdrHost;
  paneId: string;
  tabId?: string;
}

/** Shapes for the untyped JSON that Herdr and the local model servers return. */
type JsonValue = string | number | boolean | null | JsonValue[] | JsonObject;

interface JsonObject {
  [key: string]: JsonValue;
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isJsonValue(value: unknown): value is JsonValue {
  if (value === null) {
    return true;
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return true;
  }
  if (Array.isArray(value)) {
    return value.every((item) => isJsonValue(item));
  }
  return isJsonObject(value);
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", String.raw`'\\''`)}'`;
}

function findPaneId(value: unknown): string | undefined {
  if (Array.isArray(value)) {
    for (const item of value) {
      const paneId = findPaneId(item);
      if (paneId !== undefined) {
        return paneId;
      }
    }
    return undefined;
  }

  if (!isJsonObject(value)) {
    return undefined;
  }

  const paneId = value["pane_id"];
  if (typeof paneId === "string" && paneId.length > 0) {
    return paneId;
  }

  for (const child of Object.values(value)) {
    const childPaneId = findPaneId(child);
    if (childPaneId !== undefined) {
      return childPaneId;
    }
  }

  return undefined;
}

async function runJsonCommand(
  pi: ExtensionAPI,
  command: string,
  args: string[],
  cwd: string,
): Promise<JsonValue | undefined> {
  const result = await pi.exec(command, args, {
    cwd,
    timeout: HERDR_COMMAND_TIMEOUT_MS,
  });

  if (result.code !== 0) {
    const detail = result.stderr.trim() || result.stdout.trim() || `exit code ${result.code}`;
    throw new Error(detail);
  }

  if (!result.stdout.trim()) {
    return undefined;
  }

  try {
    const parsed: unknown = JSON.parse(result.stdout);
    return isJsonValue(parsed) ? parsed : undefined;
  } catch {
    throw new Error(`${command} returned invalid JSON: ${result.stdout.trim()}`);
  }
}

function runHerdr(pi: ExtensionAPI, args: string[], cwd: string): Promise<JsonValue | undefined> {
  return runJsonCommand(pi, "herdr", args, cwd);
}

async function requestJson(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<JsonValue | undefined> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    if (!response.ok) {
      throw new Error(`${url} returned HTTP ${response.status}`);
    }
    const parsed = await response.json();
    return isJsonValue(parsed) ? parsed : undefined;
  } finally {
    clearTimeout(timer);
  }
}

function readField(value: unknown, key: string): JsonValue | undefined {
  return isJsonObject(value) ? value[key] : undefined;
}

function readId(value: unknown, key: string): string | undefined {
  const field = readField(value, key);
  return typeof field === "string" && field.length > 0 ? field : undefined;
}

function readList(value: unknown, key: string): JsonValue[] {
  const field = readField(value, key);
  return Array.isArray(field) ? field : [];
}

function readStrings(value: unknown, key: string): string[] {
  return readList(value, key).filter(
    (item): item is string => typeof item === "string" && item.length > 0,
  );
}

/**
 * A tab id, from whichever shape the caller got back: a bare `tab_id`, a nested
 * `tab` object, or a deeper wrapper such as a pane listing.
 */
function findTabId(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      const tabId = findTabId(item);
      if (tabId !== undefined) {
        return tabId;
      }
    }
    return undefined;
  }

  const direct = readId(value, "tab_id");
  if (direct !== undefined) {
    return direct;
  }

  const nested = readField(value, "tab");
  if (typeof nested === "object" && nested !== null) {
    const nestedId = readId(nested, "id") ?? readId(nested, "tab_id");
    if (nestedId !== undefined) {
      return nestedId;
    }
  }

  for (const child of Object.values(value)) {
    const tabId = findTabId(child);
    if (tabId !== undefined) {
      return tabId;
    }
  }

  return undefined;
}

function getHerdrPaneId(): string | undefined {
  const paneId = process.env["HERDR_PANE_ID"]?.trim();
  return paneId !== undefined && paneId.length > 0 ? paneId : undefined;
}

function getCoreTerminalId(): string | undefined {
  const terminalId = process.env["HC_TERMINAL_ID"]?.trim();
  return terminalId !== undefined && terminalId.length > 0 ? terminalId : undefined;
}

/**
 * The two Herdr hosts inject different caller context and run on different
 * servers, so the same `/fork` has to be answered by a different tool:
 *
 * - Herdr TUI pane: `HERDR_ENV=1` + `HERDR_PANE_ID`, driven by `herdr` and its
 *   workspace/tab/pane IDs.
 * - Herdr desktop app terminal: `HC_TERMINAL_ID` (a herdr-core terminal
 *   address, not a pane ID), driven by `herdr-app do …`, which is exactly what
 *   the app's Cmd+T / split shortcuts dispatch.
 *
 * Prefer the innermost Herdr when both are present, e.g. a TUI attach started
 * from a desktop-app terminal.
 */
function detectHerdrHost(): HerdrHost | undefined {
  if (process.env["HERDR_ENV"] === "1" && getHerdrPaneId() !== undefined) {
    return "tui";
  }
  if (getCoreTerminalId() !== undefined) {
    return "gui";
  }
  return undefined;
}

function getSessionFile(ctx: ExtensionContext): string {
  const sessionFile = ctx.sessionManager.getSessionFile();
  if (sessionFile === undefined) {
    throw new Error("The current Pi session is ephemeral, so it cannot be forked.");
  }
  return sessionFile;
}

interface LocalModelTarget {
  baseUrl: string;
  apiKey?: string;
}

function authHeaders(target: LocalModelTarget): Headers {
  const headers = new Headers({ "content-type": "application/json" });
  if (target.apiKey !== undefined) {
    headers.set("authorization", `Bearer ${target.apiKey}`);
  }
  return headers;
}

async function readOmlxSettings(): Promise<JsonValue | undefined> {
  try {
    const raw = await readFile(join(homedir(), ".omlx", "settings.json"), "utf8");
    const parsed: unknown = JSON.parse(raw);
    return isJsonValue(parsed) ? parsed : undefined;
  } catch {
    // No oMLX install, or a settings file we cannot read: fall back to defaults.
    return undefined;
  }
}

/**
 * Resolve the local model server (oMLX by default, or whatever the env var points at).
 * Tries the env var first, then falls back to oMLX settings.
 */
async function resolveLocalModelTarget(): Promise<LocalModelTarget> {
  const override = process.env[LOCAL_MODEL_BASE_URL_ENV]?.trim();
  if (override !== undefined && override.length > 0) {
    // Env var set: use it directly, no API key (local servers typically don't need one).
    return { baseUrl: override.replace(/\/+$/u, "") };
  }

  // Fall back to oMLX settings.
  const settings = await readOmlxSettings();
  const configuredPort = readField(readField(settings, "server"), "port");
  const port = typeof configuredPort === "number" ? configuredPort : LOCAL_MODEL_DEFAULT_PORT;
  const apiKey = readId(readField(settings, "auth"), "api_key");
  return apiKey === undefined
    ? { baseUrl: `http://127.0.0.1:${port}` }
    : { apiKey, baseUrl: `http://127.0.0.1:${port}` };
}

/**
 * A model available on the local server, normalized across oMLX and llama.cpp shapes.
 */
interface NamingModel {
  id: string;
  loaded: boolean;
}

/**
 * Discover naming models from the local server.
 * Tries /v1/models first (more standard), falls back to /api/status (oMLX-specific).
 */
async function discoverNamingModels(target: LocalModelTarget): Promise<NamingModel[]> {
  // Try /v1/models first (llama.cpp has status field, oMLX doesn't).
  try {
    const response = await requestJson(
      `${target.baseUrl}/v1/models`,
      { headers: authHeaders(target) },
      MODEL_PROBE_TIMEOUT_MS,
    );
    const data = readList(response, "data");

    // Check if the response has a status field (llama.cpp does, oMLX doesn't).
    const [firstItem] = data;
    if (data.length > 0 && readField(firstItem, "status") !== undefined) {
      // llama.cpp shape: {id, status: {value: "loaded"|"unloaded"}}
      return data.map((item) => ({
        id: readId(item, "id") ?? "",
        loaded: readId(readField(item, "status"), "value") === "loaded",
      }));
    }

    // oMLX shape: /v1/models has no status, so fall back to /api/status
    // to get the actual loaded models.
  } catch {
    // /v1/models didn't work, fall through to /api/status.
  }

  // Fall back to /api/status (oMLX-specific).
  try {
    const status = await requestJson(
      `${target.baseUrl}/api/status`,
      { headers: authHeaders(target) },
      MODEL_PROBE_TIMEOUT_MS,
    );
    const loaded = readStrings(status, "loaded_models");

    // For oMLX, /v1/models returns all discovered models, but /api/status
    // returns only loaded ones. Merge them.
    let allModels: string[] = [];
    try {
      const modelsResponse = await requestJson(
        `${target.baseUrl}/v1/models`,
        { headers: authHeaders(target) },
        MODEL_PROBE_TIMEOUT_MS,
      );
      const data = readList(modelsResponse, "data");
      allModels = data.map((item) => readId(item, "id") ?? "").filter((id) => id.length > 0);
    } catch {
      // /v1/models didn't work, just use loaded_models.
    }

    // Return all models with their loaded status.
    const allIds = allModels.length > 0 ? allModels : loaded;
    return allIds.map((id) => ({ id, loaded: loaded.includes(id) }));
  } catch {
    // Neither endpoint worked, return empty list.
    return [];
  }
}

/** Speculative-decoding draft weights: loaded, but not chat models. */
const DRAFT_MODEL_HINT = /dflash/iu;
const SMALL_MODEL_HINT = /(?:nano|edge|mini|tiny|\be[24]b\b)/iu;

/**
 * Pick a namer among the models the local server already holds in memory.
 *
 * This is the whole safety property: a request for an evicted model makes the
 * pool unload a resident one to admit it, which costs 10-15s and throws away
 * that model's warmed prefix cache. So the id always comes from the loaded set,
 * and a name is skipped rather than paid for at that price.
 */
function pickNamingModel(models: NamingModel[], defaultModel?: string): string | undefined {
  const loaded = models.flatMap((model) => (model.loaded ? [model.id] : []));
  if (loaded.length === 0) {
    return undefined;
  }

  const candidates = loaded.filter((id) => !DRAFT_MODEL_HINT.test(id));
  const pool = candidates.length > 0 ? candidates : loaded;

  // Smaller is cheaper to prefill, but a four-token answer is fast either way,
  // so this is a preference, not a requirement.
  const small = pool.find((id) => SMALL_MODEL_HINT.test(id));
  if (small !== undefined) {
    return small;
  }

  if (defaultModel !== undefined && pool.includes(defaultModel)) {
    return defaultModel;
  }

  return pool[0];
}

const NAME_SYSTEM_PROMPT =
  "You name terminal tabs. Reply with only 2-4 lowercase words, no punctuation, no quotes.";

const SLUG_STOP_WORDS = new Set(
  "a an and are be but can do does for help how in is it me my of on or our please should that the this to we what why with".split(
    " ",
  ),
);

function cleanInline(text: string): string {
  return text.replaceAll(/\s+/gu, " ").trim();
}

/** Keep a model answer to something a tab can show: one line, a few words. */
function sanitizeModelName(raw: string): string | undefined {
  const firstLine = raw.split("\n").find((line) => line.trim().length > 0) ?? "";
  const withoutPrefix = firstLine.replace(/^(?:tab|name)\s*[:=-]\s*/iu, "");
  const stripped = cleanInline(withoutPrefix.replace(/^[\s"'`*_#>-]+/u, ""));
  const trimmed = stripped.replaceAll(/[\s"'`*_#.!?,;:]+$/gu, "");
  if (trimmed.length === 0) {
    return undefined;
  }

  const capped = trimmed.split(" ").slice(0, NAME_MAX_WORDS).join(" ");
  const clipped = capped.length > NAME_MAX_CHARS ? capped.slice(0, NAME_MAX_CHARS).trim() : capped;
  const cleaned = clipped.replaceAll(/[\s-]+$/gu, "");
  return cleaned.length > 0 ? cleaned : undefined;
}

/** Deterministic fallback: the first few meaningful words of the request. */
function slugName(request: string, fallback: string): string {
  const words = request.toLowerCase().match(/[a-z0-9]+/gu) ?? [];
  const kept = words.filter((word) => !SLUG_STOP_WORDS.has(word)).slice(0, 3);
  const source = kept.length > 0 ? kept : (fallback.toLowerCase().match(/[a-z0-9]+/gu) ?? []);
  const clipped = source.join(" ").slice(0, NAME_MAX_CHARS).trim();
  return clipped.length > 0 ? clipped : TAB_PLACEHOLDER_LABEL;
}

function messageText(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }

  const parts: string[] = [];
  for (const part of content) {
    if (readField(part, "type") === "text") {
      const text = readField(part, "text");
      if (typeof text === "string") {
        parts.push(text);
      }
    }
  }
  return parts.join(" ");
}

/** What the person asked for, so the tab says what the session is about. */
function collectUserTexts(ctx: ExtensionContext): string[] {
  const texts: string[] = [];
  for (const entry of ctx.sessionManager.getBranch()) {
    if (entry.type === "message" && entry.message.role === "user") {
      const text = cleanInline(messageText(entry.message.content));
      if (text.length > 0) {
        texts.push(text);
      }
    }
  }
  return texts;
}

/**
 * Name a forked tab from the session's own request text.
 *
 * Never triggers a model load: the namer is picked from oMLX's loaded set, and
 * anything unavailable degrades to a local slug, so a fork never waits on it.
 * Exported for the smoke test.
 */
async function resolveTabName(input: { texts: string[]; cwd: string }): Promise<string> {
  const first = (input.texts[0] ?? "").slice(0, FIRST_MESSAGE_CHARS);
  const last =
    input.texts.length > 1 ? (input.texts.at(-1) ?? "").slice(0, LAST_MESSAGE_CHARS) : "";
  // Too little text to name: fall back to the folder rather than to "hi".
  const fallback = slugName(first.length >= MIN_REQUEST_CHARS ? first : "", basename(input.cwd));

  if (first.length < MIN_REQUEST_CHARS) {
    return fallback;
  }

  const lines = [`folder: ${basename(input.cwd)}`, `request: ${first}`];
  if (last.length > 0 && last !== first) {
    lines.push(`latest: ${last}`);
  }

  try {
    const target = await resolveLocalModelTarget();
    const models = await discoverNamingModels(target);

    // Try to get the default model from /v1/models (if available).
    let defaultModel: string | undefined;
    try {
      const modelsResponse = await requestJson(
        `${target.baseUrl}/v1/models`,
        { headers: authHeaders(target) },
        MODEL_PROBE_TIMEOUT_MS,
      );
      const data = readList(modelsResponse, "data");
      if (data.length > 0) {
        // Use the first loaded model as the default, or the first model in the list.
        const loaded = data.find((item) => readId(readField(item, "status"), "value") === "loaded");
        defaultModel = readId(loaded ?? data[0], "id");
      }
    } catch {
      // /v1/models didn't work, no default model.
    }

    const model = pickNamingModel(models, defaultModel);
    if (model === undefined) {
      return fallback;
    }

    const response = await requestJson(
      `${target.baseUrl}/v1/chat/completions`,
      {
        body: JSON.stringify({
          chat_template_kwargs: { enable_thinking: false },
          max_tokens: 24,
          messages: [
            { content: NAME_SYSTEM_PROMPT, role: "system" },
            { content: lines.join("\n"), role: "user" },
          ],
          model,
          temperature: 0,
        }),
        headers: authHeaders(target),
        method: "POST",
      },
      MODEL_NAME_TIMEOUT_MS,
    );

    const [choice] = readList(response, "choices");
    const content = readField(readField(choice, "message"), "content");
    const name = typeof content === "string" ? sanitizeModelName(content) : undefined;
    return name ?? fallback;
  } catch {
    // Naming is a convenience. No oMLX, a model busy with a long generation, a
    // timeout, or junk output all land on the slug instead of a broken fork.
    return fallback;
  }
}

async function tabHasPlaceholderLabel(
  pi: ExtensionAPI,
  cwd: string,
  host: HerdrHost,
  tabId: string,
): Promise<boolean> {
  try {
    if (host === "tui") {
      const tab = await runHerdr(pi, ["tab", "get", tabId], cwd);
      const label = readId(tab, "label") ?? readId(tab, "name");
      return label === undefined || label === TAB_PLACEHOLDER_LABEL;
    }

    const listing = await runJsonCommand(pi, "herdr-app", ["ls"], cwd);
    for (const space of readList(listing, "spaces")) {
      for (const tab of readList(space, "tabs")) {
        if (readId(tab, "id") === tabId) {
          const name = readId(tab, "name") ?? readId(tab, "label");
          return name === undefined || name === TAB_PLACEHOLDER_LABEL;
        }
      }
    }
    return false;
  } catch {
    // Cannot verify: the tab was created a moment ago, so assume the label we
    // wrote is still the one showing.
    return true;
  }
}

async function renameHerdrTab(
  pi: ExtensionAPI,
  cwd: string,
  host: HerdrHost,
  tabId: string,
  label: string,
): Promise<void> {
  if (host === "tui") {
    await runHerdr(pi, ["tab", "rename", tabId, label], cwd);
    return;
  }
  await runJsonCommand(
    pi,
    "herdr-app",
    ["do", "tab.rename", JSON.stringify({ id: tabId, name: label })],
    cwd,
  );
}

async function nameForkedTab(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  target: ForkTarget,
): Promise<void> {
  const { tabId } = target;
  if (tabId === undefined) {
    return;
  }

  try {
    const name = await resolveTabName({ cwd: ctx.cwd, texts: collectUserTexts(ctx) });
    if (name === TAB_PLACEHOLDER_LABEL) {
      return;
    }
    if (!(await tabHasPlaceholderLabel(pi, ctx.cwd, target.host, tabId))) {
      return;
    }
    await renameHerdrTab(pi, ctx.cwd, target.host, tabId, name);
  } catch {
    // The fork is already on screen and usable; a tab rename is not worth a
    // notification.
  }
}

async function forkIntoHerdrTui(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  destination: HerdrDestination,
  sessionFile: string,
): Promise<ForkTarget> {
  const currentPaneId = getHerdrPaneId();
  if (currentPaneId === undefined) {
    throw new Error("Herdr did not tell Pi which pane it is running in.");
  }

  let targetPaneId: string | undefined;
  let tabId: string | undefined;
  if (destination === "pane") {
    const split = await runHerdr(
      pi,
      ["pane", "split", "--pane", currentPaneId, "--direction", "right", "--no-focus"],
      ctx.cwd,
    );
    targetPaneId = findPaneId(split);
  } else {
    const tab = await runHerdr(
      pi,
      ["tab", "create", "--cwd", ctx.cwd, "--label", TAB_PLACEHOLDER_LABEL, "--no-focus"],
      ctx.cwd,
    );
    targetPaneId = findPaneId(tab);
    tabId = findTabId(tab);
  }

  if (targetPaneId === undefined) {
    throw new Error(`Herdr did not return the new ${destination} pane id.`);
  }

  await runHerdr(
    pi,
    ["pane", "run", targetPaneId, `pi --fork ${shellQuote(sessionFile)}`],
    ctx.cwd,
  );

  // Not every Herdr build repeats the tab id in the create response.
  const resolvedTabId =
    tabId ??
    (destination === "tab"
      ? findTabId(await runHerdr(pi, ["pane", "get", targetPaneId], ctx.cwd))
      : undefined);

  const target: ForkTarget = { host: "tui", paneId: targetPaneId };
  if (resolvedTabId !== undefined) {
    target.tabId = resolvedTabId;
  }
  return target;
}

interface GuiLocation {
  paneId: string;
  spaceId: string;
}

/**
 * `HC_TERMINAL_ID` is a terminal address, not a pane or tab id, so resolve the
 * pane and space hosting this terminal. Doing that instead of relying on the
 * app's focused pane keeps the fork attached to this Pi's own tab even when the
 * person is looking somewhere else.
 */
async function locateGuiTerminal(pi: ExtensionAPI, cwd: string): Promise<GuiLocation> {
  const terminalId = getCoreTerminalId();
  if (terminalId === undefined) {
    throw new Error("Herdr did not tell Pi which terminal it is running in.");
  }

  const listing = await runJsonCommand(pi, "herdr-app", ["ls"], cwd);
  const spaces = readField(listing, "spaces");
  if (!Array.isArray(spaces)) {
    throw new TypeError("herdr-app ls returned no spaces. Is the Herdr window open?");
  }

  for (const space of spaces) {
    for (const tab of readList(space, "tabs")) {
      for (const terminal of readList(tab, "terminals")) {
        if (readId(terminal, "terminal") === terminalId) {
          const paneId = readId(terminal, "pane");
          const spaceId = readId(space, "id");
          if (paneId === undefined || spaceId === undefined) {
            throw new Error("herdr-app ls did not report the pane hosting this terminal.");
          }
          return { paneId, spaceId };
        }
      }
    }
  }

  throw new Error(`The Herdr window is not showing terminal ${terminalId}.`);
}

async function forkIntoHerdrGui(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  destination: HerdrDestination,
  sessionFile: string,
): Promise<ForkTarget> {
  const location = await locateGuiTerminal(pi, ctx.cwd);
  // The desktop app execs argv in the new terminal instead of typing a command
  // line into a shell, so arguments need no shell quoting.
  const argv = ["pi", "--fork", sessionFile];

  if (destination === "pane") {
    const split = await runJsonCommand(
      pi,
      "herdr-app",
      ["do", "pane.split", JSON.stringify({ argv, direction: "right", pane: location.paneId })],
      ctx.cwd,
    );

    // A split can take the focus; hold this pane in front the way the TUI path
    // passes --no-focus.
    await runJsonCommand(
      pi,
      "herdr-app",
      ["do", "pane.focus", JSON.stringify({ pane: location.paneId })],
      ctx.cwd,
    );

    return { host: "gui", paneId: readId(split, "pane") ?? location.paneId };
  }

  // focus false appends the tab and keeps the shown one, matching the TUI
  // path's --no-focus; pane.split has no focus argument, hence the pane.focus
  // call above instead.
  const tab = await runJsonCommand(
    pi,
    "herdr-app",
    [
      "do",
      "tab.new",
      JSON.stringify({
        argv,
        focus: false,
        folder: ctx.cwd,
        name: TAB_PLACEHOLDER_LABEL,
        space: location.spaceId,
      }),
    ],
    ctx.cwd,
  );

  const tabId = readId(tab, "tab") ?? findTabId(tab);
  const target: ForkTarget = { host: "gui", paneId: location.paneId };
  if (tabId !== undefined) {
    target.tabId = tabId;
  }
  return target;
}

function forkIntoHerdr(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  destination: HerdrDestination,
): Promise<ForkTarget> {
  const sessionFile = getSessionFile(ctx);
  const host = detectHerdrHost();

  if (host === undefined) {
    throw new Error(
      "/fork pane and /fork tab need Pi running inside Herdr (a TUI pane or a desktop app terminal).",
    );
  }

  return host === "tui"
    ? forkIntoHerdrTui(pi, ctx, destination, sessionFile)
    : forkIntoHerdrGui(pi, ctx, destination, sessionFile);
}

const FORK_ARGUMENTS = [
  { description: "Fork this Pi session into a split pane", label: "pane", value: "pane" },
  { description: "Fork this Pi session into a new tab", label: "tab", value: "tab" },
] as const;

function createForkAutocompleteProvider(current: AutocompleteProvider): AutocompleteProvider {
  return {
    applyCompletion(lines, cursorLine, cursorCol, item, prefix) {
      return current.applyCompletion(lines, cursorLine, cursorCol, item, prefix);
    },

    async getSuggestions(lines, cursorLine, cursorCol, options) {
      const beforeCursor = (lines[cursorLine] ?? "").slice(0, cursorCol);

      // Argument completion after "/fork ".
      const match = /^\/fork\s+(?<query>\S*)$/u.exec(beforeCursor);
      if (match !== null) {
        const [, query] = match;
        const items = FORK_ARGUMENTS.filter((argument) =>
          argument.value.startsWith(query.toLowerCase()),
        );
        if (items.length > 0) {
          return { items, prefix: query };
        }
        return current.getSuggestions(lines, cursorLine, cursorCol, options);
      }

      // Inject full "/fork pane" and "/fork tab" entries into the slash
      // command menu itself (e.g. while typing "/f"), so the Herdr options
      // are discoverable before any completion happens.
      const fragment = /^\/(?<fragment>\S*)$/u.exec(beforeCursor);
      if (fragment !== null) {
        const builtIn = await current.getSuggestions(lines, cursorLine, cursorCol, options);
        if (builtIn === null || builtIn.prefix === "" || !builtIn.prefix.startsWith("/")) {
          return builtIn;
        }
        const [, fragmentPrefix] = fragment;
        const extra = FORK_ARGUMENTS.flatMap((argument) => {
          const value = `fork ${argument.value}`;
          return value.startsWith(fragmentPrefix)
            ? [{ description: argument.description, label: value, value }]
            : [];
        });
        if (extra.length === 0) {
          return builtIn;
        }
        // Keep the native `fork` entry on top (it wins default selection via
        // the first-prefix-match rule) with the Herdr options directly below
        // it, so everything relevant is visible while nothing shadows native
        // behavior at any prefix length.
        const forkItem = builtIn.items.find((entry) => entry.value === "fork");
        const items =
          forkItem !== undefined
            ? [forkItem, ...extra, ...builtIn.items.filter((entry) => entry !== forkItem)]
            : [...extra, ...builtIn.items];
        return { items, prefix: builtIn.prefix };
      }

      return current.getSuggestions(lines, cursorLine, cursorCol, options);
    },

    shouldTriggerFileCompletion(lines, cursorLine, cursorCol) {
      return current.shouldTriggerFileCompletion?.(lines, cursorLine, cursorCol) ?? true;
    },
  };
}

function forkHerdrExtension(pi: ExtensionAPI): void {
  const forkModePattern = /^\/fork\s+(?<mode>pane|tab)$/u;

  pi.on("input", async (event, ctx) => {
    // Leave bare `/fork` entirely alone: Pi's native command handles it.
    const match = forkModePattern.exec(event.text.trim());
    if (match === null) {
      return { action: "continue" };
    }

    const destination: HerdrDestination = match[1] === "pane" ? "pane" : "tab";
    try {
      const target = await forkIntoHerdr(pi, ctx, destination);
      const where = target.tabId ?? target.paneId;
      ctx.ui.notify(`Forked Pi session into Herdr ${destination} (${where})`, "info");
      if (destination === "tab") {
        // Fire and forget: the forked pane is already on screen, so naming must
        // never hold it up. Any failure leaves the placeholder label.
        void nameForkedTab(pi, ctx, target);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      ctx.ui.notify(`Could not fork into Herdr ${destination}: ${message}`, "error");
    }

    return { action: "handled" };
  });

  pi.on("session_start", (_event, ctx) => {
    ctx.ui.addAutocompleteProvider(createForkAutocompleteProvider);
  });
}

export { resolveTabName };
export default forkHerdrExtension;
