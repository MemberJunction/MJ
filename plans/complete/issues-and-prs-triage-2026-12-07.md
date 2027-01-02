# MemberJunction Open Issues & PRs — Verified Deep Audit & Triage Plan

**Snapshot date:** 2026-12-07 (`MemberJunction/MJ`, default branch `next`)  
**Initial audit totals:** **456 / 456 open issues** · **154 / 154 open PRs** *(zero gaps, zero double-counting)*  
**Audit scope:** Read-only verification against `origin/next` git history, source tree, migration files, workflow configs, and all issue/PR bodies and comments.

> [!NOTE]
> ### Cleanup Status Update (Executed 2026-12-07)
> **49 PRs** and **95 issues** have now been closed (referencing `#7332`), reducing the repo from **154 → 105 open PRs (-32%)** and **456 → 361 open issues (-21%)**:
> - **Tier 1A PRs closed (`12`):** `#6915, #6678, #6752, #3033, #4953, #4645, #5001, #5629, #6818, #4744, #6673, #6515`
> - **Tier 1A + 1B issues closed (`61`):** `46` verified fixed on `next` + `15` exact duplicates / historical LTS noise
> - **Inactive `mj-maintainer` queue closed (`11` PRs + `23` issues):** PRs `#3369, #3974, #4171, #4646, #4659, #4736, #5504, #5614, #5628, #5631, #5671` and authored issues `#3505–#5673`
> - **Ancient 2024–2025 Tier 4 issues closed (`11`):** `#125, #164, #503, #507, #508, #518, #526, #632, #667, #1509, #1591`
> - **Stale `lts/5` & `lts/6.1` backport PRs closed (`15`):** `lts/5` (`#5762, #5763, #5764, #6437`) + `lts/6.1` (`#5757, #5759, #5760, #5775, #5779, #5996, #6175, #6177, #6233, #6360, #6431`)
> - **Stale >45d plan/doc & inactive draft/conflicting PRs closed (`11`):** `#2960, #3296, #3370, #3938, #4113, #4453, #4633, #5257, #5889, #5903, #5916`
>
> ### Immediate Next Focus (Before Friday)
> - **`mj-maintainer` (`14` open PRs ≥14d old):** Land the `6` already-approved older PRs (`#6107, #6297, #6323, #6324, #6680, #6751` — `#6297` & `#6324` alone auto-close ~35 remaining open issues!), finish/merge `#6298` & `#6327`, and land or close `#6167, #6418, #6445, #6447, #6449, #6636`.
> - **`mj-maintainer` (`14` open PRs ≥14d old):** Drive the `9` security PRs (`#6780`–`#6788`, coordinating `#5622` with `#6327` and adding `Closes #` / manual close on `#5992`), finish `#6565`, and ship or close the `4` older drafts (`#5247` [60d], `#6367` [33d], `#6630` [24d], `#6634` [24d]). *(Also `4` recent `APPROVED` PRs ready to merge: `#7059, #7157, #7161, #7209`.)*
> - **Rest of the team:** Review and merge/close remaining `APPROVED` PRs (`#5951, #6810, #7086, #7129, #7147, #7152, #7198, #7259` [carries `#7258`]) and do an owner ship-or-close sweep on remaining Tier 3 / Tier 4 PRs (`#4379, #4458, #4504, #4612, #4685, #4805, #5189, #5721, #5908, #5995, #6066, #6071, #6349, #6464, #6643`, etc.).

> [!IMPORTANT]
> The full baseline reconciliation below reflects the pre-cleanup 2026-12-07 snapshot (**456 issues / 154 PRs**) so every closed item remains traceable to its original Tier and commit/PR evidence.

---

## 1. Executive Summary & Reconciliation Waterfall

### A. Snapshot Age & Queue Shape (Verified 2026-12-07)

| Snapshot Metric | Verified Count | % of Total | Key Observation |
|---|---:|---:|---|
| **PRs > 60 days old** (`createdAt` < 2026-10-08T23:59Z) | **27** | 18% | Two boundary PRs (`#5247`, `#5257`) sit right at 60–61d; mostly stale drafts, old plans, or superseded work (3 superseded drafts, 2 `APPROVED`, 1 `CONFLICTING`). |
| **PRs 31–60 days old** | **48** | 31% | Dominated by `16` LTS backports, `mj-maintainer`'s remaining queue, `9` >45d plans/docs, `3` CodeQL PRs, and `mj-maintainer`'s 4 mega-PRs. |
| **PRs ≤ 30 days old** | **79** | 51% | Active Dec security wave (`#6780`–`#6788`), Canon follow-ups (`#7254`, `#7267`–`#7298`), Sandbox stack (`#7311`–`#7318`), and Dec fixes. |
| **PR Flags (`READY` / `DRAFT` / `CONFLICTING` / `APPROVED`)** | `118` / `36` / `10` / `26` | — | `20` `APPROVED` PRs target `next` (`#7258` is folded into `#7259`); `6` `APPROVED` PRs target `lts/6.1` or `lts/6.2`. |
| **Issues > 1 year old (>365d)** | **15** | 3% | `#1477` is **fixed on `next`**; `#527` is **superseded by Comms V2**; `#406` & `#417` are closed by **approved `PR #6297`**; **11** remain ancient close candidates. |
| **Issues 5–12 months old (151–365d)** | **30** | 7% | Mix of `4` `next`-fixed/superseded (`#2618`, `#2708`, `#2820`, `#3537`), PR-covered items (`#2353`, `#3093`, `#3095`, `#3358`, `#3361`), partials, and core architectural epics. |
| **Issues 31–150 days old** | **324** | 71% | Bulk of the backlog (`370` of `456` open issues — **81%** — have **0 comments**). |
| **Issues ≤ 30 days old** | **87** | 19% | Recent Canon, WS3 Consult/Handoff (`#6710`–`#6721`), AI Cost/Guardrails, and CI backstops. |

### B. Mutually Exclusive PR Reconciliation (`154` Total Open PRs)

| Tier | Action Label | PR Count | % | What Happens When Executed |
|---|---|---:|---:|---|
| **Tier 1A** | **Close Immediately (Landed / Superseded / Completed Plan)** | **12** | 8% | Zero-risk cleanup: `#6915` already merged on `next`; `#3033`, `#4953`, `#6678`, `#6752`, `#4645`, `#5001`, `#5629` superseded; `#4744`, `#6515`, `#6673`, `#6818` shipped/superseded. |
| **Tier 1B** | **Approved & Ready-to-Merge on `next`** | **20** | 13% | Landing `18` approved code PRs + `2` approved plans (`#5951`, `#7209`) **auto-closes `48` open issues** (`#7258` lands automatically inside `#7259`). |
| **Tier 2** | **Active High-Priority `next` Review Queue** | **46** | 30% | `9` `mj-maintainer` security PRs, `4` other security PRs, `2` pending mega-PRs (`#6298`, `#6327`), `5` Canon follow-ups, `5` Sandbox stack drafts, `21` active fixes — covers **`44` more open issues**. |
| **Tier 3** | **Older (>21d) / Draft / Conflicting Code PR Pass** | **35** | 23% | Owner "rebase, ship, or close" sweep: `9` remaining `mj-maintainer` PRs, `3` CodeQL PRs (`#6445`, `#6447`, `#6449`), `23` older/conflicting feature PRs. |
| **Tier 4** | **Remaining Plan & Documentation PRs** | **23** | 15% | Policy decision (merge to `plans/` or close): `9` stale >45d plans/docs + `14` recent plans/docs (incl. `#7254` active Canon tracker). |
| **Tier 5** | **LTS Backport PRs (`lts/5`, `lts/6.1`, `lts/6.2`)** | **18** | 12% | Release-line policy call (`4` `lts/5`, `11` `lts/6.1`, `3` `lts/6.2`; `4` are `CONFLICTING`, `6` are `APPROVED`). |
| **Total** | | **154** | **100%** | After Tier 1A + 1B + Tier 4/5 policy, active code queue shrinks from **`154` → `~81` (`46` active + `35` owner sweep)**! |

### C. Mutually Exclusive Issue Reconciliation (`456` Total Open Issues)

| Tier | Action Label | Issue Count | % | Key Outcome |
|---|---|---:|---:|---|
| **Tier 1A** | **Close Immediately — Verified 100% Fixed on `next`** | **46** | 10% | Backed directly by verified commits/PRs on `origin/next` (includes `9` shipped Canon Factory issues + `9` Auth fixes + PG/Converter + Actions/CI). |
| **Tier 1B** | **Close Immediately — Exact Duplicates & LTS/Historical Noise** | **15** | 3% | `4` exact duplicates/subsumed (`#3359`, `#5829`, `#6061`, `#6372`) + `11` LTS/release/backstop noise & Comms V1 predecessor (`#527`). |
| **Tier 1C** | **Auto-Closed When Tier 1B `APPROVED` `next` PRs Merge** | **48** | 11% | `10` in `#6297`, `30` in `#6324`, `8` across `#5628`, `#6107`, `#6323`, `#7129`, `#7198`, `#7258`/`#7259`. *(Zero manual triage needed once merged.)* |
| **Tier 2** | **Covered by In-Flight Non-Approved `next` PRs** | **44** | 10% | `10` net in `#6298`, `22` unique in `#6327`, `12` in other active PRs (`#6785` needs manual close on `#5992`). |
| **Tier 3** | **Partially Fixed (`52`) or Deferred / Research (`11`)** | **63** | 14% | Verified partial progress where remaining scope stays open (`CoS #6192–#6196`, `CodeQL #5568–#5570`, etc.) + 2027-deferred items. |
| **Tier 4** | **Ancient 2024–2025 Unclaimed Candidates (>1 yr)** | **11** | 2% | Recommend batch close unless specifically re-championed (`#125`–`#1591`). |
| **Tier 5** | **True Remaining Unclaimed Backlog (`10` Themes)** | **229** | 50% | Actual net engineering work remaining (collapses heavily inside 6–8 sprint epics like WS3 Consult/Handoff `#6710`–`#6721`). |
| **Total** | | **456** | **100%** | **Immediate Tiers (1A + 1B + 1C + 4) clear `120` issues (26%) immediately / on approved merge; Tier 2 clears `44` more (`164` total = 36%)!** |

---

## 2. Audit Corrections & False Positives Caught vs First-Pass Report

Inspecting `origin/next` code, commit diffs, PR bodies, and issue comments caught **major false positives** and **30+ newly verified wins** omitted by the initial triage pass:

| Item(s) | First-Pass Claim | Verified Reality on `origin/next` | Action Correction |
|---|---|---|---|
| **False Positive Closes (`2` fully open bugs misclassified as fixed)** | `#4250` (*per-row cache broadcast*) & `#6173` (*intermittent IT catalog query refusal*) listed in **3A Already Fixed**. | **`#4250`**: `mj-maintainer` (Oct 31) confirms `packages/MJServer/src/index.ts` still publishes one `CACHE_INVALIDATION` per save (only S2S `#5031` & client coalescing `#6124` `93a5db4084` landed). **`#6173`**: `8402cf947d` fixed `#6190` + log capture; intermittent FLS/catalog failure remains open. | **DO NOT CLOSE.** Moved both to **Tier 3 Partial**. |
| **Multi-Item Issues Over-Claimed as 100% Fixed (`11` issues)** | `#3066`, `#3345`, `#3773`, `#4865`, `#4883`, `#5194`, `#5526`, `#6111`, `#6252`, `#6538`, `#7260` treated as full closes. | **All 11 have verified open remainders:** `#3066` (doc-only + `#6323` OpenAI/Mistral rows; `vwAIModels` view footgun open); `#3345` (all 4 core defects fixed in `488d78908e`/`535d9ed31d`, only optional `rebake --baseline-floor` ledger guard unadded); `#3773` (nightly PG runs 8 bundles w/o `RUN_MUTATION_TESTS`, steps keep `continue-on-error: true`); `#4865` (usage/price-unit driver `1351528127` landed, cost rows pending); `#4883` (`367a2590b6` fixed force-fail abort, event-loop stall watchdog open); `#5194` (converter fixed, forward PG migration for existing `EntityFormContribution` indexes needed); `#5526` (`b6661b4338` stripped unrendered data, redaction hook/no-persist open); `#6111` (`f0c7dcd9ae` gates new migrations `>= 202610221306`, 381 existing v6 columns unpinned); `#6252` (only 1/5 `IT140` fixed; 2 in `#6298`, 3–5 open); `#6538` (5/6 fixed, item 6 `R__RefreshMetadata`/`IsVirtual` open); **`#7260`** (ONLY L1 cache write fixed in `#7258`; **concurrent waiter race remains open!**). | Moved all 11 to **Tier 3 Partial** with exact Done vs Remaining notes. |
| **PRs Falsely Marked Safe-to-Close (`4` PRs!)** | **`#7254`** (*"merged in #7253"*), **`#4736`** (*"folded into #6324"*), **`#5671`** (*"folded into #6297"*), **`#7258`** (close vs merge tension). | **`#7254`** (`claude/magical-dijkstra-ypi0xf`) is the **ACTIVE Canon post-merge tracker** (`<!-- canon-review -->` Dec 7 updates for `#7267/#7291/#7297/#7298`). **`#4736`**: `#6324` explicitly states *"Overlaps draft #4736 without conflict... left alone to avoid #4736's OnSubmit edit"* (`28` `.LatestResult.Message` call sites remain). **`#5671`** (`Closes #5633`): `#6297` only notes file overlap; `assertTemplateAllowed` is NOT in `#6297` or `next`. **`#7258`** (`APPROVED`): folded into `#7259` (`2de45b980c`) — merging `#7259` marks `#7258` merged automatically. | Kept `#7254` in **Tier 4**, `#4736` & `#5671` in **Tier 3**, and paired `#7258` with `#7259` in **Tier 1B**. |
| **`mj-maintainer` 4 Mega-PR Issue Count (`98` → `72` net!)** | Claimed **98 open issues** across `#6297` (12), `#6298` (16), `#6324` (35), `#6327` (35). | Exact `Closes #` counts on open issues: `#6297` = **10** (`#6480` is follow-up); `#6298` = **11** `Closes #` (`#5833` **already fixed on `next`** `6db3e93b8e`, `#5640/#5641` changed to `Addresses` = partial); `#6324` = **30** `Closes #` + 3 `Part of` (`#2356, #4618, #6031`); `#6327` = **26** `Closes #` (**`#6023` already on `next`** `5c2e2b4845`, `#6061` dup of `#6278`, `#6278` in `#7258/#7259`, `#3787` in `#5628`, `#5622` overlaps `#6780`) + 6 partial/held (`#3059, #4241, #4330, #4815, #5901, #6171`). | **77** raw `Closes #` (`76` unique) → **`72` net non-duplicate / non-next issues** (`40` in approved `#6297`+`#6324`, `32` in pending `#6298`+`#6327`). |
| **Canon Factory Run Missed (`+7` Completed Issues!)** | First pass caught only `#6956` & `#6998`; left other Canon issues in Backlog. | Waves 0.3–8 (`#7002`, `#7115`, `#7123`, `#7167`, `#7191`, `#7223`, `#7228`, `#7231`, `#7234`) completed **`#6723, #6724, #6725, #6757, #6811, #6837, #6956, #6996, #6998`** (**9** full closes) + built the `gold-set` eval rig (`#6997`, check weekly CI trigger). Only `#7034–#7038` remain open post-run! | Moved **9** Canon issues to **Tier 1A** and `#6997` to **Tier 3 Partial**. |
| **Other Newly Discovered Fixed Issues Missed in 3A (`+18`!)** | Missed Auth, Actions, Mobile, CodeQL, & Infra fixes landed Oct–Dec. | Verified fixed on `next`: **`#1477`** (`a1ed57bb5b`), **`#2708`** (`base-agent.ts` 623 lines via `#6992`/`#7000`), **`#2820`** (`5bbdcb9ca1` Comms V2), **`#3537`** (`e2390f0e82`), **`#3836`** (`e91224968d`), **`#4233/#4236/#4285/#4286/#4287`** (`804537f198`), **`#4825`** (`36138c46cd`), **`#4915`** (`039d6ed1eb`, 0 baseline exemptions), **`#4991`** (`0338b2d490`), **`#5457`** (`5f3a586536`), **`#5523`** (`c018cb9613`), **`#5535`** (`91403f1fe3`), **`#5571`** (`#6450–#6452`), **`#5597`** (`364d5012be`), **`#5649`** (`a99692b069` + `#7228`), **`#5833`** (`6db3e93b8e`), **`#5918`** (`7f49eac787`), **`#5942`** (`lts/6.1:2097` + `e2390f0e82`), **`#6023`** (`5c2e2b4845`), **`#6054`** (`e91224968d`), **`#6631`** (`a3e5f6fc78`), **`#6746`**. | Added all to **Tier 1A (`46` total)**; `#5457`/`#4991`/`#5523` also unlock closing drafts `#5001` & `#5629`. |
| **`PR #6915` Already Landed + Plan/Docs Split (`29` → `23` + `2` Approved + `4` Done)** | Listed `PR #6915` as active (`13d`) and lumped `29` PRs as "Plans/Docs". | `PR #6915` (`75342cd964` / `ca9418ec02`) is **already on `origin/next`**. Of the `29` plan/docs-like PRs: **`#6818`** (`18/18` merged), **`#4744`**, **`#6515`** are in **Tier 1A**; **`#5951`, `#7209`** are `APPROVED` (**Tier 1B**); **`#4379`** is a code comment edit (**Tier 3**); **`23`** remain in **Tier 4**. | Actionable plan/docs queue is cleanly separated by status. |
| **`#6780`–`#6788` Have ZERO `Closes #` Keywords** | Assumed security wave auto-closes linked issues. | All `9` `mj-maintainer` PRs (`#6780`–`#6788`) contain **0 `Closes #` keywords**: `#6785` addresses `#5992` (manual close), `#6780` **conflicts/overlaps `#6327` on `#5622`**, `#6783` addresses part of `#6718`, `#6788` guards linked `MJ: Files` (NOT `#6831` `MJ: Record Links` and does NOT close `#3239` `IsShared=0`). | Explicit merge-coordination & manual issue-closing checklist added. |

---

## 3. Open PRs Triage & Merge Plan (`154` Total)

### Tier 1A — Close Immediately (`12` PRs)

Safe to close right now with standard audit comments:

| PR | Age | Author | Reason & Verified Evidence |
|---|---:|---|---|
| **`#6915`** | 13d | `mj-maintainer` | **Already landed on `next`** — `75342cd964` (`Merge pull request #6915 from MemberJunction/fix/explorer-blank-record-tab`, `2026-11-25`) carrying `ca9418ec02` is an ancestor of `origin/next`. |
| **`#6678`** | 21d | `mj-maintainer` | **Superseded by `#7078`** — same author, `golive #471` SQL Server THROW message (`#7078` is newer, `MERGEABLE`, adds `SQLDetail` + `IsRaisedByDatabaseCode` + updated changeset). |
| **`#6752`** | 19d | `mj-maintainer` | **Superseded by `#6785`** (`mj-maintainer`) — both refuse tokens with unverified email; keep **`#6785`** (wider: covers `AuthProviderEngine` + MCP `OAuthProxyRouter` + unit tests). |
| **`#3033`** | 158d (D) | `mj-maintainer` | **Superseded by `#7230` & `#6634`** — 5-month-old draft Computer-Use suite replaced by warm-verified replay suite `#7230`. |
| **`#4953`** | 67d | `mj-maintainer` | **Superseded by 5-PR stack `#7311`–`#7318`** — same `OpenShell` / sandbox hardening scope split into `#7311` (`feat/sandbox-hardening-next`) + Agent Substrate `#7312–#7318`. |
| **`#4645`** | 77d (D) | `mj-maintainer` | **Superseded on `next`** — `96c44bf4ac` (`2026-10-26`) shipped portable SQL migration capture (`#3618`). |
| **`#5001`** | 66d (D) | `mj-maintainer` | **Superseded on `next`** — Predictive Studio PR 4 M2 (`0338b2d490`, `StorageProviderArtifactStore`) shipped `#4991`. |
| **`#5629`** | 55d (D) | `mj-maintainer` | **Superseded on `next`** — `c018cb9613` (`2026-10-21`) preserves `AIPromptModel.VendorID` (`#5523`, `AIPromptRunner.model-selection.test.ts:12`). |
| **`#6818`** | 16d | `mj-maintainer` | **100% Completed** — `mj-maintainer` Nov 29 comment confirms all `18/18` One Contract PRs merged into `next`. Close or merge-archive. |
| **`#4744`** | 74d | `dray-mc` | **Implemented / Superseded** — `packages/ContentPipeline/` (`245` files) is already implemented on `next`. |
| **`#6673`** | 21d (C) | `mj-core` | **Superseded & `CONFLICTING`** — Wave 0 `@memberjunction/ng-ui-primitives-prototype` replaced by shipped `packages/UI/primitives-core/` (Waves S0–S5). |
| **`#6515`** | 27d | `mj-maintainer` | **Plan in active execution** — Agent Substrate implementation is actively open in `#7311`–`#7318` (either merge into `plans/` or close once `#7311–#7318` land). |

### Tier 1B — `APPROVED` & Ready-to-Merge on `next` (`20` PRs → Auto-Closes `48` Issues)

1. **Approved Code PRs (`18` PRs):**
   - **High-leverage mega-PRs:**
     - **`#6297`** (`mj-maintainer`, 35d, updated 0d): Search & vectors — **auto-closes `10` open issues** (`#406, #417, #5123, #5200, #5201, #5203, #5559, #5643, #5645, #5668`). *(Note: does **NOT** fold `#5671`/`#5633`; `#6480` remains open.)*
     - **`#6324`** (`mj-maintainer`, 34d, updated 2d): Explorer UI, forms, grids, a11y, theming — **auto-closes `30` open issues** (`#2353, #3144, #3358, #3724, #3856, #3965, #3998, #4115, #4281, #4289, #4405, #4570, #4637, #4853, #4932, #5000, #5087, #5689, #5693, #5812, #5814, #5818, #5819, #5821, #5836, #5837, #5862, #5863, #6030, #6270`) + partial on `#2356, #4618, #6031`. *(Also leaves `#4736` untouched; close dup `#3359` & `#5829` on merge.)*
   - **Unblocked & paired `APPROVED` merges:**
     - **`#6323`** (`mj-maintainer`, 34d, `Closes #5237` / partial `#3066`) — note PR body still says *"Stacked on `#5238`"*, and `#5238` **already merged** (`b52d9f98af`)! Verify base/rebase and merge.
     - **`#7259`** + **`#7258`** (`mj-maintainer`, 2d): `mj-maintainer` folded approved `#7258` (`Closes #6278`) into approved `#7259` (`Closes #3372`, `MERGEABLE`). **Merge `#7259` to land both cleanly!** *(Then reconcile `#6327`'s `#6278` edit and close dup `#6061`.)*
     - **`#5628`** (`mj-maintainer`, 55d, `Closes #3985`) — also fixes `#3787` (`QueueTask.Status = 'Pending'`); reconcile with `#6327` if `#5628` lands first.
     - **`#6107`** (`mj-maintainer`, 40d, `Closes #6104`), **`#7129`** (`mj-core`, 6d, `Closes #7118`), **`#7198`** (`mj-maintainer`, 4d, `Closes #7195` + close subsumed `#6372`).
   - **Remaining `10` standalone `APPROVED` fixes:** `#3369` (`mj-maintainer`, `maxFileSize`), `#6751` (realtime UI trim), `#6810` (Mermaid flicker), `#7059` (Testing Review save), `#7086` (date editor local day), `#7147` (async child `AIAgentRun`), `#7152` (rubric eval-gate), `#7157` (sync `_` comment keys), `#7161` (`sideEffects: true` prod registrations — *leaves `#7133` open!*).
2. **Approved Plan PRs (`2` PRs):** `#5951` (Org Template Repos), `#7209` (Azure regression runner plan).

### Tier 2 — Active High-Priority Review / Security / Feature Stack (`46` PRs)

- **`mj-maintainer` Security Hardening Wave (`9` PRs, all 18d old, `0` `Closes #` tags):**
  - `#6780` (Transaction variables — **overlaps `#6327` on `#5622`; pick one implementation!**)
  - `#6781` (Mask secrets in logs / Record Changes), `#6782` (Owner checks on User Routines & Resource Permissions), `#6783` (TaskGraph & Test Runtime Action auth — addresses part of `#6718`), `#6784` (Min package versions & WS message limits), **`#6785`** (Refuse unverified emails — **winner over `#6752`; manually close `#5992`**), `#6786` (Grid CSS/HTML escaping & confirm untrusted component run), `#6787` (`CompositeKey.ToWhereClause` & UUID validation), `#6788` (Record Changes, linked `MJ: Files`, read-hook single-record reads — *note: does **not** close `#6831` `MJ: Record Links` or `#3239` `IsShared=0` views*).
- **Other Security PRs (`4` PRs):** `#6240` (MCP system-key hardening), `#6418` (`TryExtractSimpleFilterColumns`), `#7323` (`CHANGES_REQUESTED`, strip SQL on failed saves/deletes), `#7326` (`{{IsAnonymous}}` / Record Access Slice 0, refs `#7317` benchmark context).
- **Pending `mj-maintainer` Mega-PRs (`2` PRs):**
  - **`#6298`** (`CHANGES_REQUESTED`, updated 0d): PG dialect/CodeGen/converter — closes **`10`** net remaining issues (`#3427, #3548, #4441, #5217, #5239, #5253, #5539, #5541, #5664, #5835`; `#5833` already on `next`; `#5640/#5641` partial).
  - **`#6327`** (`REVIEW_REQUIRED`, updated 2d): Data layer — closes **`22`** unique Tier 2 issues (after excluding `#6023` on `next`, dup `#6061`, `#3787`/`#6278` in Tier 1B approved PRs, and coordinating `#5622` vs `#6780`) + `6` partials (`#3059, #4241, #4330, #4815, #5901, #6171`).
- **Canon Post-Merge Follow-Up Stack (`5` PRs):** `#7267` (Slice 1 settings), `#7291` (Slice 5 taxonomy), **`#7297`** (`CONFLICTING`, Slice 6 contradiction sweep), `#7298` (Slice 4 metric triggers), `#7327` (`canon-guide-symbols` CI fix).
- **Agent Substrate / Sandbox 5-PR Stack (`5` DRAFT PRs, `mj-maintainer`):** `#7311` (base: `next`) → `#7312` → `#7313` → `#7315` → `#7318` *(supersedes `#4953`)*.
- **Active Feature & Bug-Fix PRs (`21` PRs):** `#6565` (`Closes #6564`), `#6599` (`Closes #6598`), `#6878` (persistent side questions), `#6919` (`CHANGES_REQUESTED`, `Closes #6717`), `#6944` (`dependabot`), `#6948` (5 slow tests), `#7067` (`CHANGES_REQUESTED`, dependency security CI), **`#7078`** (winner over `#6678`), `#7117` (ui-primitives tokens), `#7122` + `#7125` (D, IS-A soft delete `#6805` + part of `#3607`), `#7197` (`CHANGES_REQUESTED`, tokens.css), `#7207` (shared-tab kernel token), **`#7230`** (computer-use replay suite, winner over `#3033`), `#7275` (integration ETag), `#7304` (record names/#query mentions for restricted users), `#7309` (optional system audit cols), `#7314` (D, per-app shell layout hook — partial `#3109`), `#7321` (email organization & OAuth), `#7322` (IS-A `MergeRecords` — other half of `#3607`), `#7324` (`CanInstantiate` RBAC Slice 2).

### Tier 3 — Older (>21d), Draft & Conflicting Code PRs (`35` PRs — Owner Pass)

1. **`mj-maintainer` Remaining Queue (`9` PRs — all standalone, NOT superseded or folded):**
   - `READY`: `#3974` (`BaseEntity.ValidateDelete` — partial `#3971`)
   - `DRAFT`: `#4171` (migration failure message — partial `#3975`), `#4646` (prune orphaned `EntityField`), `#4659` (`Closes #4655` grid-state validation), **`#4736`** (`LatestResult.CompleteMessage` — **28** `.Message` sites still exist; explicitly avoided by `#6324`), `#5504` (foreign-layout settings), `#5614` (connectivity banner wording — partial `#5510`), `#5631` (`Closes #4683` blank name field), **`#5671`** (`Closes #5633` vector edit panel check — **NOT** folded into `#6297`).
2. **Open CodeQL Injection PRs (`3` PRs, `mj-maintainer`, 31d):** `#6445`, `#6447`, `#6449` *(partial `#5569`)*.
3. **Other >21d / Draft / Conflicting Code PRs (`23` PRs):**
   - **`CONFLICTING` (`3`):** `#4113` (98d Betty `userId`), `#6349` (33d Guided Tours), `#6464` (29d Browser Extension).
   - **`CHANGES_REQUESTED` (`2`):** `#5189` (62d Gemma 4/retired Gemini), `#6066` (42d SQL Server archive connector — partial `#6228`).
   - **`DRAFT` (`10`):** `#3938` (111d `IsTotalSpecialization`), `#4379` (88d comment cleanup — note `cerebras.ts:229-238` still has stale comment), `#5247` (61d rubric oracle), `#5908` (49d `mj-loading`), `#5995` (47d explorer stamp anchor test), `#6367` (33d Catching JiTTests `#6218`), `#6630` (25d `mj app install` split), `#6634` (24d MoreCheese regression), `#6636` (24d DBAutoDoc PK), `#6643` (24d MCP inside MJAPI).
   - **`READY` (`8`):** `#4458` (85d LTS App token), `#4504` (83d PG DATE UTC midnight), `#4612` (80d Blast-Radius Containment, refs `#4539, #4580`), `#4685` (76d CI line releases), `#4805` (70d Sage Workflow Planner), `#5721` (53d Grok Voice 3.0), `#6071` (42d Work queue Azure), `#6167` (40d `Closes #4588`).

### Tier 4 — Remaining Plan & Documentation PRs (`23` PRs)

- **Stale >45d Plans/Docs (`9` PRs — close or move to `plans/`):** `#2960` (163d MJ Academy), `#3296` (133d D branchable runs), `#3370` (130d multi-version MCP), `#4453` (85d D security policy), `#4633` (78d citizen-builder feedback hub), `#5257` (60d sandboxed host), `#5889` (49d generic OIDC/Duende), `#5903` (49d D MJ Elements), `#5916` (49d MJ Elements Phase 0 audit).
- **Recent / Active Plans & Docs (`14` PRs):** `#6051` (42d bot BizApps catalog), `#6179` (39d `CONFLICTING` MJ Mobile v1.0 plan), `#6181` (39d Signal-Reactive Lego), `#6219` (38d MJ Land Software Factory), `#6589` (25d action/skill suggestions), `#6668` (22d release doc drift), `#6974` (11d `CHANGES_REQUESTED` Factory 100% auto-ship), `#7041` (8d LiveKit), `#7096` (7d Nemotron Parse), `#7194` (4d hosted CDP docs, `Closes #6971`), `#7208` (3d D connector analytics), `#7227` (3d Lean Loop), `#7229` (3d agent prose → gates), **`#7254`** (2d D **Active Canon post-merge follow-ups master tracker**).

### Tier 5 — LTS Backport PRs (`18` PRs)

- **`lts/5` (`4` PRs — close if 5.x is EOL for routine bugfixes):** `#5762` (`CONFLICTING`), `#5763` (base: `handport-5225-to-lts-5`), `#5764` (base: `handport-5245-to-lts-5`), `#6437` (`CONFLICTING`).
- **`lts/6.1` (`11` PRs):** `5` `APPROVED` (`#6175` [`CONFLICTING`], `#6177`, `#6233`, `#6360`, `#6431`) + `6` unapproved (`#5757` [`CONFLICTING`], `#5759`, `#5760`, `#5775`, `#5779`, `#5996` [D]).
- **`lts/6.2` (`3` PRs — active LTS line):** `#6680` (`APPROVED`), `#6645` (`CHANGES_REQUESTED`), `#7153` (D, `CHANGES_REQUESTED`).

---

## 4. Open Issues Triage & Rollup (`456` Total)

### Tier 1A — Immediate Safe Close: Verified 100% Fixed on `next` (`46` Issues)

| Domain | Count | Exact Issues & Verified `origin/next` Commit / PR Evidence |
|---|---:|---|
| **Canon Waves 0.3–8** | **9** | `#6837` (`c486ec757f` Wave 0.3), `#6725` (`d6a6c49519` Wave 3.1/1.2), `#6757` (`7993b1ff5b` Wave 2.2), `#6998` (`2fb30cc0b8` Wave 2.3), `#6956` (`41a08e5d11` Wave 2.4), `#6723` (`f3e05114df` Wave 3.2), `#6724` (`313d7a2c8e` + Waves 4–5), `#6811` (`3da83f874e` Wave 8.1), `#6996` (Wave 1b/6.1 semantic resolution). |
| **Auth, Magic Links & Server Principals** | **10** | `#3537` (`e2390f0e82`), `#3836` (`e91224968d`), `#4233`/`#4236`/`#4285`/`#4286`/`#4287` (`804537f198`), `#5535` (`91403f1fe3`), `#5942` (`origin/lts/6.1:2097` exports `MagicLinkService` + `e2390f0e82` sets `IdentityMode`/`Kind`/`ResourceID`), `#6054` (`e91224968d`). |
| **PostgreSQL, Converter & Migrations** | **7** | `#5016` (`488d78908e`), `#5364` (`e288291c92` + `488d78908e`/`535d9ed31d`/`736858de57`, `StatementClassifier.ts:42/174`), `#5546` (`0f8738cf4d` + `V202610131859`), `#5649` (`a99692b069` + `6edd7cb8c3`), `#5833` (`6db3e93b8e`), `#5918` (`7f49eac787`), `#6348` (`488d78908e`/`535d9ed31d`/`736858de57`). |
| **AI Agents, Prompts, Predictive & Comms** | **8** | `#1477` (`a1ed57bb5b` Epic 4a Slice 3), `#2708` (`PR #6992`/`#7000`, `base-agent.ts` 623 lines), `#2820` (`5bbdcb9ca1` Comms V2 suppressions), `#4915` (`039d6ed1eb`, 0 baseline exemptions), `#4991` (`0338b2d490`), `#5523` (`c018cb9613`), `#5624` (`49731ee0cc`), `#5962` (`2f64a46ae3`). |
| **Data, Actions, Explorer, Mobile & CI/Guards** | **12** | `#4825` (`36138c46cd`), `#5072` (`866cc8777f`/`e6f8ea5549`/`c542dbcaf1`), `#5168` (`a9614be6ae`), `#5169` (`6f1f04c4b3` + `e412251a46` `PR #7290`), `#5457` (`5f3a586536`), `#5571` (`35a63e5c0c`/`c3bd17027c`/`1504a03e2f` — residual SQLConverter tracked in `#6479`), `#5597` (`364d5012be`), `#6023` (`5c2e2b4845`), `#6333` (`2aa1c10497`), `#6492` (`51dd9c8747`), `#6631` (`a3e5f6fc78`), `#6746` (`d529e66d0c` convention adopted). |

Exact Tier 1A list (`46`): `#1477, #2708, #2820, #3537, #3836, #4233, #4236, #4285, #4286, #4287, #4825, #4915, #4991, #5016, #5072, #5168, #5169, #5364, #5457, #5523, #5535, #5546, #5571, #5597, #5624, #5649, #5833, #5918, #5942, #5962, #6023, #6054, #6333, #6348, #6492, #6631, #6723, #6724, #6725, #6746, #6757, #6811, #6837, #6956, #6996, #6998`.

### Tier 1B — Immediate Safe Close: Exact Duplicates & Historical / LTS Noise (`15` Issues)

- **Exact Duplicates / Subsumed (`4`):**
  - `#3359` → exact dup of `#3358` (same author/day, covered by approved `PR #6324`)
  - `#5829` → subset/overlap of `#5821` (in approved `PR #6324`) + `#5815` (currency type)
  - `#6061` → exact dup of `#6278` (covered by approved `PR #7258`/`#7259` and `PR #6327`)
  - `#6372` → exact match/superseded by `#7195` (covered by approved `PR #7198`)
- **Historical Releases, LTS Noise & Pre-V2 Superseded Design (`11`):**
  - `#527` (2024 pre-V2 Messaging Delivery/Open/Click design — superseded by Comms V2 `MJ: Communication Provider Events` + webhook ingestion; open optional MS365 pull method separately if needed), `#2618` (pre-v6 LTS baseline task), `#4337` (`lts/5`), `#4475` (`Certification MJ 6.1.0`), `#5083` (`lts/5` one-shot backstop alarm), `#5711` (`lts/5` backstop alarm bug), `#5783` (`lts/5` Update RLS), `#6063` (`lts/6.1` backport of `#5993` — `PR #6233` `APPROVED`), `#6355` (`Certification MJ 6.2`), `#6513` (`lts-6.1` bot lag), `#6961` (`lts-6.2` bot lag).

### Tier 1C — Auto-Closed by `APPROVED` `next` PRs (`48` Issues)

- **`PR #6297` (`10`):** `#406, #417, #5123, #5200, #5201, #5203, #5559, #5643, #5645, #5668`
- **`PR #6324` (`30`):** `#2353, #3144, #3358, #3724, #3856, #3965, #3998, #4115, #4281, #4289, #4405, #4570, #4637, #4853, #4932, #5000, #5087, #5689, #5693, #5812, #5814, #5818, #5819, #5821, #5836, #5837, #5862, #5863, #6030, #6270`
- **Other `APPROVED` PRs (`8`):** `#3985` (`#5628`), `#3787` (`#5628` + `#6327`), `#6104` (`#6107`), `#5237` (`#6323`), `#7118` (`#7129`), `#7195` (`#7198`), `#3372` (`#7259`), `#6278` (`#7258` carried in `#7259` + `#6327`).

### Tier 2 — Covered by Active In-Flight Non-Approved PRs (`44` Issues)

- **`PR #6298` (`10` net remaining):** `#3427, #3548, #4441, #5217, #5239, #5253, #5539, #5541, #5664, #5835`
- **`PR #6327` (`22` unique Tier 2):** `#3093, #3095, #3361, #3982, #4221, #4224, #4232, #4234, #4237, #4340, #4403, #4446, #4701, #4739, #5486, #5528, #5622` *(also in `#6780`)*, `#5625, #5644, #5828, #5972, #6170`
- **Other Active Non-Approved PRs (`12`):** `#5992` *(manual close on `#6785`)*, `#4539` & `#4580` (`#4612`), `#4588` (`#6167`), `#4655` (`#4659`), `#4683` (`#5631`), `#5633` (`#5671`), `#6564` (`#6565`), `#6598` (`#6599`), `#6717` (`#6919`), `#6805` (`#7122` + `#7125`), `#6971` (`#7194`).

### Tier 3 — Partially Fixed, Needs Scope Split, or Deferred/Research (`63` Issues)

#### A. Verified Partially Fixed (`52` Issues — Keep Open or Narrow Scope)

- **Multi-Item PR / Issue Partials (`18`):**
  - `#3066`: Doc landed (`7a3333e0f2`), `#6323` fixes OpenAI/Mistral rows (`#5237`); removing `vwAIModels.APIName` flattening remains open.
  - `#3345`: All 4 numbered defects fixed (`488d78908e`/`535d9ed31d`, `ConditionalDDLRule.ts:132`, `ConverterRulesAndBake.test.ts:152`); only optional `rebake --baseline-floor` committed-ledger refusal note remains.
  - `#3607`: Soft-delete IS-A ancestors in `PR #7122` & IS-A `MergeRecords` in `PR #7322`; **Gap 4** (action-invoked prompt run lineage) remains open.
  - `#3773`: Nightly PG lane runs 8 curated suites without `RUN_MUTATION_TESTS`; `pg_sync`/`pg_subset` remain `continue-on-error: true`.
  - `#4250`: S2S batching (`#5031`) & client coalescing (`93a5db4084`) fixed; `MJServer/src/index.ts` per-row browser broadcast (`CACHE_INVALIDATION`) remains open.
  - `#4562`: Main macOS install blockers fixed in `a894cd069e`; minor edge polish remains.
  - `#4602`: `ca3b460483` (`PR #6150`) stops silent priority-0 wrong winner; pnpm peer-variance root fix & `priority > 0` warnings remain open.
  - `#4809`: SQL Server covered by `SA7` (`IT68`); PostgreSQL & non-`db_owner` checks remain open.
  - `#4865`: Usage + price-unit driver (`1351528127`) landed; ElevenLabs cost rows await rate confirmation.
  - `#4883`: Force-fail run abort landed (`367a2590b6`); event-loop stall watchdog (Defect 1) remains open.
  - `#5088`: Artifact export landed (`a36b5501de`); Export PDF on saved components remains open.
  - `#5194`: `SQLConverter` emits `NULLS NOT DISTINCT` (`488d78908e`); forward PG migration for existing `UQ_EntityFormContribution_*` indexes remains needed.
  - `#5526`: Template data capture modes shipped (`b6661b4338`); redaction hook + per-agent no-persist remain open.
  - `#5530`: Gemini/Vertex/Anthropic non-streaming fixed (`55184f17d5`); Azure/Bedrock/Fireworks/Mistral, Anthropic streaming, and `TokensThinking` (`#6807`) remain open.
  - `#5959`: Verified in `#3367` (`c996a5667f`); needs dedicated PG `uuidLit()` integration verification test.
  - `#6099`: Mitigated in `14a019c9f0` (`release-test.yml` `--concurrency=2` & `timeout-minutes: 150`); runner sharding remains long-term fix.
  - `#6111`: Gate landed for migrations `>= 202610221306` (`f0c7dcd9ae`); 381 older v6 columns remain unpinned.
  - `#6173`: Diagnostic log capture + `#6190` fixed (`8402cf947d`); root intermittent catalog permission refusal remains open.
  - `#6252`: Only item 1 (`IT140`) fixed (`7e6ab9b14a`); item 2 is in `#6298`, items 3–5 remain open.
  - `#6538`: Items 1–5 fixed (`488d78908e`/`535d9ed31d`/`736858de57`); item 6 (`R__RefreshMetadata` / `IsVirtual`) remains open design decision.
  - `#6997`: Scorer (`GoldSetScorer`) & baselines shipped in Waves 0.5/1b/7; confirm automated weekly live-model CI workflow schedule.
  - `#7260`: L1 cache veto fixed in `PR #7258`; **concurrent waiter race remains open**.
- **Partial Coverage via Active Open PRs (`19`):**
  - `#2356`, `#4618`, `#6031` (`Part of` in approved `PR #6324`), `#5640`, `#5641` (`Addresses` in `PR #6298`), `#3059`, `#4241`, `#4330`, `#4815`, `#5901`, `#6171` (`Part of`/held in `PR #6327`), `#3109` (`PR #7314` shell hook only; app-scoped search remains), `#3971` (`PR #3974` seam only), `#3975` (`PR #4171` 1 of 4 items), `#5510` (`PR #5614` wording only), `#6218` (`PR #6367` incomplete/timeboxed), `#6228` (`PR #6066` partial), `#6718` (`PR #6783` covers action-run auth; check `IsDirectlyDiscoverable` / `AllowedAgentIDs` in orchestrator Tasks), `#6205` (ABV follow-ups — partially addressed by `a626ffb245`, verify remaining items).
- **CodeQL & Chief of Staff Umbrellas (`7`):**
  - `#5568` (`ebd9132685` fixed rate limits; 16 CodeQL bypass false positives require GitHub UI dismissal), `#5569` (`#5580–#5583` merged, `#6445/#6447/#6449` still open), `#5570` (`#6441–#6443` + `5850233b71` merged; `#6477` & `#6478` open).
  - **`#6192, #6194, #6195, #6196` (Chief of Staff Epics):** Heavy Dec 6–7 CoS hardening wave (`#7266`, `#7268`, `#7269`, `#7272`, `#7302`, `#7305`, `#7306`) addressed numerous sub-items (approval binding, inbound channel provenance, folder filtering, field suggestions); audit & convert remaining unbuilt bullet points into fresh focused issues, then close the 4 umbrellas.
- **Pre-V2 / Lifecycle Partials (`4`):** `#2697` (v6.x opt-in landed in `#6583`, v7.0 removal remains), `#2818`, `#2819`, `#2821` (legacy V1 Communication Engine paths; Comms V2 bypasses `#2820` but not these V1 signatures).

#### B. Explicitly Deferred / Research / Idea Backlog (`11` Issues)

`#2435` (Zapier directory listing), `#3201` (Vercel eve ideas), `#3226` (Cerebras Knowledge ideas), `#3247` (Block buzz ideas), `#4476` (Parquet analysis), `#5673` (on hold: MJAPI event loop), `#6580` (A2UI revisit Feb 2027), `#6729` (multimodal embeddings exploration), `#6846` (MAI Realtime 1 awaiting GA), `#6973` (MeMo early 2027), `#6995` (web extraction bake-off).

### Tier 4 — Ancient 2024–2025 Review-Before-Close Candidates (`11` Issues)

Close as stale/superseded unless explicitly re-championed (`#1477` already fixed in 1A, `#527` superseded in 1B, `#406/#417` in approved `#6297`):
- `#125` (971d, Compare/Merge dialog styling), `#164` (958d, optimize `EntityRecordDocuments` creation), `#503` (816d, `VectorDatabase.Dimension`), `#507` (814d, pre-v3 Pinecone large batch stream error), `#508` (814d, pre-v3 Pinecone small batch), `#518` (808d, chunking base class — `TextChunker` / `ContentPipeline` exist), `#526` (804d, multimodal auto-tagging — `ContentPipeline` now handles multimodal), `#632` (762d, column reorder utility — `packages/CodeGenLib/src/Database/reorder-columns.ts` written in 2025, unwired), `#667` (731d, `UserActivityLogger`), `#1509` (409d, flagged unvetted Claude directory provisioning draft), `#1591` (391d, prompt pooling approach explicitly rejected in `#1546`).

### Tier 5 — True Remaining Unclaimed Backlog Rolled Up (`229` Issues → `10` Mutually-Exclusive Workstreams)

| # | Workstream | Count | Key Epics, Batches & True Scope | Exact Issue Numbers |
|---|---|---:|---|---|
| **WS1** | **AI Agents Runtime, WS3 Consult/Handoff & Cost/Thinking** | **40** | **10-issue WS3 Consult/Handoff batch** (`#6710–#6716, #6719–#6721`); agent guardrails & PII (`#6394, #6396, #6397, #6655, #6663`); cost/thinking/429 failover (`#5947, #6398–#6402, #6807, #6829`); media/loop streaming/chat/PS (`#1787, #1810, #2613, #2833, #2910, #3202, #3220, #3360, #3947, #4216, #4614, #4833, #4938, #5009, #5365, #5639, #6407, #6504`) | `1787, 1810, 2613, 2833, 2910, 3202, 3220, 3360, 3947, 4216, 4614, 4833, 4938, 5009, 5365, 5639, 5947, 6394, 6396, 6397, 6398, 6399, 6400, 6402, 6407, 6504, 6655, 6663, 6710, 6711, 6712, 6713, 6714, 6715, 6716, 6719, 6720, 6721, 6807, 6829` |
| **WS2** | **Realtime Voice/Avatar, Surfaces, Remote Browser & Teams** | **17** | Surface host API & channel/tab lifecycle (`#3497, #3498, #3535, #3536, #3599, #6389, #6391, #6392`); remote browser & recording release (`#3919, #5560, #6385, #6406, #6459`); GPT-Live / Swiss-cheese gaps / Teams HTML (`#3923, #3942, #5449, #7137`) | `3497, 3498, 3535, 3536, 3599, 3919, 3923, 3942, 5449, 5560, 6385, 6389, 6391, 6392, 6406, 6459, 7137` |
| **WS3** | **Security, RBAC, Permissions & CodeQL Residual** | **17** | Default role least-privilege & role inheritance (`#2211, #4283, #4316, #4327, #4774, #5957, #7156`); saved views `IsShared=0` (`#3239`), `MJ: Record Links` (`#6831`), cache disclosure (`#4610`), metadata filtering (`#3485`), magic-link & task-graph auth (`#3383, #3524`), DBAutoDoc prompt injection (`#5722`); CodeQL follow-ups (`#6477, #6478, #6479`) | `2211, 3239, 3383, 3485, 3524, 4283, 4316, 4327, 4610, 4774, 5722, 5957, 6477, 6478, 6479, 6831, 7156` |
| **WS4** | **PostgreSQL Parity, SQLConverter, Migrations & CodeGen** | **20** | PG CodeGen `ROUTINE_SCHEMA`, layered entities, missing procs & defaults (`#3505, #3514, #3869, #5014, #5542, #5552, #5650, #6098, #6570, #6947`); `SQLConverter` & parity scripts (`#4385, #4435, #5015, #5363, #5567, #6475`); numeric auto-inc / rolling schema hash / parameterized saves (`#3281, #4769, #5676, #5881`) | `3281, 3505, 3514, 3869, 4385, 4435, 4769, 5014, 5015, 5363, 5542, 5552, 5567, 5650, 5676, 5881, 6098, 6475, 6570, 6947` |
| **WS5** | **Core Data Engine, Scale, Cache, Concurrency & Storage** | **32** | Scale/monolith split/materialized queries (`#2908, #3784, #3794, #6530, #6582, #6880`); optimistic concurrency, shared-provider txns, IS-A double-prop (`#4060, #4339, #4680, #4795, #5060, #6343, #6346, #6347, #6374, #6476, #6551`); cache/Redis/notifications/scheduler/tz/files/geocoding (`#2125, #4046, #4541, #4949, #4952, #5049, #5390, #5509, #5738, #5893, #6060, #6217, #6614, #6800, #7316`) | `2125, 2908, 3784, 3794, 4046, 4060, 4339, 4541, 4680, 4795, 4949, 4952, 5049, 5060, 5390, 5509, 5738, 5893, 6060, 6217, 6343, 6346, 6347, 6374, 6476, 6530, 6551, 6582, 6614, 6800, 6880, 7316` |
| **WS6** | **Canon Post-Run, Search, Vectors & Core Plans** | **14** | **5 post-run Canon issues** (`#7034–#7038`: Ossie export, mine existing assets, Canon MCP, proposal replay, DBAutoDoc FK/stale proposers); Vectors/Clustering/Content (`#4840, #5578, #5630, #6480, #6543`); Core Plans (`#2859, #2966, #2967, #2968`) | `2859, 2966, 2967, 2968, 4840, 5578, 5630, 6480, 6543, 7034, 7035, 7036, 7037, 7038` |
| **WS7** | **Explorer UI, Forms, Grids, A11y, Conversations & Icons** | **26** | Icons FA 6.6+/Pro audit (`#5423, #5424`); a11y/input/focus (`#4114, #4338, #4577, #5415, #6393`); grid & forms parity (`#2861, #4189, #4243, #5813, #5815, #6345, #6422, #7133`); tabs/deep-links/UI-layering/whiteboard/conversations UX (`#2665, #3338, #3340, #3404, #4346, #4594, #4727, #4742, #4846, #5116, #7079`) | `2665, 2861, 3338, 3340, 3404, 4114, 4189, 4243, 4338, 4346, 4577, 4594, 4727, 4742, 4846, 5116, 5415, 5423, 5424, 5813, 5815, 6345, 6393, 6422, 7079, 7133` |
| **WS8** | **Integrations, Connectors, Storage, Actions & DBAutoDoc** | **20** | Integration Engine v2 (`#4007, #4008, #4173, #4824, #6172, #6275, #6410, #6616, #6872, #6953, #7214`); BC/Storage/Action bugs (`#4950, #5020, #5064, #5065, #5066, #5337, #6761`); DBAutoDoc (`#5223, #7094`) | `4007, 4008, 4173, 4824, 4950, 5020, 5064, 5065, 5066, 5223, 5337, 6172, 6275, 6410, 6616, 6761, 6872, 6953, 7094, 7214` |
| **WS9** | **Open Apps, Installer, CLI, Sync, Migrations & DevEx** | **22** | Open App manifest/rollback/upgrade (`#2487, #3443, #3506, #3547, #4939, #5517, #6329, #7196`); Installer/CLI/dev-workspace/RSU (`#4235, #4360, #4492, #4708, #4898, #4913, #5132, #5596, #5758, #6727, #6760, #6824`); Engineering health & Skyway (`#3127, #3672`) | `2487, 3127, 3443, 3506, 3547, 3672, 4235, 4360, 4492, 4708, 4898, 4913, 4939, 5132, 5517, 5596, 5758, 6329, 6727, 6760, 6824, 7196` |
| **WS10** | **CI, Integration/Live Tiers, Backstops & Standards** | **21** | Active red backstops (`#7103` nightly IT, `#7135` IT187 PG SQL, `#7317` unit backstop); nightly/live harness flakes & fixtures (`#3323, #3393, #4691, #5388, #6211, #6373, #6380, #6594, #6595, #6772`); branch protection & guards (`#4252, #4301, #4384, #4609, #4649, #4699, #5440, #5816`) | `3323, 3393, 4252, 4301, 4384, 4609, 4649, 4691, 4699, 5388, 5440, 5816, 6211, 6373, 6380, 6594, 6595, 6772, 7103, 7135, 7317` |

---

## 5. Top User Decisions & Tiered Execution Sequence

Once approved, you can direct execution by Tier:

1. **"Execute Tier 1" (Zero-Risk Sweep — Clears `61` issues + `12` PRs immediately, plus `48` issues via approved merges):**
   - **Close `12` Tier 1A PRs:** `#6915` (already in `next`), `#3033, #4953, #6678, #6752` (superseded by open PRs), `#4645, #5001, #5629` (superseded by `next`), `#4744, #6515, #6673, #6818` (completed/superseded plans/prototypes).
   - **Close `61` issues (`46` Tier 1A verified fixed + `15` Tier 1B dup/historical)** citing verified `origin/next` SHAs/PRs.
   - **Merge `20` Tier 1B `APPROVED` `next` PRs** (notably `#6297`, `#6324`, `#7259` [carries `#7258`], `#6323`, `#5628`, `#6107`, `#7129`, `#7198` → auto-closes `48` issues; `#7198` also lets `#6372` close, `#6324` lets `#3359`/`#5829` close).
2. **"Execute Tier 2" (Conflict/Manual-Link Coordination on Security & Pending Mega-PRs):**
   - **Coordinate 3 overlapping fixes before merging `#6327` + `#6780`–`#6788`:**
     1. `#5622` (transaction variables): implemented in both `#6327` and `#6780` — choose one canonical fix.
     2. `#6278` (coalesced `RunViews`): `#7259` (`APPROVED`, carrying `#7258`) lands first; drop `#6278` hunk when rebasing `#6327`.
     3. `#3787` (`QueueTask.Status = 'Pending'`): fixed in both `#5628` (`APPROVED`) and `#6327`.
   - **Add/post issue close links on `mj-maintainer`'s `#6780`–`#6788`** (all 9 currently have **0** `Closes #` tags; `#6785` closes `#5992` after closing `#6752`).
   - Drive review on **`#6298`** (PG/CodeGen, `10` closes + `2` partial) and **`#7267/#7291/#7297/#7298`** (Canon follow-ups, rebase conflicting `#7297`).
3. **"Execute Tier 3 / Policy Calls" (3 Quick Governance Decisions):**
   - **LTS Policy (`Tier 5` = `18` PRs):** Confirm whether `lts/5` (`4` PRs) and `lts/6.1` (`11` PRs) are closed to routine backports (`6.2`/`6.3` active). Closing `lts/5` + unapproved `lts/6.1` (or all 15 `5`/`6.1` PRs) removes up to **10% of the PR queue**.
   - **Plan PR Hygiene (`Tier 4` = `23` PRs):** Merge approved/active plans (`#5951`, `#7209` in 1B; active `#7227`, `#7229`, `#7254`, etc.) or move them out of open PRs, and close the `9` stale >45d plans (`#2960`–`#5916`).
   - **Ancient >1yr Issues (`Tier 4` = `11` issues) + Owner >21d Draft PRs (`Tier 3` = `35` PRs):** Confirm bulk close of `#125`–`#1591` unless championed, and ask `mj-maintainer` (`9` remaining PRs, including standalone `#4736` and `#5671`), `mj-maintainer` (`#4113`), `mj-maintainer` (`#6349`, `#6464`), and owners of `#3938`–`#6643` to rebase/ship or close.
4. **Prevent Re-Accumulation:** Enforce `Closes #NNN` on multi-issue/security PRs, require plans in `plans/` to merge quickly (not linger as PRs), and schedule a monthly triage of `0-comment` issues.
