import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ComponentRef,
  ElementRef,
  EventEmitter,
  HostBinding,
  Input,
  OnChanges,
  OnDestroy,
  OnInit,
  Output,
  SimpleChanges,
  Type,
  ViewChild,
  ViewContainerRef,
  inject,
} from '@angular/core';
import { type IMetadataProvider } from '@memberjunction/core';
import { UserInfoEngine, type InboxListFeedInput } from '@memberjunction/core-entities';
import { MJGlobal, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import { BaseNotificationCardComponent, MJNotificationService } from '@memberjunction/ng-notifications';
import {
  DefaultNotificationCardRegistry,
  FormatRelativeNotificationTime,
  type AgentRequestFormModel,
  type AgentRequestFormSubmission,
  type InboxFeedItem,
  type InboxFeedViewCounts,
  type InboxNotificationFeedItem,
  type NotificationCardAction,
  type NotificationNavigationIntent,
  type NotificationPriority,
  type NotificationResolvedBanner,
} from '@memberjunction/notifications-core';
import {
  MJAgentRequestFormController,
  MJNotificationCardController,
} from '@memberjunction/notifications-core/dom';
import { InboxNotificationAdapter } from './inbox-notification-adapter';

/** Notification panel toast emitted upward for host shell snackbars. */
export interface InboxNotificationPanelToastEvent {
  Message: string;
  Style: 'success' | 'error' | 'info' | 'warning';
}

/** User setting key persisting dismissal of the zero-accounts Connect Accounts banner. */
export const INBOX_HIDE_CONNECT_BANNER_SETTING_KEY = 'mj.inbox.hideConnectAccountsBanner.v1';

/** Default page size for the main chronological notification stream. */
const DEFAULT_FEED_PAGE_SIZE = 40; // aligns with server Inbox.ListFeed default limit

/** Default page size for the pinned Needs you section. */
const DEFAULT_NEEDS_YOU_PAGE_SIZE = 25; // keeps pinned Needs you section compact above FYI items

/** Search input debounce interval to prevent per-keystroke server calls. */
const SEARCH_DEBOUNCE_MS = 250; // smooth interactive typing without flooding Inbox.ListFeed

/**
 * L3A Unified Inbox Notifications Panel (`<mj-inbox-notification-panel>`).
 *
 * - Renders the server-merged zero-copy `Inbox.ListFeed` with Decision A2 collapsible pinned
 *   "Needs you" section above chronological "Just so you know" items.
 * - Handles `?notification=<id>` owner-only deep links via `Inbox.GetNotification` with
 *   fail-closed unavailable state and resolved/expired status banners.
 * - Supports `@RegisterClass(BaseNotificationCardComponent, '<CardDriverClass>')` Angular
 *   overrides and falls back seamlessly to L1 `MJNotificationCardController` +
 *   `MJAgentRequestFormController` from `@memberjunction/notifications-core/dom`.
 * - Persists zero-accounts banner dismissal strictly through `UserInfoEngine` (never `localStorage`).
 * - Always reloads from page 1 (resetting pagination cursors) after any mutation.
 */
@Component({
  standalone: true,
  selector: 'mj-inbox-notification-panel',
  templateUrl: './mj-inbox-notification-panel.component.html',
  styleUrls: ['./mj-inbox-notification-panel.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    'data-mj-ui-layer': 'L3A',
    'data-mj-ui-name': 'mj-inbox-notification-panel',
  },
})
export class MJInboxNotificationPanelComponent
  implements OnInit, AfterViewInit, OnChanges, OnDestroy
{
  private readonly cdr = inject(ChangeDetectorRef);

  @ViewChild('customCardHost', { read: ViewContainerRef }) private customCardHost?: ViewContainerRef;
  @ViewChild('l1CardHost') private l1CardHost?: ElementRef<HTMLElement>;
  @ViewChild('l1AgentFormHost') private l1AgentFormHost?: ElementRef<HTMLElement>;

  @Input() public Provider: IMetadataProvider | null = null;
  @Input() public ActiveView: 'inbox' | 'needsYou' | 'notifications' | 'unread' = 'notifications';
  @Input() public SelectedNotificationID: string | null = null;
  @Input() public HasConnectedAccounts = false;
  @Input() public CompactPinnedStrip = false;

  @Output() public readonly ViewChanged = new EventEmitter<'inbox' | 'needsYou' | 'notifications' | 'unread'>();
  @Output() public readonly NotificationSelected = new EventEmitter<string | null>();
  @Output() public readonly ThreadSelected = new EventEmitter<string>();
  @Output() public readonly NavigateIntent = new EventEmitter<NotificationNavigationIntent>();
  @Output() public readonly ConnectAccountRequested = new EventEmitter<void>();
  @Output() public readonly StartConnectTourRequested = new EventEmitter<void>();
  @Output() public readonly PreferencesRequested = new EventEmitter<void>();
  @Output() public readonly ViewCountsUpdated = new EventEmitter<InboxFeedViewCounts>();
  @Output() public readonly Toast = new EventEmitter<InboxNotificationPanelToastEvent>();
  @Output() public readonly CloseNotificationMode = new EventEmitter<void>();

  @HostBinding('class.is-full')
  public get IsFullLayout(): boolean {
    return !this.CompactPinnedStrip;
  }

  public NeedsYouItems: InboxFeedItem[] = [];
  public NeedsYouTotal = 0;
  public NeedsYouHasMore = false;
  public NeedsYouCollapsed = false;

  public FyiItems: InboxFeedItem[] = [];
  public TotalCount = 0;
  public HasMore = false;

  public ViewCounts: InboxFeedViewCounts = {
    Inbox: 0,
    InboxUnread: 0,
    NeedsReply: 0,
    NeedsYou: 0,
    Notifications: 0,
    NotificationsUnread: 0,
    Unread: 0,
    Starred: 0,
    Snoozed: 0,
    Archive: 0,
    Sent: 0,
    Attachments: 0,
  };

  public IsLoading = false;
  public IsLoadingMore = false;
  public IsBusy = false;
  public LoadError: string | null = null;
  public ConnectBannerDismissed = false;

  public SearchQuery = '';
  public PriorityFilter: 'all' | NotificationPriority = 'all';
  public ActionStateFilter: 'all' | 'open' | 'done' = 'all';

  public SelectedNotificationItem: InboxNotificationFeedItem | null = null;
  public ResolvedBanner: NotificationResolvedBanner | null = null;
  public ActiveAgentRequestForm: AgentRequestFormModel | null = null;
  public DeepLinkUnavailable = false;
  public UsingCustomAngularCard = false;

  private nextCursor: string | null = null;
  private needsYouNextCursor: string | null = null;
  private loadSeq = 0;
  private deepLinkSeq = 0;
  private lastLoadedView: 'inbox' | 'needsYou' | 'notifications' | 'unread' | null = null;
  private searchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private viewInitialized = false;
  private isDestroyed = false;

  private l1CardController: MJNotificationCardController | null = null;
  private l1AgentFormController: MJAgentRequestFormController | null = null;
  private customCardRef: ComponentRef<BaseNotificationCardComponent> | null = null;
  private customCardComponentType: Type<BaseNotificationCardComponent> | null = null;
  private customCardSubs: Array<{ unsubscribe: () => void }> = [];

  public get ShowGroupedBuckets(): boolean {
    return this.ActiveView === 'inbox' || this.ActiveView === 'notifications';
  }

  public ngOnInit(): void {
    this.ConnectBannerDismissed = this.readConnectBannerDismissedPref();
    void this.ReloadFromFirstPage();
    if (this.SelectedNotificationID) {
      void this.loadDeepLinkedNotification(this.SelectedNotificationID);
    }
  }

  public ngAfterViewInit(): void {
    this.viewInitialized = true;
    this.renderDetailCard();
  }

  public ngOnChanges(changes: SimpleChanges): void {
    const viewChanged = Boolean(
      changes['ActiveView'] &&
        !changes['ActiveView'].firstChange &&
        this.ActiveView !== this.lastLoadedView,
    );
    const providerChanged = Boolean(changes['Provider'] && !changes['Provider'].firstChange);
    const stripChanged = Boolean(changes['CompactPinnedStrip'] && !changes['CompactPinnedStrip'].firstChange);
    if (viewChanged || providerChanged || stripChanged) {
      void this.ReloadFromFirstPage();
    }

    if (changes['SelectedNotificationID'] && !changes['SelectedNotificationID'].firstChange) {
      const nextId = this.SelectedNotificationID;
      if (nextId) {
        if (!this.SelectedNotificationItem || !UUIDsEqual(this.SelectedNotificationItem.ID, nextId)) {
          void this.loadDeepLinkedNotification(nextId);
        }
      } else {
        this.DeepLinkUnavailable = false;
        this.ResolvedBanner = null;
        this.SelectedNotificationItem = null;
        this.ActiveAgentRequestForm = null;
        this.teardownCardControllers();
        this.cdr.markForCheck();
      }
    }
  }

  public ngOnDestroy(): void {
    this.isDestroyed = true;
    if (this.searchDebounceTimer !== null) {
      clearTimeout(this.searchDebounceTimer);
      this.searchDebounceTimer = null;
    }
    this.teardownCardControllers();
  }

  public FormatRelative(iso: string): string {
    return FormatRelativeNotificationTime(iso);
  }

  public IsSelectedItem(item: InboxFeedItem): boolean {
    return Boolean(this.SelectedNotificationItem && UUIDsEqual(this.SelectedNotificationItem.ID, item.ID));
  }

  public ToggleNeedsYouCollapsed(): void {
    this.NeedsYouCollapsed = !this.NeedsYouCollapsed;
    this.cdr.markForCheck();
  }

  public DismissConnectBanner(): void {
    this.ConnectBannerDismissed = true;
    try {
      UserInfoEngine.Instance.SetSettingDebounced(INBOX_HIDE_CONNECT_BANNER_SETTING_KEY, 'true');
    } catch {
      // Non-fatal in isolated tests where UserInfoEngine is not initialized.
    }
    this.cdr.markForCheck();
  }

  public OnSelectView(view: 'inbox' | 'needsYou' | 'notifications' | 'unread'): void {
    if (view === this.ActiveView && !this.CompactPinnedStrip) return;
    this.ActiveView = view;
    this.lastLoadedView = view;
    this.ViewChanged.emit(view);
    if (!this.CompactPinnedStrip) {
      void this.ReloadFromFirstPage();
    }
  }

  public OnSearchInput(event: Event): void {
    const target = event.target as HTMLInputElement | null;
    this.SearchQuery = target?.value ?? '';
    if (this.searchDebounceTimer !== null) {
      clearTimeout(this.searchDebounceTimer);
    }
    this.searchDebounceTimer = setTimeout(() => {
      this.searchDebounceTimer = null;
      if (!this.isDestroyed) {
        void this.ReloadFromFirstPage();
      }
    }, SEARCH_DEBOUNCE_MS);
  }

  public OnPriorityFilterChange(event: Event): void {
    const target = event.target as HTMLSelectElement | null;
    const raw = target?.value;
    this.PriorityFilter =
      raw === 'High' || raw === 'Normal' || raw === 'Low' ? raw : 'all';
    void this.ReloadFromFirstPage();
  }

  public OnActionStateFilterChange(event: Event): void {
    const target = event.target as HTMLSelectElement | null;
    const raw = target?.value;
    this.ActionStateFilter = raw === 'open' || raw === 'done' ? raw : 'all';
    void this.ReloadFromFirstPage();
  }

  public ClearDeepLink(): void {
    this.DeepLinkUnavailable = false;
    this.SelectedNotificationID = null;
    this.SelectedNotificationItem = null;
    this.ResolvedBanner = null;
    this.ActiveAgentRequestForm = null;
    this.teardownCardControllers();
    this.NotificationSelected.emit(null);
    this.cdr.markForCheck();
  }

  /**
   * Reloads page 1 from the server, clearing all pagination cursors first.
   * Required after every read/done/response mutation so offset-based cursors stay consistent.
   */
  public async ReloadFromFirstPage(): Promise<void> {
    if (!this.Provider) return;
    const seq = ++this.loadSeq;
    this.lastLoadedView = this.ActiveView;
    this.IsLoading = true;
    this.IsLoadingMore = false;
    this.LoadError = null;
    this.nextCursor = null;
    this.needsYouNextCursor = null;
    this.cdr.markForCheck();

    try {
      const adapter = new InboxNotificationAdapter(this.Provider);
      const res = await adapter.ListUnifiedFeed(this.buildFeedInput(false, false));
      if (this.isDestroyed || seq !== this.loadSeq) return;

      this.NeedsYouItems = res.NeedsYouItems;
      this.NeedsYouTotal = res.NeedsYouTotal;
      this.NeedsYouHasMore = res.NeedsYouHasMore;
      this.needsYouNextCursor = res.NeedsYouNextCursor;

      this.FyiItems = res.Items;
      this.TotalCount = res.TotalCount;
      this.HasMore = res.HasMore;
      this.nextCursor = res.NextCursor;

      this.ViewCounts = res.ViewCounts;
      this.ViewCountsUpdated.emit(res.ViewCounts);

      if (this.SelectedNotificationItem) {
        const refreshed = this.findNotificationById(this.SelectedNotificationItem.ID);
        if (refreshed) {
          this.SelectedNotificationItem = refreshed;
          this.scheduleDetailRender();
        }
      }
    } catch (err) {
      if (this.isDestroyed || seq !== this.loadSeq) return;
      this.LoadError = err instanceof Error ? err.message : 'Unable to load notifications.';
    } finally {
      if (!this.isDestroyed && seq === this.loadSeq) {
        this.IsLoading = false;
        this.cdr.markForCheck();
      }
    }
  }

  public async LoadMoreFyi(): Promise<void> {
    if (!this.Provider || this.IsLoadingMore || !this.HasMore || !this.nextCursor) return;
    const seq = this.loadSeq;
    this.IsLoadingMore = true;
    this.cdr.markForCheck();
    try {
      const adapter = new InboxNotificationAdapter(this.Provider);
      const res = await adapter.ListUnifiedFeed(this.buildFeedInput(true, false));
      // Guard against stale load-more resolving after a mutation/filter reset loadSeq (Wave 1 cursor invariant).
      if (this.isDestroyed || seq !== this.loadSeq) return;
      this.FyiItems = this.appendUnique(this.FyiItems, res.Items);
      this.HasMore = res.HasMore;
      this.nextCursor = res.NextCursor;
    } catch (err) {
      if (this.isDestroyed || seq !== this.loadSeq) return;
      this.Toast.emit({
        Message: err instanceof Error ? err.message : 'Failed to load more notifications.',
        Style: 'error',
      });
    } finally {
      if (!this.isDestroyed && seq === this.loadSeq) {
        this.IsLoadingMore = false;
        this.cdr.markForCheck();
      }
    }
  }

  public async LoadMoreNeedsYou(): Promise<void> {
    if (!this.Provider || this.IsLoadingMore || !this.NeedsYouHasMore || !this.needsYouNextCursor) return;
    const seq = this.loadSeq;
    this.IsLoadingMore = true;
    this.cdr.markForCheck();
    try {
      const adapter = new InboxNotificationAdapter(this.Provider);
      const res = await adapter.ListUnifiedFeed(this.buildFeedInput(false, true));
      // Guard against stale load-more resolving after a mutation/filter reset loadSeq (Wave 1 cursor invariant).
      if (this.isDestroyed || seq !== this.loadSeq) return;
      this.NeedsYouItems = this.appendUnique(this.NeedsYouItems, res.NeedsYouItems);
      this.NeedsYouHasMore = res.NeedsYouHasMore;
      this.needsYouNextCursor = res.NeedsYouNextCursor;
    } catch (err) {
      if (this.isDestroyed || seq !== this.loadSeq) return;
      this.Toast.emit({
        Message: err instanceof Error ? err.message : 'Failed to load more Needs you items.',
        Style: 'error',
      });
    } finally {
      if (!this.isDestroyed && seq === this.loadSeq) {
        this.IsLoadingMore = false;
        this.cdr.markForCheck();
      }
    }
  }

  public async SelectFeedItem(item: InboxFeedItem): Promise<void> {
    if (item.Kind === 'thread') {
      this.ThreadSelected.emit(item.ID);
      return;
    }
    this.DeepLinkUnavailable = false;
    this.SelectedNotificationItem = item;
    this.SelectedNotificationID = item.ID;
    this.ResolvedBanner = null;
    this.ActiveAgentRequestForm = null;
    this.NotificationSelected.emit(item.ID);
    this.cdr.markForCheck();

    if (this.CompactPinnedStrip) {
      return;
    }

    await this.hydrateSelectedNotificationContext(item);
    if (item.Notification.Unread) {
      await this.markSelectedReadWithoutLosingScroll(item);
    }
  }

  public async MarkAllRead(): Promise<void> {
    if (!this.Provider || this.IsBusy) return;
    this.IsBusy = true;
    this.cdr.markForCheck();
    try {
      const adapter = new InboxNotificationAdapter(this.Provider);
      const outcome = await adapter.MarkAllNotificationsRead();
      await MJNotificationService.RefreshUserNotifications(true);
      await this.ReloadFromFirstPage();
      if (outcome.Failed) {
        this.Toast.emit({
          Message:
            outcome.UpdatedCount > 0
              ? `Marked ${outcome.UpdatedCount} notifications as read, but some updates failed.`
              : 'Failed to mark notifications as read.',
          Style: 'error',
        });
      } else if (outcome.HasRemaining) {
        this.Toast.emit({
          Message: `Marked ${outcome.UpdatedCount} notifications as read. Click again to mark remaining items.`,
          Style: 'info',
        });
      } else {
        this.Toast.emit({ Message: 'All notifications marked as read.', Style: 'success' });
      }
    } catch (err) {
      this.Toast.emit({
        Message: err instanceof Error ? err.message : 'Failed to mark notifications as read.',
        Style: 'error',
      });
    } finally {
      if (!this.isDestroyed) {
        this.IsBusy = false;
        this.cdr.markForCheck();
      }
    }
  }

  private async loadDeepLinkedNotification(notificationId: string): Promise<void> {
    if (!this.Provider) return;
    const seq = ++this.deepLinkSeq;
    try {
      const adapter = new InboxNotificationAdapter(this.Provider);
      const res = await adapter.GetOwnedNotification(notificationId);
      if (this.isDestroyed || seq !== this.deepLinkSeq) return;

      if (!res.Found || !res.Item) {
        this.DeepLinkUnavailable = true;
        this.SelectedNotificationItem = null;
        this.ResolvedBanner = null;
        this.ActiveAgentRequestForm = null;
        this.teardownCardControllers();
        this.cdr.markForCheck();
        return;
      }

      this.DeepLinkUnavailable = false;
      this.SelectedNotificationItem = res.Item;
      this.ResolvedBanner = res.ResolvedBanner;
      this.cdr.markForCheck();
      await this.hydrateSelectedNotificationContext(res.Item, true);
      if (res.Item.Notification.Unread) {
        await this.markSelectedReadWithoutLosingScroll(res.Item);
      }
    } catch {
      if (this.isDestroyed || seq !== this.deepLinkSeq) return;
      this.DeepLinkUnavailable = true;
      this.cdr.markForCheck();
    }
  }

  private async hydrateSelectedNotificationContext(
    item: InboxNotificationFeedItem,
    preserveExistingBanner = false,
  ): Promise<void> {
    if (!this.Provider) {
      this.scheduleDetailRender();
      return;
    }
    try {
      const adapter = new InboxNotificationAdapter(this.Provider);
      const formModel = await adapter.LoadAgentRequestForNotification(item.Notification);
      if (this.isDestroyed || !this.SelectedNotificationItem || !UUIDsEqual(this.SelectedNotificationItem.ID, item.ID)) {
        return;
      }
      this.ActiveAgentRequestForm = formModel;

      // Populate ResolvedBanner for list-selected items that are already handled/expired (not only deep links).
      if (!preserveExistingBanner && !this.ResolvedBanner) {
        if (formModel && !formModel.IsOpen) {
          this.ResolvedBanner = {
            Status: formModel.Status.toLowerCase() as NotificationResolvedBanner['Status'],
            Label: formModel.Status,
            ResolvedByName: formModel.ResponseByName,
            ResolvedAt: formModel.RespondedAt,
            FallbackRoute: null,
            FallbackLabel: null,
          };
        } else if (item.Notification.ActionCompletedAt) {
          this.ResolvedBanner = {
            Status: 'completed',
            Label: 'Completed',
            ResolvedByName: null,
            ResolvedAt: item.Notification.ActionCompletedAt,
            FallbackRoute: null,
            FallbackLabel: null,
          };
        }
      }
    } catch {
      this.ActiveAgentRequestForm = null;
    }
    this.cdr.markForCheck();
    this.scheduleDetailRender();
  }

  private scheduleDetailRender(): void {
    if (!this.viewInitialized || this.isDestroyed) return;
    this.renderDetailCard();
  }

  private renderDetailCard(): void {
    if (!this.SelectedNotificationItem || this.DeepLinkUnavailable || this.CompactPinnedStrip) {
      this.teardownCardControllers();
      return;
    }

    const record = this.SelectedNotificationItem.Notification;
    const driverKey = (record.CardDriverClass ?? '').trim();

    // 1. Check for @RegisterClass(BaseNotificationCardComponent, '<CardDriverClass>') Angular override
    const reg = driverKey
      ? MJGlobal.Instance.ClassFactory.GetRegistration(BaseNotificationCardComponent, driverKey)
      : null;
    if (reg && reg.SubClass && reg.SubClass !== BaseNotificationCardComponent && this.customCardHost) {
      this.teardownL1Controllers();
      this.UsingCustomAngularCard = true;
      this.mountCustomAngularCard(reg.SubClass as Type<BaseNotificationCardComponent>, record);
      this.cdr.markForCheck();
      return;
    }

    // 2. Fallback to L0/L1 DefaultNotificationCardRegistry + MJNotificationCardController + MJAgentRequestFormController
    this.teardownCustomAngularCard();
    this.UsingCustomAngularCard = false;

    const fullModel = DefaultNotificationCardRegistry.BuildCardModel(record, {
      ResolvedBanner: this.ResolvedBanner,
      AgentRequestForm: this.ActiveAgentRequestForm,
    });
    // Mount the Agent Request form via MJAgentRequestFormController directly in its own slot
    // so both L1 controllers are cleanly orchestrated without double-rendering.
    const cardOnlyModel = { ...fullModel, AgentRequestForm: null };

    const cardHostEl = this.l1CardHost?.nativeElement;
    if (cardHostEl) {
      if (!this.l1CardController) {
        this.l1CardController = new MJNotificationCardController(cardHostEl, cardOnlyModel, {
          OnAction: (action) => void this.handleCardAction(action),
        });
      } else {
        this.l1CardController.Update(cardOnlyModel, { IsSaving: this.IsBusy });
      }
    }

    const formHostEl = this.l1AgentFormHost?.nativeElement;
    if (formHostEl && this.ActiveAgentRequestForm) {
      if (!this.l1AgentFormController) {
        this.l1AgentFormController = new MJAgentRequestFormController(
          formHostEl,
          this.ActiveAgentRequestForm,
          {
            OnSubmit: (submission) => void this.handleAgentRequestSubmit(submission),
            OnOpenConversation: (conversationId) =>
              this.NavigateIntent.emit({ Kind: 'conversation', ConversationID: conversationId }),
          },
        );
      } else {
        this.l1AgentFormController.Update(this.ActiveAgentRequestForm, { IsSaving: this.IsBusy });
      }
    } else if (this.l1AgentFormController) {
      this.l1AgentFormController.Destroy();
      this.l1AgentFormController = null;
    }

    this.cdr.markForCheck();
  }

  private mountCustomAngularCard(
    componentType: Type<BaseNotificationCardComponent>,
    record: InboxNotificationFeedItem['Notification'],
  ): void {
    if (!this.customCardHost) return;
    // Reuse existing custom card instance when the same driver type is mounted so internal state is preserved.
    if (this.customCardRef && this.customCardComponentType === componentType) {
      this.customCardRef.instance.Notification = record;
      this.customCardRef.instance.ResolvedBanner = this.ResolvedBanner;
      this.customCardRef.instance.Busy = this.IsBusy;
      this.customCardRef.changeDetectorRef.detectChanges();
      return;
    }
    this.teardownCustomAngularCard();
    const ref = this.customCardHost.createComponent(componentType);
    ref.instance.Notification = record;
    ref.instance.ResolvedBanner = this.ResolvedBanner;
    ref.instance.Busy = this.IsBusy;
    this.customCardRef = ref;
    this.customCardComponentType = componentType;

    this.customCardSubs = [
      ref.instance.Navigate.subscribe((intent) => this.NavigateIntent.emit(intent)),
      ref.instance.MarkReadChange.subscribe((e) => void this.toggleReadState(e.NotificationID, e.Unread)),
      ref.instance.MarkDone.subscribe((e) => void this.markActionDone(e.NotificationID)),
      ref.instance.ActionCompleted.subscribe(() => void this.ReloadFromFirstPage()),
    ];
    ref.changeDetectorRef.detectChanges();
  }

  private async handleCardAction(action: NotificationCardAction): Promise<void> {
    const current = this.SelectedNotificationItem;
    if (!current) return;

    if (action.Key === 'mark-done') {
      await this.markActionDone(current.ID);
      return;
    }
    if (action.Key === 'mark-read') {
      await this.toggleReadState(current.ID, false);
      return;
    }
    if (action.Key === 'mark-unread') {
      await this.toggleReadState(current.ID, true);
      return;
    }
    if (action.NavigateIntent) {
      this.NavigateIntent.emit(action.NavigateIntent);
    }
  }

  private async handleAgentRequestSubmit(submission: AgentRequestFormSubmission): Promise<void> {
    const current = this.SelectedNotificationItem;
    const form = this.ActiveAgentRequestForm;
    if (!this.Provider || !current || !form || this.IsBusy) return;

    this.IsBusy = true;
    this.l1AgentFormController?.SetSaving(true);
    this.cdr.markForCheck();

    try {
      const adapter = new InboxNotificationAdapter(this.Provider);
      const result = await adapter.SubmitAgentRequestResponse(
        form.RequestID,
        submission.Status,
        submission.Response,
        submission.ResponseData,
      );
      if (!result.Success) {
        this.Toast.emit({
          Message: result.ErrorMessage ?? 'Failed to submit your response.',
          Style: 'error',
        });
        return;
      }

      await adapter.MarkNotificationDone(current.ID);
      await MJNotificationService.RefreshUserNotifications(true);
      this.ResolvedBanner = null;
      await this.hydrateSelectedNotificationContext(current);
      await this.ReloadFromFirstPage();
      this.Toast.emit({
        Message: `Request marked ${submission.Status}.`,
        Style: 'success',
      });
    } catch (err) {
      this.Toast.emit({
        Message: err instanceof Error ? err.message : 'Failed to submit your response.',
        Style: 'error',
      });
    } finally {
      if (!this.isDestroyed) {
        this.IsBusy = false;
        this.l1AgentFormController?.SetSaving(false);
        this.cdr.markForCheck();
      }
    }
  }

  private async markSelectedReadWithoutLosingScroll(item: InboxNotificationFeedItem): Promise<void> {
    if (!this.Provider) return;
    // Optimistically update read state in place so selecting an item on page N never resets scroll/pagination.
    const setLocalUnread = (unread: boolean): void => {
      const apply = (list: InboxFeedItem[]): InboxFeedItem[] =>
        list.map((entry) =>
          entry.Kind === 'notification' && UUIDsEqual(entry.ID, item.ID)
            ? { ...entry, IsUnread: unread, Notification: { ...entry.Notification, Unread: unread } }
            : entry,
        );
      this.NeedsYouItems = apply(this.NeedsYouItems);
      this.FyiItems = apply(this.FyiItems);
      if (this.SelectedNotificationItem && UUIDsEqual(this.SelectedNotificationItem.ID, item.ID)) {
        this.SelectedNotificationItem = {
          ...this.SelectedNotificationItem,
          IsUnread: unread,
          Notification: { ...this.SelectedNotificationItem.Notification, Unread: unread },
        };
      }
    };

    const prevCounts = { ...this.ViewCounts };
    setLocalUnread(false);
    this.ViewCounts = {
      ...this.ViewCounts,
      NotificationsUnread: Math.max(0, this.ViewCounts.NotificationsUnread - 1),
      Unread: Math.max(0, this.ViewCounts.Unread - 1),
    };
    this.ViewCountsUpdated.emit(this.ViewCounts);
    this.scheduleDetailRender();
    this.cdr.markForCheck();

    try {
      const adapter = new InboxNotificationAdapter(this.Provider);
      const saved = await adapter.MarkNotificationRead(item.ID, false);
      if (saved) {
        await MJNotificationService.RefreshUserNotifications(true);
        if (this.ActiveView === 'unread') {
          await this.ReloadFromFirstPage();
        }
      } else {
        // Roll back optimistic state when server save returns false.
        setLocalUnread(true);
        this.ViewCounts = prevCounts;
        this.ViewCountsUpdated.emit(this.ViewCounts);
        this.scheduleDetailRender();
        this.cdr.markForCheck();
      }
    } catch (err) {
      setLocalUnread(true);
      this.ViewCounts = prevCounts;
      this.ViewCountsUpdated.emit(this.ViewCounts);
      this.scheduleDetailRender();
      this.cdr.markForCheck();
      this.Toast.emit({
        Message: err instanceof Error ? err.message : 'Unable to update read state.',
        Style: 'error',
      });
    }
  }

  private async toggleReadState(notificationId: string, unread: boolean): Promise<void> {
    if (!this.Provider) return;
    try {
      const adapter = new InboxNotificationAdapter(this.Provider);
      const saved = await adapter.MarkNotificationRead(notificationId, unread);
      if (saved) {
        await MJNotificationService.RefreshUserNotifications(true);
        await this.ReloadFromFirstPage();
      }
    } catch (err) {
      this.Toast.emit({
        Message: err instanceof Error ? err.message : 'Unable to update read state.',
        Style: 'error',
      });
    }
  }

  private async markActionDone(notificationId: string): Promise<void> {
    if (!this.Provider || this.IsBusy) return;
    this.IsBusy = true;
    this.cdr.markForCheck();
    try {
      const adapter = new InboxNotificationAdapter(this.Provider);
      const saved = await adapter.MarkNotificationDone(notificationId);
      if (saved) {
        await MJNotificationService.RefreshUserNotifications(true);
        await this.ReloadFromFirstPage();
        this.Toast.emit({ Message: 'Marked as done.', Style: 'success' });
      }
    } catch (err) {
      this.Toast.emit({
        Message: err instanceof Error ? err.message : 'Unable to mark item done.',
        Style: 'error',
      });
    } finally {
      if (!this.isDestroyed) {
        this.IsBusy = false;
        this.cdr.markForCheck();
      }
    }
  }

  private buildFeedInput(appendFyi: boolean, appendNeedsYou: boolean): InboxListFeedInput {
    if (this.CompactPinnedStrip) {
      return {
        View: 'all',
        Scope: 'notifications',
        GroupByNeedsAction: true,
        NeedsYouLimit: DEFAULT_NEEDS_YOU_PAGE_SIZE,
        Limit: 1,
      };
    }

    const viewParam = this.ActiveView === 'inbox' ? 'all' : this.ActiveView;
    // In `needsYou` and `unread` views, always request the merged `all` scope (threads + notifications)
    // so Decision A2 surfaces both NeedsReply threads and NeedsAction notifications together.
    const scope: 'all' | 'notifications' =
      this.ActiveView === 'notifications' ? 'notifications' : 'all';

    return {
      View: viewParam,
      Scope: scope,
      GroupByNeedsAction: this.ShowGroupedBuckets,
      Priorities: this.PriorityFilter === 'all' ? undefined : [this.PriorityFilter],
      ActionState: this.ActionStateFilter,
      UnreadOnly: this.ActiveView === 'unread' ? true : undefined,
      Query: this.SearchQuery.trim() || undefined,
      Limit: appendNeedsYou ? 1 : DEFAULT_FEED_PAGE_SIZE,
      NeedsYouLimit: appendFyi ? 1 : DEFAULT_NEEDS_YOU_PAGE_SIZE,
      Cursor: appendFyi ? (this.nextCursor ?? undefined) : undefined,
      NeedsYouCursor: appendNeedsYou ? (this.needsYouNextCursor ?? undefined) : undefined,
    };
  }

  private findNotificationById(id: string): InboxNotificationFeedItem | null {
    for (const item of [...this.NeedsYouItems, ...this.FyiItems]) {
      if (item.Kind === 'notification' && UUIDsEqual(item.ID, id)) {
        return item;
      }
    }
    return null;
  }

  private appendUnique(existing: InboxFeedItem[], incoming: InboxFeedItem[]): InboxFeedItem[] {
    const out = [...existing];
    const seen = new Set<string>(existing.map((e) => `${e.Kind}:${NormalizeUUID(e.ID)}`));
    for (const item of incoming) {
      const key = `${item.Kind}:${NormalizeUUID(item.ID)}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push(item);
      }
    }
    return out;
  }

  private readConnectBannerDismissedPref(): boolean {
    try {
      return UserInfoEngine.Instance.GetSetting(INBOX_HIDE_CONNECT_BANNER_SETTING_KEY) === 'true';
    } catch {
      return false;
    }
  }

  private teardownCardControllers(): void {
    this.teardownL1Controllers();
    this.teardownCustomAngularCard();
  }

  private teardownL1Controllers(): void {
    this.l1CardController?.Destroy();
    this.l1CardController = null;
    this.l1AgentFormController?.Destroy();
    this.l1AgentFormController = null;
  }

  private teardownCustomAngularCard(): void {
    for (const sub of this.customCardSubs) {
      sub.unsubscribe();
    }
    this.customCardSubs = [];
    this.customCardRef?.destroy();
    this.customCardRef = null;
    this.customCardComponentType = null;
    this.customCardHost?.clear();
  }
}
