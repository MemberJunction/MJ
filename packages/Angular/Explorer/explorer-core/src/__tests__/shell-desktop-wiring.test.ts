import '@angular/compiler';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BehaviorSubject, Subject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import type {
  DesktopBridgePlatform,
  DesktopBridgeUpdateSnapshot,
  DesktopShellMenuAction,
  DesktopShellNavigateEvent,
} from '@memberjunction/ng-auth-services';
import type { MeetActiveSessionSnapshot } from '@memberjunction/ng-base-application';
import { CompositeKey } from '@memberjunction/core';
import { UserInfoEngine, type MJUserNotificationEntity } from '@memberjunction/core-entities';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { GraphQLDataProvider } from '@memberjunction/graphql-dataprovider';
import {
  BuildDesktopDeepLinkDedupKey,
  BuildDesktopMainNavigateDedupKey,
  DESKTOP_TEAROFF_TITLEBAR_OVERLAY_HEIGHT_PX,
  DESKTOP_TITLEBAR_OVERLAY_HEIGHT_PX,
  DispatchDesktopDeepLinkIntent,
  DispatchDesktopMainNavigateEvent,
  DispatchDesktopMenuAction,
  MapMeetSessionToMiniBarPatch,
  MapUserNotificationsToCompanionItems,
  NormalizeCssColorForTitleBarOverlay,
  ResolveDesktopCompanionBrandName,
  ResolveDesktopCompanionServerUrl,
  ResolveDesktopCurrentTabRelativePath,
  ResolveDesktopTitleBarOverlayTheme,
  ResolveDesktopUpdateReadyVersion,
  ShellComponent,
  type DesktopMenuActionTargets,
  type DesktopNavigationDispatchTargets,
} from '../lib/shell/shell.component';
import { TabContainerComponent } from '../lib/shell/components/tabs/tab-container.component';
import type {
  DesktopTitleBarInsets,
  ParsedExplorerDesktopDeepLink,
} from '../lib/services/desktop-shell-integration.service';

function createNavTargets(): {
  targets: DesktopNavigationDispatchTargets;
  openChat: ReturnType<typeof vi.fn>;
  openDashboard: ReturnType<typeof vi.fn>;
  tearOffDashboard: ReturnType<typeof vi.fn>;
  openEntityRecord: ReturnType<typeof vi.fn>;
  switchAppBySlug: ReturnType<typeof vi.fn>;
  navigateByUrl: ReturnType<typeof vi.fn>;
  openApprovalRequest: ReturnType<typeof vi.fn>;
} {
  const openChat = vi.fn(async () => true);
  const openDashboard = vi.fn();
  const tearOffDashboard = vi.fn(async () => true);
  const openEntityRecord = vi.fn(() => true);
  const switchAppBySlug = vi.fn(async () => true);
  const navigateByUrl = vi.fn(async () => true);
  const openApprovalRequest = vi.fn(async () => true);
  return {
    targets: {
      OpenChat: openChat,
      OpenDashboard: openDashboard,
      TearOffDashboard: tearOffDashboard,
      OpenEntityRecord: openEntityRecord,
      SwitchAppBySlug: switchAppBySlug,
      NavigateByUrl: navigateByUrl,
      OpenApprovalRequest: openApprovalRequest,
    },
    openChat,
    openDashboard,
    tearOffDashboard,
    openEntityRecord,
    switchAppBySlug,
    navigateByUrl,
    openApprovalRequest,
  };
}

function createMenuTargets(): {
  targets: DesktopMenuActionTargets;
  closeActiveTab: ReturnType<typeof vi.fn>;
  reopenLastClosedTab: ReturnType<typeof vi.fn>;
  openOmnibar: ReturnType<typeof vi.fn>;
  navigateBack: ReturnType<typeof vi.fn>;
  navigateForward: ReturnType<typeof vi.fn>;
  tearOffActiveTab: ReturnType<typeof vi.fn>;
  switchWorkspace: ReturnType<typeof vi.fn>;
  manageWorkspaces: ReturnType<typeof vi.fn>;
  checkForUpdates: ReturnType<typeof vi.fn>;
} {
  const closeActiveTab = vi.fn(() => true);
  const reopenLastClosedTab = vi.fn(() => true);
  const openOmnibar = vi.fn();
  const navigateBack = vi.fn();
  const navigateForward = vi.fn();
  const tearOffActiveTab = vi.fn(async () => true);
  const switchWorkspace = vi.fn(async () => true);
  const manageWorkspaces = vi.fn(async () => true);
  const checkForUpdates = vi.fn(async () => null);
  return {
    targets: {
      CloseActiveTab: closeActiveTab,
      ReopenLastClosedTab: reopenLastClosedTab,
      OpenOmnibar: openOmnibar,
      NavigateBack: navigateBack,
      NavigateForward: navigateForward,
      TearOffActiveTab: tearOffActiveTab,
      SwitchWorkspace: switchWorkspace,
      ManageWorkspaces: manageWorkspaces,
      CheckForUpdates: checkForUpdates,
    },
    closeActiveTab,
    reopenLastClosedTab,
    openOmnibar,
    navigateBack,
    navigateForward,
    tearOffActiveTab,
    switchWorkspace,
    manageWorkspaces,
    checkForUpdates,
  };
}

describe('ShellComponent desktop wiring helpers', () => {
  describe('NormalizeCssColorForTitleBarOverlay', () => {
    it('accepts hex colors and transparent', () => {
      expect(NormalizeCssColorForTitleBarOverlay(' #FFF ')).toBe('#fff');
      expect(NormalizeCssColorForTitleBarOverlay('#1A2B3C')).toBe('#1a2b3c');
      expect(NormalizeCssColorForTitleBarOverlay('#10141c80')).toBe('#10141c80');
      expect(NormalizeCssColorForTitleBarOverlay('transparent')).toBe('transparent');
    });

    it('converts rgb() and rgba() strings into valid hex colors for Electron IPC', () => {
      expect(NormalizeCssColorForTitleBarOverlay('rgb(255, 255, 255)')).toBe('#ffffff');
      expect(NormalizeCssColorForTitleBarOverlay('rgb(16, 20, 28)')).toBe('#10141c');
      expect(NormalizeCssColorForTitleBarOverlay('rgba(16, 20, 28, 0.5)')).toBe('#10141c80');
      expect(NormalizeCssColorForTitleBarOverlay('rgb(16 20 28 / 100%)')).toBe('#10141c');
    });

    it('rejects empty, nullish, or unsupported color expressions', () => {
      expect(NormalizeCssColorForTitleBarOverlay(null)).toBeNull();
      expect(NormalizeCssColorForTitleBarOverlay(undefined)).toBeNull();
      expect(NormalizeCssColorForTitleBarOverlay('')).toBeNull();
      expect(NormalizeCssColorForTitleBarOverlay('hsl(200, 50%, 50%)')).toBeNull();
      expect(NormalizeCssColorForTitleBarOverlay('javascript:alert(1)')).toBeNull();
    });
  });

  describe('ResolveDesktopTitleBarOverlayTheme', () => {
    it('reads --mj-bg-surface and --mj-text-primary tokens with default and custom heights', () => {
      const style = {
        getPropertyValue: (prop: string): string => {
          if (prop === '--mj-bg-surface') return 'rgb(255, 255, 255)';
          if (prop === '--mj-text-primary') return '#1e293b';
          return '';
        },
      };

      expect(ResolveDesktopTitleBarOverlayTheme(style)).toEqual({
        Color: '#ffffff',
        SymbolColor: '#1e293b',
        Height: DESKTOP_TITLEBAR_OVERLAY_HEIGHT_PX,
      });

      expect(ResolveDesktopTitleBarOverlayTheme(style, DESKTOP_TEAROFF_TITLEBAR_OVERLAY_HEIGHT_PX)).toEqual({
        Color: '#ffffff',
        SymbolColor: '#1e293b',
        Height: DESKTOP_TEAROFF_TITLEBAR_OVERLAY_HEIGHT_PX,
      });
    });

    it('returns null when computed tokens are missing', () => {
      expect(ResolveDesktopTitleBarOverlayTheme(null)).toBeNull();
      expect(
        ResolveDesktopTitleBarOverlayTheme({
          getPropertyValue: () => '',
        })
      ).toBeNull();
    });
  });

  describe('ResolveDesktopUpdateReadyVersion', () => {
    it('returns targetVersion when status is ready-to-apply, with safe fallbacks', () => {
      expect(
        ResolveDesktopUpdateReadyVersion({
          status: 'ready-to-apply',
          currentVersion: '6.3.0',
          targetVersion: '6.3.1',
        })
      ).toBe('6.3.1');

      expect(
        ResolveDesktopUpdateReadyVersion({
          status: 'ready-to-apply',
          currentVersion: '6.3.0',
        })
      ).toBe('6.3.0');

      expect(
        ResolveDesktopUpdateReadyVersion({
          status: 'ready-to-apply',
          currentVersion: '',
        })
      ).toBe('latest');
    });

    it('returns null for non-ready statuses or nullish snapshots', () => {
      const statuses: Array<DesktopBridgeUpdateSnapshot['status']> = [
        'idle',
        'checking',
        'downloading',
        'store-upgrade-required',
      ];
      for (const status of statuses) {
        expect(
          ResolveDesktopUpdateReadyVersion({
            status,
            currentVersion: '6.3.0',
            targetVersion: '6.3.1',
          })
        ).toBeNull();
      }
      expect(ResolveDesktopUpdateReadyVersion(null)).toBeNull();
    });
  });

  describe('MapMeetSessionToMiniBarPatch', () => {
    it('maps null session to disconnected mini-bar patch', () => {
      expect(MapMeetSessionToMiniBarPatch(null)).toEqual({
        Active: false,
        Status: 'disconnected',
        MicrophoneEnabled: false,
        CameraEnabled: false,
        ScreenShareEnabled: false,
      });
    });

    it('maps active session and omits ActiveSpeakerName when null so IPC string validation passes', () => {
      const baseSession: MeetActiveSessionSnapshot = {
        SessionId: 'sess-1',
        RoomName: 'mj-room-1',
        MeetingId: 'mtg-1',
        Title: 'Standup',
        SourceDriverClass: 'MeetingsResource',
        StartedAt: 1_700_000_000_000,
        MicrophoneEnabled: true,
        CameraEnabled: false,
        ScreenShareEnabled: true,
        ActiveSpeakerName: null,
        ParticipantCount: 3,
        PreviewVideoStream: null,
        DocumentPipOpen: false,
      };

      const withoutSpeaker = MapMeetSessionToMiniBarPatch(baseSession);
      expect(withoutSpeaker).toEqual({
        Active: true,
        Status: 'connected',
        RoomName: 'mj-room-1',
        MicrophoneEnabled: true,
        CameraEnabled: false,
        ScreenShareEnabled: true,
        StartedAtEpochMs: 1_700_000_000_000,
      });
      expect('ActiveSpeakerName' in withoutSpeaker).toBe(false);

      const withSpeaker = MapMeetSessionToMiniBarPatch({
        ...baseSession,
        ActiveSpeakerName: 'Ada Lovelace',
      });
      expect(withSpeaker['ActiveSpeakerName']).toBe('Ada Lovelace');
    });
  });

  describe('ResolveDesktopCurrentTabRelativePath', () => {
    it('prefers validated router URL and falls back to location pathname + search', () => {
      expect(ResolveDesktopCurrentTabRelativePath('/app/Home/Dashboard?tab=1')).toBe('/app/Home/Dashboard?tab=1');
      expect(ResolveDesktopCurrentTabRelativePath('/', '/resource/record/abc', '?Entity=Users')).toBe(
        '/resource/record/abc?Entity=Users'
      );
      expect(ResolveDesktopCurrentTabRelativePath('https://evil.example/phish', '/app/Chat/Conversations')).toBe(
        '/app/Chat/Conversations'
      );
      expect(ResolveDesktopCurrentTabRelativePath('//evil.example/x', '/')).toBeNull();
    });
  });

  describe('DispatchDesktopDeepLinkIntent', () => {
    it('routes chat, dashboard (inline and tear-off), record, app, approval, notetaker, and open intents', async () => {
      const h = createNavTargets();

      const cases: readonly ParsedExplorerDesktopDeepLink[] = [
        { Kind: 'chat', ConversationId: 'conv-42' },
        { Kind: 'dashboard', DashboardId: 'dash-1', TearOff: false },
        { Kind: 'dashboard', DashboardId: 'dash-2', TearOff: true },
        { Kind: 'record', EntityName: 'MJ: Users', RecordId: 'user-9' },
        { Kind: 'app', AppSlug: 'crm' },
        { Kind: 'approval', ApprovalId: 'appr-7' },
        { Kind: 'notetaker', SessionId: 'nt-5' },
        { Kind: 'open', WebPath: '/app/AI/Prompts?filter=active' },
      ];

      for (const intent of cases) {
        expect(await DispatchDesktopDeepLinkIntent(intent, h.targets)).toBe(true);
      }

      expect(h.openChat).toHaveBeenCalledWith({ ConversationId: 'conv-42' });
      expect(h.openDashboard).toHaveBeenCalledWith('dash-1');
      expect(h.tearOffDashboard).toHaveBeenCalledWith('dash-2');
      expect(h.openEntityRecord).toHaveBeenCalledWith('MJ: Users', 'user-9');
      expect(h.switchAppBySlug).toHaveBeenCalledWith('crm');
      expect(h.openApprovalRequest).toHaveBeenCalledWith('appr-7');
      expect(h.openEntityRecord).not.toHaveBeenCalledWith('MJ: Approvals', expect.anything());
      expect(h.openEntityRecord).toHaveBeenCalledWith('MJ: Notetaker Sessions', 'nt-5');
      expect(h.navigateByUrl).toHaveBeenCalledWith('/app/AI/Prompts?filter=active');

      // When OpenApprovalRequest is omitted, approval falls back to Agent Requests URL (never nonexistent MJ: Approvals)
      const fallbackTargets: DesktopNavigationDispatchTargets = {
        OpenChat: h.openChat,
        OpenDashboard: h.openDashboard,
        TearOffDashboard: h.tearOffDashboard,
        OpenEntityRecord: h.openEntityRecord,
        SwitchAppBySlug: h.switchAppBySlug,
        NavigateByUrl: h.navigateByUrl,
      };
      expect(
        await DispatchDesktopDeepLinkIntent({ Kind: 'approval', ApprovalId: 'appr-fallback' }, fallbackTargets)
      ).toBe(true);
      expect(h.navigateByUrl).toHaveBeenCalledWith('/app/AI/Agent%20Requests?requestId=appr-fallback');
      expect(h.openEntityRecord).not.toHaveBeenCalledWith('MJ: Approvals', expect.anything());
    });

    it('rejects unsafe WebPath values on open intents', async () => {
      const h = createNavTargets();
      expect(await DispatchDesktopDeepLinkIntent({ Kind: 'open', WebPath: '/../etc/passwd' }, h.targets)).toBe(false);
      expect(await DispatchDesktopDeepLinkIntent({ Kind: 'open', WebPath: '//evil.example/a' }, h.targets)).toBe(false);
      expect(h.navigateByUrl).not.toHaveBeenCalled();
    });
  });

  describe('DispatchDesktopMainNavigateEvent', () => {
    it('routes WebPath, records, approvals, dashboards, apps, and chat/voice prompts', async () => {
      const h = createNavTargets();

      expect(
        await DispatchDesktopMainNavigateEvent({ Route: 'explorer', WebPath: '/app/Home/Dashboards' }, h.targets)
      ).toBe(true);
      expect(h.navigateByUrl).toHaveBeenCalledWith('/app/Home/Dashboards');

      expect(
        await DispatchDesktopMainNavigateEvent(
          { Route: 'explorer', EntityName: 'MJ: AI Agents', RecordKey: 'agent-1' },
          h.targets
        )
      ).toBe(true);
      expect(h.openEntityRecord).toHaveBeenCalledWith('MJ: AI Agents', 'agent-1');

      expect(
        await DispatchDesktopMainNavigateEvent({ Route: 'explorer', ApprovalId: 'appr-12' }, h.targets)
      ).toBe(true);
      expect(h.openApprovalRequest).toHaveBeenCalledWith('appr-12');
      expect(h.openEntityRecord).not.toHaveBeenCalledWith('MJ: Approvals', expect.anything());

      // Specific Inbox thread URL (?thread=...&message=...) must navigate directly and NEVER be hijacked by OpenNotificationTarget
      const threadOpenNotif = vi.fn(async () => true);
      expect(
        await DispatchDesktopMainNavigateEvent(
          {
            Route: 'explorer',
            AppSlug: 'inbox',
            InboxThreadKey: 'thr-55',
            MessageId: 'msg-9',
            WebPath: '/app/inbox?thread=thr-55&message=msg-9',
            NotificationId: 'n-thr-55',
          },
          { ...h.targets, OpenNotificationTarget: threadOpenNotif }
        )
      ).toBe(true);
      expect(threadOpenNotif).not.toHaveBeenCalled();
      expect(h.navigateByUrl).toHaveBeenCalledWith('/app/inbox?thread=thr-55&message=msg-9');

      expect(
        await DispatchDesktopMainNavigateEvent({ Route: 'dashboards', DashboardId: 'dash-9' }, h.targets)
      ).toBe(true);
      expect(h.openDashboard).toHaveBeenCalledWith('dash-9');

      expect(await DispatchDesktopMainNavigateEvent({ Route: 'explorer', AppSlug: 'ai' }, h.targets)).toBe(true);
      expect(h.switchAppBySlug).toHaveBeenCalledWith('ai');

      expect(
        await DispatchDesktopMainNavigateEvent(
          {
            Route: 'chat',
            ChatConversationId: 'conv-99',
            MessageId: 'msg-42',
            PromptText: 'Summarize Q4',
            AgentId: 'sage-1',
            AgentName: 'Sage',
            VoiceSessionActive: true,
          },
          h.targets
        )
      ).toBe(true);
      expect(h.openChat).toHaveBeenCalledWith({
        ConversationId: 'conv-99',
        MessageId: 'msg-42',
        PromptText: 'Summarize Q4',
        AgentId: 'sage-1',
        AgentName: 'Sage',
        VoiceSessionActive: true,
      });

      // Generic inbox fallback WebPath delegates to OpenNotificationTarget first when NotificationId is present
      const openNotificationTarget = vi.fn(async () => true);
      expect(
        await DispatchDesktopMainNavigateEvent(
          {
            Route: 'explorer',
            AppSlug: 'inbox',
            WebPath: '/app/inbox?notification=n-tour-1',
            NotificationId: 'n-tour-1',
          },
          { ...h.targets, OpenNotificationTarget: openNotificationTarget }
        )
      ).toBe(true);
      expect(openNotificationTarget).toHaveBeenCalledWith('n-tour-1');
    });
  });

  describe('Desktop companion & deduplication helpers', () => {
    it('resolves companion ServerUrl from GraphQLDataProvider ConfigData cleanly', () => {
      const mjapiProvider = Object.create(GraphQLDataProvider.prototype) as GraphQLDataProvider;
      Reflect.defineProperty(mjapiProvider, 'ConfigData', {
        value: { MJAPIURL: 'https://api.northstar.example', URL: 'https://api.northstar.example/graphql' },
      });
      expect(ResolveDesktopCompanionServerUrl(mjapiProvider)).toBe('https://api.northstar.example');

      const graphqlOnlyProvider = Object.create(GraphQLDataProvider.prototype) as GraphQLDataProvider;
      Reflect.defineProperty(graphqlOnlyProvider, 'ConfigData', {
        value: { URL: 'https://graphql.northstar.example/graphql' },
      });
      expect(ResolveDesktopCompanionServerUrl(graphqlOnlyProvider)).toBe('https://graphql.northstar.example/graphql');

      expect(ResolveDesktopCompanionServerUrl(null)).toBeNull();
    });

    it('resolves companion BrandName from TitleService with document title fallback', () => {
      expect(ResolveDesktopCompanionBrandName({ GetBaseTitle: () => 'Northstar' }, 'Fallback')).toBe('Northstar');
      expect(ResolveDesktopCompanionBrandName({ GetBaseTitle: () => '  ' }, 'Doc Brand')).toBe('Doc Brand');
      expect(ResolveDesktopCompanionBrandName(null, '')).toBeNull();
    });

    it('maps MJUserNotificationEntity records into valid DesktopCompanionRecentItem entries', () => {
      const createdAt = new Date('2026-12-31T18:00:00.000Z');
      const mockNotifications = [
        {
          ID: 'n-1',
          Title: 'Approval Needed',
          Message: 'Review Q4 budget',
          ResourceRecordID: 'rec-42',
          NeedsAction: true,
          Priority: 'High' as const,
          Unread: true,
          __mj_CreatedAt: createdAt,
        },
        { ID: 'n-2', Title: 'Ping', Message: 'Ping', ResourceRecordID: null },
        { ID: '  ', Title: 'Invalid empty ID', Message: null, ResourceRecordID: null },
      ];

      expect(MapUserNotificationsToCompanionItems(mockNotifications)).toEqual([
        {
          Id: 'n-1',
          Kind: 'notification',
          Title: 'Approval Needed',
          NotificationId: 'n-1',
          InboxPath: '/app/inbox?notification=n-1',
          Subtitle: 'Review Q4 budget',
          RecordKey: 'rec-42',
          NeedsAction: true,
          Priority: 'High',
          IsUnread: true,
          CreatedAt: '2026-12-31T18:00:00.000Z',
        },
        {
          Id: 'n-2',
          Kind: 'notification',
          Title: 'Ping',
          NotificationId: 'n-2',
          InboxPath: '/app/inbox?notification=n-2',
        },
      ]);
      expect(MapUserNotificationsToCompanionItems(null)).toEqual([]);
    });

    it('enriches mapped companion notification items with type icon/color, source/category labels, and exact resource targets', () => {
      const mockTypes = [
        { ID: 'type-agent', Name: 'Agent Completion', Icon: 'fa-robot', Color: '#2563EB' },
        { ID: 'type-share', Name: 'Resource Shared', Icon: 'fa-light fa-share-nodes', Color: '#16A34A' },
      ];

      const richNotifications = [
        {
          ID: 'n-chat-1',
          Title: 'Sage finished',
          Message: 'Your Q4 analysis is ready',
          NotificationTypeID: 'type-agent',
          NotificationType: 'Agent Completion',
          SourceAgent: 'Sage',
          ResourceType: 'Conversations',
          ResourceRecordID: 'conv-88',
          ResourceConfiguration: JSON.stringify({
            type: 'conversation',
            conversationId: 'conv-88',
            messageId: 'msg-14',
          }),
          Unread: true,
        },
        {
          ID: 'n-rec-1',
          Title: 'Account shared',
          Message: 'Ada shared Acme Corp',
          NotificationTypeID: 'type-share',
          SourceApplication: 'CRM',
          ResourceType: 'Records',
          ResourceRecordID: 'acc-5',
          ResourceConfiguration: JSON.stringify({ Entity: 'Accounts' }),
          Unread: true,
        },
        {
          ID: 'n-req-1',
          Title: 'Approval needed',
          Message: 'Approve budget',
          ResourceRecordID: 'req-9',
          ResourceConfiguration: JSON.stringify({ type: 'agent-request', requestId: 'req-9' }),
          NeedsAction: true,
          Priority: 'High' as const,
          Unread: true,
        },
      ];

      expect(MapUserNotificationsToCompanionItems(richNotifications, mockTypes)).toEqual([
        expect.objectContaining({
          Id: 'n-chat-1',
          IconClass: 'fa-solid fa-robot',
          AccentColor: '#2563EB',
          CategoryLabel: 'Agent Completion',
          SourceLabel: 'Sage',
          ConversationId: 'conv-88',
          MessageId: 'msg-14',
          ResourceTypeName: 'Conversations',
          ResourceRecordId: 'conv-88',
        }),
        expect.objectContaining({
          Id: 'n-rec-1',
          IconClass: 'fa-solid fa-share-nodes',
          AccentColor: '#16A34A',
          CategoryLabel: 'Resource Shared',
          SourceLabel: 'CRM',
          EntityName: 'Accounts',
          RecordKey: 'acc-5',
          ResourceTypeName: 'Records',
          ResourceRecordId: 'acc-5',
        }),
        expect.objectContaining({
          Id: 'n-req-1',
          NeedsAction: true,
          Priority: 'High',
          ApprovalId: 'req-9',
          TargetWebPath: '/app/AI/Agent%20Requests?requestId=req-9',
        }),
      ]);
    });

    it('distinguishes Inbox ThreadID vs SourceInboxMessageID, preserves record comment anchors, and keeps artifact/meeting specialized targets', () => {
      const items = MapUserNotificationsToCompanionItems([
        {
          ID: 'n-inbox-msg-only',
          Title: 'New email received',
          Message: 'From Alice',
          ResourceRecordID: null,
          SourceInboxMessageID: 'inbox-msg-77',
        },
        {
          ID: 'n-inbox-thread-and-msg',
          Title: 'Reply in thread',
          Message: 'From Bob',
          ResourceRecordID: null,
          SourceInboxMessageID: 'inbox-msg-88',
          ResourceConfiguration: JSON.stringify({ threadId: 'inbox-thr-12' }),
        },
        {
          ID: 'n-anchored-rec',
          Title: 'Comment on Acme',
          Message: 'Check margin',
          ResourceType: 'Records',
          ResourceRecordID: 'acc-9',
          ResourceConfiguration: JSON.stringify({
            Entity: 'Accounts',
            conversationId: 'conv-c1',
            conversationDetailId: 'msg-c2',
          }),
        },
        {
          ID: 'n-art-1',
          Title: 'Comment on Q4 Brief',
          Message: 'Great chart',
          ResourceType: 'Artifacts',
          ResourceRecordID: 'art-42',
          ResourceConfiguration: JSON.stringify({
            conversationId: 'conv-a1',
            conversationDetailId: 'msg-a2',
          }),
        },
        {
          ID: 'n-mtg-1',
          Title: 'Design Review',
          Message: 'Starts in 5m',
          ResourceType: 'Meetings',
          ResourceRecordID: 'mtg-9',
        },
      ]);

      // Message-only inbox notification MUST NOT masquerade as InboxThreadKey — routes via MJ: Inbox Messages opener
      expect(items[0]).toMatchObject({
        Id: 'n-inbox-msg-only',
        EntityName: 'MJ: Inbox Messages',
        RecordKey: 'inbox-msg-77',
      });
      expect(items[0]?.InboxThreadKey).toBeUndefined();

      // Thread + message carries both InboxThreadKey and MessageId
      expect(items[1]).toMatchObject({
        Id: 'n-inbox-thread-and-msg',
        InboxThreadKey: 'inbox-thr-12',
        MessageId: 'inbox-msg-88',
      });

      // Anchored record preserves TargetWebPath with comment anchors alongside EntityName/RecordKey
      expect(items[2]).toMatchObject({
        Id: 'n-anchored-rec',
        EntityName: 'Accounts',
        RecordKey: 'acc-9',
        TargetWebPath: '/resource/record/Accounts/acc-9?conversationId=conv-c1&conversationDetailId=msg-c2',
      });

      // Artifact & Meeting resolve directly to their specialized URLs (never intercepted as generic records)
      expect(items[3]).toMatchObject({
        Id: 'n-art-1',
        TargetWebPath: '/resource/artifact/art-42?conversationId=conv-a1&conversationDetailId=msg-a2',
      });
      expect(items[3]?.EntityName).toBeUndefined();

      expect(items[4]).toMatchObject({
        Id: 'n-mtg-1',
        TargetWebPath: '/app/Meet/Meetings?meeting=mtg-9',
      });
      expect(items[4]?.EntityName).toBeUndefined();
    });

    it('computes matching approval dedup keys across DeepLinkIntent$ and MainNavigate$ even when WebPath is present', () => {
      expect(BuildDesktopDeepLinkDedupKey({ Kind: 'approval', ApprovalId: 'req-42' })).toBe('approval:req-42');
      expect(
        BuildDesktopMainNavigateDedupKey({
          Route: 'explorer',
          AppSlug: 'ai',
          ApprovalId: 'req-42',
          WebPath: '/app/AI/Agent%20Requests?requestId=req-42',
        })
      ).toBe('approval:req-42');
    });

    it('computes matching dedup keys across DeepLinkIntent$ and MainNavigate$ while keeping Quick Summon prompts distinct', () => {
      expect(BuildDesktopDeepLinkDedupKey({ Kind: 'open', WebPath: '/app/crm/accounts' })).toBe('open:/app/crm/accounts');
      expect(BuildDesktopMainNavigateDedupKey({ Route: 'explorer', WebPath: '/app/crm/accounts' })).toBe(
        'open:/app/crm/accounts'
      );

      expect(BuildDesktopDeepLinkDedupKey({ Kind: 'record', EntityName: 'MJ: Users', RecordId: 'u-1' })).toBe(
        'record:mj: users:u-1'
      );
      expect(
        BuildDesktopMainNavigateDedupKey({ Route: 'explorer', EntityName: 'MJ: Users', RecordKey: 'u-1' })
      ).toBe('record:mj: users:u-1');

      expect(BuildDesktopDeepLinkDedupKey({ Kind: 'chat', ConversationId: 'conv-1' })).toBe('chat:conv-1');
      expect(BuildDesktopMainNavigateDedupKey({ Route: 'chat', ChatConversationId: 'conv-1' })).toBe('chat:conv-1');
      expect(
        BuildDesktopMainNavigateDedupKey({ Route: 'chat', ChatConversationId: 'conv-1', PromptText: 'Summarize Q4' })
      ).toBeNull();
    });
  });

  describe('DispatchDesktopMenuAction', () => {
    it('dispatches every native OS menu action to the corresponding shell callback', async () => {
      const h = createMenuTargets();
      const handledActions: readonly DesktopShellMenuAction[] = [
        'close-tab',
        'reopen-tab',
        'omnibar',
        'back',
        'forward',
        'tear-off-active-tab',
        'switch-workspace',
        'manage-workspaces',
        'check-for-updates',
      ];

      for (const action of handledActions) {
        expect(await DispatchDesktopMenuAction(action, h.targets)).toBe(true);
      }
      expect(await DispatchDesktopMenuAction('new-window', h.targets)).toBe(false);

      expect(h.closeActiveTab).toHaveBeenCalledTimes(1);
      expect(h.reopenLastClosedTab).toHaveBeenCalledTimes(1);
      expect(h.openOmnibar).toHaveBeenCalledTimes(1);
      expect(h.navigateBack).toHaveBeenCalledTimes(1);
      expect(h.navigateForward).toHaveBeenCalledTimes(1);
      expect(h.tearOffActiveTab).toHaveBeenCalledTimes(1);
      expect(h.switchWorkspace).toHaveBeenCalledTimes(1);
      expect(h.manageWorkspaces).toHaveBeenCalledTimes(1);
      expect(h.checkForUpdates).toHaveBeenCalledTimes(1);
    });
  });
});

describe('ShellComponent desktop lifecycle & template integration', () => {
  it('flushes WorkspaceStateManager before applying a desktop update and guards re-entrancy', async () => {
    const callOrder: string[] = [];
    const flushPendingSave = vi.fn(async () => {
      callOrder.push('flush');
    });
    const applyUpdate = vi.fn(async () => {
      callOrder.push('apply');
      return true;
    });
    const markForCheck = vi.fn();

    const shell = Object.create(ShellComponent.prototype) as ShellComponent;
    Reflect.set(shell, 'desktopShell', {
      IsDesktopHost: true,
      DesktopPlatform: 'darwin' as DesktopBridgePlatform,
      IsTearOffWindow: false,
      GetTitleBarInsets: (): DesktopTitleBarInsets => ({ LeftPx: 84, RightPx: 0 }),
      ApplyUpdate: applyUpdate,
    });
    Reflect.set(shell, 'workspaceManager', { FlushPendingSave: flushPendingSave });
    Reflect.set(shell, 'cdr', { markForCheck });
    shell.DesktopUpdateReadyVersion = '6.4.0';
    shell.DesktopUpdateApplying = false;

    await Promise.all([shell.OnDesktopUpdateRestartClick(), shell.OnDesktopUpdateRestartClick()]);

    expect(callOrder).toEqual(['flush', 'apply']);
    expect(flushPendingSave).toHaveBeenCalledTimes(1);
    expect(applyUpdate).toHaveBeenCalledTimes(1);
    expect(shell.DesktopUpdateApplying).toBe(true);
  });

  it('resets DesktopUpdateApplying when ApplyUpdate returns false', async () => {
    const shell = Object.create(ShellComponent.prototype) as ShellComponent;
    Reflect.set(shell, 'desktopShell', {
      IsDesktopHost: true,
      ApplyUpdate: vi.fn(async () => false),
    });
    Reflect.set(shell, 'workspaceManager', { FlushPendingSave: vi.fn(async () => undefined) });
    Reflect.set(shell, 'cdr', { markForCheck: vi.fn() });
    shell.DesktopUpdateApplying = false;

    await shell.OnDesktopUpdateRestartClick();
    expect(shell.DesktopUpdateApplying).toBe(false);
  });

  it('completes desktop handshake, hydrates initial update snapshot, and starts companion sync only on main desktop windows', async () => {
    const updateSnapshot$ = new Subject<DesktopBridgeUpdateSnapshot>();
    const deepLinkIntent$ = new Subject<ParsedExplorerDesktopDeepLink>();
    const mainNavigate$ = new Subject<DesktopShellNavigateEvent>();
    const menuAction$ = new Subject<DesktopShellMenuAction>();
    const appliedTheme$ = new BehaviorSubject<string>('light');
    const handshake = vi.fn(async () => ({ Accepted: true }));
    const getUpdateSnapshot = vi.fn(async (): Promise<DesktopBridgeUpdateSnapshot | null> => ({
      status: 'ready-to-apply',
      currentVersion: '6.3.0',
      targetVersion: '6.3.1',
    }));
    const startAutoSync = vi.fn();
    const markForCheck = vi.fn();

    const graphqlProvider = Object.create(GraphQLDataProvider.prototype) as GraphQLDataProvider;
    Reflect.defineProperty(graphqlProvider, 'ConfigData', {
      value: { MJAPIURL: 'https://api.northstar.example' },
    });

    const shell = Object.create(ShellComponent.prototype) as ShellComponent;
    Reflect.set(shell, 'MJVersion', '6.3.0');
    Reflect.set(shell, 'subscriptions', []);
    Reflect.set(shell, 'destroy$', new Subject<void>());
    const companionUser$ = new BehaviorSubject<{ DisplayName: string | null; BrandName?: string | null; ServerUrl?: string | null }>({
      DisplayName: null,
    });
    Reflect.set(shell, 'desktopCompanionUser$', companionUser$);
    Reflect.set(shell, 'titleService', { GetBaseTitle: () => 'Northstar' });
    Reflect.set(shell, 'getProviderSafe', () => graphqlProvider);
    Reflect.set(shell, 'cdr', { markForCheck });
    Reflect.set(shell, 'themeService', {
      AppliedTheme$: appliedTheme$.asObservable(),
      GetThemeDefinition: (id: string) => ({ BaseTheme: id === 'dark' ? 'dark' : 'light' }),
    });
    Reflect.set(shell, 'desktopShell', {
      IsDesktopHost: true,
      DesktopPlatform: 'darwin' as DesktopBridgePlatform,
      IsTearOffWindow: false,
      Handshake: handshake,
      GetUpdateSnapshot: getUpdateSnapshot,
      UpdateSnapshot$: updateSnapshot$.asObservable(),
      DeepLinkIntent$: deepLinkIntent$.asObservable(),
      MainNavigate$: mainNavigate$.asObservable(),
      MenuAction$: menuAction$.asObservable(),
    });
    Reflect.set(shell, 'desktopCompanionSync', {
      StartAutoSync: startAutoSync,
      Stop: vi.fn(),
    });

    Reflect.apply(Reflect.get(shell, 'initializeDesktopHostIntegration') as () => void, shell, []);
    await Promise.resolve();

    expect(handshake).toHaveBeenCalledWith(expect.objectContaining({ ExplorerVersion: '6.3.0' }));
    expect(getUpdateSnapshot).toHaveBeenCalledTimes(1);
    expect(shell.DesktopUpdateReadyVersion).toBe('6.3.1');
    expect(startAutoSync).toHaveBeenCalledTimes(1);
    expect(startAutoSync).toHaveBeenCalledWith(
      expect.objectContaining({
        IsDarkTheme$: expect.anything(),
        User$: expect.anything(),
        RecentNotifications$: expect.anything(),
        UnreadNotifications$: expect.anything(),
      })
    );
    expect(companionUser$.value).toEqual({
      DisplayName: null,
      BrandName: 'Northstar',
      ServerUrl: 'https://api.northstar.example',
    });

    updateSnapshot$.next({ status: 'ready-to-apply', currentVersion: '6.3.0', targetVersion: '6.3.2' });
    expect(shell.DesktopUpdateReadyVersion).toBe('6.3.2');

    updateSnapshot$.next({ status: 'idle', currentVersion: '6.3.2' });
    expect(shell.DesktopUpdateReadyVersion).toBeNull();
  });

  it('skips duplicate companion auto-sync in tear-off desktop windows', () => {
    const startAutoSync = vi.fn();
    const shell = Object.create(ShellComponent.prototype) as ShellComponent;
    Reflect.set(shell, 'MJVersion', '6.3.0');
    Reflect.set(shell, 'subscriptions', []);
    Reflect.set(shell, 'destroy$', new Subject<void>());
    Reflect.set(shell, 'desktopCompanionUser$', new BehaviorSubject({ DisplayName: null }));
    Reflect.set(shell, 'cdr', { markForCheck: vi.fn() });
    Reflect.set(shell, 'themeService', {
      AppliedTheme$: new BehaviorSubject<string>('light').asObservable(),
      GetThemeDefinition: () => ({ BaseTheme: 'light' }),
    });
    Reflect.set(shell, 'desktopShell', {
      IsDesktopHost: true,
      DesktopPlatform: 'darwin' as DesktopBridgePlatform,
      IsTearOffWindow: true,
      Handshake: vi.fn(async () => ({ Accepted: true })),
      GetUpdateSnapshot: vi.fn(async () => null),
      UpdateSnapshot$: new Subject<DesktopBridgeUpdateSnapshot>().asObservable(),
      DeepLinkIntent$: new Subject<ParsedExplorerDesktopDeepLink>().asObservable(),
      MainNavigate$: new Subject<DesktopShellNavigateEvent>().asObservable(),
      MenuAction$: new Subject<DesktopShellMenuAction>().asObservable(),
    });
    Reflect.set(shell, 'desktopCompanionSync', {
      StartAutoSync: startAutoSync,
      Stop: vi.fn(),
    });

    Reflect.apply(Reflect.get(shell, 'initializeDesktopHostIntegration') as () => void, shell, []);
    expect(startAutoSync).not.toHaveBeenCalled();
  });

  it('deduplicates identical deep-link navigation emitted closely on both DeepLinkIntent$ and MainNavigate$', async () => {
    const navigateByUrl = vi.fn(async () => true);
    const shell = Object.create(ShellComponent.prototype) as ShellComponent;
    Reflect.set(shell, 'router', { navigateByUrl });

    const first = await Reflect.apply(
      Reflect.get(shell, 'handleDesktopDeepLink') as (intent: ParsedExplorerDesktopDeepLink) => Promise<boolean>,
      shell,
      [{ Kind: 'open', WebPath: '/app/crm/accounts' }]
    );
    const duplicate = await Reflect.apply(
      Reflect.get(shell, 'handleDesktopMainNavigate') as (event: DesktopShellNavigateEvent) => Promise<boolean>,
      shell,
      [{ Route: 'explorer', WebPath: '/app/crm/accounts' }]
    );

    expect(first).toBe(true);
    expect(duplicate).toBe(false);
    expect(navigateByUrl).toHaveBeenCalledTimes(1);
    expect(navigateByUrl).toHaveBeenCalledWith('/app/crm/accounts');
  });

  it('aborts record navigation cleanly when CompositeKey.FromURLSegment throws on malformed desktop deep link', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const fromUrlSpy = vi.spyOn(CompositeKey, 'FromURLSegment').mockImplementation(() => {
      throw new Error('Malformed composite key segment');
    });
    const openEntityRecord = vi.fn();
    const shell = Object.create(ShellComponent.prototype) as ShellComponent;
    Reflect.set(shell, 'getProviderSafe', () => ({
      EntityByName: () => ({ Name: 'MJ: Users' }),
    }));
    Reflect.set(shell, 'navigationService', { OpenEntityRecord: openEntityRecord });

    const opened = Reflect.apply(
      Reflect.get(shell, 'openEntityRecordForDesktop') as (entityName: string, recordId: string) => boolean,
      shell,
      ['MJ: Users', 'bad||segment']
    );

    expect(opened).toBe(false);
    expect(openEntityRecord).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalled();

    fromUrlSpy.mockRestore();
    warnSpy.mockRestore();
  });

  it('routes openApprovalRequestForDesktop through Explorer Agent Requests handler (AI app -> Chat fallback -> MJ: AI Agent Requests)', async () => {
    const openNavItemByName = vi.fn(async () => true);
    const openEntityRecord = vi.fn();
    const shell = Object.create(ShellComponent.prototype) as ShellComponent;
    Reflect.set(shell, 'sharedService', {});
    Reflect.set(shell, 'navigationService', { OpenNavItemByName: openNavItemByName, OpenEntityRecord: openEntityRecord });
    Reflect.set(shell, 'appManager', {
      GetAppByName: (name: string) => (name === 'AI' ? { ID: 'app-ai-id' } : null),
      GetAppByPath: () => null,
    });
    Reflect.set(shell, 'getProviderSafe', () => null);

    const opened = await Reflect.apply(
      Reflect.get(shell, 'openApprovalRequestForDesktop') as (requestId: string) => Promise<boolean>,
      shell,
      ['req-500']
    );
    expect(opened).toBe(true);
    expect(openNavItemByName).toHaveBeenCalledWith('Agent Requests', { requestId: 'req-500' }, 'app-ai-id');
    expect(openEntityRecord).not.toHaveBeenCalledWith('MJ: Approvals', expect.anything());
  });

  it('persists markCompanionNotificationRead and rolls back Unread when Save returns false or throws', async () => {
    const updateObsSpy = vi.spyOn(MJNotificationService, 'UpdateNotificationObservables').mockImplementation(() => undefined);
    const dismissSpy = vi.fn();
    const shell = Object.create(ShellComponent.prototype) as ShellComponent;
    Reflect.set(shell, 'osNotificationService', { Dismiss: dismissSpy });

    const successNotif = { ID: 'n-ok', Unread: true, Save: vi.fn(async () => true) };
    const failNotif = { ID: 'n-fail', Unread: true, Save: vi.fn(async () => false) };
    const throwNotif = { ID: 'n-throw', Unread: true, Save: vi.fn(async () => { throw new Error('DB unavailable'); }) };

    const engineSpy = vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue({
      UserNotificationsIfPermitted: [successNotif, failNotif, throwNotif],
    } as unknown as UserInfoEngine);

    const markRead = Reflect.get(shell, 'markCompanionNotificationRead') as (id: string) => Promise<void>;

    await Reflect.apply(markRead, shell, ['n-ok']);
    expect(successNotif.Unread).toBe(false);
    expect(successNotif.Save).toHaveBeenCalledTimes(1);

    await Reflect.apply(markRead, shell, ['n-fail']);
    expect(failNotif.Unread).toBe(true);
    expect(failNotif.Save).toHaveBeenCalledTimes(1);

    await Reflect.apply(markRead, shell, ['n-throw']);
    expect(throwNotif.Unread).toBe(true);
    expect(throwNotif.Save).toHaveBeenCalledTimes(1);

    engineSpy.mockRestore();
    updateObsSpy.mockRestore();
  });

  it('catches TearOffUrl IPC rejections cleanly inside TabContainerComponent.OnContextMenuTearOff', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const tabContainer = Object.create(TabContainerComponent.prototype) as TabContainerComponent;
    Reflect.set(tabContainer, 'ContextMenuTabId', 'tab-1');
    Reflect.set(tabContainer, 'HideContextMenu', vi.fn());
    Reflect.set(tabContainer, 'workspaceManager', {
      GetTab: () => ({ id: 'tab-1', title: 'Accounts', applicationId: 'app-1', configuration: {} }),
    });
    Reflect.set(tabContainer, 'buildTearOffRelativePath', vi.fn(async () => '/app/crm/accounts'));
    Reflect.set(tabContainer, 'normalizeRelativeTearOffPath', (path: string | null) => path);
    Reflect.set(tabContainer, 'resolveTabTitle', () => 'Accounts');
    Reflect.set(tabContainer, 'desktopBridge', {
      IsElectron: true,
      TearOffUrl: vi.fn(async () => {
        throw new Error('IPC channel unavailable');
      }),
    });

    await expect(tabContainer.OnContextMenuTearOff()).resolves.toBeUndefined();
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it('keeps shell template and CSS wired for desktop drag chrome, titlebar insets, tear-off mode, and update pill', () => {
    const html = readFileSync(fileURLToPath(new URL('../lib/shell/shell.component.html', import.meta.url)), 'utf8');
    const css = readFileSync(fileURLToPath(new URL('../lib/shell/shell.component.css', import.meta.url)), 'utf8');

    expect(html).toContain('[attr.data-desktop-host]="IsDesktopHost ? \'true\' : null"');
    expect(html).toContain('[attr.data-desktop-platform]="DesktopPlatform"');
    expect(html).toContain('[class.shell-container--tearoff]="IsTearOffWindow"');
    expect(html).toContain('[style.--mj-desktop-titlebar-inset-left.px]="DesktopTitleBarInsets.LeftPx"');
    expect(html).toContain('[style.--mj-desktop-titlebar-inset-right.px]="DesktopTitleBarInsets.RightPx"');
    expect(html).toContain('class="desktop-update-pill"');
    expect(html).toContain('(click)="OnDesktopUpdateRestartClick()"');

    expect(css).toContain('.mj-desktop-drag-region');
    expect(css).toMatch(/(?:^|[\s;{])app-region\s*:\s*drag;/m);
    expect(css).toContain('-webkit-app-region: drag;');
    expect(css).toMatch(/(?:^|[\s;{])app-region\s*:\s*no-drag;/m);
    expect(css).toContain('-webkit-app-region: no-drag;');
    expect(css).toContain('var(--mj-desktop-titlebar-inset-left, 0px)');
    expect(css).toContain('var(--mj-desktop-titlebar-inset-right, 0px)');
    expect(css).toContain('.shell-container[data-desktop-host="true"] > .shell-region-top');
    expect(css).toContain('.desktop-update-pill');
    expect(css).toContain('.shell-container--tearoff');

    // Regression guard: parse every no-drag rule selector block and ensure open-space layout wrappers are never opted out
    const strippedCss = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const noDragSelectors = Array.from(strippedCss.matchAll(/([^{}@]+)\{([^{}]+)\}/g))
      .filter((m) => /(?:-webkit-)?app-region\s*:\s*no-drag\b/.test(m[2]))
      .map((m) => m[1])
      .join('\n');
    expect(noDragSelectors).not.toMatch(/\bmj-app-nav\b/);
    expect(noDragSelectors).not.toMatch(/\bmj-app-switcher\b/);
    expect(noDragSelectors).not.toMatch(/\bmj-records-hub-pill\b/);
    expect(noDragSelectors).not.toMatch(/\.header-actions\b/);
    expect(noDragSelectors).not.toMatch(/\.nav-bar-apps\b/);
  });
});
