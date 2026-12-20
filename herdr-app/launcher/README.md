# launcher — Slack's ⌘K quick switcher, for the Herdr app

One field, one list. Ctrl+K opens it, you type a few letters, ↵ goes there. Spaces,
tabs, agents and the app's actions, grouped the way Slack groups channels, DMs
and people — and whoever is waiting on you sits at the top, like an unread thread.

Personal setup.

## What you see

A card in the middle of the window, dimming what's behind it:

```
┌──────────────────────────────────────────────────────────┐
│  ⌕  Jump to a space, tab, agent, or action…          esc │
├──────────────────────────────────────────────────────────┤
│  WAITING ON YOU                                          │
│  π  review the diff        needs you   api               │
│  π  fix the flaky test     finished    web               │
│  RECENT                                                  │
│  #  fix login                          api               │
│  SPACES                                                  │
│  P  parkinglot                                           │
│  C  docs                               main              │
├──────────────────────────────────────────────────────────┤
│  ↑↓ move · ↵ open · esc close                          7 │
└──────────────────────────────────────────────────────────┘
```

- **Waiting on you** — agents that are `blocked` (asked you something) or `done`
  (finished while you were elsewhere), asking first, then most recently changed.
  Bold name, colored badge, exactly like an unread thread in Slack's switcher.
- **Recent** — the last 8 things you jumped to, newest first. Nothing is listed twice.
- **Spaces** — every space, with its branch (or machine, for a remote one).
- Typing replaces all of that with ranked results in group order: Spaces, Tabs,
  Agents, Actions. Matched letters are highlighted in the accent color; the right
  column shows the space a tab lives in, an agent's status, or an action's key.

## How it behaves

- **Ctrl+K** opens it; **Ctrl+K** again closes it. It opens in normal mode, with the list
  holding the keyboard.
- **j/k** (or **↑/↓**/**⌃N/⌃P**) move; the selection wraps. **gg**/**G** jump to
  the top/bottom, and **⌃D/⌃U** page. The wheel scrolls and drags the selection
  with it.
- **/** focuses the search field. Type to filter, **↵** runs the selected row,
  and **Esc** goes back to normal mode; a second **Esc** closes. Clicking the
  `/` hint or the field also starts a search.
- Clicking a row runs it. Clicking outside closes the card.
- A waiting agent keeps a small edge in a search — enough to win a near-tie, never
  enough to outrank a much better match.
- Actions are a curated list (new tab/space, splits, zoom, search, rename, next/prev,
  sidebar, layout, settings, help, palette, zoom, minimize), filtered to the commands
  this Herdr actually has, so a row is never a dead end.

## Built from

`mods/launcher`: `main.js` (state + paint), `rows.js` (what gets listed — pure),
`fuzzy.js` (the matcher — pure), `mod.json` (`"place": "none"`, a 680×460 dialog),
`keys.json` (⌘K on macOS, Ctrl+K on Linux — see the per-OS keys files below) → `mod.open:launcher`, and `mod:launcher` `Ctrl+K`/`⌘K` → `launcher.close`.
The root clips its own popover surface to a 12px radius so its edge doesn't fight
the dialog frame's rounded corner.

On Linux there is no Cmd key: `cmd-` maps to Super, which the window manager
usually owns (Omarchy's Super+K opens its keybinding menu, for one). So the mod
ships `keys.linux.json` binding Ctrl+K instead — `herdr-mods.sh` picks
`keys.<os>.json` over `keys.json` when one matches `uname -s`, and the terminal
section entry is what keeps readline from eating the chord.

The two pure modules are tested without a running app:

```sh
node --test test/*.test.mjs     # 28 tests: scoring, grouping, recents, waiting-on-you, key hints
```

## Install

```sh
./herdr-mods.sh launcher          # from the repo root: copy, bind the keys, herdr-app check
./herdr-mods.sh launcher --force  # take the key over if something else already has it
./herdr-mods.sh --remove launcher # unbind and delete
```

## Watch out

- Ctrl+K is taken from the terminal: it no longer reaches a program that wanted it
  (iTerm-style "clear", for one). Everything else is untouched.
- Recents live in Herdr's shared state (`launcher.recent`), so they survive a
  restart and are shared by every window.
- The space tiles read `space.colors` from shared state (the picker fills it) and
  never write it, so the launcher and the picker agree on colors.
- `herdr-app check` renders the mod once with an empty field; a passing check does
  not prove the list looks right. Open it and look.

## Done when

`herdr-app check ~/.config/herdr-app/mods/launcher` exits 0, `herdr-app status`
reports no errors, Ctrl+K opens the card, and a blocked agent shows up under
**Waiting on you**.
