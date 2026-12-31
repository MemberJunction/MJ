/**
 * MinScore semantics: a floor on the semantic (vector) lane's own cosine score, applied before
 * RRF fusion. Fused RRF scores are rank-based and not comparable to a similarity threshold, so
 * MinScore is never applied to them, and lanes whose score is not a similarity (keyword LIKE,
 * full-text, tag, storage) have no numeric floor: a hit there already means the text matched.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockEntityByName, mockRunViewFn } = vi.hoisted(() => ({
    mockEntityByName: vi.fn(),
    mockRunViewFn: vi.fn(),
}));

vi.mock('@memberjunction/core', async () => {
    const actual = await vi.importActual<typeof import('@memberjunction/core')>('@memberjunction/core');
    class MockMetadata {
        EntityByName(name: string) { return mockEntityByName(name); }
        Entities = [];
        // Static Provider so SearchEnricher's `Metadata.Provider` fallback
        // resolves when tests bypass Config().
        static Provider = {
            EntityByName: (_name: string) => null,
            Entities: [],
        };
    }
    class MockRunView {
        RunView = mockRunViewFn;
    }
    return {
        ...actual,
        Metadata: MockMetadata,
        RunView: MockRunView,
        LogError: vi.fn(),
        LogStatus: vi.fn(),
    };
});

import { SearchEngine } from '../generic/SearchEngine';
import type { SearchResultItem, SearchParams, SearchStreamEvent } from '../generic/search.types';
import { BaseSearchProvider } from '../generic/ISearchProvider';
import type { UserInfo, IMetadataProvider } from '@memberjunction/core';
import type { ScopeBundle } from '@memberjunction/core-entities';

function createUser(id: string): UserInfo {
    return { ID: id, Name: 'Test User', Email: 't@example.com' } as UserInfo;
}

function makeItem(id: string, sourceType: SearchResultItem['SourceType']): SearchResultItem {
    return {
        ID: `r-${id}`,
        EntityName: 'Test',
        RecordID: id,
        SourceType: sourceType,
        Title: `record ${id}`,
        Snippet: `snippet ${id}`,
        Score: 0.5,
        ScoreBreakdown: { [sourceType.charAt(0).toUpperCase() + sourceType.slice(1)]: 0.5 } as SearchResultItem['ScoreBreakdown'],
        Tags: [],
        MatchedAt: new Date(),
        ResultType: 'entity-record',
    };
}

interface ProviderEntry {
    Provider: BaseSearchProvider;
    ID: string;
    DisplayName: string;
    Icon: string;
    Priority: number;
    SupportsPreview: boolean;
    MaxResultsOverride: number | null;
    Record: unknown;
}

interface SearchEngineTestState {
    _providerEntries: ProviderEntry[];
    _configured: boolean;
}

class TestSearchEngine extends SearchEngine {
    public InjectProviders(entries: ProviderEntry[]): void {
        const state = this as unknown as SearchEngineTestState;
        state._providerEntries = entries;
        state._configured = true;
    }
    // Bypass the entity-permission safety net for these tests — we're
    // verifying provider-fanout error isolation, not RLS.
    public override async filterByPermissions(results: SearchResultItem[]): Promise<SearchResultItem[]> {
        return results;
    }
    // The merged multi-provider refactor reads `this.Base.ProviderToUse` from
    // SearchEngineBase, which isn't initialized in unit tests that bypass
    // Config(). Stub a minimal IMetadataProvider that satisfies the few
    // accesses the engine makes during provider fanout.
    protected override get ProviderToUse(): IMetadataProvider {
        return {
            EntityByName: (_name: string) => null,
            Entities: [],
        } as unknown as IMetadataProvider;
    }
}

function makeEntry(label: string, provider: BaseSearchProvider): ProviderEntry {
    return {
        Provider: provider,
        ID: `prov-${label}`,
        DisplayName: label,
        Icon: 'fa-solid fa-circle',
        Priority: 0,
        SupportsPreview: false,
        MaxResultsOverride: null,
        Record: {} as unknown,
    };
}


function scored(id: string, sourceType: SearchResultItem['SourceType'], score: number): SearchResultItem {
    const item = makeItem(id, sourceType);
    const key = sourceType === 'fulltext' ? 'FullText' : sourceType.charAt(0).toUpperCase() + sourceType.slice(1);
    return { ...item, Score: score, ScoreBreakdown: { [key]: score } as SearchResultItem['ScoreBreakdown'] };
}

/** Returns a fixed list, in the order given (providers return best-first). */
class FixedProvider extends BaseSearchProvider {
    public override readonly SourceType: SearchResultItem['SourceType'];
    constructor(sourceType: SearchResultItem['SourceType'], private readonly items: SearchResultItem[]) {
        super();
        this.SourceType = sourceType;
    }
    public override IsAvailable(): boolean { return true; }
    public override async Initialize(): Promise<void> { /* no-op */ }
    public override async Search(): Promise<SearchResultItem[]> {
        return this.items.map(i => ({ ...i }));
    }
}

describe('SearchEngine MinScore is a semantic-lane floor applied before fusion', () => {
    let engine: TestSearchEngine;
    const user = createUser('u-floor');

    beforeEach(() => {
        engine = new TestSearchEngine();
        mockEntityByName.mockReturnValue({ Name: 'Test', FirstPrimaryKey: { Name: 'ID' } });
        mockRunViewFn.mockResolvedValue({ Success: true, Results: [] });
    });

    it('drops vector hits below MinScore before fusion', async () => {
        engine.InjectProviders([
            makeEntry('Vec', new FixedProvider('vector', [scored('v-high', 'vector', 0.8), scored('v-low', 'vector', 0.2)])),
            makeEntry('Kw', new FixedProvider('entity', [scored('k', 'entity', 0.59)])),
        ]);
        const result = await engine.Search({ Query: 'floor-a', MinScore: 0.5 } as SearchParams, user);
        const ids = result.Results.map(r => r.RecordID);
        expect(ids).toContain('v-high');
        expect(ids).toContain('k');
        expect(ids).not.toContain('v-low');
    });

    it('never drops keyword (entity) hits, whatever their heuristic score', async () => {
        engine.InjectProviders([
            makeEntry('Kw', new FixedProvider('entity', [scored('k-weak', 'entity', 0.15)])),
        ]);
        const result = await engine.Search({ Query: 'floor-b', MinScore: 0.9 } as SearchParams, user);
        expect(result.Results.map(r => r.RecordID)).toEqual(['k-weak']);
    });

    it('does not filter on the fused Score', async () => {
        // Both pass their lane (vector 0.7 >= 0.6; keyword has no floor). Adding a second vector
        // hit 'both' corroborated by both lanes pushes single-lane 'a' below MinScore (0.6) in
        // fused Score (~0.48), proving MinScore is never re-applied to the fused Score.
        engine.InjectProviders([
            makeEntry('Vec', new FixedProvider('vector', [scored('both', 'vector', 0.8), scored('a', 'vector', 0.7)])),
            makeEntry('Kw', new FixedProvider('entity', [scored('both', 'entity', 0.59), scored('b', 'entity', 0.55)])),
        ]);
        const result = await engine.Search({ Query: 'floor-c', MinScore: 0.6 } as SearchParams, user);
        expect(result.Results.map(r => r.RecordID).sort()).toEqual(['a', 'b', 'both']);
        // Single-lane rank-2 items have fused Score < 0.6 yet survive because MinScore applies only pre-fusion.
        const aItem = result.Results.find(r => r.RecordID === 'a');
        expect(aItem?.Score).toBeLessThan(0.6);
    });

    it('counts only the vector hits that passed the floor', async () => {
        engine.InjectProviders([
            makeEntry('Vec', new FixedProvider('vector', [scored('v1', 'vector', 0.8), scored('v2', 'vector', 0.3)])),
        ]);
        const result = await engine.Search({ Query: 'floor-d', MinScore: 0.5 } as SearchParams, user);
        expect(result.SourceCounts.Vector).toBe(1);
        expect(result.Results.map(r => r.RecordID)).toEqual(['v1']);
    });

    it('with no MinScore, keeps every vector hit', async () => {
        engine.InjectProviders([
            makeEntry('Vec', new FixedProvider('vector', [scored('v1', 'vector', 0.8), scored('v2', 'vector', 0.05)])),
        ]);
        const result = await engine.Search({ Query: 'floor-e' } as SearchParams, user);
        expect(result.Results.map(r => r.RecordID)).toEqual(['v1', 'v2']);
    });

    it('applies the floor to streamed per-provider results too', async () => {
        engine.InjectProviders([
            makeEntry('Vec', new FixedProvider('vector', [scored('v-high', 'vector', 0.8), scored('v-low', 'vector', 0.2)])),
        ]);
        // A provider event carries only a count (its hits precede the permission pass), so the
        // floor shows there as the count, and in the final results.
        const streamedCounts: number[] = [];
        let final: string[] = [];
        for await (const ev of engine.streamSearch({ Query: 'floor-f', MinScore: 0.5 } as SearchParams, user)) {
            const e = ev as SearchStreamEvent;
            if (e.phase === 'provider') streamedCounts.push(e.resultCount);
            if (e.phase === 'final') final = e.results.map(r => r.RecordID);
        }
        expect(streamedCounts).toEqual([1]);
        expect(final).toEqual(['v-high']);
    });
});

// ────────────────────────────────────────────────────────────────
// The SCOPED path (executeScopeBundle) has its own ApplySemanticFloor call. Agents search through
// scopes, so it is pinned separately: only scope lookup is stubbed; the real scoped code runs.
// ────────────────────────────────────────────────────────────────
describe('SearchEngine MinScore floor on the scoped path (executeScopeBundle)', () => {
    let engine: TestSearchEngine;
    let resolveScopesSpy: ReturnType<typeof vi.spyOn>;
    const user = createUser('u-floor-scoped');
    // A non-global scope reaches only what its rows declare (a scope with no provider rows or lanes returns nothing),
    // so the scope enables both injected providers and carries one external-index lane, the lane kind a plain
    // BaseSearchProvider reads.
    const providerRow = (providerID: string) => ({ ID: `${providerID}-row`, SearchScopeID: 'scope-floor', SearchProviderID: providerID, Enabled: true, MaxResultsOverride: null });
    const bundle = {
        Scope: { ID: 'scope-floor', Name: 'Floor Scope', IsGlobal: false, ScopeConfig: null, SearchContextConfig: null },
        Providers: [providerRow('prov-Vec'), providerRow('prov-Kw')],
        ExternalIndexes: [{
            ID: 'lane-floor', SearchScopeID: 'scope-floor', IndexType: 'Vector', VectorIndexID: 'D6E1A5C2-3F4B-4E8A-9C1D-2B7F0E9A8C11',
            ExternalIndexName: null, ExternalIndexConfig: null, MetadataFilter: null, RequiredMetadataKeys: null,
        }],
        Entities: [], StorageAccounts: [],
    } as unknown as ScopeBundle;

    beforeEach(() => {
        engine = new TestSearchEngine();
        mockEntityByName.mockReturnValue({ Name: 'Test', FirstPrimaryKey: { Name: 'ID' } });
        mockRunViewFn.mockResolvedValue({ Success: true, Results: [] });
        resolveScopesSpy = vi.spyOn(
            engine as unknown as { resolveScopes: (ids?: string[]) => { Bundles: ScopeBundle[]; Unresolved: string[] } },
            'resolveScopes',
        ).mockReturnValue({ Bundles: [bundle], Unresolved: [] });
    });

    it('drops vector hits below MinScore before fusion, and goes through the scoped branch', async () => {
        engine.InjectProviders([
            makeEntry('Vec', new FixedProvider('vector', [scored('v-high', 'vector', 0.8), scored('v-low', 'vector', 0.2)])),
            makeEntry('Kw', new FixedProvider('entity', [scored('k', 'entity', 0.59)])),
        ]);
        const result = await engine.Search({ Query: 'scoped-a', MinScore: 0.5, ScopeIDs: ['scope-floor'] } as SearchParams, user);
        expect(resolveScopesSpy).toHaveBeenCalled();
        const ids = result.Results.map(r => r.RecordID);
        expect(ids).toContain('v-high');
        expect(ids).toContain('k');
        expect(ids).not.toContain('v-low');
        expect(result.SourceCounts.Vector).toBe(1);
    });

    it('never drops keyword hits on the scoped path', async () => {
        engine.InjectProviders([
            makeEntry('Kw', new FixedProvider('entity', [scored('k-weak', 'entity', 0.15)])),
        ]);
        const result = await engine.Search({ Query: 'scoped-b', MinScore: 0.9, ScopeIDs: ['scope-floor'] } as SearchParams, user);
        expect(result.Results.map(r => r.RecordID)).toEqual(['k-weak']);
    });

    it('applies the floor to streamed per-provider results on the scoped path', async () => {
        engine.InjectProviders([
            makeEntry('Vec', new FixedProvider('vector', [scored('v-high', 'vector', 0.8), scored('v-low', 'vector', 0.2)])),
        ]);
        // A provider event carries only a count (its hits precede the permission pass): the floor shows there as the
        // count, and in the final results.
        const streamedCounts: number[] = [];
        let final: string[] = [];
        for await (const ev of engine.streamSearch({ Query: 'scoped-c', MinScore: 0.5, ScopeIDs: ['scope-floor'] } as SearchParams, user)) {
            const e = ev as SearchStreamEvent;
            if (e.phase === 'provider') streamedCounts.push(e.resultCount);
            if (e.phase === 'final') final = e.results.map(r => r.RecordID);
        }
        expect(streamedCounts).toEqual([1]);
        expect(final).toEqual(['v-high']);
    });
});
