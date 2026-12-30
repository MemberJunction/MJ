# Software Factory: Bounded Auto-Ship Into `next` — Architecture & Governance Plan

> **Status: PROPOSAL — Updated for Final Sign-Off (Rebased/Merged with `origin/next` 2026-12-29)**
> **Original Date:** 2026-11-26
> **Revision History:**
> - **2026-12-13 (`@rkihm-BC`, `70adaabc02`):** Corrected `MJ` evidence row, updated validator status and PostgreSQL note, added §4.4 (merge queue) and §6 (reviewer positions).
> - **2026-12-29 (`@AN-BC`):** Addressed every blocking and non-blocking review item from `@rkihm-BC`'s Nov 27 and Dec 13 reviews; confirmed the `#6970`/`#6972` bypass record; introduced the **`rev=0` + Single Zero-Seat Builder App** simplification on BizApps `next` alongside the isolated Two-App alternative; locked **Option C** (human-merged `MJ` Core) with explicit **MJ Core support tie-ins**; aligned with live `MemberJunction/software-factory`, Release Fortress (`MJ#8217`, `SWF#251–#253`), `mj-release.json` (`MJ#8262`, `SWF#263`), and the weekly auto-ship cadence.
> - **2026-12-30 (`@AN-BC`):** Addressed the four blocking items in `@rkihm-BC`'s review at `e25c4048ba`: (1) added `main` audit, WS1 pre-install protection across all 27 repos including `MJ`, and explicit release-time review scope; (2) moved human-review path enforcement to GitHub Rulesets (path-based required team reviewers covering `.github/**`, `ci/**`, `scripts/**`, root `package.json`, lockfile, `release-lines.json`, auth/security, and migrations), pinned all required checks to GitHub Actions (`integration_id: 15368`), explicitly excluded `workflows` permission from the Builder App, and added org-required workflow evaluation; (3) corrected the push-to-`next` secrets statement, inventoried push-to-`next` workflows per repo type (including BizApps `version.yml` running with `blue-cypress-ci-bot`), and added an owned WS1/WS2 isolation deliverable before auto-ship; (4) closed the `pull_requests: write` approval gap by requiring named-human-team approval (`*`) on `MJ` `next-protect` before installing Builder on `MJ`, prohibiting `break-glass` for routine Factory PRs, correcting the `MJ` review/Turbo-key wording, and adding a cross-account App-approval test to WS5.
> **Requested Reviewers:** Craig Adam (`@cadam11`), Robert Kihm (`@rkihm-BC`), Boston Gunderson (`@bg-BC`)
> **Scope:** `MemberJunction/MJ`, `MemberJunction/open-app-template`, and all 25 active `MemberJunction/bizapps-*` / `software-factory` repositories (27 repositories total)
> **Related Docs:** [LTS Release Process](./lts-process.md) · [Open App CI/CD & Rulesets Guide](../guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md) · [Publish-Then-No-Breaking-Changes Policy](../packages/OpenApp/PUBLISH_NO_BREAK_POLICY.md) · [Migration Rules](../migrations/CLAUDE.md) · [OpenApp Release Lines (`software-factory`)](https://github.com/MemberJunction/software-factory/blob/next/guides/RELEASE_LINES.md)

---

## 1. Executive Summary, Scope Bounds & Problem Statement

MemberJunction's **Software Factory** (`MemberJunction/software-factory`) executes bounded end-to-end delivery autonomously — both for human-frozen `FactoryPlan` epics and for our **weekly maintenance / downstream issue auto-ship cadence**: isolated worktree implementation, live ephemeral Dual-DB scratch rehearsal (SQL Server 2022 + PostgreSQL 16 via [`PgParityAndDualDbGateService`](https://github.com/MemberJunction/software-factory/blob/next/packages/Server/src/services/PgParityAndDualDbGateService.ts)), cross-vendor adversarial code review (Builder ↔ Opus 5.6 Reviewer with 2-round anti-slop cap and `0`-blocker exit), CI log-driven remediation, and PR validation.

### Bounding What "Auto-Ship Into `next`" Covers

Auto-ship is **never** unbounded. A PR is eligible to auto-merge into `next` **only** when **all** of the following hold:
1. **Approved Work Origin:** Originated from a human-frozen `FactoryPlan` or a triaged, no-decision weekly maintenance issue (issues labeled `needs-decision`, `hitl`, `blocker`, or with ambiguous product/schema choices are parked for human triage).
2. **Outside Protected Control-Plane Paths (GitHub-Enforced, Not Factory-Config-Only):** Does not touch protected control-plane or gate-execution paths — `.github/**` (including workflows and `.github/scripts/**`), `ci/**`, `scripts/**`, root `package.json` and lockfile (`pnpm-lock.yaml`), `release-lines.json`, `**/auth/**`, `**/security/**`, BizApps `teardown/**` / `teardown-pg/**`, and (until the Pillar 2 validator replay & `Warn` soak complete) `**/migrations*/**`. Under Path 1A, these paths are enforced **by GitHub Rulesets itself** via path-based required human team reviewers (with `HUMAN_REVIEW_PATHS` in Factory config acting as a defense-in-depth mirror, never the sole enforcer).
3. **100% Green Deterministic & Cross-Vendor Gates:** Every GitHub-required status check on the exact `HEAD` SHA is green, local/rehearsal verification passes, and independent cross-vendor adversarial review returns `0` blockers.
4. **Repository Opt-In & Rate/Size Guardrails:** The target repository is not in `ProtectedHumanMergeRepos` (which keeps `MemberJunction/MJ` human-merged under **Option C**), the PR is within policy diff/file-count bounds, and the repo's rolling revert circuit breaker is closed (`ShadowModeEnabled = false`).

### Why Autonomous Shipping Stalls Today (Two Structural Gaps)

1. **Severe `next` Ruleset Drift Across Our 27 Active Repositories (Verified Live 2026-12-29):**
   - **Zero org-level rulesets exist today.** All active protections are fragmented repository-level rulesets.
   - **11 non-core repos** (`open-app-template` + 10 `bizapps-*`) enforce `required_approving_review_count: 1` on `next`, yet only require 4 migration/script checks and **do not require `build` or unit tests on `next`**, while allowing `squash` and `rebase`.
   - **2 repos** (`bizapps-ats`, `bizapps-forms`) enforce required CI checks on `next` with `0` approvals (`bizapps-forms` enforces 8 automated gates), with no `pull_request` rule.
   - **10 repos** (including `software-factory` itself) enforce only `deletion` + `non_fast_forward` on `next` — **0 required reviews, 0 required status checks, and no pull-request requirement**.
   - **3 repos** (`bizapps-community`, `bizapps-referrals`, `bizapps-tasks-github`) have **no `next` ruleset at all**.
   - By contrast, on **BizApps Open App repos**, `protect-lts` (`rev=1` + `CODEOWNERS` + `lines:*` + `build`) already serves as a human-reviewed gate on LTS lines, while `next` is Edge and never publishes directly to npm. However, [`guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md`](../guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md) §6 currently sets **`protect-main` to `0` approvals** (with no code-owner review, and `blue-cypress-ci-bot` bypassing `protect-main` during "Cut the Release"), and `main` was not yet covered by an org-wide ruleset. **Hardening `main` across all 27 repos (including `MJ`) with PR + `rr:*`/`build` + named human team approval is therefore a mandatory WS1 prerequisite before the Builder App is installed anywhere.** *(On `MemberJunction/MJ`, `lts-lines` has 0 required checks + `RepositoryRole:5` bypass, and production npm publishing runs on `push` to `main` via `publish.yml`.)*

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

**Takeaway:** Standardizing `next` across the 26 non-core repos is not a relaxation of governance — it **dramatically raises the safety floor across 24 of 26 non-core repos** (adding PR-only history, `--merge`-only enforcement, mandatory `build`, GitHub-enforced path-based human review on control-plane/gate paths, and deterministic migration/CodeGen checks to the 13 unguarded Tier 3/4 repos and adding `build` to the 11 Tier 1B repos) while removing the artificial `rev=1` self-approval stall across the 11 Tier 1B repos.

### `main` Branch Pre-Install Audit & Protection Scope (All 27 Repos, Including `MJ`)

The table above audited `next` and `lts/*` only. Because `push` to `main` triggers `publish.yml` (npm OIDC publishing) across both BizApps Open App repos and `MemberJunction/MJ` Core — and WS2 grants `mj-software-factory-builder[bot]` `contents: write` and `pull_requests: write` — **auditing and hardening `main` on all 27 repos (including `MJ`) is a mandatory WS1 gate that MUST complete before `mj-software-factory-builder[bot]` is installed on any repository**:

- **Current Gap in the Standard:** [`guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md`](../guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md) §6 sets `protect-main` to `0` required approvals with `require_code_owner_review: false`, and `blue-cypress-ci-bot` holds `pull_request`-mode bypass on `protect-main` for `release.yml` ("Cut the Release"). Likewise, zero bypass on `MJ` `next-protect` says nothing about `MJ`'s `main` branch.
- **Mandatory WS1 `main` Baseline (All 27 Repos Including `MJ`):**
  1. Complete a live `main` ruleset/branch-protection audit across all 27 repos (including `MJ` `main`) and close every gap before WS2 installs the Builder App anywhere.
  2. Enforce on `main`: no deletion, no force-push, pull request required, **zero bypass for `mj-software-factory-builder[bot]`**, required status checks pinned to GitHub Actions (`integration_id: 15368`) — `rr:*` + `build` on BizApps repos and `MJ`'s release validation checks on `MJ` — and **required approval from a named human release team** that `mj-software-factory-builder[bot]` cannot satisfy.
  3. Update [`guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md`](../guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md) §6 in the same workstream so `protect-main` reflects named human release-team approval (and if `blue-cypress-ci-bot` retains `pull_request`-mode bypass on `protect-main` to run `release.yml`, guard `release.yml` with a protected GitHub Environment / verified named-human-team approval on the `Version Packages` PR before merging).
- **Explicit Release-Time Human Review Scope (Transparency Under Path 1A):** With `rev=0` on BizApps `next`, normal non-control-plane code PRs merge into `next` on green automated CI + cross-vendor Factory review without a human GitHub approval on `next`. **Therefore, if a human at release time only inspects the `Version Packages` version bump (or clicks "Cut the Release"), a code change can reach npm without a human having read its code diff.** The plan makes this trade-off explicit: the named human release team's required approval on `main` (prior to cutting a release) is the decision point to review the aggregated release changelog and `main...next` diff before promoting to npm; changes touching control-plane/gate/auth/security/migration paths (and all `lts/*` PRs) still require human review before merging into `next` or `lts/*`.

---

## 3. The 4-Pillar Architecture for Safe Auto-Ship Into `next`

### Pillar 1 — Zero-Seat GitHub App Identity (Recommended: `rev=0` + Single Builder App on BizApps `next`)

Following `@rkihm-BC`'s review of separation of duties — and echoing [`check-app-token-no-merge.mjs`](../.github/scripts/check-app-token-no-merge.mjs) ("an identity that can open and merge into `next` is a direct write with extra steps") — we explicitly confront the core security trade-off: **if a single Factory runtime mints both a Builder token and a Reviewer `APPROVE` token, two Apps are still one actor; and holding a GitHub `APPROVE` private key inside an LLM-driven process that ingests untrusted issue/PR text widens the prompt-injection blast radius.**

Meanwhile, [`guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md`](../guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md) §6 **already prescribes `protect-next` with `required_approving_review_count: 0` + required CI checks on BizApps `next`** (because BizApps `next` is Edge and never publishes directly to npm). However, Guide §6 also sets **`protect-main` to `0` approvals** (with `blue-cypress-ci-bot` bypassing `protect-main` on "Cut the Release"), so Path 1A **must pair `rev=0` on BizApps `next` with WS1 hardening of `main` across all 27 repos (PR + `rr:*`/`build` + named human release-team approval) and GitHub-enforced path-based required reviewers on `next`** before the Builder App is installed anywhere.

We therefore present **Path 1A (Recommended Simplification)** alongside **Path 1B (Isolated Two-App Alternative)** for final team alignment:

| Dimension | **Path 1A (Recommended): Org `rev=0` + Path-Based Human Reviewers + Single Zero-Seat Builder App on BizApps `next`** | **Path 1B (Alternative — Only if BizApps `next` Must Keep `rev=1`): Two Physically Isolated GitHub Apps** |
|---|---|---|
| **BizApps `next` Approval Rule** | `required_approving_review_count: 0` for general paths with mandatory `pull_request` rule, `--merge`-only, strict required CI checks pinned to GitHub Actions (`integration_id: 15368`), **plus GitHub Ruleset path-based required approval from a named human team** on `.github/**`, `ci/**`, `scripts/**`, root `package.json`, lockfile, `release-lines.json`, auth/security, teardown, and migrations | `required_approving_review_count: 1`, `dismiss_stale_reviews_on_push: true`, `require_last_push_approval: true`, plus GitHub-enforced path-based human team reviewers on protected paths |
| **New GitHub Apps Needed** | **One** zero-seat App: `mj-software-factory-builder[bot]` (`contents: write`, `pull_requests: write`, `issues: write`, `checks: write`, `actions: read`; **explicitly NO `workflows` permission (`workflows: none`)** so GitHub rejects pushes to `.github/workflows/**`; **NEVER** a bypass actor on any branch) | **Two** zero-seat Apps: `mj-software-factory-builder[bot]` (no `workflows` permission; **NEVER** bypass) + `mj-software-factory-reviewer[bot]` (`contents: read`, `pull_requests: write`, `checks: write`; no `workflows` permission; **NEVER** bypass — note GitHub has no reviews-only subset of `pull_requests: write`) |
| **Key Custody, Approval Scope & Prompt-Injection Boundary** | **No separate Reviewer App exists, but `pull_requests: write` DOES permit submitting PR reviews on GitHub** (GitHub has no reviews-only or write-without-review split): while the Builder App cannot approve its *own* PR, it could technically approve a PR opened by *another* account and merge it with `contents: write` wherever an App approval satisfies `rev=1`. Therefore, **human-review boundaries MUST be enforced by GitHub Rulesets requiring approval from a named human team** (which the Builder App cannot satisfy), never by Factory promises alone. Builder runs inside a secret-free coding worktree (`AutonomousBuilderHarness`); git push & PR merge tokens remain exclusively in host `FactoryGitHubIntegration` guarded by `check-github-write-chokepoint.mjs`; internal builder vs. reviewer isolation uses [`IsolatedRoleWorker`](https://github.com/MemberJunction/software-factory/pull/239) + `FactoryAttestationService` + `Software Factory / Merge Gate` check-run. | **Mandatory preconditions (`@rkihm-BC`):** Reviewer MUST run as a physically separate service/account with independent secret-store key custody (Builder host cannot read Reviewer's PEM key); 90-day key rotation + immutable audit log; Reviewer service MUST independently verify deterministic CI/rehearsal receipts via GitHub API on the exact `HEAD` SHA before issuing `APPROVE` so prompt injection in LLM context alone cannot forge an approval; human-only branches/paths still require named human team approval so neither App can satisfy them. |
| **`MJ` Core (`next` & `main`) Posture** | **Option C (GitHub-Enforced):** `MJ` `next-protect` MUST require approval from a **named human team** (path-based rule matching `*`) and `MJ` `main` MUST be protected in WS1 — **OR keep `mj-software-factory-builder[bot]` uninstalled from `MemberJunction/MJ` until both rules exist** (so the Builder App cannot approve another account's PR or merge to `MJ` without named human team review). | Same (**Option C**): `MJ` stays human-reviewed/merged via named-human-team approval on `next-protect`; neither Builder nor Reviewer App is installed on `MJ` until `next-protect` and `main` enforce named human team approval. |
| **Retires `AN-ROBOT` / PATs / `--admin`?** | **Yes — 100%.** Eliminates `AN-ROBOT` PAT usage and deletes `AdminMergeGitHubPullRequestViaChokepoint --admin`. | **Yes — 100%**, after standing up and operating the separate Reviewer service + key custody. |
| **Trade-off** | Human-authored non-control-plane PRs on BizApps `next` do not require a GitHub review click on `next`, and under Path 1A a change can reach npm without human diff review unless the named release team reviews the `main...next` diff/changelog before approving `main` (while `protect-lts`, WS1-hardened `main`, and GitHub-enforced control-plane paths on `next` all require named human team approval). | Preserves human peer review on human-authored BizApps `next` PRs, at the cost of operating a second isolated service and managing an automated `APPROVE` key. |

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
- **Approval Gate & GitHub-Enforced Path Protection:**
  - **Recommended (Path 1A):** `required_approving_review_count: 0` for general paths (matching [`guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md`](../guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md) §6), paired with **GitHub Rulesets path-based required reviewers** requiring approval from a **named human team** whenever a PR touches `.github/**` (workflows and `.github/scripts/**`), `ci/**`, `scripts/**`, root `package.json`, lockfile (`pnpm-lock.yaml`), `release-lines.json`, `**/auth/**`, `**/security/**`, `teardown/**` / `teardown-pg/**`, and (until the Pillar 2 replay + `Warn` soak complete) `**/migrations*/**`. This guarantees at GitHub's layer — not merely via Factory config — that a PR cannot edit its own CI/build/test gates or bypass human review on sensitive paths.
  - **Alternative (Path 1B):** `required_approving_review_count: 1`, `dismiss_stale_reviews_on_push: true`, `require_last_push_approval: true`, plus the same path-based named-human-team reviewers — **only** if reviewers decide to stand up the physically isolated `mj-software-factory-reviewer[bot]` service.
- **Gate Integrity & Check-Source Pinning:**
  - **Pin every required status check to the GitHub Actions App (`integration_id: 15368`, matching Guide §6.2):** Because `mj-software-factory-builder[bot]` holds `checks: write` (to publish its advisory `Software Factory / Merge Gate` check-run), leaving `integration_id` unpinned would let the Builder App satisfy a required check itself. Pinning `integration_id: 15368` closes that vector at GitHub's layer.
  - **No `workflows` permission on Builder App (`workflows: none`):** GitHub itself refuses any Builder push modifying `.github/workflows/**`.
  - **Central Organization-Required Workflows (Target Hardening):** In WS1, evaluate moving the shared door/migration/guard workflows to GitHub **organization-required workflows** hosted in one central governance repository — the strongest defense because no PR in a target repo can modify the gate definitions at all.
- **Exact Canonical Required Status Checks (All Pinned to `integration_id: 15368`; Converged Across All 26 Non-Core Repos Before WS1 Activates Them):**
  1. `build` (compile + unit tests — closing the missing-build gap across all 11 Tier 1B and 13 Tier 3/4 repos; normalizing `bizapps-ats`/`bizapps-forms`'s `build-and-test` alias)
  2. `migration naming`, `migration changeset`, `script references`, `Parse migrations (T-SQL syntax check)` *(or one stable wrapper check `migration-gates`)*
  3. `repo: guards` (peer-range + script self-test guards)
  4. `lines: backport or edge-only` (on repos with active `lts/*` lines)
  5. *(Post-replay soak & `@bg-BC` confirmation):* `migration-codegen-alignment` (after clean 0-FP replay) and `.pg.sql` counterpart check (if confirmed for `next` rather than release-time `main`).
  - *Note on `Software Factory / Merge Gate` check-run:* Published by Factory on Factory PRs for auditability, **not** listed as a GitHub Ruleset required check so human-authored PRs are never blocked.
- **Bypass Cleanup:** Keep `blue-cypress-ci-bot` (`pull_request` bypass) and `break-glass` (`always` bypass — **never** used for routine Factory PR merges); remove legacy `RepositoryRole:5` bypass from `bizapps-marketing` and retire `break-glass-bizapps-common` template drift.
- **BizApps `protect-main` Hardened in WS1 (Before Builder Installation) & `protect-lts` Unchanged:** `protect-lts` remains unchanged; `main` across all 26 non-core repos (plus Guide §6) is audited and hardened in WS1 to require PR + `rr:*` & `build` (pinned to `integration_id: 15368`) + **named human release-team approval** with zero Builder bypass before WS2 installs the Builder App anywhere.

#### 3.2 `MemberJunction/MJ` Core (`next`) — Option C Locked + Concrete MJ Core Support Tie-Ins

We adopt **Option C** as the primary rollout plan for `MemberJunction/MJ`:

- **Phase 1 (Immediate — Option C):** All 26 non-core repos standardize onto `bizapps-protect-next` (plus hardened `main` rulesets) and enable bounded auto-ship into `next`. `MemberJunction/MJ` stays in `ProtectedHumanMergeRepos` (**human-merged — and, once WS1 adds named-human-team review on `next-protect`, genuinely human-reviewed**) for a 2–4 week telemetry soak measuring post-merge revert rate, CI flake rate, and validator precision. *(Correction per `@rkihm-BC`: today `MJ` is human-merged, mostly via bypass without formal PR approvals — e.g., 91 of 96 `AN-ROBOT` PRs merged into `MJ` `next` since Dec 1 had no approving review — not yet "100% human-reviewed".)*
- **Hard Conditions on Option C (`@rkihm-BC`):**
  1. **Named-Human-Team Review on `MJ` `next-protect` (or Keep Builder Off `MJ`):** Because `pull_requests: write` permits an App to submit approving reviews on PRs opened by another account, `rev=1` alone does not enforce Option C at GitHub's layer. WS1 MUST add a **required approval from a named human team** (path-based rule matching `*`) to `MJ` `next-protect` and harden `MJ` `main` — **and until both are active, `mj-software-factory-builder[bot]` MUST NOT be installed on `MemberJunction/MJ`** (keep its installation scoped to the 26 non-core repos).
  2. **Zero Bypass & No Routine `break-glass` Merges on Factory PRs:** Once installed on `MJ`, Builder has zero bypass on `next-protect` and `main`, `AN-BC` bypass and `AdminMergeGitHubPullRequestViaChokepoint --admin` are retired, and **`break-glass` MUST NOT be used to merge routine Factory PRs** (break-glass is strictly for emergency incident hotfixes; routine Factory PRs on `MJ` require a real named-human-team approval and normal merge).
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
- **`HUMAN_REVIEW_PATHS` (`Union` — Defense-in-Depth Mirror of GitHub Rulesets):** Mirrors the GitHub org-ruleset path-based required human team reviewers — covering `.github/**`, `ci/**`, `scripts/**`, root `package.json`, lockfile (`pnpm-lock.yaml`), `release-lines.json`, `**/auth/**`, `**/security/**`, BizApps `teardown/**` / `teardown-pg/**`, and `**/migrations*/**` (migrations remain gated until Layer 2A's 0-FP replay and `Warn` soak complete). GitHub Rulesets enforce the boundary; `HUMAN_REVIEW_PATHS` ensures Factory stops early instead of attempting blocked merges.
- **`ProtectedHumanMergeRepos`:** Keeps `MemberJunction/MJ` stopped at human-merge under Option C.
- **`ShadowModeEnabled` (defaults `true`):** Prevents un-opted-in repos from auto-merging.
- **`RevertCircuitBreakerPolicy` & `RollingCircuitBreakerService`:** Auto-demotes a repo to `ShadowModeEnabled = true` on `maxRevertsInWindow: 2` within `24h`, opening a GitHub escalation issue and alerting `@AN-BC` + the repo maintainer on Slack (explicit on-point escalation owner).
- **Mandatory WS4 Alignment Fixes in `software-factory`:**
  1. Change `DeliveryPolicyResolver.ts` default `mergeStrategy` from `'squash'` to `'merge'` (matching repo-wide no-squash rules).
  2. Delete `AdminMergeGitHubPullRequestViaChokepoint` (`--admin`) once WS1/WS2 land.
  3. Enforce `check:changeset` before push on every repo with `.changeset/`.

#### 4.2 Post-Merge CI Secrets & Release-Credential Trust Boundary (Push-to-`next` Inventory & Pre-Auto-Ship Hardening)

Code merged into `next` immediately executes inside push-triggered GitHub Actions workflows. Rather than assuming no release or signing credentials run on `next`, we explicitly inventory what runs on `push` to `next` in each repository type and require credential isolation **before the first repo enables auto-ship**:

| Repository Type | Workflows Triggered on `push` to `next` | Secrets / Credentials Exposed on `push` to `next` | Risk Under Unreviewed `next` Merges |
|---|---|---|---|
| **BizApps Open App Repos** ([Guide §2](../guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md)) | `version.yml` (every push to `next`), `build.yml`, `schema-consistency.yml`, `clean-room-gate.yml` *(note: `publish.yml` / npm OIDC triggers only on `push` to `main`)* | **`version.yml` mints the `blue-cypress-ci-bot` GitHub App token (`secrets.APP_PRIVATE_KEY` + `vars.APP_CLIENT_ID`)** — a **release credential** whose App holds `pull_request`-mode bypass on `next` and `main` — while executing `pnpm run version:prepare` (`changeset version && node ci/sync-mj-app-version.mjs && pnpm install --lockfile-only`) in the freshly merged repo tree. | **High if left unhardened:** Even without an npm token on `next`, unreviewed code merged under Path 1A runs in the same job as a release-bypass App credential. |
| **`MemberJunction/MJ` Core** | `build.yml`, `test.yml`, `integration.yml`, `pg-migrations.yml`, `browser-extension-ci.yml`, `claude-pack.yml`, `eds-integration.yml` (path-filtered; `ci-standards.yml` is `pull_request`-only; `publish.yml` runs only on `push` to `main` or manual dispatch) | **`TURBO_TOKEN` + `TURBO_REMOTE_CACHE_SIGNATURE_KEY`** on `push` to `next` (plus `INTEGRATION_LIVE_MODEL_KEYS` in weekly/drift jobs of `integration.yml`; Databricks/Fabric jobs in `eds-integration.yml` are `workflow_dispatch`-only). | **Medium-High if review is bypassed:** Today `MJ` is human-merged mostly via bypass without formal PR review (e.g., 91/96 `AN-ROBOT` PRs since Dec 1 had no approving review), so the remote-cache / signing-key trust assumption only holds once named-human-team review is enforced on `next-protect` and routine `break-glass` merges stop. |

**Mandatory Pre-Auto-Ship Hardening Deliverables (Owned in WS1/WS2 — Must Land Before First Auto-Ship Repo):**
1. **Isolate BizApps `version.yml` Release Credential (`@bg-BC` + `@rkihm-BC`, WS1):** Before enabling auto-ship on the first BizApps repo, decouple `blue-cypress-ci-bot`'s `APP_PRIVATE_KEY` from executing arbitrary merged repo code on `push` to `next` by either: (a) moving `version.yml` to manual `workflow_dispatch` or a protected GitHub Environment requiring human approval, **or** (b) running `version:prepare` strictly from pinned, trusted central scripts with `--ignore-scripts` on `pnpm install --lockfile-only` (and never executing unreviewed repo scripts in the same job that holds `APP_PRIVATE_KEY`), backed by WS1's GitHub-enforced path-based human review on `.github/**`, `ci/**`, `scripts/**`, root `package.json`, and lockfiles. **Exit test:** Verified in workflow YAML + WS5 canary run that no unreviewed auto-merged PR can execute arbitrary PR-modified code with `APP_PRIVATE_KEY` present.
2. **Enforce `MJ` Core Review Boundary & Scope Turbo Remote-Cache Keys (`@cadam11` + `@rkihm-BC`, WS1/WS2):** On `MJ` Core under Option C, enforcing named-human-team approval (`*`) on `MJ` `next-protect` and prohibiting `break-glass` merges for routine Factory PRs (Section 3.2) is what actually satisfies the `TURBO_TOKEN` / `TURBO_REMOTE_CACHE_SIGNATURE_KEY` review boundary. On any BizApps repo (or any future Phase 2 `MJ` auto-ship path) that uses Turbo remote cache, either scope push-to-`next` builds to read-only cache (no cache-write token or signing key on `next`) or move cache-write/signing keys exclusively to protected release workflows. **Exit test:** Audited in workflow YAML before enabling auto-ship on any cache-enabled repo.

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

> **Rollout Safety Ordering (`@rkihm-BC`):** **WS1 (Org-Level `next` Ruleset, All-27-Repo `main` Hardening, `MJ` `next-protect` Named-Team Rule, and `version.yml` Release-Credential Isolation) MUST land BEFORE WS2 installs `mj-software-factory-builder[bot]` anywhere**, so the Builder App can never hold `contents: write` or `pull_requests: write` on any repo whose `next` or `main` branch lacks GitHub-enforced protections.

| Workstream | Concrete Deliverables | Target Repos | Est. Effort | Suggested Owner(s) |
|---|---|---|---|---|
| **WS1 — Org-Level `next` Ruleset, All-27-Repo `main` Protection, Path Review & Push-to-`next` Secret Hardening *(FIRST)*** | 1. **Audit & harden `main` on all 27 repos (including `MJ`):** enforce PR-only, no deletion/force-push, zero Builder bypass, required checks pinned to GitHub Actions (`integration_id: 15368`: `rr:*` + `build` on BizApps; release checks on `MJ`), and **required approval from a named human release team** that Builder cannot satisfy.<br/>2. Standardize BizApps `build` / migration job names across Tier 2/3/4 repos so required checks exist before enforcement.<br/>3. Create org-level `bizapps-protect-next` ruleset (`MJ` excluded): PR-only, `--merge`-only, `rev=0` (Path 1A) or `rev=1` (Path 1B), every required check pinned to `integration_id: 15368`, and **GitHub path-based required approval from a named human team** covering `.github/**`, `ci/**`, `scripts/**`, root `package.json`, lockfile (`pnpm-lock.yaml`), `release-lines.json`, `**/auth/**`, `**/security/**`, `teardown/**` / `teardown-pg/**`, and `**/migrations*/**` (until WS3 soak passes); evaluate moving core gates to central **organization-required workflows**.<br/>4. **Harden `MJ` `next-protect`:** add required approval from a **named human team** (`*` pattern) so Option C is enforced by GitHub itself (and prohibit `break-glass` for routine Factory PRs).<br/>5. **Isolate BizApps `version.yml` `blue-cypress-ci-bot` credential on `push` to `next`** (trusted central scripts + `--ignore-scripts`, or manual dispatch / protected Environment) and audit/scope Turbo cache-write/signing secrets before enabling auto-ship on the first repo (exit test verified in workflow YAML + WS5 canary).<br/>6. Remove legacy `RepositoryRole:5` bypass on `bizapps-marketing`, retire fragmented per-repo `next` rulesets, and update [`guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md`](../guides/OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md) §6 (`protect-next` + hardened `protect-main`) in lockstep. | GitHub Org (`MemberJunction`), all 27 repos (`MJ` + 26 non-core) | 2 days | `@cadam11` + `@rkihm-BC` + `@bg-BC` |
| **WS2 — Zero-Seat GitHub App Registration *(AFTER WS1)*** | 1. Register `mj-software-factory-builder` GitHub App (zero seats, zero bypass on any branch, **explicitly NO `workflows` permission (`workflows: none`)** so GitHub rejects pushes to `.github/workflows/**`) — plus `mj-software-factory-reviewer` with separate service/key custody **only** if team chooses Path 1B (`rev=1`).<br/>2. Install on the 26 non-core repos only after WS1 protects both `next` and `main` on all 27 repos. **Keep `mj-software-factory-builder[bot]` OFF `MemberJunction/MJ` until `MJ` `next-protect` enforces named-human-team approval (`*`) and `MJ` `main` is protected.**<br/>3. Store App credentials in Factory vault, document 90-day rotation/audit, and add a read-only diagnostic workflow mirroring [`verify-release-app-token.yml`](../.github/workflows/verify-release-app-token.yml). | GitHub Org (`MemberJunction`), `software-factory` | 0.5 day | `@cadam11` + `@rkihm-BC` |
| **WS3 — MJ Core CI Tie-Ins & Validator Replay Hardening** | 1. Add always-reporting `.pg.sql` counterpart-existence check inside `Check migrations` ([`.github/workflows/changes.yml`](../.github/workflows/changes.yml)) and update `pg-migrations.yml` header.<br/>2. Add `check:changeset` PR CI gate on `MJ`.<br/>3. Fix all 6 false-positive causes + expand Rule 5 in `check-migration-codegen-alignment.mjs` (`software-factory` + `open-app-template`), codify the canonical CodeGen banner in [`migrations/CLAUDE.md`](../migrations/CLAUDE.md) + `CodeGenLib`, and achieve **0-FP replay** across recent `MJ` & BizApps migration history (`Warn` soak before any `Enforce` or `HUMAN_REVIEW_PATHS` change). | `MJ`, `software-factory`, `open-app-template`, 24 `bizapps-*` | 1.5 days | Software Factory + `@rkihm-BC` + `@bg-BC` |
| **WS4 — Factory App Wiring & `--admin` Retirement** | 1. Wire `mj-software-factory-builder[bot]` in `FactoryGitHubIntegration.ts` (replacing `AN-ROBOT` / PATs) using `--merge --match-head-commit`.<br/>2. Default `DeliveryPolicyResolver.ts` `mergeStrategy` to `'merge'`, enforce `check:changeset` pre-push, and **delete `AdminMergeGitHubPullRequestViaChokepoint --admin`**.<br/>3. Keep `MemberJunction/MJ` in `ProtectedHumanMergeRepos` (Option C) and keep `**/migrations/**` in `HUMAN_REVIEW_PATHS` until WS3 replay + `Warn` soak passes. | `software-factory` | 1 day | Software Factory |
| **WS5 — Canary Wave, Cross-Account Approval Test & Kill-Switch Drill** | 1. Run a 3-repo canary (1 code-only BizApp, 1 additive BizApp migration with human label triage + `SWF#263` `lts-backport` Draft PR, 1 `MJ` PR once WS1's named-team rule is active verifying human-merge stop + `require_extra_approval_for_unattributed_changes` behavior with Builder App commits).<br/>2. **Empirically test cross-account App approval & gate integrity:** test whether `mj-software-factory-builder[bot]` approving a PR opened by *another* account counts toward `rev=1`, verify that GitHub's named-human-team rules block the App from satisfying human review (on `MJ`, on `main`, and on protected BizApps paths), verify `workflows: none` blocks `.github/workflows/**` pushes, verify `integration_id: 15368` prevents Builder from spoofing required checks, and confirm `version.yml` credential isolation.<br/>3. Execute live Tier 1/2/3 kill-switch drill (suspending App(s) in GitHub Org Settings) and verify `git revert -m 1` + `RevertCircuitBreakerPolicy` escalation. | Canary repos (`bizapps-fpna`, `bizapps-sales`, `MJ`) | 0.5 day | All (`@cadam11`, `@rkihm-BC`, `@bg-BC`, Factory) |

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
