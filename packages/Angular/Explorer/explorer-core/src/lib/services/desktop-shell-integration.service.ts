import { Injectable, OnDestroy, inject } from '@angular/core';
import { Observable, Subject, Subscription } from 'rxjs';
import {
  DesktopBridgeService,
  type DesktopBridgePlatform,
  type DesktopBridgePrimaryRoute,
  type DesktopShellNavigateEvent,
} from '@memberjunction/ng-auth-services';

/** Parsed `mj://` deep-link intent routed inside Explorer / Desktop shells. */
export type ParsedExplorerDesktopDeepLink =
  | { readonly Kind: 'chat'; readonly ConversationId: string }
  | { readonly Kind: 'dashboard'; readonly DashboardId: string; readonly TearOff: boolean }
  | { readonly Kind: 'record'; readonly EntityName: string; readonly RecordId: string }
  | { readonly Kind: 'app'; readonly AppSlug: string }
  | { readonly Kind: 'approval'; readonly ApprovalId: string };

/**
 * Explorer-layer integration hook over {@link DesktopBridgeService}.
 *
 * Allows Explorer components to detect whether they are hosted inside the native Electron
 * desktop shell, trigger native multi-window dashboard tear-offs, open external URLs safely,
 * and react to `mj://` deep links without importing Electron or `@angular/router`.
 */
@Injectable({
  providedIn: 'root',
})
export class DesktopShellIntegrationService implements OnDestroy {
  private readonly desktopBridge = inject(DesktopBridgeService);
  private readonly parsedDeepLinkSubject = new Subject<ParsedExplorerDesktopDeepLink>();
  private readonly subscriptions = new Subscription();
  private deepLinkListening = false;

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

  /** Spawns a secondary native Electron window for a dashboard (`app://mj-shell/#/tearoff/dashboard/:id`). */
  public async TearOffDashboard(dashboardId: string): Promise<boolean> {
    return this.desktopBridge.TearOffDashboard(dashboardId);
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
        const parsed = ParseExplorerDesktopDeepLink(rawUrl);
        if (parsed) {
          this.parsedDeepLinkSubject.next(parsed);
        }
      })
    );
  }
}

/**
 * Parses an `mj://` navigation deep link (`chat`, `dashboard`, `record`, `app`, `approval`)
 * into a typed intent. OAuth callbacks (`mj://auth/callback`) are deliberately rejected here
 * because they carry sensitive authorization codes and are exchanged exclusively inside the
 * Electron main process.
 */
export function ParseExplorerDesktopDeepLink(rawUrl: string): ParsedExplorerDesktopDeepLink | null {
  if (typeof rawUrl !== 'string') {
    return null;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.includes('..') || trimmed.includes('\\') || /%2e/i.test(trimmed)) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'mj:') {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  const segments = parsed.pathname
    .split('/')
    .map((segment) => decodeSegment(segment))
    .filter((segment): segment is string => segment !== null && segment.length > 0);

  return mapDeepLinkSegments(host, segments, parsed.searchParams);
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
  return null;
}

function decodeSegment(segment: string): string | null {
  if (!segment) {
    return '';
  }
  try {
    return decodeURIComponent(segment).trim();
  } catch {
    return null;
  }
}
