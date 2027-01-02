/**
 * @fileoverview Unit and component tests verifying:
 * 1. Linked-record deduplication by (EntityName, RecordID) — collapsing 27 duplicate
 *    "Claire Dubois" / "System" link rows into 1 canonical entry with the verified label.
 * 2. Compact mobile thread header overflow — capping inline pills to 2 + Connected (N) trigger,
 *    plus compact stacked participant avatars + "Matt, Caitlin + 25" summary tapping open an
 *    expandable Participants bottom sheet.
 * 3. Teams custom channel/group-chat icon rendering in BOTH MobileInboxSwipeRow (list row)
 *    and MobileInboxThreadDetail (detail header), with clean fallback when absent or errored.
 */

import { createRequire } from 'node:module';
import type React from 'react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider } from '@memberjunction/core';
import {
    DeduplicateInboxLinkedEntities,
    DeduplicateInboxParticipants,
    FormatCompactParticipantSummary,
    MAX_INLINE_HEADER_LINK_PILLS,
    ResolveSafeMobileThreadIconUrl,
    type InboxLinkedEntity,
    type InboxThreadItem,
    type InboxThreadParticipant,
} from '@/inbox/inbox-triage-state';
import { MapUnifiedInboxMessageRow, MapUnifiedInboxThreadRow } from '@/data/services/unified-inbox';
import { MobileInboxStore } from '@/inbox/inbox-store';
import { LoadUnifiedInboxThreadContextFromMJ } from '@/data/services/mobile-inbox-context';
import { MobileInboxSwipeRow } from '@/inbox/MobileInboxSwipeRow';
import { MobileInboxThreadDetail } from '@/inbox/MobileInboxThreadDetail';
import { ThemeProvider } from '@/theme/ThemeContext';

interface TestRendererInstanceNode {
    readonly type: string;
    readonly props: Record<string, unknown>;
    readonly children: readonly (TestRendererInstanceNode | string)[];
    readonly findByProps: (props: Record<string, unknown>) => TestRendererInstanceNode;
    readonly findAllByProps: (props: Record<string, unknown>) => TestRendererInstanceNode[];
}
interface TestRendererInstance {
    readonly root: TestRendererInstanceNode;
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
}));

vi.mock('@/auth/LockAwareModal', () => ({
    LockAwareModal: ({ visible, children }: { visible?: boolean; children?: React.ReactNode }) =>
        visible ? createElement('View', { testID: 'mock-lock-aware-modal' }, children) : null,
}));

const TEAM_LOGO_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function collectText(node: TestRendererInstanceNode | string): string {
    if (typeof node === 'string') return node;
    return node.children.map((c) => collectText(c)).join('');
}

function makeThread(overrides: Partial<InboxThreadItem> = {}): InboxThreadItem {
    return {
        ThreadKey: 'thr-mj-dev-core',
        Subject: 'MJ Dev (Core)',
        Preview: 'Deploying 6.3 release candidate shortly.',
        SenderName: 'Matt Johnson',
        Channel: 'teams',
        ReceivedLabel: '2m',
        IsUnread: true,
        IsShared: false,
        IsExternal: false,
        LinkedEntities: [],
        Source: 'inbox',
        ...overrides,
    };
}

function build27Participants(): InboxThreadParticipant[] {
    const names = [
        'Matt Johnson',
        'Caitlin Brooks',
        'Claire Dubois',
        'Devon Park',
        'Riley Brooks',
        'Elena Vance',
        'Marco Bellini',
        'Astrid Lindqvist',
    ];
    const participants: InboxThreadParticipant[] = [
        { Name: 'Alex Morgan', Address: 'alex.morgan@northstar.example', IsSelf: true },
    ];
    for (let i = 0; i < 27; i++) {
        const name = names[i] ?? `Engineer ${i + 1}`;
        participants.push({
            Name: name,
            Address: `user${i + 1}@northstar.example`,
            ExternalUserID: `aad-user-${i + 1}`,
            IsSelf: false,
            IsExternal: i === 26,
        });
    }
    return participants;
}

describe('Mobile Unified Inbox: linked-record deduplication, compact header overflow & Teams icons', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('deduplicates 27 identical (EntityName, RecordID) linked-entity entries into 1 canonical record with best label', () => {
        const duplicated: InboxLinkedEntity[] = Array.from({ length: 27 }, (_, idx) => ({
            LinkID: `link-${idx + 1}`,
            EntityName: idx % 2 === 0 ? 'MJ: Users' : 'mj: users',
            RecordID: 'REC-CLAIRE-001',
            Label: idx === 5 ? 'Claire Dubois' : 'REC-CLAIRE-001',
            Confidence: idx === 5 ? 98 : 80,
            Confirmed: idx === 12,
        }));

        const result = DeduplicateInboxLinkedEntities(duplicated);
        expect(result).toHaveLength(1);
        expect(result[0]?.Label).toBe('Claire Dubois');
        expect(result[0]?.Confirmed).toBe(true);
        // Preserves ALL 27 underlying LinkIDs so Dismiss/Confirm propagates to every merged row
        expect(result[0]?.LinkIDs).toHaveLength(27);
    });

    it('dismissing a merged pill propagates Inbox.SubmitLinkFeedback to ALL underlying LinkIDs so it stays dismissed', async () => {
        const merged = DeduplicateInboxLinkedEntities(
            Array.from({ length: 4 }, (_, idx) => ({
                LinkID: `link-dup-${idx + 1}`,
                EntityName: 'MJ: Users',
                RecordID: 'rec-claire',
                Label: 'Claire Dubois',
            })),
        )[0]!;

        const submittedIds: string[] = [];
        const provider = {
            CurrentUser: { ID: 'user-alex', Name: 'Alex Morgan', Email: 'alex.morgan@northstar.example' },
            RouteOperation: vi.fn(async (_key: string, input: { LinkID: string }) => {
                submittedIds.push(input.LinkID);
                return { Success: true, Output: { Success: true } };
            }),
        } as unknown as IMetadataProvider;

        const ok = await MobileInboxStore.Instance.SubmitEntityLinkFeedback(
            'thr-mj-dev-core',
            merged,
            'dismiss',
            provider,
        );
        expect(ok).toBe(true);
        expect(submittedIds.sort()).toEqual(['link-dup-1', 'link-dup-2', 'link-dup-3', 'link-dup-4']);
    });

    it('deduplicates name-only Teams message senders against ExternalUserID-keyed roster entries and falls back cleanly on unsafe ChannelIconUrl', () => {
        const deduped = DeduplicateInboxParticipants([
            { Name: 'Matt Johnson', ExternalUserID: 'aad-matt-1', Address: null },
            { Name: 'Matt Johnson', Address: null },
            { Name: 'Caitlin Brooks', Address: 'caitlin@northstar.example' },
            { Name: 'Caitlin Brooks', Address: null },
        ]);
        expect(deduped).toHaveLength(2);
        expect(FormatCompactParticipantSummary(deduped).SummaryText).toBe('Matt, Caitlin');

        expect(
            ResolveSafeMobileThreadIconUrl({
                ChannelIconUrl: 'javascript:alert(1)',
                ThreadAvatarUrl: TEAM_LOGO_DATA_URL,
            }),
        ).toBe(TEAM_LOGO_DATA_URL);
    });

    it('LoadUnifiedInboxThreadContextFromMJ collapses 27 duplicate server LinksJSON rows, uses verified ReanchoredLinksJSON labels, and extracts Participants + ChannelIconUrl', async () => {
        const rawLinks = Array.from({ length: 27 }, (_, idx) => ({
            ID: `link-${idx + 1}`,
            TargetEntityID: 'ent-users',
            TargetEntity: 'MJ: Users',
            TargetRecordID: 'user-claire-id',
            TargetDisplayName: idx === 0 ? '' : 'Claire Dubois',
            State: 'Active',
            Confidence: 0.95,
        }));
        const rawReanchored = [
            {
                LinkID: 'link-1',
                TargetDisplayName: 'Claire Dubois',
                Rationale: 'Matched Teams participant email',
                IsConfirmed: true,
            },
        ];

        const provider = {
            CurrentUser: { ID: 'user-alex', Name: 'Alex Morgan', Email: 'alex.morgan@northstar.example' },
            Entities: [{ ID: 'ent-users', Name: 'MJ: Users' }],
            RouteOperation: vi.fn(async () => ({
                Success: true,
                Output: {
                    Found: true,
                    LinksJSON: JSON.stringify(rawLinks),
                    ReanchoredLinksJSON: JSON.stringify(rawReanchored),
                    AudienceRecipientsJSON: JSON.stringify([
                        { Name: 'Matt Johnson', Address: 'matt@northstar.example' },
                        { Name: 'Caitlin Brooks', Address: 'caitlin@northstar.example' },
                    ]),
                    MessagesJSON: '[]',
                    ChannelIconUrl: TEAM_LOGO_DATA_URL,
                    ThreadAvatarUrl: TEAM_LOGO_DATA_URL,
                },
            })),
        } as unknown as IMetadataProvider;

        const ctx = await LoadUnifiedInboxThreadContextFromMJ('thr-mj-dev-core', provider);
        expect(ctx.Available).toBe(true);
        expect(ctx.LinkedEntities).toHaveLength(1);
        expect(ctx.LinkedEntities[0]?.Label).toBe('Claire Dubois');
        expect(ctx.LinkedEntities[0]?.Confirmed).toBe(true);
        expect(ctx.LinkedEntities[0]?.Rationale).toBe('Matched Teams participant email');
        expect(ctx.Participants).toHaveLength(2);
        expect(ctx.ChannelIconUrl).toBe(TEAM_LOGO_DATA_URL);
        expect(ctx.ThreadAvatarUrl).toBe(TEAM_LOGO_DATA_URL);
    });

    it('FormatCompactParticipantSummary formats 27 peers cleanly as "Matt, Caitlin + 25" with 3 stacked avatars', () => {
        const summary = FormatCompactParticipantSummary(build27Participants());
        expect(summary.TotalCount).toBe(27);
        expect(summary.OverflowCount).toBe(25);
        expect(summary.DisplayParticipants).toHaveLength(3);
        expect(summary.SummaryText).toBe('Matt, Caitlin + 25');
    });

    it('MobileInboxThreadDetail collapses 27 duplicate Claire Dubois pills into 1 and caps 12 distinct records to 2 inline pills + Connected (12)', async () => {
        // Case A: 27 duplicate links for the SAME record -> renders 1 pill + Connected (1)
        const duplicateLinks: InboxLinkedEntity[] = Array.from({ length: 27 }, (_, idx) => ({
            LinkID: `dup-${idx}`,
            EntityName: 'MJ: Users',
            RecordID: 'rec-claire',
            Label: 'Claire Dubois',
            SemanticKind: 'entity',
        }));

        let tree!: TestRendererInstance;
        await TestRenderer.act(async () => {
            tree = TestRenderer.create(
                createElement(
                    ThemeProvider,
                    null,
                    createElement(MobileInboxThreadDetail, {
                        Thread: makeThread({ LinkedEntities: duplicateLinks }),
                        InitialMessages: [],
                        OnBack: vi.fn(),
                        OnToggleRead: vi.fn(),
                        OnArchive: vi.fn(),
                    }),
                ),
            );
        });

        expect(tree.root.findAllByProps({ testID: 'inbox-detail-entity-rec-claire' })).toHaveLength(1);
        const dupTrigger = tree.root.findByProps({ testID: 'inbox-detail-connected-sheet-trigger' });
        expect(collectText(dupTrigger)).toBe('Connected (1)');
        tree.unmount();

        // Case B: 12 distinct linked records -> renders ONLY MAX_INLINE_HEADER_LINK_PILLS (2) + "+10 · Connected (12)"
        const twelveDistinct: InboxLinkedEntity[] = Array.from({ length: 12 }, (_, idx) => ({
            LinkID: `distinct-${idx + 1}`,
            EntityName: 'MJ: Contacts',
            RecordID: `rec-${idx + 1}`,
            Label: `Contact ${idx + 1}`,
            SemanticKind: 'entity',
        }));

        await TestRenderer.act(async () => {
            tree = TestRenderer.create(
                createElement(
                    ThemeProvider,
                    null,
                    createElement(MobileInboxThreadDetail, {
                        Thread: makeThread({ LinkedEntities: twelveDistinct }),
                        InitialMessages: [],
                        OnBack: vi.fn(),
                        OnToggleRead: vi.fn(),
                        OnArchive: vi.fn(),
                    }),
                ),
            );
        });

        const renderedEntityPills = twelveDistinct.filter(
            (l) => tree.root.findAllByProps({ testID: `inbox-detail-entity-${l.RecordID}` }).length > 0,
        );
        expect(renderedEntityPills).toHaveLength(MAX_INLINE_HEADER_LINK_PILLS);
        const overflowTrigger = tree.root.findByProps({ testID: 'inbox-detail-connected-sheet-trigger' });
        expect(collectText(overflowTrigger)).toBe('+10 · Connected (12)');
        tree.unmount();
    });

    const simon = { Name: 'Simon', Address: 'simon@example.com' };
    const claire = { Name: 'Claire', Address: 'claire@example.com' };
    const me = { Name: 'Amith', Address: 'amith@example.com' };
    const markedSelf = { ...me, IsSelf: true };
    it.each([
        ['SendGrid', [simon], false, 'thread'],
        ['Outlook', [simon, markedSelf], false, 'thread'],
        ['Gmail', [simon, me], false, 'message'],
        ['Email', [simon, me], false, 'thread'],
        ['Outlook', [simon, markedSelf, claire], true, 'thread'],
        ['Gmail', [simon, me, claire], true, 'thread'],
        ['Email', [simon, claire], true, 'thread'],
        ['Other', [simon, claire], true, 'message'],
        ['Collaboration', [simon, claire], true, 'thread'],
        ['Slack', [simon, claire], true, 'thread'],
        ['Other', [simon, me], true, 'message'],
        ['Collaboration', [simon, me], true, 'thread'],
        ['Calendar', [simon, me], true, 'thread'],
        ['Community', [simon, me], true, 'thread'],
        ['Portal', [simon, me], true, 'thread'],
        ['Ticket', [simon, me], true, 'thread'],
        ['Teams', [simon, markedSelf, claire], true, 'thread'],
        ['Slack', [simon, markedSelf, claire], true, 'thread'],
        ['Email', [simon, me], true, 'pending'],
    ] as const)('%s with %j shows the participant bar: %s (raw source: %s)', async (source, participants, visible, origin) => {
        const thread = MapUnifiedInboxThreadRow({
            ID: 'thread-1',
            ChannelDisplayName: source === 'Other' ? 'Google Chat' : source,
            SourceChannelKind: origin === 'thread' ? source : null,
            IsExternalAudience: true,
        }, { Participants: participants });
        const messages = origin === 'message' ? [MapUnifiedInboxMessageRow({
            ID: 'message-1', ThreadID: thread.ThreadKey, SourceChannelKind: source,
        })] : [];
        let tree!: TestRendererInstance;
        await TestRenderer.act(async () => {
            tree = TestRenderer.create(
                createElement(ThemeProvider, null, createElement(MobileInboxThreadDetail, {
                    Thread: thread,
                    InitialMessages: messages,
                    CurrentUserEmail: ' AMITH@example.com ',
                    OnBack: vi.fn(),
                    OnToggleRead: vi.fn(),
                    OnArchive: vi.fn(),
                })),
            );
        });
        expect(tree.root.findAllByProps({ testID: 'inbox-detail-participants-trigger' }).length > 0).toBe(visible);
        expect(tree.root.findByProps({ testID: 'inbox-detail-external-pill' })).toBeTruthy();
        await TestRenderer.act(() => tree.unmount());
    });

    it('MobileInboxThreadDetail renders compact participant summary ("Matt, Caitlin + 25"), opens Participants sheet on tap, and renders custom Teams icon', async () => {
        const participants = build27Participants();
        let tree!: TestRendererInstance;
        await TestRenderer.act(async () => {
            tree = TestRenderer.create(
                createElement(
                    ThemeProvider,
                    null,
                    createElement(MobileInboxThreadDetail, {
                        Thread: makeThread({
                            Participants: participants,
                            ChannelIconUrl: TEAM_LOGO_DATA_URL,
                            ContainerName: 'Northstar Industrial',
                            SubContainerName: 'Core',
                        }),
                        InitialMessages: [],
                        OnBack: vi.fn(),
                        OnToggleRead: vi.fn(),
                        OnArchive: vi.fn(),
                    }),
                ),
            );
        });

        // Custom Teams icon rendered in header card
        const iconWrap = tree.root.findByProps({ testID: 'inbox-detail-channel-icon' });
        expect(iconWrap).toBeTruthy();

        // Compact participant summary rendered ("Matt, Caitlin + 25")
        const summaryEl = tree.root.findByProps({ testID: 'inbox-detail-participants-summary' });
        expect(collectText(summaryEl)).toBe('Matt, Caitlin + 25');

        // Tapping participant summary opens Participants bottom sheet with all 28 (27 peers + self) rows
        const trigger = tree.root.findByProps({ testID: 'inbox-detail-participants-trigger' });
        await TestRenderer.act(async () => {
            (trigger.props['onPress'] as () => void)();
        });
        const sheet = tree.root.findByProps({ testID: 'mobile-participants-sheet' });
        expect(collectText(sheet)).toContain('Participants (28)');
        expect(tree.root.findAllByProps({ testID: 'participant-row-0' })).toHaveLength(1);
        tree.unmount();
    });

    it('MobileInboxSwipeRow renders custom Teams icon in list row and deduplicates link badge count', async () => {
        const duplicateLinks: InboxLinkedEntity[] = Array.from({ length: 27 }, (_, idx) => ({
            LinkID: `dup-${idx}`,
            EntityName: 'MJ: Users',
            RecordID: 'rec-claire',
            Label: 'Claire Dubois',
        }));

        let tree!: TestRendererInstance;
        await TestRenderer.act(async () => {
            tree = TestRenderer.create(
                createElement(
                    ThemeProvider,
                    null,
                    createElement(MobileInboxSwipeRow, {
                        Thread: makeThread({
                            ChannelIconUrl: TEAM_LOGO_DATA_URL,
                            LinkedEntities: duplicateLinks,
                        }),
                        IsSelected: false,
                        OnOpenThread: vi.fn(),
                        OnToggleRead: vi.fn(),
                        OnSnooze: vi.fn(),
                        OnToggleStar: vi.fn(),
                        OnArchive: vi.fn(),
                        OnOpenConnectedSheet: vi.fn(),
                        OnOpenEntityRecord: vi.fn(),
                    }),
                ),
            );
        });

        expect(tree.root.findByProps({ testID: 'inbox-thread-icon-thr-mj-dev-core' })).toBeTruthy();
        const linksBadge = tree.root.findByProps({ testID: 'inbox-links-count-thr-mj-dev-core' });
        expect(collectText(linksBadge)).toBe('1 link');
        tree.unmount();
    });
});
