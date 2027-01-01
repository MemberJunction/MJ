/**
 * @fileoverview Unit and Light/Dark rendering tests for Mobile App Real Unified Inbox Switch:
 * - Capability detection (`MJ: Inbox Threads` vs `MJ: User Notifications`)
 * - Principal-scoped `MJ: Inbox Threads` loading (`Status='Open' AND DeletionState='Active'`,
 *   `OrderBy: 'LastMessageAt DESC'`), channel badges (`Outlook`/`Teams`/`Slack`/`Email`),
 *   priority & external pills, and message/account enrichment
 * - Thread Detail `MJ: Inbox Messages` loading (`OrderBy: 'ReceivedAt ASC'`), quick Reply
 *   (`Inbox.QueueReply` / `Inbox.ReplyToThread` / `Inbox.SendMessage`), Mark Read, and Archive
 * - `Inbox | Notifications` segmented toggle when both exist vs graceful fallback when
 *   `MJ: Inbox Threads` is absent
 * - Shared unread badge count synchronization & rollback
 * - Light & Dark mode rendering with zero hardcoded hex colors
 */

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import type React from 'react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface TestRendererInstanceNode {
    readonly type: string;
    readonly props: Record<string, unknown>;
    readonly children: readonly (TestRendererInstanceNode | string)[];
    readonly findByProps: (props: Record<string, unknown>) => TestRendererInstanceNode;
    readonly findAllByProps: (props: Record<string, unknown>) => TestRendererInstanceNode[];
}
interface TestRendererJsonNode {
    readonly type: string;
    readonly props?: Record<string, unknown>;
    readonly children?: readonly (TestRendererJsonNode | string)[];
}
interface TestRendererInstance {
    readonly root: TestRendererInstanceNode;
    readonly toJSON: () => TestRendererJsonNode | TestRendererJsonNode[] | null;
    readonly unmount: () => void;
}
interface TestRendererModule {
    readonly create: (element: React.ReactElement) => TestRendererInstance;
    readonly act: (cb: () => void | Promise<void>) => Promise<void>;
}

const localReq = createRequire(import.meta.url);
const expoRouterReq = createRequire(localReq.resolve('expo-router/package.json'));
const tlrnReq = createRequire(expoRouterReq.resolve('@testing-library/react-native/package.json'));
const TestRenderer = tlrnReq('react-test-renderer') as TestRendererModule;

vi.mock('react-native-svg', () => ({
    default: 'Svg',
    Svg: 'Svg',
    Circle: 'Circle',
    Path: 'Path',
    Polyline: 'Polyline',
    Rect: 'Rect',
}));

vi.mock('expo-router', () => ({
    router: { push: vi.fn(), replace: vi.fn(), back: vi.fn(), navigate: vi.fn() },
    useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), navigate: vi.fn() }),
    useLocalSearchParams: () => ({}),
    usePathname: () => '/inbox',
}));

vi.mock('expo-constants', () => ({
    default: { expoConfig: { extra: {} } },
}));

import type {
    IMetadataProvider,
    IRemoteOperationProvider,
    IRunViewProvider,
    RemoteOpResult,
    RunViewParams,
} from '@memberjunction/core';
import { SetAppearance } from '@/data/preferences';
import {
    CountUnreadNotificationsFromMJ,
    MJ_INBOX_ENTITY_NAME,
    MJ_USER_SETTINGS_ENTITY_NAME,
} from '@/data/services/inbox';
import {
    BuildUnifiedInboxMessagesExtraFilter,
    BuildUnifiedInboxThreadsExtraFilter,
    CommitUnifiedInboxTriageActionToMJ,
    DetectInboxCapabilities,
    INBOX_REMOTE_OPS,
    LoadInboxThreadMessagesFromMJ,
    LoadUnifiedInboxThreadByIdFromMJ,
    LoadUnifiedInboxThreadsFromMJ,
    MJ_INBOX_ACCOUNTS_ENTITY_NAME,
    MJ_INBOX_MESSAGES_ENTITY_NAME,
    MJ_INBOX_THREADS_ENTITY_NAME,
    MarkUnifiedInboxThreadReadInMJ,
    SendInboxThreadReplyToMJ,
    StripHtmlToPlainText,
} from '@/data/services/unified-inbox';
import { MobileInboxStore } from '@/inbox/inbox-store';
import {
    CreateInitialInboxState,
    MarkInboxThreadReadState,
    NormalizeInboxChannel,
    NormalizeInboxPriority,
    type InboxMessageItem,
    type InboxThreadItem,
} from '@/inbox/inbox-triage-state';
import { MobileInboxScreen } from '@/inbox/MobileInboxScreen';
import { MobileInboxThreadDetail } from '@/inbox/MobileInboxThreadDetail';
import { DeriveMobileTheme, ThemeProvider } from '@/theme/ThemeContext';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const THREAD_OUTLOOK_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const THREAD_TEAMS_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const THREAD_SLACK_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ACCT_OUTLOOK_ID = '22222222-2222-4222-8222-222222222222';
const ACCT_TEAMS_ID = '33333333-3333-4333-8333-333333333333';
const ACCT_SLACK_ID = '44444444-4444-4444-8444-444444444444';
const NOTIF_1_ID = '55555555-5555-4555-8555-555555555555';

type MockProvider = IMetadataProvider &
    Partial<IRunViewProvider> &
    Partial<IRemoteOperationProvider>;

function collectJsonText(node: TestRendererJsonNode | TestRendererJsonNode[] | string | null): string {
    if (node == null) return '';
    if (typeof node === 'string') return node;
    if (Array.isArray(node)) return node.map(collectJsonText).join(' ');
    return (node.children ?? []).map((child) => collectJsonText(child)).join(' ');
}

function flattenStyle(raw: unknown): Record<string, unknown> {
    if (!raw) return {};
    if (Array.isArray(raw)) {
        return raw.reduce<Record<string, unknown>>(
            (acc, item) => ({ ...acc, ...flattenStyle(item) }),
            {},
        );
    }
    return typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
}

function createFullTenantProvider(options?: {
    readonly HasUnifiedInbox?: boolean;
    readonly HasNotifications?: boolean;
    readonly RouteOperation?: (
        key: string,
        input: unknown,
    ) => Promise<RemoteOpResult<Record<string, unknown>>>;
}) {
    const hasUnified = options?.HasUnifiedInbox !== false;
    const hasNotifications = options?.HasNotifications !== false;
    const runViewCalls: RunViewParams[] = [];

    const entities = new Set<string>();
    if (hasUnified) {
        entities.add(MJ_INBOX_THREADS_ENTITY_NAME);
        entities.add(MJ_INBOX_MESSAGES_ENTITY_NAME);
        entities.add(MJ_INBOX_ACCOUNTS_ENTITY_NAME);
    }
    if (hasNotifications) {
        entities.add(MJ_INBOX_ENTITY_NAME);
        entities.add(MJ_USER_SETTINGS_ENTITY_NAME);
    }

    const runView = vi.fn(async (params: RunViewParams) => {
        runViewCalls.push(params);
        if (params.EntityName === MJ_INBOX_THREADS_ENTITY_NAME) {
            return {
                Success: true,
                Results: [
                    {
                        ID: THREAD_OUTLOOK_ID,
                        AccountID: ACCT_OUTLOOK_ID,
                        OwnerUserID: USER_ID,
                        Subject: 'Q4 Renewal Terms — Acme Corp',
                        Snippet: 'Can you confirm the revised enterprise seat count before Friday?',
                        LastMessageAt: '2026-12-26T20:00:00.000Z',
                        UnreadCount: 2,
                        MessageCount: 3,
                        IsRead: false,
                        IsArchived: false,
                        IsStarred: true,
                        NeedsReply: true,
                        IsExternalAudience: true,
                        TriagePriority: 'Urgent',
                        Status: 'Open',
                        DeletionState: 'Active',
                    },
                    {
                        ID: THREAD_TEAMS_ID,
                        AccountID: ACCT_TEAMS_ID,
                        OwnerUserID: USER_ID,
                        Subject: 'Design Review Handoff',
                        Snippet: 'Shared the dark mode tokens in the channel.',
                        LastMessageAt: '2026-12-26T19:30:00.000Z',
                        UnreadCount: 0,
                        MessageCount: 2,
                        IsRead: true,
                        IsArchived: false,
                        IsStarred: false,
                        NeedsReply: false,
                        IsExternalAudience: false,
                        TriagePriority: 'High',
                        Status: 'Open',
                        DeletionState: 'Active',
                    },
                    {
                        ID: THREAD_SLACK_ID,
                        AccountID: ACCT_SLACK_ID,
                        OwnerUserID: USER_ID,
                        Subject: '#release-ops Mobile 6.3 Ship Room',
                        Snippet: 'All checks are green on iOS and Android.',
                        LastMessageAt: '2026-12-26T18:00:00.000Z',
                        UnreadCount: 1,
                        MessageCount: 1,
                        IsRead: false,
                        IsArchived: false,
                        IsStarred: false,
                        NeedsReply: false,
                        IsExternalAudience: false,
                        TriagePriority: 'Normal',
                        Status: 'Open',
                        DeletionState: 'Active',
                    },
                ],
            };
        }
        if (params.EntityName === MJ_INBOX_ACCOUNTS_ENTITY_NAME) {
            return {
                Success: true,
                Results: [
                    {
                        ID: ACCT_OUTLOOK_ID,
                        AccountScope: 'Personal',
                        DisplayLabel: 'Work Outlook',
                        ChannelType: 'Outlook',
                    },
                    {
                        ID: ACCT_TEAMS_ID,
                        AccountScope: 'Org Shared',
                        DisplayLabel: 'Product Teams',
                        ChannelType: 'Microsoft Teams',
                    },
                    {
                        ID: ACCT_SLACK_ID,
                        AccountScope: 'Org Shared',
                        DisplayLabel: 'Engineering Slack',
                        ChannelType: 'Slack',
                    },
                ],
            };
        }
        if (params.EntityName === MJ_INBOX_MESSAGES_ENTITY_NAME) {
            if (
                typeof params.ExtraFilter === 'string' &&
                params.ExtraFilter.includes(`ThreadID='${THREAD_OUTLOOK_ID}'`)
            ) {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: 'msg-1',
                            ThreadID: THREAD_OUTLOOK_ID,
                            AccountID: ACCT_OUTLOOK_ID,
                            OwnerUserID: USER_ID,
                            Direction: 'Inbound',
                            MessageKind: 'Original',
                            SourceChannelKind: 'Outlook',
                            SenderName: 'Elena Vance',
                            SenderAddress: 'elena@acme.example',
                            Subject: 'Q4 Renewal Terms — Acme Corp',
                            BodyPlainText: 'Hi team, can you confirm the revised enterprise seat count?',
                            ReceivedAt: '2026-12-26T19:00:00.000Z',
                            IsRead: true,
                            IsDraft: false,
                            OutboxState: 'None',
                        },
                        {
                            ID: 'msg-2',
                            ThreadID: THREAD_OUTLOOK_ID,
                            AccountID: ACCT_OUTLOOK_ID,
                            OwnerUserID: USER_ID,
                            Direction: 'Outbound',
                            MessageKind: 'Reply',
                            SourceChannelKind: 'Outlook',
                            SenderName: 'Amith',
                            SenderAddress: 'amith@mj.example',
                            Subject: 'Re: Q4 Renewal Terms — Acme Corp',
                            BodyPlainText: '',
                            BodyHTML: '<p>Checking with finance now &amp; will confirm shortly.</p>',
                            ReceivedAt: '2026-12-26T19:45:00.000Z',
                            IsRead: true,
                            IsDraft: false,
                            OutboxState: 'Sent',
                        },
                    ],
                };
            }
            return {
                Success: true,
                Results: [
                    {
                        ID: 'msg-o1',
                        ThreadID: THREAD_OUTLOOK_ID,
                        SenderName: 'Elena Vance',
                        SenderAddress: 'elena@acme.example',
                        SourceChannelKind: 'Outlook',
                        ReceivedAt: '2026-12-26T20:00:00.000Z',
                    },
                    {
                        ID: 'msg-t1',
                        ThreadID: THREAD_TEAMS_ID,
                        SenderName: 'Priya Patel',
                        SenderAddress: 'priya@mj.example',
                        SourceChannelKind: 'Teams',
                        ReceivedAt: '2026-12-26T19:30:00.000Z',
                    },
                    {
                        ID: 'msg-s1',
                        ThreadID: THREAD_SLACK_ID,
                        SenderName: 'Marcus Chen',
                        SenderAddress: 'marcus@mj.example',
                        SourceChannelKind: 'Slack',
                        ReceivedAt: '2026-12-26T18:00:00.000Z',
                    },
                ],
            };
        }
        if (params.EntityName === MJ_USER_SETTINGS_ENTITY_NAME) {
            return { Success: true, Results: [] };
        }
        if (params.EntityName === MJ_INBOX_ENTITY_NAME) {
            return {
                Success: true,
                Results: [
                    {
                        ID: NOTIF_1_ID,
                        UserID: USER_ID,
                        Title: 'Nightly sync completed',
                        Message: '42 records updated cleanly.',
                        Unread: true,
                        NotificationType: 'System',
                        __mj_CreatedAt: '2026-12-26T20:05:00.000Z',
                    },
                ],
            };
        }
        return { Success: true, Results: [] };
    });

    const routeOperation = vi.fn(
        options?.RouteOperation ??
            (async (key: string) => ({
                Success: true,
                Output: { Success: true, MessageID: `sent-${key}`, OutboxState: 'Queued' },
            })),
    );

    const provider = {
        CurrentUser: { ID: USER_ID, Name: 'Amith', Email: 'amith@mj.example' },
        EntityByName: vi.fn((name: string) => (entities.has(name) ? { Name: name } : undefined)),
        RunView: runView,
        RouteOperation: routeOperation,
    } as unknown as MockProvider;

    return { provider, runView, runViewCalls, routeOperation };
}

beforeEach(() => {
    MobileInboxStore.Instance.Reset();
    SetAppearance('light');
});

afterEach(() => {
    vi.useRealTimers();
    MobileInboxStore.Instance.Reset();
    SetAppearance('light');
});

describe('Unified Inbox data service (MJ: Inbox Threads, MJ: Inbox Messages & Remote Ops)', () => {
    it('detects Unified Inbox and Notifications capabilities cleanly from provider metadata', () => {
        const both = createFullTenantProvider({ HasUnifiedInbox: true, HasNotifications: true });
        expect(DetectInboxCapabilities(both.provider)).toEqual({
            HasUnifiedInbox: true,
            HasNotifications: true,
        });

        const fallbackOnly = createFullTenantProvider({
            HasUnifiedInbox: false,
            HasNotifications: true,
        });
        expect(DetectInboxCapabilities(fallbackOnly.provider)).toEqual({
            HasUnifiedInbox: false,
            HasNotifications: true,
        });
    });

    it('loads principal-scoped MJ: Inbox Threads ordered by LastMessageAt DESC with channel, sender, priority, and external pills', async () => {
        const { provider, runViewCalls } = createFullTenantProvider();
        const nowMs = Date.parse('2026-12-26T20:10:00.000Z');
        const loaded = await LoadUnifiedInboxThreadsFromMJ(provider, undefined, nowMs);

        expect(loaded.Available).toBe(true);
        expect(loaded.Error).toBeNull();
        expect(loaded.Threads).toHaveLength(3);

        const threadQuery = runViewCalls.find((c) => c.EntityName === MJ_INBOX_THREADS_ENTITY_NAME);
        expect(threadQuery?.ExtraFilter).toBe(BuildUnifiedInboxThreadsExtraFilter(USER_ID));
        expect(threadQuery?.ExtraFilter).toContain("Status='Open'");
        expect(threadQuery?.ExtraFilter).toContain("DeletionState='Active'");
        expect(threadQuery?.ExtraFilter).toContain(`OwnerUserID='${USER_ID}'`);
        expect(threadQuery?.OrderBy).toBe('LastMessageAt DESC');
        expect(threadQuery?.ResultType).toBe('simple');

        const [outlook, teams, slack] = loaded.Threads;
        expect(outlook).toMatchObject({
            ThreadKey: THREAD_OUTLOOK_ID,
            SenderName: 'Elena Vance',
            Channel: 'outlook',
            Priority: 'Urgent',
            IsUnread: true,
            IsExternal: true,
            IsShared: false,
            Source: 'inbox',
            ReceivedLabel: '10m',
        });
        expect(teams).toMatchObject({
            ThreadKey: THREAD_TEAMS_ID,
            SenderName: 'Priya Patel',
            Channel: 'teams',
            Priority: 'High',
            IsUnread: false,
            IsShared: true,
            IsExternal: false,
            Source: 'inbox',
        });
        expect(slack).toMatchObject({
            ThreadKey: THREAD_SLACK_ID,
            SenderName: 'Marcus Chen',
            Channel: 'slack',
            Priority: 'Normal',
            IsUnread: true,
            IsShared: true,
        });
    });

    it('returns Available: false with zero RunView calls when MJ: Inbox Threads entity is absent', async () => {
        const { provider, runView } = createFullTenantProvider({
            HasUnifiedInbox: false,
            HasNotifications: true,
        });
        const loaded = await LoadUnifiedInboxThreadsFromMJ(provider);
        expect(loaded).toEqual({ Available: false, Threads: [], Error: null });
        expect(runView).not.toHaveBeenCalled();
    });

    it('loads principal-scoped MJ: Inbox Messages ordered by ReceivedAt ASC and strips HTML fallback cleanly', async () => {
        const { provider, runViewCalls } = createFullTenantProvider();
        const nowMs = Date.parse('2026-12-26T20:10:00.000Z');
        const loaded = await LoadInboxThreadMessagesFromMJ(
            THREAD_OUTLOOK_ID,
            provider,
            undefined,
            nowMs,
        );

        expect(loaded.Available).toBe(true);
        expect(loaded.Error).toBeNull();
        expect(loaded.Messages).toHaveLength(2);

        const msgCall = runViewCalls.find((c) => c.EntityName === MJ_INBOX_MESSAGES_ENTITY_NAME);
        expect(msgCall?.ExtraFilter).toBe(
            BuildUnifiedInboxMessagesExtraFilter(THREAD_OUTLOOK_ID, USER_ID),
        );
        expect(msgCall?.OrderBy).toBe('ReceivedAt ASC, __mj_CreatedAt ASC');

        expect(loaded.Messages[0]).toMatchObject({
            ID: 'msg-1',
            Direction: 'Inbound',
            SenderName: 'Elena Vance',
            BodyText: 'Hi team, can you confirm the revised enterprise seat count?',
        });
        expect(loaded.Messages[1]).toMatchObject({
            ID: 'msg-2',
            Direction: 'Outbound',
            SenderName: 'Amith',
            BodyText: 'Checking with finance now & will confirm shortly.',
        });
        expect(StripHtmlToPlainText('<style>body{}</style><p>Hello<br/>World</p>')).toBe(
            'Hello\nWorld',
        );
    });

    it('sends replies via Inbox.QueueReply, falling back cleanly to Inbox.ReplyToThread and Inbox.SendMessage only when unregistered', async () => {
        // 1. Primary path: Inbox.QueueReply succeeds immediately
        const primary = createFullTenantProvider();
        const r1 = await SendInboxThreadReplyToMJ(
            {
                ThreadID: THREAD_OUTLOOK_ID,
                AccountID: ACCT_OUTLOOK_ID,
                Subject: 'Re: Q4 Renewal Terms',
                BodyPlainText: 'Confirmed for 150 seats.',
            },
            primary.provider,
        );
        expect(r1).toMatchObject({
            Success: true,
            OperationUsed: INBOX_REMOTE_OPS.QueueReply,
            OutboxState: 'Queued',
            Error: null,
        });
        expect(primary.routeOperation).toHaveBeenCalledTimes(1);

        // 2. Fallback to Inbox.ReplyToThread when QueueReply is UNKNOWN_OPERATION
        const replyFallback = createFullTenantProvider({
            RouteOperation: async (key) => {
                if (key === INBOX_REMOTE_OPS.QueueReply) {
                    return { Success: false, ResultCode: 'UNKNOWN_OPERATION', ErrorMessage: 'Not registered' };
                }
                return { Success: true, Output: { Success: true, MessageID: 'msg-r2', OutboxState: 'Queued' } };
            },
        });
        const r2 = await SendInboxThreadReplyToMJ(
            { ThreadID: THREAD_OUTLOOK_ID, AccountID: ACCT_OUTLOOK_ID, BodyPlainText: 'Sounds great!' },
            replyFallback.provider,
        );
        expect(r2).toMatchObject({
            Success: true,
            MessageID: 'msg-r2',
            OperationUsed: INBOX_REMOTE_OPS.ReplyToThread,
        });

        // 3. Fallback to Inbox.SendMessage when both QueueReply & ReplyToThread are unknown
        const sendFallback = createFullTenantProvider({
            RouteOperation: async (key) => {
                if (key !== INBOX_REMOTE_OPS.SendMessage) {
                    return { Success: false, ResultCode: 'UNKNOWN_OPERATION' };
                }
                return { Success: true, Output: { Success: true, MessageID: 'msg-s3', OutboxState: 'Sent' } };
            },
        });
        const r3 = await SendInboxThreadReplyToMJ(
            { ThreadID: THREAD_OUTLOOK_ID, AccountID: ACCT_OUTLOOK_ID, BodyPlainText: 'Following up.' },
            sendFallback.provider,
        );
        expect(r3).toMatchObject({
            Success: true,
            MessageID: 'msg-s3',
            OperationUsed: INBOX_REMOTE_OPS.SendMessage,
        });

        // 4. Logical/governance error stops immediately without falling back
        const rejected = createFullTenantProvider({
            RouteOperation: async () => ({
                Success: true,
                Output: { Success: false, ErrorMessage: 'External send requires approval.' },
            }),
        });
        const r4 = await SendInboxThreadReplyToMJ(
            { ThreadID: THREAD_OUTLOOK_ID, AccountID: ACCT_OUTLOOK_ID, BodyPlainText: 'Blocked.' },
            rejected.provider,
        );
        expect(r4.Success).toBe(false);
        expect(r4.Error).toBe('External send requires approval.');
        expect(rejected.routeOperation).toHaveBeenCalledTimes(1);
    });

    it('persists Mark Read and Archive/Snooze via Remote Ops and falls back to BaseEntity InnerLoad+SetMany+Save when unregistered', async () => {
        // Remote op path
        const remote = createFullTenantProvider();
        await MarkUnifiedInboxThreadReadInMJ(THREAD_OUTLOOK_ID, true, remote.provider);
        expect(remote.routeOperation).toHaveBeenCalledWith(
            INBOX_REMOTE_OPS.MarkRead,
            { ThreadID: THREAD_OUTLOOK_ID, IsRead: true },
            expect.anything(),
        );

        await CommitUnifiedInboxTriageActionToMJ(THREAD_OUTLOOK_ID, 'archive', remote.provider);
        expect(remote.routeOperation).toHaveBeenCalledWith(
            INBOX_REMOTE_OPS.ArchiveOrSnooze,
            { ThreadID: THREAD_OUTLOOK_ID, Operation: 'Archive' },
            expect.anything(),
        );

        // Fallback BaseEntity path when Remote Ops return UNKNOWN_OPERATION
        const fakeEntity = {
            InnerLoad: vi.fn(async () => true),
            SetMany: vi.fn(),
            Save: vi.fn(async () => true),
            LatestResult: { CompleteMessage: 'Save failed' },
        };
        const fallbackProvider = {
            CurrentUser: { ID: USER_ID },
            EntityByName: vi.fn((name: string) =>
                name === MJ_INBOX_THREADS_ENTITY_NAME ? { Name: name } : undefined,
            ),
            GetEntityObject: vi.fn(async () => fakeEntity),
            RouteOperation: vi.fn(async () => ({ Success: false, ResultCode: 'UNKNOWN_OPERATION' })),
        } as unknown as MockProvider;

        await MarkUnifiedInboxThreadReadInMJ(THREAD_OUTLOOK_ID, true, fallbackProvider);
        expect(fakeEntity.InnerLoad).toHaveBeenCalledTimes(1);
        expect(fakeEntity.SetMany).toHaveBeenCalledWith({ IsRead: true, UnreadCount: 0 }, true);
        expect(fakeEntity.Save).toHaveBeenCalledTimes(1);

        await CommitUnifiedInboxTriageActionToMJ(THREAD_OUTLOOK_ID, 'archive', fallbackProvider);
        expect(fakeEntity.SetMany).toHaveBeenLastCalledWith(
            { Status: 'Archived', IsArchived: true, IsRead: true, UnreadCount: 0, SnoozedUntil: null },
            true,
        );
    });

    it('normalizes channels and priorities accurately and resolves single unified threads by ID', async () => {
        expect(NormalizeInboxChannel('Microsoft Outlook')).toBe('outlook');
        expect(NormalizeInboxChannel('Microsoft Teams')).toBe('teams');
        expect(NormalizeInboxChannel('Slack')).toBe('slack');
        expect(NormalizeInboxChannel('Email')).toBe('email');
        expect(NormalizeInboxPriority('urgent')).toBe('Urgent');
        expect(NormalizeInboxPriority('HIGH')).toBe('High');
        expect(NormalizeInboxPriority('unknown')).toBeNull();

        const archivedProvider = {
            CurrentUser: { ID: USER_ID },
            EntityByName: vi.fn((n: string) => (n === MJ_INBOX_THREADS_ENTITY_NAME ? { Name: n } : undefined)),
            RunView: vi.fn(async () => ({
                Success: true,
                Results: [{ ID: THREAD_OUTLOOK_ID, Status: 'Archived', IsArchived: true, DeletionState: 'Active' }],
            })),
        } as unknown as MockProvider;
        const lookup = await LoadUnifiedInboxThreadByIdFromMJ(THREAD_OUTLOOK_ID, archivedProvider);
        expect(lookup).toEqual({ Status: 'archived' });
    });
});

describe('MobileInboxStore Unified Inbox switching, fallback & unread badge sync', () => {
    it('defaults to MJ: Inbox Threads when installed, loads both slices for Inbox | Notifications toggle, and syncs unread badges', async () => {
        const { provider } = createFullTenantProvider({
            HasUnifiedInbox: true,
            HasNotifications: true,
        });
        const store = MobileInboxStore.Instance;

        await store.Refresh(provider);
        const snap = store.GetSnapshot();
        expect(snap.HasUnifiedInbox).toBe(true);
        expect(snap.HasNotifications).toBe(true);
        expect(snap.ActiveSource).toBe('inbox');
        expect(snap.State.Threads).toHaveLength(3);
        expect(snap.UnifiedInboxUnreadCount).toBe(2);
        expect(snap.NotificationsUnreadCount).toBe(1);
        expect(store.GetUnreadCount()).toBe(2);

        // Optimistic Mark Read updates unread count immediately from 2 -> 1
        const readSpy = vi.fn(async () => undefined);
        store.SetMarkReadHandler(readSpy);
        const marked = await store.MarkThreadRead(THREAD_OUTLOOK_ID, true);
        expect(marked).toBe(true);
        expect(readSpy).toHaveBeenCalledWith(THREAD_OUTLOOK_ID, true, 'inbox');
        expect(store.GetUnreadCount()).toBe(1);
        expect(store.GetSnapshot().UnifiedInboxUnreadCount).toBe(1);

        // Switching to Notifications flushes pending Undo first and displays Notifications
        const commitSpy = vi.fn(async () => undefined);
        store.SetCommitHandler(commitSpy);
        store.ApplyTriage(THREAD_SLACK_ID, 'archive');
        expect(store.GetUnreadCount()).toBe(0);

        await store.SetActiveSource('notifications');
        expect(commitSpy).toHaveBeenCalledWith(THREAD_SLACK_ID, 'archive');
        expect(store.GetSnapshot().ActiveSource).toBe('notifications');
        expect(store.GetSnapshot().State.Threads).toHaveLength(1);
        expect(store.GetSnapshot().State.Threads[0]?.ThreadKey).toBe(NOTIF_1_ID);
        // Tab badge remains anchored to Unified Inbox unread count when Unified Inbox is installed
        expect(store.GetUnreadCount()).toBe(0);

        // Switching back to Inbox restores the Unified Inbox slice cleanly
        await store.SetActiveSource('inbox');
        expect(store.GetSnapshot().ActiveSource).toBe('inbox');
        expect(store.GetSnapshot().State.Threads.map((t) => t.ThreadKey)).toEqual([
            THREAD_OUTLOOK_ID,
            THREAD_TEAMS_ID,
        ]);
    });

    it('rolls back MarkThreadRead cleanly and surfaces LastError when persistence fails', async () => {
        const { provider } = createFullTenantProvider();
        const store = MobileInboxStore.Instance;
        await store.Refresh(provider);
        expect(store.GetUnreadCount()).toBe(2);

        store.SetMarkReadHandler(async () => {
            throw new Error('Server rejected mark read');
        });
        const ok = await store.MarkThreadRead(THREAD_OUTLOOK_ID, true);
        expect(ok).toBe(false);
        expect(store.GetUnreadCount()).toBe(2);
        expect(store.GetSnapshot().State.LastError).toBe('Server rejected mark read');
    });

    it('falls back seamlessly to MJ: User Notifications when MJ: Inbox Threads is absent', async () => {
        const { provider, runViewCalls } = createFullTenantProvider({
            HasUnifiedInbox: false,
            HasNotifications: true,
        });
        const store = MobileInboxStore.Instance;

        await store.Refresh(provider);
        const snap = store.GetSnapshot();
        expect(snap.HasUnifiedInbox).toBe(false);
        expect(snap.HasNotifications).toBe(true);
        expect(snap.ActiveSource).toBe('notifications');
        expect(snap.Available).toBe(true);
        expect(snap.State.Threads).toHaveLength(1);
        expect(snap.State.Threads[0]?.Subject).toBe('Nightly sync completed');
        expect(store.GetUnreadCount()).toBe(1);
        expect(
            runViewCalls.some((c) => c.EntityName === MJ_INBOX_THREADS_ENTITY_NAME),
        ).toBe(false);
    });

    it('MarkInboxThreadReadState updates read state immutably without mutating other threads', () => {
        const state = CreateInitialInboxState({
            Threads: [
                {
                    ThreadKey: THREAD_OUTLOOK_ID,
                    Subject: 'S1',
                    Preview: 'P1',
                    SenderName: 'Elena',
                    Channel: 'outlook',
                    ReceivedLabel: '2m',
                    IsUnread: true,
                    IsShared: false,
                    IsExternal: true,
                    LinkedEntities: [],
                    UnreadCount: 2,
                },
            ],
        });
        const readState = MarkInboxThreadReadState(state, THREAD_OUTLOOK_ID, true);
        expect(readState.Threads[0]?.IsUnread).toBe(false);
        expect(readState.Threads[0]?.UnreadCount).toBe(0);
    });
});

describe('MobileInboxScreen & MobileInboxThreadDetail interactive UI and Light/Dark rendering', () => {
    const sampleMessages: readonly InboxMessageItem[] = [
        {
            ID: 'msg-1',
            ThreadID: THREAD_OUTLOOK_ID,
            Direction: 'Inbound',
            MessageKind: 'Original',
            SourceChannelKind: 'outlook',
            SenderName: 'Elena Vance',
            SenderAddress: 'elena@acme.example',
            Subject: 'Q4 Renewal Terms — Acme Corp',
            BodyText: 'Can you confirm the revised enterprise seat count before Friday?',
            ReceivedAtIso: '2026-12-26T19:00:00.000Z',
            ReceivedLabel: '1h',
            IsRead: false,
            IsDraft: false,
            OutboxState: 'None',
        },
        {
            ID: 'msg-2',
            ThreadID: THREAD_OUTLOOK_ID,
            Direction: 'Outbound',
            MessageKind: 'Reply',
            SourceChannelKind: 'outlook',
            SenderName: 'You',
            SenderAddress: 'amith@mj.example',
            Subject: 'Re: Q4 Renewal Terms — Acme Corp',
            BodyText: 'Reviewing with finance now.',
            ReceivedAtIso: '2026-12-26T19:30:00.000Z',
            ReceivedLabel: '30m',
            IsRead: true,
            IsDraft: false,
            OutboxState: 'Sent',
        },
    ];

    it('renders Inbox | Notifications toggle, switches sources, opens Thread Detail, sends reply, and toggles Read/Archive', async () => {
        const { provider } = createFullTenantProvider({
            HasUnifiedInbox: true,
            HasNotifications: true,
        });
        const store = MobileInboxStore.Instance;
        await store.Refresh(provider);
        store.SetMarkReadHandler(async () => undefined);
        store.SetCommitHandler(async () => undefined);

        const sendReplySpy = vi.fn(async () => ({
            Success: true,
            MessageID: 'msg-new-reply',
            OutboxState: 'Queued',
            OperationUsed: INBOX_REMOTE_OPS.QueueReply,
            Error: null,
        }));

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                createElement(
                    ThemeProvider,
                    null,
                    createElement(MobileInboxScreen, {
                        InitialMessagesByThread: { [THREAD_OUTLOOK_ID]: sampleMessages },
                        OnSendReply: sendReplySpy,
                    }),
                ),
            );
        });

        // Segmented toggle is visible with Inbox + Notifications segments
        const toggleNode = renderer.root.findByProps({ testID: 'inbox-source-toggle' });
        expect(toggleNode).toBeTruthy();
        const initialText = collectJsonText(renderer.toJSON());
        expect(initialText).toContain('Outlook');
        expect(initialText).toContain('Teams');
        expect(initialText).toContain('Slack');
        expect(initialText).toContain('Urgent');
        expect(initialText).toContain('External');

        // Toggle to Notifications segment -> renders notification item
        const notifTab = renderer.root.findByProps({ testID: 'inbox-source-notifications' });
        await TestRenderer.act(async () => {
            (notifTab.props['onPress'] as () => void)();
        });
        expect(collectJsonText(renderer.toJSON())).toContain('Nightly sync completed');

        // Toggle back to Inbox segment -> tap Outlook thread -> opens Thread Detail
        const inboxTab = renderer.root.findByProps({ testID: 'inbox-source-inbox' });
        await TestRenderer.act(async () => {
            (inboxTab.props['onPress'] as () => void)();
        });
        const openBtn = renderer.root.findByProps({
            testID: `inbox-thread-open-${THREAD_OUTLOOK_ID}`,
        });
        await TestRenderer.act(async () => {
            (openBtn.props['onPress'] as () => void)();
        });

        // Thread Detail renders messages & quick Reply box
        expect(renderer.root.findByProps({ testID: 'mobile-inbox-thread-detail' })).toBeTruthy();
        const detailText = collectJsonText(renderer.toJSON());
        expect(detailText).toContain('Q4 Renewal Terms — Acme Corp');
        expect(detailText).toContain('Can you confirm the revised enterprise seat count before Friday?');
        expect(detailText).toContain('Reviewing with finance now.');

        // Type & send a quick reply -> invokes OnSendReply and appends outbound message
        const replyInput = renderer.root.findByProps({ testID: 'inbox-reply-input' });
        await TestRenderer.act(async () => {
            (replyInput.props['onChangeText'] as (t: string) => void)('Approved for 150 seats.');
        });
        const sendBtn = renderer.root.findByProps({ testID: 'inbox-reply-send' });
        await TestRenderer.act(async () => {
            (sendBtn.props['onPress'] as () => void)();
        });
        expect(sendReplySpy).toHaveBeenCalledWith(
            expect.objectContaining({
                ThreadID: THREAD_OUTLOOK_ID,
                BodyPlainText: 'Approved for 150 seats.',
                ExternalAcknowledged: true,
            }),
        );
        const afterReplyText = collectJsonText(renderer.toJSON());
        expect(afterReplyText).toContain('Approved for 150 seats.');
        expect(afterReplyText).toContain('Reply queued');

        // Mark Read in detail view updates store unread badge
        const markReadBtn = renderer.root.findByProps({ testID: 'inbox-detail-mark-read' });
        await TestRenderer.act(async () => {
            (markReadBtn.props['onPress'] as () => void)();
        });
        expect(store.GetUnreadCount()).toBe(1);

        // Archive from detail view returns to list with Undo banner
        const archiveBtn = renderer.root.findByProps({ testID: 'inbox-detail-archive' });
        await TestRenderer.act(async () => {
            (archiveBtn.props['onPress'] as () => void)();
        });
        expect(renderer.root.findByProps({ testID: 'mobile-inbox-screen' })).toBeTruthy();
        expect(renderer.root.findByProps({ testID: 'inbox-undo-banner' })).toBeTruthy();

        renderer.unmount();
    });

    it('hides the Inbox | Notifications toggle when MJ: Inbox Threads is absent on the tenant', async () => {
        const { provider } = createFullTenantProvider({
            HasUnifiedInbox: false,
            HasNotifications: true,
        });
        await MobileInboxStore.Instance.Refresh(provider);

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                createElement(ThemeProvider, null, createElement(MobileInboxScreen, null)),
            );
        });

        expect(renderer.root.findAllByProps({ testID: 'inbox-source-toggle' })).toHaveLength(0);
        expect(collectJsonText(renderer.toJSON())).toContain('Nightly sync completed');
        renderer.unmount();
    });

    it('preserves draft text and renders inline error when quick reply fails', async () => {
        const sampleThread: InboxThreadItem = {
            ThreadKey: THREAD_OUTLOOK_ID,
            Subject: 'Q4 Renewal Terms — Acme Corp',
            Preview: 'Can you confirm the revised enterprise seat count?',
            SenderName: 'Elena Vance',
            Channel: 'outlook',
            ReceivedLabel: '6m',
            IsUnread: true,
            IsShared: false,
            IsExternal: true,
            Priority: 'Urgent',
            Source: 'inbox',
            AccountID: ACCT_OUTLOOK_ID,
            LinkedEntities: [],
        };

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                createElement(
                    ThemeProvider,
                    null,
                    createElement(MobileInboxThreadDetail, {
                        Thread: sampleThread,
                        OnBack: () => undefined,
                        OnToggleRead: () => undefined,
                        OnArchive: () => undefined,
                        InitialMessages: sampleMessages,
                        OnSendReply: async () => ({
                            Success: false,
                            MessageID: null,
                            OutboxState: null,
                            OperationUsed: INBOX_REMOTE_OPS.QueueReply,
                            Error: 'Governance requires manager approval for external reply.',
                        }),
                    }),
                ),
            );
        });

        const replyInput = renderer.root.findByProps({ testID: 'inbox-reply-input' });
        await TestRenderer.act(async () => {
            (replyInput.props['onChangeText'] as (t: string) => void)('Keep this draft text.');
        });
        const sendBtn = renderer.root.findByProps({ testID: 'inbox-reply-send' });
        await TestRenderer.act(async () => {
            (sendBtn.props['onPress'] as () => void)();
        });

        expect(collectJsonText(renderer.toJSON())).toContain(
            'Governance requires manager approval for external reply.',
        );
        const inputAfter = renderer.root.findByProps({ testID: 'inbox-reply-input' });
        expect(inputAfter.props['value']).toBe('Keep this draft text.');
        renderer.unmount();
    });

    it('renders MobileInboxScreen and MobileInboxThreadDetail cleanly in Light and Dark mode with zero hardcoded hex colors', async () => {
        const sampleThread: InboxThreadItem = {
            ThreadKey: THREAD_OUTLOOK_ID,
            Subject: 'Q4 Renewal Terms — Acme Corp',
            Preview: 'Can you confirm the revised enterprise seat count?',
            SenderName: 'Elena Vance',
            Channel: 'outlook',
            ReceivedLabel: '6m',
            IsUnread: true,
            IsShared: false,
            IsExternal: true,
            Priority: 'Urgent',
            Source: 'inbox',
            AccountID: ACCT_OUTLOOK_ID,
            LinkedEntities: [],
        };

        const lightPalette = DeriveMobileTheme('light').Colors;
        const darkPalette = DeriveMobileTheme('dark').Colors;

        // Light mode render
        SetAppearance('light');
        let lightScreen!: TestRendererInstance;
        let lightDetail!: TestRendererInstance;
        await TestRenderer.act(async () => {
            lightScreen = TestRenderer.create(
                createElement(
                    ThemeProvider,
                    null,
                    createElement(MobileInboxScreen, { InitialThreads: [sampleThread] }),
                ),
            );
            lightDetail = TestRenderer.create(
                createElement(
                    ThemeProvider,
                    null,
                    createElement(MobileInboxThreadDetail, {
                        Thread: sampleThread,
                        OnBack: () => undefined,
                        OnToggleRead: () => undefined,
                        OnArchive: () => undefined,
                        InitialMessages: sampleMessages,
                    }),
                ),
            );
        });

        const lightScreenStyle = flattenStyle(
            lightScreen.root.findByProps({ testID: 'mobile-inbox-screen' }).props['style'],
        );
        const lightDetailStyle = flattenStyle(
            lightDetail.root.findByProps({ testID: 'mobile-inbox-thread-detail' }).props['style'],
        );
        expect(lightScreenStyle['backgroundColor']).toBe(lightPalette.bg);
        expect(lightDetailStyle['backgroundColor']).toBe(lightPalette.bg);
        lightScreen.unmount();
        lightDetail.unmount();

        // Dark mode render
        SetAppearance('dark');
        let darkScreen!: TestRendererInstance;
        let darkDetail!: TestRendererInstance;
        await TestRenderer.act(async () => {
            darkScreen = TestRenderer.create(
                createElement(
                    ThemeProvider,
                    null,
                    createElement(MobileInboxScreen, { InitialThreads: [sampleThread] }),
                ),
            );
            darkDetail = TestRenderer.create(
                createElement(
                    ThemeProvider,
                    null,
                    createElement(MobileInboxThreadDetail, {
                        Thread: sampleThread,
                        OnBack: () => undefined,
                        OnToggleRead: () => undefined,
                        OnArchive: () => undefined,
                        InitialMessages: sampleMessages,
                    }),
                ),
            );
        });

        const darkScreenStyle = flattenStyle(
            darkScreen.root.findByProps({ testID: 'mobile-inbox-screen' }).props['style'],
        );
        const darkDetailStyle = flattenStyle(
            darkDetail.root.findByProps({ testID: 'mobile-inbox-thread-detail' }).props['style'],
        );
        expect(darkScreenStyle['backgroundColor']).toBe(darkPalette.bg);
        expect(darkDetailStyle['backgroundColor']).toBe(darkPalette.bg);
        expect(darkScreenStyle['backgroundColor']).not.toBe(lightScreenStyle['backgroundColor']);
        darkScreen.unmount();
        darkDetail.unmount();

        // Static guard: zero hardcoded hex colors in MobileInboxScreen.tsx or MobileInboxThreadDetail.tsx
        const hexPattern = /#[0-9a-fA-F]{3,8}\b/g;
        const screenSrc = readFileSync(resolve(__dirname, '../inbox/MobileInboxScreen.tsx'), 'utf8');
        const detailSrc = readFileSync(
            resolve(__dirname, '../inbox/MobileInboxThreadDetail.tsx'),
            'utf8',
        );
        expect(screenSrc.match(hexPattern) ?? []).toEqual([]);
        expect(detailSrc.match(hexPattern) ?? []).toEqual([]);
    });

    it('P2-5 & P2-6: EnsureThreadVisible(PreferredSource=notifications) succeeds on cold start before first Refresh, and CountUnreadNotificationsFromMJ matches server filter', async () => {
        const { provider } = createFullTenantProvider({
            HasUnifiedInbox: true,
            HasNotifications: true,
        });
        const store = MobileInboxStore.Instance;
        // Cold start: store has NOT loaded yet
        expect(store.GetSnapshot().Loaded).toBe(false);
        expect(store.GetSnapshot().HasNotifications).toBe(false);

        const result = await store.EnsureThreadVisible(NOTIF_1_ID, provider, undefined, {
            PreferredSource: 'notifications',
        });
        expect(result).toBe('found');
        expect(store.GetSnapshot().ActiveSource).toBe('notifications');
        expect(store.GetSnapshot().State.SelectedThreadKey).toBe(NOTIF_1_ID);

        // Authoritative server-matching unread count_only query
        const countProvider = {
            CurrentUser: { ID: USER_ID },
            EntityByName: vi.fn((n: string) => (n === MJ_INBOX_ENTITY_NAME ? { Name: n } : undefined)),
            RunView: vi.fn(async (params: RunViewParams) => {
                expect(params.EntityName).toBe(MJ_INBOX_ENTITY_NAME);
                expect(params.ExtraFilter).toBe(`UserID='${USER_ID}' AND Unread=1`);
                expect(params.ResultType).toBe('count_only');
                return { Success: true, Results: [], TotalRowCount: 7 };
            }),
        } as unknown as MockProvider;
        expect(await CountUnreadNotificationsFromMJ(countProvider)).toBe(7);
    });
});
