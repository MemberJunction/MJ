import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Hoisted mock variables that can be referenced inside vi.mock factories. mockLogErrorEx is
// hoisted (not an inline vi.fn()) so it survives the vi.resetModules() re-imports the env-var
// tests perform — the mock factory re-runs but keeps handing back this same stable spy.
const { mockRunViewFn, mockEntities, mockLogErrorEx } = vi.hoisted(() => {
    const mockRunViewFn = vi.fn();
    const mockLogErrorEx = vi.fn();
    const mockEntities: Array<{
        Name: string;
        AllowUserSearchAPI: boolean;
        /** Entities searchable purely through a full-text index declare no per-field flags. */
        FullTextSearchEnabled?: boolean;
        Icon?: string;
        Fields: Array<{
            Name: string;
            IncludeInUserSearchAPI: boolean;
            IsNameField: boolean;
            Sequence?: number;
        }>;
        NameField?: { Name: string };
        /** Primary key column(s). Defaults to a single `ID` when omitted (see MockMetadata). */
        PrimaryKeys?: Array<{ Name: string }>;
    }> = [];
    return { mockRunViewFn, mockEntities, mockLogErrorEx };
});

vi.mock('@memberjunction/core', async () => {
    // The real CompositeKey: the provider now builds each result's RecordID from the entity's
    // primary-key metadata through it, and that serialization is what these tests assert on.
    const actual = await vi.importActual<typeof import('@memberjunction/core')>('@memberjunction/core');
    // Entities the tests push without an explicit PrimaryKeys get the common single `ID` key.
    // `HasSearchFields` is derived here rather than written by each test because the real
    // EntityInfo computes it the same way (`_Fields.some(f => f.IncludeInUserSearchAPI)`).
    // Deriving it keeps the double honest: a test that pushes an entity with no searchable
    // field gets the same `false` production would, without having to remember to say so.
    const withDerived = (e: (typeof mockEntities)[number] | undefined) =>
        e
            ? {
                  ...e,
                  PrimaryKeys: e.PrimaryKeys ?? [{ Name: 'ID' }],
                  HasSearchFields: e.Fields.some(f => f.IncludeInUserSearchAPI),
              }
            : undefined;
    const allWithDerived = () => mockEntities.map(e => withDerived(e)!);
    class MockMetadata {
        get Entities() { return allWithDerived(); }
        EntityByName(name: string) { return withDerived(mockEntities.find(e => e.Name === name)); }
        // Multi-provider migration: EntitySearchProvider uses this.ProviderToUse, which falls
        // back to Metadata.Provider. Expose a static Provider that returns the same
        // mockEntities list so the search has a metadata catalog to walk.
        static Provider = {
            get Entities() { return allWithDerived(); },
            EntityByName(name: string) { return withDerived(mockEntities.find(e => e.Name === name)); },
        };
    }
    class MockRunView {
        RunView = mockRunViewFn;
    }
    return {
        Metadata: MockMetadata,
        RunView: MockRunView,
        CompositeKey: actual.CompositeKey,
        LogError: vi.fn(),
        LogStatus: vi.fn(),
        LogErrorEx: mockLogErrorEx,
    };
});

import { EntitySearchProvider } from '../generic/EntitySearchProvider';
import type { UserInfo } from '@memberjunction/core';

/**
 * Creates a minimal mock UserInfo for test usage.
 */
function createMockUser(): UserInfo {
    return {
        ID: 'user-123',
        Name: 'Test User',
        Email: 'test@example.com',
    } as UserInfo;
}

describe('EntitySearchProvider', () => {
    let provider: EntitySearchProvider;
    let contextUser: UserInfo;

    beforeEach(() => {
        provider = new EntitySearchProvider();
        contextUser = createMockUser();
        mockEntities.length = 0;
        mockRunViewFn.mockReset();
    });

    describe('IsAvailable', () => {
        it('should always return true', () => {
            expect(provider.IsAvailable()).toBe(true);
        });
    });

    describe('SourceType', () => {
        it('should be "entity"', () => {
            expect(provider.SourceType).toBe('entity');
        });
    });

    describe('Search', () => {
        it('should return empty array when no searchable entities exist', async () => {
            // No entities with AllowUserSearchAPI=true
            mockEntities.push({
                Name: 'People',
                AllowUserSearchAPI: false,
                Fields: [],
            });

            const results = await provider.Search('test', 10, undefined, contextUser);
            expect(results).toEqual([]);
        });

        // MJ#4581 / MJ#4582 draw a line the fan-out did not: an entity that declares NO
        // IncludeInUserSearchAPI field at all has no search surface, so `UserSearchString`
        // against it is a documented no-op and the provider returns the UNFILTERED table.
        // The scorer then discards every row (matchedFields === 0), so the only thing the
        // round-trip produced was load. Screening here is what stops the query being issued.
        it('does not query an entity that declares no searchable fields', async () => {
            mockEntities.push({
                Name: 'MJ: Employees',
                AllowUserSearchAPI: true,
                Fields: [
                    { Name: 'ID', IncludeInUserSearchAPI: false, IsNameField: false, Sequence: 1 },
                ],
            });

            mockRunViewFn.mockResolvedValue({ Success: true, Results: [] });

            const results = await provider.Search('Kligo', 10, undefined, contextUser);

            expect(mockRunViewFn).not.toHaveBeenCalled();
            expect(results).toEqual([]);
        });

        // A full-text-search entity with no per-field flags is NOT exempted, and the reason is
        // this provider's own scorer: convertResults counts which IncludeInUserSearchAPI fields
        // contain the query, so with none declared every row scores matchedFields === 0 and is
        // dropped. Querying it would buy a per-keystroke round-trip whose results are discarded.
        // FullTextSearchProvider is what covers those entities (SourceType 'fulltext').
        it('does not query a full-text-search entity that declares no per-field search flags', async () => {
            mockEntities.push({
                Name: 'MJ: Content Items',
                AllowUserSearchAPI: true,
                FullTextSearchEnabled: true,
                Fields: [
                    { Name: 'ID', IncludeInUserSearchAPI: false, IsNameField: false, Sequence: 1 },
                ],
            });

            mockRunViewFn.mockResolvedValue({ Success: true, Results: [] });

            const results = await provider.Search('Kligo', 10, undefined, contextUser);

            expect(mockRunViewFn).not.toHaveBeenCalled();
            expect(results).toEqual([]);
        });

        it('a scoped search whose scope names no entity queries nothing — not every searchable entity', async () => {
            mockEntities.push({
                Name: 'People',
                AllowUserSearchAPI: true,
                Fields: [
                    { Name: 'LastName', IncludeInUserSearchAPI: true, IsNameField: true, Sequence: 1 },
                ],
                NameField: { Name: 'LastName' },
            });
            mockRunViewFn.mockResolvedValue({ Success: true, Results: [{ ID: 'rec-1', LastName: 'Kligo' }] });

            const results = await provider.Search('Kligo', 10, undefined, contextUser, { Entities: [] });

            expect(mockRunViewFn).not.toHaveBeenCalled();
            expect(results).toEqual([]);
        });

        it('still queries entities that do declare a searchable field', async () => {
            mockEntities.push({
                Name: 'MJ: Employees',
                AllowUserSearchAPI: true,
                Fields: [
                    { Name: 'ID', IncludeInUserSearchAPI: false, IsNameField: false, Sequence: 1 },
                ],
            });
            mockEntities.push({
                Name: 'People',
                AllowUserSearchAPI: true,
                Fields: [
                    { Name: 'LastName', IncludeInUserSearchAPI: true, IsNameField: true, Sequence: 1 },
                ],
                NameField: { Name: 'LastName' },
            });

            mockRunViewFn.mockResolvedValue({
                Success: true,
                Results: [{ ID: 'rec-1', LastName: 'Kligo' }],
            });

            await provider.Search('Kligo', 10, undefined, contextUser);

            // Exactly one entity was worth querying, and it was the one with a search surface.
            expect(mockRunViewFn).toHaveBeenCalledTimes(1);
            expect(mockRunViewFn).toHaveBeenCalledWith(
                expect.objectContaining({ EntityName: 'People' }),
                contextUser
            );
        });

        it('should call RunView with UserSearchString for searchable entities', async () => {
            mockEntities.push({
                Name: 'People',
                AllowUserSearchAPI: true,
                Fields: [
                    { Name: 'Name', IncludeInUserSearchAPI: true, IsNameField: true, Sequence: 1 },
                ],
                NameField: { Name: 'Name' },
            });

            mockRunViewFn.mockResolvedValue({
                Success: true,
                Results: [{ ID: 'rec-1', Name: 'Test Person' }],
            });

            await provider.Search('Test', 10, undefined, contextUser);

            expect(mockRunViewFn).toHaveBeenCalledWith(
                expect.objectContaining({
                    EntityName: 'People',
                    UserSearchString: 'Test',
                    ResultType: 'simple',
                }),
                contextUser
            );
        });

        it('should score name field matches with a boost (score >= 0.50)', async () => {
            mockEntities.push({
                Name: 'People',
                AllowUserSearchAPI: true,
                Fields: [
                    { Name: 'Name', IncludeInUserSearchAPI: true, IsNameField: true, Sequence: 1 },
                    { Name: 'Email', IncludeInUserSearchAPI: true, IsNameField: false },
                ],
                NameField: { Name: 'Name' },
            });

            mockRunViewFn.mockResolvedValue({
                Success: true,
                Results: [{ ID: 'rec-1', Name: 'Alice Smith', Email: 'other@test.com' }],
            });

            const results = await provider.Search('Alice', 10, undefined, contextUser);

            expect(results).toHaveLength(1);
            // Name field match gets nameBoost of 0.35, so score should be >= 0.50
            expect(results[0].Score).toBeGreaterThanOrEqual(0.50);
        });

        it('should score non-name field matches lower than name field matches', async () => {
            mockEntities.push({
                Name: 'People',
                AllowUserSearchAPI: true,
                Fields: [
                    { Name: 'Name', IncludeInUserSearchAPI: true, IsNameField: true, Sequence: 1 },
                    { Name: 'Email', IncludeInUserSearchAPI: true, IsNameField: false },
                    { Name: 'Notes', IncludeInUserSearchAPI: true, IsNameField: false },
                ],
                NameField: { Name: 'Name' },
            });

            // First call: match in name field
            mockRunViewFn.mockResolvedValueOnce({
                Success: true,
                Results: [{ ID: 'rec-1', Name: 'matching query', Email: 'other@test.com', Notes: 'nothing here' }],
            });

            const nameResults = await provider.Search('matching', 10, undefined, contextUser);

            // Reset and test non-name match
            mockRunViewFn.mockResolvedValueOnce({
                Success: true,
                Results: [{ ID: 'rec-2', Name: 'no match here', Email: 'matching@query.com', Notes: 'nothing here' }],
            });

            const emailResults = await provider.Search('matching', 10, undefined, contextUser);

            expect(nameResults[0].Score).toBeGreaterThan(emailResults[0].Score);
        });

        it('should increase score with more field matches', async () => {
            mockEntities.push({
                Name: 'People',
                AllowUserSearchAPI: true,
                Fields: [
                    { Name: 'Name', IncludeInUserSearchAPI: true, IsNameField: true, Sequence: 1 },
                    { Name: 'Email', IncludeInUserSearchAPI: true, IsNameField: false },
                    { Name: 'Notes', IncludeInUserSearchAPI: true, IsNameField: false },
                ],
                NameField: { Name: 'Name' },
            });

            // Match in one non-name field
            mockRunViewFn.mockResolvedValueOnce({
                Success: true,
                Results: [{ ID: 'rec-1', Name: 'no match', Email: 'test@example.com', Notes: 'nothing' }],
            });

            const oneFieldResults = await provider.Search('test', 10, undefined, contextUser);

            // Match in two non-name fields
            mockRunViewFn.mockResolvedValueOnce({
                Success: true,
                Results: [{ ID: 'rec-2', Name: 'no match', Email: 'test@example.com', Notes: 'test notes' }],
            });

            const twoFieldResults = await provider.Search('test', 10, undefined, contextUser);

            expect(twoFieldResults[0].Score).toBeGreaterThan(oneFieldResults[0].Score);
        });

        it('should drop records where zero searchable fields matched the query (no 0.15 zombie leak)', async () => {
            mockEntities.push({
                Name: 'People',
                AllowUserSearchAPI: true,
                Fields: [
                    { Name: 'Name', IncludeInUserSearchAPI: true, IsNameField: true, Sequence: 1 },
                ],
                NameField: { Name: 'Name' },
            });

            // RunView returns a row that did not actually match the query
            mockRunViewFn.mockResolvedValueOnce({
                Success: true,
                Results: [{ ID: 'rec-1', Name: 'completely unrelated' }],
            });

            const results = await provider.Search('needle', 10, undefined, contextUser);
            expect(results).toHaveLength(0);
        });

        it('should filter by EntityNames when provided', async () => {
            mockEntities.push(
                {
                    Name: 'People',
                    AllowUserSearchAPI: true,
                    Fields: [
                        { Name: 'Name', IncludeInUserSearchAPI: true, IsNameField: true, Sequence: 1 },
                    ],
                    NameField: { Name: 'Name' },
                },
                {
                    Name: 'Companies',
                    AllowUserSearchAPI: true,
                    Fields: [
                        { Name: 'Name', IncludeInUserSearchAPI: true, IsNameField: true, Sequence: 1 },
                    ],
                    NameField: { Name: 'Name' },
                }
            );

            mockRunViewFn.mockResolvedValue({
                Success: true,
                Results: [{ ID: 'rec-1', Name: 'Test' }],
            });

            await provider.Search('Test', 10, { EntityNames: ['People'] }, contextUser);

            // Should only have been called once (for People, not Companies)
            expect(mockRunViewFn).toHaveBeenCalledTimes(1);
            expect(mockRunViewFn).toHaveBeenCalledWith(
                expect.objectContaining({ EntityName: 'People' }),
                contextUser
            );
        });

        it('should handle RunView errors gracefully and return empty array', async () => {
            mockEntities.push({
                Name: 'People',
                AllowUserSearchAPI: true,
                Fields: [
                    { Name: 'Name', IncludeInUserSearchAPI: true, IsNameField: true, Sequence: 1 },
                ],
                NameField: { Name: 'Name' },
            });

            mockRunViewFn.mockResolvedValue({
                Success: false,
                ErrorMessage: 'Database connection failed',
                Results: [],
            });

            const results = await provider.Search('test', 10, undefined, contextUser);
            expect(results).toEqual([]);
        });

        it('should handle RunView throwing an exception gracefully', async () => {
            mockEntities.push({
                Name: 'People',
                AllowUserSearchAPI: true,
                Fields: [
                    { Name: 'Name', IncludeInUserSearchAPI: true, IsNameField: true, Sequence: 1 },
                ],
                NameField: { Name: 'Name' },
            });

            mockRunViewFn.mockRejectedValue(new Error('Network error'));

            const results = await provider.Search('test', 10, undefined, contextUser);
            expect(results).toEqual([]);
        });

        it('should set SourceType to "entity" on all results', async () => {
            mockEntities.push({
                Name: 'People',
                AllowUserSearchAPI: true,
                Fields: [
                    { Name: 'Name', IncludeInUserSearchAPI: true, IsNameField: true, Sequence: 1 },
                ],
                NameField: { Name: 'Name' },
            });

            mockRunViewFn.mockResolvedValue({
                Success: true,
                Results: [{ ID: 'rec-1', Name: 'Alice' }],
            });

            const results = await provider.Search('Alice', 10, undefined, contextUser);
            for (const r of results) {
                expect(r.SourceType).toBe('entity');
            }
        });

        it('should set ResultType to "entity-record" on all results', async () => {
            mockEntities.push({
                Name: 'People',
                AllowUserSearchAPI: true,
                Fields: [
                    { Name: 'Name', IncludeInUserSearchAPI: true, IsNameField: true, Sequence: 1 },
                ],
                NameField: { Name: 'Name' },
            });

            mockRunViewFn.mockResolvedValue({
                Success: true,
                Results: [{ ID: 'rec-1', Name: 'Alice' }],
            });

            const results = await provider.Search('Alice', 10, undefined, contextUser);
            for (const r of results) {
                expect(r.ResultType).toBe('entity-record');
            }
        });

        it('should populate ScoreBreakdown.Entity on results', async () => {
            mockEntities.push({
                Name: 'People',
                AllowUserSearchAPI: true,
                Fields: [
                    { Name: 'Name', IncludeInUserSearchAPI: true, IsNameField: true, Sequence: 1 },
                ],
                NameField: { Name: 'Name' },
            });

            mockRunViewFn.mockResolvedValue({
                Success: true,
                Results: [{ ID: 'rec-1', Name: 'Alice' }],
            });

            const results = await provider.Search('Alice', 10, undefined, contextUser);
            expect(results[0].ScoreBreakdown.Entity).toBeDefined();
            expect(results[0].ScoreBreakdown.Entity).toBe(results[0].Score);
        });

        it('should use heuristic title fields when no IsNameField is set', async () => {
            mockEntities.push({
                Name: 'Documents',
                AllowUserSearchAPI: true,
                Fields: [
                    { Name: 'Title', IncludeInUserSearchAPI: true, IsNameField: false },
                    { Name: 'Body', IncludeInUserSearchAPI: true, IsNameField: false },
                ],
            });

            mockRunViewFn.mockResolvedValue({
                Success: true,
                Results: [{ ID: 'doc-1', Title: 'My Document', Body: 'Some content here' }],
            });

            const results = await provider.Search('document', 10, undefined, contextUser);
            expect(results[0].Title).toBe('My Document');
        });
    });

    /**
     * RecordID is a compact CompositeKey segment built from the entity's REAL primary key
     * column(s) — the bare value for a single-column key, "F1|v1||F2|v2" for a composite one.
     * Reading `record.ID` yielded '' for every entity whose key isn't called ID, and SearchFusion
     * drops empty RecordIDs, so this lane silently contributed nothing for those entities.
     */
    describe('Search — RecordID honors the entity primary key', () => {
        it('uses the value of a single primary key that is not named ID', async () => {
            mockEntities.push({
                Name: 'Individuals',
                AllowUserSearchAPI: true,
                PrimaryKeys: [{ Name: 'individual_id' }],
                Fields: [{ Name: 'Name', IncludeInUserSearchAPI: true, IsNameField: true, Sequence: 1 }],
                NameField: { Name: 'Name' },
            });
            mockRunViewFn.mockResolvedValue({
                Success: true,
                Results: [{ individual_id: 'ind-42', Name: 'Ada Lovelace' }],  // no ID column at all
            });

            const results = await provider.Search('Ada', 10, undefined, contextUser);

            expect(results).toHaveLength(1);
            expect(results[0].RecordID).toBe('ind-42');
            expect(results[0].ID).toBe('ind-42');
        });

        it('emits the full prefixed segment for a composite primary key', async () => {
            mockEntities.push({
                Name: 'Order Lines',
                AllowUserSearchAPI: true,
                PrimaryKeys: [{ Name: 'OrderID' }, { Name: 'LineNo' }],
                Fields: [{ Name: 'Description', IncludeInUserSearchAPI: true, IsNameField: true, Sequence: 1 }],
                NameField: { Name: 'Description' },
            });
            mockRunViewFn.mockResolvedValue({
                Success: true,
                Results: [{ OrderID: 'o1', LineNo: 3, Description: 'Widget' }],
            });

            const results = await provider.Search('Widget', 10, undefined, contextUser);

            expect(results).toHaveLength(1);
            expect(results[0].RecordID).toBe('OrderID|o1||LineNo|3');
        });

        it('still emits the bare value for the common single ID key', async () => {
            mockEntities.push({
                Name: 'People',
                AllowUserSearchAPI: true,
                Fields: [{ Name: 'Name', IncludeInUserSearchAPI: true, IsNameField: true, Sequence: 1 }],
                NameField: { Name: 'Name' },
            });
            mockRunViewFn.mockResolvedValue({ Success: true, Results: [{ ID: 'rec-1', Name: 'Test Person' }] });

            const results = await provider.Search('Test', 10, undefined, contextUser);

            expect(results[0].RecordID).toBe('rec-1');
        });
    });

    /**
     * Tier-1 release-readiness: SQL LIKE wildcard sanitation.
     *
     * The downstream `GenericDatabaseProvider.createViewUserSearchSQL`
     * builds `LIKE '%${input}%'` clauses with only single-quote escaping —
     * unstripped LIKE wildcards (`%`, `_`, `[`, `]`) would either match
     * everything (`Query="%"`) or trigger character-class parsing
     * (`Query="[abc]"`). EntitySearchProvider strips those characters
     * before passing the string to RunView.
     */
    describe('Search — LIKE wildcard sanitation', () => {
        const seedSearchableEntity = (): void => {
            mockEntities.push({
                Name: 'People',
                AllowUserSearchAPI: true,
                Fields: [
                    { Name: 'Name', IncludeInUserSearchAPI: true, IsNameField: true, Sequence: 1 },
                ],
                NameField: { Name: 'Name' },
            });
            mockRunViewFn.mockResolvedValue({ Success: true, Results: [] });
        };

        it('strips lone `%` from the query and returns empty (does not match every row)', async () => {
            seedSearchableEntity();
            await provider.Search('%', 10, undefined, contextUser);
            // Sanitized to empty → short-circuit, no RunView call
            expect(mockRunViewFn).not.toHaveBeenCalled();
        });

        it('strips lone `_` from the query and returns empty', async () => {
            seedSearchableEntity();
            await provider.Search('___', 10, undefined, contextUser);
            expect(mockRunViewFn).not.toHaveBeenCalled();
        });

        it('strips `[` and `]` (LIKE character-class brackets) from the query', async () => {
            seedSearchableEntity();
            await provider.Search('[abc]', 10, undefined, contextUser);
            expect(mockRunViewFn).toHaveBeenCalled();
            const passedSearchString = (mockRunViewFn.mock.calls[0][0] as { UserSearchString: string }).UserSearchString;
            expect(passedSearchString).toBe('abc');
        });

        it('strips embedded `%` from a query while preserving the literal text', async () => {
            seedSearchableEntity();
            await provider.Search('"100% match"', 10, undefined, contextUser);
            const passedSearchString = (mockRunViewFn.mock.calls[0][0] as { UserSearchString: string }).UserSearchString;
            // `%` removed while keeping the quoted literal text intact
            expect(passedSearchString).toBe('"100 match"');
        });

        it('handles a query with all wildcard chars by returning empty', async () => {
            seedSearchableEntity();
            await provider.Search('%_[]%', 10, undefined, contextUser);
            expect(mockRunViewFn).not.toHaveBeenCalled();
        });

        it('does not modify queries without wildcard characters', async () => {
            seedSearchableEntity();
            await provider.Search('"normal query text"', 10, undefined, contextUser);
            const passedSearchString = (mockRunViewFn.mock.calls[0][0] as { UserSearchString: string }).UserSearchString;
            expect(passedSearchString).toBe('"normal query text"');
        });
    });

    /**
     * Bug C3 — minimum term length lowered from 3 to 2 so legitimate short queries
     * ("US", "AI", product codes, initials) are searchable. Single characters remain
     * rejected (a `LIKE '%x%'` fan-out across every entity is a full-DB scan with no
     * relevance). Verified via observable behavior: below-threshold queries short-circuit
     * before any RunView call.
     */
    describe('Search — MIN_TERM_LENGTH boundary (C3)', () => {
        const seedSearchableEntity = (): void => {
            mockEntities.push({
                Name: 'People',
                AllowUserSearchAPI: true,
                Fields: [
                    { Name: 'Name', IncludeInUserSearchAPI: true, IsNameField: true, Sequence: 1 },
                ],
                NameField: { Name: 'Name' },
            });
            mockRunViewFn.mockResolvedValue({ Success: true, Results: [] });
        };

        it('rejects a 1-character query (below threshold) — no RunView call', async () => {
            seedSearchableEntity();
            const results = await provider.Search('U', 10, undefined, contextUser);
            expect(results).toEqual([]);
            expect(mockRunViewFn).not.toHaveBeenCalled();
        });

        it('accepts a 2-character query (at threshold) — issues the RunView', async () => {
            seedSearchableEntity();
            await provider.Search('US', 10, undefined, contextUser);
            expect(mockRunViewFn).toHaveBeenCalledWith(
                expect.objectContaining({ EntityName: 'People', UserSearchString: 'US' }),
                contextUser
            );
        });
    });

    /**
     * Bug C3 — per-entity candidate depth is decoupled from the global `topK` budget.
     * Previously `perEntityLimit = max(3, ceil(topK / entityCount))`, so widening the entity
     * fan-out shrank each entity's slice toward the floor of 3 and real matches beyond row 3
     * were never fetched. Now each entity fetches up to `PerEntityFetchDepth` candidates (but
     * never more than `topK`, since the fused set is capped at `topK` anyway). We assert on the
     * `MaxRows` passed to each per-entity RunView.
     */
    describe('Search — PerEntityFetchDepth decoupling (C3)', () => {
        const seedEntities = (count: number): void => {
            for (let i = 0; i < count; i++) {
                mockEntities.push({
                    Name: `Entity${i}`,
                    AllowUserSearchAPI: true,
                    Fields: [
                        { Name: 'Name', IncludeInUserSearchAPI: true, IsNameField: true, Sequence: 1 },
                    ],
                    NameField: { Name: 'Name' },
                });
            }
            mockRunViewFn.mockResolvedValue({ Success: true, Results: [] });
        };

        const maxRowsFor = (callIndex: number): number =>
            (mockRunViewFn.mock.calls[callIndex][0] as { MaxRows: number }).MaxRows;

        const originalDepth = EntitySearchProvider.PerEntityFetchDepth;
        afterEach(() => {
            EntitySearchProvider.PerEntityFetchDepth = originalDepth;
        });

        it('fetches PerEntityFetchDepth per entity even when topK/entityCount is far smaller', async () => {
            // 5 entities, topK=50: old code → max(3, ceil(50/5)=10) = 10 per entity.
            // New code → min(50, max(15, 10)) = 15 per entity (the fan-out no longer starves entities).
            seedEntities(5);
            await provider.Search('test', 50, undefined, contextUser);

            expect(mockRunViewFn).toHaveBeenCalledTimes(5);
            for (let i = 0; i < 5; i++) {
                expect(maxRowsFor(i)).toBe(15);
            }
        });

        it('never fetches more than topK per entity (small topK caps the depth)', async () => {
            // 5 entities, topK=10: min(10, max(15, ceil(10/5)=2)) = 10. Depth is capped at topK.
            seedEntities(5);
            await provider.Search('test', 10, undefined, contextUser);

            expect(mockRunViewFn).toHaveBeenCalledTimes(5);
            for (let i = 0; i < 5; i++) {
                expect(maxRowsFor(i)).toBe(10);
            }
        });

        it('honors a tuned PerEntityFetchDepth (deployment-adjustable static)', async () => {
            EntitySearchProvider.PerEntityFetchDepth = 30;
            // 5 entities, topK=100: min(100, max(30, ceil(100/5)=20)) = 30.
            seedEntities(5);
            await provider.Search('test', 100, undefined, contextUser);

            for (let i = 0; i < 5; i++) {
                expect(maxRowsFor(i)).toBe(30);
            }
        });
    });

    /**
     * Per-entity hard timeout is a deployment-adjustable public static (PerEntityTimeoutMS).
     * A single slow entity must not hold the whole fan-out hostage: after the timeout its
     * result promise resolves to [] and the other entities' results still land.
     */
    describe('Search — PerEntityTimeoutMS (deployment-adjustable static)', () => {
        const originalTimeout = EntitySearchProvider.PerEntityTimeoutMS;
        afterEach(() => {
            EntitySearchProvider.PerEntityTimeoutMS = originalTimeout;
            vi.useRealTimers();
        });

        it('defaults to 3000ms', () => {
            expect(EntitySearchProvider.PerEntityTimeoutMS).toBe(3000);
        });

        it('drops a slow entity after the tuned timeout while fast entities still land', async () => {
            vi.useFakeTimers();
            EntitySearchProvider.PerEntityTimeoutMS = 3_000;

            const nameField = { Name: 'Name', IncludeInUserSearchAPI: true, IsNameField: true, Sequence: 1 };
            mockEntities.push(
                { Name: 'Fast', AllowUserSearchAPI: true, Fields: [nameField], NameField: { Name: 'Name' } },
                { Name: 'Slow', AllowUserSearchAPI: true, Fields: [nameField], NameField: { Name: 'Name' } },
            );

            mockRunViewFn.mockImplementation((params: { EntityName: string }) => {
                if (params.EntityName === 'Fast') {
                    return Promise.resolve({ Success: true, Results: [{ ID: 'f1', Name: 'Findable' }] });
                }
                // Slow entity: RunView never resolves within the timeout window.
                return new Promise(() => { /* never resolves */ });
            });

            const searchPromise = provider.Search('Find', 10, undefined, contextUser);
            // Advance past PerEntityTimeoutMS so the slow entity's race resolves to [].
            await vi.advanceTimersByTimeAsync(3_000);
            const results = await searchPromise;

            expect(results.map(r => r.EntityName)).toEqual(['Fast']);
        });
    });

    /**
     * Both deployment-adjustable statics also accept a default override from the environment at
     * process start (MJ_SEARCH_PER_ENTITY_FETCH_DEPTH / MJ_SEARCH_PER_ENTITY_TIMEOUT_MS). The
     * override is read once when the module is evaluated, so each case resets the module registry
     * and re-imports the provider with the env var in place.
     */
    describe('env-var default overrides', () => {
        const FETCH_KEY = 'MJ_SEARCH_PER_ENTITY_FETCH_DEPTH';
        const TIMEOUT_KEY = 'MJ_SEARCH_PER_ENTITY_TIMEOUT_MS';
        const originalFetch = process.env[FETCH_KEY];
        const originalTimeout = process.env[TIMEOUT_KEY];

        beforeEach(() => {
            mockLogErrorEx.mockClear();
        });

        afterEach(() => {
            restoreEnv(FETCH_KEY, originalFetch);
            restoreEnv(TIMEOUT_KEY, originalTimeout);
            vi.resetModules();
        });

        async function reimportProvider() {
            vi.resetModules();
            return (await import('../generic/EntitySearchProvider')).EntitySearchProvider;
        }

        it('reads PerEntityFetchDepth from MJ_SEARCH_PER_ENTITY_FETCH_DEPTH', async () => {
            process.env[FETCH_KEY] = '42';
            const Provider = await reimportProvider();
            expect(Provider.PerEntityFetchDepth).toBe(42);
            expect(mockLogErrorEx).not.toHaveBeenCalled();
        });

        it('reads PerEntityTimeoutMS from MJ_SEARCH_PER_ENTITY_TIMEOUT_MS', async () => {
            process.env[TIMEOUT_KEY] = '15000';
            const Provider = await reimportProvider();
            expect(Provider.PerEntityTimeoutMS).toBe(15000);
        });

        it('floors a fractional override', async () => {
            process.env[TIMEOUT_KEY] = '2500.9';
            const Provider = await reimportProvider();
            expect(Provider.PerEntityTimeoutMS).toBe(2500);
        });

        it('falls back to the default for a non-numeric value and warns', async () => {
            process.env[TIMEOUT_KEY] = 'soon';
            const Provider = await reimportProvider();
            expect(Provider.PerEntityTimeoutMS).toBe(3000);
            expect(mockLogErrorEx).toHaveBeenCalledWith(
                expect.objectContaining({ severity: 'warning', message: expect.stringContaining(TIMEOUT_KEY) })
            );
        });

        it('falls back to the default for a non-positive value and warns', async () => {
            process.env[FETCH_KEY] = '0';
            const Provider = await reimportProvider();
            expect(Provider.PerEntityFetchDepth).toBe(15);
            expect(mockLogErrorEx).toHaveBeenCalledWith(
                expect.objectContaining({ severity: 'warning', message: expect.stringContaining(FETCH_KEY) })
            );
        });

        it('falls back to the default when the var is unset — no warning', async () => {
            delete process.env[FETCH_KEY];
            delete process.env[TIMEOUT_KEY];
            const Provider = await reimportProvider();
            expect(Provider.PerEntityFetchDepth).toBe(15);
            expect(Provider.PerEntityTimeoutMS).toBe(3000);
            expect(mockLogErrorEx).not.toHaveBeenCalled();
        });
    });

    describe('multi-word token matching in convertResults', () => {
        it('retains and scores records when multi-word query tokens match across separate fields (token match weighted equally with full match)', async () => {
            mockEntities.push({
                Name: 'Contacts',
                AllowUserSearchAPI: true,
                Fields: [
                    { Name: 'ID', IncludeInUserSearchAPI: false, IsNameField: false, Sequence: 1 },
                    { Name: 'FirstName', IncludeInUserSearchAPI: true, IsNameField: true, Sequence: 2 },
                    { Name: 'LastName', IncludeInUserSearchAPI: true, IsNameField: false, Sequence: 3 },
                ],
                NameField: { Name: 'FirstName' },
            });

            mockRunViewFn.mockResolvedValue({
                Success: true,
                Results: [
                    // Neither field contains the full string "alice smith", but each field matches a token.
                    // By design, a token match counts the same as a full match toward matchedFields (2/2 fields + nameBoost = 0.95).
                    { ID: 'c-1', FirstName: 'Alice', LastName: 'Smith' },
                    // Zero tokens match -> must still be dropped by `if (matchedFields === 0) return null`.
                    { ID: 'c-2', FirstName: 'Bob', LastName: 'Jones' },
                ],
            });

            const results = await provider.Search('Alice Smith', 10, undefined, contextUser);

            expect(results).toHaveLength(1);
            expect(results[0].RecordID).toBe('c-1');
            // Cross-field partial-title match (FirstName is IsNameField, LastName is not):
            // scores in the partial-title cross-field tier (above body matches, strictly below exact title >= 0.95).
            expect(results[0].Score).toBeGreaterThanOrEqual(0.58);
            expect(results[0].Score).toBeLessThan(0.95);
        });

        it('enforces exact-title > title-prefix > title-phrase > title-tokens > body precedence without small-schema inflation', async () => {
            // Wide schema (10 searchable fields) vs narrow schema (2 searchable fields)
            mockEntities.push(
                {
                    Name: 'People',
                    AllowUserSearchAPI: true,
                    NameField: { Name: 'DisplayName' },
                    Fields: [
                        { Name: 'DisplayName', IncludeInUserSearchAPI: true, IsNameField: true, Sequence: 1 },
                        { Name: 'FirstName', IncludeInUserSearchAPI: true, IsNameField: false, Sequence: 2 },
                        { Name: 'LastName', IncludeInUserSearchAPI: true, IsNameField: false, Sequence: 3 },
                        { Name: 'Email', IncludeInUserSearchAPI: true, IsNameField: false, Sequence: 4 },
                        { Name: 'Phone', IncludeInUserSearchAPI: true, IsNameField: false, Sequence: 5 },
                        { Name: 'Company', IncludeInUserSearchAPI: true, IsNameField: false, Sequence: 6 },
                        { Name: 'JobTitle', IncludeInUserSearchAPI: true, IsNameField: false, Sequence: 7 },
                        { Name: 'Department', IncludeInUserSearchAPI: true, IsNameField: false, Sequence: 8 },
                        { Name: 'Location', IncludeInUserSearchAPI: true, IsNameField: false, Sequence: 9 },
                        { Name: 'Notes', IncludeInUserSearchAPI: true, IsNameField: false, Sequence: 10 },
                    ],
                },
                {
                    Name: 'MJ: Inbox Threads',
                    AllowUserSearchAPI: true,
                    Fields: [
                        { Name: 'Subject', IncludeInUserSearchAPI: true, IsNameField: false, Sequence: 1 },
                        { Name: 'Snippet', IncludeInUserSearchAPI: true, IsNameField: false, Sequence: 2 },
                    ],
                }
            );

            mockRunViewFn.mockImplementation(async (params: { EntityName: string }) => {
                if (params.EntityName === 'People') {
                    return {
                        Success: true,
                        Results: [
                            { ID: 'exact', DisplayName: 'Henri Dubois' },
                            { ID: 'prefix', DisplayName: 'Henri Dubois Jr.' },
                            { ID: 'phrase', DisplayName: 'Office of Henri Dubois' },
                            { ID: 'tokens', DisplayName: 'Dubois, Henri' },
                            { ID: 'body', DisplayName: 'Other Contact', Notes: 'Referred by Henri Dubois' },
                        ],
                    };
                }
                return {
                    Success: true,
                    Results: [
                        {
                            ID: 'narrow-thread',
                            Subject: 'Meeting with Henri Dubois',
                            Snippet: 'Henri Dubois sent agenda',
                        },
                    ],
                };
            });

            const results = await provider.Search('henri dubois', 20, undefined, contextUser);
            const scoreOf = (id: string) => results.find(r => r.RecordID === id)?.Score ?? -1;

            expect(scoreOf('exact')).toBeGreaterThanOrEqual(0.98);
            expect(scoreOf('exact')).toBeGreaterThan(scoreOf('prefix'));
            expect(scoreOf('prefix')).toBeGreaterThan(scoreOf('phrase'));
            expect(scoreOf('phrase')).toBeGreaterThan(scoreOf('tokens'));
            expect(scoreOf('tokens')).toBeGreaterThan(scoreOf('body'));
            // Exact match on 10-field People MUST beat phrase match on 2-field Inbox Threads!
            expect(scoreOf('exact')).toBeGreaterThan(scoreOf('narrow-thread'));
            expect(results[0].RecordID).toBe('exact');
        });

        it('keeps a record a quoted one-word query matches (agents quote their searches)', async () => {
            mockEntities.push({
                Name: 'Tasks',
                AllowUserSearchAPI: true,
                Fields: [{ Name: 'Name', IncludeInUserSearchAPI: true, IsNameField: true, Sequence: 1 }],
                NameField: { Name: 'Name' },
            });
            mockRunViewFn.mockResolvedValue({ Success: true, Results: [{ ID: 't-1', Name: 'SOW 2026 Extension' }] });

            const results = await provider.Search('"SOW"', 10, undefined, contextUser);

            expect(results).toHaveLength(1);
            expect(results[0].RecordID).toBe('t-1');
        });

        it('keeps a record whose text holds a quote the query also holds (only a wrapping pair is dropped)', async () => {
            mockEntities.push({
                Name: 'Parts',
                AllowUserSearchAPI: true,
                Fields: [{ Name: 'Name', IncludeInUserSearchAPI: true, IsNameField: true, Sequence: 1 }],
                NameField: { Name: 'Name' },
            });
            mockRunViewFn.mockResolvedValue({ Success: true, Results: [{ ID: 'p-1', Name: '6" pipe fitting' }] });

            const results = await provider.Search('6" pipe', 10, undefined, contextUser);

            expect(results.map(r => r.RecordID)).toEqual(['p-1']);
        });

        it('measures the minimum term length without the quotes: `"a"` is one character', async () => {
            mockEntities.push({
                Name: 'Tasks',
                AllowUserSearchAPI: true,
                Fields: [{ Name: 'Name', IncludeInUserSearchAPI: true, IsNameField: true, Sequence: 1 }],
                NameField: { Name: 'Name' },
            });

            expect(await provider.Search('"a"', 10, undefined, contextUser)).toEqual([]);
            expect(mockRunViewFn).not.toHaveBeenCalled();
        });

        it('matches reversed-order sender names (e.g. "Rivera, Alex") and cross-field Inbox hits via selective-token SQL query + all-token filtering', async () => {
            mockEntities.push({
                Name: 'MJ: Inbox Messages',
                AllowUserSearchAPI: true,
                Fields: [
                    { Name: 'ID', IncludeInUserSearchAPI: false, IsNameField: false, Sequence: 1 },
                    { Name: 'ThreadID', IncludeInUserSearchAPI: false, IsNameField: false, Sequence: 2 },
                    { Name: 'SenderName', IncludeInUserSearchAPI: true, IsNameField: false, Sequence: 3 },
                    { Name: 'SenderAddress', IncludeInUserSearchAPI: true, IsNameField: false, Sequence: 4 },
                    { Name: 'Subject', IncludeInUserSearchAPI: true, IsNameField: false, Sequence: 5 },
                    { Name: 'BodyPlainText', IncludeInUserSearchAPI: true, IsNameField: false, Sequence: 6 },
                ],
            });

            mockRunViewFn.mockResolvedValue({
                Success: true,
                Results: [
                    {
                        ID: 'msg-1',
                        ThreadID: 'thread-1',
                        SenderName: 'Rivera, Alex',
                        SenderAddress: 'arivera@acme.test',
                        Subject: 'Q4 Budget Follow-up',
                        BodyPlainText: 'Hi team, sharing the revised Q4 schedule.',
                    },
                    {
                        // Single-token false positive (only "Rivera", no "Alex") — must be dropped!
                        ID: 'msg-2',
                        ThreadID: 'thread-2',
                        SenderName: 'Rivera, Jordan',
                        SenderAddress: 'jrivera@acme.test',
                        Subject: 'Unrelated Note',
                        BodyPlainText: 'Nothing matching the first name.',
                    },
                ],
            });

            const results = await provider.Search('alex rivera', 10, undefined, contextUser);

            // Selective (longest) token "rivera" issued to RunView, passing contextUser for Zero-Bypass RLS
            expect(mockRunViewFn).toHaveBeenCalledWith(
                expect.objectContaining({
                    EntityName: 'MJ: Inbox Messages',
                    UserSearchString: 'rivera',
                    ResultType: 'simple',
                }),
                contextUser
            );
            expect(results).toHaveLength(1);
            expect(results[0].RecordID).toBe('msg-1');
            expect(results[0].Title).toBe('Q4 Budget Follow-up');
            expect(results[0].RecordName).toBe('Q4 Budget Follow-up');
            expect(results[0].Snippet).toContain('Rivera, Alex');
            expect(results[0].Snippet).toContain('sharing the revised Q4 schedule');
            expect(results[0].Score).toBeGreaterThanOrEqual(0.50);
            expect(JSON.parse(results[0].RawMetadata ?? '{}')).toEqual({ ThreadID: 'thread-1' });
        });

        it('retries with the second token when the primary selective token saturates the candidate window with zero all-token matches', async () => {
            mockEntities.push({
                Name: 'MJ: Inbox Threads',
                AllowUserSearchAPI: true,
                Fields: [
                    { Name: 'ID', IncludeInUserSearchAPI: false, IsNameField: false, Sequence: 1 },
                    { Name: 'Subject', IncludeInUserSearchAPI: true, IsNameField: false, Sequence: 2 },
                    { Name: 'Snippet', IncludeInUserSearchAPI: true, IsNameField: false, Sequence: 3 },
                ],
            });

            // Primary token ("project", length 7) saturates 50 rows with none containing "alpha".
            const saturatedRows = Array.from({ length: 50 }, (_, i) => ({
                ID: `thr-sat-${i}`,
                Subject: `Project Update ${i}`,
                Snippet: 'Generic update without the second keyword',
            }));
            mockRunViewFn
                .mockResolvedValueOnce({ Success: true, Results: saturatedRows })
                .mockResolvedValueOnce({
                    Success: true,
                    Results: [{
                        ID: 'thr-alpha',
                        Subject: 'Alpha Launch Plan',
                        Snippet: 'Kickoff notes for the project milestone.',
                    }],
                });

            const results = await provider.Search('project alpha', 15, undefined, contextUser);

            expect(mockRunViewFn).toHaveBeenCalledTimes(2);
            expect(mockRunViewFn.mock.calls[0][0].UserSearchString).toBe('project');
            expect(mockRunViewFn.mock.calls[1][0].UserSearchString).toBe('alpha');
            expect(results).toHaveLength(1);
            expect(results[0].RecordID).toBe('thr-alpha');
            expect(results[0].Title).toBe('Alpha Launch Plan');
            expect(results[0].Snippet).toBe('Kickoff notes for the project milestone.');
        });

        it('preserves exact-phrase matching when a multi-word query is wrapped in quotes', async () => {
            mockEntities.push({
                Name: 'MJ: Inbox Messages',
                AllowUserSearchAPI: true,
                Fields: [
                    { Name: 'SenderName', IncludeInUserSearchAPI: true, IsNameField: false, Sequence: 1 },
                    { Name: 'Subject', IncludeInUserSearchAPI: true, IsNameField: false, Sequence: 2 },
                ],
            });

            mockRunViewFn.mockResolvedValue({
                Success: true,
                Results: [
                    { ID: 'msg-rev', SenderName: 'Rivera, Alex', Subject: 'Hello' },
                    { ID: 'msg-exact', SenderName: 'Alex Rivera', Subject: 'Hello' },
                ],
            });

            const results = await provider.Search('"Alex Rivera"', 10, undefined, contextUser);

            expect(mockRunViewFn).toHaveBeenCalledWith(
                expect.objectContaining({ UserSearchString: '"Alex Rivera"' }),
                contextUser
            );
            expect(results.map(r => r.RecordID)).toEqual(['msg-exact']);
        });

        it('does not boost reversed-order title tokens on a quoted phrase query when only the body contains the phrase (Opus Finding #10)', async () => {
            mockEntities.push({
                Name: 'MJ: Inbox Messages',
                AllowUserSearchAPI: true,
                Fields: [
                    { Name: 'SenderName', IncludeInUserSearchAPI: true, IsNameField: false, Sequence: 1 },
                    { Name: 'BodyPlainText', IncludeInUserSearchAPI: true, IsNameField: false, Sequence: 2 },
                ],
            });

            mockRunViewFn.mockResolvedValue({
                Success: true,
                Results: [
                    // Title has reversed tokens ("Dubois, Henri"), phrase only appears in body
                    { ID: 'msg-body-phrase', SenderName: 'Dubois, Henri', BodyPlainText: 'Met with Henri Dubois yesterday.' },
                ],
            });

            const results = await provider.Search('"Henri Dubois"', 10, undefined, contextUser);
            expect(results).toHaveLength(1);
            // Must score in the body-phrase tier (<= 0.54), NOT title-all-tokens tier (0.68+)
            expect(results[0].Score).toBeLessThanOrEqual(0.54);
        });

        it('enforces Zero-Bypass RLS by passing the restricted contextUser through every Inbox RunView (never leaks another user\'s rows)', async () => {
            mockEntities.push({
                Name: 'MJ: Inbox Messages',
                AllowUserSearchAPI: true,
                Fields: [
                    { Name: 'SenderName', IncludeInUserSearchAPI: true, IsNameField: false, Sequence: 1 },
                    { Name: 'Subject', IncludeInUserSearchAPI: true, IsNameField: false, Sequence: 2 },
                ],
            });

            const userA = { ID: 'user-a', Name: 'User A', Email: 'a@acme.test' } as UserInfo;
            const userB = { ID: 'user-b', Name: 'User B', Email: 'b@acme.test' } as UserInfo;
            const ownedByUserA = [
                { ID: 'msg-a1', ThreadID: 'thr-a1', OwnerUserID: 'user-a', SenderName: 'Rivera, Alex', Subject: 'Confidential' },
            ];

            // Simulate Zero-Bypass Inbox RLS hook filtering rows strictly by contextUser.ID
            mockRunViewFn.mockImplementation(async (_params: unknown, user?: UserInfo) => ({
                Success: true,
                Results: ownedByUserA.filter(row => row.OwnerUserID === user?.ID),
            }));

            const userAResults = await provider.Search('alex rivera', 10, undefined, userA);
            const userBResults = await provider.Search('alex rivera', 10, undefined, userB);

            expect(userAResults).toHaveLength(1);
            expect(userAResults[0].RecordID).toBe('msg-a1');
            expect(userBResults).toHaveLength(0);
        });
    });
});

/**
 * Fan-out contract — what the entity fan-out must be true of, regardless of HOW it runs.
 *
 * The fan-out is `Promise.all(scoped.map(...))` over every scoped entity. On a tenant with ~117
 * searchable entities that is ~117 simultaneous `LIKE '%term%'` RunViews against one connection
 * pool. They do not error — they QUEUE behind each other, each then exceeds its own
 * `PerEntityTimeoutMS` budget, and the timeout wrapper resolves each to `[]`. The user sees a
 * search that quietly returns nothing while every individual piece of the system reports success.
 *
 * BOUNDING that fan-out, and making a timed-out entity distinguishable from one with no matches,
 * are implemented on the sibling branch `mjc/explorer-stops-misreporting` (a worker pool plus an
 * `Incomplete` marker on each per-entity result). The pin for the bound itself lives with that
 * implementation, because the bound is the only thing it can assert — there is no
 * implementation-agnostic way to state "at most N at once" without naming N.
 *
 * What CAN be stated independently of the scheduling strategy is everything the fan-out must not
 * break while it is being bounded, and that is what this block pins: every scoped entity is
 * actually searched, and the results come back in ENTITY order rather than COMPLETION order. The
 * relevance sort is stable, so insertion order is what breaks ties between equally-scored hits —
 * any rescheduling that appends results as they settle would silently reorder equal-scoring hits.
 * These tests pass against the current `Promise.all` and against a bounded worker pool alike; they
 * were run unmodified against the sibling branch's pool implementation and pass there too.
 */
describe('EntitySearchProvider fan-out concurrency', () => {
    const ENTITY_COUNT = 40;

    let provider: EntitySearchProvider;
    let contextUser: UserInfo;

    /** Peak simultaneous RunView calls observed, and the order calls were issued in. */
    let inFlight: number;
    let peakInFlight: number;
    let callOrder: string[];

    /** Pushes `count` identically-shaped searchable entities named Entity00..Entity(count-1). */
    function pushEntities(count: number): string[] {
        const names: string[] = [];
        for (let i = 0; i < count; i++) {
            const name = `Entity${String(i).padStart(2, '0')}`;
            names.push(name);
            mockEntities.push({
                Name: name,
                AllowUserSearchAPI: true,
                Fields: [{ Name: 'Name', IncludeInUserSearchAPI: true, IsNameField: true, Sequence: 1 }],
                NameField: { Name: 'Name' },
            });
        }
        return names;
    }

    beforeEach(() => {
        provider = new EntitySearchProvider();
        contextUser = createMockUser();
        mockEntities.length = 0;
        mockRunViewFn.mockReset();
        inFlight = 0;
        peakInFlight = 0;
        callOrder = [];

        // Every entity returns exactly ONE hit whose Name contains the query, so every hit scores
        // identically (name-field match on the only searchable field). With all scores equal the
        // relevance sort cannot reorder anything, and the final order IS the fan-out order — which
        // is precisely what a rescheduled fan-out would corrupt.
        //
        // The delays deliberately DESCEND with the entity index, so later entities settle first.
        // An implementation that appended results as they completed — rather than by position —
        // would therefore produce a visibly different order. A fake that settled in request order
        // would have pinned nothing.
        mockRunViewFn.mockImplementation(async (params: { EntityName: string }) => {
            const entityName = params.EntityName;
            callOrder.push(entityName);
            inFlight++;
            peakInFlight = Math.max(peakInFlight, inFlight);
            const index = Number(entityName.replace('Entity', ''));
            await new Promise(resolve => setTimeout(resolve, (ENTITY_COUNT - index) % 5));
            inFlight--;
            return {
                Success: true,
                Results: [{ ID: `${entityName}-rec`, Name: 'Test Widget' }],
            };
        });
    });

    it('searches every scoped entity — none is dropped from the fan-out', async () => {
        const names = pushEntities(ENTITY_COUNT);

        const results = await provider.Search('Widget', 100, undefined, contextUser);

        expect(mockRunViewFn).toHaveBeenCalledTimes(ENTITY_COUNT);
        expect([...callOrder].sort()).toEqual([...names].sort());
        expect(results).toHaveLength(ENTITY_COUNT);
    });

    it('returns results in ENTITY order, not completion order', async () => {
        const names = pushEntities(ENTITY_COUNT);

        const results = await provider.Search('Widget', 100, undefined, contextUser);

        expect(results.map(r => r.EntityName)).toEqual(names);
        expect(new Set(results.map(r => r.Score)).size, 'the fixture holds scores equal on purpose').toBe(1);
    });

    it('runs a small fan-out genuinely in parallel, still in entity order', async () => {
        const names = pushEntities(5);

        const results = await provider.Search('Widget', 100, undefined, contextUser);

        // Five entities is below any plausible concurrency bound, so all five overlap either way.
        // A fully serialized fan-out would show a peak of 1 and fail here.
        expect(peakInFlight).toBe(5);
        expect(results.map(r => r.EntityName)).toEqual(names);
    });

    it('leaves no entity unsearched at the tail of the fan-out', async () => {
        // 16 entities: an exact multiple of the bound the sibling branch applies, which is where a
        // batching loop with an off-by-one bound would silently drop the final group.
        const names = pushEntities(16);

        const results = await provider.Search('Widget', 100, undefined, contextUser);

        expect(mockRunViewFn).toHaveBeenCalledTimes(16);
        expect(results.map(r => r.EntityName)).toEqual(names);
    });
});

/**
 * Restore an env var to a prior value, deleting it when it was previously unset.
 */
function restoreEnv(key: string, priorValue: string | undefined): void {
    if (priorValue === undefined) {
        delete process.env[key];
    } else {
        process.env[key] = priorValue;
    }
}
