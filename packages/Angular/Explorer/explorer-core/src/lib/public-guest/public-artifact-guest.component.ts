import { ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, Input, OnDestroy, OnInit, ViewChild, inject } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { MapGuestSnapshotDecisions, GuestFrozenProvenanceItem, MJArtifactVersionEntity, type ResolveGuestArtifactSnapshotOutput } from '@memberjunction/core-entities';
import { IsValidUUID } from '@memberjunction/global';
import { GraphQLDataProvider } from '@memberjunction/graphql-dataprovider';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { Subscription } from 'rxjs';

export interface PreVerifiedFrozenSnapshotEntry {
  Verified: boolean;
  FrozenByUserName?: string;
  FrozenAt?: string;
}

/**
 * Converts server-verified `FrozenProvenance` records into the flat lookup map
 * expected by `[PreVerifiedFrozenSnapshots]` on `<mj-artifact-type-plugin-viewer>`.
 */
export function BuildPreVerifiedFrozenSnapshotsMap(
  items?: ReadonlyArray<GuestFrozenProvenanceItem> | null,
): Record<string, PreVerifiedFrozenSnapshotEntry> | null {
  return MapGuestSnapshotDecisions(items);
}

/**
 * Contract returned by the Magic-Link-authenticated `ResolveGuestArtifactSnapshot` GraphQL query.
 */
export interface PublicArtifactGuestShareResult {
  Success: boolean;
  Valid: boolean;
  ErrorCode?: string | null;
  ErrorMessage?: string | null;
  LinkID?: string | null;
  ArtifactID?: string | null;
  ArtifactName?: string | null;
  Title?: string | null;
  ArtifactTypeName?: string | null;
  DriverClass?: string | null;
  VersionID?: string | null;
  VersionNumber?: number | null;
  Content?: string | null;
  HasGuestMedia?: boolean | null;
  MediaKind?: ResolveGuestArtifactSnapshotOutput['MediaKind'] | null;
  MimeType?: string | null;
  Configuration?: string | null;
  FrozenProvenance?: GuestFrozenProvenanceItem[] | null;
  ExpiresAt?: string | null;
  Label?: string | null;
  ShareMode: string;
  ReadOnly: boolean;
}

interface ResolveGuestArtifactSnapshotResponse {
  ResolveGuestArtifactSnapshot?: PublicArtifactGuestShareResult | null;
}

interface GuestMediaSource {
  Kind: NonNullable<ResolveGuestArtifactSnapshotOutput['MediaKind']>;
  Url: string;
}

interface GuestMediaGrant {
  Success: boolean;
  Url?: string | null;
  MimeType?: string | null;
}

const MINT_GUEST_MEDIA_GQL = `
  mutation MintGuestMediaAccessToken {
    MintGuestMediaAccessToken { Success Url MimeType }
  }
`;

/** Only accept the dedicated MJ stream path and grant. Object storage credentials have no place in this view. */
function guestStreamUrl(raw: string, apiBase?: string): string | null {
  try {
    const configured = apiBase ? new URL(apiBase, document.baseURI) : null;
    const url = new URL(raw, configured ?? document.baseURI);
    const segments = url.pathname.split('/');
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.hash ||
        (configured && url.origin !== configured.origin) || segments.at(-2) !== 'media' ||
        !IsValidUUID(segments.at(-1)) || !url.searchParams.get('token') || url.searchParams.size !== 1) return null;
    return url.href;
  } catch {
    return null;
  }
}

const MAGIC_LINK_TOKEN_STORAGE_KEY = 'mj_magic_link_token';
const PROVIDER_WAIT_INTERVAL_MS = 50; // Yield to the guest host while it installs the Magic Link session.
const PROVIDER_WAIT_TIMEOUT_MS = 10_000; // Show a retry action if the host cannot initialize within ten seconds.

const SENSITIVE_CONFIG_KEYS = new Set([
  '__mj_guestlinks',
  'guestsharelinks',
  'apikey',
  'secret',
  'tokenhash',
  'password',
  'credentials',
  'accesstoken',
  'refreshtoken',
]);

const RESOLVE_GUEST_ARTIFACT_SNAPSHOT_GQL = `
  query ResolveGuestArtifactSnapshot {
    ResolveGuestArtifactSnapshot {
      Success
      Valid
      ErrorCode
      ErrorMessage
      LinkID
      ArtifactID
      ArtifactName
      Title
      ArtifactTypeName
      DriverClass
      VersionID
      VersionNumber
      Content
      HasGuestMedia
      MediaKind
      MimeType
      Configuration
      FrozenProvenance {
        TargetType
        TargetID
        ArtifactID
        BlockID
        SlideID
        RegionID
        LiveTableID
        SnapshotVerified
        FrozenByUserName
        FrozenAt
      }
      ExpiresAt
      Label
      ShareMode
      ReadOnly
    }
  }
`;

/**
 * Strips any residual credential-like keys from artifact configuration JSON before
 * passing it to an unauthenticated read-only viewer.
 */
export function SanitizeGuestConfigurationJson(rawConfig: string | null | undefined): string {
  if (!rawConfig || !rawConfig.trim()) {
    return '';
  }
  try {
    const parsed = JSON.parse(rawConfig) as Record<string, string | number | boolean | null | object>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return '';
    }
    const sanitized: Record<string, string | number | boolean | null | object> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (!SENSITIVE_CONFIG_KEYS.has(key.toLowerCase())) {
        sanitized[key] = value;
      }
    }
    return JSON.stringify(sanitized);
  } catch {
    return '';
  }
}

/**
 * Maps server error codes returned by the guest-share resolver into clear user-facing copy.
 */
export function DescribeGuestShareError(errorCode: string | null | undefined, fallbackMessage?: string | null): {
  title: string;
  message: string;
  icon: string;
} {
  switch ((errorCode ?? '').trim().toUpperCase()) {
    case 'EXPIRED':
      return {
        title: 'Guest Share Link Expired',
        message: fallbackMessage || 'This external guest share link has expired and can no longer be viewed.',
        icon: 'fa-solid fa-clock',
      };
    case 'REVOKED':
      return {
        title: 'Guest Share Link Revoked',
        message: fallbackMessage || 'The owner revoked access for this external guest share link.',
        icon: 'fa-solid fa-ban',
      };
    case 'CONSUMED':
      return {
        title: 'Share Link Limit Reached',
        message: fallbackMessage || 'This external guest share link has reached its maximum number of uses.',
        icon: 'fa-solid fa-ban',
      };
    case 'ACCESS_DENIED':
      return {
        title: 'Guest Session Required',
        message: fallbackMessage || 'Open a valid Magic Link share URL to view this shared artifact.',
        icon: 'fa-solid fa-lock',
      };
    case 'FROZEN_REQUIRED':
      return {
        title: 'Frozen Snapshot Required',
        message: fallbackMessage || 'This artifact must have a frozen snapshot before it can be shared externally.',
        icon: 'fa-solid fa-snowflake',
      };
    case 'RATE_LIMITED':
      return {
        title: 'Too Many Requests',
        message: fallbackMessage || 'Please wait a moment and retry opening this shared artifact.',
        icon: 'fa-solid fa-gauge-high',
      };
    case 'NOT_FOUND':
    case 'INVALID':
    case 'INVALID_TOKEN':
      return {
        title: 'Invalid or Unknown Share Link',
        message: fallbackMessage || 'This share link could not be verified. Check the URL or ask the owner for a new link.',
        icon: 'fa-solid fa-link-slash',
      };
    default:
      return {
        title: 'Unable to Load Shared Artifact',
        message: fallbackMessage || 'An unexpected error occurred while verifying this share link.',
        icon: 'fa-solid fa-triangle-exclamation',
      };
  }
}

/**
 * Standalone guest route component mounted at `/guest/artifact`.
 * Activated after Magic Link redemption redirects to `/guest/artifact#token=<jwt>`
 * (or `/guest/artifact?mlError=<code>` when redemption fails) and calls the
 * Magic-Link-authenticated GraphQL query `ResolveGuestArtifactSnapshot` so
 * external guests view frozen read-only artifacts (`Markdown Document`, `Presentation`,
 * `Excel Spreadsheet`, etc.) with strict scoped session credentials and no OAuth wall.
 */
@Component({
  standalone: false,
  selector: 'mj-public-artifact-guest',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="guest-page">
      <header class="guest-header">
        <div class="guest-brand">
          <span class="guest-badge">
            <i class="fa-solid fa-user-shield" aria-hidden="true"></i>
            Guest View
          </span>
          @if (Payload) {
            <h1 class="guest-title">{{ DisplayTitle }}</h1>
            <span class="guest-meta-chip">
              <i class="fa-solid fa-snowflake" aria-hidden="true"></i>
              {{ Payload.ShareMode || 'Frozen' }}
              @if (Payload.VersionNumber != null) {
                <span>v{{ Payload.VersionNumber }}</span>
              }
            </span>
            @if (Payload.ArtifactTypeName) {
              <span class="guest-meta-chip">{{ Payload.ArtifactTypeName }}</span>
            }
            @if (Payload.Label) {
              <span class="guest-meta-chip">{{ Payload.Label }}</span>
            }
          } @else {
            <h1 class="guest-title">Shared Artifact</h1>
          }
        </div>
        <div class="guest-actions">
          @if (FormattedExpiresAt) {
            <span class="guest-expiry" title="Guest link expiration">
              <i class="fa-solid fa-calendar-clock" aria-hidden="true"></i>
              Expires {{ FormattedExpiresAt }}
            </span>
          }
          <a class="guest-signin-link" href="/" (click)="OnSignInClick()">
            <i class="fa-solid fa-right-to-bracket" aria-hidden="true"></i>
            Sign In
          </a>
        </div>
      </header>

      <main class="guest-main">
        @if (IsLoading) {
          <div class="guest-state-card" role="status" aria-live="polite">
            <i class="fa-solid fa-spinner fa-spin guest-state-icon" aria-hidden="true"></i>
            <h2 class="guest-state-title">Loading shared artifact...</h2>
            <p class="guest-state-message">Verifying external guest link and preparing frozen snapshot.</p>
          </div>
        } @else if (ErrorMessage) {
          <div class="guest-error-banner" role="alert">
            <i [class]="ErrorIcon + ' guest-error-icon'" aria-hidden="true"></i>
            <div class="guest-error-body">
              <h2 class="guest-error-title">{{ ErrorTitle }}</h2>
              <p class="guest-error-message">{{ ErrorMessage }}</p>
              <div class="guest-error-actions">
                <button mjButton type="button" variant="secondary" (click)="Retry()">
                  <i class="fa-solid fa-rotate-right" aria-hidden="true"></i>
                  Retry
                </button>
              </div>
            </div>
          </div>
        } @else if (GuestMedia; as media) {
          <div class="guest-viewer-shell guest-media">
            @switch (media.Kind) {
              @case ('Image') {
                <img #guestPlayer [src]="media.Url" [alt]="DisplayTitle" (error)="OnMediaError(media)" />
              }
              @case ('Video') {
                <video #guestPlayer controls playsinline [src]="media.Url" [attr.aria-label]="DisplayTitle"
                       (error)="OnMediaError(media)"></video>
              }
              @case ('Audio') {
                <audio #guestPlayer controls [src]="media.Url" [attr.aria-label]="DisplayTitle"
                       (error)="OnMediaError(media)"></audio>
              }
            }
          </div>
        } @else if (GuestArtifactVersion && Payload) {
          <div class="guest-viewer-shell">
            @if (!ViewerFallbackOnly) {
              <mj-artifact-type-plugin-viewer
                [artifactVersion]="GuestArtifactVersion"
                [ArtifactTypeName]="Payload.ArtifactTypeName || 'Markdown Document'"
                [DriverClass]="Payload.DriverClass || undefined"
                [PreVerifiedFrozenSnapshots]="PreVerifiedFrozenSnapshots"
                [GuestSnapshotMode]="true"
                [readonly]="true"
                height="100%"
                (PluginLoaded)="OnPluginLoaded()"
              ></mj-artifact-type-plugin-viewer>
            } @else {
              <pre class="guest-fallback-content">{{ SanitizedFallbackContent }}</pre>
            }
          </div>
        }
      </main>
    </div>
  `,
  styles: [`
    :host {
      display: block;
      height: 100vh;
      width: 100%;
      background: var(--mj-bg-page);
      color: var(--mj-text-primary);
    }

    .guest-page {
      display: flex;
      flex-direction: column;
      height: 100%;
      width: 100%;
      background: var(--mj-bg-page);
    }

    .guest-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      padding: 12px 20px;
      background: var(--mj-bg-surface);
      border-bottom: 1px solid var(--mj-border-default);
      flex-wrap: wrap;
    }

    .guest-brand {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
      flex-wrap: wrap;
    }

    .guest-badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 4px 10px;
      border-radius: 999px;
      background: var(--mj-brand-primary);
      color: var(--mj-text-inverse);
      font-size: 12px;
      font-weight: 600;
    }

    .guest-title {
      margin: 0;
      font-size: 16px;
      font-weight: 600;
      color: var(--mj-text-primary);
    }

    .guest-meta-chip {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 3px 8px;
      border-radius: 6px;
      background: var(--mj-bg-surface-sunken);
      border: 1px solid var(--mj-border-default);
      color: var(--mj-text-secondary);
      font-size: 12px;
      font-weight: 500;
    }

    .guest-actions {
      display: flex;
      align-items: center;
      gap: 12px;
    }

    .guest-expiry {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      color: var(--mj-text-secondary);
      font-size: 12px;
    }

    .guest-signin-link {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 6px 12px;
      border-radius: 6px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-card);
      color: var(--mj-text-primary);
      text-decoration: none;
      font-size: 13px;
      font-weight: 500;
    }

    .guest-signin-link:hover {
      border-color: var(--mj-brand-primary);
      color: var(--mj-brand-primary);
    }

    .guest-main {
      flex: 1;
      min-height: 0;
      display: flex;
      flex-direction: column;
      padding: 16px 20px;
      overflow: auto;
    }

    .guest-state-card {
      margin: auto;
      max-width: 440px;
      padding: 32px;
      border-radius: 12px;
      background: var(--mj-bg-surface-card);
      border: 1px solid var(--mj-border-default);
      text-align: center;
    }

    .guest-state-icon {
      font-size: 28px;
      color: var(--mj-brand-primary);
      margin-bottom: 12px;
    }

    .guest-state-title {
      margin: 0 0 8px 0;
      font-size: 18px;
      font-weight: 600;
      color: var(--mj-text-primary);
    }

    .guest-state-message {
      margin: 0;
      font-size: 14px;
      color: var(--mj-text-secondary);
    }

    .guest-error-banner {
      margin: 40px auto;
      max-width: 560px;
      width: 100%;
      display: flex;
      align-items: flex-start;
      gap: 14px;
      padding: 20px;
      border-radius: 10px;
      background: var(--mj-status-error-bg);
      border: 1px solid var(--mj-status-error);
      color: var(--mj-status-error-text);
    }

    .guest-error-icon {
      font-size: 22px;
      color: var(--mj-status-error);
      flex-shrink: 0;
      margin-top: 2px;
    }

    .guest-error-body {
      flex: 1;
      min-width: 0;
    }

    .guest-error-title {
      margin: 0 0 6px 0;
      font-size: 16px;
      font-weight: 600;
      color: var(--mj-text-primary);
    }

    .guest-error-message {
      margin: 0 0 14px 0;
      font-size: 14px;
      color: var(--mj-text-secondary);
    }

    .guest-error-actions {
      display: flex;
      gap: 10px;
    }

    .guest-viewer-shell {
      flex: 1;
      min-height: 0;
      display: flex;
      flex-direction: column;
      background: var(--mj-bg-surface-card);
      border: 1px solid var(--mj-border-default);
      border-radius: 10px;
      overflow: hidden;
    }

    .guest-viewer-shell.guest-media {
      justify-content: center;
      align-items: center;
      background: none;
      border: 0;
      border-radius: 0;
    }

    .guest-media :is(img, video, audio) {
      max-width: 100%;
      max-height: 100%;
      object-fit: contain;
    }

    .guest-media audio {
      width: min(100%, 42rem);
    }

    .guest-fallback-content {
      margin: 0;
      padding: 20px;
      flex: 1;
      overflow: auto;
      white-space: pre-wrap;
      word-break: break-word;
      font-size: 13px;
      line-height: 1.5;
      color: var(--mj-text-primary);
      background: var(--mj-bg-surface-card);
    }
  `],
})
export class PublicArtifactGuestComponent extends BaseAngularComponent implements OnInit, OnDestroy {
  private readonly route = inject(ActivatedRoute);
  private readonly cdr = inject(ChangeDetectorRef);

  /** Optional viewer fallback mode when host bundle has no plugin registered. */
  @Input() public ViewerFallbackOnly = false;

  public IsLoading = true;
  public ErrorTitle = '';
  public ErrorMessage = '';
  public ErrorCode = '';
  public ErrorIcon = 'fa-solid fa-triangle-exclamation';
  public Payload: PublicArtifactGuestShareResult | null = null;
  public GuestArtifactVersion: MJArtifactVersionEntity | null = null;
  public GuestMedia: GuestMediaSource | null = null;
  @ViewChild('guestPlayer') private guestPlayer?: ElementRef<HTMLImageElement | HTMLMediaElement>;
  public PreVerifiedFrozenSnapshots: Record<string, PreVerifiedFrozenSnapshotEntry> | null = null;

  private activeLoadSeq = 0;
  private providerWaitTimer: ReturnType<typeof setInterval> | null = null;
  private readonly subscriptions: Subscription[] = [];

  public get DisplayTitle(): string {
    return (
      this.Payload?.Title?.trim() ||
      this.Payload?.ArtifactName?.trim() ||
      'Shared Artifact'
    );
  }

  public get FormattedExpiresAt(): string {
    if (!this.Payload?.ExpiresAt) {
      return '';
    }
    const parsed = new Date(this.Payload.ExpiresAt);
    if (Number.isNaN(parsed.getTime())) {
      return this.Payload.ExpiresAt;
    }
    return parsed.toLocaleString();
  }

  public get SanitizedFallbackContent(): string {
    return this.Payload?.Content ?? '';
  }

  public ngOnInit(): void {
    const querySub = this.route.queryParamMap.subscribe((qparams) => {
      const mlError = (qparams.get('mlError') ?? '').trim();
      if (mlError) {
        this.activeLoadSeq++;
        this.detachGuestMedia();
        this.Payload = null;
        this.GuestArtifactVersion = null;
        this.PreVerifiedFrozenSnapshots = null;
        this.applyError(mlError, undefined);
        return;
      }
      if (!this.Payload) {
        void this.LoadGuestShare();
      }
    });
    this.subscriptions.push(querySub);
  }

  public ngOnDestroy(): void {
    this.activeLoadSeq++;
    this.detachGuestMedia();
    this.clearProviderWaitTimer();
    for (const sub of this.subscriptions) {
      sub.unsubscribe();
    }
    this.subscriptions.length = 0;
  }

  public OnSignInClick(): void {
    this.activeLoadSeq++;
    this.detachGuestMedia();
    try {
      if (typeof window !== 'undefined') {
        window.sessionStorage?.removeItem(MAGIC_LINK_TOKEN_STORAGE_KEY);
      }
    } catch {
      // Ignore storage access errors in hardened browser contexts
    }
  }

  public Retry(): void {
    void this.LoadGuestShare();
  }

  public OnPluginLoaded(): void {
    this.cdr.markForCheck();
  }

  public async LoadGuestShare(): Promise<void> {
    const seq = ++this.activeLoadSeq;
    this.detachGuestMedia();
    this.clearProviderWaitTimer();
    this.IsLoading = true;
    this.ErrorTitle = '';
    this.ErrorMessage = '';
    this.ErrorCode = '';
    this.Payload = null;
    this.GuestArtifactVersion = null;
    this.PreVerifiedFrozenSnapshots = null;
    this.cdr.markForCheck();

    const mlError = (this.route.snapshot?.queryParamMap?.get('mlError') ?? '').trim();
    if (mlError) {
      this.applyError(mlError, undefined);
      return;
    }

    const provider = await this.waitForReadyGraphQLProvider(seq);
    if (seq !== this.activeLoadSeq) return;
    const result = await this.resolveGuestSnapshot(provider);
    if (seq !== this.activeLoadSeq) {
      return;
    }

    if (!result.Success || !result.Valid) {
      this.applyError(result.ErrorCode, result.ErrorMessage);
      return;
    }

    if (result.HasGuestMedia || result.MediaKind) {
      await this.loadGuestMedia(result, provider, seq);
      return;
    }

    const sanitizedConfig = SanitizeGuestConfigurationJson(result.Configuration);
    const sanitizedPayload: PublicArtifactGuestShareResult = {
      ...result,
      Configuration: sanitizedConfig,
      ReadOnly: true,
    };

    this.Payload = sanitizedPayload;
    this.PreVerifiedFrozenSnapshots = BuildPreVerifiedFrozenSnapshotsMap(sanitizedPayload.FrozenProvenance);
    this.GuestArtifactVersion = this.buildReadOnlyArtifactVersion(sanitizedPayload);
    this.IsLoading = false;
    this.cdr.markForCheck();
  }

  private async loadGuestMedia(result: PublicArtifactGuestShareResult, provider: GraphQLDataProvider | null, seq: number): Promise<void> {
    const kind = result.MediaKind;
    if (!provider || result.HasGuestMedia !== true || (kind !== 'Image' && kind !== 'Video' && kind !== 'Audio')) {
      this.applyError('ACCESS_DENIED', 'This shared media is unavailable.');
      return;
    }
    let grant: GuestMediaGrant | undefined;
    try {
      const response: { MintGuestMediaAccessToken?: GuestMediaGrant } | null = await provider.ExecuteGQL(MINT_GUEST_MEDIA_GQL, {});
      grant = response?.MintGuestMediaAccessToken;
    } catch {
      // The guest session may have ended between resolution and issuance. Never echo transport errors.
    }
    if (seq !== this.activeLoadSeq) return;
    const url = grant?.Success && grant.Url ? guestStreamUrl(grant.Url, provider.ConfigData?.MJAPIURL) : null;
    if (!url || (grant?.MimeType && !grant.MimeType.startsWith(kind.toLowerCase() + '/')) ||
        (grant?.MimeType && result.MimeType && grant.MimeType !== result.MimeType)) {
      await this.describeMediaFailure(seq, provider);
      return;
    }
    // The guest header needs no content, configuration, file details or issuer metadata.
    this.Payload = {
      Success: true, Valid: true, ShareMode: 'Frozen', ReadOnly: true, HasGuestMedia: true, MediaKind: kind,
      ArtifactTypeName: kind, Title: result.Title, ArtifactName: result.ArtifactName, ExpiresAt: result.ExpiresAt,
      Label: result.Label, VersionNumber: result.VersionNumber,
    };
    this.GuestMedia = { Kind: kind, Url: url };
    this.IsLoading = false;
    this.cdr.markForCheck();
  }

  /** Native media errors hide the HTTP status. Verify the invite once without issuing another grant. */
  public async OnMediaError(media: GuestMediaSource): Promise<void> {
    if (this.GuestMedia !== media) return;
    const seq = ++this.activeLoadSeq;
    this.detachGuestMedia();
    this.Payload = null;
    this.IsLoading = true;
    this.cdr.markForCheck();
    await this.describeMediaFailure(seq, this.getReadyGraphQLProvider());
  }

  private async describeMediaFailure(seq: number, provider: GraphQLDataProvider | null): Promise<void> {
    const result = await this.resolveGuestSnapshot(provider);
    if (seq !== this.activeLoadSeq) return;
    if (!result.Success || !result.Valid) {
      this.applyError(result.ErrorCode, result.ErrorMessage);
    } else {
      this.applyError('MEDIA_UNAVAILABLE', 'The shared media could not be loaded. Retry to request a new playback link.');
    }
  }

  private detachGuestMedia(): void {
    this.GuestMedia = null;
    const player = this.guestPlayer?.nativeElement;
    if (!player) return;
    player.removeAttribute('src');
    if (player instanceof HTMLMediaElement) {
      player.pause();
      player.load();
    }
  }

  private applyError(errorCode: string | null | undefined, rawMessage: string | null | undefined): void {
    const described = DescribeGuestShareError(errorCode, rawMessage);
    this.ErrorCode = errorCode ?? 'INTERNAL_ERROR';
    this.ErrorTitle = described.title;
    this.ErrorMessage = described.message;
    this.ErrorIcon = described.icon;
    this.IsLoading = false;
    this.cdr.markForCheck();
  }

  private clearProviderWaitTimer(): void {
    if (this.providerWaitTimer) {
      clearInterval(this.providerWaitTimer);
      this.providerWaitTimer = null;
    }
  }

  private getReadyGraphQLProvider(): GraphQLDataProvider | null {
    // Explicit [Provider] input (primarily in unit tests) bypasses singleton ConfigData readiness check
    if (this.Provider) {
      return this.Provider instanceof GraphQLDataProvider && typeof this.Provider.ExecuteGQL === 'function' ? this.Provider : null;
    }
    const singleton = GraphQLDataProvider.Instance ?? null;
    if (
      singleton instanceof GraphQLDataProvider &&
      typeof singleton.ExecuteGQL === 'function' &&
      Boolean(singleton.ConfigData?.URL?.trim()) &&
      Boolean(singleton.ConfigData?.Token?.trim())
    ) {
      return singleton;
    }
    return null;
  }

  private waitForReadyGraphQLProvider(seq: number): Promise<GraphQLDataProvider | null> {
    const immediate = this.getReadyGraphQLProvider();
    if (immediate) {
      return Promise.resolve(immediate);
    }

    // If an explicit non-GraphQL provider was injected, fail fast rather than polling the singleton
    if (this.Provider) {
      return Promise.resolve(null);
    }

    const startedAt = Date.now();
    this.clearProviderWaitTimer();

    return new Promise<GraphQLDataProvider | null>((resolve) => {
      this.providerWaitTimer = setInterval(() => {
        if (seq !== this.activeLoadSeq) {
          this.clearProviderWaitTimer();
          resolve(null);
          return;
        }
        const ready = this.getReadyGraphQLProvider();
        if (ready) {
          this.clearProviderWaitTimer();
          resolve(ready);
          return;
        }
        if (Date.now() - startedAt >= PROVIDER_WAIT_TIMEOUT_MS) {
          this.clearProviderWaitTimer();
          resolve(null);
        }
      }, PROVIDER_WAIT_INTERVAL_MS);
    });
  }

  private async resolveGuestSnapshot(provider: GraphQLDataProvider | null): Promise<PublicArtifactGuestShareResult> {
    if (!provider || typeof provider.ExecuteGQL !== 'function') {
      const singleton = GraphQLDataProvider.Instance ?? null;
      const missingSessionToken =
        singleton instanceof GraphQLDataProvider &&
        Boolean(singleton.ConfigData?.URL?.trim()) &&
        !singleton.ConfigData?.Token?.trim();
      return {
        Success: false,
        Valid: false,
        ErrorCode: missingSessionToken ? 'ACCESS_DENIED' : 'INTERNAL_ERROR',
        ErrorMessage: missingSessionToken
          ? 'A valid Magic Link guest session is required to view this artifact.'
          : 'Unable to reach the GraphQL provider for guest snapshot verification.',
        ShareMode: 'Frozen',
        ReadOnly: true,
      };
    }

    try {
      const data = await provider.ExecuteGQL(RESOLVE_GUEST_ARTIFACT_SNAPSHOT_GQL, {});
      const resolved = (data as ResolveGuestArtifactSnapshotResponse | null | undefined)?.ResolveGuestArtifactSnapshot;
      if (!resolved) {
        return {
          Success: false,
          Valid: false,
          ErrorCode: 'ACCESS_DENIED',
          ErrorMessage: 'A valid Magic Link guest session is required to view this artifact.',
          ShareMode: 'Frozen',
          ReadOnly: true,
        };
      }
      return {
        ...resolved,
        ReadOnly: true,
        ShareMode: resolved.ShareMode || 'Frozen',
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const linkError = /\brevoked\b/i.test(msg) ? 'REVOKED' : /\bexpired\b/i.test(msg) ? 'EXPIRED' : null;
      if (linkError) return { Success: false, Valid: false, ErrorCode: linkError, ShareMode: 'Frozen', ReadOnly: true };
      const isAuthErr = /unauth|401|token/i.test(msg);
      return {
        Success: false,
        Valid: false,
        ErrorCode: isAuthErr ? 'ACCESS_DENIED' : 'INTERNAL_ERROR',
        ErrorMessage: isAuthErr
          ? 'Your Magic Link guest session is missing or expired. Please reopen the original share link.'
          : 'Unable to reach the guest share verification service.',
        ShareMode: 'Frozen',
        ReadOnly: true,
      };
    }
  }

  private buildReadOnlyArtifactVersion(payload: PublicArtifactGuestShareResult): MJArtifactVersionEntity {
    // Use Object.create so standalone /guest/artifact loads cleanly with minimal session scope.
    const entity = Object.create(MJArtifactVersionEntity.prototype) as MJArtifactVersionEntity;
    const versionNumber = payload.VersionNumber ?? 1;
    const displayName = payload.Title ?? payload.ArtifactName ?? 'Shared Artifact';
    const content = payload.Content ?? '';
    const configuration = payload.Configuration ?? '';

    Object.defineProperties(entity, {
      ID: { value: payload.VersionID ?? 'guest-snapshot-version', configurable: true, enumerable: true },
      ArtifactID: { value: '', configurable: true, enumerable: true },
      VersionNumber: { value: versionNumber, configurable: true, enumerable: true },
      ContentMode: { value: 'Text', configurable: true, enumerable: true },
      Content: { value: content, configurable: true, enumerable: true },
      Configuration: { value: configuration, configurable: true, enumerable: true },
      Name: { value: displayName, configurable: true, enumerable: true },
      Artifact: { value: payload.ArtifactName ?? displayName, configurable: true, enumerable: true },
      Comments: { value: payload.Label ?? '', configurable: true, enumerable: true },
    });

    return entity;
  }
}
