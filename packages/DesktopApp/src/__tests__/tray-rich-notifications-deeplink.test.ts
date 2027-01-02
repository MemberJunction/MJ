import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ElectronUpdateHostAdapter } from '../adapters/electron-update-host-adapter.js';
import { KeychainAuthAdapter } from '../adapters/keychain-auth-adapter.js';
import { InMemoryDesktopStateStore } from '../contracts/electron-host.js';
import { DesktopAppShell } from '../main/desktop-app-shell.js';
import {
    DesktopRealtimeMiniBarController,
    type CompanionRecentItem,
} from '../main/desktop-companion-windows.js';
import { RegisterDesktopIpcHandlers } from '../main/ipc-router.js';
import { LocalAssetProtocolHandler } from '../main/local-asset-protocol.js';
import { DesktopDeepLinkRouter, DesktopNotificationManager } from '../main/notifications-and-deeplinks.js';
import { DesktopTrayController, PinnedDesktopWidgetsManager } from '../main/tray-and-pinned-widgets.js';
import {
    FormatTrayNotificationPreview,
    NormalizeTrayNotificationIconClass,
    ProjectCompanionRecentNotification,
    ResolveTrayNotificationBadges,
    ResolveTrayNotificationIcon,
    ResolveTrayNotificationNavigation,
    SanitizeTrayAccentColor,
} from '../main/tray-notification-helpers.js';
import { DESKTOP_IPC_CHANNELS } from '../preload/desktop-preload-bridge.js';
import {
    FakeAutoUpdaterHost,
    FakeBrowserWindowFactory,
    FakeElectronAppHost,
    FakeIpcMainHost,
    FakeNotificationFactory,
    FakeProtocolHost,
    FakeSafeStorageHost,
    FakeScreenHost,
    FakeShellExternalHost,
    FakeTrayHost,
} from './test-fakes.js';

describe('Tray Rich Notifications & Exact Resource Deep-Link Routing', () => {
    describe('Rich notification formatting (icons, accent colors, badges, preview)', () => {
        it('normalizes Font Awesome icons for FA Free and rejects unsafe icon strings', () => {
            expect(NormalizeTrayNotificationIconClass('fa-robot')).toBe('fa-solid fa-robot');
            expect(NormalizeTrayNotificationIconClass('fa-solid fa-comment-dots')).toBe('fa-solid fa-comment-dots');
            expect(NormalizeTrayNotificationIconClass('fa-regular fa-envelope')).toBe('fa-regular fa-envelope');
            expect(NormalizeTrayNotificationIconClass('fa-light fa-shield-halved')).toBe('fa-solid fa-shield-halved');
            expect(NormalizeTrayNotificationIconClass('fa-duotone fa-bell')).toBe('fa-solid fa-bell');
            expect(NormalizeTrayNotificationIconClass('fa-sharp-duotone-solid fa-share-nodes')).toBe(
                'fa-solid fa-share-nodes'
            );
            expect(NormalizeTrayNotificationIconClass('invalid<script>')).toBe('fa-solid fa-bell');
            expect(NormalizeTrayNotificationIconClass(null)).toBe('fa-solid fa-bell');
        });

        it('sanitizes notification type hex accent colors and blocks CSS injection', () => {
            expect(SanitizeTrayAccentColor('#16A34A')).toBe('#16A34A');
            expect(SanitizeTrayAccentColor(' #0af ')).toBe('#0af');
            expect(SanitizeTrayAccentColor('red; background: url(evil)')).toBeNull();
            expect(SanitizeTrayAccentColor('rgb(1,2,3)')).toBeNull();
            expect(SanitizeTrayAccentColor(undefined)).toBeNull();
        });

        it('resolves rich icons from explicit IconClass, ResourceConfiguration, ResourceTypeName, targets, and category', () => {
            expect(
                ResolveTrayNotificationIcon({
                    Id: 'n-1',
                    Kind: 'notification',
                    Title: 'Agent completed',
                    IconClass: 'fa-light fa-robot',
                })
            ).toBe('fa-solid fa-robot');

            expect(
                ResolveTrayNotificationIcon({
                    Id: 'n-2',
                    Kind: 'notification',
                    Title: 'New reply',
                    ResourceConfiguration: JSON.stringify({ type: 'conversation', conversationId: 'conv-1' }),
                })
            ).toBe('fa-solid fa-comments');

            expect(
                ResolveTrayNotificationIcon({
                    Id: 'n-3',
                    Kind: 'notification',
                    Title: 'Routine finished',
                    ResourceConfiguration: JSON.stringify({ type: 'UserRoutine', routineId: 'r-1' }),
                })
            ).toBe('fa-solid fa-clock');

            expect(
                ResolveTrayNotificationIcon({
                    Id: 'n-4',
                    Kind: 'notification',
                    Title: 'Dashboard updated',
                    ResourceTypeName: 'Dashboards',
                })
            ).toBe('fa-solid fa-table-columns');

            expect(
                ResolveTrayNotificationIcon({
                    Id: 'n-5',
                    Kind: 'notification',
                    Title: 'Document shared',
                    CategoryLabel: 'Resource Shared',
                })
            ).toBe('fa-solid fa-share-nodes');

            expect(
                ResolveTrayNotificationIcon({
                    Id: 'n-6',
                    Kind: 'approval',
                    Title: 'Sign-off needed',
                })
            ).toBe('fa-solid fa-check-double');

            expect(
                ResolveTrayNotificationIcon({
                    Id: 'n-7',
                    Kind: 'notification',
                    Title: 'Action required',
                    NeedsAction: true,
                })
            ).toBe('fa-solid fa-circle-exclamation');
        });

        it('builds deduplicated priority, source, channel, and category pills', () => {
            const badges = ResolveTrayNotificationBadges({
                Id: 'n-1',
                Kind: 'notification',
                Title: 'Approval Needed',
                Priority: 'High',
                SourceLabel: 'Sage',
                CategoryLabel: 'Agent Feedback Request',
            });
            expect(badges).toEqual([
                { Label: 'High', Tone: 'danger', IconClass: 'fa-solid fa-arrow-up' },
                { Label: 'Sage', Tone: 'info' },
                { Label: 'Agent Feedback Request', Tone: 'neutral' },
            ]);

            // Deduplicates category matching source or title and falls back to EntityName when no pills exist
            const deduped = ResolveTrayNotificationBadges({
                Id: 'n-2',
                Kind: 'notification',
                Title: 'Resource Shared',
                SourceLabel: 'CRM',
                ChannelLabel: 'crm',
                CategoryLabel: 'Resource Shared',
            });
            expect(deduped).toEqual([{ Label: 'CRM', Tone: 'info' }]);

            const entityFallback = ResolveTrayNotificationBadges({
                Id: 'n-3',
                Kind: 'record',
                Title: 'Acme Corp',
                EntityName: 'Accounts',
            });
            expect(entityFallback).toEqual([{ Label: 'Accounts', Tone: 'neutral' }]);
        });

        it('strips HTML/Markdown formatting and truncates long preview text at word boundaries', () => {
            expect(
                FormatTrayNotificationPreview('<p><strong>Sage</strong> replied in [Q4 Budget](https://mj.local/chat)</p>')
            ).toBe('Sage replied in Q4 Budget');

            const longBody =
                'This is a detailed notification body that describes multiple completed steps across the revenue analytics pipeline and should wrap neatly.';
            const truncated = FormatTrayNotificationPreview(longBody, 64);
            expect(truncated.length).toBeLessThanOrEqual(64);
            expect(truncated.endsWith('…')).toBe(true);
            expect(FormatTrayNotificationPreview('   ')).toBe('');
        });
    });

    describe('Exact target resource deep-link routing', () => {
        it('routes conversation notifications directly to Chat with ConversationId and MessageId instead of Inbox', () => {
            const directItem: CompanionRecentItem = {
                Id: 'notif-conv-1',
                Kind: 'notification',
                Title: 'Sage finished',
                NotificationId: 'notif-conv-1',
                InboxPath: '/app/inbox?notification=notif-conv-1',
                ConversationId: 'conv-42',
                MessageId: 'msg-99',
            };
            expect(ResolveTrayNotificationNavigation(directItem)).toEqual({
                Route: 'chat',
                ConversationId: 'conv-42',
                MessageId: 'msg-99',
                NotificationId: 'notif-conv-1',
            });

            const configItem: CompanionRecentItem = {
                Id: 'notif-conv-2',
                Kind: 'notification',
                Title: 'Mention in conversation',
                NotificationId: 'notif-conv-2',
                InboxPath: '/app/inbox?notification=notif-conv-2',
                ResourceConfiguration: JSON.stringify({
                    type: 'conversation',
                    conversationId: 'conv-77',
                    ConversationDetailID: 'detail-12',
                }),
            };
            expect(ResolveTrayNotificationNavigation(configItem)).toEqual({
                Route: 'chat',
                ConversationId: 'conv-77',
                MessageId: 'detail-12',
                NotificationId: 'notif-conv-2',
            });
        });

        it('routes entity record notifications (direct, ResourceConfiguration, and comment anchors) directly to the record', () => {
            const recordItem: CompanionRecentItem = {
                Id: 'notif-rec-1',
                Kind: 'notification',
                Title: 'Task assigned to you',
                NotificationId: 'notif-rec-1',
                InboxPath: '/app/inbox?notification=notif-rec-1',
                ResourceTypeName: 'Records',
                ResourceRecordId: 'TASK-4092',
                ResourceConfiguration: JSON.stringify({ Entity: 'MJ: Tasks' }),
            };
            expect(ResolveTrayNotificationNavigation(recordItem)).toEqual({
                Route: 'explorer',
                EntityName: 'MJ: Tasks',
                RecordKey: 'TASK-4092',
                NotificationId: 'notif-rec-1',
            });

            const anchoredRecord: CompanionRecentItem = {
                Id: 'notif-rec-2',
                Kind: 'notification',
                Title: 'New comment on Account',
                NotificationId: 'notif-rec-2',
                ResourceTypeName: 'Records',
                ResourceRecordId: 'ACC-7',
                ResourceConfiguration: JSON.stringify({
                    Entity: 'Accounts',
                    conversationId: 'conv-c1',
                    conversationDetailId: 'msg-c9',
                }),
            };
            expect(ResolveTrayNotificationNavigation(anchoredRecord)).toEqual({
                Route: 'explorer',
                EntityName: 'Accounts',
                RecordKey: 'ACC-7',
                WebPath: '/resource/record/Accounts/ACC-7?conversationId=conv-c1&conversationDetailId=msg-c9',
                NotificationId: 'notif-rec-2',
            });
        });

        it('routes dashboards, agent-request approvals, views, artifacts, routines, and mj:// deep links accurately', () => {
            expect(
                ResolveTrayNotificationNavigation({
                    Id: 'notif-dash',
                    Kind: 'notification',
                    Title: 'Executive KPI shared',
                    NotificationId: 'notif-dash',
                    InboxPath: '/app/inbox?notification=notif-dash',
                    ResourceTypeName: 'Dashboards',
                    ResourceRecordId: 'dash-exec-1',
                })
            ).toEqual({
                Route: 'dashboards',
                DashboardId: 'dash-exec-1',
                NotificationId: 'notif-dash',
            });

            expect(
                ResolveTrayNotificationNavigation({
                    Id: 'notif-agent-req',
                    Kind: 'notification',
                    Title: 'Agent needs approval',
                    NotificationId: 'notif-agent-req',
                    NeedsAction: true,
                    InboxPath: '/app/inbox?notification=notif-agent-req',
                    ResourceConfiguration: JSON.stringify({ type: 'agent-request', requestId: 'req-55' }),
                })
            ).toEqual({
                Route: 'explorer',
                AppSlug: 'ai',
                ApprovalId: 'req-55',
                WebPath: '/app/AI/Agent%20Requests?requestId=req-55',
                NotificationId: 'notif-agent-req',
            });

            // Mapped agent-request item carrying BOTH ApprovalId and TargetWebPath MUST preserve ApprovalId
            expect(
                ResolveTrayNotificationNavigation({
                    Id: 'notif-agent-req-mapped',
                    Kind: 'notification',
                    Title: 'Agent needs approval',
                    NotificationId: 'notif-agent-req-mapped',
                    ApprovalId: 'req-9',
                    TargetWebPath: '/app/AI/Agent%20Requests?requestId=req-9',
                    ResourceConfiguration: JSON.stringify({ type: 'agent-request', requestId: 'req-9' }),
                })
            ).toEqual({
                Route: 'explorer',
                AppSlug: 'ai',
                ApprovalId: 'req-9',
                WebPath: '/app/AI/Agent%20Requests?requestId=req-9',
                NotificationId: 'notif-agent-req-mapped',
            });

            // TargetWebPath-only agent-request item also extracts ApprovalId so Explorer invokes OpenApprovalRequest
            expect(
                ResolveTrayNotificationNavigation({
                    Id: 'notif-agent-req-twp-only',
                    Kind: 'notification',
                    Title: 'Agent needs approval',
                    NotificationId: 'notif-agent-req-twp-only',
                    TargetWebPath: '/app/AI/Agent%20Requests?requestId=req-10',
                })
            ).toEqual({
                Route: 'explorer',
                AppSlug: 'ai',
                ApprovalId: 'req-10',
                WebPath: '/app/AI/Agent%20Requests?requestId=req-10',
                NotificationId: 'notif-agent-req-twp-only',
            });

            // Direct approval item and mj://approval deep link route via Agent Requests (never nonexistent MJ: Approvals)
            expect(
                ResolveTrayNotificationNavigation({
                    Id: 'notif-approval-direct',
                    Kind: 'approval',
                    Title: 'Approve deployment',
                    NotificationId: 'notif-approval-direct',
                    ApprovalId: 'req-99',
                })
            ).toEqual({
                Route: 'explorer',
                AppSlug: 'ai',
                ApprovalId: 'req-99',
                WebPath: '/app/AI/Agent%20Requests?requestId=req-99',
                NotificationId: 'notif-approval-direct',
            });

            expect(
                ResolveTrayNotificationNavigation({
                    Id: 'notif-approval-dl',
                    Kind: 'notification',
                    Title: 'Approval deep link',
                    NotificationId: 'notif-approval-dl',
                    DeepLinkUrl: 'mj://approval/req-108',
                })
            ).toEqual({
                Route: 'explorer',
                AppSlug: 'ai',
                ApprovalId: 'req-108',
                WebPath: '/app/AI/Agent%20Requests?requestId=req-108',
                NotificationId: 'notif-approval-dl',
            });

            expect(
                ResolveTrayNotificationNavigation({
                    Id: 'notif-view',
                    Kind: 'notification',
                    Title: 'Shared View',
                    NotificationId: 'notif-view',
                    ResourceTypeName: 'User Views',
                    ResourceRecordId: 'view-9',
                })
            ).toEqual({
                Route: 'explorer',
                WebPath: '/resource/view/view-9',
                NotificationId: 'notif-view',
            });

            expect(
                ResolveTrayNotificationNavigation({
                    Id: 'notif-routine',
                    Kind: 'notification',
                    Title: 'Morning brief ready',
                    NotificationId: 'notif-routine',
                    ResourceConfiguration: JSON.stringify({ type: 'UserRoutine', routineId: 'rt-1' }),
                })
            ).toEqual({
                Route: 'explorer',
                AppSlug: 'routines',
                WebPath: '/app/Routines/My%20Routines?routine=rt-1',
                NotificationId: 'notif-routine',
            });

            expect(
                ResolveTrayNotificationNavigation({
                    Id: 'notif-deeplink',
                    Kind: 'notification',
                    Title: 'Open record via mj://',
                    NotificationId: 'notif-deeplink',
                    DeepLinkUrl: 'mj://record/MJ%3A%20Projects/PROJ-8',
                })
            ).toEqual({
                Route: 'explorer',
                EntityName: 'MJ: Projects',
                RecordKey: 'PROJ-8',
                NotificationId: 'notif-deeplink',
            });
        });

        it('gives specialized handlers (Artifacts, Meetings, Views, Queries, Routines, Inbox Threads) precedence over generic entity record routing', () => {
            // Artifact item carrying BOTH ResourceTypeName and EntityName ('MJ: Artifacts') MUST open /resource/artifact/...
            expect(
                ResolveTrayNotificationNavigation({
                    Id: 'notif-art-1',
                    Kind: 'notification',
                    Title: 'Comment on Q4 Brief',
                    NotificationId: 'notif-art-1',
                    EntityName: 'MJ: Artifacts',
                    RecordKey: 'art-42',
                    ResourceTypeName: 'Artifacts',
                    ResourceRecordId: 'art-42',
                    ResourceConfiguration: JSON.stringify({
                        conversationId: 'conv-art-1',
                        conversationDetailId: 'msg-art-9',
                    }),
                })
            ).toEqual({
                Route: 'explorer',
                WebPath: '/resource/artifact/art-42?conversationId=conv-art-1&conversationDetailId=msg-art-9',
                NotificationId: 'notif-art-1',
            });

            // Meeting item carrying BOTH ResourceTypeName ('Meetings') / EntityName ('MJ: Meetings') and RecordKey MUST open Meet Meetings
            expect(
                ResolveTrayNotificationNavigation({
                    Id: 'notif-mtg-1',
                    Kind: 'notification',
                    Title: 'Design Review Invitation',
                    NotificationId: 'notif-mtg-1',
                    EntityName: 'MJ: Meetings',
                    RecordKey: 'mtg-9',
                    ResourceTypeName: 'Meetings',
                    ResourceRecordId: 'mtg-9',
                    ResourceConfiguration: JSON.stringify({ type: 'meeting-invitation', meetingId: 'mtg-9' }),
                })
            ).toEqual({
                Route: 'explorer',
                AppSlug: 'meet',
                WebPath: '/app/Meet/Meetings?meetingId=mtg-9',
                NotificationId: 'notif-mtg-1',
            });

            // Meeting with only ResourceTypeName: 'MJ: Meetings' (no type: 'meeting') still routes to Meet Meetings
            expect(
                ResolveTrayNotificationNavigation({
                    Id: 'notif-mtg-2',
                    Kind: 'notification',
                    Title: 'Quarterly Sync',
                    NotificationId: 'notif-mtg-2',
                    ResourceTypeName: 'MJ: Meetings',
                    ResourceRecordId: 'mtg-11',
                })
            ).toEqual({
                Route: 'explorer',
                AppSlug: 'meet',
                WebPath: '/app/Meet/Meetings?meetingId=mtg-11',
                NotificationId: 'notif-mtg-2',
            });

            // Record item whose EntityName was erroneously set to generic 'Records' still resolves configured Entity + comment anchors
            expect(
                ResolveTrayNotificationNavigation({
                    Id: 'notif-rec-generic-label',
                    Kind: 'notification',
                    Title: 'Comment on Account',
                    NotificationId: 'notif-rec-generic-label',
                    EntityName: 'Records',
                    RecordKey: 'ACC-9',
                    ResourceTypeName: 'Records',
                    ResourceRecordId: 'ACC-9',
                    ResourceConfiguration: JSON.stringify({
                        Entity: 'Accounts',
                        conversationId: 'conv-1',
                        conversationDetailId: 'msg-2',
                    }),
                })
            ).toEqual({
                Route: 'explorer',
                EntityName: 'Accounts',
                RecordKey: 'ACC-9',
                WebPath: '/resource/record/Accounts/ACC-9?conversationId=conv-1&conversationDetailId=msg-2',
                NotificationId: 'notif-rec-generic-label',
            });

            // User View, Query, User Routine, and Inbox Thread carrying EntityName + RecordKey still route to specialized surfaces
            expect(
                ResolveTrayNotificationNavigation({
                    Id: 'notif-view-prec',
                    Kind: 'notification',
                    Title: 'Shared View',
                    NotificationId: 'notif-view-prec',
                    EntityName: 'MJ: User Views',
                    RecordKey: 'view-5',
                })
            ).toEqual({
                Route: 'explorer',
                WebPath: '/resource/view/view-5',
                NotificationId: 'notif-view-prec',
            });

            expect(
                ResolveTrayNotificationNavigation({
                    Id: 'notif-query-prec',
                    Kind: 'notification',
                    Title: 'Shared Query',
                    NotificationId: 'notif-query-prec',
                    EntityName: 'MJ: Queries',
                    RecordKey: 'q-3',
                })
            ).toEqual({
                Route: 'explorer',
                WebPath: '/resource/query/q-3',
                NotificationId: 'notif-query-prec',
            });

            expect(
                ResolveTrayNotificationNavigation({
                    Id: 'notif-routine-prec',
                    Kind: 'notification',
                    Title: 'Routine completed',
                    NotificationId: 'notif-routine-prec',
                    EntityName: 'MJ: User Routines',
                    RecordKey: 'rt-2',
                })
            ).toEqual({
                Route: 'explorer',
                AppSlug: 'routines',
                WebPath: '/app/Routines/My%20Routines?routine=rt-2',
                NotificationId: 'notif-routine-prec',
            });

            expect(
                ResolveTrayNotificationNavigation({
                    Id: 'notif-inbox-thread-prec',
                    Kind: 'notification',
                    Title: 'Inbox Thread',
                    NotificationId: 'notif-inbox-thread-prec',
                    EntityName: 'MJ: Inbox Threads',
                    RecordKey: 'thr-5',
                })
            ).toEqual({
                Route: 'explorer',
                AppSlug: 'inbox',
                InboxThreadKey: 'thr-5',
                WebPath: '/app/inbox?thread=thr-5',
                NotificationId: 'notif-inbox-thread-prec',
            });
        });

        it('routes Inbox Thread items via ?thread= (and optional &message=) and falls back to Inbox ONLY when no specific resource exists', () => {
            expect(
                ResolveTrayNotificationNavigation({
                    Id: 'notif-thread',
                    Kind: 'thread',
                    Title: 'Enterprise Renewal Thread',
                    NotificationId: 'notif-thread',
                    InboxThreadKey: 'thread-abc-123',
                })
            ).toEqual({
                Route: 'explorer',
                AppSlug: 'inbox',
                InboxThreadKey: 'thread-abc-123',
                WebPath: '/app/inbox?thread=thread-abc-123',
                NotificationId: 'notif-thread',
            });

            // Thread + specific MessageId encodes both ?thread= and &message=
            expect(
                ResolveTrayNotificationNavigation({
                    Id: 'notif-thread-msg',
                    Kind: 'notification',
                    Title: 'Reply in thread',
                    NotificationId: 'notif-thread-msg',
                    InboxThreadKey: 'thread-abc-123',
                    MessageId: 'msg-456',
                })
            ).toEqual({
                Route: 'explorer',
                AppSlug: 'inbox',
                InboxThreadKey: 'thread-abc-123',
                MessageId: 'msg-456',
                WebPath: '/app/inbox?thread=thread-abc-123&message=msg-456',
                NotificationId: 'notif-thread-msg',
            });

            // mj://inbox/<threadKey> deep link uses ?thread=<threadKey>
            expect(
                ResolveTrayNotificationNavigation({
                    Id: 'notif-thread-dl',
                    Kind: 'notification',
                    Title: 'Inbox deep link',
                    NotificationId: 'notif-thread-dl',
                    DeepLinkUrl: 'mj://inbox/thread-77',
                })
            ).toEqual({
                Route: 'explorer',
                AppSlug: 'inbox',
                InboxThreadKey: 'thread-77',
                WebPath: '/app/inbox?thread=thread-77',
                NotificationId: 'notif-thread-dl',
            });

            // Explicit TargetWebPath with ?thread= is treated as a specific target (NOT discarded as generic inbox fallback)
            expect(
                ResolveTrayNotificationNavigation({
                    Id: 'notif-thread-twp',
                    Kind: 'notification',
                    Title: 'Direct thread target',
                    NotificationId: 'notif-thread-twp',
                    TargetWebPath: '/app/inbox?thread=thread-88',
                })
            ).toEqual({
                Route: 'explorer',
                WebPath: '/app/inbox?thread=thread-88',
                NotificationId: 'notif-thread-twp',
            });

            // Generic notification with no specific resource target falls back to Inbox notification detail
            expect(
                ResolveTrayNotificationNavigation({
                    Id: 'notif-generic',
                    Kind: 'notification',
                    Title: 'Welcome to MemberJunction',
                    NotificationId: 'notif-generic',
                    InboxPath: '/app/inbox?notification=notif-generic',
                })
            ).toEqual({
                Route: 'explorer',
                AppSlug: 'inbox',
                WebPath: '/app/inbox?notification=notif-generic',
                NotificationId: 'notif-generic',
            });

            // Rejects unsafe TargetWebPath and falls back safely to Inbox
            expect(
                ResolveTrayNotificationNavigation({
                    Id: 'notif-unsafe',
                    Kind: 'notification',
                    Title: 'Untrusted target',
                    NotificationId: 'notif-unsafe',
                    TargetWebPath: '//evil.example/phish',
                })
            ).toEqual({
                Route: 'explorer',
                AppSlug: 'inbox',
                NotificationId: 'notif-unsafe',
                WebPath: '/app/inbox?notification=notif-unsafe',
            });
        });

        it('preserves all rich metadata and routing fields in ProjectCompanionRecentNotification for bundled renderer summary projection', () => {
            const richItem: CompanionRecentItem = {
                Id: 'n-rich-1',
                Kind: 'notification',
                Title: 'Agent completed review',
                Subtitle: 'See attached artifact',
                EntityName: 'Accounts',
                RecordKey: 'ACC-1',
                ConversationId: 'conv-1',
                MessageId: 'msg-1',
                DashboardId: 'dash-1',
                ApprovalId: 'req-1',
                AppSlug: 'ai',
                InboxThreadKey: 'thr-1',
                DeepLinkUrl: 'mj://record/Accounts/ACC-1',
                NotificationId: 'n-rich-1',
                NeedsAction: true,
                Priority: 'High',
                IsUnread: true,
                CreatedAt: '2027-01-02T11:00:00.000Z',
                InboxPath: '/app/inbox?notification=n-rich-1',
                TargetWebPath: '/resource/artifact/art-1',
                IconClass: 'fa-solid fa-robot',
                AccentColor: '#2563EB',
                CategoryLabel: 'Agent Completion',
                SourceLabel: 'Sage',
                ChannelLabel: 'Email',
                ResourceTypeId: 'rt-1',
                ResourceTypeName: 'Artifacts',
                ResourceRecordId: 'art-1',
                ResourceConfiguration: JSON.stringify({ type: 'agent-request', requestId: 'req-1' }),
            };

            expect(ProjectCompanionRecentNotification(richItem)).toEqual(richItem);
        });
    });

    describe('IPC + DesktopAppShell end-to-end focus and exact resource navigation', () => {
        it('mirrors rich notification metadata through IPC and focuses the main window on exact resource targets (never hijacking to Inbox)', async () => {
            const appHost = new FakeElectronAppHost('darwin', '6.3.0-edge.8');
            const windowFactory = new FakeBrowserWindowFactory();
            const screenHost = new FakeScreenHost();
            const protocolHost = new FakeProtocolHost();
            const assetProtocol = new LocalAssetProtocolHandler();
            const stateStore = new InMemoryDesktopStateStore();
            const ipcMain = new FakeIpcMainHost();
            const trayHost = new FakeTrayHost();

            const miniBar = new DesktopRealtimeMiniBarController({
                WindowFactory: windowFactory,
                ScreenHost: screenHost,
            });
            const tray = new DesktopTrayController({
                TrayHost: trayHost,
                WindowFactory: windowFactory,
                ScreenHost: screenHost,
            });
            const pinnedWidgets = new PinnedDesktopWidgetsManager({
                WindowFactory: windowFactory,
                ScreenHost: screenHost,
                StateStore: stateStore,
            });
            const authAdapter = new KeychainAuthAdapter({
                SafeStorage: new FakeSafeStorageHost(true),
                StateStore: stateStore,
            });
            const updateAdapter = new ElectronUpdateHostAdapter({
                AutoUpdater: new FakeAutoUpdaterHost(),
                AppHost: appHost,
                StateStore: stateStore,
            });
            const notificationManager = new DesktopNotificationManager({
                NotificationFactory: new FakeNotificationFactory(),
                AppHost: appHost,
            });
            const deepLinkRouter = new DesktopDeepLinkRouter({
                AppHost: appHost,
                ShellExternalHost: new FakeShellExternalHost(),
                OnRoute: () => undefined,
            });
            const shell = new DesktopAppShell({
                AppHost: appHost,
                WindowFactory: windowFactory,
                ScreenHost: screenHost,
                ProtocolHost: protocolHost,
                AssetProtocol: assetProtocol,
                TrayController: tray,
                PinnedWidgetsManager: pinnedWidgets,
                MiniBarController: miniBar,
                NotificationManager: notificationManager,
                DeepLinkRouter: deepLinkRouter,
            });
            await shell.Start();

            const router = RegisterDesktopIpcHandlers({
                IpcMain: ipcMain,
                AppShell: shell,
                AuthAdapter: authAdapter,
                UpdateAdapter: updateAdapter,
                NotificationManager: notificationManager,
                DeepLinkRouter: deepLinkRouter,
                TrayController: tray,
                PinnedWidgetsManager: pinnedWidgets,
                MiniBarController: miniBar,
            });

            const richItems: readonly CompanionRecentItem[] = [
                {
                    Id: 'n-chat',
                    Kind: 'notification',
                    Title: 'Sage replied',
                    Subtitle: 'Completed Q4 forecast analysis',
                    NotificationId: 'n-chat',
                    InboxPath: '/app/inbox?notification=n-chat',
                    ConversationId: 'conv-101',
                    MessageId: 'msg-505',
                    IconClass: 'fa-solid fa-robot',
                    AccentColor: '#2563EB',
                    CategoryLabel: 'Agent Completion',
                    SourceLabel: 'Sage',
                    Priority: 'Normal',
                    IsUnread: true,
                    CreatedAt: '2027-01-02T10:55:00.000Z',
                },
                {
                    Id: 'n-record',
                    Kind: 'notification',
                    Title: 'Enterprise Deal shared',
                    Subtitle: 'Alex granted Edit access',
                    NotificationId: 'n-record',
                    InboxPath: '/app/inbox?notification=n-record',
                    EntityName: 'Opportunities',
                    RecordKey: 'OPP-88',
                    IconClass: 'fa-solid fa-share-nodes',
                    AccentColor: '#16A34A',
                    CategoryLabel: 'Resource Shared',
                    SourceLabel: 'CRM',
                    Priority: 'High',
                    NeedsAction: true,
                    IsUnread: true,
                    CreatedAt: '2027-01-02T10:50:00.000Z',
                },
                {
                    Id: 'n-thread',
                    Kind: 'thread',
                    Title: 'Board deck feedback',
                    NotificationId: 'n-thread',
                    InboxThreadKey: 'thread-board-9',
                    ChannelLabel: 'Email',
                    IsUnread: true,
                },
                {
                    Id: 'n-fallback',
                    Kind: 'notification',
                    Title: 'System maintenance notice',
                    NotificationId: 'n-fallback',
                    InboxPath: '/app/inbox?notification=n-fallback',
                    CategoryLabel: 'System',
                    IsUnread: false,
                },
            ];

            await router.InvokeChannel(DESKTOP_IPC_CHANNELS.CompanionUpdateSummary, {
                ConnectionStatus: 'connected',
                RecentNotifications: richItems.map((item) => ({ ...item })),
                UnreadNotificationCount: 3,
            });

            // Verify rich metadata survives IPC serialization intact
            const state = (await router.InvokeChannel(DESKTOP_IPC_CHANNELS.CompanionGetState)) as {
                Summary: { RecentNotifications: CompanionRecentItem[] };
            };
            expect(state.Summary.RecentNotifications).toHaveLength(4);
            expect(state.Summary.RecentNotifications[0]).toMatchObject({
                Id: 'n-chat',
                IconClass: 'fa-solid fa-robot',
                AccentColor: '#2563EB',
                CategoryLabel: 'Agent Completion',
                SourceLabel: 'Sage',
                ConversationId: 'conv-101',
                MessageId: 'msg-505',
            });

            // Hide and unfocus main window first to prove tray click shows & focuses it
            const mainWin = shell.MainWindow!;
            mainWin.Focused = false;
            mainWin.Hide();
            expect(mainWin.IsVisible()).toBe(false);
            expect(mainWin.Focused).toBe(false);

            // 1. Clicking conversation notification focuses main window and navigates directly to chat + messageId
            await router.InvokeChannel(
                DESKTOP_IPC_CHANNELS.CompanionSubmitQuickSummon,
                { ...ResolveTrayNotificationNavigation(richItems[0]!) }
            );
            expect(mainWin.IsVisible()).toBe(true);
            expect(mainWin.Focused).toBe(true);
            expect(shell.CurrentNavigation).toMatchObject({
                Route: 'chat',
                ChatConversationId: 'conv-101',
                MessageId: 'msg-505',
                NotificationId: 'n-chat',
            });
            expect(shell.CurrentNavigation.WebPath).toBeUndefined();

            // 2. Clicking record notification navigates directly to EntityName + RecordKey (NOT /app/inbox)
            await router.InvokeChannel(
                DESKTOP_IPC_CHANNELS.CompanionSubmitQuickSummon,
                { ...ResolveTrayNotificationNavigation(richItems[1]!) }
            );
            expect(shell.CurrentNavigation).toMatchObject({
                Route: 'explorer',
                EntityName: 'Opportunities',
                RecordKey: 'OPP-88',
                NotificationId: 'n-record',
            });
            expect(shell.CurrentNavigation.AppSlug).toBeUndefined();

            // 2b. Anchored record notification preserves WebPath + comment anchor query params through SubmitQuickSummon
            const anchoredRecordItem: CompanionRecentItem = {
                Id: 'n-anchored-rec',
                Kind: 'notification',
                Title: 'Comment on Account',
                NotificationId: 'n-anchored-rec',
                ResourceTypeName: 'Records',
                ResourceRecordId: 'ACC-7',
                ResourceConfiguration: JSON.stringify({
                    Entity: 'Accounts',
                    conversationId: 'conv-c1',
                    conversationDetailId: 'msg-c9',
                    anchorType: 'field',
                    anchorKey: 'Description',
                }),
            };
            await router.InvokeChannel(
                DESKTOP_IPC_CHANNELS.CompanionSubmitQuickSummon,
                { ...ResolveTrayNotificationNavigation(anchoredRecordItem) }
            );
            expect(shell.CurrentNavigation).toMatchObject({
                Route: 'explorer',
                EntityName: 'Accounts',
                RecordKey: 'ACC-7',
                WebPath: '/resource/record/Accounts/ACC-7?conversationId=conv-c1&conversationDetailId=msg-c9&anchorType=field&anchorKey=Description',
                NotificationId: 'n-anchored-rec',
            });

            // 2c. Approval notification & mj://approval deep link route via Agent Requests (never nonexistent MJ: Approvals)
            await router.InvokeChannel(
                DESKTOP_IPC_CHANNELS.CompanionSubmitQuickSummon,
                {
                    ...ResolveTrayNotificationNavigation({
                        Id: 'n-appr-1',
                        Kind: 'approval',
                        Title: 'Approve agent run',
                        NotificationId: 'n-appr-1',
                        ApprovalId: 'req-77',
                    }),
                }
            );
            expect(shell.CurrentNavigation).toMatchObject({
                Route: 'explorer',
                AppSlug: 'ai',
                ApprovalId: 'req-77',
                WebPath: '/app/AI/Agent%20Requests?requestId=req-77',
                NotificationId: 'n-appr-1',
            });
            expect(shell.CurrentNavigation.EntityName).not.toBe('MJ: Approvals');

            await shell.HandleDeepLink({
                Kind: 'approval',
                RawUrl: 'mj://approval/req-88',
                ApprovalId: 'req-88',
            });
            expect(shell.CurrentNavigation).toMatchObject({
                Route: 'explorer',
                AppSlug: 'ai',
                ApprovalId: 'req-88',
                EntityName: 'MJ: AI Agent Requests',
                RecordKey: 'req-88',
                WebPath: '/app/AI/Agent%20Requests?requestId=req-88',
            });

            // 3. Clicking inbox thread notification navigates directly to /app/inbox?thread=<id>
            await router.InvokeChannel(
                DESKTOP_IPC_CHANNELS.CompanionSubmitQuickSummon,
                { ...ResolveTrayNotificationNavigation(richItems[2]!) }
            );
            expect(shell.CurrentNavigation).toMatchObject({
                Route: 'explorer',
                AppSlug: 'inbox',
                InboxThreadKey: 'thread-board-9',
                WebPath: '/app/inbox?thread=thread-board-9',
            });

            // 3b. OpenInbox with thread + message + notification builds exact query params
            await shell.OpenInbox('thread-board-9', 'n-thread', 'msg-31');
            expect(shell.CurrentNavigation).toMatchObject({
                Route: 'explorer',
                AppSlug: 'inbox',
                InboxThreadKey: 'thread-board-9',
                MessageId: 'msg-31',
                NotificationId: 'n-thread',
                WebPath: '/app/inbox?thread=thread-board-9&message=msg-31&notification=n-thread',
            });

            // 4. Clicking notification without a specific resource falls back cleanly to Inbox
            await router.InvokeChannel(
                DESKTOP_IPC_CHANNELS.CompanionSubmitQuickSummon,
                { ...ResolveTrayNotificationNavigation(richItems[3]!) }
            );
            expect(shell.CurrentNavigation).toMatchObject({
                Route: 'explorer',
                AppSlug: 'inbox',
                WebPath: '/app/inbox?notification=n-fallback',
                NotificationId: 'n-fallback',
            });

            router.Dispose();
            shell.Dispose();
        });

        it('wires rich icon badge tokens, source/category pills, exact resource routing, Open Inbox footer, and bundled renderer rich projection', () => {
            const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
            const popoverSrc = readFileSync(
                resolve(pkgRoot, 'renderer-app', 'app', 'desktop-tray-popover.component.ts'),
                'utf8'
            );
            const shellAppSrc = readFileSync(
                resolve(pkgRoot, 'renderer-app', 'app', 'desktop-shell-app.component.ts'),
                'utf8'
            );

            expect(popoverSrc).toContain('[class]="GetItemIcon(item)"');
            expect(popoverSrc).toContain('[style.--mj-notif-type-color]="GetAccentColor(item)"');
            expect(popoverSrc).toContain('data-testid="tray-item-badges"');
            expect(popoverSrc).toContain('FormatPreview(item.Subtitle)');
            expect(popoverSrc).toContain('ResolveTrayNotificationNavigation(item)');
            expect(popoverSrc).toContain('data-testid="tray-inbox-btn"');
            expect(popoverSrc).toContain('<span>Open Inbox</span>');
            expect(shellAppSrc).toContain('ProjectCompanionRecentNotification');
        });
    });
});
