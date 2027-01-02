/**
 * CredentialEngine — its own bookkeeping does not depend on what the caller may edit (#7920).
 *
 * A caller who may not update credential rows (the stock `UI` role) had every
 * `LastUsedAt` save refused, and each refusal was retried on the next read. These tests drive the
 * real `GetCredential`, throttle, write queue and touch; only the records are stubs.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LogError } from '@memberjunction/core';
import { WellKnownUserSource } from '../../../../MJCore/src/generic/wellKnownUserSource';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJCredentialEntity, MJCredentialTypeEntity } from '@memberjunction/core-entities';
import { CredentialEngine } from '../CredentialEngine';

// The package aliases `@memberjunction/core` to a mock. The stamp and the identity lookup are the
// behavior under test here, so this file puts the real ones back, sharing the mock's LogError spy.
vi.mock('../../../../MJCore/src/generic/logging', async () => ({
    LogError: (await vi.importActual<typeof import('../__mocks__/core')>('../__mocks__/core')).LogError,
}));
vi.mock('@memberjunction/core', async () => ({
    ...(await vi.importActual<typeof import('../__mocks__/core')>('../__mocks__/core')),
    ...(await import('../../../../MJCore/src/generic/systemStamp')),
    ...(await import('../../../../MJCore/src/generic/wellKnownUserSource')),
    CompositeKey: (await import('../../../../MJCore/src/generic/compositeKey')).CompositeKey,
}));

const TYPE_ID = '00000000-0000-0000-0000-0000000000A1';
const CREDENTIAL_ID = '00000000-0000-0000-0000-0000000000C1';
const READER = { ID: '00000000-0000-0000-0000-0000000000F1', Name: 'Dana', Email: 'dana@example.com' } as unknown as UserInfo;
const SYSTEM = { ID: '00000000-0000-0000-0000-0000000000F2', Name: 'System', Email: 'system@example.com' } as unknown as UserInfo;

interface EngineInternals {
    _loaded: boolean;
    _isLoaded: boolean;
    _credentials: MJCredentialEntity[];
    _credentialTypes: MJCredentialTypeEntity[];
    _lastTimestampTouchAt: Map<string, number>;
    _auditRefusalLogged: boolean;
    _credentialWriteChains: Map<string, Promise<void>>;
}

/** A save by anyone but the system user is refused, with the message BaseEntity produces. */
function seedEngine() {
    const engine = CredentialEngine.Instance;
    const internals = engine as unknown as EngineInternals;
    internals._loaded = true;
    internals._isLoaded = true;
    internals._credentialTypes = [{ ID: TYPE_ID, Name: 'API Key', ValidationEndpoint: 'https://example.invalid' } as unknown as MJCredentialTypeEntity];
    internals._credentials = [{
        ID: CREDENTIAL_ID, Name: 'Key', CredentialTypeID: TYPE_ID, Values: JSON.stringify({ apiKey: 'k' }), IsActive: true, IsDefault: false, ExpiresAt: null,
    } as unknown as MJCredentialEntity];
    internals._lastTimestampTouchAt.clear();
    internals._auditRefusalLogged = false;
    engine.TimestampTouchIntervalMs = 60_000;

    /** One entry per save: which entity, as whom, and which fields were set on it. */
    const saves: Array<{ Entity: string; User: string; Set: Record<string, unknown>; Saved: boolean }> = [];
    let auditSaves = true;
    const provider = {
        EntityByName: (name: string) =>
            name.trim().toLowerCase() === 'mj: credentials'
                ? {
                      ID: 'cred-entity-id',
                      Name: 'MJ: Credentials',
                      CheckPermissions: (u: UserInfo, perm: string) => u.ID === READER.ID && perm === 'Read',
                  }
                : undefined,
        GetEntityObject: async (entityName: string, user: UserInfo) => {
            const set: Record<string, unknown> = {};
            const mayWrite = () => user.ID === SYSTEM.ID || (entityName === 'MJ: Audit Logs' && auditSaves);
            const save = async () => {
                const saved = mayWrite();
                saves.push({ Entity: entityName, User: user.ID, Set: { ...set }, Saved: saved });
                return saved;
            };
            const own: Record<string, unknown> = {
                NewRecord: () => undefined,
                Load: async () => true,
                InnerLoad: async () => true,
                CheckPermissions: () => mayWrite(),
                Save: save,
                LatestResult: { CompleteMessage: `User: ${user.Name} (ID: ${user.ID}, Email: ${user.Email}) Does NOT have permission` },
            };
            return new Proxy(own, {
                get: (target, key: string) => (key in target ? target[key] : set[key]),
                set: (_target, key: string, value) => { set[key] = value; return true; },
            });
        },
    } as unknown as IMetadataProvider;
    Object.defineProperty(engine, 'ProviderToUse', { configurable: true, get: () => provider });
    return {
        engine,
        saves,
        stamps: () => saves.filter(s => s.Entity === 'MJ: Credentials'),
        refuseAuditFromCallers: () => { auditSaves = false; },
        /** Waits for the fire-and-forget touches to finish. */
        drain: async () => {
            await new Promise(resolve => setTimeout(resolve, 0));
            await Promise.all(internals._credentialWriteChains.values());
        },
    };
}

/** Makes this process have (or not have) an MJ system user. */
function systemUserIs(user: UserInfo | null): void {
    vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(user);
}

const loggedText = () => vi.mocked(LogError).mock.calls.map(c => String(c[0])).join('\n');

describe('CredentialEngine usage stamps for a caller who may not edit credentials', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        vi.mocked(LogError).mockClear();
        systemUserIs(SYSTEM);
    });

    it('records LastUsedAt, sets no other column, and logs nothing', async () => {
        const { engine, stamps, drain } = seedEngine();
        await engine.GetCredential('Key', { contextUser: READER });
        await drain();
        expect(stamps()).toEqual([{ Entity: 'MJ: Credentials', User: SYSTEM.ID, Set: { LastUsedAt: expect.any(Date) }, Saved: true }]);
        expect(LogError).not.toHaveBeenCalled();
    });

    it('records LastValidatedAt the same way', async () => {
        const { engine, stamps, drain } = seedEngine();
        await engine.ValidateCredential(CREDENTIAL_ID, READER);
        await drain();
        expect(stamps()).toEqual([{ Entity: 'MJ: Credentials', User: SYSTEM.ID, Set: { LastValidatedAt: expect.any(Date) }, Saved: true }]);
    });

    it('attempts a refused stamp at most once per interval, and names no person in the log', async () => {
        systemUserIs(null); // no system user, so the stamp runs as the caller and is refused
        const { engine, stamps, drain } = seedEngine();
        for (let i = 0; i < 5; i++) {
            await engine.GetCredential('Key', { contextUser: READER });
            await drain();
        }
        expect(stamps().length).toBeLessThanOrEqual(1);
        expect(vi.mocked(LogError).mock.calls.length).toBeLessThanOrEqual(1);
        expect(loggedText()).not.toContain(READER.Email);
    });

    it('writes the access audit row even when the caller may not create audit logs, and still names the caller', async () => {
        const { engine, saves, refuseAuditFromCallers, drain } = seedEngine();
        refuseAuditFromCallers();
        await engine.GetCredential('Key', { contextUser: READER });
        await drain();
        const audit = saves.filter(s => s.Entity === 'MJ: Audit Logs');
        expect(audit).toHaveLength(1);
        expect(audit[0]).toMatchObject({ Saved: true, User: SYSTEM.ID, Set: { UserID: READER.ID, Status: 'Success' } });
    });

    it('reports a refused audit row once, not on every read, and names no person', async () => {
        systemUserIs(null);
        const { engine, refuseAuditFromCallers, drain } = seedEngine();
        refuseAuditFromCallers();
        for (let i = 0; i < 5; i++) {
            await engine.GetCredential('Key', { contextUser: READER });
            await drain();
        }
        const lines = vi.mocked(LogError).mock.calls.map(c => String(c[0])).filter(l => l.includes('credential access'));
        expect(lines).toHaveLength(1);
        expect(loggedText()).not.toContain(READER.Email);
    });
});
