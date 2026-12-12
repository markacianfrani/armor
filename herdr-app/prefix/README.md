# prefix — a tmux-style prefix for the Herdr app

One Ctrl+Space, then one key. The old Herdr TUI prefix (`prefix = "ctrl+space"` in
`~/.config/herdr/config.toml`), rebuilt as an app mod: Ctrl+Space opens a hint
overlay, the next key acts.

Personal setup, not Kin's. Extracted out of the `den` dotfiles
(`home/.config/herdr-app/mods/prefix`) so it can be installed on its own.

## What you see

A popup at the top of the window — same spot the `Go to…` picker uses, no dimming: the
prefix name, then one row per binding (`key · what it does · repeatable?`). `?` toggles
the full list (tabs 0–9, arrows).

## How it behaves

- **Ctrl+Space** opens it; one more key acts and closes it.
- **Repeatable** actions (`n`, `p`, `N`, `P`, `a`, `W`, digits, arrows) stay open for
  500 ms, so `Ctrl+Space n n n` walks tabs. During that window a plain key goes to
  the focused terminal instead.
- **Ctrl+Space twice** sends a literal Ctrl+Space to the focused terminal.
- **Esc** or any unbound key cancels. **?** lists everything.

| Key       | Action              |     | Key          | Action                   |
| --------- | ------------------- | --- | ------------ | ------------------------ |
| `c`       | New tab             |     | `C`          | New space                |
| `r`       | Rename tab          |     | `R`          | Rename space             |
| `k`       | Close tab           |     | `K`          | Close space              |
| `n` / `p` | Next / previous tab |     | `N` / `P`    | Next / previous space    |
| `v` / `h` | Split right / down  |     | `1`–`9`, `0` | Tab 1–9, 10              |
| `x`       | Close pane          |     | `←↓↑→`       | Focus pane that way      |
| `z`       | Zoom pane           |     | `a` / `W`    | Next / previous agent    |
| `[`       | Search scrollback   |     | `d`          | Minimize window (detach) |

## Built from

`mods/prefix` shape: `main.js` (`View` from `gpui-kit`, `run`/`focused`/`hc`/
`nextCommand` from `herdr`) and `mod.json` (`"place": "none"`, so it only exists as a
popup — nothing to place in a layout). Keys live in `keys.json` here and are merged
into Herdr's `keys.json` by `install.sh`.

## Install

```sh
./install.sh prefix            # from the repo root: copy, bind Ctrl+Space, check
./install.sh prefix --force    # take over Ctrl+Space if something else already has it
./install.sh prefix --update   # refresh the installed copy after an edit
./install.sh --remove prefix   # unbind and delete
```

`install.sh` backs up `keys.json` first (to `~/.config/herdr-app/.herdr-mods-backups/`),
refuses to touch a `mods/prefix` it didn't install, and bumps `keys.json`'s mtime so
Herdr picks the binding up without a restart.

## Watch out

- Ctrl+Space comes out of the terminal: in bash/readline that is `set-mark`.
  Everything else stays untouched — the mod binds nothing besides Ctrl+Space.
- `mod.json`'s `"overlay": {"kind": "popup", "at": "top", "offset": 64, ...}` is the
  dotfiles spec and Herdr 0.1.16 honours it, even though `herdr.d.ts` only documents
  `at: "pointer" | {x, y}` for `openOverlay` — the JS type lags the `mod.json` reader.
  A centered `"kind": "dialog"` with the same width/height works too if you want it
  dimmed and dead-centre.
- Don't judge a just-installed mod by one screenshot. The first time I opened the popup
  after installing, `status` listed the overlay but the frame drew nothing; the same spec
  opened fine a minute later. Re-open and shoot again before changing anything.
- `mod:prefix` in `keys.json` is what makes the second Ctrl+Space reach the mod as
  `prefix.send-prefix` instead of closing the overlay.
- A mod's keys only work once its folder exists: install the mod, then save
  `keys.json` (or restart Herdr). `install.sh` does it in that order.

## Done when

`herdr-app check ~/.config/herdr-app/mods/prefix` exits 0, `herdr-app status` reports no
errors, and Ctrl+Space shows the hint in the running window.
