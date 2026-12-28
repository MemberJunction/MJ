import { Injectable, InjectionToken, OnDestroy, inject } from '@angular/core';
import {
  BaseEntityEvent,
  CompositeKey,
  EntityInfo,
  IMetadataProvider,
  LogError,
  LogStatus,
  Metadata,
  RunView,
} from '@memberjunction/core';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import {
  MJTourEntity,
  MJTourLearningPathEntity,
  MJTourLearningPathTourLinkEntity,
  MJTourRunEntity,
  TourEngine,
  UserInfoEngine,
} from '@memberjunction/core-entities';
import { GroupByUUID, IndexByUUID, MJEventType, MJGlobal, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { ApplicationManager, BaseApplication, NavItem, WorkspaceStateManager } from '@memberjunction/ng-base-application';
import { ConversationBridgeService, LoadTourChannel, RealtimeSessionService } from '@memberjunction/ng-conversations';
import { NavigationService, ResourceLoadedEvent } from '@memberjunction/ng-shared';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import type { MJTourHostComponent, TourPendingOffer } from '@memberjunction/ng-tours';
import {
  EvaluateTourCondition,
  InterpolateContextTemplate,
  ITourAnchor,
  ITourAnchorDomBridge,
  ITourHost,
  ITourHostAgentBridge,
  LearningPathDefinition,
  NormalizeDismissedTourKeys,
  TourActiveContextSnapshot,
  TourAgentToolkit,
  TourDefinition,
  TourEligibilityEvaluator,
  TourEntityEventPayload,
  TourGuideMode,
  TourHostCapabilities,
  TourLaunchSource,
  TourLocation,
  TourNavigationIntent,
  TourPreferences,
  TourPrincipal,
  TourResolvedAnchorInfo,
  TourRunRecord,
  TourSession,
  TourSessionGuideMode,
  TourSessionView,
  TourSignals,
  TourStepDefinition,
  TourTriggerCoordinator,
  TourVisibleAnchorInfo,
} from '@memberjunction/tours-runtime';

// Preserve TourChannel's @RegisterClass registration under Angular tree-shaking.
LoadTourChannel();

/** Maximum ms to wait for NavigationService.ResourceLoaded$ before resolving Navigate(). */
const TOUR_NAVIGATION_SETTLE_TIMEOUT_MS = 4500;

/** Maximum ms to wait for a step's target anchor element during DemonstrateStep(). */
const DEMONSTRATE_ANCHOR_TIMEOUT_MS = 2500;

/** Maximum ms to wait for an in-flight tour step transition before pushing voice-guide context. */
const TOUR_STEP_TRANSITION_SETTLE_TIMEOUT_MS = 2500;

/** Info toast shown when a user dismisses a guided tour or tour offer so they know where to find tours later. */
const TOUR_DISMISS_HINT_TOAST = 'You can restart guided tours anytime from your profile menu.';

/** Duration (ms) for the post-dismiss guidance toast. */
const TOUR_DISMISS_HINT_DURATION_MS = 4500;
import {
  BehaviorSubject,
  Observable,
  Subject,
  Subscription,
  combineLatest,
  firstValueFrom,
  of,
  race,
  timer,
} from 'rxjs';
import { distinctUntilChanged, filter, map, take } from 'rxjs/operators';

/** Injection token supplying the browser DOM anchor bridge (`DomTourAnchorBridge`) from `ShellModule`. */
export const EXPLORER_TOUR_ANCHOR_BRIDGE = new InjectionToken<ITourAnchorDomBridge>('EXPLORER_TOUR_ANCHOR_BRIDGE');

/** User setting key for Guided Tour preferences stored via `UserInfoEngine`. */
export const TOUR_PREFERENCES_SETTING_KEY = 'mj.tours.preferences.v1';

/** Default preferences when the user has not saved custom tour settings yet. */
export const DEFAULT_TOUR_PREFERENCES: TourPreferences = {
  OffersEnabled: true,
  PreferredGuideMode: 'Visual',
  ShowBeacons: true,
};

/** Options accepted by {@link ExplorerTourHost.StartTour}. */
export interface ExplorerStartTourOptions {
  Mode?: TourSessionGuideMode;
  LaunchSource?: TourLaunchSource;
  StartAtStepKey?: string;
  /** Optional in-memory tour definition (used by Tour Studio preview before publish). */
  TourOverride?: TourDefinition;
  /** Optional simulated role names for Tour Studio role preview. */
  SimulatedRoles?: string[];
}

/**
 * Learning path summary with live per-user completion progress, used by the Shell
 * "Tours & Help" launcher and the Home learning-path checklist card.
 */
export interface ExplorerLearningPathSummary {
  Path: LearningPathDefinition;
  TotalCount: number;
  CompletedCount: number;
  RequiredTotalCount: number;
  RequiredCompletedCount: number;
  PercentComplete: number;
  NextTourKey: string | null;
  NextTourName: string | null;
  Tours: Array<{
    TourKey: string;
    Name: string;
    Description: string;
    EstimatedMinutes?: number;
    Sequence: number;
    IsRequired: boolean;
    Completed: boolean;
    InProgress: boolean;
  }>;
}

/**
 * Eligible tours grouped by owning application with per-user completion / progress
 * state, powering the global "All Apps" catalog tab inside the Tours & Help launcher.
 */
export interface ExplorerAppTourGroup {
  ApplicationName: string;
  Tours: Array<{
    Tour: TourDefinition;
    Completed: boolean;
    InProgress: boolean;
    CompletedAt?: string;
  }>;
}

/**
 * MJ Explorer host adapter implementing `ITourHost` (`@memberjunction/tours-runtime`).
 *
 * Bridges:
 * - `Location$` from `ApplicationManager.ActiveApp` + `WorkspaceStateManager.Configuration`
 * - `Navigate(intent)` via `NavigationService` (`SwitchToApp`, `OpenEntityRecord`, `FindNavItem`),
 *   awaiting `NavigationService.ResourceLoaded$` with a bounded timeout fallback
 * - `Principal` from the provider's authenticated `UserInfo` + entity permissions
 * - `AttachAgentBridge(bridge)` wiring `TourAgentToolkit` global + session tools and `AppContextSnapshot`
 * - `BaseEntity` save/delete events -> `TourSession` `EntityEvents$`
 * - User preferences persisted via `UserInfoEngine` (`mj.tours.preferences.v1`)
 */
@Injectable({
  providedIn: 'root',
})
export class ExplorerTourHost implements ITourHost, OnDestroy {
  private readonly appManager = inject(ApplicationManager, { optional: true });
  private readonly workspaceManager = inject(WorkspaceStateManager, { optional: true });
  private readonly navigationService = inject(NavigationService, { optional: true });
  private readonly realtimeSession = inject(RealtimeSessionService, { optional: true });
  private readonly conversationBridge = inject(ConversationBridgeService, { optional: true });

  private provider: IMetadataProvider | null = null;
  private toolkit: TourAgentToolkit | null = null;
  private agentBridge: ITourHostAgentBridge | null = null;
  private tourHostComponent: MJTourHostComponent | null = null;
  private attachedAnchorBridge: ITourAnchorDomBridge | null = inject(EXPLORER_TOUR_ANCHOR_BRIDGE, { optional: true });
  private simulatedRolesOverride: string[] | null = null;
  private currentLocationSnapshot: TourLocation = {};
  private isRealtimeActive = false;
  private voiceStartedByTour = false;
  private pendingVoiceGuideMinimize = false;
  private cancelTransitionWait: (() => void) | null = null;
  private evaluatingProactiveTriggers = false;
  private pendingProactiveEvalArgs:
    | { SignalKey?: string; SignalPayload?: Record<string, unknown>; EntityEvent?: TourEntityEventPayload }
    | null
    | undefined = undefined;
  private activeTourIsPreview = false;
  private readonly replacingRunIds = new Set<string>();
  private inFlightStartTourCount = 0;
  private inFlightStartTour: { TourKey: string; Promise: Promise<TourSession | null> } | null = null;
  private lastDismissNotifiedRunId: string | null = null;
  private activeContextProvider: IMetadataProvider | null = null;
  private activeContextUserId = '';
  private readonly activeUserOfferKeys = new Set<string>();
  private readonly pendingPrefCaches = new WeakMap<
    IMetadataProvider,
    Map<
      string,
      {
        Prefs: TourPreferences;
        WriteSeq: number;
        Hydrated: boolean;
        PendingColdPatch?: ReturnType<ExplorerTourHost['computeColdPreferencePatch']>;
      }
    >
  >();
  private readonly prefSaveQueues = new WeakMap<IMetadataProvider, Map<string, Promise<void>>>();
  private prefWriteSeq = 0;
  private sessionViewSub: Subscription | null = null;
  private locationSub: Subscription | null = null;
  private realtimeActiveSub: Subscription | null = null;
  private realtimeStartedSub: Subscription | null = null;
  private entityEventSub: { unsubscribe: () => void } | null = null;
  private signalSub: Subscription | null = null;

  private readonly eligibilityEvaluator = new TourEligibilityEvaluator();
  private readonly triggerCoordinator = new TourTriggerCoordinator();
  private readonly entityEventsSubject = new Subject<TourEntityEventPayload>();
  private readonly activeSessionSubject = new BehaviorSubject<TourSession | null>(null);
  private readonly activeSessionViewSubject = new BehaviorSubject<TourSessionView | null>(null);
  private readonly pendingOfferSubject = new BehaviorSubject<TourPendingOffer | null>(null);
  private readonly voiceGuideConnectingSubject = new BehaviorSubject<boolean>(false);
  private readonly preferencesSubject = new BehaviorSubject<TourPreferences>({ ...DEFAULT_TOUR_PREFERENCES });

  public readonly Capabilities: TourHostCapabilities = {
    Navigation: 'MJ App',
    EntityEvents: true,
    MJForms: true,
    Angular: true,
    Agent: 'Chat and Voice',
    Persistence: 'MJ User',
  };

  public readonly Location$: Observable<TourLocation>;
  public readonly ActiveSession$: Observable<TourSession | null> = this.activeSessionSubject.asObservable();
  public readonly ActiveSessionView$: Observable<TourSessionView | null> = this.activeSessionViewSubject.asObservable();
  public readonly PendingOffer$: Observable<TourPendingOffer | null> = this.pendingOfferSubject.asObservable();
  public readonly VoiceGuideActive$: Observable<boolean>;
  public readonly VoiceGuideConnecting$: Observable<boolean> = this.voiceGuideConnectingSubject.asObservable();
  public readonly Preferences$: Observable<TourPreferences> = this.preferencesSubject.asObservable();

  constructor() {
    const activeApp$ = this.appManager?.ActiveApp ?? of(null);
    const workspaceConfig$ = this.workspaceManager?.Configuration ?? of(null);
    this.Location$ = combineLatest([activeApp$, workspaceConfig$]).pipe(
      map(([activeApp, config]) => this.buildLocation(activeApp, config?.tabs ?? [], config?.activeTabId ?? null)),
      distinctUntilChanged((a, b) => locationsEqual(a, b)),
    );

    const realtimeActive$ = this.realtimeSession?.Active$ ?? of(false);
    this.VoiceGuideActive$ = combineLatest([realtimeActive$, this.ActiveSessionView$]).pipe(
      map(([realtimeActive, view]) => realtimeActive && view !== null && view.Status === 'In Progress'),
      distinctUntilChanged(),
    );

    if (this.realtimeSession) {
      this.realtimeActiveSub = this.realtimeSession.Active$.subscribe((active) => {
        const becameActive = active && !this.isRealtimeActive;
        const becameInactive = !active && this.isRealtimeActive;
        this.isRealtimeActive = active;
        if (!active && !this.voiceGuideConnectingSubject.getValue()) {
          this.voiceStartedByTour = false;
        }
        if (becameActive && (this.pendingVoiceGuideMinimize || this.isTourInProgress())) {
          this.realtimeSession?.SetMinimized(true);
        }
        if (becameInactive && this.isTourInProgress()) {
          this.syncActiveSessionGuideMode('Visual');
        }
      });
      this.realtimeStartedSub = this.realtimeSession.SessionStarted$.subscribe(() => {
        if (this.pendingVoiceGuideMinimize || this.isTourInProgress()) {
          this.realtimeSession?.SetMinimized(true);
        }
      });
    }

    this.locationSub = this.Location$.subscribe((loc) => {
      this.currentLocationSnapshot = loc;
      void this.pushAgentContextSnapshot();
      if (loc.ApplicationName || loc.NavItemKey || loc.EntityName) {
        void this.EvaluateProactiveTriggers();
      }
    });

    this.subscribeGlobalEntityEvents();
    this.signalSub = TourSignals.Instance.Signals$.subscribe((evt) => {
      if (evt.SignalKey === 'core.tour.launchRequest' && evt.Payload) {
        const tourKey = typeof evt.Payload['tourKey'] === 'string' ? evt.Payload['tourKey'] : '';
        if (!tourKey) {
          return;
        }
        const mode = evt.Payload['mode'] as TourSessionGuideMode | undefined;
        const launchSource = evt.Payload['launchSource'] as TourLaunchSource | undefined;
        const startAtStepKey = typeof evt.Payload['startAtStepKey'] === 'string' ? evt.Payload['startAtStepKey'] : undefined;
        const tourOverride = evt.Payload['tourOverride'] as TourDefinition | undefined;
        const simulatedRoles = Array.isArray(evt.Payload['simulatedRoles'])
          ? (evt.Payload['simulatedRoles'] as string[])
          : undefined;
        void this.StartTour(tourKey, {
          Mode: mode,
          LaunchSource: launchSource,
          StartAtStepKey: startAtStepKey,
          TourOverride: tourOverride,
          SimulatedRoles: simulatedRoles,
        });
        return;
      }
      void this.EvaluateProactiveTriggers({
        SignalKey: evt.SignalKey,
        SignalPayload: evt.Payload,
      });
    });
  }

  public ngOnDestroy(): void {
    this.cancelTransitionWait?.();
    this.locationSub?.unsubscribe();
    this.realtimeActiveSub?.unsubscribe();
    this.realtimeStartedSub?.unsubscribe();
    this.sessionViewSub?.unsubscribe();
    this.signalSub?.unsubscribe();
    this.entityEventSub?.unsubscribe();
  }

  public get IsVoiceGuideAvailable(): boolean {
    if (!this.realtimeSession || !this.providerToUse) {
      return false;
    }
    return Boolean(this.tourEngine.IsSageVoiceGuideEnabled);
  }

  public get TourVoiceAgentName(): string {
    return this.realtimeSession?.CurrentAgentName || 'Sage';
  }

  private isTourInProgress(): boolean {
    const view = this.activeSessionViewSubject.getValue();
    return view !== null && view.Status === 'In Progress';
  }

  /**
   * Thread the active `IMetadataProvider` from the shell / dashboard host so all
   * `TourEngine`, `UserInfoEngine`, and `RunView` lookups respect multi-provider trees.
   */
  public SetProvider(provider: IMetadataProvider): void {
    const providerChanged = this.provider !== provider;
    this.provider = provider;
    const contextChanged = this.syncActiveContext();
    if (providerChanged || contextChanged) {
      this.preferencesSubject.next(this.GetPreferences());
      if (this.agentBridge) {
        void this.ensureToolkitAndAttachBridge();
      }
      if (
        this.currentLocationSnapshot.ApplicationName ||
        this.currentLocationSnapshot.NavItemKey ||
        this.currentLocationSnapshot.EntityName
      ) {
        void this.EvaluateProactiveTriggers();
      }
    }
  }

  private get providerToUse(): IMetadataProvider | undefined {
    return this.provider ?? Metadata.Provider;
  }

  private get tourEngine(): TourEngine {
    return TourEngine.GetProviderInstance<TourEngine>(this.providerToUse as IMetadataProvider, TourEngine) as TourEngine;
  }

  private get userInfoEngine(): UserInfoEngine {
    return UserInfoEngine.GetProviderInstance<UserInfoEngine>(this.providerToUse as IMetadataProvider, UserInfoEngine) as UserInfoEngine;
  }

  public get Principal(): TourPrincipal {
    const md = this.providerToUse;
    const user = md?.CurrentUser;
    if (!md || (!user && !this.simulatedRolesOverride)) {
      return { Kind: 'Anonymous' };
    }
    const roles = this.simulatedRolesOverride
      ? [...this.simulatedRolesOverride]
      : (user?.UserRoles ?? []).map((r) => r.Role).filter((r): r is string => Boolean(r));
    const permissions: NonNullable<Extract<TourPrincipal, { Kind: 'MJUser' }>['Permissions']> = {};
    if (user) {
      for (const entity of md.Entities ?? []) {
        const perms = entity.GetUserPermisions(user);
        permissions[entity.Name] = {
          CanRead: perms.CanRead,
          CanCreate: perms.CanCreate,
          CanUpdate: perms.CanUpdate,
          CanDelete: perms.CanDelete,
        };
      }
    }
    return {
      Kind: 'MJUser',
      UserId: user?.ID ?? 'preview-user',
      Roles: roles,
      Permissions: permissions,
    };
  }

  public GetCurrentLocation(): TourLocation {
    return this.currentLocationSnapshot;
  }

  public GetInstalledApplications(): string[] {
    return (this.appManager?.GetAllApps() ?? []).map((a) => a.Name);
  }

  /**
   * Carry out a tour navigation intent via `NavigationService` and await `ResourceLoaded$`
   * (with a sensible timeout fallback so `Prepare` resolves reliably even for cached tabs).
   */
  public async Navigate(intent: TourNavigationIntent): Promise<boolean> {
    try {
      const md = this.providerToUse;
      const navService = this.navigationService;
      if (!md) {
        return false;
      }

      // 1. Open a specific entity record
      if (intent.EntityName && intent.RecordId && navService) {
        const entityInfo: EntityInfo | undefined = md.EntityByName(intent.EntityName);
        const compositeKey = CompositeKey.FromURLSegment(entityInfo, intent.RecordId);
        const waitForLoad = this.awaitResourceLoaded(
          (evt) => evt.ResourceType.toLowerCase() === 'records' && (!evt.RecordId || evt.RecordId === intent.RecordId),
          TOUR_NAVIGATION_SETTLE_TIMEOUT_MS,
        );
        navService.OpenEntityRecord(intent.EntityName, compositeKey);
        await waitForLoad;
        return true;
      }

      // 2. Switch to an application (and optionally a nav item by stable Key or DriverClass)
      let targetApp: BaseApplication | undefined;
      if (this.appManager) {
        if (intent.ApplicationID) {
          targetApp =
            this.appManager.GetAppById(intent.ApplicationID) ??
            this.appManager.GetAllApps().find((a) => UUIDsEqual(a.ID, intent.ApplicationID));
        } else if (intent.ApplicationName) {
          targetApp = this.appManager.GetAppByName(intent.ApplicationName) ?? undefined;
        } else if (intent.NavItemKey || intent.DriverClass) {
          targetApp = this.appManager.GetActiveApp() ?? undefined;
        }
      }

      if (targetApp && navService) {
        let navItem: NavItem | undefined;
        const lookupKey = intent.NavItemKey || intent.DriverClass;
        if (lookupKey) {
          navItem = await navService.FindNavItem(targetApp.ID, lookupKey);
        }

        const hasQueryParams = Boolean(intent.QueryParams && Object.keys(intent.QueryParams).length > 0);
        const alreadyOnApp = UUIDsEqual(this.currentLocationSnapshot.ApplicationID, targetApp.ID);
        const alreadyOnDriver =
          !intent.DriverClass || this.currentLocationSnapshot.DriverClass === intent.DriverClass;
        const alreadyOnNavItem =
          !intent.NavItemKey ||
          this.currentLocationSnapshot.NavItemKey === intent.NavItemKey ||
          (Boolean(navItem?.DriverClass) && this.currentLocationSnapshot.DriverClass === navItem?.DriverClass);

        if (alreadyOnApp && alreadyOnDriver && alreadyOnNavItem && !hasQueryParams && !intent.RecordId) {
          return true;
        }

        const waitForLoad = this.awaitResourceLoaded(
          (evt) =>
            UUIDsEqual(evt.AppId, targetApp?.ID) &&
            (!intent.DriverClass || evt.DriverClass === intent.DriverClass),
          TOUR_NAVIGATION_SETTLE_TIMEOUT_MS,
        );
        await navService.SwitchToApp(targetApp.ID, navItem?.Label, intent.QueryParams);
        await waitForLoad;
        return true;
      }

      // 3. Fallback URL navigation inside Explorer
      if (intent.Url && typeof window !== 'undefined') {
        if (/^https?:\/\//i.test(intent.Url)) {
          window.open(intent.Url, '_blank', 'noopener,noreferrer');
          return true;
        }
        window.history.pushState({}, '', intent.Url);
        return true;
      }

      return false;
    } catch (error) {
      LogError(`ExplorerTourHost.Navigate failed: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }

  /**
   * Demonstrates a tour step on the Explorer UI by navigating (when requested),
   * verifying the target anchor is visible, and triggering Sage's pointer highlight.
   */
  public async DemonstrateStep(
    step: TourStepDefinition,
    _context?: { ConfirmedMutation?: boolean },
  ): Promise<{ Success: boolean; ErrorMessage?: string }> {
    const prep = step.Prepare;
    if (
      prep &&
      (prep.ApplicationID ||
        prep.ApplicationName ||
        prep.NavItemKey ||
        prep.DriverClass ||
        prep.EntityName ||
        prep.Url)
    ) {
      await this.Navigate({
        ApplicationID: prep.ApplicationID,
        ApplicationName: prep.ApplicationName,
        NavItemKey: prep.NavItemKey,
        DriverClass: prep.DriverClass,
        EntityName: prep.EntityName,
        RailKey: prep.RailKey,
        SectionKey: prep.SectionKey,
        Url: prep.Url,
      });
    }

    if (step.Anchor) {
      const resolved = await this.anchorBridgeDelegate.ResolveAnchor(step.Anchor, DEMONSTRATE_ANCHOR_TIMEOUT_MS);
      if (!resolved.Found) {
        return {
          Success: false,
          ErrorMessage: resolved.FailureReason ?? 'Target element is not visible on screen.',
        };
      }

      const highlightKey = resolved.AnchorKey ?? step.Anchor.Key ?? step.Anchor.Selector;
      if (highlightKey) {
        const activeSession = this.activeSessionSubject.getValue();
        if (activeSession) {
          activeSession.SetPointerHighlight(highlightKey, step.Title);
        } else if (this.anchorBridgeDelegate.HighlightAnchor) {
          await this.anchorBridgeDelegate.HighlightAnchor(highlightKey, step.Title);
        }
      }
    }

    return { Success: true };
  }

  /**
   * Starts, attaches, or ends the embedded Sage Voice Guide realtime session for
   * the active tour. Minimizes any full-screen overlay so Sage docks into the tour card bar.
   */
  public async RequestVoiceGuide(enabled: boolean): Promise<boolean> {
    if (!this.realtimeSession) {
      return false;
    }
    if (!enabled) {
      const wasConnecting = this.voiceGuideConnectingSubject.getValue();
      this.voiceStartedByTour = false;
      this.cancelTransitionWait?.();
      if (this.isRealtimeActive || wasConnecting) {
        await this.realtimeSession.EndRealtimeSession('explicit');
      }
      this.syncActiveSessionGuideMode('Visual');
      return true;
    }
    if (!this.IsVoiceGuideAvailable) {
      return false;
    }
    if (this.isRealtimeActive) {
      this.realtimeSession.SetMinimized(true);
      this.syncActiveSessionGuideMode('Voice');
      return true;
    }
    if (this.voiceGuideConnectingSubject.getValue()) {
      return false;
    }

    const hadTourOnLaunch = this.isTourInProgress();
    this.pendingVoiceGuideMinimize = true;
    this.voiceStartedByTour = true;
    this.voiceGuideConnectingSubject.next(true);
    try {
      const md = this.providerToUse;
      if (!md) {
        this.voiceStartedByTour = false;
        return false;
      }
      await AIEngineBase.Instance.Config(false, md.CurrentUser, md).catch(() => undefined);
      const agents = AIEngineBase.Instance.Agents ?? [];
      const realtimeTypeIds = new UUIDSet(
        (AIEngineBase.Instance.AgentTypes ?? [])
          .filter((t) => t.Name?.trim().toLowerCase() === 'realtime')
          .map((t) => t.ID),
      );
      const sageAgent =
        agents.find((a) => a.Name?.trim().toLowerCase() === 'sage' && a.Status === 'Active') ??
        agents.find((a) => a.Status === 'Active' && (!a.TypeID || !realtimeTypeIds.Has(a.TypeID))) ??
        agents.find((a) => a.Status === 'Active');
      if (!sageAgent) {
        this.voiceStartedByTour = false;
        LogStatus('ExplorerTourHost.RequestVoiceGuide: No active AI agent found to start Sage Voice Guide.');
        MJNotificationService.Instance.CreateSimpleNotification(
          'Sage Voice Guide could not start because no active AI agent is configured.',
          'warning',
          5000,
        );
        return false;
      }

      // If the user dismissed the tour or turned off voice while config was loading, abort before minting.
      if (!this.voiceStartedByTour || (hadTourOnLaunch && !this.isTourInProgress())) {
        this.voiceStartedByTour = false;
        return false;
      }

      // If a step transition was just kicked off alongside voice launch (e.g. Welcome Hero -> Step 2),
      // let it settle before pushing ActiveTour context and minting so Sage lands on the new step.
      if (hadTourOnLaunch) {
        await this.awaitActiveStepTransitionIfNeeded();
      }

      if (!this.voiceStartedByTour || (hadTourOnLaunch && !this.isTourInProgress())) {
        this.voiceStartedByTour = false;
        return false;
      }

      // Ensure AppContextSnapshot.ActiveTour is pushed before minting so the server frames the
      // realtime session for an active Guided Tour instead of an unscripted walkthrough.
      await this.pushAgentContextSnapshot();

      if (!this.voiceStartedByTour || (hadTourOnLaunch && !this.isTourInProgress())) {
        this.voiceStartedByTour = false;
        return false;
      }

      this.realtimeSession.Provider = md;
      await this.realtimeSession.StartRealtimeSession(
        sageAgent.ID,
        null,
        null,
        sageAgent.Name || 'Sage',
        null,
        null,
        null,
        null,
        null,
        null,
        this.currentLocationSnapshot.ApplicationID ?? null,
        null,
        {
          HostChannels: [
            { ClientPluginClass: 'ClientContextChannel' },
            { ClientPluginClass: 'TourChannel' },
          ],
        },
      );

      // If the tour was dismissed or voice was cancelled while connecting, unwind immediately
      // without surfacing a spurious error toast so the microphone is never left open.
      if (!this.voiceStartedByTour || (hadTourOnLaunch && !this.isTourInProgress())) {
        this.voiceStartedByTour = false;
        if (this.isRealtimeActive) {
          await this.realtimeSession.EndRealtimeSession('explicit');
        }
        return false;
      }

      const startError = this.realtimeSession.LastStartError ?? null;
      if (!this.isRealtimeActive || startError) {
        this.voiceStartedByTour = false;
        const message = formatVoiceStartError(startError);
        LogError(`ExplorerTourHost.RequestVoiceGuide did not connect: ${message}`);
        MJNotificationService.Instance.CreateSimpleNotification(message, 'error', 6000);
        return false;
      }

      this.realtimeSession.SetMinimized(true);
      this.syncActiveSessionGuideMode('Voice');
      return true;
    } catch (error) {
      const wasCancelled = !this.voiceStartedByTour || (hadTourOnLaunch && !this.isTourInProgress());
      this.voiceStartedByTour = false;
      if (!wasCancelled) {
        const message = formatVoiceStartError(error);
        LogError(`ExplorerTourHost.RequestVoiceGuide failed: ${message}`);
        MJNotificationService.Instance.CreateSimpleNotification(message, 'error', 6000);
      }
      return false;
    } finally {
      this.pendingVoiceGuideMinimize = false;
      this.voiceGuideConnectingSubject.next(false);
    }
  }

  /**
   * Evaluates proactive triggers against eligible tours for the current Explorer location,
   * signal event, or entity event, publishing `PendingOffer$` or auto-starting `'Auto'` matches.
   */
  public async EvaluateProactiveTriggers(extra?: {
    SignalKey?: string;
    SignalPayload?: Record<string, unknown>;
    EntityEvent?: TourEntityEventPayload;
  }): Promise<void> {
    if (this.syncActiveContext()) {
      this.preferencesSubject.next(this.GetPreferences());
    }
    const md = this.providerToUse;
    if (
      !this.tourHostComponent ||
      this.Principal.Kind !== 'MJUser' ||
      this.isTourInProgress() ||
      this.pendingOfferSubject.getValue() !== null ||
      !md
    ) {
      return;
    }

    if (this.evaluatingProactiveTriggers) {
      this.pendingProactiveEvalArgs = extra ?? null;
      return;
    }

    this.evaluatingProactiveTriggers = true;
    try {
      const initialUserId = (md.CurrentUser?.ID ?? '').trim().toLowerCase();
      const engine = this.tourEngine;
      const [, userInfoLoaded] = await Promise.all([
        engine.Config(false, md.CurrentUser, md).catch(() => undefined),
        this.ensureUserInfoLoaded(md),
      ]);

      // Fail closed: never show proactive tours if UserInfoEngine did not finish loading
      // the user's opt-out preferences or if the active provider/user changed mid-load.
      if (
        !userInfoLoaded ||
        this.providerToUse !== md ||
        (md.CurrentUser?.ID ?? '').trim().toLowerCase() !== initialUserId ||
        !this.tourHostComponent ||
        this.isTourInProgress() ||
        this.pendingOfferSubject.getValue() !== null
      ) {
        return;
      }

      const location = this.GetCurrentLocation();
      const [tours, runs] = await Promise.all([
        engine.GetTours(location),
        engine.GetRuns(),
      ]);

      if (
        !this.IsPreferencesLoaded() ||
        this.providerToUse !== md ||
        (md.CurrentUser?.ID ?? '').trim().toLowerCase() !== initialUserId ||
        !this.tourHostComponent ||
        this.isTourInProgress() ||
        this.pendingOfferSubject.getValue() !== null
      ) {
        return;
      }

      const prefs = this.GetPreferences();
      this.preferencesSubject.next(prefs);
      if (
        !this.IsPreferencesLoaded() ||
        this.providerToUse !== md ||
        (md.CurrentUser?.ID ?? '').trim().toLowerCase() !== initialUserId ||
        !this.tourHostComponent ||
        this.isTourInProgress() ||
        this.pendingOfferSubject.getValue() !== null
      ) {
        return;
      }
      const effectivePrefs = this.GetPreferences();

      const match = this.triggerCoordinator.EvaluateForContext({
        Tours: tours,
        Host: this,
        Location: location,
        Principal: this.Principal,
        Runs: runs,
        Preferences: effectivePrefs,
        ActiveSessionStatus: this.activeSessionViewSubject.getValue()?.Status ?? null,
        SignalKey: extra?.SignalKey,
        SignalPayload: extra?.SignalPayload,
        EntityEvent: extra?.EntityEvent,
      });

      if (!match) {
        return;
      }

      this.triggerCoordinator.RecordOfferShown(match.Tour.TourKey, undefined, match.Delivery);

      if (match.Delivery === 'Auto') {
        await this.StartTour(match.Tour.TourKey, { LaunchSource: 'Trigger' });
        return;
      }

      this.activeUserOfferKeys.add(match.Tour.TourKey.trim().toLowerCase());
      this.pendingOfferSubject.next({
        TourKey: match.Tour.TourKey,
        Title: match.Tour.Name,
        Description: match.Tour.Description,
        EstimatedMinutes: match.Tour.EstimatedMinutes,
        StepCount: match.Tour.Steps.length,
        Delivery: match.Delivery,
      });
    } finally {
      this.evaluatingProactiveTriggers = false;
      if (this.syncActiveContext()) {
        this.preferencesSubject.next(this.readCurrentContextPreferences());
      }
      const queued = this.pendingProactiveEvalArgs;
      if (queued !== undefined) {
        this.pendingProactiveEvalArgs = undefined;
        void this.EvaluateProactiveTriggers(queued ?? undefined);
      }
    }
  }

  /** Accepts the pending proactive tour offer, clearing the card and starting the tour. */
  public async AcceptPendingOffer(tourKey?: string): Promise<TourSession | null> {
    const current = this.pendingOfferSubject.getValue();
    const targetKey = tourKey ?? current?.TourKey;
    this.pendingOfferSubject.next(null);
    if (!targetKey) {
      return null;
    }
    return this.StartTour(targetKey, { LaunchSource: 'Trigger' });
  }

  /** Dismisses the pending proactive tour offer and persists dismissal suppression across sessions. */
  public DismissPendingOffer(tourKey?: string): void {
    if (this.syncActiveContext()) {
      this.preferencesSubject.next(this.readCurrentContextPreferences());
      return;
    }
    const current = this.pendingOfferSubject.getValue();
    const targetKey = (tourKey ?? current?.TourKey)?.trim();
    if (!targetKey) {
      return;
    }
    const normalizedTarget = targetKey.toLowerCase();
    const matchesCurrent =
      current !== null && current.TourKey.trim().toLowerCase() === normalizedTarget;
    if (current !== null && !matchesCurrent) {
      return;
    }
    if (current === null && !this.activeUserOfferKeys.has(normalizedTarget)) {
      return;
    }

    this.triggerCoordinator.DismissOffer(targetKey);
    const currentPrefs = this.readCurrentContextPreferences();
    const nextDismissed = NormalizeDismissedTourKeys([
      ...(currentPrefs.DismissedTourKeys ?? []),
      targetKey,
    ]);
    this.SavePreferences({
      ...currentPrefs,
      DismissedTourKeys: nextDismissed,
    });

    if (matchesCurrent) {
      this.pendingOfferSubject.next(null);
      MJNotificationService.Instance.CreateSimpleNotification(
        TOUR_DISMISS_HINT_TOAST,
        'info',
        TOUR_DISMISS_HINT_DURATION_MS,
      );
    }
  }

  /** Clears all dismissed tour offers in memory and in persisted user preferences. */
  public ResetDismissedOffers(): void {
    if (this.syncActiveContext()) {
      this.preferencesSubject.next(this.readCurrentContextPreferences());
      return;
    }
    this.triggerCoordinator.ClearDismissedOffers();
    const currentPrefs = this.readCurrentContextPreferences();
    const nextPrefs: TourPreferences = { ...currentPrefs };
    delete nextPrefs.DismissedTourKeys;
    this.savePreferencesInternal(nextPrefs, true);
  }

  /** Expands the embedded Sage voice bar back into the full realtime session overlay. */
  public ExpandVoiceOverlay(): void {
    this.realtimeSession?.SetMinimized(false);
    this.conversationBridge?.RequestExpandOverlay();
  }

  /** Attaches the root `<mj-tour-host>` component and DOM anchor bridge from the browser shell. */
  public AttachTourHostComponent(
    hostComponent: MJTourHostComponent | undefined,
    anchorBridge?: ITourAnchorDomBridge,
  ): void {
    const prevHost = this.tourHostComponent;
    this.tourHostComponent = hostComponent ?? null;
    if (anchorBridge) {
      this.attachedAnchorBridge = anchorBridge;
    }
    if (
      this.tourHostComponent &&
      this.tourHostComponent !== prevHost &&
      this.providerToUse &&
      (this.currentLocationSnapshot.ApplicationName ||
        this.currentLocationSnapshot.NavItemKey ||
        this.currentLocationSnapshot.EntityName)
    ) {
      void this.EvaluateProactiveTriggers();
    }
  }

  /** Syncs active session changes originated directly on `<mj-tour-host>` (e.g., presenter NextTour). */
  public SyncFromTourHostComponent(): void {
    const session = this.tourHostComponent?.ActiveSession ?? null;
    if (session === this.activeSessionSubject.getValue()) {
      return;
    }
    if (this.toolkit) {
      this.toolkit.SetActiveSession(session, this.tourHostComponent?.ActiveDirectorToken ?? undefined);
    } else {
      this.handleSessionChanged(session);
    }
  }

  private async awaitActiveStepTransitionIfNeeded(
    timeoutMs = TOUR_STEP_TRANSITION_SETTLE_TIMEOUT_MS,
  ): Promise<void> {
    // Allow any microtask-scheduled RequestNext() -> runTransition() to publish IsTransitioning = true.
    await Promise.resolve();
    const current = this.activeSessionViewSubject.getValue();
    if (!current || !current.IsTransitioning || current.Status !== 'In Progress') {
      return;
    }
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = (): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timeoutHandle);
        if (this.cancelTransitionWait === done) {
          this.cancelTransitionWait = null;
        }
        sub.unsubscribe();
        resolve();
      };
      this.cancelTransitionWait = done;
      const timeoutHandle = setTimeout(done, timeoutMs);
      const sub = this.ActiveSessionView$.subscribe((view) => {
        if (!view || !view.IsTransitioning || view.Status !== 'In Progress') {
          done();
        }
      });
    });
  }

  private syncActiveSessionGuideMode(mode: TourSessionGuideMode): void {
    const active = this.tourHostComponent?.ActiveSession ?? this.activeSessionSubject.getValue();
    if (!active) {
      return;
    }
    if (active.SessionView.GuideMode === mode && active.SessionView.DirectorType === mode) {
      return;
    }
    if (this.tourHostComponent?.ActiveSession) {
      const token = this.tourHostComponent.SetGuideMode(mode);
      if (this.toolkit) {
        this.toolkit.SetActiveSession(this.tourHostComponent.ActiveSession, token ?? undefined);
      }
      return;
    }
    const token = active.AttachDirector(mode);
    if (this.toolkit) {
      this.toolkit.SetActiveSession(active, token);
    }
  }

  private readonly anchorBridgeDelegate: ITourAnchorDomBridge = {
    ResolveAnchor: async (anchor: ITourAnchor, timeoutMs?: number): Promise<TourResolvedAnchorInfo> =>
      this.attachedAnchorBridge
        ? this.attachedAnchorBridge.ResolveAnchor(anchor, timeoutMs)
        : { Found: false, Resolution: 'Failed' },
    GetVisibleAnchors: (): TourVisibleAnchorInfo[] =>
      this.attachedAnchorBridge ? this.attachedAnchorBridge.GetVisibleAnchors() : [],
    HighlightAnchor: async (anchorKey: string, caption?: string) =>
      this.attachedAnchorBridge?.HighlightAnchor
        ? this.attachedAnchorBridge.HighlightAnchor(anchorKey, caption)
        : { Success: false, ErrorMessage: 'DOM anchor bridge is not attached.' },
    WaitForAnchorInteraction: async (
      anchor: ITourAnchor,
      interaction: 'click' | 'focus' | 'change' | 'input' | 'any',
      signal?: AbortSignal,
    ): Promise<boolean> =>
      this.attachedAnchorBridge?.WaitForAnchorInteraction
        ? this.attachedAnchorBridge.WaitForAnchorInteraction(anchor, interaction, signal)
        : false,
    GetFieldValue: (entityName: string | undefined, fieldName: string): unknown =>
      this.attachedAnchorBridge?.GetFieldValue
        ? this.attachedAnchorBridge.GetFieldValue(entityName, fieldName)
        : undefined,
  };

  public AttachAgentBridge(bridge: ITourHostAgentBridge): void {
    this.agentBridge = bridge;
    void this.ensureToolkitAndAttachBridge();
  }

  /** Lazily initializes `TourAgentToolkit` over `TourEngine` and the attached DOM anchor bridge. */
  public async EnsureToolkit(): Promise<TourAgentToolkit> {
    if (this.toolkit) {
      return this.toolkit;
    }
    const engine = this.tourEngine;
    if (this.providerToUse) {
      await engine.Config(false, this.providerToUse.CurrentUser, this.providerToUse).catch(() => undefined);
    }

    this.toolkit = new TourAgentToolkit({
      Host: this,
      DefinitionSource: engine,
      ProgressStore: engine,
      AnchorBridge: this.anchorBridgeDelegate,
      StartTour: (request) =>
        this.StartTour(request.TourKey, {
          Mode: request.Mode ?? (this.isRealtimeActive ? 'Voice' : undefined),
          LaunchSource: 'Agent',
          StartAtStepKey: request.StartAtStepKey,
        }),
      OnSessionChanged: (session) => this.handleSessionChanged(session),
    });
    return this.toolkit;
  }

  private async ensureToolkitAndAttachBridge(): Promise<void> {
    const bridge = this.agentBridge;
    if (!bridge) {
      return;
    }
    const toolkit = await this.EnsureToolkit();
    bridge.RegisterGlobalTools(toolkit.GetGlobalTools());
    await this.pushAgentContextSnapshot();
  }

  private handleSessionChanged(session: TourSession | null): void {
    if (session !== null && session === this.activeSessionSubject.getValue()) {
      return;
    }
    this.sessionViewSub?.unsubscribe();
    this.sessionViewSub = null;
    this.activeSessionSubject.next(session);

    if (!session) {
      this.simulatedRolesOverride = null;
      this.activeSessionViewSubject.next(null);
      this.agentBridge?.ClearSessionTools();
      void this.pushAgentContextSnapshot();
      return;
    }

    this.pendingOfferSubject.next(null);
    this.activeSessionViewSubject.next(session.SessionView);
    if (session.SessionView.Status === 'In Progress' && this.realtimeSession && this.isRealtimeActive) {
      this.realtimeSession.SetMinimized(true);
    }
    this.sessionViewSub = session.SessionView$.subscribe((view) => {
      this.activeSessionViewSubject.next(view);
      if (
        view.Status === 'Completed' ||
        view.Status === 'Dismissed' ||
        view.Status === 'Snoozed' ||
        view.Status === 'Abandoned' ||
        view.Status === 'Failed'
      ) {
        const isReplacement = this.replacingRunIds.has(view.RunID);
        const deferToStartHandler = this.inFlightStartTourCount > 0;
        if (
          view.Status === 'Dismissed' &&
          !isReplacement &&
          !deferToStartHandler &&
          !this.activeTourIsPreview &&
          this.lastDismissNotifiedRunId !== view.RunID
        ) {
          this.lastDismissNotifiedRunId = view.RunID;
          MJNotificationService.Instance.CreateSimpleNotification(
            TOUR_DISMISS_HINT_TOAST,
            'info',
            TOUR_DISMISS_HINT_DURATION_MS,
          );
        }
        if (!isReplacement && !deferToStartHandler) {
          this.activeTourIsPreview = false;
          this.simulatedRolesOverride = null;
          this.agentBridge?.ClearSessionTools();
          // On Completed, transfer ongoing call ownership to the normal call overlay so Sage delivers
          // its wrap-up and dismissing a *later* tour never hangs up a post-tour conversation.
          // On Dismissed/Snoozed/Abandoned/Failed, close a tour-launched session (even mid-connect)
          // so the microphone is never left open after the tour card disappears.
          if (view.Status === 'Completed') {
            this.voiceStartedByTour = false;
          } else if (this.voiceStartedByTour) {
            const shouldEnd = this.isRealtimeActive || this.voiceGuideConnectingSubject.getValue();
            this.voiceStartedByTour = false;
            if (shouldEnd) {
              void this.realtimeSession?.EndRealtimeSession('explicit');
            }
          }
        }
      } else if (this.toolkit) {
        this.agentBridge?.RegisterSessionTools(this.toolkit.GetSessionTools());
      }
      void this.pushAgentContextSnapshot();
    });

    if (this.toolkit) {
      this.agentBridge?.RegisterSessionTools(this.toolkit.GetSessionTools());
    }
    void this.pushAgentContextSnapshot();
  }

  private async pushAgentContextSnapshot(): Promise<void> {
    if (!this.agentBridge?.UpdateContextSnapshot || !this.toolkit) {
      return;
    }
    try {
      const snapshot: TourActiveContextSnapshot = await this.toolkit.BuildActiveTourContextSnapshot();
      this.agentBridge.UpdateContextSnapshot(snapshot);
    } catch {
      // Non-fatal: context snapshot updates are best-effort during boot
    }
  }

  /**
   * Starts a guided tour by `TourKey` (or an explicit `TourOverride` for Tour Studio preview).
   * Coalesces concurrent starts for the same `TourKey`, deduplicates agent re-starts of an
   * already-running tour, and preserves an active Sage voice call when switching tours.
   */
  public async StartTour(
    tourKey: string,
    options: ExplorerStartTourOptions = {},
  ): Promise<TourSession | null> {
    const normalizedKey = tourKey.trim().toLowerCase();
    if (!options.TourOverride && normalizedKey) {
      if (this.inFlightStartTour?.TourKey === normalizedKey) {
        return this.inFlightStartTour.Promise;
      }
      if (options.LaunchSource === 'Agent' && !options.StartAtStepKey) {
        const current = this.activeSessionSubject.getValue();
        if (
          current &&
          current.SessionView.Status === 'In Progress' &&
          current.Tour.TourKey.trim().toLowerCase() === normalizedKey
        ) {
          if (options.Mode) {
            const targetMode: TourSessionGuideMode =
              !this.IsVoiceGuideAvailable && (options.Mode === 'Voice' || options.Mode === 'Chat')
                ? 'Visual'
                : options.Mode;
            this.syncActiveSessionGuideMode(targetMode);
            this.syncRealtimeSessionOnTourStart(targetMode);
          }
          return current;
        }
      }
    }

    const run = this.executeStartTour(tourKey, options);
    if (!options.TourOverride && normalizedKey) {
      this.inFlightStartTour = { TourKey: normalizedKey, Promise: run };
      try {
        return await run;
      } finally {
        if (this.inFlightStartTour?.Promise === run) {
          this.inFlightStartTour = null;
        }
      }
    }
    return run;
  }

  private async executeStartTour(
    tourKey: string,
    options: ExplorerStartTourOptions,
  ): Promise<TourSession | null> {
    const engine = this.tourEngine;
    if (this.providerToUse) {
      await engine.Config(false, this.providerToUse.CurrentUser, this.providerToUse).catch(() => undefined);
    }
    const toolkit = await this.EnsureToolkit();

    const location = this.GetCurrentLocation();
    let tour: TourDefinition | null = options.TourOverride ?? null;
    if (!tour) {
      tour =
        (await engine.GetTourByKey?.(tourKey)) ??
        (await engine.GetTours(location)).find((t) => t.TourKey === tourKey) ??
        null;
    }
    if (!tour) {
      return null;
    }

    if (!options.TourOverride && tour.StartLocation?.RequireOpenRecord && !location.RecordId) {
      const openedFallback = await this.tryOpenFallbackRecord(tour);
      if (!openedFallback) {
        MJNotificationService.Instance.CreateSimpleNotification(
          'Open any record to start this tour.',
          'info',
          4000,
        );
        return null;
      }
    }

    this.activeTourIsPreview = Boolean(options.TourOverride);

    const prefs = this.GetPreferences();
    this.pendingOfferSubject.next(null);
    const rawPreferredMode: TourSessionGuideMode =
      options.Mode ??
      (tour.DefaultGuideMode === 'Chat' || tour.DefaultGuideMode === 'Voice' || tour.DefaultGuideMode === 'Visual'
        ? tour.DefaultGuideMode
        : prefs.PreferredGuideMode === 'Chat' || prefs.PreferredGuideMode === 'Voice'
          ? prefs.PreferredGuideMode
          : 'Visual');
    const preferredMode: TourSessionGuideMode =
      !this.IsVoiceGuideAvailable && (rawPreferredMode === 'Voice' || rawPreferredMode === 'Chat')
        ? 'Visual'
        : rawPreferredMode;

    if (this.tourHostComponent) {
      this.simulatedRolesOverride = options.SimulatedRoles ?? null;
      const eligibleTours = await this.GetEligibleTours(false);
      const priorRunId =
        this.activeSessionSubject.getValue()?.RunID ??
        this.tourHostComponent.ActiveSession?.RunID ??
        null;
      if (priorRunId) {
        this.replacingRunIds.add(priorRunId);
      }
      this.inFlightStartTourCount += 1;
      let started = false;
      try {
        started = await this.tourHostComponent.Start(tour, {
          GuideMode: preferredMode,
          LaunchSource: options.LaunchSource ?? 'Launcher',
          StartAtStepKey: options.StartAtStepKey,
          EntityEvents$: this.entityEventsSubject.asObservable(),
          EligibleTourKeys: new Set(eligibleTours.map((e) => e.Tour.TourKey)),
        });
      } finally {
        this.inFlightStartTourCount = Math.max(0, this.inFlightStartTourCount - 1);
        if (priorRunId) {
          this.replacingRunIds.delete(priorRunId);
        }
      }
      const session = this.tourHostComponent.ActiveSession;
      if (!started || !session) {
        this.handleFailedTourStartCleanup(options.LaunchSource);
        return null;
      }
      toolkit.SetActiveSession(session, this.tourHostComponent.ActiveDirectorToken ?? undefined);
      this.handleSessionChanged(session);
      if (session.SessionView.Status === 'Completed') {
        this.activeTourIsPreview = false;
        this.simulatedRolesOverride = null;
        this.voiceStartedByTour = false;
        this.agentBridge?.ClearSessionTools();
      } else {
        this.syncRealtimeSessionOnTourStart(preferredMode);
      }
      return session;
    }

    const priorSession = this.activeSessionSubject.getValue();
    if (priorSession && priorSession.SessionView.Status === 'In Progress') {
      this.replacingRunIds.add(priorSession.RunID);
      try {
        await priorSession.Dismiss('replaced');
      } finally {
        this.replacingRunIds.delete(priorSession.RunID);
      }
    }

    const hostForSession: ITourHost = options.SimulatedRoles
      ? this.createSimulatedRoleHost(options.SimulatedRoles)
      : this;

    const session = new TourSession({
      Tour: tour,
      Host: hostForSession,
      ProgressStore: engine,
      AnchorBridge: this.anchorBridgeDelegate,
      GuideMode: preferredMode,
      LaunchSource: options.LaunchSource ?? 'Launcher',
      InitialStepKey: options.StartAtStepKey,
      Locale: prefs.Locale,
      EntityEvents$: this.entityEventsSubject.asObservable(),
    });

    const directorToken = session.AttachDirector(preferredMode);
    const started = await session.Start();
    if (!started) {
      this.handleFailedTourStartCleanup(options.LaunchSource);
      return null;
    }

    toolkit.SetActiveSession(session, directorToken);
    this.syncRealtimeSessionOnTourStart(preferredMode);
    return session;
  }

  private handleFailedTourStartCleanup(launchSource?: TourLaunchSource): void {
    this.activeTourIsPreview = false;
    this.simulatedRolesOverride = null;
    if (!this.isTourInProgress()) {
      this.agentBridge?.ClearSessionTools();
      if (this.voiceStartedByTour) {
        // When an agent-triggered tour switch fails, transfer the call to the normal overlay
        // so Sage can explain why the next tour could not start; for non-agent switches, end
        // the tour-launched call so the microphone is not left open with no tour card.
        const shouldEnd =
          launchSource !== 'Agent' &&
          (this.isRealtimeActive || this.voiceGuideConnectingSubject.getValue());
        this.voiceStartedByTour = false;
        if (shouldEnd) {
          void this.realtimeSession?.EndRealtimeSession('explicit');
        }
      }
    }
  }

  private syncRealtimeSessionOnTourStart(preferredMode: TourSessionGuideMode): void {
    if (!this.realtimeSession) {
      return;
    }
    if (this.isRealtimeActive) {
      this.realtimeSession.SetMinimized(true);
    } else if (preferredMode === 'Voice') {
      void this.RequestVoiceGuide(true);
    }
  }

  public async PauseActiveTour(): Promise<void> {
    if (this.tourHostComponent?.ActiveSession) {
      await this.tourHostComponent.Pause();
      return;
    }
    await this.activeSessionSubject.getValue()?.Pause();
  }

  public async ResumeActiveTour(): Promise<void> {
    if (this.tourHostComponent?.ActiveSession) {
      await this.tourHostComponent.Resume();
      return;
    }
    await this.activeSessionSubject.getValue()?.Resume();
  }

  public async StopActiveTour(reason?: string): Promise<void> {
    if (this.tourHostComponent?.ActiveSession) {
      await this.tourHostComponent.Stop(reason);
      this.toolkit?.SetActiveSession(null);
      return;
    }
    const session = this.activeSessionSubject.getValue();
    if (!session) {
      return;
    }
    await session.Dismiss(reason);
    this.toolkit?.SetActiveSession(null);
  }

  /** Returns eligible tours for the current location (or all eligible active tours). */
  public async GetEligibleTours(
    forCurrentLocation = true,
  ): Promise<Array<{ Tour: TourDefinition; RecommendedPrerequisites?: string[] }>> {
    if (!this.providerToUse) {
      return [];
    }
    const engine = this.tourEngine;
    await engine.Config(false, this.providerToUse.CurrentUser, this.providerToUse).catch(() => undefined);

    const location = this.GetCurrentLocation();
    const tours = await engine.GetTours(location);
    const runs = await engine.GetRuns();

    const ranked = this.eligibilityEvaluator.RankEligibleTours(tours, {
      Host: this,
      Location: location,
      Principal: this.Principal,
      Runs: runs,
      RequestedExplicitly: true,
    });

    const filtered = forCurrentLocation
      ? ranked.filter(({ Tour }) => this.matchesLocation(Tour, location))
      : ranked;

    return filtered.map(({ Tour, Result }) => ({
      Tour,
      RecommendedPrerequisites: Result.RecommendedPrerequisites,
    }));
  }

  /** Returns cached/persisted tour runs for the current user. */
  public async GetRuns(): Promise<TourRunRecord[]> {
    if (!this.providerToUse) {
      return [];
    }
    const engine = this.tourEngine;
    await engine.Config(false, this.providerToUse.CurrentUser, this.providerToUse).catch(() => undefined);
    return engine.GetRuns();
  }

  /**
   * Returns all eligible active tours grouped by application name (active app first,
   * then `'Core Workspace'`, then alphabetical), annotated with `Completed` / `InProgress`.
   */
  public async GetAllToursByApplication(): Promise<ExplorerAppTourGroup[]> {
    const [eligible, runs] = await Promise.all([
      this.GetEligibleTours(false),
      this.GetRuns(),
    ]);

    const completedAtByTourKey = new Map<string, string>();
    const inProgressKeys = new Set<string>();
    for (const run of runs) {
      if (run.Status === 'Completed') {
        const existingAt = completedAtByTourKey.get(run.TourKey);
        const nextAt = run.CompletedAt ?? '';
        if (!existingAt || nextAt > existingAt) {
          completedAtByTourKey.set(run.TourKey, nextAt);
        }
      } else if (run.Status === 'In Progress') {
        inProgressKeys.add(run.TourKey);
      }
    }

    const groupsMap = new Map<string, ExplorerAppTourGroup['Tours']>();
    for (const { Tour } of eligible) {
      const appName = Tour.ApplicationName || Tour.StartLocation?.ApplicationName || 'Core Workspace';
      const completed = completedAtByTourKey.has(Tour.TourKey);
      const completedAtRaw = completedAtByTourKey.get(Tour.TourKey);
      const inProgress = !completed && inProgressKeys.has(Tour.TourKey);

      const list = groupsMap.get(appName) ?? [];
      list.push({
        Tour,
        Completed: completed,
        InProgress: inProgress,
        CompletedAt: completedAtRaw ? completedAtRaw : undefined,
      });
      groupsMap.set(appName, list);
    }

    const activeAppName = (this.currentLocationSnapshot.ApplicationName ?? '').trim().toLowerCase();
    return Array.from(groupsMap.entries())
      .map(([ApplicationName, Tours]) => ({ ApplicationName, Tours }))
      .sort((a, b) => {
        const aIsActive = activeAppName.length > 0 && a.ApplicationName.toLowerCase() === activeAppName;
        const bIsActive = activeAppName.length > 0 && b.ApplicationName.toLowerCase() === activeAppName;
        if (aIsActive !== bIsActive) {
          return aIsActive ? -1 : 1;
        }
        const aIsCore = a.ApplicationName === 'Core Workspace';
        const bIsCore = b.ApplicationName === 'Core Workspace';
        if (aIsCore !== bIsCore) {
          return aIsCore ? -1 : 1;
        }
        return a.ApplicationName.localeCompare(b.ApplicationName);
      });
  }

  /**
   * Computes per-user learning path completion progress from `TourEngine`'s cached
   * learning paths, active eligible tours, and merged persisted + optimistic user runs.
   * Applies both path-level (`ApplicationID` / `AudienceFilter`) and tour-level
   * (`TourEligibilityEvaluator`) filtering so admin, developer, and uninstalled-app
   * paths never leak to regular users.
   */
  public async GetLearningPathSummaries(): Promise<ExplorerLearningPathSummary[]> {
    const md = this.providerToUse;
    if (!md) {
      return [];
    }
    const engine = this.tourEngine;
    await engine.Config(false, md.CurrentUser, md).catch(() => undefined);

    const [eligibleTours, runs] = await Promise.all([
      this.GetEligibleTours(false),
      this.GetRuns(),
    ]);

    const eligibleTourById = IndexByUUID(
      eligibleTours.map((entry) => entry.Tour),
      (t) => t.ID,
    );
    const paths = engine.LearningPaths
      .filter((lp) => lp.Status === 'Active' && this.isLearningPathEligible(lp))
      .sort((a, b) => a.Name.localeCompare(b.Name));
    const pathTours = engine.LearningPathTours;

    const completedTourIds = new UUIDSet();
    const inProgressTourIds = new UUIDSet();
    const completedTourKeys = new Set<string>();
    const inProgressTourKeys = new Set<string>();

    for (const r of runs) {
      const normalizedKey = r.TourKey?.trim().toLowerCase();
      if (r.Status === 'Completed') {
        if (r.TourID) {
          completedTourIds.Add(r.TourID);
        }
        if (normalizedKey) {
          completedTourKeys.add(normalizedKey);
        }
      } else if (r.Status === 'In Progress') {
        if (r.TourID) {
          inProgressTourIds.Add(r.TourID);
        }
        if (normalizedKey) {
          inProgressTourKeys.add(normalizedKey);
        }
      }
    }

    const pathToursByPathId = GroupByUUID(pathTours, (pt) => pt.TourLearningPathID);
    const summaries: ExplorerLearningPathSummary[] = [];
    for (const lp of paths) {
      const sourceMembers: readonly MJTourLearningPathTourLinkEntity[] = lp.LearningPathTours?.IsAvailable
        ? lp.LearningPathTours.Items
        : (pathToursByPathId.Get(lp.ID) ?? []);
      const members = [...sourceMembers]
        .sort((a, b) => a.Sequence - b.Sequence);

      const resolvedTours: ExplorerLearningPathSummary['Tours'] = [];
      for (const m of members) {
        const tourDef = eligibleTourById.Get(m.TourID);
        if (!tourDef) {
          continue;
        }
        const tourKeyLower = tourDef.TourKey.trim().toLowerCase();
        const isCompleted = completedTourIds.Has(tourDef.ID) || completedTourKeys.has(tourKeyLower);
        const isInProgress = !isCompleted && (inProgressTourIds.Has(tourDef.ID) || inProgressTourKeys.has(tourKeyLower));
        resolvedTours.push({
          TourKey: tourDef.TourKey,
          Name: tourDef.Name,
          Description: tourDef.Description ?? '',
          EstimatedMinutes: tourDef.EstimatedMinutes ?? undefined,
          Sequence: m.Sequence,
          IsRequired: m.IsRequired,
          Completed: isCompleted,
          InProgress: isInProgress,
        });
      }

      if (resolvedTours.length === 0) {
        continue;
      }

      const completedCount = resolvedTours.filter((t) => t.Completed).length;
      const requiredTours = resolvedTours.filter((t) => t.IsRequired);
      const requiredCompletedCount = requiredTours.filter((t) => t.Completed).length;
      const nextTour =
        requiredTours.find((t) => !t.Completed) ??
        resolvedTours.find((t) => !t.Completed) ??
        null;

      summaries.push({
        Path: {
          ID: lp.ID,
          PathKey: lp.PathKey,
          Name: lp.Name,
          Description: lp.Description ?? undefined,
          ApplicationName: lp.Application ?? null,
          Status: lp.Status,
          Tours: resolvedTours.map((t) => ({
            TourKey: t.TourKey,
            Sequence: t.Sequence,
            IsRequired: t.IsRequired,
          })),
        },
        TotalCount: resolvedTours.length,
        CompletedCount: completedCount,
        RequiredTotalCount: requiredTours.length,
        RequiredCompletedCount: requiredCompletedCount,
        PercentComplete: Math.round((completedCount / resolvedTours.length) * 100),
        NextTourKey: nextTour?.TourKey ?? null,
        NextTourName: nextTour?.Name ?? null,
        Tours: resolvedTours,
      });
    }

    return summaries;
  }

  /** Returns `true` when `UserInfoEngine` has finished loading and any pending cold-boot cache is hydrated. */
  public IsPreferencesLoaded(): boolean {
    const md = this.providerToUse;
    if (!md) {
      return false;
    }
    const engine = UserInfoEngine.GetProviderInstance<UserInfoEngine>(md, UserInfoEngine) as UserInfoEngine;
    if (!engine.Loaded) {
      return false;
    }
    const userId = (md.CurrentUser?.ID ?? '').trim().toLowerCase();
    const pending = this.getPendingPrefCache(md, userId);
    return !pending || pending.Hydrated;
  }

  /**
   * Ensures `UserInfoEngine` is loaded for the active user and returns the latest
   * persisted `TourPreferences`, publishing them to `Preferences$`.
   */
  public async EnsurePreferencesLoaded(): Promise<TourPreferences> {
    if (this.syncActiveContext()) {
      this.preferencesSubject.next(this.GetPreferences());
    }
    const md = this.providerToUse;
    if (!md) {
      const defaults = this.clonePreferences(DEFAULT_TOUR_PREFERENCES);
      this.preferencesSubject.next(defaults);
      return defaults;
    }
    const userId = (md.CurrentUser?.ID ?? '').trim().toLowerCase();
    const loaded = await this.ensureUserInfoLoaded(md);
    if (this.providerToUse !== md || (md.CurrentUser?.ID ?? '').trim().toLowerCase() !== userId) {
      if (this.syncActiveContext()) {
        this.preferencesSubject.next(this.GetPreferences());
      }
      return this.GetPreferences();
    }
    const prefs = this.GetPreferences();
    if (loaded) {
      this.clearSuppressedPendingOffer(prefs);
      this.preferencesSubject.next(prefs);
    }
    return prefs;
  }

  /** Reads per-user tour preferences from `UserInfoEngine` (`mj.tours.preferences.v1`). */
  public GetPreferences(): TourPreferences {
    const contextChanged = this.syncActiveContext();
    const prefs = this.readCurrentContextPreferences();
    if (contextChanged) {
      this.preferencesSubject.next(this.clonePreferences(prefs));
    }
    return prefs;
  }

  private readCurrentContextPreferences(): TourPreferences {
    const ctx = this.getCurrentPrefContext();
    if (!ctx) {
      return this.clonePreferences(DEFAULT_TOUR_PREFERENCES);
    }
    const pending = this.getPendingPrefCache(ctx.Provider, ctx.UserId);
    if (pending) {
      return this.clonePreferences(pending.Prefs);
    }
    const engine = UserInfoEngine.GetProviderInstance<UserInfoEngine>(ctx.Provider, UserInfoEngine) as UserInfoEngine;
    return this.readPersistedPreferences(engine);
  }

  /** Persists per-user tour preferences immediately via `UserInfoEngine.SetSetting`. */
  public SavePreferences(prefs: TourPreferences): void {
    this.savePreferencesInternal(prefs, false);
  }

  private savePreferencesInternal(prefs: TourPreferences, forceClearDismissed: boolean): void {
    this.syncActiveContext();
    const normalized = this.clonePreferences(prefs);
    this.clearSuppressedPendingOffer(normalized);

    const ctx = this.getCurrentPrefContext();
    if (!ctx) {
      this.preferencesSubject.next(normalized);
      return;
    }

    const engine = UserInfoEngine.GetProviderInstance<UserInfoEngine>(ctx.Provider, UserInfoEngine) as UserInfoEngine;
    const existingCache = this.getPendingPrefCache(ctx.Provider, ctx.UserId);
    const baseline = this.readCurrentContextPreferences();
    const requiresColdMerge = !engine.Loaded || (existingCache !== undefined && !existingCache.Hydrated);
    const coldPatch = requiresColdMerge
      ? this.computeColdPreferencePatch(baseline, normalized, forceClearDismissed)
      : null;
    const combinedColdPatch = requiresColdMerge
      ? this.mergeColdPatches(existingCache?.PendingColdPatch, coldPatch!)
      : undefined;

    const writeSeq = ++this.prefWriteSeq;
    this.setPendingPrefCache(ctx.Provider, ctx.UserId, {
      Prefs: normalized,
      WriteSeq: writeSeq,
      Hydrated: !requiresColdMerge,
      PendingColdPatch: combinedColdPatch,
    });

    // Enqueue before notifying synchronous subscribers so re-entrant SavePreferences calls
    // always serialize strictly after this write.
    this.enqueuePreferencePersist(
      ctx.Provider,
      ctx.UserId,
      ctx.CurrentUser,
      normalized,
      coldPatch,
      writeSeq,
    );
    this.preferencesSubject.next(this.clonePreferences(normalized));
  }

  private syncActiveContext(): boolean {
    const md = this.providerToUse ?? null;
    const userId = (md?.CurrentUser?.ID ?? '').trim().toLowerCase();
    if (this.activeContextProvider === md && this.activeContextUserId === userId) {
      return false;
    }
    this.activeContextProvider = md;
    this.activeContextUserId = userId;
    this.toolkit = null;
    this.pendingProactiveEvalArgs = undefined;
    this.activeUserOfferKeys.clear();
    this.triggerCoordinator.ResetSessionBudget();
    this.pendingOfferSubject.next(null);
    return true;
  }

  private readPersistedPreferences(engine: UserInfoEngine): TourPreferences {
    const raw = engine.GetSetting(TOUR_PREFERENCES_SETTING_KEY);
    if (!raw) {
      return this.clonePreferences(DEFAULT_TOUR_PREFERENCES);
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return this.clonePreferences(DEFAULT_TOUR_PREFERENCES);
      }
      const record = parsed as Partial<TourPreferences>;
      return this.clonePreferences({
        OffersEnabled: typeof record.OffersEnabled === 'boolean' ? record.OffersEnabled : DEFAULT_TOUR_PREFERENCES.OffersEnabled,
        PreferredGuideMode: this.parseGuideMode(record.PreferredGuideMode),
        PreferredVoice: typeof record.PreferredVoice === 'string' ? record.PreferredVoice : undefined,
        Pace: record.Pace === 'slow' || record.Pace === 'normal' || record.Pace === 'fast' ? record.Pace : undefined,
        ShowBeacons: typeof record.ShowBeacons === 'boolean' ? record.ShowBeacons : DEFAULT_TOUR_PREFERENCES.ShowBeacons,
        Locale: typeof record.Locale === 'string' ? record.Locale : undefined,
        DismissedTourKeys: NormalizeDismissedTourKeys(record.DismissedTourKeys),
      });
    } catch {
      return this.clonePreferences(DEFAULT_TOUR_PREFERENCES);
    }
  }

  private computeColdPreferencePatch(
    baseline: TourPreferences,
    next: TourPreferences,
    forceClearDismissed: boolean,
  ): {
    OffersEnabled?: boolean;
    ShowBeacons?: boolean;
    PreferredGuideMode?: TourGuideMode;
    PreferredVoice?: string | null;
    Pace?: TourPreferences['Pace'] | null;
    Locale?: string | null;
    AddedDismissedKeys: string[];
    RemovedDismissedKeys: string[];
    ClearDismissed: boolean;
  } {
    const baselineDismissed = new Set(
      (baseline.DismissedTourKeys ?? []).map((k) => k.trim().toLowerCase()),
    );
    const nextDismissed = new Set(
      (next.DismissedTourKeys ?? []).map((k) => k.trim().toLowerCase()),
    );
    const addedDismissedKeys = (next.DismissedTourKeys ?? []).filter(
      (k) => !baselineDismissed.has(k.trim().toLowerCase()),
    );
    const removedDismissedKeys = (baseline.DismissedTourKeys ?? []).filter(
      (k) => !nextDismissed.has(k.trim().toLowerCase()),
    );

    return {
      ...(next.OffersEnabled !== baseline.OffersEnabled ? { OffersEnabled: next.OffersEnabled } : {}),
      ...(next.ShowBeacons !== baseline.ShowBeacons ? { ShowBeacons: next.ShowBeacons } : {}),
      ...(next.PreferredGuideMode !== baseline.PreferredGuideMode
        ? { PreferredGuideMode: next.PreferredGuideMode }
        : {}),
      ...(next.PreferredVoice !== baseline.PreferredVoice
        ? { PreferredVoice: next.PreferredVoice ?? null }
        : {}),
      ...(next.Pace !== baseline.Pace ? { Pace: next.Pace ?? null } : {}),
      ...(next.Locale !== baseline.Locale ? { Locale: next.Locale ?? null } : {}),
      AddedDismissedKeys: addedDismissedKeys,
      RemovedDismissedKeys: removedDismissedKeys,
      ClearDismissed: forceClearDismissed,
    };
  }

  private applyColdPreferencePatch(
    hydrated: TourPreferences,
    patch: ReturnType<ExplorerTourHost['computeColdPreferencePatch']>,
  ): TourPreferences {
    const merged: TourPreferences = { ...hydrated };
    if (patch.OffersEnabled !== undefined) {
      merged.OffersEnabled = patch.OffersEnabled;
    }
    if (patch.ShowBeacons !== undefined) {
      merged.ShowBeacons = patch.ShowBeacons;
    }
    if (patch.PreferredGuideMode !== undefined) {
      merged.PreferredGuideMode = patch.PreferredGuideMode;
    }
    if (patch.PreferredVoice !== undefined) {
      merged.PreferredVoice = patch.PreferredVoice ?? undefined;
    }
    if (patch.Pace !== undefined) {
      merged.Pace = patch.Pace ?? undefined;
    }
    if (patch.Locale !== undefined) {
      merged.Locale = patch.Locale ?? undefined;
    }
    if (patch.ClearDismissed) {
      const addedAfterClear = NormalizeDismissedTourKeys(patch.AddedDismissedKeys);
      if (addedAfterClear.length > 0) {
        merged.DismissedTourKeys = addedAfterClear;
      } else {
        delete merged.DismissedTourKeys;
      }
    } else {
      const removed = new Set(patch.RemovedDismissedKeys.map((k) => k.trim().toLowerCase()));
      const kept = (hydrated.DismissedTourKeys ?? []).filter(
        (k) => !removed.has(k.trim().toLowerCase()),
      );
      merged.DismissedTourKeys = NormalizeDismissedTourKeys([
        ...kept,
        ...patch.AddedDismissedKeys,
      ]);
    }
    return this.clonePreferences(merged);
  }

  private mergeColdPatches(
    earlier: ReturnType<ExplorerTourHost['computeColdPreferencePatch']> | undefined,
    later: ReturnType<ExplorerTourHost['computeColdPreferencePatch']>,
  ): ReturnType<ExplorerTourHost['computeColdPreferencePatch']> {
    if (!earlier) {
      return later;
    }
    if (later.ClearDismissed) {
      return {
        ...earlier,
        ...later,
        AddedDismissedKeys: later.AddedDismissedKeys,
        RemovedDismissedKeys: [],
        ClearDismissed: true,
      };
    }
    const laterRemoved = new Set(later.RemovedDismissedKeys.map((k) => k.trim().toLowerCase()));
    const laterAdded = new Set(later.AddedDismissedKeys.map((k) => k.trim().toLowerCase()));
    const mergedAdded = NormalizeDismissedTourKeys([
      ...earlier.AddedDismissedKeys.filter((k) => !laterRemoved.has(k.trim().toLowerCase())),
      ...later.AddedDismissedKeys,
    ]);
    const mergedRemoved = NormalizeDismissedTourKeys([
      ...earlier.RemovedDismissedKeys.filter((k) => !laterAdded.has(k.trim().toLowerCase())),
      ...later.RemovedDismissedKeys,
    ]);
    return {
      ...earlier,
      ...later,
      AddedDismissedKeys: mergedAdded,
      RemovedDismissedKeys: mergedRemoved,
      ClearDismissed: earlier.ClearDismissed,
    };
  }

  private getPendingPrefCache(
    provider: IMetadataProvider,
    userId: string,
  ):
    | {
        Prefs: TourPreferences;
        WriteSeq: number;
        Hydrated: boolean;
        PendingColdPatch?: ReturnType<ExplorerTourHost['computeColdPreferencePatch']>;
      }
    | undefined {
    return this.pendingPrefCaches.get(provider)?.get(userId);
  }

  private setPendingPrefCache(
    provider: IMetadataProvider,
    userId: string,
    entry: {
      Prefs: TourPreferences;
      WriteSeq: number;
      Hydrated: boolean;
      PendingColdPatch?: ReturnType<ExplorerTourHost['computeColdPreferencePatch']>;
    },
  ): void {
    let byUser = this.pendingPrefCaches.get(provider);
    if (!byUser) {
      byUser = new Map();
      this.pendingPrefCaches.set(provider, byUser);
    }
    byUser.set(userId, entry);
  }

  private deletePendingPrefCacheIfSeq(
    provider: IMetadataProvider,
    userId: string,
    writeSeq: number,
  ): boolean {
    const byUser = this.pendingPrefCaches.get(provider);
    const current = byUser?.get(userId);
    if (!current || current.WriteSeq !== writeSeq) {
      return false;
    }
    byUser!.delete(userId);
    if (byUser!.size === 0) {
      this.pendingPrefCaches.delete(provider);
    }
    return true;
  }

  private enqueuePreferencePersist(
    provider: IMetadataProvider,
    userId: string,
    currentUser: IMetadataProvider['CurrentUser'],
    prefs: TourPreferences,
    coldPatch: ReturnType<ExplorerTourHost['computeColdPreferencePatch']> | null,
    writeSeq: number,
  ): void {
    let byUser = this.prefSaveQueues.get(provider);
    if (!byUser) {
      byUser = new Map<string, Promise<void>>();
      this.prefSaveQueues.set(provider, byUser);
    }
    const existing = byUser.get(userId);
    const run = (): Promise<void> =>
      this.persistPreferences(provider, userId, currentUser, prefs, coldPatch, writeSeq);
    const next = existing ? existing.then(run, run) : run();
    byUser.set(userId, next);
    void next.finally(() => {
      const currentMap = this.prefSaveQueues.get(provider);
      if (currentMap?.get(userId) === next) {
        currentMap.delete(userId);
        if (currentMap.size === 0) {
          this.prefSaveQueues.delete(provider);
        }
      }
    });
  }

  private getCurrentPrefContext(): {
    Provider: IMetadataProvider;
    UserId: string;
    CurrentUser: IMetadataProvider['CurrentUser'];
  } | null {
    const md = this.providerToUse;
    if (!md) {
      return null;
    }
    return {
      Provider: md,
      UserId: (md.CurrentUser?.ID ?? '').trim().toLowerCase(),
      CurrentUser: md.CurrentUser,
    };
  }

  private parseGuideMode(mode: unknown): TourGuideMode {
    if (mode === 'Visual' || mode === 'Chat' || mode === 'Voice' || mode === 'User Choice') {
      return mode;
    }
    return DEFAULT_TOUR_PREFERENCES.PreferredGuideMode;
  }

  private clonePreferences(prefs: TourPreferences): TourPreferences {
    const dismissed = NormalizeDismissedTourKeys(prefs.DismissedTourKeys);
    const cloned: TourPreferences = {
      OffersEnabled: prefs.OffersEnabled,
      PreferredGuideMode: this.parseGuideMode(prefs.PreferredGuideMode),
      ShowBeacons: prefs.ShowBeacons,
    };
    if (prefs.PreferredVoice !== undefined) {
      cloned.PreferredVoice = prefs.PreferredVoice;
    }
    if (prefs.Pace !== undefined) {
      cloned.Pace = prefs.Pace;
    }
    if (prefs.Locale !== undefined) {
      cloned.Locale = prefs.Locale;
    }
    if (dismissed.length > 0) {
      cloned.DismissedTourKeys = dismissed;
    }
    return cloned;
  }

  private clearSuppressedPendingOffer(prefs: TourPreferences): void {
    const pending = this.pendingOfferSubject.getValue();
    if (!pending) {
      return;
    }
    const isBeacon = pending.Delivery === 'Beacon';
    const suppressedByToggle =
      (!prefs.OffersEnabled && !isBeacon) ||
      (!prefs.ShowBeacons && isBeacon);
    const pendingKey = pending.TourKey.trim().toLowerCase();
    const suppressedByDismissal = (prefs.DismissedTourKeys ?? []).some(
      (k) => k.trim().toLowerCase() === pendingKey,
    );
    if (suppressedByToggle || suppressedByDismissal) {
      this.pendingOfferSubject.next(null);
    }
  }

  private async ensureUserInfoLoaded(md: IMetadataProvider): Promise<boolean> {
    const engine = UserInfoEngine.GetProviderInstance<UserInfoEngine>(md, UserInfoEngine) as UserInfoEngine;
    try {
      await engine.Config(false, md.CurrentUser, md);
    } catch (error) {
      LogError(
        `ExplorerTourHost: Failed to configure UserInfoEngine before reading tour preferences: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return false;
    }
    return Boolean(engine.Loaded);
  }

  private isSameProviderUser(provider: IMetadataProvider, userId: string): boolean {
    return (provider.CurrentUser?.ID ?? '').trim().toLowerCase() === userId;
  }

  private isActivePrefContext(provider: IMetadataProvider, userId: string): boolean {
    return this.providerToUse === provider && this.isSameProviderUser(provider, userId);
  }

  private async persistPreferences(
    provider: IMetadataProvider,
    userId: string,
    currentUser: IMetadataProvider['CurrentUser'],
    prefs: TourPreferences,
    coldPatch: ReturnType<ExplorerTourHost['computeColdPreferencePatch']> | null,
    writeSeq: number,
  ): Promise<void> {
    if (!this.isSameProviderUser(provider, userId)) {
      this.deletePendingPrefCacheIfSeq(provider, userId, writeSeq);
      return;
    }

    const engine = UserInfoEngine.GetProviderInstance<UserInfoEngine>(provider, UserInfoEngine) as UserInfoEngine;
    try {
      if (!engine.Loaded) {
        const loaded = await this.ensureUserInfoLoaded(provider);
        if (!loaded) {
          LogError('ExplorerTourHost.SavePreferences: Unable to load UserInfoEngine before saving preferences.');
          this.retirePrefCache(provider, userId, writeSeq, true);
          return;
        }
      }

      if (!this.isSameProviderUser(provider, userId)) {
        this.deletePendingPrefCacheIfSeq(provider, userId, writeSeq);
        return;
      }

      const hydratedPersisted = coldPatch ? this.readPersistedPreferences(engine) : null;
      const prefsToPersist = coldPatch
        ? this.applyColdPreferencePatch(hydratedPersisted!, coldPatch)
        : prefs;

      if (coldPatch && hydratedPersisted) {
        const latestCache = this.getPendingPrefCache(provider, userId);
        if (latestCache && !latestCache.Hydrated) {
          const rebasedLatest =
            latestCache.WriteSeq === writeSeq
              ? prefsToPersist
              : this.applyColdPreferencePatch(
                  hydratedPersisted,
                  latestCache.PendingColdPatch ?? coldPatch,
                );
          this.setPendingPrefCache(provider, userId, {
            Prefs: rebasedLatest,
            WriteSeq: latestCache.WriteSeq,
            Hydrated: true,
          });
          if (this.isActivePrefContext(provider, userId)) {
            this.clearSuppressedPendingOffer(rebasedLatest);
            this.preferencesSubject.next(this.clonePreferences(rebasedLatest));
          }
        }
      }

      const saved = await engine.SetSetting(
        TOUR_PREFERENCES_SETTING_KEY,
        JSON.stringify(prefsToPersist),
        currentUser,
      );
      if (!saved) {
        LogError('ExplorerTourHost.SavePreferences: UserInfoEngine.SetSetting returned false.');
        this.retirePrefCache(provider, userId, writeSeq, true);
        return;
      }

      this.retirePrefCache(provider, userId, writeSeq, true);
    } catch (error) {
      LogError(
        `ExplorerTourHost.SavePreferences: Failed to persist tour preferences: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      this.retirePrefCache(provider, userId, writeSeq, true);
    }
  }

  private retirePrefCache(
    provider: IMetadataProvider,
    userId: string,
    writeSeq: number,
    emitOnActive: boolean,
  ): void {
    const removed = this.deletePendingPrefCacheIfSeq(provider, userId, writeSeq);
    if (removed && emitOnActive && this.isActivePrefContext(provider, userId)) {
      const currentPrefs = this.GetPreferences();
      this.clearSuppressedPendingOffer(currentPrefs);
      this.preferencesSubject.next(currentPrefs);
    }
  }

  private isLearningPathEligible(lp: MJTourLearningPathEntity): boolean {
    if (lp.ApplicationID || lp.Application) {
      const allApps = this.appManager?.GetAllApps();
      if (allApps) {
        const matchesApp = allApps.some(
          (a) =>
            (Boolean(lp.ApplicationID) && UUIDsEqual(a.ID, lp.ApplicationID)) ||
            (Boolean(lp.Application) && a.Name.toLowerCase() === lp.Application!.toLowerCase()),
        );
        if (!matchesApp) {
          return false;
        }
      }
    }

    if (lp.AudienceFilter && lp.AudienceFilter.trim().length > 0) {
      const principal = this.Principal;
      const evalCtx: Record<string, unknown> = {
        principal,
        user:
          principal.Kind === 'MJUser'
            ? { UserId: principal.UserId, Roles: principal.Roles }
            : { Kind: principal.Kind },
        location: this.GetCurrentLocation(),
      };
      const res = EvaluateTourCondition(lp.AudienceFilter, evalCtx);
      if (!res.Success || !res.Value) {
        return false;
      }
    }

    return true;
  }

  private async tryOpenFallbackRecord(tour: TourDefinition): Promise<boolean> {
    const startLoc = tour.StartLocation;
    const fallbackEntity = startLoc?.EntityName?.trim();
    const rawFallbackRecordId = startLoc?.RecordId?.trim();
    if (!fallbackEntity || !rawFallbackRecordId) {
      return false;
    }
    const userId =
      this.providerToUse?.CurrentUser?.ID ??
      (this.Principal.Kind === 'MJUser' ? this.Principal.UserId : undefined);
    const fallbackRecordId = InterpolateContextTemplate(rawFallbackRecordId, {
      user: { ID: userId, UserId: userId },
      principal: this.Principal,
    }).trim();
    if (!fallbackRecordId) {
      return false;
    }
    const navigated = await this.Navigate({
      EntityName: fallbackEntity,
      RecordId: fallbackRecordId,
    });
    if (!navigated) {
      return false;
    }
    if (!this.currentLocationSnapshot.RecordId || !this.currentLocationSnapshot.EntityName) {
      this.currentLocationSnapshot = {
        ...this.currentLocationSnapshot,
        EntityName: fallbackEntity,
        RecordId: fallbackRecordId,
      };
    }
    return true;
  }

  private matchesLocation(tour: TourDefinition, location: TourLocation): boolean {
    if (tour.StartLocation?.RequireOpenRecord && !location.RecordId) {
      return false;
    }
    const requiredEntity = tour.StartLocation?.RequireOpenRecord
      ? tour.StartLocation?.RequiresEntity
      : (tour.StartLocation?.RequiresEntity ?? tour.StartLocation?.EntityName);
    if (
      requiredEntity &&
      (!location.EntityName ||
        requiredEntity.toLowerCase() !== location.EntityName.toLowerCase())
    ) {
      return false;
    }
    const startApp = tour.StartLocation?.ApplicationName ?? tour.ApplicationName;
    if (!startApp) {
      return true;
    }
    if (!location.ApplicationName) {
      return true;
    }
    return startApp.toLowerCase() === location.ApplicationName.toLowerCase();
  }

  private buildLocation(
    activeApp: BaseApplication | null,
    tabs: ReadonlyArray<{ id: string; applicationId: string; configuration?: Record<string, unknown>; resourceRecordId?: string }>,
    activeTabId: string | null,
  ): TourLocation {
    const activeTab = activeTabId ? tabs.find((t) => t.id === activeTabId) : undefined;
    const config = activeTab?.configuration ?? {};
    const driverClass = typeof config['driverClass'] === 'string' ? config['driverClass'] : undefined;
    const entityName =
      typeof config['Entity'] === 'string'
        ? config['Entity']
        : typeof config['entity'] === 'string'
          ? config['entity']
          : typeof config['EntityName'] === 'string'
            ? config['EntityName']
            : typeof config['entityName'] === 'string'
              ? config['entityName']
              : undefined;
    const recordId =
      activeTab?.resourceRecordId ||
      (typeof config['recordId'] === 'string' ? config['recordId'] : undefined);
    const navItemKey = typeof config['navItemKey'] === 'string' ? config['navItemKey'] : undefined;

    return {
      ApplicationID: activeApp?.ID,
      ApplicationName: activeApp?.Name,
      NavItemKey: navItemKey,
      DriverClass: driverClass,
      EntityName: entityName,
      RecordId: recordId,
      Url: typeof window !== 'undefined' ? `${window.location.pathname}${window.location.search}` : undefined,
    };
  }

  private async awaitResourceLoaded(
    predicate: (event: ResourceLoadedEvent) => boolean,
    timeoutMs: number,
  ): Promise<void> {
    if (!this.navigationService) {
      return;
    }
    await firstValueFrom(
      race(
        this.navigationService.ResourceLoaded$.pipe(
          filter((evt) => predicate(evt)),
          take(1),
        ),
        timer(timeoutMs),
      ),
    ).catch(() => undefined);
  }

  private createSimulatedRoleHost(roles: string[]): ITourHost {
    const basePrincipal = this.Principal;
    const simulatedPrincipal: TourPrincipal =
      basePrincipal.Kind === 'MJUser'
        ? { ...basePrincipal, Roles: [...roles] }
        : { Kind: 'MJUser', UserId: 'preview-user', Roles: [...roles] };

    return {
      Capabilities: this.Capabilities,
      Location$: this.Location$,
      Navigate: (intent) => this.Navigate(intent),
      Principal: simulatedPrincipal,
      GetCurrentLocation: () => this.GetCurrentLocation(),
      GetInstalledApplications: () => this.GetInstalledApplications(),
    };
  }

  private subscribeGlobalEntityEvents(): void {
    this.entityEventSub = MJGlobal.Instance.GetEventListener(false).subscribe((event) => {
      if (event.event !== MJEventType.ComponentEvent) {
        return;
      }
      const payload = event.args as BaseEntityEvent | undefined;
      if (!payload || !payload.baseEntity?.EntityInfo?.Name) {
        return;
      }
      if (payload.type !== 'save' && payload.type !== 'delete' && payload.type !== 'new_record') {
        return;
      }
      const recordData = payload.baseEntity.GetAll();
      const entityEvent: TourEntityEventPayload = {
        EntityName: payload.baseEntity.EntityInfo.Name,
        EventType: payload.type,
        SaveSubType: payload.saveSubType,
        Record: recordData,
      };
      this.entityEventsSubject.next(entityEvent);
      if ((payload.type === 'save' || payload.type === 'delete') && !this.isTourInProgress()) {
        void this.EvaluateProactiveTriggers({ EntityEvent: entityEvent });
      }
    });
  }
}

function formatVoiceStartError(error: unknown): string {
  const errName = error instanceof Error ? error.name : '';
  const errMsg = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const lower = errMsg.toLowerCase();
  if (
    errName === 'NotAllowedError' ||
    lower.includes('permission denied') ||
    lower.includes('notallowederror') ||
    (lower.includes('microphone') && lower.includes('denied'))
  ) {
    return 'Microphone permission is required for Sage Voice Guide. Allow mic access in your browser and try again.';
  }
  if (
    errName === 'NotFoundError' ||
    lower.includes('notfounderror') ||
    lower.includes('requested device not found')
  ) {
    return 'No microphone was found for Sage Voice Guide. Connect a microphone and try again.';
  }
  if (
    errName === 'NotReadableError' ||
    lower.includes('notreadableerror') ||
    lower.includes('device in use')
  ) {
    return 'Your microphone is currently in use by another app or tab. Close it and try Sage Voice Guide again.';
  }
  if (errMsg.trim().length > 0) {
    return `Could not start Sage Voice Guide: ${errMsg}`;
  }
  return 'Could not connect Sage Voice Guide. Please check your microphone and realtime model configuration.';
}

function locationsEqual(a: TourLocation, b: TourLocation): boolean {
  return (
    a.ApplicationID === b.ApplicationID &&
    a.ApplicationName === b.ApplicationName &&
    a.NavItemKey === b.NavItemKey &&
    a.DriverClass === b.DriverClass &&
    a.EntityName === b.EntityName &&
    a.RecordId === b.RecordId &&
    a.Url === b.Url
  );
}
