import { Injectable, OnDestroy, inject } from '@angular/core';
import { BehaviorSubject, Subscription } from 'rxjs';
import {
  EntityInfo,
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
  LoginScreenLoader,
  type DesktopBridgeAuthSession,
  type DesktopBridgePlatform,
  type DesktopBridgeUpdateSnapshot,
} from '@memberjunction/ng-auth-services';
import {
  DesktopShellIntegrationService,
  type ParsedExplorerDesktopDeepLink,
} from '@memberjunction/ng-explorer-core';
import type { PublicLoginScreen } from '@memberjunction/theme-engine';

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
  readonly ServerUrl: string;
  readonly ConnectionStatus: DesktopConnectionStatus;
  readonly StatusMessage: string | null;
  readonly ErrorMessage: string | null;
  readonly IsOffline: boolean;
  readonly LoginScreen: PublicLoginScreen | null;
  readonly DiscoveredProviders: readonly PublicAuthProviderInfo[];
  readonly ActiveSection: DesktopWorkspaceSection;
  readonly ActiveAppSlug: string | null;
  readonly SelectedConversationId: string | null;
  readonly SelectedDashboardId: string | null;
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
  readonly UpdateSnapshot: DesktopBridgeUpdateSnapshot | null;
}

const DEFAULT_API_URL = 'http://localhost:4000/graphql';
const DEFAULT_DISCOVERY_TIMEOUT_MS = 3500; // Fast pre-auth server discovery timeout so cold start never stalls
const DEFAULT_DEV_TOKEN_TTL_MS = 60 * 60 * 1000; // 1h fallback TTL if JWT exp claim is absent

/**
 * Central reactive state coordinator for the bundled Angular 21 Desktop L3 shell.
 *
 * Manages:
 * - Pre-auth server discovery (`GET /auth/login-screen` + `GET /auth/providers`)
 * - Encrypted session persistence via `window.mjDesktopBridge.Auth` (`safeStorage`, zero `localStorage`)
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
  private readonly desktopIntegration = inject(DesktopShellIntegrationService);
  private readonly subscriptions = new Subscription();

  private readonly stateSubject: BehaviorSubject<DesktopShellViewState>;
  private graphqlProvider: GraphQLDataProvider | null = null;
  private readonly onlineHandler = (): void => this.handleOnlineStateChanged(true);
  private readonly offlineHandler = (): void => this.handleOnlineStateChanged(false);
  private readonly hashChangeHandler = (): void => this.applyHashRoute(window.location.hash);

  constructor() {
    const initialPlatform: DesktopBridgePlatform = this.bridge.Platform ?? detectBrowserPlatform();
    const tearOffId = parseTearOffDashboardIdFromHash(
      typeof window !== 'undefined' ? window.location.hash : ''
    );
    const initialTheme: DesktopThemeMode = detectInitialTheme();

    this.stateSubject = new BehaviorSubject<DesktopShellViewState>({
      Theme: initialTheme,
      Platform: initialPlatform,
      IsElectron: this.bridge.IsElectron,
      BridgeVersion: this.bridge.BridgeVersion,
      IsMaximized: false,
      IsTearOffWindow: tearOffId !== null,
      TearOffDashboardId: tearOffId,
      ServerUrl: DEFAULT_API_URL,
      ConnectionStatus: 'disconnected',
      StatusMessage: null,
      ErrorMessage: null,
      IsOffline: typeof navigator !== 'undefined' ? !navigator.onLine : false,
      LoginScreen: null,
      DiscoveredProviders: [],
      ActiveSection: tearOffId ? 'dashboards' : 'chat',
      ActiveAppSlug: null,
      SelectedConversationId: null,
      SelectedDashboardId: tearOffId,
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
      UpdateSnapshot: null,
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

  /** Initializes Electron bridge listeners, restores `safeStorage` session if present, and discovers server auth. */
  public async Initialize(): Promise<void> {
    this.wireWindowAndBridgeListeners();
    this.applyHashRoute(typeof window !== 'undefined' ? window.location.hash : '');

    if (this.bridge.IsElectron) {
      await this.refreshElectronBridgeState();
    }

    const restoredSession = await this.tryRestoreSafeStorageSession();
    if (restoredSession) {
      await this.connectWithToken(this.Snapshot.ServerUrl, restoredSession.AccessToken, false);
    } else {
      this.patchState({
        ConnectionStatus: 'disconnected',
        StatusMessage: 'Enter your MJAPI server URL and click Discover or Local Dev Sign In.',
      });
    }
  }

  /** Updates the target MJAPI server URL without connecting yet. */
  public SetServerUrl(url: string): void {
    this.patchState({ ServerUrl: url.trim(), ErrorMessage: null });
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
  }

  /** Selects a dashboard in the Dashboards workspace. */
  public SelectDashboard(dashboardId: string | null): void {
    this.patchState({ ActiveSection: 'dashboards', SelectedDashboardId: dashboardId });
  }

  /** Selects an entity in the Data Explorer workspace. */
  public SelectEntity(entityName: string | null, recordId?: string | null): void {
    this.patchState({
      ActiveSection: 'explorer',
      SelectedEntityName: entityName,
      SelectedRecordId: recordId ?? null,
    });
  }

  /** Selects an artifact in the Artifacts workspace. */
  public SelectArtifact(artifactId: string | null): void {
    this.patchState({ ActiveSection: 'artifacts', SelectedArtifactId: artifactId });
  }

  /** Selects a conversation in the Chat workspace. */
  public SelectConversation(conversationId: string | null): void {
    this.patchState({ ActiveSection: 'chat', SelectedConversationId: conversationId });
  }

  /**
   * Probes `GET /auth/login-screen` and `GET /auth/providers` on the target MJAPI server
   * to hydrate white-label branding and available sign-in providers before authentication.
   */
  public async DiscoverServer(rawUrl: string): Promise<void> {
    const normalizedUrl = normalizeGraphqlEndpoint(rawUrl);
    this.patchState({
      ServerUrl: normalizedUrl,
      ConnectionStatus: 'discovering',
      StatusMessage: 'Checking server sign-in configuration...',
      ErrorMessage: null,
    });

    try {
      const [loginScreen, providers] = await Promise.all([
        LoginScreenLoader.Fetch(normalizedUrl, DEFAULT_DISCOVERY_TIMEOUT_MS),
        AuthProviderCatalog.Fetch(normalizedUrl, DEFAULT_DISCOVERY_TIMEOUT_MS),
      ]);
      const reachable = loginScreen !== null || providers.length > 0;
      this.patchState({
        LoginScreen: loginScreen,
        DiscoveredProviders: providers,
        ConnectionStatus: reachable ? 'disconnected' : 'offline',
        IsOffline: !reachable && typeof navigator !== 'undefined' && !navigator.onLine,
        StatusMessage: reachable
          ? `Server ready (${providers.length} sign-in option${providers.length === 1 ? '' : 's'} discovered)`
          : 'Server did not respond to /auth/login-screen — verify MJAPI URL or use Local Dev Auth.',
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
    const normalizedUrl = normalizeGraphqlEndpoint(serverUrl);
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
          ErrorMessage: `Local dev sign-in returned HTTP ${response.status}. Ensure MJ_DEV_AUTH_ENABLED=true on MJAPI.`,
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
    const trimmed = bearerToken.trim();
    if (!trimmed) {
      this.patchState({ ErrorMessage: 'Enter a valid bearer token to connect.' });
      return false;
    }
    return this.connectWithToken(normalizeGraphqlEndpoint(serverUrl), trimmed, true);
  }

  /** Opens an external OAuth PKCE authorization URL in the system browser via Electron `shell.openExternal`. */
  public async LaunchExternalProviderLogin(provider: PublicAuthProviderInfo): Promise<void> {
    const authUrl = buildExternalProviderUrl(provider, this.Snapshot.ServerUrl);
    if (!authUrl) {
      this.patchState({
        ErrorMessage: `Provider "${provider.displayName || provider.name}" does not expose a direct desktop authorization URL. Use Local Dev Auth or paste a bearer token.`,
      });
      return;
    }
    const opened = await this.desktopIntegration.OpenExternalUrl(authUrl);
    this.patchState({
      StatusMessage: opened
        ? `Opened ${provider.displayName || provider.name} sign-in in your browser. Complete sign-in to return via mj://.`
        : 'Could not launch external browser for SSO sign-in.',
    });
  }

  /** Signs out, clears Electron `safeStorage` encrypted credentials, and returns to the Server Connect screen. */
  public async SignOut(): Promise<void> {
    await this.bridge.ClearAuthSession();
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
      SelectedConversationId: null,
      SelectedEntityName: null,
      SelectedRecordId: null,
      SelectedArtifactId: null,
      StatusMessage: 'Signed out. OS keychain credentials cleared.',
      ErrorMessage: null,
    });
  }

  /** Spawns a secondary Electron window rendering the specified dashboard (`app://mj-shell/#/tearoff/dashboard/:id`). */
  public async TearOffDashboard(dashboardId: string): Promise<boolean> {
    return this.desktopIntegration.TearOffDashboard(dashboardId);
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
    await this.bridge.ApplyUpdate();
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

  private async connectWithToken(
    graphqlUrl: string,
    token: string,
    persistToKeychain: boolean
  ): Promise<boolean> {
    this.patchState({
      ServerUrl: graphqlUrl,
      ConnectionStatus: 'connecting',
      StatusMessage: 'Connecting to MemberJunction GraphQL API...',
      ErrorMessage: null,
    });

    try {
      const wsUrl = graphqlUrl.replace(/^http/i, 'ws');
      const configData = new GraphQLProviderConfigData(token, graphqlUrl, wsUrl, async () => token);
      const provider = await SetupGraphQLClient(configData);
      SetProvider(provider);
      this.graphqlProvider = provider;

      if (persistToKeychain && this.bridge.IsElectron) {
        await this.persistSessionToSafeStorage(token, provider.CurrentUser);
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

    await Promise.allSettled([
      UserInfoEngine.Instance.Config(false, currentUser, provider),
      AIEngineBase.Instance.Config(false, currentUser, provider),
      ArtifactMetadataEngine.Instance.Config(false, currentUser, provider),
      ConversationEngine.Instance.Config(false, currentUser, provider),
      DashboardEngine.Instance.Config(false, currentUser, provider),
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
    const dashboards = DashboardEngine.Instance.Dashboards ?? [];
    const categories = DashboardEngine.Instance.DashboardCategories ?? [];

    const snap = this.Snapshot;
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
      SelectedConversationId: snap.SelectedConversationId ?? conversations[0]?.ID ?? null,
      SelectedDashboardId: snap.TearOffDashboardId ?? snap.SelectedDashboardId ?? dashboards[0]?.ID ?? null,
      SelectedEntityName: snap.SelectedEntityName ?? entities[0]?.Name ?? null,
      SelectedArtifactId: snap.SelectedArtifactId ?? artifacts[0]?.ID ?? null,
    });
  }

  private async persistSessionToSafeStorage(token: string, user: UserInfo | null): Promise<void> {
    const payload: DesktopBridgeAuthSession = {
      AccessToken: token,
      IdToken: token,
      ExpiresAtEpochMs: Date.now() + DEFAULT_DEV_TOKEN_TTL_MS,
      Provider: 'oidc',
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
      const [updateSnapshot, winState] = await Promise.all([
        this.bridge.GetUpdateSnapshot(),
        this.bridge.GetWindowState(),
      ]);
      this.patchState({
        UpdateSnapshot: updateSnapshot,
        IsMaximized: winState?.IsMaximized ?? false,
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
      this.desktopIntegration.DeepLinkIntent$.subscribe((intent) => {
        this.applyDeepLinkIntent(intent);
      })
    );
    this.subscriptions.add(
      this.desktopIntegration.MainNavigate$.subscribe((nav) => {
        this.patchState({
          ActiveSection: nav.AppSlug ? 'app' : nav.Route,
          ActiveAppSlug: nav.AppSlug ?? null,
          ...(nav.ChatConversationId ? { SelectedConversationId: nav.ChatConversationId } : {}),
          ...(nav.DashboardId ? { SelectedDashboardId: nav.DashboardId } : {}),
          ...(nav.EntityName ? { SelectedEntityName: nav.EntityName } : {}),
          ...(nav.RecordKey ? { SelectedRecordId: nav.RecordKey } : {}),
        });
      })
    );
  }

  private applyDeepLinkIntent(intent: ParsedExplorerDesktopDeepLink): void {
    switch (intent.Kind) {
      case 'chat':
        this.SelectConversation(intent.ConversationId);
        return;
      case 'dashboard':
        this.SelectDashboard(intent.DashboardId);
        return;
      case 'record':
        this.SelectEntity(intent.EntityName, intent.RecordId);
        return;
      case 'app':
        this.SelectSection('app', intent.AppSlug);
        return;
      case 'approval':
        this.SelectEntity('MJ: Approvals', intent.ApprovalId);
        return;
    }
  }

  private applyHashRoute(rawHash: string): void {
    const cleaned = rawHash.replace(/^#\/?/, '').trim();
    if (!cleaned) {
      return;
    }
    const parts = cleaned.split('/').map((part) => decodeURIComponent(part));
    if (parts[0] === 'tearoff' && parts[1] === 'dashboard' && parts[2]) {
      this.patchState({
        IsTearOffWindow: true,
        TearOffDashboardId: parts[2],
        ActiveSection: 'dashboards',
        SelectedDashboardId: parts[2],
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

function applyDocumentThemeAttribute(theme: DesktopThemeMode): void {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.setAttribute('data-theme', theme);
  }
}

function parseTearOffDashboardIdFromHash(hash: string): string | null {
  const match = /^#\/?tearoff\/dashboard\/([^/?#]+)/i.exec(hash.trim());
  return match ? decodeURIComponent(match[1]) : null;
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

function buildExternalProviderUrl(provider: PublicAuthProviderInfo, graphqlUrl: string): string | null {
  const issuer = provider.issuer?.trim();
  const clientId = provider.clientId?.trim();
  if (issuer && clientId) {
    const baseIssuer = issuer.replace(/\/+$/, '');
    const redirect = encodeURIComponent('mj://auth/callback');
    return `${baseIssuer}/authorize?response_type=code&client_id=${encodeURIComponent(clientId)}&redirect_uri=${redirect}&scope=openid%20profile%20email`;
  }
  try {
    const origin = new URL(graphqlUrl).origin;
    return `${origin}/auth/providers`;
  } catch {
    return null;
  }
}
