#!/bin/bash
# ==============================================================================
# MemberJunction Citizen Agent Builder - AI subscription CLIs
# Installs the CLIs named in AI_CLI_SUBSCRIPTIONS (claude, codex, agy) so MemberJunction can run
# agents on the user's own subscription instead of an API key. docker-entrypoint.sh runs this on
# every start; it is safe to re-run. A failure here warns and never stops the container.
#
# Everything lives on the workspace volume, so the CLIs and their logins survive
# `docker compose up -d` recreating the container. `docker compose down -v` deletes them.
# ==============================================================================
set -u

CLI_ROOT="${AI_CLI_ROOT:-/workspace/.citizen-builder/ai-cli}"
BIN_DIR="${AI_CLI_BIN_DIR:-/usr/local/bin}"

# Report whether a CLI is logged in, and the command to log in when it is not.
# Usage: report_login <label> <login command> <status command...>
report_login() {
  local label="$1" login="$2"
  shift 2
  if "$@" >/dev/null 2>&1; then
    echo "  $label: installed and logged in."
  else
    echo "  $label: installed, NOT logged in. In your own terminal, run:"
    echo "      docker compose exec mj $login"
  fi
}

install_npm_cli() {
  local package="$1" binary="$2"
  if [ ! -x "$CLI_ROOT/npm/bin/$binary" ]; then
    echo "  Installing $package..."
    npm install --global --prefix "$CLI_ROOT/npm" --no-fund --no-audit --loglevel=error "$package@latest" || return 1
  fi
  ln -sf "$CLI_ROOT/npm/bin/$binary" "$BIN_DIR/$binary"
  "$BIN_DIR/$binary" --version >/dev/null 2>&1
}

install_claude() {
  mkdir -p "${CLAUDE_CONFIG_DIR:-$CLI_ROOT/claude}"
  install_npm_cli "@anthropic-ai/claude-code" claude || return 1
  if [ -n "${CLAUDE_CODE_OAUTH_TOKEN:-}" ]; then
    echo "  Claude Code: installed, using CLAUDE_CODE_OAUTH_TOKEN from .env."
    return 0
  fi
  report_login "Claude Code" "claude auth login" claude auth status
}

install_codex() {
  mkdir -p "${CODEX_HOME:-$CLI_ROOT/codex}"
  install_npm_cli "@openai/codex" codex || return 1
  report_login "Codex" "codex login --device-auth" codex login status
}

# The Antigravity CLI is not on npm. It keeps its login under the home directory, so those
# directories are linked to the workspace volume.
install_agy() {
  local home="$CLI_ROOT/agy" dir
  mkdir -p "$home"
  if [ ! -x "$home/.local/bin/agy" ]; then
    echo "  Installing the Antigravity CLI..."
    (set -o pipefail; curl -fsSL https://antigravity.google/cli/install.sh | HOME="$home" bash) || return 1
  fi
  for dir in .gemini .config/antigravity; do
    mkdir -p "$home/$dir" "$(dirname "$HOME/$dir")"
    [ -e "$HOME/$dir" ] || ln -s "$home/$dir" "$HOME/$dir"
  done
  ln -sf "$home/.local/bin/agy" "$BIN_DIR/agy"
  "$BIN_DIR/agy" --version >/dev/null 2>&1 || return 1
  echo "  Antigravity: installed. If you haven't logged in yet, in your own terminal, run:"
  echo "      docker compose exec mj agy"
}

REQUESTED="$(printf '%s' "${AI_CLI_SUBSCRIPTIONS:-}" | tr '[:upper:],' '[:lower:] ')"
if [ -z "${REQUESTED// /}" ]; then
  exit 0
fi

echo "Setting up AI subscription CLIs: $REQUESTED"
for name in $REQUESTED; do
  case "$name" in
    claude | codex | agy)
      "install_$name" || echo "WARNING: could not set up '$name'. Agents can't use that subscription until this works. Retry with: docker compose restart mj" >&2
      ;;
    *)
      echo "WARNING: AI_CLI_SUBSCRIPTIONS has an unknown name '$name'. Use claude, codex or agy." >&2
      ;;
  esac
done
exit 0
