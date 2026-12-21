import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GetGlobalObjectStore, RegisterClassEx } from '@memberjunction/global';
import type { BaseEntity } from '../generic/baseEntity';
import { CompositeKey } from '../generic/compositeKey';
import { EntityPermissionType } from '../generic/entityInfo';
import type { IMetadataProvider } from '../generic/interfaces';
import type { UserInfo } from '../generic/securityInfo';
import { StampRecordAsSystem } from '../generic/systemStamp';
import { WellKnownUserSource } from '../generic/wellKnownUserSource';

/**
 * StampRecordAsSystem (#7920): the server's own bookkeeping on a record ("last used at") is saved as
 * the MJ system user, so it does not depend on what the person who triggered it may edit.
 */
const { logError } = vi.hoisted(() => ({ logError: vi.fn() }));
vi.mock('../generic/logging', async () => ({
    ...(await vi.importActual<typeof import('../generic/logging')>('../generic/logging')),
    LogError: logError,
}));

const SYSTEM = { ID: 'system-id', Name: 'System', Email: 'system@example.com' } as unknown as UserInfo;
const READER = { ID: 'reader-id', Name: 'Dana', Email: 'dana@example.com' } as unknown as UserInfo;
const KEY = CompositeKey.FromID('c1'); // first-pk-ok: test key for a stub entity

let systemUser: UserInfo | null = SYSTEM;

@RegisterClassEx(WellKnownUserSource, { priority: 20, skipNullKeyWarning: true })
class StampTestUserSource extends WellKnownUserSource {
    public override async GetSystemUser(_provider: IMetadataProvider): Promise<UserInfo | null> {
        return systemUser;
    }
}

interface StubOptions {
    /** IDs of the users who may update the entity. */
    Editors: string[];
    Exists?: boolean;
    SaveResult?: boolean;
    LoadThrows?: string;
}

/** A provider whose one record allows only `Editors` to write, and which counts database calls. */
function stub(entityName: string, o: StubOptions) {
    const record = { LastUsedAt: null as Date | null, LatestResult: { CompleteMessage: 'deadlock victim' } };
    const calls = { users: [] as string[], loads: 0, saves: 0 };
    const provider = {
        GetEntityObject: async (_name: string, user: UserInfo) => {
            calls.users.push(user.ID);
            return Object.assign(record, {
                CheckPermissions: (type: EntityPermissionType) => type === EntityPermissionType.Read || o.Editors.includes(user.ID),
                InnerLoad: async () => {
                    calls.loads++;
                    if (o.LoadThrows) throw new Error(o.LoadThrows);
                    return o.Exists ?? true;
                },
                Save: async () => { calls.saves++; return o.SaveResult ?? true; },
            });
        },
    } as unknown as IMetadataProvider;
    const stamp = (caller?: UserInfo) => StampRecordAsSystem<BaseEntity & { LastUsedAt: Date | null }>({
        EntityName: entityName, Key: KEY, Provider: provider, Caller: caller,
        Apply: r => { r.LastUsedAt = new Date(0); },
    });
    return { record, calls, stamp, provider };
}

describe('StampRecordAsSystem', () => {
    beforeEach(() => {
        systemUser = SYSTEM;
        logError.mockClear();
        WellKnownUserSource.ResetInstance();
        expect(GetGlobalObjectStore()).toBeTruthy();
        expect(WellKnownUserSource.Instance).toBeInstanceOf(StampTestUserSource);
    });

    it('saves as the system user when the caller may not edit the entity', async () => {
        const { record, calls, stamp } = stub('E1', { Editors: [SYSTEM.ID] });
        await expect(stamp(READER)).resolves.toBe('Stamped');
        expect(calls.users).toEqual([SYSTEM.ID]);
        expect(record.LastUsedAt).toEqual(new Date(0));
        expect(logError).not.toHaveBeenCalled();
    });

    it('saves as the caller when the process has no system user', async () => {
        systemUser = null;
        const { calls, stamp } = stub('E2', { Editors: [READER.ID] });
        await expect(stamp(READER)).resolves.toBe('Stamped');
        expect(calls.users).toEqual([READER.ID]);
    });

    it('refuses without a user rather than borrowing whichever user the provider holds', async () => {
        systemUser = null;
        const { calls, stamp } = stub('E3', { Editors: [SYSTEM.ID] });
        await expect(stamp()).resolves.toBe('Refused');
        expect(calls.users).toEqual([]);
    });

    it('logs a refused system user once, by ID, and never reaches the database', async () => {
        const { calls, stamp } = stub('E4', { Editors: [] });
        for (let i = 0; i < 3; i++) {
            await expect(stamp(READER)).resolves.toBe('Refused');
        }
        expect(calls.loads + calls.saves).toBe(0);
        expect(logError).toHaveBeenCalledTimes(1);
        const message = String(logError.mock.calls[0][0]);
        expect(message).toContain('E4');
        expect(message).toContain(SYSTEM.ID);
        expect(message).not.toContain(SYSTEM.Email);
    });

    it('without a system user, logs refused callers once in total, identifies none, and says what is missing', async () => {
        systemUser = null;
        const { stamp } = stub('E8', { Editors: [] });
        for (const id of ['reader-1', 'reader-2', 'reader-3']) {
            await expect(stamp({ ...READER, ID: id } as UserInfo)).resolves.toBe('Refused');
        }
        expect(logError).toHaveBeenCalledTimes(1);
        const message = String(logError.mock.calls[0][0]);
        expect(message).toContain('no system user');
        expect(message).not.toMatch(/reader-\d|Dana|dana@example/);
    });

    it('saves what an async Apply sets', async () => {
        const { record, provider } = stub('E9', { Editors: [SYSTEM.ID] });
        let savedValue: Date | null = null;
        const outcome = await StampRecordAsSystem<BaseEntity & { LastUsedAt: Date | null }>({
            EntityName: 'E9', Key: KEY, Provider: provider,
            Apply: async r => {
                r.Save = async () => { savedValue = record.LastUsedAt; return true; };
                await Promise.resolve();
                r.LastUsedAt = new Date(0);
            },
        });
        expect(outcome).toBe('Stamped');
        expect(savedValue).toEqual(new Date(0));
    });

    it('reports a deleted record without logging', async () => {
        const { calls, stamp } = stub('E5', { Editors: [SYSTEM.ID], Exists: false });
        await expect(stamp(READER)).resolves.toBe('NotFound');
        expect(calls.saves).toBe(0);
        expect(logError).not.toHaveBeenCalled();
    });

    it('logs a failed save with its reason and does not throw', async () => {
        const { stamp } = stub('E6', { Editors: [SYSTEM.ID], SaveResult: false });
        await expect(stamp(READER)).resolves.toBe('Failed');
        expect(logError).toHaveBeenCalledWith(expect.stringContaining('deadlock victim'));
    });

    it('logs a thrown load and does not throw', async () => {
        const { stamp } = stub('E7', { Editors: [SYSTEM.ID], LoadThrows: 'connection lost' });
        await expect(stamp(READER)).resolves.toBe('Failed');
        expect(logError).toHaveBeenCalledWith(expect.stringContaining('connection lost'));
    });
});
