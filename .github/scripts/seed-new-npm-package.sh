#!/usr/bin/env bash
# Human-run: take new public @memberjunction/* packages from "missing on npm" to "seeded over OIDC",
# enforcing the 4-tier Visibility Policy so restricted or private packages can NEVER be exposed as
# public via `--access public` / `--provenance`. Safe to re-run — every step checks live state first.
#
#   seed-new-npm-package.sh [--tier public-public|public-private|restricted|workspace-private] \
#                           [--visibility-policy <path>] [--dry-run] [--check-policy-only] \
#                           @memberjunction/ai-foo [@memberjunction/ai-bar ...]
#
# Needs (unless --dry-run / --check-policy-only):
#   npm >= 11.15 logged in with 2FA (npm trust prompts for it), gh with MJ repo access.
#
# NOTE: Unseeded npm trusted-publisher configurations expire after 2 days (48 hours) if no publish
# succeeds. Always run the seed immediately after attaching `npm trust`.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

REPO=MemberJunction/MJ
WORKFLOW=publish.yml
SEED_VERSION=0.0.1-seed.1
ATTEST_POLLS=30   # x 20s = 10 min; npm takes a few minutes to expose a fresh attestation
VISIBLE_POLLS=30  # x 10s = 5 min; a fresh placeholder 404s on the registry and trust API for a while

VISIBILITY_TIER=""
VISIBILITY_POLICY=""
DRY_RUN=false
CHECK_POLICY_ONLY=false
PACKAGES=()

while [ $# -gt 0 ]; do
  case "$1" in
    --tier)
      VISIBILITY_TIER="${2:?--tier requires a value}"
      shift 2
      ;;
    --visibility-policy)
      RAW_POLICY="${2:?--visibility-policy requires a path}"
      # Resolve relative paths against the caller's cwd BEFORE cd "$REPO_ROOT"
      if [[ "$RAW_POLICY" = /* ]]; then
        VISIBILITY_POLICY="$RAW_POLICY"
      else
        VISIBILITY_POLICY="$(pwd)/$RAW_POLICY"
      fi
      shift 2
      ;;
    --dry-run)
      DRY_RUN=true
      shift
      ;;
    --check-policy-only)
      CHECK_POLICY_ONLY=true
      shift
      ;;
    -h|--help)
      echo "usage: $0 [--tier <tier>] [--visibility-policy <path>] [--dry-run] [--check-policy-only] <pkg> [...]"
      exit 0
      ;;
    -*)
      echo "unknown option: $1" >&2
      exit 2
      ;;
    *)
      PACKAGES+=("$1")
      shift
      ;;
  esac
done

[ "${#PACKAGES[@]}" -gt 0 ] || { echo "usage: $0 [--tier <tier>] [--visibility-policy <path>] [--dry-run] <pkg> [...]" >&2; exit 2; }

# 4-tier Visibility Policy guard: hard-refuse --access public and --provenance on restricted,
# private-repo, or workspace-private packages BEFORE touching npm or GitHub Actions.
check_visibility_policy() {
  local pkg="$1"
  PKG_NAME="$pkg" \
  EXPLICIT_TIER="$VISIBILITY_TIER" \
  POLICY_PATH="$VISIBILITY_POLICY" \
  REPO_ROOT="$REPO_ROOT" \
  node --input-type=module - <<'JS'
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  evaluateSeedVisibilityGuard,
  loadVisibilityPolicy,
} from './scripts/release/lib/visibility-policy.mjs';

const name = process.env.PKG_NAME;
const explicitTier = process.env.EXPLICIT_TIER || null;
const policyPath = process.env.POLICY_PATH || null;
const repoRoot = process.env.REPO_ROOT || process.cwd();

function findPkgJson(root, targetName) {
  const pkgRoot = join(root, 'packages');
  if (!existsSync(pkgRoot)) return null;
  const stack = [pkgRoot];
  while (stack.length > 0) {
    const dir = stack.pop();
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (e.name === 'node_modules' || e.name === 'dist' || e.name === '.git') continue;
      const full = join(dir, e.name);
      if (e.isDirectory()) stack.push(full);
      else if (e.isFile() && e.name === 'package.json') {
        try {
          const parsed = JSON.parse(readFileSync(full, 'utf8'));
          if (parsed && parsed.name === targetName) return parsed;
        } catch { /* ignore invalid json */ }
      }
    }
  }
  return null;
}

const policy = loadVisibilityPolicy(policyPath);
const pkgJson = findPkgJson(repoRoot, name);
if (!name.startsWith('@memberjunction/')) {
  console.error(`❌ [visibility-guard] REFUSED: ${name} is outside the @memberjunction/* scope allowed by this public OIDC seed script.`);
  process.exit(1);
}
// Pre-merge seeding runs from --ref next before the new package's PR merges, so a missing
// manifest on next must warn rather than deadlock the new-package gate. Any manifest that IS
// present and marked private/restricted still fails closed, as do policy deny-lists and scope.
const result = evaluateSeedVisibilityGuard({
  name,
  requestedAccess: 'public',
  requestedProvenance: true,
  pkgJson,
  policy,
  explicitTier,
  requireManifest: false,
});

if (!result.allowed) {
  for (const v of result.violations) {
    console.error(`❌ [visibility-guard] ${v}`);
  }
  if (result.safeCommand) {
    console.error(`   Safe alternative for tier "${result.resolution.tier}": ${result.safeCommand}`);
  }
  process.exit(1);
}
if (result.manifestMissingWarning) {
  console.warn(`⚠️  [visibility-guard] ${name}: no workspace package.json found on current ref (expected for pre-merge seeding on next); verified scope and visibility policy deny-lists.`);
}
console.log(`✅ [visibility-guard] ${name} cleared for public OIDC seed (tier=${result.resolution.tier}; ${result.resolution.reason})`);
JS
}

# Run policy check across every requested package upfront (fail closed before any mutation)
policy_failed=()
for pkg in "${PACKAGES[@]}"; do
  if ! (cd "$REPO_ROOT" && check_visibility_policy "$pkg"); then
    policy_failed+=("$pkg")
  fi
done
if [ "${#policy_failed[@]}" -gt 0 ]; then
  echo "" >&2
  echo "ABORTED: 4-tier Visibility Policy refused public OIDC seeding for: ${policy_failed[*]}" >&2
  exit 1
fi

if [ "$CHECK_POLICY_ONLY" = true ]; then
  echo "All ${#PACKAGES[@]} package(s) passed the 4-tier Visibility Policy check."
  exit 0
fi

if [ "$DRY_RUN" = true ]; then
  echo "[dry-run] Visibility policy passed for ${#PACKAGES[@]} package(s): ${PACKAGES[*]}"
  echo "[dry-run] Would run: npx -y setup-npm-trusted-publish <pkg> && npm trust github <pkg> --file $WORKFLOW --repo $REPO --allow-publish -y && gh workflow run $WORKFLOW --repo $REPO --ref next -f seed_package=<pkg> -f confirm_seed_package=<pkg>"
  echo "[dry-run] Reminder: unseeded npm trusted-publisher configs expire after 2 days (48h) — always complete the OIDC seed immediately."
  exit 0
fi

npm trust github --help 2>&1 | grep -q -- --allow-publish \
  || { echo "npm $(npm --version) is too old: run 'npm install -g npm@^11.15.0'"; exit 1; }
npm whoami >/dev/null || { echo "not logged in: run 'npm login'"; exit 1; }
gh auth status >/dev/null 2>&1 || { echo "gh not logged in: run 'gh auth login'"; exit 1; }

enc() { echo "${1/\//%2f}"; }

attested_workflow() {
  curl -sf "https://registry.npmjs.org/-/npm/v1/attestations/$(enc "$1")@$SEED_VERSION" \
    | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
        if (!s) return;
        for (const a of JSON.parse(s).attestations ?? []) {
          const p = a?.bundle?.dsseEnvelope?.payload; if (!p) continue;
          const w = JSON.parse(Buffer.from(p,"base64")).predicate?.buildDefinition?.externalParameters?.workflow;
          if (w?.path) { console.log(w.path); return; }
        }})' || true
}

registry_code() {
  curl -s -o /dev/null -w '%{http_code}' "https://registry.npmjs.org/$(enc "$1")"
}

wait_until_visible() {
  for _ in $(seq 1 "$VISIBLE_POLLS"); do
    [ "$(registry_code "$1")" = "200" ] && return 0
    echo "waiting for the registry to show $1"; sleep 10
  done
  echo "$1 still 404 on the registry after $((VISIBLE_POLLS * 10))s"; return 1
}

seed_one() {
  local pkg=$1
  echo "=== $pkg"

  if [ "$(attested_workflow "$pkg")" = ".github/workflows/$WORKFLOW" ]; then
    echo "already seeded with provenance from $WORKFLOW — nothing to do"; return 0
  fi

  local code
  code=$(registry_code "$pkg")
  if [ "$code" = "404" ]; then
    echo "creating placeholder"; npx -y setup-npm-trusted-publish "$pkg" || return 1
  elif [ "$code" != "200" ]; then
    echo "registry returned HTTP $code — check https://status.npmjs.org/"; return 1
  fi
  wait_until_visible "$pkg" || return 1

  echo "attaching trusted publisher (2FA prompt — remember: unseeded trust expires in 2 days!)"
  npm trust github "$pkg" --file "$WORKFLOW" --repo "$REPO" --allow-publish -y \
    || echo "npm trust failed (fine if it said 'already exists') — continuing; the seed will prove it"

  echo "dispatching seed via $WORKFLOW"
  gh workflow run "$WORKFLOW" --repo "$REPO" --ref next \
    -f seed_package="$pkg" -f confirm_seed_package="$pkg" || return 1

  local path
  for _ in $(seq 1 "$ATTEST_POLLS"); do
    path=$(attested_workflow "$pkg")
    [ -n "$path" ] && break
    sleep 20
  done
  if [ "$path" != ".github/workflows/$WORKFLOW" ]; then
    echo "no attestation naming $WORKFLOW after $((ATTEST_POLLS * 20))s — check Actions for $WORKFLOW"
    return 1
  fi
  echo "ok: seeded $pkg@$SEED_VERSION with provenance from $path"
}

failed=()
for pkg in "${PACKAGES[@]}"; do
  seed_one "$pkg" || failed+=("$pkg")
done

if [ ${#failed[@]} -gt 0 ]; then
  echo ""; echo "failed: ${failed[*]} — re-run this script with them once the cause is cleared"; exit 1
fi
echo ""; echo "all ${#PACKAGES[@]} package(s) seeded"
