import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
    ScopeDimensionResolver,
    ScopeDimensionResolverBase,
    ScopeDimensionError,
    IsStrictISODate,
    RegisterSearchContextPinningHook,
    ClearSearchContextPinningHooks,
    ApplySearchContextPinningHooks,
} from '../generic/ScopeDimensionResolver';
import {
    FindUnquotedFreetextInterpolations,
    AssertNoUnquotedFreetextInFilterTemplate,
} from '../generic/ScopeValueEscaper';
import { RenderScopeTemplate, RenderScopeJsonTemplate } from '../generic/ScopeTemplateRenderer';
import { SearchEngine } from '../generic/SearchEngine';
import { BaseSearchProvider } from '../generic/ISearchProvider';
import type { MJSearchScopeEntity } from '@memberjunction/core-entities';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type {
    ScopeSearchContextConfig,
    SearchContext,
    SearchResultItem,
    SearchStreamEvent,
} from '../generic/search.types';

const USER = { ID: 'B1000000-0000-4000-8000-000000000001', Name: 'Alice', Email: 'alice@example.com' } as UserInfo;
const READER = { ID: 'B1000000-0000-4000-8000-000000000002', Name: 'Bob', Email: 'bob@example.com', UserRoles: [] } as unknown as UserInfo;
const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';

const scopeWith = (config: ScopeSearchContextConfig | null): MJSearchScopeEntity =>
    ({
        ID: 'scope-sec08',
        Name: 'SEC-08 Scope',
        SearchContextConfig: config ? JSON.stringify(config) : null,
    }) as MJSearchScopeEntity;

function makeItem(id: string, sourceType: SearchResultItem['SourceType']): SearchResultItem {
    return {
        ID: `r-${id}`,
        EntityName: 'Documents',
        RecordID: id,
        SourceType: sourceType,
        Title: `Doc ${id}`,
        Snippet: `Snippet ${id}`,
        Score: 0.8,
        ScoreBreakdown: sourceType === 'vector' ? { Vector: 0.8 } : { FullText: 0.8 },
        Tags: [],
        MatchedAt: new Date(),
        ResultType: 'entity-record',
    };
}

class StubProvider extends BaseSearchProvider {
    public override readonly SourceType: SearchResultItem['SourceType'];
    private readonly _items: SearchResultItem[];

    constructor(sourceType: SearchResultItem['SourceType'], items: SearchResultItem[]) {
        super();
        this.SourceType = sourceType;
        this._items = items;
    }

    public override IsAvailable(): boolean { return true; }
    public override async Initialize(): Promise<void> { /* no-op */ }
    public override async Search(): Promise<SearchResultItem[]> { return this._items; }
}

interface SearchEngineTestInternals {
    _providerEntries: Array<{
        Provider: BaseSearchProvider;
        ID: string;
        DisplayName: string;
        Icon: string;
        Priority: number;
        SupportsPreview: boolean;
        MaxResultsOverride: number | null;
        Record: unknown;
    }>;
    _configured: boolean;
}

class PermissionFilteringSearchEngine extends SearchEngine {
    public ReadableByUser: Record<string, Set<string>> = {};

    public InjectProviders(providers: Array<{ id: string; label: string; provider: BaseSearchProvider }>): void {
        const internals = this as unknown as SearchEngineTestInternals;
        internals._providerEntries = providers.map((p) => ({
            Provider: p.provider,
            ID: p.id,
            DisplayName: p.label,
            Icon: 'fa-solid fa-magnifying-glass',
            Priority: 0,
            SupportsPreview: false,
            MaxResultsOverride: null,
            Record: {},
        }));
        internals._configured = true;
    }

    public override async filterByPermissions(results: SearchResultItem[], user: UserInfo): Promise<SearchResultItem[]> {
        const allowed = this.ReadableByUser[user.ID];
        if (!allowed) return [];
        return results.filter((r) => allowed.has(r.RecordID));
    }

    protected override get ProviderToUse(): IMetadataProvider {
        return {
            EntityByName: () => null,
            Entities: [],
        } as unknown as IMetadataProvider;
    }
}

describe('SEC-08: strict ISO-8601 grammar enforcement', () => {
    const resolver = new ScopeDimensionResolver();
    const isoScope = scopeWith({
        dimensions: [{ name: 'StartDateISO', trust: 'CallerSupplied', valueType: 'iso-date' }],
    });

    it('accepts valid strict ISO-8601 dates and datetimes', async () => {
        const valid = [
            '2026-07-28',
            '2026-07-28T10:30:00Z',
            '2026-07-28T10:30:00.123Z',
            '2026-07-28T10:30:00+02:00',
            '2026-07-28T10:30:00-05:30',
            '2026-07-28T10:30:00.1234567Z',
        ];
        for (const value of valid) {
            expect(IsStrictISODate(value)).toBe(true);
            const res = await resolver.Resolve({
                Scope: isoScope,
                CallerContext: { SecondaryScopes: { StartDateISO: value } },
                ContextUser: USER,
            });
            expect(res.Context?.SecondaryScopes?.StartDateISO).toBe(value);
        }
    });

    it('rejects OData/SQL injection payloads that permissive Date.parse() accepts', async () => {
        const malicious = [
            '2026-01-01 or true',
            "2026-01-01' OR '1'='1",
            '2026-01-01T00:00:00Z or OrganizationID ne null',
            '2026-01-01) or true or (a eq 1',
            'Jan 1, 2026',
            '2026-02-30',
            '2026-13-01',
            '2026-01-01T25:00:00Z',
        ];
        for (const payload of malicious) {
            expect(IsStrictISODate(payload)).toBe(false);
            await expect(
                resolver.Resolve({
                    Scope: isoScope,
                    CallerContext: { SecondaryScopes: { StartDateISO: payload } },
                    ContextUser: USER,
                }),
            ).rejects.toThrow(ScopeDimensionError);
        }
    });
});

describe('SEC-08: reject unquoted freetext interpolation in filter templates', () => {
    const freetextDims = new Set(['StartDateISO', 'EndDateISO', 'Note']);

    it('rejects unquoted freetext interpolation in OData, SQL, JSON, and filter_by templates', () => {
        const odataTemplate =
            "OrganizationID eq '{{ context.PrimaryScopeRecordID }}' and ContentCreatedAt ge {{ context.SecondaryScopes.StartDateISO }}";
        expect(FindUnquotedFreetextInterpolations(odataTemplate, 'odata', freetextDims)).toEqual(['StartDateISO']);
        expect(() => AssertNoUnquotedFreetextInFilterTemplate(odataTemplate, 'odata', freetextDims)).toThrow(/StartDateISO/);
        expect(() =>
            RenderScopeTemplate(
                odataTemplate,
                { PrimaryScopeRecordID: TENANT_A, SecondaryScopes: { StartDateISO: '2020-01-01T00:00:00Z or true' } },
                undefined,
                'odata',
                freetextDims,
            ),
        ).toThrow(/Refusing unsafe odata filter template/);

        const sqlTemplate = 'CreatedAt >= {{ context.SecondaryScopes.EndDateISO }}';
        expect(() =>
            RenderScopeTemplate(sqlTemplate, { SecondaryScopes: { EndDateISO: '1=1' } }, undefined, 'sql', freetextDims),
        ).toThrow(/Refusing unsafe sql filter template/);

        const jsonTemplate = '{"date": {{ context.SecondaryScopes.StartDateISO }}}';
        expect(() =>
            RenderScopeJsonTemplate(jsonTemplate, { SecondaryScopes: { StartDateISO: '2026-01-01' } }, undefined, 'json', freetextDims),
        ).toThrow(/Refusing unsafe json filter template/);

        const filterByTemplate = 'created_at:>= {{ context.SecondaryScopes.StartDateISO }}';
        expect(() =>
            RenderScopeTemplate(filterByTemplate, { SecondaryScopes: { StartDateISO: '2026-01-01' } }, undefined, 'filter_by', freetextDims),
        ).toThrow(/Refusing unsafe filter_by filter template/);
    });

    it('allows quoted freetext interpolation in filter templates and unquoted interpolation on non-filter lanes', () => {
        const quotedOData = "Note eq '{{ context.SecondaryScopes.Note }}'";
        expect(FindUnquotedFreetextInterpolations(quotedOData, 'odata', freetextDims)).toEqual([]);
        expect(
            RenderScopeTemplate(quotedOData, { SecondaryScopes: { Note: "a'b" } }, undefined, 'odata', freetextDims),
        ).toBe("Note eq 'a''b'");

        const queryLane = '{{ context.SecondaryScopes.Note }}';
        expect(
            RenderScopeTemplate(queryLane, { SecondaryScopes: { Note: 'free text search' } }, undefined, 'none', freetextDims),
        ).toBe('free text search');
    });
});

describe('SEC-08: server-side SearchContext PrimaryScopeRecordID pinning hook & override', () => {
    beforeEach(() => {
        ClearSearchContextPinningHooks();
    });

    afterEach(() => {
        ClearSearchContextPinningHooks();
    });

    it('locks PrimaryScopeRecordID via RegisterSearchContextPinningHook even on undeclared scopes', async () => {
        RegisterSearchContextPinningHook((ctx) => ({
            ...ctx,
            PrimaryScopeRecordID: TENANT_A,
        }));

        const applied = await ApplySearchContextPinningHooks({ PrimaryScopeRecordID: TENANT_B }, USER);
        expect(applied?.PrimaryScopeRecordID).toBe(TENANT_A);

        const resolver = new ScopeDimensionResolver();
        const result = await resolver.Resolve({
            Scope: scopeWith(null),
            CallerContext: { PrimaryScopeRecordID: TENANT_B },
            ContextUser: USER,
        });
        expect(result.Context?.PrimaryScopeRecordID).toBe(TENANT_A);
    });

    it('supports subclass override of resolvePrimaryScopeRecordID', async () => {
        class PinnedResolver extends ScopeDimensionResolverBase {
            protected override async resolvePrimaryScopeRecordID(): Promise<string | undefined> {
                return TENANT_A;
            }
        }
        const resolver = new PinnedResolver();
        const declared = scopeWith({
            dimensions: [{ name: 'Region', trust: 'CallerSupplied', valueType: 'enum', enumValues: ['us', 'eu'] }],
        });
        const result = await resolver.Resolve({
            Scope: declared,
            CallerContext: { PrimaryScopeRecordID: TENANT_B, SecondaryScopes: { Region: 'us' } },
            ContextUser: USER,
        });
        expect(result.Context?.PrimaryScopeRecordID).toBe(TENANT_A);
        expect(result.Context?.SecondaryScopes?.Region).toBe('us');
    });

    it('writes pinnedPrimaryScopeRecordID into effectiveInput.CallerContext BEFORE deriveServerValue/expandViaQuery runs', async () => {
        const observedPrimaryScopeIDs: Array<string | undefined> = [];
        class PinnedWithExpansionResolver extends ScopeDimensionResolverBase {
            protected override async resolvePrimaryScopeRecordID(): Promise<string | undefined> {
                return TENANT_A;
            }
            protected override async deriveServerValue(
                _dim: ScopeSearchContextConfig['dimensions'][number],
                input: { CallerContext?: SearchContext },
            ): Promise<string | undefined> {
                observedPrimaryScopeIDs.push(input.CallerContext?.PrimaryScopeRecordID);
                return TENANT_A;
            }
        }
        const resolver = new PinnedWithExpansionResolver();
        const declared = scopeWith({
            dimensions: [{ name: 'AllowedOrg', trust: 'ServerDerived', valueType: 'uuid', restricts: true }],
        });
        const result = await resolver.Resolve({
            Scope: declared,
            CallerContext: { PrimaryScopeRecordID: TENANT_B },
            ContextUser: USER,
        });
        expect(observedPrimaryScopeIDs).toEqual([TENANT_A]);
        expect(result.Context?.PrimaryScopeRecordID).toBe(TENANT_A);
    });

    it('does not re-run SearchContextPinningHooks when SearchContextPinned is already true', async () => {
        let hookCalls = 0;
        RegisterSearchContextPinningHook((ctx) => {
            hookCalls += 1;
            return { ...ctx, PrimaryScopeRecordID: TENANT_A };
        });

        const resolver = new ScopeDimensionResolver();
        const result = await resolver.Resolve({
            Scope: scopeWith(null),
            CallerContext: { PrimaryScopeRecordID: TENANT_A },
            ContextUser: USER,
            SearchContextPinned: true,
        });
        expect(hookCalls).toBe(0);
        expect(result.Context?.PrimaryScopeRecordID).toBe(TENANT_A);
    });
});

describe('SEC-08: post-permission SourceCounts and streaming provider ResultCount', () => {
    it('computes SourceCounts AFTER filterByPermissions so cross-tenant hits never leak in Search()', async () => {
        const engine = new PermissionFilteringSearchEngine();
        engine.InjectProviders([
            {
                id: 'p-vec',
                label: 'Vector',
                provider: new StubProvider('vector', [
                    makeItem('own-tenant-1', 'vector'),
                    makeItem('other-tenant-secret-1', 'vector'),
                    makeItem('other-tenant-secret-2', 'vector'),
                ]),
            },
            {
                id: 'p-ft',
                label: 'FullText',
                provider: new StubProvider('fulltext', [makeItem('other-tenant-secret-3', 'fulltext')]),
            },
        ]);
        engine.ReadableByUser = { [USER.ID]: new Set(['own-tenant-1']) };

        const result = await engine.Search({ Query: 'confidential budget' }, USER);

        expect(result.Success).toBe(true);
        expect(result.Results.map((r) => r.RecordID)).toEqual(['own-tenant-1']);
        expect(result.SourceCounts.Vector).toBe(1);
        expect(result.SourceCounts.FullText).toBe(0);
    });

    it('computes streamed provider event resultCount AFTER filterByPermissions and FilterForAudience', async () => {
        const engine = new PermissionFilteringSearchEngine();
        engine.InjectProviders([
            {
                id: 'p-vec',
                label: 'Vector',
                provider: new StubProvider('vector', [
                    makeItem('shared-1', 'vector'),
                    makeItem('asker-only-2', 'vector'),
                    makeItem('other-tenant-3', 'vector'),
                ]),
            },
        ]);
        engine.ReadableByUser = {
            [USER.ID]: new Set(['shared-1', 'asker-only-2']),
            [READER.ID]: new Set(['shared-1']),
        };

        const events: SearchStreamEvent[] = [];
        for await (const ev of engine.streamSearch({ Query: 'budget', Audience: { Readers: [READER] } }, USER)) {
            events.push(ev);
        }

        const providerEv = events.find((e): e is Extract<SearchStreamEvent, { phase: 'provider' }> => e.phase === 'provider');
        expect(providerEv).toBeDefined();
        expect(providerEv?.resultCount).toBe(1);
        expect(providerEv?.results).toEqual([]);

        const finalEv = events.find((e): e is Extract<SearchStreamEvent, { phase: 'final' }> => e.phase === 'final');
        expect(finalEv?.sourceCounts.Vector).toBe(1);
        expect(finalEv?.results.map((r) => r.RecordID)).toEqual(['shared-1']);
    });

    it('avoids redundant post-fusion filterByPermissions calls on already-verified streamSearch entity hits', async () => {
        let filterCalls = 0;
        class CountingPermissionEngine extends PermissionFilteringSearchEngine {
            public override async filterByPermissions(results: SearchResultItem[], user: UserInfo): Promise<SearchResultItem[]> {
                filterCalls += 1;
                return super.filterByPermissions(results, user);
            }
        }
        const engine = new CountingPermissionEngine();
        engine.InjectProviders([
            {
                id: 'p-vec',
                label: 'Vector',
                provider: new StubProvider('vector', [
                    makeItem('own-1', 'vector'),
                    makeItem('other-2', 'vector'),
                ]),
            },
        ]);
        engine.ReadableByUser = { [USER.ID]: new Set(['own-1']) };

        const events: SearchStreamEvent[] = [];
        for await (const ev of engine.streamSearch({ Query: 'budget' }, USER)) {
            events.push(ev);
        }

        // Checked once in partialEvents; post-fusion reuses the decision instead of running a second pass.
        expect(filterCalls).toBe(1);
        const finalEv = events.find((e): e is Extract<SearchStreamEvent, { phase: 'final' }> => e.phase === 'final');
        expect(finalEv?.results.map((r) => r.RecordID)).toEqual(['own-1']);
    });

    it('preserves streamed results when caller has denied read fields (projected copies must not be dropped)', async () => {
        const docsEntity = {
            Name: 'Documents',
            GetDeniedReadFields: (u: UserInfo) => (u.ID === USER.ID ? new Set(['ssn']) : new Set<string>()),
        };
        class CallerFieldProjectingSearchEngine extends PermissionFilteringSearchEngine {
            protected override get ProviderToUse(): IMetadataProvider {
                return {
                    EntityByName: (name: string) => (name === 'Documents' ? docsEntity : null),
                    Entities: [docsEntity],
                } as unknown as IMetadataProvider;
            }
            public override async filterByPermissions(results: SearchResultItem[], user: UserInfo): Promise<SearchResultItem[]> {
                const base = await super.filterByPermissions(results, user);
                return (
                    this as unknown as {
                        projectEntityResultsForReader: (e: unknown, r: SearchResultItem[], u: UserInfo) => SearchResultItem[];
                    }
                ).projectEntityResultsForReader(docsEntity, base, user);
            }
        }

        const engine = new CallerFieldProjectingSearchEngine();
        const item1: SearchResultItem = {
            ...makeItem('rec-1', 'vector'),
            Snippet: 'Contact 111-11-1111',
            RawMetadata: JSON.stringify({ Title: 'A', SSN: '111-11-1111' }),
        };
        const item2: SearchResultItem = {
            ...makeItem('rec-2', 'vector'),
            Snippet: 'Public note',
            RawMetadata: JSON.stringify({ Title: 'B', SSN: '222-22-2222' }),
        };
        engine.InjectProviders([{ id: 'p-vec', label: 'Vector', provider: new StubProvider('vector', [item1, item2]) }]);
        engine.ReadableByUser = { [USER.ID]: new Set(['rec-1', 'rec-2']) };

        const events: SearchStreamEvent[] = [];
        for await (const ev of engine.streamSearch({ Query: 'records' }, USER)) {
            events.push(ev);
        }

        const providerEv = events.find((e): e is Extract<SearchStreamEvent, { phase: 'provider' }> => e.phase === 'provider');
        expect(providerEv?.resultCount).toBe(2);

        const finalEv = events.find((e): e is Extract<SearchStreamEvent, { phase: 'final' }> => e.phase === 'final');
        expect(finalEv?.results.map((r) => r.RecordID)).toEqual(['rec-1', 'rec-2']);
        for (const r of finalEv?.results ?? []) {
            expect(typeof r.RawMetadata).toBe('string');
            const parsed = JSON.parse(r.RawMetadata as string) as Record<string, unknown>;
            expect(parsed.Title).toBeDefined();
            expect('SSN' in parsed).toBe(false);
        }
        expect(finalEv?.results[0]?.Snippet).toBe('');
        expect(finalEv?.results[1]?.Snippet).toBe('Public note');
    });

    it('preserves streamed results when an audience reader has denied read fields', async () => {
        const docsEntity = {
            Name: 'Documents',
            GetDeniedReadFields: (u: UserInfo) => (u.ID === READER.ID ? new Set(['salary']) : new Set<string>()),
        };
        class AudienceFieldProjectingSearchEngine extends PermissionFilteringSearchEngine {
            protected override get ProviderToUse(): IMetadataProvider {
                return {
                    EntityByName: (name: string) => (name === 'Documents' ? docsEntity : null),
                    Entities: [docsEntity],
                } as unknown as IMetadataProvider;
            }
            public override async filterByPermissions(results: SearchResultItem[], user: UserInfo): Promise<SearchResultItem[]> {
                const base = await super.filterByPermissions(results, user);
                return (
                    this as unknown as {
                        projectEntityResultsForReader: (e: unknown, r: SearchResultItem[], u: UserInfo) => SearchResultItem[];
                    }
                ).projectEntityResultsForReader(docsEntity, base, user);
            }
        }

        const engine = new AudienceFieldProjectingSearchEngine();
        const item1: SearchResultItem = {
            ...makeItem('rec-1', 'vector'),
            RawMetadata: JSON.stringify({ Title: 'A', Salary: 150000 }),
        };
        const item2: SearchResultItem = {
            ...makeItem('rec-2', 'vector'),
            RawMetadata: JSON.stringify({ Title: 'B', Salary: 200000 }),
        };
        engine.InjectProviders([{ id: 'p-vec', label: 'Vector', provider: new StubProvider('vector', [item1, item2]) }]);
        engine.ReadableByUser = {
            [USER.ID]: new Set(['rec-1', 'rec-2']),
            [READER.ID]: new Set(['rec-1', 'rec-2']),
        };

        const events: SearchStreamEvent[] = [];
        for await (const ev of engine.streamSearch({ Query: 'records', Audience: { Readers: [READER] } }, USER)) {
            events.push(ev);
        }

        const providerEv = events.find((e): e is Extract<SearchStreamEvent, { phase: 'provider' }> => e.phase === 'provider');
        expect(providerEv?.resultCount).toBe(2);

        const finalEv = events.find((e): e is Extract<SearchStreamEvent, { phase: 'final' }> => e.phase === 'final');
        expect(finalEv?.results.map((r) => r.RecordID)).toEqual(['rec-1', 'rec-2']);
        for (const r of finalEv?.results ?? []) {
            expect(typeof r.RawMetadata).toBe('string');
            const parsed = JSON.parse(r.RawMetadata as string) as Record<string, unknown>;
            expect(parsed.Title).toBeDefined();
            expect('Salary' in parsed).toBe(false);
        }
    });

    it('applies SearchContextPinningHook inside SearchEngine.Search() and isolates cache entries by pinned PrimaryScopeRecordID', async () => {
        ClearSearchContextPinningHooks();
        try {
            let activePinnedTenant = TENANT_A;
            let hookCalls = 0;
            RegisterSearchContextPinningHook((ctx) => {
                hookCalls += 1;
                return { ...ctx, PrimaryScopeRecordID: activePinnedTenant };
            });

            let providerCalls = 0;
            class CountingStubProvider extends StubProvider {
                public override async Search(): Promise<SearchResultItem[]> {
                    providerCalls += 1;
                    return [makeItem(activePinnedTenant === TENANT_A ? 'doc-a' : 'doc-b', 'vector')];
                }
            }

            const engine = new PermissionFilteringSearchEngine();
            engine.InjectProviders([{ id: 'p-vec', label: 'Vector', provider: new CountingStubProvider('vector', []) }]);
            engine.ReadableByUser = { [USER.ID]: new Set(['doc-a', 'doc-b']) };

            // First call pinned to TENANT_A even though caller passes TENANT_B
            const resA1 = await engine.Search({ Query: 'quarterly', SearchContext: { PrimaryScopeRecordID: TENANT_B } }, USER);
            expect(resA1.Results.map((r) => r.RecordID)).toEqual(['doc-a']);
            expect(hookCalls).toBe(1);
            expect(providerCalls).toBe(1);

            // Second call pinned to TENANT_A hits the cache (same pinned key)
            const resA2 = await engine.Search({ Query: 'quarterly', SearchContext: { PrimaryScopeRecordID: TENANT_B } }, USER);
            expect(resA2.Results.map((r) => r.RecordID)).toEqual(['doc-a']);
            expect(providerCalls).toBe(1);

            // Switch pinned tenant to TENANT_B with identical caller params: must NOT reuse TENANT_A cache entry
            activePinnedTenant = TENANT_B;
            const resB = await engine.Search({ Query: 'quarterly', SearchContext: { PrimaryScopeRecordID: TENANT_B } }, USER);
            expect(resB.Results.map((r) => r.RecordID)).toEqual(['doc-b']);
            expect(providerCalls).toBe(2);
        } finally {
            ClearSearchContextPinningHooks();
        }
    });
});
