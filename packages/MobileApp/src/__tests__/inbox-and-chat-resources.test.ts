import { describe, expect, it, beforeAll, vi } from 'vitest';

// The React screens pull expo-router and RN hooks; this test pins the ClassFactory registrations
// against the exact DriverClass strings declared in metadata/applications/.{inbox,chat}-application.json.
vi.mock('@/inbox/MobileInboxScreen', () => ({
    MobileInboxScreen: function MobileInboxScreen() { return null; },
}));
vi.mock('@/chat/MobileConversationsScreen', () => ({
    MobileConversationsScreen: function MobileConversationsScreen() { return null; },
}));
vi.mock('@/artifacts/MobileArtifactsListScreen', () => ({
    MobileArtifactsListScreen: function MobileArtifactsListScreen() { return null; },
}));

const { ResolveMobileResource } = await import('../host/BaseMobileResource');
const { LoadInboxAndChatMobileResources } = await import('../host/inbox-and-chat-resources');

beforeAll(() => {
    LoadInboxAndChatMobileResources();
});

const INBOX_AND_CHAT_DRIVERS = [
    { DriverClass: 'InboxResource', ExpectedTitle: 'Inbox' },
    { DriverClass: 'ChatConversationsResource', ExpectedTitle: 'Conversations' },
    { DriverClass: 'ChatCollectionsResource', ExpectedTitle: 'Library' },
] as const;

describe('Inbox & Chat mobile resources', () => {
    it('resolves InboxResource and Chat driver classes declared in MJ: Applications metadata', () => {
        for (const { DriverClass, ExpectedTitle } of INBOX_AND_CHAT_DRIVERS) {
            const resource = ResolveMobileResource(DriverClass);
            expect(resource, `${DriverClass} should resolve to a native mobile surface`).not.toBeNull();
            expect(typeof resource?.Component).toBe('function');
            expect(resource?.Title).toBe(ExpectedTitle);
        }
    });

    it('returns distinct components for Inbox, Chat Conversations, and Chat Library', () => {
        const components = INBOX_AND_CHAT_DRIVERS.map(({ DriverClass }) => ResolveMobileResource(DriverClass)?.Component);
        expect(new Set(components).size).toBe(INBOX_AND_CHAT_DRIVERS.length);
    });
});
