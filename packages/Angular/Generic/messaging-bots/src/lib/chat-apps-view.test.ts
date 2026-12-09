import { describe, expect, it } from 'vitest';
import {
    AppListingEditable,
    BotRowSubtitle,
    ChatAppsEmptyStatesFor,
    PermissionNoticeText,
    ReadyAgentsShown,
    READY_AGENTS_PREVIEW_COUNT,
    SetupSummaryText,
    ShortURL,
    type ChatAppsLoadState,
} from './chat-apps-view';

describe('SetupSummaryText', () => {
    it('names the running bots and the bots that need attention', () => {
        expect(SetupSummaryText({ Running: 2, NeedAttention: 1 })).toBe('2 apps running · 1 needs attention');
        expect(SetupSummaryText({ Running: 1, NeedAttention: 2 })).toBe('1 app running · 2 need attention');
    });

    it('leaves out the attention part when no bot failed', () => {
        expect(SetupSummaryText({ Running: 3, NeedAttention: 0 })).toBe('3 apps running');
    });

    it('says when no bot runs', () => {
        expect(SetupSummaryText({ Running: 0, NeedAttention: 0 })).toBe('No apps running');
        expect(SetupSummaryText({ Running: 0, NeedAttention: 1 })).toBe('No apps running · 1 needs attention');
    });
});

describe('ShortURL', () => {
    it('removes the protocol and the last slash', () => {
        expect(ShortURL('https://example.org/')).toBe('example.org');
        expect(ShortURL('https://example.org/privacy')).toBe('example.org/privacy');
        expect(ShortURL('http://example.org/terms/')).toBe('example.org/terms');
    });

    it('gives an empty text for no URL', () => {
        expect(ShortURL(null)).toBe('');
        expect(ShortURL(undefined)).toBe('');
    });
});

describe('ReadyAgentsShown', () => {
    const agents = ['A', 'B', 'C', 'D', 'E'];

    it('shows the first agents only', () => {
        expect(ReadyAgentsShown(agents, false)).toEqual(agents.slice(0, READY_AGENTS_PREVIEW_COUNT));
    });

    it('shows all agents when asked', () => {
        expect(ReadyAgentsShown(agents, true)).toEqual(agents);
    });
});

describe('BotRowSubtitle', () => {
    it('says the main bot reaches all agents', () => {
        expect(BotRowSubtitle({ IsMain: true, AgentLabel: 'All agents (main bot)' })).toBe('Reaches all agents');
    });

    it('names the agent of an agent bot', () => {
        expect(BotRowSubtitle({ IsMain: false, AgentLabel: 'Sage' })).toBe('Agent: Sage');
    });
});

describe('ChatAppsEmptyStatesFor', () => {
    function state(overrides: Partial<ChatAppsLoadState> = {}): ChatAppsLoadState {
        return { BotsLoaded: true, SetupLoaded: true, BotCount: 0, HasPublisher: false, MissingPublisherFieldCount: 4, ...overrides };
    }

    it('shows the empty states after a good load with no bots and no publisher', () => {
        expect(ChatAppsEmptyStatesFor(state())).toEqual({ ShowNoBots: true, ShowNoPublisher: true, CanDownload: false });
    });

    it('allows the download when the publisher details are complete', () => {
        expect(ChatAppsEmptyStatesFor(state({ BotCount: 1, HasPublisher: true, MissingPublisherFieldCount: 0 })))
            .toEqual({ ShowNoBots: false, ShowNoPublisher: false, CanDownload: true });
    });

    it('shows no bots empty state after the bots failed to load', () => {
        expect(ChatAppsEmptyStatesFor(state({ BotsLoaded: false, HasPublisher: true, MissingPublisherFieldCount: 0 })))
            .toEqual({ ShowNoBots: false, ShowNoPublisher: false, CanDownload: true });
        expect(ChatAppsEmptyStatesFor(state({ BotsLoaded: false })).ShowNoBots).toBe(false);
    });

    it('shows no empty state and blocks the download after the setup failed to load', () => {
        expect(ChatAppsEmptyStatesFor(state({ SetupLoaded: false, MissingPublisherFieldCount: 0 })))
            .toEqual({ ShowNoBots: false, ShowNoPublisher: false, CanDownload: false });
    });
});

describe('PermissionNoticeText', () => {
    it('says that the user cannot add or change apps', () => {
        expect(PermissionNoticeText({ CanCreate: false, CanUpdate: false })).toBe(
            'You can see the apps, but you cannot add or change them. Ask an admin for permission.',
        );
    });

    it('says that the user cannot add apps when the user can change them', () => {
        expect(PermissionNoticeText({ CanCreate: false, CanUpdate: true })).toBe(
            'You can change the apps, but you cannot add them. Ask an admin for permission.',
        );
    });

    it('gives no text when the user can add apps', () => {
        expect(PermissionNoticeText({ CanCreate: true, CanUpdate: false })).toBeNull();
        expect(PermissionNoticeText({ CanCreate: true, CanUpdate: true })).toBeNull();
    });
});

describe('AppListingEditable', () => {
    it('needs create permission before the first save', () => {
        expect(AppListingEditable({ Saved: false, CanCreate: true, CanUpdate: false })).toBe(true);
        expect(AppListingEditable({ Saved: false, CanCreate: false, CanUpdate: true })).toBe(false);
    });

    it('needs update permission after the first save', () => {
        expect(AppListingEditable({ Saved: true, CanCreate: false, CanUpdate: true })).toBe(true);
        expect(AppListingEditable({ Saved: true, CanCreate: true, CanUpdate: false })).toBe(false);
    });
});
