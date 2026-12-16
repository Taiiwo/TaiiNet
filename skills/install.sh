#!/usr/bin/env sh
# TaiiNet Agent Skills Installer (Linux / macOS / WSL)
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/Taiiwo/TaiiNet/master/skills/install.sh | sh
#   curl -fsSL https://raw.githubusercontent.com/Taiiwo/TaiiNet/master/skills/install.sh | sh -s -- --target claude|cursor|antigravity|codex|all

set -eu

TARGET="${1:-all}"
if [ "$TARGET" = "--target" ] && [ $# -ge 2 ]; then
  TARGET="$2"
fi

BASE_URL="https://raw.githubusercontent.com/Taiiwo/TaiiNet/master/skills"
SKILLS="taiinet-build-app taiinet-replace-persistence taiinet-p2p-asset-distribution taiinet-security-and-validation taiinet-deploy-and-seeders"

install_to_dir() {
  DEST_ROOT="$1"
  echo "[taiinet-skills] Installing 5 skills into $DEST_ROOT"
  for SKILL in $SKILLS; do
    mkdir -p "$DEST_ROOT/$SKILL"
    curl -fsSL "$BASE_URL/$SKILL/SKILL.md" -o "$DEST_ROOT/$SKILL/SKILL.md"
  done
}

case "$TARGET" in
  claude|claude-code) install_to_dir "$HOME/.claude/skills" ;;
  cursor)             install_to_dir "$HOME/.cursor/skills" ;;
  antigravity|gemini) install_to_dir "$HOME/.gemini/config/skills" ;;
  codex)              install_to_dir "$HOME/.codex/skills" ;;
  local)              install_to_dir "./.agents/skills" ;;
  all)
    install_to_dir "$HOME/.agents/skills"
    install_to_dir "$HOME/.claude/skills"
    install_to_dir "$HOME/.cursor/skills"
    install_to_dir "$HOME/.gemini/config/skills"
    ;;
  *)
    echo "Unknown target: $TARGET (expected: claude | cursor | antigravity | codex | local | all)" >&2
    exit 1
    ;;
esac

echo "[taiinet-skills] Done! Restart or reload your coding agent to activate TaiiNet skills."
