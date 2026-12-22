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
import { Metadata, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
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

    constructor(pauseOnClaim = false) {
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

function createClaimObjectBackedByRow(row: SimulatedClaimRow): MJIdentityClaimEntity {
    const snapshot: SimulatedClaimRow = { ...row };
    const entity = {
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

function createRowBackedProvider(
    row: SimulatedClaimRow,
    platformKey: 'sqlserver' | 'postgresql' = 'sqlserver'
): {
    provider: IMetadataProvider;
    executeSQL: ReturnType<typeof vi.fn>;
} {
    const executeSQL = vi.fn(async (sql: string, params: unknown[]) => {
        const claimId = params[0];
        if (claimId !== row.ID) {
            return [];
        }
        // Conditional transition: Pending -> Claimed
        if (sql.includes("= 'Claimed'") && sql.includes("= 'Pending'")) {
            if (row.Status === 'Pending' && row.ExpiresAt.getTime() > Date.now()) {
                row.Status = 'Claimed';
                row.ClaimedAt = new Date();
                row.ClaimedByUserID = String(params[1] ?? '');
                return [{ ID: row.ID }];
            }
            return [];
        }
        // Conditional transition: Claimed -> Pending (revert)
        if (sql.includes("= 'Pending'") && sql.includes("= 'Claimed'")) {
            if (row.Status === 'Claimed') {
                row.Status = 'Pending';
                row.ClaimedAt = null;
                row.ClaimedByUserID = null;
                return [{ ID: row.ID }];
            }
            return [];
        }
        // Conditional transition: Pending -> Revoked
        if (sql.includes("= 'Revoked'") && sql.includes("= 'Pending'")) {
            if (row.Status === 'Pending') {
                row.Status = 'Revoked';
                return [{ ID: row.ID }];
            }
            return [];
        }
        // Conditional transition: Pending -> Expired (when ExpiresAt <= now)
        if (sql.includes("= 'Expired'") && sql.includes("= 'Pending'")) {
            if (row.Status === 'Pending' && row.ExpiresAt.getTime() <= Date.now()) {
                row.Status = 'Expired';
                return [{ ID: row.ID }];
            }
            return [];
        }
        return [];
    });

    const provider = {
        PlatformKey: platformKey,
        ExecuteSQL: executeSQL,
        Entities: [{ Name: 'MJ: Identity Claims', SchemaName: '__mj', BaseTable: 'IdentityClaim' }],
        GetEntityObject: vi.fn(async () => createClaimObjectBackedByRow(row))
    } as unknown as IMetadataProvider;

    return { provider, executeSQL };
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

    it('keeps a Claimed row intact and skips OnRevoke when RevokeClaim runs during an in-flight RedeemClaim', async () => {
        const engine = IdentityClaimEngineServer.Instance;
        const driver = new ControlledDriver(true);
        vi.spyOn(IdentityClaimEngine.Instance, 'GetDriverInstance').mockReturnValue(driver);

        const row: SimulatedClaimRow = {
            ID: 'claim-item-1',
            ClaimTypeID: claimTypeId,
            Status: 'Pending',
            ExpiresAt: new Date(Date.now() + 60_000),
            NormalizedEmail: 'user-a@example.com',
            MagicLinkInviteID: null,
            MetadataJSON: null,
            ClaimedAt: null,
            ClaimedByUserID: null
        };
        const { provider } = createRowBackedProvider(row);
        (Metadata as unknown as { Provider: unknown }).Provider = provider;

        const redeemPromise = engine.RedeemClaim('claim-item-1', createUser(), provider);
        await driver.onClaimStarted;

        // Row is now Claimed while driver.OnClaim is still running
        expect(row.Status).toBe('Claimed');

        // Concurrent RevokeClaim must not overwrite Claimed -> Revoked or run OnRevoke
        await engine.RevokeClaim('claim-item-1', createUser('user-b', 'user-b@example.com'), provider);

        driver.ReleaseOnClaim();
        const redeemResult = await redeemPromise;

        expect(redeemResult.Success).toBe(true);
        expect(driver.entitlementGranted).toBe(true);
        expect(row.Status).toBe('Claimed');
        expect(driver.onRevokeCalled).toBe(false);
    });

    it('uses conditional SQL transition in RevokeClaim when another caller claims the row after Load', async () => {
        const engine = IdentityClaimEngineServer.Instance;
        const driver = new ControlledDriver(false);
        vi.spyOn(IdentityClaimEngine.Instance, 'GetDriverInstance').mockReturnValue(driver);

        const row: SimulatedClaimRow = {
            ID: 'claim-item-2',
            ClaimTypeID: claimTypeId,
            Status: 'Pending',
            ExpiresAt: new Date(Date.now() + 60_000),
            NormalizedEmail: 'user-a@example.com',
            MagicLinkInviteID: null,
            MetadataJSON: null,
            ClaimedAt: null,
            ClaimedByUserID: null
        };
        const { provider } = createRowBackedProvider(row);

        // Simulate Load reading Pending right before another worker transitions the DB row to Claimed
        const staleEntity = createClaimObjectBackedByRow(row);
        staleEntity.Load = vi.fn(async () => {
            staleEntity.Status = 'Pending';
            row.Status = 'Claimed';
            return true;
        });
        (provider as unknown as { GetEntityObject: ReturnType<typeof vi.fn> }).GetEntityObject = vi.fn(
            async () => staleEntity
        );

        await engine.RevokeClaim('claim-item-2', createUser('user-b', 'user-b@example.com'), provider);

        expect(row.Status).toBe('Claimed');
        expect(driver.onRevokeCalled).toBe(false);
        expect(staleEntity.Save).not.toHaveBeenCalled();
    });

    it('does not overwrite a concurrently Claimed row to Expired when RedeemClaim sees a stale expired load', async () => {
        const engine = IdentityClaimEngineServer.Instance;
        const driver = new ControlledDriver(false);
        vi.spyOn(IdentityClaimEngine.Instance, 'GetDriverInstance').mockReturnValue(driver);

        const row: SimulatedClaimRow = {
            ID: 'claim-item-3',
            ClaimTypeID: claimTypeId,
            Status: 'Pending',
            ExpiresAt: new Date(Date.now() - 5_000),
            NormalizedEmail: 'user-a@example.com',
            MagicLinkInviteID: null,
            MetadataJSON: null,
            ClaimedAt: null,
            ClaimedByUserID: null
        };
        const { provider, executeSQL } = createRowBackedProvider(row);

        // Simulate Load observing Pending with past ExpiresAt, while DB row concurrently became Claimed
        const staleEntity = createClaimObjectBackedByRow(row);
        staleEntity.Load = vi.fn(async () => {
            staleEntity.Status = 'Pending';
            staleEntity.ExpiresAt = new Date(Date.now() - 5_000);
            row.Status = 'Claimed';
            return true;
        });
        (provider as unknown as { GetEntityObject: ReturnType<typeof vi.fn> }).GetEntityObject = vi.fn(
            async () => staleEntity
        );

        const result = await engine.RedeemClaim('claim-item-3', createUser(), provider);

        expect(result.Success).toBe(false);
        expect(row.Status).toBe('Claimed');
        expect(staleEntity.Save).not.toHaveBeenCalled();
        expect(executeSQL).toHaveBeenCalled();
    });

    it('transitions a Pending expired claim to Expired via conditional PostgreSQL update', async () => {
        const engine = IdentityClaimEngineServer.Instance;
        const driver = new ControlledDriver(false);
        vi.spyOn(IdentityClaimEngine.Instance, 'GetDriverInstance').mockReturnValue(driver);

        const row: SimulatedClaimRow = {
            ID: 'claim-item-4',
            ClaimTypeID: claimTypeId,
            Status: 'Pending',
            ExpiresAt: new Date(Date.now() - 5_000),
            NormalizedEmail: 'user-a@example.com',
            MagicLinkInviteID: null,
            MetadataJSON: null,
            ClaimedAt: null,
            ClaimedByUserID: null
        };
        const { provider, executeSQL } = createRowBackedProvider(row, 'postgresql');

        const result = await engine.RedeemClaim('claim-item-4', createUser(), provider);

        expect(result.Success).toBe(false);
        expect(row.Status).toBe('Expired');
        expect(executeSQL).toHaveBeenCalledTimes(1);
        expect(executeSQL.mock.calls[0][0]).toContain(`"Status" = 'Expired'`);
        expect(executeSQL.mock.calls[0][0]).toContain(`"Status" = 'Pending'`);
    });
});
