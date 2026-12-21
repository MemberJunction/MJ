/**
 * Unit tests for MessagingAppUserConversationStore and FindActiveMessagingAppIDsForUser:
 * server-written per-user DM conversation references stored in `MJ: Messaging App User Conversations`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ConversationReference } from 'botbuilder';
import type { UserInfo } from '@memberjunction/core';

const data = vi.hoisted(() => ({
    runView: vi.fn(),
    getEntityObject: vi.fn(),
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const orig = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...orig,
        RunView: vi.fn(function () { return { RunView: data.runView }; }),
        Metadata: { get Provider() { return { GetEntityObject: data.getEntityObject }; } },
        LogError: vi.fn(),
        LogStatus: vi.fn(),
    };
});

import {
    FindActiveMessagingAppIDsForUser,
    MessagingAppUserConversationStore,
} from '../teams/TeamsConversationReferenceStore.js';

const systemUser = { ID: 'system-user-id', Email: 'system@example.com', Name: 'System' } as UserInfo;
const user = { ID: 'user-alice', Email: 'alice@example.com', Name: 'Alice' } as UserInfo;
const appID = '11111111-2222-3333-4444-555555555555';

const reference: Partial<ConversationReference> = {
    channelId: 'msteams',
    serviceUrl: 'https://smba.trafficmanager.net/amer/',
    conversation: { id: 'a:dm-alice', conversationType: 'personal', tenantId: 'tenant-1', isGroup: false, name: '' },
    bot: { id: '28:bot-app-id', name: 'MJ' },
    user: { id: '29:alice', aadObjectId: 'aad-alice-123', name: 'Alice' },
};

/** Minimal stand-in for an `MJ: Messaging App User Conversations` entity object. */
function conversationRow(overrides: Partial<{
    MessagingAppID: string;
    UserID: string;
    PlatformUserID: string | null;
    ConversationReference: string;
    Status: 'Active' | 'Inactive' | 'Blocked';
    IsSaved: boolean;
}> = {}) {
    return {
        MessagingAppID: overrides.MessagingAppID ?? '',
        UserID: overrides.UserID ?? '',
        PlatformUserID: overrides.PlatformUserID ?? null,
        ConversationReference: overrides.ConversationReference ?? '',
        Status: overrides.Status ?? 'Active',
        IsSaved: overrides.IsSaved ?? false,
        NewRecord: vi.fn(),
        Save: vi.fn().mockResolvedValue(true),
        Delete: vi.fn().mockResolvedValue(true),
        LatestResult: null,
    };
}

describe('MessagingAppUserConversationStore', () => {
    beforeEach(() => {
        data.runView.mockReset();
        data.getEntityObject.mockReset();
    });

    it('saves a new DM conversation reference using the server SystemUser, never the end user', async () => {
        data.runView.mockResolvedValue({ Success: true, Results: [] });
        const row = conversationRow();
        data.getEntityObject.mockResolvedValue(row);

        const saved = await new MessagingAppUserConversationStore(appID, systemUser).Save(user, reference);

        expect(saved).toBe(true);
        expect(data.getEntityObject).toHaveBeenCalledWith('MJ: Messaging App User Conversations', systemUser);
        expect(row.MessagingAppID).toBe(appID);
        expect(row.UserID).toBe('user-alice');
        expect(row.PlatformUserID).toBe('aad-alice-123');
        expect(row.Status).toBe('Active');
        expect(JSON.parse(row.ConversationReference)).toEqual(reference);
        expect(row.Save).toHaveBeenCalledTimes(1);
        expect(data.runView).toHaveBeenCalledWith(
            expect.objectContaining({
                EntityName: 'MJ: Messaging App User Conversations',
                ResultType: 'entity_object',
            }),
            systemUser,
        );
    });

    it('refuses to save a DM conversation reference with a non-HTTPS or untrusted serviceUrl', async () => {
        const store = new MessagingAppUserConversationStore(appID, systemUser);
        const badUrls = [
            '',
            'http://smba.trafficmanager.net/amer/',
            'https://evil.example/amer/',
            'https://attacker.trafficmanager.net/amer/',
            'https://evilbotframework.com/amer/',
            'https://127.0.0.1/amer/',
        ];
        for (const serviceUrl of badUrls) {
            expect(await store.Save(user, { ...reference, serviceUrl })).toBe(false);
        }
        expect(data.runView).not.toHaveBeenCalled();
        expect(data.getEntityObject).not.toHaveBeenCalled();
    });

    it('reactivates and updates an existing Blocked row instead of creating a duplicate', async () => {
        const existing = conversationRow({
            MessagingAppID: appID,
            UserID: user.ID,
            PlatformUserID: 'aad-old',
            ConversationReference: '{"old":true}',
            Status: 'Blocked',
            IsSaved: true,
        });
        data.runView.mockResolvedValue({ Success: true, Results: [existing] });

        const saved = await new MessagingAppUserConversationStore(appID, systemUser).Save(user, reference, 'aad-explicit');

        expect(saved).toBe(true);
        expect(data.getEntityObject).not.toHaveBeenCalled();
        expect(existing.Status).toBe('Active');
        expect(existing.PlatformUserID).toBe('aad-explicit');
        expect(JSON.parse(existing.ConversationReference)).toEqual(reference);
        expect(existing.Save).toHaveBeenCalledTimes(1);
    });

    it('loads only Active conversation references and returns null when none is active', async () => {
        data.runView.mockResolvedValue({
            Success: true,
            Results: [conversationRow({ ConversationReference: JSON.stringify(reference), Status: 'Active', IsSaved: true })],
        });

        const loaded = await new MessagingAppUserConversationStore(appID, systemUser).Load(user);

        expect(loaded).toEqual(reference);
        expect(data.runView).toHaveBeenCalledWith(
            expect.objectContaining({
                EntityName: 'MJ: Messaging App User Conversations',
                ExtraFilter: expect.stringContaining("Status='Active'"),
            }),
            systemUser,
        );
    });

    it('marks an existing conversation Blocked without deleting the row', async () => {
        const existing = conversationRow({
            MessagingAppID: appID,
            UserID: user.ID,
            ConversationReference: JSON.stringify(reference),
            Status: 'Active',
            IsSaved: true,
        });
        data.runView.mockResolvedValue({ Success: true, Results: [existing] });

        const blocked = await new MessagingAppUserConversationStore(appID, systemUser).MarkBlocked(user);

        expect(blocked).toBe(true);
        expect(existing.Status).toBe('Blocked');
        expect(existing.Save).toHaveBeenCalledTimes(1);
        expect(existing.Delete).not.toHaveBeenCalled();
    });

    it('deletes the row when the user removes the app', async () => {
        const existing = conversationRow({
            MessagingAppID: appID,
            UserID: user.ID,
            ConversationReference: JSON.stringify(reference),
            Status: 'Active',
            IsSaved: true,
        });
        data.runView.mockResolvedValue({ Success: true, Results: [existing] });

        const deleted = await new MessagingAppUserConversationStore(appID, systemUser).Delete(user);

        expect(deleted).toBe(true);
        expect(existing.Delete).toHaveBeenCalledTimes(1);
    });
});

describe('FindActiveMessagingAppIDsForUser', () => {
    beforeEach(() => {
        data.runView.mockReset();
    });

    it('returns active MessagingAppIDs for the user queried as SystemUser', async () => {
        data.runView.mockResolvedValue({
            Success: true,
            Results: [{ MessagingAppID: 'app-1' }, { MessagingAppID: 'app-2' }, { MessagingAppID: 'app-1' }],
        });

        const ids = await FindActiveMessagingAppIDsForUser(user, systemUser);

        expect(ids).toEqual(['app-1', 'app-2']);
        expect(data.runView).toHaveBeenCalledWith(
            expect.objectContaining({
                EntityName: 'MJ: Messaging App User Conversations',
                Fields: ['MessagingAppID'],
                ResultType: 'simple',
            }),
            systemUser,
        );
    });
});
