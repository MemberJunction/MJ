import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DatabaseProviderBase, type UserInfo } from '@memberjunction/core';
import { CheckActionRunAuthorization } from '@memberjunction/actions-base';
import { UserCache } from '@memberjunction/sqlserver-dataprovider';
import { MJUserRoutineEntityServer } from '../custom/MJUserRoutineEntityServer.server';

vi.mock('@memberjunction/actions-base', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/actions-base')>();
    return { ...actual, CheckActionRunAuthorization: vi.fn() };
});

describe('MJUserRoutineEntityServer.ValidateAsync action authorization', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('validates the prospective target action as the routine owner even when saved by an administrator', async () => {
        const owner = { ID: '11111111-1111-1111-1111-111111111111', IsActive: true } as UserInfo;
        const admin = { ID: '22222222-2222-2222-2222-222222222222', Type: 'Owner', IsActive: true } as UserInfo;
        const system = { ID: '33333333-3333-3333-3333-333333333333', Type: 'Owner', IsActive: true } as UserInfo;

        vi.spyOn(UserCache, 'Instance', 'get').mockReturnValue({
            GetSystemUser: () => system,
            Users: [owner, admin, system],
        } as unknown as UserCache);

        const provider = Object.create(DatabaseProviderBase.prototype) as DatabaseProviderBase;
        Object.defineProperty(provider, 'GetEntityObject', {
            value: vi.fn().mockResolvedValue({
                ID: '44444444-4444-4444-4444-444444444444',
                Status: 'Active',
                Load: vi.fn().mockResolvedValue(true),
            }),
            configurable: true,
        });

        const routine = Object.create(MJUserRoutineEntityServer.prototype) as MJUserRoutineEntityServer;
        Object.defineProperty(routine, 'ContextCurrentUser', { value: admin, configurable: true });
        Object.defineProperty(routine, 'ProviderToUse', { value: provider, configurable: true });
        Object.defineProperty(routine, 'IsSaved', { value: false, configurable: true });
        Object.defineProperty(routine, 'TargetType', { value: 'Action', configurable: true });
        Object.defineProperty(routine, 'TargetID', { value: '44444444-4444-4444-4444-444444444444', configurable: true });
        Object.defineProperty(routine, 'UserID', { value: owner.ID, configurable: true });
        Object.defineProperty(routine, 'GetFieldByName', { value: () => ({ Dirty: true }), configurable: true });
        vi.spyOn(Object.getPrototypeOf(MJUserRoutineEntityServer.prototype), 'ValidateAsync').mockResolvedValue({ Success: true, Errors: [] });

        const check = vi.mocked(CheckActionRunAuthorization);
        check.mockResolvedValueOnce(null).mockResolvedValueOnce({ ActionID: routine.TargetID, Reason: 'denied' });

        expect((await routine.ValidateAsync()).Success).toBe(true);
        expect(check).toHaveBeenCalledWith([routine.TargetID], owner, provider, system);
        expect((await routine.ValidateAsync()).Success).toBe(false);
    });

    it('allows routine lifecycle updates to Status/NextRunAt/LastRunAt without rechecking unchanged target', async () => {
        const routine = Object.create(MJUserRoutineEntityServer.prototype) as MJUserRoutineEntityServer;
        Object.defineProperty(routine, 'IsSaved', { value: true, configurable: true });
        Object.defineProperty(routine, 'TargetType', { value: 'Action', configurable: true });
        Object.defineProperty(routine, 'GetFieldByName', { value: () => ({ Dirty: false }), configurable: true });
        vi.spyOn(Object.getPrototypeOf(MJUserRoutineEntityServer.prototype), 'ValidateAsync').mockResolvedValue({ Success: true, Errors: [] });

        expect((await routine.ValidateAsync()).Success).toBe(true);
        expect(CheckActionRunAuthorization).not.toHaveBeenCalled();
    });
});
