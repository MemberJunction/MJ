import { Injectable, OnDestroy } from '@angular/core';
import { Observable, Subject } from 'rxjs';
import {
  DetectDesktopBridge,
  type DesktopBridgeAuthProvider,
  type DesktopBridgeAuthSession,
  type DesktopBridgeAuthSessionChangedEvent,
  type DesktopBridgePkceStartRequest,
  type DesktopBridgePlatform,
  type DesktopBridgePrimaryRoute,
  type DesktopBridgeUpdateSnapshot,
  type DesktopPreloadBridgeContract,
  type DesktopWindowState,
} from './desktop-bridge.types';

/** Navigation event pushed from Electron main process (OS menu, deep link, or tray). */
export interface DesktopShellNavigateEvent {
  Route: DesktopBridgePrimaryRoute;
  ChatConversationId?: string;
  DashboardId?: string;
  EntityName?: string;
  RecordKey?: string;
  ApprovalId?: string;
  AppSlug?: string;
  VoiceSessionActive?: boolean;
  PromptText?: string;
  AgentId?: string;
  AgentName?: string;
}

/**
 * Strongly-typed Angular service detecting and binding `window.mjDesktopBridge` exposed by
 * MemberJunction's native Electron shell. Gracefully degrades to no-op/browser behavior when
 * running outside Electron.
 */
@Injectable({
  providedIn: 'root',
})
export class DesktopBridgeService implements OnDestroy {
  private readonly deepLinkSubject = new Subject<string>();
  private readonly updateSnapshotSubject = new Subject<DesktopBridgeUpdateSnapshot>();
  private readonly navigateSubject = new Subject<DesktopShellNavigateEvent>();
  private readonly authSessionChangedSubject = new Subject<DesktopBridgeAuthSessionChangedEvent>();
  private readonly unsubscribers: Array<() => void> = [];
  private subscriptionsWired = false;

  /** Observable stream of incoming `mj://` deep-link URLs delivered by Electron. */
  public get DeepLink$(): Observable<string> {
    this.ensureBridgeSubscriptions();
    return this.deepLinkSubject.asObservable();
  }

  /** Observable stream of auto-updater state snapshots pushed by Electron. */
  public get UpdateSnapshot$(): Observable<DesktopBridgeUpdateSnapshot> {
    this.ensureBridgeSubscriptions();
    return this.updateSnapshotSubject.asObservable();
  }

  /** Observable stream of main-process shell navigation intents (`mj:shell:navigate`). */
  public get Navigate$(): Observable<DesktopShellNavigateEvent> {
    this.ensureBridgeSubscriptions();
    return this.navigateSubject.asObservable();
  }

  /** Observable stream of main-process PKCE auth session update notifications (`mj:auth:session-changed`). */
  public get AuthSessionChanged$(): Observable<DesktopBridgeAuthSessionChangedEvent> {
    this.ensureBridgeSubscriptions();
    return this.authSessionChangedSubject.asObservable();
  }

  /** Returns `true` when executing inside MemberJunction Desktop Electron with a valid frozen bridge. */
  public get IsElectron(): boolean {
    return this.Bridge !== null;
  }

  /** Returns the active frozen `window.mjDesktopBridge` contract, or `null` in web browsers. */
  public get Bridge(): DesktopPreloadBridgeContract | null {
    return DetectDesktopBridge();
  }

  /** Returns the active desktop OS platform (`darwin`, `win32`, `linux`) or `null` in browsers. */
  public get Platform(): DesktopBridgePlatform | null {
    return this.Bridge?.Platform ?? null;
  }

  /** Returns the preload bridge semver string, or `null` when not running in Electron. */
  public get BridgeVersion(): string | null {
    return this.Bridge?.BridgeVersion ?? null;
  }

  /** Reads the encrypted auth session from Electron OS keychain (`safeStorage`), or `null` in browsers. */
  public async GetAuthSession(): Promise<DesktopBridgeAuthSession | null> {
    const bridge = this.Bridge;
    if (!bridge) {
      return null;
    }
    return bridge.Auth.GetSession();
  }

  /** Persists an auth session via Electron `safeStorage` (never plaintext browser storage). */
  public async SaveAuthSession(session: DesktopBridgeAuthSession): Promise<boolean> {
    const bridge = this.Bridge;
    if (!bridge) {
      return false;
    }
    await bridge.Auth.SaveSession(session);
    return true;
  }

  /** Clears any persisted encrypted auth session in Electron `safeStorage`. */
  public async ClearAuthSession(): Promise<boolean> {
    const bridge = this.Bridge;
    if (!bridge) {
      return false;
    }
    await bridge.Auth.ClearSession();
    return true;
  }

  /** Returns `true` when Electron `safeStorage` holds a valid non-expired auth session. */
  public async HasAuthSession(): Promise<boolean> {
    const bridge = this.Bridge;
    if (!bridge) {
      return false;
    }
    return bridge.Auth.HasSession();
  }

  /**
   * Starts a main-process OAuth 2.0 Authorization Code + PKCE S256 login flow in the OS browser.
   * Ephemeral `code_verifier` and CSRF `state` stay exclusively inside Electron's main process.
   */
  public async StartPkceLogin(request: DesktopBridgePkceStartRequest): Promise<boolean> {
    const fn = this.Bridge?.Auth.StartPkceLogin;
    if (!fn) {
      return false;
    }
    return fn(request);
  }

  /** Opens an external `https://` (or loopback dev) URL in the OS browser via Electron `shell.openExternal`. */
  public async OpenExternalUrl(url: string): Promise<boolean> {
    const bridge = this.Bridge;
    if (!bridge) {
      return false;
    }
    return bridge.DeepLinks.OpenExternal(url);
  }

  /** Spawns or focuses a torn-off native Electron window for a dashboard (`app://mj-shell/#/tearoff/dashboard/:id`). */
  public async TearOffDashboard(dashboardId: string): Promise<boolean> {
    const bridge = this.Bridge;
    if (!bridge || !dashboardId.trim()) {
      return false;
    }
    await bridge.Shell.TearOffDashboard(dashboardId.trim());
    return true;
  }

  /** Requests the Electron main process to navigate the primary window to a shell route. */
  public async NavigateMain(
    route: DesktopBridgePrimaryRoute,
    params?: Record<string, string | number | boolean | null>
  ): Promise<boolean> {
    const bridge = this.Bridge;
    if (!bridge) {
      return false;
    }
    await bridge.Shell.Navigate(route, params);
    return true;
  }

  /** Fetches the latest auto-updater snapshot from Electron, or `null` in browsers. */
  public async GetUpdateSnapshot(): Promise<DesktopBridgeUpdateSnapshot | null> {
    const bridge = this.Bridge;
    if (!bridge) {
      return null;
    }
    return bridge.Updates.GetSnapshot();
  }

  /** Triggers a manual check for desktop updates. */
  public async CheckForUpdates(): Promise<DesktopBridgeUpdateSnapshot | null> {
    const bridge = this.Bridge;
    if (!bridge) {
      return null;
    }
    return bridge.Updates.CheckForUpdates();
  }

  /** Applies a downloaded desktop update and restarts while restoring workspace state. */
  public async ApplyUpdate(): Promise<boolean> {
    const bridge = this.Bridge;
    if (!bridge) {
      return false;
    }
    await bridge.Updates.ApplyUpdate();
    return true;
  }

  /** Minimizes the current native Electron window (used by Windows/Linux frameless chrome). */
  public async MinimizeWindow(): Promise<boolean> {
    const fn = this.Bridge?.Shell.MinimizeWindow;
    if (!fn) {
      return false;
    }
    await fn();
    return true;
  }

  /** Toggles maximize/restore on the current native Electron window. */
  public async ToggleMaximizeWindow(): Promise<boolean> {
    const fn = this.Bridge?.Shell.ToggleMaximizeWindow;
    if (!fn) {
      return false;
    }
    return fn();
  }

  /** Closes the current native Electron window. */
  public async CloseWindow(): Promise<boolean> {
    const fn = this.Bridge?.Shell.CloseWindow;
    if (!fn) {
      return false;
    }
    await fn();
    return true;
  }

  /** Queries the current maximize/fullscreen state of the native Electron window. */
  public async GetWindowState(): Promise<DesktopWindowState | null> {
    const fn = this.Bridge?.Shell.GetWindowState;
    if (!fn) {
      return null;
    }
    return fn();
  }

  /** Opens a new native desktop window. */
  public async OpenNewWindow(): Promise<boolean> {
    const fn = this.Bridge?.Shell.OpenNewWindow;
    if (!fn) {
      return false;
    }
    await fn();
    return true;
  }

  public ngOnDestroy(): void {
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;
    this.subscriptionsWired = false;
    this.deepLinkSubject.complete();
    this.updateSnapshotSubject.complete();
    this.navigateSubject.complete();
    this.authSessionChangedSubject.complete();
  }

  private ensureBridgeSubscriptions(): void {
    if (this.subscriptionsWired) {
      return;
    }
    const bridge = this.Bridge;
    if (!bridge) {
      return;
    }
    this.subscriptionsWired = true;
    this.unsubscribers.push(
      bridge.DeepLinks.Subscribe((url) => this.deepLinkSubject.next(url)),
      bridge.Updates.Subscribe((snapshot) => this.updateSnapshotSubject.next(snapshot))
    );
    if (bridge.Auth.OnSessionChanged) {
      this.unsubscribers.push(
        bridge.Auth.OnSessionChanged((event) => {
          const parsed = parseAuthSessionChangedPayload(event);
          if (parsed) {
            this.authSessionChangedSubject.next(parsed);
          }
        })
      );
    }
    if (bridge.Shell.OnNavigate) {
      this.unsubscribers.push(
        bridge.Shell.OnNavigate((payload) => {
          const parsed = parseNavigatePayload(payload);
          if (parsed) {
            this.navigateSubject.next(parsed);
          }
        })
      );
    }
  }
}

function parseAuthSessionChangedPayload(
  payload: DesktopBridgeAuthSessionChangedEvent | Record<string, unknown>
): DesktopBridgeAuthSessionChangedEvent | null {
  if (typeof payload !== 'object' || payload === null) {
    return null;
  }
  const authenticated = Reflect.get(payload, 'Authenticated');
  if (typeof authenticated !== 'boolean') {
    return null;
  }
  const serverUrlRaw = Reflect.get(payload, 'ServerUrl');
  const providerRaw = Reflect.get(payload, 'Provider');
  const errorRaw = Reflect.get(payload, 'Error');
  const provider: DesktopBridgeAuthProvider | undefined =
    providerRaw === 'auth0' || providerRaw === 'entra' || providerRaw === 'oidc' ? providerRaw : undefined;
  return {
    Authenticated: authenticated,
    ...(typeof serverUrlRaw === 'string' && serverUrlRaw.trim().length > 0 ? { ServerUrl: serverUrlRaw.trim() } : {}),
    ...(provider ? { Provider: provider } : {}),
    ...(typeof errorRaw === 'string' && errorRaw.trim().length > 0 ? { Error: errorRaw.trim() } : {}),
  };
}

function parseNavigatePayload(
  payload: Record<string, string | number | boolean | null | undefined>
): DesktopShellNavigateEvent | null {
  const route = payload['Route'];
  if (route !== 'chat' && route !== 'dashboards' && route !== 'explorer') {
    return null;
  }
  return {
    Route: route,
    ChatConversationId: readOptionalString(payload, 'ChatConversationId'),
    DashboardId: readOptionalString(payload, 'DashboardId'),
    EntityName: readOptionalString(payload, 'EntityName'),
    RecordKey: readOptionalString(payload, 'RecordKey'),
    ApprovalId: readOptionalString(payload, 'ApprovalId'),
    AppSlug: readOptionalString(payload, 'AppSlug'),
    VoiceSessionActive: typeof payload['VoiceSessionActive'] === 'boolean' ? payload['VoiceSessionActive'] : undefined,
    PromptText: readOptionalString(payload, 'PromptText'),
    AgentId: readOptionalString(payload, 'AgentId'),
    AgentName: readOptionalString(payload, 'AgentName'),
  };
}

function readOptionalString(
  payload: Record<string, string | number | boolean | null | undefined>,
  key: string
): string | undefined {
  const value = payload[key];
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}
