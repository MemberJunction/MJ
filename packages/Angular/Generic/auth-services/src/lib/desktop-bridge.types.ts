/**
 * @fileoverview Strongly-typed window contract for the frozen Electron preload bridge
 * (`window.mjDesktopBridge`) exposed by `@memberjunction/desktop-app`.
 *
 * Kept self-contained in `@memberjunction/ng-auth-services` so browser and desktop Angular
 * apps can detect Electron and delegate auth/window/shell calls without coupling to Node or
 * Electron binaries.
 */

/** Supported desktop operating system platforms matching Electron `process.platform`. */
export type DesktopBridgePlatform = 'darwin' | 'win32' | 'linux';

/** Supported OIDC/OAuth2 provider identifiers persisted in Electron `safeStorage`. */
export type DesktopBridgeAuthProvider = 'auth0' | 'entra' | 'oidc';

/** Serializable encrypted auth session payload stored via Electron `safeStorage`. */
export interface DesktopBridgeAuthSession {
  AccessToken: string;
  RefreshToken?: string;
  IdToken?: string;
  ExpiresAtEpochMs: number;
  TokenType?: string;
  Scope?: string;
  Provider: DesktopBridgeAuthProvider;
  ServerUrl?: string;
  UserId?: string;
  Email?: string;
  IssuedAtEpochMs?: number;
}

/** Request payload sent to Electron main process to start an OAuth 2.0 + PKCE S256 login flow. */
export interface DesktopBridgePkceStartRequest {
  ClientId: string;
  ServerUrl: string;
  Provider: DesktopBridgeAuthProvider;
  Issuer?: string;
  AuthorizationEndpoint?: string;
  TokenEndpoint?: string;
  Scope?: string;
  Audience?: string;
}

/** Auth session change event pushed by Electron main process after PKCE callback completion or error. */
export interface DesktopBridgeAuthSessionChangedEvent {
  Authenticated: boolean;
  ServerUrl?: string;
  Provider?: DesktopBridgeAuthProvider;
  Error?: string;
}

/** Update status snapshot returned by the Electron auto-updater bridge. */
export interface DesktopBridgeUpdateSnapshot {
  // case-violation-ok-legacy-back-compat: mirrors UpdateStateSnapshot from @memberjunction/interactive-component-types
  status: 'idle' | 'checking' | 'downloading' | 'ready-to-apply' | 'store-upgrade-required';
  // case-violation-ok-legacy-back-compat: mirrors UpdateStateSnapshot from @memberjunction/interactive-component-types
  currentVersion: string;
  // case-violation-ok-legacy-back-compat: mirrors UpdateStateSnapshot from @memberjunction/interactive-component-types
  targetVersion?: string;
  // case-violation-ok-legacy-back-compat: mirrors UpdateStateSnapshot from @memberjunction/interactive-component-types
  minSupportedClientVersion?: string;
  // case-violation-ok-legacy-back-compat: mirrors UpdateStateSnapshot from @memberjunction/interactive-component-types
  releaseNotesUrl?: string;
  // case-violation-ok-legacy-back-compat: mirrors UpdateStateSnapshot from @memberjunction/interactive-component-types
  downloadProgress?: number;
  // case-violation-ok-legacy-back-compat: mirrors UpdateStateSnapshot from @memberjunction/interactive-component-types
  platform?: 'web' | 'mobile' | 'desktop';
  // case-violation-ok-legacy-back-compat: mirrors UpdateStateSnapshot from @memberjunction/interactive-component-types
  lastCheckedAt?: string;
}

/** Window state snapshot returned by native frameless window controls. */
export interface DesktopWindowState {
  IsMaximized: boolean;
  IsFullScreen: boolean;
  Platform: DesktopBridgePlatform;
}

/** Auth keychain bridge exposed on `window.mjDesktopBridge.Auth`. */
export interface DesktopBridgeAuthNamespace {
  GetSession(): Promise<DesktopBridgeAuthSession | null>;
  SaveSession(sessionPayload: DesktopBridgeAuthSession): Promise<void>;
  ClearSession(): Promise<void>;
  HasSession(): Promise<boolean>;
  StartPkceLogin?(request: DesktopBridgePkceStartRequest): Promise<boolean>;
  OnSessionChanged?(listener: (event: DesktopBridgeAuthSessionChangedEvent) => void): () => void;
}

/** Auto-updater bridge exposed on `window.mjDesktopBridge.Updates`. */
export interface DesktopBridgeUpdatesNamespace {
  GetSnapshot(): Promise<DesktopBridgeUpdateSnapshot>;
  CheckForUpdates(): Promise<DesktopBridgeUpdateSnapshot>;
  ApplyUpdate(): Promise<void>;
  Subscribe(listener: (snapshot: DesktopBridgeUpdateSnapshot) => void): () => void;
}

/** Native OS notification bridge exposed on `window.mjDesktopBridge.Notifications`. */
export interface DesktopBridgeNotificationsNamespace {
  Show(payload: Record<string, string | number | boolean | null | undefined | object>): Promise<void>;
  SetBadgeCount(count: number): Promise<void>;
  OnActionClicked(listener: (payload: object | string | number | boolean | null | undefined) => void): () => void;
}

/** Deep-link and external URL bridge exposed on `window.mjDesktopBridge.DeepLinks`. */
export interface DesktopBridgeDeepLinksNamespace {
  OpenExternal(url: string): Promise<boolean>;
  Subscribe(listener: (url: string) => void): () => void;
}

/** Primary route targets supported by the desktop shell. */
export type DesktopBridgePrimaryRoute = 'chat' | 'dashboards' | 'explorer';

/** Menu actions dispatched from native OS application menus to the connected MJ Explorer shell. */
export type DesktopShellMenuAction =
  | 'new-window'
  | 'close-tab'
  | 'reopen-tab'
  | 'omnibar'
  | 'back'
  | 'forward'
  | 'tear-off-active-tab'
  | 'switch-workspace'
  | 'manage-workspaces'
  | 'check-for-updates';

/** Theme colors and optional height applied to Windows/Linux native `titleBarOverlay` controls. */
export interface DesktopTitleBarOverlayTheme {
  readonly Color: string;
  readonly SymbolColor: string;
  readonly Height?: number;
}

/** Summary descriptor of a saved MemberJunction Desktop workspace. */
export interface DesktopWorkspaceSummary {
  readonly Id: string;
  readonly Name: string;
  readonly ExplorerUrl: string;
  readonly ApiUrl?: string;
  readonly PartitionId?: string;
  readonly LastUsedAt?: string;
  readonly IsActive?: boolean;
}

/** Result returned by Electron when connecting or registering a desktop workspace URL. */
export interface DesktopConnectWorkspaceResult {
  readonly Success: boolean;
  readonly Error?: string;
  readonly Workspace?: DesktopWorkspaceSummary;
}

/** Optional client metadata sent by MJ Explorer during `Shell.Handshake()`. */
export interface DesktopShellHandshakeInfo {
  readonly ExplorerVersion?: string;
  readonly UserAgent?: string;
}

/** Host acknowledgement returned by Electron in response to `Shell.Handshake()`. */
export interface DesktopShellHandshakeResponse {
  readonly Accepted: boolean;
  readonly DesktopVersion?: string;
  readonly Platform?: DesktopBridgePlatform;
  readonly WorkspaceId?: string;
  readonly WorkspaceName?: string;
  readonly ExplorerUrl?: string;
  readonly SupportsTitleBarOverlay?: boolean;
  readonly SupportsTearOffUrl?: boolean;
  readonly TitleBarOverlayEnabled?: boolean;
  readonly HandshakeAt?: string;
}

/** Recent item mirrored from MJ Explorer into Electron companion overlays (Quick Summon / Tray). */
export interface DesktopCompanionRecentItem {
  readonly Id: string;
  readonly Kind: 'thread' | 'record' | 'notification' | 'approval';
  readonly Title: string;
  readonly Subtitle?: string;
  readonly EntityName?: string;
  readonly RecordKey?: string;
  readonly ConversationId?: string;
  readonly MessageId?: string;
  readonly DashboardId?: string;
  readonly ApprovalId?: string;
  readonly AppSlug?: string;
  readonly InboxThreadKey?: string;
  readonly DeepLinkUrl?: string;
  readonly NotificationId?: string;
  readonly NeedsAction?: boolean;
  readonly Priority?: 'Low' | 'Normal' | 'High';
  readonly IsUnread?: boolean;
  readonly CreatedAt?: string;
  readonly InboxPath?: string;
  readonly TargetWebPath?: string;
  readonly IconClass?: string;
  readonly AccentColor?: string;
  readonly CategoryLabel?: string;
  readonly SourceLabel?: string;
  readonly ChannelLabel?: string;
  readonly ResourceTypeId?: string;
  readonly ResourceTypeName?: string;
  readonly ResourceRecordId?: string;
  readonly ResourceConfiguration?: string;
}

/** Brand logo URLs mirrored into Electron companion overlays. */
export interface DesktopCompanionBrandLogos {
  // case-violation-ok-legacy-back-compat: canonical ThemeLogos shape from @memberjunction/theme-engine
  readonly lightMarkURL?: string;
  // case-violation-ok-legacy-back-compat: canonical ThemeLogos shape from @memberjunction/theme-engine
  readonly darkMarkURL?: string;
  // case-violation-ok-legacy-back-compat: canonical ThemeLogos shape from @memberjunction/theme-engine
  readonly wordmarkURL?: string;
  // case-violation-ok-legacy-back-compat: canonical ThemeLogos shape from @memberjunction/theme-engine
  readonly monochromeURL?: string;
}

/** Agent option mirrored into Electron companion overlays. */
export interface DesktopCompanionAgentSummary {
  readonly Id: string;
  readonly Name: string;
}

/** Strongly typed companion summary mirrored from MJ Explorer to Electron companion overlays. */
export interface DesktopCompanionSummaryPayload {
  readonly ConnectionStatus?: 'disconnected' | 'discovering' | 'connecting' | 'connected' | 'offline';
  readonly Theme?: 'light' | 'dark';
  readonly ServerUrl?: string;
  readonly BrandDisplayName?: string;
  readonly BrandLogos?: DesktopCompanionBrandLogos;
  readonly UserName?: string;
  readonly SelectedAgentId?: string;
  readonly SelectedAgentName?: string;
  readonly AvailableAgents?: readonly DesktopCompanionAgentSummary[];
  readonly RecentThreads?: readonly DesktopCompanionRecentItem[];
  readonly RecentNotifications?: readonly DesktopCompanionRecentItem[];
  readonly UnreadNotificationCount?: number;
}

/** Patch payload forwarded to the Floating Realtime Mini-Bar state bridge. */
export type DesktopMiniBarStatePatch = Record<string, string | number | boolean | null>;

/** Companion overlays (Quick Summon, Tray Popover, Floating Realtime Mini-Bar) bridge exposed on `window.mjDesktopBridge.Companion`. */
export interface DesktopBridgeCompanionNamespace {
  UpdateSummary?(payload: DesktopCompanionSummaryPayload): Promise<Record<string, string | number | boolean | null | object>>;
  UpdateMiniBarState?(patch: DesktopMiniBarStatePatch): Promise<Record<string, string | number | boolean | null | object>>;
  ShowMiniBar?(initialState?: DesktopMiniBarStatePatch): Promise<Record<string, string | number | boolean | null | object>>;
  HideMiniBar?(): Promise<void>;
  OnNotificationAction?(listener: (payload: Record<string, string | number | boolean | null>) => void): () => void;
}

/** Shell navigation, tear-off, widget, and native window control bridge exposed on `window.mjDesktopBridge.Shell`. */
export interface DesktopBridgeShellNamespace {
  Navigate(route: DesktopBridgePrimaryRoute, params?: Record<string, string | number | boolean | null>): Promise<void>;
  TearOffDashboard(dashboardId: string): Promise<void>;
  OpenRecord(request: {
    // case-violation-ok-legacy-back-compat: mirrors WidgetOpenRecordRequest from @memberjunction/interactive-component-types
    entityName: string;
    // case-violation-ok-legacy-back-compat: mirrors WidgetOpenRecordRequest from @memberjunction/interactive-component-types
    primaryKey: ReadonlyArray<{ fieldName: string; value: string | number }> | Readonly<Record<string, string | number>>;
    // case-violation-ok-legacy-back-compat: mirrors WidgetOpenRecordRequest from @memberjunction/interactive-component-types
    openMode?: 'default' | 'tab' | 'drawer' | 'modal';
  }): Promise<void>;
  PinDesktopWidget(placementPayload: Record<string, string | number | boolean | object>): Promise<void>;
  UnpinDesktopWidget(placementId: string): Promise<void>;
  EmitWidgetIntent(intentName: string, payload: Record<string, string | number | boolean | object>): Promise<void>;
  OnNavigate?(listener: (payload: Record<string, string | number | boolean | null | undefined>) => void): () => void;
  MinimizeWindow?(): Promise<void>;
  ToggleMaximizeWindow?(): Promise<boolean>;
  CloseWindow?(): Promise<void>;
  GetWindowState?(): Promise<DesktopWindowState>;
  OpenNewWindow?(): Promise<void>;
  Handshake?(info?: DesktopShellHandshakeInfo): Promise<DesktopShellHandshakeResponse>;
  TearOffUrl?(relativePath: string, title?: string): Promise<boolean>;
  SetTitleBarOverlayTheme?(theme: DesktopTitleBarOverlayTheme): Promise<boolean>;
  SwitchWorkspace?(workspaceId?: string): Promise<boolean>;
  ManageWorkspaces?(): Promise<boolean>;
  ListWorkspaces?(): Promise<readonly DesktopWorkspaceSummary[]>;
  RemoveWorkspace?(workspaceId: string): Promise<boolean>;
  ConnectWorkspace?(url: string): Promise<DesktopConnectWorkspaceResult>;
  OnMenuAction?(listener: (action: DesktopShellMenuAction) => void): () => void;
}

/** Frozen preload bridge exposed by `@memberjunction/desktop-app` on `window.mjDesktopBridge`. */
export interface DesktopPreloadBridgeContract {
  readonly Platform: DesktopBridgePlatform;
  readonly BridgeVersion: string;
  readonly AllowedChannels: readonly string[];
  readonly Auth: Readonly<DesktopBridgeAuthNamespace>;
  readonly Updates: Readonly<DesktopBridgeUpdatesNamespace>;
  readonly Notifications: Readonly<DesktopBridgeNotificationsNamespace>;
  readonly DeepLinks: Readonly<DesktopBridgeDeepLinksNamespace>;
  readonly Shell: Readonly<DesktopBridgeShellNamespace>;
  readonly Companion?: Readonly<DesktopBridgeCompanionNamespace>;
}

/** Global window key populated by Electron's `contextBridge.exposeInMainWorld`. */
export const DESKTOP_BRIDGE_WINDOW_KEY = 'mjDesktopBridge' as const;

/**
 * Safely inspects `window.mjDesktopBridge` and returns the typed bridge contract when
 * running inside MemberJunction Desktop Electron, or `null` in standard web browsers.
 */
export function DetectDesktopBridge(windowObj?: object | null): DesktopPreloadBridgeContract | null {
  const target: object | null = windowObj !== undefined
    ? windowObj
    : (typeof window !== 'undefined' ? window : null);
  if (!target) {
    return null;
  }
  const candidate: unknown = Reflect.get(target, DESKTOP_BRIDGE_WINDOW_KEY);
  if (!isDesktopPreloadBridge(candidate)) {
    return null;
  }
  return candidate;
}

function isDesktopPreloadBridge(value: unknown): value is DesktopPreloadBridgeContract {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const platform = Reflect.get(value, 'Platform');
  const bridgeVersion = Reflect.get(value, 'BridgeVersion');
  const auth = Reflect.get(value, 'Auth');
  const shell = Reflect.get(value, 'Shell');
  const deepLinks = Reflect.get(value, 'DeepLinks');
  return (
    (platform === 'darwin' || platform === 'win32' || platform === 'linux') &&
    typeof bridgeVersion === 'string' &&
    typeof auth === 'object' &&
    auth !== null &&
    typeof Reflect.get(auth, 'GetSession') === 'function' &&
    typeof Reflect.get(auth, 'SaveSession') === 'function' &&
    typeof Reflect.get(auth, 'ClearSession') === 'function' &&
    typeof shell === 'object' &&
    shell !== null &&
    typeof deepLinks === 'object' &&
    deepLinks !== null
  );
}
