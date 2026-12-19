# Tier 2 Plan: Shared BizApps CI Workflows, Compatibility Matrix & Downstream Compiled Artifact / Turbo Cache Reuse

**Status:** Plan only — awaiting architecture review before any code, workflow, or repository changes  
**Reviewers:** `@cadam11`, `@rkihm-BC`  
**Scope:** `MemberJunction/MJ` CI/release infrastructure, shared reusable workflows & actions for all 23 `bizapps-*` Open App repositories (plus `BCSaaS` conventions where applicable), cross-repo compiled artifact & Turborepo cache reuse, `mj-app.json` version alignment, multi-app clean-DB composition smoke testing, and a zero-boilerplate Playwright UI smoke harness.  
**Related Docs:** [`guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md`](../guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md) · [`guides/BIZAPPS_GUIDE.md`](../guides/BIZAPPS_GUIDE.md) · [`guides/DEV_WORKSPACE_QUICKSTART.md`](../guides/DEV_WORKSPACE_QUICKSTART.md) · [`plans/mj-health-signals-and-openapp-live-probes.md`](./mj-health-signals-and-openapp-live-probes.md)

---

## 1. Goals, Non-Goals, and Verified Current-State Baseline

### 1.1 Goals

1. **Eliminate workflow copy-paste drift across the 23 `bizapps-*` repositories** by replacing ~250 hand-copied workflow files and 20+ duplicated local actions/scripts with thin, pinned callers to versioned reusable workflows and composite actions.
2. **Promote best-in-class quality gates trapped in single repositories** (`clean-room-gate`, `schema-consistency`, `pg-migrations`, `host-truth-gate`, `distribution-gate`, `canary-install`, `mj-compat`, `rls-invariant`) into opt-in/tiered shared workflows available to the entire estate.
3. **Extend MJ's proven CI speed and caching optimizations downstream** — Turborepo remote cache with HMAC signing, layered GitHub Actions build/test seeds, pre-built compiled `dist/` artifact hydration for both MJ and upstream BizApps, and dynamic shard planning in MJ's own `release-test.yml`.
4. **Standardize the `mj-app.json` and `@memberjunction/*` compatibility contract** across all Open Apps, backed by automated line-alignment tooling and drift gates.
5. **Catch cross-repo breaking changes before release** via a nightly/pre-release MJ → Tier-1 BizApps compatibility matrix and a DAG-ordered multi-app clean-DB composition smoke test with deterministic zero-AI CodeGen and hard-fail gates for the exact failure classes observed in `smoke-db-logs/`.
6. **Give the 17/23 BizApps repositories with zero E2E coverage immediate UI smoke protection** via one declarative, zero-boilerplate Playwright harness.

### 1.2 Non-Goals

- **No monorepo consolidation.** The 23 `bizapps-*` repositories remain independent Open App repositories with independent release cadences and npm packages.
- **No weakening of MJ's untrusted-PR security boundary.** Write-capable cache tokens (`TURBO_TOKEN`, `TURBO_REMOTE_CACHE_SIGNATURE_KEY`) and release App tokens (`APP_PRIVATE_KEY`) will never be exposed to unreviewed pull requests.
- **No rewrite of bespoke domain E2E suites.** Existing domain harnesses (`bizapps-sales`'s 31 specs, `bizapps-accounting`'s 8 specs, `bizapps-collaboration`'s 8 specs) continue to run as app-specific extensions on top of the shared smoke harness.
- **No big-bang flag day.** Migration proceeds in phases (Foundations → 3-repo pilot → DAG wave rollout → Enforcement) with zero downtime for branch rulesets or npm OIDC publishing.

### 1.3 Verified Current-State Baseline

Every architectural choice in this plan is grounded in an audit of `MemberJunction/MJ`, all 23 `bizapps-*` repositories, `BCSaaS`, and 66 clean-DB bootstrap logs (`smoke-db-logs/`).

#### A. Workflow Duplication & Drift (250 Workflow Files, 0 Reusable Calls)

[`guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md`](../guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md) §2 currently instructs maintainers to copy `.github/workflows/*.yml`, `.github/scripts/*`, `ci/*`, and `scripts/*` from `bizapps-common` and `sed`-patch schema names. Across the 23 `bizapps-*` repos, there are **250 workflow files total** and **0 references** to any reusable `MemberJunction/*` workflow or shared external action. Every copy has drifted independently:

| Workflow File | Repos Present | Distinct SHA-256 Variants | Drift Ratio |
|---|---:|---:|---|
| `changes.yml` | 23 | 20 | 87% unique |
| `repo-checks.yml` | 20 | 16 | 80% unique |
| `publish.yml` | 23 | 15 | 65% unique |
| `build.yml` | 20 | 14 | 70% unique |
| `release-readiness.yml` | 20 | 9 | 45% unique |
| `version.yml` | 20 | 6 | 30% unique |
| `ci.yml` | 6 | 6 | 100% unique |
| `backport.yml` | 23 | 5 | 22% unique |
| `release-lines-gates.yml` | 23 | 4 | 17% unique |
| `release.yml` | 18 | 3 | 17% unique |
| `caret-pins.yml` | 22 | 2 | 9% unique |

Even the newer local composite action `.github/actions/ci-install` is copy-pasted across 20 repos, missing entirely from 3 (`bizapps-credentialing`, `bizapps-planning`, `bizapps-referrals`), and already diverged (`bizapps-caliber` carries the `release-lines.json` check switching `next` to `published` mode when `next` is an active release line; the other 19 copies do not).

#### B. Trapped Best-in-Class Gates & Coverage Blind Spots

| Gate / Capability | Where It Exists Today | Gap Across the 23 `bizapps-*` Estate |
|---|---|---|
| `clean-room-gate.yml` (fresh-DB EntityField drift), `mutants.yml`, `schema-consistency.yml` (FK indexes) | `bizapps-common` | Trapped in 1/23 repos |
| `canary-install.yml` (Verdaccio ephemeral publish + host-shaped install & Angular dedupe check) | `bizapps-caliber` | Trapped in 1/23 repos (despite MJ ADR `2026-07-30-openapp-local-dev-architecture.md` Decision 6 requiring it per app) |
| `mj-compat.yml` (compiles against declared `mjVersionRange` floor) & `rls-invariant.yml` | `BCSaaS` | 0/23 `bizapps-*` repos |
| `pg-migrations.yml` (PostgreSQL parity & fresh PG apply) | 3/23 (`accounting`, `fpna`, `orders`) | Unchecked in repos shipping dozens/hundreds of PG migrations (`caliber` 153 PG, `common` 74, `forms` 58, `marketing` 50, `sales` 47) |
| `host-truth-gate.yml` / `distribution-gate.yml` | `forms`, `ats`, `sales`, `sonar` | Missing from 19/23 repos |
| Unit tests executed in CI | 21/23 repos | `bizapps-contact-center` has **41 unit tests + 5 specs** with `test_in_ci=0` (its `build.yml` omits the test step); `bizapps-credentialing` has 0 tests, 0 migrations, and no test CI |
| UI / E2E tests | 6/23 repos (51 specs total: `sales` 31, `accounting` 8, `collaboration` 8, 1 each in 4 others) | **17 of 23 `bizapps-*` repos have 0 E2E/UI tests** |
| SQL Server vs PostgreSQL migration parity | Varies widely | Large dialect asymmetries: `ats` (63 SQL vs 1 PG), `marketplace` (15 vs 1), `orders` (183 vs 131), `contracts` (26 vs 17), `collaboration` (25 vs 12) |

#### C. Zero Downstream Reuse of MJ's Build & Cache Optimizations

- **Turborepo remote cache:** `turbo_remote=0` across all 23 `bizapps-*` repos. Zero repos set `"remoteCache": { "signature": true }` in `turbo.json`, and zero wire `TURBO_TOKEN` / `TURBO_TEAM` / `TURBO_API` / `TURBO_REMOTE_CACHE_SIGNATURE_KEY`.
- **MJ compiled artifact reuse:** `mj_artifact=0` in 22/23 repos (only `bizapps-collaboration` had any match in the audit). Every repo runs `pnpm install` and compiles from scratch; 22/23 cache only the pnpm store, and `bizapps-community` has no GitHub Actions cache at all.
- **Even where `ci-install/mj-next-workspace.mjs` exists:**
  - In `published` mode (active on `lts/*`, `main`, and any repo where `next` is the active releasing line), it does not run at all — packages rebuild cold on every job with no Turbo cache persistence.
  - In `next` mode, `fetch-dist` downloads `mj-dist` from `MemberJunction/MJ` only, **never** downloads compiled `dist/` for upstream sibling BizApps (`bizapps-common`, `bizapps-tasks`, `bizapps-accounting`, `bizapps-orders`), rebuilds all siblings via `pnpm -r run build` (bypassing Turbo entirely), and keys its fallback `mj-dist` cache on a hash of *every* `package.json` in the consuming app (so editing a downstream app's `package.json` invalidates MJ's compiled dist cache).
- **Inside `MemberJunction/MJ` itself:** `.github/workflows/release-test.yml` still runs the full ~307-package Vitest suite unsharded on a single runner (`timeout-minutes: 150`, `--concurrency=2` after 5 runner OOM breakdowns during `v6.3.0-edge.1` and `edge.2` publishes), despite `test.yml` already having a battle-tested LPT shard planner (`.github/scripts/plan-test-shards.mjs`).

#### D. Version Skew & Split `mj-app.json` Compatibility Contracts

- Active repos simultaneously pin `6.1.0-edge.5`, `6.3.0-edge.1`, `6.3.0-edge.2`, and `6.3.0-edge.4`, mixing exact pins, caret (`^`), and bounded (`>= ... <6.4.0`) ranges.
- `mj-app.json` upper-bound contracts are split cleanly in half: **13 repos cap at `<6.4.0`** (with `>=7.0.0 <8.0.0` sibling app dependencies on the MJ 6.3 / App v7 line), while **11 directories still allow `<7.0.0`** — and several of those declare stale sibling caps (`<7.0.0`, `<6.0.0`, `<2.0.0`) that are already incompatible with published `7.x` `bizapps-common` and `bizapps-tasks`.
- Documentation itself contradicts enforcement: [`guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md`](../guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md) §4.4 instructs caret `peerDependencies` (`^6.1.6`), whereas `bizapps-common/guides/RELEASE_LINES.md` and `check-mj-line.mjs` forbid caret ranges on published lines and require minor-bounded `>=X.Y.Z <X.(Y+1).0`.

#### E. Cross-App & Clean-DB Bootstrap Failures (`smoke-db-logs/`: 16 of 66 Logs Failed)

A full clean-DB bootstrap across MJ + BizApps surfaced five concrete, recurring failure classes — none of which are currently gated across repos:

| Failure Class | Concrete Observed Evidence (`smoke-db-logs/`) | Root Cause in Codebase |
|---|---|---|
| **Cascading SQL view break** | `codegen-tasks.log` failed on `sp_refreshview '__mj_BizAppsTasks.vwTasksGenerated'` (duplicate `RootParentID`), cascading into `codegen-community.log` (**515 hits**) and `codegen-referrals.log` (**497 hits**). | No post-layer `sp_refreshview` gate stops a broken upstream view before downstream apps run CodeGen. |
| **Missing cross-app upstream view** | `codegen-referrals.log` failed on missing `__mj_BizAppsCommunity.vwCommunityMemberProfiles`. | Undeclared or out-of-order cross-app dependency not caught by isolated single-repo CI. |
| **Unregistered actions & entity subclasses** | `generated2.log` hit **438 errors** starting with `Could not find a class for action Common.LogActivity.` (`packages/Actions/Engine/src/generic/ActionEngine.ts:689`); `accounting-metadata.log` logged `No entity subclass is registered for 'MJ_BizApps_Accounting: Finance Exception Types'` (`packages/MetadataSync/src/lib/entity-subclass-guard.ts:37`). | `DescribeMissingEntitySubclass` warns and silently falls back to generic `BaseEntity` (skipping custom `Save()` / validation); no CI boot check verifies every enabled action resolves through `ClassFactory`. |
| **Connection pool teardown race** | `mj-metadata.log` and `tasks-metadata.log` failed with `Connection pool is closed.` (`packages/SQLServerDataProvider/src/SQLServerDataProvider.ts:423`). | CLI / metadata sync exits or closes the pool while in-flight queries/refreshes are still executing. |
| **Uncredentialed AI calls during CodeGen smoke** | 6 repos attempted **346 candidate AI models** with no API keys configured, burning minutes on timeouts/retries. | `MJ_CODEGEN_NO_AI=1` already exists in `packages/CodeGenLib/src/Config/config.ts:1331`, but is neither set in BizApps CI nor asserted as deterministic-only. |

---

## 2. Reusable Workflow & Shared Action Architecture

### 2.1 Hosting Decision: Dedicated `MemberJunction/mj-ci` Repository vs `MemberJunction/MJ`

| Criterion | Option A: Dedicated Public Repo `MemberJunction/mj-ci` *(Recommended)* | Option B: `MemberJunction/MJ/.github/workflows/reusable-*.yml` |
|---|---|---|
| **Independent versioning & tagging** | Clean semver tags (`v1.0.0`, `v1.1.0`, `v2.0.0`) dedicated solely to CI contracts. Bugfixes ship in minutes without waiting for MJ releases. | Collides with MJ's platform tags (`v6.3.0-edge.N`, `v6.2.x`). Consumers pinning an MJ tag couple CI fixes to MJ code releases. |
| **Clone / checkout overhead for composite actions** | Tiny repo (<5 MB); GitHub downloads composite actions and scripts in <1 second. | `MemberJunction/MJ` is a 300+-package monorepo; referencing composite actions from `MJ` downloads the entire repo archive on every job invocation. |
| **Blast radius & PR velocity** | Dedicated fast Vitest / `node:test` suite (<15s) validating every script, YAML invariant, and security boundary. Zero changeset/platform noise. | Workflow edits trigger `MJ`'s heavy `test.yml` path checks and compete with platform engineering PRs. |
| **Access from private/internal repos (`bizapps-caliber`, `BCSaaS`)** | Public repo → zero GitHub Enterprise cross-repo private-workflow licensing friction; usable by public BizApps, internal repos, and external Open App builders alike. | Same public visibility, but leaks internal MJ monorepo conventions into external Open App callers. |
| **MJ-internal workflows (`release-test.yml`, `integration.yml`)** | Stay inside `MemberJunction/MJ` (they test MJ itself, not Open Apps). | Same. |

**Recommendation:** Create a dedicated public repository **`MemberJunction/mj-ci`** housing all cross-repo reusable workflows (`.github/workflows/reusable-*.yml`), composite actions (`actions/*`), shared validation scripts (`scripts/*`), shared Playwright smoke runner (`packages/open-app-smoke` or `actions/playwright-smoke`), and the shared Renovate preset (`renovate/open-app-ci.json`). Keep MJ-monorepo-specific callable workflows (`release-test.yml`, `integration.yml`) inside `MemberJunction/MJ`. *(Tracked as Open Decision #1 in §7.4.)*

### 2.2 Versioning, Pinning & Branch Ruleset Compatibility

1. **Commit-SHA Pinning + Semver Comments:** Every consumer repo pins `MemberJunction/mj-ci` references to an immutable 40-character commit SHA with a version comment — matching the supply-chain discipline already used in `bizapps-common`:
   ```yaml
   uses: MemberJunction/mj-ci/.github/workflows/reusable-build-test.yml@<40-char-sha> # v1.2.0
   ```
2. **Fleet-Wide Rollout via Renovate:** A single shared Renovate preset (`github>MemberJunction/mj-ci//renovate/open-app-ci`) groups `MemberJunction/mj-ci` digest/version updates into one automated PR per repo (auto-merging patch updates once required checks pass; holding minor/major updates for review). Pilot repos can track a `v1-rc` prerelease tag before promoting to `v1.x`.
3. **Handling GitHub Required Status Check Context Renames:** When a job moves inside a `workflow_call` reusable workflow, GitHub prefixes its check context as `<caller-job-name> / <called-job-name>` (e.g., `build` becomes `build / build` unless handled deliberately).
   - **Rule:** Never break active `protect-next` or `protect-main-checks` rulesets during migration.
   - **Transition protocol:** Provide a scripted `mj-ci` helper (`scripts/migrate-ruleset-contexts.mjs` via `gh api`) that (a) adds the new reusable check contexts alongside legacy contexts, (b) merges the workflow migration PR (using a single atomic PR per repo), and (c) removes the legacy contexts once the first green run lands on `next` and `main`.

### 2.3 Secret Propagation & Untrusted-PR Security Boundary

Mirroring MJ's battle-tested rules in `.github/workflows/test.yml` and `.github/scripts/__tests__/turbo-remote-cache-coverage.test.mjs`:

1. **Never use `secrets: inherit` on any `pull_request`-reachable workflow.** Every reusable workflow declares explicit `secrets:` entries (all `required: false` where optional).
2. **Turbo remote-cache write credentials are strictly forbidden on `pull_request` and `pull_request_target`:**
   - Callers pass:
     ```yaml
     secrets:
       turbo_token: ${{ github.event_name != 'pull_request' && secrets.TURBO_TOKEN || '' }}
       turbo_signature_key: ${{ github.event_name != 'pull_request' && secrets.TURBO_REMOTE_CACHE_SIGNATURE_KEY || '' }}
     ```
   - Reusable workflows enforce defense-in-depth by applying the exact same `github.event_name != 'pull_request'` guard inside their own job `env:` blocks, plus running `check-turbo-cache-env.mjs` before Turbo executes.
3. **GitHub App Token (`blue-cypress-ci-bot`) Isolation:**
   - Write grants (`permission-contents: write`, `permission-pull-requests: write`) are minted ONLY inside non-PR release/automation workflows (`version`, `cut-release`, `publish`, `backport`) — never on `pull_request`.
   - Read-only sibling cloning (`permission-contents: read` for private/internal siblings like `bizapps-caliber`) is gated to non-PR runs and same-repository PRs (`github.event.pull_request.head.repo.full_name == github.repository`), never fork PRs.
   - `mj-ci`'s own CI runs static security guards ported directly from MJ: `turbo-remote-cache-coverage.test.mjs` and `check-app-token-no-merge.mjs` (guaranteeing no workflow both mints a bypass App token and auto-merges unreviewed PRs).

### 2.4 Critical Constraint: npm OIDC Trusted Publishing & Reusable Workflows

> [!IMPORTANT]
> **npm Trusted Publishing (OIDC) is incompatible with cross-repo `workflow_call` reusable workflows.**
> When GitHub mints an OIDC token inside a called reusable workflow, the token's `job_workflow_ref` claim points to the *reusable* workflow (`MemberJunction/mj-ci/.github/workflows/reusable-publish.yml@...`), not the package repo's registered `publish.yml`. npm validates `job_workflow_ref` against the Trusted Publisher entry on npmjs.com (`MemberJunction/<app-repo>` + `publish.yml`) and rejects the publish with `404 Not Found` / authentication failure.

**Architectural Solution:**
- Pre-publish validation jobs (`release-readiness`, `build-test`, `db-gates`) run as standard **`workflow_call` reusable workflows**.
- The actual `publish` job remains a thin (~25-line) job directly inside each repo's `.github/workflows/publish.yml` with `permissions: { id-token: write, contents: read }`, invoking a versioned **Composite Action** (`uses: MemberJunction/mj-ci/actions/publish-open-app@<sha>`). Because a composite action executes inside the caller's own job, `job_workflow_ref` stays `MemberJunction/<app-repo>/.github/workflows/publish.yml@refs/heads/main`, preserving 100% OIDC Trusted Publishing with zero `NPM_TOKEN` secrets and zero duplicated publish logic.

### 2.5 Exact Catalog of Shared Composite Actions & Reusable Workflows

```mermaid
flowchart TB
  subgraph Caller["Thin Caller Repo (e.g., bizapps-accounting/.github/workflows/)"]
    C1["ci.yml (~25 lines)"]
    C2["db-gates.yml (~20 lines)"]
    C3["release.yml (~30 lines)"]
    C4["publish.yml (~30 lines, OIDC-safe)"]
  end

  subgraph Shared["MemberJunction/mj-ci (Pinned by SHA # v1.x.y)"]
    subgraph WF["Reusable Workflows (workflow_call)"]
      W1["reusable-build-test.yml"]
      W2["reusable-changes.yml"]
      W3["reusable-repo-checks.yml"]
      W4["reusable-db-gates.yml"]
      W5["reusable-compat-canary.yml"]
      W6["reusable-release-ops.yml (version / readiness / cut / backport)"]
      W7["reusable-playwright-smoke.yml"]
    end
    subgraph ACT["Composite Actions"]
      A1["actions/open-app-setup (replaces ci-install + dist hydration)"]
      A2["actions/turbo-cache-setup (preflight + GHA seeds + env gating)"]
      A3["actions/publish-open-app (OIDC publish + tag + back-merge)"]
      A4["actions/playwright-smoke"]
    end
  end

  C1 --> W1 & W2 & W3
  C2 --> W4 & W5 & W7
  C3 --> W6
  C4 --> A3
  W1 & W4 & W5 & W7 --> A1 & A2
```

#### Wave 1 Extraction (Replaces >85% of the 250 Duplicated Files Immediately)

| Artifact in `MemberJunction/mj-ci` | Replaces Across Estate | Key Inputs / Behavior |
|---|---|---|
| `actions/open-app-setup` | 20 copies of `.github/actions/ci-install` (+ adds missing support to `credentialing`, `planning`, `referrals`) | Unifies `caliber`'s `release-lines.json` active-line detection; content-addressed pnpm store key (`store-key.mjs` from MJ); in `next` mode hydrates pre-built `mj-dist` **and** upstream `<sibling>-dist` artifacts (§3.2). |
| `actions/turbo-cache-setup` | Missing in 23/23 repos | Runs `check-turbo-cache-env.mjs`, restores read-only `turbo-v1-<os>-` and `turbo-test-v1-<os>-` GHA seeds, wires PR-gated `TURBO_*` remote-cache env. |
| `reusable-build-test.yml` | 14 `build.yml` + 6 `ci.yml` variants | Validates `repository.url` & `files`, runs `open-app-setup`, builds via Turbo, **mandates `test` execution** (fixing `contact-center`'s `test_in_ci=0` hole; repos with 0 tests must set an explicit, audited `allow_zero_tests: true` flag that emits a step-summary warning), runs `test:types` when present, publishes `turbo-v1`/`turbo-test-v1` seeds and `<repo>-dist.tar.gz` on trusted `next` pushes. |
| `reusable-changes.yml` | 20 `changes.yml` + 2 `caret-pins.yml` + `common`'s `schema-consistency.yml` | `migration naming`, `migration changeset` (with Maintain/Admin role check on exempt label), `migration immutability`, `script references`, `Parse migrations (T-SQL)`, `FK index coverage (MC4)` (promoted from `bizapps-common`), and advisory `caret-pins`. |
| `reusable-repo-checks.yml` | 16 `repo-checks.yml` + 4 `release-lines-gates.yml` + `forms`/`ats`/`sales`/`sonar` `distribution-gate.yml` | `repo: guards` (dependency model, bounded ranges, no `outOfOrder: true`), `lines:*` checks (`record`, `backport or edge-only`, `on next first`, `migrations`, `mj pin`), `repo: release seed` on PRs to `main`, plus opt-in `distribution_gate: true` SQL hazard checks (unresolved Skyway placeholders, unguarded core-metadata inserts, cross-schema writes). |
| `reusable-version.yml`, `reusable-release-readiness.yml`, `reusable-cut-release.yml`, `reusable-backport.yml` | 9 `release-readiness.yml` + 6 `version.yml` + 3 `release.yml` + 5 `backport.yml` variants | Consolidates the entire Changesets + Release Lines lifecycle (`rr:*` checks, `version:prepare`, zero-input `Cut the Release` dispatch, cherry-pick backport PRs, and `verify-release-app-token` diagnostic). |
| `actions/publish-open-app` | 15 `publish.yml` variants | OIDC-safe composite action executed in each repo's ~30-line `publish.yml`: builds (hitting Turbo cache), publishes via npm OIDC, tags `vX.Y.Z`, opens & merges `release-back-merge/vX.Y.Z`, and prunes consumed changesets from `next`. |

#### Wave 2 Extraction (Promotes Trapped Single-Repo Verification Gates Org-Wide)

| Artifact in `MemberJunction/mj-ci` | Promoted From | Target Adoption |
|---|---|---|
| `reusable-db-gates.yml` | `bizapps-common` (`clean-room-gate.yml`), `accounting`/`fpna`/`orders` (`pg-migrations.yml`), `forms` (`host-truth-gate.yml`), `BCSaaS` (`rls-invariant.yml`) | Inputs: `enable_clean_room`, `enable_pg_parity` (`ratchet` \| `strict`), `enable_host_truth`, `enable_rls_invariant`, `schema_name` (auto-read from `mj-app.json` by default — zero `sed` patching!). Runs with `MJ_CODEGEN_NO_AI=1`. |
| `reusable-compat-canary.yml` | `BCSaaS` (`mj-compat.yml`) + `bizapps-caliber` (`canary-install.yml`) | Two jobs: (1) `mj-floor-compat` repins `@memberjunction/*` to `mj-app.json`'s declared floor and runs `turbo build --force`; (2) `canary-install` publishes workspace packages to ephemeral pinned Verdaccio and verifies host-shaped Angular/Node installation and `@RegisterClass` survival (nightly / push to `next` & `lts/*`). |
| `reusable-playwright-smoke.yml` | New (unifying patterns from `MJ/docker/regression`, `sales`, `accounting`, `collaboration`) | Zero-boilerplate route, grid, console/`pageerror`, GraphQL, and axe-core smoke runner (§6). |

#### Example Thin Caller Stub (`bizapps-accounting/.github/workflows/ci.yml`)

```yaml
name: CI
on:
  workflow_dispatch:
  push:
    branches: [next, 'lts/**']
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review]
    branches: [next, main, 'lts/**']

permissions:
  contents: read

jobs:
  changes:
    uses: MemberJunction/mj-ci/.github/workflows/reusable-changes.yml@<sha> # v1.0.0
    permissions:
      contents: read
      pull-requests: read
      issues: read

  build:
    uses: MemberJunction/mj-ci/.github/workflows/reusable-build-test.yml@<sha> # v1.0.0
    with:
      publish_dist_artifact: true   # Tier-2 upstream for orders & sales
    secrets:
      turbo_token: ${{ github.event_name != 'pull_request' && secrets.TURBO_TOKEN || '' }}
      turbo_signature_key: ${{ github.event_name != 'pull_request' && secrets.TURBO_REMOTE_CACHE_SIGNATURE_KEY || '' }}

  repo-checks:
    uses: MemberJunction/mj-ci/.github/workflows/reusable-repo-checks.yml@<sha> # v1.0.0
```

250 drifting files (15,000+ lines of copy-pasted YAML) collapse into ~3–4 thin declarative stubs per repo (<120 lines total per repo).

---

## 3. Downstream Compiled Artifact & Turbo Remote Cache Reuse Design

### 3.1 Inventory of What `MemberJunction/MJ` Already Has

MJ's own CI already implements a mature, security-hardened caching and artifact stack that downstream repos currently ignore:

1. **Signed Turbo Remote Cache (`turbo.json` + `.github/workflows/test.yml`):**
   - `turbo.json` sets `"remoteCache": { "signature": true }`.
   - Org-level `TURBO_TOKEN` (secret), `TURBO_REMOTE_CACHE_SIGNATURE_KEY` (secret), `TURBO_TEAM` (var), and `TURBO_API` (var, unset when using Vercel remote cache, configurable for self-hosted).
   - `.github/scripts/check-turbo-cache-env.mjs` fails loudly on partial/silent misconfiguration (token without team, token without signature key, caller missing secret pass-through) while remaining green when `TURBO_TOKEN` is intentionally absent on PRs.
   - `.github/scripts/__tests__/turbo-remote-cache-coverage.test.mjs` statically verifies every Turbo-invoking workflow wires all 4 variables and gates write secrets off `pull_request` / `pull_request_target`.
2. **Six-Layer Local GitHub Actions Cache Strategy (`.github/workflows/test.yml`):**
   - `turbo-v1-<os>-<sha>` + `turbo-index-v1-<os>-<sha>`: canonical build cache written only by `next` backstops and verified via `lookup-only: true` before advertising.
   - `turbo-pr-build-v1-...`: incremental PR build delta staged by `.github/scripts/pr-build-cache.mjs` and restored by `.github/actions/restore-pr-build-cache`.
   - `turbo-run-<run_id>-<attempt>`: ephemeral build→test shard handoff, explicitly deleted in `cleanup` so multi-GB handoffs never evict the `next` seed from the 10 GB repo cache budget.
   - `turbo-test-v1-<os>-<node>-<setup_hash>-<sha>`: Option A bounded (512 MB) read-only test-task seed merged from shard `turbo-test-delta-*` artifacts only on green `next` backstops; restored read-only by scoped PR shards, skipped on full-suite PRs.
   - `turbo-types-v1-<os>-<sha>` + `shard-timings-v1-<os>-...`: spec type-check seed and rolling 14-day per-package test duration history.
   - `generated-host-artifacts.tar.gz`: byte-exact tarball bridging gitignored postbuild source-tree writes (`packages/MJAPI/src/generated/class-registrations-manifest.ts` and `packages/MJExplorer/src/app/generated/class-registrations-manifest.ts`), which Turbo's `outputs: ["build/**", "dist/**"]` cannot carry.
3. **Downstream `mj-dist` Artifact (`.github/workflows/build.yml`):**
   - On `push` to `next` (when `pnpm-lock.yaml` or `packages/**` changes), `build.yml` tars every `packages/**/dist` directory into `mj-dist.tar.gz` and uploads it as artifact `mj-dist` (`retention-days: 7`, `compression-level: 0`).
4. **Content-Addressed pnpm Store Cache (`.github/actions/mj-setup/action.yml` + `store-key.mjs`):**
   - Keys the pnpm store on lockfile package content rather than workspace link hashes, avoiding `actions/setup-node`'s shared-key poisoning where a non-installing job saves a near-empty store.
5. **Dynamic LPT Test Shard Planner (`.github/scripts/plan-test-shards.mjs`):**
   - Reads `turbo run test --dry=json` + rolling timing history, balances shards longest-first with `PER_TASK_OVERHEAD_SECONDS=3`, spreads heavy Angular DOM suites (`HEAVY_SUITE_SECONDS=200`) evenly to avoid runner OOMs, and splits oversized Vitest suites (`--split-above=240`) using a two-step build-then-`turbo run test --only -- --shard=j/k` pattern so pass-through args never bust upstream Turbo build hashes.

### 3.2 When Remote Cache Helps vs When Pre-Built Artifacts / npm Help

A critical architectural mistake is assuming "just turn on `TURBO_TOKEN` in BizApps repos" eliminates upstream recompilation. It does **not** — because downstream repos operate in two structurally different build modes:

| Scenario / Dependency Layer | What Breaks Naive Reuse | Right Reuse Mechanism |
|---|---|---|
| **Published mode (`lts/*`, `main` release PRs, active releasing `next`) — `@memberjunction/*` & upstream `@mj-biz-apps/*`** | Already pre-built on npm; nothing to compile upstream. | **npm registry + content-addressed pnpm store cache** (`store-key.mjs`). Zero upstream compilation. |
| **Published mode — repo's own packages (`build`, `test`, `test:types`, `publish`, `canary-install`)** | Today 0/23 repos cache `.turbo/cache` across jobs or runs, so every job recompiles the same 4–10 packages cold. | **Turbo Remote Cache** (on trusted `next`/`lts/*`/`main` runs) **+ per-repo GHA `turbo-v1` / `turbo-test-v1` seeds** (read-only on PRs) **+ `turbo-run-*` intra-workflow handoff**. |
| **`next` / edge workspace mode (`mj dev workspace`) — `MemberJunction/MJ` (~300 packages)** | Turbo Remote Cache hashes from standalone `MemberJunction/MJ` **cannot match** inside a synthesized multi-repo workspace (different workspace root `package.json`, `pnpm-lock.yaml`, `turbo.json`, `globalDependencies`, and relative paths `MJ/packages/...`). | **Pre-built `mj-dist.tar.gz` artifact** hydrated directly into `../MJ` by `actions/open-app-setup` (zero MJ compilation). |
| **`next` / edge workspace mode — upstream sibling BizApps (`bizapps-common`, `bizapps-tasks`, `bizapps-accounting`, `bizapps-orders`, etc.)** | Today `mj-next-workspace.mjs` clones and compiles ALL upstream siblings from scratch via `pnpm -r run build` on every single run — `bizapps-sales` rebuilds 5 upstream repos every PR! | **Cascading pre-built `<repo>-dist.tar.gz` artifacts** published by every upstream BizApp on push to `next`, hydrated alongside `mj-dist` before compilation begins. |
| **Host-bootstrapping jobs (`bizapps-collaboration`, Playwright smoke, Clean-DB composition)** | `MJAPI` & `MJExplorer` need gitignored class-registration manifests written into source trees, not just `dist/`. | **`mj-host-artifacts.tar.gz`** (extending `test.yml`'s `generated-host-artifacts.tar.gz` pattern) or deterministic `mj codegen manifest` run against already-hydrated `dist/` without recompiling MJ. |

### 3.3 Concrete Downstream Reuse Architecture

#### 1. Cascading Pre-Built `dist/` Artifact Chain (`mj-dist` + `<app>-dist`)

```mermaid
flowchart LR
  MJ["MemberJunction/MJ (push to next)"] -->|publishes| MJD["mj-dist @ commit SHA (all MJ packages dist/)"]
  COMMON["bizapps-common (push to next)"] -->|hydrates mj-dist and publishes| CD["bizapps-common-dist @ commit SHA"]
  TASKS["bizapps-tasks (push to next)"] -->|hydrates mj + common and publishes| TD["bizapps-tasks-dist @ commit SHA"]
  ACCT["bizapps-accounting (push to next)"] -->|hydrates mj + common + tasks and publishes| AD["bizapps-accounting-dist @ commit SHA"]
  SALES["bizapps-sales PR (Level 4)"] -->|hydrates 6 pre-built dists in ~20s, compiles ONLY sales/*| SBUILD["sales build + test"]

  MJD --> COMMON & TASKS & ACCT & SALES
  CD --> TASKS & ACCT & SALES
  TD --> ACCT & SALES
  AD --> SALES
```

**Required upgrades over today's `mj-next-workspace.mjs` + `MJ/.github/workflows/build.yml`:**
1. **Transport upgrade (GHCR OCI artifacts vs GHA artifacts):**
   - Today `mj-next-workspace.mjs` fetches `mj-dist` via `gh run download <runId> -R MemberJunction/MJ -n mj-dist`, which expires after 7 days (`retention-days: 7`), only runs when `packages/**` changed on `next`, and hits cross-repo permission edge cases for private/internal repos (`bizapps-caliber`).
   - **Recommended design:** Publish pre-built `dist/` tarballs as OCI artifacts to GitHub Container Registry (`ghcr.io/memberjunction/ci-dist/<repo>:<commit-sha>` + `:next-latest` tag with commit SHA annotation) using `oras push` / `oras pull` on trusted `push` to `next` runs. Benefits: native org-scoped read auth via `GITHUB_TOKEN` (including private/internal repos granted package read), fast CDN pulls, content-addressable SHA-256 digest verification, and clean lifecycle retention (keep last 20 commits per repo). *(Alternative: keep GHA `actions/upload-artifact` with `retention-days: 30` and widen `MJ/build.yml` lookup to the newest successful run with an unexpired artifact — tracked in Open Decision #2.)*
2. **Sibling `dist/` hydration in `actions/open-app-setup`:**
   - Extend `fetch-dist` to loop over `MJ` **and** every cloned upstream sibling in topological order, resolving the newest commit on each sibling's `next` whose `reusable-build-test` succeeded and hydrating its `<repo>-dist` tarball.
   - Any repo whose `dist/` hydrated cleanly is skipped during compilation (`!(hydratedRepos.has(p.repo))`), leaving only the target PR's own packages to compile.
3. **Fix the fallback cache key bug:**
   - Change `mj-next-workspace.mjs`'s fallback GHA cache key from `mj-next-dist-v1-${mjSha}-${hashOfAppPackageJsons}` to `mj-next-dist-v2-${runner.os}-${nodeMajor}-${mjSha}`. MJ's compiled `dist/` depends strictly on MJ's commit and runtime, never on the downstream app's `package.json`.
4. **Replace `pnpm -r run build` with Turbo in fallback builds:**
   - When a fallback source build is needed (e.g., an uncached sibling commit), generate a parent `turbo.json` and run `turbo run build` per topological level with local `.turbo/cache` enabled, rather than `pnpm -r` which discards all caching.

#### 2. Standardizing Turbo Config & Remote Cache Across All 23 BizApps

Every `bizapps-*` repo updates its `turbo.json` to match MJ's contract:
- `"remoteCache": { "signature": true }`
- Explicit `inputs` excluding `**/*.md`, `**/*.test.ts`, `**/*.spec.ts` from `build` (so editing docs or unit tests produces a 100% `build` cache hit, matching MJ's `turbo.json` lines 10–19!)
- Explicit `env` declarations on `test` tasks (following `bizapps-forms/turbo.json`'s Redis/CI strict-env pattern) and `passThroughEnv` only on `cache: false` tasks (`start`).
- Org-level `TURBO_TEAM` / `TURBO_API` variables and `TURBO_TOKEN` / `TURBO_REMOTE_CACHE_SIGNATURE_KEY` secrets scoped to all `bizapps-*` repositories in GitHub Org Settings.

#### 3. Cache Key, Signature & Security Boundary Matrix

| Cache / Artifact Tier | Writer(s) | Reader(s) | Signing / Integrity | Poisoning Mitigation |
|---|---|---|---|---|
| **Turbo Remote Cache** (`TURBO_TEAM`) | Trusted `push` / `schedule` / `release` on `next`, `main`, `lts/**` ONLY | Same trusted runs *(+ PRs only if a dedicated read-only self-hosted `TURBO_API` token is adopted; see Open Decision #3)* | HMAC-SHA256 (`TURBO_REMOTE_CACHE_SIGNATURE_KEY`); unsigned/bad-sig entries treated as misses | `pull_request` / `pull_request_target` never receive write secrets (statically asserted by CI guard test). |
| **Per-repo GHA `turbo-v1` & `turbo-test-v1` seeds** | Trusted `push` / `schedule` on `next` / `lts/**` | All runs incl. fork & same-repo PRs (read-only) | GitHub Actions ref-scoped cache isolation | GitHub forbids PR branches from writing to `next`'s cache scope; PR incremental deltas write only to `turbo-pr-build-v1-<pr-ref>`. |
| **Cross-repo `<repo>-dist` tarballs** (GHCR OCI or GHA artifact) | Trusted `push` to `next` after `build` + manifest gates pass | Downstream `next`-mode CI runs | Immutable `<commit-sha>` tag + SHA-256 manifest digest | Never written by PRs; consumer checks out exact `<commit-sha>` matching the artifact digest. |
| **Intra-run handoff** (`turbo-run-<run_id>-<attempt>`, `generated-host-artifacts.tar.gz`) | Single workflow's `build` job | Same run's downstream `test` / `esm-guard` / `smoke` jobs | Run-scoped key + deleted by `cleanup` job | Zero cross-run persistence; cleanup protects the 10 GB repo cache budget from evicting `next` seeds. |

#### 4. Closing MJ's Own Gap: Sharding `.github/workflows/release-test.yml`

Inside `MemberJunction/MJ`, `.github/workflows/release-test.yml` (invoked by `publish.yml` via `uses: ./.github/workflows/release-test.yml` with `secrets: inherit`) currently executes all ~307 package suites on a single runner (`timeout-minutes: 150`, `--concurrency=2`) because it was never wired to `.github/scripts/plan-test-shards.mjs`.

**Concrete Plan for `release-test.yml`:**
1. Split `release-test.yml`'s monolithic `unit-tests` job into the exact topology already proven in `test.yml`:
   - `build` (restores `turbo-v1` + signed remote cache, runs `pnpm run build`, uploads `generated-host-artifacts.tar.gz`, saves `turbo-run-<run_id>-<attempt>`, runs `plan-test-shards.mjs --shards=8 --split-above=240` with restored `shard-timings-v1`)
   - `test` (8-way matrix, `fail-fast: false`, Redis service container, restores `turbo-run-*` + `generated-host-artifacts.tar.gz`, runs whole + split Vitest sub-shards + `check-redis-suites-ran.mjs`)
   - `typecheck` (replays `dist/` from `turbo-run-*` and runs `npx turbo run test:types`)
   - `unit-tests-gate` (single verdict gate read by `publish.yml`'s `build-and-publish` `needs:`)
   - `cleanup` (deletes `turbo-run-<run_id>-<attempt>`).
2. Because `publish.yml` runs on `main` (trusted push, never `pull_request`), every shard receives `TURBO_TOKEN` + `TURBO_REMOTE_CACHE_SIGNATURE_KEY` via `secrets: inherit` and executes `check-turbo-cache-env.mjs`.
3. **Expected impact:** Release validation drops from **60–150 minutes (with OOM risk)** to **~15–20 minutes wall clock**, removing the primary bottleneck on every MJ Edge and LTS release.

---

## 4. Standardizing `mj-app.json` Compatibility Contract & Version Alignment Policy

### 4.1 Resolving the Split Contract

Today's estate is split across two incompatible conventions (`>=6.3.0-edge.4 <6.4.0` vs `>=6.3.0-edge.1 <7.0.0`, plus `^` vs bounded peer ranges and `<7.0.0`/`<6.0.0`/`<2.0.0` sibling caps). Because MJ minor releases carry schema migrations and entity changes (`release-lines.json` marks `dbImpact: "schema"` across `6.1`, `6.2`, and `6.3`), an open `<7.0.0` upper bound lets `mj app install` silently install an untested app onto a future MJ minor.

### 4.2 Canonical Version & Compatibility Policy

| Surface | Canonical Format (Example: MJ `6.3` Line / App Major `7`) | Rationale & Enforcement |
|---|---|---|
| **`mj-app.json` → `mjVersionRange`** | **Minor-bounded:** `">=6.3.0-edge.4 <6.4.0"` (graduating to `">=6.3.0 <6.4.0"` at 6.3 GA) | Matches `release-lines.json` and `check-mj-line.mjs`. Prevents untested installs on MJ `6.4+` while permitting all patches (`6.3.1`, `6.3.2`, …) and strictly forward edge bumps on `next`. |
| **`packages/*/package.json` → `peerDependencies["@memberjunction/*"]`** | **Minor-bounded:** `">=6.3.0-edge.4 <6.4.0"` (never bare `^6.3.0-edge.4` or exact `6.3.0-edge.4`) | Resolves the contradiction between `OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md` §4.4 and `RELEASE_LINES.md`. Identical contract at both npm and `mj-app.json` layers. |
| **`packages/*/package.json` → `devDependencies["@memberjunction/*"]` & root `package.json`** | Exact line baseline pin (`6.3.0-edge.4` → `6.3.0`) matching `release-lines.json#lines.<line>.mjVersion` | Deterministic lockfile on `published` mode; updated atomically when graduating a line. |
| **`mj-app.json` → `dependencies.<sibling>.version`** | **Major-bounded to line's `appMajor`:** `">=7.0.0 <8.0.0"` (for App v7 / MJ 6.3 line) | Each BizApp major aligns 1:1 with an MJ release line (`appMajor: 5` on MJ 6.2, `appMajor: 7` on MJ 6.3). Eliminates stale `<6.0.0` / `<7.0.0` caps blocking composition. |
| **`packages/*/package.json` → `peerDependencies["@mj-biz-apps/<other-app>-*"]`** | **Major-bounded:** `">=7.0.0 <8.0.0"` (or `^7.0.0`, semantically equivalent for `>=1.0.0`) | Allows minor/patch upgrades of upstream BizApps without breaking peer resolution while preventing cross-line major mixing. |
| **Intra-repo `@mj-biz-apps/<this-app>-*` dependencies** | Exact lockstep version (managed by Changesets `fixed: [["@mj-biz-apps/*"]]`) | Unchanged from current standard. |

### 4.3 Automated Alignment Tooling & Drift Checks

1. **Unified CI Drift Gate (`reusable-repo-checks.yml`):**
   - Consolidate `check-mj-line.mjs`, `check-dependency-model.mjs`, and `sync-mj-app-version.mjs` in `MemberJunction/mj-ci`.
   - Assert five invariants on every PR:
     1. Every `@memberjunction/*` peerDependency across all publishable packages matches `release-lines.json`'s active line range (no mixed exact/caret/bounded ranges inside one repo).
     2. `mj-app.json#mjVersionRange` equals `packages/Entities/package.json#peerDependencies["@memberjunction/core"]`.
     3. Every `mj-app.json#dependencies` entry carries a bounded upper cap matching the target line's `appMajor` (no open `*`, no stale `<6.0.0` on a 6.3 line).
     4. Every `packages/*/package.json` matches `mj-app.json#packages` declarations (no orphaned/undeclared packages).
     5. For active edge lines on `next`, `mjVersion` moves strictly forward within the same `major.minor` and never downgrades.
2. **Automated Line-Graduation & Alignment CLI (`mj-ci` `align-release-line` workflow):**
   - A `workflow_dispatch` job in `MemberJunction/mj-ci` taking `mj_line` (e.g., `6.3`) and `target_mj_version` (e.g., `6.3.0-edge.5` or `6.3.0`):
     1. Reads the live BizApps DAG from all `bizapps-*` repos' `mj-app.json` (reusing the discovery logic already in `MJ/docs-site/scripts/bizapps-guide.mjs`).
     2. Traverses repos in topological order (Layer 0 → Layer 4), updating `release-lines.json`, `mj-app.json`, `packages/*/package.json`, and `pnpm-lock.yaml`, and opening a standardized PR via `blue-cypress-ci-bot` (`chore(deps): align MJ line 6.3 → 6.3.0-edge.5`).
     3. Supports `--dry-run` audit mode to publish a weekly **Estate Version Skew Matrix** into a rolling GitHub Issue / Job Summary showing every repo's current `mjVersionRange`, `appMajor`, sibling bounds, and drift status.

---

## 5. Downstream Compatibility Matrix & Multi-App Composition Smoke Test

### 5.1 Nightly & Pre-Release MJ → Tier-1 BizApps Compatibility Matrix

Hosted in `MemberJunction/mj-ci` (or triggered from `MemberJunction/MJ` via `repository_dispatch` / `workflow_call`):

- **Triggers:**
  - **Nightly (`04:00 UTC`):** Runs against `MJ/next` (edge) and the active certified LTS line (e.g., `MJ/lts/6.2`).
  - **Pre-release (`workflow_dispatch` / MJ release-candidate hook):** Invoked before cutting a minor/certified MJ release so downstream breaks surface before npm publish.
  - **On-demand PR canary:** Maintainers can add the `run-downstream-matrix` label to high-risk MJ core/ORM/Angular/OpenApp PRs to test that PR's compiled `mj-dist` against Tier-1 BizApps before merging to `next`.
- **Tier-1 Canary Matrix (8 repos spanning every DAG layer & integration surface):**
  - **Layer 0 (Foundation):** `bizapps-common`, `bizapps-sonar`
  - **Layer 1:** `bizapps-tasks`
  - **Layer 2:** `bizapps-accounting`, `bizapps-forms`, `bizapps-collaboration`
  - **Layer 3–4:** `bizapps-orders`, `bizapps-sales`
- **Per-Cell Execution:**
  1. Hydrates the exact MJ commit's `mj-dist` + upstream sibling `<repo>-dist` artifacts via `actions/open-app-setup` (with `MJ_NEXT_REF=<mj-sha>`).
  2. Runs `build`, `test:types`, unit `test`, and `mj-floor-compat` (`BCSaaS` pattern).
  3. Reports into a single rolling **Downstream Compatibility Alarm** issue (using MJ's `backstop-alarm.mjs` single-issue red-comments / green-auto-closes pattern — zero issue spam).

### 5.2 DAG-Ordered Multi-App Clean-DB Composition Smoke Test

Single-repo CI cannot catch cross-app SQL view collisions, missing upstream views, duplicate entity/action registrations, or pool teardown races that only occur when multiple BizApps coexist in one database and one `MJAPI` process. This nightly/pre-release workflow builds a **single clean database from scratch** and installs the full BizApps graph in topological order.

```mermaid
flowchart TD
  DB["1. Fresh DB Container (SQL Server 2022 + PostgreSQL 17 lanes)"] --> CORE["2. MJ Core Migrate + Seed + Provision mj_rls_codegen and mj_api_svc"]
  CORE --> DAG["3. Topological Layer Loop (computed dynamically from mj-app.json)"]
  DAG --> L0["Layer 0: Common, Sonar"]
  L0 --> G0["Per-Layer Gate: sp_refreshview + CodeGen (MJ_CODEGEN_NO_AI=1)"]
  G0 --> L1["Layer 1: Tasks, Secure Messaging, Voting"]
  L1 --> G1["Per-Layer Gate"]
  G1 --> L2["Layer 2: Accounting, Collaboration, Committees, Contracts, Forms, Issues, Community, Caliber, ..."]
  L2 --> G2["Per-Layer Gate"]
  G2 --> L34["Layers 3-4: Orders, FP&A, ATS, Referrals, Marketplace -> Sales, Marketing"]
  L34 --> BOOT["4. Composed Runtime Verification (Strict Subclasses + Action ClassFactory + Pool Lifecycle + RLS Reconcile + MJAPI Boot)"]
```

#### Deterministic Zero-AI CodeGen Enforcement

- Every CI CodeGen invocation sets **`MJ_CODEGEN_NO_AI=1`** (already wired in `packages/CodeGenLib/src/Config/config.ts:1331`, forcing `advancedGeneration.enableAdvancedGeneration = false`).
- Add a defensive smoke assertion scanning CodeGen logs for any `AIPromptRunner` / candidate model fallback attempts (`0` allowed when `MJ_CODEGEN_NO_AI=1`), permanently eliminating the 346-model uncredentialed AI thrash observed across 6 repos in `smoke-db-logs/`.

#### Five Hard-Fail Composition Gates (Mapped 1:1 to `smoke-db-logs/` Failures)

| # | Gate | Defect Prevented | Implementation Mechanism |
|---|---|---|---|
| **1** | **Per-Layer `sp_refreshview` & View Integrity Gate** | Cascading SQL view failures (`vwTasksGenerated` duplicate `RootParentID` causing 515 hits in `community` + 497 in `referrals`; missing `__mj_BizAppsCommunity.vwCommunityMemberProfiles`). | Immediately after *each* DAG layer migrates + runs CodeGen, execute a SQL check running `sp_refreshview` (SQL Server) / `SELECT * FROM <view> WHERE 1=0` (PostgreSQL) across `__mj` and all installed `__mj_BizApps*` schemas. Fail on the **exact offending layer** before cascading downstream. |
| **2** | **Strict Entity Subclass Registration Gate (`MJ_SYNC_STRICT_SUBCLASSES=1`)** | Silent fallback to generic `BaseEntity` (`No entity subclass is registered for 'MJ_BizApps_Accounting: Finance Exception Types'`). | Small additive flag in `packages/MetadataSync/src/lib/entity-subclass-guard.ts`: when `MJ_SYNC_STRICT_SUBCLASSES=1`, `DescribeMissingEntitySubclass` throws/exits non-zero instead of logging a warning and continuing. Enabled on all composition smoke and `clean-room-gate` runs. |
| **3** | **Action & Server ClassFactory Resolution Gate** | Unregistered action drivers (`Could not find a class for action Common.LogActivity.`, 438 hits in `generated2.log`). | After loading all installed apps' `dynamicPackages.server` + class-registration manifests in a headless Node verifier, query `MJ: Actions` for every active `Custom` / `Generated` action and assert `MJGlobal.Instance.ClassFactory.GetRegistration(BaseAction, driverClass)` is non-null. Same check for all non-virtual entities (`BaseEntity` subclass registered). |
| **4** | **Connection Pool Lifecycle & Clean-Exit Gate** | `Connection pool is closed. Cannot execute SQL query.` (`mj-metadata.log`, `tasks-metadata.log`). | Wrap every `mj migrate`, `mj codegen`, and `mj sync push` invocation in the smoke runner with a structured log assertion failing on `Connection pool is closed`, `UnhandledPromiseRejection`, or non-zero exit — plus track open SQL handles during shutdown so teardown races fail deterministically. |
| **5** | **Dual-Dialect (SQL Server + PostgreSQL) & Non-Exempt RLS Boot Gate** | Silent PG migration drift (`ats` 63:1, `marketplace` 15:1, `orders` 183:131, `contracts` 26:17, `collaboration` 25:12) and runtime RLS breakage. | Run the full composition on **SQL Server 2022** (blocking) and **PostgreSQL 17** (ratcheted: repos with 100% PG parity are blocking immediately; the 5 asymmetric repos run in a tracked ratchet list that fails if any *new* T-SQL migration lacks a `.pg.sql` counterpart while the backlog burns down). Provision separate `mj_rls_codegen` and non-exempt `mj_api_svc` logins, run `mj rls reconcile --mode=sensitive --skip-classify`, boot `MJAPI`, and verify `/healthcheck` + GraphQL schema introspection. |

---

## 6. Zero-Boilerplate Shared Playwright Smoke Harness

### 6.1 Closing the 17/23 E2E Blind Spot

Seventeen of 23 `bizapps-*` repositories currently have **zero** browser/UI tests, while the three repos with substantial suites (`sales` 31, `accounting` 8, `collaboration` 8) each built bespoke harnesses with incompatible authentication strategies (headed interactive MSAL login in `sales`, magic-link `sessionStorage` in `accounting`, persona JSON in `collaboration`, and an expiring base64 browser profile secret `E2E_PW_PROFILE_B64` in MJ's `release-test.yml`).

Copying a bespoke Playwright setup into 17 more repos would repeat the exact 250-workflow maintenance trap. Instead, we ship **one shared smoke harness** (`reusable-playwright-smoke.yml` + `actions/playwright-smoke` in `MemberJunction/mj-ci`) that works out of the box with **zero test code required per repo**.

### 6.2 How Zero-Boilerplate Discovery Works

1. **Zero-Config Default (metadata-driven):**
   - The harness boots an ephemeral SQL Server container (using the repo's already-tested migrations + upstream deps), boots `MJAPI` (with the app's server packages linked/installed from hydrated `dist/` — no MJ recompile), and serves a pre-built `MJExplorer` shell containing the app's client packages (`mj-app.json#packages.client`).
   - It reads the app's `MJ: Applications` and `NavItems` metadata (and the app's owned entities from `__mj.Entity` where `SchemaName = <mj-app.json#schema.name>`) directly from GraphQL to auto-discover:
     - Every top-level application route / nav item
     - Every registered custom dashboard / resource component
     - Primary entity grid views and new/detail forms (bounded to a configurable max count per run, default all app nav items + top 10 entities, so runs stay <5 minutes).
2. **Optional Declarative Config (`smoke.config.json`, ~10–15 lines):**
   - Repos can optionally drop a tiny `smoke.config.json` to specify seed-data scripts (e.g., loading sample records so detail forms render real rows), extra routes/deep links, or temporary route-scoped axe-core exclusions with mandatory expiry/issue references.
3. **Composable with Custom Domain Specs:**
   - Repos that already maintain rich domain suites (`bizapps-sales`, `bizapps-accounting`, `bizapps-collaboration`) pass `extra_specs_dir: test-harnesses/playwright/specs` to `reusable-playwright-smoke.yml`, reusing the exact same booted stack and auth session rather than maintaining duplicate boot/teardown scripts.

### 6.3 Headless CI Authentication (No Expiring Profiles, No Human Popups)

Instead of requiring interactive MSAL sign-in or rotating 30-day `E2E_PW_PROFILE_B64` secrets across 23 repos:
- Reuse the **local CI auth harness pattern** from `MJ/docker/regression/` (seeded deterministic test user(s) + CI-only local dev auth provider / minted local JWT accepted only when `MJ_CI_TEST_AUTH=1` and bound exclusively to `127.0.0.1`).
- Zero external IdP flakiness, zero secret distribution to PRs, and works identically locally (`npx @memberjunction/open-app-smoke`) and in GitHub Actions. *(Tracked in Open Decision #5.)*

### 6.4 Universal Runtime Assertions (Executed on Every Auto-Discovered Route)

| Assertion | What It Catches | Enforcement |
|---|---|---|
| **Route shell & nav hydration** | Missing Angular `@RegisterClass` manifest entries, broken lazy chunks, `NullInjectorError`, blank screens. | Hard fail |
| **Zero uncaught `pageerror`** | Runtime TypeScript/Angular exceptions during component init or view rendering. | Hard fail |
| **Zero `console.error`** | Failed entity loads, missing metadata, Angular template errors (strict, tiny versioned ignore list only for known upstream browser noise — never wildcards). | Hard fail |
| **Zero GraphQL / HTTP ≥ 400 errors** | Intercepts every `/graphql` response and asserts HTTP 200 and empty/absent `errors[]` — catching broken SQL views, RLS denials, and missing server resolvers end-to-end. | Hard fail |
| **Zero broken static assets (404)** | Missing JS/CSS/font/image assets in packaged Angular libraries. | Hard fail |
| **Grid & form render check** | Confirms entity grid renders rows or valid empty-state (no infinite loading spinner >15s) and detail/create form mounts without crash. | Hard fail |
| **`@axe-core/playwright` WCAG 2.1 AA scan** | Accessibility regressions (missing labels, broken ARIA roles, contrast violations). | Phase 1–2: report + baseline ratchet (`critical` blocks); Phase 3: `critical` + `serious` block. |
| **Failure diagnostics bundle** | Uploads Playwright `trace.zip`, full-page screenshots, `mjapi.log`, and a structured GraphQL error summary in `$GITHUB_STEP_SUMMARY`. | Always on failure |

---

## 7. Phased Rollout Plan, Success Metrics, Risks & Open Decisions

### 7.1 Phased Rollout Schedule

| Phase | Window | Concrete Deliverables | Exit Gate |
|---|---|---|---|
| **Phase 0: Foundations** | Weeks 1–2 | 1. Stand up `MemberJunction/mj-ci` with Wave 1 reusable workflows, composite actions (`open-app-setup`, `turbo-cache-setup`, `publish-open-app`), Renovate preset, and static security/structure test suite.<br/>2. In `MemberJunction/MJ`: shard `release-test.yml` via `plan-test-shards.mjs`; harden `build.yml` `mj-dist` publication (OCI/GHCR or 30d artifact + host manifests); add `MJ_SYNC_STRICT_SUBCLASSES=1` to `MetadataSync`; add headless Action/Entity ClassFactory verifier script.<br/>3. Confirm org-level `TURBO_TOKEN`, `TURBO_TEAM`, `TURBO_REMOTE_CACHE_SIGNATURE_KEY` access for `bizapps-*` repos. | `mj-ci` self-tests green; MJ `release-test.yml` completes sharded in <25 min; `mj-dist` pull verified from a second repo. |
| **Phase 1: 3-Repo Pilot** | Weeks 3–4 | Migrate **3 diverse pilot repos** to thin `mj-ci` callers + `remoteCache.signature: true` + Wave 2 gates:<br/>• **`bizapps-common`** (Layer 0, gold-standard workflow source, 74 PG migrations, `clean-room-gate`, `schema-consistency`)<br/>• **`bizapps-accounting`** (Layer 2, `pg-migrations.yml`, 8 Playwright specs, hit `entity-subclass-guard` warning in smoke logs)<br/>• **`bizapps-contact-center`** (immediately closes `test_in_ci=0` for its 41 unit tests + 5 specs and validates zero-boilerplate Playwright smoke on a 0-E2E repo; *optional 4th pilot: `bizapps-forms` to validate `host-truth-gate` + `distribution-gate`*).<br/>Cut at least one real npm OIDC release through `actions/publish-open-app`. | Zero OIDC publish regressions; ruleset contexts migrated cleanly with zero hung PRs; measurable build-time drop & Turbo cache hits recorded on all 3 pilots. |
| **Phase 2: Estate Rollout & Matrix Launch** | Weeks 5–8 | 1. Migrate remaining 20 `bizapps-*` repos in DAG waves: **Wave 2a** (`tasks`, `sonar`, `secure-messaging`, `voting`) → **Wave 2b** (`forms`, `collaboration`, `committees`, `contracts`, `issues`, `caliber`, `community`, `planning`, `credentialing`) → **Wave 2c** (`orders`, `fpna`, `ats`, `referrals`, `marketplace`, `sales`, `marketing`). Fix `bizapps-community` (0 GHA caching) and onboard `credentialing`/`planning`/`referrals` onto `open-app-setup`.<br/>2. Turn on `<repo>-dist` publication on all Layer 0–3 repos.<br/>3. Run `align-release-line` to unify `mj-app.json` and `@memberjunction/*` bounds across all 23 repos.<br/>4. Launch Nightly **MJ → Tier-1 Compatibility Matrix** and **Full DAG Clean-DB Composition Smoke** (SQL Server blocking + PostgreSQL ratcheted).<br/>5. Enable `reusable-playwright-smoke.yml` across all 17 repos currently at 0 E2E tests. | 23/23 repos consuming pinned `mj-ci` workflows; 23/23 executing unit tests in CI; 23/23 aligned on `mj-app.json` bounds; nightly matrix & composition smoke green for 7 consecutive nights. |
| **Phase 3: Enforcement & Deprecation** | Weeks 9–10 | 1. Rewrite [`guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md`](../guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md) to replace §2 copy-paste steps with `MemberJunction/mj-ci` caller stubs.<br/>2. Enable weekly org compliance audit workflow checking all `bizapps-*` repos for `mj-ci` pinning, `remoteCache.signature: true`, `test_in_ci`, and ruleset parity.<br/>3. Burn down PG dialect backlog in `ats`, `marketplace`, `orders`, `contracts`, `collaboration` and promote `pg-migrations` from ratchet to strict.<br/>4. Promote Tier-1 Compatibility Matrix & Clean-DB Composition Smoke to pre-release gate for MJ minor/LTS releases. | Zero legacy copy-pasted workflow variants remaining; compliance audit 100% green across estate. |

### 7.2 Success Metrics

| Metric | Verified Baseline | Phase 1 Target (Pilots) | Phase 2–3 Target (Full Estate) |
|---|---:|---:|---:|
| Distinct workflow variants across 23 `bizapps-*` repos | **250 files** (e.g. 20 `changes.yml`, 15 `publish.yml`, 14 `build.yml`) | 3 pilot repos on 1 shared version | **1 shared version** per workflow class across 23/23 repos |
| `bizapps-*` repos using Turbo remote cache + local seeds | **0 / 23** | 3 / 3 pilots (>70% hit rate on warm `next`) | **23 / 23** (>75% hit rate on warm runs) |
| Upstream compiled `dist/` reuse in `next` mode | MJ only in partial repos; **0** upstream BizApps | MJ + `common` hydrated | **All Layer 0–3** hydrated; `bizapps-sales` compiles only its own packages |
| `MemberJunction/MJ` `release-test.yml` wall-clock runtime | **60–150 min** (single runner, OOM-prone) | **<25 min** (8-way sharded, zero OOMs) | **<20 min** |
| `bizapps-*` repos executing unit tests in CI | 21 / 23 (`contact-center` 41 tests skipped; `credentialing` 0) | `contact-center` active | **23 / 23** (or explicit audited `allow_zero_tests`) |
| `bizapps-*` repos with automated UI/Playwright smoke | **6 / 23** (17 at zero) | +1 pilot (`contact-center`) | **23 / 23** (zero-boilerplate smoke + existing custom suites) |
| `bizapps-*` repos with PG migration CI gate | **3 / 23** | +1 (`common`) | **100% of repos with migrations** (ratchet → strict) |
| `mj-app.json` upper-bound consistency | Split (13 `<6.4.0` vs 11 `<7.0.0`; 4 active MJ pins) | 3 / 3 aligned | **23 / 23** aligned to canonical line contract |
| Clean-DB multi-app composition smoke failure rate | **16 / 66 logs failed** (5 recurring defect classes) | All 5 hard-fail gates live | **0 / N** on nightly `next` + pre-release |

### 7.3 Risks & Mitigations

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| **npm OIDC publish breaks on reusable workflow migration** (`job_workflow_ref` mismatch) | High (if naive `workflow_call` is used) | High (blocks releases) | Keep `publish` job in caller's `.github/workflows/publish.yml` and call `actions/publish-open-app` **composite action** (§2.4); validate on a real pilot release in Phase 1 before touching the remaining 20 repos. |
| **GitHub branch rulesets hang PRs on "Expected" after check-name rename** | High (if uncoordinated) | Medium | Use the 3-step scripted ruleset transition (`add new contexts → merge PR → prune old contexts`) per repo; test on `bizapps-contact-center` first. |
| **Turbo remote cache poisoning from untrusted PRs** | Low (if gated) / Critical (if misconfigured) | Critical | Port MJ's exact `github.event_name != 'pull_request'` env guard + `check-turbo-cache-env.mjs` preflight + `turbo-remote-cache-coverage.test.mjs` static test into `mj-ci`. |
| **Cross-repo `dist/` artifact expiry or auth failures for internal repos (`bizapps-caliber`)** | Medium | Medium | Prefer GHCR OCI artifacts (`ghcr.io/memberjunction/ci-dist/...`) with deterministic SHA tags + keep automatic source-build fallback via Turbo so an artifact outage slows CI rather than breaking it. |
| **PostgreSQL parity gate blocks feature PRs in asymmetric repos (`ats`, `marketplace`, `orders`, `contracts`, `collaboration`)** | High (if turned on strict on Day 1) | High | Ship `enable_pg_parity: ratchet` mode first (only newly added T-SQL migrations must ship `.pg.sql`; existing gap list is tracked and can only shrink). |
| **Playwright smoke flakiness erodes developer trust** | Medium | Medium | Run Playwright smoke initially as nightly + non-blocking PR check during Phase 1–2; use deterministic local CI test auth (no MSAL popups), single serial worker, generous hydration timeouts, and full trace/log upload on failure. Promote to required check only after ≥14 consecutive green nights. |
| **Coordinating 23 repo migrations creates review fatigue** | Medium | Medium | Automate PR generation + Renovate bumping + ruleset updates via `mj-ci` scripts; roll out in small DAG waves (3 pilots → 4 → 9 → 7). |

### 7.4 Open Decisions for Reviewers (`@cadam11` & `@rkihm-BC`)

Please confirm or override the default recommendation on each decision below before Phase 0 implementation begins:

| # | Decision | Options | Recommended Default |
|---|---|---|---|
| **1** | **Where reusable workflows & actions live** | **A.** New public repo `MemberJunction/mj-ci` (clean independent semver tags, tiny action checkout, fast self-tests)<br/>**B.** Inside `MemberJunction/MJ/.github/workflows/reusable-*.yml` (no new repo, coupled to MJ repo size & tag namespace) | **Option A (`MemberJunction/mj-ci`)** |
| **2** | **Cross-repo pre-built `dist/` artifact transport (`mj-dist` & `<repo>-dist`)** | **A.** GHCR OCI artifacts via `oras` (`ghcr.io/memberjunction/ci-dist/<repo>:<sha>`, clean org auth for private/internal repos like `caliber`, flexible retention)<br/>**B.** GitHub Actions artifacts (`actions/upload-artifact` + `gh run download`, zero new registry surface, 30d retention, requires App token for private repos) | **Option A (GHCR OCI)** *(with Option B as fast Phase 0 bridge if GHCR org permissions take time)* |
| **3** | **Turbo Remote Cache on Pull Requests** | **A.** Match MJ `test.yml`: PRs receive **no** `TURBO_TOKEN` and restore read-only GHA `turbo-v1` / `turbo-test-v1` seeds from `next`<br/>**B.** Stand up a self-hosted read-only-token `TURBO_API` proxy so PRs get cross-PR remote cache *reads* without write capability | **Option A now** *(evaluate Option B only if PR cache hit rates under GHA seeds fall below 70%)* |
| **4** | **Canonical `mj-app.json` & `@memberjunction/*` peer upper bound** | **A.** Strictly minor-bounded `>=X.Y.Z <X.(Y+1).0` across all released lines (matches `RELEASE_LINES.md` & `check-mj-line.mjs`; update `OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md` §4.4 to match)<br/>**B.** Major-bounded `<7.0.0` / caret `^6.3.0` for schema-less packages only | **Option A (uniform minor-bounded)** |
| **5** | **Headless CI auth for shared Playwright smoke harness** | **A.** Deterministic local-only CI test-auth mode (`MJ_CI_TEST_AUTH=1` bound to `127.0.0.1`, aligned with `docker/regression/`, zero expiring secrets)<br/>**B.** Shared MSAL/Auth0 service-account profile secret (`E2E_PW_PROFILE_B64`) distributed via Org Secrets | **Option A (local CI test auth)** |
| **6** | **PG parity enforcement on the 5 asymmetric repos (`ats`, `marketplace`, `orders`, `contracts`, `collaboration`)** | **A.** Ratchet mode first (block any *new* T-SQL migration without `.pg.sql`, burn down historical backlog separately)<br/>**B.** Hard-fail immediately across all historical migrations | **Option A (ratchet-first)** |
| **7** | **Phase 1 pilot repository selection** | `bizapps-common` (L0 foundation) + `bizapps-accounting` (L2, PG + E2E + subclass guard) + `bizapps-contact-center` (fixes `test_in_ci=0` + first 0-E2E smoke pilot) *(optionally add `bizapps-forms` for `host-truth`/`distribution-gate`)* | **Confirm 3-repo trio (or approve adding `bizapps-forms`)** |
