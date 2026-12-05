#!/usr/bin/env bash
set -euo pipefail

resolve_script_path() {
  local source="$1"
  local source_dir
  local target

  while [ -L "$source" ]; do
    source_dir="$(cd -P "$(dirname "$source")" >/dev/null 2>&1 && pwd)"
    target="$(readlink "$source")"
    case "$target" in
      /*) source="$target" ;;
      *) source="$source_dir/$target" ;;
    esac
  done

  source_dir="$(cd -P "$(dirname "$source")" >/dev/null 2>&1 && pwd)"
  printf '%s/%s\n' "$source_dir" "$(basename "$source")"
}

SELF="$(resolve_script_path "${BASH_SOURCE[0]:-$0}")"
REPO_DIR="$(cd "$(dirname "$SELF")/.." >/dev/null 2>&1 && pwd)"
AGENTS_DIR="$REPO_DIR/agents"
COMMANDS_DIR="$REPO_DIR/commands"
SKILLS_DIR="$REPO_DIR/skills"
EXTENSIONS_DIR="$REPO_DIR/extensions"

SHARED_AGENT_TARGETS=(
  "$HOME/.agents/agents"
  "$HOME/.pi/agent/agents"
)

SHARED_COMMAND_TARGETS=(
  "$HOME/.agents/commands"
)

SHARED_SKILL_TARGETS=(
  "$HOME/.agents/skills"
)

CLAUDE_SKILL_TARGETS=(
  "$HOME/.claude/skills"
)

PI_EXTENSION_TARGETS=(
  "$HOME/.pi/agent/extensions"
)

CLAUDE_AGENT_TARGETS=(
  "$HOME/.claude/agents"
)

CLAUDE_COMMAND_TARGETS=(
  "$HOME/.claude/commands"
)

OLD_TARGETS=(
  "$HOME/.config/opencode/agent"
  "$HOME/.config/opencode/commands"
)

linked=0
backed_up=0
skipped=0
removed=0

link_md_dir() {
  local source_dir="$1"
  shift
  local targets=("$@")

  for source_file in "$source_dir"/*.md; do
    [ -f "$source_file" ] || continue
    local name
    name=$(basename "$source_file")

    for target_dir in "${targets[@]}"; do
      mkdir -p "$target_dir"
      local target="$target_dir/$name"

      if [ -L "$target" ] && [ "$(readlink "$target")" = "$source_file" ]; then
        skipped=$((skipped + 1))
        continue
      fi

      if [ -e "$target" ] && [ ! -L "$target" ]; then
        mv "$target" "${target}.bak"
        backed_up=$((backed_up + 1))
      fi

      [ -L "$target" ] && rm -f "$target"
      ln -s "$source_file" "$target"
      linked=$((linked + 1))
    done
  done
}

link_skill_dir() {
  local source_dir="$1"
  shift
  local targets=("$@")

  for skill_dir in "$source_dir"/*; do
    [ -d "$skill_dir" ] || continue
    local name
    name=$(basename "$skill_dir")

    for target_root in "${targets[@]}"; do
      mkdir -p "$target_root"
      local target="$target_root/$name"

      if [ -L "$target" ] && [ "$(readlink "$target")" = "$skill_dir" ]; then
        skipped=$((skipped + 1))
        continue
      fi

      if [ -e "$target" ] && [ ! -L "$target" ]; then
        mv "$target" "${target}.bak"
        backed_up=$((backed_up + 1))
      fi

      [ -L "$target" ] && rm -f "$target"
      ln -s "$skill_dir" "$target"
      linked=$((linked + 1))
    done
  done
}

link_extensions() {
  local source_dir="$1"
  shift
  local targets=("$@")

  for source_file in "$source_dir"/*.ts; do
    [ -f "$source_file" ] || continue
    local name
    name=$(basename "$source_file")

    for target_dir in "${targets[@]}"; do
      mkdir -p "$target_dir"
      local target="$target_dir/$name"

      if [ -L "$target" ] && [ "$(readlink "$target")" = "$source_file" ]; then
        skipped=$((skipped + 1))
        continue
      fi

      if [ -e "$target" ] && [ ! -L "$target" ]; then
        mv "$target" "${target}.bak"
        backed_up=$((backed_up + 1))
      fi

      [ -L "$target" ] && rm -f "$target"
      ln -s "$source_file" "$target"
      linked=$((linked + 1))
    done
  done
}

remove_stale_links() {
  for stale_dir in "${OLD_TARGETS[@]}"; do
    [ -d "$stale_dir" ] || continue
    while IFS= read -r -d '' entry; do
      local resolved
      resolved=$(resolve_script_path "$entry" 2>/dev/null || true)
      case "$resolved" in
        "$REPO_DIR"/*)
          rm -f "$entry"
          removed=$((removed + 1))
          ;;
      esac
    done < <(find "$stale_dir" -maxdepth 1 -type l -print0)
  done
}

remove_missing_repo_links() {
  local source_dir="$1"
  shift
  local targets=("$@")
  local source_dir_folded=""

  if [ "$(uname -s)" = "Darwin" ]; then
    source_dir_folded=$(printf '%s' "$source_dir" | tr '[:upper:]' '[:lower:]')
  fi

  for target_dir in "${targets[@]}"; do
    [ -d "$target_dir" ] || continue
    while IFS= read -r -d '' entry; do
      local resolved
      local owned=0
      resolved=$(resolve_script_path "$entry" 2>/dev/null || true)

      case "$resolved" in
        "$source_dir"/*) owned=1 ;;
      esac

      if [ "$owned" -eq 0 ] && [ -n "$source_dir_folded" ]; then
        local resolved_folded
        resolved_folded=$(printf '%s' "$resolved" | tr '[:upper:]' '[:lower:]')
        case "$resolved_folded" in
          "$source_dir_folded"/*) owned=1 ;;
        esac
      fi

      if [ "$owned" -eq 1 ] && [ ! -e "$resolved" ]; then
        rm -f "$entry"
        removed=$((removed + 1))
      fi
    done < <(find "$target_dir" -maxdepth 1 -type l -print0)
  done
}

link_md_dir "$AGENTS_DIR" "${SHARED_AGENT_TARGETS[@]}" "${CLAUDE_AGENT_TARGETS[@]}"
link_md_dir "$COMMANDS_DIR" "${SHARED_COMMAND_TARGETS[@]}" "${CLAUDE_COMMAND_TARGETS[@]}"
link_skill_dir "$SKILLS_DIR" "${SHARED_SKILL_TARGETS[@]}" "${CLAUDE_SKILL_TARGETS[@]}"
link_extensions "$EXTENSIONS_DIR" "${PI_EXTENSION_TARGETS[@]}"

# Herdr app mods are copies, not links: the script refreshes installed copies
# from the source folder. Failures here (e.g. no Herdr home yet) must not fail
# the relink, so report and move on.
if [ -x "$REPO_DIR/herdr-app/herdr-mods.sh" ]; then
  "$REPO_DIR/herdr-app/herdr-mods.sh" --sync || echo "armor config: herdr-app --sync failed" >&2
fi

# OpenCode compatibility alias in shared commands
mkdir -p "$HOME/.agents/commands"
if [ -f "$COMMANDS_DIR/review.md" ]; then
  REVIEW_ALIAS_TARGET="$HOME/.agents/commands/my-review.md"
  if [ -L "$REVIEW_ALIAS_TARGET" ] && [ "$(readlink "$REVIEW_ALIAS_TARGET")" = "$COMMANDS_DIR/review.md" ]; then
    skipped=$((skipped + 1))
  else
    if [ -e "$REVIEW_ALIAS_TARGET" ] && [ ! -L "$REVIEW_ALIAS_TARGET" ]; then
      mv "$REVIEW_ALIAS_TARGET" "${REVIEW_ALIAS_TARGET}.bak"
      backed_up=$((backed_up + 1))
    fi
    [ -L "$REVIEW_ALIAS_TARGET" ] && rm -f "$REVIEW_ALIAS_TARGET"
    ln -s "$COMMANDS_DIR/review.md" "$REVIEW_ALIAS_TARGET"
    linked=$((linked + 1))
  fi
fi

remove_missing_repo_links "$AGENTS_DIR" "${SHARED_AGENT_TARGETS[@]}" "${CLAUDE_AGENT_TARGETS[@]}"
remove_missing_repo_links "$COMMANDS_DIR" "${SHARED_COMMAND_TARGETS[@]}" "${CLAUDE_COMMAND_TARGETS[@]}"
remove_missing_repo_links "$SKILLS_DIR" "${SHARED_SKILL_TARGETS[@]}" "${CLAUDE_SKILL_TARGETS[@]}"
remove_stale_links

echo "armor config: linked $linked, backed up $backed_up, already current $skipped, removed stale $removed"
