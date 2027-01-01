import { AllowInMemoryAccountSyncLeaseForTestProvider } from '../engine/inbox-account-sync-lease.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EntityInfo,
  type IMetadataProvider,
  type RunViewParams,
  type UserInfo,
} from '@memberjunction/core';
import { DefaultUserDelegatedOAuthTokenResolver } from '@memberjunction/core-actions';
import { LocalJsonCommunicationProvider } from '@memberjunction/communication-engine';
import { UUIDsEqual } from '@memberjunction/global';
import type {
  MJInboxAccountEntity,
  MJInboxChannelTypeEntity,
  MJInboxMessageEntity,
  MJInboxThreadEntity,
} from '@memberjunction/core-entities';
import {
  BuildLocalJsonSourceCapabilities,
  BuildSnoozeMirrorCacheKey,
  ClearSnoozeMirrorFolderCache,
  DEFAULT_INBOX_USER_SETTINGS,
  EnsureGmailSnoozeLabelId,
  EnsureGraphSnoozeFolderId,
  GMAIL_API_BASE_URL,
  GmailOAuthInboxProvider,
  INBOX_MIRROR_SNOOZE_SETTING_KEY,
  INBOX_SNOOZE_MIRROR_FOLDER_NAME,
  INBOX_USER_SETTINGS_KEY,
  InboxOutboxDispatcher,
  InboxService,
  LoadInboxServer,
  LocalJsonMultiSourceInboxProvider,
  MJCollaborationInboxProvider,
  MirrorGmailMessagesToSnoozeLabel,
  MirrorGraphMessagesToSnoozeFolder,
  OutlookGraphInboxProvider,
  ParseInboxUserSettings,
  ParseMessageSnoozeMirror,
  RestoreGmailMirroredSnoozedMessages,
  RestoreGraphMirroredSnoozedMessages,
  SNOOZE_FOLDER_CACHE_TTL_MS,
  SharedMailboxInboxProvider,
  SlackInboxProvider,
  TeamsDelegatedChatInboxProvider,
  UpdateMetadataJsonWithSnoozeMirror,
  type InboxChannelProviderContext,
  type InboxSnoozeMirrorMetadata,
  type InboxSnoozeMirrorTarget,
} from '../index.js';

LoadInboxServer();

const USER_CLAIRE_ID = '31000000-0000-4000-8000-000000000101';
const USER_INACTIVE_ID = '31000000-0000-4000-8000-000000000199';
const USER_SYSTEM_ID = 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E';
const ROLE_UI_ID = '21000000-0000-4000-8000-000000000101';
const CH_OUTLOOK_ID = '2DBE890C-D677-4B0A-932A-80651EA6A669';
const CH_GMAIL_ID = 'C260BFB6-136E-483A-AB12-48CEDFC22B3F';
const CH_LOCAL_ID = '875090E4-1967-4288-8771-2B341C1E7A20';
const ACCT_OUTLOOK_ID = '51000000-0000-4000-8000-000000000101';
const ACCT_GMAIL_ID = '51000000-0000-4000-8000-000000000102';
const ACCT_LOCAL_ID = '51000000-0000-4000-8000-000000000103';
const UCA_OUTLOOK_ID = '61000000-0000-4000-8000-000000000101';
const UCA_GMAIL_ID = '61000000-0000-4000-8000-000000000102';
const GRAPH_MESSAGES_URL = 'https://graph.microsoft.com/v1.0/me/messages';
const GRAPH_FOLDERS_URL = 'https://graph.microsoft.com/v1.0/me/mailFolders';

function makeUser(
  id: string,
  email: string,
  name: string,
  options?: { IsSystem?: boolean; IsActive?: boolean },
): UserInfo {
  const isSystem = options?.IsSystem === true;
  return {
    ID: id,
    Name: name,
    Email: email,
    Type: isSystem ? 'Owner' : 'User',
    IsActive: options?.IsActive ?? true,
    IsOwner: isSystem,
    UserRoles: [{ RoleID: ROLE_UI_ID, Role: isSystem ? 'Administrator' : 'UI' }],
  } as unknown as UserInfo;
}

function makeMockJsonResponse(status: number, body: unknown): Response {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : status === 201 ? 'Created' : status === 404 ? 'Not Found' : 'Error',
    json: async () => (typeof body === 'string' ? JSON.parse(body) : body),
    text: async () => text,
    headers: new Headers({ 'content-type': 'application/json' }),
  } as unknown as Response;
}

function makeChannelType(
  id: string,
  name: string,
  driverClass: string,
  caps: Record<string, unknown>,
): MJInboxChannelTypeEntity {
  return {
    ID: id,
    Name: name,
    DisplayName: name,
    DriverClass: driverClass,
    Category: 'First Party',
    AuthMode: 'OAuth Delegated',
    IsActive: true,
    CapabilitiesJSON: JSON.stringify(caps),
  } as unknown as MJInboxChannelTypeEntity;
}

function makeAccount(
  id: string,
  channelTypeId: string,
  mailbox: string,
  ownerUserId: string,
  ucaId: string | null,
  syncPolicy: Record<string, unknown> | null = null,
): MJInboxAccountEntity {
  return {
    ID: id,
    ChannelTypeID: channelTypeId,
    OwnerUserID: ownerUserId,
    UserConnectedAccountID: ucaId,
    AccountScope: 'Personal',
    DisplayLabel: mailbox,
    AddressOrHandle: mailbox,
    IsActive: true,
    SyncPolicyJSON: syncPolicy ? JSON.stringify(syncPolicy) : null,
  } as unknown as MJInboxAccountEntity;
}

type FakeRow = Record<string, unknown>;

const UUID_FIELDS = new Set<string>(['ID', 'AccountID', 'ThreadID', 'OwnerUserID', 'UserID', 'ChannelTypeID']);

function extractEq(filter: string, field: string): string | null {
  const re = new RegExp(`\\b${field}\\s*=\\s*'([^']*)'`, 'i');
  const m = re.exec(filter);
  return m ? m[1]! : null;
}

function extraFilterToString(raw: RunViewParams['ExtraFilter']): string {
  if (typeof raw === 'string') return raw;
  if (raw && typeof raw === 'object' && 'default' in raw && typeof raw.default === 'string') {
    return raw.default;
  }
  return '';
}

function createInMemoryProvider(
  initialTables: Record<string, FakeRow[]>,
  options?: { DeniedThreadUpdateFields?: ReadonlyArray<string> },
): {
  Provider: IMetadataProvider;
  Tables: Record<string, FakeRow[]>;
} {
  const tables: Record<string, FakeRow[]> = {};
  for (const [k, rows] of Object.entries(initialTables)) {
    tables[k] = rows.map((r) => ({ ...r }));
  }

  const deniedThreadFields = new Set((options?.DeniedThreadUpdateFields ?? []).map((f) => f.toLowerCase()));
  const entityNames = [
    'MJ: Inbox Accounts',
    'MJ: Inbox Channel Types',
    'MJ: Inbox Threads',
    'MJ: Inbox Messages',
    'MJ: Inbox Account Grants',
    'MJ: Inbox Governance Policies',
    'MJ: User Settings',
    'MJ: Users',
    'MJ: User Roles',
  ];
  const entities = entityNames.map((name) => {
    const info = new EntityInfo({
      ID: `ent-${name}`,
      Name: name,
      AllowCreateAPI: true,
      AllowUpdateAPI: true,
      AllowDeleteAPI: true,
      EntityPermissions: [
        {
          EntityID: `ent-${name}`,
          RoleID: ROLE_UI_ID,
          Role: 'UI',
          CanRead: true,
          CanCreate: true,
          CanUpdate: true,
          CanDelete: true,
        },
      ],
    });
    if (name === 'MJ: Inbox Threads' && deniedThreadFields.size > 0) {
      Object.defineProperty(info, 'FieldLevelSecurityApplies', { get: () => true, configurable: true });
      info.GetDeniedUpdateFields = () => new Set<string>(deniedThreadFields);
    }
    return info;
  });

  let seq = 1;
  const wrapEntity = (entityName: string, row: FakeRow): Record<string, unknown> => {
    const state: FakeRow = { ...row };
    const proxy: Record<string, unknown> = new Proxy(state, {
      get(target, prop) {
        if (prop === 'PrimaryKey') {
          return { KeyValuePairs: [{ FieldName: 'ID', Value: target['ID'] }] };
        }
        if (prop === 'LatestResult') {
          return { Success: true, CompleteMessage: '' };
        }
        if (prop === 'CheckPermissions') {
          return () => true;
        }
        if (prop === 'NewRecord') {
          return () => {
            target['ID'] = target['ID'] ?? `rec-${seq++}`;
          };
        }
        if (prop === 'Load' || prop === 'InnerLoad') {
          return async (idOrKey: unknown) => {
            const id =
              typeof idOrKey === 'string'
                ? idOrKey
                : (idOrKey as { KeyValuePairs?: Array<{ Value?: string }> })?.KeyValuePairs?.[0]?.Value;
            const found = (tables[entityName] ?? []).find((r) => UUIDsEqual(String(r['ID'] ?? ''), String(id ?? '')));
            if (!found) return false;
            Object.assign(target, found);
            return true;
          };
        }
        if (prop === 'Save') {
          return async () => {
            const list = (tables[entityName] ??= []);
            if (!target['ID']) {
              target['ID'] = `rec-${seq++}`;
            }
            if (entityName === 'MJ: Inbox Threads' && !target['DeletionState']) {
              target['DeletionState'] = 'Active';
            }
            const idx = list.findIndex((r) => UUIDsEqual(String(r['ID'] ?? ''), String(target['ID'] ?? '')));
            if (idx >= 0) {
              list[idx] = { ...target };
            } else {
              list.push({ ...target });
            }
            return true;
          };
        }
        if (prop === 'Delete') {
          return async () => {
            const list = tables[entityName] ?? [];
            const idx = list.findIndex((r) => UUIDsEqual(String(r['ID'] ?? ''), String(target['ID'] ?? '')));
            if (idx >= 0) list.splice(idx, 1);
            return true;
          };
        }
        return target[String(prop)];
      },
      set(target, prop, value) {
        target[String(prop)] = value;
        return true;
      },
    });
    return proxy;
  };

  const matchFieldEq = (field: string, rowVal: unknown, expected: string): boolean => {
    const rawStr = String(rowVal ?? '');
    return UUID_FIELDS.has(field) ? UUIDsEqual(rawStr, expected) : rawStr.toLowerCase() === expected.toLowerCase();
  };

  const filterRows = (entityName: string, filter: string): FakeRow[] => {
    let rows = [...(tables[entityName] ?? [])];
    if (!filter) return rows;
    for (const f of [
      'ID',
      'AccountID',
      'ThreadID',
      'OwnerUserID',
      'UserID',
      'Setting',
      'Status',
      'DeletionState',
      'ProviderThreadID',
      'ProviderMessageID',
      'ChannelTypeID',
    ]) {
      const val = extractEq(filter, f);
      if (val !== null) {
        rows = rows.filter((r) => matchFieldEq(f, r[f], val));
      }
      const inMatch = new RegExp(`\\b${f}\\s+IN\\s*\\(([^)]+)\\)`, 'i').exec(filter);
      if (inMatch) {
        const vals = [...inMatch[1]!.matchAll(/'([^']*)'/g)].map((m) => m[1]!);
        rows = rows.filter((r) => vals.some((v) => matchFieldEq(f, r[f], v)));
      }
    }
    if (/SnoozedUntil\s+IS\s+NOT\s+NULL\s+AND\s+SnoozedUntil\s*<=\s*'([^']+)'/i.test(filter)) {
      const m = /SnoozedUntil\s*<=\s*'([^']+)'/i.exec(filter);
      const cutoff = m ? new Date(m[1]!).getTime() : Date.now();
      rows = rows.filter((r) => r['SnoozedUntil'] != null && new Date(String(r['SnoozedUntil'])).getTime() <= cutoff);
    }
    if (/MetadataJSON\s+LIKE/i.test(filter)) {
      const needles = [...filter.matchAll(/MetadataJSON\s+LIKE\s+'%([^%']+)%'/gi)].map((m) => m[1]!);
      if (needles.length > 0) {
        rows = rows.filter((r) => {
          const raw = String(r['MetadataJSON'] ?? '');
          return needles.some((needle) => raw.includes(needle));
        });
      }
    }
    if (/OutboxState\s+IN/i.test(filter)) {
      const inMatch = /OutboxState\s+IN\s*\(([^)]+)\)/i.exec(filter);
      if (inMatch) {
        const vals = [...inMatch[1]!.matchAll(/'([^']*)'/g)].map((m) => m[1]!);
        rows = rows.filter((r) => vals.includes(String(r['OutboxState'] ?? '')));
      }
    }
    return rows;
  };

  const runViewImpl = async (params: RunViewParams) => {
    const matched = filterRows(params.EntityName ?? '', extraFilterToString(params.ExtraFilter));
    const results =
      params.ResultType === 'entity_object'
        ? matched.map((r) => wrapEntity(params.EntityName ?? '', r))
        : matched.map((r) => ({ ...r }));
    return { Success: true, Results: results, TotalRowCount: results.length };
  };

  const provider = {
    Entities: entities,
    EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.toLowerCase()),
    CurrentUser: makeUser(USER_CLAIRE_ID, 'claire.dubois@icf-cheese.org', 'Claire Dubois'),
    RunView: runViewImpl,
    RunViews: async (list: RunViewParams[]) => Promise.all(list.map((p) => runViewImpl(p))),
    GetEntityObject: async (entityName: string) => wrapEntity(entityName, { ID: `rec-${seq++}` }),
  } as unknown as IMetadataProvider;

  AllowInMemoryAccountSyncLeaseForTestProvider(provider);
  return { Provider: provider, Tables: tables };
}

afterEach(() => {
  ClearSnoozeMirrorFolderCache();
  vi.restoreAllMocks();
});

describe('PR 1 — Inbox Mirror Snooze to Mailbox Folder (MJ Snoozed)', () => {
  it('declares SupportsSnoozeFolderMirror accurately across drivers and metadata JSON (M5: SharedMailbox false)', () => {
    expect(new OutlookGraphInboxProvider().Capabilities.SupportsSnoozeFolderMirror).toBe(true);
    expect(new GmailOAuthInboxProvider().Capabilities.SupportsSnoozeFolderMirror).toBe(true);
    expect(new SharedMailboxInboxProvider().Capabilities.SupportsSnoozeFolderMirror).toBe(false);
    expect(new LocalJsonMultiSourceInboxProvider().Capabilities.SupportsSnoozeFolderMirror).toBe(true);
    expect(BuildLocalJsonSourceCapabilities('Email').SupportsSnoozeFolderMirror).toBe(true);
    expect(BuildLocalJsonSourceCapabilities('Slack').SupportsSnoozeFolderMirror).toBe(false);
    expect(BuildLocalJsonSourceCapabilities('Teams').SupportsSnoozeFolderMirror).toBe(false);
    expect(BuildLocalJsonSourceCapabilities('Calendar').SupportsSnoozeFolderMirror).toBe(false);
    expect(new TeamsDelegatedChatInboxProvider().Capabilities.SupportsSnoozeFolderMirror).toBe(false);
    expect(new MJCollaborationInboxProvider().Capabilities.SupportsSnoozeFolderMirror).toBe(false);
    expect(new SlackInboxProvider().Capabilities.SupportsSnoozeFolderMirror).toBe(false);

    const metadataPath = path.resolve(
      process.cwd(),
      '../../../metadata/inbox-channel-types/.inbox-channel-types.json',
    );
    const records = JSON.parse(fs.readFileSync(metadataPath, 'utf-8')) as Array<{
      fields: { Name: string; CapabilitiesJSON: Record<string, unknown> };
    }>;
    const byName = new Map(records.map((r) => [r.fields.Name, r.fields.CapabilitiesJSON]));
    expect(byName.get('OutlookGraph')?.['SupportsSnoozeFolderMirror']).toBe(true);
    expect(byName.get('GmailOAuth')?.['SupportsSnoozeFolderMirror']).toBe(true);
    expect(byName.get('SharedMailbox')?.['SupportsSnoozeFolderMirror']).toBe(false);
    expect(byName.get('LocalJsonMultiSource')?.['SupportsSnoozeFolderMirror']).toBe(true);
    expect(byName.get('TeamsDelegatedChat')?.['SupportsSnoozeFolderMirror']).toBe(false);
    expect(byName.get('MJCollaboration')?.['SupportsSnoozeFolderMirror']).toBe(false);
  });

  it('defaults Inbox.MirrorSnoozeToFolder to false (opt-in) and honors unified + standalone settings cleanly', () => {
    expect(INBOX_MIRROR_SNOOZE_SETTING_KEY).toBe('Inbox.MirrorSnoozeToFolder');
    expect(DEFAULT_INBOX_USER_SETTINGS.Sync.MirrorSnoozeToFolder).toBe(false);
    expect(ParseInboxUserSettings(null).Sync.MirrorSnoozeToFolder).toBe(false);
    expect(ParseInboxUserSettings(null, null, null, 'true').Sync.MirrorSnoozeToFolder).toBe(true);
    expect(ParseInboxUserSettings(null, null, null, 'false').Sync.MirrorSnoozeToFolder).toBe(false);
    expect(
      ParseInboxUserSettings(JSON.stringify({ Sync: { MirrorSnoozeToFolder: false } }), null, null, 'true').Sync
        .MirrorSnoozeToFolder,
    ).toBe(false);
    expect(
      ParseInboxUserSettings(JSON.stringify({ Sync: { MirrorSnoozeToFolder: true } }), null, null, 'false').Sync
        .MirrorSnoozeToFolder,
    ).toBe(true);

    const sampleMirror: InboxSnoozeMirrorMetadata = {
      Provider: 'OutlookGraph',
      FolderName: INBOX_SNOOZE_MIRROR_FOLDER_NAME,
      MirroredFolderID: 'folder-snoozed-1',
      OriginalFolderID: 'folder-vip-1',
      MirroredMessageID: 'graph-msg-1',
      OriginalMessageID: 'graph-msg-1',
      MirroredAt: '2026-12-29T10:00:00.000Z',
      State: 'mirrored',
      Generation: 'gen-1',
    };
    const withMeta = UpdateMetadataJsonWithSnoozeMirror(JSON.stringify({ executedAutomationKeys: ['k1'] }), sampleMirror);
    expect(ParseMessageSnoozeMirror(withMeta)).toEqual(sampleMirror);
    const cleared = UpdateMetadataJsonWithSnoozeMirror(withMeta, null);
    expect(ParseMessageSnoozeMirror(cleared)).toBeNull();
    expect(JSON.parse(cleared ?? '{}')).toEqual({ executedAutomationKeys: ['k1'] });
  });

  it('Graph (H6, M3, M4): resolves real protected folder IDs, verifies live parent, handles external moves, 404 probes, 409 race, and TTL cache expiry', async () => {
    const cacheKey = BuildSnoozeMirrorCacheKey('OutlookGraph', ACCT_OUTLOOK_ID, 'claire@icf-cheese.org', 'tenant-a');
    let listCalls = 0;
    let createCalls = 0;
    let currentSnoozeFolderName = INBOX_SNOOZE_MIRROR_FOLDER_NAME;
    let currentSnoozeFolderId = 'AAMkSnoozeFolder1';
    const messageParents = new Map<string, string>([
      ['g-msg-vip', 'AAMkVipFolderOpaque'],
      ['g-msg-in-sent', 'AAMkSentItemsOpaque'],
      ['g-msg-lookup-fail', 'AAMkFail'],
    ]);
    const deletedFolders = new Set<string>();
    const moveCalls: Array<{ msgId: string; dest: string }> = [];

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method ?? 'GET').toUpperCase();

      // Well-known protected folders resolution
      const wellKnownMatch = /\/mailFolders\/(sentitems|deleteditems|junkemail|drafts|outbox)\?\$select=id$/i.exec(url);
      if (wellKnownMatch && method === 'GET') {
        const map: Record<string, string> = {
          sentitems: 'AAMkSentItemsOpaque',
          deleteditems: 'AAMkDeletedItemsOpaque',
          junkemail: 'AAMkJunkOpaque',
          drafts: 'AAMkDraftsOpaque',
          outbox: 'AAMkOutboxOpaque',
        };
        return makeMockJsonResponse(200, { id: map[wellKnownMatch[1]!.toLowerCase()] });
      }

      if (url.startsWith(`${GRAPH_FOLDERS_URL}?`) && method === 'GET') {
        listCalls++;
        if (listCalls === 1) {
          return makeMockJsonResponse(200, { value: [{ id: 'AAMkInboxOpaque', displayName: 'Inbox' }] });
        }
        return makeMockJsonResponse(200, {
          value: [
            { id: 'AAMkInboxOpaque', displayName: 'Inbox' },
            { id: currentSnoozeFolderId, displayName: currentSnoozeFolderName },
          ],
        });
      }
      if (url === GRAPH_FOLDERS_URL && method === 'POST') {
        createCalls++;
        if (createCalls === 1) {
          return makeMockJsonResponse(409, { error: { code: 'ErrorFolderExists' } });
        }
        currentSnoozeFolderId = 'AAMkSnoozeFolderRenamedRecovery';
        currentSnoozeFolderName = INBOX_SNOOZE_MIRROR_FOLDER_NAME;
        return makeMockJsonResponse(201, { id: currentSnoozeFolderId, displayName: currentSnoozeFolderName });
      }

      const msgGetMatch = /\/messages\/([^/?]+)\?\$select=id,parentFolderId$/.exec(url);
      if (msgGetMatch && method === 'GET') {
        const msgId = decodeURIComponent(msgGetMatch[1]!);
        if (msgId === 'g-msg-lookup-fail') {
          return makeMockJsonResponse(503, { error: { message: 'Temporary Graph outage' } });
        }
        const parent = messageParents.get(msgId);
        if (!parent) {
          return makeMockJsonResponse(404, { error: { code: 'ErrorItemNotFound' } });
        }
        return makeMockJsonResponse(200, { id: msgId, parentFolderId: parent });
      }

      const moveMatch = /\/messages\/([^/]+)\/move$/.exec(url);
      if (moveMatch && method === 'POST') {
        const msgId = decodeURIComponent(moveMatch[1]!);
        const body = JSON.parse(String(init?.body ?? '{}')) as { destinationId: string };
        moveCalls.push({ msgId, dest: body.destinationId });
        if (!messageParents.has(msgId) || deletedFolders.has(body.destinationId)) {
          return makeMockJsonResponse(404, { error: { code: 'ErrorItemNotFound' } });
        }
        messageParents.set(msgId, body.destinationId);
        return makeMockJsonResponse(200, { id: msgId });
      }

      throw new Error(`Unexpected Graph fetch: ${method} ${url}`);
    });

    // 409 creation race recovers winner ID and caches it
    const ensuredId = await EnsureGraphSnoozeFolderId({
      CacheKey: cacheKey,
      MessagesBaseUrl: GRAPH_MESSAGES_URL,
      AccessToken: 'tok-graph',
      NowMs: 1_000_000,
    });
    expect(ensuredId).toBe('AAMkSnoozeFolder1');

    // Mirror: VIP message moves; Sent Items opaque folder is skipped (H6); lookup 503 fails without substituting inbox (H6)
    const mirrorRes = await MirrorGraphMessagesToSnoozeFolder({
      ProviderName: 'OutlookGraph',
      CacheKey: cacheKey,
      MessagesBaseUrl: GRAPH_MESSAGES_URL,
      AccessToken: 'tok-graph',
      NowIso: new Date(1_000_000).toISOString(),
      Targets: [
        { MessageID: 'm-vip', ProviderMessageID: 'g-msg-vip', Direction: 'Inbound', SourceFolderID: 'stale-folder' },
        { MessageID: 'm-sent', ProviderMessageID: 'g-msg-in-sent', Direction: 'Inbound' },
        { MessageID: 'm-fail', ProviderMessageID: 'g-msg-lookup-fail', Direction: 'Inbound' },
      ],
    });
    expect(mirrorRes.UpdatedCount).toBe(1);
    expect(mirrorRes.Outcomes.find((o) => o.MessageID === 'm-vip')?.Mirror?.OriginalFolderID).toBe('AAMkVipFolderOpaque');
    expect(mirrorRes.Outcomes.find((o) => o.MessageID === 'm-sent')?.Action).toBe('skipped');
    expect(mirrorRes.Outcomes.find((o) => o.MessageID === 'm-fail')?.Action).toBe('failed');
    expect(moveCalls).toEqual([{ msgId: 'g-msg-vip', dest: 'AAMkSnoozeFolder1' }]);

    // External move respect (H6): if user moved message out of MJ Snoozed into Archive, restore clears WITHOUT moving back
    const vipMirror = mirrorRes.Outcomes.find((o) => o.MessageID === 'm-vip')!.Mirror!;
    messageParents.set('g-msg-vip', 'AAMkUserCustomArchive');
    const externalRestore = await RestoreGraphMirroredSnoozedMessages({
      MessagesBaseUrl: GRAPH_MESSAGES_URL,
      AccessToken: 'tok-graph',
      Targets: [{ MessageID: 'm-vip', ProviderMessageID: 'g-msg-vip', ExistingMirror: vipMirror }],
    });
    expect(externalRestore.Outcomes[0]?.Action).toBe('cleared');
    expect(moveCalls).toHaveLength(1); // zero move calls!

    // R2-H6: Archive cleanup on a message externally moved to Deleted Items clears WITHOUT moving to Archive!
    messageParents.set('g-msg-vip', 'AAMkDeletedItemsOpaque');
    const externalArchiveCleanup = await RestoreGraphMirroredSnoozedMessages({
      MessagesBaseUrl: GRAPH_MESSAGES_URL,
      AccessToken: 'tok-graph',
      ArchiveInsteadOfInbox: true,
      Targets: [{ MessageID: 'm-vip', ProviderMessageID: 'g-msg-vip', ExistingMirror: vipMirror }],
    });
    expect(externalArchiveCleanup.Outcomes[0]?.Action).toBe('cleared');
    expect(moveCalls).toHaveLength(1); // still zero move calls!

    // M3: When still in MJ Snoozed and OriginalFolderID was deleted -> probes message exists -> falls back to inbox
    messageParents.set('g-msg-vip', 'AAMkSnoozeFolder1');
    deletedFolders.add('AAMkVipFolderOpaque');
    const fallbackRestore = await RestoreGraphMirroredSnoozedMessages({
      MessagesBaseUrl: GRAPH_MESSAGES_URL,
      AccessToken: 'tok-graph',
      Targets: [{ MessageID: 'm-vip', ProviderMessageID: 'g-msg-vip', ExistingMirror: vipMirror }],
    });
    expect(fallbackRestore.Outcomes[0]?.Action).toBe('restored');
    expect(moveCalls.slice(-2)).toEqual([
      { msgId: 'g-msg-vip', dest: 'AAMkVipFolderOpaque' },
      { msgId: 'g-msg-vip', dest: 'inbox' },
    ]);

    // M4: After TTL expiry, renamed MJ Snoozed folder is detected and recreated cleanly
    currentSnoozeFolderName = 'Renamed Archive Folder';
    const refreshedId = await EnsureGraphSnoozeFolderId({
      CacheKey: cacheKey,
      MessagesBaseUrl: GRAPH_MESSAGES_URL,
      AccessToken: 'tok-graph',
      NowMs: 1_000_000 + SNOOZE_FOLDER_CACHE_TTL_MS + 1_000,
    });
    expect(refreshedId).toBe('AAMkSnoozeFolderRenamedRecovery');
    expect(fetchSpy).toHaveBeenCalled();
  });

  it('Gmail (M1, M2, M3, H1): restricts mirroring to INBOX, hides/preserves MJ Snoozed in tags, probes 404 accurately, and protects outbound SENT on unsnooze', async () => {
    const cacheKey = BuildSnoozeMirrorCacheKey('GmailOAuth', ACCT_GMAIL_ID, 'claire@icf-cheese.org', 'tenant-g');
    let labelsList = [{ ID: 'INBOX', Name: 'INBOX' }];
    let createCalls = 0;

    const listLabels = vi.fn(async () => labelsList);
    const createLabel = vi.fn(async (name: string) => {
      createCalls++;
      if (createCalls === 1) {
        labelsList = [...labelsList, { ID: 'Label_Snoozed_1', Name: name }];
        const err = Object.assign(new Error('Label already exists'), { StatusCode: 409 });
        throw err;
      }
      const created = { ID: 'Label_Snoozed_2', Name: name };
      labelsList = [...labelsList, created];
      return created;
    });

    const ensured = await EnsureGmailSnoozeLabelId({ CacheKey: cacheKey, ListLabels: listLabels, CreateLabel: createLabel });
    expect(ensured).toBe('Label_Snoozed_1');

    // M1: Message without INBOX label (already archived / label-only) MUST be skipped!
    const msgLabels = new Map<string, string[]>([
      ['gm-inbox', ['INBOX', 'Label_VIP']],
      ['gm-archived', ['Label_VIP']],
      ['gm-sent', ['SENT']],
    ]);
    const modifyCalls: Array<{ id: string; body: { addLabelIds?: string[]; removeLabelIds?: string[] } }> = [];
    const getLabels = vi.fn(async (id: string) => {
      const l = msgLabels.get(id);
      return l ? { Exists: true, LabelIds: [...l] } : { Exists: false, LabelIds: [] };
    });
    const modifyMessage = vi.fn(async (id: string, body: { addLabelIds?: string[]; removeLabelIds?: string[] }) => {
      modifyCalls.push({ id, body });
      const cur = new Set(msgLabels.get(id) ?? []);
      for (const add of body.addLabelIds ?? []) cur.add(add);
      for (const rem of body.removeLabelIds ?? []) cur.delete(rem);
      msgLabels.set(id, [...cur]);
    });

    const mirrorRes = await MirrorGmailMessagesToSnoozeLabel({
      CacheKey: cacheKey,
      Targets: [
        { MessageID: 'm-in', ProviderMessageID: 'gm-inbox', Direction: 'Inbound' },
        { MessageID: 'm-arch', ProviderMessageID: 'gm-archived', Direction: 'Inbound' },
        { MessageID: 'm-sent', ProviderMessageID: 'gm-sent', Direction: 'Outbound' },
      ],
      ListLabels: listLabels,
      CreateLabel: createLabel,
      GetMessageLabels: getLabels,
      ModifyMessage: modifyMessage,
    });
    expect(mirrorRes.UpdatedCount).toBe(1);
    expect(mirrorRes.Outcomes.find((o) => o.MessageID === 'm-in')?.Mirror?.RemovedInboxLabel).toBe(true);
    expect(mirrorRes.Outcomes.find((o) => o.MessageID === 'm-arch')?.Action).toBe('skipped');
    expect(mirrorRes.Outcomes.find((o) => o.MessageID === 'm-sent')?.Action).toBe('skipped');

    // R2-M3 (negative): Ambiguous 404 when probe shows Label_Snoozed_1 STILL attached MUST fail (retain pending_restore)!
    const inMirror = mirrorRes.Outcomes.find((o) => o.MessageID === 'm-in')!.Mirror!;
    const stillAttachedModify = vi.fn(async () => {
      throw Object.assign(new Error('Transient 404'), { StatusCode: 404 });
    });
    const failedRestoreRes = await RestoreGmailMirroredSnoozedMessages({
      Targets: [{ MessageID: 'm-in', ProviderMessageID: 'gm-inbox', ExistingMirror: inMirror }],
      GetMessageLabels: getLabels,
      ModifyMessage: stillAttachedModify,
    });
    expect(failedRestoreRes.Outcomes[0]?.Action).toBe('failed');
    expect(stillAttachedModify).toHaveBeenCalledTimes(1);

    // R2-M3 (positive): Ambiguous 404 when label was genuinely deleted (probe shows Label_Snoozed_1 gone) -> retries adding INBOX alone -> restored!
    let gmInboxProbeCount = 0;
    const deletedLabelProbe = vi.fn(async (id: string) => {
      gmInboxProbeCount++;
      if (id === 'gm-inbox' && gmInboxProbeCount >= 2) {
        return { Exists: true, LabelIds: ['Label_VIP'] }; // Label_Snoozed_1 was deleted in Gmail
      }
      return getLabels(id);
    });
    const staleRestoreModify = vi.fn(async (_id: string, body: { addLabelIds?: string[]; removeLabelIds?: string[] }) => {
      if (body.removeLabelIds?.includes('Label_Snoozed_1')) {
        throw Object.assign(new Error('Label not found'), { StatusCode: 404 });
      }
    });
    const restoreRes = await RestoreGmailMirroredSnoozedMessages({
      Targets: [{ MessageID: 'm-in', ProviderMessageID: 'gm-inbox', ExistingMirror: inMirror }],
      GetMessageLabels: deletedLabelProbe,
      ModifyMessage: staleRestoreModify,
    });
    expect(restoreRes.Outcomes[0]?.Action).toBe('restored');
    expect(staleRestoreModify).toHaveBeenCalledTimes(2);
    expect(staleRestoreModify).toHaveBeenLastCalledWith('gm-inbox', { addLabelIds: ['INBOX'] });

    // R2-H7: Fresh snooze on an archived message that already carries MJ Snoozed (or TRASH) MUST skip!
    msgLabels.set('gm-prelabelled-arch', ['Label_VIP', 'Label_Snoozed_1']);
    msgLabels.set('gm-trashed', ['TRASH', 'Label_Snoozed_1']);
    const h7Mirror = await MirrorGmailMessagesToSnoozeLabel({
      CacheKey: cacheKey,
      Targets: [
        {
          MessageID: 'm-pre-arch',
          ProviderMessageID: 'gm-prelabelled-arch',
          Direction: 'Inbound',
          IsRecoveryRetry: false,
          ExistingMirror: { ...inMirror, MirroredFolderID: '', State: 'pending_mirror' },
        },
        {
          MessageID: 'm-trashed',
          ProviderMessageID: 'gm-trashed',
          Direction: 'Inbound',
          IsRecoveryRetry: true,
          ExistingMirror: { ...inMirror, MirroredFolderID: '', State: 'pending_mirror' },
        },
      ],
      ListLabels: listLabels,
      CreateLabel: createLabel,
      GetMessageLabels: getLabels,
      ModifyMessage: modifyMessage,
    });
    expect(h7Mirror.Outcomes.map((o) => o.Action)).toEqual(['skipped', 'skipped']);

    // R2-H7 + R2-H1: Restoring a TRASH message clears without adding INBOX; crashed pending_restore with empty MirroredFolderID rediscovers label and restores!
    msgLabels.set('gm-crashed', ['Label_Snoozed_1']);
    const crashedRestoreCalls: Array<{ id: string; body: Record<string, unknown> }> = [];
    const h1Restore = await RestoreGmailMirroredSnoozedMessages({
      Targets: [
        { MessageID: 'm-trashed', ProviderMessageID: 'gm-trashed', ExistingMirror: { ...inMirror, MirroredMessageID: 'gm-trashed' } },
        {
          MessageID: 'm-crashed',
          ProviderMessageID: 'gm-crashed',
          ExistingMirror: {
            Provider: 'GmailOAuth',
            FolderName: INBOX_SNOOZE_MIRROR_FOLDER_NAME,
            MirroredFolderID: '',
            OriginalFolderID: '',
            MirroredMessageID: 'gm-crashed',
            OriginalMessageID: 'gm-crashed',
            MirroredAt: '2026-12-29T10:00:00.000Z',
            State: 'pending_restore',
          },
        },
      ],
      FindSnoozeLabelId: async () => 'Label_Snoozed_1',
      GetMessageLabels: getLabels,
      ModifyMessage: async (id, body) => {
        crashedRestoreCalls.push({ id, body });
      },
    });
    expect(h1Restore.Outcomes.find((o) => o.MessageID === 'm-trashed')?.Action).toBe('cleared');
    expect(h1Restore.Outcomes.find((o) => o.MessageID === 'm-crashed')?.Action).toBe('restored');
    expect(crashedRestoreCalls).toEqual([{ id: 'gm-crashed', body: { addLabelIds: ['INBOX'], removeLabelIds: ['Label_Snoozed_1'] } }]);

    // M2 + H1: GmailOAuthInboxProvider.GetSourceTags hides MJ Snoozed, SetSourceTags('replace') preserves it,
    // and ApplyAction('Reopen', IsUnsnoozeOnly: true) NEVER modifies outbound SENT messages!
    vi.spyOn(
      DefaultUserDelegatedOAuthTokenResolver.prototype,
      'ResolveTokenForCommunicationProvider',
    ).mockResolvedValue({
      ConnectedAccountID: UCA_GMAIL_ID,
      AccessToken: 'tok-gmail-test',
      ExternalEmail: 'claire.dubois@icf-cheese.org',
    } as never);

    const gmailModifyRequests: Array<{ msgId: string; body: Record<string, unknown> }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url === `${GMAIL_API_BASE_URL}/labels` && method === 'GET') {
        return makeMockJsonResponse(200, {
          labels: [
            { id: 'INBOX', name: 'INBOX', type: 'system' },
            { id: 'SENT', name: 'SENT', type: 'system' },
            { id: 'Label_VIP', name: 'VIP Sponsor', type: 'user' },
            { id: 'Label_Snoozed_1', name: INBOX_SNOOZE_MIRROR_FOLDER_NAME, type: 'user' },
          ],
        });
      }
      if (url === `${GMAIL_API_BASE_URL}/messages/gm-1?format=minimal` && method === 'GET') {
        return makeMockJsonResponse(200, { id: 'gm-1', labelIds: ['Label_VIP', 'Label_Snoozed_1'] });
      }
      const modMatch = /\/messages\/([^/]+)\/modify$/.exec(url);
      if (modMatch && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        gmailModifyRequests.push({ msgId: decodeURIComponent(modMatch[1]!), body });
        return makeMockJsonResponse(200, { id: decodeURIComponent(modMatch[1]!) });
      }
      throw new Error(`Unexpected Gmail fetch: ${method} ${url}`);
    });

    const gmailDriver = new GmailOAuthInboxProvider();
    const { Provider } = createInMemoryProvider({});
    const claire = makeUser(USER_CLAIRE_ID, 'claire.dubois@icf-cheese.org', 'Claire Dubois');
    const gmailCtx: InboxChannelProviderContext = {
      Provider,
      Principal: { ContextUser: claire, UserID: claire.ID, IsSystem: false },
      ChannelType: makeChannelType(CH_GMAIL_ID, 'GmailOAuth', 'GmailOAuth', { SupportsSnoozeFolderMirror: true }),
      Account: makeAccount(ACCT_GMAIL_ID, CH_GMAIL_ID, 'claire.dubois@icf-cheese.org', claire.ID, UCA_GMAIL_ID),
      MaxSyncLookbackDays: 30,
      HmacSecret: 'test-hmac-secret',
    };

    const tagsRes = await gmailDriver.GetSourceTags(gmailCtx, { ProviderMessageID: 'gm-1' });
    expect(tagsRes.Success).toBe(true);
    expect(tagsRes.Tags.map((t) => t.Name)).toEqual(['VIP Sponsor']);

    // Replace tags with ['VIP Sponsor'] -> MUST NOT include Label_Snoozed_1 in removeLabelIds (M2)!
    const setRes = await gmailDriver.SetSourceTags(gmailCtx, {
      ProviderMessageIDs: ['gm-1'],
      Tags: ['VIP Sponsor'],
      Mode: 'replace',
    });
    expect(setRes.Success).toBe(true);
    expect(gmailModifyRequests).toHaveLength(0);

    // H1: IsUnsnoozeOnly with mixed mirrored inbound + outbound SENT touches ONLY gm-1, NEVER gm-sent!
    const gm1Mirror: InboxSnoozeMirrorMetadata = {
      ...inMirror,
      MirroredMessageID: 'gm-1',
      OriginalMessageID: 'gm-1',
    };
    const unsnoozeRes = await gmailDriver.ApplyAction(gmailCtx, {
      Action: 'Reopen',
      IsUnsnoozeOnly: true,
      ProviderMessageIDs: ['gm-1', 'gm-sent'],
      SnoozeMirrorTargets: [
        { MessageID: 'm-1', ProviderMessageID: 'gm-1', Direction: 'Inbound', ExistingMirror: gm1Mirror },
        { MessageID: 'm-2', ProviderMessageID: 'gm-sent', Direction: 'Outbound', ExistingMirror: null },
      ],
    });
    expect(unsnoozeRes.Success).toBe(true);
    expect(gmailModifyRequests.map((r) => r.msgId)).toEqual(['gm-1']);
  });

  it('InboxService E2E (H1–H8, M6–M9): mixed inbound/outbound safety, real fail-soft spy, pending_restore retry, concurrent metadata preservation, FLS H7, principal custody H8, and dispatcher ordering M8', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-snooze-mirror-test-'));
    const prevMockDir = process.env['MJ_MOCK_COMM_DIR'];
    const mailbox = 'claire.dubois@icf-cheese.org';
    const fixtureFile = path.join(tmpDir, LocalJsonCommunicationProvider.SanitizeMailboxFilename(mailbox));

    try {
      fs.writeFileSync(
        fixtureFile,
        JSON.stringify({
          Mailbox: mailbox,
          Folders: ['Inbox', 'Sent', 'Archive', 'VIP Sponsors'],
          Messages: [
            {
              ID: 'loc-msg-1',
              ThreadID: 'loc-th-1',
              Direction: 'Inbound',
              From: 'henri.moreau@fromagerie-saint-clair.fr',
              FromName: 'Henri Moreau',
              To: mailbox,
              Subject: 'ICF Lyon Pavilion Contract',
              Body: 'Ready to finalize the VIP sponsor contract.',
              Folder: 'VIP Sponsors',
              IsRead: false,
              CreatedAt: '2026-12-29T09:00:00.000Z',
              ReceivedAt: '2026-12-29T09:00:00.000Z',
            },
            {
              ID: 'loc-msg-sent',
              ThreadID: 'loc-th-1',
              Direction: 'Outbound',
              From: mailbox,
              FromName: 'Claire Dubois',
              To: 'henri.moreau@fromagerie-saint-clair.fr',
              Subject: 'Re: ICF Lyon Pavilion Contract',
              Body: 'Sending contract review today.',
              Folder: 'Sent',
              IsRead: true,
              CreatedAt: '2026-12-29T09:10:00.000Z',
              SentAt: '2026-12-29T09:10:00.000Z',
            },
          ],
        }),
        'utf-8',
      );
      process.env['MJ_MOCK_COMM_DIR'] = tmpDir;

      const claire = makeUser(USER_CLAIRE_ID, mailbox, 'Claire Dubois');
      const systemUser = makeUser(USER_SYSTEM_ID, 'system@memberjunction.org', 'System', { IsSystem: true });
      const chType = makeChannelType(CH_LOCAL_ID, 'LocalJsonMultiSource', 'LocalJsonMultiSource', {
        SupportsSnoozeFolderMirror: true,
      });
      const account = makeAccount(ACCT_LOCAL_ID, CH_LOCAL_ID, mailbox, USER_CLAIRE_ID, null, {
        PersistWrites: true,
        IncludedFolders: ['Inbox', 'Sent', 'VIP Sponsors'],
      });

      const harness = createInMemoryProvider({
        'MJ: Inbox Channel Types': [chType as unknown as FakeRow],
        'MJ: Inbox Accounts': [account as unknown as FakeRow],
        'MJ: Inbox Threads': [],
        'MJ: Inbox Messages': [],
        'MJ: User Settings': [],
        'MJ: Inbox Governance Policies': [],
        'MJ: Users': [
          { ID: USER_CLAIRE_ID, Name: 'Claire Dubois', Email: mailbox, Type: 'User', IsActive: true },
          { ID: USER_INACTIVE_ID, Name: 'Former User', Email: 'former@icf-cheese.org', Type: 'User', IsActive: false },
          { ID: USER_SYSTEM_ID, Name: 'System', Email: 'system@memberjunction.org', Type: 'Owner', IsActive: true },
        ],
        'MJ: User Roles': [
          { UserID: USER_CLAIRE_ID, RoleID: ROLE_UI_ID, Role: 'UI' },
          { UserID: USER_INACTIVE_ID, RoleID: ROLE_UI_ID, Role: 'UI' },
          { UserID: USER_SYSTEM_ID, RoleID: ROLE_UI_ID, Role: 'Administrator' },
        ],
      });

      const service = new InboxService({ HmacSecret: 'test-hmac-secret' });
      const localDriver = service.ChannelRegistry.ResolveDriver(chType) as LocalJsonMultiSourceInboxProvider;
      localDriver.ResetOverlays();

      // Initial sync
      const sync1 = await service.SyncAccount(harness.Provider, claire, ACCT_LOCAL_ID, true);
      expect(sync1.Success).toBe(true);
      const threadId = String(harness.Tables['MJ: Inbox Threads']![0]!['ID']);
      const getInboundMsgRow = () =>
        harness.Tables['MJ: Inbox Messages']!.find((m) => m['ProviderMessageID'] === 'loc-msg-1')!;
      const readFolder = (providerId: string) =>
        new LocalJsonCommunicationProvider(tmpDir).LoadOrSeedMailbox(mailbox).Messages.find((m) => m.ID === providerId)
          ?.Folder;

      // Enable opt-in & stamp concurrent automation metadata key (H5)
      harness.Tables['MJ: User Settings']!.push({
        ID: 'setting-mirror-1',
        UserID: USER_CLAIRE_ID,
        Setting: INBOX_MIRROR_SNOOZE_SETTING_KEY,
        Value: 'true',
      });
      getInboundMsgRow()['MetadataJSON'] = JSON.stringify({
        sourceFolderId: 'VIP Sponsors',
        executedAutomationKeys: ['auto-vip-1'],
      });

      // Snooze: moves inbound to MJ Snoozed, keeps outbound in Sent, preserves executedAutomationKeys (H5)
      const snoozeRes = await service.UpdateAccessibleThread(harness.Provider, claire, threadId, {
        Status: 'Snoozed',
        SnoozedUntil: new Date(Date.now() + 3_600_000),
      });
      expect(snoozeRes.Success).toBe(true);
      expect(readFolder('loc-msg-1')).toBe(INBOX_SNOOZE_MIRROR_FOLDER_NAME);
      expect(readFolder('loc-msg-sent')).toBe('Sent');
      const parsedAfterSnooze = JSON.parse(String(getInboundMsgRow()['MetadataJSON'])) as Record<string, unknown>;
      expect(parsedAfterSnooze['executedAutomationKeys']).toEqual(['auto-vip-1']);
      expect(ParseMessageSnoozeMirror(String(getInboundMsgRow()['MetadataJSON']))?.State).toBe('mirrored');

      // H7: Caller denied SnoozedUntil update MUST be rejected when implicitly unsnoozing (Snoozed -> Open)
      const restrictedHarness = createInMemoryProvider(
        {
          'MJ: Inbox Channel Types': harness.Tables['MJ: Inbox Channel Types']!,
          'MJ: Inbox Accounts': harness.Tables['MJ: Inbox Accounts']!,
          'MJ: Inbox Threads': harness.Tables['MJ: Inbox Threads']!,
          'MJ: Inbox Messages': harness.Tables['MJ: Inbox Messages']!,
        },
        { DeniedThreadUpdateFields: ['SnoozedUntil'] },
      );
      const flsDenied = await service.UpdateAccessibleThread(restrictedHarness.Provider, claire, threadId, {
        Status: 'Open',
      });
      expect(flsDenied.Success).toBe(false);
      expect(flsDenied.ErrorMessage).toContain('SnoozedUntil');

      // H1: Manual unsnooze restores inbound to VIP Sponsors, leaves outbound in Sent, preserves executedAutomationKeys
      const unsnoozeRes = await service.UpdateAccessibleThread(harness.Provider, claire, threadId, { Status: 'Open' });
      expect(unsnoozeRes.Success).toBe(true);
      expect(readFolder('loc-msg-1')).toBe('VIP Sponsors');
      expect(readFolder('loc-msg-sent')).toBe('Sent');
      expect(ParseMessageSnoozeMirror(String(getInboundMsgRow()['MetadataJSON']))).toBeNull();
      expect(
        (JSON.parse(String(getInboundMsgRow()['MetadataJSON'])) as Record<string, unknown>)['executedAutomationKeys'],
      ).toEqual(['auto-vip-1']);

      // H3 + M9: Re-snooze, then fail provider restore once during WakeExpiredSnoozedThreads (REAL spy verified!) ->
      // durable pending_restore retained -> next ReconcilePendingSnoozeMirrors succeeds cleanly!
      await service.UpdateAccessibleThread(harness.Provider, claire, threadId, {
        Status: 'Snoozed',
        SnoozedUntil: new Date(Date.now() + 3_600_000),
      });
      expect(readFolder('loc-msg-1')).toBe(INBOX_SNOOZE_MIRROR_FOLDER_NAME);

      const applySpy = vi.spyOn(localDriver, 'ApplyAction').mockRejectedValueOnce(new Error('Simulated 503 outage'));
      harness.Tables['MJ: Inbox Threads']![0]!['SnoozedUntil'] = new Date(Date.now() - 60_000);
      const wakeFailedOnce = await service.WakeExpiredSnoozedThreads(harness.Provider, systemUser, new Date(), {
        AccountID: ACCT_LOCAL_ID,
      });
      expect(wakeFailedOnce.WokeCount).toBe(1);
      expect(applySpy).toHaveBeenCalledTimes(1); // M9: prove spy ACTUALLY executed!
      expect(harness.Tables['MJ: Inbox Threads']![0]!['Status']).toBe('Open');
      expect(readFolder('loc-msg-1')).toBe(INBOX_SNOOZE_MIRROR_FOLDER_NAME);
      const pendingMeta = ParseMessageSnoozeMirror(String(getInboundMsgRow()['MetadataJSON']));
      expect(pendingMeta?.State).toBe('pending_restore');
      expect(pendingMeta?.AttemptCount).toBe(1);
      applySpy.mockRestore();

      // Retry reconciliation after backoff elapses -> restores cleanly!
      const futureNow = new Date(Date.now() + 120_000);
      const recRes = await service.ReconcilePendingSnoozeMirrors(harness.Provider, systemUser, {
        AccountID: ACCT_LOCAL_ID,
        Now: futureNow,
      });
      expect(recRes.ProcessedThreads).toBe(1);
      expect(recRes.RestoredOrFinalizedCount).toBe(1);
      expect(readFolder('loc-msg-1')).toBe('VIP Sponsors');
      expect(ParseMessageSnoozeMirror(String(getInboundMsgRow()['MetadataJSON']))).toBeNull();

      // H8: Inactive owner MUST fail closed on background restore (never falls back to discoveryUser!)
      await service.UpdateAccessibleThread(harness.Provider, claire, threadId, {
        Status: 'Snoozed',
        SnoozedUntil: new Date(Date.now() + 3_600_000),
      });
      expect(readFolder('loc-msg-1')).toBe(INBOX_SNOOZE_MIRROR_FOLDER_NAME);
      harness.Tables['MJ: Users']![0]!['IsActive'] = false;
      harness.Tables['MJ: Inbox Threads']![0]!['SnoozedUntil'] = new Date(Date.now() - 60_000);
      const applySpyH8 = vi.spyOn(localDriver, 'ApplyAction');
      await service.WakeExpiredSnoozedThreads(harness.Provider, systemUser, new Date(), { AccountID: ACCT_LOCAL_ID });
      expect(applySpyH8).not.toHaveBeenCalled();
      expect(ParseMessageSnoozeMirror(String(getInboundMsgRow()['MetadataJSON']))?.State).toBe('pending_restore');
      harness.Tables['MJ: Users']![0]!['IsActive'] = true;
      applySpyH8.mockRestore();
      await service.ReconcilePendingSnoozeMirrors(harness.Provider, systemUser, {
        AccountID: ACCT_LOCAL_ID,
        Now: new Date(Date.now() + 120_000),
      });
      expect(readFolder('loc-msg-1')).toBe('VIP Sponsors');

      // M7: Historical unread backfill does NOT wake Snoozed thread, while already-read NEW reply DOES wake & restore!
      await service.UpdateAccessibleThread(harness.Provider, claire, threadId, {
        Status: 'Snoozed',
        SnoozedUntil: new Date(Date.now() + 7_200_000),
      });
      expect(readFolder('loc-msg-1')).toBe(INBOX_SNOOZE_MIRROR_FOLDER_NAME);

      const stateDisk = JSON.parse(fs.readFileSync(fixtureFile, 'utf-8')) as {
        Mailbox: string;
        Folders: string[];
        Messages: Array<Record<string, unknown>>;
      };
      stateDisk.Messages.push({
        ID: 'loc-msg-old-backfill',
        ThreadID: 'loc-th-1',
        Direction: 'Inbound',
        From: 'henri.moreau@fromagerie-saint-clair.fr',
        FromName: 'Henri Moreau',
        To: mailbox,
        Subject: 'ICF Lyon Pavilion Contract',
        Body: 'Older historical message discovered on backfill.',
        Folder: 'Inbox',
        IsRead: false,
        CreatedAt: '2026-12-28T08:00:00.000Z',
        ReceivedAt: '2026-12-28T08:00:00.000Z',
      });
      fs.writeFileSync(fixtureFile, JSON.stringify(stateDisk), 'utf-8');
      localDriver.ResetOverlays();
      await service.SyncAccount(harness.Provider, claire, ACCT_LOCAL_ID, true);
      expect(harness.Tables['MJ: Inbox Threads']![0]!['Status']).toBe('Snoozed');

      // R2-L1: Distinct backfill message sharing an EQUAL timestamp as thread.LastMessageAt must NOT wake!
      stateDisk.Messages.push({
        ID: 'loc-msg-equal-ts-backfill',
        ThreadID: 'loc-th-1',
        Direction: 'Inbound',
        From: 'henri.moreau@fromagerie-saint-clair.fr',
        FromName: 'Henri Moreau',
        To: mailbox,
        Subject: 'ICF Lyon Pavilion Contract',
        Body: 'Equal-timestamp backfill.',
        Folder: 'Inbox',
        IsRead: true,
        CreatedAt: '2026-12-29T09:10:00.000Z',
        ReceivedAt: '2026-12-29T09:10:00.000Z',
      });
      fs.writeFileSync(fixtureFile, JSON.stringify(stateDisk), 'utf-8');
      localDriver.ResetOverlays();
      await service.SyncAccount(harness.Provider, claire, ACCT_LOCAL_ID, true);
      expect(harness.Tables['MJ: Inbox Threads']![0]!['Status']).toBe('Snoozed');

      // Now add a genuinely NEW reply (already read on mobile) -> MUST wake & restore!
      stateDisk.Messages.push({
        ID: 'loc-msg-new-read-reply',
        ThreadID: 'loc-th-1',
        Direction: 'Inbound',
        From: 'henri.moreau@fromagerie-saint-clair.fr',
        FromName: 'Henri Moreau',
        To: mailbox,
        Subject: 'Re: ICF Lyon Pavilion Contract',
        Body: 'Signed contract attached!',
        Folder: 'Inbox',
        IsRead: true,
        CreatedAt: '2026-12-29T13:00:00.000Z',
        ReceivedAt: '2026-12-29T13:00:00.000Z',
      });
      fs.writeFileSync(fixtureFile, JSON.stringify(stateDisk), 'utf-8');
      localDriver.ResetOverlays();
      // Place loc-msg-1 back in MJ Snoozed overlay after ResetOverlays to verify restore move
      await localDriver.ApplyAction(
        {
          Provider: harness.Provider,
          Principal: { ContextUser: claire, UserID: claire.ID, IsSystem: false },
          ChannelType: chType,
          Account: account,
          MaxSyncLookbackDays: 30,
          HmacSecret: 'test-hmac-secret',
        },
        {
          Action: 'Snooze',
          ProviderMessageIDs: ['loc-msg-1'],
          MirrorSnoozeFolder: true,
          SnoozeMirrorTargets: [
            { MessageID: String(getInboundMsgRow()['ID']), ProviderMessageID: 'loc-msg-1', Direction: 'Inbound' },
          ],
        },
      );
      await service.SyncAccount(harness.Provider, claire, ACCT_LOCAL_ID, true);
      expect(harness.Tables['MJ: Inbox Threads']![0]!['Status']).toBe('Open');
      expect(readFolder('loc-msg-1')).toBe('VIP Sponsors');
      expect(ParseMessageSnoozeMirror(String(getInboundMsgRow()['MetadataJSON']))).toBeNull();

      // R2-H4: IsActive === null MUST fail closed on background restore!
      await service.UpdateAccessibleThread(harness.Provider, claire, threadId, {
        Status: 'Snoozed',
        SnoozedUntil: new Date(Date.now() + 3_600_000),
      });
      harness.Tables['MJ: Users']![0]!['IsActive'] = null;
      harness.Tables['MJ: Inbox Threads']![0]!['SnoozedUntil'] = new Date(Date.now() - 60_000);
      const spyNullActive = vi.spyOn(localDriver, 'ApplyAction');
      await service.WakeExpiredSnoozedThreads(harness.Provider, systemUser, new Date(), { AccountID: ACCT_LOCAL_ID });
      expect(spyNullActive).not.toHaveBeenCalled();
      harness.Tables['MJ: Users']![0]!['IsActive'] = true;
      spyNullActive.mockRestore();
      await service.ReconcilePendingSnoozeMirrors(harness.Provider, systemUser, {
        AccountID: ACCT_LOCAL_ID,
        Now: new Date(Date.now() + 120_000),
      });
      expect(readFolder('loc-msg-1')).toBe('VIP Sponsors');

      // R2-M4 / M8: InboxOutboxDispatcher.RunOnce calls WakeExpiredSnoozedThreads(SkipInlineMirrorRestore: true),
      // flushes ACTUAL pending outbound messages BEFORE decoupled background ReconcilePendingSnoozeMirrors!
      harness.Tables['MJ: Inbox Messages']!.push({
        ID: 'outbox-queued-1',
        ThreadID: threadId,
        AccountID: ACCT_LOCAL_ID,
        OwnerUserID: USER_CLAIRE_ID,
        OutboxState: 'Queued Undo',
      });
      const callOrder: string[] = [];
      const wakeSpy = vi.spyOn(service, 'WakeExpiredSnoozedThreads').mockImplementation(async (_p, _u, _n, opts) => {
        callOrder.push(`wake:skipInline=${Boolean(opts?.SkipInlineMirrorRestore)}`);
        return { WokeCount: 0, Errors: [] };
      });
      const flushSpy = vi.spyOn(service, 'FlushDueOutboxMessages').mockImplementation(async () => {
        callOrder.push('flushOutbox');
        return 1;
      });
      const approvalSpy = vi.spyOn(service, 'ProcessApprovedSendRequests').mockImplementation(async () => ({
        SentCount: 0,
        CancelledCount: 0,
        Errors: [],
      }));
      const recSpy = vi.spyOn(service, 'ReconcilePendingSnoozeMirrors').mockImplementation(async () => {
        callOrder.push('reconcile');
        return { ProcessedThreads: 0, RestoredOrFinalizedCount: 0 };
      });
      const dispatcher = InboxOutboxDispatcher.Instance;
      const loadOwnerSpy = vi
        .spyOn(dispatcher as unknown as { loadOwnerUser: (id: string) => Promise<UserInfo | null> }, 'loadOwnerUser')
        .mockResolvedValue(claire);
      await dispatcher.RunOnce(harness.Provider, systemUser, service, new Date());
      await dispatcher.WaitForPendingSnoozeReconcile();
      expect(callOrder).toEqual(['wake:skipInline=true', 'flushOutbox', 'reconcile']);
      loadOwnerSpy.mockRestore();
      wakeSpy.mockRestore();
      flushSpy.mockRestore();
      approvalSpy.mockRestore();
      recSpy.mockRestore();
      harness.Tables['MJ: Inbox Messages'] = harness.Tables['MJ: Inbox Messages']!.filter(
        (m) => m['ID'] !== 'outbox-queued-1',
      );

      // H4: Reopen occurring while snooze move is in flight immediately reconciles after provider I/O!
      const origApply = localDriver.ApplyAction.bind(localDriver);
      let flippedDuringSnooze = false;
      const raceSpy = vi.spyOn(localDriver, 'ApplyAction').mockImplementation(async (ctxArg, inputArg) => {
        const res = await origApply(ctxArg, inputArg);
        if (inputArg.Action === 'Snooze' && !flippedDuringSnooze) {
          flippedDuringSnooze = true;
          // Simulate concurrent user reopen committing Status = 'Open' while snooze I/O was in flight
          harness.Tables['MJ: Inbox Threads']![0]!['Status'] = 'Open';
          harness.Tables['MJ: Inbox Threads']![0]!['SnoozedUntil'] = null;
        }
        return res;
      });
      await service.UpdateAccessibleThread(harness.Provider, claire, threadId, {
        Status: 'Snoozed',
        SnoozedUntil: new Date(Date.now() + 3_600_000),
      });
      raceSpy.mockRestore();
      expect(flippedDuringSnooze).toBe(true);
      expect(readFolder('loc-msg-1')).toBe('VIP Sponsors');
      expect(ParseMessageSnoozeMirror(String(getInboundMsgRow()['MetadataJSON']))).toBeNull();
    } finally {
      if (prevMockDir === undefined) {
        delete process.env['MJ_MOCK_COMM_DIR'];
      } else {
        process.env['MJ_MOCK_COMM_DIR'] = prevMockDir;
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
