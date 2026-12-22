import { Injectable, OnDestroy, inject } from '@angular/core';
import { Observable, Subject, Subscription } from 'rxjs';
import {
  DesktopBridgeService,
  type DesktopBridgePlatform,
  type DesktopBridgePrimaryRoute,
  type DesktopBridgeUpdateSnapshot,
  type DesktopShellHandshakeInfo,
  type DesktopShellHandshakeResponse,
  type DesktopShellMenuAction,
  type DesktopShellNavigateEvent,
  type DesktopTitleBarOverlayTheme,
  type DesktopWorkspaceSummary,
} from '@memberjunction/ng-auth-services';

/** Horizontal titlebar inset in px reserved for macOS traffic-light controls (`titleBarStyle: 'hiddenInset'`). */
export const MACOS_TITLEBAR_INSET_LEFT_PX = 84; // Reserves clearance for macOS traffic lights (X=16 + 3 controls + right padding)

/** Horizontal titlebar inset in px reserved for Windows/Linux native `titleBarOverlay` window controls. */
export const OVERLAY_TITLEBAR_INSET_RIGHT_PX = 140; // Reserves clearance for Windows/Linux native min/max/close overlay cluster

const SAME_ORIGIN_VALIDATION_BASE = 'https://mj-explorer.invalid';
const TEAROFF_WINDOW_MODE_PARAM = 'mjWindowMode';
const TEAROFF_WINDOW_MODE_VALUE = 'tearoff';
const DEFAULT_DEEP_LINK_SCHEME = 'mj';
const VALID_CUSTOM_SCHEME_REGEX = /^[a-z][a-z0-9+.-]{1,63}$/;
const DISALLOWED_DEEP_LINK_SCHEMES: ReadonlySet<string> = new Set([
  'http',
  'https',
  'file',
  'javascript',
  'data',
  'vbscript',
  'blob',
  'about',
  'mailto',
  'tel',
  'ftp',
  'ws',
  'wss',
  'app',
]);
const RAW_CONTROL_CHAR_REGEX = /[\x00-\x1f\x7f]/;
const ENCODED_CONTROL_CHAR_REGEX = /%(?:0[0-9a-f]|1[0-9a-f]|7f)/i;
const LEADING_PATH_SCHEME_REGEX = /^\/[a-z][a-z0-9+.-]*:/i;
const DANGEROUS_QUERY_SCHEME_REGEX = /\b(?:javascript|vbscript|data):/i;

/** Horizontal titlebar clearance insets (px) for native Electron window controls. */
export interface DesktopTitleBarInsets {
  readonly LeftPx: number;
  readonly RightPx: number;
}

/** Parsed `mj://` deep-link intent routed inside Explorer / Desktop shells. */
export type ParsedExplorerDesktopDeepLink =
  | { readonly Kind: 'chat'; readonly ConversationId: string }
  | { readonly Kind: 'dashboard'; readonly DashboardId: string; readonly TearOff: boolean }
  | { readonly Kind: 'record'; readonly EntityName: string; readonly RecordId: string }
  | { readonly Kind: 'app'; readonly AppSlug: string }
  | { readonly Kind: 'approval'; readonly ApprovalId: string }
  | { readonly Kind: 'notetaker'; readonly SessionId: string }
  | { readonly Kind: 'open'; readonly WebPath: string };

/**
 * Explorer-layer integration hook over {@link DesktopBridgeService}.
 *
 * Allows Explorer components to detect whether they are hosted inside the native Electron
 * desktop shell, trigger native multi-window tab/dashboard tear-offs, sync native titlebar
 * overlays, switch workspaces, apply desktop updates, open external URLs safely, and react
 * to `mj://` deep links and OS menu actions without importing Electron or `@angular/router`.
 */
@Injectable({
  providedIn: 'root',
})
export class DesktopShellIntegrationService implements OnDestroy {
  private readonly desktopBridge = inject(DesktopBridgeService);
  private readonly parsedDeepLinkSubject = new Subject<ParsedExplorerDesktopDeepLink>();
  private readonly subscriptions = new Subscription();
  private deepLinkListening = false;
  private allowedDeepLinkSchemes: readonly string[] = [DEFAULT_DEEP_LINK_SCHEME];

  /** `true` when this Explorer window was opened as a frameless torn-off tab (`?mjWindowMode=tearoff`). */
  public readonly IsTearOffWindow: boolean = detectTearOffWindow();

  /** Returns `true` when running inside MemberJunction Desktop Electron. */
  public get IsDesktopHost(): boolean {
    return this.desktopBridge.IsElectron;
  }

  /** Returns the active Electron OS platform (`darwin`, `win32`, `linux`) or `null` on web. */
  public get DesktopPlatform(): DesktopBridgePlatform | null {
    return this.desktopBridge.Platform;
  }

  /** Stream of parsed `mj://` deep links delivered from the Electron main process. */
  public get DeepLinkIntent$(): Observable<ParsedExplorerDesktopDeepLink> {
    this.ensureDeepLinkSubscription();
    return this.parsedDeepLinkSubject.asObservable();
  }

  /** Stream of main-process shell navigation intents (`mj:shell:navigate`). */
  public get MainNavigate$(): Observable<DesktopShellNavigateEvent> {
    return this.desktopBridge.Navigate$;
  }

  /** Stream of native OS application menu actions (`mj:shell:menu-action`). */
  public get MenuAction$(): Observable<DesktopShellMenuAction> {
    return this.desktopBridge.MenuAction$;
  }

  /** Stream of Electron auto-updater state snapshots (`mj:updates:state-changed`). */
  public get UpdateSnapshot$(): Observable<DesktopBridgeUpdateSnapshot> {
    return this.desktopBridge.UpdateSnapshot$;
  }

  /** Returns horizontal titlebar insets (px) needed to clear native OS window controls. */
  public GetTitleBarInsets(): DesktopTitleBarInsets {
    if (!this.IsDesktopHost) {
      return { LeftPx: 0, RightPx: 0 };
    }
    const platform = this.DesktopPlatform;
    if (platform === 'darwin') {
      return { LeftPx: MACOS_TITLEBAR_INSET_LEFT_PX, RightPx: 0 };
    }
    if (platform === 'win32' || platform === 'linux') {
      return { LeftPx: 0, RightPx: OVERLAY_TITLEBAR_INSET_RIGHT_PX };
    }
    return { LeftPx: 0, RightPx: 0 };
  }

  /** Signals to the Electron host that MJ Explorer supports unified native shell chrome. */
  public async Handshake(info?: DesktopShellHandshakeInfo): Promise<DesktopShellHandshakeResponse | null> {
    if (!this.IsDesktopHost) {
      return null;
    }
    return this.desktopBridge.Handshake(info);
  }

  /** Spawns a secondary native Electron window for a dashboard (`app://mj-shell/#/tearoff/dashboard/:id`). */
  public async TearOffDashboard(dashboardId: string): Promise<boolean> {
    return this.desktopBridge.TearOffDashboard(dashboardId);
  }

  /** Opens a frameless torn-off native window for a strictly validated same-origin relative Explorer path. */
  public async TearOffUrl(relativePath: string, title?: string): Promise<boolean> {
    if (!this.IsDesktopHost) {
      return false;
    }
    const validatedPath = ValidateExplorerRelativePath(relativePath);
    if (!validatedPath) {
      return false;
    }
    return this.desktopBridge.TearOffUrl(validatedPath, title);
  }

  /** Updates native Windows/Linux `titleBarOverlay` colors and optional height to match the active theme. */
  public async SetTitleBarOverlayTheme(theme: DesktopTitleBarOverlayTheme): Promise<boolean> {
    if (!this.IsDesktopHost) {
      return false;
    }
    return this.desktopBridge.SetTitleBarOverlayTheme(theme);
  }

  /** Switches the active desktop window to a saved workspace (or opens the switcher when omitted). */
  public async SwitchWorkspace(workspaceId?: string): Promise<boolean> {
    if (!this.IsDesktopHost) {
      return false;
    }
    return this.desktopBridge.SwitchWorkspace(workspaceId);
  }

  /** Opens the local Desktop Workspace Manager view. */
  public async ManageWorkspaces(): Promise<boolean> {
    if (!this.IsDesktopHost) {
      return false;
    }
    return this.desktopBridge.ManageWorkspaces();
  }

  /** Lists all saved workspaces registered in MemberJunction Desktop. */
  public async ListWorkspaces(): Promise<readonly DesktopWorkspaceSummary[]> {
    if (!this.IsDesktopHost) {
      return [];
    }
    return this.desktopBridge.ListWorkspaces();
  }

  /** Removes a saved workspace and clears its isolated desktop session state. */
  public async RemoveWorkspace(workspaceId: string): Promise<boolean> {
    if (!this.IsDesktopHost) {
      return false;
    }
    return this.desktopBridge.RemoveWorkspace(workspaceId);
  }

  /** Configures custom URL schemes accepted by {@link DeepLinkIntent$} (defaults to `['mj']`). */
  public ConfigureAllowedDeepLinkSchemes(schemes: readonly string[]): void {
    const resolved = Array.from(resolveAllowedSchemes(schemes));
    this.allowedDeepLinkSchemes = resolved.length > 0 ? resolved : [DEFAULT_DEEP_LINK_SCHEME];
  }

  /** Returns the currently configured custom URL schemes accepted by {@link DeepLinkIntent$}. */
  public GetAllowedDeepLinkSchemes(): readonly string[] {
    return this.allowedDeepLinkSchemes;
  }

  /** Fetches the latest Electron auto-updater snapshot, or `null` when not running in Electron. */
  public async GetUpdateSnapshot(): Promise<DesktopBridgeUpdateSnapshot | null> {
    if (!this.IsDesktopHost) {
      return null;
    }
    return this.desktopBridge.GetUpdateSnapshot();
  }

  /** Applies a downloaded desktop update and restarts while restoring workspace state. */
  public async ApplyUpdate(): Promise<boolean> {
    if (!this.IsDesktopHost) {
      return false;
    }
    return this.desktopBridge.ApplyUpdate();
  }

  /** Triggers a manual check for desktop updates. */
  public async CheckForUpdates(): Promise<DesktopBridgeUpdateSnapshot | null> {
    if (!this.IsDesktopHost) {
      return null;
    }
    return this.desktopBridge.CheckForUpdates();
  }

  /** Opens an external `https://` URL using the OS browser when inside Electron, else `window.open`. */
  public async OpenExternalUrl(url: string): Promise<boolean> {
    if (this.desktopBridge.IsElectron) {
      return this.desktopBridge.OpenExternalUrl(url);
    }
    if (typeof window !== 'undefined' && typeof window.open === 'function') {
      window.open(url, '_blank', 'noopener,noreferrer');
      return true;
    }
    return false;
  }

  /** Notifies the Electron shell of a primary route change so workspace snapshots remain accurate. */
  public async NotifyRouteChanged(
    route: DesktopBridgePrimaryRoute,
    params?: Record<string, string | number | boolean | null>
  ): Promise<boolean> {
    return this.desktopBridge.NavigateMain(route, params);
  }

  public ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
    this.parsedDeepLinkSubject.complete();
  }

  private ensureDeepLinkSubscription(): void {
    if (this.deepLinkListening || !this.desktopBridge.IsElectron) {
      return;
    }
    this.deepLinkListening = true;
    this.subscriptions.add(
      this.desktopBridge.DeepLink$.subscribe((rawUrl) => {
        const parsed = ParseExplorerDesktopDeepLink(rawUrl, this.allowedDeepLinkSchemes);
        if (parsed) {
          this.parsedDeepLinkSubject.next(parsed);
        }
      })
    );
  }
}

/**
 * Parses an `mj://` (or explicitly allowed custom brand scheme) navigation deep link
 * (`chat`, `dashboard`, `record`, `app`, `approval`, `notetaker`, `open`) into a typed intent.
 *
 * OAuth callbacks (`mj://auth/callback`) are always rejected here because they carry sensitive
 * authorization codes and are exchanged exclusively inside the Electron main process.
 */
export function ParseExplorerDesktopDeepLink(
  rawUrl: string,
  allowedSchemes?: readonly string[]
): ParsedExplorerDesktopDeepLink | null {
  if (typeof rawUrl !== 'string') {
    return null;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || hasUnsafeRawSequence(trimmed)) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (!isAllowedDeepLinkProtocol(parsed.protocol, allowedSchemes)) {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  if (host === 'auth') {
    return null;
  }
  if (host === 'open') {
    return parseOpenDeepLink(parsed);
  }

  const segments = decodePathSegments(parsed.pathname);
  if (!segments) {
    return null;
  }
  return mapDeepLinkSegments(host, segments, parsed.searchParams);
}

/**
 * Validates that a candidate Explorer path is a strictly same-origin relative path with at least
 * one path segment, rejecting path traversal (`..`, `%2e`), backslashes, double slashes (`//`),
 * control characters, and embedded URL schemes while preserving safe query strings.
 */
export function ValidateExplorerRelativePath(rawPath: string): string | null {
  if (typeof rawPath !== 'string') {
    return null;
  }
  const trimmed = rawPath.trim();
  if (!trimmed.startsWith('/') || hasUnsafeRawSequence(trimmed)) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed, SAME_ORIGIN_VALIDATION_BASE);
  } catch {
    return null;
  }
  if (parsed.origin !== SAME_ORIGIN_VALIDATION_BASE) {
    return null;
  }
  return validateSameOriginPathnameAndSearch(parsed.pathname, parsed.search);
}

function detectTearOffWindow(): boolean {
  if (typeof window === 'undefined' || !window.location || typeof window.location.search !== 'string') {
    return false;
  }
  const params = new URLSearchParams(window.location.search);
  return params.get(TEAROFF_WINDOW_MODE_PARAM)?.trim().toLowerCase() === TEAROFF_WINDOW_MODE_VALUE;
}

function hasUnsafeRawSequence(value: string): boolean {
  return (
    value.includes('..') ||
    value.includes('\\') ||
    /%2e/i.test(value) ||
    /%5c/i.test(value) ||
    RAW_CONTROL_CHAR_REGEX.test(value) ||
    ENCODED_CONTROL_CHAR_REGEX.test(value)
  );
}

function isAllowedDeepLinkProtocol(protocol: string, allowedSchemes?: readonly string[]): boolean {
  const normalizedProtocol = protocol.toLowerCase();
  if (!normalizedProtocol.endsWith(':')) {
    return false;
  }
  const scheme = normalizedProtocol.slice(0, -1);
  if (DISALLOWED_DEEP_LINK_SCHEMES.has(scheme)) {
    return false;
  }
  const candidates = resolveAllowedSchemes(allowedSchemes);
  return candidates.has(scheme);
}

function resolveAllowedSchemes(allowedSchemes?: readonly string[]): ReadonlySet<string> {
  if (!allowedSchemes || allowedSchemes.length === 0) {
    return new Set([DEFAULT_DEEP_LINK_SCHEME]);
  }
  const valid = new Set<string>();
  for (const rawScheme of allowedSchemes) {
    if (typeof rawScheme !== 'string') {
      continue;
    }
    const normalized = rawScheme.trim().toLowerCase();
    let end = normalized.length;
    while (end > 0 && normalized[end - 1] === ':') {
      end--;
    }
    const cleaned = normalized.slice(0, end);
    if (cleaned && VALID_CUSTOM_SCHEME_REGEX.test(cleaned) && !DISALLOWED_DEEP_LINK_SCHEMES.has(cleaned)) {
      valid.add(cleaned);
    }
  }
  return valid.size > 0 ? valid : new Set([DEFAULT_DEEP_LINK_SCHEME]);
}

function parseOpenDeepLink(parsed: URL): ParsedExplorerDesktopDeepLink | null {
  const validatedPath = validateSameOriginPathnameAndSearch(parsed.pathname, parsed.search);
  if (!validatedPath) {
    return null;
  }
  return { Kind: 'open', WebPath: validatedPath };
}

function validateSameOriginPathnameAndSearch(pathname: string, search: string): string | null {
  if (!pathname.startsWith('/') || pathname.length <= 1) {
    return null;
  }
  if (pathname.includes('//') || /%2f/i.test(pathname) || pathname.includes('://')) {
    return null;
  }
  const decodedPathname = decodeUriSafely(pathname);
  if (
    decodedPathname === null ||
    decodedPathname.includes('..') ||
    decodedPathname.includes('\\') ||
    decodedPathname.includes('//') ||
    decodedPathname.includes('://') ||
    RAW_CONTROL_CHAR_REGEX.test(decodedPathname) ||
    LEADING_PATH_SCHEME_REGEX.test(decodedPathname)
  ) {
    return null;
  }
  const segments = decodePathSegments(pathname);
  if (!segments || segments.length === 0) {
    return null;
  }
  if (search.length > 0 && !isSafeQueryString(search)) {
    return null;
  }
  const combined = `${pathname}${search}`;
  try {
    const resolved = new URL(combined, SAME_ORIGIN_VALIDATION_BASE);
    if (resolved.origin !== SAME_ORIGIN_VALIDATION_BASE) {
      return null;
    }
  } catch {
    return null;
  }
  return combined;
}

function isSafeQueryString(search: string): boolean {
  if (hasUnsafeRawSequence(search) || search.includes('://') || search.includes('//')) {
    return false;
  }
  const decodedSearch = decodeUriSafely(search);
  if (
    decodedSearch === null ||
    decodedSearch.includes('://') ||
    decodedSearch.includes('//') ||
    RAW_CONTROL_CHAR_REGEX.test(decodedSearch) ||
    DANGEROUS_QUERY_SCHEME_REGEX.test(decodedSearch)
  ) {
    return false;
  }
  return true;
}

function decodePathSegments(pathname: string): string[] | null {
  const result: string[] = [];
  for (const rawSegment of pathname.split('/')) {
    if (!rawSegment) {
      continue;
    }
    const decoded = decodeUriSafely(rawSegment);
    if (decoded === null) {
      return null;
    }
    const trimmed = decoded.trim();
    if (!trimmed || trimmed.includes('..') || trimmed.includes('\\') || RAW_CONTROL_CHAR_REGEX.test(trimmed)) {
      return null;
    }
    result.push(trimmed);
  }
  return result;
}

function mapDeepLinkSegments(
  host: string,
  segments: readonly string[],
  searchParams: URLSearchParams
): ParsedExplorerDesktopDeepLink | null {
  if (host === 'chat' && segments.length === 1) {
    return { Kind: 'chat', ConversationId: segments[0] };
  }
  if (host === 'dashboard' && segments.length === 1) {
    return { Kind: 'dashboard', DashboardId: segments[0], TearOff: searchParams.get('tearOff') === 'true' };
  }
  if (host === 'record' && segments.length === 2) {
    return { Kind: 'record', EntityName: segments[0], RecordId: segments[1] };
  }
  if (host === 'app' && segments.length === 1) {
    return { Kind: 'app', AppSlug: segments[0] };
  }
  if (host === 'approval' && segments.length === 1) {
    return { Kind: 'approval', ApprovalId: segments[0] };
  }
  if (host === 'notetaker' && segments.length === 1) {
    return { Kind: 'notetaker', SessionId: segments[0] };
  }
  return null;
}

function decodeUriSafely(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}
