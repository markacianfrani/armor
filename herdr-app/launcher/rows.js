// What the launcher lists, kept pure: give it the app's live data and the query,
// get back the rows to draw. No host calls, so test/rows.test.mjs can check the
// grouping, the recents and the ranking without a running Herdr.
//
// An item is a row's worth of truth: what to show (`name`, `hint`), how to draw it
// (`kind`, `data`) and what ↵ does (`command`, `args`).

import { rank } from "./fuzzy.js";

export const GROUPS = ["Spaces", "Tabs", "Agents", "Actions"];
export const RECENT_MAX = 8;

// Slack floats the threads that are waiting on you to the top of everything. Herdr's
// version of that is agent status: "blocked" asked you a question, "done" finished
// while you were elsewhere. A small score boost, so it only breaks near-ties when
// you're searching, and its own group when you aren't.
const ATTENTION = { blocked: 40, done: 20 };
const ORDER = { blocked: 0, done: 1 }; // the ones asking first

export const waiting = (item) => item.kind === "agent" && item.priority > 0;

// Slack's switcher is a curated list, not every command: the things you reach for
// mid-task. Rows whose command this Herdr doesn't have are dropped.
export const ACTIONS = [
  ["New tab", "tab.new"],
  ["New space", "space.new"],
  ["Split right", "pane.split", { direction: "right" }],
  ["Split down", "pane.split", { direction: "down" }],
  ["Zoom pane", "pane.zoom"],
  ["Search scrollback", "terminal.search"],
  ["Rename tab", "tab.rename"],
  ["Rename space", "space.rename"],
  ["Next tab", "tab.next"],
  ["Previous tab", "tab.prev"],
  ["Next space", "space.next"],
  ["Previous space", "space.prev"],
  ["Next agent", "agent.next"],
  ["Previous agent", "agent.prev"],
  ["Toggle sidebar", "layout.toggle", { id: "sidebar" }],
  ["Next layout", "layout.switch"],
  ["Settings", "app.settings"],
  ["Keyboard shortcuts", "app.help"],
  ["Every command", "app.palette"],
  ["Zoom in", "app.zoom_in"],
  ["Zoom out", "app.zoom_out"],
  ["Reset zoom", "app.zoom_reset"],
  ["Minimize window", "window.minimize"],
];

const MODS = { cmd: "⌘", shift: "⇧", alt: "⌥", ctrl: "⌃" };
const NAMES = {
  enter: "ENTER", // the ↵ glyph is missing from the UI font: it draws as nothing
  escape: "esc",
  tab: "⇥",
  backspace: "⌫",
  delete: "⌦",
  left: "←",
  right: "→",
  up: "↑",
  down: "↓",
  pageup: "pgup",
  pagedown: "pgdn",
};

/** "cmd-shift-]" reads better as "⌘⇧]". A key may name a command's first argument
 *  ("pane.split:right"), so an action with args looks for that spelling too. */
export function keyHint(keys, name, args) {
  const value = args ? Object.values(args)[0] : null;
  const exact = typeof value === "string" ? `${name}:${value}` : null;
  // With args, only that exact spell is the same action: ⌘D is "pane.split:right",
  // so showing it beside "Split down" would be a lie. Without args, any binding of
  // the command will do ("app.settings:look" still opens the settings).
  const all = (keys ?? []).filter((k) =>
    exact
      ? k.action === name || k.action === exact
      : k.action === name || k.action.startsWith(`${name}:`),
  );
  const row = all.find((k) => k.action === (exact ?? name)) ?? all[0];
  if (!row) return "";
  // "alt-shift-enter" is "⌥⇧↵": modifiers as glyphs, the key as one short name.
  const parts = String(row.keys).split("-");
  const key = parts.pop();
  return parts.map((m) => MODS[m] ?? m.toUpperCase()).join("") + (NAMES[key] ?? key.toUpperCase());
}

/** Every jumpable thing, in group order. `spaces()` carries its tabs; `agents()`
 *  carries the space a terminal is in; `commands()` decides which actions exist. */
export function items({ spaces = [], agents = [], commands = [], keys = [] }) {
  const out = [];
  for (const s of spaces) {
    out.push({
      id: `space:${s.id}`,
      group: "Spaces",
      name: s.name,
      hint: s.machine ? `${s.machine}${s.branch ? ` · ${s.branch}` : ""}` : (s.branch ?? ""),
      kind: "space",
      data: s,
      command: "space.select",
      args: { id: s.id },
    });
    for (const tb of s.tabs ?? []) {
      out.push({
        id: `tab:${tb.id}`,
        group: "Tabs",
        name: tb.name,
        hint: s.name,
        kind: "tab",
        data: tb,
        command: "tab.select",
        args: { id: tb.id },
      });
    }
  }
  for (const a of agents) {
    const priority = ATTENTION[a.status] ?? 0;
    out.push({
      id: `agent:${a.address}`,
      group: "Agents",
      name: a.title || a.program?.name || a.address,
      // A waiting row says why in its badge, so its hint is just where it lives.
      hint: priority ? a.space_name : `${a.space_name} · ${a.status}`,
      kind: "agent",
      data: a,
      priority,
      badge: a.status === "blocked" ? "needs you" : a.status === "done" ? "finished" : "",
      command: "agent.focus",
      args: { terminal: a.address },
    });
  }
  const known = new Set(commands.map((c) => c.name));
  for (const [label, name, args] of ACTIONS) {
    if (!known.has(name)) continue;
    out.push({
      id: `action:${label}`,
      group: "Actions",
      name: label,
      hint: keyHint(keys, name, args),
      kind: "action",
      data: { name, args },
      command: name,
      args: args ?? {},
    });
  }
  return out;
}

/**
 * The list to draw. A query filters and ranks inside each group; an empty one
 * shows what you touched last, then the spaces — Slack's empty switcher.
 * Rows are `{ kind: "head", label }` and `{ kind: "item", item, hits }`.
 */
export function buildRows({ all, recents = [], query = "" }) {
  const rows = [];
  const addGroup = (label, entries) => {
    if (!entries.length) return;
    rows.push({ kind: "head", label });
    for (const e of entries) rows.push({ kind: "item", item: e.item, hits: e.hits });
  };
  const q = query.trim();
  if (!q) {
    const byId = new Map(all.map((i) => [i.id, i]));
    // Whoever is waiting on you goes first, the ones asking before the ones that
    // just finished, each most recently changed first. Nothing is listed twice.
    const needs = all
      .filter(waiting)
      .sort(
        (a, b) =>
          ORDER[a.data.status] - ORDER[b.data.status] || (b.data.seq ?? 0) - (a.data.seq ?? 0),
      );
    const shown = new Set(needs.map((i) => i.id));
    addGroup(
      "Waiting on you",
      needs.map((item) => ({ item, hits: [] })),
    );
    // Recents can name things that are gone: a closed tab, a quit agent.
    const recent = recents
      .map((id) => byId.get(id))
      .filter((i) => i && !shown.has(i.id))
      .slice(0, RECENT_MAX);
    recent.forEach((i) => shown.add(i.id));
    addGroup(
      "Recent",
      recent.map((item) => ({ item, hits: [] })),
    );
    addGroup(
      "Spaces",
      all.filter((i) => i.kind === "space" && !shown.has(i.id)).map((item) => ({ item, hits: [] })),
    );
    return rows;
  }
  for (const g of GROUPS) {
    const ranked = rank(
      q,
      all.filter((i) => i.group === g),
    );
    // Waiting agents keep their edge in a search: enough to win a near-tie, not
    // enough to outrank a much better match.
    ranked.sort(
      (a, b) =>
        b.score + (b.item.priority ?? 0) - (a.score + (a.item.priority ?? 0)) || a.order - b.order,
    );
    addGroup(
      g,
      ranked.map((r) => ({ item: r.item, hits: r.hits })),
    );
  }
  return rows;
}

/** Recents are places you went, not commands you ran: Slack's switcher remembers
 *  conversations, and a one-off "Split down" has no business sitting in the list. */
export const remembers = (item) => item.kind !== "action";

/** Recents after using `item`: newest first, no repeats, only ids that still exist,
 *  and nothing at all for an action. */
export function touchRecents(recents = [], item, all) {
  if (!item || !remembers(item)) return recents;
  const alive = new Set((all ?? []).map((i) => i.id));
  return [item.id, ...recents.filter((x) => x !== item.id)]
    .filter((x) => alive.has(x))
    .slice(0, RECENT_MAX);
}

/** Recents with anything that isn't a place dropped: the cleanup for a list that
 *  was written before actions were excluded. */
export function pruneRecents(recents = []) {
  return recents.filter((id) => typeof id === "string" && !id.startsWith("action:"));
}
