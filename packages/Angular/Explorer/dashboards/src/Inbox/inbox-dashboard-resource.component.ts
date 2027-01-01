import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  OnDestroy,
  OnInit,
  ViewChild,
  inject,
} from '@angular/core';
import { CompositeKey } from '@memberjunction/core';
import type { ResourceData } from '@memberjunction/core-entities';
import { GraphQLDataProvider, GraphQLFileStorageClient } from '@memberjunction/graphql-dataprovider';
import { ArtifactFileService } from '@memberjunction/ng-artifacts';
import { MJEventType, MJGlobal, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
  INBOX_NOTIFICATIONS_CHANNEL_TYPE_ID,
  InboxViewStateChangedEventArgs,
  IsNotificationsChannelID,
  OpenConnectedAccountsRequestedEventArgs,
  ParseInboxViewKey,
  RecordOpenRequestedEventArgs,
  type InboxViewKey,
  type InboxWorkspaceData,
} from '@memberjunction/inbox-core';
import {
  MJInboxConnectedWorkspaceComponent,
  type InboxDocumentUrlProvider,
  type InboxSchedulingSubView,
  type InboxWorkspaceNotificationEvent,
} from '@memberjunction/ng-inbox-workspace';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import {
  INBOX_APPLICATION_ID,
  type NotificationNavigationIntent,
} from '@memberjunction/notifications-core';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { TourSignals } from '@memberjunction/tours-runtime';
import { BuildInboxAgentContext } from './inbox-agent-context';

/** Well-known Application ID for `My Connected Accounts` (`metadata/applications/.my-connected-accounts-application.json`). */
const MY_CONNECTED_ACCOUNTS_APP_ID = '8FE5E5AC-46AD-4101-BE62-CF48F0C639B1';

/**
 * Thin L4A Explorer surface for the **Inbox** application (`InboxResource`).
 *
 * Owns ONLY Explorer shell responsibilities:
 * - `NotifyLoadComplete()` lifecycle signal
 * - `?view=&channel=&thread=` query-param round-trip (`GetQueryParams` / `UpdateQueryParams` / `OnQueryParamsChanged`)
 * - Routing `RecordOpenRequested` via `NavigationService.OpenEntityRecord(...)`
 * - Routing `OpenConnectedAccountsRequested` straight to `My Connected Accounts` via `NavigationService.SwitchToApp(...)`
 * - Publishing read-only agent context and safe navigational client tools
 *
 * 🚨 SAFETY BOUNDARY 🚨
 * Client tools exposed to co-agents are strictly navigational/refresh (`SwitchInboxView`,
 * `RefreshInbox`, `OpenConnectedAccounts`). Silent sending, deleting, discarding drafts,
 * promoting shared snapshots, and editing governance policies remain strictly human-driven.
 */
@RegisterClass(BaseResourceComponent, 'InboxResource')
@Component({
  standalone: false,
  selector: 'mj-inbox-dashboard-resource',
  host: {
    'data-mj-ui-layer': 'L4A',
    'data-mj-ui-name': 'mj-inbox-dashboard-resource',
    style: 'display:flex;flex-direction:column;width:100%;height:100%;min-height:0;',
  },
  template: `
    <mj-os-notification-permission-banner Mode="banner" />
    <mj-inbox-connected-workspace
      style="flex:1;min-height:0;display:block;"
      #workspace
      [Provider]="ProviderToUse"
      [DocumentUrls]="DocumentUrls"
      [InitialView]="ActiveView"
      [InitialChannelID]="ActiveChannelID"
      [InitialAccountID]="ActiveAccountID"
      [InitialThreadID]="SelectedThreadID"
      [InitialNotificationID]="SelectedNotificationID"
      [SchedulingOpen]="SchedulingOpen"
      [SchedulingSubView]="SchedulingSubView"
      [ExplicitQueryParams]="ExplicitQueryParams"
      (SchedulingModeChanged)="OnSchedulingModeChanged($event)"
      (RecordOpenRequested)="OnRecordOpenRequested($event)"
      (OpenConnectedAccountsRequested)="OnOpenConnectedAccountsRequested($event)"
      (NotificationSelected)="OnNotificationSelected($event)"
      (NotificationNavigateRequested)="OnNotificationNavigateRequested($event)"
      (StartConnectTourRequested)="OnStartConnectTourRequested()"
      (NotificationPreferencesRequested)="OnNotificationPreferencesRequested()"
      (ViewStateChanged)="OnViewStateChanged($event)"
      (WorkspaceLoaded)="OnWorkspaceLoaded($event)"
      (Notification)="OnInboxNotification($event)"
    />
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class InboxDashboardResourceComponent
  extends BaseResourceComponent
  implements OnInit, AfterViewInit, OnDestroy
{
  private readonly cdr = inject(ChangeDetectorRef);

  private readonly artifactFiles = inject(ArtifactFileService);

  public readonly DocumentUrls: InboxDocumentUrlProvider = {
    Artifact: versionID => this.artifactFiles.GetDownloadUrl(versionID, true, this.ProviderToUse),
    Storage: async (accountID, path) => {
      const provider = this.ProviderToUse;
      if (!(provider instanceof GraphQLDataProvider)) return '';
      return new GraphQLFileStorageClient(provider).CreatePreAuthDownloadUrl(accountID, path);
    },
  };

  @ViewChild('workspace') private workspace?: MJInboxConnectedWorkspaceComponent;

  public ActiveView: InboxViewKey = 'inbox';
  public ActiveChannelID: string | null = null;
  public ActiveAccountID: string | null = null;
  public SelectedThreadID: string | null = null;
  public SelectedNotificationID: string | null = null;
  public SchedulingOpen = false;
  public SchedulingSubView: InboxSchedulingSubView = 'team';
  /** Underlying Inbox navigation snapshot preserved across Scheduling URL round-trips (Astra H1). */
  private savedInboxNav: {
    View: InboxViewKey;
    ChannelID: string | null;
    ThreadID: string | null;
  } = { View: 'inbox', ChannelID: null, ThreadID: null };
  public ExplicitQueryParams: {
    View: boolean;
    Channel: boolean;
    Thread: boolean;
    Scheduling: boolean;
  } = { View: false, Channel: false, Thread: false, Scheduling: false };
  private lastWorkspaceData: InboxWorkspaceData | null = null;
  private lastSchedulingUrlHadChannel = false;

  public override async GetResourceDisplayName(_data: ResourceData): Promise<string> {
    return 'Inbox';
  }

  public override async GetResourceIconClass(_data: ResourceData): Promise<string> {
    return 'fa-solid fa-envelope';
  }

  public override ngOnInit(): void {
    super.ngOnInit();
    this.ensureInboxAppAdoptedForSession();
    this.applyQueryParams(this.GetQueryParams());
    this.NotifyLoadComplete();
  }

  public ngAfterViewInit(): void {
    this.registerAgentTools();
    this.publishAgentContext();
  }

  protected override OnQueryParamsChanged(
    params: Record<string, string>,
    source: 'popstate' | 'deeplink',
  ): void {
    const prevChannel = this.ActiveChannelID;
    this.applyQueryParams(params, source);
    this.workspace?.SyncSchedulingStateFromHost?.(this.SchedulingOpen, this.SchedulingSubView);
    if (!this.SchedulingOpen) {
      this.workspace?.ApplyNavigationState({
        View: this.ActiveView,
        ChannelTypeID: this.ActiveChannelID,
        ...(this.ActiveView === 'calendar' ? {} : { AccountID: this.ActiveAccountID }),
        SelectedThreadID: this.SelectedThreadID,
      });
    } else if (this.ActiveChannelID !== prevChannel) {
      // Propagate channel changes carried on Scheduling deep links / popstate so underlying
      // Inbox state & threads stay synchronized without leaving Scheduling (Astra R6-M2, R6-M3).
      this.workspace?.ApplyNavigationState({
        ChannelTypeID: this.ActiveChannelID,
      });
    }
    this.publishAgentContext();
    this.cdr.markForCheck();
  }

  public override ngOnDestroy(): void {
    super.ngOnDestroy();
  }

  public OnWorkspaceLoaded(data: InboxWorkspaceData): void {
    this.lastWorkspaceData = data;
    this.publishAgentContext();
  }

  public OnInboxNotification(event: InboxWorkspaceNotificationEvent): void {
    MJNotificationService.Instance.CreateSimpleNotification(event.Message, event.Style, 4500);
  }

  public OnSchedulingModeChanged(event: {
    Open: boolean;
    SubView: InboxSchedulingSubView;
    TargetView?: InboxViewKey;
    TargetChannelID?: string | null;
    TargetThreadID?: string | null;
  }): void {
    const wasScheduling = this.SchedulingOpen;
    if (event.Open && !wasScheduling && this.ActiveView !== 'calendar') {
      this.savedInboxNav = {
        View: this.ActiveView,
        ChannelID: this.ActiveChannelID,
        ThreadID: this.SelectedThreadID,
      };
    }
    this.SchedulingOpen = event.Open;
    this.SchedulingSubView = event.SubView;
    if (!event.Open) {
      const targetView = event.TargetView ?? this.ActiveView;
      this.ActiveView = targetView;
      if (event.TargetChannelID !== undefined) {
        this.ActiveChannelID = event.TargetChannelID;
      } else if (
        targetView !== 'calendar' &&
        this.ActiveChannelID === null &&
        this.savedInboxNav.ChannelID !== null
      ) {
        this.ActiveChannelID = this.savedInboxNav.ChannelID;
      }
      if (targetView === 'calendar') {
        this.SelectedThreadID = null;
      } else if (event.TargetThreadID !== undefined) {
        this.SelectedThreadID = event.TargetThreadID;
      } else if (this.SelectedThreadID === null && this.savedInboxNav.ThreadID !== null) {
        this.SelectedThreadID = this.savedInboxNav.ThreadID;
      }
      if (targetView !== 'calendar') {
        this.savedInboxNav = {
          View: this.ActiveView,
          ChannelID: this.ActiveChannelID,
          ThreadID: this.SelectedThreadID,
        };
      }
    }
    if (event.Open) {
      this.UpdateQueryParams({
        view: 'scheduling',
        schedView: event.SubView !== 'team' ? event.SubView : null,
        thread: null,
      });
    } else if (this.ActiveView === 'calendar') {
      this.UpdateQueryParams({
        view: 'calendar',
        channel: this.ActiveChannelID ?? null,
        schedView: null,
        thread: null,
      });
    } else {
      this.UpdateQueryParams({
        view: this.ActiveView === 'inbox' ? null : this.ActiveView,
        channel: this.ActiveChannelID ?? null,
        thread: this.SelectedThreadID ?? null,
        schedView: null,
      });
    }
    this.publishAgentContext();
    this.cdr.markForCheck();
  }

  public OnViewStateChanged(args: InboxViewStateChangedEventArgs): void {
    this.ActiveView = args.View;
    this.ActiveChannelID = args.ChannelID;
    this.ActiveAccountID = args.View === 'calendar' ? null : (args.AccountID ?? null);
    this.SelectedThreadID = args.View === 'calendar' ? null : args.SelectedThreadID;
    if (args.View !== 'calendar') {
      this.savedInboxNav = {
        View: args.View,
        ChannelID: args.ChannelID,
        ThreadID: args.SelectedThreadID,
      };
    }
    if (!this.SchedulingOpen) {
      const urlChannel = IsNotificationsChannelID(args.ChannelID)
        ? 'notifications'
        : (args.ChannelID ?? null);
      this.UpdateQueryParams({
        view: args.View === 'inbox' ? null : args.View,
        channel: urlChannel,
        ...(args.View === 'calendar' ? {} : { account: args.AccountID ?? null }),
        thread:
          args.View === 'calendar' ||
          (this.SelectedNotificationID !== null && UUIDsEqual(args.SelectedThreadID, this.SelectedNotificationID))
            ? null
            : (args.SelectedThreadID ?? null),
        schedView: null,
      });
    }
    this.publishAgentContext();
  }

  public async OnRecordOpenRequested(args: RecordOpenRequestedEventArgs): Promise<void> {
    if (!this.navigationService) return;
    const entityInfo = this.ProviderToUse.EntityByName(args.EntityName);
    if (!entityInfo) return;
    const options = args.OpenInNewTab ? { forceNewTab: true } : undefined;
    if (entityInfo.Name === 'MJ: Artifacts') {
      this.navigationService.OpenArtifact(args.RecordID, undefined, options);
      return;
    }
    // Tracked files, Canon concepts and ordinary rows use their registered entity forms.
    const key = CompositeKey.FromURLSegment(entityInfo, args.RecordID);
    await this.navigationService.OpenEntityRecord(
      args.EntityName,
      key,
      options,
    );
  }

  public OnNotificationSelected(notificationId: string | null): void {
    this.SelectedNotificationID = notificationId;
    this.UpdateQueryParams({
      notification: notificationId,
      ...(notificationId ? { thread: null } : {}),
    });
    this.publishAgentContext();
    this.cdr.markForCheck();
  }

  public OnStartConnectTourRequested(): void {
    TourSignals.Instance.Emit('core.tour.launchRequest', {
      tourKey: 'comm.inbox-connect-accounts',
      launchSource: 'Launcher',
    });
  }

  public OnNotificationPreferencesRequested(): void {
    MJGlobal.Instance.RaiseEvent({
      event: MJEventType.ComponentEvent,
      component: this,
      eventCode: 'MJ:OpenNotificationPreferences',
      args: { section: 'notifications' },
    });
  }

  public async OnNotificationNavigateRequested(intent: NotificationNavigationIntent): Promise<void> {
    if (!this.navigationService) return;
    switch (intent.Kind) {
      case 'record':
        if (intent.EntityName && intent.RecordID) {
          await this.OnRecordOpenRequested(
            new RecordOpenRequestedEventArgs(intent.EntityName, intent.RecordID),
          );
        }
        return;
      case 'dashboard':
        if (intent.DashboardID) {
          this.navigationService.OpenDashboard(intent.DashboardID, 'Dashboard');
        }
        return;
      case 'view':
        if (intent.ViewID) {
          this.navigationService.OpenView(intent.ViewID, 'View');
        }
        return;
      case 'query':
        if (intent.QueryID) {
          this.navigationService.OpenQuery(intent.QueryID, 'Query');
        }
        return;
      case 'conversation': {
        if (intent.ConversationID) {
          const chatApp = this.navigationService.AppManager?.GetAppByName?.('Chat');
          if (chatApp?.ID) {
            await this.navigationService.SwitchToApp(chatApp.ID, 'Chat', {
              conversationId: intent.ConversationID,
              ...(intent.MessageID ? { messageId: intent.MessageID } : {}),
            });
          }
        }
        return;
      }
      case 'app': {
        if (intent.AppName) {
          const targetApp = this.navigationService.AppManager?.GetAppByName?.(intent.AppName);
          if (targetApp?.ID) {
            await this.navigationService.SwitchToApp(
              targetApp.ID,
              intent.NavItemName,
              intent.QueryParams,
            );
          }
        }
        return;
      }
      case 'tour':
        if (intent.TourKey) {
          TourSignals.Instance.Emit('core.tour.launchRequest', {
            tourKey: intent.TourKey,
            launchSource: 'Launcher',
          });
        }
        return;
      case 'external':
        if (intent.Url && /^https?:\/\//i.test(intent.Url.trim()) && typeof window !== 'undefined') {
          window.open(intent.Url.trim(), '_blank', 'noopener,noreferrer');
        }
        return;
      case 'inbox':
      default:
        return;
    }
  }

  private ensureInboxAppAdoptedForSession(): void {
    this.navigationService?.AppManager?.AdoptSessionApplication?.(INBOX_APPLICATION_ID);
  }

  public async OnOpenConnectedAccountsRequested(
    _args: OpenConnectedAccountsRequestedEventArgs,
  ): Promise<void> {
    if (!this.navigationService) return;
    await this.navigationService.SwitchToApp(
      MY_CONNECTED_ACCOUNTS_APP_ID,
      'Connected Accounts',
    );
  }

  private applyQueryParams(
    params: Record<string, string>,
    source?: 'popstate' | 'deeplink',
  ): void {
    const rawView = params['view']?.trim().toLowerCase();
    const rawSchedView = params['schedView']?.trim().toLowerCase();
    const rawChannel = params['channel']?.trim() || null;
    const rawAccount = params['account']?.trim() || null;
    const rawThread = params['thread']?.trim() || null;
    const rawNotification = params['notification']?.trim() || null;
    this.SelectedNotificationID = rawNotification;
    const isSchedulingUrl = rawView === 'scheduling';
    // Classify as a local Scheduling echo ONLY when no explicit channel change occurred and
    // we are not popping back from a channel-bearing Scheduling URL (Astra H3, R6-M2).
    const isPopstateClearingSchedulingChannel =
      isSchedulingUrl && source === 'popstate' && rawChannel === null && this.lastSchedulingUrlHadChannel;
    const isSchedulingEcho =
      isSchedulingUrl &&
      this.SchedulingOpen &&
      !isPopstateClearingSchedulingChannel &&
      (rawChannel === null || rawChannel === this.ActiveChannelID);
    if (!isSchedulingEcho) {
      this.ExplicitQueryParams = {
        View: Boolean(rawView),
        Channel: Boolean(rawChannel),
        Thread: Boolean(rawThread),
        Scheduling: isSchedulingUrl || Boolean(rawSchedView),
      };
    }
    this.SchedulingOpen = isSchedulingUrl;
    if (isSchedulingUrl) {
      this.SchedulingSubView = rawSchedView === 'booking' ? 'booking' : 'team';
      // Honor explicitly supplied channel on fresh Scheduling deep links / Scheduling->Scheduling
      // navigation and popstate clearing a prior Scheduling channel, while preserving existing
      // navigation on local Scheduling URL echoes (Astra H1, R5-M5, R6-M2).
      if (rawChannel !== null) {
        this.ActiveChannelID = rawChannel;
        this.savedInboxNav = {
          ...this.savedInboxNav,
          ChannelID: rawChannel,
        };
        this.lastSchedulingUrlHadChannel = true;
      } else if (isPopstateClearingSchedulingChannel) {
        this.ActiveChannelID = null;
        this.savedInboxNav = {
          ...this.savedInboxNav,
          ChannelID: null,
        };
        this.lastSchedulingUrlHadChannel = false;
      }
      return;
    }
    this.lastSchedulingUrlHadChannel = false;
    // Preserve last Scheduling subview when handling non-Scheduling URLs (Astra M1).
    if (rawSchedView === 'booking' || rawSchedView === 'team') {
      this.SchedulingSubView = rawSchedView;
    }
    const parsedView = ParseInboxViewKey(params['view']);
    if (parsedView === 'notifications' || IsNotificationsChannelID(rawChannel)) {
      this.ActiveView = 'inbox';
      this.ActiveChannelID = INBOX_NOTIFICATIONS_CHANNEL_TYPE_ID;
    } else {
      this.ActiveView = parsedView;
      this.ActiveChannelID = rawChannel;
    }
    this.ActiveAccountID = this.ActiveView === 'calendar' ? null : rawAccount;
    this.SelectedThreadID = this.ActiveView === 'calendar' ? null : rawThread;
    if (this.ActiveView !== 'calendar') {
      this.savedInboxNav = {
        View: this.ActiveView,
        ChannelID: this.ActiveChannelID,
        ThreadID: this.SelectedThreadID,
      };
    }
  }

  private publishAgentContext(): void {
    if (!this.navigationService || !this.lastWorkspaceData) return;
    const snapshot = BuildInboxAgentContext(
      this.ActiveView,
      this.ActiveChannelID,
      this.SelectedThreadID,
      this.lastWorkspaceData,
      { Open: this.SchedulingOpen, SubView: this.SchedulingSubView },
    );
    this.navigationService.SetAgentContext(this, { ...snapshot });
  }

  private registerAgentTools(): void {
    if (!this.navigationService) return;
    this.navigationService.SetAgentClientTools(this, [
      {
        Name: 'SwitchInboxView',
        Description: 'Switch the active Inbox view (inbox, needsYou, notifications, unread, needsReply, starred, snoozed, archive, sent, attachments, calendar).',
        ParameterSchema: {
          type: 'object',
          properties: {
            view: {
              type: 'string',
              enum: ['inbox', 'needsYou', 'notifications', 'unread', 'needsReply', 'starred', 'snoozed', 'archive', 'sent', 'attachments', 'calendar'],
            },
          },
          required: ['view'],
        },
        Handler: async (params: Record<string, unknown>) => {
          const parsedView = ParseInboxViewKey(typeof params['view'] === 'string' ? params['view'] : null);
          const isNotificationsTarget = parsedView === 'notifications';
          const nextView: InboxViewKey = isNotificationsTarget ? 'inbox' : parsedView;
          this.SchedulingOpen = false;
          this.ActiveView = nextView;
          this.workspace?.SyncSchedulingStateFromHost?.(false, this.SchedulingSubView);
          if (isNotificationsTarget) {
            this.ActiveChannelID = INBOX_NOTIFICATIONS_CHANNEL_TYPE_ID;
            this.workspace?.ApplyNavigationState({
              View: 'inbox',
              ChannelTypeID: INBOX_NOTIFICATIONS_CHANNEL_TYPE_ID,
            });
            this.UpdateQueryParams({
              view: null,
              channel: 'notifications',
              schedView: null,
            });
          } else {
            this.workspace?.ApplyNavigationState({ View: nextView });
            this.UpdateQueryParams({
              view: nextView === 'inbox' ? null : nextView,
              schedView: null,
            });
          }
          this.publishAgentContext();
          return {
            Success: true,
            Data: {
              ActiveView: nextView,
              ActiveChannelID: isNotificationsTarget ? 'notifications' : this.ActiveChannelID,
            },
          };
        },
      },
      {
        Name: 'RefreshInbox',
        Description: 'Reload Inbox channels, threads, rules, and governance state.',
        ParameterSchema: { type: 'object', properties: {} },
        Handler: async () => {
          await this.workspace?.Refresh();
          return { Success: true };
        },
      },
      {
        Name: 'OpenConnectedAccounts',
        Description: 'Navigate to My Connected Accounts to manage Inbox channel connections.',
        ParameterSchema: { type: 'object', properties: {} },
        Handler: async () => {
          await this.OnOpenConnectedAccountsRequested(
            new OpenConnectedAccountsRequestedEventArgs('ChannelRegistry'),
          );
          return { Success: true };
        },
      },
    ]);
  }
}

/** Tree-shaking anchor retained by InboxDashboardsModule & manifests. */
export function LoadInboxDashboardResource(): void {
  // Importing this module executes @RegisterClass(BaseResourceComponent, 'InboxResource').
}
