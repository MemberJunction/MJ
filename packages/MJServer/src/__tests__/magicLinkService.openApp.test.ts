/**
 * MagicLinkService: redemption never turns an open application into an allowlist (issue #3537).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
    runViewResults: [] as Array<{ ID: string; RoleID: string }>,
    runViewSuccess: true,
    runViewCalls: [] as Array<{ ExtraFilter?: string }>,
    savedAppRoles: [] as Array<Record<string, unknown>>,
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    class FakeRunView {
        async RunView(params: { ExtraFilter?: string }) {
            mocks.runViewCalls.push(params);
            return { Success: mocks.runViewSuccess, Results: mocks.runViewResults, ErrorMessage: mocks.runViewSuccess ? undefined : 'boom' };
        }
    }
    class FakeMetadata {
        async GetEntityObject() {
            const row: Record<string, unknown> = {
                NewRecord: () => undefined,
                Save: async () => {
                    mocks.savedAppRoles.push({ ApplicationID: row.ApplicationID, RoleID: row.RoleID, CanAccess: row.CanAccess });
                    return true;
                },
            };
            return row;
        }
    }
    return { ...actual, RunView: FakeRunView, Metadata: FakeMetadata };
});
vi.mock('@memberjunction/generic-database-provider', () => ({
    UserCache: { Instance: { Users: [] } },
}));
vi.mock('@memberjunction/communication-engine', () => ({
    CommunicationEngine: {
        Instance: {
            Config: vi.fn(async () => undefined),
            SendSingleMessage: vi.fn(async () => ({ Success: true })),
        },
    },
}));
vi.mock('@memberjunction/communication-types', () => ({
    Message: class {},
}));
vi.mock('../config.js', () => ({
    configInfo: { cors: { allowedOrigins: [] } },
}));
vi.mock('../isolatedProvider.js', () => ({
    CreateIsolatedProvider: async () => {
        throw new Error('provisioning is not exercised in this suite');
    },
}));

import type { UserInfo } from '@memberjunction/core';
import type { MagicLinkConfig } from '../config.js';
import { DecideAppAccessGrant, MagicLinkService } from '../auth/magicLink/MagicLinkService.js';

function makeConfig(): MagicLinkConfig {
    return {
        enabled: true,
        audience: 'mj-magic-link',
        restrictedRoleName: 'External Guest',
        grantableRoleNames: ['External Guest'],
        inviteIssuerRoleNames: ['Invite Issuer'],
        defaultExpiresInHours: 24,
        sessionTokenTtlHours: 8,
        explorerUrl: 'https://explorer.example.com',
        communicationProvider: 'SendGrid',
        fromAddress: 'noreply@example.com',
        provisioningGuard: 'block',
        rateLimitWindowMs: 60_000,
        redeemRateLimitMax: 20,
        createRateLimitMax: 20,
    } as MagicLinkConfig;
}

describe('open applications at redemption (#3537)', () => {
    const service = new MagicLinkService('https://api.example.com', makeConfig());
    const contextUser = { ID: 'ctx' } as UserInfo;

    beforeEach(() => {
        mocks.runViewResults = [];
        mocks.runViewSuccess = true;
        mocks.runViewCalls = [];
        mocks.savedAppRoles = [];
    });

    it('DecideAppAccessGrant: open, already granted, or grant', () => {
        expect(DecideAppAccessGrant([], 'ROLE-A')).toBe('open');
        expect(DecideAppAccessGrant([{ RoleID: 'role-a' }], 'ROLE-A')).toBe('already-granted');
        expect(DecideAppAccessGrant([{ RoleID: 'role-b' }], 'role-a')).toBe('grant');
    });

    it('creates no Application Roles row for an application that has none, so it stays open', async () => {
        await service['ensureAppAccess']('role-guest', 'app-open', contextUser);

        expect(mocks.savedAppRoles).toHaveLength(0);
        expect(mocks.runViewCalls[0].ExtraFilter).toBe("ApplicationID = 'app-open'");
    });

    it('adds the invited role once to an allowlisted application', async () => {
        mocks.runViewResults = [{ ID: 'ar-1', RoleID: 'role-staff' }];

        await service['ensureAppAccess']('role-guest', 'app-allowlisted', contextUser);

        expect(mocks.savedAppRoles).toEqual([{ ApplicationID: 'app-allowlisted', RoleID: 'role-guest', CanAccess: true }]);
    });

    it('writes nothing when the role already has a row', async () => {
        mocks.runViewResults = [{ ID: 'ar-1', RoleID: 'ROLE-GUEST' }];

        await service['ensureAppAccess']('role-guest', 'app-allowlisted', contextUser);

        expect(mocks.savedAppRoles).toHaveLength(0);
    });

    it('writes nothing when the role rows cannot be read', async () => {
        mocks.runViewSuccess = false;

        await service['ensureAppAccess']('role-guest', 'app-x', contextUser);

        expect(mocks.savedAppRoles).toHaveLength(0);
    });
});

describe('MagicLinkService invite email', () => {
    it('marks the invite email as containing secrets, so its link is not logged', async () => {
        const service = new MagicLinkService('https://api.example.com', makeConfig());
        const { CommunicationEngine } = await import('@memberjunction/communication-engine');
        const send = vi.mocked(CommunicationEngine.Instance.SendSingleMessage);
        send.mockClear();

        const sent = await (service as unknown as {
            sendInviteEmail(email: string, url: string, appName: string, user: UserInfo): Promise<boolean>;
        }).sendInviteEmail('recipient@example.com', 'https://api.example.com/redeem?t=x', 'Forms', { ID: 'ctx' } as UserInfo);

        expect(sent).toBe(true);
        expect(send).toHaveBeenCalledTimes(1);
        expect(send.mock.calls[0][2]).toMatchObject({ ContainsSecrets: true });
    });
});
