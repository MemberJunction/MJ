/**
 * Unit tests for UserSettingsConversationReferenceStore: a user's Teams DM conversation
 * reference kept in `MJ: User Settings`.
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
        // Implementations are passed to vi.fn() so `restoreMocks` keeps them between tests
        RunView: vi.fn(function () { return { RunView: data.runView }; }),
        Metadata: { get Provider() { return { GetEntityObject: data.getEntityObject }; } },
        LogError: vi.fn(),
        LogStatus: vi.fn(),
    };
});

import { UserSettingsConversationReferenceStore } from '../teams/TeamsConversationReferenceStore.js';

const user = { ID: 'user-alice', Email: 'alice@example.com', Name: 'Alice' } as UserInfo;

const reference: Partial<ConversationReference> = {
    channelId: 'msteams',
    serviceUrl: 'https://smba.example.net/amer/',
    conversation: { id: 'a:dm-alice', conversationType: 'personal', tenantId: 'tenant-1', isGroup: false, name: '' },
    bot: { id: '28:bot-app-id', name: 'MJ' },
    user: { id: '29:alice', name: 'Alice' },
};

/** Minimal stand-in for an `MJ: User Settings` entity object. */
function settingRow(value: string | null = null) {
    return {
        UserID: '',
        Setting: '',
        Value: value,
        NewRecord: vi.fn(),
        Save: vi.fn().mockResolvedValue(true),
        LatestResult: null,
    };
}

describe('UserSettingsConversationReferenceStore', () => {
    beforeEach(() => {
        data.runView.mockReset();
        data.getEntityObject.mockReset();
    });

    it('saves the reference as a new setting of that user, under a key for the bot', async () => {
        data.runView.mockResolvedValue({ Success: true, Results: [] });
        const row = settingRow();
        data.getEntityObject.mockResolvedValue(row);

        const saved = await new UserSettingsConversationReferenceStore('Bot-App-ID').Save(user, reference);

        expect(saved).toBe(true);
        expect(data.getEntityObject).toHaveBeenCalledWith('MJ: User Settings', user);
        expect(row.UserID).toBe('user-alice');
        expect(row.Setting).toBe('mj.teams.dmConversationReference.bot-app-id');
        expect(JSON.parse(row.Value ?? '')).toEqual(reference);
        expect(row.Save).toHaveBeenCalledTimes(1);
        expect(data.runView).toHaveBeenCalledWith(
            expect.objectContaining({ EntityName: 'MJ: User Settings', ResultType: 'entity_object' }),
            user
        );
    });

    it('updates the existing setting instead of adding a second one', async () => {
        const existing = settingRow('{"old":true}');
        data.runView.mockResolvedValue({ Success: true, Results: [existing] });

        const saved = await new UserSettingsConversationReferenceStore('bot-app-id').Save(user, reference);

        expect(saved).toBe(true);
        expect(data.getEntityObject).not.toHaveBeenCalled();
        expect(JSON.parse(existing.Value ?? '')).toEqual(reference);
        expect(existing.Save).toHaveBeenCalledTimes(1);
    });

    it('loads the reference saved for the user', async () => {
        data.runView.mockResolvedValue({ Success: true, Results: [settingRow(JSON.stringify(reference))] });

        const loaded = await new UserSettingsConversationReferenceStore('bot-app-id').Load(user);

        expect(loaded).toEqual(reference);
    });
});
