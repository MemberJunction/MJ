import { afterEach, describe, expect, it, vi } from 'vitest';
import { EntityInfo, IMetadataProvider, RunView, RunViewParams, UserInfo, WellKnownUserSource } from '@memberjunction/core';
import { ArtifactPermissionEngine, ResolvedArtifactPermissions } from '../custom/ArtifactPermissionDelegate';

function createTestUser(id: string, email: string): UserInfo {
    return new UserInfo(null, {
        ID: id,
        Name: email,
        Email: email,
        IsActive: true,
        Type: 'User',
        UserRoles: [],
    });
}

interface Deferred<T> {
    promise: Promise<T>;
    resolve: (value: T) => void;
}

function createDeferred<T>(): Deferred<T> {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((res) => {
        resolve = res;
    });
    return { promise, resolve };
}

describe('ArtifactPermissionEngine request memo invalidation', () => {
    afterEach(() => {
        ArtifactPermissionEngine.Instance.SetRequestMemoProvider(null);
        vi.restoreAllMocks();
    });

    it('does not repopulate cleared requestMemo when an in-flight resolution completes after NotifyPermissionsChanged', async () => {
        const artifactId = '11111111-1111-4111-8111-111111111111';
        const ownerId = '22222222-2222-4222-8222-222222222222';
        const userA = createTestUser('33333333-3333-4333-8333-333333333333', 'user-a@example.com');
        const systemUser = createTestUser('99999999-9999-4999-8999-999999999999', 'system@example.com');

        const requestMemo = new Map<string, ResolvedArtifactPermissions>();
        ArtifactPermissionEngine.Instance.SetRequestMemoProvider(
            () => requestMemo,
            () => requestMemo.clear(),
        );

        let currentHasEditGrant = true;
        let firstPermissionQueryGate: Deferred<void> | null = createDeferred<void>();
        const firstPermissionQueryStarted = createDeferred<void>();

        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (params: RunViewParams) => {
                if (params.EntityName === 'MJ: Artifacts') {
                    return {
                        Success: true,
                        Results: [{ ID: artifactId, UserID: ownerId, DelegateEntityID: null, DelegateRecordID: null }],
                        RowCount: 1,
                        TotalRowCount: 1,
                        ExecutionTime: 1,
                        ErrorMessage: '',
                    };
                }
                if (params.EntityName === 'MJ: Artifact Permissions') {
                    const snapshotHasEdit = currentHasEditGrant;
                    if (firstPermissionQueryGate) {
                        const gate = firstPermissionQueryGate;
                        firstPermissionQueryGate = null;
                        firstPermissionQueryStarted.resolve();
                        await gate.promise;
                    }
                    const rows = snapshotHasEdit
                        ? [{ ArtifactID: artifactId, UserID: userA.ID, CanRead: true, CanEdit: true, CanShare: false }]
                        : [];
                    return {
                        Success: true,
                        Results: rows,
                        RowCount: rows.length,
                        TotalRowCount: rows.length,
                        ExecutionTime: 1,
                        ErrorMessage: '',
                    };
                }
                return {
                    Success: true,
                    Results: [],
                    RowCount: 0,
                    TotalRowCount: 0,
                    ExecutionTime: 1,
                    ErrorMessage: '',
                };
            }),
        } as Pick<RunView, 'RunView'> as RunView);

        const entities: EntityInfo[] = [];
        const provider: Partial<IMetadataProvider> = {
            ProviderType: 'Database',
            Entities: entities,
            EntityByID: (id: string) => entities.find((e) => e.ID === id),
        };

        // Start Call 1 while edit permission is present, and pause it mid-flight.
        const gateToRelease = firstPermissionQueryGate;
        const call1Promise = ArtifactPermissionEngine.Instance.ResolvePermissionsBatch(
            provider as IMetadataProvider,
            [artifactId],
            userA,
        );
        await firstPermissionQueryStarted.promise;

        // Remove the permission and notify the engine while Call 1 is still in flight.
        currentHasEditGrant = false;
        await ArtifactPermissionEngine.Instance.NotifyPermissionsChanged({
            ArtifactID: artifactId,
            TargetUserID: userA.ID,
        });

        // Allow Call 1 to complete with its pre-change snapshot.
        gateToRelease?.resolve();
        await call1Promise;

        // The cleared request memo must not be repopulated by the pre-invalidation call.
        expect(requestMemo.size).toBe(0);

        // Call 2 in the same request must observe the updated permissions.
        const call2Resolved = await ArtifactPermissionEngine.Instance.ResolvePermissions(
            provider as IMetadataProvider,
            artifactId,
            userA,
        );
        expect(call2Resolved.CanEdit).toBe(false);
        expect(call2Resolved.CanRead).toBe(false);
    });

    it('does not write stale entries into a caller-supplied memo after NotifyPermissionsChanged', async () => {
        const artifactId = '44444444-4444-4444-8444-444444444444';
        const ownerId = '22222222-2222-4222-8222-222222222222';
        const userA = createTestUser('33333333-3333-4333-8333-333333333333', 'user-a@example.com');
        const systemUser = createTestUser('99999999-9999-4999-8999-999999999999', 'system@example.com');

        const gate = createDeferred<void>();
        const started = createDeferred<void>();

        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (params: RunViewParams) => {
                if (params.EntityName === 'MJ: Artifacts') {
                    return {
                        Success: true,
                        Results: [{ ID: artifactId, UserID: ownerId, DelegateEntityID: null, DelegateRecordID: null }],
                        RowCount: 1,
                        TotalRowCount: 1,
                        ExecutionTime: 1,
                        ErrorMessage: '',
                    };
                }
                if (params.EntityName === 'MJ: Artifact Permissions') {
                    started.resolve();
                    await gate.promise;
                    return {
                        Success: true,
                        Results: [{ ArtifactID: artifactId, UserID: userA.ID, CanRead: true, CanEdit: true, CanShare: false }],
                        RowCount: 1,
                        TotalRowCount: 1,
                        ExecutionTime: 1,
                        ErrorMessage: '',
                    };
                }
                return {
                    Success: true,
                    Results: [],
                    RowCount: 0,
                    TotalRowCount: 0,
                    ExecutionTime: 1,
                    ErrorMessage: '',
                };
            }),
        } as Pick<RunView, 'RunView'> as RunView);

        const entities: EntityInfo[] = [];
        const provider: Partial<IMetadataProvider> = {
            ProviderType: 'Database',
            Entities: entities,
            EntityByID: (id: string) => entities.find((e) => e.ID === id),
        };

        const activeMemo = new Map<string, Promise<ResolvedArtifactPermissions>>();
        const call1 = ArtifactPermissionEngine.Instance.ResolvePermissionsBatch(
            provider as IMetadataProvider,
            [artifactId],
            userA,
            0,
            undefined,
            activeMemo,
        );
        await started.promise;

        await ArtifactPermissionEngine.Instance.NotifyPermissionsChanged({
            ArtifactID: artifactId,
            TargetUserID: userA.ID,
        });

        gate.resolve();
        await call1;

        expect(activeMemo.size).toBe(0);
    });
});
