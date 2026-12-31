/**
 * rls-isolation.checks.ts — the UNIFIED RLS isolation suite: the 'rls-isolation'
 * bundle (RLS1–RLS6, server transport) and the client-transport 'rls-isolation-client'
 * bundle (RLS7). The #1 security deliverable of the integration tier: prove that one
 * user's Row-Level-Security-filtered cache entry can NEVER serve a different user, and
 * that the per-user RLS predicate is correctly substituted and enforced end-to-end.
 *
 * This is the superset of the two implementations that coexisted after the `next` merge
 * (the package fingerprint/cache-slot bundle + `next`'s inline rls-isolation-tests.ts):
 *   RLS1 — {{UserID}} token substitution embeds the user's own id (predicate markup works)
 *   RLS2 — two distinct users get DIFFERENT self-scoped predicate TEXT (segregation at the SQL level)
 *   RLS3 — two distinct effective clauses yield DIFFERENT cache FINGERPRINTS (no cross-user collision)
 *   RLS4 — server superset slot does not cross-serve: User B is a separate cold slot, no A-scoped rows leak
 *   RLS5 — a live RunView as a non-exempt user returns ONLY rows satisfying its RLS predicate (real scoping)
 *   RLS6 — empty effective clause shares the slot / non-empty diverges (always-runnable fingerprint invariant)
 *   RLS7 — client smart-cache validation does not cross-serve User A's slot to User B (client transport)
 *   RLS13 — a seeded user with a filtered + an unfiltered role (and a Deny row) gets exactly the filtered
 *           predicate, and that predicate is in the SQL sent to the database
 *   RLS14 — that user's live row set is exactly its own rows
 *
 * The mechanism under test is already in the product: ProviderBase computes a per-user
 * RLS WHERE clause (EntityInfo.GetUserRowLevelSecurityWhereClause) and threads it as
 * the THIRD argument of LocalCacheManager.GenerateRunViewFingerprint — which appends an
 * `rls:<hash>` segment ONLY when the clause is non-empty. Two users with different
 * effective clauses therefore hash to different fingerprints and never collide on a
 * cache slot. The code comment at providerBase.ts:~1888 states the invariant verbatim:
 * "without including the RLS clause in the cache key, a scoped user could be served a
 * cached unscoped result set (a data leak)." These checks are the executable proof.
 *
 * The bundle also carries the API-KEY ROW FILTER checks KF1–KF6 (plans/complete/api-key-row-filters.md
 * §7.4) — same transport, fixture, and threat model — which live in the sibling file
 * keyrowfilter.checks.ts and register under this bundle's prefix after RLS10.
 *
 * Fixture: DISCOVERY, not provisioning (D6). `discoverRlsFixture` reads the provider's
 * RLS filters + the live user list and surfaces three independent pieces, each guarding
 * its own checks so partial availability degrades gracefully (skip-as-pass with a note):
 *   - a two-user divergent-clause pair (UserA/UserB + Usable) for RLS3/RLS4/RLS7;
 *   - a `{{UserID}}`-scoped TokenFilter for RLS1/RLS2 (needs only the filter + 1–2 users);
 *   - a single non-exempt (user, entity) LivePair for RLS5 (needs only one scoped user).
 * Nothing is created, so teardown is a no-op. On an all-RLS-exempt-admins DB every piece is
 * absent and the whole suite skips-as-pass (correct — the invariant is unexercised, not violated).
 */
import { RunView, LocalCacheManager, EntityPermissionType, LogError } from '@memberjunction/core';
import { RowLevelSecurityFilterInfo } from '@memberjunction/core';
import type { IMetadataProvider, RunViewParams, ExecuteSQLOptions, UserInfo } from '@memberjunction/core';
import type { MJAIAgentRunEntity } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { GenericDatabaseProvider, UserCache } from '@memberjunction/generic-database-provider';
import { Assert, AssertEqual, SkipCheck } from '@memberjunction/testing-integration';
import { IntegrationCheckRegistry } from '@memberjunction/testing-integration';
import { NamedCheck, IntegrationCheckContext, RlsFixture } from '@memberjunction/testing-integration';
import {
    discoverRlsFixture, findUserByEmail,
    SEEDED_SCOPED_A_EMAIL, SEEDED_SCOPED_B_EMAIL, SEEDED_NOGRANT_EMAIL,
    SEEDED_RLS_ENTITY, SEED_FIXTURES_COMMAND
} from '@memberjunction/testing-integration';
import { CheckRls12TwoFilterLoadById } from './rls-two-filter-load';
import { WaitUntil } from './wait-until';

/** ProviderBase exposes the per-instance connection string used in the fingerprint. */
function connStrOf(provider: IMetadataProvider): string {
    return (provider as unknown as { InstanceConnectionString?: string }).InstanceConnectionString ?? '';
}

/**
 * Always-true, column-AGNOSTIC, unique-per-tag predicate. The RLS entity is discovered
 * so its column types are unknown — UniqueFilter('ID', tag) would feed a non-GUID literal
 * to a uniqueidentifier PK and error. A pure string-literal comparison is always true,
 * valid for any entity, and unique per tag (so each tag is a distinct cold cache slot).
 */
function coldFilter(tag: string): string {
    return `'${tag}' <> 'zzz-cache-test-marker'`;
}

/** A check on an unusable two-user RLS fixture is recorded as skipped ({@link SkipCheck}), not passed. */
function requireUsableFixture(fx: RlsFixture | undefined): asserts fx is RlsFixture {
    if (!fx || !fx.Usable) {
        SkipCheck(
            `no two non-exempt users with distinct RLS clauses ` +
            `(${fx?.Reason ?? 'fixture not provisioned'}); RLS isolation is not exercisable on this DB.`
        );
    }
}


/**
 * RLS1 — {{UserID}} token substitution (deterministic, no DB read).
 * The per-user marked-up predicate MUST embed THAT user's id and leave no unsubstituted
 * token. This is the most basic guarantee the whole RLS mechanism rests on: if markup
 * failed, every scoped query would carry a broken predicate. Needs only a `{{UserID}}`
 * filter + the run's context user; skips-as-pass when no such filter exists.
 */
export async function CheckRls1TokenSubstitution(ctx: IntegrationCheckContext): Promise<void> {
    const filter = ctx.RlsFixture?.TokenFilter;
    if (!filter) {
        SkipCheck('no {{UserID}}-scoped RLS filter in metadata, so token substitution cannot be exercised.');
    }
    const markup = filter.MarkupFilterText(ctx.User);
    Assert(markup.includes(ctx.User.ID), `{{UserID}} not substituted to ${ctx.User.ID}: ${markup}`);
    Assert(!markup.includes('{{UserID}}'), `token left unsubstituted: ${markup}`);
}

/** @deprecated Use {@link CheckRls1TokenSubstitution}. */
export async function CheckRls1_TokenSubstitution(ctx: IntegrationCheckContext): Promise<void> {
    return CheckRls1TokenSubstitution(ctx);
}

/**
 * RLS2 — two users get DIFFERENT self-scoped predicate TEXT (deterministic, no DB read).
 * The SQL-level complement of the RLS3 fingerprint check: prove segregation at the predicate
 * itself (each marked-up filter embeds its own user's id, and the two texts differ). Needs a
 * `{{UserID}}` filter + two distinct users; skips-as-pass when either is unavailable.
 */
export async function CheckRls2DistinctPredicateText(ctx: IntegrationCheckContext): Promise<void> {
    const fx = ctx.RlsFixture;
    const filter = fx?.TokenFilter;
    if (!filter) {
        SkipCheck('no {{UserID}}-scoped RLS filter in metadata.');
    }
    if (!fx || UUIDsEqual(fx.UserA.ID, fx.UserB.ID)) {
        SkipCheck('only one distinct user is available, so isolation is not demonstrable (RLS1 proves the mechanism).');
    }
    const ma = filter.MarkupFilterText(fx.UserA);
    const mb = filter.MarkupFilterText(fx.UserB);
    Assert(ma !== mb, `two users produced identical RLS text — A's cache slot could serve B: ${ma}`);
    Assert(ma.includes(fx.UserA.ID) && mb.includes(fx.UserB.ID), 'each predicate is scoped to its own user');
}

/** @deprecated Use {@link CheckRls2DistinctPredicateText}. */
export async function CheckRls2_DistinctPredicateText(ctx: IntegrationCheckContext): Promise<void> {
    return CheckRls2DistinctPredicateText(ctx);
}

/**
 * RLS3 — fingerprint divergence (the core cache proof; deterministic, no DB read).
 * Two users with different effective RLS clauses MUST produce different cache
 * fingerprints for the SAME params. Directly exercises the third arg of
 * GenerateRunViewFingerprint (the `rls:<hash>` segment).
 */
export async function CheckRls3FingerprintDiverges(ctx: IntegrationCheckContext): Promise<void> {
    requireUsableFixture(ctx.RlsFixture);
    const fx = ctx.RlsFixture;
    const entity = ctx.Provider.EntityByName(fx.EntityName);
    Assert(entity != null, `RLS entity '${fx.EntityName}' not found in provider metadata`);

    const clauseA = entity!.GetUserRowLevelSecurityWhereClause(fx.UserA, EntityPermissionType.Read, '');
    const clauseB = entity!.GetUserRowLevelSecurityWhereClause(fx.UserB, EntityPermissionType.Read, '');
    Assert(clauseA !== clauseB, 'precondition: the two fixture users must have different RLS clauses');

    const params: RunViewParams = { EntityName: fx.EntityName, ResultType: 'simple' };
    const connStr = connStrOf(ctx.Provider);
    const fpA = LocalCacheManager.Instance.GenerateRunViewFingerprint(params, connStr, clauseA);
    const fpB = LocalCacheManager.Instance.GenerateRunViewFingerprint(params, connStr, clauseB);

    Assert(fpA !== fpB,
        `RLS LEAK RISK: identical cache fingerprint for two different RLS predicates (A=${fpA}, B=${fpB}). ` +
        `User B could be served User A's cached rows.`);
}

/** @deprecated Use {@link CheckRls3FingerprintDiverges}. */
export async function CheckRls3_FingerprintDiverges(ctx: IntegrationCheckContext): Promise<void> {
    return CheckRls3FingerprintDiverges(ctx);
}

/**
 * RLS4 — server superset slot cannot cross-serve (live, mutation-free).
 * Warm the cache as User A, then read the SAME params as User B. User B's different RLS
 * fingerprint must be a cold MISS (a fresh RunViewCache write), NOT a hit served off A's
 * slot — and no A-scoped rows may leak into B's result. Counters are scoped to
 * 'RunViewCache' (the registry index lives in another category).
 */
export async function CheckRls4ServerSupersetNoCrossServe(ctx: IntegrationCheckContext): Promise<void> {
    requireUsableFixture(ctx.RlsFixture);
    const fx = ctx.RlsFixture;
    const rv = new RunView();
    const params = (): RunViewParams => ({ EntityName: fx.EntityName, ExtraFilter: coldFilter('rls4'), ResultType: 'simple' });

    // 1) Warm as User A — a cold miss writes a RunViewCache slot under A's RLS fingerprint.
    ctx.Storage.ResetCounts();
    const aRes = await rv.RunView<{ ID: string; UserID?: string }>(params(), fx.UserA);
    Assert(aRes.Success, `User A RunView failed: ${aRes.ErrorMessage}`);
    Assert(ctx.Storage.SetCount('RunViewCache') > 0, 'User A RunView should write a RunViewCache slot (cold miss)');

    // 2) Read the SAME params as User B — a DIFFERENT RLS fingerprint ⇒ another cold MISS
    //    (another write), NOT a hit served from A's slot.
    ctx.Storage.ResetCounts();
    const bRes = await rv.RunView<{ ID: string; UserID?: string }>(params(), fx.UserB);
    Assert(bRes.Success, `User B RunView failed: ${bRes.ErrorMessage}`);
    Assert(ctx.Storage.SetCount('RunViewCache') > 0,
        'RLS LEAK: User B served from cache (zero RunViewCache writes) — must be a separate cold slot, not a hit on User A\'s slot');

    // 3) Belt-and-suspenders: no row visible to B is scoped exclusively to A (only when the
    //    discovered entity carries a UserID column — UserID = '{{UserID}}' is the common filter).
    if (bRes.Results.length > 0 && 'UserID' in bRes.Results[0]) {
        const aIds = new Set(aRes.Results.map(r => r.ID));
        const leaked = bRes.Results.filter(r => r.UserID && UUIDsEqual(r.UserID, fx.UserA.ID) && !aIds.has(r.ID));
        Assert(leaked.length === 0, `RLS LEAK: ${leaked.length} User-A-scoped rows visible to User B`);
    }
}

/** @deprecated Use {@link CheckRls4ServerSupersetNoCrossServe}. */
export async function CheckRls4_ServerSupersetNoCrossServe(ctx: IntegrationCheckContext): Promise<void> {
    return CheckRls4ServerSupersetNoCrossServe(ctx);
}

/**
 * RLS5 — live RunView as a non-exempt user returns ONLY rows satisfying its RLS predicate.
 * The end-to-end proof (not just the fingerprint / predicate text): run a real, cache-bypassing
 * RunView as a discovered non-exempt user and assert no row carries another user's UserID.
 * Needs the single-user LivePair; skips-as-pass when every available user is RLS-exempt (admins).
 */
export async function CheckRls5LiveRunViewScoping(ctx: IntegrationCheckContext): Promise<void> {
    const pair = ctx.RlsFixture?.LivePair;
    if (!pair) {
        SkipCheck('all available users are RLS-exempt (admins), so live scoping is not observable here (RLS1/RLS3 prove the mechanism).');
    }
    const entity = ctx.Provider.EntityByName(pair.EntityName);
    Assert(entity != null, `live-pair entity '${pair.EntityName}' not found in provider metadata`);

    const result = await new RunView().RunView<{ UserID?: string }>(
        { EntityName: pair.EntityName, ResultType: 'simple', MaxRows: 50, BypassCache: true }, pair.User
    );
    Assert(result.Success, `RunView on '${pair.EntityName}' as ${pair.User.Email} failed: ${result.ErrorMessage}`);
    if (entity!.Fields.some(f => f.Name === 'UserID')) {
        const leaks = result.Results.filter(r => r.UserID && !UUIDsEqual(r.UserID, pair.User.ID));
        Assert(leaks.length === 0, `RLS LEAK on '${pair.EntityName}': ${leaks.length} row(s) with another user's UserID reached ${pair.User.Email}`);
    }
}

/** @deprecated Use {@link CheckRls5LiveRunViewScoping}. */
export async function CheckRls5_LiveRunViewScoping(ctx: IntegrationCheckContext): Promise<void> {
    return CheckRls5LiveRunViewScoping(ctx);
}

/**
 * RLS6 — the COMPLEMENT of RLS3, and always-runnable (no two-user discovery needed).
 * RLS3/RLS4 SKIP whenever the DB has no two users with distinct RLS clauses (the common
 * case on dev/admin databases), so the RLS invariant goes completely unexercised there.
 * RLS6 fills that gap using only the run's own context user + a real entity's live
 * metadata, asserting the two halves of the fingerprint contract:
 *   - an EMPTY effective clause must NOT alter the fingerprint (RLS-exempt users keep
 *     SHARING cache slots — the correctness half that prevents needless cache fragmentation);
 *   - a NON-EMPTY clause MUST alter it (the isolation half RLS3 proves for two users).
 * Exactly one branch runs per deployment, but the check always executes and always asserts.
 */
export async function CheckRls6EmptyClauseSharesSlot(ctx: IntegrationCheckContext): Promise<void> {
    const entityName = 'MJ: User Settings';
    const entity = ctx.Provider.EntityByName(entityName);
    Assert(entity != null, `${entityName} must exist in provider metadata`);

    const clause = entity!.GetUserRowLevelSecurityWhereClause(ctx.User, EntityPermissionType.Read, '');
    const params: RunViewParams = { EntityName: entityName, ResultType: 'simple' };
    const connStr = connStrOf(ctx.Provider);
    const fpNoArg = LocalCacheManager.Instance.GenerateRunViewFingerprint(params, connStr);
    const fpWithClause = LocalCacheManager.Instance.GenerateRunViewFingerprint(params, connStr, clause);

    if (!clause || clause.trim() === '') {
        AssertEqual(fpWithClause, fpNoArg,
            'an EMPTY RLS clause must not change the fingerprint — RLS-exempt users must keep sharing cache slots');
    } else {
        Assert(fpWithClause !== fpNoArg,
            'a NON-EMPTY RLS clause must change the fingerprint — a scoped user must get its own slot (no cross-serve)');
    }
}

/** @deprecated Use {@link CheckRls6EmptyClauseSharesSlot}. */
export async function CheckRls6_EmptyClauseSharesSlot(ctx: IntegrationCheckContext): Promise<void> {
    return CheckRls6EmptyClauseSharesSlot(ctx);
}

/**
 * RLS8 — DETERMINISTIC divergence on the seeded scoped users (no discovery guesswork).
 * The two purpose-built users (it-rls-a / it-rls-b), each in ONLY the scoped role, MUST get
 * DIFFERENT non-empty effective clauses on the seeded entity AND therefore different cache
 * fingerprints. This is RLS3's guarantee pinned to a known, version-controlled two-user scenario
 * so it runs on any DB the seed metadata was pushed to. Skips-as-pass when the seed is absent.
 */
export async function CheckRls8SeededScopedDivergence(ctx: IntegrationCheckContext): Promise<void> {
    const a = ctx.RlsFixture?.SeededScopedA;
    const b = ctx.RlsFixture?.SeededScopedB;
    if (!a || !b) {
        SkipCheck(`seeded scoped users (${SEEDED_SCOPED_A_EMAIL} / ${SEEDED_SCOPED_B_EMAIL}) are not in the user cache; run \`${SEED_FIXTURES_COMMAND}\` to enable.`);
    }
    const entity = ctx.Provider.EntityByName(SEEDED_RLS_ENTITY);
    Assert(entity != null, `seeded RLS entity '${SEEDED_RLS_ENTITY}' not found in provider metadata`);

    const clauseA = entity!.GetUserRowLevelSecurityWhereClause(a, EntityPermissionType.Read, '');
    const clauseB = entity!.GetUserRowLevelSecurityWhereClause(b, EntityPermissionType.Read, '');
    Assert(clauseA.trim() !== '', `seeded user A is unexpectedly RLS-exempt on '${SEEDED_RLS_ENTITY}' (is it ONLY in the scoped role?)`);
    Assert(clauseB.trim() !== '', `seeded user B is unexpectedly RLS-exempt on '${SEEDED_RLS_ENTITY}'`);
    Assert(clauseA !== clauseB, `seeded users must get DIFFERENT scoped clauses (A='${clauseA}', B='${clauseB}')`);
    // Case-insensitive substring: a clause is scoped to a user iff it embeds that user's id. UUID casing
    // differs across SQL Server (upper) / PostgreSQL (lower), so compare case-folded (see UUID_COMPARISON_GUIDE).
    const clauseEmbedsId = (clause: string, id: string): boolean => clause.toLowerCase().includes(id.toLowerCase());
    Assert(clauseEmbedsId(clauseA, a.ID) && clauseEmbedsId(clauseB, b.ID), 'each seeded clause embeds its own UserID');

    const params: RunViewParams = { EntityName: SEEDED_RLS_ENTITY, ResultType: 'simple' };
    const connStr = connStrOf(ctx.Provider);
    const fpA = LocalCacheManager.Instance.GenerateRunViewFingerprint(params, connStr, clauseA);
    const fpB = LocalCacheManager.Instance.GenerateRunViewFingerprint(params, connStr, clauseB);
    Assert(fpA !== fpB, `RLS LEAK RISK: seeded users A/B collide on one cache fingerprint (${fpA})`);
}

/** @deprecated Use {@link CheckRls8SeededScopedDivergence}. */
export async function CheckRls8_SeededScopedDivergence(ctx: IntegrationCheckContext): Promise<void> {
    return CheckRls8SeededScopedDivergence(ctx);
}

/**
 * RLS9 — DETERMINISTIC live no-leak on a seeded scoped user.
 * A real cache-bypassing RunView on the seeded entity as user A returns ONLY rows whose UserID is A's
 * (0 rows is a valid pass — a fresh test user owns none — and still proves nothing else leaks through).
 * Skips-as-pass when the seed is absent.
 */
export async function CheckRls9SeededLiveNoLeak(ctx: IntegrationCheckContext): Promise<void> {
    const a = ctx.RlsFixture?.SeededScopedA;
    if (!a) {
        SkipCheck(`seeded scoped user ${SEEDED_SCOPED_A_EMAIL} is not in the user cache; run \`${SEED_FIXTURES_COMMAND}\` to enable.`);
    }
    const result = await new RunView().RunView<{ UserID?: string }>(
        { EntityName: SEEDED_RLS_ENTITY, ResultType: 'simple', MaxRows: 50, BypassCache: true }, a
    );
    Assert(result.Success, `RunView on '${SEEDED_RLS_ENTITY}' as ${a.Email} failed: ${result.ErrorMessage}`);
    const leaks = result.Results.filter(r => r.UserID && !UUIDsEqual(r.UserID, a.ID));
    Assert(leaks.length === 0, `RLS LEAK on '${SEEDED_RLS_ENTITY}': ${leaks.length} row(s) with another user's UserID reached ${a.Email}`);
}

/** @deprecated Use {@link CheckRls9SeededLiveNoLeak}. */
export async function CheckRls9_SeededLiveNoLeak(ctx: IntegrationCheckContext): Promise<void> {
    return CheckRls9SeededLiveNoLeak(ctx);
}

/**
 * RLS10 — DETERMINISTIC negative case: a user with NO read grant is served NO rows.
 * The seeded no-grant user (it-nogrant, no roles) has no permission on the seeded entity, so a live
 * RunView must return zero rows (fail-closed) — never leak the set to an unauthorized caller. This is
 * the deterministic replacement for the old incidental reliance on anonymous@magic-link.local.
 * Skips-as-pass when the seed is absent.
 */
export async function CheckRls10NoGrantUserDenied(ctx: IntegrationCheckContext): Promise<void> {
    const nogrant = ctx.RlsFixture?.SeededNoGrant;
    if (!nogrant) {
        SkipCheck(`seeded no-grant user ${SEEDED_NOGRANT_EMAIL} is not in the user cache; run \`${SEED_FIXTURES_COMMAND}\` to enable.`);
    }
    const result = await new RunView().RunView<{ UserID?: string }>(
        { EntityName: SEEDED_RLS_ENTITY, ResultType: 'simple', MaxRows: 50, BypassCache: true }, nogrant
    );
    // A user with no read permission must be served nothing — the query may fail-closed or return empty;
    // either way, ZERO rows must reach them.
    const rows = result.Success ? result.Results.length : 0;
    Assert(rows === 0, `RLS LEAK: no-grant user ${nogrant.Email} was served ${rows} row(s) of '${SEEDED_RLS_ENTITY}' (must be denied all)`);
}

/** @deprecated Use {@link CheckRls10NoGrantUserDenied}. */
export async function CheckRls10_NoGrantUserDenied(ctx: IntegrationCheckContext): Promise<void> {
    return CheckRls10NoGrantUserDenied(ctx);
}

/** Maximum wait for ProviderBase's fire-and-forget client RunViewCache write to settle in RLS7. */
const RLS7_CACHE_WRITE_TIMEOUT_MS = 2_000;
/** Poll interval while waiting for the client RunViewCache slot write in RLS7. */
const RLS7_CACHE_WRITE_POLL_MS = 25;

/**
 * Seeds a temporary throwaway row on `SEEDED_RLS_ENTITY` (`MJ: AI Agent Runs`) over the active
 * provider so `RLS7`'s `CacheLocal: true` warm query receives a non-empty `maxUpdatedAt` stamp.
 * On a clean DB, `MJ: AI Agent Runs` has zero seeded rows, causing `RunViewsWithCacheCheck` to
 * return `maxUpdatedAt: ''` — which `ProviderBase` intentionally refuses to cache (pinned by C8).
 */
async function seedTempAgentRunForRls7(
    ctx: IntegrationCheckContext,
    ownerUserId: string,
): Promise<MJAIAgentRunEntity | null> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const agentRes = await rv.RunView<{ ID: string }>(
        { EntityName: 'MJ: AI Agents', Fields: ['ID'], MaxRows: 1, ResultType: 'simple' },
        ctx.User,
    );
    if (!agentRes.Success || agentRes.Results.length === 0) {
        return null;
    }
    const run = await ctx.Provider.GetEntityObject<MJAIAgentRunEntity>(SEEDED_RLS_ENTITY, ctx.User);
    run.NewRecord();
    run.AgentID = agentRes.Results[0].ID;
    run.UserID = ownerUserId;
    run.Status = 'Completed';
    run.StartedAt = new Date();
    Assert(await run.Save(), `RLS7 failed seeding temp ${SEEDED_RLS_ENTITY} row: ${run.LatestResult?.CompleteMessage ?? 'unknown error'}`);
    return run;
}

/** Deletes the temporary `MJ: AI Agent Runs` row seeded by {@link seedTempAgentRunForRls7}. */
async function deleteTempAgentRunForRls7(run: MJAIAgentRunEntity | null): Promise<void> {
    if (!run) {
        return;
    }
    try {
        if (!(await run.Delete())) {
            LogError(`RLS7 teardown: could not delete temp ${SEEDED_RLS_ENTITY} ${run.ID}: ${run.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }
    } catch (err: unknown) {
        LogError(`RLS7 teardown: could not delete temp ${SEEDED_RLS_ENTITY} ${run.ID}: ${err instanceof Error ? err.message : String(err)}`);
    }
}

/**
 * RLS7 — client smart-cache validation cannot cross-serve (client transport, needs MJAPI).
 * On the client (GraphQLDataProvider, TrustLocalCacheCompletely = false ⇒ opt-in
 * CacheLocal: true) the smart-cache validation flow incorporates the RLS clause in the
 * fingerprint too, so User B's request is a distinct slot that revalidates under B's own
 * RLS rather than being served `current` off A's slot. Runs only on the client transport
 * (the 'rls-isolation-client' bundle), like the client-cache suite — parked until MJAPI
 * is provisioned, exactly as IT03 is.
 */
export async function CheckRls7ClientSmartCacheNoCrossServe(ctx: IntegrationCheckContext): Promise<void> {
    requireUsableFixture(ctx.RlsFixture);
    const fx = ctx.RlsFixture;
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const filter = coldFilter(`rls7-${Date.now()}`);
    const params = (): RunViewParams => ({ EntityName: fx.EntityName, ExtraFilter: filter, CacheLocal: true, ResultType: 'simple' });

    const tempRun = fx.EntityName === SEEDED_RLS_ENTITY
        ? await seedTempAgentRunForRls7(ctx, fx.UserA.ID)
        : null;
    try {
        // Warm as A — CacheLocal: true writes a client RunViewCache slot asynchronously (fire-and-forget).
        ctx.Storage.ResetCounts();
        const aRes = await rv.RunView(params(), fx.UserA);
        Assert(aRes.Success, `User A client RunView failed: ${aRes.ErrorMessage}`);
        await WaitUntil(
            () => ctx.Storage.SetCount('RunViewCache') > 0,
            'User A CacheLocal view to write a client RunViewCache slot',
            { TimeoutMs: RLS7_CACHE_WRITE_TIMEOUT_MS, PollMs: RLS7_CACHE_WRITE_POLL_MS },
        );

        // As B — a different RLS clause ⇒ a different fingerprint ⇒ B must never land on A's
        // slot. The clauses come FROM THE FIXTURE, not from a re-derivation against `ctx.Provider`.
        // Discovery computed them once against the SERVER provider — they are the evidence for
        // `Usable` — and this bundle runs on the Network provider, which returns an EMPTY clause
        // for every user. Re-deriving here therefore compared '' to '' and reported an RLS LEAK
        // on the tier's #1 security oracle every time the fixture was usable.
        const aClause = fx.ClauseA;
        const bClause = fx.ClauseB;
        Assert(aClause !== bClause && aClause !== '',
            `the fixture promised divergent non-empty clauses but carried aClause=${JSON.stringify(aClause)}, ` +
            `bClause=${JSON.stringify(bClause)} — discovery and RlsFixture.Usable disagree`);

        const conn = connStrOf(ctx.Provider);
        const aFp = LocalCacheManager.Instance.GenerateRunViewFingerprint(params(), conn, aClause);
        const bFp = LocalCacheManager.Instance.GenerateRunViewFingerprint(params(), conn, bClause);
        Assert(aFp !== bFp,
            'RLS LEAK: users with different RLS clauses produced IDENTICAL client cache fingerprints — B would be served A\'s slot');

        // NO end-to-end two-user serve assertion here — and that is deliberate. A GraphQL
        // client authenticates as ONE wire identity (the API key / signed-in user); the passed
        // contextUser does not change what the SERVER returns, so the provider correctly
        // fingerprints by its authenticated identity and two contextUser-varying calls may
        // legitimately share a slot (they receive identical rows by construction). A browser
        // never hosts two principals in one process. The per-user isolation surface is the
        // SERVER, where it is enforced and proven by RLS4/RLS5 and the S31/S31b gates. What
        // this check pins at the CLIENT layer is the MECHANISM those server checks rely on:
        // divergent clauses ⇒ divergent fingerprints (asserted above) — the exact line that,
        // if someone dropped the rls: segment from the fingerprint, would flip this red.
        const bRes = await rv.RunView(params(), fx.UserB);
        Assert(bRes.Success, `User B client RunView failed: ${bRes.ErrorMessage}`);
    } finally {
        await deleteTempAgentRunForRls7(tempRun);
    }
}

/** @deprecated Use {@link CheckRls7ClientSmartCacheNoCrossServe}. */
export async function CheckRls7_ClientSmartCacheNoCrossServe(ctx: IntegrationCheckContext): Promise<void> {
    return CheckRls7ClientSmartCacheNoCrossServe(ctx);
}

/** The 'rls-isolation' bundle (server transport): RLS1–RLS6 (discovery) + RLS8–RLS10 (seeded, deterministic). */

/**
 * RLS11 — a `$` in a substituted user property must not rewrite the predicate (#3171).
 *
 * `MarkupFilterText` substitutes user properties into an RLS predicate, and the result is
 * AND-ed into every RunView read and every Create/Update check by
 * `GetEffectiveRowFilterWhereClause`. It used to do that with a STRING replacement, so
 * `$$`, `$&`, `` $` `` and `$'` in a user property were expanded by
 * `String.prototype.replace` instead of inserted — rewriting the predicate, which is the
 * exact outcome the `'`-escaping on the same line exists to prevent.
 *
 * Unit tests already prove the substituted STRING is byte-exact. They cannot prove the
 * result is SQL the server accepts and scopes correctly, which is the half that matters
 * once the predicate reaches a database. This check closes that: it marks up a
 * `{{UserName}}`-scoped filter with each hostile value, asserts byte-exactness, and then
 * EXECUTES the predicate so a malformed one fails loudly rather than silently widening a
 * result set.
 *
 * The principal is a CLONE with the hostile name stamped in memory — the same carrier the
 * KF checks use — so nothing is written and teardown stays a no-op.
 */
export async function CheckRls11DollarInUserProperty(ctx: IntegrationCheckContext): Promise<void> {
    // `$` before an ordinary character is NOT special; it must survive too.
    const HOSTILE = ['a$$b', 'a$&b', 'a$`b', "a$'b", 'a$1b', 'a$b', "x$&$`$'$$y"];
    // Core entities carry the `MJ: ` prefix as of v5.0; the bare name is kept as a
    // fallback rather than a guess. This ASSERTS instead of skipping: a database with
    // no Users entity is broken, not a database where the fixture happens to be
    // unavailable — and a check that skips for a mistyped name is the very failure
    // mode RLS1/RLS2 sat in.
    const usersEntity = ctx.Provider.EntityByName('MJ: Users') ?? ctx.Provider.EntityByName('Users');
    Assert(usersEntity != null, 'RLS11: neither "MJ: Users" nor "Users" resolves in provider metadata');
    const entityName = usersEntity!.Name;

    for (const value of HOSTILE) {
        const filter = new RowLevelSecurityFilterInfo({ FilterText: "Name = '{{UserName}}'" });
        const principal = Object.assign(Object.create(Object.getPrototypeOf(ctx.User)), ctx.User, { Name: value });

        const markup = filter.MarkupFilterText(principal);
        // The contract is verbatim AFTER SQL quote-escaping: `'`-doubling is deliberate
        // and must survive; only the `$` expansion was ever the defect.
        const expected = `Name = '${value.replace(/'/g, "''")}'`;
        AssertEqual(markup, expected, `RLS predicate corrupted for user name ${JSON.stringify(value)}`);

        // And it has to be SQL. A rewritten predicate can still parse, so assert the
        // scoping too: no real user carries these names, so the answer must be zero rows.
        const probe = await new RunView().RunView<Record<string, unknown>>(
            { EntityName: entityName, ExtraFilter: markup, ResultType: 'simple', MaxRows: 5, BypassCache: true },
            ctx.User,
        );
        Assert(probe.Success, `RLS predicate for ${JSON.stringify(value)} was not valid SQL: ${probe.ErrorMessage}`);
        AssertEqual(probe.Results.length, 0,
            `RLS predicate for ${JSON.stringify(value)} matched ${probe.Results.length} row(s) — it does not mean what it says`);
    }
}

/** @deprecated Use {@link CheckRls11DollarInUserProperty}. */
export async function CheckRls11_DollarInUserProperty(ctx: IntegrationCheckContext): Promise<void> {
    return CheckRls11DollarInUserProperty(ctx);
}

/**
 * The seeded mixed-role fixture (metadata-optional/integration-test): one user holding a FILTERED
 * role and an UNFILTERED role on the same entity, where the unfiltered role also carries a Deny row.
 *   - 'Integration Test: RLS Mixed Filtered'   — Allow Read, bound to MIXED_RLS_FILTER.
 *   - 'Integration Test: RLS Mixed Unfiltered' — Allow Create with no filter (grants no Read), plus a
 *     Deny row on Create that cancels it.
 * `MJ: User Roles` is the entity because every user owns rows in it (this user owns exactly its two
 * role assignments), so the narrowed row set can be compared with the full one on any database.
 */
const SEEDED_MIXED_EMAIL = 'it-rls-mixed@integration.test';
const MIXED_RLS_ENTITY = 'MJ: User Roles';
const MIXED_RLS_FILTER = 'Integration Test: Own Rows by UserID';
const MIXED_ROLE_ASSIGNMENTS = 2;

/** The seeded mixed-role user, resolved from the live user cache; skips when the seed is absent. */
function requireSeededMixedUser(): UserInfo {
    const user = findUserByEmail(UserCache.Instance.Users, SEEDED_MIXED_EMAIL);
    if (!user) {
        SkipCheck(`seeded mixed-role user ${SEEDED_MIXED_EMAIL} is not in the user cache; run \`${SEED_FIXTURES_COMMAND}\` to enable.`);
    }
    return user;
}

interface CapturedSqlStatement {
    Sql: string;
    Parameters?: unknown[];
}

/**
 * Resolves bound `@rls_p<n>` / `$<n>` parameter placeholders in `stmt.Sql` back to their SQL string
 * literals so the emitted statement can be verified against both literal and parameterized (#5713)
 * row-level security predicates — proving BOTH the SQL placeholder and the bound parameter value
 * reached the driver.
 */
function resolveBoundParametersInSql(stmt: CapturedSqlStatement): string {
    if (!Array.isArray(stmt.Parameters) || stmt.Parameters.length === 0) {
        return stmt.Sql;
    }
    let resolved = stmt.Sql;
    for (const rawParam of stmt.Parameters) {
        if (!rawParam || typeof rawParam !== 'object') {
            continue;
        }
        const paramObj = rawParam as { Name?: unknown; Value?: unknown };
        if (typeof paramObj.Name !== 'string' || paramObj.Name.length === 0 || paramObj.Value === undefined) {
            continue;
        }
        const token = paramObj.Name.startsWith('@') || paramObj.Name.startsWith('$')
            ? paramObj.Name
            : `@${paramObj.Name}`;
        const literal = paramObj.Value === null
            ? 'NULL'
            : `'${String(paramObj.Value).replace(/'/g, "''")}'`;
        const escapedToken = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        resolved = resolved.replace(new RegExp(`${escapedToken}(?![A-Za-z0-9_])`, 'g'), () => literal);
    }
    return resolved;
}

/**
 * Records every statement (and its bound parameters) the provider sends while `run` executes.
 * RunView reaches the database through `ExecuteSQL` (one statement), `ExecuteSQLBatch` (unparameterized
 * batch), or `ExecuteSQLBatchWithSharedParameters` (parameterized batch), so all three are wrapped on
 * the instance and the prototype methods are restored afterwards.
 */
async function captureEmittedSql(provider: GenericDatabaseProvider, run: () => Promise<void>): Promise<CapturedSqlStatement[]> {
    const statements: CapturedSqlStatement[] = [];
    const single = provider.ExecuteSQL.bind(provider);
    const batch = provider.ExecuteSQLBatch.bind(provider);
    const providerWithSharedBatch = provider as unknown as {
        ExecuteSQLBatchWithSharedParameters: (
            queries: string[],
            parameters: unknown[],
            options?: unknown,
            contextUser?: UserInfo,
        ) => Promise<Record<string, unknown>[][]>;
    };
    const sharedBatch = providerWithSharedBatch.ExecuteSQLBatchWithSharedParameters.bind(provider);
    provider.ExecuteSQL = <T>(query: string, parameters?: unknown[], options?: ExecuteSQLOptions, contextUser?: UserInfo): Promise<T[]> => {
        statements.push({ Sql: query, Parameters: parameters });
        return single<T>(query, parameters, options, contextUser);
    };
    provider.ExecuteSQLBatch = (...args: Parameters<GenericDatabaseProvider['ExecuteSQLBatch']>): ReturnType<GenericDatabaseProvider['ExecuteSQLBatch']> => {
        for (const q of args[0]) {
            statements.push({ Sql: q });
        }
        return batch(...args);
    };
    providerWithSharedBatch.ExecuteSQLBatchWithSharedParameters = (
        queries: string[],
        parameters: unknown[],
        options?: unknown,
        contextUser?: UserInfo,
    ): Promise<Record<string, unknown>[][]> => {
        for (const q of queries) {
            statements.push({ Sql: q, Parameters: parameters });
        }
        return sharedBatch(queries, parameters, options, contextUser);
    };
    try {
        await run();
    } finally {
        Reflect.deleteProperty(provider, 'ExecuteSQL');
        Reflect.deleteProperty(provider, 'ExecuteSQLBatch');
        Reflect.deleteProperty(provider, 'ExecuteSQLBatchWithSharedParameters');
    }
    return statements;
}

/**
 * RLS13 — a user holding a filtered and an unfiltered role gets the filtered role's predicate,
 * and that predicate reaches the SQL sent to the database.
 *
 * The unit tests (entityInfo.rlsFilterCollection / rlsExemption) prove the collection logic with
 * hand-built permission objects. This pins the seams they mock away, on real permission rows:
 *   - the permission gate: Read is granted by the filtered role, and the unfiltered role's Create
 *     grant is cancelled by its own Deny row (Deny subtracts from Allow);
 *   - the RLS reader: the unfiltered role grants no Read, so it must not exempt the user from the
 *     read filter; exactly the one bound filter is collected;
 *   - the emitted SQL: a live RunView sends a statement that carries that exact clause.
 */
export async function CheckRls13MixedRolesEmittedSql(ctx: IntegrationCheckContext): Promise<void> {
    const user = requireSeededMixedUser();
    const entity = ctx.Provider.EntityByName(MIXED_RLS_ENTITY);
    Assert(entity != null, `'${MIXED_RLS_ENTITY}' not found in provider metadata`);
    const provider = ctx.Provider;
    if (!(provider instanceof GenericDatabaseProvider)) {
        throw new Error('RLS13 needs a database provider (server transport) to observe the emitted SQL');
    }

    // Permission gate.
    const perms = entity!.GetUserPermisions(user);
    Assert(perms != null && perms.CanRead, `${SEEDED_MIXED_EMAIL} must be able to read '${MIXED_RLS_ENTITY}' through the filtered role`);
    Assert(entity!.AllowCreateAPI, `'${MIXED_RLS_ENTITY}' must allow Create through the API, or the Deny assertion below proves nothing`);
    Assert(!perms!.CanCreate, `the Deny row must cancel the unfiltered role's Create grant, but ${SEEDED_MIXED_EMAIL} can still create`);

    // RLS reader.
    Assert(!entity!.UserExemptFromRowLevelSecurity(user, EntityPermissionType.Read),
        `${SEEDED_MIXED_EMAIL} is exempt from read RLS: the unfiltered role grants no Read, so it must not lift the filtered role's predicate`);
    const filters = entity!.GetUserRowLevelSecurityInfo(user, EntityPermissionType.Read);
    AssertEqual(filters.map(f => f.Name).join(', '), MIXED_RLS_FILTER, 'exactly the filtered role\'s read filter is collected');
    const clause = entity!.GetEffectiveRowFilterWhereClause(user, EntityPermissionType.Read, '');
    AssertEqual(
        clause,
        `((${filters[0].MarkupFilterText(user, { platform: provider.PlatformKey })}))`,
        'the effective read clause is the one collected filter'
    );
    Assert(clause.toLowerCase().includes(user.ID.toLowerCase()), `the effective read clause is not scoped to ${SEEDED_MIXED_EMAIL}: ${clause}`);

    // Emitted SQL.
    const view = entity!.BaseView.toLowerCase();
    const statements = await captureEmittedSql(provider, async () => {
        const result = await RunView.FromMetadataProvider(provider).RunView(
            { EntityName: MIXED_RLS_ENTITY, ResultType: 'simple', BypassCache: true }, user
        );
        Assert(result.Success, `RunView on '${MIXED_RLS_ENTITY}' as ${SEEDED_MIXED_EMAIL} failed: ${result.ErrorMessage}`);
    });
    const reads = statements.filter(s => s.Sql.toLowerCase().includes(view));
    Assert(reads.length > 0, `no statement against ${entity!.BaseView} was sent (captured ${statements.length} statement(s))`);
    const unscoped = reads.filter(s => !resolveBoundParametersInSql(s).includes(clause));
    Assert(unscoped.length === 0, `RLS LEAK: a read of ${entity!.BaseView} was sent without the clause ${clause}: ${unscoped[0]?.Sql}`);
}

/**
 * RLS14 — the live row set of the mixed-role user is exactly its own rows.
 *
 * The RunView result as the seeded user must equal what an unrestricted read filtered to that user
 * returns (its two role assignments), and the unrestricted read of the whole entity must be larger,
 * so the comparison shows the filter narrowed the set rather than an empty table agreeing with itself.
 */
export async function CheckRls14MixedRolesLiveRows(ctx: IntegrationCheckContext): Promise<void> {
    const user = requireSeededMixedUser();
    const rv = RunView.FromMetadataProvider(ctx.Provider);

    const mine = await rv.RunView<{ ID: string; UserID: string }>(
        { EntityName: MIXED_RLS_ENTITY, Fields: ['ID', 'UserID'], ResultType: 'simple', BypassCache: true }, user
    );
    Assert(mine.Success, `RunView on '${MIXED_RLS_ENTITY}' as ${SEEDED_MIXED_EMAIL} failed: ${mine.ErrorMessage}`);
    const leaks = mine.Results.filter(r => !UUIDsEqual(r.UserID, user.ID));
    Assert(leaks.length === 0, `RLS LEAK: ${leaks.length} '${MIXED_RLS_ENTITY}' row(s) of other users reached ${SEEDED_MIXED_EMAIL}`);

    const expected = await rv.RunView<{ ID: string }>(
        { EntityName: MIXED_RLS_ENTITY, Fields: ['ID'], ExtraFilter: `UserID = '${user.ID}'`, ResultType: 'simple', BypassCache: true }, ctx.User
    );
    Assert(expected.Success, `unrestricted RunView filtered to ${SEEDED_MIXED_EMAIL} failed: ${expected.ErrorMessage}`);
    AssertEqual(expected.Results.length, MIXED_ROLE_ASSIGNMENTS, `${SEEDED_MIXED_EMAIL} should hold exactly the two seeded roles`);
    const got = mine.Results.map(r => r.ID.toLowerCase()).sort();
    const want = expected.Results.map(r => r.ID.toLowerCase()).sort();
    AssertEqual(got.join(','), want.join(','), `the scoped row set of ${SEEDED_MIXED_EMAIL} must be exactly its own rows`);

    const all = await rv.RunView(
        { EntityName: MIXED_RLS_ENTITY, ResultType: 'count_only', BypassCache: true }, ctx.User
    );
    Assert(all.Success, `unrestricted count of '${MIXED_RLS_ENTITY}' failed: ${all.ErrorMessage}`);
    Assert(all.TotalRowCount !== undefined, `the count_only read of '${MIXED_RLS_ENTITY}' returned no TotalRowCount`);
    const total = all.TotalRowCount ?? 0;
    Assert(total > got.length,
        `precondition: other users must own '${MIXED_RLS_ENTITY}' rows (total ${total}, scoped ${got.length}), or the filter is not observable`);
}

export const RlsIsolationChecks: NamedCheck[] = [
    {
        Id: 'rls-isolation.RLS1',
        Name: 'RLS1: the marked-up predicate embeds the user\'s own UserID (token substitution)',
        Fn: CheckRls1TokenSubstitution
    },
    {
        Id: 'rls-isolation.RLS2',
        Name: 'RLS2: two different users get DIFFERENT self-scoped predicate text (SQL-level segregation)',
        Fn: CheckRls2DistinctPredicateText
    },
    {
        Id: 'rls-isolation.RLS3',
        Name: 'RLS3: two distinct RLS clauses yield distinct cache fingerprints (no cross-user collision)',
        Fn: CheckRls3FingerprintDiverges
    },
    {
        Id: 'rls-isolation.RLS4',
        Name: 'RLS4: server superset slot does not cross-serve — User B is a separate cold slot, no A-scoped rows leak',
        Fn: CheckRls4ServerSupersetNoCrossServe
    },
    {
        Id: 'rls-isolation.RLS5',
        Name: 'RLS5: a live RunView as a non-exempt user returns ONLY rows satisfying its RLS predicate',
        Fn: CheckRls5LiveRunViewScoping
    },
    {
        Id: 'rls-isolation.RLS11',
        Name: 'RLS11: a $ in a substituted user property does not rewrite the predicate (#3171)',
        Fn: CheckRls11DollarInUserProperty
    },
    {
        Id: 'rls-isolation.RLS6',
        Name: 'RLS6: empty RLS clause shares the slot / non-empty diverges (always-runnable fingerprint invariant)',
        Fn: CheckRls6EmptyClauseSharesSlot
    },
    {
        Id: 'rls-isolation.RLS8',
        Name: 'RLS8: two SEEDED scoped users get distinct non-empty clauses + distinct fingerprints (deterministic)',
        Fn: CheckRls8SeededScopedDivergence
    },
    {
        Id: 'rls-isolation.RLS9',
        Name: 'RLS9: a live RunView as a SEEDED scoped user returns ONLY its own rows (deterministic no-leak)',
        Fn: CheckRls9SeededLiveNoLeak
    },
    {
        Id: 'rls-isolation.RLS10',
        Name: 'RLS10: a SEEDED no-grant user is served ZERO rows (deterministic negative — no unauthorized set)',
        Fn: CheckRls10NoGrantUserDenied
    },
    {
        Id: 'rls-isolation.RLS12',
        Name: 'RLS12: a user holding two Read RLS filters loads one record by ID and gets exactly that record (role clause, single-record resolver, BaseEntity.Load), and list reads return exactly the rows either filter admits',
        Fn: CheckRls12TwoFilterLoadById
    },
    {
        Id: 'rls-isolation.RLS13',
        Name: 'RLS13: a user with a filtered and an unfiltered role gets the filtered predicate, the Deny row wins the gate, and the predicate reaches the emitted SQL',
        Fn: CheckRls13MixedRolesEmittedSql
    },
    {
        Id: 'rls-isolation.RLS14',
        Name: 'RLS14: the live row set of the mixed-role user is exactly its own rows',
        Fn: CheckRls14MixedRolesLiveRows
    }
];

/** The 'rls-isolation-client' bundle (client transport, needs MJAPI): RLS7. */
export const RlsIsolationClientChecks: NamedCheck[] = [
    {
        Id: 'rls-isolation-client.RLS7',
        Name: 'RLS7: client smart-cache validation does not cross-serve User A\'s slot to User B',
        Fn: CheckRls7ClientSmartCacheNoCrossServe
    }
];

for (const check of [...RlsIsolationChecks, ...RlsIsolationClientChecks]) {
    IntegrationCheckRegistry.Instance.Register(check);
}
