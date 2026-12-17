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
