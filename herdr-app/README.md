# herdr-app — Herdr app extensions

Herdr app mods, kept here with the rest of my agent config so `armor update`
refreshes installed copies along with everything else. Each subfolder is one
mod: its own `main.js`, `mod.json`, and (if it has keys) `keys.json`.

| Mod                            | What it does                                                                                           | Keys         |
| ------------------------------ | ------------------------------------------------------------------------------------------------------ | ------------ |
| [launcher](launcher/README.md) | Slack's ⌘K quick switcher: spaces, tabs, agents and actions, with whoever is waiting on you at the top | `Ctrl+K` (Linux) or `⌘K` (macOS) |
| [prefix](prefix/README.md)     | The old Herdr TUI / tmux prefix: `Ctrl+Space`, then one key                                            | `Ctrl+Space` |

## How they get installed

`~/.config/herdr-app/mods/<name>/` holds copies, never symlinks: Herdr doesn't
reload a mod through a symlink when its files change. Each installed copy gets a
`.personal-mods-source` marker naming the folder it came from, so
`herdr-mods.sh` knows which installed copies it is allowed to touch.

```sh
herdr-mods.sh                  # list the mods here, and which are installed
herdr-mods.sh launcher          # copy it in, bind its keys, herdr-app check
herdr-mods.sh launcher --update # refresh an installed copy from here
herdr-mods.sh launcher --force # take over a key something else already has
herdr-mods.sh --remove launcher # unbind its keys, then delete it
herdr-mods.sh --sync            # install any missing mod and refresh the rest
```

`armor update` runs `--sync` after pulling, so one command brings a fresh
machine up and keeps an existing one current: a mod with no installed copy gets
installed, an installed one gets refreshed, and a copy installed from somewhere
else is left alone. Keys are merged into `~/.config/herdr-app/keys.json` by
`scripts/keys.py`, which backs the file up first and refuses to clobber a key
bound to something else unless you pass `--force`. Both mods are
`"place": "none"`: they open as overlays, so there is nothing to add to a layout.

## Tests

The pure parts (matching, grouping, recents) run under Node, no app needed:

```sh
node --test test/*.test.mjs
```
