import assert from "node:assert/strict";
import { test } from "node:test";

import { score, rank } from "../launcher/fuzzy.js";

const hitsOf = (q, t) => score(q, t)?.hits;

test("empty query matches everything, with no highlights", () => {
  assert.deepEqual(score("", "anything"), { score: 0, hits: [] });
  assert.deepEqual(score("   ", "anything"), { score: 0, hits: [] });
});

test("no subsequence, no match", () => {
  assert.equal(score("zzz", "Tabs"), null);
  assert.equal(score("tabsx", "Tabs"), null);
});

test("a prefix beats the same letters in the middle", () => {
  assert.ok(score("tab", "Tabs").score > score("tab", "Unstable").score);
});

test("a word start beats the middle of a word", () => {
  // "do" starts the second word of "Make a done thing" but sits inside "undo".
  assert.ok(score("done", "Done thing").score > score("done", "undone thing").score);
});

test("consecutive letters beat scattered ones", () => {
  assert.ok(score("sp", "Spaces").score > score("sp", "Sandbox pane").score);
});

test("a substring beats a scattered subsequence", () => {
  assert.ok(score("spa", "space").score > score("spa", "sdfoipfa")?.score ?? 0);
});

test("case does not matter, but highlights point at the original text", () => {
  const r = score("SPA", "Spaces");
  assert.equal(r.hits.length, 3);
  assert.equal("Spaces"[r.hits[0]], "S");
  assert.deepEqual(r.hits, [0, 1, 2]);
});

test("highlights are ascending and inside the text", () => {
  const r = score("spt", "Split right");
  assert.ok(r);
  for (let i = 1; i < r.hits.length; i++) assert.ok(r.hits[i] > r.hits[i - 1]);
  assert.ok(r.hits.every((i) => i >= 0 && i < "Split right".length));
});

test("rank drops non-matches, keeps input order on ties, and puts name matches first", () => {
  const items = [
    { name: "Tabs", hint: "herdr-mods" },
    { name: "Tokens", hint: "tabs everywhere" },
    { name: "Spaces", hint: "tabs" },
    { name: "New tab", hint: "" },
    { name: "Settings", hint: "" },
  ];
  const got = rank("tab", items);
  assert.ok(!got.some((r) => r.item.name === "Settings"), 'Settings doesn\'t match "tab"');
  const names = got.map((r) => r.item.name);
  assert.equal(names[0], "Tabs", "a name prefix comes first");
  assert.deepEqual(names.slice(0, 2).sort(), ["New tab", "Tabs"], "name matches lead");
  assert.deepEqual(names.slice(2).sort(), ["Spaces", "Tokens"], "hint-only matches follow");

  const tie = rank("", items).map((r) => r.item.name);
  assert.deepEqual(
    tie,
    items.map((i) => i.name),
  );
});

test("rank returns hits only for a name match", () => {
  const [best] = rank("tabs", [
    { name: "Tabs", hint: "x" },
    { name: "x", hint: "tabs" },
  ]);
  assert.equal(best.item.name, "Tabs");
  assert.deepEqual(best.hits, [0, 1, 2, 3]);
  const [, second] = rank("tabs", [
    { name: "Tabs", hint: "x" },
    { name: "x", hint: "tabs" },
  ]);
  assert.deepEqual(second.hits, []);
});

test("a hint match still ranks below a name match of the same letters", () => {
  const items = [
    { name: "Split right", hint: "" },
    { name: "New tab", hint: "split right" },
  ];
  assert.equal(rank("split", items)[0].item.name, "Split right");
});
