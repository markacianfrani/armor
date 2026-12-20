#!/usr/bin/env bash
# Herdr app mods: install, refresh, remove. Lives in the armor repo so
# `armor update` can install and resync installed copies; the same script drives both.
#
#   herdr-mods.sh                  list the mods here and what's installed
#   herdr-mods.sh <mod>            copy it into ~/.config/herdr-app/mods, bind its keys, check it
#        --force                  ...taking over a key something else already has
#   herdr-mods.sh <mod> --update   refresh an installed copy from here
#   herdr-mods.sh --remove <mod>   unbind its keys, then delete it
#   herdr-mods.sh --sync           install any missing mod and refresh the rest
#
# Installs are copies, not symlinks: Herdr doesn't reload a mod through a symlink
# when its files change, so --sync (or --update) is how an edit lands. Keys go into
# Herdr's keys.json through scripts/keys.py, which backs the file up first.
# HERDR_APP_HOME selects another Herdr home.
set -euo pipefail

# Resolve through symlinks, so an installed copy's .personal-mods-source marker
# and the "is this ours" check agree on one canonical path no matter how we
# were invoked (directly, through armor herdr, or through a PATH link).
resolve_self() {
  local source="$1" source_dir
  while [ -L "$source" ]; do
    source_dir="$(cd -P "$(dirname "$source")" >/dev/null 2>&1 && pwd)"
    source="$(readlink "$source")"
    case "$source" in
      /*) source="$source" ;;
      *) source="$source_dir/$source" ;;
    esac
  done
  printf '%s\n' "$source"
}

SELF="$(resolve_self "${BASH_SOURCE[0]:-$0}")"
# This script lives at <source>/herdr-app/herdr-mods.sh, so the mods root is
# its own directory, one level up from the repo's scripts and bin.
HERE="$(cd "$(dirname "$SELF")" >/dev/null 2>&1 && pwd)"
HOME_DIR="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
MODS="$HOME_DIR/mods"
KEYS="$HOME_DIR/keys.json"
MARK=".personal-mods-source"   # written into installed copies, so we know which are ours
TOOL="$HERE/scripts/keys.py"

# A mod can override its keys per OS: keys.<os>.json next to keys.json. Herdr on
# Linux has no Cmd key (cmd- maps to Super, which the window manager usually
# owns), so a mod written for ⌘K can bind Ctrl+K there instead. Darwin keeps
# the plain keys.json.
OS="$(uname -s | tr '[:upper:]' '[:lower:]')"
keys_file() {  # keys_file <mod>: the per-OS keys file, or none
  local f="$HERE/$1/keys.$OS.json"
  [ -f "$f" ] && { printf '%s\n' "$f"; return 0; }
  [ -f "$HERE/$1/keys.json" ] && printf '%s\n' "$HERE/$1/keys.json"
  return 0
}

die() { echo "$*" >&2; exit 1; }
mods() { for d in "$HERE"/*/; do [ -f "$d/main.js" ] && basename "$d"; done; return 0; }
# An installed copy is ours when the marker it carries names a source that was
# this folder. If the recorded source has since moved (the repo was renamed or
# relocated), the marker path is gone: treat the copy as ours and rebind on the
# next sync. Only a marker naming some other surviving source is refused.
owns() {
  local mark="$MODS/$1/$MARK" recorded
  [ -f "$mark" ] || return 1
  recorded="$(cat "$mark" 2>/dev/null || true)"
  [ "$recorded" = "$HERE/$1" ] && return 0
  [ -d "$recorded" ] && return 1
  return 0
}
need() {
  for c in "$@"; do command -v "$c" >/dev/null || die "Needs '$c' on PATH."; done
  [ -d "$MODS" ] || die "No Herdr home at $HOME_DIR. Open the Herdr app once first."
}
describe() { head -1 "$HERE/$1/README.md" 2>/dev/null | sed 's/^# *//' | cut -c1-70; }

copy() {  # copy <mod>: sync files in place, so the running app never sees the mod vanish
  local src="$HERE/$1" dest="$MODS/$1"
  mkdir -p "$dest"
  rsync -a --delete \
    --exclude README.md --exclude preview.png --exclude keys.json --exclude 'keys.*.json' --exclude place.json \
    --exclude 'fuzzy.test.mjs' --exclude jsconfig.json --exclude '*.d.ts' --exclude .DS_Store \
    --exclude "$MARK" "$src/" "$dest/"
  echo "$src" > "$dest/$MARK"
}

bind() {   # bind <mod> [--force]
  local m="$1" flag="${2:-}" f
  f="$(keys_file "$m")" || true
  [ -n "$f" ] || { echo "  No keys."; return 0; }
  python3 "$TOOL" merge "$f" "$HOME_DIR" $flag
  # Herdr reads keys.json again only when the file changes, and drops a binding
  # whose mod folder was missing at that moment. Touch it so both land now.
  touch "$KEYS"
}

check() {  # check <mod>
  herdr-app check "$MODS/$1" >/dev/null 2>&1 || { herdr-app check "$MODS/$1"; die "herdr-app check failed for $1."; }
  echo "  herdr-app check: ok"
}

install_one() {  # install_one <mod>: copy, bind, check — one mod, silently idempotent
  copy "$1"
  bind "$1"
  check "$1"
}

# --sync: the path `armor update` takes. Installs a mod that isn't there yet and
# refreshes one that is, so a fresh machine gets both from one command. A copy
# from somewhere else is left alone rather than overwritten.
sync_mods() {
  if ! command -v herdr-app >/dev/null 2>&1; then
    echo "herdr-app: not on PATH; skipping mods."
    return 0
  fi
  if ! command -v rsync >/dev/null 2>&1 || ! command -v python3 >/dev/null 2>&1; then
    echo "herdr-app: needs rsync and python3; skipping mods."
    return 0
  fi
  if [ ! -d "$MODS" ]; then
    echo "herdr-app: no Herdr home at $HOME_DIR yet; skipping mods."
    return 0
  fi

  local installed=0 refreshed=0 skipped=0 m
  for m in $(mods); do
    if [ ! -e "$MODS/$m" ] && [ ! -L "$MODS/$m" ]; then
      install_one "$m"
      echo "Installed $m"
      installed=$((installed + 1))
    elif owns "$m"; then
      install_one "$m"
      echo "Refreshed $m"
      refreshed=$((refreshed + 1))
    else
      echo "Skipped $m: $MODS/$m wasn't installed from here."
      skipped=$((skipped + 1))
    fi
  done
  echo "herdr-app: installed $installed, refreshed $refreshed, skipped $skipped."
}

if [ $# -eq 0 ]; then
  echo "Herdr app mods in $HERE:"
  for m in $(mods); do
    st=""; owns "$m" && st='  [installed]'
    printf '  %-10s %-46s%s\n' "$m" "$(describe "$m")" "$st"
  done
  echo
  echo "Install: $0 <mod>    Remove: $0 --remove <mod>    Install/refresh all: $0 --sync"
  exit 0
fi

case "$1" in
  --sync)
    sync_mods
    exit 0 ;;

  --remove)
    m="${2:-}"; [ -n "$m" ] || die "Usage: $0 --remove <mod>"
    need herdr-app python3
    [ -e "$MODS/$m" ] || die "$m isn't installed."
    owns "$m" || die "$MODS/$m wasn't installed from here. Not touching it."
    f="$(keys_file "$m")"
  [ -n "$f" ] && python3 "$TOOL" unmerge "$f" "$HOME_DIR"
    rm -rf "${MODS:?}/${m:?}"
    echo "Removed $m."
    exit 0 ;;

  -*) die "Unknown option $1. Run $0 with no arguments for help." ;;
esac

# ---- <mod> [--update | --force] ------------------------------------------
NAME="$1"; shift
[ -f "$HERE/$NAME/main.js" ] || die "No mod '$NAME' here. Run $0 to list them."
MODE=install
FLAG=""
while [ $# -gt 0 ]; do
  case "$1" in
    --update) MODE=update ;;
    --force) FLAG="--force" ;;
    *) die "Unknown option $1" ;;
  esac
  shift
done
need herdr-app python3 rsync
DEST="$MODS/$NAME"

if [ -e "$DEST" ] || [ -L "$DEST" ]; then
  owns "$NAME" || die "$DEST exists and wasn't installed from here. Not touching it."
  [ "$MODE" = update ] || die "$NAME is already installed. Refresh it with: $0 $NAME --update"
fi

copy "$NAME"
echo "Copied $NAME -> $DEST"
bind "$NAME" "$FLAG"
check "$NAME"
echo "Done. Remove it any time with: $0 --remove $NAME"