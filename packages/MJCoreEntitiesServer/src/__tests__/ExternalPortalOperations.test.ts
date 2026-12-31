import { describe, it, expect, vi } from 'vitest';
import {
    REMOTE_OP_RESULT_CODES,
    RunView,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import { LoadGeneratedRemoteOperationsServer } from '../index';
import { RemoteOperationEngineBase } from '@memberjunction/core-entities';
import {
    PortalBootstrapSessionServerOperation,
    UserProfileGetMeServerOperation,
    UserSettingsGetMineServerOperation,
    UserSettingsSetMineServerOperation,
} from '../custom/operations/ExternalPortalOperations.server';

const USER = {
    ID: '11111111-1111-1111-1111-111111111111',
    Name: 'Alice Portal',
    FirstName: 'Alice',
    LastName: 'Portal',
    Email: 'alice@example.com',
    IsActive: true,
    UserRoles: [{ Role: 'PortalUser' }],
} as unknown as UserInfo;

describe('ExternalPortalOperations Round 1 regressions (H1, M15, M16, M17, L22)', () => {
    it('exports and invokes LoadGeneratedRemoteOperationsServer anchor cleanly (H1)', () => {
        expect(typeof LoadGeneratedRemoteOperationsServer).toBe('function');
        expect(() => LoadGeneratedRemoteOperationsServer()).not.toThrow();
    });

    it('escapes literal underscores using explicit ESCAPE ! for SQL Server and PostgreSQL parity (M17)', async () => {
        let capturedFilter = '';
        const spy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockImplementation(async (params: { ExtraFilter?: string }) => {
                capturedFilter = params.ExtraFilter ?? '';
                return { Success: true, Results: [{ Setting: 'portal_theme', Value: 'dark' }] };
            }),
        } as unknown as RunView);

        try {
            const op = new UserSettingsGetMineServerOperation();
            const provider = { EntityByName: () => undefined } as unknown as IMetadataProvider;
            const res = await op.ExecuteServer(
                { KeyPrefix: 'portal_' },
                { provider, user: USER, emitProgress: () => undefined },
            );
            expect(res.Success).toBe(true);
            expect(capturedFilter).toContain("Setting LIKE 'portal!_%' ESCAPE '!'");
        } finally {
            spy.mockRestore();
        }
    });

    it('retries concurrent first-time insert race as update (M15) and round-trips null Value cleanly (L22)', async () => {
        let queryCount = 0;
        const racedEntity = {
            Setting: 'portal.locale',
            Value: 'en-US' as string | null,
            Save: vi.fn().mockResolvedValue(true),
            LatestResult: undefined,
        };
        const firstNewEntity = {
            UserID: '',
            Setting: '',
            Value: null as string | null,
            NewRecord: vi.fn(),
            Save: vi.fn().mockResolvedValue(false), // simulates concurrent unique constraint race
            LatestResult: { CompleteMessage: 'Duplicate key' },
        };

        const spy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockImplementation(async () => {
                queryCount++;
                if (queryCount === 1) {
                    return { Success: true, Results: [] };
                }
                return { Success: true, Results: [racedEntity] };
            }),
        } as unknown as RunView);

        try {
            const provider = {
                GetEntityObject: vi.fn().mockResolvedValue(firstNewEntity),
            } as unknown as IMetadataProvider;
            const op = new UserSettingsSetMineServerOperation();
            const res = await op.ExecuteServer(
                { Setting: 'portal.locale', Value: null },
                { provider, user: USER, emitProgress: () => undefined },
            );
            expect(res.Success).toBe(true);
            expect(res.Output).toEqual({ Setting: 'portal.locale', Value: null, Saved: true });
            expect(racedEntity.Value).toBeNull();
            expect(racedEntity.Save).toHaveBeenCalledTimes(1);
        } finally {
            spy.mockRestore();
        }
    });

    it('returns structured failure instead of stale session profile when UserProfile.GetMe query fails or misses (M16)', async () => {
        const provider = { EntityByName: () => undefined } as unknown as IMetadataProvider;
        const op = new UserProfileGetMeServerOperation();

        const failSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockResolvedValue({ Success: false, ErrorMessage: 'Timeout', Results: [] }),
        } as unknown as RunView);
        try {
            const errRes = await op.ExecuteServer({}, { provider, user: USER, emitProgress: () => undefined });
            expect(errRes.Success).toBe(false);
            expect(errRes.ResultCode).toBe(REMOTE_OP_RESULT_CODES.SERVICE_UNAVAILABLE);
        } finally {
            failSpy.mockRestore();
        }

        const missingSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
        } as unknown as RunView);
        try {
            const notFoundRes = await op.ExecuteServer({}, { provider, user: USER, emitProgress: () => undefined });
            expect(notFoundRes.Success).toBe(false);
            expect(notFoundRes.ResultCode).toBe(REMOTE_OP_RESULT_CODES.NOT_FOUND);
        } finally {
            missingSpy.mockRestore();
        }
    });

    it('advertises only PublicAnonymous ops for anonymous Magic Link sessions when Authenticated=false (M7)', async () => {
        const anonMagicUser = {
            ID: 'anon-magic-1',
            Name: 'Anonymous Magic',
            Email: '',
            IsActive: true,
            IsMagicLinkAnonymous: true,
            AuthMethod: 'MagicLink',
            UserRoles: [],
        } as unknown as UserInfo;

        let receivedPrincipal: string | undefined;
        const forProviderSpy = vi.spyOn(RemoteOperationEngineBase, 'ForProvider').mockReturnValue({
            Config: vi.fn().mockResolvedValue(undefined),
            ListExternalOperations: vi.fn().mockImplementation((principal?: string) => {
                receivedPrincipal = principal;
                return principal === 'PublicAnonymous'
                    ? [{ OperationKey: 'Portal.BootstrapSession', ExposureTier: 'PublicAnonymous' }]
                    : [
                          { OperationKey: 'Portal.BootstrapSession', ExposureTier: 'PublicAnonymous' },
                          { OperationKey: 'UserProfile.GetMe', ExposureTier: 'AuthenticatedExternal' },
                      ];
            }),
        } as unknown as RemoteOperationEngineBase);

        try {
            const op = new PortalBootstrapSessionServerOperation();
            const res = await op.ExecuteServer(
                {},
                {
                    provider: { Applications: [] } as unknown as IMetadataProvider,
                    user: anonMagicUser,
                    AuthMethod: 'MagicLink',
                    emitProgress: () => undefined,
                },
            );
            expect(res.Success).toBe(true);
            expect(res.Output?.Authenticated).toBe(false);
            expect(receivedPrincipal).toBe('PublicAnonymous');
            expect(res.Output?.AvailableOperations).toEqual(['Portal.BootstrapSession']);
        } finally {
            forProviderSpy.mockRestore();
        }
    });

    it('serializes concurrent first-time UserSettings.SetMine calls so unconstrained stores never duplicate rows (M15)', async () => {
        const rows: Array<{ Setting: string; Value: string | null; Save: () => Promise<boolean> }> = [];
        const spy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockImplementation(async () => {
                await new Promise((r) => setTimeout(r, 10));
                return { Success: true, Results: rows.slice(0, 1) };
            }),
        } as unknown as RunView);

        try {
            const provider = {
                GetEntityObject: vi.fn().mockImplementation(async () => {
                    const rec = {
                        UserID: '',
                        Setting: '',
                        Value: null as string | null,
                        NewRecord: () => undefined,
                        Save: async () => {
                            await new Promise((r) => setTimeout(r, 10));
                            if (!rows.includes(rec)) rows.push(rec);
                            return true;
                        },
                    };
                    return rec;
                }),
            } as unknown as IMetadataProvider;

            const op = new UserSettingsSetMineServerOperation();
            const [r1, r2] = await Promise.all([
                op.ExecuteServer({ Setting: 'portal.concurrent', Value: 'first' }, { provider, user: USER, emitProgress: () => undefined }),
                op.ExecuteServer({ Setting: 'portal.concurrent', Value: 'second' }, { provider, user: USER, emitProgress: () => undefined }),
            ]);
            expect(r1.Success).toBe(true);
            expect(r2.Success).toBe(true);
            expect(rows).toHaveLength(1);
            expect(rows[0].Value).toBe('second');
        } finally {
            spy.mockRestore();
        }
    });
});
