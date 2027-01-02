# Tier 2 Plan: Shared BizApps CI Workflows, Compatibility Matrix & Downstream Compiled Artifact / Turbo Cache Reuse

**Status:** Plan only — revised to incorporate `@mj-core` and `@mj-maintainer` round-1 and round-2 review feedback; awaiting re-review before implementation  
**Reviewers:** `@mj-core`, `@mj-maintainer`  
**Scope:** `MemberJunction/MJ` CI/release infrastructure, shared reusable workflows & composite actions in `MemberJunction/mj-ci` for the 23-repository `bizapps-*` Open App estate (16 public + 7 non-public; per-repository specifics for non-public repos are tracked separately in an internal companion document), cross-repo compiled artifact & Turborepo cache reuse, `mj-app.json` version alignment, multi-app clean-DB composition smoke testing, and a zero-boilerplate Playwright UI smoke harness.  
**Related Docs:** [`guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md`](../guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md) · [`guides/BIZAPPS_GUIDE.md`](../guides/BIZAPPS_GUIDE.md) · [`guides/DEV_WORKSPACE_QUICKSTART.md`](../guides/DEV_WORKSPACE_QUICKSTART.md) · [`guides/TURBO_REMOTE_CACHE_GUIDE.md`](../guides/TURBO_REMOTE_CACHE_GUIDE.md) · [`guides/DEPENDENCY_SECURITY_GUIDE.md`](../guides/DEPENDENCY_SECURITY_GUIDE.md) · [`plans/lts-process.md`](./lts-process.md) · [`packages/OpenApp/PUBLISH_NO_BREAK_POLICY.md`](../packages/OpenApp/PUBLISH_NO_BREAK_POLICY.md) · [`plans/mj-health-signals-and-openapp-live-probes.md`](./mj-health-signals-and-openapp-live-probes.md)

---

## 1. Goals, Non-Goals, and Verified Current-State Baseline

### 1.1 Goals

1. **Eliminate workflow copy-paste drift across the 23-repo `bizapps-*` estate** by replacing 251 hand-copied workflow files (179 across the 16 public repos + 72 across the 7 non-public repos) and duplicated local actions/scripts with thin, SHA-pinned callers to versioned reusable workflows and composite actions in `MemberJunction/mj-ci`.
2. **Promote best-in-class quality gates trapped in single repositories** (`clean-room-gate`, `schema-consistency`, `pg-migrations`, `host-truth-gate`, `distribution-gate`, `canary-install`, `mj-compat`, `rls-invariant`) into opt-in/tiered shared workflows available to the entire estate.
3. **Extend MJ's proven CI speed and caching optimizations downstream — grounded in empirical cache correctness and graph equivalence** — using canonical per-repo compiled `dist/` artifacts (`mj-dist` + upstream sibling `<repo>-dist`), an isolated BizApps Turborepo remote cache with HMAC signing, layered read-only GitHub Actions cache seeds, and dynamic LPT shard planning in MJ's own `release-test.yml` (which ships independently as an immediate PR).
4. **Standardize the `mj-app.json` and `@memberjunction/*` compatibility contract** around uniform minor-bounded ranges (`>=X.Y.Z <X.(Y+1).0`), reconcile conflicting MJ documentation (`OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md` §4.4, `plans/lts-process.md` §3.2, `packages/OpenApp/PUBLISH_NO_BREAK_POLICY.md`), and provide resumable line-graduation tooling.
5. **Catch cross-repo breaking changes before release** via a nightly/pre-release MJ → Tier-1 BizApps compatibility matrix and a DAG-ordered multi-app clean-DB composition smoke test with deterministic zero-AI CodeGen and hard-fail gates for the five failure classes observed during local clean-DB multi-app bootstrap runs.
6. **Give the 16/23 BizApps repositories with zero E2E coverage immediate UI smoke protection** via one declarative, zero-boilerplate Playwright harness reusing MJ's existing local dev authentication (`MJ_DEV_AUTH_ENABLED` / `LocalDevProvider`).

### 1.2 Non-Goals

- **No monorepo consolidation.** The 23 `bizapps-*` repositories remain independent Open App repositories with independent release cadences and npm packages.
- **No weakening of MJ's untrusted-PR security boundary.** Write-capable cache tokens (`BIZAPPS_TURBO_TOKEN`, `BIZAPPS_TURBO_SIGNATURE_KEY`) and the release GitHub App key (`APP_PRIVATE_KEY`) are strictly scoped to exact-branch GitHub Environments (`next`, `main`, `lts/6.1`, `lts/6.2` — avoiding `lts/**` wildcards; §2.4.2) and will **never** be exposed to `pull_request` or `pull_request_target` workflows (including `backport.yml`). Where same-repository PRs or `backport.yml` must clone non-public upstream siblings, they use a separate read-only clone credential (§2.4.3). The BizApps estate uses its **own** Turbo team/key isolated from `MemberJunction/MJ`.
- **No rewrite of bespoke domain E2E suites.** Existing domain harnesses (`bizapps-sales`, `bizapps-accounting`, `bizapps-collaboration`) continue to run as app-specific extensions on top of the shared smoke harness.
- **No big-bang flag day and no deadlocking ruleset swaps.** Migration proceeds in phases (Foundations → 4-repo pilot → DAG wave rollout → Enforcement) using a non-deadlocking two-PR ruleset transition sequence.

### 1.3 Verified Current-State Baseline

**Audit Provenance & Scope Note:**
- **Live GitHub `next` audit (16 public `bizapps-*` repos, audited `2026-12-20` via GitHub API against `origin/next`):** exact commit SHAs, workflow counts, `ci-install` blob hashes, `mj-app.json` ranges, and migration file counts are recorded in Table 1.3.1 below. *(An earlier draft of this plan cited counts from local sibling checkouts, which included unpulled branches and inflated `mj-app.json` and PostgreSQL skew; all public figures below reflect live GitHub `next`.)*
- **Non-public repositories (7 internal/private `bizapps-*` repos in the 23-repo target set):** reported as **aggregates only** in this public document; per-repository inventory, gate gaps, and rollout specifics for non-public repositories are maintained in an internal companion document.
- **Out-of-scope repositories:** Additional `bizapps-*` repositories in the organization outside the 23-repo core Open App set (for example, the public `bizapps-tasks-github` connector repo) are **deliberately deferred** from Phases 0–2 and can adopt the same thin `mj-ci` callers in a follow-up wave.

#### Table 1.3.1 — Live GitHub `next` Snapshot of the 16 Public `bizapps-*` Repositories (`2026-12-20`)

| Public Repository | `next` Commit SHA | Workflows | `.github/actions/ci-install` | `mjVersionRange` | `migrations/` vs `migrations-pg/` (`.sql` count)* | E2E Specs | Active `lts/*` Branches |
|---|---|---:|---|---|---:|---:|---|
| `bizapps-common` | `e2cbbfc788` | 16 | Yes (`51da4d3b`) | `>=6.3.0-edge.4 <6.4.0` | 75 / 74 | 0 | `lts/6.2` |
| `bizapps-sonar` | `c26cdf94db` | 10 | Yes (`51da4d3b`) | `>=6.3.0-edge.4 <6.4.0` | 16 / 17 | 0 | `lts/6.1` |
| `bizapps-tasks` | `e0164f9336` | 11 | Yes (`51da4d3b`) | `>=6.3.0-edge.4 <6.4.0` | 29 / 26 | 0 | `lts/6.2` |
| `bizapps-secure-messaging` | `7bf808c573` | 10 | Yes (`51da4d3b`) | `>=6.3.0-edge.4 <6.4.0` | 5 / 6 | 1 | `lts/6.1` |
| `bizapps-voting` | `eeba75a32d` | 10 | Yes (`d4446a8e`) | `>=6.3.0-edge.4 <6.4.0` | 4 / 3 | 0 | `lts/6.2` |
| `bizapps-accounting` | `5a0c570d7b` | 11 | Yes (`51da4d3b`) | `>=6.3.0-edge.4 <6.4.0` | 42 / 46 | 8 | `lts/6.2` |
| `bizapps-collaboration` | `a2625f6bc8` | 10 | Yes (`d4446a8e`) | `>=6.3.0-edge.4 <6.4.0` | 19 / 19 | 9 | `lts/6.2` |
| `bizapps-committees` | `cbcbccedb0` | 10 | Yes (`d4446a8e`) | `>=6.3.0-edge.4 <6.4.0` | 17 / 16 | 0 | `lts/6.1` |
| `bizapps-community` | `f7381e2141` | 12 | Yes (`51da4d3b`) | `>=6.3.0-edge.4 <6.4.0` | 5 / 5 | 0 | — |
| `bizapps-contracts` | `dbb76fe0b2` | 11 | Yes (`51da4d3b`) | `>=6.3.0-edge.4 <6.4.0` | 25 / 17 | 0 | `lts/6.2` |
| `bizapps-credentialing` | `103fcf747b` | 10 | Yes (`51da4d3b`) | `>=6.3.0-edge.1 <7.0.0` | 2 / 0 | 0 | `lts/6.2` |
| `bizapps-forms` | `20eb774202` | 14 | Yes (`51da4d3b`) | `>=6.3.0-edge.4 <6.4.0` | 57 / 58 | 0 | `lts/6.2` |
| `bizapps-issues` | `bd8506d39a` | 10 | Yes (`51da4d3b`) | `>=6.3.0-edge.4 <6.4.0` | 13 / 14 | 0 | `lts/6.1` |
| `bizapps-orders` | `68c04d0539` | 12 | Yes (`51da4d3b`) | `>=6.3.0-edge.4 <6.4.0` | 130 / 131 | 0 | `lts/6.2` |
| `bizapps-referrals` | `4101915c21` | 10 | **Missing** | `>=6.3.0-edge.4 <6.4.0` | 6 / 6 | 0 | `lts/6.2` |
| `bizapps-sales` | `5bca5d0e28` | 12 | Yes (`51da4d3b`) | `>=6.3.0-edge.4 <6.4.0` | 47 / 47 | 30 | `lts/6.2` |
| **16 Public Repos Total** | — | **179** | **15/16 present (2 variants)** | **15/16 `<6.4.0`, 1 `<7.0.0`** | — | **48 across 4 repos** | **15/16 carry `lts/*`** *(only `community` has none)* |
| **7 Non-Public Repos (aggregate)** | *internal doc* | **72** | **6/7 present (2 variants)** | *tracked internally* | *2 repos w/ major PG gaps* | **3 repos w/ 1+ specs** | *tracked internally* |

*\*Coarse `.sql` file count under `migrations/` vs `migrations-pg/` (including repeatable/seed files; ±1 variance does not imply missing versioned migrations). Actual parity enforcement (§5.2) pairs versioned migration filenames and verifies non-empty content via MJ's `check-pg-migration-content.mjs` at gate activation time.*

#### A. Workflow Duplication & Drift (251 Workflow Files Estate-Wide, 0 Reusable Calls)

[`guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md`](../guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md) §2 currently instructs maintainers to copy `.github/workflows/*.yml`, `.github/scripts/*`, `ci/*`, and `scripts/*` from `bizapps-common` and `sed`-patch schema names. Across the 16 public `bizapps-*` repos there are **179 workflow files** (**251 files** across all 23 repos: 179 public + 72 non-public) and **0 references** to any reusable `MemberJunction/*` CI workflow:

| Workflow File | Public Repos (`next`, 2026-12-20) — Variants / Present | Estate-Wide Aggregate (23 Repos) |
|---|---|---|
| `changes.yml` | 13 distinct variants in 16 repos | Present in 23/23 (~20 variants) |
| `repo-checks.yml` | 13 distinct variants in 15 repos | Present in 20/23 (~16 variants) |
| `publish.yml` | 12 distinct variants in 16 repos | Present in 23/23 (~15 variants) |
| `build.yml` | 10 distinct variants in 15 repos | Present in 20/23 (~14 variants) |
| `backport.yml` | 4 distinct variants in 16 repos | Present in 23/23 (~5 variants) |
| `caret-pins.yml` | 2 distinct variants in 16 repos | Present in 22/23 (2 variants) |
| `release-readiness.yml` / `version.yml` / `release.yml` / `release-lines-gates.yml` | Present across 12–16 public repos, independently drifted | 3–9 distinct variants each |

Even the newer local composite action `.github/actions/ci-install` is copy-pasted across **21 of 23 repos** (15 of 16 public repos — missing only from `bizapps-referrals`; `bizapps-credentialing` carries it — plus 6 of 7 non-public repos) and has already split into **two `action.yml` variants** among public repos (`51da4d3b` across 12 repos vs `d4446a8e` shared by `bizapps-collaboration`, `bizapps-committees`, and `bizapps-voting`), plus an additional active-line `release-lines.json` variant in the non-public subset.

#### B. Trapped Best-in-Class Gates & Coverage Blind Spots

| Gate / Capability | Where It Exists Today | Gap Across the 23 `bizapps-*` Estate |
|---|---|---|
| `clean-room-gate.yml` (fresh-DB EntityField drift), `mutants.yml`, `schema-consistency.yml` (FK indexes) | `bizapps-common` | Trapped in 1/23 repos |
| `canary-install.yml` (Verdaccio ephemeral publish + host-shaped install & Angular dedupe check) | 1 non-public repo | Trapped in 1/23 repos (despite MJ ADR `2026-07-30-openapp-local-dev-architecture.md` Decision 6 requiring it per app) |
| `mj-compat.yml` (compiles against declared `mjVersionRange` floor) & `rls-invariant.yml` | 1 internal host repo | 0/23 `bizapps-*` repos |
| `pg-migrations.yml` (PostgreSQL parity & fresh PG apply) | 3/23 (`bizapps-accounting`, `bizapps-orders`, + 1 non-public repo) | Unchecked in public repos shipping dozens of PG migrations (`common` 74, `forms` 58, `sales` 47) and in non-public repos |
| `host-truth-gate.yml` / `distribution-gate.yml` | 4/23 (`bizapps-forms`, `bizapps-sales`, `bizapps-sonar`, + 1 non-public repo) | Missing from 19/23 repos |
| Unit tests executed in CI | **22/23 repos** | 1 non-public repo omits unit tests from its `build.yml`; all 16 public repos run unit tests in CI (including `bizapps-credentialing`, whose `build.yml` has a `Run tests` step running `pnpm run test` at `103fcf747b` across 82 `*.test.ts`/`*.spec.ts` files) |
| UI / E2E tests | **7/23 repos** (public: `sales` 30, `collaboration` 9, `accounting` 8, `secure-messaging` 1; plus 3 non-public repos) | **16 of 23 `bizapps-*` repos have 0 E2E/UI tests** |
| SQL Server vs PostgreSQL migration parity | Mostly aligned on public `next` (`orders` 130/131, `collaboration` 19/19), with gaps in `contracts` (25/17), `tasks` (29/26), `credentialing` (2/0), plus 2 non-public repos with large historical gaps | Needs a dynamic filename-paired ratchet gate + content check rather than a hard-coded repo list |

#### C. Build Durations & Downstream Cache / Artifact Gaps

- **Current CI build-duration baseline (last 15 completed `build.yml` runs as of `2026-12-19`):**
  - `bizapps-common`: **~5 min median**
  - `bizapps-sales`: **~8 min median**
  - `bizapps-orders`: **~10 min median**
  - `MemberJunction/MJ` `release-test.yml` (last 8 successful release gates): **27–149 min** (last four: 116, 136, 116, **149 min** — one minute inside the 150-min timeout).
  - These numbers bound the per-run wall-clock savings available from downstream caching and `dist/` hydration, which is why Phase 0 requires benchmarking **actual build time avoided (including download/restore overhead)** rather than cache hit rate alone (§3.2).
- **Turborepo remote cache:** `0/16` public repos (and `0/23` estate-wide) configure `"remoteCache": { "signature": true }` in `turbo.json` or wire `TURBO_*` variables.
- **What downstream repos DO already have vs what is missing:**
  - **Already present:** 15/16 public repos carry `.github/actions/ci-install` (whose `fetch-dist` step downloads MJ's `mj-dist` artifact in `next` mode; MJ's `build.yml` produced 30 successful 168 MB `mj-dist` artifacts over ~2.5 days on `next`, so `mj-dist` expiry is **not** the binding problem). `bizapps-community` already caches pnpm via `setup-node` (`cache: 'pnpm'`) and `ci-install`.
  - **Actual gaps:**
    1. In `published` mode (`lts/*`, `main`, active releasing `next`), `.turbo/cache` is not persisted across jobs/runs.
    2. In `next` mode, `fetch-dist` hydrates `mj-dist` only — it **never** hydrates compiled `dist/` for upstream sibling BizApps (Layers 0–4: `bizapps-common`, `bizapps-tasks`, `bizapps-voting`, `bizapps-accounting`, `bizapps-collaboration`, `bizapps-forms`, `bizapps-committees`, `bizapps-orders`, `bizapps-contracts`) and **never** publishes `mj-dist` for `lts/*` branches; every upstream sibling is rebuilt from source via `pnpm -r run build`.
    3. `MemberJunction/MJ`'s `.github/workflows/release-test.yml` still runs the full workspace Vitest suite (**391 packages, 381 `vitest.config.ts` files** at current `next` — previously referred to approximately as `~307`) unsharded on a single runner (`timeout-minutes: 150`, `--concurrency=2` after 5 OOM breakdowns during `v6.3.0-edge.1` and `edge.2`), despite `test.yml` already shipping `.github/scripts/plan-test-shards.mjs`.

#### D. `mj-app.json` Compatibility Contract & Documentation Contradiction

- On live GitHub `next` (`2026-12-20`), **15 of 16 public repos** have already converged on `mjVersionRange: ">=6.3.0-edge.4 <6.4.0"` with `>=7.x <8.0.0` sibling bounds; only `bizapps-credentialing` (`103fcf747b`) remains at `>=6.3.0-edge.1 <7.0.0`.
- The real problem is **contradictory policy across three MJ documents** rather than a 50/50 split on `next`:
  1. [`guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md`](../guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md) §4.4 still documents caret `peerDependencies` (`^6.1.6`), contradicting `bizapps-common/guides/RELEASE_LINES.md` and `check-mj-line.mjs` (which require minor-bounded `>=X.Y.Z <X.(Y+1).0`).
  2. [`plans/lts-process.md`](./lts-process.md) §3.2 and [`packages/OpenApp/PUBLISH_NO_BREAK_POLICY.md`](../packages/OpenApp/PUBLISH_NO_BREAK_POLICY.md) (amended `2026-08-06`) specify **era-aligned app majors** (app major = MJ major, additive-only schema scoped to platform eras), whereas `bizapps-common/guides/RELEASE_LINES.md` adopted **line-aligned app majors** (e.g., App v7 on MJ 6.3). See §4.1 for explicit reconciliation.

#### E. Cross-App & Clean-DB Bootstrap Failure Classes (Local Multi-App Smoke Evidence)

**Evidence provenance & caveat:** During exploratory local multi-app workspace testing (bootstrapping MJ + the BizApps stack onto a fresh SQL Server database from local sibling checkouts — raw log folder `smoke-db-logs/`, **not committed to GitHub**, exact capture commits and distinct run count across the 66 log files not preserved in-repo), five recurring failure classes were observed across the captured logs. Because individual log files correspond to per-app steps rather than distinct runs, those logs are cited qualitatively as **defect classes motivating the five hard-fail gates in §5.2** — **not** as a per-run failure rate.

| # | Failure Class | Observed Symptom (Local Multi-App Bootstrap Capture) | Root Cause / Code Location in MJ | Upstream Fix Required Before Nightly Gate Turns Green? |
|---|---|---|---|---|
| **1** | **Cascading SQL view break** | Broken upstream view (`__mj_BizAppsTasks.vwTasksGenerated` duplicate `RootParentID`) cascaded into hundreds of downstream CodeGen errors in `community` and `referrals`. | No per-layer `sp_refreshview` gate halts a broken upstream view before downstream apps run CodeGen. | App-level view fixes + per-layer gate (§5.2 Gate 1). |
| **2** | **Missing cross-app upstream view** | Downstream CodeGen failed on missing `__mj_BizAppsCommunity.vwCommunityMemberProfiles`. | Undeclared or out-of-order cross-app dependency invisible to single-repo CI. | Manifest/DAG ordering + Gate 1. |
| **3** | **Unregistered actions & entity subclasses** | `Could not find a class for action Common.LogActivity.` (`packages/Actions/Engine/src/generic/ActionEngine.ts:689`) and `No entity subclass is registered for 'MJ_BizApps_Accounting: Finance Exception Types'` (`packages/MetadataSync/src/lib/entity-subclass-guard.ts:37`). | `DescribeMissingEntitySubclass` warns and silently falls back to generic `BaseEntity`; no CI boot check verifies every active action resolves through `ClassFactory`. | **Yes** — track & fix missing registrations at the source in MJ / affected apps before enabling the 7-night exit gate. |
| **4** | **Connection pool teardown race** | `Connection pool is closed. Cannot execute SQL query.` (`packages/SQLServerDataProvider/src/SQLServerDataProvider.ts:423`) during metadata sync teardown. | CLI / metadata sync closes the pool while in-flight queries/refreshes are still executing. | **Yes** — open and resolve an MJ issue fixing pool teardown ordering before enabling the 7-night exit gate. |
| **5** | **Uncredentialed AI calls during CodeGen smoke** | CodeGen attempted hundreds of candidate AI models with no API keys configured, burning minutes on timeouts/retries. | `MJ_CODEGEN_NO_AI=1` already exists (`packages/CodeGenLib/src/Config/config.ts:1331`), but is neither set in BizApps CI nor asserted deterministic-only. | No MJ code change needed — enforce `MJ_CODEGEN_NO_AI=1` + log check in shared CI. |

---

## 2. Reusable Workflow, Governance & Shared Action Architecture

### 2.1 Hosting Decision: Dedicated Public `MemberJunction/mj-ci` Repository *(Confirmed — Decision #1)*

| Criterion | Dedicated Public Repo `MemberJunction/mj-ci` *(Adopted)* | Hosting Inside `MemberJunction/MJ` |
|---|---|---|
| **Independent versioning & tagging** | Clean semver tags (`v1.0.0`, `v1.1.0`, `v2.0.0`) dedicated solely to CI contracts. | Collides with MJ's platform tags (`v6.3.0-edge.N`, `v6.2.x`). |
| **Action checkout overhead** | Tiny repo (<5 MB); composite action fetch completes in <1s. | `MemberJunction/MJ` is ~1.7 GB (391 packages + history). |
| **Test velocity** | Dedicated fast self-test suite (<15s) validating scripts, YAML invariants, and security guards. | Workflow edits compete with platform PRs and heavy monorepo checks. |
| **Cross-repo usability** | Public repo callable by public BizApps, non-public/internal repos, and external Open App builders. | Leaks MJ monorepo internals into external callers. |

**Scope boundary:** MJ-monorepo-specific workflows (`release-test.yml`, `integration.yml`, `test.yml`) stay in `MemberJunction/MJ`. Cross-repo Open App reusable workflows, composite actions, shared guard scripts, and the shared Playwright smoke harness live in `MemberJunction/mj-ci`.

### 2.2 Governance, Protection Rules & Single-Home Ownership *(Answers Governance Questions #1 & #2)*

Because `MemberJunction/mj-ci` holds publish logic (a composite action running inside jobs with `id-token: write`), release workflows using the GitHub App token, and dispatchable workflows that open PRs across the estate, **it is treated as Tier-0 supply-chain infrastructure** with protections at least as strict as `MemberJunction/MJ`'s `next`:

1. **`mj-ci` Repository Protection Rules (mandatory before Phase 1 pilot cutover):**
   - Branch protection ruleset on `main`: **≥2 approving reviews** from `CODEOWNERS` (Platform/CI maintainers), dismiss stale reviews on push, linear history, zero force-push, and required passing self-tests (`vitest` / `node:test`, `actionlint`, static security guards).
   - **Immutable release tags:** GitHub tag protection ruleset on `v*` preventing tag deletion or force-moving once published. Only CI maintainers (or a signed release workflow) may cut `vX.Y.Z` tags.
   - **Semver contract includes job names:** Because GitHub required status checks are named `<caller-job> / <called-job>`, renaming any job inside a reusable workflow is a **breaking change** requiring a major version bump (`v2.0.0`).
2. **Strict No-Auto-Merge Boundary & Immutable Inner Action Pinning:**
   - Callers pin `MemberJunction/mj-ci` references to an immutable 40-char commit SHA with a version comment (supported natively by Renovate's `github-actions` manager):
     ```yaml
     uses: MemberJunction/mj-ci/.github/workflows/reusable-build-test.yml@<40-char-sha> # v1.2.0
     ```
   - **SHA-pinned internal action references inside `mj-ci`:** Inside a `workflow_call` reusable workflow, `github.workspace` resolves to the **caller's** checkout, not `mj-ci`. Reusable workflows in `MemberJunction/mj-ci` MUST therefore **never** reference internal composite actions via `./actions/...`; every internal action call MUST use a fully qualified, 40-char SHA-pinned reference:
     ```yaml
     uses: MemberJunction/mj-ci/actions/open-app-setup@<40-char-sha> # v1.2.0
     ```
     These inner SHAs are updated automatically by `mj-ci`'s release script before cutting each `vX.Y.Z` tag (so a caller pinning a reusable workflow SHA transitively pins every inner composite action), and `mj-ci`'s required self-test suite **fails on any `./actions/...`, branch ref (`@main`/`@next`), or mutable tag ref (`@v1`)** inside `.github/workflows/reusable-*.yml`.
   - **Renovate MUST NEVER auto-merge** any `mj-ci` bump touching publish or release workflows/actions (`publish.yml`, `actions/publish-open-app`, `reusable-version`, `reusable-release-readiness`, `reusable-cut-release`, `reusable-backport`). Those bumps always require human approval in the consuming repository.
   - Only non-release check/lint patch bumps (`v1.x.y` → `v1.x.z`) may opt into auto-merge where a repository explicitly enables it behind passing required checks and Renovate's `dependency-pr-gate`.
3. **Integration with MJ's Existing Shared Workflows & Guard Scripts:**
   - `MemberJunction/MJ` already serves three shared workflows (`renovate.yml`, `dependency-security.yml`, `dependency-pr-gate.yml`) and a shared Renovate policy documented in [`guides/DEPENDENCY_SECURITY_GUIDE.md`](../guides/DEPENDENCY_SECURITY_GUIDE.md) (3-day `minimumReleaseAge`, tiering, and PR gate).
   - **Renovate policy:** `mj-ci`'s Renovate preset (`renovate/open-app-ci.json`) **extends** MJ's existing dependency-security policy rather than replacing or duplicating it, adding only `mj-ci` SHA-pin grouping and the release-bump no-auto-merge rule.
   - **Shared workflows & guard script ownership (requires MJ maintainer sign-off for MJ-consumed scripts):**
     - During Phases 0–1, `renovate.yml`, `dependency-security.yml`, and `dependency-pr-gate.yml` remain in `MemberJunction/MJ` (already wired to callers). In Phase 2, we decide once whether to migrate those three workflows into `mj-ci` (updating `DEPENDENCY_SECURITY_GUIDE.md`) or leave dependency-security in `MJ` permanently.
     - Having `MemberJunction/MJ`'s own required CI consume guard scripts from external `MemberJunction/mj-ci` requires **explicit MJ maintainer sign-off**. Absent that sign-off, MJ-specific workflow tests (such as `turbo-remote-cache-coverage.test.mjs`, which reads MJ's own `.github/workflows`) stay in `MemberJunction/MJ`, while `mj-ci` owns the BizApps-estate guard suite (`store-key.mjs`, `check-turbo-cache-env.mjs`, `backstop-alarm.mjs`, `check-app-token-no-merge.mjs`, `check-pg-migration-content.mjs`, and the BizApps coverage test extended for `BIZAPPS_*` secret names). Where MJ maintainers approve single-home consolidation, MJ consumes the shared utility via immutable SHA pin.
4. **Release-Line (`lts/*`) Maintenance:**
   - Renovate is configured to track both `next` and active `lts/*` branches (manual approval required on `lts/*`, never auto-merged).
   - A single `mj-ci` major line (`v1.x`) MUST stay backward-compatible across all active MJ 6.x release lines (`next` and `lts/6.x`) by reading each branch's `release-lines.json` and `mj-app.json` at runtime rather than hardcoding line versions or script assumptions.
5. **Release Rollout Soak Period & Minimizing `APP_PRIVATE_KEY` Exposure:**
   - **Pilot soak period:** Roll out each new `mj-ci` release tag to the pilot repositories first and let them soak on real CI (and, for release-workflow updates, a real readiness/release cycle) before the rest of the estate bumps its 40-char SHA pin.
   - **Keep `APP_PRIVATE_KEY` minimal (Phase 0 evaluation):** Evaluate whether the release `APP_PRIVATE_KEY` can stay completely out of `mj-ci` reusable release workflows — kept only inside each caller repository's `release-ops` job where needed — so a compromised `mj-ci` tag never receives the long-lived private key directly.

### 2.3 Non-Deadlocking Branch Ruleset Transition Protocol

When a job moves inside a `workflow_call` reusable workflow, GitHub formats its check context as `<caller-job-name> / <called-job-name>` (per GitHub's [ruleset troubleshooting docs](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/troubleshooting-rules)). Requiring both legacy and new contexts during a single replacement PR **deadlocks** both the migration PR and all concurrent open PRs.

**Mandatory Two-PR Transition Sequence** (applied identically to `protect-next`, `protect-main-checks`, **and all active `lts/*` rulesets**):

1. **PR 1 — Dual-Run Addition (no ruleset change yet):** Add the new thin `mj-ci` caller workflow files *alongside* the existing legacy workflows (using distinct filenames if needed, e.g., `ci-shared.yml`). Both legacy and new `<caller> / <called>` contexts execute and report green on PR 1 and on every concurrent open PR. Merge PR 1 cleanly with zero bypasses.
2. **Ruleset Context Cutover:** Once PR 1 has landed and reported green on `next`, `main`, and any active `lts/*` branch, run `scripts/migrate-ruleset-contexts.mjs` (via `gh api`) to **swap** required contexts in `protect-next`, `protect-main-checks`, and `lts/*` rulesets from legacy names to the new `<caller-job> / <called-job>` names.
3. **PR 2 — Legacy Workflow Removal:** Delete the superseded legacy workflow files (and rename caller files if desired only after verifying contexts stay unchanged). Because the new required contexts are already reporting on PR 2, it passes and merges cleanly with zero admin bypass.

### 2.4 Secret Propagation, Untrusted-PR Boundary & GitHub Environments

Mirroring MJ's rules in `.github/workflows/test.yml` and `.github/scripts/__tests__/turbo-remote-cache-coverage.test.mjs`:

1. **Never use `secrets: inherit` on any `pull_request`- or `pull_request_target`-reachable workflow.** Every reusable workflow declares explicit `secrets:` entries (`required: false` where optional).
2. **Turbo Write-Secret Guard & Per-Repo GitHub Environments:**
   - **Exact single-clause PR guard (matching `turbo-remote-cache-coverage.test.mjs`):** For `pull_request`-reachable workflows (which must NEVER also carry a `pull_request_target` trigger), use the exact single-clause form accepted by MJ's coverage test:
     ```yaml
     secrets:
       turbo_token: ${{ github.event_name != 'pull_request' && secrets.BIZAPPS_TURBO_TOKEN || '' }}
       turbo_signature_key: ${{ github.event_name != 'pull_request' && secrets.BIZAPPS_TURBO_SIGNATURE_KEY || '' }}
     ```
   - **Strict `pull_request_target` secret ban:** Workflows triggered by `pull_request_target` (such as `backport.yml`) **MUST NEVER name or reference Turbo write secrets at all** (matching `turbo-remote-cache-coverage.test.mjs`, where `triggers.has('pull_request_target')` treats any mention as a leak). Extend the test's `TURBO_SECRETS` list to cover `BIZAPPS_TURBO_TOKEN` and `BIZAPPS_TURBO_SIGNATURE_KEY` alongside `TURBO_TOKEN` and `TURBO_REMOTE_CACHE_SIGNATURE_KEY`.
   - **Per-repo exact-branch GitHub Environments (defense in depth):** Store cache-write credentials (`BIZAPPS_TURBO_TOKEN`, `BIZAPPS_TURBO_SIGNATURE_KEY`) in a `ci-cache-write` environment and the release GitHub App key (`APP_PRIVATE_KEY`) in a `release-ops` environment, each configured with **exact-branch** deployment branch policies (`next`, `main`, `lts/6.1`, `lts/6.2`, updated when a new release line is cut). **Avoid `lts/**` wildcards** — or pair any pattern with a branch-creation restriction on `protect-lts` (release bot and admins only as bypass actors) — so creating a new `lts/<anything>` branch cannot trigger a push run that receives Turbo write credentials or `APP_PRIVATE_KEY`.
     - Because GitHub matches deployment branch policies against `GITHUB_REF` (`refs/pull/N/merge` on `pull_request`), PR runs cannot access those environments.
     - Because GitHub organization secrets **cannot** be scoped to GitHub Environments and calling jobs **cannot** set `environment:` on a `uses:` reusable-workflow call, **`environment:` MUST be declared on the job inside the reusable workflow** (for trusted non-PR jobs) and the BizApps Turbo secrets and `APP_PRIVATE_KEY` are stored as **per-repository environment secrets** across all 23 repositories.
     - **Provisioning & rotation ownership:** Platform / CI Lead provisions and rotates these per-repo environment secrets (scheduled quarterly + on-demand revocation) via an idempotent automation script (`scripts/sync-repo-environments.mjs` in `mj-ci` using `gh api`) across all 23 repos in one audited run — never hand-maintained per repository.
   - Include the extended `turbo-remote-cache-coverage.test.mjs` and `check-app-token-no-merge.mjs` in `mj-ci`'s required CI so any expression or workflow regression fails statically.
3. **Strict Credential Separation — Release App Key vs Backport vs Read-Only Sibling Clone:**
   - **Release GitHub App key (`APP_PRIVATE_KEY` / `blue-cypress-ci-bot`):** Strictly confined to the exact-branch `release-ops` GitHub Environment (`next`, `main`, `lts/6.1`, `lts/6.2`, updated when a new release line is cut; no `lts/**` wildcard — §2.4.2) and used **exclusively** by trusted non-PR release/automation workflows (`reusable-version.yml`, `reusable-release-readiness.yml`, `reusable-cut-release.yml`, and `publish.yml` tag/back-merge steps triggered on `push` or `workflow_dispatch`; see §2.2 item 5 on evaluating keeping `APP_PRIVATE_KEY` caller-local rather than inside `mj-ci`). **`APP_PRIVATE_KEY` is NEVER referenced in or exposed to any `pull_request` or `pull_request_target` workflow** (consistent with §1.2 and §2.4.2).
   - **Backport workflow (`reusable-backport.yml` / `backport.yml`, `pull_request_target`):** Strictly isolated from `APP_PRIVATE_KEY` and from all Turbo write secrets (`BIZAPPS_TURBO_TOKEN`, `BIZAPPS_TURBO_SIGNATURE_KEY`). Runs only on merged PRs (`github.event.pull_request.merged == true`, checking out trusted base-branch scripts only) using `GITHUB_TOKEN` (or, where cherry-pick PRs must trigger checks automatically, a dedicated low-privilege backport bot credential with zero release/tag/publish/merge permissions — never `APP_PRIVATE_KEY` — verified by `check-app-token-no-merge.mjs`).
   - **Read-only sibling clone credential (`SIBLING_READ_APP_ID` / `SIBLING_READ_APP_PRIVATE_KEY`):** Where same-repository PRs (`github.event.pull_request.head.repo.full_name == github.repository`, never fork PRs) or `backport.yml` need to clone non-public upstream sibling repositories (or download their Actions `*-dist` artifacts), mint an installation token from a **separate fine-grained read-only GitHub App** scoped strictly to `contents: read` (and `actions: read` for artifact downloads) on upstream repositories — **zero write, PR, tag, release, or publish permissions**. (Public repos whose upstreams are all public require no clone credential at all.)

### 2.5 npm OIDC Trusted Publishing & Composite-Action Publish Design

**How npm Trusted Publishing validates GitHub Actions OIDC:** Per npm's [Trusted publishers troubleshooting documentation](https://docs.npmjs.com/trusted-publishers) (and matching the comment in MJ's own [`.github/workflows/publish.yml`](../.github/workflows/publish.yml) lines 37–41):
- When a workflow invokes another workflow via `workflow_call` to run `npm publish`, npm validates the **calling workflow's repository and filename** (e.g., `publish.yml`) — **not the branch ref** — and `id-token: write` must be granted on both parent and child workflows. npm itself does **not** enforce `main` / `lts/*` branch bindings on trusted publishing; branch restriction comes from the workflow trigger and (when configured) a GitHub Environment binding.
- **Independent npm-org admin check (required before Phase 1 pilot release):** Have an **npm-org admin** inspect existing trusted-publisher entries on `npmjs.com` to confirm whether each entry is scoped to a GitHub Environment (e.g., `npm-publish`) and verify that every caller `.github/workflows/publish.yml` declares the matching `environment:` value (with exact-branch deployment policies per §2.4.2).
- Keeping the `publish` job directly inside each repo's thin (~30-line) `.github/workflows/publish.yml` with `permissions: { id-token: write, contents: read }` and delegating the publish steps to a SHA-pinned **Composite Action** (`uses: MemberJunction/mj-ci/actions/publish-open-app@<sha>`) works cleanly under every reading of OIDC validation and ensures **zero npm trusted-publisher entries on npmjs.com need to change** as long as each repo's caller remains `.github/workflows/publish.yml` (and matches any configured GitHub Environment binding).
- **Clean-build publish invariant (matching MJ's `publish.yml` lines 440–470):** `actions/publish-open-app` sets **no `TURBO_*` variables**, reads **no remote cache**, and restores **no hydrated `dist/`**. Every tarball published to npm is compiled fresh from source inside that publish job.

### 2.6 Catalog of Shared Composite Actions & Reusable Workflows

```mermaid
flowchart TB
  subgraph Caller["Thin Caller Repo (e.g., bizapps-accounting/.github/workflows/)"]
    C1["ci.yml (~25 lines)"]
    C2["db-gates.yml (~20 lines)"]
    C3["release.yml (~30 lines, push/dispatch only)"]
    C4["publish.yml (~30 lines, OIDC-safe, clean build)"]
    C5["backport.yml (~20 lines, isolated from APP_PRIVATE_KEY & Turbo secrets)"]
  end

  subgraph Shared["MemberJunction/mj-ci (Pinned by 40-char SHA # v1.x.y)"]
    subgraph WF["Reusable Workflows (workflow_call)"]
      W1["reusable-build-test.yml"]
      W2["reusable-changes.yml"]
      W3["reusable-repo-checks.yml"]
      W4["reusable-db-gates.yml"]
      W5["reusable-compat-canary.yml"]
      W6["reusable-release-ops.yml (version / readiness / cut)"]
      W6B["reusable-backport.yml (isolated)"]
      W7["reusable-playwright-smoke.yml"]
    end
    subgraph ACT["Composite Actions (invoked via SHA-pinned MemberJunction/mj-ci/actions/...@sha, never ./)"]
      A1["actions/open-app-setup (replaces ci-install + dist hydration)"]
      A2["actions/turbo-cache-setup (preflight + GHA seeds + env gating)"]
      A3["actions/publish-open-app (clean build + OIDC publish + tag + back-merge)"]
      A4["actions/playwright-smoke"]
    end
  end

  C1 --> W1 & W2 & W3
  C2 --> W4 & W5 & W7
  C3 --> W6
  C4 --> A3
  C5 --> W6B
  W1 & W4 & W5 & W7 --> A1 & A2
```

#### Wave 1 Extraction (Replaces >85% of Duplicated Workflow Files)

| Artifact in `MemberJunction/mj-ci` | Replaces Across Estate | Key Inputs / Behavior |
|---|---|---|
| `actions/open-app-setup` | Copy-pasted `.github/actions/ci-install` (2+ variants) + fills gaps (`bizapps-referrals` + non-public repos lacking it) | Unifies `release-lines.json` active-line detection; content-addressed pnpm store key (`store-key.mjs`); in `next` mode hydrates pre-built `mj-dist` **and** upstream `<sibling>-dist` artifacts with provenance verification (§3.3). |
| `actions/turbo-cache-setup` | Missing in 23/23 repos | Runs `check-turbo-cache-env.mjs`, restores read-only `turbo-v1-<os>-` and `turbo-test-v1-<os>-` GHA seeds, wires single-clause `pull_request`-gated BizApps `TURBO_*` remote-cache env (and never invoked by `pull_request_target` workflows). |
| `reusable-build-test.yml` | Drifted `build.yml` + `ci.yml` variants | Validates `repository.url` & `files`, runs `open-app-setup`, builds, **mandates `test` execution** (repos with 0 tests must set an explicit audited `allow_zero_tests: true` flag emitting a step-summary warning), runs `test:types` when present, publishes `turbo-v1`/`turbo-test-v1` seeds and `<repo>-dist.tar.gz` (with `dist-manifest.json` provenance) on trusted `next` / `lts/*` pushes (and debounced `mj-dist` refresh cascades for Layer 0–4 producers). |
| `reusable-changes.yml` | Drifted `changes.yml` + `caret-pins.yml` + `common`'s `schema-consistency.yml` | `migration naming`, `migration changeset` (Maintain/Admin role check on exempt label), `migration immutability`, `script references`, `Parse migrations (T-SQL)`, `FK index coverage (MC4)` (promoted from `bizapps-common`), and advisory `caret-pins`. |
| `reusable-repo-checks.yml` | Drifted `repo-checks.yml` + `release-lines-gates.yml` + `distribution-gate.yml` | `repo: guards` (dependency model, bounded ranges, no `outOfOrder: true`), `lines:*` checks (`record`, `backport or edge-only`, `on next first`, `migrations`, `mj pin`), `repo: release seed` on PRs to `main`, plus opt-in `distribution_gate: true` SQL hazard checks. |
| `reusable-version.yml`, `reusable-release-readiness.yml`, `reusable-cut-release.yml` | Drifted `release-readiness.yml`, `version.yml`, `release.yml` variants | Consolidates Changesets + Release Lines lifecycle (`rr:*`, `version:prepare`, zero-input `Cut the Release` dispatch, `verify-release-app-token` diagnostic) inside the exact-branch `release-ops` GitHub Environment (`next`, `main`, `lts/6.1`, `lts/6.2`; no `lts/**` wildcard — §2.4.2). |
| `reusable-backport.yml` | Drifted `backport.yml` variants (`pull_request_target`) | Cherry-picks merged PRs to target `lts/*` branches; strictly isolated from `APP_PRIVATE_KEY` and Turbo write secrets (§2.4.3). |
| `actions/publish-open-app` | Drifted `publish.yml` variants | OIDC-safe composite action executed in each repo's ~30-line `publish.yml`: **clean build with NO remote cache and NO hydrated `dist/`**, publishes via npm OIDC, tags `vX.Y.Z`, opens & merges `release-back-merge/vX.Y.Z`, prunes consumed changesets from `next`. |

#### Wave 2 Extraction (Promotes Trapped Single-Repo Verification Gates Org-Wide)

| Artifact in `MemberJunction/mj-ci` | Promoted From | Target Adoption |
|---|---|---|
| `reusable-db-gates.yml` | `bizapps-common` (`clean-room-gate.yml`), `accounting`/`orders` (`pg-migrations.yml`), `forms` (`host-truth-gate.yml`), internal `rls-invariant.yml` | Inputs: `enable_clean_room`, `enable_pg_parity` (`ratchet` \| `strict`), `enable_host_truth`, `enable_rls_invariant`, `schema_name` (auto-read from `mj-app.json` — zero `sed` patching). Runs with `MJ_CODEGEN_NO_AI=1` and reuses MJ's `check-pg-migration-content.mjs`. |
| `reusable-compat-canary.yml` | Internal `mj-compat.yml` + `canary-install.yml` | Two jobs: (1) `mj-floor-compat` repins `@memberjunction/*` to `mj-app.json`'s declared floor and runs `turbo build --force`; (2) `canary-install` publishes workspace packages to ephemeral pinned Verdaccio and verifies host-shaped Angular/Node installation and `@RegisterClass` survival (nightly / push to `next` & `lts/*`). |
| `reusable-playwright-smoke.yml` | New (unifying `MJ/docker/regression` auth + `sales`/`accounting`/`collaboration` patterns) | Zero-boilerplate route, grid, console/`pageerror`, GraphQL, and axe-core smoke runner (§6). |

---

## 3. Downstream Compiled Artifact & Turbo Remote Cache Reuse Design

### 3.1 Inventory of What `MemberJunction/MJ` Already Has

MJ's own CI already implements a mature, security-hardened caching and artifact stack:

1. **Signed Turbo Remote Cache (`turbo.json` + `.github/workflows/test.yml`):** `"remoteCache": { "signature": true }`, `TURBO_TOKEN`/`TURBO_REMOTE_CACHE_SIGNATURE_KEY` (secrets), `TURBO_TEAM`/`TURBO_API` (vars), `.github/scripts/check-turbo-cache-env.mjs`, and `.github/scripts/__tests__/turbo-remote-cache-coverage.test.mjs`.
2. **Six-Layer Local GitHub Actions Cache Strategy (`.github/workflows/test.yml`):** `turbo-v1`, `turbo-index-v1` (verified via `lookup-only: true`), `turbo-pr-build-v1`, `turbo-run-<run_id>-<attempt>` (cleaned up to protect the 10 GB repo budget), `turbo-test-v1` (512 MB bounded read-only test seed), `turbo-types-v1` + `shard-timings-v1`, and `generated-host-artifacts.tar.gz`.
3. **Downstream `mj-dist` Artifact (`.github/workflows/build.yml`):** Uploads `mj-dist.tar.gz` (~168 MB, `retention-days: 7`, `compression-level: 0`) on `push` to `next` (~30 successful runs per ~2.5 days).
4. **Content-Addressed pnpm Store Cache (`.github/actions/mj-setup/action.yml` + `store-key.mjs`).**
5. **Dynamic LPT Test Shard Planner (`.github/scripts/plan-test-shards.mjs`):** `PER_TASK_OVERHEAD_SECONDS=3`, `HEAVY_SUITE_SECONDS=200`, `--split-above=240`.

### 3.2 Empirical Findings from Multi-Repo Workspace Experiments (`@mj-core`)

Before adopting Turbo inside joined multi-repo workspaces, experiments were run against real checkouts (`MJ@c3c718db8e`, `bizapps-common@e2cbbfc788`, `bizapps-tasks@e0164f9336`, `bizapps-accounting@5a0c570d7b`; Linux, Node `24.24.0`, pnpm `10.33.0`, Turbo `2.8.3` and `2.10.11`). Three concrete findings directly shape the architecture and Phase 0 exit gates:

#### Finding 1 — Cross-Workspace Turbo Cache Invalidation (`0/385` Reuse Across Compositions)

Comparing `turbo run build --dry=json` hashes across progressively larger joined workspaces while holding upstream MJ commits constant:

| Workspace Composition Change | Unchanged MJ Build Hashes |
|---|---:|
| MJ standalone → MJ + Common | **0 / 385** |
| Add Tasks | **0 / 385** |
| Add Accounting | **0 / 385** |
| Repeat identical workspace | **385 / 385** |
| Edit Accounting client source / server source / README | **385 / 385** |

- **Why:** The generated parent's global hash changed on every composition change. Removing registered client dependencies from the parent manifest restored **358/385** matches when adding Tasks, but adding Accounting still invalidated all **385/385** because resolved root tooling dependencies shifted (including Vitest `4.1.10 → 4.1.11`).
- **Architectural consequence:** Remote Turbo cache **cannot** substitute for upstream pre-built artifacts across different workspace compositions. Each upstream repo needs a **canonical standalone build environment** that produces pre-built compiled `dist/` artifacts (`mj-dist`, `<repo>-dist`), while Turbo provides incremental caching **within stable workspace compositions** (and inside standalone `published`-mode repo builds). We will measure **wall-clock build time avoided (including artifact/cache restore overhead)** alongside cache hit rates.

#### Finding 2 — Dependency Graph Mismatch (`110` Missing Upstream Packages in Turbo)

Comparing `mj-next-workspace.mjs`'s `workspaceProjects()` + `closure()` traversal against Turbo's `.tasks[].dependencies` for `bizapps-accounting`:

| Traversal Method | Upstream Buildable Packages Found |
|---|---:|
| Existing CI traversal (`mj-next-workspace.mjs`) | **275** |
| Turbo task-graph traversal | **165** |
| **Missing from Turbo's traversal** | **110** |

- **Concrete example:** `@mj-biz-apps/accounting-entities` has local workspace links to `@memberjunction/core`, `@memberjunction/global`, and Common Entities in the generated `pnpm-lock.yaml`, yet Turbo reported an **empty** build dependency list for it. Modifying `@memberjunction/global` invalidated 360 MJ build hashes while `@mj-biz-apps/accounting-entities` retained its stale hash.
- **Architectural consequence:** **Dependency graph equivalence** (100% parity between Turbo's resolved graph and `mj-next-workspace.mjs`'s closure) is a **hard Track 0B exit criterion gating joined-workspace Turbo rollout** (it does **not** block the Phase 1 shared-workflow pilot or `release-test.yml` sharding). Until proven equivalent, fallback source builds retain `mj-next-workspace.mjs`'s topological closure scheduling.

#### Finding 3 — Reproduced Stale Cache Hit on `$TURBO_ROOT$` (+ `#4913` Root-Only Keys)

In a joined workspace, `$TURBO_ROOT$` resolves to the synthetic parent directory rather than `MJ/`, silently dropping external file inputs declared in package-level `turbo.json` files (e.g. `packages/MJCore/turbo.json`'s `"$TURBO_ROOT$/metadata/entities/JSONType-interfaces/**"`):

| Metric (`packages/MJCore/turbo.json`) | Standalone MJ | Joined Workspace |
|---|---:|---:|
| Metadata files included in Core's hash inputs | **81** | **0** |
| Build hashes invalidated by a metadata edit | **333** | **0** |

- **Reproduced silent corruption:** Adding an exported type to `MJ/metadata/entities/JSONType-interfaces/IEntityConfiguration.ts`, deleting `dist/` from `MJGlobal`/`SQLDialect`/`MJCore`, and rebuilding with Turbo 2.8.3 restored all three tasks from cache — producing a **stale `IEntityConfiguration.d.ts` missing the new exported type**. (Rebasing the path alone was insufficient on Turbo 2.8.3; a control adding a digest of the metadata interface files as a declared env input hit 3/3 unchanged and rebuilt Core cleanly on edit.)
- **Scope:** **53 package-level `turbo.json` files** in MJ currently reference `$TURBO_ROOT$`, and placing a `turbo.json` at a joined parent also triggers `#4913` (member-level root-only configuration keys).
- **Architectural consequence:** Auditing and fixing all **53 `$TURBO_ROOT$` package configs** (plus resolving `#4913`) and verifying **cache correctness** via automated mutation tests are **hard Track 0B exit criteria gating joined-workspace Turbo rollout** (independent of the Phase 1 shared-workflow pilot and `release-test.yml` sharding).

### 3.3 Concrete Downstream Reuse Architecture

#### 1. Cascading Pre-Built `dist/` Artifact Chain — GitHub Actions Artifacts First *(Confirmed — Decision #2)*

```mermaid
flowchart LR
  MJ["MemberJunction/MJ (next / lts/*)"] -->|publishes| MJD["mj-dist + dist-manifest.json"]
  COMMON["Layer 0: common"] -->|hydrates MJ, publishes| CD["common-dist"]
  TASKS["Layer 1: tasks"] -->|hydrates MJ+L0, publishes| TD["tasks-dist"]
  ACCT["Layer 2: accounting"] -->|hydrates MJ+L0-1, publishes| AD["accounting-dist"]
  ORDERS["Layer 3: orders"] -->|hydrates MJ+L0-2, publishes| OD["orders-dist"]
  CONTRACTS["Layer 4: contracts"] -->|hydrates MJ+L0-3, publishes| KTD["contracts-dist"]
  SALES["Layer 5: sales PR"] -->|hydrates MJ + L0-4 dists, compiles ONLY sales/*| SBUILD["sales build + test"]

  MJD --> COMMON & TASKS & ACCT & ORDERS & CONTRACTS & SALES
  CD --> TASKS & ACCT & ORDERS & CONTRACTS & SALES
  TD --> ACCT & ORDERS & CONTRACTS & SALES
  AD --> ORDERS & SALES
  OD --> CONTRACTS & SALES
  KTD --> SALES
```

**Public `mj-app.json` Dependency Layers (verified against recorded `next` commits):**
- **Layer 0:** `bizapps-common`, `bizapps-sonar`
- **Layer 1:** `bizapps-tasks`, `bizapps-secure-messaging`, `bizapps-voting`
- **Layer 2:** `bizapps-accounting`, `bizapps-collaboration`, `bizapps-forms`, `bizapps-issues`, `bizapps-referrals`
- **Layer 3:** `bizapps-committees`, `bizapps-community`, `bizapps-orders`
- **Layer 4:** `bizapps-contracts`, `bizapps-credentialing`
- **Layer 5:** `bizapps-sales`
*(Upstream `<repo>-dist` producers span Layers 0–4 — specifically every repository depended on by any downstream repo, including Layer 4 `bizapps-contracts`, which Layer 5 `bizapps-sales` depends on.)*

1. **Transport — GitHub Actions Artifacts First (defer GHCR OCI):**
   - Continue using GitHub Actions artifacts (`actions/upload-artifact` + `gh run download` by workflow run ID) for `mj-dist` and extend the exact same mechanism to upstream Layer 0–4 `<repo>-dist` artifacts and active `MJ/lts/*` branches (raising retention to 14–30 days where needed).
   - **Why Actions artifacts first:** Fetching by run ID inherently ties an artifact to its producing repository, branch, and commit without introducing a second distribution channel or per-consumer GHCR package ACLs (new GHCR packages are private by default and require explicit per-consumer grants; tags are mutable unless pulled by digest + verified via `gh attestation verify`). Revisit GHCR OCI only if measured limitations justify it — and only with provenance/attestation verification designed in.
2. **Explicit `<repo>-dist` Provenance Metadata, Strict Matching & Lightweight `mj-dist` Rebuild Cascade:**
   - Every `<repo>-dist.tar.gz` (and `mj-dist.tar.gz`) MUST include a root `dist-manifest.json`:
     ```json
     {
       "repo": "MemberJunction/bizapps-tasks",
       "commitSha": "<40-char-sha>",
       "branch": "next",
       "workflowRunId": "123456789",
       "upstreamMjSha": "<40-char-mj-sha>",
       "upstreamSiblings": { "MemberJunction/bizapps-common": "<40-char-common-sha>" },
       "nodeMajor": 24,
       "pnpmVersion": "10.33.0",
       "builtAt": "2026-12-20T00:00:00Z"
     }
     ```
   - **Why strict matching alone isn't enough without a refresh strategy:** `MJ`'s `build.yml` publishes ~12 `mj-dist` artifacts per day on `next`, whereas an upstream sibling only publishes on its own pushes. Without refreshing upstream sibling artifacts when `mj-dist` advances, strict `upstreamMjSha` matching would miss on most downstream runs and silently fall back to full source compilation — eliminating the expected build-time savings.
   - **Adopted Primary Model — Strict Provenance Matching + Lightweight Debounced `mj-dist` Rebuild Cascade:**
     - **Consumer policy (strict by default):** `actions/open-app-setup` hydrates a sibling `<repo>-dist` **only when** its `commitSha`, `upstreamMjSha`, every `upstreamSiblings` SHA, and `nodeMajor` match the consumer's exact workspace commits/runtime. On any mismatch, that sibling cleanly falls back to compiling from source against the MJ commit under test — preserving same-day MJ breakage detection.
     - **Lightweight `mj-dist` rebuild cascade:** When `MJ`'s `build.yml` publishes a new `mj-dist` on `next` (debounced via `concurrency: { group: dist-cascade-${branch}, cancel-in-progress: true }` or a scheduled 2–4 hour cadence plus a guaranteed pre-matrix run before `04:00 UTC`), a compile-only (`dist`-refresh) cascade walks upstream producer Layers 0–4 (`common` → `tasks`, `voting` → `accounting`, `collaboration`, `forms` → `committees`, `orders` → `contracts`, plus non-public producers in the private orchestrator). Each layer runs in parallel, hydrates `mj-dist` + freshly refreshed upstream siblings, compiles **only its own packages** (skipping unit/E2E tests), and uploads `<repo>-dist` stamped with the new `upstreamMjSha`.
     - **Explicit tradeoff & fallback lever:** Total cascade propagation latency is ~8–12 min end-to-end across Layers 0–4 (estimated cost: ~10–15 runner-minutes per debounced wave, ~0.5–1 runner-hour/day — **unmeasured estimate to be benchmarked in Phase 1**). During those ~8–12 min propagation windows (or right after a sibling merges before its own push finishes), downstream runs cleanly fall back to source compilation; during steady state and 100% of the nightly matrix (which runs right after the pre-matrix cascade), strict hydration hits across Layers 0–4. **Alternative/escape hatch:** If Phase 1 measurements show cascade runner overhead outweighs net PR wall-clock savings, PR runs can toggle `actions/open-app-setup` to adopt the latest coherent sibling artifacts' recorded `upstreamMjSha` (maximizing PR hit rate to ~100% with zero cascade runs, while relying on the nightly matrix for same-day `MJ/next` breakage).
   - **Duplicate-module safety invariant:** Every `*-dist.tar.gz` carries `dist/` folders only (`node_modules` pruned) and unpacks into a checkout of the exact same commit inside **one** generated pnpm workspace install. Host-booting jobs (composition smoke, Playwright smoke, `canary-install`) run a duplicate-singleton check (matching `mj dev workspace doctor`'s one-copy census for `@angular/core`, `rxjs`, `@memberjunction/global`, `@memberjunction/core`).
3. **Fixing the Fallback Closure Cache Key Safely:**
   - When `mj-dist` is unavailable and `mj-next-workspace.mjs` runs a fallback build, `build()` compiles only the `@memberjunction/*` packages in the consuming app's dependency closure and `packDistForCache()` caches that subset. Keying solely on `mjSha` would introduce a **bug** (a PR adding a new `@memberjunction/*` dependency would restore a partial tarball missing that package and fail on missing `dist/`).
   - **Safe tightened key:** Key the fallback cache on `mj-next-dist-v2-${os}-${nodeMajor}-${mjSha}-${hashOfSortedMjClosurePackageNames}` (so unrelated edits to the app's `package.json` do not bust the cache, while adding or removing any `@memberjunction/*` dependency misses cleanly) — or compile all of MJ in the fallback.
4. **Joined-Workspace Turbo Adoption Gated on Track 0B Criteria (Independent of Phase 1):**
   - Fallback source builds remain on `mj-next-workspace.mjs`'s proven topological closure scheduler until **both** Finding 2 (graph equivalence — closing the 110-package gap) and Finding 3 (all 53 `$TURBO_ROOT$` configs audited/fixed + `#4913` resolved) pass Track 0B verification. That spike gates **joined-workspace Turbo rollout only** — not the Phase 1 shared-workflow pilot or `release-test.yml` sharding.

#### 2. Isolated BizApps Turbo Remote Cache & Clean Publish Builds

- **Dedicated BizApps Turbo Team & Secrets (never share MJ's):** Per [`guides/TURBO_REMOTE_CACHE_GUIDE.md`](../guides/TURBO_REMOTE_CACHE_GUIDE.md) lines 66–68 and 121–124, `TURBO_TOKEN` is a cache-write credential and HMAC signing is tamper-evidence for storage, **not** isolation between key-holders ("Narrow the blast radius with secret scoping, not with signing"). Provision a dedicated **`BIZAPPS_TURBO_TEAM`** / **`BIZAPPS_TURBO_TOKEN`** / **`BIZAPPS_TURBO_SIGNATURE_KEY`** scoped exclusively to the BizApps estate — never add 23 repos to `MemberJunction/MJ`'s Turbo team.
- **Standardized `turbo.json` in standalone (`published`-mode) repo builds:** Each `bizapps-*` repo sets `"remoteCache": { "signature": true }`, excludes `**/*.md`, `**/*.test.ts`, `**/*.spec.ts` from `build` `inputs`, and declares strict `env` on `test`.
- **Clean publish builds:** `actions/publish-open-app` sets **no `TURBO_*` variables**, reads **no remote cache**, and restores **no hydrated `dist/`**.

#### 3. Cache Key, Signature & Security Boundary Matrix

| Cache / Artifact Tier | Writer(s) | Reader(s) | Integrity & Scoping Control | Poisoning Mitigation |
|---|---|---|---|---|
| **BizApps Turbo Remote Cache** (`BIZAPPS_TURBO_TEAM`) | Trusted `push` / `schedule` on exact branches (`next`, `lts/6.1`, `lts/6.2` — no `lts/**` wildcard; §2.4.2) ONLY (via per-repo exact-branch `ci-cache-write` GitHub Environment declared on the reusable workflow job) | Same trusted runs only *(PRs never read/write remote cache — Decision #3)* | Isolated BizApps team + HMAC-SHA256 (`BIZAPPS_TURBO_SIGNATURE_KEY`) | Single-clause `pull_request` guard; `pull_request_target` workflows never name write secrets; per-repo exact-branch environment policy (or `protect-lts` branch-creation restriction) + extended `turbo-remote-cache-coverage.test.mjs`. |
| **Per-repo GHA `turbo-v1` & `turbo-test-v1` seeds** | Trusted `push` / `schedule` on `next` / `lts/**` | All runs incl. PRs (read-only) | GitHub Actions ref-scoped cache isolation | PRs cannot write to base branch cache scopes; PR deltas write only to `turbo-pr-build-v1-<pr-ref>`. |
| **Cross-repo `mj-dist` & Layer 0–4 `<repo>-dist` (GHA Artifacts)** | Trusted `push` to `next` / `lts/**` + debounced `mj-dist` rebuild cascade | Downstream `next` / `lts` CI runs | Fetched by trusted workflow run ID + `dist-manifest.json` exact-upstream SHA match | Never written by PRs; strict mismatch fallback compiles from source during refresh windows; `dist/`-only single-workspace invariant. |
| **Publish Builds (`publish.yml` → `actions/publish-open-app`)** | Release job triggered on `main` / `lts/*` (exact-branch GitHub Environment when scoped on npmjs.com; §2.5) | None (clean build) | Compiled fresh from source; npm OIDC provenance (caller filename + optional GitHub Environment binding) | Zero remote cache, zero hydrated `dist/`. |
| **Intra-run handoff** (`turbo-run-<run_id>-<attempt>`, `generated-host-artifacts.tar.gz`) | Single workflow's `build` job | Same run's downstream jobs | Run-scoped key + deleted by `cleanup` job | Zero cross-run persistence; protects 10 GB repo cache budget. |

#### 4. Independent Quick Win: Sharding `MemberJunction/MJ`'s `.github/workflows/release-test.yml`

Sharding `release-test.yml` has **zero dependency** on `mj-ci` or downstream experiments and closes the single largest measurable bottleneck in MJ today (last four release gates: 116–149 min against a 150-min timeout). **Ship this immediately as its own standalone PR in `MemberJunction/MJ`:**
- Split the monolithic `unit-tests` job (391 packages / 381 Vitest configs, `--concurrency=2`) into `test.yml`'s proven topology: `build` (restores `turbo-v1` + signed remote cache, runs `plan-test-shards.mjs --shards=8 --split-above=240`) → 8-way `test` matrix (with Redis container + `generated-host-artifacts.tar.gz`) + `typecheck` → `unit-tests-gate` → `cleanup`.
- **Expected impact:** Release gate wall clock drops from **60–150 min (OOM-prone)** to **~15–25 min**.

---

## 4. Standardizing `mj-app.json` Compatibility Contract & Policy Reconciliation

### 4.1 Reconciling the Three Contradictory Documents

Three documents currently disagree on Open App versioning and compatibility:

| Document | Current Rule | Tension / Impact |
|---|---|---|
| [`guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md`](../guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md) §4.4 | Caret `@memberjunction/*` peers (`^6.1.6`) | Allows untested installs across MJ minor boundaries (despite `dbImpact: "schema"` on every 6.x minor). Contradicts live enforcement on 15/16 public repos. |
| [`plans/lts-process.md`](./lts-process.md) §3.2 & [`packages/OpenApp/PUBLISH_NO_BREAK_POLICY.md`](../packages/OpenApp/PUBLISH_NO_BREAK_POLICY.md) | **Era-aligned app majors** (app major = MJ major, e.g., 6.x on MJ 6.x); additive-only schema policy scoped to **eras** | Protects published schemas across an entire platform era and avoids bumping every Open App major on each MJ minor line. |
| `bizapps-common/guides/RELEASE_LINES.md` & `check-mj-line.mjs` | **Minor-bounded MJ ranges** (`>=6.3.0-edge.4 <6.4.0`) + **line-aligned app majors** (one app major per MJ line, e.g., App v7 on MJ 6.3) | Already live across 15/16 public repos for `mjVersionRange`, **but** bumping app major per MJ line narrows "additive-only within a published major" from a full **era** to a single **MJ line** unless restated. |

**Resolution & Sequencing (Decision #4):**
1. **LOCKED now — Uniform minor-bounded MJ ranges:** Lock `mjVersionRange` and `@memberjunction/*` `peerDependencies` to `>=X.Y.Z <X.(Y+1).0` (matching 15/16 public repos and `check-mj-line.mjs`), and update `guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md` §4.4 accordingly. Note: `mj app install --ref` warns and continues within the same major via `IsOnCompatibleMajorLine` (`packages/OpenApp/Engine/src/dependency/version-checker.ts:220-234`), so the composition smoke test (§5.2) MUST install using the standard customer path (without `--ref` bypass) to exercise the minor cap.
2. **OPEN (pending LTS process owner decision & timing) — Era-aligned vs Line-aligned app majors:** This plan does **not** silently override `plans/lts-process.md` §3.2 or `PUBLISH_NO_BREAK_POLICY.md`. Reconciling whether app majors remain line-aligned (with `PUBLISH_NO_BREAK_POLICY.md` explicitly stating whether additive-only schema guarantees remain era-scoped regardless of app major bumps) or return to era-aligned majors requires **explicit sign-off from the LTS process owner**. **Open timing decision:** Because the app repositories already ship one major per line today, landing the coordinated documentation amendment (`OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md` §4.4, `plans/lts-process.md` §3.2, `packages/OpenApp/PUBLISH_NO_BREAK_POLICY.md`) as a dedicated policy PR **before Phase 1** (rather than deferring to Phase 3) is recommended if the LTS process owner is ready to sign off, closing the live contradiction early.

### 4.2 Canonical Compatibility Surface & Resumable Alignment Tooling

| Surface | Canonical Format (MJ `6.3` Line Example) | Enforcement |
|---|---|---|
| `mj-app.json` → `mjVersionRange` | `">=6.3.0-edge.4 <6.4.0"` (graduating to `">=6.3.0 <6.4.0"` at 6.3 GA) | `reusable-repo-checks.yml` (`check-mj-line.mjs`) |
| `packages/*/package.json` → `peerDependencies["@memberjunction/*"]` | `">=6.3.0-edge.4 <6.4.0"` (never `^` or exact pin) | Must match `mj-app.json#mjVersionRange` |
| `devDependencies["@memberjunction/*"]` | Exact line baseline pin (`6.3.0-edge.4` → `6.3.0`) matching `release-lines.json` | Deterministic lockfile in `published` mode |
| `mj-app.json` → `dependencies.<sibling>.version` & sibling peers | Bounded to active line's target sibling major (e.g., `">=7.0.0 <8.0.0"` on current 6.3 line; subject to LTS-owner major-rule reconciliation above) | No open `*` or stale prior-line caps |

**When the MJ floor moves & resumable `align-release-line` workflow:**
- `align-release-line` is **NOT** run on every routine MJ Edge build. It is dispatched only when an app line intentionally raises its MJ floor (e.g., adopting a new schema/API dependency or graduating a line to GA).
- Because downstream lockfiles cannot be regenerated until upstream siblings merge and publish to npm, `align-release-line` runs **layer-by-layer and is idempotent/resumable**: each run advances only layers whose upstream dependencies are already published at the target version, records per-layer status (`pending` / `pr-open` / `merged-awaiting-publish` / `done`) in a tracking summary, and stops cleanly until the next layer is unblocked.
- **Where it runs & token scope:** `align-release-line` runs as a `workflow_dispatch`-only workflow in the **designated release-ops orchestrator repository** (public repos orchestrated from `MemberJunction/mj-ci` or the public release-ops repo; non-public repos orchestrated from the internal/private orchestrator), never on PR events. It authenticates using a **dedicated, short-lived GitHub App installation token** minted inside an exact-branch `release-ops` environment and scoped strictly to `contents: write` and `pull-requests: write` on the target layer's repositories (enough to open alignment PRs and update the tracking summary) — with **zero** merge/bypass, tag, release, or npm-publish permissions (never a broad org PAT and never passing `APP_PRIVATE_KEY` into PR-reachable jobs).

---

## 5. Downstream Compatibility Matrix & Multi-App Composition Smoke Test

### 5.1 Nightly & Pre-Release MJ → Tier-1 BizApps Compatibility Matrix *(Answers Governance Questions #3 & #4)*

- **Hosting & Privacy Split (no private-repo leakage):**
  - **Public Tier-1 matrix** runs in public `MemberJunction/mj-ci` across **8 public repositories spanning the DAG**: Layer 0 (`bizapps-common`, `bizapps-sonar`) → Layer 1 (`bizapps-tasks`) → Layer 2 (`bizapps-accounting`, `bizapps-forms`, `bizapps-collaboration`) → Layer 3 (`bizapps-orders`) → Layer 5 (`bizapps-sales`). *(Layer 4 `bizapps-contracts` is refreshed by the pre-matrix `<repo>-dist` cascade and verified in the nightly composition smoke.)*
  - **Non-public / full-estate matrix & skew reports** run inside an **internal/private orchestrator repository** (invoking `mj-ci`'s reusable workflows) so private repository names, build logs, traces, and rolling alarm issues are never exposed publicly.
- **Branch Pairing Rule (matches minor-bounded contract):**
  - `app/next` tests ONLY against `MJ/next` (hydrating `mj-dist` from `MJ/next`).
  - `app/lts/6.x` tests ONLY against matching `MJ/lts/6.x` (hydrating `mj-dist` from `MJ/lts/6.x` — requires extending `MJ/.github/workflows/build.yml` to publish `mj-dist` on pushes to active `lts/*` branches — or testing against published `lts-6.x` npm packages). Never cross-pair `app/next` against `MJ/lts/6.2`, which fails by construction under `<6.4.0`.
- **Triggers:** Nightly (`04:00 UTC`, immediately following the pre-matrix Layer 0–4 `mj-dist` rebuild cascade so strict provenance matching hits across all matrix cells), pre-release (`workflow_dispatch` before cutting an MJ certified line), and on-demand PR canary (`run-downstream-matrix` label on high-risk MJ PRs).
- **Ownership & Cost Budget:**
  - **Owner:** Rotating weekly CI/Release duty engineer owns triaging the single rolling alarm issue (`backstop-alarm.mjs`, red-comments / green-auto-closes) and routing layer-specific breaks to each repo's `CODEOWNERS`.
  - **Cost budget (unmeasured estimate — to be benchmarked in Phase 2):** ~0.5–1.5 runner-hours/night expected steady state for 8 public repos × 1–2 active MJ lines after the pre-matrix `dist`-refresh cascade (~2–4 min/cell hydrated vs ~5–10 min/cell unhydrated fallback), with a hard upper bound of **8 runner-hours/night** (8 repos × 2 lines × `timeout-minutes: 30` cap per cell). Actual runner-minute burn (including pre-matrix cascade time) will be measured in Phase 2.

### 5.2 DAG-Ordered Multi-App Clean-DB Composition Smoke Test

Runs in two tiers mirroring the privacy split: a **public 16-app composition smoke** in `MemberJunction/mj-ci`, and a **full 23-app internal composition smoke** in the private orchestrator repo. **Cost budget (unmeasured estimate — to be benchmarked in Phase 2):** ~1–2 runner-hours/night expected steady state, with a hard upper bound of **6 runner-hours/night** (2 tiers × 2 database lanes × `timeout-minutes: 90` cap per lane).

```mermaid
flowchart TD
  DB["1. Fresh DB Container (SQL Server 2022 + PostgreSQL 17 lanes)"] --> CORE["2. MJ Core Migrate + Seed + Provision mj_rls_codegen and mj_api_svc"]
  CORE --> DAG["3. Topological Layer Loop (computed dynamically from mj-app.json, standard customer install path)"]
  DAG --> L0["Layer 0: common, sonar"]
  L0 --> G0["Per-Layer Gate: sp_refreshview / PG view check + CodeGen (MJ_CODEGEN_NO_AI=1)"]
  G0 --> L1["Layer 1: tasks, secure-messaging, voting"]
  L1 --> G1["Per-Layer Gate"]
  G1 --> L2["Layer 2: accounting, collaboration, forms, issues, referrals"]
  L2 --> G2["Per-Layer Gate"]
  G2 --> L3["Layer 3: committees, community, orders"]
  L3 --> G3["Per-Layer Gate"]
  G3 --> L4["Layer 4: contracts, credentialing"]
  L4 --> G4["Per-Layer Gate"]
  G4 --> L5["Layer 5: sales (+ non-public layers in private orchestrator)"]
  L5 --> BOOT["4. Composed Runtime Verification (Strict Subclasses + Action ClassFactory + Pool Lifecycle + RLS Reconcile + MJAPI Boot + Duplicate-Singleton Check)"]
```

#### Hard-Fail Composition Gates (Mapped to §1.3.E Failure Classes)

| # | Gate | Defect Prevented | Implementation Mechanism |
|---|---|---|---|
| **1** | **Per-Layer View Integrity Gate** | Cascading SQL view breaks & missing cross-app upstream views. | Immediately after *each* DAG layer migrates + runs deterministic CodeGen (`MJ_CODEGEN_NO_AI=1`, asserting `0` `AIPromptRunner` candidate attempts), execute `sp_refreshview` (SQL Server) / `SELECT * FROM <view> WHERE 1=0` (PostgreSQL) across `__mj` and all installed `__mj_BizApps*` schemas. Fail on the exact offending layer before cascading downstream. |
| **2** | **Strict Entity Subclass Registration Gate (`MJ_SYNC_STRICT_SUBCLASSES=1`)** | Silent fallback to generic `BaseEntity`. | Additive flag in `packages/MetadataSync/src/lib/entity-subclass-guard.ts`: when `MJ_SYNC_STRICT_SUBCLASSES=1`, `DescribeMissingEntitySubclass` throws/exits non-zero instead of warning and continuing. |
| **3** | **Action & Entity ClassFactory Resolution Gate** | Unregistered action drivers & entity classes. | After loading all installed apps' `dynamicPackages.server` + manifests (and verifying single-copy `@memberjunction/global`/`core`), query `MJ: Actions` for every active `Custom`/`Generated` action and assert `MJGlobal.Instance.ClassFactory.GetRegistration(BaseAction, driverClass)` is non-null (same for all non-virtual `BaseEntity` subclasses). *Prerequisite: fix existing unregistered classes at the source before enabling the Phase 2 7-night exit gate.* |
| **4** | **Connection Pool Lifecycle & Clean-Exit Gate** | `Connection pool is closed` teardown races. | Wrap every `mj migrate`, `mj codegen`, and `mj sync push` invocation with: (a) a structured log assertion failing on `Connection pool is closed` or `UnhandledPromiseRejection`, and (b) a clean-shutdown probe checking that CLI commands exit cleanly without dangling active SQL socket handles (`process._getActiveHandles()` diagnostic on non-zero/timeout exit). *Prerequisite: fix pool teardown ordering in MJ before enabling the Phase 2 7-night exit gate.* |
| **5a** | **Dual-Dialect PostgreSQL Parity & Apply Gate** | Silent PG migration drift. | Run full composition on SQL Server 2022 (blocking) and PostgreSQL 17 (ratcheted: at enable time, compute missing counterparts dynamically by pairing versioned filenames + running MJ's `check-pg-migration-content.mjs` so empty `.pg.sql` stubs fail; any *new* T-SQL migration without a valid `.pg.sql` fails immediately while historical backlogs burn down with named owners/dates). |
| **5b** | **Non-Exempt RLS Reconcile & `MJAPI` Boot Gate** | Runtime RLS / service-login breakage. | Provision separate `mj_rls_codegen` and non-exempt `mj_api_svc` logins, run `mj rls reconcile --mode=sensitive --skip-classify`, boot `MJAPI`, and assert `/healthcheck` + GraphQL schema introspection succeed. |

---

## 6. Zero-Boilerplate Shared Playwright Smoke Harness

### 6.1 Closing the 16/23 E2E Blind Spot

Sixteen of 23 `bizapps-*` repositories currently have **zero** browser/UI tests, while the repos with domain suites (`bizapps-sales`, `bizapps-accounting`, `bizapps-collaboration`) maintain bespoke auth and boot setups. Shipping **one shared smoke harness** (`reusable-playwright-smoke.yml` + `actions/playwright-smoke` in `MemberJunction/mj-ci`) provides out-of-the-box UI smoke protection with zero boilerplate per repo.

### 6.2 Metadata-Driven Discovery & Shell Build Budget

1. **Zero-Config Default:**
   - The harness boots an ephemeral SQL Server container (migrated via the repo's migrations + upstream deps), boots `MJAPI` (with server packages resolved cleanly inside the single workspace + duplicate-copy check), and serves an `MJExplorer` bundle built with the app's client packages (`mj-app.json#packages.client` + `packages.shared`).
   - **Shell build strategy:** Because Angular compiles client packages into the Explorer bundle, the Explorer build runs once per app per run (caching Angular's `.angular/cache` + reusing pre-built MJ/sibling `dist/`). Target budget: `<5 minutes` for the Playwright navigation/assertion phase after shell build (total wall clock including Explorer build to be benchmarked in Phase 1 before setting firm SLA targets).
   - Auto-discovers top-level app routes, registered custom dashboards/resources, and primary entity grids/forms directly from `MJ: Applications`, `NavItems`, and `__mj.Entity` (`SchemaName = <mj-app.json#schema.name>`), bounded to a configurable cap (default: all nav items + top 10 entities).
2. **Optional `smoke.config.json` (~10–15 lines):** Optional seed-data script hooks, extra deep links, or time-boxed axe-core exclusions with mandatory expiry/issue links.
3. **Composable with Domain Specs:** Repos with bespoke suites (`sales`, `accounting`, `collaboration`) pass `extra_specs_dir` to reuse the same booted stack and auth session.

### 6.3 Headless CI Authentication — Reuse Existing `MJ_DEV_AUTH_ENABLED` *(Confirmed — Decision #5)*

Instead of inventing a second server auth bypass switch or distributing expiring `E2E_PW_PROFILE_B64` MSAL profile secrets across 23 repos:

- **Reuse MJ's existing local development authentication mechanism** already proven by [`docker/regression/REGRESSION_TESTING.md`](../docker/regression/REGRESSION_TESTING.md) lines 36–40:
  - `MJAPI` starts with **`MJ_DEV_AUTH_ENABLED=true`** (`LocalDevProvider`, [`packages/MJServer/src/auth/localDevAuth.ts`](../packages/MJServer/src/auth/localDevAuth.ts)), and `MJExplorer` builds with **`EXPLORER_AUTH_TYPE=local`**.
  - Existing hard security invariants in `localDevAuth.ts` apply unchanged: **off by default**, `/auth/dev-login` accepts requests from **loopback only** (`127.0.0.1` / `localhost` / `::1`, no external `X-Forwarded-For`), and `MJAPI` **refuses to boot** if `MJ_DEV_AUTH_ENABLED` is set while `NODE_ENV === 'production'`.
- **Additional CI guardrails:**
  1. `actions/playwright-smoke` sets `MJ_DEV_AUTH_ENABLED=true` **exclusively on the ephemeral CI runner** (never in repo defaults or `.env` templates).
  2. Add a static CI check in `reusable-repo-checks.yml` (and MJ's guards) that fails if `MJ_DEV_AUTH_ENABLED` is enabled in any committed deployable configuration (`Dockerfile*`, `docker-compose.prod*`, Helm/k8s manifests, production environment configs).

### 6.4 Universal Runtime Assertions (Executed on Every Auto-Discovered Route)

| Assertion | What It Catches | Enforcement |
|---|---|---|
| **Route shell & nav hydration** | Missing Angular `@RegisterClass` manifest entries, broken lazy chunks, `NullInjectorError`, blank screens. | Hard fail |
| **Zero uncaught `pageerror`** | Runtime TypeScript/Angular exceptions during component init or rendering. | Hard fail |
| **Zero `console.error`** | Failed entity loads, missing metadata, Angular template errors (tiny versioned allowlist only for known browser noise — never wildcards). | Hard fail |
| **Zero GraphQL / HTTP ≥ 400 errors** | Intercepts every `/graphql` response and asserts HTTP 200 and absent/empty `errors[]`. | Hard fail |
| **Zero broken static assets (404)** | Missing JS/CSS/font/image assets in packaged Angular libraries. | Hard fail |
| **Grid & form render check** | Confirms entity grid renders rows or valid empty-state (no spinner >15s) and detail/create form mounts cleanly. | Hard fail |
| **`@axe-core/playwright` WCAG 2.1 AA scan** | Accessibility regressions. | Phase 1–2: report + baseline ratchet (`critical` blocks); Phase 3: `critical` + `serious` block. |
| **Failure diagnostics bundle** | Uploads `trace.zip`, screenshots, `mjapi.log`, and GraphQL error summary in `$GITHUB_STEP_SUMMARY` (in private orchestrator for non-public repos). | Always on failure |

---

## 7. Phased Rollout Plan, Success Metrics, Risks & Architecture Decisions

### 7.1 Phased Rollout Schedule

**Independent Track (ships immediately, unblocked by Phase 0):** Open a standalone PR in `MemberJunction/MJ` sharding `.github/workflows/release-test.yml` via `plan-test-shards.mjs` (bringing release gates from 60–150 min down to ~15–25 min right away).

**Phase 0 Decoupling Note:** Phase 0 is split into **Track 0A (Shared Workflow & Artifact Foundations)**, which gates Phase 1, and **Track 0B (Joined-Workspace Turbo Spike)**, which gates **joined-workspace Turbo rollout only** — neither the Phase 1 shared-workflow pilot nor `release-test.yml` sharding waits on Track 0B (until Track 0B passes, fallback builds stay safely on `mj-next-workspace.mjs`). Named individuals for each role below (*Platform / CI Lead*, *LTS Process Owner*, *Pilot App Maintainers*, *Rotating Nightly Duty*) will be assigned at implementation kick-off before Phase 0 begins.

| Phase | Window & Owner(s) | Concrete Deliverables | Hard Exit Gate |
|---|---|---|---|
| **Phase 0 — Track 0A: Shared Workflow & Artifact Foundations** *(gates Phase 1)* | Weeks 1–2<br/>*Owner: Platform / CI Lead* | 1. Stand up `MemberJunction/mj-ci` with strict branch/tag protection (§2.2), Wave 1 reusable workflows (all internal action refs SHA-pinned + self-test failing on `./`, tag, or branch refs), composite actions (`open-app-setup`, `turbo-cache-setup`, `publish-open-app`), Renovate preset (no auto-merge on publish/release), and static security test suite (single-clause `pull_request` guard + strict `pull_request_target` secret ban + `BIZAPPS_*` secret names).<br/>2. In `MemberJunction/MJ`: add `dist-manifest.json` provenance to `build.yml` `mj-dist` and enable `mj-dist` on active `lts/*` pushes; add `MJ_SYNC_STRICT_SUBCLASSES=1` to `MetadataSync`; add headless Action/Entity ClassFactory verifier; open/assign prerequisite MJ issues for Failure Classes 3 & 4.<br/>3. Provision dedicated **BizApps Turbo team, token, and signing key** plus `APP_PRIVATE_KEY` into per-repo exact-branch GitHub Environments (`ci-cache-write`, `release-ops`, listing `next`, `main`, `lts/6.1`, `lts/6.2` — no `lts/**` wildcard, or paired with `protect-lts` branch-creation restriction; §2.4.2) via automated `scripts/sync-repo-environments.mjs`; evaluate keeping `APP_PRIVATE_KEY` caller-local in each repo's `release-ops` job instead of passing it into `mj-ci` reusable release workflows (§2.2 item 5); and provision the separate read-only sibling clone App (`SIBLING_READ_APP_*`) for non-public repos (§2.4). | 1. `mj-ci` self-tests, inner-action SHA-pin test, and security guards green; branch/tag protections active.<br/>2. Per-repo exact-branch environments & automated secret sync verified on pilot repos (and `APP_PRIVATE_KEY` placement decision recorded).<br/>3. `mj-dist` + `dist-manifest.json` live on `MJ/next` and active `MJ/lts/*` branches. |
| **Phase 0 — Track 0B: Joined-Workspace Turbo Spike** *(gates joined-workspace Turbo rollout ONLY — does NOT block Phase 1)* | Weeks 1–3 (parallel)<br/>*Owner: Platform / CI Lead* | Audit/fix all **53 `$TURBO_ROOT$` package `turbo.json` files** + `#4913` root-only keys; close the **110-package graph gap** between Turbo and `mj-next-workspace.mjs`. | 1. **Cache correctness:** mutating `IEntityConfiguration.ts` invalidates Core & emits updated `.d.ts` in joined workspace (all 53 `$TURBO_ROOT$` configs audited/fixed).<br/>2. **Graph equivalence:** 100% parity (275/275) between Turbo's resolved task graph and `mj-next-workspace.mjs` closure before replacing fallback scheduling.<br/>3. **Measured build-time savings:** benchmark wall-clock time avoided (incl. restore overhead) on `common → tasks → accounting`. |
| **Phase 1: 4-Repo Pilot** | Weeks 3–5<br/>*Owners: Platform/CI Lead + Pilot App Maintainers* | Migrate the confirmed pilot set via the **two-PR ruleset sequence** (§2.3):<br/>• **`bizapps-common`** (Layer 0, `lts/6.2`, `clean-room-gate`, `schema-consistency`, PG ratchet)<br/>• **`bizapps-tasks`** (Layer 1, `lts/6.2` — completes cascading `MJ → common → tasks → accounting` `dist/` chain)<br/>• **`bizapps-accounting`** (Layer 2, `lts/6.2`, PG gate, 8 domain E2E specs, subclass guard)<br/>• **1 non-public 0-E2E pilot repo** (named and tracked in internal companion doc — exercises zero-boilerplate Playwright smoke harness on a 0-E2E repo).<br/>*(Defer `bizapps-forms`.)*<br/>**`lts/6.2` covered from the start:** Because all three public pilots (`common`, `tasks`, `accounting`) carry active `lts/6.2` branches (`"status": "lts"` in `release-lines.json`), Phase 1 migrates thin `mj-ci` callers on **both `next` and `lts/6.2`**, runs the two-PR `protect-lts` ruleset context swap, and validates manual-approval Renovate `lts/6.2` pin tracking from Day 1.<br/>Cut at least one real npm OIDC release through `actions/publish-open-app` (clean build, no remote cache) after an **npm-org admin confirms** whether trusted-publisher entries are scoped to a GitHub Environment (e.g., `npm-publish`) and aligned with each caller `publish.yml`'s `environment:` setting (§2.5). Pilot the debounced `mj-dist` rebuild cascade across `common → tasks → accounting` and measure hit rate + net wall-clock savings (including cascade & restore overhead). Apply a **pilot soak period** for each new `mj-ci` release tag before the rest of the estate bumps its SHA pin (§2.2 item 5). | Zero OIDC publish regressions (npm-org admin environment-binding check complete); zero hung PRs during two-PR ruleset transitions across `protect-next`, `protect-main-checks`, and `protect-lts`; Renovate `lts/6.2` manual-approval updates verified; cascading `MJ → common → tasks → accounting` hydration + rebuild cascade benchmarked (strict-match hit rate & net wall-clock savings incl. cascade/restore overhead); Playwright smoke benchmarked on 0-E2E pilot. |
| **Phase 2: Estate Rollout & Matrix Launch** | Weeks 6–9<br/>*Owners: Platform/CI Lead + Per-Repo CODEOWNERS + Rotating Nightly Duty* | 1. Migrate remaining 19 `bizapps-*` repos in exact `mj-app.json` DAG waves:<br/>   • **Wave 2a (Layers 0–1):** `sonar` (L0), `secure-messaging` (L1), `voting` (L1) + non-public L0–1 repos<br/>   • **Wave 2b (Layer 2):** `collaboration`, `forms`, `issues`, `referrals` + non-public L2 repos<br/>   • **Wave 2c (Layer 3):** `committees`, `community`, `orders` + non-public L3 repos<br/>   • **Wave 2d (Layers 4–5):** `contracts` (L4), `credentialing` (L4) → `sales` (L5) + non-public L4–5 repos.<br/>   Add `open-app-setup` to `bizapps-referrals` and the 1 non-public repo lacking it; align `bizapps-credentialing` to `<6.4.0`.<br/>2. Enable `<repo>-dist` + `dist-manifest.json` + debounced `mj-dist` rebuild cascade on **all upstream Layer 0–4 producer repos** (explicitly including Layer 4 `bizapps-contracts`, which Layer 5 `bizapps-sales` depends on).<br/>3. Launch Nightly **MJ → Tier-1 Compatibility Matrix** (public 8-repo matrix in `mj-ci`, full-estate matrix in private orchestrator) and **DAG Clean-DB Composition Smoke** (after prerequisite MJ issues for Failure Classes 3 & 4 are resolved), measuring actual nightly runner-hour burn.<br/>4. Enable `reusable-playwright-smoke.yml` across all 16 repos currently at 0 E2E tests.<br/>5. Finalize shared workflow/script homes (pending explicit MJ maintainer sign-off for any guard script consumed by `MemberJunction/MJ`; decide final home of `renovate.yml` / `dependency-security.yml` / `dependency-pr-gate.yml`). | 23/23 repos on SHA-pinned `mj-ci` workflows (incl. active `lts/*` branches); 23/23 executing unit tests (or explicit audited `allow_zero_tests`); 23/23 aligned on minor-bounded `mjVersionRange`; nightly matrix & composition smoke green for 7 consecutive nights with measured runner-hour cost reviewed and approved. |
| **Phase 3: Policy Reconciliation & Enforcement** | Weeks 10–11 *(or pre-Phase-1 policy PR for item 1)*<br/>*Owners: Platform/CI Lead + LTS Process Owner* | 1. **Coordinated doc reconciliation (with LTS process owner sign-off — recommended before Phase 1 if ready):** update [`guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md`](../guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md) §2 & §4.4, and reconcile [`plans/lts-process.md`](./lts-process.md) §3.2 and [`packages/OpenApp/PUBLISH_NO_BREAK_POLICY.md`](../packages/OpenApp/PUBLISH_NO_BREAK_POLICY.md) on era- vs line-aligned app majors.<br/>2. Enable weekly compliance audit (public repos in `mj-ci`, non-public in private orchestrator).<br/>3. Burn down historical PG gaps (computed by filename pairing + `check-pg-migration-content.mjs`) with named owners/dates and promote `pg-migrations` from ratchet to strict.<br/>4. Promote Tier-1 Matrix & Clean-DB Composition Smoke to pre-release gate for MJ minor/LTS releases. | Zero legacy copy-pasted workflow variants remaining; compliance audit 100% green; all three MJ policy docs aligned and signed off. |

### 7.2 Success Metrics

| Metric | Verified Baseline (`2026-12-20`) | Phase 1 Target (4 Pilots) | Phase 2–3 Target (Full Estate) |
|---|---:|---:|---:|
| Workflow copies across 23 `bizapps-*` repos | **251 files** (179 across 16 public + 72 across 7 non-public; 10–13 variants per core file) | 4 pilots on 1 pinned `mj-ci` version (`next` + `lts/6.2`) | **1 shared version** per workflow class across 23/23 repos |
| `bizapps-*` repos using isolated BizApps Turbo cache + GHA seeds | **0 / 23** | 4 / 4 pilots + measured wall-clock time avoided (incl. restore overhead) | **23 / 23** with net wall-clock reduction vs 5–10 min baseline |
| Upstream compiled `dist/` reuse in `next` mode | MJ only (`21/23` estate: `15/16` public + `6/7` non-public); **0** upstream BizApps; **0** `lts/*` | `MJ → common → tasks → accounting` chain hydrated via debounced cascade + measured hit rate & net savings | **All Layer 0–4 upstream producers** (incl. `contracts`) hydrated via debounced cascade; `bizapps-sales` compiles only its own packages on cascade-warm runs (source fallback during ~8–12 min refresh windows) |
| `MemberJunction/MJ` `release-test.yml` wall-clock runtime | **27–149 min** (last 4 runs: 116–149 min, single runner) | **<25 min** (shipped immediately as standalone PR, 8-way sharded) | **<20 min** |
| `bizapps-*` repos executing unit tests in CI | **22 / 23** (all 16 public incl. `credentialing` w/ 82 tests; 1 non-public omits test step) | 4 / 4 pilots running unit tests | **23 / 23** (or explicit audited `allow_zero_tests`) |
| `bizapps-*` repos with automated UI/Playwright smoke | **7 / 23** (16 at zero) | +1 pilot (0-E2E smoke validated & timed) | **23 / 23** (zero-boilerplate smoke + existing domain suites) |
| `bizapps-*` repos with PG migration CI gate | **3 / 23** | +`common`, +`tasks` (ratchet w/ content check) | **100% of repos with migrations** (ratchet → strict) |
| `mj-app.json` `mjVersionRange` consistency | `15/16` public at `<6.4.0`, `1/16` (`credentialing`) at `<7.0.0`; 3 MJ docs conflict | 4 / 4 aligned | **23 / 23** aligned + all 3 MJ policy docs reconciled |
| Clean-DB multi-app composition smoke | **5 defect classes** surfaced in exploratory local bootstrap logs (no automated CI gate yet) | All 5 gates implemented + MJ source fixes landed | **0 failures across 7+ consecutive nightly runs** + pre-release green |

### 7.3 Risks & Mitigations

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| **Joined-workspace Turbo stale cache (`$TURBO_ROOT$`) or incomplete dependency graph (`110` missing pkgs)** | **High (reproduced in experiments)** | **Critical (silent corrupt builds)** | Hard Track 0B exit gates (independent of Phase 1): audit/fix all 53 `$TURBO_ROOT$` configs + `#4913`, prove 100% graph equivalence against `mj-next-workspace.mjs`, and retain canonical per-repo compiled `dist/` artifacts across compositions. |
| **GitHub branch rulesets deadlock PRs during check-name rename** | High (if single-PR swap is attempted) | Medium | Use the non-deadlocking **two-PR sequence** (§2.3: add callers alongside old workflows → swap required contexts across `next`, `main`, and `lts/*` → remove old workflows); treat called job names as major-version semver API. |
| **Supply-chain compromise via `mj-ci` or auto-merged release bumps** | Low | Critical | Enforce ≥2 CODEOWNERS reviews + immutable `v*` tags on `mj-ci`, SHA-pin callers **and** internal `mj-ci` action refs (self-test rejects `./`, branch, or tag refs), **forbid Renovate auto-merge** on any bump touching publish/release code, and keep publish builds clean (no remote cache, no hydrated `dist/`). |
| **Turbo remote cache poisoning, `APP_PRIVATE_KEY` exposure, or cross-estate blast radius** | Low (if isolated) / Critical (if misconfigured) | Critical | Dedicated BizApps Turbo team/token/signing key isolated from `MemberJunction/MJ`; per-repo exact-branch GitHub Environments (`ci-cache-write`, `release-ops`, listing `next`, `main`, `lts/6.1`, `lts/6.2` — no `lts/**` wildcard, or paired with `protect-lts` branch-creation restriction; §2.4.2) declared on reusable jobs and rotated via `sync-repo-environments.mjs`; single-clause `pull_request` guard + strict ban on `pull_request_target` naming Turbo write secrets or `APP_PRIVATE_KEY` + separate read-only clone App for non-public siblings. |
| **npm OIDC trusted-publisher mismatch if caller filename or environment binding differs** | Low | High (blocks releases) | Keep `publish` job in each repo's `.github/workflows/publish.yml` invoking `actions/publish-open-app` composite action (npm validates caller filename, not branch ref); complete the independent **npm-org admin check** confirming whether trusted-publisher entries are scoped to a GitHub Environment (e.g., `npm-publish`) matching caller `publish.yml` `environment:` (§2.5); verify on a real pilot release in Phase 1. |
| **Private repo leakage from public `mj-ci` nightly workflows** | Medium (if unseparated) | High | Run only public repos in public `MemberJunction/mj-ci`; run non-public matrix, full 23-app composition smoke, traces, and alarms in an internal/private orchestrator repo. |
| **Strict `dist-manifest.json` matching misses frequently or cascade costs exceed PR savings** | Medium | Low–Medium | Use debounced, concurrency-collapsed compile-only Layer 0–4 rebuild cascade (~8–12 min propagation, source fallback during refresh) + benchmark hit rate & net savings in Phase 1; if overhead outweighs PR savings, toggle PRs to artifact-recorded `upstreamMjSha` pinning and leave same-day MJ breakage detection to the nightly matrix (§3.3.1). |
| **PostgreSQL parity gate blocks feature PRs in repos with historical gaps** | High (if strict on Day 1) | High | Ship `enable_pg_parity: ratchet` first (dynamically paired filenames + `check-pg-migration-content.mjs` non-empty check) and burn down historical gaps separately with named owners/dates. |
| **Playwright smoke flakiness or long Explorer build times** | Medium | Medium | Run nightly + non-blocking on PRs in Phases 1–2; reuse existing loopback-only `MJ_DEV_AUTH_ENABLED` (`LocalDevProvider`); benchmark shell build + smoke duration in Phase 1; promote to required only after ≥14 consecutive green nights. |

### 7.4 Architecture Decisions & Open Status (`@mj-core` & `@mj-maintainer`)

Six of seven decisions — plus the minor-bounded MJ range half of Decision #4 — have reviewer consensus under the guardrails below. **The app-major policy half of Decision #4 remains OPEN** pending explicit LTS process owner sign-off and timing alignment (pre-Phase-1 policy PR vs Phase 3).

| # | Decision | Status & Resolution | Key Conditions / Guardrails |
|---|---|---|---|
| **1** | **Shared workflow & action repository** | **Consensus: Option A — Dedicated public `MemberJunction/mj-ci`** (SHA-pinned, independently versioned) | Protection rules at least as strict as `MJ/next` (≥2 CODEOWNERS reviews, immutable `v*` tags); internal action refs SHA-pinned (never `./`); **no auto-merge** on publish/release bumps; MJ consuming any guard script from `mj-ci` requires explicit MJ maintainer sign-off (§2.2). |
| **2** | **Cross-repo pre-built `dist/` transport** | **Consensus: Option B — GitHub Actions artifacts first** | Extend `mj-dist` to active `lts/*` lines and add `<repo>-dist` for all upstream Layer 0–4 producers (incl. `contracts`), carrying `dist-manifest.json` provenance + strict matching backed by a debounced `mj-dist` rebuild cascade (benchmarked in Phase 1, §3.3.1). Revisit GHCR OCI only with measured limitation + `gh attestation verify` provenance designed in. |
| **3** | **Turbo remote cache on pull requests** | **Consensus: Option A — Trusted, read-only GHA cache seeds** | Single-clause `pull_request` guard; `pull_request_target` workflows never name write secrets; provision a **dedicated BizApps Turbo team, token, and signing key** isolated from `MemberJunction/MJ` in per-repo exact-branch GitHub Environments (no `lts/**` wildcard, or paired with `protect-lts` branch-creation restriction; §2.4, §3.3). |
| **4** | **`mj-app.json` & `@memberjunction/*` compatibility bounds** | **MJ ranges: Consensus (Option A — uniform minor-bounded `>=X.Y.Z <X.(Y+1).0`)**<br/>**App-major rule (era-aligned vs line-aligned): OPEN** | Fix `OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md` §4.4 for minor-bounded MJ ranges; **OPEN:** LTS process owner must decide era- vs line-aligned app majors and whether the coordinated policy PR (`plans/lts-process.md` §3.2 + `packages/OpenApp/PUBLISH_NO_BREAK_POLICY.md`) lands **before Phase 1** (recommended to resolve the live contradiction early) or in Phase 3 (§4.1). |
| **5** | **Headless CI auth for Playwright smoke harness** | **Consensus: Option A — Reuse existing `MJ_DEV_AUTH_ENABLED` / `LocalDevProvider`** | No new server auth flag (`packages/MJServer/src/auth/localDevAuth.ts`, loopback-only, refuses `NODE_ENV=production`); set only on ephemeral CI runners + static check forbidding it in committed deployable configs (§6.3). |
| **6** | **PostgreSQL migration parity enforcement** | **Consensus: Option A — Ratchet immediately, burn down historical backlog separately** | Compute missing counterparts dynamically by versioned filename pairing at activation + reuse MJ's `check-pg-migration-content.mjs` non-empty check; assign owners/dates to burn down historical gaps (§5.2). |
| **7** | **Phase 1 pilot repositories** | **Consensus: `bizapps-common` → `bizapps-tasks` → `bizapps-accounting`, plus 1 non-public 0-E2E pilot repo** *(defer `bizapps-forms`)* | Exercises complete 3-layer public cascading `dist/` hydration chain plus 0-E2E smoke harness (non-public pilot tracked in internal companion doc); **all three public pilots carry active `lts/6.2` branches**, so Phase 1 validates `lts/6.2` callers, the `protect-lts` ruleset context swap, and Renovate `lts/6.2` tracking from the start. |
