import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IMetadataProvider, RunView, RunViewParams, RunViewResult, UserInfo } from '@memberjunction/core';
import {
    ArtifactPermissionEngine,
    type ResolvedArtifactPermissions,
} from '../custom/ArtifactPermissionDelegate';

const USER_A = {
    ID: '11111111-1111-4111-8111-111111111111',
    Name: 'Alice',
    Email: 'alice@example.com',
    IsActive: true,
} as UserInfo;

const USER_B = {
    ID: '22222222-2222-4222-8222-222222222222',
    Name: 'Bob',
    Email: 'bob@example.com',
    IsActive: true,
} as UserInfo;

const OWNER_OTHER = '33333333-3333-4333-8333-333333333333';

function makeUuid(prefix: string, index: number): string {
    return `${prefix}-0000-4000-8000-${String(index).padStart(12, '0')}`;
}

function okResult<T>(rows: T[]): RunViewResult<T> {
    return {
        Success: true,
        Results: rows,
        RowCount: rows.length,
        TotalRowCount: rows.length,
        ExecutionTime: 1,
        ErrorMessage: '',
        UserViewRunID: '',
    };
}

describe('ArtifactPermissionEngine — Batched Collection Ancestry & Request Memoization', () => {
    beforeEach(() => {
        ArtifactPermissionEngine.Instance.SetRequestMemoProvider(null);
    });

    afterEach(() => {
        ArtifactPermissionEngine.Instance.SetRequestMemoProvider(null);
        vi.restoreAllMocks();
    });

    it('resolves 50 collections across 2-level ancestry in O(depth) batched queries instead of N+1 serial queries', async () => {
        const rootId = makeUuid('aaaaaaaa', 1);
        const childIds = Array.from({ length: 49 }, (_unused, idx) => makeUuid('bbbbbbbb', idx + 1));
        const allIds = [rootId, ...childIds];

        const collectionRows = new Map<string, { ID: string; OwnerID: string; ParentID: string | null }>([
            [rootId.toLowerCase(), { ID: rootId, OwnerID: OWNER_OTHER, ParentID: null }],
            ...childIds.map(
                (id) =>
                    [id.toLowerCase(), { ID: id, OwnerID: OWNER_OTHER, ParentID: rootId }] as const,
            ),
        ]);

        const runViewSpy = vi.fn(async (params: RunViewParams): Promise<RunViewResult> => {
            if (params.EntityName === 'MJ: Collections') {
                const paramIds = Object.values(params.Parameters ?? {}).flatMap((v) =>
                    Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : typeof v === 'string' ? [v] : [],
                );
                const rows = paramIds
                    .map((id) => collectionRows.get(id.toLowerCase()))
                    .filter((r): r is { ID: string; OwnerID: string; ParentID: string | null } => Boolean(r));
                return okResult(rows);
            }
            if (params.EntityName === 'MJ: Collection Permissions') {
                return okResult([
                    { CollectionID: rootId, CanRead: true, CanEdit: true, CanDelete: false, CanShare: false },
                ]);
            }
            return okResult([]);
        });

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: runViewSpy } as unknown as RunView);
        const provider = { ProviderType: 'Network', Entities: [] } as unknown as IMetadataProvider;

        const batch = await ArtifactPermissionEngine.Instance.ResolveCollectionAncestryPermissionsBatch(
            provider,
            allIds,
            USER_A,
        );

        expect(batch.size).toBe(50);
        for (const id of allIds) {
            expect(batch.get(id)?.CanRead).toBe(true);
            expect(batch.get(id)?.CanEdit).toBe(true);
        }
        // Depth 0 (all 50 IDs in 1 query) + 1 permission query = 2 queries total (vs 100+ N+1 queries)
        expect(runViewSpy.mock.calls.length).toBeLessThanOrEqual(3);
    });

    it('coalesces concurrent TryBuildReadableCollectionIdSet calls, isolates users, and invalidates on NotifyPermissionsChanged', async () => {
        const ownedColA = makeUuid('cccccccc', 1);
        const ownedColB = makeUuid('dddddddd', 1);

        let requestMemoMap = new Map<string, ResolvedArtifactPermissions>();
        ArtifactPermissionEngine.Instance.SetRequestMemoProvider(
            () => requestMemoMap,
            () => {
                requestMemoMap = new Map<string, ResolvedArtifactPermissions>();
            },
        );

        let ownedQueriesForA = 0;
        let ownedQueriesForB = 0;
        const runViewSpy = vi.fn(async (params: RunViewParams): Promise<RunViewResult> => {
            if (params.EntityName === 'MJ: Collections' && String(params.ExtraFilter).includes('OwnerID=')) {
                const uid = String(params.Parameters?.['userId'] ?? '');
                if (uid === USER_A.ID) {
                    ownedQueriesForA++;
                    return okResult([{ ID: ownedColA }]);
                }
                if (uid === USER_B.ID) {
                    ownedQueriesForB++;
                    return okResult([{ ID: ownedColB }]);
                }
            }
            return okResult([]);
        });

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: runViewSpy } as unknown as RunView);
        const provider = { ProviderType: 'Network', Entities: [] } as unknown as IMetadataProvider;

        // 4 concurrent calls in one RunViews request coalesce into a single DB lookup
        const [a1, a2, a3, a4] = await Promise.all([
            ArtifactPermissionEngine.Instance.TryBuildReadableCollectionIdSet(provider, USER_A),
            ArtifactPermissionEngine.Instance.TryBuildReadableCollectionIdSet(provider, USER_A),
            ArtifactPermissionEngine.Instance.TryBuildReadableCollectionIdSet(provider, USER_A),
            ArtifactPermissionEngine.Instance.TryBuildReadableCollectionIdSet(provider, USER_A),
        ]);
        expect(ownedQueriesForA).toBe(1);
        expect(a1?.has(ownedColA.toLowerCase())).toBe(true);
        expect(a4?.has(ownedColA.toLowerCase())).toBe(true);
        // Defensive copy: mutating caller result must not corrupt request memo
        a1?.clear();
        const a5 = await ArtifactPermissionEngine.Instance.TryBuildReadableCollectionIdSet(provider, USER_A);
        expect(a5?.has(ownedColA.toLowerCase())).toBe(true);
        expect(ownedQueriesForA).toBe(1);

        // User B is strictly isolated from User A's memo
        const b1 = await ArtifactPermissionEngine.Instance.TryBuildReadableCollectionIdSet(provider, USER_B);
        expect(ownedQueriesForB).toBe(1);
        expect(b1?.has(ownedColB.toLowerCase())).toBe(true);
        expect(b1?.has(ownedColA.toLowerCase())).toBe(false);

        // NotifyPermissionsChanged invalidates the memo so the next call re-reads
        await ArtifactPermissionEngine.Instance.NotifyPermissionsChanged({ ArtifactID: ownedColA });
        await ArtifactPermissionEngine.Instance.TryBuildReadableCollectionIdSet(provider, USER_A);
        expect(ownedQueriesForA).toBe(2);
    });

    it('discovers parent ancestry frontier for child-only targets, batches >200-ID chunks via RunViews, and returns defensive copies (M4, L1, L3)', async () => {
        const rootId = makeUuid('eeeeeeee', 1);
        const childIds = Array.from({ length: 205 }, (_unused, idx) => makeUuid('ffffffff', idx + 1));
        const collectionRows = new Map<string, { ID: string; OwnerID: string; ParentID: string | null }>([
            [rootId.toLowerCase(), { ID: rootId, OwnerID: OWNER_OTHER, ParentID: null }],
            ...childIds.map(
                (id) => [id.toLowerCase(), { ID: id, OwnerID: OWNER_OTHER, ParentID: rootId }] as const,
            ),
        ]);

        let requestMemoMap = new Map<string, ResolvedArtifactPermissions>();
        ArtifactPermissionEngine.Instance.SetRequestMemoProvider(
            () => requestMemoMap,
            () => {
                requestMemoMap = new Map<string, ResolvedArtifactPermissions>();
            },
        );

        const runViewsSpy = vi.fn(async (queries: RunViewParams[]): Promise<RunViewResult[]> => {
            return queries.map((params) => {
                if (params.EntityName === 'MJ: Collections') {
                    const paramIds = Object.values(params.Parameters ?? {}).flatMap((v) =>
                        Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : typeof v === 'string' ? [v] : [],
                    );
                    const rows = paramIds
                        .map((id) => collectionRows.get(id.toLowerCase()))
                        .filter((r): r is { ID: string; OwnerID: string; ParentID: string | null } => Boolean(r));
                    return okResult(rows);
                }
                if (params.EntityName === 'MJ: Collection Permissions') {
                    return okResult([
                        { CollectionID: rootId, CanRead: true, CanEdit: false, CanDelete: false, CanShare: false },
                    ]);
                }
                return okResult([]);
            });
        });

        const runViewSpy = vi.fn(async (params: RunViewParams): Promise<RunViewResult> => {
            const [res] = await runViewsSpy([params]);
            return res;
        });

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: runViewSpy,
            RunViews: runViewsSpy,
        } as unknown as RunView);
        const provider = {
            ProviderType: 'Network',
            Entities: [],
            RunViews: vi.fn(),
        } as unknown as IMetadataProvider;

        // Pass ONLY children (not rootId) so depth-1 ancestry discovery is genuinely exercised across 2 chunks (200 + 5)
        const firstBatch = await ArtifactPermissionEngine.Instance.ResolveCollectionAncestryPermissionsBatch(
            provider,
            childIds,
            USER_A,
        );

        expect(firstBatch.size).toBe(205);
        expect(firstBatch.get(childIds[0])?.CanRead).toBe(true);
        // Multi-chunk depth-0 query (205 IDs -> 2 chunks) and permission query (206 IDs -> 2 chunks) must use RunViews!
        expect(runViewsSpy.mock.calls.filter((call) => call[0].length > 1).length).toBeGreaterThanOrEqual(2);

        // L1: Mutating returned object must NOT corrupt request memo for subsequent callers
        const returned = firstBatch.get(childIds[0])!;
        returned.CanRead = false;
        returned.Reason = 'tampered';

        const secondBatch = await ArtifactPermissionEngine.Instance.ResolveCollectionAncestryPermissionsBatch(
            provider,
            [childIds[0]],
            USER_A,
        );
        expect(secondBatch.get(childIds[0])?.CanRead).toBe(true);
        expect(secondBatch.get(childIds[0])?.Reason).not.toBe('tampered');
    });
});
