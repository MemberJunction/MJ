import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return {
        ...actual,
        RegisterClass: () => (target: unknown) => target,
    };
});

interface StubField {
    Name: string;
    Dirty: boolean;
    OldValue: string | null;
}

const runViewMock = vi.fn();
const getSystemUserMock = vi.fn();

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    class MockRunView {
        public async RunView(params: unknown, contextUser?: unknown) {
            return runViewMock(params, contextUser);
        }
    }
    return {
        ...actual,
        RunView: MockRunView,
    };
});

vi.mock('@memberjunction/generic-database-provider', () => ({
    UserCache: {
        Instance: {
            GetSystemUser: () => getSystemUserMock(),
        },
    },
}));

vi.mock('@memberjunction/core-entities', () => {
    class StubUserPushDeviceEntity {
        public ID = 'dev-1';
        public UserID = '';
        public Platform: 'iOS' | 'Android' | 'Web' | 'Desktop' = 'Web';
        public Provider: 'Expo' | 'WebPush' | 'APNs' | 'FCM' = 'WebPush';
        public DeviceToken = '';
        public TokenHash: string | null = null;
        public IsActive = true;
        public LastError: string | null = null;
        public LastErrorAt: Date | null = null;
        public IsSaved = false;
        public ContextCurrentUser: { ID: string; Type: string } | null = null;
        public RunViewProviderToUse: unknown = { RunView: vi.fn() };
        public SuperSaveCalled = false;
        public SuperDeleteCalled = false;
        public ResultHistory: Array<{ Success: boolean; Message: string }> = [];

        protected fields = new Map<string, StubField>();

        public GetFieldByName(name: string): StubField | undefined {
            return this.fields.get(name);
        }

        public SetFieldState(name: string, dirty: boolean, oldValue: string | null): void {
            this.fields.set(name, { Name: name, Dirty: dirty, OldValue: oldValue });
        }

        protected get ActiveUser(): { ID: string; Type: string } | null {
            return this.ContextCurrentUser;
        }

        public RegisterResultHistoryEntry(entry: { Success: boolean; Message: string }): void {
            this.ResultHistory.push(entry);
        }

        public Validate(): { Success: boolean; Errors: Array<{ Source: string; Message: string }> } {
            return { Success: true, Errors: [] };
        }

        public async Save(options?: { ReplayOnly?: boolean }): Promise<boolean> {
            if (!options?.ReplayOnly) {
                const v = this.Validate();
                if (!v.Success) return false;
            }
            this.SuperSaveCalled = true;
            return true;
        }

        public async Delete(): Promise<boolean> {
            this.SuperDeleteCalled = true;
            return true;
        }
    }

    return {
        MJUserPushDeviceEntity: StubUserPushDeviceEntity,
    };
});

import {
    ComputePushDeviceTokenHash,
    MAX_PUSH_DEVICE_TOKEN_LENGTH,
    MJUserPushDeviceEntityServer,
} from '../custom/MJUserPushDeviceEntityServer.server';

type TestDevice = MJUserPushDeviceEntityServer & {
    SetFieldState(name: string, dirty: boolean, oldValue: string | null): void;
    SuperSaveCalled: boolean;
    SuperDeleteCalled: boolean;
    ResultHistory: Array<{ Success: boolean; Message: string }>;
};

describe('MJUserPushDeviceEntityServer', () => {
    const userA = { ID: '11111111-1111-4111-8111-111111111111', Type: 'User' };
    const userB = { ID: '22222222-2222-4222-8222-222222222222', Type: 'User' };
    const owner = { ID: '99999999-9999-4999-8999-999999999999', Type: 'Owner' };

    let device: TestDevice;

    beforeEach(() => {
        runViewMock.mockReset();
        runViewMock.mockResolvedValue({ Success: true, Results: [] });
        getSystemUserMock.mockReset();
        getSystemUserMock.mockReturnValue(owner);
        device = new MJUserPushDeviceEntityServer() as TestDevice;
    });

    it('computes deterministic SHA-256 TokenHash for trimmed DeviceToken including >400-char Web Push endpoints', () => {
        const longEndpoint = `https://fcm.googleapis.com/fcm/send/${'a'.repeat(650)}`;
        device.UserID = userA.ID;
        device.DeviceToken = `  ${longEndpoint}  `;
        device.ContextCurrentUser = userA as unknown as typeof device.ContextCurrentUser;

        const res = device.Validate();
        expect(res.Success).toBe(true);
        expect(device.TokenHash).toBe(ComputePushDeviceTokenHash(longEndpoint));
        expect(device.TokenHash).toHaveLength(64);
    });

    it('rejects DeviceToken exceeding MAX_PUSH_DEVICE_TOKEN_LENGTH (1000 chars)', () => {
        device.UserID = userA.ID;
        device.DeviceToken = 'x'.repeat(MAX_PUSH_DEVICE_TOKEN_LENGTH + 1);
        device.ContextCurrentUser = userA as unknown as typeof device.ContextCurrentUser;

        const res = device.Validate();
        expect(res.Success).toBe(false);
        expect(res.Errors.some((e) => e.Source === 'DeviceToken')).toBe(true);
    });

    it('blocks non-Owner users from creating, modifying, ReplayOnly-saving, or deleting another user push device', async () => {
        // Cross-user create
        device.IsSaved = false;
        device.UserID = userB.ID;
        device.DeviceToken = 'ExponentPushToken[user-b-device]';
        device.ContextCurrentUser = userA as unknown as typeof device.ContextCurrentUser;
        expect(device.Validate().Success).toBe(false);

        // Cross-user update (even if UserID changed in memory, OldValue is userB)
        device.IsSaved = true;
        device.SetFieldState('UserID', true, userB.ID);
        device.UserID = userA.ID;
        expect(device.Validate().Success).toBe(false);

        // ReplayOnly refused for non-Owner
        const replayOk = await device.Save({ ReplayOnly: true });
        expect(replayOk).toBe(false);
        expect(device.SuperSaveCalled).toBe(false);

        // Cross-user delete refused
        const deleteOk = await device.Delete();
        expect(deleteOk).toBe(false);
        expect(device.SuperDeleteCalled).toBe(false);
    });

    it('allows Owner/System user to manage and revoke any user push device', async () => {
        device.IsSaved = true;
        device.SetFieldState('UserID', false, userB.ID);
        device.UserID = userB.ID;
        device.DeviceToken = 'ExponentPushToken[user-b-device]';
        device.ContextCurrentUser = owner as unknown as typeof device.ContextCurrentUser;

        expect(await device.Save()).toBe(true);
        expect(device.SuperSaveCalled).toBe(true);
        expect(device.TokenHash).toBe(ComputePushDeviceTokenHash('ExponentPushToken[user-b-device]'));

        expect(await device.Delete()).toBe(true);
        expect(device.SuperDeleteCalled).toBe(true);
    });

    it('deactivates other users active WebPush devices sharing the same TokenHash on Save (Opus P1-4)', async () => {
        const sharedEndpoint = 'https://fcm.googleapis.com/fcm/send/shared-browser-sub';
        const staleOtherUserDevice = {
            ID: 'stale-user-a-device',
            UserID: userA.ID,
            IsActive: true,
            LastError: null as string | null,
            LastErrorAt: null as Date | null,
            Save: vi.fn().mockResolvedValue(true),
        };
        runViewMock.mockResolvedValueOnce({
            Success: true,
            Results: [staleOtherUserDevice],
        });

        device.IsSaved = false;
        device.UserID = userB.ID;
        device.Provider = 'WebPush';
        device.Platform = 'Web';
        device.IsActive = true;
        device.DeviceToken = sharedEndpoint;
        device.ContextCurrentUser = userB as unknown as typeof device.ContextCurrentUser;

        const saved = await device.Save();
        expect(saved).toBe(true);
        expect(runViewMock).toHaveBeenCalledTimes(1);
        expect(runViewMock).toHaveBeenCalledWith(
            expect.objectContaining({
                EntityName: 'MJ: User Push Devices',
                ExtraFilter: expect.stringContaining(`TokenHash='${ComputePushDeviceTokenHash(sharedEndpoint)}'`),
            }),
            owner,
        );
        expect(staleOtherUserDevice.IsActive).toBe(false);
        expect(staleOtherUserDevice.LastError).toBe('Endpoint reassigned to another user session');
        expect(staleOtherUserDevice.LastErrorAt).toBeInstanceOf(Date);
        expect(staleOtherUserDevice.Save).toHaveBeenCalledTimes(1);
    });
});
