import { Injectable, OnDestroy, inject } from '@angular/core';
import { BehaviorSubject, Subscription } from 'rxjs';
import { IndexByUUID, UUIDsEqual } from '@memberjunction/global';
import {
  CompositeKey,
  EntityInfo,
  PermissionConstrainedError,
  RunView,
  SetProvider,
  UserInfo,
  type PublicAuthProviderInfo,
} from '@memberjunction/core';
import {
  ArtifactMetadataEngine,
  ConversationEngine,
  DashboardEngine,
  MJApplicationEntity,
  MJArtifactEntity,
  MJConversationEntity,
  MJDashboardCategoryEntity,
  MJDashboardEntity,
  MJEnvironmentEntityExtended,
  MJUserNotificationEntity,
  MJUserNotificationTypeEntity,
  UserInfoEngine,
} from '@memberjunction/core-entities';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import {
  GraphQLDataProvider,
  GraphQLProviderConfigData,
  SetupGraphQLClient,
} from '@memberjunction/graphql-dataprovider';
import {
  AuthProviderCatalog,
  DesktopBridgeService,
  type DesktopBridgeAuthProvider,
  type DesktopBridgeAuthSession,
  type DesktopBridgeAuthSessionChangedEvent,
  type DesktopBridgePkceStartRequest,
  type DesktopBridgePlatform,
  type DesktopBridgePrimaryRoute,
  type DesktopBridgeUpdateSnapshot,
  type DesktopShellNavigateEvent,
  type DesktopWorkspaceSummary,
} from '@memberjunction/ng-auth-services';
import { ReleaseRecordingShardsAtLogout } from '@memberjunction/realtime-runtime';
import type { PublicLoginScreen, ThemeLogos, ThemeSeeds } from '@memberjunction/theme-engine';
import type { DesktopSafeRuntimeBrandConfig } from '../../src/main/desktop-brand-config';
import type { CompanionRecentItem } from '../../src/main/desktop-companion-windows';
import { ParseMjDeepLink, type ParsedMjDeepLink } from '../../src/main/notifications-and-deeplinks';
import {
  BuildDesktopOverlayThemeCss,
  FetchDesktopClientVersionPolicy,
  FetchDesktopLoginScreen,
  IsDesktopPolicyVersionBelowMinimum,
  type DesktopClientVersionPolicy,
} from '../../src/main/desktop-runtime-policy';

/** Active top-level desktop navigation surface. */
export type DesktopWorkspaceSection =
  | 'chat'
  | 'dashboards'
  | 'explorer'
  | 'artifacts'
  | 'livekit'
  | 'app';

/** Color theme mode controlled by the native desktop chrome. */
export type DesktopThemeMode = 'light' | 'dark';

/** Connection status for the desktop workspace against MJAPI. */
export type DesktopConnectionStatus = 'disconnected' | 'discovering' | 'connecting' | 'connected' | 'offline';

/** Immutable snapshot of the desktop shell runtime state. */
export interface DesktopShellViewState {
  readonly Theme: DesktopThemeMode;
  readonly Platform: DesktopBridgePlatform;
  readonly IsElectron: boolean;
  readonly BridgeVersion: string | null;
  readonly IsMaximized: boolean;
  readonly IsTearOffWindow: boolean;
  readonly TearOffDashboardId: string | null;
  readonly IsWorkspacePickerMode: boolean;
  readonly IsConnectingWorkspace: boolean;
  readonly ServerUrl: string;
  readonly ConnectionStatus: DesktopConnectionStatus;
  readonly StatusMessage: string | null;
  readonly ErrorMessage: string | null;
  readonly IsOffline: boolean;
  readonly BrandConfig: DesktopSafeRuntimeBrandConfig | null;
  readonly LoginScreen: PublicLoginScreen | null;
  readonly ClientVersionPolicy: DesktopClientVersionPolicy | null;
  readonly ForceUpdateRequired: boolean;
  readonly EffectiveDisplayName: string;
  readonly EffectiveLogos: ThemeLogos;
  readonly DesktopControlEnabled: boolean;
  readonly AllowDevAuth: boolean;
  readonly DiscoveredProviders: readonly PublicAuthProviderInfo[];
  readonly ActiveSection: DesktopWorkspaceSection;
  readonly ActiveAppSlug: string | null;
  readonly SelectedConversationId: string | null;
  readonly SelectedDashboardId: string | null;
  readonly SelectedDashboardCanEdit: boolean;
  readonly SelectedEntityName: string | null;
  readonly SelectedRecordId: string | null;
  readonly SelectedArtifactId: string | null;
  readonly CurrentUser: UserInfo | null;
  readonly EnvironmentId: string;
  readonly Applications: readonly MJApplicationEntity[];
  readonly Dashboards: readonly MJDashboardEntity[];
  readonly DashboardCategories: readonly MJDashboardCategoryEntity[];
  readonly Entities: readonly EntityInfo[];
  readonly Artifacts: readonly MJArtifactEntity[];
  readonly Conversations: readonly MJConversationEntity[];
  readonly AvailableAgents: readonly { readonly Id: string; readonly Name: string }[];
  readonly SelectedAgentId: string | null;
  readonly SelectedAgentName: string | null;
  readonly RecentNotifications: readonly CompanionRecentItem[];
  readonly UnreadNotificationCount: number;
  readonly VoiceSessionRequested: boolean;
  readonly VoiceSessionRequestNonce: number;
  readonly ActiveVoiceAgentId: string | null;
  readonly ActiveVoiceAgentName: string | null;
  readonly PendingComposerDraft: string | null;
  readonly PendingComposerAgentMention: string | null;
  readonly UpdateSnapshot: DesktopBridgeUpdateSnapshot | null;
  readonly SavedWorkspaces: readonly DesktopWorkspaceSummary[];
}

const DEFAULT_API_URL = 'http://localhost:4000/graphql';
const DEFAULT_DISCOVERY_TIMEOUT_MS = 3500; // Fast pre-auth server discovery timeout so cold start never stalls
const DEFAULT_DEV_TOKEN_TTL_MS = 60 * 60 * 1000; // 1h fallback TTL if JWT exp claim is absent
const MAX_COMPANION_NOTIFICATIONS = 10; // Compact recent notification slice mirrored into the Tray Popover

/**
 * Central reactive state coordinator for the bundled Angular 21 Desktop L3 shell.
 *
 * Manages:
 * - Pre-auth server discovery (`GET /auth/login-screen` + `GET /auth/providers`)
 * - Encrypted session persistence via `window.mjDesktopBridge.Auth` (`safeStorage`, zero browser WebStorage)
 * - Live GraphQL client initialization (`SetupGraphQLClient`) + core MJ engine hydration
 * - Dynamic `MJ: Applications`, `MJ: Dashboards`, `MJ: Artifacts`, `MJ: Conversations`, and `EntityInfo` lists
 * - Hash route parsing (`#/tearoff/dashboard/:id`, `#/chat/:id`, `#/explorer/:entity/:id`, `#/app/:slug`)
 * - Incoming `mj://` deep links and native OS menu navigation events
 */
@Injectable({
  providedIn: 'root',
})
export class DesktopShellStateService implements OnDestroy {
  private readonly bridge = inject(DesktopBridgeService);
  private readonly subscriptions = new Subscription();

  private readonly stateSubject: BehaviorSubject<DesktopShellViewState>;
  private graphqlProvider: GraphQLDataProvider | null = null;
  private suppressMainRouteSync = false;
  private runtimeHydrationSeq = 0;
  private lastHydratedPolicyServerUrl: string | null = null;
  private lastHydratedBrandServerUrl: string | null = null;
  private readonly onlineHandler = (): void => this.handleOnlineStateChanged(true);
  private readonly offlineHandler = (): void => this.handleOnlineStateChanged(false);
  private readonly hashChangeHandler = (): void => this.applyHashRoute(window.location.hash);

  constructor() {
    const initialPlatform: DesktopBridgePlatform = this.bridge.Platform ?? detectBrowserPlatform();
    const initialHash = typeof window !== 'undefined' ? window.location.hash : '';
    const tearOffId = parseTearOffDashboardIdFromHash(initialHash);
    const initialWorkspacePickerMode = isWorkspacePickerHash(initialHash);
    const initialTheme: DesktopThemeMode = detectInitialTheme();

    this.stateSubject = new BehaviorSubject<DesktopShellViewState>({
      Theme: initialTheme,
      Platform: initialPlatform,
      IsElectron: this.bridge.IsElectron,
      BridgeVersion: this.bridge.BridgeVersion,
      IsMaximized: false,
      IsTearOffWindow: tearOffId !== null,
      TearOffDashboardId: tearOffId,
      IsWorkspacePickerMode: initialWorkspacePickerMode,
      IsConnectingWorkspace: false,
      ServerUrl: DEFAULT_API_URL,
      ConnectionStatus: 'disconnected',
      StatusMessage: null,
      ErrorMessage: null,
      IsOffline: typeof navigator !== 'undefined' ? !navigator.onLine : false,
      BrandConfig: null,
      LoginScreen: null,
      ClientVersionPolicy: null,
      ForceUpdateRequired: false,
      EffectiveDisplayName: 'Desktop Workspace',
      EffectiveLogos: {},
      DesktopControlEnabled: false,
      AllowDevAuth: resolveInitialAllowDevAuth(this.bridge.IsElectron),
      DiscoveredProviders: [],
      ActiveSection: tearOffId ? 'dashboards' : 'chat',
      ActiveAppSlug: null,
      SelectedConversationId: null,
      SelectedDashboardId: tearOffId,
      SelectedDashboardCanEdit: false,
      SelectedEntityName: null,
      SelectedRecordId: null,
      SelectedArtifactId: null,
      CurrentUser: null,
      EnvironmentId: MJEnvironmentEntityExtended.DefaultEnvironmentID,
      Applications: [],
      Dashboards: [],
      DashboardCategories: [],
      Entities: [],
      Artifacts: [],
      Conversations: [],
      AvailableAgents: [],
      SelectedAgentId: null,
      SelectedAgentName: null,
      RecentNotifications: [],
      UnreadNotificationCount: 0,
      VoiceSessionRequested: false,
      VoiceSessionRequestNonce: 0,
      ActiveVoiceAgentId: null,
      ActiveVoiceAgentName: null,
      PendingComposerDraft: null,
      PendingComposerAgentMention: null,
      UpdateSnapshot: null,
      SavedWorkspaces: [],
    });
    applyDocumentThemeAttribute(initialTheme);
  }

  /** Observable stream of the immutable desktop shell state. */
  public get State$() {
    return this.stateSubject.asObservable();
  }

  /** Synchronous snapshot of the current desktop shell state. */
  public get Snapshot(): DesktopShellViewState {
    return this.stateSubject.value;
  }

  /** Active connected GraphQLDataProvider, if signed in. */
  public get Provider(): GraphQLDataProvider | null {
    return this.graphqlProvider;
  }

  /** Initializes Electron bridge listeners, loads stamped brand fallback, restores `safeStorage` session if present, and discovers server auth. */
  public async Initialize(): Promise<void> {
    this.wireWindowAndBridgeListeners();
    this.applyHashRoute(typeof window !== 'undefined' ? window.location.hash : '');
    await this.loadStampedBrandFallback();

    if (this.bridge.IsElectron) {
      await this.refreshElectronBridgeState();
    }

    const restoredSession = await this.tryRestoreSafeStorageSession();
    if (restoredSession) {
      const connected = await this.connectRestoredSession(restoredSession);
      if (!connected) {
        void this.HydrateRuntimeBrandAndVersionPolicy(this.Snapshot.ServerUrl);
      }
    } else {
      // Non-blocking boot hydration of /auth/login-screen?appSlug=... and /client-version-policy
      // when a stamped brand or explicit non-default server URL is configured. Avoids unsolicited
      // ERR_CONNECTION_REFUSED probes against the unconfigured localhost:4000 placeholder on fresh installs.
      const brandConfig = this.Snapshot.BrandConfig;
      const hasConfiguredBootServer =
        brandConfig !== null &&
        (brandConfig.slug !== 'memberjunction' ||
          normalizeGraphqlEndpoint(brandConfig.api.defaultServerUrl) !==
            normalizeGraphqlEndpoint(DEFAULT_API_URL));
      if (hasConfiguredBootServer) {
        void this.HydrateRuntimeBrandAndVersionPolicy(this.Snapshot.ServerUrl);
      }
      const brandName = brandConfig?.displayName?.trim();
      this.patchState({
        ConnectionStatus: 'disconnected',
        StatusMessage: brandName
          ? `Sign in to ${brandName} using your configured API workspace.`
          : 'Enter your Workspace or API server URL and click Connect Workspace or Discover.',
      });
    }
  }

  private async loadStampedBrandFallback(): Promise<void> {
    if (typeof fetch !== 'function' || typeof window === 'undefined') {
      return;
    }
    const brandConfigUrl =
      window.location?.protocol === 'app:'
        ? 'app://mj-shell/brand-config.json'
        : null;
    if (!brandConfigUrl) {
      return;
    }
    try {
      const response = await fetch(brandConfigUrl, { method: 'GET' });
      if (!response.ok) {
        return;
      }
      const parsed = (await response.json()) as DesktopSafeRuntimeBrandConfig;
      if (!parsed || typeof parsed !== 'object' || typeof parsed.slug !== 'string') {
        return;
      }
      const nextServerUrl =
        typeof parsed.api?.defaultServerUrl === 'string' && parsed.api.defaultServerUrl.trim().length > 0
          ? parsed.api.defaultServerUrl.trim()
          : this.Snapshot.ServerUrl;
      const effectiveDisplayName =
        parsed.displayName?.trim() || parsed.productName?.trim() || 'Desktop Workspace';
      const nextAllowDevAuth =
        typeof parsed.allowDevAuth === 'boolean'
          ? parsed.allowDevAuth
          : this.Snapshot.AllowDevAuth;
      this.patchState({
        BrandConfig: parsed,
        ServerUrl: nextServerUrl,
        EffectiveDisplayName: effectiveDisplayName,
        EffectiveLogos: parsed.logos ?? {},
        DesktopControlEnabled: parsed.capabilities?.desktopControlEnabled === true,
        AllowDevAuth: nextAllowDevAuth,
      });
      this.applyBrandFallbackTheme(parsed);
      if (typeof document !== 'undefined' && effectiveDisplayName) {
        document.title = effectiveDisplayName;
      }
    } catch {
      // Non-fatal: continue with brand-neutral MemberJunction defaults
    }
  }

  private applyBrandFallbackTheme(brandConfig: DesktopSafeRuntimeBrandConfig): void {
    if (!brandConfig.themeFallback?.primary) {
      return;
    }
    const slug = brandConfig.slug?.trim().toLowerCase() ?? 'brand';
    this.applyThemeOverlaySeeds(
      slug,
      {
        primary: brandConfig.themeFallback.primary,
        ...(brandConfig.themeFallback.accent ? { accent: brandConfig.themeFallback.accent } : {}),
        ...(brandConfig.themeFallback.tertiary ? { tertiary: brandConfig.themeFallback.tertiary } : {}),
        ...(brandConfig.themeFallback.neutralChroma !== undefined
          ? { neutralChroma: brandConfig.themeFallback.neutralChroma }
          : {}),
        ...(brandConfig.themeFallback.radius !== undefined ? { radius: brandConfig.themeFallback.radius } : {}),
        ...(brandConfig.themeFallback.fontFamily ? { fontFamily: brandConfig.themeFallback.fontFamily } : {}),
        ...(brandConfig.themeFallback.fontFamilyMono ? { fontFamilyMono: brandConfig.themeFallback.fontFamilyMono } : {}),
      },
      brandConfig.logos ?? {},
      {
        '--mj-brand-primary': brandConfig.themeFallback.primary,
        ...(brandConfig.themeFallback.accent ? { '--mj-brand-accent': brandConfig.themeFallback.accent } : {}),
      }
    );
  }

  private applyThemeOverlaySeeds(
    rawSlug: string,
    seeds: ThemeSeeds,
    logos: ThemeLogos,
    overrides?: Record<string, string>
  ): void {
    if (typeof document === 'undefined' || !seeds.primary) {
      return;
    }
    const slug = SAFE_BRAND_SLUG_REGEX.test(rawSlug.trim().toLowerCase()) ? rawSlug.trim().toLowerCase() : 'brand';
    try {
      const css = BuildDesktopOverlayThemeCss(slug, seeds, logos, overrides);
      const styleId = 'mj-desktop-brand-fallback-theme';
      let styleEl = document.getElementById(styleId) as HTMLStyleElement | null;
      if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.id = styleId;
        document.head.appendChild(styleEl);
      }
      styleEl.textContent = css;
      document.documentElement.setAttribute('data-theme-overlay', slug);
    } catch {
      // Non-fatal fallback
    }
  }

  /**
   * Fetches `GET /auth/login-screen?appSlug=...` and `GET /client-version-policy?...` from the
   * target MJAPI server, applies `ThemeEngine.Derive(seeds)` CSS variables & logos dynamically
   * pre-auth and post-auth, and updates hard-update gate state. Silently keeps stamped
   * `brand-stamped.json` fallback when offline or unreachable.
   */
  public async HydrateRuntimeBrandAndVersionPolicy(
    rawServerUrl: string,
    appSlugOverride?: string | null
  ): Promise<{ readonly LoginScreen: PublicLoginScreen | null; readonly VersionPolicy: DesktopClientVersionPolicy | null }> {
    const normalizedUrl = normalizeGraphqlEndpoint(rawServerUrl);
    const requestSeq = ++this.runtimeHydrationSeq;
    const initialSnap = this.Snapshot;
    const effectiveSlug = appSlugOverride?.trim().toLowerCase() || initialSnap.BrandConfig?.slug || null;
    const currentVersion = initialSnap.UpdateSnapshot?.currentVersion?.trim() || '6.3.0';

    const [loginScreen, versionPolicy] = await Promise.all([
      FetchDesktopLoginScreen(normalizedUrl, effectiveSlug, { TimeoutMs: DEFAULT_DISCOVERY_TIMEOUT_MS }),
      FetchDesktopClientVersionPolicy(
        normalizedUrl,
        {
          Platform: initialSnap.Platform,
          AppSlug: effectiveSlug,
          CurrentVersion: currentVersion,
        },
        { TimeoutMs: DEFAULT_DISCOVERY_TIMEOUT_MS }
      ),
    ]);

    const freshSnap = this.Snapshot;
    if (
      requestSeq !== this.runtimeHydrationSeq ||
      !areSameServerEndpoints(normalizedUrl, freshSnap.ServerUrl)
    ) {
      return { LoginScreen: loginScreen, VersionPolicy: versionPolicy };
    }

    const brandOutcome = this.resolveHydratedBrandUpdate(normalizedUrl, effectiveSlug, loginScreen, freshSnap);
    const policyOutcome = this.resolveHydratedPolicyUpdate(normalizedUrl, currentVersion, versionPolicy, freshSnap);

    if (typeof document !== 'undefined' && brandOutcome.DisplayName) {
      document.title = brandOutcome.DisplayName;
    }

    const discoveredFromLogin =
      loginScreen?.AuthProviders && loginScreen.AuthProviders.length > 0 && freshSnap.DiscoveredProviders.length === 0
        ? loginScreen.AuthProviders
        : undefined;

    this.patchState({
      ...(loginScreen ? { LoginScreen: loginScreen } : {}),
      ...(discoveredFromLogin ? { DiscoveredProviders: discoveredFromLogin } : {}),
      ClientVersionPolicy: policyOutcome.ClientVersionPolicy,
      ForceUpdateRequired: policyOutcome.ForceUpdateRequired,
      EffectiveDisplayName: brandOutcome.DisplayName,
      EffectiveLogos: brandOutcome.Logos,
    });

    return { LoginScreen: loginScreen, VersionPolicy: versionPolicy };
  }

  private resolveHydratedBrandUpdate(
    normalizedUrl: string,
    effectiveSlug: string | null,
    loginScreen: PublicLoginScreen | null,
    freshSnap: DesktopShellViewState
  ): { readonly DisplayName: string; readonly Logos: ThemeLogos } {
    const sameBrandServer =
      this.lastHydratedBrandServerUrl !== null &&
      areSameServerEndpoints(normalizedUrl, this.lastHydratedBrandServerUrl);
    if (loginScreen) {
      this.lastHydratedBrandServerUrl = normalizedUrl;
      const mergedLogos: ThemeLogos = {
        ...(freshSnap.BrandConfig?.logos ?? {}),
        ...(loginScreen.Logos ?? {}),
      };
      const scopedDisplayName = (loginScreen as { readonly DisplayName?: string | null }).DisplayName;
      const nextDisplayName =
        scopedDisplayName?.trim() ||
        loginScreen.ThemeName?.trim() ||
        freshSnap.BrandConfig?.displayName?.trim() ||
        freshSnap.EffectiveDisplayName;
      if (loginScreen.Seeds?.primary) {
        this.applyThemeOverlaySeeds(effectiveSlug ?? 'brand', loginScreen.Seeds, mergedLogos);
      } else if (freshSnap.BrandConfig?.themeFallback?.primary) {
        this.applyBrandFallbackTheme({ ...freshSnap.BrandConfig, logos: mergedLogos });
      }
      return { DisplayName: nextDisplayName, Logos: mergedLogos };
    }
    if (sameBrandServer) {
      return { DisplayName: freshSnap.EffectiveDisplayName, Logos: freshSnap.EffectiveLogos };
    }
    const fallbackLogos: ThemeLogos = { ...(freshSnap.BrandConfig?.logos ?? {}) };
    const fallbackDisplayName = freshSnap.BrandConfig?.displayName?.trim() || freshSnap.EffectiveDisplayName || 'Desktop Workspace';
    if (freshSnap.BrandConfig?.themeFallback?.primary) {
      this.applyBrandFallbackTheme({ ...freshSnap.BrandConfig, logos: fallbackLogos });
    }
    return { DisplayName: fallbackDisplayName, Logos: fallbackLogos };
  }

  private resolveHydratedPolicyUpdate(
    normalizedUrl: string,
    currentVersion: string,
    versionPolicy: DesktopClientVersionPolicy | null,
    freshSnap: DesktopShellViewState
  ): { readonly ClientVersionPolicy: DesktopClientVersionPolicy | null; readonly ForceUpdateRequired: boolean } {
    const samePolicyServer =
      this.lastHydratedPolicyServerUrl !== null &&
      areSameServerEndpoints(normalizedUrl, this.lastHydratedPolicyServerUrl);
    if (versionPolicy) {
      this.lastHydratedPolicyServerUrl = normalizedUrl;
      const forceUpdateRequired = Boolean(
        versionPolicy.forceUpdate ||
          (versionPolicy.minSupportedVersion !== null &&
            IsDesktopPolicyVersionBelowMinimum(currentVersion, versionPolicy.minSupportedVersion))
      );
      return { ClientVersionPolicy: versionPolicy, ForceUpdateRequired: forceUpdateRequired };
    }
    if (samePolicyServer) {
      return {
        ClientVersionPolicy: freshSnap.ClientVersionPolicy,
        ForceUpdateRequired: freshSnap.ForceUpdateRequired,
      };
    }
    return { ClientVersionPolicy: null, ForceUpdateRequired: false };
  }

  /** Returns `true` iff the signed-in user holds `CanEdit` permission for `dashboardId`. */
  public CanEditDashboard(dashboardId: string | null): boolean {
    return this.computeCanEditDashboard(dashboardId, this.graphqlProvider, this.Snapshot.CurrentUser);
  }

  /** Updates the target MJAPI server URL without connecting yet (enforces `allowServerSwitching: false`). */
  public SetServerUrl(url: string): void {
    const check = this.checkServerUrlPinning(url);
    if (!check.Allowed) {
      this.patchState({ ServerUrl: check.PinnedUrl, ErrorMessage: check.ErrorMessage });
      return;
    }
    const trimmed = url.trim();
    const switchedServer = !areSameServerEndpoints(trimmed, this.Snapshot.ServerUrl);
    if (switchedServer) {
      this.runtimeHydrationSeq += 1;
      this.lastHydratedPolicyServerUrl = null;
      this.lastHydratedBrandServerUrl = null;
    }
    this.patchState({
      ServerUrl: trimmed,
      ErrorMessage: null,
      ...(switchedServer ? { ClientVersionPolicy: null, ForceUpdateRequired: false } : {}),
    });
  }

  /** Toggles between light and dark themes and updates `<html data-theme="...">`. */
  public ToggleTheme(): void {
    const next: DesktopThemeMode = this.Snapshot.Theme === 'dark' ? 'light' : 'dark';
    this.SetTheme(next);
  }

  /** Applies an explicit light or dark theme mode. */
  public SetTheme(theme: DesktopThemeMode): void {
    applyDocumentThemeAttribute(theme);
    this.patchState({ Theme: theme });
  }

  /** Switches the active workspace navigation surface. */
  public SelectSection(section: DesktopWorkspaceSection, appSlug?: string | null): void {
    this.patchState({
      ActiveSection: section,
      ActiveAppSlug: section === 'app' ? (appSlug ?? this.Snapshot.ActiveAppSlug) : null,
    });
    void this.syncCurrentRouteToMain();
  }

  /** Selects a dashboard in the Dashboards workspace. */
  public SelectDashboard(dashboardId: string | null): void {
    this.patchState({
      ActiveSection: 'dashboards',
      SelectedDashboardId: dashboardId,
      SelectedDashboardCanEdit: this.computeCanEditDashboard(dashboardId, this.graphqlProvider, this.Snapshot.CurrentUser),
    });
    void this.syncCurrentRouteToMain();
  }

  /** Selects an entity in the Data Explorer workspace, normalizing `recordId` via `CompositeKey`. */
  public SelectEntity(entityName: string | null, recordId?: string | null): void {
    const normalizedRecordId = this.normalizeRecordId(entityName, recordId ?? null);
    this.patchState({
      ActiveSection: 'explorer',
      SelectedEntityName: entityName,
      SelectedRecordId: normalizedRecordId,
    });
    void this.syncCurrentRouteToMain();
  }

  /** Selects an artifact in the Artifacts workspace. */
  public SelectArtifact(artifactId: string | null): void {
    this.patchState({ ActiveSection: 'artifacts', SelectedArtifactId: artifactId });
    void this.syncCurrentRouteToMain();
  }

  /** Selects a conversation in the Chat workspace. */
  public SelectConversation(conversationId: string | null): void {
    this.patchState({ ActiveSection: 'chat', SelectedConversationId: conversationId });
    void this.syncCurrentRouteToMain();
  }

  /** Clears a staged Quick Summon composer draft once applied by `<mj-conversation-chat-area>`. */
  public ClearPendingComposerDraft(): void {
    if (this.Snapshot.PendingComposerDraft !== null) {
      this.patchState({ PendingComposerDraft: null });
    }
  }

  /** Clears a staged Quick Summon agent mention once applied by `<mj-conversation-chat-area>`. */
  public ClearPendingComposerAgentMention(): void {
    if (this.Snapshot.PendingComposerAgentMention !== null) {
      this.patchState({ PendingComposerAgentMention: null });
    }
  }

  /** Marks an active 1-click voice session request as ended/dismissed. */
  public ClearVoiceSessionRequest(): void {
    if (this.Snapshot.VoiceSessionRequested) {
      this.patchState({ VoiceSessionRequested: false });
    }
  }

  /** Surfaces an informative sign-in prompt when 1-click Talk is triggered while unauthenticated. */
  public NotifySignInRequiredForVoice(agentName?: string | null): void {
    const suffix = agentName ? ` with ${agentName}` : '';
    const brandName = this.Snapshot.EffectiveDisplayName?.trim() || 'workspace';
    this.patchState({
      StatusMessage: `Sign in to your ${brandName} server to start a voice session${suffix}.`,
      ErrorMessage: null,
    });
  }

  /**
   * Probes `GET /auth/login-screen` and `GET /auth/providers` on the target MJAPI server
   * to hydrate white-label branding and available sign-in providers before authentication.
   */
  public async DiscoverServer(rawUrl: string): Promise<void> {
    const check = this.checkServerUrlPinning(rawUrl);
    if (!check.Allowed) {
      this.patchState({
        ServerUrl: check.PinnedUrl,
        ConnectionStatus: 'disconnected',
        StatusMessage: null,
        ErrorMessage: check.ErrorMessage,
      });
      return;
    }
    const normalizedUrl = check.NormalizedUrl;
    this.patchState({
      ServerUrl: normalizedUrl,
      ConnectionStatus: 'discovering',
      StatusMessage: 'Checking server sign-in configuration...',
      ErrorMessage: null,
    });

    try {
      const [hydrated, providers] = await Promise.all([
        this.HydrateRuntimeBrandAndVersionPolicy(normalizedUrl),
        AuthProviderCatalog.Fetch(normalizedUrl, DEFAULT_DISCOVERY_TIMEOUT_MS),
      ]);
      const loginScreen = hydrated.LoginScreen;
      const effectiveProviders = providers.length > 0 ? providers : this.Snapshot.DiscoveredProviders;
      const reachable = loginScreen !== null || hydrated.VersionPolicy !== null || effectiveProviders.length > 0;
      this.patchState({
        LoginScreen: loginScreen,
        DiscoveredProviders: effectiveProviders,
        ConnectionStatus: reachable ? 'disconnected' : 'offline',
        IsOffline: !reachable && typeof navigator !== 'undefined' && !navigator.onLine,
        StatusMessage: reachable
          ? `Server ready (${effectiveProviders.length} sign-in option${effectiveProviders.length === 1 ? '' : 's'} discovered)`
          : this.Snapshot.AllowDevAuth
            ? 'Server did not respond to /auth/login-screen — verify API server URL or use Local Dev Auth.'
            : 'Server did not respond to /auth/login-screen — verify your API server URL.',
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.patchState({
        ConnectionStatus: 'offline',
        StatusMessage: null,
        ErrorMessage: `Could not reach ${normalizedUrl}: ${message}`,
      });
    }
  }

  /** Signs in against a localhost MJAPI server with `MJ_DEV_AUTH_ENABLED=true` (`POST /auth/dev-login`). */
  public async SignInWithLocalDev(serverUrl: string, email?: string): Promise<boolean> {
    const check = this.checkServerUrlPinning(serverUrl);
    if (!check.Allowed) {
      this.patchState({
        ServerUrl: check.PinnedUrl,
        ConnectionStatus: 'disconnected',
        StatusMessage: null,
        ErrorMessage: check.ErrorMessage,
      });
      return false;
    }
    const normalizedUrl = check.NormalizedUrl;
    const devLoginUrl = buildDevLoginUrl(normalizedUrl);
    this.patchState({
      ServerUrl: normalizedUrl,
      ConnectionStatus: 'connecting',
      StatusMessage: 'Requesting local development token...',
      ErrorMessage: null,
    });

    try {
      const response = await fetch(devLoginUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(email?.trim() ? { email: email.trim() } : {}),
      });
      if (!response.ok) {
        this.patchState({
          ConnectionStatus: 'disconnected',
          StatusMessage: null,
          ErrorMessage: `Local dev sign-in returned HTTP ${response.status}. Ensure MJ_DEV_AUTH_ENABLED=true on the API server.`,
        });
        return false;
      }
      const body = (await response.json()) as { success?: boolean; token?: string; error?: string };
      if (!body.success || !body.token) {
        this.patchState({
          ConnectionStatus: 'disconnected',
          StatusMessage: null,
          ErrorMessage: body.error || 'Local dev sign-in did not return a valid token.',
        });
        return false;
      }
      return this.connectWithToken(normalizedUrl, body.token, true);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.patchState({
        ConnectionStatus: 'offline',
        StatusMessage: null,
        ErrorMessage: `Unable to reach ${devLoginUrl}: ${message}`,
      });
      return false;
    }
  }

  /** Connects directly using a user-supplied or OAuth-exchanged bearer token, encrypting it in `safeStorage`. */
  public async SignInWithBearerToken(serverUrl: string, bearerToken: string): Promise<boolean> {
    const check = this.checkServerUrlPinning(serverUrl);
    if (!check.Allowed) {
      this.patchState({
        ServerUrl: check.PinnedUrl,
        ConnectionStatus: 'disconnected',
        StatusMessage: null,
        ErrorMessage: check.ErrorMessage,
      });
      return false;
    }
    const trimmed = bearerToken.trim();
    if (!trimmed) {
      this.patchState({ ErrorMessage: 'Enter a valid bearer token to connect.' });
      return false;
    }
    return this.connectWithToken(check.NormalizedUrl, trimmed, true);
  }

  /** Initiates main-process OAuth 2.0 Authorization Code + PKCE S256 login in the OS browser. */
  public async LaunchExternalProviderLogin(provider: PublicAuthProviderInfo): Promise<void> {
    const effectiveServerUrl = this.getPinnedServerUrl() ?? this.Snapshot.ServerUrl;
    const pkceRequest = buildDesktopPkceStartRequest(
      provider,
      effectiveServerUrl,
      this.Snapshot.BrandConfig?.identity?.urlScheme
    );
    if (!pkceRequest) {
      this.patchState({
        ErrorMessage: `Provider "${provider.displayName || provider.name}" does not expose an OIDC issuer/clientId for desktop PKCE sign-in. Use Local Dev Auth or paste a bearer token.`,
      });
      return;
    }
    try {
      const opened = await this.bridge.StartPkceLogin(pkceRequest);
      this.patchState({
        StatusMessage: opened
          ? `Opened ${provider.displayName || provider.name} PKCE sign-in in your browser. Complete sign-in to return automatically.`
          : 'Could not launch external browser for SSO sign-in.',
        ErrorMessage: opened ? null : 'Could not start desktop PKCE sign-in flow.',
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.patchState({
        StatusMessage: null,
        ErrorMessage: `Could not start PKCE sign-in: ${message}`,
      });
    }
  }

  /** Signs out, flushes call-recording shards, deletes `MJ_Metadata` IndexedDB, and clears `safeStorage`. */
  public async SignOut(): Promise<void> {
    if (this.graphqlProvider) {
      try {
        await ReleaseRecordingShardsAtLogout(this.graphqlProvider);
      } catch {
        // Non-fatal: continue clearing credentials and local caches even when offline
      }
    }
    await this.bridge.ClearAuthSession();
    await deleteMetadataIndexedDb();
    this.graphqlProvider = null;
    this.patchState({
      ConnectionStatus: 'disconnected',
      CurrentUser: null,
      Applications: [],
      Dashboards: [],
      DashboardCategories: [],
      Entities: [],
      Artifacts: [],
      Conversations: [],
      AvailableAgents: [],
      SelectedAgentId: null,
      SelectedAgentName: null,
      RecentNotifications: [],
      UnreadNotificationCount: 0,
      VoiceSessionRequested: false,
      ActiveVoiceAgentId: null,
      ActiveVoiceAgentName: null,
      PendingComposerDraft: null,
      PendingComposerAgentMention: null,
      SelectedConversationId: null,
      SelectedDashboardCanEdit: false,
      SelectedEntityName: null,
      SelectedRecordId: null,
      SelectedArtifactId: null,
      StatusMessage: 'Signed out. OS keychain credentials and local caches cleared.',
      ErrorMessage: null,
    });
  }

  /** Spawns a secondary Electron window rendering the specified dashboard. */
  public async TearOffDashboard(dashboardId: string): Promise<boolean> {
    return this.bridge.TearOffDashboard(dashboardId);
  }

  /** Refreshes the list of saved workspaces from Electron's WorkspaceRegistry. */
  public async RefreshWorkspaces(): Promise<readonly DesktopWorkspaceSummary[]> {
    if (!this.bridge.IsElectron || typeof this.bridge.ListWorkspaces !== 'function') {
      return this.Snapshot.SavedWorkspaces;
    }
    try {
      const workspaces = await this.bridge.ListWorkspaces();
      this.patchState({ SavedWorkspaces: workspaces });
      return workspaces;
    } catch {
      return this.Snapshot.SavedWorkspaces;
    }
  }

  /** Switches the active desktop window to a saved workspace (or opens the workspace picker when omitted). */
  public async SwitchWorkspace(workspaceId?: string): Promise<boolean> {
    if (!this.bridge.IsElectron || typeof this.bridge.SwitchWorkspace !== 'function') {
      return false;
    }
    try {
      return await this.bridge.SwitchWorkspace(workspaceId);
    } catch {
      return false;
    }
  }

  /** Routes the local shell directly into workspace picker mode (`#/workspaces`) and refreshes saved workspaces. */
  public OpenWorkspacePicker(): void {
    this.patchState({
      IsWorkspacePickerMode: true,
      ErrorMessage: null,
    });
    if (typeof window !== 'undefined' && window.location && !isWorkspacePickerHash(window.location.hash || '')) {
      window.location.hash = '#/workspaces';
    }
    void this.RefreshWorkspaces();
  }

  /**
   * Connects and persists a workspace from an Explorer URL (e.g. `https://app.acme.com`) or
   * MJAPI URL (e.g. `https://api.acme.com`) via the Electron desktop bridge.
   */
  public async ConnectWorkspace(rawUrl: string): Promise<{ Success: boolean; Error?: string }> {
    const check = this.resolveConnectWorkspaceCall(rawUrl);
    if (!check.Ready) {
      this.patchState({ StatusMessage: null, ErrorMessage: check.Error });
      return { Success: false, Error: check.Error };
    }

    const prevStatus = this.Snapshot.ConnectionStatus;
    const restoredStatus: DesktopConnectionStatus = prevStatus === 'connected' ? 'connected' : 'disconnected';
    this.patchState({
      ServerUrl: check.Url,
      IsConnectingWorkspace: true,
      StatusMessage: 'Connecting workspace...',
      ErrorMessage: null,
      ...(prevStatus !== 'connected' ? { ConnectionStatus: 'connecting' } : {}),
    });

    try {
      const result = await check.Connect(check.Url);
      if (!result || result.Success !== true) {
        const error = result?.Error?.trim() || `Could not connect workspace at ${check.Url}.`;
        this.patchState({
          IsConnectingWorkspace: false,
          ConnectionStatus: restoredStatus,
          StatusMessage: null,
          ErrorMessage: error,
        });
        return { Success: false, Error: error };
      }
      await this.RefreshWorkspaces();
      const workspaceName = result.Workspace?.Name?.trim() || check.Url;
      this.patchState({
        IsConnectingWorkspace: false,
        ConnectionStatus: restoredStatus,
        StatusMessage: `Connected workspace "${workspaceName}". Opening Explorer...`,
        ErrorMessage: null,
      });
      return { Success: true };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      const error = `Could not connect workspace: ${message}`;
      this.patchState({
        IsConnectingWorkspace: false,
        ConnectionStatus: restoredStatus,
        StatusMessage: null,
        ErrorMessage: error,
      });
      return { Success: false, Error: error };
    }
  }

  private resolveConnectWorkspaceCall(
    rawUrl: string
  ):
    | { readonly Ready: true; readonly Url: string; readonly Connect: ConnectWorkspaceFn }
    | { readonly Ready: false; readonly Error: string } {
    const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
    if (!trimmed) {
      return { Ready: false, Error: 'Enter a workspace or API server URL to connect.' };
    }
    const brandName = this.Snapshot.EffectiveDisplayName?.trim() || 'Desktop Workspace';
    if (!this.bridge.IsElectron) {
      return {
        Ready: false,
        Error: `Direct workspace connection requires ${brandName} (unavailable in browser preview mode).`,
      };
    }
    const connectFn = resolveConnectWorkspaceFn(this.bridge);
    if (!connectFn) {
      return {
        Ready: false,
        Error:
          `This ${brandName} host does not support direct workspace connection. Update the desktop app or use Discover.`,
      };
    }
    return { Ready: true, Url: trimmed, Connect: connectFn };
  }

  /** Removes a saved workspace from Electron's WorkspaceRegistry and refreshes the workspace list. */
  public async RemoveWorkspace(workspaceId: string): Promise<boolean> {
    if (!this.bridge.IsElectron || typeof this.bridge.RemoveWorkspace !== 'function') {
      return false;
    }
    try {
      const removed = await this.bridge.RemoveWorkspace(workspaceId);
      if (removed) {
        await this.RefreshWorkspaces();
      }
      return removed;
    } catch {
      return false;
    }
  }

  /** Opens the bundled `app://mj-shell/offline.html` fallback page explicitly. */
  public OpenOfflineFallback(): void {
    if (typeof window !== 'undefined') {
      window.location.href = 'app://mj-shell/offline.html';
    }
  }

  /** Native frameless window control helpers (Windows / Linux). */
  public async MinimizeWindow(): Promise<void> {
    await this.bridge.MinimizeWindow();
  }

  public async ToggleMaximizeWindow(): Promise<void> {
    const isMax = await this.bridge.ToggleMaximizeWindow();
    this.patchState({ IsMaximized: isMax });
  }

  public async CloseWindow(): Promise<void> {
    await this.bridge.CloseWindow();
  }

  public async ApplyDesktopUpdate(): Promise<void> {
    await this.syncCurrentRouteToMain(true);
    await this.bridge.ApplyUpdate();
  }

  public async CheckForDesktopUpdates(): Promise<DesktopBridgeUpdateSnapshot | null> {
    if (!this.bridge.IsElectron) {
      await this.HydrateRuntimeBrandAndVersionPolicy(this.Snapshot.ServerUrl);
      return this.Snapshot.UpdateSnapshot;
    }
    const snap = await this.bridge.CheckForUpdates();
    if (snap) {
      this.patchState({ UpdateSnapshot: snap });
    }
    return snap;
  }

  public async OpenExternalUrl(url: string): Promise<boolean> {
    if (!isSafeExternalBrowserUrl(url)) {
      return false;
    }
    const trimmed = url.trim();
    if (this.bridge.IsElectron) {
      return this.bridge.OpenExternalUrl(trimmed);
    }
    if (typeof window !== 'undefined' && typeof window.open === 'function') {
      window.open(trimmed, '_blank', 'noopener,noreferrer');
      return true;
    }
    return false;
  }

  public ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.onlineHandler);
      window.removeEventListener('offline', this.offlineHandler);
      window.removeEventListener('hashchange', this.hashChangeHandler);
    }
    this.stateSubject.complete();
  }

  private getPinnedServerUrl(): string | null {
    const brandApi = this.Snapshot.BrandConfig?.api;
    if (brandApi?.allowServerSwitching === false && brandApi.defaultServerUrl?.trim()) {
      return normalizeGraphqlEndpoint(brandApi.defaultServerUrl);
    }
    return null;
  }

  private checkServerUrlPinning(rawUrl: string): {
    readonly Allowed: boolean;
    readonly NormalizedUrl: string;
    readonly PinnedUrl: string;
    readonly ErrorMessage: string | null;
  } {
    const normalized = normalizeGraphqlEndpoint(rawUrl);
    const pinned = this.getPinnedServerUrl();
    if (!pinned) {
      return { Allowed: true, NormalizedUrl: normalized, PinnedUrl: normalized, ErrorMessage: null };
    }
    if (areSameServerEndpoints(normalized, pinned)) {
      return { Allowed: true, NormalizedUrl: pinned, PinnedUrl: pinned, ErrorMessage: null };
    }
    const brandName = this.Snapshot.BrandConfig?.displayName || 'this branded application';
    return {
      Allowed: false,
      NormalizedUrl: normalized,
      PinnedUrl: pinned,
      ErrorMessage: `Server switching is disabled by ${brandName}; connections are pinned to ${pinned}.`,
    };
  }

  private async connectRestoredSession(
    restoredSession: DesktopBridgeAuthSession,
    requestedServerUrl?: string
  ): Promise<boolean> {
    const candidateUrl = requestedServerUrl?.trim() || restoredSession.ServerUrl?.trim() || this.Snapshot.ServerUrl;
    const pinningCheck = this.checkServerUrlPinning(candidateUrl);
    if (!pinningCheck.Allowed) {
      this.patchState({
        ServerUrl: pinningCheck.PinnedUrl,
        ConnectionStatus: 'disconnected',
        StatusMessage: null,
        ErrorMessage: pinningCheck.ErrorMessage,
      });
      return false;
    }
    if (restoredSession.ServerUrl?.trim()) {
      const originPinCheck = this.checkServerUrlPinning(restoredSession.ServerUrl);
      if (!originPinCheck.Allowed) {
        this.patchState({
          ServerUrl: originPinCheck.PinnedUrl,
          ConnectionStatus: 'disconnected',
          StatusMessage: null,
          ErrorMessage: originPinCheck.ErrorMessage,
        });
        return false;
      }
    }
    const normalizedTarget = pinningCheck.NormalizedUrl;
    const transportError = validateRestoredTokenTransport(normalizedTarget, restoredSession.ServerUrl);
    if (transportError) {
      this.patchState({
        ConnectionStatus: 'disconnected',
        StatusMessage: null,
        ErrorMessage: transportError,
      });
      return false;
    }
    this.patchState({ ServerUrl: normalizedTarget });
    return this.connectWithToken(normalizedTarget, restoredSession.AccessToken, false, restoredSession.ServerUrl);
  }

  private async connectWithToken(
    graphqlUrl: string,
    token: string,
    persistToKeychain: boolean,
    sessionOriginServerUrl?: string
  ): Promise<boolean> {
    const transportError = validateRestoredTokenTransport(graphqlUrl, sessionOriginServerUrl);
    if (transportError) {
      this.patchState({
        ConnectionStatus: 'disconnected',
        StatusMessage: null,
        ErrorMessage: transportError,
      });
      return false;
    }

    const brandName = this.Snapshot.EffectiveDisplayName?.trim() || 'workspace';
    this.patchState({
      ServerUrl: graphqlUrl,
      ConnectionStatus: 'connecting',
      StatusMessage: `Connecting to ${brandName} GraphQL API...`,
      ErrorMessage: null,
    });

    try {
      const wsUrl = graphqlUrl.replace(/^http/i, 'ws');
      const configData = new GraphQLProviderConfigData(token, graphqlUrl, wsUrl, async () => token);
      const provider = await SetupGraphQLClient(configData);
      SetProvider(provider);
      this.graphqlProvider = provider;

      if (persistToKeychain && this.bridge.IsElectron) {
        await this.persistSessionToSafeStorage(graphqlUrl, token, provider.CurrentUser);
      }

      await this.hydrateWorkspaceMetadata(provider);
      return true;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.patchState({
        ConnectionStatus: 'offline',
        StatusMessage: null,
        ErrorMessage: `GraphQL connection failed: ${message}`,
      });
      return false;
    }
  }

  private async hydrateWorkspaceMetadata(provider: GraphQLDataProvider): Promise<void> {
    const currentUser = provider.CurrentUser;
    const entities = [...provider.Entities].sort((a, b) => a.Name.localeCompare(b.Name));

    const userInfoEngine = UserInfoEngine.GetProviderInstance<UserInfoEngine>(provider, UserInfoEngine) as UserInfoEngine;
    const aiEngine = AIEngineBase.GetProviderInstance<AIEngineBase>(provider, AIEngineBase) as AIEngineBase;
    const artifactEngine = ArtifactMetadataEngine.GetProviderInstance<ArtifactMetadataEngine>(
      provider,
      ArtifactMetadataEngine
    ) as ArtifactMetadataEngine;
    const conversationEngine = ConversationEngine.GetProviderInstance<ConversationEngine>(
      provider,
      ConversationEngine
    ) as ConversationEngine;
    const dashboardEngine = DashboardEngine.GetProviderInstance<DashboardEngine>(
      provider,
      DashboardEngine
    ) as DashboardEngine;

    await Promise.allSettled([
      userInfoEngine.Config(true, currentUser, provider),
      aiEngine.Config(true, currentUser, provider),
      artifactEngine.Config(true, currentUser, provider),
      conversationEngine.Config(true, currentUser, provider),
      dashboardEngine.Config(true, currentUser, provider),
    ]);

    const rv = RunView.FromMetadataProvider(provider);
    const [appsRes, convRes, artRes] = await Promise.allSettled([
      rv.RunView<MJApplicationEntity>({ EntityName: 'MJ: Applications', OrderBy: 'Name ASC', ResultType: 'entity_object' }),
      rv.RunView<MJConversationEntity>({ EntityName: 'MJ: Conversations', OrderBy: '__mj_UpdatedAt DESC', MaxRows: 30, ResultType: 'entity_object' }),
      rv.RunView<MJArtifactEntity>({ EntityName: 'MJ: Artifacts', OrderBy: '__mj_UpdatedAt DESC', MaxRows: 30, ResultType: 'entity_object' }),
    ]);

    const applications = appsRes.status === 'fulfilled' && appsRes.value.Success ? appsRes.value.Results : [];
    const conversations = convRes.status === 'fulfilled' && convRes.value.Success ? convRes.value.Results : [];
    const artifacts = artRes.status === 'fulfilled' && artRes.value.Success ? artRes.value.Results : [];
    const dashboards = safeReadPermissionConstrainedArray(() => dashboardEngine.Dashboards);
    const categories = safeReadPermissionConstrainedArray(() => dashboardEngine.DashboardCategories);
    const rawAgents = safeReadPermissionConstrainedArray(() => aiEngine.Agents);
    const availableAgents = mapCompanionAgents(rawAgents);
    const rawNotifications = safeReadPermissionConstrainedArray(() => userInfoEngine.UserNotifications);
    const notificationTypes = safeReadPermissionConstrainedArray(() => userInfoEngine.NotificationTypes);
    const recentNotifications = mapCompanionNotifications(rawNotifications, notificationTypes);
    const unreadNotificationCount = rawNotifications.filter((n) => Boolean(n.Unread)).length;

    const snap = this.Snapshot;
    const selectedAgentId = snap.SelectedAgentId ?? availableAgents[0]?.Id ?? null;
    const selectedAgentName =
      snap.SelectedAgentName ??
      (selectedAgentId ? availableAgents.find((a) => UUIDsEqual(a.Id, selectedAgentId))?.Name ?? null : null) ??
      availableAgents[0]?.Name ??
      null;
    const selectedDashboardId = snap.TearOffDashboardId ?? snap.SelectedDashboardId ?? dashboards[0]?.ID ?? null;
    const selectedEntityName = snap.SelectedEntityName ?? entities[0]?.Name ?? null;
    const normalizedRecordId = this.normalizeRecordId(selectedEntityName, snap.SelectedRecordId, provider);
    const canEditSelectedDashboard = this.computeCanEditDashboard(selectedDashboardId, provider, currentUser);

    this.patchState({
      ConnectionStatus: 'connected',
      CurrentUser: currentUser,
      StatusMessage: null,
      ErrorMessage: null,
      Applications: applications,
      Dashboards: dashboards,
      DashboardCategories: categories,
      Entities: entities,
      Artifacts: artifacts,
      Conversations: conversations,
      AvailableAgents: availableAgents,
      SelectedAgentId: selectedAgentId,
      SelectedAgentName: selectedAgentName,
      RecentNotifications: recentNotifications,
      UnreadNotificationCount: unreadNotificationCount,
      SelectedConversationId: snap.PendingComposerDraft ? null : (snap.SelectedConversationId ?? conversations[0]?.ID ?? null),
      SelectedDashboardId: selectedDashboardId,
      SelectedDashboardCanEdit: canEditSelectedDashboard,
      SelectedEntityName: selectedEntityName,
      SelectedRecordId: normalizedRecordId,
      SelectedArtifactId: snap.SelectedArtifactId ?? artifacts[0]?.ID ?? null,
    });
    // Refresh runtime brand tokens, logos, and client version policy post-auth as well.
    void this.HydrateRuntimeBrandAndVersionPolicy(this.Snapshot.ServerUrl);
  }

  private async persistSessionToSafeStorage(serverUrl: string, token: string, user: UserInfo | null): Promise<void> {
    const payload: DesktopBridgeAuthSession = {
      AccessToken: token,
      IdToken: token,
      ExpiresAtEpochMs: Date.now() + DEFAULT_DEV_TOKEN_TTL_MS,
      Provider: 'oidc',
      ServerUrl: serverUrl,
      UserId: user?.ID,
      Email: user?.Email,
      IssuedAtEpochMs: Date.now(),
    };
    await this.bridge.SaveAuthSession(payload);
  }

  private async tryRestoreSafeStorageSession(): Promise<DesktopBridgeAuthSession | null> {
    if (!this.bridge.IsElectron) {
      return null;
    }
    try {
      const hasSession = await this.bridge.HasAuthSession();
      if (!hasSession) {
        return null;
      }
      return await this.bridge.GetAuthSession();
    } catch {
      return null;
    }
  }

  private async refreshElectronBridgeState(): Promise<void> {
    try {
      const [updateSnapshot, winState, savedWorkspaces] = await Promise.all([
        this.bridge.GetUpdateSnapshot(),
        this.bridge.GetWindowState(),
        typeof this.bridge.ListWorkspaces === 'function' ? this.bridge.ListWorkspaces() : Promise.resolve([]),
      ]);
      this.patchState({
        UpdateSnapshot: updateSnapshot,
        IsMaximized: winState?.IsMaximized ?? false,
        SavedWorkspaces: savedWorkspaces,
      });
    } catch {
      // Non-fatal startup probe
    }
  }

  private wireWindowAndBridgeListeners(): void {
    if (typeof window !== 'undefined') {
      window.addEventListener('online', this.onlineHandler);
      window.addEventListener('offline', this.offlineHandler);
      window.addEventListener('hashchange', this.hashChangeHandler);
    }

    this.subscriptions.add(
      this.bridge.UpdateSnapshot$.subscribe((snapshot) => {
        this.patchState({ UpdateSnapshot: snapshot });
      })
    );
    this.subscriptions.add(
      this.bridge.AuthSessionChanged$.subscribe((event) => {
        void this.handleAuthSessionChanged(event);
      })
    );
    if (this.bridge.DeepLink$) {
      this.subscriptions.add(
        this.bridge.DeepLink$.subscribe((rawUrl) => {
          const customScheme = this.Snapshot.BrandConfig?.identity?.urlScheme;
          const allowedSchemes = customScheme ? ['mj', customScheme] : undefined;
          const intent = ParseMjDeepLink(rawUrl, allowedSchemes);
          if (intent && intent.Kind !== 'auth') {
            this.applyDeepLinkIntent(intent);
          }
        })
      );
    }
    if (this.bridge.Navigate$) {
      this.subscriptions.add(
        this.bridge.Navigate$.subscribe((nav) => {
          this.applyMainNavigateEvent(nav);
        })
      );
    }
  }

  private applyMainNavigateEvent(nav: DesktopShellNavigateEvent): void {
    const snap = this.Snapshot;
    const nextEntityName = nav.EntityName ?? snap.SelectedEntityName;
    const normalizedRecordId = nav.RecordKey
      ? this.normalizeRecordId(nextEntityName, nav.RecordKey)
      : undefined;
    const nextDashboardId = nav.DashboardId ?? snap.SelectedDashboardId;
    const nextSection: DesktopWorkspaceSection = nav.VoiceSessionActive
      ? 'livekit'
      : nav.AppSlug
        ? 'app'
        : nav.Route;

    const resolvedAgentId = nav.AgentId ?? snap.SelectedAgentId;
    const resolvedAgentName =
      nav.AgentName ??
      (nav.AgentId ? snap.AvailableAgents.find((a) => UUIDsEqual(a.Id, nav.AgentId!))?.Name ?? null : null) ??
      snap.SelectedAgentName;

    const voicePatch: Partial<DesktopShellViewState> = nav.VoiceSessionActive
      ? {
          VoiceSessionRequested: true,
          VoiceSessionRequestNonce: snap.VoiceSessionRequestNonce + 1,
          SelectedAgentId: resolvedAgentId,
          SelectedAgentName: resolvedAgentName,
          ActiveVoiceAgentId: resolvedAgentId,
          ActiveVoiceAgentName: resolvedAgentName,
          ...(snap.ConnectionStatus !== 'connected'
            ? {
                StatusMessage: `Sign in to your ${snap.EffectiveDisplayName?.trim() || 'workspace'} server to start a voice session${
                  resolvedAgentName ? ` with ${resolvedAgentName}` : ''
                }.`,
              }
            : {}),
        }
      : {};

    const promptText = nav.PromptText?.trim();
    const promptPatch: Partial<DesktopShellViewState> =
      !nav.VoiceSessionActive && promptText
        ? {
            SelectedConversationId: nav.ChatConversationId ?? null,
            SelectedAgentId: resolvedAgentId,
            SelectedAgentName: resolvedAgentName,
            PendingComposerDraft: formatQuickSummonComposerDraft(promptText, nav.AgentName),
            PendingComposerAgentMention: null,
          }
        : !nav.VoiceSessionActive && nav.Route === 'chat' && nav.AgentName
          ? {
              SelectedAgentId: resolvedAgentId,
              SelectedAgentName: resolvedAgentName,
              PendingComposerAgentMention: nav.AgentName,
            }
          : {};

    this.patchState({
      ActiveSection: nextSection,
      ActiveAppSlug: nav.AppSlug ?? null,
      ...(nav.ChatConversationId ? { SelectedConversationId: nav.ChatConversationId } : {}),
      ...(nav.DashboardId
        ? {
            SelectedDashboardId: nav.DashboardId,
            SelectedDashboardCanEdit: this.computeCanEditDashboard(
              nextDashboardId,
              this.graphqlProvider,
              snap.CurrentUser
            ),
          }
        : {}),
      ...(nav.EntityName ? { SelectedEntityName: nav.EntityName } : {}),
      ...(normalizedRecordId !== undefined ? { SelectedRecordId: normalizedRecordId } : {}),
      ...voicePatch,
      ...promptPatch,
    });
  }

  private async handleAuthSessionChanged(event: DesktopBridgeAuthSessionChangedEvent): Promise<void> {
    if (!event.Authenticated) {
      if (event.Error) {
        this.patchState({
          ConnectionStatus: 'disconnected',
          StatusMessage: null,
          ErrorMessage: event.Error,
        });
      }
      return;
    }
    const session = await this.tryRestoreSafeStorageSession();
    if (!session) {
      this.patchState({
        ConnectionStatus: 'disconnected',
        StatusMessage: null,
        ErrorMessage: 'Sign-in completed, but no encrypted session was found in OS keychain.',
      });
      return;
    }
    await this.connectRestoredSession(session, event.ServerUrl);
  }

  private applyDeepLinkIntent(intent: ParsedMjDeepLink): void {
    const prevSuppress = this.suppressMainRouteSync;
    this.suppressMainRouteSync = true;
    try {
      switch (intent.Kind) {
        case 'chat':
          this.SelectConversation(intent.ConversationId);
          return;
        case 'dashboard':
          if (intent.TearOff) {
            // Tear-off deep links spawn an independent secondary window; keep main window navigation intact.
            return;
          }
          this.SelectDashboard(intent.DashboardId);
          return;
        case 'record':
          this.SelectEntity(intent.EntityName, intent.RecordId);
          return;
        case 'app':
          this.SelectSection('app', intent.AppSlug);
          return;
        case 'approval':
          this.SelectEntity('MJ: AI Agent Requests', intent.ApprovalId);
          return;
        case 'inbox':
          this.SelectSection('app', 'inbox');
          return;
        default:
          return;
      }
    } finally {
      this.suppressMainRouteSync = prevSuppress;
    }
  }

  private async syncCurrentRouteToMain(force = false): Promise<void> {
    if ((!force && this.suppressMainRouteSync) || !this.bridge.IsElectron || this.Snapshot.IsTearOffWindow) {
      return;
    }
    const { Route, Params } = buildMainRouteSyncDescriptor(this.Snapshot);
    try {
      await this.bridge.NavigateMain(Route, Params);
    } catch {
      // Non-fatal: never block user navigation or update application if IPC sync fails.
    }
  }

  private computeCanEditDashboard(
    dashboardId: string | null,
    provider: GraphQLDataProvider | null,
    currentUser: UserInfo | null
  ): boolean {
    if (!dashboardId || !provider || !currentUser) {
      return false;
    }
    try {
      const dashboardEngine = DashboardEngine.GetProviderInstance<DashboardEngine>(
        provider,
        DashboardEngine
      ) as DashboardEngine;
      return dashboardEngine.GetDashboardPermissions(dashboardId, currentUser.ID).CanEdit;
    } catch {
      return false;
    }
  }

  private normalizeRecordId(
    entityName: string | null,
    rawRecordId: string | null,
    providerOverride?: GraphQLDataProvider | null
  ): string | null {
    if (!rawRecordId) {
      return null;
    }
    const trimmed = rawRecordId.trim();
    if (!trimmed) {
      return null;
    }
    if (!entityName) {
      return trimmed;
    }
    const provider = providerOverride ?? this.graphqlProvider;
    const entityInfo =
      provider?.EntityByName(entityName) ??
      this.Snapshot.Entities.find((e) => e.Name.toLowerCase() === entityName.trim().toLowerCase());
    if (!entityInfo) {
      return trimmed;
    }
    try {
      return CompositeKey.FromURLSegment(entityInfo, trimmed).ToConcatenatedString();
    } catch {
      return trimmed;
    }
  }

  private applyHashRoute(rawHash: string): void {
    const cleaned = rawHash.replace(/^#\/?/, '').trim();
    if (!cleaned) {
      if (this.Snapshot.IsWorkspacePickerMode) {
        this.patchState({ IsWorkspacePickerMode: false });
      }
      return;
    }
    const parts = cleaned.split('?')[0].split('/').map((part) => decodeURIComponent(part));
    const routeHead = (parts[0] ?? '').toLowerCase();
    if (routeHead === 'workspaces' || routeHead === 'connect') {
      if (!this.Snapshot.IsWorkspacePickerMode) {
        this.patchState({ IsWorkspacePickerMode: true });
      }
      void this.RefreshWorkspaces();
      return;
    }
    if (this.Snapshot.IsWorkspacePickerMode) {
      this.patchState({ IsWorkspacePickerMode: false });
    }
    if (parts[0] === 'tearoff' && parts[1] === 'dashboard' && parts[2]) {
      this.patchState({
        IsTearOffWindow: true,
        TearOffDashboardId: parts[2],
        ActiveSection: 'dashboards',
        SelectedDashboardId: parts[2],
        SelectedDashboardCanEdit: this.computeCanEditDashboard(
          parts[2],
          this.graphqlProvider,
          this.Snapshot.CurrentUser
        ),
      });
      return;
    }
    if (parts[0] === 'chat') {
      this.SelectConversation(parts[1] ?? this.Snapshot.SelectedConversationId);
    } else if (parts[0] === 'dashboards') {
      this.SelectDashboard(parts[1] ?? this.Snapshot.SelectedDashboardId);
    } else if (parts[0] === 'explorer') {
      this.SelectEntity(parts[1] ?? this.Snapshot.SelectedEntityName, parts[2] ?? null);
    } else if (parts[0] === 'artifacts') {
      this.SelectArtifact(parts[1] ?? this.Snapshot.SelectedArtifactId);
    } else if (parts[0] === 'livekit') {
      this.SelectSection('livekit');
    } else if (parts[0] === 'app' && parts[1]) {
      this.SelectSection('app', parts[1]);
    }
  }

  private handleOnlineStateChanged(online: boolean): void {
    this.patchState({
      IsOffline: !online,
      ...(online ? {} : { ConnectionStatus: 'offline', StatusMessage: 'Network connection lost' }),
    });
  }

  private patchState(partial: Partial<DesktopShellViewState>): void {
    this.stateSubject.next({ ...this.stateSubject.value, ...partial });
  }
}

function detectBrowserPlatform(): DesktopBridgePlatform {
  if (typeof navigator === 'undefined') {
    return 'linux';
  }
  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes('mac')) {
    return 'darwin';
  }
  if (ua.includes('win')) {
    return 'win32';
  }
  return 'linux';
}

function detectInitialTheme(): DesktopThemeMode {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return 'light';
}

function resolveInitialAllowDevAuth(isElectron: boolean): boolean {
  if (!isElectron) {
    return true;
  }
  if (typeof window !== 'undefined') {
    const rawBridge = Reflect.get(window, 'mjDesktopBridge');
    if (typeof rawBridge === 'object' && rawBridge !== null) {
      const flag = Reflect.get(rawBridge, 'AllowDevAuth');
      if (typeof flag === 'boolean') {
        return flag;
      }
    }
  }
  return false;
}

function applyDocumentThemeAttribute(theme: DesktopThemeMode): void {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.setAttribute('data-theme', theme);
  }
}

function parseTearOffDashboardIdFromHash(hash: string): string | null {
  const match = /^#\/?tearoff\/dashboard\/([^/?#]+)/i.exec(hash.trim());
  return match ? decodeURIComponent(match[1]) : null;
}

function isWorkspacePickerHash(rawHash: string): boolean {
  const cleaned = rawHash.replace(/^#\/?/, '').trim();
  if (!cleaned) {
    return false;
  }
  const routeHead = cleaned.split('?')[0].split('/')[0]?.toLowerCase() ?? '';
  return routeHead === 'workspaces' || routeHead === 'connect';
}

interface ConnectWorkspaceBridgeResult {
  readonly Success: boolean;
  readonly Error?: string;
  readonly Workspace?: {
    readonly Id?: string;
    readonly Name?: string;
    readonly ExplorerUrl?: string;
  };
}

type ConnectWorkspaceFn = (url: string) => Promise<ConnectWorkspaceBridgeResult>;

type DesktopBridgeWithConnect = DesktopBridgeService & {
  readonly ConnectWorkspace?: ConnectWorkspaceFn;
};

type DesktopShellWithConnect = NonNullable<DesktopBridgeService['Bridge']>['Shell'] & {
  readonly ConnectWorkspace?: ConnectWorkspaceFn;
};

function resolveConnectWorkspaceFn(bridge: DesktopBridgeWithConnect): ConnectWorkspaceFn | null {
  if (typeof bridge.ConnectWorkspace === 'function') {
    return (url: string) => bridge.ConnectWorkspace!(url);
  }
  const shell: DesktopShellWithConnect | undefined = bridge.Bridge?.Shell;
  if (shell && typeof shell.ConnectWorkspace === 'function') {
    return (url: string) => shell.ConnectWorkspace!(url);
  }
  return null;
}

function normalizeGraphqlEndpoint(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return DEFAULT_API_URL;
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  return `http://${trimmed}`;
}

function buildDevLoginUrl(graphqlUrl: string): string {
  let base = graphqlUrl.replace(/\/+$/, '');
  if (base.toLowerCase().endsWith('/graphql')) {
    base = base.slice(0, -'/graphql'.length).replace(/\/+$/, '');
  }
  return `${base}/auth/dev-login`;
}

function safeReadPermissionConstrainedArray<T>(reader: () => readonly T[] | undefined): readonly T[] {
  try {
    return reader() ?? [];
  } catch (err: unknown) {
    if (err instanceof PermissionConstrainedError || (err instanceof Error && err.name === 'PermissionConstrainedError')) {
      return [];
    }
    throw err;
  }
}

function mapCompanionAgents(
  rawAgents: readonly { readonly ID?: string; readonly Name?: string | null; readonly Status?: string | null }[]
): Array<{ readonly Id: string; readonly Name: string }> {
  const out: Array<{ readonly Id: string; readonly Name: string }> = [];
  for (const agent of rawAgents) {
    const id = typeof agent.ID === 'string' ? agent.ID.trim() : '';
    const name = typeof agent.Name === 'string' ? agent.Name.trim() : '';
    const status = typeof agent.Status === 'string' ? agent.Status.trim().toLowerCase() : 'active';
    if (!id || !name || status === 'disabled' || status === 'revoked') {
      continue;
    }
    out.push({ Id: id, Name: name });
  }
  return out.sort((a, b) => a.Name.localeCompare(b.Name));
}

const BUNDLED_SPECIALIZED_RESOURCE_TYPES: ReadonlySet<string> = new Set([
  'records',
  'record',
  'artifacts',
  'artifact',
  'meetings',
  'meeting',
  'mj: meetings',
  'dashboards',
  'dashboard',
  'user views',
  'mj: user views',
  'views',
  'queries',
  'query',
  'user routines',
  'mj: user routines',
  'inbox threads',
  'mj: inbox threads',
]);

function parseBundledNotificationConfig(raw: string | null | undefined): Record<string, unknown> {
  if (typeof raw !== 'string' || !raw.trim()) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return {};
  } catch {
    return {};
  }
}

function readBundledConfigString(config: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const val = config[key];
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
    }
  }
  return undefined;
}

function resolveBundledNotificationTargets(
  n: MJUserNotificationEntity,
  resourceType: string,
  recordId: string | undefined,
  config: Record<string, unknown>
): Partial<CompanionRecentItem> {
  const rtKey = resourceType.toLowerCase();
  const typeKey = (readBundledConfigString(config, 'type') ?? '').toLowerCase();
  const sourceInboxMessageId = n.SourceInboxMessageID?.trim() || undefined;

  if (typeKey === 'agent-request') {
    const requestId =
      readBundledConfigString(config, 'requestId', 'RequestID', 'AgentRequestID', 'ResourceRecordID') ?? recordId;
    if (requestId) {
      return {
        ApprovalId: requestId,
        TargetWebPath: `/app/AI/Agent%20Requests?requestId=${encodeURIComponent(requestId)}`,
      };
    }
  }

  if (rtKey.includes('conversation') || typeKey === 'conversation') {
    const conversationId = readBundledConfigString(config, 'conversationId', 'ConversationID') ?? recordId;
    const messageId = readBundledConfigString(config, 'messageId', 'ConversationDetailID', 'conversationDetailId');
    if (conversationId) {
      return {
        ConversationId: conversationId,
        ...(messageId ? { MessageId: messageId } : {}),
      };
    }
  }

  if (rtKey === 'inbox threads' || rtKey === 'mj: inbox threads') {
    const threadId = readBundledConfigString(config, 'threadId', 'ThreadID') ?? recordId;
    if (threadId) {
      return {
        InboxThreadKey: threadId,
        ...(sourceInboxMessageId ? { MessageId: sourceInboxMessageId } : {}),
      };
    }
  }

  if (rtKey === 'records' || rtKey === 'record') {
    const linkedEntity = readBundledConfigString(config, 'linkedEntityName', 'LinkedEntityName');
    const linkedRecord = readBundledConfigString(config, 'linkedRecordId', 'LinkedRecordID');
    if (linkedEntity && linkedRecord) {
      return { EntityName: linkedEntity, RecordKey: linkedRecord };
    }
    const configuredEntity = readBundledConfigString(config, 'Entity', 'EntityName', 'entityName', 'entity');
    const resolvedRecord = recordId ?? readBundledConfigString(config, 'ResourceRecordID', 'RecordID', 'recordId');
    if (configuredEntity && resolvedRecord) {
      return { EntityName: configuredEntity, RecordKey: resolvedRecord };
    }
    return {};
  }

  if (BUNDLED_SPECIALIZED_RESOURCE_TYPES.has(rtKey)) {
    return {};
  }

  const configThreadId = readBundledConfigString(config, 'threadId', 'ThreadID');
  if (configThreadId) {
    const inboxMsgId = readBundledConfigString(config, 'messageId', 'MessageID') ?? sourceInboxMessageId;
    return {
      InboxThreadKey: configThreadId,
      ...(inboxMsgId ? { MessageId: inboxMsgId } : {}),
    };
  }

  if (sourceInboxMessageId) {
    return { EntityName: 'MJ: Inbox Messages', RecordKey: sourceInboxMessageId };
  }

  if (resourceType && recordId) {
    return { EntityName: resourceType, RecordKey: recordId };
  }

  return {};
}

function mapCompanionNotifications(
  rawNotifications: readonly MJUserNotificationEntity[],
  notificationTypes: readonly MJUserNotificationTypeEntity[] = []
): CompanionRecentItem[] {
  const typesById = IndexByUUID<MJUserNotificationTypeEntity>(notificationTypes);
  const sorted = [...rawNotifications].sort((a, b) => {
    const timeA = a.__mj_CreatedAt ? new Date(a.__mj_CreatedAt).getTime() : 0;
    const timeB = b.__mj_CreatedAt ? new Date(b.__mj_CreatedAt).getTime() : 0;
    return timeB - timeA;
  });
  return sorted.slice(0, MAX_COMPANION_NOTIFICATIONS).map((n) => {
    const typeEntity = n.NotificationTypeID ? typesById.Get(n.NotificationTypeID) : undefined;
    const resourceType = n.ResourceType?.trim() || '';
    const notificationType = n.NotificationType?.trim() || typeEntity?.Name?.trim() || '';
    const isApproval =
      resourceType.toLowerCase().includes('approval') || notificationType.toLowerCase().includes('approval');
    const title = n.Title?.trim() || n.Message?.trim() || 'Notification';
    const subtitle = n.Title?.trim() && n.Message?.trim() && n.Message.trim() !== n.Title.trim() ? n.Message.trim() : undefined;
    const recordId = n.ResourceRecordID?.trim() || undefined;
    const sourceLabel = n.SourceAgent?.trim() || n.SourceApplication?.trim() || undefined;
    const createdAt = n.__mj_CreatedAt instanceof Date ? n.__mj_CreatedAt.toISOString() : undefined;
    const priority = n.Priority === 'Low' || n.Priority === 'Normal' || n.Priority === 'High' ? n.Priority : undefined;
    const rawConfig = n.ResourceConfiguration?.trim() || undefined;
    const config = parseBundledNotificationConfig(rawConfig);
    const targetFields = resolveBundledNotificationTargets(n, resourceType, recordId, config);
    return {
      Id: n.ID,
      Kind: isApproval ? 'approval' : 'notification',
      Title: title,
      NotificationId: n.ID,
      InboxPath: `/app/inbox?notification=${encodeURIComponent(n.ID)}`,
      ...(subtitle ? { Subtitle: subtitle } : {}),
      ...(typeof n.NeedsAction === 'boolean' ? { NeedsAction: n.NeedsAction } : {}),
      ...(priority ? { Priority: priority } : {}),
      ...(typeof n.Unread === 'boolean' ? { IsUnread: n.Unread } : {}),
      ...(createdAt ? { CreatedAt: createdAt } : {}),
      ...(typeEntity?.Icon?.trim() ? { IconClass: typeEntity.Icon.trim() } : {}),
      ...(typeEntity?.Color?.trim() ? { AccentColor: typeEntity.Color.trim() } : {}),
      ...(notificationType ? { CategoryLabel: notificationType } : {}),
      ...(sourceLabel ? { SourceLabel: sourceLabel } : {}),
      ...(n.ResourceTypeID?.trim() ? { ResourceTypeId: n.ResourceTypeID.trim() } : {}),
      ...(resourceType ? { ResourceTypeName: resourceType } : {}),
      ...(recordId ? { ResourceRecordId: recordId } : {}),
      ...(rawConfig ? { ResourceConfiguration: rawConfig } : {}),
      ...targetFields,
    };
  });
}

function formatQuickSummonComposerDraft(promptText: string, agentName?: string): string {
  const trimmedPrompt = promptText.trim();
  const trimmedAgent = agentName?.trim();
  if (!trimmedAgent || trimmedPrompt.startsWith('@')) {
    return trimmedPrompt;
  }
  return `@${trimmedAgent} ${trimmedPrompt}`;
}

async function deleteMetadataIndexedDb(): Promise<void> {
  if (typeof indexedDB === 'undefined' || typeof indexedDB.deleteDatabase !== 'function') {
    return;
  }
  await new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase('MJ_Metadata');
    req.onsuccess = () => resolve();
    req.onerror = () => resolve();
    req.onblocked = () => resolve();
  });
}

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '[::1]';
}

const ALLOWED_RENDERER_NATIVE_CLIENT_SCHEMES: ReadonlySet<string> = new Set<string>([
  'msteams:',
  'slack:',
  'ms-outlook:',
  'googlegmail:',
  'gchat:',
]);

const MAX_RENDERER_EXTERNAL_URL_LENGTH = 4096; // caps renderer external-open URI length before bridge dispatch
const RENDERER_URL_CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/;

function isSafeExternalBrowserUrl(rawUrl: string): boolean {
  if (typeof rawUrl !== 'string') {
    return false;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > MAX_RENDERER_EXTERNAL_URL_LENGTH || RENDERER_URL_CONTROL_CHARS_RE.test(trimmed)) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return false;
  }
  const protocol = parsed.protocol.toLowerCase();
  if (protocol === 'https:') {
    return parsed.hostname.length > 0;
  }
  if (protocol === 'http:') {
    return isLoopbackHost(parsed.hostname);
  }
  if (ALLOWED_RENDERER_NATIVE_CLIENT_SCHEMES.has(protocol)) {
    const afterScheme = trimmed.slice(protocol.length).replace(/^\/+/, '');
    return afterScheme.length > 0;
  }
  return false;
}

function buildMainRouteSyncDescriptor(state: DesktopShellViewState): {
  readonly Route: DesktopBridgePrimaryRoute;
  readonly Params?: Record<string, string | number | boolean | null>;
} {
  if (state.ActiveSection === 'dashboards') {
    return {
      Route: 'dashboards',
      ...(state.SelectedDashboardId ? { Params: { DashboardId: state.SelectedDashboardId } } : {}),
    };
  }
  if (state.ActiveSection === 'app') {
    return {
      Route: 'explorer',
      ...(state.ActiveAppSlug ? { Params: { AppSlug: state.ActiveAppSlug } } : {}),
    };
  }
  if (state.ActiveSection === 'explorer' || state.ActiveSection === 'artifacts') {
    const params: Record<string, string | number | boolean | null> = {};
    if (state.SelectedEntityName) {
      params.EntityName = state.SelectedEntityName;
    }
    if (state.SelectedRecordId) {
      params.RecordKey = state.SelectedRecordId;
    }
    return {
      Route: 'explorer',
      ...(Object.keys(params).length > 0 ? { Params: params } : {}),
    };
  }
  if (state.ActiveSection === 'livekit') {
    const params: Record<string, string | number | boolean | null> = { VoiceSessionActive: true };
    if (state.SelectedConversationId) {
      params.ChatConversationId = state.SelectedConversationId;
    }
    return { Route: 'chat', Params: params };
  }
  return {
    Route: 'chat',
    ...(state.SelectedConversationId ? { Params: { ChatConversationId: state.SelectedConversationId } } : {}),
  };
}

function validateRestoredTokenTransport(targetUrl: string, sessionOriginServerUrl?: string): string | null {
  let parsedTarget: URL;
  try {
    parsedTarget = new URL(targetUrl);
  } catch {
    return `Invalid server URL "${targetUrl}".`;
  }
  const targetIsHttps = parsedTarget.protocol === 'https:';
  const targetIsLoopbackHttp = parsedTarget.protocol === 'http:' && isLoopbackHost(parsedTarget.hostname);
  if (!targetIsHttps && !targetIsLoopbackHttp) {
    return `Refusing to transmit bearer token over insecure transport "${parsedTarget.protocol}//${parsedTarget.host}". Use https:// (or loopback http://localhost).`;
  }
  if (sessionOriginServerUrl) {
    try {
      const parsedOrigin = new URL(sessionOriginServerUrl);
      if (parsedOrigin.protocol === 'https:' && parsedTarget.protocol === 'http:') {
        return `Refusing to downgrade HTTPS keychain session (${parsedOrigin.origin}) to cleartext HTTP (${parsedTarget.origin}).`;
      }
    } catch {
      return `Stored keychain session has malformed ServerUrl "${sessionOriginServerUrl}".`;
    }
  }
  return null;
}

function mapDesktopAuthProvider(provider: PublicAuthProviderInfo): DesktopBridgeAuthProvider {
  const key = `${provider.driverClass ?? ''} ${provider.name ?? ''}`.toLowerCase();
  if (key.includes('msal') || key.includes('entra') || key.includes('azure')) {
    return 'entra';
  }
  if (key.includes('auth0')) {
    return 'auth0';
  }
  return 'oidc';
}

function readClientConfigString(provider: PublicAuthProviderInfo, key: string): string | undefined {
  const raw = provider.clientConfiguration?.[key];
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : undefined;
}

const SAFE_BRAND_SLUG_REGEX = /^(?:[a-z0-9][a-z0-9-]{1,62}[a-z0-9]|[a-z0-9]{2})$/;
const VALID_URL_SCHEME_REGEX = /^[a-z][a-z0-9+.-]{1,63}$/;

function areSameServerEndpoints(urlA: string, urlB: string): boolean {
  try {
    const a = new URL(urlA);
    const b = new URL(urlB);
    const normalizePath = (pathname: string): string =>
      pathname.replace(/\/+$/, '').replace(/\/graphql$/i, '').toLowerCase() || '/';
    return a.origin.toLowerCase() === b.origin.toLowerCase() && normalizePath(a.pathname) === normalizePath(b.pathname);
  } catch {
    return urlA.trim().toLowerCase() === urlB.trim().toLowerCase();
  }
}

function buildDesktopPkceStartRequest(
  provider: PublicAuthProviderInfo,
  graphqlUrl: string,
  protocolScheme?: string
): DesktopBridgePkceStartRequest | null {
  const clientId = provider.clientId?.trim();
  const rawIssuer =
    provider.issuer?.trim() ||
    readClientConfigString(provider, 'authority') ||
    (provider.domain?.trim() ? `https://${provider.domain.trim().replace(/^https?:\/\//i, '')}` : '');
  const authorizationEndpoint = readClientConfigString(provider, 'authorizationEndpoint');
  const tokenEndpoint = readClientConfigString(provider, 'tokenEndpoint');

  if (!clientId || (!rawIssuer && !(authorizationEndpoint && tokenEndpoint))) {
    return null;
  }
  const audience = readClientConfigString(provider, 'audience');
  const scope = provider.scopes && provider.scopes.length > 0 ? provider.scopes.join(' ') : 'openid profile email';
  const cleanedScheme = protocolScheme?.trim().toLowerCase();
  const redirectUri =
    cleanedScheme && VALID_URL_SCHEME_REGEX.test(cleanedScheme) ? `${cleanedScheme}://auth/callback` : undefined;
  return {
    ClientId: clientId,
    ServerUrl: normalizeGraphqlEndpoint(graphqlUrl),
    Provider: mapDesktopAuthProvider(provider),
    ...(rawIssuer ? { Issuer: rawIssuer } : {}),
    ...(authorizationEndpoint ? { AuthorizationEndpoint: authorizationEndpoint } : {}),
    ...(tokenEndpoint ? { TokenEndpoint: tokenEndpoint } : {}),
    ...(redirectUri ? { RedirectUri: redirectUri } : {}),
    Scope: scope,
    ...(audience ? { Audience: audience } : {}),
  };
}
