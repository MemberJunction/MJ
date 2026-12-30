import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { UserInfo } from '@memberjunction/core';

const {
    sendSingleMessageMock,
    resolveSenderMock,
    TEMPLATE_ID,
    USER_ID,
    SENDER_ID,
} = vi.hoisted(() => ({
    sendSingleMessageMock: vi.fn(),
    resolveSenderMock: vi.fn(),
    TEMPLATE_ID: '11111111-1111-4111-8111-111111111111',
    USER_ID: '22222222-2222-4222-8222-222222222222',
    SENDER_ID: '33333333-3333-4333-8333-333333333333',
}));

vi.mock('@memberjunction/communication-engine', () => ({
    CommunicationEngine: {
        Instance: {
            Loaded: true,
            Providers: [{ Name: 'SendGrid' }, { Name: 'MSGraph' }],
            Config: vi.fn().mockResolvedValue(undefined),
            SendSingleMessage: sendSingleMessageMock,
        },
    },
    ResolveNotificationCommunicationSender: resolveSenderMock,
}));

vi.mock('@memberjunction/templates', () => ({
    TemplateEngineServer: {
        Instance: {
            Loaded: true,
            Templates: [{ ID: TEMPLATE_ID, Name: 'Alert Template' }],
            Config: vi.fn().mockResolvedValue(undefined),
        },
    },
}));

vi.mock('@memberjunction/generic-database-provider', () => ({
    UserCache: {
        Instance: {
            Users: [{ ID: USER_ID, Email: 'alex@icf-example.org', Name: 'Alex' }],
        },
    },
}));

import { NotificationEngine } from '../NotificationEngine.js';

describe('NotificationEngine CommunicationSender fail-closed delivery & M365 RBAC script', () => {
    const contextUser = { ID: USER_ID } as unknown as UserInfo;
    const emailType = { ID: '44444444-4444-4444-8444-444444444444', Name: 'Alert', EmailTemplateID: TEMPLATE_ID };
    let engine: NotificationEngine;

    beforeEach(() => {
        vi.clearAllMocks();
        engine = new NotificationEngine();
        NotificationEngine.EmailSenderID = undefined;
        delete process.env.NOTIFICATION_SENDER_ID;
        sendSingleMessageMock.mockResolvedValue({ Success: true });
    });

    afterEach(() => {
        NotificationEngine.EmailSenderID = undefined;
        delete process.env.NOTIFICATION_SENDER_ID;
    });

    const invokeSendEmail = (senderId?: string) =>
        (engine as unknown as { sendEmail(p: unknown, t: unknown, u: unknown): Promise<boolean> }).sendEmail(
            {
                userId: USER_ID,
                typeNameOrId: 'Alert',
                title: 'Meeting Update',
                message: 'Updated to 3pm.',
                ...(senderId !== undefined ? { senderId } : {}),
            },
            emailType,
            contextUser
        );

    it('sends via resolved CommunicationSender with disableEnvironmentFallback: true', async () => {
        NotificationEngine.EmailSenderID = SENDER_ID;
        resolveSenderMock.mockResolvedValue({
            Success: true,
            SenderID: SENDER_ID,
            ProviderName: 'MSGraph',
            FromEmail: 'notifications@icf-example.org',
            FromName: 'ICF Notifications',
            Credentials: { tenantId: 't1', clientId: 'c1', clientSecret: 's1', disableEnvironmentFallback: true },
        });

        const ok = await invokeSendEmail();
        expect(ok).toBe(true);
        expect(sendSingleMessageMock).toHaveBeenCalledTimes(1);
        expect(sendSingleMessageMock.mock.calls[0][0]).toBe('MSGraph');
        expect(sendSingleMessageMock.mock.calls[0][5]).toMatchObject({ disableEnvironmentFallback: true });
    });

    it('fails closed without falling back to SendGrid when sender is whitespace-only or resolution fails', async () => {
        process.env.NOTIFICATION_SENDER_ID = SENDER_ID;
        NotificationEngine.EmailSenderID = '   ';
        const whitespaceRes = await invokeSendEmail();
        expect(whitespaceRes).toBe(false);
        expect(sendSingleMessageMock).not.toHaveBeenCalled();

        NotificationEngine.EmailSenderID = SENDER_ID;
        resolveSenderMock.mockResolvedValue({
            Success: false,
            SenderID: SENDER_ID,
            ErrorMessage: 'Sender has no CredentialID',
        });
        const failRes = await invokeSendEmail();
        expect(failRes).toBe(false);
        expect(sendSingleMessageMock).not.toHaveBeenCalled();
    });

    it('enforces M365 Exchange RBAC hardening invariants in scripts/setup-m365-comms.ps1', () => {
        const scriptPath = path.resolve(__dirname, '../../../../../scripts/setup-m365-comms.ps1');
        const content = fs.readFileSync(scriptPath, 'utf8');
        expect(content).toContain('SupportsShouldProcess = $true');
        expect(content).toContain('b633e1c5-b582-4048-a93e-9f11b44c7e96');
        expect(content).toContain('Get-MgServicePrincipalAppRoleAssignment -ServicePrincipalId $ServicePrincipal.Id -All -ErrorAction Stop');
        expect(content).toContain("RecipientTypeDetails -ne 'SharedMailbox'");
        expect(content).toContain('ExternalDirectoryObjectId');
        expect(content).toContain('Test-ServicePrincipalAuthorization -Identity $notifApp.AppId -Resource $NotificationsMailbox');
        expect(content).toContain('Test-ServicePrincipalAuthorization -Identity $notifApp.AppId -Resource $CanaryUserMailbox');
        expect(content).toContain('Set-AzKeyVaultSecret');
        expect(content).toContain('Get-ManagementRoleAssignment -RoleAssignee');
        expect(content).toContain('Application Exchange Full Access');
        expect(content).toContain('Remove-MgApplicationPassword');
        expect(content).not.toMatch(/Out-File|Set-Content|Add-Content/i);
        expect(content).not.toMatch(/NotificationsClientSecret\s*=/);
    });
});
