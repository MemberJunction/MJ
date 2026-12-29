import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  DoCheck,
  EventEmitter,
  Input,
  OnDestroy,
  OnInit,
  Output,
  ViewChild,
  afterEveryRender,
  inject,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { IMetadataProvider, Metadata, ProviderBase } from '@memberjunction/core';
import { MJMediaPlayerComponent } from '../media-player/media-player.component';
import { ParseWebVttToCues } from '../media-player/cue-utils';
import { ParseWaveformPeaksJson } from '../media-player/waveform-utils';
import { MediaCueEvent, MediaTrack, MediaTranscriptCue } from '../media-player.types';
import { CreateMediaAccessTokenResult, MintMediaAccessUrl } from './media-access';

interface CachedTrackEntry {
  url: string;
  mimeType: string | null;
  peaks: number[] | null;
  expiresAtMs: number | null;
}

interface CachedAuxUrlEntry {
  url: string;
  expiresAtMs: number | null;
}

/**
 * `mj-storage-media-player` — an MJStorage-bound wrapper around {@link MJMediaPlayerComponent}.
 *
 * Resolves one or more MJ Storage file IDs into playable {@link MediaTrack}s by minting a
 * short-lived authenticated streaming URL per file via the `CreateMediaAccessToken` GraphQL
 * mutation, and handing those URLs to the generic player.
 *
 * Security & lifecycle invariants:
 * - Uses `@Input()` setter properties exclusively (no `ngOnChanges`, per Angular conventions, L1).
 * - All URL caches (primary media tracks, poster, captions) are scoped to `(Provider, CurrentUser)`
 *   captured BEFORE async calls and re-checked BEFORE caching or applying results, preventing
 *   cross-principal/cross-provider leaks even when `provider.CurrentUser` changes mid-flight (H5, H6).
 * - Caption and poster updates/recoveries refresh in-place without clearing `ResolvedTracks`,
 *   setting `IsLoading = true`, or interrupting active video playback (H6, M9).
 */
@Component({
  selector: 'mj-storage-media-player',
  standalone: true,
  imports: [CommonModule, MJMediaPlayerComponent],
  templateUrl: './storage-media-player.component.html',
  styleUrls: ['./storage-media-player.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MJStorageMediaPlayerComponent implements OnInit, DoCheck, OnDestroy {
  private cdr = inject(ChangeDetectorRef);

  private static readonly URL_EXPIRY_MARGIN_MS = 60_000; // re-mint signed URLs 60s before token expiry
  private static readonly MAX_LOAD_RECOVERY_RETRIES = 1; // bounded single re-mint retry on expired signed URL load error
  private static nextProviderScopeId = 1;
  private static readonly providerScopeIds = new WeakMap<object, number>();
  private static readonly providerUserObservers = new WeakMap<object, Set<() => void>>();

  /**
   * Non-invasively observes direct in-place `provider.CurrentUser = ...` assignments on writable
   * provider objects (e.g. test/custom providers) without mutating prototype-backed or frozen
   * providers (which notify via {@link ProviderBase.OnCurrentUserChanged}). Ensures clean
   * `OnPush` views immediately strip the previous user's media URL on principal switch (R12-H5).
   */
  private static observeProviderCurrentUser(
    provider: IMetadataProvider | null | undefined,
    onChange: () => void,
  ): () => void {
    if (!provider || typeof provider !== 'object') {
      return () => {};
    }
    let listeners = MJStorageMediaPlayerComponent.providerUserObservers.get(provider);
    if (!listeners) {
      const ownDesc = Object.getOwnPropertyDescriptor(provider, 'CurrentUser');
      const hasProtoAccessor =
        !ownDesc && 'CurrentUser' in provider && Object.getPrototypeOf(provider) !== Object.prototype;
      const canWrap =
        (ownDesc ? ownDesc.configurable !== false : !hasProtoAccessor && Object.isExtensible(provider));
      if (!canWrap) {
        return () => {};
      }
      listeners = new Set<() => void>();
      MJStorageMediaPlayerComponent.providerUserObservers.set(provider, listeners);
      const notify = (): void => {
        for (const cb of Array.from(listeners!)) {
          cb();
        }
      };
      if (ownDesc && (ownDesc.get || ownDesc.set)) {
        const origGet = ownDesc.get;
        const origSet = ownDesc.set;
        Object.defineProperty(provider, 'CurrentUser', {
          configurable: true,
          enumerable: ownDesc.enumerable ?? true,
          get() {
            return origGet ? origGet.call(this) : undefined;
          },
          set(val: unknown) {
            if (origSet) {
              origSet.call(this, val);
            }
            notify();
          },
        });
      } else {
        let currentVal: unknown = ownDesc ? ownDesc.value : undefined;
        Object.defineProperty(provider, 'CurrentUser', {
          configurable: true,
          enumerable: ownDesc ? (ownDesc.enumerable ?? true) : true,
          get() {
            return currentVal;
          },
          set(val: unknown) {
            const changed = currentVal !== val;
            currentVal = val;
            if (changed) {
              notify();
            }
          },
        });
      }
    }
    listeners.add(onChange);
    return () => {
      listeners?.delete(onChange);
    };
  }

  // ---------------------------------------------------------------------------
  // Inputs — provider & file resolution (setter-based per Angular CLAUDE.md)
  // ---------------------------------------------------------------------------

  @Input()
  set Provider(value: IMetadataProvider | null) {
    if (value !== this._provider) {
      this._provider = value;
      this.rebindProviderObserver();
      this._mediaErrorRetryCount = 0;
      this._captionsErrorRetryCount = 0;
      this._resumeAtMs = null;
      this._resolvedTracks = [];
      this._resolvedTracksScope = null;
      this._activeResolveScope = null;
      this._lastAttemptedResolveScope = null;
      this._resolveToken++;
      this._posterResolveToken++;
      this._captionsResolveToken++;
      this._accessError = null;
      this._isLoading = false;
      if (this._initialized) {
        this.scheduleCoalescedResolve('full');
      }
    }
  }
  get Provider(): IMetadataProvider | null {
    return this._provider;
  }
  private _provider: IMetadataProvider | null = null;

  public get ProviderToUse(): IMetadataProvider {
    return this._provider ?? Metadata.Provider;
  }

  /** Convenience single-file id. Combined with {@link FileIDs}; duplicates are de-duped. */
  @Input()
  set FileID(value: string | null) {
    if (value !== this._fileID) {
      this._fileID = value;
      this._mediaErrorRetryCount = 0;
      this._resumeAtMs = null;
      if (this._initialized) {
        this.scheduleCoalescedResolve('full');
      }
    }
  }
  get FileID(): string | null {
    return this._fileID;
  }
  private _fileID: string | null = null;

  /** Multi-track file ids (e.g. separate meeting streams). */
  @Input()
  set FileIDs(value: string[]) {
    const next = value ?? [];
    if (!this.sameIds(next, this._fileIDs)) {
      this._fileIDs = next;
      this._mediaErrorRetryCount = 0;
      this._resumeAtMs = null;
      if (this._initialized) {
        this.scheduleCoalescedResolve('full');
      }
    }
  }
  get FileIDs(): string[] {
    return this._fileIDs;
  }
  private _fileIDs: string[] = [];

  /** Optional poster image file id in MJ Storage, assigned to `PosterUrl` on the first video track. */
  @Input()
  set PosterFileID(value: string | null) {
    if (value !== this._posterFileID) {
      this._posterFileID = value;
      if (this._initialized) {
        this._pendingPosterRefresh = true;
        this.scheduleCoalescedResolve('aux');
      }
    }
  }
  get PosterFileID(): string | null {
    return this._posterFileID;
  }
  private _posterFileID: string | null = null;

  /** Optional WebVTT captions file id in MJ Storage, attached as `<track kind="captions">` on the first video track. */
  @Input()
  set CaptionsFileID(value: string | null) {
    if (value !== this._captionsFileID) {
      this._captionsFileID = value;
      this._captionsErrorRetryCount = 0;
      if (this._initialized) {
        const trimmed = value?.trim() ?? '';
        if (!trimmed || trimmed.toLowerCase().startsWith('inline:')) {
          // Clearing captions requires no network call; strip stale <track> synchronously so
          // the player never flashes obsolete captions between CD passes.
          this._captionsResolveToken++;
          this.clearResolvedCaptionsUrl();
          return;
        }
        this._pendingCaptionsRefresh = true;
        this.scheduleCoalescedResolve('aux');
      }
    }
  }
  get CaptionsFileID(): string | null {
    return this._captionsFileID;
  }
  private _captionsFileID: string | null = null;

  /** Optional BCP-47 language code for the WebVTT captions track (defaults to `'en'`). */
  @Input()
  set CaptionsLang(value: string | null) {
    if (value !== this._captionsLang) {
      this._captionsLang = value;
      this.syncResolvedCaptionsMetadata();
    }
  }
  get CaptionsLang(): string | null {
    return this._captionsLang;
  }
  private _captionsLang: string | null = null;

  /** Optional human-readable label for the WebVTT captions track (defaults to `'Captions'`). */
  @Input()
  set CaptionsLabel(value: string | null) {
    if (value !== this._captionsLabel) {
      this._captionsLabel = value;
      this.syncResolvedCaptionsMetadata();
    }
  }
  get CaptionsLabel(): string | null {
    return this._captionsLabel;
  }
  private _captionsLabel: string | null = null;

  /** Whether the `<track kind="captions">` carries the `default` attribute (defaults to `true`). */
  @Input()
  set CaptionsDefault(value: boolean) {
    const next = Boolean(value);
    if (next !== this._captionsDefault) {
      this._captionsDefault = next;
      this.syncResolvedCaptionsMetadata();
    }
  }
  get CaptionsDefault(): boolean {
    return this._captionsDefault;
  }
  private _captionsDefault = true;

  /** Optional precomputed normalized `[0..1]` waveform peaks passed directly by the host. */
  @Input()
  set Peaks(value: number[] | null) {
    if (value !== this._peaks) {
      this._peaks = value && value.length > 0 ? [...value] : null;
      this.applyExplicitPeaksToResolvedTracks();
    }
  }
  get Peaks(): number[] | null {
    return this._peaks;
  }
  private _peaks: number[] | null = null;

  /** Optional sidecar `peaks.json` file ID in MJ Storage for precomputed audio waveforms. */
  @Input()
  set PeaksFileID(value: string | null) {
    if (value !== this._peaksFileID) {
      this._peaksFileID = value;
      this._loadedSidecarPeaks = null;
      if (this._initialized && value && !value.trim().toLowerCase().startsWith('inline:')) {
        void this.loadSidecarPeaks();
      }
    }
  }
  get PeaksFileID(): string | null {
    return this._peaksFileID;
  }
  private _peaksFileID: string | null = null;

  /** When true and `CaptionsFileID` resolves without an explicit `Transcript`, parses WebVTT captions into clickable transcript cues. */
  @Input() LoadCaptionsAsTranscript = false;

  /** Transcript cues forwarded to the generic player. */
  @Input() Transcript: MediaTranscriptCue[] | null = null;

  // ---------------------------------------------------------------------------
  // Outputs — forwarded from inner MJMediaPlayerComponent
  // ---------------------------------------------------------------------------

  @Output() TimeUpdate = new EventEmitter<number>();
  @Output() DurationChange = new EventEmitter<number>();
  @Output() CueClicked = new EventEmitter<MediaCueEvent>();

  @ViewChild(MJMediaPlayerComponent) InnerPlayer?: MJMediaPlayerComponent;

  /** Imperatively seeks the underlying media player to `ms` milliseconds. */
  public SeekToMs(ms: number): void {
    this.InnerPlayer?.SeekToMs(ms);
  }

  // ---------------------------------------------------------------------------
  // Inputs — pass-through feature flags (forwarded to the generic player)
  // ---------------------------------------------------------------------------

  @Input() ShowTranscript = true;
  @Input() ShowTranscriptToggle = true;
  @Input() ShowSpeedControl = true;
  @Input() ShowSkipControls = true;
  @Input() ShowVolume = true;
  @Input() ShowWaveform = true;
  @Input() ShowFullscreen = true;
  @Input() SkipSeconds = 30;
  @Input() PlaybackRates: number[] = [0.5, 1, 1.25, 1.5, 2];
  @Input() Autoplay = false;
  @Input() StartAtMs: number | null = null;
  @Input() TranscriptPosition: 'side' | 'bottom' = 'bottom';

  // ---------------------------------------------------------------------------
  // State (all caches strictly scoped to Provider + CurrentUser identity)
  // ---------------------------------------------------------------------------

  private _initialized = false;
  private _isDestroyed = false;
  private _resolvedTracks: MediaTrack[] = [];
  private _resolvedTracksScope: string | null = null;
  private _activeResolveScope: string | null = null;
  private _lastAttemptedResolveScope: string | null = null;
  private _pendingResolveMode: 'none' | 'full' | 'aux' = 'none';
  private _pendingPosterRefresh = false;
  private _pendingCaptionsRefresh = false;
  private _coalescedResolveQueued = false;
  private _principalInvalidationQueued = false;
  private _trackCache = new Map<string, CachedTrackEntry>();
  private _posterCache = new Map<string, CachedAuxUrlEntry>();
  private _captionsCache = new Map<string, CachedAuxUrlEntry>();
  private _loadedSidecarPeaks: number[] | null = null;
  private _loadedCaptionsTranscript: MediaTranscriptCue[] | null = null;
  private _peaksResolveToken = 0;
  private _vttTranscriptToken = 0;
  private _resumeAtMs: number | null = null;
  private _mediaErrorRetryCount = 0;
  private _captionsErrorRetryCount = 0;
  private _isLoading = false;
  private _accessError: string | null = null;
  private _resolveToken = 0;
  private _posterResolveToken = 0;
  private _captionsResolveToken = 0;
  private _unsubscribeUserChange: (() => void) | null = null;
  private _unsubscribeProviderUser: (() => void) | null = null;

  constructor() {
    // R12-H5: Subscribe to explicit auth/user-change notifications AND Angular's post-render hook
    // so clean OnPush views (even inside clean OnPush parents) immediately strip the previous
    // principal's authenticated media URLs on ApplicationRef.tick() or user/tenant switch.
    afterEveryRender(() => {
      this.syncPrincipalScope(true);
    });
    this._unsubscribeUserChange = ProviderBase.OnCurrentUserChanged(() => {
      this.syncPrincipalScope(true);
    });
  }

  private rebindProviderObserver(): void {
    this._unsubscribeProviderUser?.();
    this._unsubscribeProviderUser = null;
    if (this._isDestroyed) {
      return;
    }
    this._unsubscribeProviderUser = MJStorageMediaPlayerComponent.observeProviderCurrentUser(
      this.ProviderToUse,
      () => this.syncPrincipalScope(true),
    );
  }

  get ResolvedTracks(): MediaTrack[] {
    if (
      this._resolvedTracks.length > 0 &&
      this._resolvedTracksScope !== null &&
      this._resolvedTracksScope !== this.getProviderScopeTag(this.ProviderToUse)
    ) {
      // Principal changed in-place without input changes: never expose previous principal's URLs
      // to the template, and schedule a clean re-resolution on the next microtask (R6-H3).
      if (!this._principalInvalidationQueued) {
        this._principalInvalidationQueued = true;
        const staleScope = this._resolvedTracksScope;
        queueMicrotask(() => {
          this._principalInvalidationQueued = false;
          this.ensureScopeMatchesOrReset(staleScope, true);
        });
      }
      return [];
    }
    return this._resolvedTracks;
  }
  get EffectiveStartAtMs(): number | null {
    return this._resumeAtMs ?? this.StartAtMs;
  }
  get EffectiveTranscript(): MediaTranscriptCue[] | null {
    if (this.Transcript && this.Transcript.length > 0) {
      return this.Transcript;
    }
    return this._loadedCaptionsTranscript;
  }
  get IsLoading(): boolean {
    return this._isLoading;
  }
  get AccessError(): string | null {
    return this._accessError;
  }
  get HasFileIds(): boolean {
    return this.collectFileIds().length > 0;
  }

  async ngOnInit(): Promise<void> {
    this._initialized = true;
    this.rebindProviderObserver();
    await this.resolveTracks();
  }

  /**
   * Coalesces synchronous `@Input()` mutations within the same change-detection pass (e.g.
   * `[FileID]` bound before `[Provider]`) so mints never dispatch through a stale provider (R9-M16).
   */
  private scheduleCoalescedResolve(mode: 'full' | 'aux'): void {
    if (!this._initialized || this._isDestroyed) {
      return;
    }
    if (mode === 'full') {
      this._pendingResolveMode = 'full';
    } else if (this._pendingResolveMode === 'none') {
      this._pendingResolveMode = 'aux';
    }
    if (this._coalescedResolveQueued) {
      return;
    }
    this._coalescedResolveQueued = true;
    queueMicrotask(() => {
      this._coalescedResolveQueued = false;
      const runMode = this._pendingResolveMode;
      const doPoster = this._pendingPosterRefresh;
      const doCaptions = this._pendingCaptionsRefresh;
      this._pendingResolveMode = 'none';
      this._pendingPosterRefresh = false;
      this._pendingCaptionsRefresh = false;
      if (this._isDestroyed || !this._initialized || runMode === 'none') {
        return;
      }
      if (runMode === 'full' || !this.hasResolvedTracksForCurrentScope()) {
        void this.resolveTracks();
        return;
      }
      if (doPoster) {
        void this.refreshPosterTrackOnly();
      }
      if (doCaptions) {
        void this.refreshCaptionsTrackOnly(false);
      }
    });
  }

  ngOnDestroy(): void {
    this._isDestroyed = true;
    this._unsubscribeUserChange?.();
    this._unsubscribeUserChange = null;
    this._unsubscribeProviderUser?.();
    this._unsubscribeProviderUser = null;
    this._resolveToken++;
    this._posterResolveToken++;
    this._captionsResolveToken++;
    this._peaksResolveToken++;
    this._vttTranscriptToken++;
    this._loadedSidecarPeaks = null;
    this._loadedCaptionsTranscript = null;
    this._activeResolveScope = null;
    this._pendingResolveMode = 'none';
  }

  /**
   * Detects in-place `Provider.CurrentUser` or `TenantContext` mutations on the same `Provider`
   * reference during change detection (which bypass `@Input()` setters) so stale signed URLs,
   * in-flight loads, or prior access denials are cleared and re-resolved for the active principal
   * (R6-H3, R7-M1, R9-M15, R12-H5).
   */
  ngDoCheck(): void {
    this.syncPrincipalScope(false);
  }

  private syncPrincipalScope(flushViewSynchronously: boolean): void {
    if (!this._initialized || this._isDestroyed) {
      return;
    }
    const currentScope = this.getProviderScopeTag(this.ProviderToUse);
    let invalidated = false;
    if (
      this._resolvedTracks.length > 0 &&
      this._resolvedTracksScope !== null &&
      this._resolvedTracksScope !== currentScope
    ) {
      this.ensureScopeMatchesOrReset(this._resolvedTracksScope, true);
      invalidated = true;
    } else if (
      this._isLoading &&
      this._activeResolveScope !== null &&
      this._activeResolveScope !== currentScope
    ) {
      // Also detect in-place principal changes during an in-flight initial resolution (R7-M1).
      this.ensureScopeMatchesOrReset(this._activeResolveScope, true);
      invalidated = true;
    } else if (
      this._resolvedTracks.length === 0 &&
      !this._isLoading &&
      this._lastAttemptedResolveScope !== null &&
      this._lastAttemptedResolveScope !== currentScope &&
      this.collectFileIds().length > 0
    ) {
      // Also recover from a settled access denial when the principal changes to an authorized user (R9-M15).
      this.ensureScopeMatchesOrReset(this._lastAttemptedResolveScope, true);
      invalidated = true;
    }
    if (invalidated && flushViewSynchronously && !this._isDestroyed) {
      this.cdr.detectChanges();
    }
  }

  // ---------------------------------------------------------------------------
  // Cache scoping (Provider + CurrentUser identity captured pre-await, H5/H6)
  // ---------------------------------------------------------------------------

  private getProviderScopeTag(provider: IMetadataProvider | null | undefined): string {
    if (!provider || typeof provider !== 'object') {
      return 'default';
    }
    let scopeId = MJStorageMediaPlayerComponent.providerScopeIds.get(provider);
    if (scopeId === undefined) {
      scopeId = MJStorageMediaPlayerComponent.nextProviderScopeId++;
      MJStorageMediaPlayerComponent.providerScopeIds.set(provider, scopeId);
    }
    const provUser =
      'CurrentUser' in provider &&
      provider.CurrentUser &&
      typeof provider.CurrentUser === 'object'
        ? (provider.CurrentUser as { ID?: unknown; TenantContext?: { TenantID?: unknown } | null })
        : null;
    const currentUser =
      typeof provUser?.ID === 'string' && provUser.ID.trim().length > 0
        ? provUser.ID.trim().toLowerCase()
        : 'anon';
    const tenantId =
      typeof provUser?.TenantContext?.TenantID === 'string' &&
      provUser.TenantContext.TenantID.trim().length > 0
        ? provUser.TenantContext.TenantID.trim().toLowerCase()
        : 'default-tenant';
    // R11-H10: Include TenantID so switching tenants on the same provider+user invalidates cached signed URLs.
    return `p${scopeId}:${currentUser}:${tenantId}`;
  }

  private cacheKeyForScope(scope: string, fileId: string): string {
    return `${scope}:${fileId.trim().toLowerCase()}`;
  }

  // ---------------------------------------------------------------------------
  // Error recovery & in-place poster/captions updates
  // ---------------------------------------------------------------------------

  /** Handles primary video/audio load errors by refreshing an expired signed URL once while preserving playback position (M7). */
  OnPlayerMediaError(currentPositionMs: number): void {
    // R11-M13 + R12-H5: Ignore stale media errors when no tracks are active for the current
    // principal/tenant scope (e.g. immediately after an in-place principal switch cleared tracks)
    // so prior resume position or retry consumption never leaks onto the next principal.
    if (
      this._resolvedTracks.length === 0 ||
      this._resolvedTracksScope === null ||
      !this.ensureScopeMatchesOrReset(this._resolvedTracksScope, true)
    ) {
      return;
    }
    if (this._mediaErrorRetryCount >= MJStorageMediaPlayerComponent.MAX_LOAD_RECOVERY_RETRIES) {
      return;
    }
    this._mediaErrorRetryCount++;
    if (Number.isFinite(currentPositionMs) && currentPositionMs > 0) {
      this._resumeAtMs = currentPositionMs;
    }
    const scope = this.getProviderScopeTag(this.ProviderToUse);
    for (const id of this.collectFileIds()) {
      this._trackCache.delete(this.cacheKeyForScope(scope, id));
    }
    void this.resolveTracks(true);
  }

  /**
   * Handles `<track kind="captions">` load errors by re-minting ONLY the captions URL once
   * independently, without resetting retry counters or interrupting video playback (H6).
   */
  OnPlayerCaptionsError(): void {
    if (
      this._resolvedTracks.length === 0 ||
      this._resolvedTracksScope === null ||
      !this.ensureScopeMatchesOrReset(this._resolvedTracksScope, true)
    ) {
      return;
    }
    if (
      !this._captionsFileID ||
      this._captionsErrorRetryCount >= MJStorageMediaPlayerComponent.MAX_LOAD_RECOVERY_RETRIES
    ) {
      return;
    }
    this._captionsErrorRetryCount++;
    void this.refreshCaptionsTrackOnly(true);
  }

  private ensureScopeMatchesOrReset(expectedScope: string, restartResolve: boolean): boolean {
    if (this._isDestroyed) {
      return false;
    }
    if (this.getProviderScopeTag(this.ProviderToUse) === expectedScope) {
      return true;
    }
    this._resolveToken++;
    this._posterResolveToken++;
    this._captionsResolveToken++;
    this._peaksResolveToken++;
    this._vttTranscriptToken++;
    this._loadedSidecarPeaks = null;
    this._loadedCaptionsTranscript = null;
    this._resolvedTracks = [];
    this._resolvedTracksScope = null;
    this._activeResolveScope = null;
    this._lastAttemptedResolveScope = null;
    this._accessError = null;
    this._isLoading = false;
    // R10-M18: Clear playback recovery state so the next principal never inherits prior resume position or exhausted retries.
    this._resumeAtMs = null;
    this._mediaErrorRetryCount = 0;
    this._captionsErrorRetryCount = 0;
    this.cdr.markForCheck();
    if (restartResolve && this._initialized && !this._isDestroyed && this.collectFileIds().length > 0) {
      // R10-M17: Coalesce scope restarts with simultaneous @Input() updates in the same CD turn.
      this.scheduleCoalescedResolve('full');
    }
    return false;
  }

  private hasResolvedTracksForCurrentScope(): boolean {
    if (this._resolvedTracks.length === 0) {
      return false;
    }
    if (this._resolvedTracksScope === null) {
      return false;
    }
    return this.ensureScopeMatchesOrReset(this._resolvedTracksScope, false);
  }

  private async refreshPosterTrackOnly(): Promise<void> {
    if (!this.hasResolvedTracksForCurrentScope()) {
      void this.resolveTracks();
      return;
    }
    const posterFileId = this._posterFileID;
    const provider = this.ProviderToUse;
    const scope = this.getProviderScopeTag(provider);
    const token = this._resolveToken;
    const posterToken = ++this._posterResolveToken;

    const idx = this._resolvedTracks.findIndex(t => t.Kind === 'video');
    if (idx < 0) {
      return;
    }

    if (!posterFileId || posterFileId.trim().toLowerCase().startsWith('inline:')) {
      const cleared: MediaTrack = { ...this._resolvedTracks[idx] };
      delete cleared.PosterUrl;
      this._resolvedTracks = [
        ...this._resolvedTracks.slice(0, idx),
        cleared,
        ...this._resolvedTracks.slice(idx + 1),
      ];
      this.cdr.markForCheck();
      return;
    }

    const key = this.cacheKeyForScope(scope, posterFileId);
    const cached = this._posterCache.get(key);
    let resolvedUrl: string | undefined;
    if (cached && !this.isExpired(cached.expiresAtMs)) {
      resolvedUrl = cached.url;
    } else {
      const result = await MintMediaAccessUrl(provider, posterFileId);
      if (
        token !== this._resolveToken ||
        posterToken !== this._posterResolveToken ||
        this._posterFileID !== posterFileId
      ) {
        return;
      }
      if (!this.ensureScopeMatchesOrReset(scope, true) || this._resolvedTracksScope !== scope) {
        return;
      }
      if (result && result.Success && result.Url) {
        const parsedExpiry = result.ExpiresAt ? Date.parse(result.ExpiresAt) : NaN;
        const expiresAtMs = Number.isFinite(parsedExpiry) ? parsedExpiry : null;
        this._posterCache.set(key, { url: result.Url, expiresAtMs });
        resolvedUrl = result.Url;
      } else {
        this._posterCache.delete(key);
      }
    }

    const curIdx = this._resolvedTracks.findIndex(t => t.Kind === 'video');
    if (curIdx < 0) return;
    const updated: MediaTrack = { ...this._resolvedTracks[curIdx] };
    if (resolvedUrl) {
      updated.PosterUrl = resolvedUrl;
    } else {
      delete updated.PosterUrl;
    }
    this._resolvedTracks = [
      ...this._resolvedTracks.slice(0, curIdx),
      updated,
      ...this._resolvedTracks.slice(curIdx + 1),
    ];
    this.cdr.markForCheck();
  }

  private async refreshCaptionsTrackOnly(forceRefresh: boolean): Promise<void> {
    if (!this.hasResolvedTracksForCurrentScope()) {
      void this.resolveTracks();
      return;
    }
    const captionsFileId = this._captionsFileID;
    const provider = this.ProviderToUse;
    const scope = this.getProviderScopeTag(provider);
    const token = this._resolveToken;
    const captionsToken = ++this._captionsResolveToken;

    const idx = this._resolvedTracks.findIndex(t => t.Kind === 'video');
    if (idx < 0) {
      return;
    }

    if (!captionsFileId || captionsFileId.trim().toLowerCase().startsWith('inline:')) {
      const cleared: MediaTrack = { ...this._resolvedTracks[idx] };
      delete cleared.CaptionsUrl;
      delete cleared.CaptionsLang;
      delete cleared.CaptionsLabel;
      delete cleared.CaptionsDefault;
      this._resolvedTracks = [
        ...this._resolvedTracks.slice(0, idx),
        cleared,
        ...this._resolvedTracks.slice(idx + 1),
      ];
      this.cdr.markForCheck();
      return;
    }

    const key = this.cacheKeyForScope(scope, captionsFileId);
    if (forceRefresh) {
      this._captionsCache.delete(key);
    }

    const cached = this._captionsCache.get(key);
    let resolvedUrl: string | undefined;
    if (cached && !this.isExpired(cached.expiresAtMs)) {
      resolvedUrl = cached.url;
    } else {
      const result = await MintMediaAccessUrl(provider, captionsFileId);
      if (
        token !== this._resolveToken ||
        captionsToken !== this._captionsResolveToken ||
        this._captionsFileID !== captionsFileId
      ) {
        return;
      }
      if (!this.ensureScopeMatchesOrReset(scope, true) || this._resolvedTracksScope !== scope) {
        return;
      }
      if (result && result.Success && result.Url) {
        const parsedExpiry = result.ExpiresAt ? Date.parse(result.ExpiresAt) : NaN;
        const expiresAtMs = Number.isFinite(parsedExpiry) ? parsedExpiry : null;
        this._captionsCache.set(key, { url: result.Url, expiresAtMs });
        resolvedUrl = result.Url;
      } else {
        this._captionsCache.delete(key);
      }
    }

    const curIdx = this._resolvedTracks.findIndex(t => t.Kind === 'video');
    if (curIdx < 0) return;
    const updated: MediaTrack = { ...this._resolvedTracks[curIdx] };
    if (resolvedUrl) {
      updated.CaptionsUrl = resolvedUrl;
      updated.CaptionsLang = this._captionsLang || 'en';
      updated.CaptionsLabel = this._captionsLabel || 'Captions';
      updated.CaptionsDefault = this._captionsDefault;
    } else {
      delete updated.CaptionsUrl;
      delete updated.CaptionsLang;
      delete updated.CaptionsLabel;
      delete updated.CaptionsDefault;
    }
    this._resolvedTracks = [
      ...this._resolvedTracks.slice(0, curIdx),
      updated,
      ...this._resolvedTracks.slice(curIdx + 1),
    ];
    this.cdr.markForCheck();
  }

  private clearResolvedCaptionsUrl(): void {
    const curIdx = this._resolvedTracks.findIndex(t => t.Kind === 'video');
    if (curIdx < 0 || !this._resolvedTracks[curIdx].CaptionsUrl) {
      return;
    }
    const updated: MediaTrack = { ...this._resolvedTracks[curIdx] };
    delete updated.CaptionsUrl;
    delete updated.CaptionsLang;
    delete updated.CaptionsLabel;
    delete updated.CaptionsDefault;
    this._resolvedTracks = [
      ...this._resolvedTracks.slice(0, curIdx),
      updated,
      ...this._resolvedTracks.slice(curIdx + 1),
    ];
    this.cdr.markForCheck();
  }

  /** Updates captions metadata on already-resolved tracks reactively without re-minting URLs or resetting playback (M9). */
  private syncResolvedCaptionsMetadata(): void {
    if (this._resolvedTracks.length === 0) {
      // If an initial resolution is in flight under an older principal, restart under the current principal (R6-H3).
      if (
        this._isLoading &&
        this._activeResolveScope &&
        this._activeResolveScope !== this.getProviderScopeTag(this.ProviderToUse)
      ) {
        this.ensureScopeMatchesOrReset(this._activeResolveScope, true);
      }
      return;
    }
    // If the principal changed since tracks were resolved, invalidate stale tracks and restart resolution (R5-H4).
    if (!this.ensureScopeMatchesOrReset(this._resolvedTracksScope ?? '', true)) {
      return;
    }
    const idx = this._resolvedTracks.findIndex(t => t.Kind === 'video');
    if (idx < 0 || !this._resolvedTracks[idx].CaptionsUrl) {
      return;
    }
    const updated: MediaTrack = {
      ...this._resolvedTracks[idx],
      CaptionsLang: this._captionsLang || 'en',
      CaptionsLabel: this._captionsLabel || 'Captions',
      CaptionsDefault: this._captionsDefault,
    };
    this._resolvedTracks = [
      ...this._resolvedTracks.slice(0, idx),
      updated,
      ...this._resolvedTracks.slice(idx + 1),
    ];
    this.cdr.markForCheck();
  }

  // ---------------------------------------------------------------------------
  // Resolution
  // ---------------------------------------------------------------------------

  /** Resolves all configured file ids into playable streaming tracks. Re-entrant-safe via a token + principal scope. */
  private async resolveTracks(forceTrackRefresh = false): Promise<void> {
    const ids = this.collectFileIds();
    const provider = this.ProviderToUse;
    const scope = this.getProviderScopeTag(provider);
    const token = ++this._resolveToken;
    this._posterResolveToken++;
    this._captionsResolveToken++;
    this._pendingResolveMode = 'none';
    this._pendingPosterRefresh = false;
    this._pendingCaptionsRefresh = false;

    // start fresh
    this._resolvedTracks = [];
    this._resolvedTracksScope = null;
    this._activeResolveScope = scope;
    this._lastAttemptedResolveScope = scope;
    this._principalInvalidationQueued = false;
    this._accessError = null;

    if (ids.length === 0) {
      this._activeResolveScope = null;
      this._isLoading = false;
      this.cdr.markForCheck();
      return;
    }

    this._isLoading = true;
    this.cdr.markForCheck();

    const tracks: MediaTrack[] = [];
    let firstError: string | null = null;

    const posterFileId = this._posterFileID;
    const posterKey = posterFileId ? this.cacheKeyForScope(scope, posterFileId) : null;
    const cachedPoster = posterKey ? this._posterCache.get(posterKey) : undefined;
    const needPoster = Boolean(
      posterFileId && (!cachedPoster || this.isExpired(cachedPoster.expiresAtMs)),
    );

    const captionsFileId = this._captionsFileID;
    const captionsKey = captionsFileId ? this.cacheKeyForScope(scope, captionsFileId) : null;
    const cachedCaptions = captionsKey ? this._captionsCache.get(captionsKey) : undefined;
    const needCaptions = Boolean(
      captionsFileId && (!cachedCaptions || this.isExpired(cachedCaptions.expiresAtMs)),
    );

    const [trackResults, posterResult, captionsResult] = await Promise.all([
      Promise.all(
        ids.map((id): Promise<CreateMediaAccessTokenResult | null> => {
          const trackKey = this.cacheKeyForScope(scope, id);
          const cached = !forceTrackRefresh ? this._trackCache.get(trackKey) : undefined;
          if (cached && !this.isExpired(cached.expiresAtMs)) {
            return Promise.resolve({
              Success: true,
              Url: cached.url,
              MimeType: cached.mimeType ?? undefined,
              Peaks: cached.peaks ?? undefined,
              ExpiresAt: cached.expiresAtMs != null ? new Date(cached.expiresAtMs).toISOString() : undefined,
              ErrorMessage: undefined,
            });
          }
          return MintMediaAccessUrl(provider, id);
        }),
      ),
      needPoster && posterFileId ? MintMediaAccessUrl(provider, posterFileId) : Promise.resolve(null),
      needCaptions && captionsFileId ? MintMediaAccessUrl(provider, captionsFileId) : Promise.resolve(null),
    ]);

    // Reject stale results if another resolution started, component was destroyed, OR Provider/CurrentUser
    // changed mid-flight — restarting resolution for the new principal when scope drifted (H5, H6, R8-M3).
    if (token !== this._resolveToken || this._isDestroyed) {
      return;
    }
    this._activeResolveScope = null;
    if (!this.ensureScopeMatchesOrReset(scope, true)) {
      return;
    }

    for (let i = 0; i < ids.length; i++) {
      const id = ids[i];
      const result = trackResults[i];
      if (result && result.Success && result.Url) {
        const parsedExpiry = result.ExpiresAt ? Date.parse(result.ExpiresAt) : NaN;
        const expiresAtMs = Number.isFinite(parsedExpiry) ? parsedExpiry : null;
        this._trackCache.set(this.cacheKeyForScope(scope, id), {
          url: result.Url,
          mimeType: result.MimeType ?? null,
          peaks: result.Peaks ?? null,
          expiresAtMs,
        });
        tracks.push(this.buildTrack(id, result.Url, result.MimeType ?? null, result.Peaks ?? null));
      } else if (!firstError) {
        firstError = result?.ErrorMessage || 'This recording is not available.';
      }
    }

    if (posterFileId && posterKey && needPoster) {
      if (posterResult && posterResult.Success && posterResult.Url) {
        const parsedExpiry = posterResult.ExpiresAt ? Date.parse(posterResult.ExpiresAt) : NaN;
        const expiresAtMs = Number.isFinite(parsedExpiry) ? parsedExpiry : null;
        this._posterCache.set(posterKey, { url: posterResult.Url, expiresAtMs });
      } else {
        this._posterCache.delete(posterKey);
      }
    }

    if (captionsFileId && captionsKey && needCaptions) {
      if (captionsResult && captionsResult.Success && captionsResult.Url) {
        const parsedExpiry = captionsResult.ExpiresAt ? Date.parse(captionsResult.ExpiresAt) : NaN;
        const expiresAtMs = Number.isFinite(parsedExpiry) ? parsedExpiry : null;
        this._captionsCache.set(captionsKey, { url: captionsResult.Url, expiresAtMs });
      } else {
        this._captionsCache.delete(captionsKey);
      }
    }

    const firstVideoTrack = tracks.find(t => t.Kind === 'video');
    const resolvedPoster = posterKey ? this._posterCache.get(posterKey) : undefined;
    if (posterFileId && this._posterFileID === posterFileId && firstVideoTrack && resolvedPoster) {
      firstVideoTrack.PosterUrl = resolvedPoster.url;
    }
    const resolvedCaptions = captionsKey ? this._captionsCache.get(captionsKey) : undefined;
    // R10-M16: Only attach captions if CaptionsFileID was not cleared/changed while resolution was in flight.
    if (captionsFileId && this._captionsFileID === captionsFileId && firstVideoTrack && resolvedCaptions) {
      firstVideoTrack.CaptionsUrl = resolvedCaptions.url;
      firstVideoTrack.CaptionsLang = this._captionsLang || 'en';
      firstVideoTrack.CaptionsLabel = this._captionsLabel || 'Captions';
      firstVideoTrack.CaptionsDefault = this._captionsDefault;
    }

    this._resolvedTracks = tracks;
    this._resolvedTracksScope = tracks.length > 0 ? scope : null;
    // Only surface the no-access state when NOTHING resolved.
    this._accessError = tracks.length === 0 ? firstError : null;
    this._isLoading = false;
    this.applyExplicitPeaksToResolvedTracks();
    if (this._peaksFileID && !this._peaks && tracks.some((t) => t.Kind === 'audio' && !t.Peaks)) {
      void this.loadSidecarPeaks();
    }
    if (
      this.LoadCaptionsAsTranscript &&
      (!this.Transcript || this.Transcript.length === 0) &&
      resolvedCaptions?.url
    ) {
      void this.loadCaptionsAsTranscript(resolvedCaptions.url, scope);
    }
    this.cdr.markForCheck();
  }

  private applyExplicitPeaksToResolvedTracks(): void {
    const peaks = this._peaks ?? this._loadedSidecarPeaks;
    if (!peaks || peaks.length === 0 || this._resolvedTracks.length === 0) {
      return;
    }
    const audioIdx = this._resolvedTracks.findIndex((t) => t.Kind === 'audio');
    if (audioIdx < 0) {
      return;
    }
    const current = this._resolvedTracks[audioIdx];
    const updated: MediaTrack = { ...current, Peaks: peaks };
    this._resolvedTracks = [
      ...this._resolvedTracks.slice(0, audioIdx),
      updated,
      ...this._resolvedTracks.slice(audioIdx + 1),
    ];
    this.cdr.markForCheck();
  }

  private async loadSidecarPeaks(): Promise<void> {
    const fileId = this._peaksFileID?.trim();
    if (!fileId || fileId.toLowerCase().startsWith('inline:')) {
      return;
    }
    const provider = this.ProviderToUse;
    const scope = this.getProviderScopeTag(provider);
    const token = ++this._peaksResolveToken;
    try {
      const minted = await MintMediaAccessUrl(provider, fileId);
      if (token !== this._peaksResolveToken || this._isDestroyed || this.getProviderScopeTag(this.ProviderToUse) !== scope) {
        return;
      }
      if (!minted?.Success || !minted.Url || typeof fetch !== 'function') {
        return;
      }
      const resp = await fetch(minted.Url);
      if (!resp.ok) {
        return;
      }
      const text = await resp.text();
      if (token !== this._peaksResolveToken || this._isDestroyed || this.getProviderScopeTag(this.ProviderToUse) !== scope) {
        return;
      }
      const parsed = ParseWaveformPeaksJson(text);
      if (parsed && parsed.length > 0) {
        this._loadedSidecarPeaks = parsed;
        this.applyExplicitPeaksToResolvedTracks();
      }
    } catch {
      // Non-fatal: player falls back to client-side decode or plain scrubber
    }
  }

  private async loadCaptionsAsTranscript(captionsUrl: string, expectedScope: string): Promise<void> {
    if (!captionsUrl || typeof fetch !== 'function') {
      return;
    }
    const token = ++this._vttTranscriptToken;
    try {
      const resp = await fetch(captionsUrl);
      if (!resp.ok) {
        return;
      }
      const vttText = await resp.text();
      if (
        token !== this._vttTranscriptToken ||
        this._isDestroyed ||
        this.getProviderScopeTag(this.ProviderToUse) !== expectedScope
      ) {
        return;
      }
      const cues = ParseWebVttToCues(vttText);
      if (cues.length > 0) {
        this._loadedCaptionsTranscript = cues;
        this.cdr.markForCheck();
      }
    } catch {
      // Non-fatal: captions track still renders natively
    }
  }

  private isExpired(expiresAtMs: number | null): boolean {
    if (expiresAtMs == null) {
      return false;
    }
    return Date.now() >= expiresAtMs - MJStorageMediaPlayerComponent.URL_EXPIRY_MARGIN_MS;
  }

  private buildTrack(fileId: string, url: string, mimeType: string | null, peaks: number[] | null): MediaTrack {
    const mime = mimeType || undefined;
    const track: MediaTrack = {
      Id: fileId,
      Kind: mime && mime.startsWith('video') ? 'video' : 'audio',
      Url: url,
      MimeType: mime,
    };
    if (peaks && peaks.length > 0) {
      track.Peaks = peaks;
    }
    return track;
  }

  /** Combines `FileID` and `FileIDs` into an ordered, de-duped list of non-empty ids. */
  private collectFileIds(): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    const add = (id: string | null | undefined) => {
      const trimmed = id?.trim();
      if (trimmed && !seen.has(trimmed)) {
        seen.add(trimmed);
        out.push(trimmed);
      }
    };
    add(this._fileID);
    for (const id of this._fileIDs) {
      add(id);
    }
    return out;
  }

  private sameIds(a: string[], b: string[]): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }
}
