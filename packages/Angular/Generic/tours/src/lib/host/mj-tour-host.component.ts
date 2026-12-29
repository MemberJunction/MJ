import {
  AfterViewChecked,
  ChangeDetectionStrategy,
  Component,
  ComponentRef,
  ElementRef,
  EventEmitter,
  Input,
  OnChanges,
  OnDestroy,
  OnInit,
  Output,
  SimpleChanges,
  TemplateRef,
  Type,
  ViewChild,
  ViewContainerRef,
  ViewEncapsulation,
  inject,
  signal,
} from '@angular/core';
import { TourEngine } from '@memberjunction/core-entities';
import { GetGlobalObjectStore, MJGlobal } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import {
  InlineTourSource,
  MemoryProgressStore,
  TourSession,
  TourSignals,
  VisualTourDirector,
  type ITourDefinitionSource,
  type ITourHost,
  type ITourProgressStore,
  type ITourServerPredicateEvaluator,
  type TourAnchorResolution,
  type TourDefinition,
  type TourEntityEventPayload,
  type TourLaunchSource,
  type TourNavigationIntent,
  type TourSessionEventArgs,
  type TourSessionGuideMode,
  type TourSessionView,
  type TourStepView,
} from '@memberjunction/tours-runtime';
import { type Observable, Subscription } from 'rxjs';
import { AnchorRegistry } from '../anchors/anchor-registry';
import { DomTourAnchorBridge } from '../anchors/dom-tour-anchor-bridge';
import { TourGlobalStylesComponent } from '../overlay/tour-global-styles.component';
import { BaseTourPresenter } from '../presenters/base-tour-presenter';
import type { TourVoiceBarContext } from '../presenters/tour-voice-dock.component';
import { EnsureStandardTourPresentersRegistered } from '../presenters/register-standard-presenters';
import { EnsureStepRendererLoaded, ResolveTourStepRendererKey } from '../renderers/lazy-step-renderers';
import {
  MJ_TOUR_DEFINITION_SOURCE,
  MJ_TOUR_HOST,
  MJ_TOUR_PREDICATE_EVALUATOR,
  MJ_TOUR_PROGRESS_STORE,
} from './tour-host-tokens';
import { SurfaceProgressStore, SurfaceTourSource } from './surface-client';
import { WebTourHost } from './web-tour-host';

EnsureStandardTourPresentersRegistered();

const TOUR_REALTIME_BRIDGE_KEY = '___MJ_TOUR_REALTIME_BRIDGE';
const TOUR_REALTIME_BRIDGE_LISTENERS_KEY = '___MJ_TOUR_REALTIME_BRIDGE_LISTENERS';

/**
 * Non-modal proactive tour offer descriptor rendered by `<mj-tour-host>` when no tour is active.
 */
export interface TourPendingOffer {
  TourKey: string;
  Title: string;
  Description?: string;
  EstimatedMinutes?: number;
  StepCount?: number;
  Delivery: 'Offer' | 'Beacon' | 'Notification';
}

/**
 * Root Guided Tours player host (`<mj-tour-host>`).
 * Connects a host adapter (`MJ_TOUR_HOST` or `WebTourHost`), a definition source &
 * progress store (`TourEngine`/provider, `SurfaceTourSource`, or `InlineTourSource`),
 * a headless `TourSession`, and a Light DOM `BaseTourPresenter` (`Overlay` / `SidePanel` / `Embedded`).
 */
@Component({
  selector: 'mj-tour-host',
  standalone: true,
  imports: [TourGlobalStylesComponent, MJButtonDirective],
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mj-tour-global-styles />
    <ng-container #presenterHost></ng-container>
    @if (PendingOffer; as offer) {
      @if (!currentView()) {
        <aside class="mjt-offer-toast" role="region" aria-label="Suggested guided tour">
          <div class="mjt-offer-header">
            <div class="mjt-offer-eyebrow-row">
              <span class="mjt-step-badge-icon" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <circle cx="12" cy="12" r="10" />
                  <polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76" />
                </svg>
              </span>
              <div class="mjt-offer-meta">
                <span class="mjt-progress">GUIDED TOUR</span>
                @if (offer.EstimatedMinutes) {
                  <span class="mjt-duration-pill">~{{ offer.EstimatedMinutes }} min</span>
                }
              </div>
            </div>
            <button
              type="button"
              class="mjt-close-btn"
              aria-label="Dismiss suggested tour"
              (click)="OfferDismissed.emit(offer.TourKey)"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M18 6 6 18" />
                <path d="m6 6 12 12" />
              </svg>
            </button>
          </div>
          <h2 class="mjt-offer-title">{{ offer.Title }}</h2>
          @if (offer.Description) {
            <p class="mjt-offer-desc">{{ offer.Description }}</p>
          }
          <div class="mjt-offer-actions">
            <button
              type="button"
              mjButton
              Variant="primary"
              Size="sm"
              (click)="OfferAccepted.emit(offer.TourKey)"
            >
              Start tour
            </button>
            <button
              type="button"
              mjButton
              Variant="flat"
              Size="sm"
              (click)="OfferDismissed.emit(offer.TourKey)"
            >
              Not now
            </button>
          </div>
        </aside>
      }
    }
  `,
})
export class MJTourHostComponent
  extends BaseAngularComponent
  implements OnInit, OnChanges, AfterViewChecked, OnDestroy
{
  private readonly hostEl = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly injectedHost = inject(MJ_TOUR_HOST, { optional: true });
  private readonly injectedSource = inject(MJ_TOUR_DEFINITION_SOURCE, { optional: true });
  private readonly injectedStore = inject(MJ_TOUR_PROGRESS_STORE, { optional: true });
  private readonly injectedPredicates = inject(MJ_TOUR_PREDICATE_EVALUATOR, { optional: true });

  @ViewChild('presenterHost', { read: ViewContainerRef }) private presenterHost?: ViewContainerRef;

  /** External tour surface key (`MJ: Tour Surfaces.SurfaceKey`) for guest web embeds. */
  @Input() public SurfaceKey: string | null = null;
  /** MJAPI base URL for external web embeds. */
  @Input() public ApiUrl: string | null = null;
  /** Inline tour definitions for static / zero-backend mode. */
  @Input() public Definitions: TourDefinition[] | null = null;
  /** Optional BCP-47 locale override. */
  @Input() public Locale: string | null = null;
  /** Optional navigation handler for URL-based hosts. */
  @Input() public OnNavigate: ((intent: TourNavigationIntent) => boolean | void | Promise<boolean | void>) | null = null;
  /** Optional callback sink for in-memory telemetry events. */
  @Input() public OnRecordEvents: ((events: Parameters<ITourProgressStore['RecordEvents']>[0]) => void | Promise<void>) | null = null;
  /** Automatically starts a tour key once mounted when set. */
  @Input() public AutoStartTourKey: string | null = null;
  /** Optional host-provided embedded Sage bar template rendered inside `.mjt-voice-dock`. */
  @Input() public VoiceBarTemplate: TemplateRef<TourVoiceBarContext> | null = null;
  /** Whether Sage Voice Guide is available on the host. */
  @Input() public VoiceGuideAvailable = false;
  /** Whether Sage Voice Guide is currently active for the session. */
  @Input() public VoiceGuideActive = false;
  /** Whether Sage Voice Guide is currently connecting. */
  @Input() public VoiceGuideConnecting = false;
  /** Optional proactive non-modal tour offer displayed when no tour is running. */
  @Input() public PendingOffer: TourPendingOffer | null = null;

  @Output() public TourEvent = new EventEmitter<TourSessionEventArgs>();
  @Output() public SessionChanged = new EventEmitter<TourSessionView | null>();
  @Output() public VoiceGuideRequested = new EventEmitter<boolean>();
  @Output() public DemonstrateRequested = new EventEmitter<{ ConfirmedMutation?: boolean }>();
  @Output() public OfferAccepted = new EventEmitter<string>();
  @Output() public OfferDismissed = new EventEmitter<string>();

  protected readonly currentView = signal<TourSessionView | null>(null);

  private ownedWebHost: WebTourHost | null = null;
  private anchorBridge: DomTourAnchorBridge | null = null;
  private stopDomObserver: (() => void) | null = null;
  private activeSession: TourSession | null = null;
  private activeDirectorToken: string | null = null;
  private sessionSubs = new Subscription();
  private presenterRef: ComponentRef<BaseTourPresenter> | null = null;
  private mountedPresenterClass: string | null = null;
  private presenterSubs = new Subscription();
  private resolvedAnchorEl: HTMLElement | null = null;
  private resolvedExtraAnchorEls: HTMLElement[] = [];
  private availableTourKeys: ReadonlySet<string> | null = null;
  private pendingPresenterMount = false;
  private viewSeq = 0;
  private readonly eventListeners = new Map<string, Set<(args: TourSessionEventArgs) => void>>();

  public get ActiveSession(): TourSession | null {
    return this.activeSession;
  }

  public get ActiveDirectorToken(): string | null {
    return this.activeDirectorToken;
  }

  /** Switches the active session's director/guide mode (`Visual`, `Chat`, or `Voice`) and returns the new director token. */
  public SetGuideMode(mode: TourSessionGuideMode): string | null {
    if (!this.activeSession) {
      return null;
    }
    const token =
      mode === 'Visual'
        ? this.activeSession.AttachDirector(new VisualTourDirector())
        : this.activeSession.AttachDirector(mode);
    this.activeDirectorToken = token;
    return token;
  }

  public ngOnInit(): void {
    this.stopDomObserver = AnchorRegistry.Instance.ObserveDom();
    this.anchorBridge = new DomTourAnchorBridge({
      Registry: AnchorRegistry.Instance,
      OnHighlight: (el) => {
        this.resolvedAnchorEl = el;
        this.syncPresenterInputs();
      },
    });
    this.registerRealtimeBridge();

    if (this.AutoStartTourKey) {
      void this.Start(this.AutoStartTourKey);
    }
  }

  public ngOnChanges(changes: SimpleChanges): void {
    if ('Definitions' in changes || 'SurfaceKey' in changes || 'ApiUrl' in changes) {
      if (this.AutoStartTourKey && !this.activeSession) {
        void this.Start(this.AutoStartTourKey);
      }
    }
    if (
      'VoiceBarTemplate' in changes ||
      'VoiceGuideAvailable' in changes ||
      'VoiceGuideActive' in changes ||
      'VoiceGuideConnecting' in changes
    ) {
      this.syncPresenterInputs();
    }
  }

  public ngAfterViewChecked(): void {
    if (this.pendingPresenterMount && this.presenterHost && this.currentView()) {
      this.pendingPresenterMount = false;
      this.mountPresenter(this.currentView()?.PresenterClass ?? 'Overlay');
    }
  }

  public ngOnDestroy(): void {
    this.teardownSession();
    this.destroyPresenter();
    this.stopDomObserver?.();
    this.stopDomObserver = null;
    this.ownedWebHost?.Dispose();
    this.ownedWebHost = null;
    const store = GetGlobalObjectStore();
    if (store) {
      delete store[TOUR_REALTIME_BRIDGE_KEY];
      this.notifyRealtimeBridgeListeners(store, null);
    }
  }

  /**
   * Starts a tour by `tourKey` (or a supplied `TourDefinition`).
   */
  public async Start(
    tourOrKey: string | TourDefinition,
    options?: {
      GuideMode?: TourSessionGuideMode;
      LaunchSource?: TourLaunchSource;
      StartAtStepKey?: string;
      EntityEvents$?: Observable<TourEntityEventPayload>;
      EligibleTourKeys?: ReadonlySet<string>;
    },
  ): Promise<boolean> {
    const host = this.resolveHost();
    const { source, store, predicates } = await this.resolveDataAdapters();

    const allKnownTours = await source.GetTours(host.GetCurrentLocation?.() ?? {}).catch(() => []);
    this.availableTourKeys =
      options?.EligibleTourKeys ??
      (allKnownTours.length > 0 ? new Set(allKnownTours.map((t) => t.TourKey)) : null);

    const definition =
      typeof tourOrKey === 'string'
        ? (await source.GetTourByKey?.(tourOrKey)) ??
          allKnownTours.find((t) => t.TourKey === tourOrKey) ??
          null
        : tourOrKey;

    if (!definition) {
      return false;
    }

    await this.Stop();

    const guideMode: TourSessionGuideMode = options?.GuideMode ?? 'Visual';
    const session = new TourSession({
      Tour: definition,
      Host: host,
      ProgressStore: store,
      AnchorBridge: this.anchorBridge ?? undefined,
      ServerPredicateEvaluator: predicates ?? undefined,
      GuideMode: guideMode,
      LaunchSource: options?.LaunchSource ?? 'Launcher',
      Locale: this.Locale ?? undefined,
      InitialStepKey: options?.StartAtStepKey,
      EntityEvents$: options?.EntityEvents$,
    });

    const token =
      guideMode === 'Visual'
        ? session.AttachDirector(new VisualTourDirector())
        : session.AttachDirector(guideMode);

    this.activeSession = session;
    this.activeDirectorToken = token;

    this.sessionSubs.add(
      session.SessionView$.subscribe((view) => {
        void this.onSessionViewChanged(view);
      }),
    );

    this.sessionSubs.add(
      session.Events$.subscribe((evt) => {
        this.TourEvent.emit(evt);
        this.dispatchEventToListeners(evt);
        this.hostEl.dispatchEvent(
          new CustomEvent(`mj-tour-${evt.EventName}`, { detail: evt, bubbles: true, composed: true }),
        );
      }),
    );

    return session.Start();
  }

  public async Pause(): Promise<void> {
    await this.activeSession?.Pause();
  }

  public async Resume(): Promise<void> {
    await this.activeSession?.Resume();
  }

  public async Stop(reason?: string): Promise<void> {
    if (!this.activeSession) {
      return;
    }
    const s = this.activeSession;
    await s.Dismiss(reason);
    this.teardownSession();
  }

  public Signal(signalKey: string, payload?: Record<string, unknown>): void {
    TourSignals.Instance.Emit(signalKey, payload);
  }

  public On(eventName: string, handler: (args: TourSessionEventArgs) => void): () => void {
    const set = this.eventListeners.get(eventName) ?? new Set();
    set.add(handler);
    this.eventListeners.set(eventName, set);
    return () => {
      set.delete(handler);
    };
  }

  private async onSessionViewChanged(view: TourSessionView): Promise<void> {
    const seq = ++this.viewSeq;
    this.currentView.set(view);
    this.SessionChanged.emit(view);

    if (view.Status === 'Completed' || view.Status === 'Dismissed' || view.Status === 'Snoozed') {
      this.resolvedAnchorEl = null;
      this.resolvedExtraAnchorEls = [];
      this.syncPresenterInputs();
      this.destroyPresenter();
      this.SessionChanged.emit(null);
      return;
    }

    if (view.IsPaused) {
      this.resolvedAnchorEl = null;
      this.resolvedExtraAnchorEls = [];
      this.syncPresenterInputs();
      this.destroyPresenter();
      return;
    }

    if (view.CurrentStep) {
      await EnsureStepRendererLoaded(ResolveTourStepRendererKey(view.CurrentStep));
      if (seq !== this.viewSeq) {
        return;
      }
      await this.resolveStepElements(view.CurrentStep);
      if (seq !== this.viewSeq) {
        return;
      }
    }

    const wantedPresenter = view.PresenterClass || 'Overlay';
    if (!this.presenterRef || this.mountedPresenterClass !== wantedPresenter) {
      if (this.presenterHost) {
        this.mountPresenter(wantedPresenter);
      } else {
        this.pendingPresenterMount = true;
      }
    } else {
      this.syncPresenterInputs();
    }
  }

  private async resolveStepElements(step: TourStepView): Promise<void> {
    if (!this.anchorBridge || !step.Anchor || !step.AnchorResolved) {
      this.resolvedAnchorEl = null;
      this.resolvedExtraAnchorEls = [];
      return;
    }
    const primary = await this.anchorBridge.ResolveElement(step.Anchor, 250);
    this.resolvedAnchorEl = primary.Element;

    const extrasRaw = (step.Configuration as { ExtraAnchors?: TourStepView['Anchor'][] } | undefined)?.ExtraAnchors;
    const extras: HTMLElement[] = [];
    if (Array.isArray(extrasRaw)) {
      for (const extraAnchor of extrasRaw) {
        if (extraAnchor) {
          const res = await this.anchorBridge.ResolveElement(extraAnchor, 100);
          if (res.Element) {
            extras.push(res.Element);
          }
        }
      }
    }
    this.resolvedExtraAnchorEls = extras;
  }

  private mountPresenter(presenterKey: string): void {
    if (!this.presenterHost) {
      return;
    }
    this.destroyPresenter();
    this.mountedPresenterClass = presenterKey;

    const reg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseTourPresenter, presenterKey);
    const fallbackReg =
      !reg?.SubClass && presenterKey !== 'Overlay'
        ? MJGlobal.Instance.ClassFactory.GetRegistration(BaseTourPresenter, 'Overlay')
        : null;
    const presenterCls: Type<BaseTourPresenter> | null = reg?.SubClass ?? fallbackReg?.SubClass ?? null;

    if (!presenterCls) {
      return;
    }

    const ref = this.presenterHost.createComponent(presenterCls);
    this.presenterRef = ref;
    this.presenterSubs = new Subscription();
    this.presenterSubs.add(
      ref.instance.NextRequested.subscribe(() => {
        if (this.activeSession) {
          this.activeSession.RequestNext();
        }
      }),
    );
    this.presenterSubs.add(
      ref.instance.BackRequested.subscribe(() => {
        if (this.activeSession && this.activeDirectorToken) {
          void this.activeSession.GoBack(this.activeDirectorToken);
        }
      }),
    );
    this.presenterSubs.add(
      ref.instance.DismissRequested.subscribe(() => {
        void this.Stop('user');
      }),
    );
    this.presenterSubs.add(
      ref.instance.ChoiceMade.subscribe((evt) => {
        if (this.activeSession && this.activeDirectorToken) {
          void this.activeSession.SelectChoice(evt.ChoiceKey, this.activeDirectorToken);
        }
      }),
    );
    this.presenterSubs.add(
      ref.instance.NextTourRequested.subscribe((nextTourKey) => {
        void this.completeCurrentAndStartNext(nextTourKey);
      }),
    );
    this.presenterSubs.add(
      ref.instance.StepSelected.subscribe((targetStepKey) => {
        if (this.activeSession && this.activeDirectorToken) {
          void this.activeSession.GoToStep(this.activeDirectorToken, targetStepKey);
        }
      }),
    );
    this.presenterSubs.add(
      ref.instance.VoiceGuideRequested.subscribe((enabled) => {
        this.VoiceGuideRequested.emit(enabled);
      }),
    );
    this.presenterSubs.add(
      ref.instance.DemonstrateRequested.subscribe((evt) => {
        if (this.activeSession) {
          void this.activeSession.DemonstrateCurrentStep({
            ConfirmedMutation: evt.ConfirmedMutation,
            UserInitiated: true,
          });
        }
        this.DemonstrateRequested.emit(evt);
      }),
    );
    this.presenterSubs.add(
      ref.instance.ConfirmDemonstration.subscribe(() => {
        if (this.activeSession) {
          void this.activeSession.DemonstrateCurrentStep({
            ConfirmedMutation: true,
            UserInitiated: true,
          });
        }
        this.DemonstrateRequested.emit({ ConfirmedMutation: true });
      }),
    );
    this.presenterSubs.add(
      ref.instance.CancelDemonstration.subscribe(() => {
        this.activeSession?.CancelPendingDemonstration();
      }),
    );

    this.syncPresenterInputs();
  }

  private syncPresenterInputs(): void {
    if (!this.presenterRef) {
      return;
    }
    this.presenterRef.setInput('Provider', this.Provider);
    this.presenterRef.setInput('Session', this.currentView());
    this.presenterRef.setInput('AnchorElement', this.resolvedAnchorEl);
    this.presenterRef.setInput('ExtraAnchorElements', this.resolvedExtraAnchorEls);
    this.presenterRef.setInput('VoiceBarTemplate', this.VoiceBarTemplate);
    this.presenterRef.setInput('VoiceGuideAvailable', this.VoiceGuideAvailable);
    this.presenterRef.setInput('VoiceGuideActive', this.VoiceGuideActive);
    this.presenterRef.setInput('VoiceGuideConnecting', this.VoiceGuideConnecting);
    this.presenterRef.setInput('EstimatedMinutes', this.activeSession?.Tour.EstimatedMinutes);
    this.presenterRef.setInput('AvailableTourKeys', this.availableTourKeys);
    this.presenterRef.changeDetectorRef.detectChanges();
  }

  private destroyPresenter(): void {
    this.presenterSubs.unsubscribe();
    this.presenterSubs = new Subscription();
    this.presenterRef?.destroy();
    this.presenterRef = null;
    this.mountedPresenterClass = null;
    this.presenterHost?.clear();
  }

  private async completeCurrentAndStartNext(nextTourKey: string): Promise<void> {
    if (this.activeSession) {
      const current = this.activeSession;
      await current.CompleteCurrentStepAndFinish();
      this.teardownSession();
    }
    await this.Start(nextTourKey);
  }

  private teardownSession(): void {
    this.sessionSubs.unsubscribe();
    this.sessionSubs = new Subscription();
    this.activeSession = null;
    this.activeDirectorToken = null;
    this.currentView.set(null);
    this.resolvedAnchorEl = null;
    this.resolvedExtraAnchorEls = [];
  }

  private resolveHost(): ITourHost {
    if (this.injectedHost) {
      return this.injectedHost;
    }
    if (!this.ownedWebHost) {
      this.ownedWebHost = new WebTourHost({
        SurfaceKey: this.SurfaceKey ?? undefined,
        OnNavigate: this.OnNavigate ?? undefined,
      });
    }
    return this.ownedWebHost;
  }

  private async resolveDataAdapters(): Promise<{
    source: ITourDefinitionSource;
    store: ITourProgressStore;
    predicates: ITourServerPredicateEvaluator | null;
  }> {
    if (this.injectedSource && this.injectedStore) {
      return {
        source: this.injectedSource,
        store: this.injectedStore,
        predicates: this.injectedPredicates,
      };
    }

    if (this.Definitions) {
      return {
        source: this.injectedSource ?? new InlineTourSource(this.Definitions),
        store:
          this.injectedStore ??
          new MemoryProgressStore({ OnRecordEvents: this.OnRecordEvents ?? undefined }),
        predicates: this.injectedPredicates,
      };
    }

    if (this.SurfaceKey) {
      const surfaceSource = new SurfaceTourSource({
        SurfaceKey: this.SurfaceKey,
        ApiUrl: this.ApiUrl,
        Locale: this.Locale ?? undefined,
      });
      return {
        source: this.injectedSource ?? surfaceSource,
        store: this.injectedStore ?? new SurfaceProgressStore(surfaceSource),
        predicates: this.injectedPredicates,
      };
    }

    const engine = TourEngine.GetProviderInstance<TourEngine>(
      this.ProviderToUse,
      TourEngine,
    ) as TourEngine;
    await engine.Config(false, this.ProviderToUse.CurrentUser, this.ProviderToUse);

    return {
      source: this.injectedSource ?? engine,
      store: this.injectedStore ?? engine,
      predicates: this.injectedPredicates ?? engine,
    };
  }

  private dispatchEventToListeners(evt: TourSessionEventArgs): void {
    for (const handler of this.eventListeners.get(evt.EventName) ?? []) {
      handler(evt);
    }
    for (const handler of this.eventListeners.get('*') ?? []) {
      handler(evt);
    }
  }

  private registerRealtimeBridge(): void {
    const store = GetGlobalObjectStore();
    if (!store) {
      return;
    }
    store[TOUR_REALTIME_BRIDGE_KEY] = {
      GetActiveStep: () => {
        const view = this.currentView();
        const step = view?.CurrentStep;
        if (!view || !step) {
          return null;
        }
        const cfg = step.Configuration as { Options?: Array<{ Key?: string; Label?: string; Description?: string }> } | undefined;
        const choices = Array.isArray(cfg?.Options)
          ? cfg.Options
              .filter((o): o is { Key: string; Label: string; Description?: string } => typeof o?.Key === 'string' && typeof o?.Label === 'string')
              .map((o) => ({
                ChoiceKey: o.Key,
                Label: o.Label,
                ...(o.Description ? { Description: o.Description } : {}),
              }))
          : undefined;
        const outgoingSteps = this.activeSession?.GetOutgoingSteps() ?? [];
        const anchorKey = step.Anchor?.Key?.trim() || undefined;
        return {
          TourKey: view.TourKey,
          TourName: view.TourName,
          StepKey: step.StepKey,
          StepTitle: step.Title,
          ...(anchorKey ? { AnchorKey: anchorKey } : {}),
          StepBody: step.Body,
          StepType: step.StepType,
          StepIndex: step.StepIndex,
          StepCount: view.StepCount,
          CanGoBack: view.CanGoBack,
          IsLastStep: Boolean(step.IsLastStep),
          Mode: step.Mode,
          DirectorType: view.DirectorType,
          GuideNotes: step.GuideNotes,
          VoiceScript: step.VoiceScript,
          ...(choices && choices.length > 0 ? { Choices: choices } : {}),
          ...(outgoingSteps.length > 0 ? { OutgoingSteps: outgoingSteps } : {}),
        };
      },
      GetVisibleAnchors: () => AnchorRegistry.Instance.GetVisibleAnchors(),
      Highlight: async (anchorKey: string, caption?: string, durationMs?: number) => {
        const visibleAnchors = AnchorRegistry.Instance.GetVisibleAnchors();
        const isVisible = visibleAnchors.some((a) => a.AnchorKey === anchorKey && a.IsVisible);
        const element = AnchorRegistry.Instance.GetElement(anchorKey);
        if (!isVisible && (!element || !element.isConnected)) {
          return {
            Success: false,
            ErrorMessage: `Anchor '${anchorKey}' is not currently visible on screen.`,
          };
        }
        if (this.activeSession) {
          this.activeSession.SetPointerHighlight(anchorKey, caption, durationMs);
          return { Success: true };
        }
        if (!this.anchorBridge) {
          return { Success: false, ErrorMessage: 'Anchor bridge not ready.' };
        }
        return this.anchorBridge.HighlightAnchor(anchorKey, caption);
      },
      GoToStep: async (stepKey: string) => {
        if (!this.activeSession || !this.activeDirectorToken) {
          return { Success: false, ErrorMessage: 'No active tour session.' };
        }
        try {
          const ok = await this.activeSession.GoToStep(this.activeDirectorToken, stepKey);
          return { Success: ok };
        } catch (err) {
          return { Success: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
        }
      },
      PrepareStep: async (consentGranted?: boolean) => {
        if (!this.activeSession) {
          return { Success: false, ErrorMessage: 'No active tour session.' };
        }
        return this.activeSession.PrepareCurrentStep(consentGranted);
      },
      SelectChoice: async (choiceKey: string) => {
        if (!this.activeSession) {
          return { Success: false, ErrorMessage: 'No active tour session.' };
        }
        const ok = await this.activeSession.SelectChoice(choiceKey, this.activeDirectorToken ?? undefined);
        return ok
          ? { Success: true }
          : { Success: false, ErrorMessage: `Could not select choice '${choiceKey}'.` };
      },
      AdvanceStep: async () => {
        if (!this.activeSession) {
          return { Success: false, ErrorMessage: 'No active tour session.' };
        }
        const ok = await this.activeSession.Next();
        return ok
          ? { Success: true }
          : { Success: false, ErrorMessage: 'Could not advance from the current step.' };
      },
      GoBack: async () => {
        if (!this.activeSession) {
          return { Success: false, ErrorMessage: 'No active tour session.' };
        }
        const ok = await this.activeSession.Back();
        return ok
          ? { Success: true }
          : { Success: false, ErrorMessage: 'No previous step to revisit.' };
      },
      DemonstrateStep: async (confirmedMutation?: boolean) => {
        if (!this.activeSession) {
          return { Success: false, ErrorMessage: 'No active tour session.' };
        }
        // Agent/bridge invocations cannot self-confirm mutating demonstrations;
        // confirmation is strictly enforced via the UI Confirm button (`ConfirmDemonstration`).
        return this.activeSession.DemonstrateCurrentStep({
          ConfirmedMutation: false,
          UserInitiated: false,
        });
      },
      SubscribeEvents: (listener: (event: { Kind: string; TourKey: string; StepKey?: string; StepTitle?: string; StepBody?: string; GuideNotes?: string; VoiceScript?: string; Outcome?: string }) => void) =>
        this.On('*', (evt) => {
          if (evt.EventName === 'AfterTourStart') {
            listener({ Kind: 'tour_started', TourKey: evt.TourKey });
          } else if (evt.EventName === 'AfterTourStepEnter') {
            const cur = this.activeSession?.SessionView.CurrentStep;
            listener({
              Kind: 'step_entered',
              TourKey: evt.TourKey,
              StepKey: evt.Step.StepKey,
              StepTitle: evt.Step.Title,
              StepBody: cur?.Body,
              GuideNotes: cur?.GuideNotes,
              VoiceScript: cur?.VoiceScript,
            });
          } else if (evt.EventName === 'AfterTourStepComplete') {
            listener({
              Kind: 'step_completed',
              TourKey: evt.TourKey,
              StepKey: evt.StepKey,
              StepTitle: evt.Step.Title,
              Outcome: evt.Outcome.Outcome,
            });
          } else if (evt.EventName === 'AfterTourEnd') {
            listener({ Kind: 'tour_ended', TourKey: evt.TourKey, Outcome: evt.Outcome.Status });
          }
        }),
    };
    this.notifyRealtimeBridgeListeners(store, store[TOUR_REALTIME_BRIDGE_KEY]);
  }

  private notifyRealtimeBridgeListeners(store: Record<string, unknown>, bridge: unknown): void {
    const listeners = store[TOUR_REALTIME_BRIDGE_LISTENERS_KEY];
    if (listeners instanceof Set) {
      for (const fn of listeners) {
        if (typeof fn === 'function') {
          (fn as (b: unknown) => void)(bridge);
        }
      }
    }
  }
}
