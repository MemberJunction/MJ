import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MJGlobal } from '@memberjunction/global';
import { BaseEntity, WellKnownUserSource, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { DefaultUserDelegatedOAuthTokenResolver } from '@memberjunction/core-actions';
import {
  AppendLocalJsonItems,
  LocalJsonCommunicationProvider,
  MJ_MOCK_COMM_DIR_ENV,
} from '@memberjunction/communication-engine';
import type {
  MJInboxAccountEntity,
  MJInboxChannelTypeEntity,
} from '@memberjunction/core-entities';
import {
  ComputeAudienceHash,
  ComputeCanonicalDigest,
  GmailOAuthInboxProvider,
  INBOX_HMAC_SECRET_ENV,
  InboxService,
  LocalJsonMultiSourceInboxProvider,
  OutlookGraphInboxProvider,
  TeamsDelegatedChatInboxProvider,
  type InboxChannelProviderContext,
} from '../index.js';
import { DecodeGmailBase64UrlToUtf8 } from '../registries/gmail-channel-provider.js';

const TEST_HMAC_SECRET = 'test-channel-format-dispatch-hmac-secret';
const USER_CLAIRE_ID = '10000000-0000-4000-8000-000000000010';
const UCA_TEAMS_ID = '20000000-0000-4000-8000-000000000011';
const UCA_OUTLOOK_ID = '20000000-0000-4000-8000-000000000012';
const UCA_GMAIL_ID = '20000000-0000-4000-8000-000000000013';
const ACCOUNT_TEAMS_ID = '30000000-0000-4000-8000-000000000011';
const ACCOUNT_OUTLOOK_ID = '30000000-0000-4000-8000-000000000012';
const ACCOUNT_GMAIL_ID = '30000000-0000-4000-8000-000000000013';
const ACCOUNT_LOCAL_ID = '30000000-0000-4000-8000-000000000014';

const TEAMS_BULLET_REPLY =
  '* re: the Pavilion sponsorship, did Artisan Creamery confirm the terms?\n* prospectus draft looks good overall, I left comments inside the doc';

const EXPECTED_BULLET_HTML =
  '<ul><li>re: the Pavilion sponsorship, did Artisan Creamery confirm the terms?</li><li>prospectus draft looks good overall, I left comments inside the doc</li></ul>';

function makeUser(): UserInfo {
  return {
    ID: USER_CLAIRE_ID,
    Name: 'Claire Dubois',
    Email: 'claire@cheese-federation.org',
    IsActive: true,
    Type: 'Owner',
    UserRoles: [],
  } as unknown as UserInfo;
}

function makeProviderStub(): IMetadataProvider {
  return {
    EntityByName: () => undefined,
    RunView: async () => ({ Success: true, Results: [] }),
    GetEntityObject: async () => ({ Save: async () => true }),
  } as unknown as IMetadataProvider;
}

function makeChannelContext(
  driverClass: string,
  accountId: string,
  connectedAccountId: string | null,
  syncPolicyJson: string | null = null,
): InboxChannelProviderContext {
  return {
    Provider: makeProviderStub(),
    Principal: {
      UserID: USER_CLAIRE_ID,
      ContextUser: makeUser(),
      IsSystem: false,
    },
    ChannelType: {
      ID: `ch-${driverClass}`,
      Name: driverClass,
      DisplayName: driverClass,
      DriverClass: driverClass,
      IsActive: true,
    } as unknown as MJInboxChannelTypeEntity,
    Account: {
      ID: accountId,
      DisplayLabel: `Claire ${driverClass}`,
      AddressOrHandle: 'claire@cheese-federation.org',
      AccountScope: 'Personal',
      OwnerUserID: USER_CLAIRE_ID,
      UserConnectedAccountID: connectedAccountId,
      SyncPolicyJSON: syncPolicyJson,
      IsActive: true,
    } as unknown as MJInboxAccountEntity,
    HmacSecret: TEST_HMAC_SECRET,
    InternalDomains: ['cheese-federation.org'],
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env[MJ_MOCK_COMM_DIR_ENV];
  delete process.env[INBOX_HMAC_SECRET_ENV];
});

describe('Channel-Native Rich Formatting Dispatch (Teams, Outlook, Gmail, Slack, Persisted Row)', () => {
  it('TeamsDelegatedChatInboxProvider always POSTs contentType: html with <ul><li> for bullet-list replies and neutralizes XSS', async () => {
    vi.spyOn(
      DefaultUserDelegatedOAuthTokenResolver.prototype,
      'ResolveTokenForCommunicationProvider',
    ).mockResolvedValue({
      Provider: 'Microsoft',
      AccountTypeCode: 'microsoft',
      TypeID: 'ms-type-1',
      ConnectedAccountID: UCA_TEAMS_ID,
      ExternalEmail: 'claire@cheese-federation.org',
      AccessToken: 'teams-access-token',
      ExpiresAt: new Date(Date.now() + 3600_000),
    });

    const postedPayloads: Array<{ Url: string; Body: { body?: { contentType?: string; content?: string } } }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const parsed = init?.body ? (JSON.parse(String(init.body)) as { body?: { contentType?: string; content?: string } }) : {};
      postedPayloads.push({ Url: url, Body: parsed });
      return new Response(JSON.stringify({ id: `teams-msg-${postedPayloads.length}` }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const driver = new TeamsDelegatedChatInboxProvider();
    const ctx = makeChannelContext('TeamsDelegatedChat', ACCOUNT_TEAMS_ID, UCA_TEAMS_ID);

    // 1. Bullet-list Teams DM reply (no BodyHTML supplied — Markdown fallback)
    await driver.DispatchMessage(ctx, {
      ThreadProviderID: 'teams-19:chat-dm-1@unq.gbl.spaces',
      MessageKind: 'Reply',
      Recipients: [{ Address: 'camille@cheese-federation.org', Role: 'To', IsExternal: false }],
      Subject: 'Camille Laurent',
      BodyPlainText: TEAMS_BULLET_REPLY,
    });

    expect(postedPayloads[0]?.Url).toContain('/me/chats/19%3Achat-dm-1%40unq.gbl.spaces/messages');
    expect(postedPayloads[0]?.Body).toEqual({
      body: {
        contentType: 'html',
        content: EXPECTED_BULLET_HTML,
      },
    });

    // 2. XSS payload inside plain text is escaped, still contentType: html
    await driver.DispatchMessage(ctx, {
      ThreadProviderID: 'teams-19:chat-dm-1@unq.gbl.spaces',
      MessageKind: 'Reply',
      Recipients: [{ Address: 'camille@cheese-federation.org', Role: 'To', IsExternal: false }],
      Subject: 'Camille Laurent',
      BodyPlainText: 'Check <script>alert(1)</script> & [bad](javascript:alert(1))',
    });

    expect(postedPayloads[1]?.Body.body?.contentType).toBe('html');
    expect(postedPayloads[1]?.Body.body?.content).not.toMatch(/<script/i);
    expect(postedPayloads[1]?.Body.body?.content).not.toContain('javascript:');
    expect(postedPayloads[1]?.Body.body?.content).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');

    // 3. Pre-supplied BodyHTML is sanitized before POSTing
    await driver.DispatchMessage(ctx, {
      ThreadProviderID: 'teams-19:chat-dm-1@unq.gbl.spaces',
      MessageKind: 'Reply',
      Recipients: [{ Address: 'camille@cheese-federation.org', Role: 'To', IsExternal: false }],
      Subject: 'Camille Laurent',
      BodyPlainText: 'Fallback',
      BodyHTML: '<p onclick="evil()">Hi</p><script>steal()</script>',
    });

    expect(postedPayloads[2]?.Body.body?.contentType).toBe('html');
    expect(postedPayloads[2]?.Body.body?.content).not.toMatch(/<script/i);
    expect(postedPayloads[2]?.Body.body?.content).not.toMatch(/onclick/i);
    expect(postedPayloads[2]?.Body.body?.content).toContain('<p>Hi</p>');
  });

  it('OutlookGraphInboxProvider populates HTMLBody for Compose, Reply, and Forward while keeping clean BodyPlainText', async () => {
    vi.spyOn(
      DefaultUserDelegatedOAuthTokenResolver.prototype,
      'ResolveTokenForCommunicationProvider',
    ).mockResolvedValue({
      Provider: 'Microsoft',
      AccountTypeCode: 'microsoft',
      TypeID: 'ms-type-1',
      ConnectedAccountID: UCA_OUTLOOK_ID,
      ExternalEmail: 'claire@cheese-federation.org',
      AccessToken: 'outlook-access-token',
      ExpiresAt: new Date(Date.now() + 3600_000),
    });

    const sentMessages: Array<{ Body?: string; HTMLBody?: string; ProcessedHTMLBody?: string }> = [];
    const replyMessages: Array<{ Body?: string; HTMLBody?: string; ProcessedHTMLBody?: string }> = [];
    const forwardPayloads: Array<{ Message?: string; HTMLMessage?: string }> = [];

    const fakeGraphDriver = {
      SendSingleMessage: vi.fn(async (msg: { Body?: string; HTMLBody?: string; ProcessedHTMLBody?: string }) => {
        sentMessages.push({ Body: msg.Body, HTMLBody: msg.HTMLBody, ProcessedHTMLBody: msg.ProcessedHTMLBody });
        return { Success: true, ProviderMessageID: 'graph-sent-1', ProviderThreadID: 'graph-thr-1' };
      }),
      ReplyToMessage: vi.fn(
        async (params: { Message: { Body?: string; HTMLBody?: string; ProcessedHTMLBody?: string } }) => {
          replyMessages.push({
            Body: params.Message.Body,
            HTMLBody: params.Message.HTMLBody,
            ProcessedHTMLBody: params.Message.ProcessedHTMLBody,
          });
          return { Success: true, Result: { MessageID: 'graph-reply-1', ThreadID: 'graph-thr-1' } };
        },
      ),
      ForwardMessage: vi.fn(async (params: { Message?: string; HTMLMessage?: string }) => {
        forwardPayloads.push({ Message: params.Message, HTMLMessage: params.HTMLMessage });
        return { Success: true, Result: { MessageID: 'graph-fwd-1', ThreadID: 'graph-thr-1' } };
      }),
    };

    vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockReturnValue(fakeGraphDriver as never);

    const driver = new OutlookGraphInboxProvider();
    const ctx = makeChannelContext('OutlookGraph', ACCOUNT_OUTLOOK_ID, UCA_OUTLOOK_ID);

    // Compose
    await driver.DispatchMessage(ctx, {
      MessageKind: 'Original',
      Recipients: [{ Address: 'camille@cheese-federation.org', Role: 'To', IsExternal: false }],
      Subject: 'Pavilion follow-up notes',
      BodyPlainText: TEAMS_BULLET_REPLY,
    });
    expect(sentMessages[0]?.Body).toBe(TEAMS_BULLET_REPLY);
    expect(sentMessages[0]?.HTMLBody).toBe(EXPECTED_BULLET_HTML);
    expect(sentMessages[0]?.ProcessedHTMLBody).toBe(EXPECTED_BULLET_HTML);

    // Reply
    await driver.DispatchMessage(ctx, {
      ThreadProviderID: 'graph-thr-1',
      ReplyToProviderMessageID: 'graph-orig-1',
      MessageKind: 'Reply',
      Recipients: [{ Address: 'camille@cheese-federation.org', Role: 'To', IsExternal: false }],
      Subject: 'Re: Pavilion follow-up notes',
      BodyPlainText: 'Sounds **good**!\nLet us sync tomorrow.',
    });
    expect(replyMessages[0]?.Body).toBe('Sounds **good**!\nLet us sync tomorrow.');
    expect(replyMessages[0]?.HTMLBody).toBe('<p>Sounds <strong>good</strong>!<br>Let us sync tomorrow.</p>');

    // Forward
    await driver.DispatchMessage(ctx, {
      ThreadProviderID: 'graph-thr-1',
      ReplyToProviderMessageID: 'graph-orig-1',
      MessageKind: 'Forward',
      Recipients: [{ Address: 'board@cheese-federation.org', Role: 'To', IsExternal: false }],
      Subject: 'Fwd: Pavilion follow-up notes',
      BodyPlainText: 'FYI:\n- Item A\n- Item B',
    });
    expect(forwardPayloads[0]?.Message).toBe('FYI:\n- Item A\n- Item B');
    expect(forwardPayloads[0]?.HTMLMessage).toBe('<p>FYI:</p><ul><li>Item A</li><li>Item B</li></ul>');
  });

  it('GmailOAuthInboxProvider sends multipart/alternative (text/plain + text/html) for formatted/multi-line replies', async () => {
    vi.spyOn(
      DefaultUserDelegatedOAuthTokenResolver.prototype,
      'ResolveTokenForCommunicationProvider',
    ).mockResolvedValue({
      Provider: 'Google',
      AccountTypeCode: 'google',
      TypeID: 'google-type-1',
      ConnectedAccountID: UCA_GMAIL_ID,
      ExternalEmail: 'claire@cheese-federation.org',
      AccessToken: 'ya29.test-gmail-token',
      ExpiresAt: new Date(Date.now() + 3600_000),
    });

    const decodedRawMessages: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const parsed = JSON.parse(String(init?.body ?? '{}')) as { raw?: string };
      if (parsed.raw) {
        decodedRawMessages.push(DecodeGmailBase64UrlToUtf8(parsed.raw));
      }
      return new Response(JSON.stringify({ id: 'gmail-msg-1', threadId: 'gmail-thr-1' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const driver = new GmailOAuthInboxProvider();
    const ctx = makeChannelContext('GmailOAuth', ACCOUNT_GMAIL_ID, UCA_GMAIL_ID);

    await driver.DispatchMessage(ctx, {
      MessageKind: 'Original',
      Recipients: [{ Address: 'camille@normandie-labs.example', Role: 'To', IsExternal: true }],
      Subject: 'Pavilion & Prospectus Notes',
      BodyPlainText: TEAMS_BULLET_REPLY,
    });

    const rawMime = decodedRawMessages[0] ?? '';
    expect(rawMime).toContain('Content-Type: multipart/alternative;');
    expect(rawMime).toContain('Content-Type: text/plain; charset="UTF-8"');
    expect(rawMime).toContain('Content-Type: text/html; charset="UTF-8"');

    // Decode the base64 text/html part and confirm <ul><li> rendering
    const htmlPartMatch = /Content-Type: text\/html; charset="UTF-8"\r\nContent-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]+)\r\n--/.exec(
      rawMime,
    );
    expect(htmlPartMatch).not.toBeNull();
    const decodedHtml = Buffer.from((htmlPartMatch?.[1] ?? '').replace(/\r\n/g, ''), 'base64').toString('utf8');
    expect(decodedHtml).toBe(EXPECTED_BULLET_HTML);
  });

  it('LocalJsonMultiSourceInboxProvider renders Slack mrkdwn on Slack channel sends', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-inbox-slack-fmt-'));
    try {
      process.env[MJ_MOCK_COMM_DIR_ENV] = tmpDir;
      const localComm = new LocalJsonCommunicationProvider();
      localComm.LoadOrSeedMailbox('claire@cheese-federation.org', { MockDir: tmpDir });
      AppendLocalJsonItems(tmpDir, 'claire@cheese-federation.org', {
        SlackChannels: [
          {
            ID: 'ch-pavilion',
            Name: 'pavilion-ops',
            Kind: 'Channel',
            IsBusy: false,
            Participants: [
              { Email: 'claire@cheese-federation.org', Name: 'Claire Dubois' },
              { Email: 'camille@cheese-federation.org', Name: 'Camille Laurent' },
            ],
            LastReadTs: null,
          },
        ],
      });

      const driver = new LocalJsonMultiSourceInboxProvider();
      const ctx = makeChannelContext('LocalJsonMultiSource', ACCOUNT_LOCAL_ID, null);

      const audienceRes = await driver.ResolveConversationReplyAudience(ctx, {
        ThreadProviderID: 'slack-ch-pavilion',
        MessageKind: 'Reply',
        Mode: 'preview',
      });
      expect(audienceRes?.Authoritative).toBe(true);

      await driver.DispatchMessage(ctx, {
        ThreadProviderID: 'slack-ch-pavilion',
        MessageKind: 'Reply',
        Recipients: audienceRes?.Recipients ?? [],
        Subject: '#pavilion-ops',
        BodyPlainText: 'Check **this** [doc](https://example.com):\n* item one\n* item two',
      });

      const afterState = localComm.LoadOrSeedMailbox('claire@cheese-federation.org', { MockDir: tmpDir });
      const postedMsgs = (afterState.SlackMessages ?? []).filter((m) => m.ChannelID === 'ch-pavilion');
      const lastMsg = postedMsgs[postedMsgs.length - 1];
      expect(lastMsg?.Body).toBe('Check *this* <https://example.com|doc>:\n• item one\n• item two');

      // Also verify WYSIWYG HTML from @memberjunction/html-editor-core converts cleanly to Slack mrkdwn
      await driver.DispatchMessage(ctx, {
        ThreadProviderID: 'slack-ch-pavilion',
        MessageKind: 'Reply',
        Recipients: audienceRes?.Recipients ?? [],
        Subject: '#pavilion-ops',
        BodyPlainText: 're: the Pavilion sponsorship\nprospectus draft looks good',
        BodyHTML: '<ul><li>re: the <b>Pavilion sponsorship</b></li><li>prospectus draft looks <i>good</i></li></ul>',
      });
      const afterHtmlState = localComm.LoadOrSeedMailbox('claire@cheese-federation.org', { MockDir: tmpDir });
      const postedAfterHtml = (afterHtmlState.SlackMessages ?? []).filter((m) => m.ChannelID === 'ch-pavilion');
      expect(postedAfterHtml[postedAfterHtml.length - 1]?.Body).toBe(
        '• re: the *Pavilion sponsorship*\n• prospectus draft looks _good_',
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('InboxService.SendOrReply persists BOTH clean BodyPlainText and rendered BodyHTML on MJ: Inbox Messages', async () => {
    process.env[INBOX_HMAC_SECRET_ENV] = TEST_HMAC_SECRET;
    const claire = makeUser();
    vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(claire);
    vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUserOr').mockResolvedValue(claire);

    const savedRows: Record<string, Array<Record<string, unknown>>> = {
      'MJ: Inbox Messages': [],
      'MJ: Inbox Threads': [],
    };
    const channelTypeRow = {
      ID: 'ch-teams-1',
      Name: 'TeamsDelegatedChat',
      DisplayName: 'Teams',
      DriverClass: 'TeamsDelegatedChat',
      CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}',
      IsActive: true,
    };
    const accountRow = {
      ID: ACCOUNT_TEAMS_ID,
      ChannelTypeID: 'ch-teams-1',
      OwnerUserID: USER_CLAIRE_ID,
      AccountScope: 'Personal',
      DisplayLabel: 'Claire Teams',
      AddressOrHandle: 'claire@cheese-federation.org',
      IsActive: true,
    };
    const threadRow = {
      ID: '70000000-0000-4000-8000-000000000099',
      AccountID: ACCOUNT_TEAMS_ID,
      OwnerUserID: USER_CLAIRE_ID,
      ProviderThreadID: 'teams-19:chat-dm-1@unq.gbl.spaces',
      Subject: 'Camille Laurent',
      MessageCount: 1,
      DeletionState: 'Active',
      Save: async () => true,
      Load: async () => true,
    };

    const wrap = (entityName: string, initial: Record<string, unknown> = {}): Record<string, unknown> => {
      const rec: Record<string, unknown> = {
        ...initial,
        Save: async () => {
          const list = savedRows[entityName];
          if (list && !list.includes(rec)) {
            list.push(rec);
          }
          return true;
        },
        Load: async (id: string) => {
          const list = savedRows[entityName] ?? [];
          const found = list.find((r) => r['ID'] === id);
          if (found) {
            Object.assign(rec, found);
            return true;
          }
          if (entityName === 'MJ: Inbox Threads' && id === threadRow.ID) {
            Object.assign(rec, threadRow);
            return true;
          }
          return false;
        },
      };
      return rec;
    };

    const providerStub = {
      EntityByName: () => ({
        Fields: [],
        CheckPermissions: () => true,
        GetUserPermisions: () => ({ CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true }),
      }),
      RunView: async (params: { EntityName: string; ExtraFilter?: string }) => {
        const filter = params.ExtraFilter ?? '';
        const idMatch = /\bID\s*=\s*'([^']+)'/i.exec(filter);
        if (params.EntityName === 'MJ: Inbox Governance Policies') {
          return {
            Success: true,
            Results: [
              {
                ID: 'policy-org-1',
                ScopeLevel: 'Organization',
                Priority: 1,
                IsActive: true,
                AllowInternalAutoSend: true,
                AllowExternalAutoSend: false,
                RequireApprovalForExternal: false,
                RequireExternalSendConfirm: false,
                UndoWindowSeconds: 0,
                PolicyJSON: JSON.stringify({
                  internalDomains: ['cheese-federation.org'],
                }),
              },
            ],
          };
        }
        if (params.EntityName === 'MJ: Inbox Channel Types') return { Success: true, Results: [channelTypeRow] };
        if (params.EntityName === 'MJ: Inbox Accounts') return { Success: true, Results: [accountRow] };
        if (params.EntityName === 'MJ: Inbox Threads') return { Success: true, Results: [threadRow] };
        if (params.EntityName === 'MJ: Inbox Messages') {
          const allMsgs: Array<Record<string, unknown>> = [
            {
              ID: '80000000-0000-4000-8000-000000000001',
              ThreadID: threadRow.ID,
              AccountID: ACCOUNT_TEAMS_ID,
              OwnerUserID: USER_CLAIRE_ID,
              ProviderMessageID: 'teams-orig-1',
              Direction: 'Inbound',
              MessageKind: 'Original',
              SourceChannelKind: 'Teams',
              IsDraft: false,
              OutboxState: 'None',
              BodyPlainText: 'Any thoughts on the prospectus?',
              CanonicalDigest: ComputeCanonicalDigest('Any thoughts on the prospectus?', TEST_HMAC_SECRET),
            },
            ...savedRows['MJ: Inbox Messages']!,
          ];
          const filtered = idMatch
            ? allMsgs.filter((m) => String(m['ID'] ?? '').toLowerCase() === idMatch[1]!.toLowerCase())
            : allMsgs;
          return { Success: true, Results: filtered, TotalRowCount: filtered.length };
        }
        return { Success: true, Results: [] };
      },
      GetEntityObject: async (entityName: string) => wrap(entityName) as unknown as BaseEntity,
    } as unknown as IMetadataProvider;

    const svc = new InboxService({ HmacSecret: TEST_HMAC_SECRET });
    const dispatchSpy = vi.fn(async () => ({
      ProviderMessageID: 'teams-sent-99',
      ProviderThreadID: 'teams-19:chat-dm-1@unq.gbl.spaces',
      SentAt: new Date().toISOString(),
    }));
    vi.spyOn(svc.ChannelRegistry, 'ResolveDriver').mockReturnValue({
      DriverClass: 'TeamsDelegatedChat',
      Capabilities: { CachePolicy: 'EncryptedBodyCache' },
      DispatchMessage: dispatchSpy,
      ResolveReplyAudience: (recipients: Array<{ Address: string; Role?: 'To' | 'CC' | 'BCC'; IsExternal: boolean }>) => ({
        Recipients: recipients,
        HasExternalRecipient: false,
        AudienceHash: ComputeAudienceHash(recipients, TEST_HMAC_SECRET),
      }),
    } as never);

    const outcome = await svc.SendOrReply(providerStub, claire, {
      AccountID: ACCOUNT_TEAMS_ID,
      ThreadID: threadRow.ID,
      MessageKind: 'Reply',
      Recipients: [{ Address: 'camille@cheese-federation.org', Role: 'To', IsExternal: false }],
      Subject: 'Camille Laurent',
      BodyPlainText: TEAMS_BULLET_REPLY,
    });

    expect(outcome.ErrorMessage).toBeUndefined();
    expect(outcome.Success).toBe(true);
    const persistedMsg = savedRows['MJ: Inbox Messages']![0];
    expect(persistedMsg?.['BodyPlainText']).toBe(TEAMS_BULLET_REPLY);
    expect(persistedMsg?.['BodyHTML']).toBe(EXPECTED_BULLET_HTML);
    expect(dispatchSpy).toHaveBeenCalledTimes(1);
    expect(dispatchSpy).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        BodyPlainText: TEAMS_BULLET_REPLY,
        BodyHTML: EXPECTED_BULLET_HTML,
      }),
    );
  });
});
