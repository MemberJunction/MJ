import { describe, expect, it, vi } from 'vitest';
import {
    OpenInboxClientTargetOnMobile,
    ResolveMobileInboxClientOpenTarget,
    type InboxThreadItem,
} from '@/inbox/inbox-triage-state';
import {
    INBOX_NATIVE_CLIENT_URL_SCHEMES,
    ResolveMobileExpoConfig,
} from '../../app.config';
import baseAppJson from '../../app.json';

function makeMobileTeamsThread(overrides?: Partial<InboxThreadItem>): InboxThreadItem {
    return {
        ThreadKey: 'thread-mobile-teams-1',
        Subject: 'Design Review',
        Preview: 'Looks great!',
        SenderName: 'Jordan',
        Channel: 'teams',
        ReceivedLabel: '5m',
        IsUnread: false,
        IsShared: false,
        IsExternal: false,
        LinkedEntities: [],
        Source: 'inbox',
        ChannelDriverClass: 'TeamsDelegatedChannels',
        ChannelDisplayName: 'Teams Channels',
        ContainerName: 'Engineering',
        SubContainerName: 'Design',
        WebUrl: 'https://teams.microsoft.com/l/message/19:design/42?groupId=team-1',
        ChannelTypeConfiguration: {
            ClientOpenDriverClassKey: 'TeamsInboxClientOpenDriver',
            ClientOpenLabel: 'Teams',
            PreferNativeClient: true,
        },
        ...overrides,
    };
}

describe('Mobile Unified Inbox "Open in <Provider>" resolution & Linking fallback', () => {
    it('resolves Teams native + web URLs for a mobile thread item', () => {
        const target = ResolveMobileInboxClientOpenTarget(makeMobileTeamsThread());
        expect(target).toEqual({
            NativeUrl: 'msteams:/l/message/19:design/42?groupId=team-1',
            WebUrl: 'https://teams.microsoft.com/l/message/19:design/42?groupId=team-1',
            Label: 'Teams',
            PreferNative: true,
        });
    });

    it('opens NativeUrl first via Linking when native app is installed', async () => {
        const CanOpenURL = vi.fn(async () => true);
        const OpenURL = vi.fn(async () => undefined);
        const target = ResolveMobileInboxClientOpenTarget(makeMobileTeamsThread())!;

        const res = await OpenInboxClientTargetOnMobile(target, { CanOpenURL, OpenURL });
        expect(res).toEqual({
            Opened: true,
            Url: 'msteams:/l/message/19:design/42?groupId=team-1',
            Mode: 'native',
        });
        expect(CanOpenURL).toHaveBeenCalledWith('msteams:/l/message/19:design/42?groupId=team-1');
        expect(OpenURL).toHaveBeenCalledTimes(1);
        expect(OpenURL).toHaveBeenCalledWith('msteams:/l/message/19:design/42?groupId=team-1');
    });

    it('falls back cleanly to WebUrl when native app is not installed or Linking.canOpenURL returns false', async () => {
        const CanOpenURL = vi.fn(async () => false);
        const OpenURL = vi.fn(async () => undefined);
        const target = ResolveMobileInboxClientOpenTarget(makeMobileTeamsThread())!;

        const res = await OpenInboxClientTargetOnMobile(target, { CanOpenURL, OpenURL });
        expect(res).toEqual({
            Opened: true,
            Url: 'https://teams.microsoft.com/l/message/19:design/42?groupId=team-1',
            Mode: 'web',
        });
        expect(OpenURL).toHaveBeenCalledWith(
            'https://teams.microsoft.com/l/message/19:design/42?groupId=team-1',
        );
    });

    it('rejects unsafe schemes before invoking Linking.openURL', async () => {
        const CanOpenURL = vi.fn(async () => true);
        const OpenURL = vi.fn(async () => undefined);

        const res = await OpenInboxClientTargetOnMobile(
            {
                NativeUrl: 'javascript:alert(1)',
                WebUrl: 'file:///etc/passwd',
                Label: 'Unsafe',
                PreferNative: true,
            },
            { CanOpenURL, OpenURL },
        );
        expect(res).toEqual({ Opened: false, Url: null, Mode: null });
        expect(CanOpenURL).not.toHaveBeenCalled();
        expect(OpenURL).not.toHaveBeenCalled();
    });

    it('respects PreferNative: false by opening WebUrl before NativeUrl', async () => {
        const CanOpenURL = vi.fn(async () => true);
        const OpenURL = vi.fn(async () => undefined);
        const res = await OpenInboxClientTargetOnMobile(
            {
                NativeUrl: 'gchat://chat.google.com/room/AAAA123/t1',
                WebUrl: 'https://chat.google.com/room/AAAA123/t1',
                Label: 'Google Chat',
                PreferNative: false,
            },
            { CanOpenURL, OpenURL },
        );
        expect(res).toEqual({
            Opened: true,
            Url: 'https://chat.google.com/room/AAAA123/t1',
            Mode: 'web',
        });
        expect(CanOpenURL).not.toHaveBeenCalled();
        expect(OpenURL).toHaveBeenCalledWith('https://chat.google.com/room/AAAA123/t1');
    });

    it('declares iOS LSApplicationQueriesSchemes and Android queries plugin for all native client schemes', () => {
        const resolved = ResolveMobileExpoConfig(baseAppJson.expo as never, {});
        const iosSchemes = resolved.ios?.infoPlist?.LSApplicationQueriesSchemes as string[];
        for (const scheme of INBOX_NATIVE_CLIENT_URL_SCHEMES) {
            expect(iosSchemes).toContain(scheme);
        }
        expect(resolved.plugins).toContain('./plugins/with-inbox-native-client-queries');
    });
});
