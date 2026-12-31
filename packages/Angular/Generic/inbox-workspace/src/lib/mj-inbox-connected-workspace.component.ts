import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  OnDestroy,
  OnInit,
  Output,
  ViewChild,
  inject,
} from '@angular/core';
import type { InboxDocumentUrlProvider } from './inbox-document-preview';
import { BaseEntity, type BaseEntityEvent, type IMetadataProvider } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { MJEventType, MJGlobal, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import {
  AfterBulkThreadActionEventArgs,
  ApplyInboxMentionFeedback,
  ApplyLayoutPrefsToInboxUserSettings,
  ApplyThreadMutationToViewCounts,
  BeforeBulkThreadActionEventArgs,
  ComputeInboxThreadListFingerprint,
  CreateFailClosedGovernancePolicy,
  DEFAULT_INBOX_USER_SETTINGS,
  INBOX_MIRROR_SNOOZE_SETTING_KEY,
  INBOX_USER_SETTINGS_KEY,
  InboxMultiSelectChangedEventArgs,
  InboxRecordKeysEqual,
  InboxUserSettingsToLayoutPrefs,
  InboxViewStateChangedEventArgs,
  LEGACY_INBOX_LAYOUT_SETTING_KEY,
  LEGACY_INBOX_TRIAGE_STEERING_SETTING_KEY,
  NormalizeInboxLayoutPrefs,
  OpenConnectedAccountsRequestedEventArgs,
  ParseInboxUserSettings,
  RecordOpenRequestedEventArgs,
  SelectVisibleThreads,
  SerializeInboxUserSettings,
  CreateInitialStreamState,
  type InboxEntityLinkModel,
  type InboxLinkFeedbackKind,
  type InboxRuleModel,
  type InboxThreadActionKind,
  type InboxThreadActionOptions,
  type InboxThreadModel,
  type InboxUserSettings,
  type InboxUserViewModel,
  type InboxViewKey,
  type InboxAccountModel,
  type InboxWorkspaceData,
  type InboxWorkspaceLayoutPrefs,
  type InboxWorkspaceViewCounts,
} from '@memberjunction/inbox-core';

/** Notification event emitted upward by {@link MJInboxConnectedWorkspaceComponent} for host shell toasts. */
export interface InboxWorkspaceNotificationEvent {
  Message: string;
  Style: 'success' | 'error' | 'info' | 'warning';
}

/** `MJ: User Settings` key storing Triage Plan rollback snapshots. */
const INBOX_TRIAGE_PLAN_SNAPSHOTS_SETTING_KEY = 'Inbox/TriagePlanSnapshots';
/** Global event code raised on `MJGlobal` when a space/source permission grant is revoked. */
const INBOX_SPACE_GRANT_REVOKED_EVENT_CODE = 'MJ:Inbox:SpaceGrantRevoked';
import type { InboxWorkspaceControllerCallbacks } from '@memberjunction/inbox-core/dom';
import {
  MJConnectAccountDialogComponent,
  type ConnectDialogAccountConnectedEvent,
  type SavePostConnectBindingsResult,
} from '@memberjunction/ng-connected-accounts';
import { MJInboxWorkspaceComponent } from '@memberjunction/ng-inbox';
import {
  MJInboxSchedulingPanelComponent,
  type InboxSchedulingSubView,
} from './mj-inbox-scheduling-panel.component';
import {
  MJInboxNotificationPanelComponent,
  type InboxNotificationPanelToastEvent,
} from './mj-inbox-notification-panel.component';
import type {
  InboxFeedViewCounts,
  NotificationNavigationIntent,
} from '@memberjunction/notifications-core';
import { INBOX_PREFETCH_PAGE_SIZE, InboxEngine } from './inbox-engine';
import {
  DEFAULT_INBOX_PAGE_SIZE,
  InboxRemoteDataAdapter,
  ResolveEffectiveSnoozeUntilIso,
  RuleModelToServerJson,
  ScrubRevokedThreadState,
} from './inbox-remote-adapter';

/**
 * L3A MJ-bound Unified Inbox workspace (`<mj-inbox-connected-workspace>`).
 * Wired directly to all RO-3 Inbox remote operations through `this.ProviderToUse`.
 * Strictly Router-free and Explorer-free: emits `RecordOpenRequested`,
 * `OpenConnectedAccountsRequested`, and `ViewStateChanged` intents upward to any host.
 */
@Component({
  standalone: true,
  selector: 'mj-inbox-connected-workspace',
  imports: [
    MJInboxWorkspaceComponent,
    MJConnectAccountDialogComponent,
    MJInboxSchedulingPanelComponent,
    MJInboxNotificationPanelComponent,
  ],
  host: {
    'data-mj-ui-layer': 'L3A',
    'data-mj-ui-name': 'mj-inbox-connected-workspace',
    style: 'display:flex;flex-direction:column;width:100%;height:100%;min-height:0;',
  },
  template: `
    @if (ShowFullNotificationPanel) {
      <mj-inbox-notification-panel
        [Provider]="ProviderToUse"
        [ActiveView]="NotificationPanelView"
        [SelectedNotificationID]="ActiveNotificationID"
        [HasConnectedAccounts]="HasConnectedAccounts"
        [CompactPinnedStrip]="false"
        (ViewChanged)="OnNotificationPanelViewChanged($event)"
        (NotificationSelected)="OnNotificationSelected($event)"
        (ThreadSelected)="OnNotificationPanelThreadSelected($event)"
        (NavigateIntent)="NotificationNavigateRequested.emit($event)"
        (ConnectAccountRequested)="OpenConnectAccountDialog()"
        (StartConnectTourRequested)="StartConnectTourRequested.emit()"
        (PreferencesRequested)="NotificationPreferencesRequested.emit()"
        (ViewCountsUpdated)="OnNotificationViewCountsUpdated($event)"
        (Toast)="OnNotificationPanelToast($event)"
        (CloseNotificationMode)="OnCloseNotificationMode()"
      />
    } @else if (ShowCompactNeedsYouStrip) {
      <mj-inbox-notification-panel
        [Provider]="ProviderToUse"
        [ActiveView]="'inbox'"
        [HasConnectedAccounts]="HasConnectedAccounts"
        [CompactPinnedStrip]="true"
        (ViewChanged)="OnNotificationPanelViewChanged($event)"
        (NotificationSelected)="OnNotificationSelected($event)"
        (NavigateIntent)="NotificationNavigateRequested.emit($event)"
        (ViewCountsUpdated)="OnNotificationViewCountsUpdated($event)"
        (Toast)="OnNotificationPanelToast($event)"
      />
    }
    <mj-inbox-workspace
      #workspace
      [style.display]="ShowFullNotificationPanel ? 'none' : 'flex'"
      [LayoutPrefs]="LayoutPrefs"
      [Data]="WorkspaceData"
      [Callbacks]="WorkspaceCallbacks"
      [CurrentUserAddress]="CurrentUserEmail"
      [CurrentUserID]="CurrentUserID"
      [OutboxSettlementRetryDelayMs]="OutboxSettlementRetryDelayMs"
      [ShowSchedulingTab]="true"
      [SchedulingActive]="SchedulingOpen"
      (RecordOpenRequested)="RecordOpenRequested.emit($event)"
      (OpenConnectedAccountsRequested)="OpenConnectedAccountsRequested.emit($event)"
      (ConnectAccountRequested)="OpenConnectAccountDialog()"
      (ViewStateChanged)="OnWorkspaceViewStateChanged($event)"
      (MultiSelectChanged)="MultiSelectChanged.emit($event)"
      (BeforeBulkThreadAction)="BeforeBulkThreadAction.emit($event)"
      (AfterBulkThreadAction)="AfterBulkThreadAction.emit($event)"
    >
      @if (SchedulingOpen) {
        <mj-inbox-scheduling-panel
          mjInboxSchedulingContent
          [Provider]="ProviderToUse"
          [ActiveSubView]="SchedulingSubView"
          (SubViewChanged)="OnSchedulingSubViewChanged($event)"
          (OpenConnectedAccountsRequested)="OpenConnectedAccountsRequested.emit($event)"
          (Notification)="Notification.emit($event)"
        />
      }
    </mj-inbox-workspace>
    <mj-connect-account-dialog
      [Visible]="ConnectAccountDialogVisible"
      [Provider]="ProviderToUse"
      [DefaultEnableInboxChannels]="true"
      [ShowOpenFullBindings]="false"
      [PreferredCategories]="ConnectDialogPreferredCategories"
      (Closed)="OnConnectAccountDialogClosed()"
      (AccountConnected)="OnConnectedAccountCreatedInInbox($event)"
      (BindingsSaved)="OnConnectAccountBindingsSaved($event)"
    />
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MJInboxConnectedWorkspaceComponent
  extends BaseAngularComponent
  implements OnInit, OnDestroy
{
  private readonly cdr = inject(ChangeDetectorRef);

  @ViewChild('workspace') private workspaceComp?: MJInboxWorkspaceComponent;

  private initialView: InboxViewKey = 'inbox';
  private initialChannelID: string | null = null;
  private initialAccountID: string | null = null;
  private initialThreadID: string | null = null;
  public ActiveNotificationID: string | null = null;
  private activeView: InboxViewKey = 'inbox';
  private activeUserViewID: string | null = null;
  private activeChannelID: string | null = null;
  private activeAccountID: string | null = null;
  private activeHasAttachmentsOnly = false;
  private activeSelectedThreadID: string | null = null;
  private isLoaded = false;
  private hasStartedInitialRefresh = false;
  private hasEmittedWorkspaceLoaded = false;
  private isDestroyed = false;
  private static readonly QUIET_BACKGROUND_REFRESH_DEBOUNCE_MS = 800; // coalesces bursty BaseEntity remote-invalidate sync events into one zero-flash refresh
  private isSyncingAll = false;
  private isRefreshingFromBackground = false;
  private pendingQuietRefresh = false;
  private pendingQuietForceRefresh = false;
  private dragDrainTimer: ReturnType<typeof setTimeout> | null = null;
  private quietRefreshRetryCount = 0;
  private static readonly MAX_FORCED_QUIET_REFRESH_RETRIES = 3; // bounds transient forced-refresh retry attempts on network blips before yielding to next poll
  private static readonly DRAG_DRAIN_POLL_MS = 200; // polls splitter drag release every 200ms to flush deferred quiet refreshes cleanly
  private quietRefreshSeq = 0;
  private backgroundRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  private autoSyncTimer: ReturnType<typeof setInterval> | null = null;
  private autoSyncTimerIntervalSec = -1;
  private lastPersistedSettingsJson: string | null = null;
  private hydratedForUserId: string | null = null;
  private hasPendingSettingsFlush = false;
  private isHydratingSettings = false;
  private pendingLayoutDeltaBeforeHydration: Partial<InboxWorkspaceLayoutPrefs> | null = null;
  private pageHideHandler: (() => void) | null = null;
  private visibilityChangeHandler: (() => void) | null = null;

  // Per-thread hydration sequence, global revocation epoch, & in-flight map prevent stale pre-revocation responses.
  private readonly hydrateSeqByThread = new UUIDMap<number>();
  private readonly activeHydrations = new UUIDMap<Promise<void>>();
  private hydrationRevocationEpoch = 0;
  private revocationSub: { unsubscribe: () => void } | null = null;
  private slotSeq = 0;
  /** Thread ID that `WorkspaceData.SlotContributions` belong to (`undefined` = none loaded; `null` = no thread selected). */
  private slotContributionsThreadID: string | null | undefined = undefined;
  private viewQuerySeq = 0;
  private loadedRowCount = 0;
  private lastNonCalendarView: InboxViewKey = 'inbox';
  private readonly outboxThreadByMessageId = new UUIDMap<string>();
  private readonly discardedThreadIds = new UUIDSet();
  private readonly readStateGuardByThread = new UUIDMap<{
    IsRead: boolean;
    StartSeq: number;
    SettledSeq: number | null;
  }>();
  private readStateMutationSeq = 0;

  public WorkspaceData: InboxWorkspaceData = {
    Threads: [],
    TotalThreadCount: 0,
    ChannelTypes: [],
    Accounts: [],
    Rules: [],
    Governance: {
      EffectivePolicy: CreateFailClosedGovernancePolicy(),
      LockedByTier: {},
      AppliedPolicyIDs: [],
      UserPolicyID: null,
    },
    PromotionSinks: [],
    PromotionTargets: [],
    RecipientCandidates: [],
    TriagePromptOptions: [],
    DraftPromptOptions: [],
    SlotContributions: [],
    IsLoading: true,
    LoadError: null,
  };

  public WorkspaceCallbacks: InboxWorkspaceControllerCallbacks = {};
  public LayoutPrefs: InboxWorkspaceLayoutPrefs = NormalizeInboxLayoutPrefs(null);
  private userSettings: InboxUserSettings = ParseInboxUserSettings(
    JSON.stringify(DEFAULT_INBOX_USER_SETTINGS),
  );
  public LoadError: string | null = null;
  public ConnectAccountDialogVisible = false;
  public readonly ConnectDialogPreferredCategories: readonly string[] = ['Communication', 'Productivity'];
  private pendingConnectedAccountRefresh = false;
  @Input() public OutboxSettlementRetryDelayMs?: number;

  public get CurrentUserEmail(): string | null {
    try {
      return this.ProviderToUse?.CurrentUser?.Email ?? null;
    } catch {
      return null;
    }
  }

  public get CurrentUserID(): string | null {
    try {
      return this.ProviderToUse?.CurrentUser?.ID ?? null;
    } catch {
      return null;
    }
  }

  @Input()
  public set InitialView(value: InboxViewKey) {
    if (value === this.initialView) return;
    this.initialView = value;
    this.setActiveView(value);
    if (this.isLoaded) {
      this.ApplyNavigationState({ View: value });
    }
  }
  public get InitialView(): InboxViewKey {
    return this.initialView;
  }

  @Input()
  public set InitialChannelID(value: string | null) {
    if (this.sameSelectedThread(value, this.initialChannelID)) return;
    this.initialChannelID = value;
    this.activeChannelID = value;
    if (this.isLoaded) {
      this.ApplyNavigationState({ ChannelTypeID: value });
    }
  }
  public get InitialChannelID(): string | null {
    return this.initialChannelID;
  }

  @Input()
  public set InitialAccountID(value: string | null) {
    if (value === this.initialAccountID) return;
    this.initialAccountID = value;
    if (this.isLoaded) {
      this.ApplyNavigationState({ AccountID: value });
    } else {
      this.activeAccountID = value;
    }
  }
  public get InitialAccountID(): string | null {
    return this.initialAccountID;
  }

  @Input()
  public set InitialThreadID(value: string | null) {
    if (this.sameSelectedThread(value, this.initialThreadID)) return;
    this.initialThreadID = value;
    if (this.isLoaded) {
      this.ApplyNavigationState({ SelectedThreadID: value });
    }
  }
  public get InitialThreadID(): string | null {
    return this.initialThreadID;
  }

  @Input()
  public set InitialNotificationID(value: string | null) {
    if (this.sameSelectedThread(value, this.ActiveNotificationID)) return;
    this.ActiveNotificationID = value;
    this.cdr.markForCheck();
  }
  public get InitialNotificationID(): string | null {
    return this.ActiveNotificationID;
  }

  public get HasConnectedAccounts(): boolean {
    return this.WorkspaceData.Accounts.some((account) => account.AccountScope !== 'NativeVirtual');
  }

  public get NotificationPanelView(): 'inbox' | 'needsYou' | 'notifications' | 'unread' {
    if (
      this.activeView === 'inbox' ||
      this.activeView === 'needsYou' ||
      this.activeView === 'notifications' ||
      this.activeView === 'unread'
    ) {
      return this.activeView;
    }
    return 'notifications';
  }

  private notificationFeedTotalCount = 0;

  public get ShowFullNotificationPanel(): boolean {
    if (this.SchedulingOpen) return false;
    if (this.ActiveNotificationID) return true;
    // Decision A2: Unified feed panel owns `notifications`, `needsYou`, and `unread` views
    // (returning merged threads + notifications for `needsYou`/`unread` and notifications-only for `notifications`).
    if (
      this.activeView === 'notifications' ||
      this.activeView === 'needsYou' ||
      this.activeView === 'unread'
    ) {
      return true;
    }
    if (
      !this.HasConnectedAccounts &&
      this.WorkspaceData.Threads.length === 0 &&
      !this.WorkspaceData.IsLoading &&
      !this.WorkspaceData.LoadError &&
      this.activeView === 'inbox' &&
      this.notificationFeedTotalCount > 0
    ) {
      return true;
    }
    return false;
  }

  public get ShowCompactNeedsYouStrip(): boolean {
    return (
      !this.ShowFullNotificationPanel &&
      !this.SchedulingOpen &&
      this.activeView === 'inbox' &&
      !this.WorkspaceData.IsLoading &&
      !this.WorkspaceData.LoadError
    );
  }

  public OnNotificationPanelViewChanged(
    view: 'inbox' | 'needsYou' | 'notifications' | 'unread',
  ): void {
    const hadNotification = this.ActiveNotificationID !== null;
    if (hadNotification && view !== 'notifications') {
      this.ActiveNotificationID = null;
      this.NotificationSelected.emit(null);
    }
    this.setActiveView(view);
    this.initialView = view;
    if (view === 'inbox' && this.HasConnectedAccounts) {
      this.ApplyNavigationState({ View: 'inbox', SelectedThreadID: this.activeSelectedThreadID });
      void this.loadThreadsForActiveView(false);
    }
    this.ViewStateChanged.emit(
      new InboxViewStateChangedEventArgs(
        view,
        this.activeChannelID,
        this.activeSelectedThreadID,
        this.activeHasAttachmentsOnly,
        this.activeAccountID,
      ),
    );
    this.cdr.markForCheck();
  }

  public OnNotificationPanelThreadSelected(threadId: string): void {
    this.ActiveNotificationID = null;
    this.NotificationSelected.emit(null);
    this.setActiveView('inbox');
    this.initialView = 'inbox';
    this.activeSelectedThreadID = threadId;
    this.initialThreadID = threadId;
    this.ApplyNavigationState({ View: 'inbox', SelectedThreadID: threadId });
    void this.loadThreadsForActiveView(false);
    this.ViewStateChanged.emit(
      new InboxViewStateChangedEventArgs(
        'inbox',
        this.activeChannelID,
        threadId,
        this.activeHasAttachmentsOnly,
        this.activeAccountID,
      ),
    );
    this.cdr.markForCheck();
  }

  public OnNotificationSelected(notificationId: string | null): void {
    this.ActiveNotificationID = notificationId;
    this.NotificationSelected.emit(notificationId);
    this.cdr.markForCheck();
  }

  public OnNotificationViewCountsUpdated(counts: InboxFeedViewCounts): void {
    this.notificationFeedTotalCount = counts.Notifications;
    const existing = this.WorkspaceData.ViewCounts;
    this.WorkspaceData = {
      ...this.WorkspaceData,
      ViewCounts: {
        Inbox: existing?.Inbox ?? counts.Inbox,
        InboxUnread: existing?.InboxUnread ?? counts.InboxUnread,
        NeedsReply: existing?.NeedsReply ?? counts.NeedsReply,
        Starred: existing?.Starred ?? counts.Starred,
        Snoozed: existing?.Snoozed ?? counts.Snoozed,
        Archive: existing?.Archive ?? counts.Archive,
        Sent: existing?.Sent ?? counts.Sent,
        Attachments: existing?.Attachments ?? counts.Attachments,
        CustomViews: existing?.CustomViews,
        NeedsYou: counts.NeedsYou,
        Notifications: counts.Notifications,
        NotificationsUnread: counts.NotificationsUnread,
        Unread: counts.Unread,
      },
    };
    this.cdr.markForCheck();
  }

  public OnNotificationPanelToast(event: InboxNotificationPanelToastEvent): void {
    this.Notification.emit(event);
  }

  public OnCloseNotificationMode(): void {
    this.ActiveNotificationID = null;
    this.NotificationSelected.emit(null);
    const wasNonThreadView =
      this.activeView === 'notifications' ||
      this.activeView === 'needsYou' ||
      this.activeView === 'unread';
    if (wasNonThreadView) {
      this.setActiveView('inbox');
      this.initialView = 'inbox';
      // Always synchronize hidden workspace controller state and reload threads immediately (Opus H1).
      this.ApplyNavigationState({ View: 'inbox', SelectedThreadID: this.activeSelectedThreadID });
      void this.loadThreadsForActiveView(false);
      this.ViewStateChanged.emit(
        new InboxViewStateChangedEventArgs(
          'inbox',
          this.activeChannelID,
          this.activeSelectedThreadID,
          this.activeHasAttachmentsOnly,
          this.activeAccountID,
        ),
      );
    }
    this.cdr.markForCheck();
  }

  @Input() public DocumentUrls?: InboxDocumentUrlProvider;
  @Output() public readonly SemanticDocumentOpenRequested = new EventEmitter<InboxEntityLinkModel>();
  @Output() public readonly RecordOpenRequested = new EventEmitter<RecordOpenRequestedEventArgs>();
  @Output() public readonly OpenConnectedAccountsRequested =
    new EventEmitter<OpenConnectedAccountsRequestedEventArgs>();
  @Output() public readonly NotificationSelected = new EventEmitter<string | null>();
  @Output() public readonly NotificationNavigateRequested =
    new EventEmitter<NotificationNavigationIntent>();
  @Output() public readonly StartConnectTourRequested = new EventEmitter<void>();
  @Output() public readonly NotificationPreferencesRequested = new EventEmitter<void>();
  @Output() public readonly ViewStateChanged = new EventEmitter<InboxViewStateChangedEventArgs>();
  @Output() public readonly MultiSelectChanged = new EventEmitter<InboxMultiSelectChangedEventArgs>();
  @Output() public readonly BeforeBulkThreadAction = new EventEmitter<BeforeBulkThreadActionEventArgs>();
  @Output() public readonly AfterBulkThreadAction = new EventEmitter<AfterBulkThreadActionEventArgs>();
  @Output() public readonly WorkspaceLoaded = new EventEmitter<InboxWorkspaceData>();
  @Output() public readonly Notification = new EventEmitter<InboxWorkspaceNotificationEvent>();
  private schedulingOpen = false;

  @Input()
  public set SchedulingOpen(value: boolean) {
    const next = Boolean(value);
    if (next === this.schedulingOpen) return;
    this.schedulingOpen = next;
    this.workspaceComp?.UpdateSchedulingActive(next);
    this.cdr.markForCheck();
  }
  public get SchedulingOpen(): boolean {
    return this.schedulingOpen;
  }

  @Input() public SchedulingSubView: InboxSchedulingSubView = 'team';
  /** Flags indicating which navigation parameters came explicitly from URL deep links (so they override saved prefs). */
  @Input() public ExplicitQueryParams: {
    View?: boolean;
    Channel?: boolean;
    Thread?: boolean;
    Scheduling?: boolean;
  } | null = null;
  @Output() public readonly SchedulingModeChanged = new EventEmitter<{
    Open: boolean;
    SubView: InboxSchedulingSubView;
    TargetView?: InboxViewKey;
    TargetChannelID?: string | null;
    TargetThreadID?: string | null;
  }>();

  /** Synchronize host-driven Scheduling state (deep link / popstate) without emitting redundant events or overwriting prefs. */
  public SyncSchedulingStateFromHost(open: boolean, subView: InboxSchedulingSubView): void {
    const nextOpen = Boolean(open);
    const changed = nextOpen !== this.schedulingOpen || subView !== this.SchedulingSubView;
    this.schedulingOpen = nextOpen;
    this.SchedulingSubView = subView;
    this.workspaceComp?.UpdateSchedulingActive(nextOpen);
    if (changed) {
      this.cdr.markForCheck();
    }
  }

  public SetSchedulingOpen(open: boolean, targetView?: InboxViewKey): void {
    const prevView = this.activeView;
    const prevUserViewID = this.activeUserViewID;
    const capturedSubView = this.SchedulingSubView;
    const resolvedTargetView = !open ? (targetView ?? this.activeView) : undefined;
    const viewChanged = Boolean(resolvedTargetView && resolvedTargetView !== prevView);
    if (this.schedulingOpen === open && !viewChanged) return;
    this.schedulingOpen = open;
    this.workspaceComp?.UpdateSchedulingActive(open);

    // Note: UpdateSchedulingActive(false) may already have restored the underlying view via
    // applyInboxViewTransition -> OnViewStateChanged -> loadThreadsForActiveView; capture
    // post-sync state so we avoid issuing a duplicate thread request (Astra R6-M4).
    const viewAfterSync = this.activeView;
    const userViewAfterSync = this.activeUserViewID;

    let needsInboxLoad = false;
    let restoredSelectedThreadId: string | null = null;
    if (!open && resolvedTargetView) {
      const liveStream = this.workspaceComp?.GetStreamState();
      this.setActiveView(resolvedTargetView);
      this.initialView = resolvedTargetView;
      if (resolvedTargetView === 'calendar') {
        this.activeUserViewID = null;
        this.activeSelectedThreadID = null;
        this.initialThreadID = null;
      } else {
        this.activeUserViewID = this.isLoaded
          ? (liveStream?.ActiveUserViewID ?? this.activeUserViewID)
          : this.activeUserViewID;
        restoredSelectedThreadId = this.isLoaded
          ? (liveStream?.SelectedThreadID ?? this.activeSelectedThreadID ?? this.initialThreadID)
          : (this.activeSelectedThreadID ?? this.initialThreadID);
        this.activeSelectedThreadID = restoredSelectedThreadId;
        this.initialThreadID = restoredSelectedThreadId;
        const alreadyLoadedBySync =
          viewAfterSync === resolvedTargetView &&
          UUIDsEqual(userViewAfterSync, this.activeUserViewID) &&
          (prevView === 'calendar' || prevView !== resolvedTargetView);
        needsInboxLoad =
          this.isLoaded &&
          !alreadyLoadedBySync &&
          (prevView === 'calendar' ||
            prevView !== resolvedTargetView ||
            !UUIDsEqual(this.activeUserViewID, prevUserViewID));
      }
      const liveView = liveStream?.ActiveView;
      if (this.isLoaded && liveView && liveView !== resolvedTargetView) {
        this.workspaceComp?.ApplyNavigationState({
          View: resolvedTargetView,
          ChannelTypeID: this.activeChannelID,
          SelectedThreadID: resolvedTargetView === 'calendar' ? null : restoredSelectedThreadId,
        });
      }
    }

    // Persist preferences using capturedSubView BEFORE emitting SchedulingModeChanged so a
    // synchronous URL echo from the host cannot reset SchedulingSubView before save (Astra M1).
    this.saveLayoutPrefsToUserSettings({
      ...this.LayoutPrefs,
      SchedulingOpen: open,
      SchedulingSubView: capturedSubView,
      ...(resolvedTargetView ? { ActiveView: resolvedTargetView } : {}),
    });

    // If cold hydration is still in flight when exiting Scheduling, explicitly buffer the user's
    // target view even if it equals the pre-hydration default ('inbox') so saved preferences
    // (e.g. ActiveView='calendar') cannot overwrite the explicit exit intent (Astra R5-M4).
    if (this.isHydratingSettings && !open && resolvedTargetView) {
      this.pendingLayoutDeltaBeforeHydration = {
        ...(this.pendingLayoutDeltaBeforeHydration ?? {}),
        SchedulingOpen: false,
        ActiveView: resolvedTargetView,
        ...(resolvedTargetView === 'calendar' ? { ActiveUserViewID: null } : {}),
      };
    }

    this.SchedulingModeChanged.emit({
      Open: open,
      SubView: capturedSubView,
      ...(resolvedTargetView
        ? {
            TargetView: resolvedTargetView,
            TargetChannelID: this.activeChannelID,
            TargetThreadID: resolvedTargetView === 'calendar' ? null : restoredSelectedThreadId,
          }
        : {}),
    });

    if (needsInboxLoad) {
      if (this.activeUserViewID) {
        void this.loadThreadsForUserView(this.activeUserViewID);
      } else {
        void this.loadThreadsForActiveView(false);
      }
    }
    if (!open && this.isLoaded && resolvedTargetView && resolvedTargetView !== 'calendar' && restoredSelectedThreadId) {
      void this.ensureThreadHydratedAndSlotsLoaded(restoredSelectedThreadId, false);
    }

    this.cdr.markForCheck();
  }

  private setActiveView(view: InboxViewKey): void {
    this.activeView = view;
    if (view !== 'calendar') {
      this.lastNonCalendarView = view;
    }
  }

  private resolveInboxTargetViewOnSchedulingExit(): InboxViewKey {
    if (!this.isLoaded) {
      return this.activeView !== 'calendar' ? this.activeView : this.lastNonCalendarView;
    }
    const liveView = this.workspaceComp?.GetStreamState()?.ActiveView;
    if (liveView && liveView !== 'calendar') {
      return liveView;
    }
    return this.activeView !== 'calendar' ? this.activeView : this.lastNonCalendarView;
  }

  public OnSchedulingSubViewChanged(subView: InboxSchedulingSubView): void {
    if (this.SchedulingSubView === subView) return;
    this.SchedulingSubView = subView;
    this.SchedulingModeChanged.emit({ Open: this.SchedulingOpen, SubView: subView });
    this.saveLayoutPrefsToUserSettings({
      ...this.LayoutPrefs,
      SchedulingOpen: this.SchedulingOpen,
      SchedulingSubView: subView,
    });
    this.cdr.markForCheck();
  }

  public OpenConnectAccountDialog(): void {
    this.ConnectAccountDialogVisible = true;
    this.pendingConnectedAccountRefresh = false;
    this.cdr.markForCheck();
  }

  public OnConnectAccountDialogClosed(): void {
    const needsRefresh = this.pendingConnectedAccountRefresh;
    this.ConnectAccountDialogVisible = false;
    this.pendingConnectedAccountRefresh = false;
    this.cdr.markForCheck();
    if (needsRefresh) {
      void this.Refresh();
    }
  }

  public OnConnectedAccountCreatedInInbox(_event: ConnectDialogAccountConnectedEvent): void {
    this.pendingConnectedAccountRefresh = true;
  }

  public async OnConnectAccountBindingsSaved(result: SavePostConnectBindingsResult): Promise<void> {
    this.ConnectAccountDialogVisible = false;
    this.pendingConnectedAccountRefresh = false;
    this.cdr.markForCheck();

    const channelSummary =
      result.EnabledChannelNames.length > 0
        ? `Enabled ${result.EnabledChannelNames.join(' & ')} in Unified Inbox.`
        : 'Saved connected account access settings.';
    this.Notification.emit({ Message: channelSummary, Style: 'success' });

    await this.Refresh();
    const provider = this.resolveProvider();
    if (!provider || this.isDestroyed || result.EnabledInboxAccountIds.length === 0) {
      return;
    }
    const adapter = new InboxRemoteDataAdapter(provider);
    for (const accountId of result.EnabledInboxAccountIds) {
      if (this.isDestroyed) break;
      try {
        await adapter.SyncAccount(accountId);
      } catch {
        // Non-fatal: periodic/manual sync can retry transient provider errors.
      }
    }
    if (!this.isDestroyed) {
      await this.refreshWorkspaceInPlace();
    }
  }

  public async ngOnInit(): Promise<void> {
    this.WorkspaceCallbacks = this.buildCallbacks();
    this.subscribeToSpaceGrantRevokedEvents();
    this.attachSettingsFlushListeners();
    const loadedSynchronously = this.tryHydrateLayoutPrefsSync();
    if (!loadedSynchronously) {
      await this.loadLayoutPrefsFromUserSettings();
      if (this.isDestroyed) return;
    }
    void this.loadCategoriesForSettings();
    if (!this.hasStartedInitialRefresh) {
      await this.Refresh();
    }
    this.configureAutoSyncTimer();
  }

  private static readonly REVOCATION_GRANT_ENTITY_NAMES: ReadonlySet<string> = new Set([
    'mj: inbox accounts',
    'mj: graph permissions',
    'mj: resource permissions',
    'mj: user roles',
    'mj: entity permissions',
    'mj: user connected account bindings',
  ]);

  private subscribeToSpaceGrantRevokedEvents(): void {
    this.revocationSub?.unsubscribe();
    this.revocationSub = MJGlobal.Instance.GetEventListener().subscribe((event) => {
      if (this.isDestroyed || !event || event.event !== MJEventType.ComponentEvent) return;
      if (event.eventCode === INBOX_SPACE_GRANT_REVOKED_EVENT_CODE) {
        const args = event.args as { UserID?: string | null } | undefined;
        const currentUserId = this.resolveProvider()?.CurrentUser?.ID ?? null;
        if (args?.UserID && currentUserId && !UUIDsEqual(args.UserID, currentUserId)) {
          return;
        }
        this.InvalidatePreviewCache();
        return;
      }
      // Listen to cross-worker / cross-session BaseEntity remote-invalidate, save, and delete push
      // notifications delivered via MJ GraphQL/Redis subscriptions on grant/permission entities (R2-H10).
      if (event.eventCode === BaseEntity.BaseEventCode) {
        const beEvent = event.args as BaseEntityEvent | undefined;
        if (!beEvent || (beEvent.type !== 'remote-invalidate' && beEvent.type !== 'save' && beEvent.type !== 'delete')) {
          return;
        }
        const entityName = beEvent.baseEntity?.EntityInfo?.Name?.trim().toLowerCase() ?? '';
        const isQuietSyncInvalidation =
          beEvent.type === 'remote-invalidate' &&
          (entityName === 'mj: inbox accounts' || entityName === 'mj: inbox threads');
        if (entityName && MJInboxConnectedWorkspaceComponent.REVOCATION_GRANT_ENTITY_NAMES.has(entityName)) {
          this.InvalidatePreviewCache(undefined, isQuietSyncInvalidation);
        }
        if (isQuietSyncInvalidation) {
          this.scheduleQuietBackgroundRefresh();
        }
      }
    });
  }

  private resolveUserInfoEngine(): UserInfoEngine | null {
    const provider = this.resolveProvider();
    try {
      return provider
        ? (UserInfoEngine.GetProviderInstance(provider, UserInfoEngine) as UserInfoEngine)
        : UserInfoEngine.Instance;
    } catch {
      // Never fall back to a different provider's user settings on failure.
      return null;
    }
  }

  private async loadCategoriesForSettings(): Promise<void> {
    const provider = this.resolveProvider();
    if (!provider) return;
    try {
      const adapter = new InboxRemoteDataAdapter(provider);
      const categories = await adapter.LoadActiveCategories();
      if (this.isDestroyed || categories.length === 0) return;
      this.WorkspaceData = { ...this.WorkspaceData, Categories: categories };
      this.cdr.markForCheck();
    } catch {
      // Non-fatal; default categories remain active server-side.
    }
  }

  private isEngineLoadedForUser(
    engine: UserInfoEngine,
    userId: string | null | undefined,
  ): boolean {
    if (!engine.Loaded) return false;
    const loadedUserId = engine.LoadedForUserId;
    if (userId && loadedUserId && !UUIDsEqual(loadedUserId, userId)) {
      return false;
    }
    return true;
  }

  private isEngineLoadedForCurrentUser(
    engine: UserInfoEngine,
    provider: IMetadataProvider | null,
  ): boolean {
    return this.isEngineLoadedForUser(engine, provider?.CurrentUser?.ID);
  }

  private hasEngineUserMismatch(
    engine: UserInfoEngine,
    userId: string | null | undefined,
  ): boolean {
    const loadedUserId = engine.LoadedForUserId;
    return Boolean(userId && loadedUserId && !UUIDsEqual(loadedUserId, userId));
  }

  private tryHydrateLayoutPrefsSync(): boolean {
    const engine = this.resolveUserInfoEngine();
    const provider = this.resolveProvider();
    if (!engine) return true;
    const currentUserId = provider?.CurrentUser?.ID;
    const loadedUserId = engine.LoadedForUserId;
    const hasUserMismatch = Boolean(
      currentUserId && loadedUserId && !UUIDsEqual(loadedUserId, currentUserId),
    );
    const canConfig = Boolean(
      provider && 'RunViews' in provider && typeof provider.RunViews === 'function',
    );
    // On client Network providers, UserInfoEngine.Loaded becomes true before
    // loadClientSensitiveEntities() finishes fetching MJ: User Settings. Always await
    // Config(false) on Network providers so we never hydrate empty rows mid-load.
    if (canConfig && provider?.ProviderType === 'Network') {
      return false;
    }
    if (!this.isEngineLoadedForCurrentUser(engine, provider)) {
      if (canConfig) {
        return false;
      }
      // Never hydrate another user's cached preferences when Config() cannot reload for this user.
      if (hasUserMismatch) {
        return true;
      }
    }
    try {
      this.applyHydratedSettingsFromEngine(engine, provider);
    } catch {
      // Fall back silently to default layout bounds if user settings are unavailable.
    }
    return true;
  }

  private async loadLayoutPrefsFromUserSettings(): Promise<void> {
    const engine = this.resolveUserInfoEngine();
    const provider = this.resolveProvider();
    if (!engine) return;
    const expectedUserId = provider?.CurrentUser?.ID ?? null;
    this.isHydratingSettings = true;
    let hydrationSucceeded = false;
    try {
      const currentUserId = provider?.CurrentUser?.ID;
      const loadedUserId = engine.LoadedForUserId;
      const hasUserMismatch = Boolean(
        currentUserId && loadedUserId && !UUIDsEqual(loadedUserId, currentUserId),
      );
      const canConfig = Boolean(
        provider && 'RunViews' in provider && typeof provider.RunViews === 'function',
      );
      if (
        canConfig &&
        (provider?.ProviderType === 'Network' || !this.isEngineLoadedForCurrentUser(engine, provider))
      ) {
        await engine.Config(hasUserMismatch, provider!.CurrentUser, provider!);
      }
      if (
        this.isDestroyed ||
        provider !== this.resolveProvider() ||
        (expectedUserId && !UUIDsEqual(provider?.CurrentUser?.ID, expectedUserId)) ||
        !this.isEngineLoadedForCurrentUser(engine, provider)
      ) {
        return;
      }
      this.applyHydratedSettingsFromEngine(engine, provider);
      hydrationSucceeded = true;
    } catch {
      // Fall back silently to default layout bounds if user settings are unavailable.
    } finally {
      this.isHydratingSettings = false;
      const queuedDelta = this.pendingLayoutDeltaBeforeHydration;
      this.pendingLayoutDeltaBeforeHydration = null;
      if (
        hydrationSucceeded &&
        queuedDelta &&
        Object.keys(queuedDelta).length > 0 &&
        !this.isDestroyed &&
        provider === this.resolveProvider()
      ) {
        this.saveLayoutPrefsToUserSettings(NormalizeInboxLayoutPrefs(queuedDelta, this.LayoutPrefs));
      }
    }
  }

  private applyHydratedSettingsFromEngine(
    engine: UserInfoEngine,
    provider: IMetadataProvider | null,
  ): void {
    const rawUnified = engine.GetSetting(INBOX_USER_SETTINGS_KEY, provider?.CurrentUser);
    const sharedOverlay = readSharedUserSettingsOverlay(
      engine,
      provider?.CurrentUser?.ID,
      rawUnified,
    );
    const rawMirrorSnooze = engine.GetSetting(INBOX_MIRROR_SNOOZE_SETTING_KEY, provider?.CurrentUser);
    const rawLegacyLayout = rawUnified?.trim()
      ? undefined
      : engine.GetSetting(LEGACY_INBOX_LAYOUT_SETTING_KEY, provider?.CurrentUser);
    const rawLegacySteering = rawUnified?.trim()
      ? undefined
      : engine.GetSetting(LEGACY_INBOX_TRIAGE_STEERING_SETTING_KEY, provider?.CurrentUser);
    const hasPersistedSettings = Boolean(
      sharedOverlay ||
        rawUnified?.trim() ||
        rawLegacyLayout?.trim() ||
        rawLegacySteering?.trim() ||
        rawMirrorSnooze?.trim(),
    );
    if (hasPersistedSettings) {
      const parsedSettings = sharedOverlay
        ? ParseInboxUserSettings(SerializeInboxUserSettings(sharedOverlay))
        : ParseInboxUserSettings(
            rawUnified,
            rawLegacyLayout,
            rawLegacySteering,
            rawMirrorSnooze,
          );
      this.userSettings = parsedSettings;
      this.hydratedForUserId = provider?.CurrentUser?.ID ?? engine.LoadedForUserId ?? null;
      if (rawUnified?.trim() || sharedOverlay) {
        this.lastPersistedSettingsJson = SerializeInboxUserSettings(parsedSettings);
      }
      const legacyListCollapsed = extractLegacyListCollapsed(rawLegacyLayout);
      this.LayoutPrefs = InboxUserSettingsToLayoutPrefs(
        parsedSettings,
        legacyListCollapsed ? true : undefined,
      );
      this.applyHydratedNavigationPreferences(parsedSettings);
      this.configureAutoSyncTimer();
    } else {
      this.hydratedForUserId = provider?.CurrentUser?.ID ?? engine.LoadedForUserId ?? null;
    }
    const nextSteering = this.userSettings.Triage.SteeringInstructions.trim();
    const rawSnapshots = engine.GetSetting(
      INBOX_TRIAGE_PLAN_SNAPSHOTS_SETTING_KEY,
      provider?.CurrentUser,
    );
    let lastPlanRevisionID: string | null = this.WorkspaceData.LastPlanRevisionID ?? null;
    if (typeof rawSnapshots === 'string' && rawSnapshots.trim()) {
      try {
        const snaps = JSON.parse(rawSnapshots) as Array<{ PlanRevisionID?: unknown; RevisionID?: unknown }>;
        const first = Array.isArray(snaps) && snaps.length > 0 ? snaps[0] : null;
        if (typeof first?.PlanRevisionID === 'string' && first.PlanRevisionID.trim()) {
          lastPlanRevisionID = first.PlanRevisionID.trim();
        } else if (typeof first?.RevisionID === 'string' && first.RevisionID.trim()) {
          lastPlanRevisionID = first.RevisionID.trim();
        }
      } catch {
        // Ignore malformed snapshot JSON.
      }
    }
    if (
      (nextSteering && nextSteering !== this.WorkspaceData.TriageSteering) ||
      lastPlanRevisionID !== (this.WorkspaceData.LastPlanRevisionID ?? null)
    ) {
      this.WorkspaceData = {
        ...this.WorkspaceData,
        ...(nextSteering ? { TriageSteering: nextSteering } : {}),
        LastPlanRevisionID: lastPlanRevisionID,
      };
    }
    this.cdr.markForCheck();
  }

  private resolveLatestBaseUserSettings(
    engine: UserInfoEngine,
    provider: IMetadataProvider | null,
  ): InboxUserSettings {
    const currentUserId = provider?.CurrentUser?.ID ?? null;
    const isSameHydratedUser =
      !this.hydratedForUserId ||
      !currentUserId ||
      UUIDsEqual(this.hydratedForUserId, currentUserId);
    const localFallback = isSameHydratedUser ? this.userSettings : ParseInboxUserSettings(null);
    if (!this.isEngineLoadedForCurrentUser(engine, provider)) {
      const sameUserOverlay = readSharedUserSettingsOverlayForUser(engine, currentUserId);
      if (sameUserOverlay) {
        return ParseInboxUserSettings(SerializeInboxUserSettings(sameUserOverlay));
      }
      return localFallback;
    }
    const rawFromEngine = engine.GetSetting(INBOX_USER_SETTINGS_KEY, provider?.CurrentUser);
    const sharedOverlay = readSharedUserSettingsOverlay(
      engine,
      currentUserId,
      rawFromEngine,
    );
    if (sharedOverlay) {
      return ParseInboxUserSettings(SerializeInboxUserSettings(sharedOverlay));
    }
    const rawMirrorSnooze = engine.GetSetting(INBOX_MIRROR_SNOOZE_SETTING_KEY, provider?.CurrentUser);
    const rawLegacyLayout = rawFromEngine?.trim()
      ? undefined
      : engine.GetSetting(LEGACY_INBOX_LAYOUT_SETTING_KEY, provider?.CurrentUser);
    const rawLegacySteering = rawFromEngine?.trim()
      ? undefined
      : engine.GetSetting(LEGACY_INBOX_TRIAGE_STEERING_SETTING_KEY, provider?.CurrentUser);
    if (
      rawFromEngine?.trim() ||
      rawLegacyLayout?.trim() ||
      rawLegacySteering?.trim() ||
      rawMirrorSnooze?.trim()
    ) {
      return ParseInboxUserSettings(
        rawFromEngine,
        rawLegacyLayout,
        rawLegacySteering,
        rawMirrorSnooze,
      );
    }
    return localFallback;
  }

  private async saveTriageSteeringToUserSettings(steering: string): Promise<boolean> {
    const cleaned = steering.trim().slice(0, 1500);
    const engine = this.resolveUserInfoEngine();
    const provider = this.resolveProvider();
    if (!engine) {
      return false;
    }
    const initiatingUser = provider?.CurrentUser;
    const initiatingUserId = initiatingUser?.ID ?? null;
    if (this.hasEngineUserMismatch(engine, initiatingUserId)) {
      return false;
    }
    try {
      // Always await any in-flight flush (even if _pendingSettings was already cleared by an active
      // FlushPendingSettings() call) and drain any follow-up debounced writes before saving steering.
      if (typeof engine.FlushPendingSettings === 'function') {
        do {
          this.hasPendingSettingsFlush = false;
          await engine.FlushPendingSettings();
        } while (this.hasPendingSettingsFlush || engine.HasPendingSettings);
      }
      if (
        (initiatingUserId && !UUIDsEqual(provider?.CurrentUser?.ID, initiatingUserId)) ||
        this.hasEngineUserMismatch(engine, initiatingUserId)
      ) {
        return false;
      }
      const latestBase = this.resolveLatestBaseUserSettings(engine, provider);
      const updated: InboxUserSettings = {
        ...latestBase,
        Triage: {
          ...latestBase.Triage,
          SteeringInstructions: cleaned,
        },
      };
      const serialized = SerializeInboxUserSettings(updated);
      const saved = await engine.SetSetting(
        INBOX_USER_SETTINGS_KEY,
        serialized,
        initiatingUser,
      );
      if (!saved) {
        return false;
      }
      // If the provider or engine switched to another user while SetSetting() was awaiting,
      // never publish the initiating user's settings into the new user's overlay or pending queue.
      if (
        (initiatingUserId && !UUIDsEqual(provider?.CurrentUser?.ID, initiatingUserId)) ||
        this.hasEngineUserMismatch(engine, initiatingUserId)
      ) {
        return true;
      }
      let finalSettings = updated;
      let finalSerialized = serialized;
      // If a layout change queued a new debounced write while SetSetting() was in flight,
      // stamp the saved steering onto that queued snapshot so its eventual flush preserves it.
      if (this.hasPendingSettingsFlush || engine.HasPendingSettings) {
        const engineMatchesUser = this.isEngineLoadedForUser(engine, initiatingUserId);
        const queuedRaw = engineMatchesUser
          ? engine.GetSetting(INBOX_USER_SETTINGS_KEY, initiatingUser)
          : undefined;
        if (queuedRaw && queuedRaw !== serialized) {
          const queuedParsed = ParseInboxUserSettings(
            queuedRaw,
            undefined,
            undefined,
            engineMatchesUser
              ? engine.GetSetting(INBOX_MIRROR_SNOOZE_SETTING_KEY, initiatingUser)
              : undefined,
          );
          finalSettings = {
            ...queuedParsed,
            Triage: {
              ...queuedParsed.Triage,
              SteeringInstructions: cleaned,
            },
          };
          finalSerialized = SerializeInboxUserSettings(finalSettings);
          engine.SetSettingDebounced(
            INBOX_USER_SETTINGS_KEY,
            finalSerialized,
            initiatingUser,
          );
          this.hasPendingSettingsFlush = true;
        }
      }
      this.userSettings = finalSettings;
      const engineMatchesUserAfter = this.isEngineLoadedForUser(engine, initiatingUserId);
      writeSharedUserSettingsOverlay(
        engine,
        initiatingUserId,
        finalSettings,
        engineMatchesUserAfter
          ? engine.GetSetting(INBOX_USER_SETTINGS_KEY, initiatingUser)
          : undefined,
      );
      this.lastPersistedSettingsJson = finalSerialized;
      if (!this.isDestroyed) {
        this.WorkspaceData = { ...this.WorkspaceData, TriageSteering: cleaned };
        this.cdr.markForCheck();
      }
      return true;
    } catch {
      return false;
    }
  }

  private applyHydratedNavigationPreferences(settings: InboxUserSettings): void {
    const explicit = this.ExplicitQueryParams;
    const pending = this.pendingLayoutDeltaBeforeHydration;
    // Distinguish a locally initiated Scheduling click (plus its ?view=scheduling URL echo)
    // from a genuine explicit non-scheduling deep link like ?view=snoozed (Astra R3-H1).
    const isLocalSchedulingEcho =
      pending?.SchedulingOpen === true &&
      Boolean(explicit?.Scheduling) &&
      this.initialView === 'inbox';
    const hasExplicitView =
      (!isLocalSchedulingEcho && Boolean(explicit?.View)) ||
      (explicit == null && this.initialView !== 'inbox');
    const hasExplicitChannel = Boolean(explicit?.Channel) || (explicit == null && this.initialChannelID !== null);
    const hasExplicitThread = Boolean(explicit?.Thread) || (explicit == null && this.initialThreadID !== null);
    const hasExplicitScheduling =
      pending?.SchedulingOpen === undefined &&
      (Boolean(explicit?.Scheduling) || (explicit == null && this.SchedulingOpen));
    const hasAnyExplicitNav =
      hasExplicitView || hasExplicitChannel || hasExplicitThread || hasExplicitScheduling;

    if (!hasAnyExplicitNav) {
      const prevSchedulingOpen = this.SchedulingOpen;
      const prevSchedulingSubView = this.SchedulingSubView;
      if (pending?.ActiveView === undefined) {
        this.initialView = settings.Stream.ActiveView;
        this.setActiveView(settings.Stream.ActiveView);
      }
      if (pending?.SchedulingOpen === undefined) {
        this.SchedulingOpen = settings.Calendar.SchedulingOpen;
      }
      if (pending?.SchedulingSubView === undefined) {
        this.SchedulingSubView = settings.Calendar.SchedulingSubView;
      }
      if (
        this.SchedulingOpen !== prevSchedulingOpen ||
        this.SchedulingSubView !== prevSchedulingSubView
      ) {
        this.SchedulingModeChanged.emit({
          Open: this.SchedulingOpen,
          SubView: this.SchedulingSubView,
        });
      }
    }
    if (!hasExplicitChannel && !hasExplicitThread && !hasExplicitScheduling && pending?.ChannelTypeID === undefined) {
      this.initialChannelID = settings.Stream.ChannelTypeID;
      this.activeChannelID = settings.Stream.ChannelTypeID;
    }
    if (!hasAnyExplicitNav && pending?.ActiveUserViewID === undefined) {
      this.activeUserViewID =
        this.activeView === 'calendar' ? null : settings.Stream.ActiveUserViewID;
    }
    if (pending?.HasAttachmentsOnly === undefined) {
      this.activeHasAttachmentsOnly =
        this.activeView === 'attachments' ? false : Boolean(settings.Stream.HasAttachmentsOnly);
    }
    // Push hydrated underlying stream view/channel into the mounted controller whenever Scheduling
    // is active during cold hydration so exiting Scheduling preserves the hydrated channel & view (Astra R3-H1/H2).
    if (this.SchedulingOpen && (!hasExplicitView || !hasExplicitChannel)) {
      this.WorkspaceData = {
        ...this.WorkspaceData,
        InitialView: this.activeView,
        InitialUserViewID: this.activeView === 'calendar' ? null : this.activeUserViewID,
        InitialChannelID: this.activeChannelID,
      };
      this.workspaceComp?.ApplyNavigationState({
        View: this.activeView,
        ChannelTypeID: this.activeChannelID,
      });
    }
  }

  private attachSettingsFlushListeners(): void {
    if (typeof window !== 'undefined' && !this.pageHideHandler) {
      this.pageHideHandler = () => this.flushPendingUserSettings();
      window.addEventListener('pagehide', this.pageHideHandler);
    }
    if (typeof document !== 'undefined' && !this.visibilityChangeHandler) {
      this.visibilityChangeHandler = () => {
        if (document.visibilityState === 'hidden') {
          this.flushPendingUserSettings();
        }
      };
      document.addEventListener('visibilitychange', this.visibilityChangeHandler);
    }
  }

  private detachSettingsFlushListeners(): void {
    if (typeof window !== 'undefined' && this.pageHideHandler) {
      window.removeEventListener('pagehide', this.pageHideHandler);
      this.pageHideHandler = null;
    }
    if (typeof document !== 'undefined' && this.visibilityChangeHandler) {
      document.removeEventListener('visibilitychange', this.visibilityChangeHandler);
      this.visibilityChangeHandler = null;
    }
  }

  private flushPendingUserSettings(): void {
    if (!this.hasPendingSettingsFlush) return;
    this.hasPendingSettingsFlush = false;
    const engine = this.resolveUserInfoEngine();
    if (engine && typeof engine.FlushPendingSettings === 'function') {
      void engine.FlushPendingSettings();
    }
  }

  private saveLayoutPrefsToUserSettings(prefs: InboxWorkspaceLayoutPrefs): void {
    const previousLayout = this.LayoutPrefs;
    const normalized = NormalizeInboxLayoutPrefs(prefs);
    const delta = computeLayoutPrefsDelta(previousLayout, normalized);
    this.LayoutPrefs = normalized;
    this.configureAutoSyncTimer();
    this.cdr.markForCheck();

    // While cold Config() is still loading, buffer ONLY the user's explicit changed fields
    // so we merge them onto the hydrated settings instead of overwriting persisted settings with defaults.
    if (this.isHydratingSettings) {
      const bufferedDelta: Partial<InboxWorkspaceLayoutPrefs> = { ...delta };
      // Switching to a standard view during cold hydration must also explicitly clear any
      // saved custom view / channel / attachments filter when merged onto hydrated settings.
      if (delta.ActiveView !== undefined) {
        if (normalized.ActiveUserViewID === null) {
          bufferedDelta.ActiveUserViewID = null;
        }
        if (normalized.ChannelTypeID === null) {
          bufferedDelta.ChannelTypeID = null;
        }
        if (!normalized.HasAttachmentsOnly) {
          bufferedDelta.HasAttachmentsOnly = false;
        }
        // Explicitly switching to Inbox/Calendar during cold hydration overrides any persisted SchedulingOpen=true (Astra H3).
        if (!normalized.SchedulingOpen) {
          bufferedDelta.SchedulingOpen = false;
        }
      }
      this.pendingLayoutDeltaBeforeHydration = {
        ...(this.pendingLayoutDeltaBeforeHydration ?? {}),
        ...bufferedDelta,
      };
      return;
    }

    // No fields actually changed in this workspace — never overwrite another workspace's newer settings.
    if (Object.keys(delta).length === 0) {
      return;
    }

    const engine = this.resolveUserInfoEngine();
    const provider = this.resolveProvider();
    if (!engine) {
      this.userSettings = ApplyLayoutPrefsToInboxUserSettings(this.userSettings, normalized);
      return;
    }
    const currentUser = provider?.CurrentUser;
    const currentUserId = currentUser?.ID ?? null;
    // Never enqueue or flush a write against an engine currently serving a different user.
    if (this.hasEngineUserMismatch(engine, currentUserId)) {
      this.userSettings = ApplyLayoutPrefsToInboxUserSettings(this.userSettings, normalized);
      return;
    }
    // While another workspace for this user is executing a server-side triage apply/rollback and
    // reloading authoritative settings, buffer layout deltas so a flush cannot overwrite
    // the server-committed steering instructions mid-flight.
    if (isUserSettingsServerMutationInFlight(engine, currentUserId)) {
      enqueueServerMutationBufferedLayoutDelta(engine, currentUserId, delta);
      this.userSettings = ApplyLayoutPrefsToInboxUserSettings(this.userSettings, normalized);
      return;
    }
    const latestBase = this.resolveLatestBaseUserSettings(engine, provider);
    const previousMirrorSnooze = latestBase.Sync.MirrorSnoozeToFolder;
    const mergedLayout = NormalizeInboxLayoutPrefs(delta, InboxUserSettingsToLayoutPrefs(latestBase));
    const mergedSettings = ApplyLayoutPrefsToInboxUserSettings(latestBase, mergedLayout);
    this.userSettings = mergedSettings;
    if (currentUserId) {
      this.hydratedForUserId = currentUserId;
    }
    const serialized = SerializeInboxUserSettings(mergedSettings);
    const mirrorSnoozeChanged = mergedSettings.Sync.MirrorSnoozeToFolder !== previousMirrorSnooze;
    if (serialized === this.lastPersistedSettingsJson && !mirrorSnoozeChanged) {
      return;
    }
    this.lastPersistedSettingsJson = serialized;
    try {
      engine.SetSettingDebounced(
        INBOX_USER_SETTINGS_KEY,
        serialized,
        currentUser,
      );
      if (mirrorSnoozeChanged) {
        engine.SetSettingDebounced(
          INBOX_MIRROR_SNOOZE_SETTING_KEY,
          String(mergedSettings.Sync.MirrorSnoozeToFolder),
          currentUser,
        );
      }
      this.hasPendingSettingsFlush = true;
    } catch {
      // Non-fatal; layout remains active in memory.
    }
    const engineMatchesUser = this.isEngineLoadedForUser(engine, currentUserId);
    writeSharedUserSettingsOverlay(
      engine,
      currentUserId,
      mergedSettings,
      engineMatchesUser
        ? engine.GetSetting(INBOX_USER_SETTINGS_KEY, currentUser)
        : undefined,
    );
  }

  public ngOnDestroy(): void {
    this.flushPendingUserSettings();
    this.detachSettingsFlushListeners();
    this.isDestroyed = true;
    this.revocationSub?.unsubscribe();
    this.revocationSub = null;
    this.clearBackgroundRefreshTimer();
    this.clearAutoSyncTimer();
  }

  private clearBackgroundRefreshTimer(): void {
    if (this.backgroundRefreshTimer !== null) {
      clearTimeout(this.backgroundRefreshTimer);
      this.backgroundRefreshTimer = null;
    }
    if (this.dragDrainTimer !== null) {
      clearTimeout(this.dragDrainTimer);
      this.dragDrainTimer = null;
    }
  }

  /** R3-M13: Guarantees queued quiet refreshes drain promptly once splitter dragging completes, even with auto-sync off. */
  private scheduleDragCompletionDrain(): void {
    if (this.isDestroyed || this.dragDrainTimer !== null) return;
    this.dragDrainTimer = setTimeout(() => {
      this.dragDrainTimer = null;
      if (this.isDestroyed || !this.pendingQuietRefresh) return;
      if (this.workspaceComp?.IsDraggingSplitter()) {
        this.scheduleDragCompletionDrain();
        return;
      }
      if (!this.isSyncingAll && !this.isRefreshingFromBackground) {
        const trailingForce = this.pendingQuietForceRefresh;
        this.pendingQuietRefresh = false;
        this.pendingQuietForceRefresh = false;
        void this.refreshAccountsAndWorkspaceQuietly(trailingForce);
      }
    }, MJInboxConnectedWorkspaceComponent.DRAG_DRAIN_POLL_MS);
  }

  private scheduleQuietBackgroundRefresh(): void {
    if (this.isDestroyed || !this.isLoaded) return;
    if (this.isSyncingAll || this.workspaceComp?.IsDraggingSplitter()) {
      this.pendingQuietRefresh = true;
      this.pendingQuietForceRefresh = true;
      if (this.workspaceComp?.IsDraggingSplitter()) {
        this.scheduleDragCompletionDrain();
      }
      return;
    }
    this.clearBackgroundRefreshTimer();
    this.backgroundRefreshTimer = setTimeout(() => {
      this.backgroundRefreshTimer = null;
      void this.refreshAccountsAndWorkspaceQuietly(true);
    }, MJInboxConnectedWorkspaceComponent.QUIET_BACKGROUND_REFRESH_DEBOUNCE_MS);
  }

  private computeAccountsSyncFingerprint(accounts: ReadonlyArray<InboxAccountModel>): string {
    // M11 / R3-M13: Include channel identity, driver class, display label, and all scheduling policy/ownership fields
    return accounts
      .map(
        (a) =>
          `${a.ID}|${a.ChannelTypeID ?? ''}|${a.DriverClass ?? ''}|${a.DisplayLabel ?? ''}|${a.LastSyncedAt ?? ''}|${a.LastBackgroundSyncAt ?? ''}|${a.NextBackgroundSyncAt ?? ''}|${a.HealthStatus}|${a.LastSyncError ?? ''}|${a.IsActive}|${Boolean(a.BackgroundSyncJobEnabled)}|${a.BackgroundSyncIntervalMinutes ?? ''}|${a.BackgroundSyncDefaultIntervalMinutes ?? ''}|${a.BackgroundSyncMinIntervalMinutes ?? ''}|${Boolean(a.BackgroundSyncAllowUserOverride)}`,
      )
      .sort()
      .join('||');
  }

  private async refreshAccountsAndWorkspaceQuietly(forceWorkspaceRefresh: boolean = false): Promise<void> {
    if (this.isDestroyed || !this.isLoaded) return;
    if (this.isSyncingAll || this.workspaceComp?.IsDraggingSplitter()) {
      this.pendingQuietRefresh = true;
      if (forceWorkspaceRefresh) this.pendingQuietForceRefresh = true;
      if (this.workspaceComp?.IsDraggingSplitter()) {
        this.scheduleDragCompletionDrain();
      }
      return;
    }
    // R2-M11: Coalesce events arriving during an in-flight quiet refresh into a single trailing refresh
    if (this.isRefreshingFromBackground) {
      this.pendingQuietRefresh = true;
      if (forceWorkspaceRefresh) this.pendingQuietForceRefresh = true;
      return;
    }
    const provider = this.resolveProvider();
    if (!provider) return;
    const capturedProvider = provider;
    const capturedUserId = provider.CurrentUser?.ID ?? null;
    const capturedEpoch = this.hydrationRevocationEpoch;
    const capturedSeq = ++this.quietRefreshSeq;
    this.isRefreshingFromBackground = true;
    try {
      const adapter = new InboxRemoteDataAdapter(provider);
      const prevFingerprint = this.computeAccountsSyncFingerprint(this.WorkspaceData.Accounts);
      const channels = await adapter.ListChannels(true);
      // R2-M11: Drop stale completions after destruction, provider swap, user switch, sequence advance, or revocation
      if (
        this.isDestroyed ||
        this.hydrationRevocationEpoch !== capturedEpoch ||
        this.quietRefreshSeq !== capturedSeq ||
        this.resolveProvider() !== capturedProvider
      ) {
        return;
      }
      const liveUserId = this.resolveProvider()?.CurrentUser?.ID ?? null;
      if (capturedUserId && liveUserId && !UUIDsEqual(capturedUserId, liveUserId)) return;

      const nextFingerprint = this.computeAccountsSyncFingerprint(channels.Accounts);
      const accountsChanged = nextFingerprint !== prevFingerprint;
      if (accountsChanged) {
        this.WorkspaceData = {
          ...this.WorkspaceData,
          ChannelTypes: channels.ChannelTypes,
          Accounts: channels.Accounts,
        };
        this.cdr.markForCheck();
      }
      if (accountsChanged || forceWorkspaceRefresh) {
        // R3-M13 / R4-M08: Forward selected-thread rehydration intent and verify workspace refresh succeeded
        // BEFORE clearing the retry counter so transient thread-list errors trigger bounded retry!
        const refreshed = await this.refreshWorkspaceInPlace(
          true,
          forceWorkspaceRefresh && Boolean(this.activeSelectedThreadID),
        );
        if (!refreshed) {
          throw new Error('Inbox workspace in-place thread refresh failed.');
        }
      }
      this.quietRefreshRetryCount = 0;
    } catch {
      // R3-M13: Retain failed forced-refresh intent for bounded retry so invalidation never leaves scrubbed/stale state
      if (
        forceWorkspaceRefresh &&
        !this.isDestroyed &&
        this.quietRefreshRetryCount < MJInboxConnectedWorkspaceComponent.MAX_FORCED_QUIET_REFRESH_RETRIES
      ) {
        this.quietRefreshRetryCount++;
        const retryDelayMs = 1500 * this.quietRefreshRetryCount;
        this.backgroundRefreshTimer = setTimeout(() => {
          this.backgroundRefreshTimer = null;
          void this.refreshAccountsAndWorkspaceQuietly(true);
        }, retryDelayMs);
      }
    } finally {
      this.isRefreshingFromBackground = false;
      if (this.pendingQuietRefresh && !this.isDestroyed) {
        const trailingForce = this.pendingQuietForceRefresh;
        this.pendingQuietRefresh = false;
        this.pendingQuietForceRefresh = false;
        void this.refreshAccountsAndWorkspaceQuietly(trailingForce);
      }
    }
  }

  private clearAutoSyncTimer(): void {
    if (this.autoSyncTimer !== null) {
      clearInterval(this.autoSyncTimer);
      this.autoSyncTimer = null;
    }
    this.autoSyncTimerIntervalSec = -1;
  }

  private configureAutoSyncTimer(): void {
    if (this.isDestroyed) {
      this.clearAutoSyncTimer();
      return;
    }
    const intervalSec = this.LayoutPrefs.AutoSyncIntervalSeconds ?? 90;
    if (intervalSec === this.autoSyncTimerIntervalSec && (intervalSec === 0 || this.autoSyncTimer !== null)) {
      return;
    }
    this.clearAutoSyncTimer();
    this.autoSyncTimerIntervalSec = intervalSec;
    if (intervalSec <= 0) {
      return;
    }
    this.autoSyncTimer = setInterval(() => {
      this.onAutoSyncTick();
    }, intervalSec * 1000);
  }

  private isEligibleForAutomaticForegroundPoll(account: InboxAccountModel): boolean {
    if (!account.IsActive) return false;
    if (account.BackgroundSyncJobEnabled) return false;
    if ((account.DriverClass ?? '').trim().toLowerCase() === 'slack') return false;
    if (account.HealthStatus === 'ReauthRequired') return false;
    // R3-H09: Honor scheduled cooldown/backoff deadlines on Throttled and Disconnected accounts,
    // and permit automatic recovery as soon as NextBackgroundSyncAt expires (or is null).
    if (account.HealthStatus === 'Throttled' || account.HealthStatus === 'Disconnected') {
      const nextMs = account.NextBackgroundSyncAt ? Date.parse(account.NextBackgroundSyncAt) : Number.NaN;
      if (Number.isFinite(nextMs) && nextMs > Date.now()) {
        return false;
      }
    }
    return true;
  }

  private onAutoSyncTick(): void {
    if (this.isDestroyed || !this.isLoaded || this.isSyncingAll) return;
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
    if (this.workspaceComp?.IsDraggingSplitter()) {
      this.pendingQuietRefresh = true;
      this.scheduleDragCompletionDrain();
      return;
    }
    const activeAccounts = this.WorkspaceData.Accounts.filter((a) => a.IsActive);
    // R2-M10: Keep probing empty workspaces quietly so newly connected or recovered accounts are discovered automatically.
    if (activeAccounts.length === 0) {
      void this.refreshAccountsAndWorkspaceQuietly(false);
      return;
    }
    // H11 & R2-M15: Evaluate coverage, inbound capability, and pause state PER ACCOUNT.
    const autoPollAccounts = activeAccounts.filter((a) => this.isEligibleForAutomaticForegroundPoll(a));
    if (autoPollAccounts.length === 0) {
      void this.refreshAccountsAndWorkspaceQuietly(false);
      return;
    }
    if (autoPollAccounts.length < activeAccounts.length) {
      void this.SyncAllActiveAccounts({ Silent: true, AccountIDs: autoPollAccounts.map((a) => a.ID) });
      return;
    }
    void this.SyncAllActiveAccounts({ Silent: true });
  }

  /**
   * Sync all active (or specified) accounts sequentially, then refresh workspace data ONCE in place
   * (zero `IsLoading` flashing, zero scroll jumps, zero success toasts).
   */
  public async SyncAllActiveAccounts(options?: { Silent?: boolean; AccountIDs?: ReadonlyArray<string> }): Promise<void> {
    if (this.isDestroyed || this.isSyncingAll) return;
    const provider = this.resolveProvider();
    if (!provider) return;
    const filterIds = options?.AccountIDs ? new Set(options.AccountIDs.map((id) => id.toLowerCase())) : null;
    const activeAccounts = this.WorkspaceData.Accounts.filter(
      (a) => a.IsActive && (!filterIds || filterIds.has(a.ID.toLowerCase())),
    );
    if (activeAccounts.length === 0) return;

    this.isSyncingAll = true;
    const errors: string[] = [];
    try {
      const adapter = new InboxRemoteDataAdapter(provider);
      for (const acct of activeAccounts) {
        if (this.isDestroyed) break;
        try {
          const res = await adapter.SyncAccount(acct.ID, false, Boolean(options?.Silent));
          if (!res.Success) {
            const label = acct.DisplayLabel || acct.AddressOrHandle || 'Account';
            errors.push(res.ErrorMessage || `Failed to sync ${label}.`);
          }
        } catch (err) {
          const label = acct.DisplayLabel || acct.AddressOrHandle || 'Account';
          errors.push(err instanceof Error ? err.message : `Failed to sync ${label}.`);
        }
      }
      if (!this.isDestroyed) {
        // R2-M10: Refresh account coverage & scheduling telemetry on every sync pass so enabling
        // the admin scheduled background sync switch stops future browser foreground polling without tab reload!
        try {
          const capturedEpoch = this.hydrationRevocationEpoch;
          const capturedSeq = ++this.quietRefreshSeq;
          const prevAcctFp = this.computeAccountsSyncFingerprint(this.WorkspaceData.Accounts);
          const freshChannels = await adapter.ListChannels(true);
          if (
            !this.isDestroyed &&
            this.hydrationRevocationEpoch === capturedEpoch &&
            this.quietRefreshSeq === capturedSeq &&
            this.resolveProvider() === provider &&
            this.computeAccountsSyncFingerprint(freshChannels.Accounts) !== prevAcctFp
          ) {
            this.WorkspaceData = {
              ...this.WorkspaceData,
              ChannelTypes: freshChannels.ChannelTypes,
              Accounts: freshChannels.Accounts,
            };
            this.cdr.markForCheck();
          }
        } catch {
          // Keep last-known accounts if coverage probe transiently fails
        }
        this.workspaceComp?.InvalidateCalendarCache();
        await this.refreshWorkspaceInPlace();
        if (this.activeView === 'calendar' && !this.isDestroyed) {
          await this.workspaceComp?.RefreshCalendar();
        }
        if (!options?.Silent && errors.length > 0) {
          this.Notification.emit({
            Message: errors[0]!,
            Style: 'error',
          });
        }
      }
    } finally {
      this.isSyncingAll = false;
      if (this.pendingQuietRefresh && !this.isDestroyed) {
        const trailingForce = this.pendingQuietForceRefresh;
        this.pendingQuietRefresh = false;
        this.pendingQuietForceRefresh = false;
        void this.refreshAccountsAndWorkspaceQuietly(trailingForce);
      }
    }
  }

  /**
   * Refresh the active view's threads and (if needed) the selected thread cleanly in place
   * without setting `IsLoading: true` or clearing slot contributions.
   * Compares deterministic thread-list fingerprints BEFORE mutating `WorkspaceData` so silent
   * no-op syncs perform zero state replacements, and coalesces list + selected detail updates
   * into a single `WorkspaceData` update when both change.
   */
  private async refreshWorkspaceInPlace(
    replaceCurrentPage = false,
    forceRehydrateSelected = false,
  ): Promise<boolean> {
    const provider = this.resolveProvider();
    if (!provider || this.isDestroyed) return true;
    const seq = ++this.viewQuerySeq;
    const revEpoch = this.hydrationRevocationEpoch;
    const readSeqAtStart = this.readStateMutationSeq;
    try {
      const adapter = new InboxRemoteDataAdapter(provider);
      const usingUserView = Boolean(this.activeUserViewID);
      // R7-M1: Refresh the full previously loaded page range (not a fixed 50-row page 0) so authorized
      // paginated selections on page 2+ are preserved across invalidation!
      const refreshLimit = Math.max(
        DEFAULT_INBOX_PAGE_SIZE,
        this.loadedRowCount,
        this.WorkspaceData.Threads.length,
      );
      const page = this.activeUserViewID
        ? await adapter.ListThreadsForUserView(
            this.activeUserViewID,
            this.WorkspaceData.Accounts,
            this.WorkspaceData.ChannelTypes,
            0,
            refreshLimit,
            this.activeChannelID,
          )
        : await adapter.ListThreadsForView(
            this.activeView,
            this.activeChannelID,
            this.WorkspaceData.Accounts,
            this.WorkspaceData.ChannelTypes,
            0,
            refreshLimit,
            !this.activeAccountID,
            this.activeHasAttachmentsOnly,
            this.activeAccountID,
          );
      if (this.isDestroyed || seq !== this.viewQuerySeq || this.hydrationRevocationEpoch !== revEpoch) return true;

      this.loadedRowCount = page.Threads.length;
      if (page.ViewCounts && !this.activeAccountID) {
        InboxEngine.SetCachedViewCounts(provider, this.activeChannelID, page.ViewCounts);
        this.WorkspaceData = { ...this.WorkspaceData, ViewCounts: page.ViewCounts };
      }
      const guardedPageThreads = page.Threads.map((t) =>
        this.applyPendingReadStateOverride(t, readSeqAtStart),
      );
      const mergedThreads =
        usingUserView || replaceCurrentPage
          ? this.mergeOrderedUserViewThreads(this.WorkspaceData.Threads, guardedPageThreads, false)
          : this.mergeThreadLists(this.WorkspaceData.Threads, guardedPageThreads, readSeqAtStart);
      const selectedId = this.getCurrentSelectedThreadID();
      // R7-M1: Only enforce list-absence short-circuit for custom MJ: User Views (R2-H3); on standard views
      // ALWAYS independently revalidate selectedId via FetchThreadByID before ever changing selection!
      const hydratedSelection = selectedId
        ? await this.resolveSelectedThreadUpdateInPlace(
            adapter,
            selectedId,
            mergedThreads,
            usingUserView,
            forceRehydrateSelected,
          )
        : { Kind: 'none' as const };
      if (this.isDestroyed || seq !== this.viewQuerySeq || this.hydrationRevocationEpoch !== revEpoch) return true;

      if (hydratedSelection.Kind === 'missing') {
        const scrubbedMissing = mergedThreads.map((t) =>
          selectedId && UUIDsEqual(t.ID, selectedId) ? ScrubRevokedThreadState(t) : t,
        );
        this.commitThreadsIfChanged(scrubbedMissing, page.TotalCount);
        this.recoverFromMissingDeepLinkThread(selectedId!);
        this.settlePendingInitializationIfNeeded(seq, revEpoch);
        return true;
      }

      const freshMerged =
        usingUserView || replaceCurrentPage
          ? this.mergeOrderedUserViewThreads(this.WorkspaceData.Threads, guardedPageThreads, false)
          : this.mergeThreadLists(this.WorkspaceData.Threads, guardedPageThreads, readSeqAtStart);
      const finalThreads = this.applyHydratedSelectionToList(
        freshMerged,
        hydratedSelection,
        usingUserView,
      );
      this.commitThreadsIfChanged(finalThreads, page.TotalCount);
      if (usingUserView && selectedId && !finalThreads.some((t) => UUIDsEqual(t.ID, selectedId))) {
        this.recoverFromMissingDeepLinkThread(selectedId);
      } else if (forceRehydrateSelected && selectedId) {
        void this.reloadSlotContributions(selectedId);
      }
      // R8-M1: Settle pending initialization and clear any stuck loading state once authorized rows commit!
      this.settlePendingInitializationIfNeeded(seq, revEpoch);
      return true;
    } catch (err) {
      // R8-M1: Never leave IsLoading stranded true if a replacement refresh after invalidation fails!
      if (!this.isDestroyed && seq === this.viewQuerySeq && this.hydrationRevocationEpoch === revEpoch && this.WorkspaceData.IsLoading) {
        const message = err instanceof Error ? err.message : String(err);
        this.LoadError = message;
        this.WorkspaceData = { ...this.WorkspaceData, IsLoading: false, LoadError: message };
        this.cdr.markForCheck();
      }
      return false;
    }
  }

  private threadNeedsHydration(thread: InboxThreadModel | undefined): boolean {
    if (!thread) return true;
    const hasElapsedOrSendingOutbox = thread.Messages.some(
      (m) =>
        m.OutboxState === 'Sending' ||
        (m.OutboxState === 'Queued' &&
          (!m.OutboxSendsAt || Date.parse(m.OutboxSendsAt) <= Date.now())),
    );
    return !thread.IsHydrated || Boolean(thread.HydrationError) || hasElapsedOrSendingOutbox;
  }

  private async resolveSelectedThreadUpdateInPlace(
    adapter: InboxRemoteDataAdapter,
    selectedId: string,
    mergedThreads: ReadonlyArray<InboxThreadModel>,
    strictViewMembership: boolean = false,
    forceRehydrate: boolean = false,
  ): Promise<
    | { Kind: 'none' }
    | { Kind: 'missing' }
    | { Kind: 'updated'; Thread: InboxThreadModel }
  > {
    const candidate = mergedThreads.find((t) => UUIDsEqual(t.ID, selectedId));
    // Under a custom MJ: User View, if the previously selected thread is absent from authoritative
    // view results, trigger reselection instead of fetching and reinserting it (R2-H3).
    if (strictViewMembership && !candidate) {
      return { Kind: 'missing' };
    }
    if (!forceRehydrate && !this.threadNeedsHydration(candidate)) {
      return { Kind: 'none' };
    }

    const inFlight = this.activeHydrations.Get(selectedId);
    if (inFlight) {
      await inFlight;
      return { Kind: 'none' };
    }

    const seq = (this.hydrateSeqByThread.Get(selectedId) ?? 0) + 1;
    this.hydrateSeqByThread.Set(selectedId, seq);
    const readSeqAtStart = this.readStateMutationSeq;
    const internalDomains = this.WorkspaceData.Governance.EffectivePolicy.InternalDomains;
    try {
      if (candidate) {
        const hydrated = await adapter.HydrateThread(
          candidate,
          this.WorkspaceData.Accounts,
          internalDomains,
        );
        if (this.isDestroyed || this.hydrateSeqByThread.Get(selectedId) !== seq) {
          return { Kind: 'none' };
        }
        return {
          Kind: 'updated',
          Thread: this.applyPendingReadStateOverride(hydrated, readSeqAtStart),
        };
      }
      const fetched = await adapter.FetchThreadByID(
        selectedId,
        this.WorkspaceData.Accounts,
        this.WorkspaceData.ChannelTypes,
        internalDomains,
      );
      if (this.isDestroyed || this.hydrateSeqByThread.Get(selectedId) !== seq) {
        return { Kind: 'none' };
      }
      return fetched
        ? { Kind: 'updated', Thread: this.applyPendingReadStateOverride(fetched, readSeqAtStart) }
        : { Kind: 'missing' };
    } catch (error) {
      if (this.isDestroyed || this.hydrateSeqByThread.Get(selectedId) !== seq) {
        return { Kind: 'none' };
      }
      if (!candidate) {
        return { Kind: 'missing' };
      }
      const errMsg = error instanceof Error ? error.message : String(error);
      return {
        Kind: 'updated',
        Thread: ScrubRevokedThreadState(candidate, errMsg),
      };
    }
  }

  private applyHydratedSelectionToList(
    threads: InboxThreadModel[],
    selectionResult:
      | { Kind: 'none' }
      | { Kind: 'updated'; Thread: InboxThreadModel },
    strictViewMembership: boolean = false,
  ): InboxThreadModel[] {
    if (selectionResult.Kind !== 'updated') {
      return threads;
    }
    const updated = selectionResult.Thread;
    const exists = threads.some((t) => UUIDsEqual(t.ID, updated.ID));
    if (exists) {
      return threads.map((t) => (UUIDsEqual(t.ID, updated.ID) ? updated : t));
    }
    // Never merge a thread absent from an authoritative custom MJ: User View back into the list (R2-H3).
    if (strictViewMembership) {
      return threads;
    }
    return this.mergeThreadLists(threads, [updated]);
  }

  private commitThreadsIfChanged(
    nextThreads: InboxThreadModel[],
    nextTotalCount: number,
    nextViewCounts?: InboxWorkspaceViewCounts | null,
  ): boolean {
    const prevFp = ComputeInboxThreadListFingerprint(
      this.WorkspaceData.Threads,
      this.WorkspaceData.TotalThreadCount,
    );
    const nextFp = ComputeInboxThreadListFingerprint(nextThreads, nextTotalCount);
    const resolvedViewCounts = nextViewCounts ?? this.WorkspaceData.ViewCounts;
    const viewCountsChanged =
      nextViewCounts != null &&
      JSON.stringify(nextViewCounts) !== JSON.stringify(this.WorkspaceData.ViewCounts ?? null);
    if (prevFp === nextFp && !viewCountsChanged) {
      if (this.WorkspaceData.IsLoading || this.WorkspaceData.IsLoadingMoreThreads) {
        this.WorkspaceData = {
          ...this.WorkspaceData,
          IsLoading: false,
          IsLoadingMoreThreads: false,
        };
        this.cdr.markForCheck();
      }
      return false;
    }
    this.WorkspaceData = {
      ...this.WorkspaceData,
      Threads: nextThreads,
      TotalThreadCount: nextTotalCount,
      ...(resolvedViewCounts ? { ViewCounts: resolvedViewCounts } : {}),
      IsLoading: false,
      IsLoadingMoreThreads: false,
    };
    this.cdr.markForCheck();
    return true;
  }

  /**
   * Centralizes initial WorkspaceLoaded settlement and clears stuck IsLoading state whenever the latest
   * authorized refresh or superseding view request completes after invalidation (R8-M1).
   */
  private settlePendingInitializationIfNeeded(seq: number, revEpoch: number): void {
    if (this.isDestroyed || seq !== this.viewQuerySeq || this.hydrationRevocationEpoch !== revEpoch) {
      return;
    }
    if (this.WorkspaceData.IsLoading) {
      this.WorkspaceData = { ...this.WorkspaceData, IsLoading: false };
      this.cdr.markForCheck();
    }
    if (this.isLoaded && !this.hasEmittedWorkspaceLoaded) {
      this.hasEmittedWorkspaceLoaded = true;
      this.WorkspaceLoaded.emit(this.WorkspaceData);
    }
  }

  /** Reload all channels, accounts, threads, rules, governance, and agent slots via RO-3. */
  public async Refresh(): Promise<void> {
    this.hasStartedInitialRefresh = true;
    this.LoadError = null;
    const provider = this.resolveProvider();
    if (!provider) {
      this.WorkspaceData = { ...this.WorkspaceData, IsLoading: false, LoadError: null };
      this.cdr.markForCheck();
      return;
    }

    // R2-H10: Fence full workspace Refresh() against concurrent InvalidatePreviewCache() / view switches!
    const seq = ++this.viewQuerySeq;
    const revEpoch = this.hydrationRevocationEpoch;
    this.slotSeq++;

    this.workspaceComp?.InvalidatePreviewCache();
    InboxEngine.Invalidate(provider);
    const wasAlreadyLoaded = this.isLoaded;
    this.slotContributionsThreadID = undefined;
    this.discardedThreadIds.Clear();
    this.readStateGuardByThread.Clear();
    this.WorkspaceData = {
      ...this.WorkspaceData,
      SlotContributions: [],
      SlotContributionsThreadID: undefined,
      IsLoading: true,
      LoadError: null,
    };
    this.cdr.markForCheck();

    try {
      const adapter = new InboxRemoteDataAdapter(provider);
      this.setActiveView(this.initialView);
      this.activeChannelID = this.initialChannelID;
      this.activeAccountID = this.initialAccountID;
      const requestedView = this.activeView;
      const requestedChannelID = this.activeChannelID;
      const requestedAccountID = this.activeAccountID;
      const requestedUserViewID = this.activeUserViewID;
      const targetHasAttachmentsOnly =
        requestedView === 'attachments' ? false : this.activeHasAttachmentsOnly;
      this.loadedRowCount = 0;

      const loaded = await adapter.LoadWorkspaceData({
        View: requestedView,
        ChannelTypeID: requestedChannelID,
        AccountID: requestedAccountID,
        Limit: DEFAULT_INBOX_PAGE_SIZE,
        HasAttachmentsOnly: targetHasAttachmentsOnly,
      });
      if (this.isDestroyed || seq !== this.viewQuerySeq || this.hydrationRevocationEpoch !== revEpoch) {
        return;
      }
      if (!UUIDsEqual(this.initialAccountID, requestedAccountID)) {
        void this.Refresh();
        return;
      }

      const navChangedDuringLoad =
        this.activeView !== requestedView ||
        !UUIDsEqual(this.activeChannelID, requestedChannelID) ||
        !UUIDsEqual(this.activeUserViewID, requestedUserViewID) ||
        (this.activeView !== 'attachments' &&
          this.activeHasAttachmentsOnly !== targetHasAttachmentsOnly);

      // Validate saved channel against rail eligibility rules (active channel with active account, or unassigned OpenApp).
      let staleChannelCleared = false;
      if (this.activeChannelID && loaded.ChannelTypes.length > 0) {
        const matchedChannel = loaded.ChannelTypes.find(
          (c) => c.IsActive && UUIDsEqual(c.ID, this.activeChannelID),
        );
        const channelAccounts = matchedChannel
          ? loaded.Accounts.filter((a) => UUIDsEqual(a.ChannelTypeID, matchedChannel.ID))
          : [];
        const hasActiveAccount = channelAccounts.some((a) => a.IsActive);
        const isUnassignedOpenApp =
          Boolean(matchedChannel) &&
          matchedChannel!.Category === 'OpenApp' &&
          channelAccounts.length === 0;
        if (!matchedChannel || (!hasActiveAccount && !isUnassignedOpenApp)) {
          this.activeChannelID = null;
          this.initialChannelID = null;
          this.LayoutPrefs = NormalizeInboxLayoutPrefs({ ChannelTypeID: null }, this.LayoutPrefs);
          this.userSettings = {
            ...this.userSettings,
            Stream: { ...this.userSettings.Stream, ChannelTypeID: null },
          };
          staleChannelCleared = true;
        }
      }
      if (this.activeView === 'calendar') {
        this.activeUserViewID = null;
      }
      const matchedSavedCustomView = this.activeUserViewID
        ? (loaded.UserViews ?? []).find((v) => v.IsCustom && UUIDsEqual(v.ID, this.activeUserViewID))
        : undefined;
      if (this.activeUserViewID && !matchedSavedCustomView) {
        this.activeUserViewID = null;
      }

      let effectiveThreads = loaded.Threads;
      let effectiveTotalCount = loaded.TotalThreadCount ?? loaded.Threads.length;
      let effectiveViewCounts = loaded.ViewCounts;
      const effectiveView = this.activeView;
      const effectiveChannelID = this.activeChannelID;
      const effectiveUserViewID = this.activeView === 'calendar' ? null : (matchedSavedCustomView?.ID ?? null);
      const effectiveHasAttachmentsOnly =
        effectiveView === 'attachments' ? false : this.activeHasAttachmentsOnly;

      if (matchedSavedCustomView && this.activeView !== 'calendar') {
        const [customPage, refreshedCounts] = await Promise.all([
          adapter.ListThreadsForUserView(
            matchedSavedCustomView.ID,
            loaded.Accounts,
            loaded.ChannelTypes,
            0,
            DEFAULT_INBOX_PAGE_SIZE,
            this.activeChannelID,
          ),
          staleChannelCleared ? adapter.GetViewCounts(null) : Promise.resolve(null),
        ]);
        if (this.isDestroyed || seq !== this.viewQuerySeq || this.hydrationRevocationEpoch !== revEpoch) {
          return;
        }
        effectiveThreads = customPage.Threads;
        effectiveTotalCount = customPage.TotalCount;
        if (refreshedCounts) {
          effectiveViewCounts = refreshedCounts;
        }
      } else if ((staleChannelCleared || navChangedDuringLoad) && this.activeView !== 'calendar') {
        const fallbackPage = await adapter.ListThreadsForView(
          effectiveView,
          effectiveChannelID,
          loaded.Accounts,
          loaded.ChannelTypes,
          0,
          DEFAULT_INBOX_PAGE_SIZE,
          staleChannelCleared || !UUIDsEqual(effectiveChannelID, requestedChannelID),
          effectiveHasAttachmentsOnly,
        );
        if (this.isDestroyed || seq !== this.viewQuerySeq || this.hydrationRevocationEpoch !== revEpoch) {
          return;
        }
        effectiveThreads = fallbackPage.Threads;
        effectiveTotalCount = fallbackPage.TotalCount;
        effectiveViewCounts = fallbackPage.ViewCounts ?? effectiveViewCounts;
      } else if (staleChannelCleared) {
        const refreshedCounts = await adapter.GetViewCounts(null);
        if (this.isDestroyed || seq !== this.viewQuerySeq || this.hydrationRevocationEpoch !== revEpoch) {
          return;
        }
        if (refreshedCounts) {
          effectiveViewCounts = refreshedCounts;
        }
      }

      // Determine the ACTUAL effective selected thread (not naively loaded.Threads[0]!)
      const effectiveSelectedId =
        this.activeView === 'calendar' ? null : this.resolveEffectiveSelectedThreadID(effectiveThreads);
      this.activeSelectedThreadID = effectiveSelectedId;
      const keepInitialGlobalSlots = effectiveSelectedId === null;
      this.slotContributionsThreadID = keepInitialGlobalSlots ? null : undefined;

      this.WorkspaceData = {
        ...loaded,
        Threads: effectiveThreads,
        TotalThreadCount: effectiveTotalCount,
        ViewCounts: effectiveViewCounts,
        TriageSteering: this.WorkspaceData.TriageSteering ?? loaded.TriageSteering,
        LastPlanRevisionID: this.WorkspaceData.LastPlanRevisionID ?? loaded.LastPlanRevisionID,
        SlotContributions: keepInitialGlobalSlots ? loaded.SlotContributions : [],
        SlotContributionsThreadID: this.slotContributionsThreadID,
        InitialView: this.activeView,
        InitialUserViewID:
          this.activeView === 'calendar' ? null : (matchedSavedCustomView?.ID ?? null),
        InitialChannelID: this.activeChannelID,
        InitialAccountID: this.activeAccountID,
        InitialThreadID: this.activeView === 'calendar' ? null : this.initialThreadID,
        IsLoading: false,
        LoadError: null,
      };
      this.isLoaded = true;
      this.loadedRowCount = effectiveThreads.length;
      this.cdr.markForCheck();

      if (!requestedAccountID) {
        InboxEngine.SetCachedView(
          provider,
          effectiveView,
          effectiveUserViewID,
          effectiveChannelID,
          {
            Threads: effectiveThreads,
            TotalCount: effectiveTotalCount,
            LoadedOffset: effectiveThreads.length,
          },
          Date.now(),
          undefined,
          effectiveHasAttachmentsOnly,
        );
        if (effectiveViewCounts) {
          InboxEngine.SetCachedViewCounts(provider, effectiveChannelID, effectiveViewCounts);
        }
        this.scheduleNextPagePrefetch(
          provider,
          effectiveView,
          effectiveUserViewID,
          effectiveChannelID,
          effectiveThreads.length,
          effectiveTotalCount,
          effectiveHasAttachmentsOnly,
        );
      }

      const navChangedDuringFallback =
        this.activeView !== effectiveView ||
        !UUIDsEqual(this.activeChannelID, effectiveChannelID) ||
        !UUIDsEqual(this.activeUserViewID, effectiveUserViewID) ||
        (this.activeView !== 'attachments' &&
          this.activeHasAttachmentsOnly !== effectiveHasAttachmentsOnly);
      if (navChangedDuringFallback && this.activeView !== 'calendar') {
        void this.loadThreadsForActiveView(false);
      }

      if (effectiveSelectedId) {
        await this.ensureThreadHydratedAndSlotsLoaded(effectiveSelectedId, false);
      }

      if (!this.isDestroyed && seq === this.viewQuerySeq && this.hydrationRevocationEpoch === revEpoch) {
        if (wasAlreadyLoaded && this.activeView === 'calendar') {
          void this.workspaceComp?.RefreshCalendar();
        }
        this.hasEmittedWorkspaceLoaded = true;
        this.WorkspaceLoaded.emit(this.WorkspaceData);
      }
    } catch (error) {
      if (this.isDestroyed || seq !== this.viewQuerySeq || this.hydrationRevocationEpoch !== revEpoch) {
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      this.LoadError = message;
      this.WorkspaceData = {
        ...this.WorkspaceData,
        IsLoading: false,
        LoadError: message,
      };
    } finally {
      this.cdr.markForCheck();
    }
  }

  /** Apply navigation changes (deep links, popstate) and ensure the target view/thread is loaded & hydrated. */
  public ApplyNavigationState(state: {
    View?: InboxViewKey;
    ChannelTypeID?: string | null;
    AccountID?: string | null;
    SelectedThreadID?: string | null;
  }): void {
    const nextView = state.View ?? this.activeView;
    const nextChannel =
      state.ChannelTypeID !== undefined ? state.ChannelTypeID : this.activeChannelID;
    const nextAccount =
      state.AccountID !== undefined ? state.AccountID : this.activeAccountID;
    const viewChanged = nextView !== this.activeView;
    const channelChanged =
      state.ChannelTypeID !== undefined && !UUIDsEqual(nextChannel, this.activeChannelID);
    const accountChanged =
      state.AccountID !== undefined && !UUIDsEqual(nextAccount, this.activeAccountID);
    const viewOrChannelChanged = viewChanged || channelChanged || accountChanged;

    if (viewOrChannelChanged) {
      this.activeUserViewID = null;
      if (viewChanged) {
        this.activeHasAttachmentsOnly = false;
      }
    }
    // Deep-linking to an explicit thread outside the currently active custom User View must
    // release the custom view filter so FetchThreadByID can load and reveal the target thread.
    if (
      state.SelectedThreadID &&
      this.activeUserViewID &&
      !this.WorkspaceData.Threads.some((t) => UUIDsEqual(t.ID, state.SelectedThreadID))
    ) {
      this.activeUserViewID = null;
    }
    this.setActiveView(nextView);
    this.activeChannelID = nextChannel;
    this.activeAccountID = nextAccount;
    this.initialView = nextView;
    this.initialChannelID = nextChannel;
    this.initialAccountID = nextAccount;
    if (nextView === 'calendar') {
      this.initialThreadID = null;
      this.activeSelectedThreadID = null;
    } else if (state.SelectedThreadID !== undefined) {
      this.initialThreadID = state.SelectedThreadID;
      if (state.SelectedThreadID !== null) {
        this.activeSelectedThreadID = state.SelectedThreadID;
      }
    }

    if (!this.isLoaded) {
      return;
    }

    this.workspaceComp?.ApplyNavigationState(
      nextView === 'calendar'
        ? { View: 'calendar', ChannelTypeID: nextChannel, SelectedThreadID: null }
        : state,
    );

    if (viewOrChannelChanged && this.activeView !== 'calendar') {
      void this.loadThreadsForActiveView(false);
    }

    if (this.activeView === 'calendar') {
      if (!this.slotBelongsToThread(null)) {
        this.clearSlotContributions();
      }
      void this.reloadSlotContributions(null);
      return;
    }

    const effectiveSelectedId =
      state.SelectedThreadID !== undefined && state.SelectedThreadID !== null
        ? state.SelectedThreadID
        : this.getCurrentSelectedThreadID();
    this.activeSelectedThreadID = effectiveSelectedId;
    if (!this.slotBelongsToThread(effectiveSelectedId)) {
      this.clearSlotContributions();
    }
    if (effectiveSelectedId) {
      // Always revalidate live authorization on navigation/reopen instead of trusting stale cache (R2-H10).
      void this.ensureThreadHydratedAndSlotsLoaded(effectiveSelectedId, true);
    } else {
      void this.reloadSlotContributions(null);
    }
  }

  public OpenComposeModal(): void {
    this.workspaceComp?.OpenComposeModal();
  }

  public OpenSearchModal(): void {
    this.workspaceComp?.OpenSearchModal();
  }

  public GetMultiSelectedThreadIDs(): ReadonlyArray<string> {
    return this.workspaceComp?.GetMultiSelectedThreadIDs() ?? [];
  }

  public ClearMultiSelection(): void {
    this.workspaceComp?.ClearMultiSelection();
  }

  public OnWorkspaceViewStateChanged(args: InboxViewStateChangedEventArgs): void {
    const nextHasAttachmentsOnly = args.View === 'attachments' ? false : Boolean(args.HasAttachmentsOnly);
    const nextAccountID = args.AccountID ?? null;
    const baseViewOrChannelChanged =
      args.View !== this.activeView ||
      !UUIDsEqual(args.ChannelID, this.activeChannelID) ||
      !UUIDsEqual(nextAccountID, this.activeAccountID) ||
      nextHasAttachmentsOnly !== this.activeHasAttachmentsOnly;
    const streamState = this.workspaceComp?.GetStreamState();
    const liveUserViewID =
      args.View === 'calendar'
        ? null
        : baseViewOrChannelChanged && streamState !== undefined && streamState !== null
          ? (streamState.ActiveUserViewID ?? null)
          : this.activeUserViewID;
    const userViewChanged = !UUIDsEqual(liveUserViewID, this.activeUserViewID);
    const viewOrChannelChanged = baseViewOrChannelChanged || userViewChanged;
    const threadChanged = !UUIDsEqual(args.SelectedThreadID, this.activeSelectedThreadID);
    this.setActiveView(args.View);
    this.activeUserViewID = liveUserViewID;
    this.activeChannelID = args.ChannelID;
    this.activeAccountID = nextAccountID;
    this.activeHasAttachmentsOnly = nextHasAttachmentsOnly;
    this.activeSelectedThreadID = args.SelectedThreadID;
    // Keep Initial* input trackers aligned with the controller's emitted state so a parent
    // binding [InitialView]/[InitialChannelID]/[InitialThreadID] from (ViewStateChanged)
    // never echoes the same state back one input setter at a time on the next CD cycle.
    this.initialView = args.View;
    this.initialChannelID = args.ChannelID;
    this.initialThreadID = args.SelectedThreadID;

    if (!this.slotBelongsToThread(args.SelectedThreadID)) {
      this.clearSlotContributions();
    }

    this.ViewStateChanged.emit(args);

    if (viewOrChannelChanged && this.isLoaded && this.activeView !== 'calendar') {
      void this.loadThreadsForActiveView(false);
    }
    if (args.View !== 'calendar' && args.SelectedThreadID) {
      // Re-verify authorization-sensitive Front Door context & record links whenever a thread is opened/reopened (R2-H10).
      void this.ensureThreadHydratedAndSlotsLoaded(args.SelectedThreadID, threadChanged);
    } else {
      void this.reloadSlotContributions(null);
    }
  }

  private getCurrentSelectedThreadID(): string | null {
    return this.workspaceComp?.GetStreamState()?.SelectedThreadID ?? this.activeSelectedThreadID;
  }

  private sameSelectedThread(a: string | null, b: string | null): boolean {
    if (a === null && b === null) return true;
    if (a === null || b === null) return false;
    return UUIDsEqual(a, b);
  }

  private slotBelongsToThread(threadID: string | null): boolean {
    if (this.slotContributionsThreadID === undefined) return false;
    return this.sameSelectedThread(this.slotContributionsThreadID, threadID);
  }

  private clearSlotContributions(): void {
    const hasContributions =
      this.WorkspaceData.SlotContributions.length > 0 ||
      this.slotContributionsThreadID !== undefined ||
      this.WorkspaceData.SlotContributionsThreadID !== undefined;
    this.slotContributionsThreadID = undefined;
    if (!hasContributions) return;
    this.WorkspaceData = {
      ...this.WorkspaceData,
      SlotContributions: [],
      SlotContributionsThreadID: undefined,
    };
    this.cdr.markForCheck();
  }

  private resolveProvider() {
    let provider = this.Provider;
    if (!provider) {
      try {
        provider = this.ProviderToUse;
      } catch {
        provider = null;
      }
    }
    return provider;
  }

  private resolveEffectiveSelectedThreadID(threads: ReadonlyArray<InboxThreadModel>): string | null {
    const fromController = this.workspaceComp?.GetStreamState()?.SelectedThreadID;
    if (fromController) return fromController;
    if (this.initialThreadID) return this.initialThreadID;
    const visible = SelectVisibleThreads(
      threads,
      CreateInitialStreamState({
        ActiveView: this.activeView,
        ChannelTypeID: this.activeChannelID,
      }),
    );
    return visible[0]?.ID ?? null;
  }

  private scheduleNextPagePrefetch(
    provider: NonNullable<ReturnType<MJInboxConnectedWorkspaceComponent['resolveProvider']>>,
    view: InboxViewKey,
    userViewID: string | null,
    channelTypeID: string | null,
    nextStartRow: number,
    totalCount: number,
    hasAttachmentsOnly = false,
  ): void {
    if (this.isDestroyed || nextStartRow <= 0 || nextStartRow >= totalCount) {
      return;
    }
    const accounts = this.WorkspaceData.Accounts;
    const channelTypes = this.WorkspaceData.ChannelTypes;
    const adapter = new InboxRemoteDataAdapter(provider);
    void InboxEngine.PrefetchNextPage(
      provider,
      view,
      userViewID,
      channelTypeID,
      nextStartRow,
      () =>
        userViewID
          ? adapter.ListThreadsForUserView(
              userViewID,
              accounts,
              channelTypes,
              nextStartRow,
              INBOX_PREFETCH_PAGE_SIZE,
              channelTypeID,
            )
          : adapter.ListThreadsForView(
              view,
              channelTypeID,
              accounts,
              channelTypes,
              nextStartRow,
              INBOX_PREFETCH_PAGE_SIZE,
              false,
              hasAttachmentsOnly,
            ),
      undefined,
      hasAttachmentsOnly,
    );
  }

  private async loadThreadsForActiveView(
    append: boolean,
    skipAutoHydrate = false,
  ): Promise<void> {
    if (!this.isLoaded || this.activeView === 'notifications') return;
    const provider = this.resolveProvider();
    if (!provider) return;
    const seq = ++this.viewQuerySeq;
    const revEpoch = this.hydrationRevocationEpoch;
    const readSeqAtStart = this.readStateMutationSeq;
    const targetView = this.activeView;
    const targetUserViewID = this.activeUserViewID;
    const targetChannelID = this.activeChannelID;
    const targetAccountID = this.activeAccountID;
    const targetHasAttachmentsOnly = targetView === 'attachments' ? false : this.activeHasAttachmentsOnly;

    // 1. Instant user-scoped cached view switch (0ms!) followed by silent background delta refresh.
    if (!append && !targetAccountID) {
      const cachedView = InboxEngine.GetCachedView(
        provider,
        targetView,
        targetUserViewID,
        targetChannelID,
        Date.now(),
        undefined,
        targetHasAttachmentsOnly,
      );
      const cachedCounts = InboxEngine.GetCachedViewCounts(provider, targetChannelID);
      if (cachedView) {
        const guardedCached = cachedView.Snapshot.Threads.map((t) =>
          this.applyPendingReadStateOverride(t, readSeqAtStart),
        );
        const instantThreads = targetUserViewID
          ? this.mergeOrderedUserViewThreads(this.WorkspaceData.Threads, guardedCached, false)
          : this.mergeThreadLists(this.WorkspaceData.Threads, guardedCached, readSeqAtStart);
        this.loadedRowCount = cachedView.Snapshot.LoadedOffset;
        this.commitThreadsIfChanged(instantThreads, cachedView.Snapshot.TotalCount, cachedCounts);
      }
    }

    const startRow = append ? this.loadedRowCount : 0;
    const pageLimit = append ? INBOX_PREFETCH_PAGE_SIZE : DEFAULT_INBOX_PAGE_SIZE;

    try {
      const adapter = new InboxRemoteDataAdapter(provider);
      let page: {
        Threads: InboxThreadModel[];
        TotalCount: number;
        ViewCounts?: InboxWorkspaceViewCounts | null;
      };

      if (append) {
        // 2. Seamless infinite scroll: consume prefetched next batch in 0ms; bypass personal prefetch when scoped to an Agent account!
        const prefetched = targetAccountID
          ? null
          : await InboxEngine.ConsumePrefetchedPage(
              provider,
              targetView,
              targetUserViewID,
              targetChannelID,
              startRow,
              undefined,
              targetHasAttachmentsOnly,
            );
        if (this.isDestroyed || seq !== this.viewQuerySeq || this.hydrationRevocationEpoch !== revEpoch) return;
        if (prefetched) {
          page = { Threads: prefetched.Threads, TotalCount: prefetched.TotalCount };
        } else {
          this.WorkspaceData = { ...this.WorkspaceData, IsLoadingMoreThreads: true };
          this.cdr.markForCheck();
          page = targetUserViewID
            ? await adapter.ListThreadsForUserView(
                targetUserViewID,
                this.WorkspaceData.Accounts,
                this.WorkspaceData.ChannelTypes,
                startRow,
                pageLimit,
                targetChannelID,
              )
            : await adapter.ListThreadsForView(
                targetView,
                targetChannelID,
                this.WorkspaceData.Accounts,
                this.WorkspaceData.ChannelTypes,
                startRow,
                pageLimit,
                false,
                targetHasAttachmentsOnly,
                targetAccountID,
              );
        }
      } else {
        page = targetUserViewID
          ? await adapter.ListThreadsForUserView(
              targetUserViewID,
              this.WorkspaceData.Accounts,
              this.WorkspaceData.ChannelTypes,
              0,
              pageLimit,
              targetChannelID,
            )
          : await adapter.ListThreadsForView(
              targetView,
              targetChannelID,
              this.WorkspaceData.Accounts,
              this.WorkspaceData.ChannelTypes,
              0,
              pageLimit,
              !targetAccountID,
              targetHasAttachmentsOnly,
              targetAccountID,
            );
      }

      if (this.isDestroyed || seq !== this.viewQuerySeq || this.hydrationRevocationEpoch !== revEpoch) return;

      // Authoritative independent per-view counts: keep personal Combined View counts intact when viewing an Agent Inbox.
      let authoritativeCounts = targetAccountID
        ? this.WorkspaceData.ViewCounts ?? InboxEngine.GetCachedViewCounts(provider, null)
        : (page.ViewCounts ?? InboxEngine.GetCachedViewCounts(provider, targetChannelID));
      if (!append && !targetAccountID && targetUserViewID && !authoritativeCounts) {
        authoritativeCounts = await adapter.GetViewCounts(targetChannelID);
        if (this.isDestroyed || seq !== this.viewQuerySeq || this.hydrationRevocationEpoch !== revEpoch) return;
      }
      if (authoritativeCounts && !targetAccountID) {
        InboxEngine.SetCachedViewCounts(provider, targetChannelID, authoritativeCounts);
      }

      const nextLoadedCount = append
        ? startRow + page.Threads.length
        : page.Threads.length;
      this.loadedRowCount = nextLoadedCount;
      const guardedPageThreads = page.Threads.map((t) =>
        this.applyPendingReadStateOverride(t, readSeqAtStart),
      );
      // For custom MJ: User Views, replace the non-append view collection so unrelated prior-view
      // threads never leak into the active view; preserve existing hydration only for threads in `page` (R1-H10).
      const nextThreads = targetUserViewID
        ? this.mergeOrderedUserViewThreads(this.WorkspaceData.Threads, guardedPageThreads, append)
        : this.mergeThreadLists(this.WorkspaceData.Threads, guardedPageThreads, readSeqAtStart);
      this.commitThreadsIfChanged(nextThreads, page.TotalCount, authoritativeCounts);

      if (!targetAccountID) {
        const agentAcctIds = new Set(
          this.WorkspaceData.Accounts
            .filter((a) => Boolean(a.AgentID?.trim()))
            .map((a) => a.ID.trim().toLowerCase()),
        );
        const cacheableThreads = (targetUserViewID ? nextThreads : append ? nextThreads : guardedPageThreads).filter(
          (t) => !agentAcctIds.has(t.AccountID.trim().toLowerCase()),
        );
        InboxEngine.SetCachedView(
          provider,
          targetView,
          targetUserViewID,
          targetChannelID,
          {
            Threads: cacheableThreads,
            TotalCount: page.TotalCount,
            LoadedOffset: nextLoadedCount,
          },
          Date.now(),
          undefined,
          targetHasAttachmentsOnly,
        );

        // Automatically prefetch the next 20 threads in the background for seamless infinite scroll!
        this.scheduleNextPagePrefetch(
          provider,
          targetView,
          targetUserViewID,
          targetChannelID,
          nextLoadedCount,
          page.TotalCount,
          targetHasAttachmentsOnly,
        );
      }

      if (!skipAutoHydrate) {
        const effectiveSelected = this.getCurrentSelectedThreadID();
        if (targetUserViewID && effectiveSelected && !nextThreads.some((t) => UUIDsEqual(t.ID, effectiveSelected))) {
          this.clearSlotContributions();
          this.recoverFromMissingDeepLinkThread(effectiveSelected);
          this.settlePendingInitializationIfNeeded(seq, revEpoch);
          return;
        }
        if (!this.slotBelongsToThread(effectiveSelected)) {
          this.clearSlotContributions();
        }
        if (effectiveSelected) {
          await this.ensureThreadHydratedAndSlotsLoaded(effectiveSelected, false);
        } else {
          await this.reloadSlotContributions(null);
        }
      }
      this.settlePendingInitializationIfNeeded(seq, revEpoch);
    } catch (err) {
      // R8-M1: Clear stuck loading state and expose error if the latest superseding view request fails!
      if (!this.isDestroyed && seq === this.viewQuerySeq && this.hydrationRevocationEpoch === revEpoch) {
        if (this.WorkspaceData.IsLoadingMoreThreads) {
          this.WorkspaceData = { ...this.WorkspaceData, IsLoadingMoreThreads: false };
          this.cdr.markForCheck();
        }
        if (this.WorkspaceData.IsLoading) {
          const message = err instanceof Error ? err.message : String(err);
          this.LoadError = message;
          this.WorkspaceData = { ...this.WorkspaceData, IsLoading: false, LoadError: message };
          this.cdr.markForCheck();
        }
      }
    }
  }

  private async ensureThreadHydratedAndSlotsLoaded(
    threadID: string,
    forceRehydrate: boolean,
  ): Promise<void> {
    await Promise.all([
      this.hydrateOrFetchThreadByID(threadID, forceRehydrate),
      this.reloadSlotContributions(threadID),
    ]);
  }

  private async hydrateOrFetchThreadByID(
    threadID: string,
    forceRehydrate: boolean,
  ): Promise<void> {
    const provider = this.resolveProvider();
    if (!provider || this.isDestroyed) return;

    const existing = this.WorkspaceData.Threads.find((t) => UUIDsEqual(t.ID, threadID));
    const hasElapsedOrSendingOutbox = Boolean(
      existing?.Messages.some(
        (m) =>
          m.OutboxState === 'Sending' ||
          (m.OutboxState === 'Queued' &&
            (!m.OutboxSendsAt || Date.parse(m.OutboxSendsAt) <= Date.now())),
      ),
    );
    if (
      existing &&
      existing.IsHydrated &&
      !existing.HydrationError &&
      !forceRehydrate &&
      !hasElapsedOrSendingOutbox
    ) {
      return;
    }

    // R5-M1: Check excluded custom-view membership BEFORE registering in activeHydrations so a
    // synchronous early return can never leave a settled promise stuck in activeHydrations!
    if (!existing && this.activeUserViewID) {
      this.recoverFromMissingDeepLinkThread(threadID);
      return;
    }

    if (!forceRehydrate) {
      const inFlight = this.activeHydrations.Get(threadID);
      if (inFlight) {
        await inFlight;
        return;
      }
    }

    const seq = (this.hydrateSeqByThread.Get(threadID) ?? 0) + 1;
    this.hydrateSeqByThread.Set(threadID, seq);
    const viewSeq = this.viewQuerySeq;
    const revEpoch = this.hydrationRevocationEpoch;

    // Only flag LoadingThreadID when the thread has no hydrated messages yet (0ms cached hits skip this path).
    const showLoadingState = !existing || (!existing.IsHydrated && existing.Messages.length === 0);
    if (showLoadingState) {
      this.WorkspaceData = { ...this.WorkspaceData, LoadingThreadID: threadID };
      this.cdr.markForCheck();
    }

    const run = this.executeThreadHydration(provider, threadID, existing ?? null, seq, viewSeq, revEpoch);
    this.activeHydrations.Set(threadID, run);
    try {
      await run;
    } finally {
      if (this.activeHydrations.Get(threadID) === run) {
        this.activeHydrations.Delete(threadID);
      }
      if (
        !this.isDestroyed &&
        this.WorkspaceData.LoadingThreadID &&
        UUIDsEqual(this.WorkspaceData.LoadingThreadID, threadID)
      ) {
        this.WorkspaceData = { ...this.WorkspaceData, LoadingThreadID: null };
        this.cdr.markForCheck();
      }
    }
  }

  private async executeThreadHydration(
    provider: NonNullable<ReturnType<MJInboxConnectedWorkspaceComponent['resolveProvider']>>,
    threadID: string,
    existing: InboxThreadModel | null,
    seq: number,
    capturedViewSeq: number,
    capturedRevEpoch: number,
  ): Promise<void> {
    const adapter = new InboxRemoteDataAdapter(provider);
    const readSeqAtStart = this.readStateMutationSeq;
    const internalDomains = this.WorkspaceData.Governance.EffectivePolicy.InternalDomains;
    try {
      if (existing) {
        const hydrated = await adapter.HydrateThread(
          existing,
          this.WorkspaceData.Accounts,
          internalDomains,
        );
        if (
          this.isDestroyed ||
          this.hydrateSeqByThread.Get(threadID) !== seq ||
          this.viewQuerySeq !== capturedViewSeq ||
          this.hydrationRevocationEpoch !== capturedRevEpoch
        ) {
          return;
        }
        const existsNow = this.WorkspaceData.Threads.some((t) => UUIDsEqual(t.ID, threadID));
        if (!existsNow) {
          // Never reinsert a thread that was excluded by a view switch or refresh (R2-H3).
          return;
        }
        const resolvedHydrated = this.applyPendingReadStateOverride(hydrated, readSeqAtStart);
        this.WorkspaceData = {
          ...this.WorkspaceData,
          Threads: this.WorkspaceData.Threads.map((t) => (UUIDsEqual(t.ID, threadID) ? resolvedHydrated : t)),
        };
        this.cdr.markForCheck();
      } else {
        if (this.activeUserViewID) {
          this.recoverFromMissingDeepLinkThread(threadID);
          return;
        }
        // Deep link or search hit outside the currently loaded page -> fetch directly by ID!
        const fetched = await adapter.FetchThreadByID(
          threadID,
          this.WorkspaceData.Accounts,
          this.WorkspaceData.ChannelTypes,
          internalDomains,
        );
        if (
          this.isDestroyed ||
          this.hydrateSeqByThread.Get(threadID) !== seq ||
          this.viewQuerySeq !== capturedViewSeq ||
          this.hydrationRevocationEpoch !== capturedRevEpoch
        ) {
          return;
        }
        if (!fetched) {
          this.recoverFromMissingDeepLinkThread(threadID);
          return;
        }
        this.WorkspaceData = {
          ...this.WorkspaceData,
          Threads: this.mergeThreadLists(this.WorkspaceData.Threads, [fetched], readSeqAtStart),
        };
        this.cdr.markForCheck();
      }
    } catch (error) {
      if (this.isDestroyed || this.hydrateSeqByThread.Get(threadID) !== seq) return;
      const errMsg = error instanceof Error ? error.message : String(error);
      if (existing) {
        this.WorkspaceData = {
          ...this.WorkspaceData,
          Threads: this.WorkspaceData.Threads.map((t) =>
            UUIDsEqual(t.ID, threadID) ? ScrubRevokedThreadState(t, errMsg) : t,
          ),
        };
        this.cdr.markForCheck();
      } else {
        this.recoverFromMissingDeepLinkThread(threadID);
      }
    } finally {
      if (this.hydrateSeqByThread.Get(threadID) === seq) {
        this.activeHydrations.Delete(threadID);
      }
    }
  }

  private recoverFromMissingDeepLinkThread(missingThreadID: string): void {
    if (!this.sameSelectedThread(this.getCurrentSelectedThreadID(), missingThreadID)) {
      return;
    }
    const visible = SelectVisibleThreads(
      this.WorkspaceData.Threads,
      CreateInitialStreamState({
        ActiveView: this.activeView,
        ChannelTypeID: this.activeChannelID,
      }),
    );
    const fallbackId = visible[0]?.ID ?? null;
    this.initialThreadID = fallbackId;
    this.activeSelectedThreadID = fallbackId;
    this.WorkspaceData = {
      ...this.WorkspaceData,
      InitialThreadID: fallbackId,
    };
    this.workspaceComp?.ApplyNavigationState({ SelectedThreadID: fallbackId });
    this.cdr.markForCheck();
    this.ViewStateChanged.emit({
      View: this.activeView,
      ChannelID: this.activeChannelID,
      SelectedThreadID: fallbackId,
      HasAttachmentsOnly: this.activeHasAttachmentsOnly,
    });
    if (fallbackId) {
      void this.ensureThreadHydratedAndSlotsLoaded(fallbackId, false);
    } else {
      void this.reloadSlotContributions(null);
    }
  }

  private async reloadSlotContributions(threadID: string | null): Promise<void> {
    const provider = this.resolveProvider();
    if (!provider || this.isDestroyed) return;
    if (!this.sameSelectedThread(threadID, this.getCurrentSelectedThreadID())) return;
    if (!this.slotBelongsToThread(threadID)) {
      this.clearSlotContributions();
    }
    const seq = ++this.slotSeq;
    const revEpoch = this.hydrationRevocationEpoch;
    try {
      const adapter = new InboxRemoteDataAdapter(provider);
      const nextSlots = await adapter.LoadSlotContributions(threadID);
      if (this.isDestroyed || seq !== this.slotSeq || this.hydrationRevocationEpoch !== revEpoch) return;
      if (!this.sameSelectedThread(threadID, this.getCurrentSelectedThreadID())) return;
      this.slotContributionsThreadID = threadID;
      this.WorkspaceData = {
        ...this.WorkspaceData,
        SlotContributions: nextSlots,
        SlotContributionsThreadID: threadID,
      };
      this.cdr.markForCheck();
    } catch {
      if (this.isDestroyed || seq !== this.slotSeq || this.hydrationRevocationEpoch !== revEpoch) return;
      const currentSelected = this.getCurrentSelectedThreadID();
      if (!this.slotBelongsToThread(currentSelected)) {
        this.clearSlotContributions();
      }
    }
  }

  private mergeThreadLists(
    current: ReadonlyArray<InboxThreadModel>,
    incoming: ReadonlyArray<InboxThreadModel>,
    requestStartReadSeq?: number,
  ): InboxThreadModel[] {
    const merged: InboxThreadModel[] = [...current];
    const indexById = new UUIDMap<number>();
    for (let i = 0; i < merged.length; i++) {
      indexById.Set(merged[i]!.ID, i);
    }
    for (const rawNext of incoming) {
      if (this.discardedThreadIds.Has(rawNext.ID)) {
        continue;
      }
      const next = this.applyPendingReadStateOverride(rawNext, requestStartReadSeq);
      const idx = indexById.Get(next.ID);
      if (idx !== undefined) {
        const existing = merged[idx]!;
        const preserved = this.preserveChannelProvenance(existing, next);
        if ((existing.IsHydrated || existing.Messages.length > 0) && !preserved.IsHydrated) {
          const hasInFlightOutbox = existing.Messages.some(
            (m) =>
              m.OutboxState === 'Queued' ||
              m.OutboxState === 'Sending' ||
              m.OutboxState === 'Pending Approval',
          );
          const summaryUnchanged =
            existing.IsHydrated &&
            !hasInFlightOutbox &&
            existing.LastActivityAt === preserved.LastActivityAt &&
            existing.MessageCount === preserved.MessageCount;
          const hasPlaceholderSender =
            preserved.SenderName === '(Sender loading...)' && Boolean(existing.SenderName);
          merged[idx] = summaryUnchanged
            ? {
                ...preserved,
                ChannelDisplayName: existing.ChannelDisplayName || preserved.ChannelDisplayName,
                SourceChannelKind: existing.SourceChannelKind ?? preserved.SourceChannelKind,
                SenderName: hasPlaceholderSender ? existing.SenderName : preserved.SenderName,
                SenderAddress: preserved.SenderAddress || existing.SenderAddress,
                LastMessageDirection: preserved.LastMessageDirection ?? existing.LastMessageDirection ?? null,
                LastMessageSenderName: preserved.LastMessageSenderName ?? existing.LastMessageSenderName ?? null,
                LastMessageSenderAddress: preserved.LastMessageSenderAddress ?? existing.LastMessageSenderAddress ?? null,
                LastMessageIsCurrentUser:
                  preserved.LastMessageIsCurrentUser ?? existing.LastMessageIsCurrentUser ?? null,
                Participants:
                  existing.Participants.length > 0 ? existing.Participants : preserved.Participants,
                HasSentMessage: existing.HasSentMessage || preserved.HasSentMessage,
                MessagesPerHour: existing.MessagesPerHour,
                MentionsCurrentUser: existing.MentionsCurrentUser || preserved.MentionsCurrentUser,
                TriageProvenance: preserved.TriageProvenance ?? existing.TriageProvenance ?? null,
                Messages: existing.Messages,
                EntityLinks: existing.EntityLinks,
                RecordLinks: existing.RecordLinks,
                EntityReferences: existing.EntityReferences,
                AudienceHash: existing.AudienceHash,
                AudienceRecipients: existing.AudienceRecipients ?? null,
                FrontDoorContext: existing.FrontDoorContext ?? null,
                IsHydrated: true,
                HydrationError: null,
              }
            : {
                ...preserved,
                TriageProvenance: preserved.TriageProvenance ?? existing.TriageProvenance ?? null,
                Messages: existing.Messages,
                EntityLinks: existing.EntityLinks,
                RecordLinks: existing.RecordLinks,
                EntityReferences: existing.EntityReferences,
                AudienceHash: null,
                AudienceRecipients: null,
                IsHydrated: false,
                HydrationError: null,
              };
        } else {
          merged[idx] = preserved;
        }
      } else {
        indexById.Set(next.ID, merged.length);
        merged.push(next);
      }
    }
    return merged;
  }

  private preserveChannelProvenance(
    existing: InboxThreadModel,
    incoming: InboxThreadModel,
  ): InboxThreadModel {
    if (!UUIDsEqual(existing.AccountID, incoming.AccountID)) {
      return incoming;
    }
    const incomingMissingProvenance = !incoming.ChannelTypeID && !incoming.ChannelDriverClass;
    const existingHasProvenance = Boolean(existing.ChannelTypeID || existing.ChannelDriverClass);
    if (!incomingMissingProvenance || !existingHasProvenance) {
      return incoming;
    }
    return {
      ...incoming,
      ChannelTypeID: existing.ChannelTypeID,
      ChannelDisplayName: existing.ChannelDisplayName,
      ChannelDriverClass: existing.ChannelDriverClass,
      ChannelCategory: existing.ChannelCategory,
      ChannelShape: existing.ChannelShape,
      SourceChannelKind: incoming.SourceChannelKind ?? existing.SourceChannelKind,
    };
  }

  private applyPendingReadStateOverride(
    thread: InboxThreadModel,
    requestStartReadSeq?: number,
  ): InboxThreadModel {
    const guard = this.readStateGuardByThread.Get(thread.ID);
    if (!guard) {
      return thread;
    }
    // Override while the mutation is still in flight (SettledSeq === null) OR when it settled
    // after the read request started (protecting against concurrent GetThread/ListThreads returning stale pre-write state).
    const mustOverride =
      guard.SettledSeq === null ||
      (requestStartReadSeq !== undefined && guard.SettledSeq > requestStartReadSeq);
    if (!mustOverride) {
      return thread;
    }
    const nextUnreadCount = guard.IsRead ? 0 : Math.max(1, thread.UnreadCount ?? 0);
    if (thread.IsRead === guard.IsRead && thread.UnreadCount === nextUnreadCount) {
      return thread;
    }
    return {
      ...thread,
      IsRead: guard.IsRead,
      UnreadCount: nextUnreadCount,
    };
  }

  private applyLocalThreadActionToWorkspaceData(
    threadID: string,
    action: InboxThreadActionKind,
    options?: InboxThreadActionOptions,
  ): void {
    let prevThread: InboxThreadModel | null = null;
    let nextThread: InboxThreadModel | null = null;
    const updatedThreads = this.WorkspaceData.Threads.map((t) => {
      if (!UUIDsEqual(t.ID, threadID)) return t;
      prevThread = t;
      switch (action) {
        case 'MarkRead':
          nextThread = { ...t, IsRead: true, UnreadCount: 0 };
          return nextThread;
        case 'MarkUnread':
          nextThread = { ...t, IsRead: false, UnreadCount: Math.max(1, t.UnreadCount ?? 0) };
          return nextThread;
        case 'Archive':
          nextThread = { ...t, Status: 'Archived' };
          return nextThread;
        case 'Reopen':
          nextThread = { ...t, Status: 'Open', SnoozedUntil: null };
          return nextThread;
        case 'Snooze':
          nextThread = {
            ...t,
            Status: 'Snoozed',
            SnoozedUntil: ResolveEffectiveSnoozeUntilIso(options?.SnoozedUntil),
          };
          return nextThread;
        case 'Star':
          nextThread = { ...t, IsStarred: true };
          return nextThread;
        case 'Unstar':
          nextThread = { ...t, IsStarred: false };
          return nextThread;
        default:
          return t;
      }
    });

    const provider = this.resolveProvider();
    const isAgentThread =
      prevThread !== null &&
      this.WorkspaceData.Accounts.some(
        (a) => UUIDsEqual(a.ID, (prevThread as InboxThreadModel).AccountID) && Boolean(a.AgentID?.trim()),
      );
    if (provider && prevThread && nextThread && !isAgentThread) {
      InboxEngine.ApplyThreadMutationToCachedCounts(provider, prevThread, nextThread);
    }
    const nextViewCounts =
      !isAgentThread && this.WorkspaceData.ViewCounts && prevThread && nextThread
        ? ApplyThreadMutationToViewCounts(this.WorkspaceData.ViewCounts, prevThread, nextThread)
        : this.WorkspaceData.ViewCounts;

    this.WorkspaceData = {
      ...this.WorkspaceData,
      Threads: updatedThreads,
      ...(nextViewCounts ? { ViewCounts: nextViewCounts } : {}),
    };
    this.cdr.markForCheck();
  }

  private upsertRuleInWorkspaceData(rule: InboxRuleModel, serverRuleID: string | null): void {
    const persistedId = serverRuleID ?? rule.ID;
    const { ConditionsJSON, ActionsJSON } = RuleModelToServerJson(rule);
    const persistedRule: InboxRuleModel = {
      ...rule,
      ID: persistedId,
      RawConditionsJSON: ConditionsJSON,
      RawActionsJSON: ActionsJSON,
    };
    const existingIdx = this.WorkspaceData.Rules.findIndex(
      (r) => UUIDsEqual(r.ID, rule.ID) || UUIDsEqual(r.ID, persistedId),
    );
    const nextRules = [...this.WorkspaceData.Rules];
    if (existingIdx >= 0) {
      nextRules[existingIdx] = persistedRule;
    } else {
      nextRules.push(persistedRule);
    }
    this.WorkspaceData = {
      ...this.WorkspaceData,
      Rules: nextRules,
    };
    this.cdr.markForCheck();
  }

  private applyLinkFeedbackToWorkspaceData(
    linkID: string,
    feedback: InboxLinkFeedbackKind,
  ): void {
    const affected = new UUIDSet([linkID]);
    this.WorkspaceData = {
      ...this.WorkspaceData,
      Threads: this.WorkspaceData.Threads.map(thread => {
        if (feedback !== 'Correct') return ApplyInboxMentionFeedback(thread, linkID, feedback);
        if (!thread.EntityLinks.some(link => affected.Has(link.ID))) return thread;
        return {
          ...thread,
          EntityLinks: thread.EntityLinks.map(link =>
            affected.Has(link.ID) ? { ...link, State: 'Corrected' as const } : link,
          ),
        };
      }),
    };
    this.cdr.markForCheck();
  }

  private findThreadIDForMessage(messageID: string): string | null {
    const targetIds = new UUIDSet([messageID]);
    for (const thread of this.WorkspaceData.Threads) {
      if (thread.Messages.some((m) => targetIds.Has(m.ID))) {
        return thread.ID;
      }
    }
    return null;
  }

  private removeMessageFromWorkspaceData(messageID: string): void {
    const targetIds = new UUIDSet([messageID]);
    const removedThreadIds = new UUIDSet();
    const nextThreads: InboxThreadModel[] = [];

    for (const t of this.WorkspaceData.Threads) {
      const removed = t.Messages.filter((m) => targetIds.Has(m.ID));
      if (removed.length === 0) {
        nextThreads.push(t);
        continue;
      }
      const nextMessages = t.Messages.filter((m) => !targetIds.Has(m.ID));
      const removedCounted = removed.filter(
        (m) =>
          !m.IsDraft &&
          (m.OutboxState === undefined || m.OutboxState === 'None' || m.OutboxState === 'Sent'),
      ).length;
      const nextMessageCount = Math.max(0, t.MessageCount - removedCounted);
      if (nextMessages.length === 0 && nextMessageCount === 0) {
        removedThreadIds.Add(t.ID);
        this.discardedThreadIds.Add(t.ID);
        continue;
      }
      nextThreads.push({
        ...t,
        Messages: nextMessages,
        MessageCount: nextMessageCount,
      });
    }

    const currentSelected = this.getCurrentSelectedThreadID();
    const selectedWasRemoved =
      currentSelected !== null && removedThreadIds.Has(currentSelected);
    let fallbackId: string | null | undefined = undefined;
    if (selectedWasRemoved) {
      const visible = SelectVisibleThreads(
        nextThreads,
        CreateInitialStreamState({
          ActiveView: this.activeView,
          ChannelTypeID: this.activeChannelID,
        }),
      );
      fallbackId = visible[0]?.ID ?? null;
      this.initialThreadID = fallbackId;
      this.activeSelectedThreadID = fallbackId;
    }

    const nextTotalCount =
      removedThreadIds.Size > 0 && typeof this.WorkspaceData.TotalThreadCount === 'number'
        ? Math.max(0, this.WorkspaceData.TotalThreadCount - removedThreadIds.Size)
        : this.WorkspaceData.TotalThreadCount;

    this.WorkspaceData = {
      ...this.WorkspaceData,
      Threads: nextThreads,
      TotalThreadCount: nextTotalCount,
      ...(selectedWasRemoved ? { InitialThreadID: fallbackId } : {}),
    };

    if (this.workspaceComp) {
      this.workspaceComp.Data = this.WorkspaceData;
    } else if (selectedWasRemoved) {
      this.clearSlotContributions();
      this.ViewStateChanged.emit({
        View: this.activeView,
        ChannelID: this.activeChannelID,
        SelectedThreadID: fallbackId ?? null,
        HasAttachmentsOnly: this.activeHasAttachmentsOnly,
      });
      if (fallbackId) {
        void this.ensureThreadHydratedAndSlotsLoaded(fallbackId, false);
      } else {
        void this.reloadSlotContributions(null);
      }
    }
    this.cdr.markForCheck();
  }

  private async refreshAfterOutboundMutation(affectedThreadID: string | null): Promise<void> {
    try {
      await this.loadThreadsForActiveView(false, true);
      if (this.isDestroyed) return;

      // Re-read the active selection AFTER the list refresh so we never overwrite a newly selected thread's slots.
      const currentSelectedId = this.getCurrentSelectedThreadID();
      const tasks: Promise<void>[] = [];
      if (affectedThreadID) {
        tasks.push(this.hydrateOrFetchThreadByID(affectedThreadID, true));
      }
      if (
        currentSelectedId &&
        (!affectedThreadID || !UUIDsEqual(currentSelectedId, affectedThreadID))
      ) {
        tasks.push(this.hydrateOrFetchThreadByID(currentSelectedId, false));
      }
      tasks.push(this.reloadSlotContributions(currentSelectedId));
      await Promise.all(tasks);
    } catch {
      // Non-fatal; preserve current workspace state on transient refresh failure.
    }
  }

  private updateEntityLinkDisplayName(
    entityID: string,
    recordID: string,
    nextDisplayName: string,
  ): void {
    const trimmed = nextDisplayName.trim();
    if (!trimmed) return;
    let changed = false;
    const nextThreads = this.WorkspaceData.Threads.map((thread) => {
      let threadChanged = false;
      const nextLinks = thread.EntityLinks.map((link) => {
        if (
          UUIDsEqual(link.EntityID, entityID) &&
          InboxRecordKeysEqual(link.RecordID, recordID) &&
          link.DisplayName !== trimmed
        ) {
          threadChanged = true;
          changed = true;
          return { ...link, DisplayName: trimmed };
        }
        return link;
      });
      return threadChanged ? { ...thread, EntityLinks: nextLinks } : thread;
    });
    if (changed) {
      this.WorkspaceData = { ...this.WorkspaceData, Threads: nextThreads };
      this.cdr.markForCheck();
    }
  }

  private documentOpenSequence = 0;

  private async openSemanticDocument(link: InboxEntityLinkModel): Promise<boolean> {
    const epoch = this.hydrationRevocationEpoch;
    const sequence = ++this.documentOpenSequence;
    const provider = this.ProviderToUse;
    const selected = this.getCurrentSelectedThreadID();
    const isCurrent = () => !this.isDestroyed && this.hydrationRevocationEpoch === epoch &&
      this.documentOpenSequence === sequence && provider === this.ProviderToUse &&
      this.sameSelectedThread(selected, this.getCurrentSelectedThreadID());
    try {
      const result = await new InboxRemoteDataAdapter(provider).ResolveSemanticDocument(link, this.DocumentUrls);
      if (!isCurrent()) return true;
      if (result.Allowed) {
        this.SemanticDocumentOpenRequested.emit(link);
        return result.Item ? this.workspaceComp?.OpenDocumentInPreviewPane(result.Item) ?? false : false;
      }
    } catch {
      // Authorization could not be verified. Do not dispatch fallback navigation.
    }
    if (isCurrent()) this.Notification.emit({ Message: 'Unable to verify document access.', Style: 'warning' });
    return true;
  }

  private buildCallbacks(): InboxWorkspaceControllerCallbacks {
    const getAdapter = () => new InboxRemoteDataAdapter(this.ProviderToUse);
    return {
      OnThreadAction: async (threadID, action, options) => {
        const effectiveOptions: InboxThreadActionOptions | undefined =
          action === 'Snooze'
            ? { ...options, SnoozedUntil: ResolveEffectiveSnoozeUntilIso(options?.SnoozedUntil) }
            : options;
        if (action === 'MarkRead' || action === 'MarkUnread') {
          const targetIsRead = action === 'MarkRead';
          const prevThread = this.WorkspaceData.Threads.find((t) => UUIDsEqual(t.ID, threadID));
          const prevIsRead = prevThread?.IsRead;
          const prevUnreadCount = prevThread?.UnreadCount;
          const startSeq = ++this.readStateMutationSeq;
          this.readStateGuardByThread.Set(threadID, {
            IsRead: targetIsRead,
            StartSeq: startSeq,
            SettledSeq: null,
          });
          this.applyLocalThreadActionToWorkspaceData(threadID, action, effectiveOptions);
          try {
            const ok = await getAdapter().ApplyThreadAction(threadID, action, effectiveOptions);
            const currentGuard = this.readStateGuardByThread.Get(threadID);
            if (currentGuard?.StartSeq === startSeq) {
              if (ok) {
                this.readStateGuardByThread.Set(threadID, {
                  IsRead: targetIsRead,
                  StartSeq: startSeq,
                  SettledSeq: ++this.readStateMutationSeq,
                });
              } else {
                this.readStateGuardByThread.Delete(threadID);
                if (prevIsRead !== undefined) {
                  this.WorkspaceData = {
                    ...this.WorkspaceData,
                    Threads: this.WorkspaceData.Threads.map((t) =>
                      UUIDsEqual(t.ID, threadID)
                        ? { ...t, IsRead: prevIsRead, UnreadCount: prevUnreadCount }
                        : t,
                    ),
                  };
                  this.cdr.markForCheck();
                }
              }
            }
            return ok;
          } catch (err) {
            if (this.readStateGuardByThread.Get(threadID)?.StartSeq === startSeq) {
              this.readStateGuardByThread.Delete(threadID);
              if (prevIsRead !== undefined) {
                this.WorkspaceData = {
                  ...this.WorkspaceData,
                  Threads: this.WorkspaceData.Threads.map((t) =>
                    UUIDsEqual(t.ID, threadID)
                      ? { ...t, IsRead: prevIsRead, UnreadCount: prevUnreadCount }
                      : t,
                  ),
                };
                this.cdr.markForCheck();
              }
            }
            throw err;
          }
        }
        const ok = await getAdapter().ApplyThreadAction(threadID, action, effectiveOptions);
        if (ok) {
          this.applyLocalThreadActionToWorkspaceData(threadID, action, effectiveOptions);
        }
        return ok;
      },
      OnPreviewAudience: (request) => getAdapter().PreviewAudience(request),
      OnSendMessage: async (payload) => {
        const res = await getAdapter().SendMessage(payload);
        if (res.Success) {
          const affectedThreadId = res.ThreadID ?? null;
          if (res.MessageID && affectedThreadId) {
            this.outboxThreadByMessageId.Set(res.MessageID, affectedThreadId);
          }
          if (res.OutboxState === 'Queued' && affectedThreadId) {
            this.activeSelectedThreadID = affectedThreadId;
          }
          void this.refreshAfterOutboundMutation(affectedThreadId);
        }
        return res;
      },
      OnSendReply: async (payload) => {
        const res = await getAdapter().ReplyToThread(payload);
        if (res.Success) {
          const affectedThreadId = res.ThreadID ?? payload.ThreadID;
          if (res.MessageID && affectedThreadId) {
            this.outboxThreadByMessageId.Set(res.MessageID, affectedThreadId);
          }
          void this.refreshAfterOutboundMutation(affectedThreadId);
        }
        return res;
      },
      OnSendDraft: async (payload) => {
        const res = await getAdapter().SendDraft(payload);
        if (res.Success) {
          const affectedThreadId =
            res.ThreadID ??
            payload.ThreadID ??
            this.findThreadIDForMessage(payload.MessageID) ??
            null;
          if (res.MessageID && affectedThreadId) {
            this.outboxThreadByMessageId.Set(res.MessageID, affectedThreadId);
          }
          void this.refreshAfterOutboundMutation(affectedThreadId);
        }
        return res;
      },
      OnCancelUndoOutbox: async (messageID) => {
        const ok = await getAdapter().CancelUndoOutbox(messageID);
        if (ok) {
          const affectedThreadId =
            this.outboxThreadByMessageId.Get(messageID) ??
            this.getCurrentSelectedThreadID() ??
            null;
          this.outboxThreadByMessageId.Delete(messageID);
          void this.refreshAfterOutboundMutation(affectedThreadId);
        }
        return ok;
      },
      OnOutboxWindowElapsed: async (ticket) => {
        const threadID =
          ticket.ThreadID ??
          this.outboxThreadByMessageId.Get(ticket.MessageID) ??
          this.findThreadIDForMessage(ticket.MessageID) ??
          this.getCurrentSelectedThreadID();
        if (!threadID) {
          return null;
        }
        await this.hydrateOrFetchThreadByID(threadID, true);
        if (this.isDestroyed) return null;
        const refreshedThread = this.WorkspaceData.Threads.find((t) => UUIDsEqual(t.ID, threadID));
        const refreshedMsg =
          refreshedThread?.Messages.find((m) => UUIDsEqual(m.ID, ticket.MessageID)) ?? null;
        if (
          refreshedMsg &&
          refreshedMsg.OutboxState !== 'Queued' &&
          refreshedMsg.OutboxState !== 'Sending'
        ) {
          this.outboxThreadByMessageId.Delete(ticket.MessageID);
        }
        return refreshedMsg;
      },
      OnDiscardDraft: async (messageID) => {
        const res = await getAdapter().DiscardDraft(messageID);
        if (res.Success) {
          this.outboxThreadByMessageId.Delete(messageID);
          this.removeMessageFromWorkspaceData(messageID);
        }
        return res;
      },
      OnDraftReply: (request) => getAdapter().DraftReply(request),
      OnOpenSemanticDocumentPreview: link => this.openSemanticDocument(link),
      OnResolveHovercard: (link) => getAdapter().ResolveHovercard(link),
      OnSaveRecordPreview: async (request) => {
        const res = await getAdapter().SaveRecordPreview(request);
        if (res.Success && res.Preview?.Title) {
          this.updateEntityLinkDisplayName(
            request.Link.EntityID,
            request.Link.RecordID,
            res.Preview.Title,
          );
        }
        return res;
      },
      OnSubmitLinkFeedback: async (linkID, feedback) => {
        const ok = await getAdapter().SubmitLinkFeedback(linkID, feedback);
        if (ok) {
          this.applyLinkFeedbackToWorkspaceData(linkID, feedback);
        }
        return ok;
      },
      OnLoadRelatedContext: (threadID, options) =>
        getAdapter().GetRelatedContextForThread(threadID, options),
      OnConfirmRelatedContext: (threadID, request) =>
        getAdapter().ConfirmRelatedContextForThread(threadID, request),
      OnDismissRelatedContext: (threadID, request) =>
        getAdapter().DismissRelatedContextForThread(threadID, request),
      OnAttachToRecord: async (submission) => {
        const res = await getAdapter().AttachToRecord(submission);
        if (res.Success && submission.ThreadID) {
          await this.hydrateOrFetchThreadByID(submission.ThreadID, true);
        }
        return res;
      },
      OnSearchPromotionTargets: (query) => getAdapter().SearchPromotionTargets(query),
      OnSearchRecipients: (query, accountID) =>
        getAdapter().SearchRecipientCandidates(
          query,
          this.WorkspaceData.Governance.EffectivePolicy.InternalDomains,
          accountID,
        ),
      OnSaveRule: async (rule) => {
        const res = await getAdapter().SaveRule(rule);
        if (res.Success) {
          this.upsertRuleInWorkspaceData(rule, res.RuleID ?? null);
        }
        return res;
      },
      OnSaveGovernance: async (patch) => {
        const res = await getAdapter().SaveGovernance(
          patch,
          this.WorkspaceData.Governance.UserPolicyID,
          this.WorkspaceData.Governance.AppliedPolicyIDs,
        );
        if (res.Success && res.Governance) {
          this.WorkspaceData = { ...this.WorkspaceData, Governance: res.Governance };
          this.cdr.markForCheck();
        }
        return res;
      },
      OnSyncAccount: async (accountID) => {
        const acct = this.WorkspaceData.Accounts.find((a) => UUIDsEqual(a.ID, accountID));
        const label = acct?.DisplayLabel || acct?.AddressOrHandle || 'Account';
        const res = await getAdapter().SyncAccount(accountID);
        if (res.Success) {
          await this.refreshAccountsAndWorkspaceQuietly(true);
        } else {
          this.Notification.emit({
            Message: res.ErrorMessage || `Failed to sync ${label}.`,
            Style: 'error',
          });
        }
        return res;
      },
      OnSyncAllAccounts: () => this.SyncAllActiveAccounts({ Silent: false }),
      OnLoadOlderHistory: async (accountID) => {
        const targets = accountID
          ? this.WorkspaceData.Accounts.filter((a) => a.IsActive && UUIDsEqual(a.ID, accountID))
          : this.WorkspaceData.Accounts.filter((a) => a.IsActive && a.DriverClass !== 'MJCollaboration');
        if (targets.length === 0) {
          return {
            Success: true,
            AccountID: accountID ?? '',
            SyncedThreads: 0,
            SyncedMessages: 0,
          };
        }
        let totalThreads = 0;
        let totalMessages = 0;
        let firstError: string | null = null;
        const busyLabels: string[] = [];
        for (const acct of targets) {
          if (this.isDestroyed) break;
          const res = await getAdapter().SyncAccount(acct.ID, true);
          // M13: Incremental background sync holding the lease does NOT satisfy a ForceFullSync backfill!
          if (res.AlreadyInProgress) {
            busyLabels.push(acct.DisplayLabel || acct.AddressOrHandle || 'Account');
          } else if (res.Success) {
            totalThreads += res.SyncedThreads;
            totalMessages += res.SyncedMessages;
          } else if (!firstError) {
            firstError = res.ErrorMessage || `Failed to load older history for ${acct.DisplayLabel}.`;
          }
        }
        if (!this.isDestroyed) {
          await this.refreshWorkspaceInPlace();
        }
        const busyMessage =
          busyLabels.length > 0
            ? `Background sync is currently running for ${busyLabels.join(', ')} — please retry loading older history in a moment.`
            : null;
        if (busyMessage && !firstError) {
          this.Notification.emit({ Message: busyMessage, Style: 'info' });
        }
        return {
          Success: !firstError && busyLabels.length === 0,
          AccountID: accountID ?? targets[0]!.ID,
          SyncedThreads: totalThreads,
          SyncedMessages: totalMessages,
          ...(busyLabels.length > 0 ? { AlreadyInProgress: true } : {}),
          ErrorMessage: firstError ?? busyMessage,
        };
      },
      OnGetAttachmentContent: async (messageID, attachmentID) => {
        const res = await getAdapter().GetAttachmentContent(messageID, attachmentID);
        if (!res.Success) {
          this.Notification.emit({
            Message: res.ErrorMessage || 'Failed to download attachment.',
            Style: 'error',
          });
        }
        return res;
      },
      OnGetAttachmentThumbnail: async (messageID, attachmentID) => {
        // Silent best-effort fetch — card gracefully shows illustrated file sheet when thumbnail is unavailable.
        return getAdapter().GetAttachmentThumbnail(messageID, attachmentID);
      },
      OnListAccountFolders: (accountID) => getAdapter().ListAccountFolders(accountID),
      OnUpdateAccountSyncPolicy: async (request) => {
        const res = await getAdapter().UpdateAccountSyncPolicy(request);
        if (res.Success) {
          const updatedAccounts = this.WorkspaceData.Accounts.map((a) =>
            UUIDsEqual(a.ID, request.AccountID)
              ? {
                  ...a,
                  ...(typeof res.IsActive === 'boolean' ? { IsActive: res.IsActive } : {}),
                  ...(Array.isArray(res.IncludedFolders) ? { IncludedFolders: res.IncludedFolders } : {}),
                  ...(typeof res.SyncTagsToSource === 'boolean'
                    ? { SyncTagsToSource: res.SyncTagsToSource }
                    : typeof request.SyncTagsToSource === 'boolean'
                      ? { SyncTagsToSource: request.SyncTagsToSource }
                      : {}),
                  ...(typeof res.WriteCorrelationIdToSource === 'boolean'
                    ? { WriteCorrelationIdToSource: res.WriteCorrelationIdToSource }
                    : typeof request.WriteCorrelationIdToSource === 'boolean'
                      ? { WriteCorrelationIdToSource: request.WriteCorrelationIdToSource }
                      : {}),
                  ...(typeof res.SyncLookbackDays === 'number'
                    ? { SyncLookbackDays: res.SyncLookbackDays }
                    : typeof request.SyncLookbackDays === 'number'
                      ? { SyncLookbackDays: request.SyncLookbackDays }
                      : {}),
                  ...(typeof res.MaxSyncLookbackDays === 'number'
                    ? { MaxSyncLookbackDays: res.MaxSyncLookbackDays }
                    : {}),
                  ...(res.BackgroundSyncIntervalMinutes !== undefined
                    ? { BackgroundSyncIntervalMinutes: res.BackgroundSyncIntervalMinutes }
                    : request.BackgroundSyncIntervalMinutes !== undefined
                      ? { BackgroundSyncIntervalMinutes: request.BackgroundSyncIntervalMinutes }
                      : {}),
                  ...(typeof res.BackgroundSyncMinIntervalMinutes === 'number'
                    ? { BackgroundSyncMinIntervalMinutes: res.BackgroundSyncMinIntervalMinutes }
                    : {}),
                  ...(typeof res.BackgroundSyncDefaultIntervalMinutes === 'number'
                    ? { BackgroundSyncDefaultIntervalMinutes: res.BackgroundSyncDefaultIntervalMinutes }
                    : {}),
                  ...(typeof res.BackgroundSyncAllowUserOverride === 'boolean'
                    ? { BackgroundSyncAllowUserOverride: res.BackgroundSyncAllowUserOverride }
                    : {}),
                }
              : a,
          );
          if (
            this.activeChannelID &&
            updatedAccounts.some((a) => UUIDsEqual(a.ChannelTypeID, this.activeChannelID)) &&
            !updatedAccounts.some((a) => a.IsActive && UUIDsEqual(a.ChannelTypeID, this.activeChannelID))
          ) {
            this.activeChannelID = null;
          }
          this.WorkspaceData = {
            ...this.WorkspaceData,
            Accounts: updatedAccounts,
          };
          this.cdr.markForCheck();
          if (typeof request.IsActive === 'boolean') {
            await this.loadThreadsForActiveView(false);
          }
        }
        return res;
      },
      OnTriageThread: async (threadID) => {
        // R2-H10: Fence outstanding triage calls against permission revocation and respect explicit null clears!
        const revEpoch = this.hydrationRevocationEpoch;
        const res = await getAdapter().TriageThread(threadID);
        if (this.isDestroyed || this.hydrationRevocationEpoch !== revEpoch) {
          return {
            Success: false,
            ThreadID: threadID,
            ErrorMessage: 'Discarded stale triage response after permission revocation.',
          };
        }
        if (res.Success) {
          this.WorkspaceData = {
            ...this.WorkspaceData,
            Threads: this.WorkspaceData.Threads.map((t) =>
              UUIDsEqual(t.ID, threadID)
                ? {
                    ...t,
                    TriagePriority: res.Priority !== undefined ? res.Priority : (t.TriagePriority ?? null),
                    TriageCategoryName: res.CategoryName !== undefined ? res.CategoryName : (t.TriageCategoryName ?? null),
                    TriageSummary: res.Summary !== undefined ? res.Summary : (t.TriageSummary ?? null),
                    TriageProvenance: res.Provenance !== undefined ? res.Provenance : (t.TriageProvenance ?? null),
                    NeedsReply: res.NeedsReply !== undefined ? res.NeedsReply : t.NeedsReply,
                    Tags:
                      res.SuggestedTags && res.SuggestedTags.length > 0
                        ? [...new Set([...t.Tags, ...res.SuggestedTags])]
                        : t.Tags,
                  }
                : t,
            ),
          };
          this.cdr.markForCheck();
        }
        return res;
      },
      OnExplainThreadTriage: (threadID) => getAdapter().ExplainThreadTriage(threadID),
      OnExecuteProviderAction: async (request) => {
        const res = await getAdapter().ExecuteProviderAction(request);
        if (res.Success && request.ThreadID) {
          void this.hydrateOrFetchThreadByID(request.ThreadID, true);
        }
        return res;
      },
      OnListMessageActions: (threadID, messageID) =>
        getAdapter().ListMessageActions(threadID, messageID),
      OnExecuteMessageAction: async (request) => {
        const res = await getAdapter().ExecuteMessageAction(request);
        if (res.Success && res.RefreshConnectedRecords && request.ThreadID) {
          await this.hydrateOrFetchThreadByID(request.ThreadID, true);
        }
        return res;
      },
      OnSimulateTriagePlan: (request) => getAdapter().SimulateTriagePlan(request),
      OnApplyTriagePlan: async (request) => {
        const adapter = getAdapter();
        const engineAtStart = this.resolveUserInfoEngine();
        const providerAtStart = this.resolveProvider();
        const initiatingUser = providerAtStart?.CurrentUser;
        const initiatingUserId = initiatingUser?.ID ?? null;
        // Start the per-(engine, user) barrier BEFORE flushing so sibling workspace clicks
        // during the pre-flush or server apply cannot flush stale steering over the commit.
        if (engineAtStart) {
          beginUserSettingsServerMutationBarrier(engineAtStart, initiatingUserId);
        }
        let applyCommittedSteering = false;
        let syncedSettingsAfterApply: InboxUserSettings | null = null;
        try {
          if (
            engineAtStart &&
            !this.hasEngineUserMismatch(engineAtStart, initiatingUserId) &&
            typeof engineAtStart.FlushPendingSettings === 'function'
          ) {
            // Unconditionally await any already-running FlushPendingSettings() whose pending map
            // was cleared when it started, plus drain any newly queued entries.
            do {
              this.hasPendingSettingsFlush = false;
              await engineAtStart.FlushPendingSettings();
            } while (this.hasPendingSettingsFlush || engineAtStart.HasPendingSettings);
          }
          const res = await adapter.ApplyTriagePlan(request);
          if (res.Success) {
            const nextSteering =
              res.UpdatedSteering && typeof request.ProposedSteeringText === 'string'
                ? request.ProposedSteeringText.trim().slice(0, 1500)
                : null;
            if (nextSteering !== null) {
              applyCommittedSteering = true;
            }
            const samePrincipal =
              !initiatingUserId || UUIDsEqual(providerAtStart?.CurrentUser?.ID, initiatingUserId);
            // Sync server-side steering change immediately (even if component is later destroyed during ListRules),
            // but never publish into a different user's overlay or pending queue if the provider switched users.
            if (
              nextSteering !== null &&
              samePrincipal &&
              (!engineAtStart || !this.hasEngineUserMismatch(engineAtStart, initiatingUserId))
            ) {
              const latestBase = engineAtStart
                ? this.resolveLatestBaseUserSettings(engineAtStart, providerAtStart)
                : this.userSettings;
              const syncedSettings: InboxUserSettings = {
                ...latestBase,
                Triage: {
                  ...latestBase.Triage,
                  SteeringInstructions: nextSteering,
                },
              };
              syncedSettingsAfterApply = syncedSettings;
              this.userSettings = syncedSettings;
              const serialized = SerializeInboxUserSettings(syncedSettings);
              this.lastPersistedSettingsJson = serialized;
              if (engineAtStart) {
                const engineMatchesUser = this.isEngineLoadedForUser(engineAtStart, initiatingUserId);
                if (this.hasPendingSettingsFlush || engineAtStart.HasPendingSettings) {
                  engineAtStart.SetSettingDebounced(
                    INBOX_USER_SETTINGS_KEY,
                    serialized,
                    initiatingUser,
                  );
                }
                writeSharedUserSettingsOverlay(
                  engineAtStart,
                  initiatingUserId,
                  syncedSettings,
                  engineMatchesUser
                    ? engineAtStart.GetSetting(INBOX_USER_SETTINGS_KEY, initiatingUser)
                    : undefined,
                );
              }
            }
            const rules = await adapter.ListRules();
            if (
              !this.isDestroyed &&
              (!initiatingUserId || UUIDsEqual(this.resolveProvider()?.CurrentUser?.ID, initiatingUserId))
            ) {
              this.WorkspaceData = {
                ...this.WorkspaceData,
                Rules: rules.length > 0 ? rules : this.WorkspaceData.Rules,
                ...(nextSteering !== null ? { TriageSteering: nextSteering } : {}),
                LastPlanRevisionID: res.PlanRevisionID ?? this.WorkspaceData.LastPlanRevisionID ?? null,
              };
              this.cdr.markForCheck();
            }
          }
          return res;
        } finally {
          if (engineAtStart) {
            const bufferedDelta = endUserSettingsServerMutationBarrier(engineAtStart, initiatingUserId);
            const canReapplyBuffered =
              bufferedDelta &&
              Object.keys(bufferedDelta).length > 0 &&
              (!applyCommittedSteering || syncedSettingsAfterApply !== null) &&
              (!initiatingUserId || UUIDsEqual(providerAtStart?.CurrentUser?.ID, initiatingUserId)) &&
              !this.hasEngineUserMismatch(engineAtStart, initiatingUserId);
            if (canReapplyBuffered) {
              const base =
                syncedSettingsAfterApply ??
                this.resolveLatestBaseUserSettings(engineAtStart, providerAtStart);
              const mergedLayout = NormalizeInboxLayoutPrefs(
                bufferedDelta,
                InboxUserSettingsToLayoutPrefs(base),
              );
              const mergedSettings = ApplyLayoutPrefsToInboxUserSettings(base, mergedLayout);
              const serialized = SerializeInboxUserSettings(mergedSettings);
              this.userSettings = mergedSettings;
              this.lastPersistedSettingsJson = serialized;
              engineAtStart.SetSettingDebounced(INBOX_USER_SETTINGS_KEY, serialized, initiatingUser);
              this.hasPendingSettingsFlush = true;
              const engineMatchesUser = this.isEngineLoadedForUser(engineAtStart, initiatingUserId);
              writeSharedUserSettingsOverlay(
                engineAtStart,
                initiatingUserId,
                mergedSettings,
                engineMatchesUser
                  ? engineAtStart.GetSetting(INBOX_USER_SETTINGS_KEY, initiatingUser)
                  : undefined,
              );
            }
          }
        }
      },
      OnRollbackTriagePlan: async (revisionID) => {
        const adapter = getAdapter();
        const engine = this.resolveUserInfoEngine();
        const provider = this.resolveProvider();
        const initiatingUser = provider?.CurrentUser;
        const initiatingUserId = initiatingUser?.ID ?? null;
        // Start the per-(engine, user) barrier BEFORE flushing so sibling workspace clicks
        // arriving during the initial flush, RollbackTriagePlan, ListRules, or Config(true)
        // buffer cleanly and merge AFTER the authoritative post-rollback settings reload.
        if (engine) {
          beginUserSettingsServerMutationBarrier(engine, initiatingUserId);
        }
        let rollbackSucceeded = false;
        let reloadedSettings: InboxUserSettings | null = null;
        try {
          if (
            engine &&
            !this.hasEngineUserMismatch(engine, initiatingUserId) &&
            typeof engine.FlushPendingSettings === 'function'
          ) {
            // Unconditionally await any already-running FlushPendingSettings() whose pending map
            // was cleared when it started, plus drain any newly queued entries.
            do {
              this.hasPendingSettingsFlush = false;
              await engine.FlushPendingSettings();
            } while (this.hasPendingSettingsFlush || engine.HasPendingSettings);
          }
          const res = await adapter.RollbackTriagePlan(revisionID);
          if (res.Success) {
            rollbackSucceeded = true;
            const rules = await adapter.ListRules();
            let nextSteering = this.WorkspaceData.TriageSteering ?? '';
            let nextRevisionID: string | null = null;
            const samePrincipal =
              !initiatingUserId || UUIDsEqual(provider?.CurrentUser?.ID, initiatingUserId);
            if (
              engine &&
              provider &&
              samePrincipal &&
              !this.hasEngineUserMismatch(engine, initiatingUserId) &&
              'RunViews' in provider &&
              typeof provider.RunViews === 'function'
            ) {
              try {
                await engine.Config(true, initiatingUser, provider);
                const sensitiveReloadSucceeded =
                  provider.ProviderType !== 'Network' ||
                  (Boolean(engine.ClientSensitiveLoadedForUserId) &&
                    (!initiatingUserId ||
                      UUIDsEqual(engine.ClientSensitiveLoadedForUserId, initiatingUserId)));
                const engineMatchesUser =
                  sensitiveReloadSucceeded &&
                  (!initiatingUserId || UUIDsEqual(provider.CurrentUser?.ID, initiatingUserId)) &&
                  this.isEngineLoadedForUser(engine, initiatingUserId);
                if (engineMatchesUser) {
                  const serverRowRaw =
                    engine.GetSettingEntity(INBOX_USER_SETTINGS_KEY)?.Value ??
                    engine.GetSetting(INBOX_USER_SETTINGS_KEY, initiatingUser);
                  const rawMirrorSnooze = engine.GetSetting(
                    INBOX_MIRROR_SNOOZE_SETTING_KEY,
                    initiatingUser,
                  );
                  const rawLegacySteering = !serverRowRaw?.trim()
                    ? engine.GetSetting(LEGACY_INBOX_TRIAGE_STEERING_SETTING_KEY, initiatingUser)
                    : undefined;
                  const serverParsed = ParseInboxUserSettings(
                    serverRowRaw,
                    undefined,
                    rawLegacySteering,
                    rawMirrorSnooze,
                  );
                  let finalSettings = serverParsed;
                  if (this.hasPendingSettingsFlush || engine.HasPendingSettings) {
                    const queuedRaw = engine.GetSetting(INBOX_USER_SETTINGS_KEY, initiatingUser);
                    if (queuedRaw && queuedRaw !== serverRowRaw) {
                      const queuedParsed = ParseInboxUserSettings(
                        queuedRaw,
                        undefined,
                        undefined,
                        rawMirrorSnooze,
                      );
                      finalSettings = {
                        ...queuedParsed,
                        Triage: {
                          ...queuedParsed.Triage,
                          SteeringInstructions: serverParsed.Triage.SteeringInstructions,
                        },
                      };
                      engine.SetSettingDebounced(
                        INBOX_USER_SETTINGS_KEY,
                        SerializeInboxUserSettings(finalSettings),
                        initiatingUser,
                      );
                      this.hasPendingSettingsFlush = true;
                    }
                  }
                  reloadedSettings = finalSettings;
                  this.userSettings = finalSettings;
                  this.lastPersistedSettingsJson = SerializeInboxUserSettings(finalSettings);
                  writeSharedUserSettingsOverlay(
                    engine,
                    initiatingUserId,
                    finalSettings,
                    engine.GetSetting(INBOX_USER_SETTINGS_KEY, initiatingUser),
                  );
                  nextSteering = finalSettings.Triage.SteeringInstructions.trim();
                  const rawSnaps = engine.GetSetting(
                    INBOX_TRIAGE_PLAN_SNAPSHOTS_SETTING_KEY,
                    initiatingUser,
                  );
                  if (typeof rawSnaps === 'string' && rawSnaps.trim()) {
                    const parsedSnaps = JSON.parse(rawSnaps) as Array<{
                      PlanRevisionID?: unknown;
                      RevisionID?: unknown;
                    }>;
                    const first =
                      Array.isArray(parsedSnaps) && parsedSnaps.length > 0 ? parsedSnaps[0] : null;
                    if (typeof first?.PlanRevisionID === 'string' && first.PlanRevisionID.trim()) {
                      nextRevisionID = first.PlanRevisionID.trim();
                    } else if (typeof first?.RevisionID === 'string' && first.RevisionID.trim()) {
                      nextRevisionID = first.RevisionID.trim();
                    }
                  }
                }
              } catch {
                // Non-fatal; rules already reloaded from server.
              }
            }
            if (
              !this.isDestroyed &&
              (!initiatingUserId || UUIDsEqual(this.resolveProvider()?.CurrentUser?.ID, initiatingUserId))
            ) {
              this.WorkspaceData = {
                ...this.WorkspaceData,
                Rules: rules,
                TriageSteering: nextSteering,
                LastPlanRevisionID: nextRevisionID,
              };
              this.cdr.markForCheck();
            }
          }
          return res;
        } finally {
          if (engine) {
            const bufferedDelta = endUserSettingsServerMutationBarrier(engine, initiatingUserId);
            // If rollback succeeded on the server but Config(true) failed to reload the restored
            // settings, NEVER merge buffered layout changes onto stale pre-rollback steering.
            const canReapplyBuffered =
              bufferedDelta &&
              Object.keys(bufferedDelta).length > 0 &&
              (!rollbackSucceeded || reloadedSettings !== null) &&
              (!initiatingUserId || UUIDsEqual(provider?.CurrentUser?.ID, initiatingUserId)) &&
              !this.hasEngineUserMismatch(engine, initiatingUserId);
            if (canReapplyBuffered) {
              const base = reloadedSettings ?? this.resolveLatestBaseUserSettings(engine, provider);
              const mergedLayout = NormalizeInboxLayoutPrefs(
                bufferedDelta,
                InboxUserSettingsToLayoutPrefs(base),
              );
              const mergedSettings = ApplyLayoutPrefsToInboxUserSettings(base, mergedLayout);
              const serialized = SerializeInboxUserSettings(mergedSettings);
              this.userSettings = mergedSettings;
              this.lastPersistedSettingsJson = serialized;
              engine.SetSettingDebounced(INBOX_USER_SETTINGS_KEY, serialized, initiatingUser);
              this.hasPendingSettingsFlush = true;
              const engineMatchesUser = this.isEngineLoadedForUser(engine, initiatingUserId);
              writeSharedUserSettingsOverlay(
                engine,
                initiatingUserId,
                mergedSettings,
                engineMatchesUser
                  ? engine.GetSetting(INBOX_USER_SETTINGS_KEY, initiatingUser)
                  : undefined,
              );
            }
          }
        }
      },
      OnSetThreadTags: async (request) => {
        const res = await getAdapter().SetThreadTags(request.ThreadID, request.Tags, request.Mode);
        if (res.Success && Array.isArray(res.Tags)) {
          this.WorkspaceData = {
            ...this.WorkspaceData,
            Threads: this.WorkspaceData.Threads.map((t) =>
              UUIDsEqual(t.ID, request.ThreadID) ? { ...t, Tags: res.Tags! } : t,
            ),
          };
          this.cdr.markForCheck();
        } else if (!res.Success) {
          this.Notification.emit({
            Message: res.ErrorMessage || 'Unable to update thread tags.',
            Style: 'error',
          });
        }
        return res;
      },
      OnToggleMessageReaction: async (request) => {
        const res = await getAdapter().ToggleMessageReaction(
          request.MessageID,
          request.ReactionType,
          request.Action,
        );
        if (res.Success && Array.isArray(res.Reactions)) {
          const targetMsgIds = new UUIDSet([request.MessageID]);
          this.WorkspaceData = {
            ...this.WorkspaceData,
            Threads: this.WorkspaceData.Threads.map((t) =>
              t.Messages.some((m) => targetMsgIds.Has(m.ID))
                ? {
                    ...t,
                    Messages: t.Messages.map((m) =>
                      targetMsgIds.Has(m.ID)
                        ? { ...m, Reactions: res.Reactions }
                        : m,
                    ),
                  }
                : t,
            ),
          };
          this.cdr.markForCheck();
        } else if (!res.Success) {
          this.Notification.emit({
            Message: res.ErrorMessage || 'Unable to update reaction.',
            Style: 'error',
          });
        }
        return res;
      },
      OnLoadCalendarSources: async () => getAdapter().ListCalendarSources(),
      OnLoadCalendarEvents: async (windowStartIso, windowEndIso) =>
        getAdapter().ListCalendarEvents(windowStartIso, windowEndIso),
      OnLoadCalendarDossier: async (event) =>
        getAdapter().GetCalendarEventDossier(event.AccountID, event.CalendarID, event.ExternalEventID),
      OnCreateCalendarEvent: async (draft) => {
        const res = await getAdapter().CreateCalendarEvent(draft);
        if (res.Success) {
          this.Notification.emit({ Message: `Created "${draft.Subject}"`, Style: 'success' });
        } else {
          this.Notification.emit({ Message: res.ErrorMessage || 'Failed to create event.', Style: 'error' });
        }
        return res;
      },
      OnUpdateCalendarEvent: async (draft) => {
        const res = await getAdapter().UpdateCalendarEvent(draft);
        if (res.Success) {
          this.Notification.emit({ Message: `Updated "${draft.Subject}"`, Style: 'success' });
        } else {
          this.Notification.emit({ Message: res.ErrorMessage || 'Failed to update event.', Style: 'error' });
        }
        return res;
      },
      OnCancelCalendarEvent: async (event) => {
        const res = await getAdapter().CancelCalendarEvent(
          event.AccountID,
          event.CalendarID,
          event.ExternalEventID,
        );
        if (res.Success) {
          this.Notification.emit({ Message: `Cancelled "${event.Subject}"`, Style: 'info' });
        } else {
          this.Notification.emit({ Message: res.ErrorMessage || 'Failed to cancel event.', Style: 'error' });
        }
        return res;
      },
      OnRespondToCalendarEvent: async (event, response) => {
        const res = await getAdapter().RespondToCalendarEvent(
          event.AccountID,
          event.CalendarID,
          event.ExternalEventID,
          response,
        );
        if (res.Success) {
          const label = response === 'Accept' ? 'Accepted' : response === 'TentativelyAccept' ? 'Tentative' : 'Declined';
          this.Notification.emit({ Message: `RSVP updated: ${label}`, Style: 'success' });
        } else {
          this.Notification.emit({ Message: res.ErrorMessage || 'Failed to submit RSVP.', Style: 'error' });
        }
        return res;
      },
      OnCheckInviteConflicts: async (messageID) => getAdapter().CheckInviteConflicts(messageID),
      OnSearchCalendarAttendees: async (query) => {
        const candidates = await getAdapter().SearchRecipientCandidates(
          query,
          this.WorkspaceData.Governance.EffectivePolicy.InternalDomains,
        );
        return candidates.map((c) => ({
          Email: c.Address,
          DisplayName: c.Name || c.Address,
          SourceLabel: c.Source,
        }));
      },
      OnRespondToMeetingInvite: async (request) => {
        const res = await getAdapter().RespondToMeetingInvite(
          request.MessageID,
          request.Response,
          request.Comment,
        );
        if ((res.Success || res.PropagatedToSource) && res.MeetingInvite) {
          const targetMsgIds = new UUIDSet([request.MessageID]);
          const updatedInvite = res.MeetingInvite;
          this.WorkspaceData = {
            ...this.WorkspaceData,
            Threads: this.WorkspaceData.Threads.map((t) => {
              if (!t.Messages.some((m) => targetMsgIds.Has(m.ID))) return t;
              const nextMessages = t.Messages.map((m) =>
                targetMsgIds.Has(m.ID) ? { ...m, MeetingInvite: updatedInvite } : m,
              );
              const latestInvite =
                [...nextMessages].reverse().find((m) => m.MeetingInvite)?.MeetingInvite ?? null;
              return {
                ...t,
                MeetingInvite: latestInvite,
                Messages: nextMessages,
              };
            }),
          };
          this.cdr.markForCheck();
          this.workspaceComp?.InvalidateCalendarCache();
        }
        return res;
      },
      OnResolveParticipantAvatar: (accountID, userIdentifier) =>
        getAdapter().GetParticipantAvatar(accountID, userIdentifier),
      OnSaveTriageSteering: (steering) => this.saveTriageSteeringToUserSettings(steering),
      OnLayoutChange: (prefs) => this.saveLayoutPrefsToUserSettings(prefs),
      OnRemoteSearch: (query) => getAdapter().SearchThreads(query, this.activeAccountID),
      OnLoadMoreThreads: () => this.loadThreadsForActiveView(true),
      OnRetryLoad: () => this.Refresh(),
      OnRetryHydrateThread: (threadID) => this.ensureThreadHydratedAndSlotsLoaded(threadID, true),
      OnConfirmSenderCandidate: async (request) => {
        const res = await getAdapter().ConfirmSenderCandidate(request);
        if (res.Success) {
          this.workspaceComp?.InvalidatePreviewCache();
          await this.ensureThreadHydratedAndSlotsLoaded(request.ThreadID, true);
        }
        return res;
      },
      OnSelectUserView: async (view: InboxUserViewModel | null) => {
        this.activeUserViewID = view?.ID ?? null;
        const streamState = this.workspaceComp?.GetStreamState();
        if (streamState) {
          this.activeView = streamState.ActiveView;
          this.initialView = streamState.ActiveView;
          this.activeChannelID = streamState.ChannelTypeID;
          this.initialChannelID = streamState.ChannelTypeID;
          this.activeHasAttachmentsOnly =
            streamState.ActiveView === 'attachments' ? false : Boolean(streamState.HasAttachmentsOnly);
        }
        if (!this.isLoaded) {
          return;
        }
        if (view) {
          await this.loadThreadsForUserView(view.ID);
        } else {
          await this.loadThreadsForActiveView(false);
        }
      },
      OnSaveUserView: async (request) => {
        const res = await getAdapter().SaveUserView(request);
        if (res.Success && res.View) {
          const existing = [...(this.WorkspaceData.UserViews ?? [])];
          const idx = existing.findIndex((v) => UUIDsEqual(v.ID, res.View!.ID));
          if (idx >= 0) existing[idx] = res.View;
          else existing.push(res.View);
          this.WorkspaceData = { ...this.WorkspaceData, UserViews: existing };
          this.cdr.markForCheck();
        }
        return res;
      },
      OnDeleteUserView: async (userViewID) => {
        const res = await getAdapter().DeleteUserView(userViewID);
        if (res.Success) {
          const remaining = (this.WorkspaceData.UserViews ?? []).filter(
            (v) => !UUIDsEqual(v.ID, userViewID),
          );
          const deletedActive = Boolean(this.activeUserViewID && UUIDsEqual(this.activeUserViewID, userViewID));
          if (deletedActive) {
            this.activeUserViewID = null;
          }
          this.WorkspaceData = { ...this.WorkspaceData, UserViews: remaining };
          this.cdr.markForCheck();
          if (deletedActive) {
            await this.loadThreadsForActiveView(false);
          }
        }
        return res;
      },
      OnConnectAccountRequested: () => this.OpenConnectAccountDialog(),
      OnSchedulingActiveChange: (active, targetMode) => {
        if (active) {
          this.SetSchedulingOpen(true);
          return;
        }
        const resolvedTarget: InboxViewKey =
          targetMode === 'calendar'
            ? 'calendar'
            : this.resolveInboxTargetViewOnSchedulingExit();
        this.SetSchedulingOpen(false, resolvedTarget);
      },
      // Intentionally omit OnRegisterDownstreamPlugin so the Channel Registry hides the unpersisted registration tab (F-16).
    };
  }

  /**
   * Full permission-revocation invalidation across the entire client thread model (R1-H20):
   * evicts browser previewCache, strips cached `IsHydrated`, `FrontDoorContext`, and inline
   * `link.Preview` snapshots on every thread so reopening a previously hydrated thread ALWAYS
   * hits the server for live authorization, and immediately re-hydrates the open thread.
   */
  public InvalidatePreviewCache(recordKey?: string, deferThreadRefresh: boolean = false): void {
    const provider = this.resolveProvider();
    if (provider) {
      InboxEngine.Invalidate(provider);
    }
    this.hydrationRevocationEpoch++;
    this.quietRefreshSeq++;
    this.pendingQuietRefresh = false;
    this.pendingQuietForceRefresh = false;
    this.clearBackgroundRefreshTimer();
    // R2-H10: Invalidate ALL outstanding list/refresh AND slot queries so late pre-revocation responses can never restore scrubbed state!
    this.viewQuerySeq++;
    this.slotSeq++;
    for (const key of Array.from(this.hydrateSeqByThread.Keys())) {
      this.hydrateSeqByThread.Set(key, (this.hydrateSeqByThread.Get(key) ?? 0) + 1);
    }
    this.activeHydrations.Clear();
    this.workspaceComp?.InvalidatePreviewCache(recordKey);
    const scrubbedThreads = this.WorkspaceData.Threads.map((t) => ScrubRevokedThreadState(t));
    this.WorkspaceData = {
      ...this.WorkspaceData,
      Threads: scrubbedThreads,
      SlotContributions: [],
      SlotContributionsThreadID: undefined,
    };
    this.slotContributionsThreadID = undefined;
    this.cdr.markForCheck();
    // R8-M1: If invalidation occurred while initial full workspace load was still in flight, start a fresh
    // full Refresh() under the new revocation epoch so accounts, channels, governance, isLoaded, IsLoading,
    // and WorkspaceLoaded settle cleanly instead of stranding initialization!
    if (!this.isLoaded) {
      void this.Refresh();
      return;
    }
    // R6-M2 & R2-M11: Single-flight authorized visible-page refresh (skipped when caller immediately delegates to coalesced quiet refresh)
    if (!deferThreadRefresh) {
      void this.refreshWorkspaceInPlace(true, Boolean(this.activeSelectedThreadID));
    }
    if (!recordKey && this.activeView === 'calendar') {
      void this.workspaceComp?.RefreshCalendar();
    }
  }

  private mergeOrderedUserViewThreads(
    existing: ReadonlyArray<InboxThreadModel>,
    incoming: ReadonlyArray<InboxThreadModel>,
    append: boolean,
  ): InboxThreadModel[] {
    const existingById = new Map<string, InboxThreadModel>();
    for (const t of existing) {
      existingById.set(t.ID.toLowerCase(), t);
    }
    const hydrateCarry = (next: InboxThreadModel): InboxThreadModel => {
      const prev = existingById.get(next.ID.toLowerCase());
      if (!prev) return next;
      const preserved = this.preserveChannelProvenance(prev, next);
      if (prev.IsHydrated && !preserved.IsHydrated && prev.LastActivityAt === preserved.LastActivityAt && prev.MessageCount === preserved.MessageCount) {
        return {
          ...preserved,
          Messages: prev.Messages,
          EntityLinks: prev.EntityLinks,
          RecordLinks: prev.RecordLinks,
          EntityReferences: prev.EntityReferences,
          AudienceHash: prev.AudienceHash,
          AudienceRecipients: prev.AudienceRecipients ?? null,
          FrontDoorContext: prev.FrontDoorContext ?? null,
          IsHydrated: true,
        };
      }
      return preserved;
    };
    if (!append) {
      return incoming.map(hydrateCarry);
    }
    const out = [...existing];
    const seen = new Set(out.map((t) => t.ID.toLowerCase()));
    for (const next of incoming) {
      const key = next.ID.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(hydrateCarry(next));
    }
    return out;
  }

  private async loadThreadsForUserView(userViewID: string): Promise<void> {
    this.activeUserViewID = userViewID;
    await this.loadThreadsForActiveView(false);
  }
}

interface SharedUserSettingsOverlayEntry {
  Settings: InboxUserSettings;
  BaseEngineRaw: string | undefined;
}

interface SharedServerMutationBarrierEntry {
  ActiveCount: number;
  BufferedLayoutDelta: Partial<InboxWorkspaceLayoutPrefs> | null;
}

const sharedUserSettingsOverlay = new WeakMap<
  UserInfoEngine,
  Map<string, SharedUserSettingsOverlayEntry>
>();

const sharedUserSettingsServerMutationBarriers = new WeakMap<
  UserInfoEngine,
  Map<string, SharedServerMutationBarrierEntry>
>();

function beginUserSettingsServerMutationBarrier(
  engine: UserInfoEngine,
  userId: string | null | undefined,
): void {
  let perUser = sharedUserSettingsServerMutationBarriers.get(engine);
  if (!perUser) {
    perUser = new Map<string, SharedServerMutationBarrierEntry>();
    sharedUserSettingsServerMutationBarriers.set(engine, perUser);
  }
  const key = normalizeOverlayUserKey(userId);
  const existing = perUser.get(key);
  if (existing) {
    existing.ActiveCount += 1;
  } else {
    perUser.set(key, { ActiveCount: 1, BufferedLayoutDelta: null });
  }
}

function isUserSettingsServerMutationInFlight(
  engine: UserInfoEngine,
  userId: string | null | undefined,
): boolean {
  const entry = sharedUserSettingsServerMutationBarriers
    .get(engine)
    ?.get(normalizeOverlayUserKey(userId));
  return Boolean(entry && entry.ActiveCount > 0);
}

function enqueueServerMutationBufferedLayoutDelta(
  engine: UserInfoEngine,
  userId: string | null | undefined,
  delta: Partial<InboxWorkspaceLayoutPrefs>,
): void {
  const entry = sharedUserSettingsServerMutationBarriers
    .get(engine)
    ?.get(normalizeOverlayUserKey(userId));
  if (!entry) return;
  entry.BufferedLayoutDelta = {
    ...(entry.BufferedLayoutDelta ?? {}),
    ...delta,
  };
}

function endUserSettingsServerMutationBarrier(
  engine: UserInfoEngine,
  userId: string | null | undefined,
): Partial<InboxWorkspaceLayoutPrefs> | null {
  const perUser = sharedUserSettingsServerMutationBarriers.get(engine);
  if (!perUser) return null;
  const key = normalizeOverlayUserKey(userId);
  const entry = perUser.get(key);
  if (!entry) return null;
  entry.ActiveCount = Math.max(0, entry.ActiveCount - 1);
  if (entry.ActiveCount > 0) {
    return null;
  }
  const buffered = entry.BufferedLayoutDelta;
  perUser.delete(key);
  return buffered;
}

function normalizeOverlayUserKey(userId: string | null | undefined): string {
  return (userId ?? '').trim().toLowerCase();
}

function readSharedUserSettingsOverlayForUser(
  engine: UserInfoEngine,
  userId: string | null | undefined,
): InboxUserSettings | null {
  const perUser = sharedUserSettingsOverlay.get(engine);
  if (!perUser) return null;
  const entry = perUser.get(normalizeOverlayUserKey(userId));
  return entry ? entry.Settings : null;
}

function readSharedUserSettingsOverlay(
  engine: UserInfoEngine,
  userId: string | null | undefined,
  currentEngineRaw: string | undefined,
): InboxUserSettings | null {
  const perUser = sharedUserSettingsOverlay.get(engine);
  if (!perUser) return null;
  const key = normalizeOverlayUserKey(userId);
  const entry = perUser.get(key);
  if (!entry) return null;
  if (entry.BaseEngineRaw !== currentEngineRaw) {
    perUser.delete(key);
    return null;
  }
  return entry.Settings;
}

function writeSharedUserSettingsOverlay(
  engine: UserInfoEngine,
  userId: string | null | undefined,
  settings: InboxUserSettings,
  currentEngineRaw: string | undefined,
): void {
  let perUser = sharedUserSettingsOverlay.get(engine);
  if (!perUser) {
    perUser = new Map<string, SharedUserSettingsOverlayEntry>();
    sharedUserSettingsOverlay.set(engine, perUser);
  }
  perUser.set(normalizeOverlayUserKey(userId), {
    Settings: ParseInboxUserSettings(SerializeInboxUserSettings(settings)),
    BaseEngineRaw: currentEngineRaw,
  });
}

function computeLayoutPrefsDelta(
  previous: InboxWorkspaceLayoutPrefs,
  next: InboxWorkspaceLayoutPrefs,
): Partial<InboxWorkspaceLayoutPrefs> {
  const delta: Partial<InboxWorkspaceLayoutPrefs> = {};
  const keys = Object.keys(next) as Array<keyof InboxWorkspaceLayoutPrefs>;
  for (const key of keys) {
    const prevVal = previous[key];
    const nextVal = next[key];
    if (Array.isArray(prevVal) && Array.isArray(nextVal)) {
      const sameLen = prevVal.length === nextVal.length;
      const sameItems = sameLen && prevVal.every((item, idx) => item === nextVal[idx]);
      if (!sameItems) {
        (delta as Record<string, unknown>)[key] = [...nextVal];
      }
    } else if (prevVal !== nextVal) {
      (delta as Record<string, unknown>)[key] = nextVal;
    }
  }
  return delta;
}

function extractLegacyListCollapsed(rawLegacyLayout: string | null | undefined): boolean {
  if (!rawLegacyLayout || !rawLegacyLayout.trim()) return false;
  try {
    const parsed = JSON.parse(rawLegacyLayout) as { ListCollapsed?: unknown; listCollapsed?: unknown };
    return parsed?.ListCollapsed === true || parsed?.listCollapsed === true;
  } catch {
    return false;
  }
}
