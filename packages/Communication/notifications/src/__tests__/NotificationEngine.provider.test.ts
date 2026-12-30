import { afterEach, describe, expect, it, vi } from 'vitest';
import { type IMetadataProvider, type RunViewParams, UserInfo } from '@memberjunction/core';
import {
    type MJTemplateEntityExtended,
    type MJUserNotificationEntity,
    type MJUserNotificationPreferenceEntity,
    type MJUserNotificationTypeEntity,
    UserInfoEngine,
} from '@memberjunction/core-entities';
import { CommunicationEngine } from '@memberjunction/communication-engine';
import { TemplateEngineServer } from '@memberjunction/templates';
import { NotificationEngine } from '../NotificationEngine.js';

interface MockNotificationRecord {
    ID: string;
    NotificationTypeID: string;
    UserID: string;
    Title: string;
    Message: string;
    Unread: boolean;
    NewRecord: ReturnType<typeof vi.fn>;
    Save: ReturnType<typeof vi.fn>;
}

function makeNotificationStub(id: string): MockNotificationRecord {
    return {
        ID: id,
        NotificationTypeID: '',
        UserID: '',
        Title: '',
        Message: '',
        Unread: false,
        NewRecord: vi.fn(),
        Save: vi.fn().mockResolvedValue(true),
    };
}

describe('NotificationEngine multi-provider metadata, preference, and template isolation', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('isolates notification types, preferences, recipients, and email templates when provider B differs from initialized provider A', async () => {
        const engine = NotificationEngine.Instance;
        const user = new UserInfo(null, { ID: '22222222-2222-4222-8222-222222222222', IsActive: true });

        const typeA = {
            ID: '11111111-1111-4111-8111-111111111111',
            Name: 'User Routine',
            AllowUserPreference: true,
            DefaultInApp: true,
            DefaultEmail: false,
            DefaultSMS: false,
        } as MJUserNotificationTypeEntity;

        const typeB = {
            ID: '99999999-9999-4999-8999-999999999999',
            Name: 'User Routine',
            AllowUserPreference: true,
            DefaultInApp: true,
            DefaultEmail: true,
            DefaultSMS: false,
            EmailTemplateID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        } as MJUserNotificationTypeEntity;

        const emailTemplateB = { ID: typeB.EmailTemplateID, Name: 'B Email', Content: [], Params: [] } as unknown as MJTemplateEntityExtended;
        const notifA = makeNotificationStub('notif-a');
        const notifB = makeNotificationStub('notif-b');

        const providerA = {
            GetEntityObject: vi.fn().mockResolvedValue(notifA as unknown as MJUserNotificationEntity),
            RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        let providerBPrefResult: { Success: boolean; Results: MJUserNotificationPreferenceEntity[]; ErrorMessage?: string } = {
            Success: true,
            Results: [],
        };

        const providerB = {
            GetEntityObject: vi.fn().mockResolvedValue(notifB as unknown as MJUserNotificationEntity),
            RunView: vi.fn().mockImplementation(async (params: RunViewParams) => {
                if (params.EntityName === 'MJ: User Notification Types') {
                    return { Success: true, Results: [typeB] };
                }
                if (params.EntityName === 'MJ: User Notification Preferences') {
                    return providerBPrefResult;
                }
                if (params.EntityName === 'MJ: Users') {
                    return { Success: true, Results: [{ ID: user.ID, Email: 'b-user@example.com' }] };
                }
                if (params.EntityName === 'MJ: Templates') {
                    const filter = typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '';
                    if (filter.includes(typeB.EmailTemplateID!)) return { Success: true, Results: [emailTemplateB] };
                    return { Success: true, Results: [] };
                }
                return { Success: true, Results: [] };
            }),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        vi.spyOn(engine, 'Loaded', 'get').mockReturnValue(true);
        vi.spyOn(engine, 'ProviderToUse', 'get').mockReturnValue(providerA);
        vi.spyOn(engine as unknown as { TryThrowIfNotLoaded: () => void }, 'TryThrowIfNotLoaded').mockImplementation(() => undefined);
        vi.spyOn(UserInfoEngine.Instance, 'Loaded', 'get').mockReturnValue(true);
        vi.spyOn(UserInfoEngine.Instance, 'ProviderToUse', 'get').mockReturnValue(providerA);
        vi.spyOn(UserInfoEngine.Instance, 'NotificationTypes', 'get').mockReturnValue([typeA]);
        vi.spyOn(UserInfoEngine.Instance, 'GetUserPreferenceForType').mockReturnValue(null);
        vi.spyOn(TemplateEngineServer.Instance, 'Loaded', 'get').mockReturnValue(true);
        vi.spyOn(TemplateEngineServer.Instance, 'ProviderToUse', 'get').mockReturnValue(providerA);
        vi.spyOn(TemplateEngineServer.Instance, 'Templates', 'get').mockReturnValue([]);
        vi.spyOn(TemplateEngineServer.Instance, 'Config').mockResolvedValue();
        vi.spyOn(CommunicationEngine.Instance, 'Config').mockResolvedValue();
        const sendMsgSpy = vi.spyOn(CommunicationEngine.Instance, 'SendSingleMessage').mockResolvedValue({ Success: true, Error: '' } as never);

        const resA = await engine.SendNotification({ userId: user.ID, typeNameOrId: 'User Routine', title: 'A', message: 'Body A' }, user, providerA);
        const resB = await engine.SendNotification({ userId: user.ID, typeNameOrId: 'User Routine', title: 'B', message: 'Body B' }, user, providerB);
        await new Promise((resolve) => setTimeout(resolve, 10));

        expect(resA.success).toBe(true);
        expect(notifA.NotificationTypeID).toBe(typeA.ID);
        expect(resB.success).toBe(true);
        expect(notifB.NotificationTypeID).toBe(typeB.ID);
        expect(sendMsgSpy).toHaveBeenCalledWith(
            'SendGrid', 'Email', expect.objectContaining({ To: 'b-user@example.com', HTMLBodyTemplate: emailTemplateB }),
            undefined, false, undefined, user, providerB
        );

        // Provider-B opt-out preference disables delivery on B without affecting A
        (providerB.GetEntityObject as ReturnType<typeof vi.fn>).mockClear();
        providerBPrefResult = {
            Success: true,
            Results: [{ Enabled: false, InAppEnabled: false, EmailEnabled: false, SMSEnabled: false } as MJUserNotificationPreferenceEntity],
        };
        const resOptOutB = await engine.SendNotification({ userId: user.ID, typeNameOrId: 'User Routine', title: 'B2', message: 'Body B2' }, user, providerB);
        expect(resOptOutB.success).toBe(true);
        expect(resOptOutB.deliveryChannels).toEqual({ inApp: false, email: false, sms: false });
        expect(providerB.GetEntityObject).not.toHaveBeenCalled();

        // Failed preference read fails closed instead of applying notification-type defaults
        providerBPrefResult = { Success: false, Results: [], ErrorMessage: 'db read failure' };
        const resFailedPref = await engine.SendNotification({ userId: user.ID, typeNameOrId: 'User Routine', title: 'B3', message: 'Body B3' }, user, providerB);
        expect(resFailedPref.success).toBe(false);
        expect(resFailedPref.errors?.[0]).toContain('Failed to load notification preferences');
        expect(providerB.GetEntityObject).not.toHaveBeenCalled();
    });
});
