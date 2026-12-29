# Software Factory: Bounded Auto-Ship Into `next` — Architecture & Governance Plan

> **Status: PROPOSAL — Updated for Final Sign-Off (Rebased/Merged with `origin/next` 2026-12-29)**
> **Original Date:** 2026-11-26
> **Revision History:**
> - **2026-12-13 (`@rkihm-BC`, `70adaabc02`):** Corrected `MJ` evidence row, updated validator status and PostgreSQL note, added §4.4 (merge queue) and §6 (reviewer positions).
> - **2026-12-29 (`@AN-BC`):** Addressed every blocking and non-blocking review item from `@rkihm-BC`'s Nov 27 and Dec 13 reviews; confirmed the `#6970`/`#6972` bypass record; introduced the **`rev=0` + Single Zero-Seat Builder App** simplification on BizApps `next` alongside the isolated Two-App alternative; locked **Option C** (human-merged `MJ` Core) with explicit **MJ Core support tie-ins**; aligned with live `MemberJunction/software-factory`, Release Fortress (`MJ#8217`, `SWF#251–#253`), `mj-release.json` (`MJ#8262`, `SWF#263`), and the weekly auto-ship cadence.
> **Requested Reviewers:** Craig Adam (`@cadam11`), Robert Kihm (`@rkihm-BC`), Boston Gunderson (`@bg-BC`)
> **Scope:** `MemberJunction/MJ`, `MemberJunction/open-app-template`, and all 25 active `MemberJunction/bizapps-*` / `software-factory` repositories (27 repositories total)
> **Related Docs:** [LTS Release Process](./lts-process.md) · [Open App CI/CD & Rulesets Guide](../guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md) · [Publish-Then-No-Breaking-Changes Policy](../packages/OpenApp/PUBLISH_NO_BREAK_POLICY.md) · [Migration Rules](../migrations/CLAUDE.md) · [OpenApp Release Lines (`software-factory`)](https://github.com/MemberJunction/software-factory/blob/next/guides/RELEASE_LINES.md)

---

## 1. Executive Summary, Scope Bounds & Problem Statement

MemberJunction's **Software Factory** (`MemberJunction/software-factory`) executes bounded end-to-end delivery autonomously — both for human-frozen `FactoryPlan` epics and for our **weekly maintenance / downstream issue auto-ship cadence**: isolated worktree implementation, live ephemeral Dual-DB scratch rehearsal (SQL Server 2022 + PostgreSQL 16 via [`PgParityAndDualDbGateService`](https://github.com/MemberJunction/software-factory/blob/next/packages/Server/src/services/PgParityAndDualDbGateService.ts)), cross-vendor adversarial code review (Builder ↔ Opus 5.6 Reviewer with 2-round anti-slop cap and `0`-blocker exit), CI log-driven remediation, and PR validation.

### Bounding What "Auto-Ship Into `next`" Covers

Auto-ship is **never** unbounded. A PR is eligible to auto-merge into `next` **only** when **all** of the following hold:
1. **Approved Work Origin:** Originated from a human-frozen `FactoryPlan` or a triaged, no-decision weekly maintenance issue (issues labeled `needs-decision`, `hitl`, `blocker`, or with ambiguous product/schema choices are parked for human triage).
2. **Outside Protected Control-Plane Paths:** Does not touch `HUMAN_REVIEW_PATHS` (`.github/workflows/**`, `release-lines.json`, `**/auth/**`, `**/security/**`, BizApps `teardown/**` / `teardown-pg/**`, and — until the Pillar 2 validator replay precondition is met — `**/migrations/**` and `**/migrations-pg/**`) or repo `CODEOWNERS` gates.
3. **100% Green Deterministic & Cross-Vendor Gates:** Every GitHub-required status check on the exact `HEAD` SHA is green, local/rehearsal verification passes, and independent cross-vendor adversarial review returns `0` blockers.
4. **Repository Opt-In & Rate/Size Guardrails:** The target repository is not in `ProtectedHumanMergeRepos` (which keeps `MemberJunction/MJ` human-merged under **Option C**), the PR is within policy diff/file-count bounds, and the repo's rolling revert circuit breaker is closed (`ShadowModeEnabled = false`).

### Why Autonomous Shipping Stalls Today (Two Structural Gaps)

1. **Severe `next` Ruleset Drift Across Our 27 Active Repositories (Verified Live 2026-12-29):**
   - **Zero org-level rulesets exist today.** All active protections are fragmented repository-level rulesets.
   - **11 non-core repos** (`open-app-template` + 10 `bizapps-*`) enforce `required_approving_review_count: 1` on `next`, yet only require 4 migration/script checks and **do not require `build` or unit tests on `next`**, while allowing `squash` and `rebase`.
   - **2 repos** (`bizapps-ats`, `bizapps-forms`) enforce required CI checks on `next` with `0` approvals (`bizapps-forms` enforces 8 automated gates), with no `pull_request` rule.
   - **10 repos** (including `software-factory` itself) enforce only `deletion` + `non_fast_forward` on `next` — **0 required reviews, 0 required status checks, and no pull-request requirement**.
   - **3 repos** (`bizapps-community`, `bizapps-referrals`, `bizapps-tasks-github`) have **no `next` ruleset at all**.
   - By contrast, on **BizApps Open App repos**, `protect-lts` (`rev=1` + `CODEOWNERS` + `lines:*` + `build`) and `protect-main-checks` already serve as the human-certified npm publishing gates, while `next` is Edge and never publishes directly to npm. *(Note: this `lts/*` gate statement applies specifically to BizApps; on `MemberJunction/MJ`, `lts-lines` has 0 required checks + `RepositoryRole:5` bypass, and the production publishing gate is the human-reviewed release merge to `main` where `publish.yml` runs.)*

2. **Developer/Machine Identity & `--admin` Bypass Debt:**
   - Software Factory still lacks a dedicated zero-seat GitHub App. Historical runs used a developer PAT (`AN-BC`), and current runs use a machine account (`AN-ROBOT`) or human merge clicks. Worse, because the Tier 1B `rev=1` drift was never resolved, `software-factory` currently carries an emergency `AdminMergeGitHubPullRequestViaChokepoint` (`gh pr merge --admin --merge --match-head-commit`) path. **Retiring `--admin` and human-PAT/bypass merges completely is a core goal of this plan.**

### Relationship to Release Fortress (`MJ#8217`) & `mj-release.json` (`MJ#8262` / `SWF#263`)

This plan is **complementary to — not duplicated by —** the December 2026 release-engineering work:
- **Release Fortress ([`MJ#8217`](https://github.com/MemberJunction/MJ/pull/8217), [`SWF#251`](https://github.com/MemberJunction/software-factory/pull/251)–[`#253`](https://github.com/MemberJunction/software-factory/pull/253), [`open-app-template#32`](https://github.com/MemberJunction/open-app-template/pull/32))** owns **what gets tested and certified** (native MJ Testing Framework, `DiffToTestObligationGateService`, `WorldManifest`, `mj test estate-certify`, SHA-bound release receipts).
- **`mj-release.json` ([`MJ#8262`](https://github.com/MemberJunction/MJ/pull/8262), [`open-app-template#33`](https://github.com/MemberJunction/open-app-template/pull/33)) & `SWF#263` (`build-engineer` + `lts-backport`)** own **release contracts, `Metadata_Sync` release migration generation, and governed LTS backports** (Draft Backport PRs + HITL Review Issue — never auto-merging into `lts/*`).
- **This plan (`MJ#6974`)** owns the missing middle layer: **org-level `next` branch rulesets, zero-seat GitHub App identity (retiring `AN-ROBOT`/PATs/`--admin`), deterministic migration-CodeGen CI gates, and `MJ` Core CI support tie-ins.**

### Empirical Evidence: The 2026-11-26 15-Repository MJ Docs Unification Live Run

On 2026-11-26, Software Factory executed an estate-wide **MJ Docs (`MJ: Artifacts`) Unification** wave across **15 repositories** (`MJ`, `open-app-template`, 12 `bizapps-*` repos, and `BlueCypress/new-products`):

| Outcome Bucket | Repositories & PRs | CI / Review Evidence | Why It Auto-Merged or Stalled |
|---|---|---|---|
| **Cleanly Auto-Merged (No `rev=1` Block)** | `bizapps-fpna#33` (16/16), `bizapps-caliber#739` *(incl. SQL+PG migrations)*, `bizapps-collaboration#72` (16/16), `bizapps-planning#29` (14/14), `bizapps-community#24` (9/9), `bizapps-secure-messaging#55` (13/13) | 100% green build, test, and migration verification; zero manual code edits required | `next` ruleset had `required_approving_review_count: 0` (or no `next` ruleset) |
| **Merged via `break-glass` / Human Click Despite 100% Green CI** | `open-app-template#27` (6/6), `bizapps-sales#658` (17/17), `bizapps-contracts#233` (15/15), `bizapps-committees#104` (14/14), `bizapps-common#491` (21/21), `bizapps-tasks#243` (16/16) & `#244`, `bizapps-marketing#116` (14/14) | 100% green GitHub Actions CI + passing Factory Code Reviewer & Validator reports | Stalled at `REVIEW_REQUIRED` strictly due to Tier 1B `protect-next` (`rev=1`) + same-author PAT restriction |
| **Core `MJ` — Merged Under Manual Ruleset Bypass; Defects Fixed After Merge** | [`MJ#6970`](https://github.com/MemberJunction/MJ/pull/6970) (Phase 0: `__mj.RecordArtifact` + `@memberjunction/ng-artifacts`) + [`MJ#6972`](https://github.com/MemberJunction/MJ/pull/6972) (6-file remediation follow-up) | Independent `Factory Code Reviewer` found two real defects: **`CR-1`** (`MarkdownArtifactViewerComponent.DraftContentChanged` emission + `FlushPendingEdits()` in `MJEmbeddedDocPanelComponent.OnSaveVersion`) and **`CR-2`** (`flushPendingWorkingState` erroneously marking autosave `'saved'` on `CommitInlineEditOnServer` failure). They were **not** caught before merge: `MJ#6970` merged into `next` at 21:22Z with both defects, and `MJ#6972` fixed them when it merged at 22:08Z (34/34 applicable PR checks green at review time) | **Confirmed (`@AN-BC`, 2026-12-29):** `@rkihm-BC`'s rewritten record is accurate. Neither PR had an approving review (`REVIEW_REQUIRED`), and `next-protect` logged both merge commits (`277d06f8b1`, `c77d25ce1d`) as `bypass` by `AN-BC`. **Both merges were executed manually by `@AN-BC` (not by the Factory runtime)** — directly illustrating why Option C keeps `MJ` human-reviewed AND requires Factory to run under a zero-bypass App identity. |

**Zero-Seat App Identity Constraint:** As documented in [`.github/workflows/verify-release-app-token.yml`](../.github/workflows/verify-release-app-token.yml), the `MemberJunction` GitHub org operates at its seat cap (42/42), so machine-user accounts do not scale. **GitHub Apps consume zero org seats**, carry narrow repository permissions, and produce distinct audit trails.

---

## 2. Complete 27-Repository Ruleset & CI Gate Audit (Refreshed 2026-12-29)

Originally queried live on 2026-11-26 and refreshed on **2026-12-29** via `gh api repos/MemberJunction/<repo>/rules/branches/next`, `.../rulesets`, and `.../git/matching-refs/heads/lts/` across `MJ`, `open-app-template`, `software-factory` (renamed from `bizapps-software-factory`), and all 24 other active `bizapps-*` repositories.

> **Baseline Facts (2026-12-29):**
> - **0 of 27** repos use legacy Classic Branch Protection; **0 org-level rulesets** exist yet; **100%** of active protections are repository-level GitHub Rulesets (`source_type: Repository`).
> - **`blue-cypress-ci-bot`** (`app_id: 4705146`, installation `156297321`) is installed org-wide with `contents: write` + `pull_requests: write` for releases and `lts/*` backports.
> - **`break-glass`** (`team_id: 19336784`) is the emergency bypass team on all strict `next` rulesets (`bizapps-common` also includes `break-glass-bizapps-common`, `team_id: 20104768`).
> - **Changes since 2026-11-26:** `bizapps-marketplace` moved from Tier 4 (no ruleset) to Tier 1B (`protect-next`, `rev=1`, 4 migration checks only, still missing `build`); `bizapps-forms` expanded from 7 to 8 required checks; `bizapps-software-factory` was renamed to `software-factory` (still Tier 3).

### Summary by `next` Enforcement Tier (2026-12-29)

| Tier | Count | `next` Ruleset Posture | `rev` | Required Checks on `next` | Core Gap |
|---|---:|---|---:|---|---|
| **Tier 1A — Core Strict** | 1 (`MJ`) | `next-protect` (`deletion`, `non_fast_forward`, PR, `dismiss_stale`, `strict: true`, `require_extra_approval_for_unattributed_changes: true`) | `1` | 3 (`Check migrations`, `Run unit tests`, `Detect missing and unused dependencies`) | No zero-bypass Factory App yet; `Check migrations` does not yet fail if `.pg.sql` is omitted; `check:changeset` has no CI gate; `CodeGen drift gate` & `MJ standards` are not required checks |
| **Tier 1B — BizApps Strict** | 11 (`open-app-template` + 10 BizApps) | `protect-next` (`deletion`, `non_fast_forward`, PR, `dismiss_stale`) | `1` | 4 migration/script checks only | **Blocks Factory on `REVIEW_REQUIRED`** while **missing `build` / unit tests** as required checks; allows `squash` & `rebase` |
| **Tier 2 — Checks-Only** | 2 (`ats`, `forms`) | `next-protect` (`deletion`, `non_fast_forward`, checks) | `0` | 2 (`ats`) / 8 (`forms`) | No PR requirement (`pull_request` rule absent); heterogeneous check names |
| **Tier 3 — History-Only** | 10 (`software-factory` + 9 BizApps) | `protect-next` / `next-protect` / `protect-release-branches` | `0` | **0 (NONE)** | **No PR requirement and no CI check enforcement on `next`** |
| **Tier 4 — Unprotected** | 3 BizApps | **NONE** | `0` | **0 (NONE)** | `next` can be force-pushed, deleted, or merged red with zero checks |

### Full 27-Repository Empirical Table

*Legend: `Rev` = `required_approving_review_count` on `next` (`—` = no `pull_request` rule); `Dis` = `dismiss_stale_reviews_on_push`; `4 Std Mig` = `migration naming`, `migration changeset`, `script references`, `Parse migrations (T-SQL syntax check)`; `BC-Bot` = `blue-cypress-ci-bot` (`app_id: 4705146`); `BG` = `break-glass` team (`19336784`).*

| # | Repository | Tier | `next` Ruleset | Rev | Dis | `next` Required Status Checks | `next` Bypass Actors | Live `lts/*` Branches | `lts/*` Ruleset (`rev` / `CO` / checks) | Key Gaps on `next` |
|---:|---|---|---|---:|---:|---|---|---|---|---|
| 1 | `MJ` | 1A | `next-protect` | 1 | Y | **3:** `Check migrations`, `Run unit tests`, `Detect missing and unused dependencies` | `BC-Bot` (always), `BG` (always) | `lts/5`, `lts/6.1`, `lts/6.2` | `lts-lines` (`1` / N / 0; `Role 5` bypass) | Stays human-merged (Option C); add `.pg.sql` counterpart check inside `Check migrations` + `check:changeset` CI gate |
| 2 | `open-app-template` | 1B | `protect-next` | 1 | Y | **4:** 4 Std Mig | `BC-Bot` (PR), `BG` (always) | *(none — template)* | *(none)* | Blocks Factory (`rev=1`); missing `build`; allows squash/rebase |
| 3 | `bizapps-accounting` | 1B | `protect-next` | 1 | Y | **4:** 4 Std Mig | `BC-Bot` (PR), `BG` (always) | `lts/6.2` | `protect-lts` (`1` / Y / 8) | Blocks Factory (`rev=1`); missing `build`; allows squash |
| 4 | `bizapps-committees` | 1B | `protect-next` | 1 | Y | **4:** 4 Std Mig | `BC-Bot` (PR), `BG` (always) | `lts/6.1` | `protect-lts` (`1` / Y / 8) | Blocks Factory (`rev=1`); missing `build`; allows squash |
| 5 | `bizapps-common` | 1B | `protect-next` | 1 | Y | **4:** 4 Std Mig | `BC-Bot` (PR), `BG`, `break-glass-bizapps-common` | `lts/6.2` | `protect-lts` (`1` / Y / 8) | Blocks Factory (`rev=1`); missing `build`; extra repo-specific bypass team |
| 6 | `bizapps-contracts` | 1B | `protect-next` | 1 | Y | **4:** 4 Std Mig | `BC-Bot` (PR), `BG` (always) | `lts/6.2` | `protect-lts` (`1` / Y / 9) | Blocks Factory (`rev=1`); missing `build`; allows squash |
| 7 | `bizapps-issues` | 1B | `protect-next` | 1 | Y | **4:** 4 Std Mig | `BC-Bot` (PR), `BG` (always) | `lts/6.1` | `protect-lts` (`1` / Y / 8) | Blocks Factory (`rev=1`); missing `build`; allows squash |
| 8 | `bizapps-marketing` | 1B | `protect-next` | 1 | Y | **4:** 4 Std Mig | `BC-Bot` (PR), `BG`, **`RepoAdmin (Role 5)`** | `lts/6.2` | `protect-lts` (`1` / Y / 8) | Blocks Factory (`rev=1`); missing `build`; legacy `Role 5` admin bypass drift |
| 9 | `bizapps-marketplace` | 1B | `protect-next` | 1 | Y | **4:** 4 Std Mig | `BC-Bot` (PR), `BG` (always) | `lts/6.2` | `protect-lts` (`1` / Y / 8) | Moved Tier 4 → 1B; still blocks Factory (`rev=1`), missing `build`, allows squash |
| 10 | `bizapps-orders` | 1B | `protect-next` | 1 | Y | **4:** 4 Std Mig | `BC-Bot` (PR), `BG` (always) | `lts/6.2` | `protect-lts` (`1` / Y / 8) | Blocks Factory (`rev=1`); missing `build`; allows squash |
| 11 | `bizapps-sales` | 1B | `protect-next` | 1 | Y | **4:** 4 Std Mig | `BC-Bot` (PR), `BG` (always) | `lts/6.2` | `protect-lts` (`1` / Y / 8) | Blocks Factory (`rev=1`); missing `build`; allows squash |
| 12 | `bizapps-tasks` | 1B | `protect-next` | 1 | Y | **4:** 4 Std Mig | `BC-Bot` (PR), `BG` (always) | `lts/6.2` | `protect-lts` (`1` / Y / 8) | Blocks Factory (`rev=1`); missing `build`; allows squash |
| 13 | `bizapps-ats` | 2 | `next-protect` | — | N | **2:** `build-and-test`, `changes_and_migrations` | *(none)* | `lts/6.2` | `protect-lts` (`1` / Y / 5) | No PR rule; legacy check names differ from `protect-next` standard |
| 14 | `bizapps-forms` | 2 | `next-protect` | — | N | **8:** `build-and-test`, `changes_and_migrations`, `codegen-append-gate`, `distribution-gate`, `generated-scope-gate`, `migration-order-gate`, `ui-token-gate`, + 1 custom | *(none)* | `lts/6.2` | `protect-lts` (`1` / Y / 10) | Strongest automated checks in BizApps, but no PR rule; check names bespoke |
| 15 | `bizapps-caliber` | 3 | `next-protect` | — | N | **0 (NONE)** | *(none)* | `lts/6.2` | `protect-lts` (`1` / Y / 6) | No PR rule, 0 required checks on `next` |
| 16 | `bizapps-collaboration` | 3 | `protect-next` | — | N | **0 (NONE)** | *(none)* | `lts/6.2` | `protect-lts` (`1` / Y / 9) | No PR rule, 0 required checks on `next` |
| 17 | `bizapps-contact-center` | 3 | `protect-next` | — | N | **0 (NONE)** | *(none)* | `lts/6.2` | `protect-lts` (`1` / Y / 8) | No PR rule, 0 required checks on `next` |
| 18 | `bizapps-credentialing` | 3 | `protect-next` | — | N | **0 (NONE)** | *(none)* | `lts/6.2` | `protect-lts` (`1` / Y / 8) | No PR rule, 0 required checks on `next` |
| 19 | `bizapps-fpna` | 3 | `protect-next` | — | N | **0 (NONE)** | *(none)* | `lts/6.2` | `protect-lts` (`1` / Y / 8) | No PR rule, 0 required checks on `next` |
| 20 | `bizapps-planning` | 3 | `protect-next` | — | N | **0 (NONE)** | *(none)* | `lts/6.2` | `protect-lts` (`1` / Y / 8) | No PR rule, 0 required checks on `next` |
| 21 | `bizapps-secure-messaging` | 3 | `protect-next` | — | N | **0 (NONE)** | *(none)* | `lts/6.1` | `protect-lts` (`1` / Y / 9) | No PR rule, 0 required checks on `next` |
| 22 | `software-factory` | 3 | `protect-next` | — | N | **0 (NONE)** | *(none)* | `lts/6.2` | `protect-lts` (`1` / Y / 8) | Renamed from `bizapps-software-factory`; no PR rule, 0 required checks on `next` |
| 23 | `bizapps-sonar` | 3 | `protect-release-branches` | — | N | **0 (NONE)** | *(none)* | `lts/6.1` | `protect-lts` (`1` / Y / 7) | Ruleset covers `next`+`main` with history-only rules; 0 required checks |
| 24 | `bizapps-voting` | 3 | `protect-next` | — | N | **0 (NONE)** | *(none)* | `lts/6.2` | `protect-lts` (`1` / Y / 8) | No PR rule, 0 required checks on `next` |
| 25 | `bizapps-community` | 4 | **NONE** | — | N | **0 (NONE)** | *(none)* | *(none)* | `protect-lts` (`1` / Y / 4) | Completely unprotected `next` (force-push/deletion allowed) |
| 26 | `bizapps-referrals` | 4 | **NONE** | — | N | **0 (NONE)** | *(none)* | `lts/6.2` | `protect-lts` (`1` / Y / 8) | Completely unprotected `next` |
| 27 | `bizapps-tasks-github` | 4 | **NONE** | — | N | **0 (NONE)** | *(none)* | *(none)* | `protect-lts` (`1` / Y / 4) | Completely unprotected `next` |

**Takeaway:** Standardizing `next` across the 26 non-core repos is not a relaxation of governance — it **dramatically raises the safety floor across 24 of 26 non-core repos** (adding PR-only history, `--merge`-only enforcement, mandatory `build`, and deterministic migration/CodeGen checks to the 13 unguarded Tier 3/4 repos and adding `build` to the 11 Tier 1B repos) while removing the artificial `rev=1` self-approval stall across the 11 Tier 1B repos.

---

## 3. The 4-Pillar Architecture for Safe Auto-Ship Into `next`

### Pillar 1 — Zero-Seat GitHub App Identity (Recommended: `rev=0` + Single Builder App on BizApps `next`)

Following `@rkihm-BC`'s review of separation of duties — and echoing [`check-app-token-no-merge.mjs`](../.github/scripts/check-app-token-no-merge.mjs) ("an identity that can open and merge into `next` is a direct write with extra steps") — we explicitly confront the core security trade-off: **if a single Factory runtime mints both a Builder token and a Reviewer `APPROVE` token, two Apps are still one actor; and holding a GitHub `APPROVE` private key inside an LLM-driven process that ingests untrusted issue/PR text widens the prompt-injection blast radius.**

Meanwhile, [`guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md`](../guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md) §6 **already prescribes `protect-next` with `required_approving_review_count: 0` + required CI checks on BizApps `next`** (because BizApps `next` is Edge and never publishes directly to npm, while `protect-lts` / `protect-main` enforce human review + `CODEOWNERS` + release gates).

We therefore present **Path 1A (Recommended Simplification)** alongside **Path 1B (Isolated Two-App Alternative)** for final team alignment:

| Dimension | **Path 1A (Recommended): Org `rev=0` + Single Zero-Seat Builder App on BizApps `next`** | **Path 1B (Alternative — Only if BizApps `next` Must Keep `rev=1`): Two Physically Isolated GitHub Apps** |
|---|---|---|
| **BizApps `next` Approval Rule** | `required_approving_review_count: 0` with mandatory `pull_request` rule, `--merge`-only, and strict required CI checks (`build`, migration/CodeGen checks, guards) | `required_approving_review_count: 1`, `dismiss_stale_reviews_on_push: true`, `require_last_push_approval: true` |
| **New GitHub Apps Needed** | **One** zero-seat App: `mj-software-factory-builder[bot]` (`contents: write`, `pull_requests: write`, `issues: write`, `checks: write`, `actions: read`; **NEVER** a bypass actor on any branch) | **Two** zero-seat Apps: `mj-software-factory-builder[bot]` + `mj-software-factory-reviewer[bot]` (`contents: read`, `pull_requests: write` reviews only, `checks: write`; **NEVER** bypass) |
| **Key Custody & Prompt-Injection Boundary** | **Zero GitHub `APPROVE` credential exists anywhere in the Factory.** Builder runs inside a secret-free coding worktree (`AutonomousBuilderHarness`); git push & PR merge tokens remain exclusively in host `FactoryGitHubIntegration` guarded by `check-github-write-chokepoint.mjs`; internal builder vs. reviewer isolation is enforced by [`IsolatedRoleWorker`](https://github.com/MemberJunction/software-factory/pull/239) (SHA-256-pinned external POSIX supervisor) + `FactoryAttestationService` (Ed25519/HMAC) + `Software Factory / Merge Gate` check-run. | **Mandatory preconditions (`@rkihm-BC`):** Reviewer MUST run as a physically separate service/account with independent secret-store key custody (Builder host cannot read Reviewer's PEM key); 90-day key rotation + immutable audit log; Reviewer service MUST independently verify deterministic CI/rehearsal receipts via GitHub API on the exact `HEAD` SHA before issuing `APPROVE` so prompt injection in LLM context alone cannot forge an approval. |
| **`MJ` Core (`next`) Posture** | **Option C:** `MJ` stays `rev=1` human-merged (`next-protect`). Builder App has zero bypass on `MJ`, so `MJ` PRs opened by Builder can **never** auto-merge without human review. | Same (**Option C**): `MJ` stays human-merged during Phase 1; Reviewer App is NOT installed on `MJ` (or excluded via policy) during Phase 1. |
| **Retires `AN-ROBOT` / PATs / `--admin`?** | **Yes — 100%.** Immediately eliminates `AN-ROBOT` PAT usage and deletes `AdminMergeGitHubPullRequestViaChokepoint --admin`. | **Yes — 100%**, after standing up and operating the separate Reviewer service + key custody. |
| **Trade-off** | Human-authored PRs on BizApps `next` do not require a GitHub review click on `next` (human review remains strictly enforced at `protect-lts` and `protect-main`). | Preserves human peer review on human-authored BizApps `next` PRs, at the cost of operating a second isolated service and managing an automated `APPROVE` key. |

> **Existing `blue-cypress-ci-bot` (`app_id: 4705146`):** Left strictly isolated for release cutting, version PRs, and `lts/*` backports in both paths. Never used by Software Factory for feature authoring, reviews, or feature merges.

```mermaid
sequenceDiagram
    autonumber
    participant Human as Human Reviewer (Plan / Issue Triage)
    participant Builder as mj-software-factory-builder[bot]
    participant Worker as IsolatedRoleWorker (Builder + Opus 5.6 Reviewer)
    participant CI as GitHub Actions CI + Migration/Build Gates
    participant GH as GitHub Org Ruleset (bizapps-protect-next)
    participant LTS as Human Triage / SWF lts-backport (lts/*)

    Human->>Builder: Freeze FactoryPlan or approve weekly maintenance issue
    Builder->>Worker: Run secret-free worktree build, tests, Dual-DB rehearsal & Opus 5.6 review (0 blockers)
    Builder->>GH: Push branch & open PR against next (zero bypass rights)
    GH->>CI: Run required checks (build, migration/CodeGen/PG gates, repo: guards)
    Builder->>GH: Publish "Software Factory / Merge Gate" check-run on HEAD SHA

    alt Path 1A (rev=0 on BizApps next) & All Required Checks Green & Outside HUMAN_REVIEW_PATHS
        Builder->>GH: Merge via gh pr merge --merge --match-head-commit (no squash, no --admin)
        GH-->>LTS: If migration PR + open lts/*, human triage / SWF lts-backport opens Draft PR to lts/X.Y
    else Path 1B (rev=1) — Independent Reviewer Service verifies HEAD SHA receipts
        Note over Worker,GH: Separate Reviewer service mints mj-software-factory-reviewer[bot] APPROVE
        Builder->>GH: Merge via gh pr merge --merge --match-head-commit
    else MJ Core (Option C) or Touches HUMAN_REVIEW_PATHS / CODEOWNERS
        Builder->>GH: Stop with green CI + attestation; human reviewer approves & merges
    end
```

---

### Pillar 2 — Deterministic Migration & CodeGen Verification (Hard Preconditions Before Enforcement)

Historically, `**/migrations/**` and `**/migrations-pg/**` live in `HUMAN_REVIEW_PATHS` (confirmed still active in `software-factory`'s `.global-delivery-policy.json`). Replacing manual eyeballing of 1,500-line migration + CodeGen PRs with automated gates requires **both** a proven, zero-false-positive static validator (Layer 2A) **and** an accurate live Dual-DB rehearsal (Layer 2B).

#### Layer 2A — 5-Rule `MigrationCodeGenAlignmentValidator` & Mandatory Replay Precondition

Shipped as a dependency-free Node script (`.github/scripts/check-migration-codegen-alignment.mjs`) in `software-factory` ([#105](https://github.com/MemberJunction/software-factory/pull/105)) and `open-app-template` ([#28](https://github.com/MemberJunction/open-app-template/pull/28)) on 2026-11-27. It is **not** yet rolled out to the remaining BizApps repos or to `MJ`.

> **🚨 Hard Precondition Added from `@rkihm-BC`'s 2026-12-13 Empirical Replay:**
> Replaying the Nov 27 script (`--no-pg --no-ts`) over 57 recent `MJ` v6 migrations (2026-11-20 to 2026-12-13) failed **27 of 57 merged migrations (361 false positives)**, including `#6970`'s own migration, from six concrete causes. **Before wiring this validator into `MJ` CI or removing `migrations/**` from `HUMAN_REVIEW_PATHS` in any repo, ALL six false-positive causes and the Rule 5 completeness gaps below MUST be fixed, replayed cleanly (`0` false positives) against recent `MJ` and BizApps migration history, and soaked in `--mode Warn`:**
>
> 1. **Banner recognition (15 files, 225 findings):** Accept both `--` and `/* ... */` block comments, case-insensitive `generated by (the) memberjunction codegen` / `codegen (generated section|output)` headers, and the first `-- SQL Code Generation` header as a fallback. Separately, codify **one canonical CodeGen banner line** in [`migrations/CLAUDE.md`](../migrations/CLAUDE.md) and emit it from `CodeGenLib` + migration skills so new files stop drifting.
> 2. **Multi-line comment headers (1 finding):** Step back over the entire contiguous comment header block before counting the required `>= 50` blank lines.
> 3. **Hand-written objects with CodeGen-like prefixes (10–12 findings):** Treat routines/views (`spCreate*`/`spUpdate*`/`spDelete*`/`vw*`) as CodeGen-owned only when their name maps to an entity's table/base view (or maintain an explicit allowlist so hand-authored helpers like `spDeleteEntityWithCoreDependencies`, `vwUserHeldAuthorizations`, and `vwUserEffectivePrincipals` are never flagged).
> 4. **Other MJ generators (97 findings in `Default_Sensitive_RLS_Policies`):** Recognize `ReconcileRLSEnforcement` / `SQLServerRLSEnforcementDriver` generated sections (indexes + `sp_addextendedproperty`) as valid generated output.
> 5. **Rule 5 scoping & completeness (`PUBLISH_NO_BREAK_POLICY.md`):**
>    - `PUBLISH_NO_BREAK_POLICY.md` governs published Open Apps, not `MJ` Core (which decides breaking changes per release). Run with `--allow-breaking` on `MJ` (or scope Rule 5 to Open App repos).
>    - On Open App repos, expand Rule 5 to cover the **entire** forbidden list in [`PUBLISH_NO_BREAK_POLICY.md`](../packages/OpenApp/PUBLISH_NO_BREAK_POLICY.md): add checks for **removing/renaming SP parameters**, **dropping foreign keys or `EntityRelationship` rows**, and **removing/renaming entities** (not just `DROP TABLE`/`DROP COLUMN`/`sp_rename`/narrowing/`NOT NULL` without `DEFAULT`).
> 6. **Non-API/internal tables & CodeGen-excluded columns (25 findings in `RecordAccess_Core_*`):** Consult entity metadata flags (`AllowCreateAPI`, `AllowUpdateAPI`, `AllowDeleteAPI`) and CodeGen column-exclusion rules — or a documented inline annotation — so non-API internal tables and excluded columns are distinguished from real omissions.
> 7. **Stale CodeGen overwrites (`MJ#6297`, `MJ#6304`):** Explicitly documented as **out of scope for static regex Rule 1–5** — catching a stale CodeGen block that overwrites an earlier base migration's redefined view or proc is the responsibility of **Layer 2B live DB rehearsal** and `MJ`'s DB-backed `CodeGen drift gate` (`integration.yml`).

| Rule | Invariant Enforced (Post-Hardening) | What It Catches Automatically |
|---|---|---|
| **Rule 1 — File Anatomy & Separation** | Hand DDL sits strictly above the recognized CodeGen banner with `>= 50` blank lines preceding the full comment block; no hand-authored entity CRUD procs/base views above the banner (unless `-- codegen-override-ok`) | Mixed hand/CodeGen edits, missing separation delimiter, CodeGen overwrite hazards |
| **Rule 2 — Mandatory CodeGen Section Presence** | Comment-/string-stripped SQL parser detects entity DDL; fails if CodeGen tail is missing or empty (exempts index-only, extended-property-only, `Metadata_Sync`-only, reconciler output, or `-- codegen-not-required:<reason>`) | Schema migrations committed without running `mj codegen` |
| **Rule 3 — 1:1 DDL ↔ CodeGen Coverage Match** | Every created/altered API-writable entity table, column, and `CHECK` constraint has matching CodeGen output (`COALESCE(MAX([Sequence]), 0)` expression, base view, CRUD procs per API flags, trigger, grants, `EntityFieldValue`) | Partial CodeGen appends, hardcoded `Sequence` integers, missing `@Param`, drifted `CHECK` lists |
| **Rule 4 — Cross-File PR Lockstep (`SQL` + `PG` + TS)** | Verifies matching `.pg.sql` counterpart in `migrations-pg/` referencing every new/altered table & column **and** corresponding generated TypeScript entity files in the PR diff | Forgotten PostgreSQL parity migration or unregenerated entity classes / Zod schemas |
| **Rule 5 — Open App Additive Policy Guard** | Enforces the full [`PUBLISH_NO_BREAK_POLICY.md`](../packages/OpenApp/PUBLISH_NO_BREAK_POLICY.md) forbidden list on Open App repos (scoped off / `--allow-breaking` on `MJ` Core) | Accidental breaking schema changes within a published Open App major era |

> **PostgreSQL Parity on `MemberJunction/MJ` (Corrected 2026-12-29):**
> Since `f5026aab2e` (2026-11-28), [`CLAUDE.md`](../CLAUDE.md) and [`migrations/CLAUDE.md`](../migrations/CLAUDE.md) require every PR adding a SQL Server migration to ship its `migrations-pg/vN/*.pg.sql` file, **produced and proven** by the `pg-migrate-v2` skill (`mj migrate convert --split --bake-codegen` + fresh PG apply & parity proof; never hand-translated).
> - Today, `.github/workflows/pg-migrations.yml` and `integration.yml` **do** trigger when `migrations-pg/**` is touched (so any *shipped* `.pg.sql` file is applied and content-checked), **but nothing in `MJ` CI fails a PR that omits `.pg.sql` completely** because `pg-migrations.yml` omits `migrations/**` from its path filters and still carries a stale "release-time build-engineer work" header.
> - **MJ Core CI Fix (WS3):** Add a `.pg.sql` counterpart-existence check inside the **always-reporting** `Check migrations` job in [`.github/workflows/changes.yml`](../.github/workflows/changes.yml) (never a path-filtered workflow, which hangs required checks on non-migration PRs) and update `pg-migrations.yml`'s header comment.
> - **BizApps PG Check Confirmation:** [`guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md`](../guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md) §6 currently places `rr: pg counterparts` on `main` at release rather than on `next`. Before WS3 adds PG counterpart checking to BizApps `next`, `@bg-BC` should confirm whether BizApps should enforce `.pg.sql` on every `next` PR (matching `MJ` Core) or keep it at `main`/`lts/*` release time.

#### Layer 2B — Ephemeral Dual-DB Scratch Rehearsal (Aligned With Live `software-factory`)

Every migration-bearing Factory task runs against **ephemeral, per-run Docker containers** (never a shared dev database — strictly honoring MJ's "one database per agent" rule). This is already implemented in `software-factory`'s [`PgParityAndDualDbGateService`](https://github.com/MemberJunction/software-factory/pull/94) + Wave 4 DB snapshot clones ([#212](https://github.com/MemberJunction/software-factory/pull/212)):

1. **SQL Server 2022 Leg:** Apply full migration history + PR SQL migration (`mj migrate`) → run **`mj sync push`** (mandatory before CodeGen per [`migrations/CLAUDE.md`](../migrations/CLAUDE.md) so `JSONType` definitions in the DB are never stale) → run `mj codegen` → assert **zero CodeGen diff** (`check-codegen-tail.mjs` parity) and verify no stale CodeGen overwrote an earlier redefined view/proc.
2. **PostgreSQL 16 Leg (Matching [`migrations/CLAUDE.md`](../migrations/CLAUDE.md)):** Apply full PG migration history + the PR's **committed** `.pg.sql` file (`mj migrate` + `mj sync push --dir=metadata --ci`, with **zero deploy-time `mj codegen`**) → verify converter provenance (`mj migrate convert --split --bake-codegen`, forbidding legacy `mj sql-convert`) → run `scripts/check-pg-migration-content.mjs`.
3. **Release-Line & LTS Backport Integration (Aligned with `SWF#263` + `@rkihm-BC`):**
   - Per `@rkihm-BC`'s feedback and [`SWF#263`](https://github.com/MemberJunction/software-factory/pull/263), deciding whether a migration is shared vs. edge-only is a **human support decision**.
   - Factory does **not** blindly auto-apply `backport lts/X.Y` labels on migration PRs; migration-bearing PRs on repos with open `lts/*` lines stop for human label triage (and governed LTS backports use `SWF#263`'s `lts-backport` project type, which opens human-reviewed Draft Backport PRs + HITL Review Issues and never auto-merges into `lts/*`).

---

### Pillar 3 — Standardized Org-Level `next` Ruleset (BizApps) & Option C + CI Tie-Ins (`MJ` Core)

#### 3.1 All 26 Non-Core Repositories (`bizapps-*`, `software-factory`, `open-app-template`)

Because the `MemberJunction` org is on **GitHub Enterprise**, we eliminate the 4-tier drift permanently with **one org-level GitHub Ruleset (`bizapps-protect-next`)** targeting `refs/heads/next` with `MemberJunction/MJ` excluded, and update [`guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md`](../guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md) §6 in the same workstream so new repositories never drift back:

- **Branch Integrity:** `deletion`, `non_fast_forward`, pull request required (`pull_request`).
- **Merge Method:** `allowed_merge_methods: ['merge']` only (forbidding `squash` and `rebase` so commit history remains intact and `git revert -m 1` / `lts/*` cherry-picks work cleanly).
- **Approval Gate:**
  - **Recommended (Path 1A):** `required_approving_review_count: 0` (matching [`guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md`](../guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md) §6), relying on the mandatory required CI checks below on `next` + human `CODEOWNERS` on `protect-lts` / `protect-main`.
  - **Alternative (Path 1B):** `required_approving_review_count: 1`, `dismiss_stale_reviews_on_push: true`, `require_last_push_approval: true` — **only** if reviewers decide to stand up the physically isolated `mj-software-factory-reviewer[bot]` service.
- **Exact Canonical Required Status Checks (To Be Converged Across All 26 Non-Core Repos Before WS1 Activates Them):**
  1. `build` (compile + unit tests — closing the missing-build gap across all 11 Tier 1B and 13 Tier 3/4 repos; normalizing `bizapps-ats`/`bizapps-forms`'s `build-and-test` alias)
  2. `migration naming`, `migration changeset`, `script references`, `Parse migrations (T-SQL syntax check)` *(or one stable wrapper check `migration-gates`)*
  3. `repo: guards` (peer-range + script self-test guards)
  4. `lines: backport or edge-only` (on repos with active `lts/*` lines)
  5. *(Post-replay soak & `@bg-BC` confirmation):* `migration-codegen-alignment` (after clean 0-FP replay) and `.pg.sql` counterpart check (if confirmed for `next` rather than release-time `main`).
  - *Note on `Software Factory / Merge Gate` check-run:* Published by Factory on Factory PRs for auditability, **not** listed as a GitHub Ruleset required check so human-authored PRs are never blocked.
- **Bypass Cleanup:** Keep `blue-cypress-ci-bot` (`pull_request` bypass) and `break-glass` (`always` bypass); remove legacy `RepositoryRole:5` bypass from `bizapps-marketing` and retire `break-glass-bizapps-common` template drift.
- **BizApps `protect-lts` & `protect-main-checks` Unchanged:** Remain the human-certified npm release gates.

#### 3.2 `MemberJunction/MJ` Core (`next`) — Option C Locked + Concrete MJ Core Support Tie-Ins

We adopt **Option C** as the primary rollout plan for `MemberJunction/MJ`:

- **Phase 1 (Immediate — Option C):** All 26 non-core repos standardize onto `bizapps-protect-next` and enable bounded auto-ship into `next`. `MemberJunction/MJ` stays in `ProtectedHumanMergeRepos` (**100% human-reviewed and human-merged on `next-protect`**) for a 2–4 week telemetry soak measuring post-merge revert rate, CI flake rate, and validator precision.
- **Hard Condition on Option C (`@rkihm-BC`):** Factory MUST run on `MJ` using the zero-bypass `mj-software-factory-builder[bot]` App identity (zero `AN-BC` bypass, zero `AdminMergeGitHubPullRequestViaChokepoint --admin`), so `MJ`'s human-merge posture is enforced by GitHub itself rather than by Factory config alone.
- **Exact Required vs. Non-Required Status Checks on `MJ` `next-protect` Today:**
  - **Enforced by GitHub Ruleset (`next-protect`, 3 checks):** `Check migrations` *(which already runs `check-codegen-tail.mjs`)*, `Run unit tests` *(aggregating Source guards, build, and unit shards)*, and `Detect missing and unused dependencies`.
  - **Run in CI / Factory Gate, NOT yet GitHub-required:** DB-backed `CodeGen drift gate` (`integration.yml`), deterministic integration tier, `MJ standards` (`check:standards`), Lockfile Guard, and `check:changeset` (currently local-only — **no CI gate today**, even though all MJ packages share a single `fixed` changeset group where one stray `minor` bumps everything).
- **Concrete MJ Core Support Tie-Ins (Independently Shippable Small PRs on `MJ`):**
  1. **Always-reporting `.pg.sql` counterpart gate in [`.github/workflows/changes.yml`](../.github/workflows/changes.yml) (`Check migrations`):** Fail closed when a PR adds `migrations/vN/V*.sql` without `migrations-pg/vN/V*.pg.sql`, and update [`.github/workflows/pg-migrations.yml`](../.github/workflows/pg-migrations.yml)'s stale header comment.
  2. **`check:changeset` PR CI gate + Factory pre-push guard:** Enforce bump-level rules (`minor` strictly for migrations/metadata, `patch` otherwise) so neither humans nor Factory can accidentally `minor`-bump MJ's `fixed` package group.
  3. **Canonical CodeGen banner** in [`migrations/CLAUDE.md`](../migrations/CLAUDE.md) + `CodeGenLib` output (paired with fixing the 6 false-positive causes in `check-migration-codegen-alignment.mjs`).
  4. **Update [`guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md`](../guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md) §6** in lockstep with WS1 (adding `build`, enforcing `--merge`-only, removing legacy `break-glass-bizapps-common` drift, reflecting the org-level ruleset).
- **Phase 2 (`MJ` Graduation — Only After Soak & Explicit Team Sign-Off):** If the team later elects to enable bounded auto-ship on any subset of `MJ` Core, use an explicit **default-deny allowlist** of low-blast-radius paths (e.g., docs, specific isolated UI/action packages) rather than default-allow `CODEOWNERS` (since `MJ`'s [`.github/CODEOWNERS`](../.github/CODEOWNERS) currently covers only release-line and Canon paths, which would otherwise leave `migrations/`, `metadata/`, `MJCore`, and `MJServer` unprotected).

---

### Pillar 4 — Guardrails, Post-Merge Secrets, Kill Switches & Rollback

#### 4.1 Layered `DeliveryPolicy` Controls (Aligned With Live `software-factory`)

Software Factory's existing **6-layer** policy engine ([`DeliveryPolicyResolver.ts`](https://github.com/MemberJunction/software-factory/blob/next/packages/Core/src/DeliveryPolicyResolver.ts), 11 rule types, [`types.ts`](https://github.com/MemberJunction/software-factory/blob/next/packages/Core/src/types.ts)) already implements:
- **`AUTO_MERGE_ALLOWED` (`AllMustAllow`):** Any layer setting `false` halts auto-merge.
- **`HUMAN_REVIEW_PATHS` (`Union`):** Currently keeps `**/migrations/**`, `**/migrations-pg/**`, `.github/workflows/**`, `release-lines.json`, `**/auth/**`, `**/security/**`, and BizApps `teardown/**` / `teardown-pg/**` gated for human review. Migrations remain in `HUMAN_REVIEW_PATHS` until Layer 2A's 0-FP replay and `Warn` soak complete.
- **`ProtectedHumanMergeRepos`:** Keeps `MemberJunction/MJ` stopped at human-merge under Option C.
- **`ShadowModeEnabled` (defaults `true`):** Prevents un-opted-in repos from auto-merging.
- **`RevertCircuitBreakerPolicy` & `RollingCircuitBreakerService`:** Auto-demotes a repo to `ShadowModeEnabled = true` on `maxRevertsInWindow: 2` within `24h`, opening a GitHub escalation issue and alerting `@AN-BC` + the repo maintainer on Slack (explicit on-point escalation owner).
- **Mandatory WS4 Alignment Fixes in `software-factory`:**
  1. Change `DeliveryPolicyResolver.ts` default `mergeStrategy` from `'squash'` to `'merge'` (matching repo-wide no-squash rules).
  2. Delete `AdminMergeGitHubPullRequestViaChokepoint` (`--admin`) once WS1/WS2 land.
  3. Enforce `check:changeset` before push on every repo with `.changeset/`.

#### 4.2 Post-Merge CI Secrets Trust Boundary (`build.yml`, `ci-standards.yml`)

Push-to-`next` workflows on `MJ` expose the Turbo remote-cache write token and signing key (`build.yml`, `ci-standards.yml`) under the documented assumption that PR code is human-reviewed before reaching `next`.
- **Under Option C (`MJ` Core):** This assumption is **100% preserved** because every `MJ` PR into `next` remains human-reviewed and human-merged.
- **On BizApps `next` (and before any Phase 2 `MJ` graduation):** Any workflow holding cache-write or signing secrets on push-to-`next` must either (a) scope remote-cache writes to read-only on `next` / isolate signing keys to `main`/`lts/*` release workflows, or (b) explicitly accept the bounded threat model (human-triaged issue/plan + secret-free coding worktree + deterministic CI + independent cross-vendor Opus 5.6 review). No npm publish or release signing secrets ever run on `next`.

#### 4.3 Three-Tier Instant Kill Switches

| Kill Switch Level | Mechanism | Independent of Factory? | Blast Radius | Time to Effect |
|---|---|---|---|---|
| **Tier 1 — Single Repository** | Set `AUTO_MERGE_ALLOWED = false` on the Repository Delivery Policy (or add repo to `ProtectedHumanMergeRepos`) | No (Factory DB) | 1 repo | `< 1 second` |
| **Tier 2 — Org-Wide Software Factory** | Set Global Delivery Policy `ShadowModeEnabled = true` or `FactoryEnabled = false` | No (Factory DB) | All 27 repos | `< 1 second` |
| **Tier 3 — GitHub-Native Emergency Stop** | Suspend **`mj-software-factory-builder[bot]`** (and **`mj-software-factory-reviewer[bot]`** if Path 1B is deployed) simultaneously in GitHub Org Settings (`github.com/organizations/MemberJunction/settings/installations`) | **Yes — 100% GitHub-native** | All 27 repos | **Immediate** (halts all pushes, merges, and any already-approved PR merges) |

#### 4.4 Clean Rollback Semantics (BizApps vs. `MJ` Core)

- **Mandatory `--merge` Commits:** `allowed_merge_methods: ['merge']` ensures every PR lands as a 2-parent merge commit on `next`, giving a clean 1-command rollback (`git revert -m 1 <merge-sha>`) for **code-only PRs** without untangling squashed commits or breaking `lts/*` cherry-picks.
- **BizApps Migration Rollback:** Once Layer 2A's expanded Rule 5 guarantees Open App migrations are strictly additive, a bad feature PR's code can be reverted immediately via `git revert -m 1`, and the unreleased schema addition on `next` is resolved via a forward migration or the BizApps `migration-changeset-exempt` flow before any `lts/*` cut.
- **`MemberJunction/MJ` Core Migration Rollback (Forward-Fix Only):** `MJ` has no `migration-changeset-exempt` mechanism, and `git revert -m 1` of an applied migration leaves every database that already ran it with an orphaned schema-history row and no file. **`MJ` migrations are strictly forward-fix only** (reverting application code if needed while shipping a clean forward migration for schema remediation).

#### 4.5 Strict Up-to-Date Policy & GitHub Merge Queue (`MJ` — Decoupled From Closed `#7480`)

`MJ` `next-protect` sets `strict_required_status_checks_policy: true`, `dismiss_stale_reviews_on_push: true`, and `require_extra_approval_for_unattributed_changes: true`. On a busy `next`, every branch update drops prior approval and retriggers checks.
- `@cadam11`'s [comment on `MJ#7480`](https://github.com/MemberJunction/MJ/pull/7480#issuecomment-7556245571) proposed GitHub's Merge Queue for `MJ` `next`. **`MJ#7480` was closed on 2026-12-29** (superseded by `#8188`/`#8217`/`#8262`), and **zero `merge_group` triggers exist in `.github/workflows/` today**.
- **Decision & Decoupling:** Because `MJ` stays human-merged under Option C, GitHub Merge Queue adoption on `MJ` is **decoupled** into a separate Phase 2 MJ CI RFC (which would add `merge_group` triggers to required workflows and establish that CI validates the queued combination while Factory rehearsal/review attests the PR head).
- Until any merge queue exists, Builder always merges with `--match-head-commit <verified-SHA>` so it can never merge an unverified commit. The WS5 canary will also explicitly verify how `MJ` `next-protect`'s `require_extra_approval_for_unattributed_changes: true` interacts with commits pushed by `mj-software-factory-builder[bot]`.

---

## 4. Reordered Implementation Checklist & Owner Breakdown (~1 Week)

> **Rollout Safety Ordering (`@rkihm-BC`):** **WS1 (Org-Level Rulesets) MUST land BEFORE WS2 installs `mj-software-factory-builder[bot]` org-wide**, so the Builder App can never hold `contents: write` on any repo whose `next` branch lacks a `pull_request` rule (the 13 currently unguarded Tier 3/4 repos).

| Workstream | Concrete Deliverables | Target Repos | Est. Effort | Suggested Owner(s) |
|---|---|---|---|---|
| **WS1 — Org-Level `next` Ruleset & Guide Sync *(FIRST)*** | 1. Standardize BizApps `build` / migration job names across Tier 2/3/4 repos so required checks exist before enforcement.<br/>2. Create org-level `bizapps-protect-next` ruleset (`MJ` excluded): PR-only, `--merge`-only, `rev=0` (Path 1A) or `rev=1` (Path 1B), and exact canonical required status checks.<br/>3. Remove legacy `RepositoryRole:5` bypass on `bizapps-marketing` and retire fragmented per-repo `next` rulesets.<br/>4. Update [`guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md`](../guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md) §6 in lockstep. | GitHub Org (`MemberJunction`), 26 non-core repos, `MJ` (guide) | 1.5 days | `@cadam11` + `@rkihm-BC` + `@bg-BC` |
| **WS2 — Zero-Seat GitHub App Registration *(AFTER WS1)*** | 1. Register `mj-software-factory-builder` GitHub App (zero seats, zero bypass on any branch) — plus `mj-software-factory-reviewer` with separate service/key custody **only** if team chooses Path 1B (`rev=1`).<br/>2. Install across all 27 repos (now protected by WS1 + `MJ` `next-protect`).<br/>3. Store App credentials in Factory vault, document 90-day rotation/audit, and add a read-only diagnostic workflow mirroring [`verify-release-app-token.yml`](../.github/workflows/verify-release-app-token.yml). | GitHub Org (`MemberJunction`), `software-factory` | 0.5 day | `@cadam11` + `@rkihm-BC` |
| **WS3 — MJ Core CI Tie-Ins & Validator Replay Hardening** | 1. Add always-reporting `.pg.sql` counterpart-existence check inside `Check migrations` ([`.github/workflows/changes.yml`](../.github/workflows/changes.yml)) and update `pg-migrations.yml` header.<br/>2. Add `check:changeset` PR CI gate on `MJ`.<br/>3. Fix all 6 false-positive causes + expand Rule 5 in `check-migration-codegen-alignment.mjs` (`software-factory` + `open-app-template`), codify the canonical CodeGen banner in [`migrations/CLAUDE.md`](../migrations/CLAUDE.md) + `CodeGenLib`, and achieve **0-FP replay** across recent `MJ` & BizApps migration history (`Warn` soak before any `Enforce` or `HUMAN_REVIEW_PATHS` change). | `MJ`, `software-factory`, `open-app-template`, 24 `bizapps-*` | 1.5 days | Software Factory + `@rkihm-BC` + `@bg-BC` |
| **WS4 — Factory App Wiring & `--admin` Retirement** | 1. Wire `mj-software-factory-builder[bot]` in `FactoryGitHubIntegration.ts` (replacing `AN-ROBOT` / PATs) using `--merge --match-head-commit`.<br/>2. Default `DeliveryPolicyResolver.ts` `mergeStrategy` to `'merge'`, enforce `check:changeset` pre-push, and **delete `AdminMergeGitHubPullRequestViaChokepoint --admin`**.<br/>3. Keep `MemberJunction/MJ` in `ProtectedHumanMergeRepos` (Option C) and keep `**/migrations/**` in `HUMAN_REVIEW_PATHS` until WS3 replay + `Warn` soak passes. | `software-factory` | 1 day | Software Factory |
| **WS5 — Canary Wave, Attribution Test & Kill-Switch Drill** | 1. Run a 3-repo canary (1 code-only BizApp, 1 additive BizApp migration with human label triage + `SWF#263` `lts-backport` Draft PR, 1 `MJ` PR verifying human-merge stop + `require_extra_approval_for_unattributed_changes` behavior with Builder App commits).<br/>2. Execute live Tier 1/2/3 kill-switch drill (suspending App(s) in GitHub Org Settings) and verify `git revert -m 1` + `RevertCircuitBreakerPolicy` escalation. | Canary repos (`bizapps-fpna`, `bizapps-sales`, `MJ`) | 0.5 day | All (`@cadam11`, `@rkihm-BC`, `@bg-BC`, Factory) |

---

## 5. Final Decisions Needed From `@cadam11`, `@rkihm-BC`, and `@bg-BC`

All factual and technical findings from `@rkihm-BC`'s reviews are now incorporated. Only **four crisp decisions** remain before starting WS1:

1. **Org-Level `bizapps-protect-next` Ruleset (`MJ` excluded) + `OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md §6` Update:**
   `@rkihm-BC` is aligned; awaiting `@cadam11` and `@bg-BC` sign-off to roll out the org-level ruleset first (WS1).
2. **BizApps `next` Approval Model — Path 1A (`rev=0` + Single Builder App, Recommended) vs. Path 1B (`rev=1` + Isolated Reviewer Service):**
   Confirm whether we adopt **Path 1A** (`rev=0` + mandatory `build`/migration/guard checks on BizApps `next`, aligning with `OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md §6` and avoiding any LLM-adjacent `APPROVE` key), or whether BizApps `next` must stay `rev=1` (requiring Path 1B's separate Reviewer service & key custody).
3. **`MemberJunction/MJ` Core Posture — Lock Option C:**
   Confirm **Option C** (`MJ` stays human-merged under `next-protect` with zero-bypass Builder App identity; ship the WS3 MJ Core CI tie-ins independently).
4. **BizApps `next` Required Checks (`@bg-BC` Confirmation):**
   Confirm the canonical required-check list for the 26 non-core repos — specifically whether `.pg.sql` counterpart enforcement should move onto BizApps `next` or stay on `main`/`lts/*` (`rr: pg counterparts`).

*(Note: Original Question #3 on `lts/*` backports is resolved: human label triage on migration PRs + `SWF#263` `lts-backport` Draft PRs with HITL Review Issues. Original §4.4 Merge Queue is decoupled from closed `MJ#7480` into a separate Phase 2 MJ CI RFC.)*

---

## 6. Reviewer Positions Ledger

Updated 2026-12-29. `@cadam11` and `@bg-BC` have not recorded positions yet; `@rkihm-BC`'s 2026-12-13 positions are preserved below with status notes.

| # | Decision | `@rkihm-BC` (2026-12-13) | 2026-12-29 Plan Alignment Status |
|---:|---|---|---|
| 1 | Org-level `bizapps-protect-next` ruleset + update `OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md §6` | **Org-level ruleset** (GitHub Enterprise confirmed) | **Adopted in WS1** (reordered *before* App installation) |
| 2 | Single Builder App (`rev=0` on BizApps `next`) vs. Two Isolated Apps (`rev=1`) | **Two Apps**, strictly conditional on separate service/key custody | **Path 1A (`rev=0` + Single Builder App)** proposed as simpler, zero-`APPROVE`-key primary path; **Path 1B** preserves `@rkihm-BC`'s exact isolation/key-custody/prompt-injection conditions if `rev=1` is retained |
| 3 | `lts/*` backports: human label triage vs. auto-label | **Human label triage** | **Adopted** + aligned with `SWF#263` (`lts-backport` Draft PRs + HITL Review Issue) |
| 4 | `MJ` Core policy: Option A, B, or C | **Option C** (conditional on zero-bypass Factory identity) | **Adopted** — Option C locked with zero-bypass Builder App + `--admin` deletion + MJ Core CI tie-ins (WS3) |
| 5 | Exact required check names listed per repo type; `Software Factory / Merge Gate` not a hard required check | **Agree** (list exact names before WS3) | **Adopted** in §3.1 and §3.2 (fixed check names, added `check:changeset` & `.pg.sql` counterpart gate, flagged BizApps PG check for `@bg-BC`) |
| 6 | Validator replay precondition on `MJ` history (added 2026-12-13) | **Required before WS2/WS4 touches `MJ` or `HUMAN_REVIEW_PATHS`** | **Adopted** in §3 Layer 2A & WS3 (all 6 causes + Rule 5 completeness + 0-FP replay + `Warn` soak) |
