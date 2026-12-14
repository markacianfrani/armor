// ⌘K: Slack's quick switcher, for Herdr. One field, one list — spaces, tabs,
// agents and the app's actions — ranked by a fuzzy match and grouped the way
// Slack groups channels, DMs and people. ↑/↓ move, ↵ runs, Esc leaves. With
// nothing typed it shows what you used last.
//
// It opens in normal mode: j/k (or the arrows) move, gg/G jump, ctrl-d/u page,
// / focuses the search field. In the field, type to filter; Esc returns to normal
// mode and a second Esc closes. What gets listed is rows.js (pure, tested); this
// file is the state and the paint.

import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { View, div, svg, image } from "gpui-kit";
import {
  agents,
  checking,
  closeOverlay,
  commands,
  keys,
  nextCommand,
  props,
  run,
  setShared,
  shared,
  spaces,
  theme,
} from "herdr";

import { buildRows, items, pruneRecents, remembers, touchRecents } from "./rows.js";

const H_HEAD = 28;
const H_ITEM = 36;
// Each row and header carries the list's side padding itself. A row in a list
// long enough to scroll is positioned absolutely, which ignores the parent's
// padding; with the padding on the list instead, scrolling rows sat 6px left of
// still ones, so the columns jumped the moment a search shortened the list.
const PAD_ROW = 14;
const RECENT_KEY = "launcher.recent";
const TILE = ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1"];

// A space's tile color, if the rest of the workspace already picked one. Reads
// shared "space.colors" (the picker fills it) and never writes it.
function tileColor(t, space) {
  const kept = shared("space.colors")?.[space.id];
  if (kept) return kept.startsWith("#") ? kept : (t[kept] ?? t.accent);
  return t[TILE[space.index % TILE.length]] ?? t.accent;
}

export default class Launcher extends View {
  init(_props, cx) {
    // The list holds the keyboard first, like vim's normal mode. `/` hands it to
    // the field; Esc hands it back. `mode` is the one source of truth.
    this.mode = "nav";
    this.input = InputState.new({ placeholder: "Jump to a space, tab, agent, or action…" });
    this.input.on("change", (_e, cx) => {
      this.at = 0;
      this.scroll = 0;
      cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.go(this.selected(), cx));
    // A click in the field is also a search, so keep the mode in sync with the
    // actual keyboard focus rather than only with the keys we handled.
    this.input.on("focus", (_e, cx) => {
      if (this.mode === "search") return;
      this.mode = "search";
      cx.notify();
    });
    this.input.on("blur", (_e, cx) => {
      if (this.mode !== "search") return;
      this.mode = "nav";
      cx.notify();
    });
    this.handle = cx.focus_handle();
    this.at = 0;
    this.scroll = 0;
    this.page = 5;
    this.gPending = false;
    if (checking()) return;
    // A list written before actions were excluded still has them in it.
    const kept = pruneRecents(shared(RECENT_KEY) ?? []);
    if (kept.length !== (shared(RECENT_KEY) ?? []).length) setShared(RECENT_KEY, kept);
    // The copy may start before it is shown; a couple of late tries land the
    // keyboard on the list rather than wherever the app's focus order left it.
    this.handle.focus();
    cx.timer.after(80, () => this.mode === "nav" && this.handle.focus());
    cx.timer.after(300, () => this.mode === "nav" && this.handle.focus());
    // ⌘K again while open closes it, the way mod.open toggles anything else.
    cx.spawn(async () => {
      for (;;) {
        const cmd = await nextCommand();
        if (typeof cmd === "string" && cmd.endsWith("close")) {
          closeOverlay(props().overlay);
          return;
        }
      }
    });
  }

  close() {
    closeOverlay(props().overlay);
  }

  all() {
    return items({ spaces: spaces(), agents: agents(), commands: commands(), keys: keys() });
  }

  rows() {
    const recents = shared(RECENT_KEY);
    return buildRows({
      all: this.all(),
      recents: Array.isArray(recents) ? recents : [],
      query: this.input.value(),
    });
  }

  selected() {
    return this.rows().filter((r) => r.kind === "item")[this.at]?.item;
  }

  go(item, cx) {
    if (!item) return;
    // Only places are remembered; running an action leaves the list alone.
    if (remembers(item))
      setShared(RECENT_KEY, touchRecents(shared(RECENT_KEY) ?? [], item, this.all()));
    this.close();
    run(item.command, item.args ?? {});
  }

  move(step, count) {
    if (!count) return;
    this.at = (this.at + step + count) % count;
  }

  startSearch(cx) {
    this.mode = "search";
    // Let this key finish going to the list before the field takes focus; then
    // select the old query so the next letters replace it.
    cx.timer.after(16, () => {
      if (this.mode !== "search") return;
      const n = this.input.value().length;
      this.input.set_selected_range({ start: 0, end: n });
      this.input.focus();
    });
    cx.stop_propagation();
    cx.notify();
  }

  focusList(cx) {
    this.handle.focus();
    // blur() hands the keyboard to the dialog first; ask again once that has
    // settled, as init does, so the list really owns the next key.
    cx.timer.after(16, () => this.mode === "nav" && this.handle.focus());
    cx.timer.after(80, () => this.mode === "nav" && this.handle.focus());
  }

  endSearch(cx) {
    this.mode = "nav";
    // InputState takes the keyboard with focus(); only blur() gives it back.
    // Focusing our handle alone leaves the field eating the next Escape.
    this.input.blur();
    this.focusList(cx);
    cx.stop_propagation();
    cx.notify();
  }

  key(e, cx, count) {
    const raw = e.key;
    const k = raw.length === 1 ? raw.toLowerCase() : raw;
    const m = e.modifiers;
    const plain = !m.control && !m.alt && !m.platform;
    if (raw !== "g") this.gPending = false;

    if (k === "escape") {
      if (this.mode === "search") return this.endSearch(cx);
      this.close();
      cx.stop_propagation();
      return;
    }
    if (this.mode === "search") {
      // The field owns printable keys. Keep the list-navigation shortcuts that
      // have always worked while filtering.
      if (k === "down" || (k === "n" && m.control)) this.move(1, count);
      else if (k === "up" || (k === "p" && m.control)) this.move(-1, count);
      else return;
      cx.stop_propagation();
      cx.notify();
      return;
    }

    if (k === "/" && plain) return this.startSearch(cx);
    if ((k === "enter" || k === "return") && plain) {
      this.go(this.selected(), cx);
      cx.stop_propagation();
      return;
    }
    if (k === "d" && m.control) this.at = Math.min(this.at + this.page, Math.max(0, count - 1));
    else if (k === "u" && m.control) this.at = Math.max(this.at - this.page, 0);
    else if (k === "j" || k === "down" || (k === "n" && m.control)) this.move(1, count);
    else if (k === "k" || k === "up" || (k === "p" && m.control)) this.move(-1, count);
    else if (k === "g" && plain) {
      if (m.shift || raw === "G") this.at = Math.max(0, count - 1);
      else if (this.gPending) this.at = 0;
      else {
        this.gPending = true;
        return;
      }
      this.gPending = false;
    } else return;
    cx.stop_propagation();
    cx.notify();
  }

  glyph(t, item) {
    if (item.kind === "space") {
      return div()
        .size(20)
        .flex_none()
        .rounded(5)
        .bg(tileColor(t, item.data))
        .flex()
        .items_center()
        .justify_center()
        .text_size(10.5)
        .font_bold()
        .text_color("#ffffff")
        .child([...item.name][0]?.toUpperCase() ?? "?");
    }
    if (item.kind === "tab") {
      return div().w(20).flex_none().text_center().text_size(13).text_color(t.dim).child("#");
    }
    if (item.kind === "agent") {
      const p = item.data.program;
      if (p?.icon) {
        return p.tint
          ? svg(p.icon).size(15).flex_none().text_color(t.foreground)
          : image(p.icon).size(15).flex_none();
      }
      return div()
        .w(20)
        .flex_none()
        .text_center()
        .text_size(11)
        .text_color(t[item.data.status] ?? t.dim)
        .child("●");
    }
    return div().w(20).flex_none().text_center().text_size(12).text_color(t.dim).child("⌘");
  }

  // The typed letters stay in the accent color, the way a quick switcher shows
  // you why a row matched. A waiting agent is bold, the way Slack draws an unread.
  name(t, item, hits) {
    const on = hits?.length ? new Set(hits) : null;
    const weight = item.priority > 0;
    if (!on) {
      return div()
        .flex_1()
        .min_w(0)
        .truncate()
        .text_color(t.foreground)
        .when(weight, (d) => d.font_semibold())
        .child(item.name);
    }
    const parts = [];
    let buf = "";
    let marked = false;
    for (let i = 0; i < item.name.length; i++) {
      const m = on.has(i);
      if (m !== marked && buf) {
        parts.push({ text: buf, m: marked });
        buf = "";
      }
      marked = m;
      buf += item.name[i];
    }
    if (buf) parts.push({ text: buf, m: marked });
    // min_w(0): a flex item won't shrink below its content unless told to, and a
    // highlighted row is several spans, so without this the hint column goes off
    // the edge instead of the name truncating.
    return h_flex()
      .flex_1()
      .min_w(0)
      .overflow_hidden()
      .text_color(t.foreground)
      .when(weight, (el) => el.font_semibold())
      .children(
        parts.map((p) =>
          div()
            .flex_none()
            .when(p.m, (d) => d.text_color(t.accent))
            .child(p.text),
        ),
      );
  }

  render(cx) {
    const t = theme();
    const rows = this.rows();
    const pickable = rows.filter((r) => r.kind === "item");
    if (this.at >= pickable.length) this.at = Math.max(0, pickable.length - 1);
    // The row, not the item: `pickable` holds rows, and the row is what gets drawn.
    const sel = pickable[this.at]?.item;

    const heights = rows.map((r) => (r.kind === "head" ? H_HEAD : H_ITEM));
    const tops = [];
    let total = 0;
    rows.forEach((_r, i) => {
      tops.push(total);
      total += heights[i];
    });
    const area = this.listHeight ?? total;
    const height = Math.max(H_ITEM * 3, area);
    this.page = Math.max(1, Math.floor(height / H_ITEM) - 1);
    const scrolls = total > height;
    const maxScroll = Math.max(0, total - height);
    this.scroll = Math.max(0, Math.min(this.scroll, maxScroll));
    // Keep the selected row in view, moving no further than it takes.
    const si = rows.findIndex((r) => r.kind === "item" && r.item === sel);
    if (si >= 0) {
      if (tops[si] < this.scroll) this.scroll = tops[si];
      if (tops[si] + heights[si] > this.scroll + height)
        this.scroll = tops[si] + heights[si] - height;
    }
    const topOf = (item) => tops[rows.findIndex((r) => r.kind === "item" && r.item === item)];

    const row = (r) => {
      if (r.kind === "head") {
        return h_flex()
          .px(PAD_ROW)
          .h(H_HEAD)
          .items_center()
          .text_size(10.5)
          .font_semibold()
          .text_color(t.dim)
          .child(r.label.toUpperCase());
      }
      const item = r.item;
      const on = item === sel;
      return (
        h_flex()
          .id(`ln-${item.id}`)
          .px(PAD_ROW)
          .h(H_ITEM)
          .gap(10)
          .items_center()
          // Rows are dense and touch: a radius here reads as a bubble, not a
          // corner. Keep the rounding on the dialog, glyphs and badges instead.
          .text_size(13.5)
          .cursor_pointer()
          .when(on, (el) => el.bg(t.selection))
          .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
          .on_click((_e, cx) => this.go(item, cx))
          .child(this.glyph(t, item))
          .child(this.name(t, item, r.hits))
          .when(Boolean(item.badge), (el) =>
            el.child(
              div()
                .flex_none()
                .rounded(4)
                .px(5)
                .py(1)
                .text_size(10)
                .text_color(t[item.data.status] ?? t.dim)
                .child(item.badge),
            ),
          )
          .when(Boolean(item.hint), (el) =>
            el.child(
              div()
                .flex_none()
                .text_size(11.5)
                .text_color(on ? t.muted : t.dim)
                .child(item.hint),
            ),
          )
      );
    };

    const place = (el, i) =>
      scrolls
        ? el
            .absolute()
            .left(0)
            .right(0)
            .top(tops[i] - this.scroll)
            .bottom(height - (tops[i] + heights[i] - this.scroll))
        : el;
    const visible = (i) =>
      !scrolls || (tops[i] + heights[i] > this.scroll && tops[i] < this.scroll + height);

    return (
      v_flex()
        .id("launcher")
        .track_focus(this.handle)
        .size_full()
        .min_h(0)
        // Herdr's dialog frame rounds its own background, and this surface used to
        // paint a second, square one over it. Clip to the same corner so the edge
        // is one clean curve instead of two anti-aliased shapes fighting.
        .rounded(12)
        .overflow_hidden()
        .bg(t.popover)
        .on_key_down((e, cx) => this.key(e, cx, pickable.length))
        .child(
          h_flex()
            .h(52)
            .flex_none()
            .px(14)
            .gap(10)
            .items_center()
            .border_b(1)
            .border_color(t.border)
            .child(svg("mods/workspace-chrome/search.svg").size(16).flex_none().text_color(t.dim))
            .child(Input.new(this.input).flex_1().h_full().text_size(15).text_color(t.foreground))
            .when(this.mode === "nav", (el) =>
              el.child(
                div()
                  .id("ln-slash")
                  .flex_none()
                  .px(6)
                  .py(2)
                  .rounded(5)
                  .text_size(10.5)
                  .text_color(t.dim)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover).text_color(t.foreground))
                  .on_click((_e, cx) => this.startSearch(cx))
                  .child("/"),
              ),
            )
            .child(
              div()
                .id("ln-esc")
                .flex_none()
                .px(6)
                .py(2)
                .rounded(5)
                .text_size(10.5)
                .text_color(t.dim)
                .cursor_pointer()
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .on_click((_e, cx) => (this.mode === "search" ? this.endSearch(cx) : this.close()))
                .child("esc"),
            ),
        )
        .child(
          v_flex()
            .id("ln-list")
            .flex_1()
            .min_h(0)
            .overflow_hidden()
            .on_size_change((size, cx) => {
              this.listHeight = size.height;
              cx.notify();
            })
            .on_scroll_wheel((e, cx) => {
              if (!scrolls) return;
              this.scroll = Math.max(0, Math.min(this.scroll - e.delta.y, maxScroll));
              // The selection follows the wheel, so the next frame doesn't scroll back to it.
              while (this.at < pickable.length - 1 && topOf(pickable[this.at]) < this.scroll)
                this.at++;
              while (this.at > 0 && topOf(pickable[this.at]) + H_ITEM > this.scroll + height)
                this.at--;
              cx.notify();
            })
            .when(!pickable.length, (el) =>
              el
                .items_center()
                .justify_center()
                .child(
                  div()
                    .text_size(12.5)
                    .text_color(t.dim)
                    .child(`No matches for “${this.input.value().trim()}”`),
                ),
            )
            .children(rows.map((r, i) => (visible(i) ? place(row(r), i) : null)).filter(Boolean)),
        )
        .child(
          h_flex()
            .h(30)
            .flex_none()
            .px(14)
            .items_center()
            .justify_between()
            .border_t(1)
            .border_color(t.border)
            .text_size(11)
            .text_color(t.dim)
            .child(
              div().child(
                this.mode === "search"
                  ? "↑↓ move · enter open · esc normal"
                  : "j/k move · / search · enter open · esc close",
              ),
            )
            .child(div().child(pickable.length ? String(pickable.length) : "")),
        )
    );
  }
}
