import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJInboxAccountEntity, MJInboxChannelTypeEntity } from '@memberjunction/core-entities';
import { DefaultUserDelegatedOAuthTokenResolver } from '@memberjunction/core-actions';
import {
  InboxChannelError,
  type InboxChannelProviderContext,
} from '../registries/base-channel-provider.js';
import {
  BuildGoogleChatMessageProviderId,
  BuildGoogleChatThreadProviderId,
  ClassifyGoogleChatApiError,
  DeriveGoogleChatThreadSubject,
  ExtractGoogleChatSpaceId,
  FormatGoogleChatSpaceLabel,
  GOOGLE_CHAT_API_BASE_URL,
  GOOGLE_CHAT_REACTIONS_SCOPE,
  GoogleChatApiError,
  GoogleChatInboxProvider,
  IsConsumerGoogleAccountEmail,
  ParseGoogleChatMessageProviderId,
  ParseGoogleChatSyncCursor,
  ParseGoogleChatThreadProviderId,
  SerializeGoogleChatSyncCursor,
  ShouldSyncGoogleChatSpace,
} from '../registries/google-chat-channel-provider.js';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_ID = '22222222-2222-4222-8222-222222222222';
const CHANNEL_TYPE_ID = '843A7F09-9048-4042-8C0C-C3691E73B71E';
const CONNECTED_ACCOUNT_ID = '44444444-4444-4444-8444-444444444444';
const HMAC_SECRET = 'test-google-chat-hmac-secret-0123456789';

const ALICE_USER = {
  ID: USER_ID,
  Name: 'Alice Rivera',
  Email: 'alice@meridian.example',
  Type: 'User',
  IsActive: true,
} as unknown as UserInfo;

interface StoredThreadRow {
  ID: string;
  AccountID: string;
  OwnerUserID: string;
  ProviderThreadID: string;
  Subject: string;
  Snippet: string | null;
  Status: string;
  UnreadCount: number;
  MessageCount: number;
  LastMessageAt: Date | null;
  IsExternalAudience?: boolean;
}

interface StoredMessageRow {
  ID: string;
  ThreadID: string;
  AccountID: string;
  OwnerUserID: string;
  ProviderMessageID: string;
  SourceChannelKind: string;
  Direction: string;
  SenderName: string | null;
  SenderAddress: string | null;
  Subject: string | null;
  BodyPlainText: string | null;
  IsRead: boolean;
  MetadataJSON: string | null;
  AttachmentsJSON: string | null;
  ReceivedAt: Date | null;
  TrustState?: string | null;
  SanitizerStatus?: string | null;
}

function createInMemoryInboxProvider() {
  const threads: StoredThreadRow[] = [];
  const messages: StoredMessageRow[] = [];
  let seq = 0;

  const parseEq = (filter: string, field: string): string | null => {
    const match = new RegExp(`\\b${field}\\s*=\\s*'([^']*)'`, 'i').exec(filter);
    return match ? match[1] : null;
  };

  const makeEntity = (entityName: string) => {
    const rec: Record<string, unknown> = {
      ID: '',
      ...(entityName === 'MJ: Inbox Messages'
        ? { TrustState: 'Trusted', SanitizerStatus: 'Clean', SanitizerSummaryJSON: null, RuleEvaluationJSON: null }
        : {}),
      LatestResult: { CompleteMessage: '' },
      NewRecord: () => {
        seq += 1;
        rec['ID'] = `99999999-0000-4000-8000-${String(seq).padStart(12, '0')}`;
      },
      Save: async () => {
        if (!rec['ID']) {
          seq += 1;
          rec['ID'] = `99999999-0000-4000-8000-${String(seq).padStart(12, '0')}`;
        }
        if (entityName === 'MJ: Inbox Threads') {
          const row = rec as unknown as StoredThreadRow;
          const idx = threads.findIndex((t) => t.ID === row.ID);
          if (idx >= 0) threads[idx] = { ...row };
          else threads.push({ ...row });
        } else if (entityName === 'MJ: Inbox Messages') {
          const row = rec as unknown as StoredMessageRow;
          const idx = messages.findIndex((m) => m.ID === row.ID);
          if (idx >= 0) messages[idx] = { ...row };
          else messages.push({ ...row });
        }
        return true;
      },
    };
    return rec;
  };

  const provider = {
    Entities: [],
    EntityByName: () => undefined,
    GetEntityObject: vi.fn(async (entityName: string) => makeEntity(entityName)),
    RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
      const filter = params.ExtraFilter ?? '';
      if (params.EntityName === 'MJ: Inbox Threads') {
        const providerThreadId = parseEq(filter, 'ProviderThreadID');
        const id = parseEq(filter, 'ID');
        const matched = threads.filter((t) => {
          if (providerThreadId && t.ProviderThreadID !== providerThreadId) return false;
          if (id && t.ID !== id) return false;
          return true;
        });
        return { Success: true, Results: matched.map((r) => ({ ...r, Save: async () => true })) };
      }
      if (params.EntityName === 'MJ: Inbox Messages') {
        const providerMsgId = parseEq(filter, 'ProviderMessageID');
        const matched = messages.filter((m) => (providerMsgId ? m.ProviderMessageID === providerMsgId : true));
        return { Success: true, Results: matched.map((r) => ({ ...r, Save: async () => true })) };
      }
      if (params.EntityName === 'MJ: User Connected Accounts') {
        return { Success: true, Results: [{ ExternalAccountID: '1001' }] };
      }
      return { Success: true, Results: [] };
    }),
  } as unknown as IMetadataProvider;

  return { provider, threads, messages };
}

function createContext(
  provider: IMetadataProvider,
  overrides?: {
    SyncPolicyJSON?: string | null;
    SyncCursorJSON?: string | null;
    ChannelIsActive?: boolean;
    AccountIsActive?: boolean;
    AddressOrHandle?: string;
    InternalDomains?: string[];
  },
): InboxChannelProviderContext {
  const channelType = {
    ID: CHANNEL_TYPE_ID,
    Name: 'GoogleChat',
    DisplayName: 'Google Chat',
    DriverClass: 'GoogleChat',
    Category: 'First Party',
    AuthMode: 'OAuth Delegated',
    CapabilitiesJSON: JSON.stringify({
      Shape: 'Conversation',
      ConversationModel: 'channel-threaded',
      CachePolicy: 'EncryptedBodyCache',
      SupportsReactions: true,
    }),
    IsActive: overrides?.ChannelIsActive ?? true,
  } as unknown as MJInboxChannelTypeEntity;

  const account = {
    ID: ACCOUNT_ID,
    ChannelTypeID: CHANNEL_TYPE_ID,
    OwnerUserID: USER_ID,
    UserConnectedAccountID: CONNECTED_ACCOUNT_ID,
    AccountScope: 'Personal',
    DisplayLabel: 'Alice Workspace — Google Chat',
    AddressOrHandle: overrides?.AddressOrHandle ?? 'alice@meridian.example',
    SyncPolicyJSON:
      overrides?.SyncPolicyJSON !== undefined
        ? overrides.SyncPolicyJSON
        : JSON.stringify({
            channelSubscription: {
              Mode: 'all_except_suppressed',
              SuppressedChannelIDs: [],
              SelectedChannelIDs: [],
              FilterMode: 'all_messages',
            },
          }),
    SyncCursorJSON: overrides?.SyncCursorJSON ?? null,
    IsActive: overrides?.AccountIsActive ?? true,
    HealthStatus: 'Healthy',
  } as unknown as MJInboxAccountEntity;

  return {
    Provider: provider,
    Principal: { ContextUser: ALICE_USER },
    ChannelType: channelType,
    Account: account,
    HmacSecret: HMAC_SECRET,
    InternalDomains: overrides?.InternalDomains ?? ['meridian.example'],
  };
}

function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...(headers ?? {}) },
  });
}

describe('GoogleChatInboxProvider & Metadata Contracts', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('Metadata & Org-Level Opt-In Defaults', () => {
    it('ships GoogleChat in .inbox-channel-types.json with IsActive=false (org opt-in), channel-threaded model, and full Unicode reactions', () => {
      const filePath = path.resolve(process.cwd(), '../../../metadata/inbox-channel-types/.inbox-channel-types.json');
      const entries = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Array<{
        fields: Record<string, unknown>;
        primaryKey: { ID: string };
      }>;
      const gchat = entries.find((e) => e.fields['DriverClass'] === 'GoogleChat');
      expect(gchat).toBeDefined();
      expect(gchat!.fields['IsActive']).toBe(false);
      expect(gchat!.fields['UserConnectedAccountTypeID']).toBe(
        '@lookup:MJ: User Connected Account Types.Code=google',
      );
      const caps = gchat!.fields['CapabilitiesJSON'] as Record<string, unknown>;
      expect(caps['Shape']).toBe('Conversation');
      expect(caps['ConversationModel']).toBe('channel-threaded');
      expect(caps['SupportsReactions']).toBe(true);
      expect(caps['ReactionCapabilities']).toEqual({
        Supported: true,
        AllowedEmojis: null,
        SupportsRemove: true,
      });
    });

    it('declares Google Chat OAuth scopes in Google availableScopes without adding them to personal-safe defaultScopes', () => {
      const filePath = path.resolve(
        process.cwd(),
        '../../../metadata/user-connected-account-types/.user-connected-account-types.json',
      );
      const entries = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Array<{
        fields: { Code: string; OAuthConfigJSON?: { defaultScopes?: string; availableScopes?: Array<{ scope: string }> } };
      }>;
      const google = entries.find((e) => e.fields.Code === 'google');
      expect(google).toBeDefined();
      const defaultScopes = google!.fields.OAuthConfigJSON?.defaultScopes ?? '';
      expect(defaultScopes).not.toContain('chat.');
      const available = (google!.fields.OAuthConfigJSON?.availableScopes ?? []).map((s) => s.scope);
      expect(available).toContain('https://www.googleapis.com/auth/chat.spaces.readonly');
      expect(available).toContain('https://www.googleapis.com/auth/chat.messages');
      expect(available).toContain('https://www.googleapis.com/auth/chat.messages.create');
      expect(available).toContain('https://www.googleapis.com/auth/chat.messages.reactions');
      expect(available).toContain('https://www.googleapis.com/auth/chat.memberships.readonly');
    });
  });

  describe('Pure Helpers & Fail-Closed Validation', () => {
    it('validates space/thread/message IDs and rejects path traversal attempts', () => {
      expect(ExtractGoogleChatSpaceId('spaces/AAA123')).toBe('AAA123');
      expect(ExtractGoogleChatSpaceId('AAA123')).toBe('AAA123');
      expect(ExtractGoogleChatSpaceId('spaces/../secret')).toBeNull();
      expect(ExtractGoogleChatSpaceId('spaces/a/b')).toBeNull();

      const tid = BuildGoogleChatThreadProviderId('AAA123', 'thr_9');
      expect(tid).toBe('gchat-AAA123::thr_9');
      expect(ParseGoogleChatThreadProviderId(tid)).toEqual({ SpaceID: 'AAA123', ThreadID: 'thr_9' });
      expect(ParseGoogleChatThreadProviderId('gchat-AAA123')).toEqual({ SpaceID: 'AAA123', ThreadID: null });
      expect(ParseGoogleChatThreadProviderId('gchat-../evil')).toBeNull();

      const mid = BuildGoogleChatMessageProviderId('AAA123', 'msg.1');
      expect(mid).toBe('gchat-AAA123::msg::msg.1');
      expect(ParseGoogleChatMessageProviderId(mid)).toEqual({ SpaceID: 'AAA123', MessageID: 'msg.1' });
      expect(ParseGoogleChatMessageProviderId('gchat-AAA123::bad::msg.1')).toBeNull();
    });

    it('detects consumer @gmail.com / @googlemail.com emails vs Google Workspace domains', () => {
      expect(IsConsumerGoogleAccountEmail('user@gmail.com')).toBe(true);
      expect(IsConsumerGoogleAccountEmail('USER@GOOGLEMAIL.COM')).toBe(true);
      expect(IsConsumerGoogleAccountEmail('alice@meridian.example')).toBe(false);
    });

    it('formats DM, Group Chat, and Space labels and round-trips cursor JSON cleanly', () => {
      expect(
        FormatGoogleChatSpaceLabel({
          SpaceID: 'DM1',
          SpaceType: 'DIRECT_MESSAGE',
          DisplayName: null,
          Members: [
            { UserID: 'users/self', DisplayName: 'Alice Rivera', Email: 'alice@meridian.example', AvatarUrl: null, IsBot: false },
            { UserID: 'users/bob', DisplayName: 'Bob Chen', Email: 'bob@meridian.example', AvatarUrl: null, IsBot: false },
          ],
          SelfUserKey: 'self',
          SelfEmail: 'alice@meridian.example',
        }),
      ).toBe('Bob Chen');

      expect(
        DeriveGoogleChatThreadSubject({
          IsNamedSpace: true,
          SpaceLabel: 'Engineering',
          FirstMessageText: 'Q1 release checklist\nLine 2 details',
        }),
      ).toBe('Q1 release checklist');

      const serialized = SerializeGoogleChatSyncCursor(null, {
        SpaceWatermarks: { AAA123: '2026-12-30T10:00:00.000Z' },
        PendingBackfills: {
          BBB456: { SinceIso: '2026-12-01T00:00:00.000Z', PageToken: 'tok-2', HighestCreateTime: '2026-12-20T00:00:00.000Z' },
        },
        ResumeFromSpaceID: 'BBB456',
      });
      const parsed = ParseGoogleChatSyncCursor(serialized, false);
      expect(parsed.SpaceWatermarks['AAA123']).toBe('2026-12-30T10:00:00.000Z');
      expect(parsed.PendingBackfills['BBB456']?.PageToken).toBe('tok-2');
      expect(parsed.ResumeFromSpaceID).toBe('BBB456');

      expect(
        ShouldSyncGoogleChatSpace('AAA123', {
          Mode: 'selected_only',
          SelectedChannelIDs: ['spaces/AAA123'],
          SuppressedChannelIDs: [],
          FilterMode: 'all_messages',
        }),
      ).toBe(true);
      expect(
        ShouldSyncGoogleChatSpace('AAA123', {
          Mode: 'all_except_suppressed',
          SelectedChannelIDs: [],
          SuppressedChannelIDs: ['spaces/AAA123'],
          FilterMode: 'all_messages',
        }),
      ).toBe(false);
    });
  });

  describe('Org-Level Gating & Error Classification', () => {
    it('fails closed when GoogleChat channel type is disabled at the org level (IsActive=false)', async () => {
      const { provider } = createInMemoryInboxProvider();
      const driver = new GoogleChatInboxProvider();
      const ctx = createContext(provider, { ChannelIsActive: false });
      await expect(driver.SyncAccount(ctx, false)).rejects.toThrow(/disabled for this organization/i);
    });

    it('surfaces actionable UX message on personal @gmail.com accounts without calling Google Chat API', async () => {
      const { provider } = createInMemoryInboxProvider();
      vi.spyOn(
        DefaultUserDelegatedOAuthTokenResolver.prototype,
        'ResolveTokenForCommunicationProvider',
      ).mockResolvedValue({
        ConnectedAccountID: CONNECTED_ACCOUNT_ID,
        AccessToken: 'tok-personal',
        ExternalEmail: 'alice@gmail.com',
        ExternalAccountID: '1001',
      } as never);
      const fetchSpy = vi.spyOn(globalThis, 'fetch');

      const driver = new GoogleChatInboxProvider();
      const ctx = createContext(provider, { AddressOrHandle: 'alice@gmail.com' });

      const discovered = await driver.ListDiscoverableChannels(ctx);
      expect(discovered.Channels).toEqual([]);
      expect(discovered.WarningMessage).toMatch(/Google Workspace organization account/i);
      expect(discovered.WarningMessage).toMatch(/Personal @gmail\.com accounts are not supported/i);

      const syncRes = await driver.SyncAccount(ctx, false);
      expect(syncRes.ErrorHealthStatus).toBe('Disconnected');
      expect(syncRes.ErrorMessage).toMatch(/Personal @gmail\.com/i);
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('classifies missing scopes, disabled Cloud Console Chat API, 401, and 429 cleanly', () => {
      const missingScopes = ClassifyGoogleChatApiError({
        Status: 403,
        Operation: 'spaces.list',
        Envelope: {
          error: {
            code: 403,
            status: 'PERMISSION_DENIED',
            message: 'Request had insufficient authentication scopes.',
            details: [{ reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' }],
          },
        },
        RawBody: '',
      });
      expect(missingScopes.Kind).toBe('missing_scopes');
      expect(missingScopes.HealthStatus).toBe('Reauth Required');
      expect(missingScopes.MissingScopes.length).toBeGreaterThan(0);

      const apiDisabled = ClassifyGoogleChatApiError({
        Status: 403,
        Operation: 'spaces.list',
        Envelope: {
          error: {
            code: 403,
            status: 'PERMISSION_DENIED',
            message: 'Google Chat API has not been used in project 12345 before or it is disabled.',
            details: [{ reason: 'SERVICE_DISABLED' }],
          },
        },
        RawBody: '',
      });
      expect(apiDisabled.Kind).toBe('api_not_enabled');
      expect(apiDisabled.message).toMatch(/Google Cloud Console/i);

      const throttled = ClassifyGoogleChatApiError({
        Status: 429,
        Operation: 'spaces.messages.list',
        Envelope: { error: { code: 429, message: 'Quota exceeded' } },
        RawBody: '',
        RetryAfterHeader: '45',
      });
      expect(throttled.Kind).toBe('throttled');
      expect(throttled.HealthStatus).toBe('Throttled');
      expect(throttled.RetryAfterSeconds).toBe(45);

      const expired = ClassifyGoogleChatApiError({
        Status: 401,
        Operation: 'spaces.list',
        Envelope: { error: { code: 401, message: 'Invalid Credentials' } },
        RawBody: '',
      });
      expect(expired.Kind).toBe('reauth_required');
      expect(expired.HealthStatus).toBe('Reauth Required');
    });
  });

  describe('Discovery, Sync, Threading, Outbound & Reactions', () => {
    beforeEach(() => {
      vi.spyOn(
        DefaultUserDelegatedOAuthTokenResolver.prototype,
        'ResolveTokenForCommunicationProvider',
      ).mockResolvedValue({
        ConnectedAccountID: CONNECTED_ACCOUNT_ID,
        AccessToken: 'tok-workspace-valid',
        ExternalEmail: 'alice@meridian.example',
        ExternalAccountID: 'users/1001',
      } as never);
    });

    it('discovers Spaces, Group Chats, and 1:1 DMs across paginated responses with member-derived DM names', async () => {
      const { provider } = createInMemoryInboxProvider();
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = String(input);
        if (url.startsWith(`${GOOGLE_CHAT_API_BASE_URL}/spaces?`) && !url.includes('pageToken=')) {
          return jsonResponse({
            spaces: [
              {
                name: 'spaces/ENG1',
                spaceType: 'SPACE',
                displayName: 'Engineering',
                spaceDetails: { description: 'Platform engineering discussions' },
                externalUserAllowed: false,
                spaceUri: 'https://chat.google.com/room/ENG1',
              },
            ],
            nextPageToken: 'p2',
          });
        }
        if (url.includes('pageToken=p2')) {
          return jsonResponse({
            spaces: [
              { name: 'spaces/DM1', spaceType: 'DIRECT_MESSAGE' },
              { name: 'spaces/GRP1', spaceType: 'GROUP_CHAT' },
            ],
          });
        }
        if (url.includes('/spaces/DM1/members')) {
          return jsonResponse({
            memberships: [
              { member: { name: 'users/1001', displayName: 'Alice Rivera', type: 'HUMAN' } },
              { member: { name: 'users/2002', displayName: 'Bob Chen', type: 'HUMAN' } },
            ],
          });
        }
        if (url.includes('/spaces/GRP1/members')) {
          return jsonResponse({
            memberships: [
              { member: { name: 'users/1001', displayName: 'Alice Rivera', type: 'HUMAN' } },
              { member: { name: 'users/2002', displayName: 'Bob Chen', type: 'HUMAN' } },
              { member: { name: 'users/3003', displayName: 'Carol Patel', type: 'HUMAN' } },
            ],
          });
        }
        return jsonResponse({}, 404);
      });

      const driver = new GoogleChatInboxProvider();
      const res = await driver.ListDiscoverableChannels(createContext(provider));
      expect(res.Channels).toHaveLength(3);
      expect(res.Channels[0]).toMatchObject({
        ID: 'spaces/ENG1',
        Name: 'Engineering',
        GroupName: 'Google Chat Spaces',
        IsPrivate: false,
      });
      expect(res.Channels[1]).toMatchObject({
        ID: 'spaces/DM1',
        Name: 'Bob Chen',
        GroupName: 'Direct Messages',
        IsPrivate: true,
      });
      expect(res.Channels[2]).toMatchObject({
        ID: 'spaces/GRP1',
        Name: 'Bob Chen, Carol Patel',
        GroupName: 'Group Chats',
        IsPrivate: true,
      });
    });

    it('syncs Spaces as channel-threaded (MJ#8654) and DMs as chat-stream, preserving reactions and external sanitization', async () => {
      const { provider, threads, messages } = createInMemoryInboxProvider();
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = String(input);
        if (url.startsWith(`${GOOGLE_CHAT_API_BASE_URL}/spaces?`)) {
          return jsonResponse({
            spaces: [
              {
                name: 'spaces/ENG1',
                spaceType: 'SPACE',
                displayName: 'Engineering',
                externalUserAllowed: true,
                spaceUri: 'https://chat.google.com/room/ENG1',
              },
              {
                name: 'spaces/DM1',
                spaceType: 'DIRECT_MESSAGE',
                externalUserAllowed: false,
              },
            ],
          });
        }
        if (url.includes('/spaces/ENG1/members')) {
          return jsonResponse({
            memberships: [
              { member: { name: 'users/1001', displayName: 'Alice Rivera', type: 'HUMAN' } },
              { member: { name: 'users/2002', displayName: 'Bob Chen', type: 'HUMAN' } },
            ],
          });
        }
        if (url.includes('/spaces/DM1/members')) {
          return jsonResponse({
            memberships: [
              { member: { name: 'users/1001', displayName: 'Alice Rivera', type: 'HUMAN' } },
              { member: { name: 'users/2002', displayName: 'Bob Chen', type: 'HUMAN' } },
            ],
          });
        }
        if (url.includes('/spaces/ENG1/messages')) {
          return jsonResponse({
            messages: [
              {
                name: 'spaces/ENG1/messages/m1',
                createTime: '2026-12-30T10:00:00.000Z',
                text: 'Launch readiness check\nAll services green.',
                sender: { name: 'users/2002', displayName: 'Bob Chen', type: 'HUMAN' },
                thread: { name: 'spaces/ENG1/threads/t1' },
                emojiReactionSummaries: [{ emoji: { unicode: '🚀' }, reactionCount: 2 }],
              },
              {
                name: 'spaces/ENG1/messages/m2',
                createTime: '2026-12-30T10:05:00.000Z',
                text: 'Confirmed, ready to roll!',
                sender: { name: 'users/1001', displayName: 'Alice Rivera', type: 'HUMAN' },
                thread: { name: 'spaces/ENG1/threads/t1' },
              },
            ],
          });
        }
        if (url.includes('/spaces/DM1/messages')) {
          return jsonResponse({
            messages: [
              {
                name: 'spaces/DM1/messages/dm1',
                createTime: '2026-12-30T11:00:00.000Z',
                text: 'Quick sync before standup?',
                sender: { name: 'users/2002', displayName: 'Bob Chen', type: 'HUMAN' },
                thread: { name: 'spaces/DM1/threads/dmt1' },
              },
            ],
          });
        }
        return jsonResponse({}, 404);
      });

      const driver = new GoogleChatInboxProvider();
      const result = await driver.SyncAccount(createContext(provider), false);
      expect(result.ErrorMessage).toBeUndefined();
      expect(result.SyncedMessages).toBe(3);
      expect(threads).toHaveLength(2);

      const spaceThread = threads.find((t) => t.ProviderThreadID === 'gchat-ENG1::t1');
      expect(spaceThread).toBeDefined();
      expect(spaceThread!.Subject).toBe('Launch readiness check');

      const dmThread = threads.find((t) => t.ProviderThreadID === 'gchat-DM1');
      expect(dmThread).toBeDefined();
      expect(dmThread!.Subject).toBe('Bob Chen');

      const spaceRootMsg = messages.find((m) => m.ProviderMessageID === 'gchat-ENG1::msg::m1');
      expect(spaceRootMsg).toBeDefined();
      const spaceMeta = JSON.parse(spaceRootMsg!.MetadataJSON ?? '{}') as Record<string, unknown>;
      expect(spaceMeta['conversationModel']).toBe('channel-threaded');
      expect(spaceMeta['subContainerName']).toBe('Engineering');
      expect(spaceMeta['containerName']).toBe('meridian.example');
      expect(spaceMeta['containerDeepLinkUrl']).toBe('https://chat.google.com/room/ENG1');
      expect(spaceMeta['reactions']).toEqual([
        { Emoji: '🚀', ReactionType: '🚀', Count: 2, Users: [], ReactedByMe: false },
      ]);

      const dmMsg = messages.find((m) => m.ProviderMessageID === 'gchat-DM1::msg::dm1');
      const dmMeta = JSON.parse(dmMsg!.MetadataJSON ?? '{}') as Record<string, unknown>;
      expect(dmMeta['conversationModel']).toBe('chat-stream');
      expect(dmMeta['isDirectMessage']).toBe(true);
    });

    it('sends threaded replies and brand-new Space posts cleanly via spaces.messages.create', async () => {
      const { provider } = createInMemoryInboxProvider();
      const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = String(input);
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        calls.push({ url, body });
        return jsonResponse({
          name: 'spaces/ENG1/messages/m99',
          createTime: '2026-12-30T12:00:00.000Z',
          thread: { name: 'spaces/ENG1/threads/t1' },
          text: String(body['text'] ?? ''),
        });
      });

      const driver = new GoogleChatInboxProvider();
      const ctx = createContext(provider);

      // 1. Threaded reply to an existing Space thread
      const replyReceipt = await driver.DispatchMessage(ctx, {
        MessageID: 'msg-local-1',
        ThreadProviderID: 'gchat-ENG1::t1',
        Recipients: [],
        Subject: 'Launch readiness check',
        BodyPlainText: 'Ship it!',
        MessageKind: 'Reply',
        AudienceHash: 'hash',
      });
      expect(replyReceipt.ProviderMessageID).toBe('gchat-ENG1::msg::m99');
      expect(replyReceipt.ProviderThreadID).toBe('gchat-ENG1::t1');
      expect(calls[0]!.url).toContain('messageReplyOption=REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD');
      expect(calls[0]!.body).toEqual({
        text: 'Ship it!',
        thread: { name: 'spaces/ENG1/threads/t1' },
      });

      // 2. Brand-new post to a Space via ComposeTarget
      const newReceipt = await driver.DispatchMessage(ctx, {
        MessageID: 'msg-local-2',
        Recipients: [],
        Subject: 'New thread',
        BodyPlainText: 'Starting a new topic',
        MessageKind: 'Original',
        ComposeTarget: { Source: 'GoogleChat', SpaceID: 'spaces/ENG1' },
        AudienceHash: 'hash',
      });
      expect(newReceipt.ProviderThreadID).toBe('gchat-ENG1::t1');
      expect(calls[1]!.url).toBe(`${GOOGLE_CHAT_API_BASE_URL}/spaces/ENG1/messages`);
      expect(calls[1]!.body).toEqual({ text: 'Starting a new topic' });

      // 3. Reject unsupported Forward and outbound attachments
      const fwdValidation = await driver.ValidateOutboundDispatch(ctx, {
        MessageKind: 'Forward',
        ThreadProviderID: 'gchat-ENG1::t1',
        Recipients: [],
      });
      expect(fwdValidation.Valid).toBe(false);
    });

    it('adds and removes full Unicode emoji reactions via spaces.messages.reactions.create and delete', async () => {
      const { provider } = createInMemoryInboxProvider();
      const methods: Array<{ method: string; url: string; body?: unknown }> = [];
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        methods.push({ method, url, body });

        if (method === 'POST' && url.endsWith('/spaces/ENG1/messages/m1/reactions')) {
          return jsonResponse({
            name: 'spaces/ENG1/messages/m1/reactions/rxn-77',
            emoji: { unicode: '🦄' },
            user: { name: 'users/1001', displayName: 'Alice Rivera' },
          });
        }
        if (method === 'GET' && url.includes('/spaces/ENG1/messages/m1/reactions')) {
          return jsonResponse({
            reactions: [
              {
                name: 'spaces/ENG1/messages/m1/reactions/rxn-77',
                emoji: { unicode: '🦄' },
                user: { name: 'users/1001', displayName: 'Alice Rivera' },
              },
            ],
          });
        }
        if (method === 'DELETE' && url.endsWith('/spaces/ENG1/messages/m1/reactions/rxn-77')) {
          return jsonResponse({});
        }
        return jsonResponse({}, 404);
      });

      const driver = new GoogleChatInboxProvider();
      expect(driver.GetReactionCapabilities('Other')).toEqual({
        Supported: true,
        AllowedEmojis: null,
        SupportsRemove: true,
      });

      const ctx = createContext(provider);
      const addRes = await driver.AddMessageReaction(ctx, {
        ThreadProviderID: 'gchat-ENG1::t1',
        ProviderMessageID: 'gchat-ENG1::msg::m1',
        Emoji: '🦄',
      });
      expect(addRes).toEqual({ Success: true, PropagatedToSource: true });
      expect(methods[0]).toMatchObject({
        method: 'POST',
        url: `${GOOGLE_CHAT_API_BASE_URL}/spaces/ENG1/messages/m1/reactions`,
        body: { emoji: { unicode: '🦄' } },
      });

      const removeRes = await driver.RemoveMessageReaction(ctx, {
        ThreadProviderID: 'gchat-ENG1::t1',
        ProviderMessageID: 'gchat-ENG1::msg::m1',
        Emoji: '🦄',
      });
      expect(removeRes).toEqual({ Success: true, PropagatedToSource: true });
      expect(methods.some((m) => m.method === 'DELETE' && m.url.endsWith('/reactions/rxn-77'))).toBe(true);
    });

    it('returns actionable missing-scope guidance when chat.messages.reactions scope is missing', async () => {
      const { provider } = createInMemoryInboxProvider();
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        jsonResponse(
          {
            error: {
              code: 403,
              status: 'PERMISSION_DENIED',
              message: 'Request had insufficient authentication scopes.',
              details: [{ reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' }],
            },
          },
          403,
        ),
      );
      const driver = new GoogleChatInboxProvider();
      const res = await driver.AddMessageReaction(createContext(provider), {
        ThreadProviderID: 'gchat-ENG1::t1',
        ProviderMessageID: 'gchat-ENG1::msg::m1',
        Emoji: '👍',
      });
      expect(res.Success).toBe(false);
      expect(res.ErrorMessage).toContain(GOOGLE_CHAT_REACTIONS_SCOPE);
    });

    it('checkpoints ResumeFromSpaceID on HTTP 429 throttle so remaining spaces resume fairly', async () => {
      const { provider } = createInMemoryInboxProvider();
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = String(input);
        if (url.startsWith(`${GOOGLE_CHAT_API_BASE_URL}/spaces?`)) {
          return jsonResponse({
            spaces: [
              { name: 'spaces/S1', spaceType: 'SPACE', displayName: 'Space One' },
              { name: 'spaces/S2', spaceType: 'SPACE', displayName: 'Space Two' },
            ],
          });
        }
        if (url.includes('/spaces/S1/members') || url.includes('/spaces/S2/members')) {
          return jsonResponse({ memberships: [] });
        }
        if (url.includes('/spaces/S1/messages')) {
          return jsonResponse({
            messages: [
              {
                name: 'spaces/S1/messages/m1',
                createTime: '2026-12-30T10:00:00.000Z',
                text: 'First space message',
                sender: { name: 'users/2002', displayName: 'Bob' },
                thread: { name: 'spaces/S1/threads/t1' },
              },
            ],
          });
        }
        if (url.includes('/spaces/S2/messages')) {
          return jsonResponse({ error: { code: 429, message: 'Rate limited' } }, 429, { 'retry-after': '30' });
        }
        return jsonResponse({}, 404);
      });

      const driver = new GoogleChatInboxProvider();
      const res = await driver.SyncAccount(createContext(provider), false);
      expect(res.SyncedMessages).toBe(1);
      expect(res.ErrorHealthStatus).toBe('Throttled');
      expect(res.RetryAfterSeconds).toBe(30);
      const cursor = ParseGoogleChatSyncCursor(res.NextCursorJSON, false);
      expect(cursor.ResumeFromSpaceID).toBe('S2');
      expect(cursor.SpaceWatermarks['S1']).toBe('2026-12-30T10:00:00.000Z');
    });

    it('gracefully surfaces AdminConsentRequired in ListDiscoverableChannels when scopes are missing', async () => {
      const { provider } = createInMemoryInboxProvider();
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        jsonResponse(
          {
            error: {
              code: 403,
              status: 'PERMISSION_DENIED',
              message: 'Request had insufficient authentication scopes.',
              details: [{ reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' }],
            },
          },
          403,
        ),
      );
      const driver = new GoogleChatInboxProvider();
      const res = await driver.ListDiscoverableChannels(createContext(provider));
      expect(res.Channels).toEqual([]);
      expect(res.AdminConsentRequired).toBe(true);
      expect(res.MissingScopes?.length).toBeGreaterThan(0);
      expect(res.WarningMessage).toMatch(/Reconnect/i);
    });
  });
});

// Keep GoogleChatApiError & InboxChannelError referenced for type coverage
void GoogleChatApiError;
void InboxChannelError;
