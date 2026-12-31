import { describe, it, expect, vi } from 'vitest';
import { BaseRemotableOperation, RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import { RemoteOperationEngineBase, RemoteOperationCatalogScope } from '../engines/RemoteOperationEngineBase';
import type { MJRemoteOperationEntity } from '../generated/entity_subclasses';

function makeRow(overrides: Partial<MJRemoteOperationEntity>): MJRemoteOperationEntity {
    return {
        ID: 'row-1',
        Name: 'Op',
        OperationKey: 'Demo.Op',
        Status: 'Active',
        GenerationType: 'Manual',
        CodeApprovalStatus: 'Approved',
        ExecutionMode: 'Sync',
        RequiredScope: 'demo:read',
        RequiresSystemUser: false,
        ExposureTier: 'Internal',
        SideEffectClass: 'Read',
        DefaultAuditLevel: 'Errors',
        OperatorExposureOverride: null,
        OperatorIsInvokableOverride: null,
        OperatorMaxCallsPerMinuteOverride: null,
        ...overrides,
    } as unknown as MJRemoteOperationEntity;
}

describe('RemoteOperationEngineBase per-provider isolation & governance hardening', () => {
    it('isolates distinct providers without cross-provider state bleed — even with identical DatabaseName and no ConnectionString (H4)', async () => {
        const providerA = { ConfigData: { DatabaseName: 'SharedMJ' } } as unknown as IMetadataProvider;
        const providerB = { ConfigData: { DatabaseName: 'SharedMJ' } } as unknown as IMetadataProvider;

        const spy = vi.spyOn(RunView, 'FromMetadataProvider').mockImplementation((p: IMetadataProvider) => {
            const rows =
                p === providerA
                    ? [makeRow({ OperationKey: 'TenantA.Only', ExposureTier: 'AuthenticatedExternal' })]
                    : [makeRow({ OperationKey: 'TenantB.Only', ExposureTier: 'PublicAnonymous' })];
            return {
                RunView: vi.fn().mockResolvedValue({ Success: true, Results: rows }),
            } as unknown as RunView;
        });

        try {
            const scopeA = RemoteOperationEngineBase.ForProvider(providerA);
            const scopeB = RemoteOperationEngineBase.ForProvider(providerB);
            expect(scopeA).not.toBe(scopeB);

            await scopeA.Config(true, {} as UserInfo);
            await scopeB.Config(true, {} as UserInfo);

            expect(scopeA.GetOperationByKey('TenantA.Only')).toBeDefined();
            expect(scopeA.GetOperationByKey('TenantB.Only')).toBeUndefined();
            expect(scopeB.GetOperationByKey('TenantB.Only')).toBeDefined();
            expect(scopeB.GetOperationByKey('TenantA.Only')).toBeUndefined();
        } finally {
            spy.mockRestore();
        }
    });

    it('prevents out-of-order refresh clobber and honors TTL / Invalidate() on non-default scopes (H5)', async () => {
        const provider = { ConfigData: { DatabaseName: 'RaceDB' } } as unknown as IMetadataProvider;
        let resolveFirst!: (val: { Success: boolean; Results: MJRemoteOperationEntity[] }) => void;
        let callIndex = 0;

        const spy = vi.spyOn(RunView, 'FromMetadataProvider').mockImplementation(() => ({
            RunView: vi.fn().mockImplementation(() => {
                callIndex++;
                if (callIndex === 1) {
                    return new Promise((r) => {
                        resolveFirst = r;
                    });
                }
                return Promise.resolve({
                    Success: true,
                    Results: [makeRow({ OperationKey: `Fresh.Gen${callIndex}` })],
                });
            }),
        }) as unknown as RunView);

        try {
            const scope = new RemoteOperationCatalogScope(provider, 15);
            const staleLoad = scope.Config(true);
            const newerLoad = scope.Config(true);
            await newerLoad;
            expect(scope.GetOperationByKey('Fresh.Gen2')).toBeDefined();

            // Resolve the older in-flight load AFTER newerLoad finished — it must be discarded.
            resolveFirst({ Success: true, Results: [makeRow({ OperationKey: 'Stale.Gen1' })] });
            await staleLoad;
            expect(scope.GetOperationByKey('Fresh.Gen2')).toBeDefined();
            expect(scope.GetOperationByKey('Stale.Gen1')).toBeUndefined();

            // Waiting past bounded TTL triggers automatic refresh on Config(false).
            await new Promise((r) => setTimeout(r, 25));
            await scope.Config(false);
            expect(scope.GetOperationByKey('Fresh.Gen3')).toBeDefined();
        } finally {
            spy.mockRestore();
        }
    });

    it('detaches obsolete in-flight load on Invalidate() so concurrent Config(false) awaits fresh committed data (H5)', async () => {
        const provider = { ConfigData: { DatabaseName: 'InvDB' } } as unknown as IMetadataProvider;
        let resolveLoad1!: (val: { Success: boolean; Results: MJRemoteOperationEntity[] }) => void;
        let resolveLoad2!: (val: { Success: boolean; Results: MJRemoteOperationEntity[] }) => void;
        let calls = 0;

        const spy = vi.spyOn(RunView, 'FromMetadataProvider').mockImplementation(() => ({
            RunView: vi.fn().mockImplementation(() => {
                calls++;
                if (calls === 1) {
                    return new Promise((r) => { resolveLoad1 = r; });
                }
                return new Promise((r) => { resolveLoad2 = r; });
            }),
        }) as unknown as RunView);

        try {
            const scope = new RemoteOperationCatalogScope(provider, 30_000);
            const p1 = scope.Config(false);
            // Invalidate while load 1 is still in flight on a cold catalog.
            scope.Invalidate();
            const p2 = scope.Config(false);
            expect(calls).toBe(2);

            // Load 1 completes first with stale data; neither p1 nor p2 should settle until load 2 commits.
            let p1Done = false;
            let p2Done = false;
            void p1.then(() => { p1Done = true; });
            void p2.then(() => { p2Done = true; });

            resolveLoad1({ Success: true, Results: [makeRow({ OperationKey: 'Obsolete.Row' })] });
            await new Promise((r) => setTimeout(r, 15));
            expect(p1Done).toBe(false);
            expect(p2Done).toBe(false);

            resolveLoad2({ Success: true, Results: [makeRow({ OperationKey: 'Committed.Row' })] });
            await Promise.all([p1, p2]);
            expect(scope.GetOperationByKey('Committed.Row')).toBeDefined();
            expect(scope.GetOperationByKey('Obsolete.Row')).toBeUndefined();
            expect(scope.IsFresh).toBe(true);
        } finally {
            spy.mockRestore();
        }
    });

    it('revalidates when a replacement generation commits and expires before an obsolete load finishes (H5)', async () => {
        const provider = { ConfigData: { DatabaseName: 'TtlRaceDB' } } as unknown as IMetadataProvider;
        let resolveSlowOld!: (val: { Success: boolean; Results: MJRemoteOperationEntity[] }) => void;
        let calls = 0;

        const spy = vi.spyOn(RunView, 'FromMetadataProvider').mockImplementation(() => ({
            RunView: vi.fn().mockImplementation(() => {
                calls++;
                if (calls === 1) {
                    return new Promise((r) => { resolveSlowOld = r; });
                }
                if (calls === 2) {
                    return Promise.resolve({ Success: true, Results: [makeRow({ OperationKey: 'Op.Gen2', Status: 'Active' })] });
                }
                return Promise.resolve({ Success: true, Results: [makeRow({ OperationKey: 'Op.Gen2', Status: 'Disabled' })] });
            }),
        }) as unknown as RunView);

        try {
            const scope = new RemoteOperationCatalogScope(provider, 15);
            const slowOld = scope.Config(true);
            await scope.Config(true); // gen 2 commits 'Active'
            expect(scope.GetOperationByKey('Op.Gen2')?.Status).toBe('Active');

            // Let gen 2's TTL expire BEFORE slowOld resolves!
            await new Promise((r) => setTimeout(r, 25));
            expect(scope.IsFresh).toBe(false);

            resolveSlowOld({ Success: true, Results: [makeRow({ OperationKey: 'Op.Gen1', Status: 'Active' })] });
            await slowOld;
            // Must have triggered gen 3 and returned fresh 'Disabled' status!
            expect(calls).toBe(3);
            expect(scope.IsFresh).toBe(true);
            expect(scope.GetOperationByKey('Op.Gen2')?.Status).toBe('Disabled');
        } finally {
            spy.mockRestore();
        }
    });

    it('throws on failed catalog RunView instead of silently caching an empty catalog (M6)', async () => {
        const provider = { ConfigData: { DatabaseName: 'FailDB' } } as unknown as IMetadataProvider;
        const spy = vi.spyOn(RunView, 'FromMetadataProvider').mockImplementation(() => ({
            RunView: vi.fn().mockResolvedValue({ Success: false, ErrorMessage: 'DB offline', Results: [] }),
        }) as unknown as RunView);

        try {
            const scope = new RemoteOperationCatalogScope(provider);
            await expect(scope.Config(true)).rejects.toThrow('DB offline');
            expect(scope.IsFresh).toBe(false);
        } finally {
            spy.mockRestore();
        }
    });

    it('ListExternalOperations consults real registered Code Floor declarations and principal eligibility (M7)', async () => {
        class CodeLockedInternalOp extends BaseRemotableOperation<Record<string, never>, { ok: boolean }> {
            public readonly OperationKey = 'Disc.CodeLockedInternal';
            public readonly ExecutionMode = 'Sync' as const;
            public override readonly ExposureTier = 'Internal' as const;
            protected override async InternalExecute(): Promise<{ ok: boolean }> {
                return { ok: true };
            }
        }
        class AuthExternalOp extends BaseRemotableOperation<Record<string, never>, { ok: boolean }> {
            public readonly OperationKey = 'Disc.AuthExternal';
            public readonly ExecutionMode = 'Sync' as const;
            public override readonly ExposureTier = 'AuthenticatedExternal' as const;
            public override readonly AllowedPrincipalClasses = ['UserJWT'] as const;
            protected override async InternalExecute(): Promise<{ ok: boolean }> {
                return { ok: true };
            }
        }
        class PublicReadOp extends BaseRemotableOperation<Record<string, never>, { ok: boolean }> {
            public readonly OperationKey = 'Disc.PublicRead';
            public readonly ExecutionMode = 'Sync' as const;
            public override readonly ExposureTier = 'PublicAnonymous' as const;
            public override readonly SideEffectClass = 'Read' as const;
            protected override async InternalExecute(): Promise<{ ok: boolean }> {
                return { ok: true };
            }
        }
        MJGlobal.Instance.ClassFactory.Register(BaseRemotableOperation, CodeLockedInternalOp, 'Disc.CodeLockedInternal', 100);
        MJGlobal.Instance.ClassFactory.Register(BaseRemotableOperation, AuthExternalOp, 'Disc.AuthExternal', 100);
        MJGlobal.Instance.ClassFactory.Register(BaseRemotableOperation, PublicReadOp, 'Disc.PublicRead', 100);

        const provider = { ConfigData: { DatabaseName: 'DiscDB' } } as unknown as IMetadataProvider;
        const rows = [
            makeRow({ OperationKey: 'Disc.CodeLockedInternal', ExposureTier: 'PublicAnonymous' }),
            makeRow({ OperationKey: 'Disc.UnregisteredGhost', ExposureTier: 'PublicAnonymous' }),
            makeRow({ OperationKey: 'Disc.AuthExternal', ExposureTier: 'AuthenticatedExternal', AllowedPrincipalClasses: 'UserJWT' }),
            makeRow({ OperationKey: 'Disc.PublicRead', ExposureTier: 'PublicAnonymous', SideEffectClass: 'Read' }),
        ];

        const spy = vi.spyOn(RunView, 'FromMetadataProvider').mockImplementation(() => ({
            RunView: vi.fn().mockResolvedValue({ Success: true, Results: rows }),
        }) as unknown as RunView);

        try {
            const scope = new RemoteOperationCatalogScope(provider);
            await scope.Config(true);

            // Anonymous caller sees ONLY Disc.PublicRead (not CodeLockedInternal, not UnregisteredGhost, not AuthExternal).
            expect(scope.ListExternalOperations('PublicAnonymous').map((s) => s.OperationKey)).toEqual(['Disc.PublicRead']);
            // APIKey caller cannot see Disc.AuthExternal (UserJWT-only) but sees Disc.PublicRead.
            expect(scope.ListExternalOperations('APIKey').map((s) => s.OperationKey)).toEqual(['Disc.PublicRead']);
            // UserJWT caller sees both Disc.AuthExternal and Disc.PublicRead.
            expect(scope.ListExternalOperations('UserJWT').map((s) => s.OperationKey)).toEqual([
                'Disc.AuthExternal',
                'Disc.PublicRead',
            ]);
        } finally {
            spy.mockRestore();
        }
    });
});
