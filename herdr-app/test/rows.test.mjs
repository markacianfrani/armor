import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildRows,
  items,
  keyHint,
  pruneRecents,
  remembers,
  touchRecents,
  ACTIONS,
} from "../launcher/rows.js";

const space = (id, name, extra = {}) => ({
  id,
  index: 0,
  name,
  branch: null,
  machine: null,
  active: false,
  tabs: [],
  ...extra,
});
const tab = (id, name) => ({ id, name, index: 1, active: false });
const agent = (address, title, extra = {}) => ({
  address,
  title,
  space_name: "api",
  status: "idle",
  program: { name: "pi", icon: null },
  ...extra,
});

const SPACES = [
  space("s1", "api", { branch: "main", tabs: [tab("t1", "fix login"), tab("t2", "2")] }),
  space("s2", "web", { machine: "vps" }),
];
const AGENTS = [agent("t9", "review the diff")];
const COMMANDS = [
  { name: "tab.new" },
  { name: "tab.next" },
  { name: "space.new" },
  { name: "space.next" },
  { name: "pane.split" },
  { name: "agent.next" },
  { name: "app.settings" },
];
const KEYS = [
  { section: "global", keys: "cmd-d", action: "pane.split:right" },
  { section: "global", keys: "cmd-t", action: "tab.new" },
];

const all = items({ spaces: SPACES, agents: AGENTS, commands: COMMANDS, keys: KEYS });
const labels = (rows) => rows.map((r) => (r.kind === "head" ? `#${r.label}` : r.item.name));

test("items carry the command ↵ will run", () => {
  const byId = Object.fromEntries(all.map((i) => [i.id, i]));
  assert.deepEqual(byId["space:s1"].args, { id: "s1" });
  assert.equal(byId["space:s1"].command, "space.select");
  assert.deepEqual(byId["tab:t1"].args, { id: "t1" });
  assert.equal(byId["agent:t9"].command, "agent.focus");
  assert.deepEqual(byId["agent:t9"].args, { terminal: "t9" });
  assert.equal(byId["action:New tab"].command, "tab.new");
  assert.deepEqual(byId["action:Split right"].args, { direction: "right" });
});

test("tabs hang off their space, and a tab's hint is its space", () => {
  const t1 = all.find((i) => i.id === "tab:t1");
  assert.equal(t1.group, "Tabs");
  assert.equal(t1.hint, "api");
  assert.equal(all.find((i) => i.id === "space:s2").hint, "vps");
  assert.equal(all.find((i) => i.id === "space:s1").hint, "main");
});

test("only actions this Herdr has survive, and they show their key", () => {
  const actions = all.filter((i) => i.kind === "action");
  // Curated rows whose command is not in `commands()` are gone: no dead ends.
  assert.deepEqual(
    actions.map((a) => a.name),
    [
      "New tab",
      "New space",
      "Split right",
      "Split down",
      "Next tab",
      "Next space",
      "Next agent",
      "Settings",
    ],
  );
  assert.equal(actions.find((a) => a.name === "New tab").hint, "⌘T");
  assert.equal(actions.find((a) => a.name === "Split right").hint, "⌘D");
  assert.equal(actions.find((a) => a.name === "Split down").hint, "");
});

test("keyHint ignores keys for the same command with another value", () => {
  assert.equal(keyHint(KEYS, "pane.split", { direction: "down" }), "");
  assert.equal(keyHint(KEYS, "pane.split", { direction: "right" }), "⌘D");
  assert.equal(keyHint([], "tab.new"), "", "unbound is empty, not a crash");
});

test("keyHint reads like a shortcut, not a config file", () => {
  const k = (keys, action) => [{ section: "global", keys, action }];
  assert.equal(
    keyHint(k("alt-shift-enter", "pane.split:down"), "pane.split", { direction: "down" }),
    "⌥⇧ENTER",
  );
  assert.equal(keyHint(k("cmd-shift-]", "tab.next"), "tab.next"), "⌘⇧]");
  assert.equal(keyHint(k("f2", "tab.rename"), "tab.rename"), "F2");
  assert.equal(keyHint(k("ctrl-pageup", "tab.prev"), "tab.prev"), "⌃pgup");
});

test("an empty query lists recents, then spaces — nothing else", () => {
  const rows = buildRows({ all, recents: [], query: "" });
  assert.deepEqual(labels(rows), ["#Spaces", "api", "web"]);
  // A recent space is not repeated under Spaces: each row shows up once.
  const withRecent = buildRows({ all, recents: ["tab:t1", "space:s2"], query: "" });
  assert.deepEqual(labels(withRecent), ["#Recent", "fix login", "web", "#Spaces", "api"]);
});

test("recents drop what is gone, and never repeat", () => {
  const rows = buildRows({ all, recents: ["tab:gone", "tab:t1", "tab:t1"], query: "" });
  assert.deepEqual(labels(rows).slice(0, 2), ["#Recent", "fix login"]);
});

test("a query groups results in group order and skips empty groups", () => {
  assert.deepEqual(labels(buildRows({ all, recents: [], query: "web" })), ["#Spaces", "web"]);
  assert.deepEqual(labels(buildRows({ all, recents: [], query: "new" })), [
    "#Actions",
    "New tab",
    "New space",
  ]);
  // A row matches on its hint too, so a query can pull in a group you didn't type.
  assert.deepEqual(labels(buildRows({ all, recents: [], query: "fix" })), ["#Tabs", "fix login"]);
});

test("highlights land on the name, and a hit-free row has none", () => {
  const rows = buildRows({ all, recents: [], query: "split" });
  const item = rows.find((r) => r.kind === "item");
  assert.deepEqual(item.hits, [0, 1, 2, 3, 4]);
});

// --- what's waiting on you, Slack's unread-thread trick -------------------
const WAITING = [
  agent("t1", "old finished", { status: "done", seq: 3 }),
  agent("t2", "asks a question", { status: "blocked", seq: 1 }),
  agent("t3", "new finished", { status: "done", seq: 9 }),
  agent("t4", "still working", { status: "working", seq: 99 }),
];
const waitingAll = items({ spaces: SPACES, agents: WAITING, commands: COMMANDS, keys: KEYS });

function bucket(rows, label) {
  const out = [];
  let on = false;
  for (const r of rows) {
    if (r.kind === "head") on = r.label === label;
    else if (on) out.push(r.item.name);
  }
  return out;
}

test("waiting agents come first, asking before finished, newest first", () => {
  const rows = buildRows({ all: waitingAll, recents: [], query: "" });
  assert.equal(rows[0].label, "Waiting on you");
  assert.deepEqual(bucket(rows, "Waiting on you"), [
    "asks a question",
    "new finished",
    "old finished",
  ]);
  assert.ok(
    !bucket(rows, "Waiting on you").includes("still working"),
    "working is not waiting on you",
  );
});

test("a waiting agent that is also recent is listed once", () => {
  const rows = buildRows({ all: waitingAll, recents: ["agent:t2", "tab:t1"], query: "" });
  assert.deepEqual(bucket(rows, "Recent"), ["fix login"], "t2 is already in Waiting on you");
  assert.equal(rows.filter((r) => r.kind === "item" && r.item.id === "agent:t2").length, 1);
});

test("waiting agents carry a badge and a plain hint", () => {
  const blocked = waitingAll.find((i) => i.data.status === "blocked");
  assert.equal(blocked.badge, "needs you");
  assert.equal(blocked.hint, "api", "the badge says why; the hint says where");
  assert.equal(waitingAll.find((i) => i.data.status === "working").badge, "");
});

test("a search keeps waiting agents in front of an equal match", () => {
  const twins = [
    agent("t1", "review diff", { status: "working", seq: 1 }),
    agent("t2", "review diff", { status: "blocked", seq: 1 }),
  ];
  const twinAll = items({ agents: twins, spaces: [], commands: [], keys: [] });
  const rows = buildRows({ all: twinAll, recents: [], query: "review" });
  assert.deepEqual(bucket(rows, "Agents"), ["review diff", "review diff"]);
  assert.equal(rows.find((r) => r.kind === "item").item.data.status, "blocked");
});

test("a search never lets a waiting agent outrank a much better match", () => {
  const noisy = items({
    agents: [agent("t1", "zzz", { status: "blocked" })],
    spaces: [],
    commands: COMMANDS,
    keys: [],
  });
  const rows = buildRows({ all: noisy, recents: [], query: "settings" });
  assert.deepEqual(bucket(rows, "Actions"), ["Settings"]);
  assert.ok(!bucket(rows, "Agents")?.includes("zzz"));
});

test("touchRecents moves the used item to the front and keeps only live ids", () => {
  const byId = Object.fromEntries(all.map((i) => [i.id, i]));
  assert.deepEqual(touchRecents(["tab:t1", "space:s1"], byId["space:s1"], all), [
    "space:s1",
    "tab:t1",
  ]);
  assert.deepEqual(touchRecents([], byId["tab:gone"], all), [], "a gone id is not remembered");
  assert.equal(touchRecents([], byId["space:s1"], all).length, 1);
});

test("running an action is not remembered as a recent", () => {
  const byId = Object.fromEntries(all.map((i) => [i.id, i]));
  const split = byId["action:Split right"];
  assert.equal(remembers(split), false);
  assert.deepEqual(touchRecents(["tab:t1"], split, all), ["tab:t1"], "the list is untouched");
  assert.equal(remembers(byId["tab:t1"]), true);
});

test("pruneRecents drops actions a older list still carries", () => {
  assert.deepEqual(pruneRecents(["agent:t9", "action:Split down", "tab:t1"]), [
    "agent:t9",
    "tab:t1",
  ]);
  assert.deepEqual(pruneRecents([]), []);
});

test("recents cap at 8", () => {
  const many = items({
    spaces: Array.from({ length: 12 }, (_, i) => space(`s${i}`, `s${i}`)),
    agents: [],
    commands: [],
    keys: [],
  });
  const ids = many.map((i) => i.id);
  const byId = Object.fromEntries(many.map((i) => [i.id, i]));
  let recents = [];
  for (const id of ids) recents = touchRecents(recents, byId[id], many);
  assert.equal(recents.length, 8);
  assert.equal(recents[0], ids.at(-1));
});

test("every curated action is a real Herdr command name shape", () => {
  for (const [label, name] of ACTIONS) {
    assert.match(name, /^[a-z_]+\.[a-z_]+$/, `${label} → ${name}`);
  }
});
