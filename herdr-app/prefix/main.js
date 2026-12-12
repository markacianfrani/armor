// Ctrl+Space prefix — the old Herdr TUI / tmux-style prefix, as an app mod.
// Ctrl+Space opens this hint, the next key acts. Repeatable actions keep the
// hint open 500 ms so the same key repeats (Ctrl+Space, N, N walks spaces).
// ? lists every binding, Esc cancels, Ctrl+Space twice sends a literal
// Ctrl+Space to the focused terminal. Binds mirror the TUI config.toml this
// machine used (~/.config/herdr/config.toml, prefix = "ctrl+space").

import { v_flex, h_flex } from "gpui-base";
import { View, div } from "gpui-kit";
import { props, run, hc, focused, theme, closeOverlay, nextCommand, checking } from "herdr";

const PREFIX_LABEL = "Ctrl+Space";
const PREFIX_CHORD = "ctrl-space";
const REPEAT_MS = 500;

// [key, label, command, args, repeatable] — keys are typed characters
// (key_char), so "W" means shift+w.
const BINDINGS = [
  ["c", "New tab", "tab.new", {}, false],
  ["r", "Rename tab", "tab.rename", {}, false],
  ["k", "Close tab", "tab.close", { confirmed: true }, false],
  ["n", "Next tab", "tab.next", {}, true],
  ["p", "Previous tab", "tab.prev", {}, true],
  ["v", "Split right", "pane.split", { direction: "right" }, false],
  ["h", "Split down", "pane.split", { direction: "down" }, false],
  ["x", "Close pane", "pane.close", {}, false],
  ["z", "Zoom pane", "pane.zoom", {}, false],
  ["[", "Search scrollback", "terminal.search", {}, false],
  ["a", "Next agent", "agent.next", {}, true],
  ["W", "Previous agent", "agent.prev", {}, true],
  ["C", "New space", "space.new", {}, false],
  ["R", "Rename space", "space.rename", {}, false],
  ["K", "Close space", "space.close", { confirmed: true }, false],
  ["P", "Previous space", "space.prev", {}, true],
  ["N", "Next space", "space.next", {}, true],
  ["d", "Minimize window (detach)", "window.minimize", {}, false],
];

// Bonus beyond the old TUI binds: arrows focus panes (the TUI used
// ctrl+alt+arrows outside the prefix; those still work as direct keys).
const ARROWS = [
  ["left", "Focus pane left", "pane.go", { direction: "left" }, true],
  ["down", "Focus pane down", "pane.go", { direction: "down" }, true],
  ["up", "Focus pane up", "pane.go", { direction: "up" }, true],
  ["right", "Focus pane right", "pane.go", { direction: "right" }, true],
];

function digitBinds() {
  const rows = [];
  for (let i = 1; i <= 9; i++)
    rows.push([String(i), `Tab ${i}`, "tab.select", { index: i }, false]);
  rows.push(["0", "Tab 10", "tab.select", { index: 10 }, false]);
  return rows;
}

export default class Prefix extends View {
  init(_props, cx) {
    this.full = false;
    this.repeating = false;
    this.gen = 0;
    this.handle = null;
    if (checking()) return;
    this.handle = cx.focus_handle();
    this.handle.focus();
    cx.timer.after(150, () => this.handle?.focus());
    // mod-scoped keys.json bindings (mod:prefix) arrive here. Used for the
    // double prefix: keys.json routes the second Ctrl+Space to send-prefix
    // instead of toggling this overlay closed.
    cx.spawn(async () => {
      for (;;) {
        const cmd = await nextCommand();
        if (typeof cmd === "string" && cmd.endsWith("send-prefix")) this.sendPrefix();
      }
    });
  }

  close() {
    closeOverlay(props().overlay);
  }

  entries() {
    const list = this.full ? [...digitBinds(), ...ARROWS, ...BINDINGS] : BINDINGS;
    return list;
  }

  sendPrefix() {
    const f = focused();
    this.close();
    if (f?.terminal) hc(["keys", f.terminal, PREFIX_CHORD]);
  }

  fire(entry, cx) {
    const [, , command, args, repeatable] = entry;
    if (repeatable) {
      run(command, args);
      this.repeating = true;
      const gen = ++this.gen;
      cx.timer.after(REPEAT_MS, () => {
        if (this.gen === gen) this.close();
      });
      cx.notify();
    } else {
      this.close();
      run(command, args);
    }
  }

  onKey(e, cx) {
    cx.stop_propagation();
    if (e.keystroke === PREFIX_CHORD) return this.sendPrefix();
    if (e.key === "escape") return this.close();
    if (e.key_char === "?" || e.key === "?") {
      this.full = !this.full;
      this.repeating = false;
      this.gen++; // cancel a pending repeat close
      cx.notify();
      return;
    }
    if (e.modifiers.control || e.modifiers.alt || e.modifiers.cmd) return this.close();
    const arrow = ARROWS.find(([k]) => k === e.key);
    if (arrow) return this.fire(arrow, cx);
    const ch = e.key_char;
    if (ch && ch >= "0" && ch <= "9") {
      const entry = digitBinds().find(([k]) => k === ch);
      return this.fire(entry, cx);
    }
    const b = BINDINGS.find(([k]) => k === ch);
    if (b) return this.fire(b, cx);
    // Unbound key: after the initial prefix just dismiss. During the repeat
    // window a simple key goes to the now-focused terminal.
    if (this.repeating && ch && ch.length === 1 && ch.charCodeAt(0) < 128) {
      const f = focused();
      this.close();
      if (f?.terminal) hc(["keys", f.terminal, ch]);
      return;
    }
    this.close();
  }

  render(cx) {
    const t = theme();
    let root = div()
      .id("prefix-hint")
      .on_key_down((e, cx2) => this.onKey(e, cx2));
    if (this.handle) root = root.track_focus(this.handle);
    return root
      .bg(t.popover)
      .border(1)
      .border_color(t.border)
      .rounded(8)
      .p(14)
      .size_full()
      .child(
        v_flex()
          .gap(8)
          .size_full()
          .children([
            h_flex()
              .gap(8)
              .text_size(13)
              .child(
                div()
                  .text_color(t.accent)
                  .child(this.repeating ? "Repeat" : PREFIX_LABEL),
              )
              .child(
                div()
                  .text_color(t.foreground)
                  .child(
                    this.repeating
                      ? `· ${REPEAT_MS} ms to repeat the same key`
                      : "· waiting for a key",
                  ),
              ),
            div()
              .text_size(11)
              .text_color(t.dim)
              .child("Esc cancel · Ctrl+Space twice sends a literal Ctrl+Space"),
            v_flex()
              .gap(6)
              .mt(4)
              .text_size(12)
              .children(
                this.entries().map((entry) =>
                  h_flex()
                    .id(`prefix-${entry[0]}`)
                    .gap(10)
                    .hover((s) => s.bg(t.raised))
                    .on_click(() => this.fire(entry, cx))
                    .child(div().text_color(t.accent).child(entry[0]))
                    .child(div().text_color(t.foreground).child(entry[1]))
                    .child(
                      entry[4]
                        ? div().text_color(t.dim).child("repeat")
                        : div().text_color(t.dim).child(""),
                    ),
                ),
              ),
            div()
              .mt(4)
              .text_size(11)
              .text_color(t.dim)
              .child(
                this.full
                  ? "0–9 tabs (0 = 10) · arrows focus panes · ? short list"
                  : "0–9 tabs (0 = 10) · arrows focus panes · ? all bindings",
              ),
          ]),
      );
  }
}
