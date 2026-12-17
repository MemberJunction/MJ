/**
 * MemberJunction Explorer Application Component
 *
 * Complete branded entry point for Explorer-style applications.
 * Provides login screen with MJ branding and wraps mj-shell for authenticated users.
 *
 * Usage:
 *   <mj-explorer-app></mj-explorer-app>
 */

import { Component, OnInit, OnDestroy, Inject, Input, Optional, ViewEncapsulation, ChangeDetectorRef, ViewContainerRef, ComponentRef, Type, EnvironmentInjector, ContentChildren, QueryList, TemplateRef, viewChild, inject } from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { Router, NavigationEnd } from '@angular/router';
import { Subject } from 'rxjs';
import { filter, take, takeUntil } from 'rxjs/operators';
import { CompositeKey, EntityInfo, LogError, Metadata, ResolveMJAPIURL, SetProductionStatus, type PublicAuthProviderInfo } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import {
  MJAuthBase,
  StandardUserInfo,
  AuthErrorType,
  AuthProviderCatalog,
  LoginScreenLoader,
  MJ_AUTH_PROVIDER_RESOLUTION,
  type AuthProviderResolution
} from '@memberjunction/ng-auth-services';
import { LoginDesignTokens, LoginThemeTokens, type LoginBlock, type LoginDesign, type LoginRegion, type PublicLoginScreen, type ThemeLogos } from '@memberjunction/theme-engine';
import { WorkspaceInitializerService } from '@memberjunction/ng-workspace-initializer';
import { MJEnvironmentConfig, MJ_ENVIRONMENT } from '@memberjunction/ng-bootstrap/types';
import { ValidateExplorerEnvironment } from './environment-validation';
import { SystemValidationService, ServerConnectivityService, ServerConnectivityBannerComponent, ShellComponent, ExplorerTourHost, HandlePushNotificationToastClick } from '@memberjunction/ng-explorer-core';
import { NavigationService, SharedService, AgentContextUpdate, RecordSourceContext, ThemeService } from '@memberjunction/ng-shared';
import { AgentClientService } from '@memberjunction/ng-agent-client';
import { ClientToolResultEvent } from '@memberjunction/ai-agent-client';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { ConversationBridgeService, RealtimeSessionService, UICommandHandlerService } from '@memberjunction/ng-conversations';
import { EnableChannelFrameCapture } from '@memberjunction/ng-realtime-channels';
import { ApplicationManager, WorkspaceStateManager } from '@memberjunction/ng-base-application';
import { AppContextSnapshot, ClientToolMetadata } from '@memberjunction/ai-core-plus';
import { InstanceConfigEngine } from '@memberjunction/core-entities';
import { ITourHostAgentBridge, TourActiveContextSnapshot, TourClientToolDefinition, TourSessionGuideMode } from '@memberjunction/tours-runtime';

import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJ_PRE_SHELL_GUARD, PreShellGuard } from './pre-shell-guard';
import { MJLoginSlotDirective, type MJLoginSlotName } from './login-slot.directive';
import type { MJLoginCard, MJLoginLayout } from './login-screen.types';
/** Owner key of Explorer's always-available client tools in the realtime ContextTool registry. */
const REALTIME_GLOBAL_TOOL_OWNER = 'explorer.global';

/** Owner key of the active surface's client tools in the realtime ContextTool registry (replaced on every surface change, cleared on an app switch). */
const REALTIME_SURFACE_TOOL_OWNER = 'explorer.surface';

/** Owner key of an active guided tour's session-scoped client tools in the realtime ContextTool registry. */
const REALTIME_TOUR_SESSION_TOOL_OWNER = 'explorer.tourSession';

/** App context snapshot extended with live Guided Tours state. */
type ExplorerAppContextSnapshot = AppContextSnapshot & {
  ActiveTour?: TourActiveContextSnapshot['ActiveTour'];
  AvailableTours?: TourActiveContextSnapshot['AvailableTours'];
};

interface StartTourCommandPayload {
  type: 'start:tour';
  tourKey: string;
  guideMode?: TourSessionGuideMode;
  startAtStepKey?: string;
}

function isStartTourCommand(command: unknown): command is StartTourCommandPayload {
  if (typeof command !== 'object' || command === null) {
    return false;
  }
  const obj = command as Record<string, unknown>;
  return obj['type'] === 'start:tour' && typeof obj['tourKey'] === 'string' && obj['tourKey'].trim().length > 0;
}

import { CarryAdditionalContext, SurfaceContextTracker } from './app-context-snapshot';
import { IsStandaloneRoute } from './standalone-routes';

/**
 * A surface tool result without its images (`Media`), for the realtime session: a voice model reads a
 * tool result as text, and gets images as video frames instead. A copy keeps every other key, such as
 * `Success`, `Data` and `ErrorMessage`. A result without `Media`, and a value that is not an object,
 * come back as they are.
 */
export function WithoutMedia(result: unknown): unknown {
  if (typeof result !== 'object' || result === null || Array.isArray(result) || !Object.hasOwn(result, 'Media')) {
    return result;
  }
  return Object.fromEntries(Object.entries(result).filter(([key]) => key !== 'Media'));
}

@Component({
  standalone: false,
  selector: 'mj-explorer-app',
  templateUrl: './explorer-app.component.html',
  styleUrls: ['./explorer-app.component.css'],
  encapsulation: ViewEncapsulation.None
})
export class MJExplorerAppComponent extends BaseAngularComponent implements OnInit, OnDestroy {
  /**
   * Unified theme storage key. Same value the inline pre-paint script in
   * index.html and ThemeService both read/write. Single source of truth so
   * the login-screen toggle, the post-login ThemeService, and the inline
   * first-paint script all stay in sync.
   */
  private static readonly THEME_STORAGE_KEY = 'mj-theme';

  /**
   * The heading above the sign-in options, or `null` for none.
   *
   * Explorer's own login column already labels the action on the button itself, so an embedding app
   * whose single provider renders one CTA sees the word twice ("Log in" over a "Log in" button).
   * Passing `null` drops the heading. Default matches {@link MJLoginPickerComponent.Heading}.
   * @since 6.2.0
   */
  @Input() LoginHeading: string | null = 'Log in';

  /**
   * Whether the sign-in panel carries MemberJunction's "Powered by" attribution. A white-labelled
   * deployment turns it off here instead of hiding it with a CSS rule against the picker's internals.
   * Default matches {@link MJLoginPickerComponent.ShowPoweredBy}.
   * @since 6.2.0
   */
  @Input() LoginShowPoweredBy = true;

  /**
   * Where the story panel's brand block sits: `'start'` (Login C's editorial split, the default) or
   * `'center'`. Centering is what a logo-led brand usually wants, and it is what the stacked (≤900px)
   * layout already does — this makes the same choice available on the wide layout without a host
   * reaching into `.main-banner`.
   * @since 6.2.0
   */
  @Input() LoginBannerAlignment: 'start' | 'center' = 'start';

  /**
   * The story panel's headline, or `null` for none. It was hardcoded ("Welcome back"), which made
   * the one prominent line of copy on the page the one thing a host could not change. `null`
   * collapses the element, so a logo-only banner is a binding, not a CSS hide.
   * @since 6.2.0
   */
  @Input() LoginBannerTitle: string | null = 'Welcome back';

  /**
   * The supporting line under {@link LoginBannerTitle}, or `null` for none.
   * @since 6.2.0
   */
  @Input() LoginBannerSubtitle: string | null = 'Sign in to continue.';

  /**
   * Accessible name for the banner's brand image. The artwork itself comes from the
   * `--mj-login-banner-logo` token, which the component cannot read — so a deployment that swaps
   * the logo sets the matching name here, or a screen reader keeps announcing the default brand.
   * @since 6.2.0
   */
  @Input() LoginBannerLogoLabel = 'MemberJunction Logo';

  /**
   * How the story panel and the sign-in column are arranged — see {@link MJLoginLayout}.
   *
   * The stock `'split'` is the editorial layout; `'split-reverse'` mirrors it; `'centered'` is the
   * single-column sign-in page, where the story content sits on a full-bleed banner background and
   * the sign-in column becomes a card on top of it. Every slot and every input still applies in
   * each layout — a layout decides where the regions go, never whether they exist.
   * @since 6.2.0
   */
  @Input() LoginLayout: MJLoginLayout = 'split';

  /**
   * Extra content for the login screen expressed as data rather than markup — a support route, a
   * trust mark, a policy link. Each card names the region it belongs to (see {@link MJLoginCard}).
   *
   * This is the channel a *configured* deployment uses from code. A host that keeps per-tenant
   * branding somewhere resolves it itself — as Explorer already resolves the provider catalog before
   * bootstrap — and binds it here. A design published in Login Studio is the data-driven route
   * instead: see {@link PublishedLoginScreen}.
   *
   * A host that needs richer content than a card projects a template into the region's slot
   * instead, which takes over from the cards there.
   * @since 6.2.0
   */
  @Input() LoginCards: MJLoginCard[] = [];

  /**
   * Templates projected by the host through the `mjLoginSlot` directive, resolved by
   * {@link LoginSlotTemplate}.
   */
  @ContentChildren(MJLoginSlotDirective) private loginSlotChildren!: QueryList<MJLoginSlotDirective>;

  /**
   * Resolves a slot name to the host's `TemplateRef`, or `null` when nothing was projected for it
   * — in which case the template renders that region's default (the stock brand block, the
   * configured cards, or nothing, per {@link MJLoginSlotName}).
   */
  public LoginSlotTemplate(name: MJLoginSlotName): TemplateRef<unknown> | null {
    return this.loginSlotChildren?.find((s) => s.SlotName === name)?.Template ?? null;
  }

  /**
   * Draw the default theme's published sign-in page (Login Studio) and wear its brand colors before
   * sign-in. A published design wins over {@link LoginLayout}, {@link LoginBannerAlignment} and
   * {@link LoginHeading}, and over {@link LoginCards} in a region it fills; a host's `mjLoginSlot`
   * templates still win over it, region by region. Set false to keep the login screen exactly as this host's inputs and CSS draw it.
   * @since 6.2.0
   */
  @Input() UsePublishedLoginScreen = true;

  /**
   * The default theme's published sign-in page (`GET /auth/login-screen`), or `null` while it loads,
   * when there is none, when the server predates the route, or when {@link UsePublishedLoginScreen} is off.
   * @since 6.2.0
   */
  public PublishedLoginScreen: PublicLoginScreen | null = null;

  /**
   * The default theme's brand and the published design's `--mj-login-*` tokens, on the login wrapper
   * only: it exists while signed out, so it cannot race the user's own theme applied after sign-in.
   */
  public LoginDesignStyle: Record<string, string> = {};

  public get LoginDesign(): LoginDesign | null {
    return this.PublishedLoginScreen?.Design ?? null;
  }

  /** A published region's blocks, or `null` when the design leaves that region to the stock content. */
  public LoginDesignBlocks(region: LoginRegion): readonly LoginBlock[] | null {
    const blocks = this.LoginDesign?.Regions[region];
    return blocks?.length ? blocks : null;
  }

  public get LoginLogos(): ThemeLogos {
    return this.PublishedLoginScreen?.Logos ?? {};
  }

  public get LoginBrandName(): string | null {
    return this.PublishedLoginScreen?.ThemeName ?? null;
  }

  public get EffectiveLoginLayout(): MJLoginLayout {
    return this.LoginDesign?.Layout ?? this.LoginLayout;
  }

  public get EffectiveLoginAlignment(): 'start' | 'center' {
    return this.LoginDesign?.Alignment ?? this.LoginBannerAlignment;
  }

  public get EffectiveLoginHeading(): string | null {
    return this.LoginDesign ? this.LoginDesign.Heading : this.LoginHeading;
  }

  /** Cards configured for the story panel. */
  public get LoginBannerCards(): MJLoginCard[] {
    return this.LoginCards.filter((c) => c.region === 'banner');
  }

  /** Cards configured for the sign-in column — the default region. */
  public get LoginPanelCards(): MJLoginCard[] {
    return this.LoginCards.filter((c) => c.region !== 'banner');
  }

  public title = 'MJ Explorer';
  public initialPath = '/';
  public HasError = false;
  public ErrorMessage: string = '';
  /**
   * The neutral greeting shown when there is no auth status to report. Kept as a constant so
   * {@link ProviderPickerLede} can tell "nothing happened yet" apart from a real status message.
   */
  private static readonly defaultSubHeaderText = 'Welcome back! Please log in to your account.';
  public SubHeaderText: string = MJExplorerAppComponent.defaultSubHeaderText;

  /** @deprecated Use {@link SubHeaderText}. */
  public get subHeaderText(): string {
    return this.SubHeaderText;
  }
  /** @deprecated Use {@link SubHeaderText}. */
  public set subHeaderText(value: string) {
    this.SubHeaderText = value;
  }
  public ShowValidationOnly = false;

  /** @deprecated Use {@link ShowValidationOnly}. */
  public get showValidationOnly() {
    return this.ShowValidationOnly;
  }
  /** @deprecated Use {@link ShowValidationOnly}. */
  public set showValidationOnly(value) {
    this.ShowValidationOnly = value;
  }
  /** True when the current URL is the OAuth callback route */
  public IsOAuthCallback = false;
  /**
   * True on a route that renders on its own, with no shell or login screen (the OAuth callback and the
   * Excel add-in's connect page). Drives the template; follows navigation, since some identity providers
   * return to the page through the router rather than by reloading it.
   */
  public IsStandaloneRoute = false;

  /** @deprecated Use {@link IsOAuthCallback}. */
  public get isOAuthCallback() {
    return this.IsOAuthCallback;
  }
  /** @deprecated Use {@link IsOAuthCallback}. */
  public set isOAuthCallback(value) {
    this.IsOAuthCallback = value;
  }
  /** Tracks whether the login page is in dark mode */
  public IsDarkMode = false;
  /** True when the current route is the full Conversations/Chat workspace — hides the chat overlay */
  public IsChatRoute = false;

  /** @deprecated Use {@link IsChatRoute}. */
  public get isChatRoute() {
    return this.IsChatRoute;
  }
  /** @deprecated Use {@link IsChatRoute}. */
  public set isChatRoute(value) {
    this.IsChatRoute = value;
  }
  /** Suppresses chat overlay during initial app load — set true after workspace initializes */
  public IsChatOverlayReady = false;

  /**
   * True when the active resource surface publishes `SuppressChatOverlay: true` in its agent
   * context because it hosts its own right-edge conversation slide-in, preventing two right-edge
   * chat entry points from appearing at the same time.
   */
  public get IsChatOverlaySuppressedBySurface(): boolean {
    const additional = this.AppContextSnapshot?.AdditionalContext;
    if (!additional || typeof additional !== 'object') {
      return false;
    }
    const record = additional as Record<string, unknown>;
    return record['SuppressChatOverlay'] === true;
  }


  /**
   * Instance-config chrome flags, resolved once and cached. The getters below are
   * read by Angular change detection on every pass, so a per-read engine lookup
   * would run constantly; this resolves the set once (live from fail-open defaults
   * until InstanceConfigEngine has loaded, then frozen on the first post-load read
   * so pre-load defaults are never cached over the real values).
   */
  private _chromeFlags: { chatOverlay: boolean; updateNotifications: boolean } | null = null;
  private get chromeFlags(): { chatOverlay: boolean; updateNotifications: boolean } {
    if (this._chromeFlags) {
      return this._chromeFlags;
    }
    const engine = InstanceConfigEngine.Instance;
    const flags = {
      // 'Shell.ChatOverlay.Enabled' is the pre-existing Shell key seeded for exactly
      // this bubble; sibling 'Shell.ChatOverlay.AllowOpenInFullApp' governs the
      // in-bubble "open in full app" affordance.
      chatOverlay: engine.GetBoolean('Shell.ChatOverlay.Enabled', true),
      updateNotifications: engine.GetBoolean('Shell.UpdateToasts.Enabled', true),
    };
    if (engine.Loaded) {
      this._chromeFlags = flags;
    }
    return flags;
  }

  /**
   * Gate for the floating chat overlay bubble. With the shell rendered this is the shell's
   * RESOLVED answer — Instance Config narrowed by the host's chrome policy (LXP P4: a learner
   * portal that owns its own AI surface hides the bubble per audience, not with CSS). The shell
   * marks for check when its policy changes, and that marks this parent dirty too, so the bubble
   * follows.
   *
   * The Instance Config fallback is live in exactly one state: the shell is gone (`HasError`, or
   * a pre-shell guard) while `IsChatOverlayReady` is already true — the error screen after a
   * workspace that had loaded. There it keeps the pre-policy behaviour (the key alone decides),
   * which is what shipped before the overlay followed the policy. On a normal load the overlay
   * is gated on workspace init, which comes after the shell, so the shell always answers.
   */
  public get ShowChatOverlay(): boolean {
    return this.shellRef()?.ChromeFlags.chatOverlay ?? this.chromeFlags.chatOverlay;
  }

  /** Instance Config gate for the service-worker update toast. */
  public get ShowUpdateNotifications(): boolean {
    return this.chromeFlags.updateNotifications;
  }

  /** Component rendered by PreShellGuard (blocks the shell until dismissed) */
  private _preShellOverlayRef: ComponentRef<unknown> | null = null;
  /** Whether a pre-shell guard overlay is blocking the shell */
  PreShellBlocked = false;

  /** @deprecated Use {@link PreShellBlocked}. */
  get preShellBlocked() {
    return this.PreShellBlocked;
  }
  /** @deprecated Use {@link PreShellBlocked}. */
  set preShellBlocked(value) {
    this.PreShellBlocked = value;
  }

  /** Application context snapshot for AI agent awareness — updated on every app/tab transition */
  public AppContextSnapshot: ExplorerAppContextSnapshot | null = null;

  private readonly tourHost = inject(ExplorerTourHost, { optional: true });
  private readonly uiCommandHandler = inject(UICommandHandlerService, { optional: true });
  private latestTourContext: TourActiveContextSnapshot | null = null;
  private tourGlobalToolNames: string[] = [];
  private tourSessionToolNames: string[] = [];
  private tourSessionToolManifest: ClientToolMetadata[] = [];

  /** Shell-header height in pixels — matches `.shell-header { height: 60px }`. */
  private static readonly SHELL_HEADER_PX = 60;

  /** The offline banner above the shell header; absent until the shell renders. */
  private readonly connectivityBanner = viewChild(ServerConnectivityBannerComponent);
  /** The shell, when rendered — the source of the resolved chrome flags (see {@link ShowChatOverlay}). */
  private readonly shellRef = viewChild(ShellComponent);

  /**
   * Top boundary (in px) the chat overlay bubble cannot be dragged past. The
   * shell-header is 60px tall, but if the server-connectivity banner is showing
   * it sits above the shell-header and pushes everything down, so we add its
   * height in.
   *
   * The height is read from the banner's `HeightPx` signal, never from the DOM.
   * The banner publishes it from an animation-done listener that can fire while
   * views are refreshing; a DOM read is invisible to change detection, so this
   * binding went stale and dev mode reported NG0100 on every later pass
   * (MJ #4377). A signal read registers this view as a consumer, so the write
   * re-refreshes it.
   */
  public get ChatOverlayTopBoundaryPx(): number {
    return MJExplorerAppComponent.SHELL_HEADER_PX + (this.connectivityBanner()?.HeightPx() ?? 0);
  }

  private destroy$ = new Subject<void>();
  private readonly sharedService = inject(SharedService, { optional: true });

  constructor(
    private router: Router,
    @Inject(DOCUMENT) public Document: Document,
    @Inject(MJ_ENVIRONMENT) private environment: MJEnvironmentConfig,
    public AuthBase: MJAuthBase,
    private workspaceInit: WorkspaceInitializerService,
    private validationService: SystemValidationService,
    private connectivityService: ServerConnectivityService,
    private agentClient: AgentClientService,
    private navigationService: NavigationService,
    private bridge: ConversationBridgeService,
    private realtimeSession: RealtimeSessionService,
    // Injected (not just used statically) so the root singleton is constructed
    // before handleLogin runs. Magic-link logs in instantly (token already in the
    // URL hash, no redirect round-trip), so without this injection handleLogin can
    // fire before anything else constructs MJNotificationService, leaving
    // MJNotificationService.Instance undefined -> "ShouldSuppressToast" crash.
    private notifications: MJNotificationService,
    private appManager: ApplicationManager,
    private workspaceState: WorkspaceStateManager,
    private cdr: ChangeDetectorRef,
    @Optional() @Inject(MJ_PRE_SHELL_GUARD) private preShellGuard: PreShellGuard | null,
    private environmentInjector: EnvironmentInjector,
    private viewContainerRef: ViewContainerRef,
    @Optional() @Inject(MJ_AUTH_PROVIDER_RESOLUTION) private authResolution: AuthProviderResolution | null,
    private themeService: ThemeService,
  ) {
    super();
    // Before anything renders: put the persisted org brand overlay back so the sign-in page and
    // the shell's loading screen paint branded on a cold load, instead of waiting for workspace
    // bootstrap to re-emit the overlay (which is a session Blob and does not survive a reload).
    this.themeService.RestorePersistedBrandOverlay();
    this.registerClientTools();
  }

  /** @deprecated Use {@link Document} instead. */
  get document(): Document {
    return this.Document;
  }

  /** @deprecated Use {@link AuthBase}. */
  public get authBase(): MJAuthBase {
    return this.AuthBase;
  }
  /** @deprecated Use {@link AuthBase}. */
  public set authBase(value: MJAuthBase) {
    this.AuthBase = value;
  }

  // ── Multi-provider login ──────────────────────────────────────────────────
  // The catalog is resolved once, before bootstrap, by AuthServicesModule.forRoot. This
  // component only renders the outcome; it never fetches or decides.

  /** True while a sign-in is being initiated, so the picker cannot start two at once. */
  public SigningIn = false;

  /** Providers offered by the server catalog. Empty for a single-provider deployment. */
  public get AuthProviderChoices(): PublicAuthProviderInfo[] {
    return this.authResolution?.choices ?? [];
  }

  /**
   * Whether to render the picker instead of the single "Log in" button. Only ever true when
   * the server published 2+ client-visible providers — one option is not a choice.
   */
  public get ShowProviderPicker(): boolean {
    return this.authResolution?.showPicker === true;
  }


  /**
   * Lede rendered above the provider picker.
   *
   * A real auth status message (expired session, provider error) always wins — a failure the user
   * needs to see must never be displaced by static copy.
   *
   * Absent one, this is Login C's lede, which C marks `multi-only`: it explains that there is a
   * choice to make, so it is suppressed when there is exactly one provider and nothing to choose.
   */
  public get ProviderPickerLede(): string | null {
    if (this.SubHeaderText !== MJExplorerAppComponent.defaultSubHeaderText) {
      return this.SubHeaderText;
    }
    return this.ShowProviderPicker ? "Continue with one of your organization's sign-in options." : null;
  }

  /**
   * Starts sign-in with the provider the user picked.
   *
   * Choosing the provider already wired into DI logs in immediately. Choosing a different one
   * requires a reload: each browser SDK contributes its Angular providers (interceptors, guards,
   * config tokens) at module-definition time, so the injector cannot be re-composed in place.
   * The choice is persisted first, and the reloaded app both bootstraps that provider and starts
   * its login flow automatically — so the user experiences one click, not two.
   */
  public OnAuthProviderSelected(provider: PublicAuthProviderInfo): void {
    if (this.SigningIn) {
      return;
    }
    this.SigningIn = true;

    const { requiresReload } = AuthProviderCatalog.Select(provider, this.authResolution?.active?.name ?? null);
    if (requiresReload) {
      this.Document.defaultView?.location.reload();
      return;
    }

    this.AuthBase.login().subscribe({
      error: (error: unknown) => {
        this.SigningIn = false;
        LogError(`[Auth] Sign-in with provider '${provider.name}' failed: ${error instanceof Error ? error.message : String(error)}`);
        this.cdr.detectChanges();
      }
    });
  }

  /**
   * Resumes the login flow after a picker choice forced a reload, so switching providers reads
   * as a single action. `AuthServicesModule.ForRoot` consumes the request when it publishes the
   * resolution, so this fires on that one page load only.
   *
   * It starts a login only when the session restored at startup left the user signed out: the
   * providers' `login()` does not check for an active session, so calling it anyway would send a
   * signed-in user through a needless redirect.
   */
  private startAutoLoginIfPending(): void {
    if (!this.authResolution?.autoLogin) {
      return;
    }
    this.AuthBase.isAuthenticated()
      .pipe(take(1))
      .subscribe((authenticated: boolean) => {
        if (authenticated) {
          return;
        }
        this.SigningIn = true;
        this.AuthBase.login().subscribe({
          error: (error: unknown) => {
            this.SigningIn = false;
            LogError(`[Auth] Automatic sign-in after provider switch failed: ${error instanceof Error ? error.message : String(error)}`);
            this.cdr.detectChanges();
          }
        });
      });
  }

  /**
   * Handle successful login and initialize the application
   */
  async HandleLogin(token: string, userInfo: StandardUserInfo) {
    if (!token) return;

    try {
      // Delegate all initialization logic to the service
      const result = await this.workspaceInit.initializeWorkspace(token, userInfo, {
        GRAPHQL_URI: this.environment.GRAPHQL_URI,
        GRAPHQL_WS_URI: this.environment.GRAPHQL_WS_URI,
        MJAPI_URI: this.environment.MJAPI_URI,
        MJ_CORE_SCHEMA_NAME: this.environment.MJ_CORE_SCHEMA_NAME
      });

      if (result.success) {
        // Start the client tool session so agents can invoke browser-side tools.
        // Uses the GraphQLDataProvider's sessionId which is the PubSub correlation key.
        const provider = this.ProviderToUse as { sessionId?: string };
        if (provider.sessionId) {
          this.agentClient.StartSession(provider.sessionId);
        }

        // Suppress toast for agent completions when the user is actively viewing the conversation
        this.notifications.ShouldSuppressToast = (statusObj: Record<string, unknown>) => {
          const resourceConfig = typeof statusObj['resourceConfiguration'] === 'object'
            && statusObj['resourceConfiguration'] !== null
            && !Array.isArray(statusObj['resourceConfiguration'])
            ? (statusObj['resourceConfiguration'] as Record<string, unknown>)
            : null;
          const convoId = (typeof statusObj['conversationId'] === 'string' && statusObj['conversationId'].trim())
            || (typeof resourceConfig?.['conversationId'] === 'string' && resourceConfig['conversationId'].trim())
            || '';
          if (!convoId) return false;
          const isViewingConvo = UUIDsEqual(this.bridge.ActiveConversationID$.value, convoId)
            && (this.bridge.OverlayActive$.value || this.bridge.WorkspaceActive$.value || this.IsChatRoute);
          return isViewingConvo;
        };

        // Navigate directly to the notification's target when the user clicks a live push toast
        this.notifications.OnPushNotificationClick = (statusObj: Record<string, unknown>) => {
          if (!this.sharedService) {
            return;
          }
          const resourceConfig = typeof statusObj['resourceConfiguration'] === 'object'
            && statusObj['resourceConfiguration'] !== null
            && !Array.isArray(statusObj['resourceConfiguration'])
            ? (statusObj['resourceConfiguration'] as Record<string, unknown>)
            : null;
          const convoId = (typeof statusObj['conversationId'] === 'string' && statusObj['conversationId'].trim())
            || (typeof resourceConfig?.['conversationId'] === 'string' && resourceConfig['conversationId'].trim())
            || '';
          const messageId = (typeof statusObj['messageId'] === 'string' && statusObj['messageId'].trim())
            || (typeof resourceConfig?.['messageId'] === 'string' && resourceConfig['messageId'].trim())
            || '';

          void HandlePushNotificationToastClick(statusObj, {
            SharedService: this.sharedService,
            NavigationService: this.navigationService,
            AppManager: this.appManager,
            Provider: this.ProviderToUse,
          }).then((handled) => {
            if (convoId && (handled || this.bridge.WorkspaceActive$.value || this.bridge.OverlayActive$.value)) {
              this.bridge.NavigateToConversation({
                ConversationID: convoId,
                ...(messageId ? { MessageID: messageId } : {}),
              });
            }
          });
        };

        // Start server connectivity monitoring
        this.startConnectivityMonitoring();

        // Chat overlay can now render — workspace is initialized
        this.IsChatOverlayReady = true;
        if (this.tourHost) {
          this.tourHost.SetProvider(this.ProviderToUse);
          void this.tourHost.EnsureToolkit();
        }
        this.cdr.detectChanges();

        // Check if a pre-shell guard wants to block the shell (e.g., onboarding wizard)
        if (this.preShellGuard) {
          const blockComponent = await this.preShellGuard.CheckPreShellBlock(userInfo);
          if (blockComponent) {
            this.PreShellBlocked = true;
            this.cdr.detectChanges();
            this.renderPreShellOverlay(blockComponent);
            return;
          }
        }

        // Navigate to the initial route. A deep link is replayed through the router;
        // a bare '/' is left to the router's default route (the Home app), and standalone
        // routes (e.g. `/meet/:code`, `/guest/meet`) stay on their active standalone view
        // without replaying raw pathname (which may include the subpath base href).
        if (this.initialPath !== '/' && !this.IsStandaloneRoute) {
          this.router.navigateByUrl(this.initialPath, { replaceUrl: true })?.catch(() => {
            void this.router.navigateByUrl('/', { replaceUrl: true });
          });
        }
      } else if (result.error) {
        // Handle errors based on type
        if (result.error.type === 'no_roles') {
          // Check if a pre-shell guard wants to handle the no_roles case (e.g., onboarding wizard)
          if (this.preShellGuard) {
            const blockComponent = await this.preShellGuard.CheckPreShellBlock(userInfo);
            if (blockComponent) {
              this.PreShellBlocked = true;
              this.renderPreShellOverlay(blockComponent);
              return;
            }
          }
          // Show validation banner instead of generic error
          this.ShowValidationOnly = true;
          this.HasError = true;
          return; // Don't throw, just return to show validation banner
        }

        // Try auth retry for retryable errors
        const retried = await this.workspaceInit.handleAuthRetry(result.error, window.location.pathname);

        if (!retried) {
          // Show error to user
          this.HasError = true;
          this.ErrorMessage = result.error.userMessage || result.error.message;
          LogError('Error Logging In: ' + result.error.message);
          throw new Error(result.error.message);
        }
      }
    } catch (err: unknown) {
      this.HasError = true;
      this.ErrorMessage = err instanceof Error ? err.message : String(err);
      LogError('Error Logging In: ' + this.ErrorMessage);
      throw err;
    }
  }

  /** @deprecated Use {@link HandleLogin}. */
  async handleLogin(token: string, userInfo: StandardUserInfo) {
    return this.HandleLogin(token, userInfo);
  }

  async SetupAuth() {
    // Auth provider already initialized by APP_INITIALIZER

    // v3.0 API - Clean abstraction using observables
    this.AuthBase.getUserInfo()
      .pipe(take(1))
      .subscribe({
        next: async (userInfo) => {
          if (userInfo) {
            // v3.0 API - No more provider-specific logic!
            const token = await this.AuthBase.getIdToken();

            if (token) {
              await this.HandleLogin(token, userInfo);
            } else {
              // Token expired or missing — attempt a fast refresh which will
              // immediately redirect to the identity provider if interaction is required.
              console.warn('User info available but no token found, attempting refresh...');
              this.SubHeaderText = 'Session expired — redirecting to sign in...';
              this.cdr.detectChanges();
              try {
                const refreshedToken = await this.AuthBase.refreshToken();
                await this.HandleLogin(refreshedToken.idToken, userInfo);
              } catch (e) {
                console.error('Token refresh failed, redirecting to login:', e);
                this.SubHeaderText = 'Your session has expired. Redirecting to sign in...';
                this.cdr.detectChanges();
                // refreshToken() normally redirects (and never returns) when
                // interaction is required.  If we reach here, force login as
                // a last-resort safety net.
                this.AuthBase.login().subscribe();
              }
            }
          }
        },
        error: (err: unknown) => {
          LogError('Error Logging In: ' + err);

          // v3.0 API - Use semantic error classification
          const authError = this.AuthBase.classifyError(err);

          switch (authError.type) {
            case AuthErrorType.NO_ACTIVE_SESSION:
              this.SubHeaderText = MJExplorerAppComponent.defaultSubHeaderText;
              break;
            case AuthErrorType.INTERACTION_REQUIRED:
            case AuthErrorType.TOKEN_EXPIRED:
              this.SubHeaderText = "Your session has expired. Please log in to your account.";
              break;
            default:
              this.SubHeaderText = authError.userMessage || MJExplorerAppComponent.defaultSubHeaderText;
          }

          // Auth state is managed by the provider itself via observables
        }
      });

    // Check auth state - the provider manages this internally now
    this.AuthBase.isAuthenticated()
      .pipe(take(1))
      .subscribe((loggedIn: boolean) => {
        if (!loggedIn) {
          // Instead of kicking off the login process,
          // just display the login screen to the user
          // Auth state is already false if we're here
        }
      });

    this.initialPath = window.location.pathname + (window.location.search ? window.location.search : '');
  }

  /** @deprecated Use {@link SetupAuth}. */
  async setupAuth() {
    return this.SetupAuth();
  }

  ngOnInit() {
    SetProductionStatus(this.environment.production);

    // Explorer opts in to letting a realtime agent SEE interactive components (a picture of the component, sent only while
    // the user allows pixels and the model has a video track). Registered before any session is minted: whether the
    // channel can source video is decided at mint. Hosts that do not call this keep state-only perception.
    EnableChannelFrameCapture();

    // Standalone routes (OAuth callback, Excel connect page) render without the shell or login screen.
    // Note: We still run setupAuth() to restore the user's session
    this.IsOAuthCallback = window.location.pathname.startsWith('/oauth/callback');
    this.IsStandaloneRoute = IsStandaloneRoute(window.location.pathname, new URL(document.baseURI).pathname);

    // Track route changes to hide chat overlay on Conversations workspace
    this.router.events
      .pipe(
        filter(event => event instanceof NavigationEnd),
        takeUntil(this.destroy$)
      )
      .subscribe((event) => {
        const url = (event as NavigationEnd).urlAfterRedirects || (event as NavigationEnd).url;
        this.updateStandaloneRoute(url);
        const nowChatRoute = url.includes('/chat') || url.includes('/conversations');
        const activeConvoId = this.bridge.ActiveConversationID$.value;
        // Symmetric conversation handoff across the chat-route boundary, so a live call / chat
        // never dies on navigation — it just moves to whichever surface is visible. Fired for ANY
        // navigation (nav click, deep link, back/forward), not only the agent's NavigateToApp tool.
        if (this.IsChatRoute && !nowChatRoute && activeConvoId) {
          // Leaving the full chat workspace → hand the conversation to the floating overlay so it
          // pops up there and persists.
          this.bridge.SwitchToOverlay(activeConvoId);
        } else if (!this.IsChatRoute && nowChatRoute && activeConvoId) {
          // Entering the full chat workspace while the overlay holds a live conversation → hand it
          // to the workspace (BEFORE the overlay collapses) so the session continues there instead
          // of being stranded in a collapsed bubble.
          this.bridge.SwitchToWorkspace(activeConvoId);
        }
        this.IsChatRoute = nowChatRoute;
      });

    // Track active app changes for AI agent context awareness
    this.appManager.ActiveApp
      .pipe(takeUntil(this.destroy$))
      .subscribe(() => {
        this.clearStaleSurfaceTools();
        void this.updateAppContext();
      });

    // Track tab changes for active nav item context
    this.workspaceState.Configuration
      .pipe(takeUntil(this.destroy$))
      .subscribe(() => this.updateAppContext());

    // Track agent context updates from resource components
    this.navigationService.AgentContextUpdated$
      .pipe(takeUntil(this.destroy$))
      .subscribe((update) => this.handleAgentContextUpdate(update));

    // Wire guided tours global + session client tools, live tour context, and 'start:tour' UI commands
    if (this.tourHost) {
      this.tourHost.SetProvider(this.ProviderToUse);
      this.attachTourAgentBridge();
    }
    this.uiCommandHandler?.ActionableCommandRequested
      .pipe(takeUntil(this.destroy$))
      .subscribe((request) => {
        if (isStartTourCommand(request.command)) {
          void this.tourHost?.StartTour(request.command.tourKey, {
            Mode: request.command.guideMode,
            StartAtStepKey: request.command.startAtStepKey,
            LaunchSource: 'Agent',
          });
        }
      });

    // Apply saved or OS-preferred theme for the login page
    this.applyLoginTheme();

    // The sign-in page published in Login Studio, and the default theme's brand under it
    void this.loadPublishedLoginScreen();

    // Re-apply login theme when the user logs out (ThemeService.Reset() clears data-theme)
    this.AuthBase.isAuthenticated()
      .pipe(takeUntil(this.destroy$))
      .subscribe((authenticated: boolean) => {
        if (!authenticated) {
          this.applyThemeToDOM();
        }
      });

    // Validate environment before attempting auth setup
    const envValid = this.validateEnvironment();
    if (!envValid) {
      this.HasError = true;
      this.ErrorMessage = 'Environment configuration is incomplete. See errors above.';
      return;
    }

    // Resume sign-in when a picker choice required a provider switch (and therefore a reload),
    // so switching providers stays a single user action.
    this.startAutoLoginIfPending();

    // Always run auth setup - this restores the user's session
    // For OAuth callback, once authenticated, the OAuthCallbackComponent handles the code exchange
    this.SetupAuth();
  }

  /** Re-evaluates {@link IsStandaloneRoute} after a navigation; router URLs never carry the base href. */
  private updateStandaloneRoute(url: string): void {
    const standalone = IsStandaloneRoute(url);
    if (standalone !== this.IsStandaloneRoute) {
      this.IsStandaloneRoute = standalone;
      this.cdr.detectChanges();
    }
  }

  ngOnDestroy() {
    this.connectivityService.Stop();
    this.destroy$.next();
    this.destroy$.complete();
  }

  /** Handle tool execution events from the chat overlay */
  public OnOverlayToolExecuted(_event: ClientToolResultEvent): void {
    // Tool results are self-evident from the UI change (e.g., navigation).
    // No toast needed — the action itself is the feedback.
  }

  /** Handle "open entity record" events from the chat overlay */
  public OnOverlayOpenRecord(event: { entityName: string; compositeKey: CompositeKey }): void {
    // The overlay is a floating panel, NOT a workspace tab — without an
    // explicit origin the crumb would blame whatever page sits behind it.
    this.navigationService.OpenEntityRecord(event.entityName, event.compositeKey, {
      recordSource: this.chatOverlayRecordSource()
    });
  }

  /**
   * Origin for records opened from the floating chat overlay: labeled
   * 'Conversation', returning to the Chat app's Conversations page when that
   * app exists (label-only, non-clickable crumb otherwise).
   */
  private chatOverlayRecordSource(): RecordSourceContext {
    const chatApp = this.ProviderToUse?.Applications?.find(a => a.Name === 'Chat');
    return {
      sourceLabel: 'Conversation',
      sourceAppId: chatApp?.ID,
      sourceAppName: chatApp?.Name,
      sourceNavLabel: 'Conversations'
    };
  }

  /** Handle "open full chat workspace" from the chat overlay — navigate to the Conversations tab with the active conversation */
  public OnOverlayOpenFullChatWorkspace(conversationId: string | null): void {
    const params: Record<string, unknown> = {};
    if (conversationId) {
      params['conversationId'] = conversationId;
    }
    const md = this.ProviderToUse;
    const chatApp = md.Applications.find(a => a.Name === 'Chat');
    this.navigationService.OpenNavItemByName('Conversations', params, chatApp?.ID);
  }

  /** Handle artifact and app/nav-item navigation requests emitted from the floating chat overlay */
  public async OnOverlayNavigationRequested(event: {
    navItemName: string;
    appName?: string;
    queryParams?: Record<string, string>;
    ArtifactID?: string;
    ArtifactName?: string;
  }): Promise<void> {
    if (event.ArtifactID) {
      this.navigationService.OpenArtifact(event.ArtifactID, event.ArtifactName);
      return;
    }
    const normalize = (v: string | null | undefined): string =>
      String(v ?? '').toLowerCase().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
    const apps = this.ProviderToUse?.Applications || [];
    const targetApp = event.appName
      ? apps.find(a =>
          a.ID?.toLowerCase() === event.appName?.toLowerCase() ||
          a.Name?.toLowerCase() === event.appName?.toLowerCase() ||
          a.Path?.toLowerCase() === event.appName?.toLowerCase() ||
          normalize(a.Name) === normalize(event.appName) ||
          normalize(a.Path) === normalize(event.appName)
        )
      : undefined;

    if (targetApp) {
      const navHint = event.navItemName && normalize(event.navItemName) !== normalize(event.appName)
        ? event.navItemName
        : undefined;
      await this.navigationService.SwitchToApp(targetApp.ID, navHint, event.queryParams);
      return;
    }

    if (event.navItemName) {
      await this.navigationService.OpenNavItemByName(event.navItemName, undefined, undefined, {
        queryParams: event.queryParams
      });
    }
  }

  /** Build and update the application context snapshot for AI agent awareness */
  private async updateAppContext(): Promise<void> {
    // Guard: this fires from BehaviorSubjects during early boot, before the provider is ready —
    // `ProviderToUse` (and thus CurrentUser) can be undefined. Read defensively, never throw.
    const md = this.ProviderToUse;
    const currentUser = md?.CurrentUser ?? null;
    // Apps the user can open — the valid AppName values for a NavigateToApp call. Computed here so
    // it's available even when there's NO active app (overlay open over Home/Chat, pre-app boot).
    const navigableApps = (this.appManager.GetAllApps() ?? [])
      .map(a => ({ Name: a.Name, Description: a.Description || undefined }));

    const activeApp = this.appManager.GetActiveApp();
    if (!activeApp) {
      // No specific app is open, but the co-agent must STILL be able to navigate the user into one
      // and run the global tools — so ship a navigable baseline instead of a null (thin) snapshot.
      this.AppContextSnapshot = this.applyTourContext({
        App: { Name: 'MemberJunction', Description: 'No specific app is open right now — you can open one.' },
        ActiveNavItem: { Name: '(none)' },
        OtherNavItems: [],
        NavigableApps: navigableApps,
        User: {
          Name: currentUser?.Name || '',
          Roles: currentUser?.UserRoles?.map(r => r.Role) || []
        },
        Capabilities: { Tools: this.currentToolManifest }
      });
      this.navigationService.PublishAppContextSnapshot(this.AppContextSnapshot);
      this.realtimeSession.UpdateAppContext(this.AppContextSnapshot);
      this.cdr.detectChanges();
      return;
    }

    const navItems = await activeApp.GetNavItems();
    const activeTabId = this.workspaceState.GetActiveTabId();
    const config = this.workspaceState.GetConfiguration();
    const activeTab = config?.tabs.find(t => t.id === activeTabId);
    const activeNavItemName = activeTab?.configuration?.['navItemName'] as string | undefined;

    const activeNavItem = activeNavItemName
      ? navItems.find(n => n.Label === activeNavItemName)
      : navItems.find(n => n.isDefault) || navItems[0];

    const rebuilt: AppContextSnapshot = {
      App: {
        Name: activeApp.Name,
        Description: activeApp.Description || ''
      },
      ActiveNavItem: {
        Name: activeNavItem?.Label || 'Unknown',
        Description: activeNavItem?.Description,
        ResourceType: activeNavItem?.ResourceType
      },
      OtherNavItems: navItems
        .filter(n => n.Label !== activeNavItem?.Label && n.Status !== 'Disabled' && n.Status !== 'Pending')
        .map(n => ({ Name: n.Label, Description: n.Description })),
      // Other apps the user can open — the valid AppName values for a NavigateToApp call. Without
      // this the co-agent guesses the app name and navigation fails with "application undefined".
      NavigableApps: navigableApps.filter(a => a.Name !== activeApp.Name),
      User: {
        Name: currentUser?.Name || '',
        Roles: currentUser?.UserRoles?.map(r => r.Role) || []
      },
      // Capability manifest = always-available globals + the active surface's persisted tools, so a
      // snapshot rebuilt on app/nav change never drops the surface tools (see currentToolManifest).
      Capabilities: { Tools: this.currentToolManifest }
    };
    // The attached surface's context (SetAgentContext) survives an app or nav change, like its tools do.
    this.AppContextSnapshot = this.applyTourContext(
      CarryAdditionalContext(rebuilt, this.activeSurfaceContext.Context)
    );
    // Publish to any embedded chat-area subscribers (Form Builder
    // cockpit, future domain dashboards). The floating overlay sees
    // the change directly via its [AppContext] template binding; this
    // observable channel is for chats mounted outside the overlay.
    this.navigationService.PublishAppContextSnapshot(this.AppContextSnapshot);
    // Keep any live realtime co-agent's streamed context in sync on app/nav changes too.
    this.realtimeSession.UpdateAppContext(this.AppContextSnapshot);
    this.cdr.detectChanges();

    // Keep the bridge in sync with workspace visibility.
    // When the user is in the Chat app viewing Conversations, the workspace is "active"
    // for toast suppression. When they switch to any other app/tab, it's not.
    const isChatWorkspaceVisible = activeNavItemName === 'Conversations'
      && activeApp.Name === 'Chat';
    this.bridge.NotifyWorkspaceActive(isChatWorkspaceVisible);
    if (!isChatWorkspaceVisible) {
      // Clear the bridge's active conversation so toast suppression doesn't
      // match on a stale ID from the previous Chat session
      this.bridge.SetActiveFromWorkspace(null);
    }
  }

  /**
   * Handle agent context/tools updates from resource components.
   * Updates the AppContextSnapshot.AdditionalContext so the next agent message
   * includes the attached surface's current state: a surface's report sets it, the
   * detach of its tab clears it, and the reattach of a tab restores that tab's context.
   * Also manages tool registration.
   */
  private handleAgentContextUpdate(update: AgentContextUpdate): void {
    const callerName = update.Caller?.constructor?.name ?? 'unknown';

    // Update AdditionalContext in the current snapshot
    if (this.trackSurfaceContext(update) && this.AppContextSnapshot) {
      this.AppContextSnapshot = this.applyTourContext(
        CarryAdditionalContext(this.AppContextSnapshot, this.activeSurfaceContext.Context)
      );
      // Republish so any embedded chat-area subscribers (Form Builder
      // cockpit, future dashboards with their own AI pane) pick up the
      // new dashboard slice — the floating overlay sees it via the
      // [AppContext] template binding regardless.
      this.navigationService.PublishAppContextSnapshot(this.AppContextSnapshot);
      // Continuous-streaming half of client-context delivery: push the updated snapshot to any LIVE
      // realtime session so the ClientContextChannel streams it to the co-agent as a context note.
      this.realtimeSession.UpdateAppContext(this.AppContextSnapshot);
      this.cdr.detectChanges();
    }

    // Register/update client tools
    if (update.AgentClientTools !== undefined) {
      // Unregister any previously registered dashboard tools
      if (this.activeDashboardToolNames.length > 0) {
        for (const toolName of this.activeDashboardToolNames) {
          this.agentClient.UnregisterTool(toolName);
        }
      }

      // Register the new tools
      this.activeDashboardToolNames = update.AgentClientTools.map(t => t.Name);
      for (const tool of update.AgentClientTools) {
        this.agentClient.RegisterTool({
          Name: tool.Name,
          Description: tool.Description,
          ParameterSchema: tool.ParameterSchema,
          Handler: tool.Handler as (params: Record<string, unknown>) => Promise<{ Success: boolean; Data?: Record<string, unknown>; ErrorMessage?: string }>,
        });
      }

      // Mirror the surface tools into the realtime session so the co-agent's ContextTool proxy can
      // execute them client-side. They are registered under THEIR OWN owner key, so this replaces only
      // the surface's tools — the always-available globals (NavigateToApp, NavigateToRecord, …) live
      // under another owner and stay put, with no merge to forget — and an empty set clears just the surface.
      this.activeDashboardToolsAppId = this.appManager.GetActiveApp()?.ID ?? null;
      this.realtimeSession.RegisterAppClientTools(
        update.AgentClientTools.map(t => ({
          Name: t.Name,
          Handler: async (params: Record<string, unknown>) => WithoutMedia(await t.Handler(params)),
          Description: t.Description,
          InputSchema: t.ParameterSchema,
        })),
        REALTIME_SURFACE_TOOL_OWNER
      );

      // PERSIST the active surface's capability manifest (names + schemas, no handlers) so EVERY
      // snapshot (re)build merges it on top of the globals — not just this immediate update. Without
      // persisting it, a snapshot rebuilt on a later app/nav change (or one that ran BEFORE the
      // surface registered its tools) resets Capabilities.Tools to globals-only, and the agent loses
      // the surface's tools even though their handlers are still registered — so it can't call them
      // and falls back to a global tool with an invented arg. This is the "continually pass available
      // client tools" half of client-context delivery.
      this.activeDashboardToolManifest = update.AgentClientTools.map(t => ({
        Name: t.Name,
        Description: t.Description,
        InputSchema: t.ParameterSchema,
      }));
      if (this.AppContextSnapshot) {
        this.AppContextSnapshot = {
          ...this.AppContextSnapshot,
          Capabilities: { ...this.AppContextSnapshot.Capabilities, Tools: this.currentToolManifest },
        };
        this.navigationService.PublishAppContextSnapshot(this.AppContextSnapshot);
        this.realtimeSession.UpdateAppContext(this.AppContextSnapshot);
        this.cdr.detectChanges();
      }
    }
  }

  /**
   * Applies an update to the attached surface's context (see {@link activeSurfaceContext}): a tab
   * detach clears the context its surface reported, a tab reattach restores that tab's context, and a
   * surface's report sets it. Returns true when the context changed.
   */
  private trackSurfaceContext(update: AgentContextUpdate): boolean {
    if (update.Lifecycle === 'Detached') {
      return this.activeSurfaceContext.Detach(update.Caller);
    }
    if (update.Lifecycle === 'Reattached') {
      return this.activeSurfaceContext.Reattach(update.Caller);
    }
    return update.AgentContext !== undefined && this.activeSurfaceContext.Report(update.Caller, update.AgentContext);
  }

  /**
   * The context the attached surface reported through SetAgentContext, kept so every snapshot
   * (re)build carries it while that surface's tab is attached, as activeDashboardToolManifest
   * keeps its tools. Cleared when the tab is detached, restored when it is reattached.
   */
  private readonly activeSurfaceContext = new SurfaceContextTracker();

  /** Names of currently registered dashboard-specific tools (for cleanup on switch) */
  private activeDashboardToolNames: string[] = [];

  /** The app that was active when the current surface registered its tools — the key to telling a
   *  surface's tools from a previous app's once the user switches apps. */
  private activeDashboardToolsAppId: string | null = null;

  /**
   * Drops the previous app's surface tools when the user switches apps.
   *
   * A surface registers its tools when it loads and nothing unregistered them when the user left it, so
   * after an app switch the co-agent was still offered (and could run) tools of a screen that is no
   * longer there — until the new surface happened to register its own. They are cleared from the async
   * agent client, the realtime ContextTool registry and the streamed capability manifest alike. A
   * surface that already registered for the NEW app is left alone (its recorded app id matches).
   */
  private clearStaleSurfaceTools(): void {
    const activeAppId = this.appManager.GetActiveApp()?.ID ?? null;
    const hasSurfaceTools = this.activeDashboardToolNames.length > 0 || this.activeDashboardToolManifest.length > 0;
    if (!hasSurfaceTools || this.activeDashboardToolsAppId === activeAppId) {
      return;
    }
    for (const toolName of this.activeDashboardToolNames) {
      this.agentClient.UnregisterTool(toolName);
    }
    this.activeDashboardToolNames = [];
    this.activeDashboardToolManifest = [];
    this.activeDashboardToolsAppId = null;
    this.realtimeSession.UnregisterAppClientTools(REALTIME_SURFACE_TOOL_OWNER);
  }

  /** Capability manifest (names + schemas) of the active surface's tools, persisted so it can be
   *  merged into every snapshot (re)build — see handleAgentContextUpdate for why. */
  private activeDashboardToolManifest: ClientToolMetadata[] = [];

  /** The full client-tool manifest the agent should see: always-available globals + the active
   *  surface's persisted tools. Used by every AppContextSnapshot build so the surface tools are
   *  never dropped when the snapshot is rebuilt (the bug this fixes). NOTE: a known follow-up is
   *  that on cross-app navigation the prior app's surface tools can linger until the new surface
   *  registers — the proper place to clear/re-register per the tab lifecycle is the
   *  ComponentCacheManager (it already caches each component's AgentClientTools for that purpose). */
  private get currentToolManifest(): ClientToolMetadata[] {
    return [...this.globalToolManifest, ...this.activeDashboardToolManifest, ...this.tourSessionToolManifest];
  }

  private applyTourContext(snapshot: AppContextSnapshot): ExplorerAppContextSnapshot {
    if (!this.latestTourContext) {
      return snapshot;
    }
    const available = this.latestTourContext.AvailableTours.slice(0, 3);
    const additional = {
      ...(snapshot.AdditionalContext ?? {}),
      Tours: {
        ActiveTour: this.latestTourContext.ActiveTour,
        AvailableTours: available,
      },
    };
    return {
      ...snapshot,
      AdditionalContext: additional,
      ActiveTour: this.latestTourContext.ActiveTour,
      AvailableTours: available,
    };
  }

  private attachTourAgentBridge(): void {
    if (!this.tourHost) {
      return;
    }
    const bridge: ITourHostAgentBridge = {
      RegisterGlobalTools: (tools: TourClientToolDefinition[]) => {
        for (const existing of this.tourGlobalToolNames) {
          this.agentClient.UnregisterTool(existing);
        }
        const ownedNames = new Set(this.tourGlobalToolNames);
        this.globalAgentTools = this.globalAgentTools.filter((t) => !ownedNames.has(t.Name));
        this.globalToolManifest = this.globalToolManifest.filter((t) => !ownedNames.has(t.Name));

        this.tourGlobalToolNames = tools.map((t) => t.Name);
        for (const tool of tools) {
          const wrappedHandler = async (params: Record<string, unknown>) =>
            tool.Handler(params) as Promise<{ Success: boolean; Data?: Record<string, unknown>; ErrorMessage?: string }>;
          this.agentClient.RegisterTool({
            Name: tool.Name,
            Description: tool.Description,
            ParameterSchema: tool.InputSchema,
            Handler: wrappedHandler,
          });
          this.globalAgentTools.push({ Name: tool.Name, Handler: wrappedHandler });
          this.globalToolManifest.push({
            Name: tool.Name,
            Description: tool.Description,
            InputSchema: tool.InputSchema,
          });
        }

        this.realtimeSession.RegisterAppClientTools(this.globalAgentTools, REALTIME_GLOBAL_TOOL_OWNER);
        this.refreshSnapshotTools();
      },
      RegisterSessionTools: (tools: TourClientToolDefinition[]) => {
        for (const existing of this.tourSessionToolNames) {
          this.agentClient.UnregisterTool(existing);
        }
        this.tourSessionToolNames = tools.map((t) => t.Name);
        this.tourSessionToolManifest = tools.map((t) => ({
          Name: t.Name,
          Description: t.Description,
          InputSchema: t.InputSchema,
        }));
        for (const tool of tools) {
          this.agentClient.RegisterTool({
            Name: tool.Name,
            Description: tool.Description,
            ParameterSchema: tool.InputSchema,
            Handler: (params) =>
              tool.Handler(params) as Promise<{ Success: boolean; Data?: Record<string, unknown>; ErrorMessage?: string }>,
          });
        }
        this.realtimeSession.RegisterAppClientTools(
          tools.map((t) => ({
            Name: t.Name,
            Description: t.Description,
            InputSchema: t.InputSchema,
            Handler: async (params: Record<string, unknown>) => WithoutMedia(await t.Handler(params)),
          })),
          REALTIME_TOUR_SESSION_TOOL_OWNER,
        );
        this.refreshSnapshotTools();
      },
      ClearSessionTools: () => {
        for (const existing of this.tourSessionToolNames) {
          this.agentClient.UnregisterTool(existing);
        }
        this.tourSessionToolNames = [];
        this.tourSessionToolManifest = [];
        this.realtimeSession.UnregisterAppClientTools(REALTIME_TOUR_SESSION_TOOL_OWNER);
        this.refreshSnapshotTools();
      },
      UpdateContextSnapshot: (tourSnapshot: TourActiveContextSnapshot) => {
        this.latestTourContext = tourSnapshot;
        if (this.AppContextSnapshot) {
          this.AppContextSnapshot = this.applyTourContext(this.AppContextSnapshot);
          this.navigationService.PublishAppContextSnapshot(this.AppContextSnapshot);
          this.realtimeSession.UpdateAppContext(this.AppContextSnapshot);
          this.cdr.detectChanges();
        }
      },
    };
    this.tourHost.AttachAgentBridge(bridge);
  }

  private refreshSnapshotTools(): void {
    if (!this.AppContextSnapshot) {
      return;
    }
    this.AppContextSnapshot = {
      ...this.AppContextSnapshot,
      Capabilities: { ...this.AppContextSnapshot.Capabilities, Tools: this.currentToolManifest },
    };
    this.navigationService.PublishAppContextSnapshot(this.AppContextSnapshot);
    this.realtimeSession.UpdateAppContext(this.AppContextSnapshot);
    this.cdr.detectChanges();
  }

  /** Register Explorer-specific client tool handlers with the AgentClientService */
  /**
   * Global client tools (Name + Handler), captured so the REALTIME co-agent's `ContextTool` can
   * execute them too — not just the async chat agent. Merged with the active surface's tools in
   * {@link handleAgentContextUpdate}. Without this, the realtime ContextTool can't perform
   * NavigateToApp / NavigateToRecord / etc. and the co-agent falls back to (failing) delegation.
   */
  private globalAgentTools: Array<{ Name: string; Handler: (params: Record<string, unknown>) => Promise<unknown> | unknown }> = [];

  /**
   * Catalog (name + description + schema, no handlers) of the global tools, merged into
   * {@link AppContextSnapshot}.Capabilities.Tools so the realtime context note tells the co-agent
   * HOW to call NavigateToApp/NavigateToRecord/etc. (their params) — not just that they exist.
   */
  private globalToolManifest: ClientToolMetadata[] = [];

  /**
   * Case-insensitive parameter lookup across candidate keys. The realtime co-agent calls tools via
   * the ContextTool proxy and can vary the casing/name of a parameter ('AppName' vs 'appName' vs
   * 'name'/'target'); this makes the global nav handlers tolerant so a correct VALUE isn't lost to a
   * keying mismatch. Returns the first non-empty match, else undefined.
   */
  private readToolParam(params: Record<string, unknown>, ...keys: string[]): string | undefined {
    const lowerMap = new Map<string, unknown>();
    for (const [k, v] of Object.entries(params ?? {})) {
      lowerMap.set(k.toLowerCase(), v);
    }
    for (const key of keys) {
      const v = lowerMap.get(key.toLowerCase());
      if (v != null && String(v).trim().length > 0) {
        return String(v);
      }
    }
    return undefined;
  }

  /**
   * Guards the global NavigateToRecord tool, which opens ONE specific record. Returns an actionable
   * message (so the agent opens the entity list instead) when `recordId` is missing or a sentinel
   * the model invents to mean "all records" (e.g. "__ALL__", "all", "*"), or `null` when the key is
   * plausible. Without this, a hallucinated key routes to a broken record-load page yet the tool
   * still reports success.
   */
  private invalidRecordKeyMessage(entityName: string, entityInfo: EntityInfo | undefined, recordId: string): string | null {
    const sentinels = new Set(['', '__all__', 'all', '*', 'none', 'null', 'undefined', 'list', 'records']);
    if (sentinels.has(recordId.trim().toLowerCase())) {
      return `"${recordId || '(empty)'}" is not a specific record key, so NavigateToRecord cannot open it. ` +
        `NavigateToRecord opens ONE existing record by its primary key. To show ALL records of ` +
        `"${entityInfo?.Name ?? entityName}", open the entity in Data Explorer with the OpenEntity tool ` +
        `(or navigate to that app), then filter/sort there.`;
    }
    return null;
  }

  private registerClientTools(): void {
    // Register each global tool on BOTH the async agent-client AND capture it for the realtime
    // session (one set of handlers, both agents) + the streamed capability manifest (schemas).
    this.globalAgentTools = [];
    this.globalToolManifest = [];
    const register = (tool: {
      Name: string;
      Description: string;
      ParameterSchema: Record<string, unknown>;
      Handler: (params: Record<string, unknown>) => Promise<{ Success: boolean; Data?: Record<string, unknown>; ErrorMessage?: string }>;
    }): void => {
      this.agentClient.RegisterTool(tool);
      this.globalAgentTools.push({ Name: tool.Name, Handler: tool.Handler });
      this.globalToolManifest.push({ Name: tool.Name, Description: tool.Description, InputSchema: tool.ParameterSchema });
    };
    register({
      Name: 'NavigateToRecord',
      Description: 'Open ONE specific, existing entity record by its primary key (the record\'s ID). ' +
        'Use only when you have a concrete record id/key. Do NOT use this to browse, list, or "see all" ' +
        'records of an entity — for that, open the entity in Data Explorer with the OpenEntity tool.',
      ParameterSchema: {
        type: 'object',
        properties: {
          EntityName: { type: 'string' },
          RecordID: { type: 'string', description: 'The primary key of a single existing record (e.g. a GUID). Not a placeholder like "all".' }
        },
        required: ['EntityName', 'RecordID']
      },
      Handler: async (params) => {
        const entityName = this.readToolParam(params, 'EntityName', 'entity') ?? '';
        const recordId = this.readToolParam(params, 'RecordID', 'recordId', 'id', 'record') ?? '';
        const md = this.ProviderToUse;
        const entityInfo = md.EntityByName(entityName);
        // Guard: this tool opens ONE record. Reject a missing / sentinel / non-record key (e.g. an
        // agent inventing "__ALL__" to mean "all records") so we never route to a broken
        // record-load page — return actionable feedback so the agent opens the entity list instead.
        const invalid = this.invalidRecordKeyMessage(entityName, entityInfo, recordId);
        if (invalid) {
          return { Success: false, ErrorMessage: invalid };
        }
        const pkey = CompositeKey.FromURLSegment(entityInfo, recordId);
        // The AGENT opened this, from the chat — same origin as overlay
        // clicks, never the page the user happens to be standing on.
        this.navigationService.OpenEntityRecord(entityName, pkey, {
          recordSource: this.chatOverlayRecordSource()
        });
        return { Success: true, Data: { Navigated: true } };
      }
    });

    register({
      Name: 'NavigateToApp',
      Description: 'Navigate to a specific application and optionally a nav item within it',
      ParameterSchema: {
        type: 'object',
        properties: {
          AppName: { type: 'string', description: 'Application name' },
          NavItemName: { type: 'string', description: 'Optional nav item/tab within the app' }
        },
        required: ['AppName']
      },
      Handler: async (params) => {
        const appName = this.readToolParam(params, 'AppName', 'app', 'application', 'name', 'target') ?? '';
        const navItemName = this.readToolParam(params, 'NavItemName', 'navItem', 'tab', 'section');

        // If currently in full chat workspace, hand conversation to overlay for continuity
        if (this.IsChatRoute) {
          const activeConvoId = this.bridge.ActiveConversationID$.value;
          if (activeConvoId) {
            this.bridge.SwitchToOverlay(activeConvoId);
          }
        }

        // Resolve app ID and navigate
        const md = this.ProviderToUse;
        const app = md.Applications.find(a => a.Name.toLowerCase() === appName.toLowerCase());
        if (!app) {
          return { Success: false, ErrorMessage: `Application '${appName}' not found` };
        }
        if (navItemName) {
          await this.navigationService.OpenNavItemByName(navItemName, undefined, app.ID);
        } else {
          await this.navigationService.SwitchToApp(app.ID);
        }

        return { Success: true, Data: { Navigated: true, AppName: appName, NavItemName: navItemName } };
      }
    });

    register({
      Name: 'Sleep',
      Description: 'Wait for a specified number of seconds',
      ParameterSchema: {
        type: 'object',
        properties: {
          Seconds: { type: 'number', description: 'Number of seconds to wait (1-120)' }
        },
        required: ['Seconds']
      },
      Handler: async (params) => {
        const seconds = Math.min(120, Math.max(1, Number(params['Seconds']) || 5));
        await new Promise(resolve => setTimeout(resolve, seconds * 1000));
        return { Success: true, Data: { SleptSeconds: seconds } };
      }
    });

    register({
      Name: 'CopyToClipboard',
      Description: 'Copy text to the user\'s clipboard. Use when the user asks to copy something or when generating content the user will want to paste elsewhere (SQL, code, formatted data).',
      ParameterSchema: {
        type: 'object',
        properties: {
          Text: { type: 'string', description: 'The text to copy to the clipboard' }
        },
        required: ['Text']
      },
      Handler: async (params) => {
        const text = String(params['Text'] || '');
        try {
          await navigator.clipboard.writeText(text);
          return { Success: true, Data: { CopiedLength: text.length } };
        } catch {
          return { Success: false, ErrorMessage: 'Clipboard access denied by browser' };
        }
      }
    });

    register({
      Name: 'ShowNotification',
      Description: 'Show a toast notification to the user. Use for confirmations, status updates, or alerts that don\'t need a chat message response.',
      ParameterSchema: {
        type: 'object',
        properties: {
          Message: { type: 'string', description: 'The notification message text' },
          Type: { type: 'string', description: 'Notification type: info, success, warning, or error', enum: ['info', 'success', 'warning', 'error'] },
          DurationMs: { type: 'number', description: 'How long to show the notification in milliseconds (default 3000)' }
        },
        required: ['Message']
      },
      Handler: async (params) => {
        const message = String(params['Message'] || '');
        const type = (String(params['Type'] || 'info')) as 'info' | 'success' | 'warning' | 'error';
        const duration = Number(params['DurationMs']) || 3000;
        this.notifications.CreateSimpleNotification(message, type, duration);
        return { Success: true, Data: { Shown: true } };
      }
    });

    register({
      Name: 'OpenBrowserTab',
      Description: 'Open a URL in a new browser tab. Use when the user asks to visit an external website, view documentation, or open any URL outside the current application.',
      ParameterSchema: {
        type: 'object',
        properties: {
          URL: { type: 'string', description: 'The full URL to open (must start with http:// or https://)' },
          Label: { type: 'string', description: 'Optional descriptive label for the tab' }
        },
        required: ['URL']
      },
      Handler: async (params) => {
        const url = String(params['URL'] || '');
        if (!url.startsWith('http://') && !url.startsWith('https://')) {
          return { Success: false, ErrorMessage: 'URL must start with http:// or https://' };
        }
        window.open(url, '_blank', 'noopener,noreferrer');
        return { Success: true, Data: { OpenedURL: url } };
      }
    });

    register({
      Name: 'SetTheme',
      Description: 'Switch the application between dark mode and light mode. Use when the user asks for dark mode, light mode, or to toggle the theme.',
      ParameterSchema: {
        type: 'object',
        properties: {
          Mode: { type: 'string', description: 'The theme mode to set', enum: ['dark', 'light', 'toggle'] }
        },
        required: ['Mode']
      },
      Handler: async (params) => {
        const mode = String(params['Mode'] || 'toggle').toLowerCase();
        if (mode === 'toggle') {
          this.ToggleTheme();
        } else {
          this.IsDarkMode = mode === 'dark';
          localStorage.setItem(MJExplorerAppComponent.THEME_STORAGE_KEY, this.IsDarkMode ? 'dark' : 'light');
          this.applyThemeToDOM();
        }
        return { Success: true, Data: { CurrentMode: this.IsDarkMode ? 'dark' : 'light' } };
      }
    });

    // Make the global tools available to the realtime co-agent's ContextTool from the start, under their
    // own owner key (handleAgentContextUpdate registers the active surface's tools under another).
    this.realtimeSession.RegisterAppClientTools(this.globalAgentTools, REALTIME_GLOBAL_TOOL_OWNER);
  }

  /**
   * Build the health check URL off the MJAPI URL and start the connectivity polling service.
   */
  private startConnectivityMonitoring(): void {
    // MJAPI_URI when configured (MJ #5674); otherwise the pre-#5674 origin-relative URL.
    const mjapiUrl = ResolveMJAPIURL(this.environment.MJAPI_URI);
    const healthUrl = mjapiUrl ? `${mjapiUrl}/healthcheck` : new URL('/healthcheck', this.environment.GRAPHQL_URI).toString();
    this.connectivityService.Start(healthUrl);
  }

  /**
   * Validates that required environment variables are present before auth initialization.
   * Surfaces clear error messages via SystemValidationService instead of letting the app
   * crash with cryptic runtime errors like "can't read endsWith() on undefined".
   * A provider resolved from the server's catalog supplies its own settings (see
   * {@link ValidateExplorerEnvironment}).
   */
  private validateEnvironment(): boolean {
    const issues = ValidateExplorerEnvironment(this.environment, !!this.authResolution?.active);
    for (const issue of issues) {
      this.validationService.addIssue(issue);
    }
    return issues.length === 0;
  }

  /**
   * Load saved theme preference from localStorage, falling back to OS preference.
   *
   * Reads the same THEME_STORAGE_KEY ('mj-theme') the inline pre-paint script
   * reads, so both paths reach the same decision and Angular bootstrap doesn't
   * override the script's correct first-paint setting.
   */
  private applyLoginTheme(): void {
    const saved = localStorage.getItem(MJExplorerAppComponent.THEME_STORAGE_KEY);
    if (saved) {
      this.IsDarkMode = saved === 'dark';
    } else {
      this.IsDarkMode = window.matchMedia('(prefers-color-scheme: dark)').matches;
    }
    this.applyThemeToDOM();
  }

  /** Loads the published sign-in page (usually already fetched by the app's bootstrap preload). */
  private async loadPublishedLoginScreen(): Promise<void> {
    if (!this.UsePublishedLoginScreen) return;
    const screen = await LoginScreenLoader.Load(this.environment.GRAPHQL_URI, undefined, this.environment.MJAPI_URI);
    if (!screen) return;
    this.PublishedLoginScreen = screen;
    this.refreshLoginStyle();
    this.cdr.detectChanges();
  }

  /** The brand's stock mapping differs by color mode, so this follows the login screen's theme toggle. */
  private refreshLoginStyle(): void {
    const screen = this.PublishedLoginScreen;
    this.LoginDesignStyle = screen
      ? { ...LoginThemeTokens(screen.Seeds, this.IsDarkMode), ...LoginDesignTokens(screen.Design) }
      : {};
  }

  /**
   * Set or remove the data-theme attribute on the document root
   */
  private applyThemeToDOM(): void {
    if (this.IsDarkMode) {
      this.Document.documentElement.setAttribute('data-theme', 'dark');
    } else {
      this.Document.documentElement.removeAttribute('data-theme');
    }
    this.refreshLoginStyle();
  }

  /**
   * Toggle between light and dark themes, persisting the choice
   */
  public ToggleTheme(): void {
    this.IsDarkMode = !this.IsDarkMode;
    localStorage.setItem(MJExplorerAppComponent.THEME_STORAGE_KEY, this.IsDarkMode ? 'dark' : 'light');
    this.applyThemeToDOM();
  }

  /**
   * Render a pre-shell guard component as a full-page overlay.
   * The component should emit a 'completed' event when done.
   */
  private renderPreShellOverlay(componentType: Type<unknown>): void {
    this._preShellOverlayRef = this.viewContainerRef.createComponent(componentType, {
      environmentInjector: this.environmentInjector
    });

    // Listen for a 'completed' output if the component has one
    const instance = this._preShellOverlayRef.instance as Record<string, unknown>;
    if (instance['completed'] && typeof (instance['completed'] as { subscribe?: Function }).subscribe === 'function') {
      (instance['completed'] as { subscribe: (fn: () => void) => void }).subscribe(() => {
        this.dismissPreShellOverlay();
      });
    }
  }

  /**
   * Dismiss the pre-shell overlay and proceed to normal shell rendering.
   * Reloads the page first so the user never sees a flash of stale shell state
   * (e.g., "No Applications") while the old context is still in memory.
   */
  private dismissPreShellOverlay(): void {
    // Reload first — the shell needs a full bootstrap to pick up new roles/context.
    // Cleanup happens implicitly when the page unloads.
    window.location.href = '/';
  }
}
