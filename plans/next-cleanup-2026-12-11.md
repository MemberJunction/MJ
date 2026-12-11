# `next` cleanup after the 2026-12-07 to 12-11 merge wave

Checked against `next` at `d8b4bcfcce` (2026-12-11). About 170 PRs merged between `1ffc8d688c` (#7269) and that commit. This plan lists what still needs doing. Each item says what is wrong, where, and when it counts as done.

Items found and then fixed during the wave are not listed: the HuggingFace realtime test (#7498), the check-registry pin (#7498), DSLC14 (#7501), and the notetaker session view grants (#7482's grants, revoked by `V202612091100`).

The sponsor tracks a separate set of items privately, by number: P7, P1b-5, P8, P9, P10 (the CodeGen part), P11 and P12. They are not described here. The sponsor will hand them over directly.

## Ground rules for this work

- One PR per numbered group below, each into `next`, merge commit. A failing test lands in the same PR as its fix.
- Never edit a merged migration. `V202612071610`, `V202612091815` and `V202612100305` are in `v6.3.0-edge.4`. Fixes go in new migrations, in both dialects, produced with the `pg-migrate-v2` skill.
- Every PR touching `packages/`, `migrations/` or `metadata/` needs a changeset: `minor` if it adds a migration or metadata, otherwise `patch`.

## 1. Make `next` CI green

### 1a. SQLParser shipped-corpus goldens (unit shard 6, fails on every merge since `5623123ba6`)

#7563 added CTEs to six shipped query files:

- `metadata/queries/SQL/get-conversation-complete{,.pg}.sql`
- `metadata/queries/SQL/get-conversation-artifacts-map{,.pg}.sql`
- `metadata/queries/SQL/get-conversation-artifacts-for-agent{,.pg}.sql`

The SQLParser goldens read `metadata/queries/**` from disk (`packages/SQLParser/src/__tests__/corpus/index.ts`). They were last refreshed in `6f80cd532b` and were not refreshed in #7563.

**Done when:**
- The golden diff has been reviewed: only those six queries change, and the parse output is sensible.
- The snapshots are regenerated with `cd packages/SQLParser && npx vitest run -u src/__tests__/legacy-goldens/`, and `src/__tests__/legacy-goldens/__snapshots__/legacy/shipped/*` is committed.
- Unit shard 6 is green.

Follow-up: a shipped query change should refresh these goldens in the same PR. Add a note to `metadata/queries/` (or a CI hint) saying so.

### 1b. PostgreSQL managed-host lane: the edge.4 metadata seed cannot apply

On the "PG managed-host lane (TLS-only, unprivileged login)" job, `V202612100305__v6.3.x__Metadata_Sync.pg.sql` fails with `Msg 42501: query would be affected by row-level security policy for table "NotetakerTemplate"`. This happens on `4cfbfb0b2e` and `dea38d449a`. The cause is that `V202612071610…pg.sql:20857-20859` sets `ENABLE`/`FORCE ROW LEVEL SECURITY` on `NotetakerTemplate`. The seed then writes `NotetakerTemplate` rows as a login without `BYPASSRLS`. Because the seed is in `v6.3.0-edge.4`, managed PostgreSQL hosts cannot upgrade to edge.4.

**Done when:**
- Managed-host upgrades to edge.4 work again. Either a new remediation migration fixes them, or (better, so the next seed doesn't repeat this) the seed generator wraps writes to FORCE-RLS tables so they run under a policy-exempt role or with the table's RLS briefly relaxed. Pick the option that keeps the security posture.
- Other FORCE-RLS tables written by the seed are checked too, not only `NotetakerTemplate`.
- The managed-host lane is green. Say in the PR what an edge.4 host that already failed has to do.

### 1c. SQL Server integration flakes

The recent failures each name a different check:
- `rls-isolation.RF1` on `dea38d449a`;
- `canon-wave2-path-ranking.W2P5` on `5623123ba6`;
- `rls-transaction-perf-guards.TPG1` (253 ms against a 150 ms budget) on `4cfbfb0b2e`.

Separately, `f56e45d32f` and `99b4e137a3` ended in runner shutdowns. None of these repeats. A lane that fails one merge in three still hides real failures.

**Done when:**
- RF1 and W2P5 are each run 10 times on a fresh database and either fixed or shown to be timing-dependent with the cause named.
- TPG1's budget is either justified by measurement or turned into a warning, as #7375 did for PB18.

## 2. Release and upgrade decisions (sponsor)

### 2a. Live Call Agent in 6.3

#7477, #7478 and #7479 carried "DO NOT MERGE BEFORE RELEASE CUT". They merged on 12-09, and #7482/#7483 build on them, so the Live Call Agent is in `v6.3.0-edge.4` and will be in 6.3 unless it is reverted. The plan PR #7406 was closed unmerged on 12-11, so the design has no plan doc in `plans/`.

**Done when:**
- The sponsor has decided whether it ships in 6.3.
- If it ships, the design doc is restored to `plans/` (from #7406) and the release notes mention it.

### 2b. `V202612071610` overwrites host permission changes on upgrade

`V202612071610__v6.3.x__Default_Sensitive_RLS_Policies.sql` (#7329) hand-writes about 250 `EntityPermission` INSERTs and 500 UPDATEs, plus about 220 `RowLevelSecurityFilter` writes and 8 `Role` inserts. When a shipped row exists, the UPDATEs reset it unconditionally (for example at line 1695: `SET CanCreate=1, CanRead=1, CanUpdate=1, CanDelete=0, ReadRLSFilterID=NULL…`). On upgrade, a host that customised one of these grants loses the change without warning. The same RLS filters also live in `metadata/`, so they are maintained in two places.

**Done when:**
- The sponsor has decided whether this is intended.
- If it is, the 6.3 upgrade notes list the entities whose shipped grants are reset.
- If not, a new migration plus a guard in future generated policy migrations makes the update skip rows a host changed.

## 3. Open PRs that will break installs or conflict

### 3a. Duplicate migration version

#7451 (draft) adds `V202612082200__v6.3.x__Notification_Messaging_Channel.sql`. `next` already has `V202612082200__v6.3.x__RLS_UEP_Triggers_StringAgg_NVarcharMax.sql`. It also adds `V202612082159` (pg-only), `…2201` and `…2202`.

**Done when** #7451 is renumbered above `next`'s newest migration before it leaves draft.

### 3b. Migration stamps below `next`'s newest (`V202612100305`)

These need renumbering before merge: #6107 (1204), #6297 (1207), #6327 (1105), #6349 (1125), #6878 (1123), #7304 (1208), #7451 (1208) and #7516 (1209).

#7516 is urgent. It restores `spCreateMeetingProvider`, which databases that applied the first version of `V202612091815` no longer have. #7512 later edited that merged migration to remove the stray `DROP`, which does not help databases that had already run it.

**Done when:** #7516 is renumbered and merged, and the other PR authors have been told.

### 3c. Open PRs to rebase or close

- #7340 (concurrency lock through BaseView): 6 of its 8 files were changed by #7405, #7461 and #7476. Rebase.
- #6418 (RLS filter terms with a literal right side): overlaps #7465's post-image gating. Confirm it is still needed, then rebase or close.

## 4. Docs and plans

- Three guides still say the connected-account entity `Save()`/`Delete()` path runs its cleanup "without a wrapping transaction". It now goes through `DisconnectUserConnectedAccounts` in one transaction:
  - `guides/CHIEF_OF_STAFF_GUIDE.md:526`
  - `guides/CHIEF_OF_STAFF_WORK_SURFACES_AND_HOME_THREAD_GUIDE.md:220`
  - `guides/USER_CONNECTED_ACCOUNTS_GUIDE.md:176`
- `plans/mj-core-record-access-framework.md` still reads "Prepared for Sponsor & Architecture Review", although slices 0–4 merged (#7326, #7343, #7359, #7405). Add a status line and progress.
- `plans/metadata-overrides-and-agent-instantiation.md` still reads "Approved … Plan", although slices 0–6 merged. Add a status line and progress.
- Seven files under `plans/comms-v2/` link to `guides/COMMUNICATIONS_V2_GUIDE.md`, which #7584 renamed to `guides/COMMUNICATIONS_GUIDE.md`. Fix the links.
- #7584 renamed exported symbols and environment variables under a `minor` bump. Add a "renamed in 6.3" table to the 6.3 release notes so edge users can follow.

**Done when** each of the above is fixed in one docs PR.

## 5. Typing cleanups (small, one PR)

- `packages/ContentPipeline/engine/src/stages/TagStage.ts:85,164,168` uses `record.Get('Text' | 'Title' | 'Modality')`. Use the typed properties.
- `packages/MJCore/src/generic/databaseProviderBase.ts:1343,3280,3693,4153` uses `auditLog.Set('EntityID', …)`. Use the typed property.
- `packages/AI/Agents/src/agent-types/loop-native-tool-router.ts` has four `as unknown as` casts to `ForEachOperation`, `WhileOperation`, `TaskGraphSpec` and `AgentHandoffRequest`. Parse into those types with a type guard instead.
- `packages/SQLServerDataProvider/src/SQLServerDataProvider.ts` (#7526) adds `parameters: any` and `sql.IResult<any>`. Give them proper types.
- New `as unknown as` casts in `TeamsAdapter.ts` (×3), `MJUserViewEntityServer.server.ts`, `MJRecordChangeEntityServer.server.ts`, `compositeFilter.ts` and `BaseRESTIntegrationConnector.ts`. Replace them where a real type exists.

**Done when** these are gone, each package builds, and each package's tests pass.

## Order

1a and 1b first: they make `next` green and unblock managed PostgreSQL hosts. Then 3b (#7516), the 2a/2b decisions, and 1c. Docs and typing cleanups can go in any order.
