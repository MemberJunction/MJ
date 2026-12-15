import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WellKnownUserSource, type IMetadataProvider, type RemoteOpServerContext, type UserInfo } from '@memberjunction/core';
import { AuthorizeTelemetryConsent } from '../operations/telemetry-auth';
import { TelemetryGetConsentServerOperation, TelemetrySetConsentServerOperation } from '../operations/TelemetryConsentOperations';
import { FakeTelemetryDB } from './telemetry/fake-telemetry-db';

const NO_AUTHORIZATIONS = { Authorizations: [] } as unknown as IMetadataProvider;
const SYSTEM = { ID: 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E' } as UserInfo;
const OWNER = { ID: 'A0000000-0000-0000-0000-00000000000A', IsActive: true, Type: 'Owner' } as UserInfo;
const CONFIG = 'MJ: Telemetry Configs';
const JOB = 'MJ: Scheduled Jobs';

describe('AuthorizeTelemetryConsent', () => {
    it('refuses a call with no user', () => {
        expect(AuthorizeTelemetryConsent(undefined, NO_AUTHORIZATIONS)).toBe(false);
    });
    it('allows an Owner user', () => {
        expect(AuthorizeTelemetryConsent({ IsActive: true, Type: 'Owner' } as UserInfo, NO_AUTHORIZATIONS)).toBe(true);
    });
    it('refuses a user without the authorization', () => {
        expect(AuthorizeTelemetryConsent({ IsActive: true, Type: 'User', UserRoles: [] } as unknown as UserInfo, NO_AUTHORIZATIONS)).toBe(false);
    });
    it('refuses an inactive Owner', () => {
        expect(AuthorizeTelemetryConsent({ IsActive: false, Type: 'Owner' } as UserInfo, NO_AUTHORIZATIONS)).toBe(false);
    });
});

describe('telemetry consent operations', () => {
    let db: FakeTelemetryDB;

    function context(): RemoteOpServerContext {
        return { provider: db.Provider, user: OWNER, emitProgress: vi.fn() } as unknown as RemoteOpServerContext;
    }

    beforeEach(() => {
        db = new FakeTelemetryDB();
        db.Seed(JOB, [{ ID: 'AD2B8341-0F32-422D-BF48-F137FAE85FC1', Status: 'Disabled' }]);
        db.SystemUserID = SYSTEM.ID;
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(SYSTEM);
    });
    afterEach(() => vi.restoreAllMocks());

    it('reads the consent and the queue as the system user after the caller is authorized', async () => {
        const res = await new TelemetryGetConsentServerOperation().ExecuteServer({}, context());
        expect(res.Success).toBe(true);
        expect(db.Table(CONFIG)).toHaveLength(1);
        expect(new Set(db.RunViews.map((r) => r.UserID))).toEqual(new Set([SYSTEM.ID]));
    });

    it('saves the tier as the system user and records the caller as the user who chose the tier', async () => {
        const res = await new TelemetrySetConsentServerOperation().ExecuteServer({ ConsentTier: 'HealthOnly' }, context());
        expect(res.Success).toBe(true);
        expect(res.Output?.ConsentTier).toBe('HealthOnly');
        expect(db.Table(CONFIG)[0].ConsentChangedByUserID).toBe(OWNER.ID);
        expect(db.Table(JOB)[0].Status).toBe('Active');
    });

    it('saves nothing when this server has no system user', async () => {
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(null);
        db.SystemUserID = null;
        const res = await new TelemetrySetConsentServerOperation().ExecuteServer({ ConsentTier: 'HealthOnly' }, context());
        expect(res.Success).toBe(false);
        expect(db.Saves).toEqual([]);
    });
});
