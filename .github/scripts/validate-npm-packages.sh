#!/usr/bin/env bash
# Fast parallel npm package validator (delegates to validate-npm-packages.mjs).
# Preserves CLI compatibility for existing workflows while reducing 421-package
# validation from ~4m23s (serial `npm view`) to ~10-15s (parallel HTTP pool).
#
# Supports all flags of validate-npm-packages.mjs:
#   --strict (default), --advisory, --concurrency <N>, --scope <prefix>,
#   --visibility-policy <path>, --expiry-warn-hours <N>, --json
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec node "$SCRIPT_DIR/validate-npm-packages.mjs" "$@"
