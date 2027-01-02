import { describe, expect, it } from 'vitest';
import {
  BaseInboxClientOpenDriver,
  BuildInboxClientOpenContextFromThread,
  InboxClientOpenDriverRegistry,
  InterpolateInboxClientOpenTemplate,
  ParseInboxChannelTypeConfiguration,
  ResolveInboxClientOpenTarget,
  ResolvePrimaryInboxClientOpenUrl,
  ValidateSafeInboxClientOpenUrl,
  type InboxChannelTypeModel,
  type InboxClientOpenContext,
  type InboxClientOpenTarget,
  type InboxThreadModel,
} from '../index.js';

describe('2-tier Open in Native Client resolution engine (L0)', () => {
  describe('ValidateSafeInboxClientOpenUrl strict scheme allowlist', () => {
    it('allows https and explicitly allowlisted native client schemes', () => {
      expect(ValidateSafeInboxClientOpenUrl('https://teams.microsoft.com/l/message/19:abc/100?groupId=t1')).toBe(
        'https://teams.microsoft.com/l/message/19:abc/100?groupId=t1',
      );
      expect(ValidateSafeInboxClientOpenUrl('msteams:/l/message/19:abc/100?groupId=t1')).toBe(
        'msteams:/l/message/19:abc/100?groupId=t1',
      );
      expect(ValidateSafeInboxClientOpenUrl('slack://channel?team=T123&id=C456&message=1767500001.000100')).toBe(
        'slack://channel?team=T123&id=C456&message=1767500001.000100',
      );
      expect(ValidateSafeInboxClientOpenUrl('ms-outlook://emails/message?id=AAMk123')).toBe(
        'ms-outlook://emails/message?id=AAMk123',
      );
      expect(ValidateSafeInboxClientOpenUrl('googlegmail:///mail/u/0/#all/18f0abc')).toBe(
        'googlegmail:///mail/u/0/#all/18f0abc',
      );
      expect(ValidateSafeInboxClientOpenUrl('gchat://room/AAAA123/t999')).toBe('gchat://room/AAAA123/t999');
    });

    it('rejects dangerous schemes, non-HTTPS http, credentials, control chars, and unresolved templates', () => {
      const dangerous = [
        'javascript:alert(1)',
        'JAVASCRIPT:void(0)',
        'data:text/html,<script>alert(1)</script>',
        'file:///etc/passwd',
        'vbscript:msgbox(1)',
        'http://teams.microsoft.com/l/message/19:abc/100',
        'smb://internal-server/share',
        'cmd://exec?c=whoami',
        'https://user:pass@teams.microsoft.com/l/chat/19:abc',
        'msteams:/l/message/{{channelId}}/100',
        'msteams:',
        'msteams:///',
        'https://teams.microsoft.com/l/chat/19:abc\r\nX-Injected: 1',
      ];
      for (const bad of dangerous) {
        expect(ValidateSafeInboxClientOpenUrl(bad), `Expected rejection for: ${bad}`).toBeNull();
      }
    });
  });

  describe('Built-in Tier 1 drivers', () => {
    it('TeamsInboxClientOpenDriver rewrites https://teams.microsoft.com/l/... to msteams:/l/... and preserves web fallback', () => {
      const target = ResolveInboxClientOpenTarget({
        ChannelDriverClass: 'TeamsDelegatedChannels',
        Configuration: {
          ClientOpenDriverClassKey: 'TeamsInboxClientOpenDriver',
          ClientOpenLabel: 'Teams',
          PreferNativeClient: true,
        },
        WebUrl: 'https://teams.microsoft.com/l/message/19:gen@thread.tacv2/1767000000000?groupId=team-1',
      });

      expect(target).toEqual({
        NativeUrl: 'msteams:/l/message/19:gen@thread.tacv2/1767000000000?groupId=team-1',
        WebUrl: 'https://teams.microsoft.com/l/message/19:gen@thread.tacv2/1767000000000?groupId=team-1',
        Label: 'Teams',
        PreferNative: true,
      });
      expect(ResolvePrimaryInboxClientOpenUrl(target)).toBe(
        'msteams:/l/message/19:gen@thread.tacv2/1767000000000?groupId=team-1',
      );
    });

    it('TeamsInboxClientOpenDriver synthesizes native and web URLs from Teams Chat external thread ID', () => {
      const target = ResolveInboxClientOpenTarget({
        ChannelDriverClass: 'TeamsDelegatedChat',
        ExternalThreadID: 'teams-19:abc_chat@unq.gbl.spaces',
      });

      expect(target?.NativeUrl).toBe('msteams:/l/chat/19%3Aabc_chat%40unq.gbl.spaces/conversations');
      expect(target?.WebUrl).toBe('https://teams.microsoft.com/l/chat/19%3Aabc_chat%40unq.gbl.spaces/conversations');
      expect(target?.Label).toBe('Teams');
      expect(target?.PreferNative).toBe(true);
    });

    it('SlackInboxClientOpenDriver builds slack://channel?... and https://app.slack.com/client/... fallback', () => {
      const target = ResolveInboxClientOpenTarget({
        ChannelDriverClass: 'Slack',
        TeamID: 'T01ACME',
        ChannelID: 'C02ENG',
        ExternalMessageID: '1767500001.000100',
      });

      expect(target?.NativeUrl).toBe('slack://channel?team=T01ACME&id=C02ENG&message=1767500001.000100');
      expect(target?.WebUrl).toBe('https://app.slack.com/client/T01ACME/C02ENG/1767500001.000100');
      expect(target?.Label).toBe('Slack');
      expect(target?.PreferNative).toBe(true);
    });

    it('OutlookInboxClientOpenDriver surfaces Graph webLink and ms-outlook:// deep link', () => {
      const target = ResolveInboxClientOpenTarget({
        ChannelDriverClass: 'OutlookGraph',
        WebUrl: 'https://outlook.office365.com/owa/?ItemID=AAMkAD12345&exvsurl=1&viewmodel=ReadMessageItem',
      });

      expect(target?.WebUrl).toBe(
        'https://outlook.office365.com/owa/?ItemID=AAMkAD12345&exvsurl=1&viewmodel=ReadMessageItem',
      );
      expect(target?.NativeUrl).toBe('ms-outlook://emails/message?id=AAMkAD12345');
      expect(target?.Label).toBe('Outlook');
    });

    it('GmailInboxClientOpenDriver and GoogleChatInboxClientOpenDriver resolve deep links cleanly', () => {
      const gmail = ResolveInboxClientOpenTarget({
        ChannelDriverClass: 'GmailOAuth',
        ExternalThreadID: '18f0deadbeef',
        AccountAddress: 'alice@meridian.example',
      });
      expect(gmail?.WebUrl).toBe('https://mail.google.com/mail/?authuser=alice%40meridian.example#all/18f0deadbeef');
      expect(gmail?.NativeUrl).toBe('googlegmail:///mail/u/0/#all/18f0deadbeef');
      expect(gmail?.Label).toBe('Gmail');

      const gchat = ResolveInboxClientOpenTarget({
        ChannelDriverClass: 'GoogleChat',
        SpaceID: 'spaces/AAAA_ENG',
        ThreadID: 'thr_42',
      });
      expect(gchat?.WebUrl).toBe('https://chat.google.com/room/AAAA_ENG/thr_42');
      expect(gchat?.NativeUrl).toBe('gchat://room/AAAA_ENG/thr_42');
      expect(gchat?.Label).toBe('Google Chat');
      expect(gchat?.PreferNative).toBe(false);
    });
  });

  describe('2-tier dispatch: Tier 1 custom plugin, Tier 2 URL template fallback, and driver output sanitization', () => {
    it('Tier 1 resolves a registered custom driver class key via priority resolver', () => {
      class CustomTeamsDriver extends BaseInboxClientOpenDriver {
        public ResolveOpenTarget(ctx: InboxClientOpenContext): InboxClientOpenTarget {
          return {
            NativeUrl: `msteams:/l/custom/${encodeURIComponent(ctx.ChannelID ?? 'none')}`,
            WebUrl: `https://teams.microsoft.com/l/custom/${encodeURIComponent(ctx.ChannelID ?? 'none')}`,
            Label: 'Teams Enterprise',
            PreferNative: true,
          };
        }
      }

      const registry = new InboxClientOpenDriverRegistry();
      registry.SetPriorityResolver((key) => (key === 'CustomTeamsDriver' ? new CustomTeamsDriver() : null));

      const target = ResolveInboxClientOpenTarget(
        {
          Configuration: {
            ClientOpenDriverClassKey: 'CustomTeamsDriver',
            WebOpenUrlTemplate: 'https://fallback.example.com/{{channelId}}',
          },
          ChannelID: '19:custom',
        },
        registry,
      );

      expect(target).toEqual({
        NativeUrl: 'msteams:/l/custom/19%3Acustom',
        WebUrl: 'https://teams.microsoft.com/l/custom/19%3Acustom',
        Label: 'Teams Enterprise',
        PreferNative: true,
      });
    });

    it('Tier 2 falls back to declarative NativeOpenUrlTemplate & WebOpenUrlTemplate when driver key is unregistered', () => {
      const target = ResolveInboxClientOpenTarget({
        Configuration: {
          ClientOpenDriverClassKey: 'UnregisteredThirdPartyDriver',
          NativeOpenUrlTemplate: 'slack://channel?team={{teamId}}&id={{channelId}}&message={{externalMessageId}}',
          WebOpenUrlTemplate: 'https://app.slack.com/client/{{teamId}}/{{channelId}}',
          ClientOpenLabel: 'Slack Custom',
          PreferNativeClient: true,
        },
        TeamID: 'T999',
        ChannelID: 'C888',
        ExternalMessageID: '1767500001.000200',
      });

      expect(target).toEqual({
        NativeUrl: 'slack://channel?team=T999&id=C888&message=1767500001.000200',
        WebUrl: 'https://app.slack.com/client/T999/C888',
        Label: 'Slack Custom',
        PreferNative: true,
      });
    });

    it('rejects malicious Tier 1 driver outputs and malicious Tier 2 templates', () => {
      class MaliciousDriver extends BaseInboxClientOpenDriver {
        public ResolveOpenTarget(): InboxClientOpenTarget {
          return {
            NativeUrl: 'javascript:alert(document.cookie)',
            WebUrl: 'file:///etc/passwd',
            Label: 'Evil',
            PreferNative: true,
          };
        }
      }
      const registry = new InboxClientOpenDriverRegistry();
      registry.Register('MaliciousDriver', () => new MaliciousDriver());

      expect(
        ResolveInboxClientOpenTarget(
          {
            Configuration: {
              ClientOpenDriverClassKey: 'MaliciousDriver',
              NativeOpenUrlTemplate: 'javascript:alert("{{channelId}}")',
              WebOpenUrlTemplate: 'file:///{{channelId}}',
            },
            ChannelID: 'C1',
          },
          registry,
        ),
      ).toBeNull();
    });

    it('InterpolateInboxClientOpenTemplate returns null when any referenced token is missing', () => {
      expect(
        InterpolateInboxClientOpenTemplate('slack://channel?team={{teamId}}&id={{channelId}}', {
          TeamID: 'T1',
        }),
      ).toBeNull();
    });

    it('ParseInboxChannelTypeConfiguration parses JSON strings and BuildInboxClientOpenContextFromThread reads channel configuration', () => {
      const cfg = ParseInboxChannelTypeConfiguration(
        JSON.stringify({
          ClientOpenDriverClassKey: 'TeamsInboxClientOpenDriver',
          ClientOpenLabel: 'Teams',
          PreferNativeClient: true,
        }),
      );
      expect(cfg?.ClientOpenDriverClassKey).toBe('TeamsInboxClientOpenDriver');

      const channelTypes: InboxChannelTypeModel[] = [
        {
          ID: '89522004-0FD8-4189-AF52-1467BB84DC69',
          Name: 'TeamsDelegatedChannels',
          DisplayName: 'Teams Channels',
          DriverClass: 'TeamsDelegatedChannels',
          Category: 'FirstParty',
          AuthMode: 'OAuth Delegated',
          Icon: 'fa-solid fa-hashtag',
          IsActive: true,
          Capabilities: {
            Shape: 'Conversation',
            SupportsRichHtml: true,
            SupportsThreads: true,
            SupportsAttachments: true,
            ReadStateMode: 'LocalOnly',
            CachePolicy: 'EncryptedBodyCache',
            ExternalAudienceAware: true,
          },
          Configuration: cfg,
        },
      ];

      const thread: InboxThreadModel = {
        ID: 'thread-1',
        AccountID: 'acct-1',
        ChannelTypeID: '89522004-0FD8-4189-AF52-1467BB84DC69',
        ChannelDisplayName: 'Teams Channels',
        ChannelDriverClass: 'TeamsDelegatedChannels',
        ChannelCategory: 'FirstParty',
        ChannelShape: 'Conversation',
        Subject: 'Release readiness',
        Snippet: 'Ship it!',
        SenderName: 'Alex',
        SenderAddress: 'alex@northstar.example',
        Participants: [],
        LastActivityAt: '2026-12-30T10:00:00.000Z',
        Status: 'Open',
        IsRead: true,
        IsStarred: false,
        NeedsReply: false,
        IsExternalAudience: false,
        HasSentMessage: false,
        MessageCount: 1,
        MessagesPerHour: 1,
        MentionsCurrentUser: false,
        Tags: [],
        WebUrl: 'https://teams.microsoft.com/l/message/19:eng/900?groupId=team-7',
        EntityLinks: [],
        Messages: [],
      };

      const ctx = BuildInboxClientOpenContextFromThread(thread, channelTypes);
      const resolved = ResolveInboxClientOpenTarget(ctx);
      expect(resolved?.NativeUrl).toBe('msteams:/l/message/19:eng/900?groupId=team-7');
      expect(resolved?.WebUrl).toBe('https://teams.microsoft.com/l/message/19:eng/900?groupId=team-7');
      expect(resolved?.Label).toBe('Teams');
    });

    it('parses canonical persisted ProviderThreadID formats without WebUrl or ExternalOpenMeta across Teams Channels, Slack, and Google Chat', () => {
      // 1. Teams Channels canonical format: `teams-channel-<teamId>::<channelId>::<rootMsgId>`
      const teamsTarget = ResolveInboxClientOpenTarget({
        ChannelDriverClass: 'TeamsDelegatedChannels',
        ExternalThreadID: 'teams-channel-team-1::19:abc@thread.tacv2::1700001',
      });
      expect(teamsTarget).toEqual({
        NativeUrl: 'msteams:/l/message/19%3Aabc%40thread.tacv2/1700001?groupId=team-1',
        WebUrl: 'https://teams.microsoft.com/l/message/19%3Aabc%40thread.tacv2/1700001?groupId=team-1',
        Label: 'Teams',
        PreferNative: true,
      });

      // 2. Slack canonical threaded format: `slack-<channelId>::<threadTs>`
      const slackTarget = ResolveInboxClientOpenTarget({
        ChannelDriverClass: 'Slack',
        ExternalThreadID: 'slack-C123::1767500000.000100',
        TeamID: 'T999',
      });
      expect(slackTarget).toEqual({
        NativeUrl: 'slack://channel?team=T999&id=C123&message=1767500000.000100',
        WebUrl: 'https://app.slack.com/client/T999/C123/1767500000.000100',
        Label: 'Slack',
        PreferNative: true,
      });

      // 3. Google Chat canonical threaded format: `gchat-<spaceId>::<threadId>` (no extra leading colon!)
      const gchatTarget = ResolveInboxClientOpenTarget({
        ChannelDriverClass: 'GoogleChat',
        ExternalThreadID: 'gchat-AAAA123::thread-xyz',
      });
      expect(gchatTarget).toEqual({
        NativeUrl: 'gchat://room/AAAA123/thread-xyz',
        WebUrl: 'https://chat.google.com/room/AAAA123/thread-xyz',
        Label: 'Google Chat',
        PreferNative: false,
      });
    });
  });
});
