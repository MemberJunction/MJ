import { describe, it, expect, vi, beforeEach } from 'vitest';
import { IdentityClaimEngineServer } from '../engines/IdentityClaimEngineServer.js';
import {
    IdentityClaimEngine,
    BaseIdentityClaimDriver,
    ClaimContext,
    ClaimRedeemContext,
    ClaimResult,
    type MJIdentityClaimEntity,
    type MJIdentityClaimTypeEntity
} from '@memberjunction/core-entities';
import { DatabaseProviderBase, Metadata, type ExecuteSQLOptions, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { UserCache } from '@memberjunction/generic-database-provider';

interface SimulatedClaimRow {
    ID: string;
    ClaimTypeID: string;
    Status: MJIdentityClaimEntity['Status'];
    ExpiresAt: Date;
    NormalizedEmail: string;
    MagicLinkInviteID: string | null;
    MetadataJSON: string | null;
    ClaimedAt: Date | null;
    ClaimedByUserID: string | null;
}

class ControlledDriver extends BaseIdentityClaimDriver {
    public onClaimStarted: Promise<void>;
    private resolveOnClaimStarted!: () => void;
    private releaseOnClaim!: () => void;
    private onClaimGate: Promise<void>;

    public entitlementGranted = false;
    public onRevokeCalled = false;
    public events: string[] = [];

    constructor(pauseOnClaim = false, private readonly claimSucceeds = true) {
        super();
        this.onClaimStarted = new Promise<void>((resolve) => {
            this.resolveOnClaimStarted = resolve;
        });
        this.onClaimGate = pauseOnClaim
            ? new Promise<void>((resolve) => {
                  this.releaseOnClaim = resolve;
              })
            : Promise.resolve();
    }

    public ReleaseOnClaim(): void {
        this.releaseOnClaim?.();
    }

    public async OnCreate(_context: ClaimContext): Promise<void> {}

    public async OnClaim(_context: ClaimRedeemContext): Promise<ClaimResult> {
        this.events.push('onClaim:start');
        this.resolveOnClaimStarted();
        await this.onClaimGate;
        if (!this.claimSucceeds) {
            return { Success: false, ErrorMessage: 'provisioning failed' };
        }
        this.entitlementGranted = true;
        this.events.push('onClaim:finish');
        return { Success: true, Data: { Granted: true } };
    }

    public async OnRevoke(_context: ClaimContext): Promise<void> {
        this.onRevokeCalled = true;
        this.events.push('onRevoke');
    }

    public async OnExpire(_context: ClaimContext): Promise<void> {}
}

function createClaimObjectBackedByRow(row: SimulatedClaimRow, contextUser?: UserInfo): MJIdentityClaimEntity {
    const snapshot: SimulatedClaimRow = { ...row };
    const entity = {
        ContextCurrentUser: contextUser,
        get ID() { return snapshot.ID; },
        set ID(v: string) { snapshot.ID = v; },
        get ClaimTypeID() { return snapshot.ClaimTypeID; },
        set ClaimTypeID(v: string) { snapshot.ClaimTypeID = v; },
        get Status() { return snapshot.Status; },
        set Status(v: MJIdentityClaimEntity['Status']) { snapshot.Status = v; },
        get ExpiresAt() { return snapshot.ExpiresAt; },
        set ExpiresAt(v: Date) { snapshot.ExpiresAt = v; },
        get NormalizedEmail() { return snapshot.NormalizedEmail; },
        set NormalizedEmail(v: string) { snapshot.NormalizedEmail = v; },
        get MagicLinkInviteID() { return snapshot.MagicLinkInviteID; },
        set MagicLinkInviteID(v: string | null) { snapshot.MagicLinkInviteID = v; },
        get MetadataJSON() { return snapshot.MetadataJSON; },
        set MetadataJSON(v: string | null) { snapshot.MetadataJSON = v; },
        get ClaimedAt() { return snapshot.ClaimedAt; },
        set ClaimedAt(v: Date | null) { snapshot.ClaimedAt = v; },
        get ClaimedByUserID() { return snapshot.ClaimedByUserID; },
        set ClaimedByUserID(v: string | null) { snapshot.ClaimedByUserID = v; },
        Load: vi.fn(async (_id: string) => {
            Object.assign(snapshot, row);
            return true;
        }),
        Save: vi.fn(async () => {
            // Simulates unconditional entity Save overwriting the DB row with snapshot values
            Object.assign(row, snapshot);
            return true;
        }),
        LatestResult: null
    };
    return entity as unknown as MJIdentityClaimEntity;
}

/**
 * A provider over one row. A locking read holds the row until its transaction scope settles.
 * A statement run for a user that `canWrite` refuses matches no row, as under row level security.
 */
function createRowBackedProvider(
    row: SimulatedClaimRow,
    platformKey: 'sqlserver' | 'postgresql' = 'sqlserver',
    canWrite: (user?: UserInfo) => boolean = () => true
): {
    provider: IMetadataProvider;
    executeSQL: ReturnType<typeof vi.fn>;
    claims: MJIdentityClaimEntity[];
} {
    let rowLock: Promise<void> | null = null;
    let releaseRowLock: () => void = () => undefined;
    const settle = async (): Promise<void> => {
        rowLock = null;
        releaseRowLock();
    };

    const executeSQL = vi.fn(async (sql: string, params: unknown[], _options?: ExecuteSQLOptions, user?: UserInfo) => {
        while (rowLock) {
            await rowLock;
        }
        if (params[0] !== row.ID || !canWrite(user)) {
            return [];
        }
        if (sql.includes('FOR UPDATE') || sql.includes('UPDLOCK')) {
            rowLock = new Promise<void>((resolve) => {
                releaseRowLock = resolve;
            });
            return [{ ID: row.ID }];
        }
        const target = /SET \W?Status\W? = '(\w+)'/.exec(sql)?.[1];
        if (target === 'Claimed' && row.Status === 'Pending' && row.ExpiresAt.getTime() > Date.now()) {
            row.Status = 'Claimed';
            row.ClaimedAt = new Date();
            row.ClaimedByUserID = String(params[1] ?? '');
            return [{ ID: row.ID }];
        }
        if (target === 'Pending' && row.Status === 'Claimed') {
            row.Status = 'Pending';
            row.ClaimedAt = null;
            row.ClaimedByUserID = null;
            return [{ ID: row.ID }];
        }
        return [];
    });

    const claims: MJIdentityClaimEntity[] = [];
    const provider: IMetadataProvider = Object.setPrototypeOf({
        PlatformKey: platformKey,
        ExecuteSQL: executeSQL,
        SupportsEntityTransactions: true,
        BeginEntityTransaction: async () => ({ Commit: settle, Rollback: settle }),
        Entities: [{ Name: 'MJ: Identity Claims', SchemaName: '__mj', BaseTable: 'IdentityClaim' }],
        GetEntityObject: vi.fn(async (_entityName: string, contextUser?: UserInfo) => {
            const claim = createClaimObjectBackedByRow(row, contextUser);
            claims.push(claim);
            return claim;
        })
    }, DatabaseProviderBase.prototype);

    return { provider, executeSQL, claims };
}

function createRow(initial: Partial<SimulatedClaimRow> = {}): SimulatedClaimRow {
    return {
        ID: 'claim-item-1',
        ClaimTypeID: '11111111-1111-1111-1111-111111111111',
        Status: 'Pending',
        ExpiresAt: new Date(Date.now() + 60_000),
        NormalizedEmail: 'user-a@example.com',
        MagicLinkInviteID: null,
        MetadataJSON: null,
        ClaimedAt: null,
        ClaimedByUserID: null,
        ...initial
    };
}

/** Another caller claims the row right after the first load returns. */
function claimRowAfterFirstLoad(provider: IMetadataProvider, row: SimulatedClaimRow): MJIdentityClaimEntity {
    const entity = createClaimObjectBackedByRow(row);
    const load = entity.Load;
    let loads = 0;
    entity.Load = vi.fn(async (id: string) => {
        const loaded = await load(id);
        if (++loads === 1) {
            row.Status = 'Claimed';
        }
        return loaded;
    });
    (provider as unknown as { GetEntityObject: ReturnType<typeof vi.fn> }).GetEntityObject = vi.fn(async () => entity);
    return entity;
}

/** Runs `action` just before the first claim object of the provider is saved. */
function beforeFirstSave(provider: IMetadataProvider, action: () => Promise<void>): void {
    const getEntityObject = vi.mocked(provider.GetEntityObject);
    const create = getEntityObject.getMockImplementation()!;
    getEntityObject.mockImplementationOnce(async (...args) => {
        const claim = await create(...args);
        const save = claim.Save;
        claim.Save = vi.fn(async () => {
            await action();
            return save();
        });
        return claim;
    });
}

function createUser(id = 'user-a', email = 'user-a@example.com'): UserInfo {
    return {
        ID: id,
        Email: email,
        Name: 'User A',
        IsActive: true
    } as unknown as UserInfo;
}

describe('IdentityClaimEngineServer atomic state transitions', () => {
    const claimTypeId = '11111111-1111-1111-1111-111111111111';

    beforeEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(undefined as unknown as UserInfo);
        vi.spyOn(IdentityClaimEngine.Instance, 'GetClaimTypeByID').mockReturnValue({
            ID: claimTypeId,
            Name: 'ItemAccess',
            DriverClass: 'ControlledDriver',
            DefaultExpirationDays: 30,
            IsActive: true
        } as unknown as MJIdentityClaimTypeEntity);
    });

    function useDriver(driver: ControlledDriver): ControlledDriver {
        vi.spyOn(IdentityClaimEngine.Instance, 'GetDriverInstance').mockReturnValue(driver);
        return driver;
    }
    const admin = createUser('user-b', 'user-b@example.com');

    it('keeps a claim revoked when the redemption in flight fails afterwards', async () => {
        const engine = IdentityClaimEngineServer.Instance;
        const driver = useDriver(new ControlledDriver(true, false));
        const row = createRow();
        const { provider } = createRowBackedProvider(row);

        const redeemPromise = engine.RedeemClaim(row.ID, createUser(), provider);
        await driver.onClaimStarted;
        expect(row.Status).toBe('Claimed');

        expect(await engine.RevokeClaim(row.ID, admin, provider)).toBe(true);
        driver.ReleaseOnClaim();

        expect((await redeemPromise).Success).toBe(false);
        expect(row.Status).toBe('Revoked');
        expect(driver.events.filter((e) => e === 'onRevoke')).toHaveLength(1);
    });

    it.each(['Pending', 'Claimed'] as const)('revokes a %s claim through Save() and runs OnRevoke', async (status) => {
        const driver = useDriver(new ControlledDriver());
        const row = createRow({ Status: status });
        const { provider, claims } = createRowBackedProvider(row);

        expect(await IdentityClaimEngineServer.Instance.RevokeClaim(row.ID, admin, provider)).toBe(true);

        expect(row.Status).toBe('Revoked');
        expect(claims[0].Save).toHaveBeenCalledTimes(1);
        expect(driver.onRevokeCalled).toBe(true);
    });

    it('revokes a claim that another caller claims after the first load', async () => {
        const driver = useDriver(new ControlledDriver());
        const row = createRow();
        const { provider } = createRowBackedProvider(row);
        claimRowAfterFirstLoad(provider, row);

        expect(await IdentityClaimEngineServer.Instance.RevokeClaim(row.ID, admin, provider)).toBe(true);

        expect(row.Status).toBe('Revoked');
        expect(driver.onRevokeCalled).toBe(true);
    });

    it('runs OnRevoke once when two callers revoke the same claim', async () => {
        const engine = IdentityClaimEngineServer.Instance;
        const driver = useDriver(new ControlledDriver());
        const row = createRow({ Status: 'Claimed' });
        const { provider } = createRowBackedProvider(row);

        const results = await Promise.all([
            engine.RevokeClaim(row.ID, admin, provider),
            engine.RevokeClaim(row.ID, admin, provider)
        ]);

        expect([...results].sort()).toEqual([false, true]);
        expect(driver.events).toEqual(['onRevoke']);
    });

    it('does not overwrite a concurrently Claimed row to Expired when RedeemClaim sees a stale expired load', async () => {
        useDriver(new ControlledDriver());
        const row = createRow({ ExpiresAt: new Date(Date.now() - 5_000) });
        const { provider } = createRowBackedProvider(row);
        const staleEntity = claimRowAfterFirstLoad(provider, row);

        const result = await IdentityClaimEngineServer.Instance.RedeemClaim(row.ID, createUser(), provider);

        expect(result.Success).toBe(false);
        expect(row.Status).toBe('Claimed');
        expect(staleEntity.Save).not.toHaveBeenCalled();
    });

    it.each([
        ['postgresql', 'FOR UPDATE'],
        ['sqlserver', 'WITH (UPDLOCK, ROWLOCK)']
    ] as const)('expires a Pending claim through Save() under a row lock on %s', async (platform, lockClause) => {
        useDriver(new ControlledDriver());
        const row = createRow({ ExpiresAt: new Date(Date.now() - 5_000) });
        const { provider, executeSQL, claims } = createRowBackedProvider(row, platform);

        const result = await IdentityClaimEngineServer.Instance.RedeemClaim(row.ID, createUser(), provider);

        expect(result).toEqual({ Success: false, ErrorMessage: 'Claim has expired' });
        expect(row.Status).toBe('Expired');
        expect(claims[0].Save).toHaveBeenCalledTimes(1);
        expect(executeSQL).toHaveBeenCalledTimes(1);
        expect(executeSQL.mock.calls[0][0]).toContain(lockClause);
    });

    it('compares and stores claim times as instants on PostgreSQL', async () => {
        useDriver(new ControlledDriver());
        const { provider, executeSQL } = createRowBackedProvider(createRow(), 'postgresql');

        const result = await IdentityClaimEngineServer.Instance.RedeemClaim('claim-item-1', createUser(), provider);

        expect(result.Success).toBe(true);
        const sql = String(executeSQL.mock.calls[0][0]);
        expect(sql).toContain('"ClaimedAt" = now()');
        expect(sql).toContain('"ExpiresAt" > now()');
        expect(sql).not.toContain('AT TIME ZONE');
    });

    describe('for a redeemer who may not write claim rows', () => {
        const redeemer = createUser();
        const canWrite = (user?: UserInfo): boolean => user?.ID !== redeemer.ID;

        beforeEach(() => {
            vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(createUser('system', 'system@example.com'));
        });

        it('claims the row in the name of the redeemer', async () => {
            useDriver(new ControlledDriver());
            const row = createRow();
            const { provider } = createRowBackedProvider(row, 'postgresql', canWrite);

            const result = await IdentityClaimEngineServer.Instance.RedeemClaim(row.ID, redeemer, provider);

            expect(result.Success).toBe(true);
            expect(row.Status).toBe('Claimed');
            expect(row.ClaimedByUserID).toBe(redeemer.ID);
        });

        it('returns the claim to Pending when the driver fails', async () => {
            useDriver(new ControlledDriver(false, false));
            const row = createRow();
            const { provider } = createRowBackedProvider(row, 'postgresql', canWrite);

            const result = await IdentityClaimEngineServer.Instance.RedeemClaim(row.ID, redeemer, provider);

            expect(result.ErrorMessage).toBe('provisioning failed');
            expect(row.Status).toBe('Pending');
        });

        it('keeps a revoke out while it expires the claim', async () => {
            const engine = IdentityClaimEngineServer.Instance;
            useDriver(new ControlledDriver());
            const row = createRow({ ExpiresAt: new Date(Date.now() - 5_000) });
            const { provider } = createRowBackedProvider(row, 'postgresql', canWrite);
            let revoke: Promise<boolean> | undefined;
            beforeFirstSave(provider, async () => {
                revoke = engine.RevokeClaim(row.ID, admin, provider);
                await new Promise((resolve) => setTimeout(resolve, 0));
            });

            const result = await engine.RedeemClaim(row.ID, redeemer, provider);

            expect(result.ErrorMessage).toBe('Claim has expired');
            expect(await revoke).toBe(false);
            expect(row.Status).toBe('Expired');
        });
    });
});
