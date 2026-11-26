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
import { EntityPermissionType } from '@memberjunction/core';
import type { UserInfo, IMetadataProvider, RowLevelSecurityFilterInfo, EntityInfo } from '@memberjunction/core';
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

/** The first two users with DIFFERENT non-empty Read clauses on this entity, each user's clause computed once. */
function divergentPair(entity: EntityInfo, users: UserInfo[]): { A: { user: UserInfo; clause: string }; B: { user: UserInfo; clause: string } } | undefined {
    const withClause: { user: UserInfo; clause: string }[] = [];
    for (const u of users) {
        const clause = entity.GetUserRowLevelSecurityWhereClause(u, EntityPermissionType.Read, '');
        if (clause && clause.trim() !== '') {
            withClause.push({ user: u, clause });
        }
    }
    for (let i = 0; i < withClause.length; i++) {
        for (let j = i + 1; j < withClause.length; j++) {
            if (withClause[i].clause !== withClause[j].clause) {
                return { A: withClause[i], B: withClause[j] };
            }
        }
    }
    return undefined;
}

/**
 * True when a RunView on this entity can write a RunViewCache slot on BOTH transports: the
 * entity has `AllowCaching` (LocalCacheManager.SetRunViewResult refuses every other entity),
 * trusts the server cache, and is not federated from an external data source. The cache
 * checks (RLS4 on the server, RLS7 on the client) prove that a scoped user's slot is never
 * served to another user, so they need an entity whose reads are cached at all — on any
 * other entity no slot is ever written and the checks fail on their cold-miss precondition.
 */
export function IsRlsCacheEligibleEntity(entity: EntityInfo): boolean {
    return entity.AllowCaching === true && entity.TrustServerCacheCompletely !== false && !entity.ExternalDataSourceID;
}

/**
 * Discover the RLS fixture: a two-user divergent-clause pair PLUS the two independent
 * single-user pieces (TokenFilter, LivePair). Pure (no singletons) so it is unit-testable
 * with a mocked provider + synthetic users. The two-user discovery iterates entities,
 * computes each user's clause once per entity (O(entities × users)), and returns the first
 * entity where two distinct users get different non-empty clauses — preferring one whose
 * reads are cached ({@link IsRlsCacheEligibleEntity}), since the pair feeds the cache-slot
 * checks, and falling back to the first divergent entity (with `CacheEligible: false`) when
 * none is. TokenFilter/LivePair are attached to every returned fixture regardless of two-user
 * usability, so the single-user checks (RLS1/RLS5) run even when the DB lacks two divergent users.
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
        return attach({ UserA: users[0], UserB: users[0], EntityName: '', Usable: false, ClauseA: '', ClauseB: '', CacheEligible: false, Reason: 'fewer than two distinct users in the user cache' });
    }

    // Cache-eligible entities first, then the rest: the first divergent pair in that order wins.
    const ordered = [
        ...provider.Entities.filter(e => IsRlsCacheEligibleEntity(e)),
        ...provider.Entities.filter(e => !IsRlsCacheEligibleEntity(e)),
    ];
    for (const entity of ordered) {
        const pair = divergentPair(entity, distinct);
        if (pair) {
            // The clauses travel with the fixture: they are the evidence for `Usable`, and a
            // client-transport check cannot re-derive them (see RlsFixture.ClauseA).
            return attach({
                UserA: pair.A.user, UserB: pair.B.user, EntityName: entity.Name, Usable: true,
                ClauseA: pair.A.clause, ClauseB: pair.B.clause, CacheEligible: IsRlsCacheEligibleEntity(entity),
            });
        }
    }
    return attach({ UserA: distinct[0], UserB: distinct[1], EntityName: '', Usable: false, ClauseA: '', ClauseB: '', CacheEligible: false, Reason: 'only RLS-exempt users (no entity yields two distinct non-empty clauses)' });
}

/** @deprecated Use {@link DiscoverRlsFixture}. */
export function discoverRlsFixture(provider: IMetadataProvider, users: UserInfo[]): RlsFixture {
    return DiscoverRlsFixture(provider, users);
}
