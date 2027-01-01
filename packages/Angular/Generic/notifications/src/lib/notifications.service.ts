import { Injectable, Optional } from '@angular/core';
import { IMetadataProvider, LogError, Metadata, StartupManager } from '@memberjunction/core';
import { UserInfoEngine, MJUserNotificationEntity } from '@memberjunction/core-entities';
import { DisplaySimpleNotificationRequestData, MJEventType, MJGlobal, GetGlobalObjectStore, NormalizeUUID } from '@memberjunction/global';
import { GraphQLDataProvider } from '@memberjunction/graphql-dataprovider';
import {
  IsJsonObject,
  IsOSNotificationDeepLink,
  JsonObject,
  OSNotificationDeepLink,
  OSNotificationPayload,
} from '@memberjunction/interactive-component-types';
import { BehaviorSubject, merge, Observable, Subject, Subscription } from 'rxjs';
import { map, shareReplay } from 'rxjs/operators';
import { FormatConversationNotificationTag } from './os-notification-adapters';
import { OSNotificationService } from './os-notification.service';

/**
 * This injectable service is also available as a singleton MJNotificationService.Instance globally within an Angular application/library process space. It is responsible for displaying notifications to the user and also is able to manage the User Notifications entity
 * in the database.
 */
/**
 * Multi-provider note: callers under a non-default provider should set
 * `service.Provider = component.ProviderToUse` before invoking any methods.
 */
/** What a rich toast knows about the thing it announces — handed to {@link MJNotificationService.CompletionImageUrlResolver}. */
export interface MJNotificationContext {
  conversationId?: string | null;
  messageId?: string | null;
  agentId?: string | null;
  agentName?: string | null;
}

/** A toast with an image (or icon), a bold title and a line of detail — see {@link MJNotificationService.CreateRichNotification}. */
export interface MJRichNotificationOptions {
  /** Bold first line, e.g. "Sage finished". */
  title: string;
  /** Second line, e.g. "in General Discussion". */
  message?: string | null;
  /** Image at the left — an agent's avatar. Wins over `iconClass`. */
  imageUrl?: string | null;
  /** Font Awesome class used when there is no image, e.g. "fa-solid fa-robot". */
  iconClass?: string | null;
  /** Auto-hide in ms; omit for a sticky toast with a close button. */
  hideAfter?: number;
  /**
   * Toasts sharing a key within `dedupeWindowMs` collapse into ONE. A toast already on screen
   * wins — a later call with the same key only keeps it up longer, so the wording never
   * changes under the reader's eyes. A toast still waiting on `deferMs` is replaced by the
   * later call and shown at once. An agent run's completion is announced twice — by the
   * server's Agent Completion notification and by the client that ran it — and the reader
   * should hear it once, in one wording.
   */
  dedupeKey?: string;
  /**
   * Default 3 000 — wide enough to fold the two announcements of one completion (the deferred
   * server notification and the client's, tens of ms apart), narrow enough that a different
   * agent finishing seconds later in the same conversation is announced on its own.
   */
  dedupeWindowMs?: number;
  /**
   * Hold the toast this long before showing it, giving a better-worded announcement with the
   * same `dedupeKey` the chance to take its place. The server's completion notification uses
   * this: the client that ran the agent announces the same completion a few ms later with the
   * agent's name and the conversation's, and that is the one to show.
   */
  deferMs?: number;
  /** Runs when the toast body is clicked, e.g. open the conversation. */
  onClick?: () => void;
  /** Handed to {@link MJNotificationService.CompletionImageUrlResolver}, whose answer wins over `imageUrl`. */
  context?: MJNotificationContext;
}

@Injectable({
  providedIn: 'root'
})
export class MJNotificationService {
  private static readonly _globalStoreKey = '___SINGLETON__MJNotificationService';
  private static _loaded: boolean = false;
  private _pushStatusSub: Subscription | null = null;

  private _provider: IMetadataProvider | null = null;
  public get Provider(): IMetadataProvider {
    return this._provider ?? Metadata.Provider;
  }
  public set Provider(value: IMetadataProvider | null) {
    this._provider = value;
  }

  private static isLoading$ = new BehaviorSubject<boolean>(false);
  private tabChange = new Subject();
  TabChange$ = this.tabChange.asObservable();

  /** @deprecated Use {@link TabChange$}. */
  get tabChange$() {
    return this.TabChange$;
  }
  /** @deprecated Use {@link TabChange$}. */
  set tabChange$(value) {
    this.TabChange$ = value;
  }

  private static readonly _manualNotify$ = new Subject<void>();

  /**
   * Observable stream of the current user's notifications, derived from
   * UserInfoEngine.UserNotifications$ plus immediate local notifications via
   * {@link UpdateNotificationObservables}. Emits immediately on subscribe (shareReplay
   * buffers the latest value) and re-emits whenever the engine's notifications
   * cache is mutated — by save, delete, remote-invalidate, refresh, or explicit
   * optimistic UI updates. Each emission re-runs the engine's per-user filter+sort.
   */
  public static readonly Notifications$: Observable<MJUserNotificationEntity[]> =
    merge(UserInfoEngine.Instance.UserNotifications$, MJNotificationService._manualNotify$).pipe(
      // ...IfPermitted, not UserNotifications: a permission-constrained session (an external
      // magic-link user) cannot read notifications, and the throwing getter errored this
      // stream at shell boot — an uncaught PermissionConstrainedError that also terminated
      // the shared replay for every later subscriber. Such users simply have no badge.
      map(() => UserInfoEngine.Instance.UserNotificationsIfPermitted),
      shareReplay({ bufferSize: 1, refCount: false })
    );

  /**
   * Observable stream of the current user's unread notification count, derived
   * from Notifications$. Same emission lifecycle as Notifications$.
   */
  public static readonly UnreadCount$: Observable<number> =
    MJNotificationService.Notifications$.pipe(
      map((arr) => arr.filter((n) => n.Unread).length),
      shareReplay({ bufferSize: 1, refCount: false })
    );

  /**
   * Optional callback that consuming apps can set to suppress toast notifications
   * for specific events (e.g., when the user is actively viewing the conversation
   * that triggered the notification). Return true to suppress the toast.
   * The notification DB record is still created and the badge count still updates.
   */
  public ShouldSuppressToast?: (statusObj: Record<string, unknown>) => boolean;

  /**
   * Optional callback invoked when the user clicks a toast created from a real-time
   * server notification push (`type: 'notification', action: 'create'`).
   * Consuming apps (such as MJ Explorer) wire this to navigate to the notification's
   * target (conversation, routine run, agent request, record, etc.) and mark it read.
   */
  public OnPushNotificationClick?: (statusObj: Record<string, unknown>) => void;

  /**
   * Host hook: the image for agent-completion toasts. A white-label host brands the
   * assistant itself — the avatar on its chat bubbles — and that is the face the toast
   * should wear, whichever path announced the completion. Return null/undefined to fall back
   * to the agent's own LogoURL / IconClass.
   */
  public CompletionImageUrlResolver: ((context: MJNotificationContext) => string | null | undefined) | null = null;

  /**
   * Rich toasts on screen by dedupe key, so a repeat announcement extends rather than stacks.
   * An entry lives exactly as long as its toast: it is dropped the moment dismissal starts, so
   * a same-key call during the slide-out renders a fresh toast instead of extending a dying one.
   */
  private readonly liveRichToasts = new Map<string, { element: HTMLElement; shownAt: number; extend: (hideAfter: number | undefined) => void }>();
  /** Rich toasts held back by `deferMs`, by dedupe key — a same-key call takes their place. */
  private readonly pendingRichToasts = new Map<string, ReturnType<typeof setTimeout>>();
  /** A delayed completion can arrive after its toast has closed. Retain IDs only, never DOM or message text. */
  private recentAgentReplies?: Map<string, number>;
  /** Recently processed server push notification IDs (timestamped) to prevent duplicate toasts. */
  private recentPushNotificationIds?: Map<string, number>;
  /** Notification IDs created locally by this tab via CreateNotification(..., displayToUser=true). */
  private clientCreatedNotificationIds?: Map<string, number>;
  /**
   * 10s deduplication window: covers cross-replica fan-out jitter and local GraphQL
   * mutation-vs-WebSocket echo ordering when this tab creates a notification itself.
   */
  private static readonly PUSH_DEDUPE_TTL_MS = 10_000;

  /**
   * Optional OS-level notification service wired automatically by Angular DI (or set manually).
   * When present, incoming server notification pushes are also forwarded to OS-level notifications
   * whenever the browser tab/window is hidden or unfocused.
   */
  public OSNotifications: OSNotificationService | null = null;

  constructor(@Optional() osNotifications?: OSNotificationService) {
    const g = GetGlobalObjectStore()!;
    if (g[MJNotificationService._globalStoreKey]) {
      const existing = g[MJNotificationService._globalStoreKey] as MJNotificationService;
      if (osNotifications && !existing.OSNotifications) {
        existing.OSNotifications = osNotifications;
      }
      return existing;
    }
    g[MJNotificationService._globalStoreKey] = this;
    this.OSNotifications = osNotifications ?? null;

    MJGlobal.Instance.GetEventListener(true).subscribe( (event) => {
      switch (event.event) {
        case MJEventType.DisplaySimpleNotificationRequest: 
          // received the message to display a notification to the user, so do that...
          const messageData: DisplaySimpleNotificationRequestData = <DisplaySimpleNotificationRequestData>event.args;
          this.CreateSimpleNotification(messageData.message,messageData.style, messageData.DisplayDuration);
          break;
        case MJEventType.ComponentEvent:
          if (event.eventCode === "UserNotificationsUpdated") {
            // refresh the user notifications
            MJNotificationService.RefreshUserNotifications();
          }
          break;
        case MJEventType.LoggedIn:
          if (MJNotificationService._loaded === false) {
            MJNotificationService._loaded = true;
            // Wait for StartupManager to complete before refreshing notifications.
            // UserInfoEngine (which backs RefreshUserNotifications) is @RegisterForStartup
            // and its _metadataConfigs are only populated during Config() which runs
            // as part of StartupManager.Startup(). Calling RefreshItem() before that
            // completes would silently find no config and return nothing.
            StartupManager.Instance.Startup().then(() => {
              MJNotificationService.RefreshUserNotifications();
            });
          }

          // Notifications$ / UnreadCount$ are derived from UserInfoEngine.UserNotifications$
          // at static-init time, so they auto-update whenever the engine's cache mutates.
          // No per-login subscription wiring is needed.

          // got the login, now subscribe to push status updates here so we can then raise them as events in MJ Global locally.
          // Unsubscribe any prior subscription first so replayed or repeated LoggedIn events do not stack duplicate listeners.
          this._pushStatusSub?.unsubscribe();
          this._pushStatusSub = this.PushStatusUpdates().subscribe((message: string) => {
            this.HandlePushStatusMessage(message);
          });
          break;
      }      
    });
  }

  /**
   * Processes a single JSON message received on the `PushStatusUpdates` subscription:
   * re-emits it locally on `MJGlobal` and, for `type: 'notification' | 'usernotifications'`
   * create events, refreshes the notification cache (bell badge + popover) and renders a
   * deduplicated rich toast (clickable when {@link OnPushNotificationClick} is wired).
   */
  public HandlePushStatusMessage(message: string): void {
    if (!message) {
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(message);
    } catch {
      return;
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return;
    }
    const statusObj = parsed as Record<string, unknown>;

    // Pass along as an event so anyone else listening for push status updates can react
    MJGlobal.Instance.RaiseEvent({
      event: MJEventType.ComponentEvent,
      eventCode: 'PushStatusUpdates',
      args: statusObj,
      component: this
    });

    const type = this.readStringField(statusObj, 'type')?.toLowerCase();
    if (type === 'notification' || type === 'usernotifications') {
      // Server sends type:'notification', legacy used 'usernotifications' — support both
      const details = this.readObjectField(statusObj, 'details');
      const action = this.readStringField(statusObj, 'action')?.toLowerCase()
        ?? this.readStringField(details, 'action')?.toLowerCase();
      const notificationId = this.readStringField(statusObj, 'notificationId');

      // Cross-device dismissal: when marked read or completed elsewhere, dismiss matching OS banner & refresh count.
      if (action === 'read' || action === 'complete') {
        const dismissTag = this.readStringField(statusObj, 'tag')
          ?? (notificationId ? `mj-notif:${NormalizeUUID(notificationId)}` : null);
        if (dismissTag && this.OSNotifications) {
          void this.OSNotifications.Dismiss(dismissTag);
        }
        if (notificationId && this.OSNotifications) {
          void this.OSNotifications.Dismiss(notificationId);
        }
        MJNotificationService.RefreshUserNotifications(true);
        return;
      }

      if (action === 'create') {
        // Always refresh the notification list (badge count, unread state, popover), bypassing
        // LocalCacheManager so we never read stale cached rows if PushStatusUpdates wins the race
        // against CACHE_INVALIDATION.
        if (statusObj['desktopOSOnly'] !== true) {
          MJNotificationService.RefreshUserNotifications(true);
        }

        if (notificationId && this.consumeClientCreatedNotificationId(notificationId)) {
          // This tab just created & toasted this notification locally; avoid duplicate toast.
          return;
        }
        if (notificationId && this.hasSeenRecentPushNotification(notificationId)) {
          return;
        }

        // Check if the consuming app wants to suppress this toast
        // (e.g., user is actively viewing the conversation that triggered it)
        const suppress = this.ShouldSuppressToast?.(statusObj) ?? false;
        if (!suppress && statusObj['desktopOSOnly'] !== true) {
          this.displayPushNotificationToast(statusObj, notificationId);
        }

        // Dispatch an OS-level notification when the tab/window is hidden or unfocused.
        // OSNotificationService enforces unfocused-only gating so focused tabs never get
        // duplicate in-app toast + OS banner spam.
        this.dispatchOSNotificationForPush(statusObj, notificationId, suppress);
      }
      return;
    }

    // Otherwise post as a simple notification, except channels owned by dedicated UI consumers.
    // 'realtimedelegationprogress' carries a per-step message that the voice session consumes + narrates
    // itself — it must NOT raise a toast (otherwise a live voice call spams a toast per progress step).
    const simpleMessage = statusObj['message'];
    if (
      type !== 'askskip'
      && type !== 'entityobjectstatusmessage'
      && type !== 'realtimedelegationprogress'
      && typeof simpleMessage === 'string'
    ) {
      this.CreateSimpleNotification(simpleMessage, 'success', 2500);
    }
  }

  private displayPushNotificationToast(
    statusObj: Record<string, unknown>,
    notificationId: string | null
  ): void {
    const resourceConfig = this.readObjectField(statusObj, 'resourceConfiguration');
    const resourceType = this.readStringField(resourceConfig, 'type')?.toLowerCase() ?? '';
    const conversationId = this.readStringField(statusObj, 'conversationId')
      ?? this.readStringField(resourceConfig, 'conversationId');
    const title = this.readStringField(statusObj, 'title');
    const detail = this.readStringField(statusObj, 'message');
    const onClick = this.OnPushNotificationClick
      ? () => this.OnPushNotificationClick?.(statusObj)
      : undefined;

    if (conversationId && resourceType !== 'userroutine') {
      // Message input announces this same reply. Defer the push so the client can supply
      // the current conversation title. Older pushes may have only the conversation ID.
      const AGENT_COMPLETION_DEFER_MS = 1500; // Gives the client time to supersede the generic server push
      const AGENT_COMPLETION_DEDUPE_WINDOW_MS = 8000; // Matches the chat client's fallback for legacy events
      const messageId = this.readStringField(statusObj, 'messageId')
        ?? this.readStringField(resourceConfig, 'messageId');
      this.CreateRichNotification({
        title: title || 'Finished',
        message: detail,
        hideAfter: 5000,
        dedupeKey: `agent-completion:${NormalizeUUID(conversationId)}`,
        dedupeWindowMs: AGENT_COMPLETION_DEDUPE_WINDOW_MS,
        deferMs: AGENT_COMPLETION_DEFER_MS,
        context: { conversationId, ...(messageId ? { messageId } : {}) },
        onClick
      });
      return;
    }

    const dedupeKey = notificationId
      ? `notification:${NormalizeUUID(notificationId)}`
      : (conversationId ? `routine:${NormalizeUUID(conversationId)}` : undefined);

    this.CreateRichNotification({
      title: title || 'New Notification Available',
      message: detail,
      iconClass: this.resolvePushNotificationIconClass(resourceType),
      hideAfter: resourceType === 'userroutine' ? 6000 : 5000,
      dedupeKey,
      context: conversationId ? { conversationId } : undefined,
      onClick
    });
  }

  private dispatchOSNotificationForPush(
    statusObj: Record<string, unknown>,
    notificationId: string | null,
    suppressToast: boolean
  ): void {
    const osService = this.OSNotifications;
    if (!osService) {
      return;
    }
    // Decision A1 + Opus PR1 P3: gate OS banners on server-authoritative desktopOSEnabled when present.
    if (statusObj['desktopOSEnabled'] === false) {
      return;
    }
    // Decision A5: suppress Browser OS banners whenever DesktopApp is connected on the same account.
    if (statusObj['desktopActive'] === true && osService.HostKind === 'browser') {
      return;
    }
    if (suppressToast && !osService.IsWindowUnfocused()) {
      return;
    }
    const payload = this.buildOSNotificationPayloadFromPush(statusObj, notificationId);
    void osService.Dispatch(payload);
  }

  private buildOSNotificationPayloadFromPush(
    statusObj: Record<string, unknown>,
    notificationId: string | null
  ): OSNotificationPayload {
    const resourceConfig = this.readObjectField(statusObj, 'resourceConfiguration');
    // Decision A4: use server privacy-projected osTitle / osMessage when provided.
    const title = this.readStringField(statusObj, 'osTitle')
      ?? this.readStringField(statusObj, 'title')
      ?? 'New Notification';
    const body = (typeof statusObj['osMessage'] === 'string' ? statusObj['osMessage'] : null)
      ?? this.readStringField(statusObj, 'message')
      ?? '';
    const conversationId = this.readStringField(statusObj, 'conversationId')
      ?? this.readStringField(resourceConfig, 'conversationId');
    const messageId = this.readStringField(statusObj, 'messageId')
      ?? this.readStringField(resourceConfig, 'messageId');
    const routineId = this.readStringField(statusObj, 'routineId')
      ?? this.readStringField(resourceConfig, 'routineId');
    const viewId = this.readStringField(statusObj, 'viewId')
      ?? this.readStringField(resourceConfig, 'viewId');
    const resourceTypeId = this.readStringField(statusObj, 'resourceTypeId');
    const resourceRecordId = this.readStringField(statusObj, 'resourceRecordId');
    const inboxUrl = this.readStringField(statusObj, 'inboxUrl')
      ?? (notificationId ? `/app/inbox?notification=${encodeURIComponent(notificationId)}` : undefined);

    const data: JsonObject = {};
    if (notificationId) data['notificationId'] = notificationId;
    if (inboxUrl) data['inboxUrl'] = inboxUrl;
    if (conversationId) data['conversationId'] = conversationId;
    if (messageId) data['messageId'] = messageId;
    if (routineId) data['routineId'] = routineId;
    if (viewId) data['viewId'] = viewId;
    if (resourceConfig && IsJsonObject(resourceConfig)) {
      data['resourceConfiguration'] = resourceConfig;
    }

    const candidateDeepLink: OSNotificationDeepLink = {
      ...(inboxUrl ? { Route: inboxUrl } : {}),
      ...(resourceTypeId ? { ResourceTypeId: resourceTypeId } : {}),
      ...(resourceRecordId ? { ResourceRecordId: resourceRecordId } : {}),
      ...(Object.keys(data).length > 0 ? { Config: data } : {}),
    };
    const deepLink = Object.keys(candidateDeepLink).length > 0 && IsOSNotificationDeepLink(candidateDeepLink)
      ? candidateDeepLink
      : undefined;

    const resourceType = this.readStringField(resourceConfig, 'type')?.toLowerCase() ?? '';
    const id = notificationId ?? `push-${Date.now()}`;
    const tag = this.readStringField(statusObj, 'tag')
      ?? (conversationId && resourceType !== 'userroutine'
        ? FormatConversationNotificationTag(conversationId)
        : (notificationId
          ? `mj-notif:${NormalizeUUID(notificationId)}`
          : (conversationId ? FormatConversationNotificationTag(conversationId) : id)));
    const effectivePriority = this.readStringField(statusObj, 'effectivePriority');
    const needsAction = statusObj['needsAction'] === true;

    return {
      Id: id,
      Title: title,
      Body: body,
      Tag: tag,
      ...(effectivePriority === 'High' || needsAction ? { Urgent: true } : {}),
      ...(effectivePriority === 'Low' ? { Silent: true } : {}),
      ...(Object.keys(data).length > 0 ? { Data: data } : {}),
      ...(deepLink ? { DeepLink: deepLink } : {}),
    };
  }

  private resolvePushNotificationIconClass(resourceType: string): string {
    switch (resourceType) {
      case 'userroutine':
        return 'fa-solid fa-clock';
      case 'agent-request':
        return 'fa-solid fa-robot';
      case 'meeting':
      case 'meeting-invitation':
      case 'meet-room':
        return 'fa-solid fa-video';
      case 'handoff-offer':
        return 'fa-solid fa-headset';
      default:
        return 'fa-solid fa-bell';
    }
  }

  private readStringField(obj: Record<string, unknown> | null, key: string): string | null {
    if (!obj) {
      return null;
    }
    const raw = obj[key];
    if (typeof raw !== 'string') {
      return null;
    }
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  private readObjectField(obj: Record<string, unknown> | null, key: string): Record<string, unknown> | null {
    if (!obj) {
      return null;
    }
    const raw = obj[key];
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return null;
    }
    return raw as Record<string, unknown>;
  }

  private pruneTimestampMap(map: Map<string, number>, now: number): void {
    for (const [id, seenAt] of map.entries()) {
      if (now - seenAt > MJNotificationService.PUSH_DEDUPE_TTL_MS) {
        map.delete(id);
      }
    }
  }

  private recordClientCreatedNotificationId(notificationId: string): void {
    const now = Date.now();
    this.clientCreatedNotificationIds ??= new Map<string, number>();
    this.pruneTimestampMap(this.clientCreatedNotificationIds, now);
    this.clientCreatedNotificationIds.set(NormalizeUUID(notificationId), now);
  }

  private consumeClientCreatedNotificationId(notificationId: string): boolean {
    if (!this.clientCreatedNotificationIds) {
      return false;
    }
    const now = Date.now();
    this.pruneTimestampMap(this.clientCreatedNotificationIds, now);
    const key = NormalizeUUID(notificationId);
    if (this.clientCreatedNotificationIds.has(key)) {
      this.clientCreatedNotificationIds.delete(key);
      return true;
    }
    return false;
  }

  private hasSeenRecentPushNotification(notificationId: string): boolean {
    const now = Date.now();
    this.recentPushNotificationIds ??= new Map<string, number>();
    this.pruneTimestampMap(this.recentPushNotificationIds, now);
    const key = NormalizeUUID(notificationId);
    if (this.recentPushNotificationIds.has(key)) {
      return true;
    }
    this.recentPushNotificationIds.set(key, now);
    return false;
  }

  private wasRecentlyPushed(notificationId: string): boolean {
    if (!this.recentPushNotificationIds) {
      return false;
    }
    const now = Date.now();
    this.pruneTimestampMap(this.recentPushNotificationIds, now);
    return this.recentPushNotificationIds.has(NormalizeUUID(notificationId));
  }

  public PushStatusUpdates(): Observable<string> {
    const gp: GraphQLDataProvider = <GraphQLDataProvider><unknown>this.Provider;
    return gp.PushStatusUpdates();
  }

  public static get Instance(): MJNotificationService {
    return GetGlobalObjectStore()![MJNotificationService._globalStoreKey] as MJNotificationService;
  }
 
  /**
   * The current user's notifications, delegated to UserInfoEngine which owns the
   * cache. Applies the per-user filter and newest-first sort on each access. Empty
   * (never a thrown PermissionConstrainedError) for a user who cannot read notifications.
   */
  public static get UserNotifications(): MJUserNotificationEntity[] {
    return UserInfoEngine.Instance.UserNotificationsIfPermitted;
  }

  /**
   * The current user's unread notifications, delegated to UserInfoEngine.
   */
  public static get UnreadUserNotifications(): MJUserNotificationEntity[] {
    return UserInfoEngine.Instance.UnreadNotifications;
  }

  /**
   * The current user's unread notification count, delegated to UserInfoEngine.
   */
  public static get UnreadUserNotificationCount(): number {
    return UserInfoEngine.Instance.UnreadNotificationCount;
  }

  /**
   * Instance method to access Notifications$ observable
   */
  public get notifications$(): Observable<MJUserNotificationEntity[]> {  // case-violation-ok-legacy-back-compat: the PascalCase name is already taken in this scope
    return MJNotificationService.Notifications$;
  }

  /**
   * Instance method to access UnreadCount$ observable
   */
  public get unreadCount$(): Observable<number> {  // case-violation-ok-legacy-back-compat: the PascalCase name is already taken in this scope
    return MJNotificationService.UnreadCount$;
  }


  /**
   * Creates a user notification in the database and refreshes the UI. Returns the notification object.
   * @param title 
   * @param message 
   * @param resourceTypeId 
   * @param resourceRecordId 
   * @param resourceConfiguration Any object, it is converted to a string by JSON.stringify and stored in the database
   * @returns 
   */
  public async CreateNotification(title: string, message: string, resourceTypeId: string | null, resourceRecordId: string | null, resourceConfiguration: any | null, displayToUser: boolean = true): Promise<MJUserNotificationEntity> {
    const md = this.Provider;
    const notification = <MJUserNotificationEntity>await md.GetEntityObject('MJ: User Notifications');
    notification.Title = title;
    notification.Message = message;
    if (resourceTypeId)
      notification.ResourceTypeID = resourceTypeId;
    if (resourceRecordId)
      notification.ResourceRecordID = resourceRecordId;
    if (resourceConfiguration)
      notification.ResourceConfiguration = JSON.stringify(resourceConfiguration);
  
    notification.UserID = md.CurrentUser.ID;
    notification.Unread = true;
    const result = await notification.Save();
    const alreadyPushed = Boolean(result && notification.ID && this.wasRecentlyPushed(notification.ID));
    if (result) {
        if (displayToUser && notification.ID && !alreadyPushed) {
          this.recordClientCreatedNotificationId(notification.ID);
        }
        MJNotificationService.RefreshUserNotifications();
    }

    if (displayToUser && !alreadyPushed)
        this.CreateSimpleNotification(notification.Message, "success", 2500);

    return notification;
  }

  /**
   * Refresh user notifications from the server. Delegates to UserInfoEngine.RefreshItem,
   * whose successful reload mutates the engine's notifications cache and triggers an
   * emission on Notifications$/UnreadCount$ via the BaseEngine observable plumbing —
   * subscribers are updated automatically with no manual re-emit required here.
   *
   * Uses RefreshItem() rather than relying solely on the global CACHE_INVALIDATION
   * listener: when this method is called in response to a PushStatusUpdates message,
   * the cache-invalidation event may not have arrived yet (separate WebSocket message,
   * potential race). RefreshItem() eliminates that race by doing a targeted RunView
   * for just notifications.
   */
  public static async RefreshUserNotifications(bypassCache: boolean = false) {
    try {
      if (bypassCache) {
        await UserInfoEngine.Instance.RefreshItem('_userNotifications', true);
      } else {
        await UserInfoEngine.Instance.RefreshItem('_userNotifications');
      }
      MJNotificationService._loaded = true;
    }
    catch (e) {
      LogError(e);
    }
  }

  /**
   * Immediately re-emits the current notifications snapshot on {@link Notifications$}
   * and {@link UnreadCount$}, giving optimistic UI state changes zero-latency feedback
   * across the shell badge, popover, and full notifications view without waiting for
   * BaseEngine's debounced refresh window.
   */
  public static UpdateNotificationObservables(): void {
    MJNotificationService._manualNotify$.next();
  }

  /**
   * Creates a message that is not saved to the User Notifications table, but is displayed to the user.
   * Uses a lightweight DOM-based toast notification styled with MemberJunction design tokens.
   * @param message - text to display
   * @param style - display styling ('none' | 'success' | 'error' | 'warning' | 'info')
   * @param hideAfter - option to auto hide after the specified delay in milliseconds (defaults to 3500-5000ms based on style; pass 0 to disable auto-hide)
   */
  public CreateSimpleNotification(
    message: string,
    style: "none" | "success" | "error" | "warning" | "info" = "success",
    hideAfter?: number
  ): void {
    const defaultHide = style === 'error' ? 5000 : style === 'warning' ? 4500 : 3500;
    const effectiveHideAfter = hideAfter !== undefined ? hideAfter : defaultHide;
    this.showToast(message, style, effectiveHideAfter);
  }

  /**
   * Shows a rich toast: an image or icon, a bold title and a line of detail, on the surface
   * tokens (so a white-label brand ramp themes it) with the brand colour as its accent.
   * See {@link MJRichNotificationOptions} for de-duplication.
   */
  public CreateRichNotification(options: MJRichNotificationOptions): void {
    this.pruneDisconnectedLiveRichToasts();
    const normalizedOptions = this.normalizeRichNotificationOptions(options);
    const key = normalizedOptions.dedupeKey;
    const replyKey = this.agentReplyKey(normalizedOptions);
    if (replyKey && this.recentAgentReplies) {
      this.pruneTimestampMap(this.recentAgentReplies, Date.now());
      if (this.recentAgentReplies.has(replyKey)) return;
    }
    if (key) {
      const live = this.liveRichToasts.get(key);
      if (live) {
        if (live.element.isConnected && (replyKey || Date.now() - live.shownAt < (normalizedOptions.dedupeWindowMs ?? 3000))) {
          // Already announced — keep what the reader is looking at, just a little longer.
          live.extend(normalizedOptions.hideAfter);
          return;
        }
        this.liveRichToasts.delete(key);
      }
      const pending = this.pendingRichToasts.get(key);
      if (pending) {
        // A held-back announcement is superseded by this one.
        clearTimeout(pending);
        this.pendingRichToasts.delete(key);
      }
      if (normalizedOptions.deferMs) {
        // Deferred (or deferred again): the wait starts over with the latest wording.
        this.pendingRichToasts.set(key, setTimeout(() => {
          this.pendingRichToasts.delete(key);
          this.showRichToast(normalizedOptions);
        }, normalizedOptions.deferMs));
        return;
      }
    } else if (normalizedOptions.deferMs) {
      setTimeout(() => this.showRichToast(normalizedOptions), normalizedOptions.deferMs);
      return;
    }
    this.showRichToast(normalizedOptions);
  }

  /**
   * Normalizes UUID suffixes in `dedupeKey` (so uppercase SQL Server GUIDs and lowercase
   * client GUIDs always share one slot) and wires a default click-to-conversation handler
   * whenever `context.conversationId` is present without an explicit `onClick`.
   */
  private normalizeRichNotificationOptions(options: MJRichNotificationOptions): MJRichNotificationOptions {
    let dedupeKey = options.dedupeKey;
    if (dedupeKey) {
      const colonIndex = dedupeKey.indexOf(':');
      if (colonIndex > 0 && colonIndex < dedupeKey.length - 1) {
        const prefix = dedupeKey.slice(0, colonIndex + 1);
        const suffix = dedupeKey.slice(colonIndex + 1);
        dedupeKey = `${prefix}${NormalizeUUID(suffix)}`;
      }
    }

    if (dedupeKey?.startsWith('agent-completion:')) {
      dedupeKey = this.completionSlot(dedupeKey, this.agentReplyKey(options));
    }

    let onClick = options.onClick;
    if (!onClick && options.context?.conversationId && this.OnPushNotificationClick) {
      const conversationId = options.context.conversationId;
      const messageId = options.context.messageId ?? undefined;
      onClick = () => {
        this.OnPushNotificationClick?.({
          conversationId,
          ...(messageId ? { messageId } : {}),
        });
      };
    }

    if (dedupeKey === options.dedupeKey && onClick === options.onClick) {
      return options;
    }
    return {
      ...options,
      dedupeKey,
      onClick,
    };
  }

  /** Match older conversation-only events in either order without merging two known replies. */
  private completionSlot(conversationKey: string, replyId: string | undefined): string {
    if (this.pendingRichToasts.has(conversationKey) || this.liveRichToasts.has(conversationKey)) {
      return conversationKey;
    }
    const prefix = `${conversationKey}:`;
    if (replyId) return prefix + replyId;

    for (const key of this.pendingRichToasts.keys()) {
      if (key.startsWith(prefix)) return key;
    }
    for (const key of this.liveRichToasts.keys()) {
      if (key.startsWith(prefix)) return key;
    }
    return conversationKey;
  }

  /** Chat and the server push both carry the persisted reply ID. Other rich notifications keep their own keys. */
  private agentReplyKey(options: MJRichNotificationOptions): string | undefined {
    if (!options.dedupeKey?.startsWith('agent-completion:')) return undefined;
    const replyId = NormalizeUUID(options.context?.messageId);
    return replyId || undefined;
  }

  private showRichToast(options: MJRichNotificationOptions): void {
    const imageUrl = this.resolveRichImage(options);
    // Only a displayed toast counts. While a push is deferred, the client may still replace it.
    const replyKey = this.agentReplyKey(options);
    if (replyKey) {
      this.recentAgentReplies ??= new Map();
      this.pruneTimestampMap(this.recentAgentReplies, Date.now());
      this.recentAgentReplies.set(replyKey, Date.now());
    }
    const key = options.dedupeKey;
    const container = this.ensureToastContainer();
    this.ensureToastKeyframes();
    const toast = document.createElement('div');
    toast.className = 'mj-toast mj-toast--rich';
    toast.setAttribute('role', 'status');
    toast.style.cssText = `
      pointer-events: auto; display: flex; align-items: center; gap: var(--mj-space-3);
      min-width: 280px; max-width: 420px; padding: var(--mj-space-3) var(--mj-space-4);
      background: var(--mj-bg-surface-card); color: var(--mj-text-primary);
      border: 1px solid var(--mj-border-default); border-left: 4px solid var(--mj-brand-primary);
      border-radius: var(--mj-radius-lg); box-shadow: var(--mj-shadow-lg);
      font-family: var(--mj-font-family); font-size: var(--mj-text-sm);
      animation: mj-toast-slide-in 0.28s cubic-bezier(0.16, 1, 0.3, 1); ${options.onClick ? 'cursor: pointer;' : ''}
    `;
    // The live region enters the DOM empty and is filled on the NEXT frame, not in the same
    // task: a region that is already populated when the accessibility tree first sees it is
    // not announced. Everything else about the toast — registry entry, timers, click handling —
    // is wired now, so nothing waits on the fill.
    container.appendChild(toast);
    this.nextFrame(() => {
      if (toast.isConnected) {
        this.fillRichToast(toast, options, imageUrl);
      }
    });

    let timer: ReturnType<typeof setTimeout> | null = null;
    const cleanupLiveEntry = () => {
      if (key && this.liveRichToasts.get(key)?.element === toast) {
        this.liveRichToasts.delete(key);
      }
    };
    const dismiss = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      cleanupLiveEntry();
      this.dismissToast(toast, cleanupLiveEntry);
    };
    // Delegated, because the close button does not exist until the fill.
    toast.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('.mj-toast-close')) {
        dismiss();
        return;
      }
      if (options.onClick) {
        options.onClick();
        dismiss();
      }
    });

    // Auto-hide with hover-pause, the same contract as the simple toast.
    let hideAfter = options.hideAfter;
    const arm = () => {
      if (timer) {
        clearTimeout(timer);
      }
      timer = hideAfter ? setTimeout(dismiss, hideAfter) : null;
    };
    toast.addEventListener('mouseenter', () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    });
    toast.addEventListener('mouseleave', () => {
      if (hideAfter && !timer) {
        timer = setTimeout(dismiss, 2000);
      }
    });
    arm();
    if (key) {
      this.liveRichToasts.set(key, {
        element: toast,
        shownAt: Date.now(),
        extend: (nextHideAfter) => {
          hideAfter = nextHideAfter;
          arm();
        }
      });
    }
  }

  /** Host resolver first (it knows how the assistant is branded), then the caller's image. */
  private resolveRichImage(options: MJRichNotificationOptions): string | null {
    const fromHost = options.context ? this.CompletionImageUrlResolver?.(options.context) : null;
    return fromHost || options.imageUrl || null;
  }

  /** Writes a rich toast's content. Written once per toast — a de-duplicated repeat never re-fills. */
  private fillRichToast(toast: HTMLElement, options: MJRichNotificationOptions, imageUrl: string | null): void {
    // The icon chip uses the house tint — the brand colour mixed to 14% under itself — which
    // holds contrast in both themes; a solid brand-light background does not.
    const media = imageUrl
      ? `<img src="${this.escapeAttribute(imageUrl)}" alt="" style="width:40px;height:40px;border-radius:50%;object-fit:cover;flex:none;background:var(--mj-bg-surface);" />`
      : `<span aria-hidden="true" style="width:40px;height:40px;border-radius:50%;flex:none;display:inline-flex;align-items:center;justify-content:center;background:color-mix(in srgb, var(--mj-brand-primary) 14%, transparent);color:var(--mj-brand-primary);font-size:18px;"><i class="${this.escapeAttribute(options.iconClass || 'fa-solid fa-robot')}"></i></span>`;
    const detail = options.message
      ? `<div style="color:var(--mj-text-secondary);margin-top:2px;">${this.escapeHtml(options.message)}</div>`
      : '';
    toast.innerHTML = `
      ${media}
      <div style="flex:1;min-width:0;">
        <div style="font-weight:var(--mj-font-semibold);font-size:var(--mj-text-base);">${this.escapeHtml(options.title)}</div>
        ${detail}
      </div>
      <button type="button" class="mj-toast-close" aria-label="Dismiss" style="background:transparent;border:none;padding:4px 6px;border-radius:4px;color:var(--mj-text-muted);cursor:pointer;flex:none;"><i class="fa-solid fa-xmark"></i></button>
    `;
  }

  /** Next paint, or the next task where no frame scheduler exists (tests, workers). */
  private nextFrame(callback: () => void): void {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => callback());
    } else {
      setTimeout(callback, 0);
    }
  }

  private pruneDisconnectedLiveRichToasts(): void {
    for (const [entryKey, entry] of this.liveRichToasts.entries()) {
      if (!entry.element.isConnected) {
        this.liveRichToasts.delete(entryKey);
      }
    }
  }

  private dismissToast(toast: HTMLElement, onRemoved?: () => void): void {
    if (!toast.isConnected) {
      onRemoved?.();
      return;
    }
    let finalized = false;
    const finalize = () => {
      if (finalized) return;
      finalized = true;
      toast.remove();
      onRemoved?.();
    };
    toast.style.animation = 'mj-toast-slide-out 0.25s cubic-bezier(0.16, 1, 0.3, 1) forwards';
    toast.addEventListener('animationend', finalize, { once: true });
    // Safety fallback if animationend never fires (e.g. prefers-reduced-motion, hidden tab, or JSDOM).
    setTimeout(finalize, 350);
  }

  /** One writer for the toast keyframes — the simple and rich toasts share the same animation. */
  private ensureToastKeyframes(): void {
    if (document.getElementById('mj-toast-keyframes')) return;
    const styleEl = document.createElement('style');
    styleEl.id = 'mj-toast-keyframes';
    styleEl.textContent = `
      @keyframes mj-toast-slide-in {
        from { opacity: 0; transform: translateY(-12px) scale(0.96); }
        to { opacity: 1; transform: translateY(0) scale(1); }
      }
      @keyframes mj-toast-slide-out {
        from { opacity: 1; transform: translateY(0) scale(1); }
        to { opacity: 0; transform: translateY(-12px) scale(0.96); }
      }
    `;
    document.head.appendChild(styleEl);
  }

  private escapeAttribute(value: string): string {
    return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  /**
   * Ensures the toast container element exists in the DOM.
   */
  private ensureToastContainer(): HTMLElement {
    let container = document.getElementById('mj-toast-container');
    if (!container) {
      container = document.createElement('div');
      container.id = 'mj-toast-container';
      container.style.cssText = `
        position: fixed;
        top: 72px;
        right: 24px;
        z-index: 100000;
        display: flex;
        flex-direction: column;
        align-items: flex-end;
        gap: 10px;
        pointer-events: none;
        max-width: calc(100vw - 48px);
      `;
      document.body.appendChild(container);
    }
    return container;
  }

  /**
   * Shows a modern card toast notification using DOM elements and MJ design tokens.
   */
  private showToast(message: string, style: string, hideAfter: number): void {
    const container = this.ensureToastContainer();

    const statusColors: Record<string, string> = {
      success: 'var(--mj-status-success, #10b981)',
      error:   'var(--mj-status-error, #ef4444)',
      warning: 'var(--mj-status-warning, #f59e0b)',
      info:    'var(--mj-status-info, #3b82f6)',
      none:    'var(--mj-brand-primary, #6366f1)',
    };
    const accentColor = statusColors[style] || statusColors['none'];

    const iconMap: Record<string, string> = {
      success: `<div style="width: 28px; height: 28px; border-radius: 50%; background: color-mix(in srgb, var(--mj-status-success, #10b981) 14%, transparent); display: flex; align-items: center; justify-content: center; color: var(--mj-status-success, #10b981); flex-shrink: 0;"><i class="fa-solid fa-circle-check" style="font-size: 15px;"></i></div>`,
      error:   `<div style="width: 28px; height: 28px; border-radius: 50%; background: color-mix(in srgb, var(--mj-status-error, #ef4444) 14%, transparent); display: flex; align-items: center; justify-content: center; color: var(--mj-status-error, #ef4444); flex-shrink: 0;"><i class="fa-solid fa-circle-xmark" style="font-size: 15px;"></i></div>`,
      warning: `<div style="width: 28px; height: 28px; border-radius: 50%; background: color-mix(in srgb, var(--mj-status-warning, #f59e0b) 14%, transparent); display: flex; align-items: center; justify-content: center; color: var(--mj-status-warning, #f59e0b); flex-shrink: 0;"><i class="fa-solid fa-triangle-exclamation" style="font-size: 14px;"></i></div>`,
      info:    `<div style="width: 28px; height: 28px; border-radius: 50%; background: color-mix(in srgb, var(--mj-status-info, #3b82f6) 14%, transparent); display: flex; align-items: center; justify-content: center; color: var(--mj-status-info, #3b82f6); flex-shrink: 0;"><i class="fa-solid fa-circle-info" style="font-size: 15px;"></i></div>`,
      none:    `<div style="width: 28px; height: 28px; border-radius: 50%; background: color-mix(in srgb, var(--mj-brand-primary, #6366f1) 14%, transparent); display: flex; align-items: center; justify-content: center; color: var(--mj-brand-primary, #6366f1); flex-shrink: 0;"><i class="fa-solid fa-bell" style="font-size: 14px;"></i></div>`,
    };
    const iconHtml = iconMap[style] || iconMap['none'];

    const toast = document.createElement('div');
    toast.className = `mj-toast-item mj-toast--${style}`;
    toast.style.cssText = `
      pointer-events: auto;
      min-width: 300px;
      max-width: 460px;
      padding: 12px 16px;
      border-radius: var(--mj-radius-md, 8px);
      background: var(--mj-bg-surface, #ffffff);
      color: var(--mj-text-primary, #1e293b);
      border: 1px solid var(--mj-border-subtle, rgba(0, 0, 0, 0.08));
      border-left: 4px solid ${accentColor};
      box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.12), 0 8px 10px -6px rgba(0, 0, 0, 0.08);
      display: flex;
      align-items: center;
      gap: 12px;
      font-family: inherit;
      font-size: 0.88rem;
      line-height: 1.4;
      backdrop-filter: blur(12px);
      -webkit-backdrop-filter: blur(12px);
      animation: mj-toast-slide-in 0.28s cubic-bezier(0.16, 1, 0.3, 1);
      transition: all 0.25s cubic-bezier(0.16, 1, 0.3, 1);
    `;

    toast.innerHTML = `
      ${iconHtml}
      <div style="flex: 1; font-weight: 500; font-size: 0.84rem; color: var(--mj-text-primary, #1e293b); word-break: break-word;">${this.escapeHtml(message)}</div>
      <button type="button" class="mj-toast-close" style="background: transparent; border: none; padding: 4px 6px; border-radius: 4px; color: var(--mj-text-muted, #94a3b8); cursor: pointer; display: flex; align-items: center; justify-content: center; font-size: 13px; line-height: 1; transition: color 0.15s ease;" aria-label="Close">
        <i class="fa-solid fa-xmark"></i>
      </button>
    `;

    const closeBtn = toast.querySelector<HTMLButtonElement>('.mj-toast-close');
    const removeToast = () => {
      toast.style.animation = 'mj-toast-slide-out 0.25s cubic-bezier(0.16, 1, 0.3, 1) forwards';
      toast.addEventListener('animationend', () => toast.remove(), { once: true });
    };

    closeBtn?.addEventListener('click', removeToast);
    closeBtn?.addEventListener('mouseenter', () => {
      closeBtn.style.color = 'var(--mj-text-primary, #1e293b)';
      closeBtn.style.backgroundColor = 'var(--mj-bg-surface-sunken, #f1f5f9)';
    });
    closeBtn?.addEventListener('mouseleave', () => {
      closeBtn.style.color = 'var(--mj-text-muted, #94a3b8)';
      closeBtn.style.backgroundColor = 'transparent';
    });

    container.appendChild(toast);

    this.ensureToastKeyframes();

    // Auto-hide with hover-pause support
    if (hideAfter > 0) {
      let timer: ReturnType<typeof setTimeout> | null = setTimeout(removeToast, hideAfter);

      toast.addEventListener('mouseenter', () => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
      });

      toast.addEventListener('mouseleave', () => {
        if (!timer) {
          timer = setTimeout(removeToast, 2000);
        }
      });
    }
  }

  /**
   * Escapes HTML entities to prevent XSS in toast messages.
   */
  private escapeHtml(text: string): string {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }
}
