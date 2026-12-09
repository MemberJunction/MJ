/**
 * rls-fixture.ts — RLS fixture DISCOVERY (framework-side).
 *
 * Extracted from the rls-isolation check bundle when the bundles moved to the private
 * @memberjunction/integration-test-suite package: IntegrationTestDriver provisions the
 * suite-scoped RlsFixture itself (before dispatching bundles), so discovery must live in
 * the FRAMEWORK, not in content the framework cannot depend on. Pure (no singletons):
 * unit-testable with a mocked provider + synthetic users. The rls-isolation bundle imports
 * these same helpers back from here.
 */
import { EntityPermissionType, IsPostRunViewProtectedEntity } from '@memberjunction/core';
import type { UserInfo, IMetadataProvider, RowLevelSecurityFilterInfo } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import { RlsFixture } from './check';

/**
 * Emails of the purpose-built RLS test users seeded via version-controlled metadata. These
 * principals (users + the "Integration Test: RLS Scoped Reader" role + its entity-permission grant)
 * live in the SIBLING `metadata-optional/integration-test/` root — NOT the default-pushed `metadata/`
 * tree — so they never land in a production DB that only syncs `metadata/`. A/B are each in
 * ONLY that role → genuinely scoped (non-exempt) on SEEDED_RLS_ENTITY; the no-grant user has no
 * roles. Kept in sync with the fixtures by convention (change both together).
 */
export const SEEDED_SCOPED_A_EMAIL = 'it-rls-a@integration.test';
export const SEEDED_SCOPED_B_EMAIL = 'it-rls-b@integration.test';
export const SEEDED_NOGRANT_EMAIL = 'it-nogrant@integration.test';
/** The entity the seeded scoped role grants read on (with the `{{UserID}}` RLS filter). */
export const SEEDED_RLS_ENTITY = 'MJ: AI Agent Runs';
/**
 * The cacheable, always-populated entity the seeded scoped role also grants read on
 * (`Integration Test: Own Rows by UserID` in `metadata-optional/integration-test`).
 * `MJ: AI Agent Runs` has `AllowCaching = false` (sensitive entity), so RunViewCache
 * isolation checks (RLS4 / RLS7) need a cache-eligible seeded entity that is guaranteed
 * to have rows (non-empty `maxUpdatedAt`) on every database.
 */
export const SEEDED_CACHEABLE_RLS_ENTITY = 'MJ: User Roles';
/** The exact command that seeds the RLS principals — printed in every skip-as-pass warning below. */
export const SEED_FIXTURES_COMMAND = 'npx mj sync push --dir=metadata-optional/integration-test';

/** Case-insensitive user-by-email lookup for the seeded fixtures. */
export function FindUserByEmail(users: UserInfo[], email: string): UserInfo | undefined {
    return users.find(u => u.Email?.toLowerCase() === email.toLowerCase());
}

/** @deprecated Use {@link FindUserByEmail}. */
export function findUserByEmail(users: UserInfo[], email: string): UserInfo | undefined {
    return FindUserByEmail(users, email);
}

/** Discover a `{{UserID}}`-scoped RLS filter from the provider (for the token-based checks). */
export function DiscoverTokenFilter(provider: IMetadataProvider): RowLevelSecurityFilterInfo | undefined {
    const filters = provider.RowLevelSecurityFilters ?? [];
    return filters.find(f => f.FilterText?.includes('{{UserID}}'));
}

/** @deprecated Use {@link DiscoverTokenFilter}. */
export function discoverTokenFilter(provider: IMetadataProvider): RowLevelSecurityFilterInfo | undefined {
    return DiscoverTokenFilter(provider);
}

/** Discover the first non-exempt (user, entity) pair — a user with a non-empty Read clause. */
export function DiscoverLivePair(provider: IMetadataProvider, users: UserInfo[]): { User: UserInfo; EntityName: string } | undefined {
    for (const u of users) {
        for (const e of provider.Entities) {
            const clause = e.GetUserRowLevelSecurityWhereClause(u, EntityPermissionType.Read, '');
            if (clause && clause.trim() !== '') {
                return { User: u, EntityName: e.Name };
            }
        }
    }
    return undefined;
}

/** @deprecated Use {@link DiscoverLivePair}. */
export function discoverLivePair(provider: IMetadataProvider, users: UserInfo[]): { User: UserInfo; EntityName: string } | undefined {
    return DiscoverLivePair(provider, users);
}

/**
 * Discover the RLS fixture: a two-user divergent-clause pair PLUS the two independent
 * single-user pieces (TokenFilter, LivePair). Pure (no singletons) so it is unit-testable
 * with a mocked provider + synthetic users. The two-user discovery iterates entities,
 * computes each user's clause once per entity (O(entities × users)), and returns the first
 * entity where two distinct users get different non-empty clauses. TokenFilter/LivePair are
 * attached to every returned fixture regardless of two-user usability, so the single-user
 * checks (RLS1/RLS5) run even when the DB lacks two divergent users.
 */
export function DiscoverRlsFixture(provider: IMetadataProvider, users: UserInfo[]): RlsFixture {
    const distinct = users.filter((u, i) => users.findIndex(o => UUIDsEqual(o.ID, u.ID)) === i);
    const tokenFilter = DiscoverTokenFilter(provider);
    const livePair = DiscoverLivePair(provider, distinct);
    const seededScopedA = FindUserByEmail(users, SEEDED_SCOPED_A_EMAIL);
    const seededScopedB = FindUserByEmail(users, SEEDED_SCOPED_B_EMAIL);
    const seededNoGrant = FindUserByEmail(users, SEEDED_NOGRANT_EMAIL);
    const attach = (fx: Omit<RlsFixture, 'TokenFilter' | 'LivePair' | 'SeededScopedA' | 'SeededScopedB' | 'SeededNoGrant'>): RlsFixture =>
        ({ ...fx, TokenFilter: tokenFilter, LivePair: livePair, SeededScopedA: seededScopedA, SeededScopedB: seededScopedB, SeededNoGrant: seededNoGrant });

    if (distinct.length < 2) {
        return attach({ UserA: users[0], UserB: users[0], EntityName: '', Usable: false, ClauseA: '', ClauseB: '', Reason: 'fewer than two distinct users in the user cache' });
    }

    // Prefer truly cache-eligible entities (AllowCaching !== false, TrustServerCacheCompletely !== false,
    // and not PostRunView-protected) so RunViewCache isolation checks (RLS4 / RLS7) exercise an entity
    // that actually writes cache slots rather than a sensitive or PostRunView-protected entity whose
    // shared RunView caching is deliberately disabled.
    // Within cache-eligible entities, prefer the seeded cacheable entity ('MJ: User Roles' —
    // guaranteed populated on every DB so maxUpdatedAt is non-empty for RLS7's client RunViewCache
    // write) and SEEDED_RLS_ENTITY ('MJ: AI Agent Runs', when still cacheable on older DBs) ahead
    // of arbitrary alphabetically earlier UI-role tables (which may be empty on a clean DB whenever
    // 2+ UI-role users exist in UserCache).
    // Fall back to non-cacheable entities when no cacheable entity yields divergent clauses.
    const isCacheEligible = (e: typeof provider.Entities[number]): boolean =>
        e.AllowCaching !== false &&
        e.TrustServerCacheCompletely !== false &&
        !IsPostRunViewProtectedEntity(e.Name);
    const cacheEligible = provider.Entities.filter(isCacheEligible);
    const entityPasses: ReadonlyArray<readonly typeof provider.Entities[number][]> = [
        cacheEligible.filter(e => e.Name === SEEDED_CACHEABLE_RLS_ENTITY),
        cacheEligible.filter(e => e.Name === SEEDED_RLS_ENTITY),
        cacheEligible.filter(e => e.Name !== SEEDED_CACHEABLE_RLS_ENTITY && e.Name !== SEEDED_RLS_ENTITY),
        provider.Entities.filter(e => !isCacheEligible(e)),
    ];

    for (const entities of entityPasses) {
        for (const entity of entities) {
            // Compute each user's effective Read clause once for this entity; keep non-empty ones.
            const withClause: { user: UserInfo; clause: string }[] = [];
            for (const u of distinct) {
                const clause = entity.GetUserRowLevelSecurityWhereClause(u, EntityPermissionType.Read, '');
                if (clause && clause.trim() !== '') {
                    withClause.push({ user: u, clause });
                }
            }
            if (withClause.length < 2) {
                continue;
            }
            for (let i = 0; i < withClause.length; i++) {
                for (let j = i + 1; j < withClause.length; j++) {
                    if (withClause[i].clause !== withClause[j].clause) {
                        // The clauses travel with the fixture: they are the evidence for `Usable`, and a
                        // client-transport check cannot re-derive them (see RlsFixture.ClauseA).
                        return attach({
                            UserA: withClause[i].user, UserB: withClause[j].user, EntityName: entity.Name, Usable: true,
                            ClauseA: withClause[i].clause, ClauseB: withClause[j].clause,
                        });
                    }
                }
            }
        }
    }
    return attach({ UserA: distinct[0], UserB: distinct[1], EntityName: '', Usable: false, ClauseA: '', ClauseB: '', Reason: 'only RLS-exempt users (no entity yields two distinct non-empty clauses)' });
}

/** @deprecated Use {@link DiscoverRlsFixture}. */
export function discoverRlsFixture(provider: IMetadataProvider, users: UserInfo[]): RlsFixture {
    return DiscoverRlsFixture(provider, users);
}
