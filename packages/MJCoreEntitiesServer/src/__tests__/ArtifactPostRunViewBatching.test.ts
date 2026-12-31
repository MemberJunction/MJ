import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IMetadataProvider, RunViewParams, RunViewResult, UserInfo, WellKnownUserSource } from '@memberjunction/core';
import { ArtifactPermissionEngine } from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { ArtifactPostRunViewHook } from '../custom/MJArtifactEntityServer.server';
import { ArtifactVersionPostRunViewHook } from '../custom/MJArtifactVersionEntityServer.server';
import { ArtifactPermissionPostRunViewHook } from '../custom/MJArtifactPermissionEntityServer.server';
import { CollectionPostRunViewHook } from '../custom/MJCollectionEntityServer.server';
import { CollectionPermissionPostRunViewHook } from '../custom/MJCollectionPermissionEntityServer.server';
import { CollectionArtifactPostRunViewHook } from '../custom/MJCollectionArtifactEntityServer.server';

const ACTOR = {
    ID: '11111111-1111-4111-8111-111111111111',
    Name: 'Reader',
    Email: 'reader@example.com',
    IsActive: true,
    UserRoles: [],
} as unknown as UserInfo;

const SYSTEM_USER = {
    ID: '99999999-9999-4999-8999-999999999999',
    Name: 'System',
    Email: 'system@example.com',
    IsActive: true,
    UserRoles: [],
} as unknown as UserInfo;

function makeId(prefix: string, idx: number): string {
    return `${prefix}-0000-4000-8000-${String(idx).padStart(12, '0')}`;
}

function makeResult<T>(rows: T[]): RunViewResult<T> {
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

describe('Artifact & Collection PostRunView hooks — O(1) Batched Permission Resolution (Zero N+1)', () => {
    const dbProvider = {
        ProviderType: 'Database',
        Entities: [],
        RunView: vi.fn(async (params: RunViewParams) => {
            if (params.EntityName === 'MJ: Artifact Versions') {
                const ids = (params.Parameters?.['ids'] as string[] | undefined) ?? [];
                return makeResult(
                    ids.map((verId, idx) => ({
                        ID: verId,
                        ArtifactID: makeId('aaaa0000', idx + 1),
                    })),
                );
            }
            return makeResult([]);
        }),
    } as unknown as IMetadataProvider;

    beforeEach(() => {
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(SYSTEM_USER);
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(SYSTEM_USER);
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockReturnValue(false);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('invokes ResolvePermissionsBatch and ResolveCollectionAncestryPermissionsBatch once (O(1)) for 100 rows across all 6 hooks', async () => {
        const ROW_COUNT = 100;
        const artIds = Array.from({ length: ROW_COUNT }, (_u, i) => makeId('aaaa0000', i + 1));
        const verIds = Array.from({ length: ROW_COUNT }, (_u, i) => makeId('bbbb0000', i + 1));
        const colIds = Array.from({ length: ROW_COUNT }, (_u, i) => makeId('cccc0000', i + 1));

        const singleArtSpy = vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions');
        const singleColSpy = vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolveCollectionAncestryPermissions');
        const batchArtSpy = vi
            .spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissionsBatch')
            .mockImplementation(async (_p, ids) =>
                new Map(
                    ids.map((id) => [
                        id,
                        {
                            ArtifactID: id,
                            CanRead: true,
                            CanEdit: false,
                            CanDelete: false,
                            CanShare: false,
                            Source: 'Owner',
                            Reason: 'Owner',
                        },
                    ]),
                ),
            );
        const batchColSpy = vi
            .spyOn(ArtifactPermissionEngine.Instance, 'ResolveCollectionAncestryPermissionsBatch')
            .mockImplementation(async (_p, ids) =>
                new Map(
                    ids.map((id) => [
                        id,
                        {
                            CollectionID: id,
                            CanRead: true,
                            CanEdit: false,
                            CanDelete: false,
                            CanShare: false,
                            Source: 'Owner',
                            Reason: 'Owner',
                        },
                    ]),
                ),
            );

        // 1. MJ: Artifacts (100 rows -> 1 batch call, 0 single calls)
        const artRes = await ArtifactPostRunViewHook(
            { EntityName: 'MJ: Artifacts', ResultType: 'simple' },
            makeResult(artIds.map((ID) => ({ ID, Name: ID }))),
            ACTOR,
            dbProvider,
        );
        expect(artRes.Results).toHaveLength(ROW_COUNT);
        expect(batchArtSpy).toHaveBeenCalledTimes(1);
        expect(singleArtSpy).not.toHaveBeenCalled();

        // 2. MJ: Artifact Versions (100 rows -> 1 batch call, 0 single calls)
        batchArtSpy.mockClear();
        const verRes = await ArtifactVersionPostRunViewHook(
            { EntityName: 'MJ: Artifact Versions', ResultType: 'simple' },
            makeResult(verIds.map((ID, i) => ({ ID, ArtifactID: artIds[i], VersionNumber: 1 }))),
            ACTOR,
            dbProvider,
        );
        expect(verRes.Results).toHaveLength(ROW_COUNT);
        expect(batchArtSpy).toHaveBeenCalledTimes(1);
        expect(singleArtSpy).not.toHaveBeenCalled();

        // 3. MJ: Artifact Permissions (100 rows -> 1 batch call, 0 single calls)
        batchArtSpy.mockClear();
        const artPermRes = await ArtifactPermissionPostRunViewHook(
            { EntityName: 'MJ: Artifact Permissions', ResultType: 'simple' },
            makeResult(artIds.map((ArtifactID, i) => ({ ID: makeId('dddd0000', i + 1), ArtifactID }))),
            ACTOR,
            dbProvider,
        );
        expect(artPermRes.Results).toHaveLength(ROW_COUNT);
        expect(batchArtSpy).toHaveBeenCalledTimes(1);
        expect(singleArtSpy).not.toHaveBeenCalled();

        // 4. MJ: Collections (100 rows -> 1 batch call, 0 single calls)
        batchColSpy.mockClear();
        const colRes = await CollectionPostRunViewHook(
            { EntityName: 'MJ: Collections', ResultType: 'simple' },
            makeResult(colIds.map((ID) => ({ ID, Name: ID }))),
            ACTOR,
            dbProvider,
        );
        expect(colRes.Results).toHaveLength(ROW_COUNT);
        expect(batchColSpy).toHaveBeenCalledTimes(1);
        expect(singleColSpy).not.toHaveBeenCalled();

        // 5. MJ: Collection Permissions (100 rows -> 1 batch call, 0 single calls)
        batchColSpy.mockClear();
        const colPermRes = await CollectionPermissionPostRunViewHook(
            { EntityName: 'MJ: Collection Permissions', ResultType: 'simple' },
            makeResult(colIds.map((CollectionID, i) => ({ ID: makeId('eeee0000', i + 1), CollectionID }))),
            ACTOR,
            dbProvider,
        );
        expect(colPermRes.Results).toHaveLength(ROW_COUNT);
        expect(batchColSpy).toHaveBeenCalledTimes(1);
        expect(singleColSpy).not.toHaveBeenCalled();

        // 6. MJ: Collection Artifacts (100 rows -> 1 collection batch + 1 artifact batch, 0 single calls)
        batchColSpy.mockClear();
        batchArtSpy.mockClear();
        const caRes = await CollectionArtifactPostRunViewHook(
            { EntityName: 'MJ: Collection Artifacts', ResultType: 'simple' },
            makeResult(
                verIds.map((ArtifactVersionID, i) => ({
                    ID: makeId('ffff0000', i + 1),
                    CollectionID: colIds[i],
                    ArtifactVersionID,
                })),
            ),
            ACTOR,
            dbProvider,
        );
        expect(caRes.Results).toHaveLength(ROW_COUNT);
        expect(batchColSpy).toHaveBeenCalledTimes(1);
        expect(batchArtSpy).toHaveBeenCalledTimes(1);
        expect(singleColSpy).not.toHaveBeenCalled();
        expect(singleArtSpy).not.toHaveBeenCalled();
    });
});
