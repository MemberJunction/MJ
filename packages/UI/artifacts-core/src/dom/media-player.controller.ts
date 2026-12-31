/**
 * Pure L1 Vanilla DOM controller for MemberJunction Media Player.
 *
 * Renders audio (with interactive waveform scrubber & precomputed or WebAudio-decoded peaks)
 * and single/multi-track video (with WebVTT captions, poster, loading/buffering indicators,
 * transport bar, speed menu, volume, fullscreen, keyboard shortcuts, and synced transcript).
 *
 * Strictly zero Angular, React, or MemberJunction runtime dependencies so
 * `@memberjunction/artifacts-react` (L1R/L2R) and `@memberjunction/ng-media-player` (L2A)
 * mount the exact same DOM implementation with zero duplicated markup or CSS.
 */

import {
  Clamp01,
  ClampTimeMs,
  ComputeScrubFraction,
  DEFAULT_PLAYBACK_RATES,
  DEFAULT_SKIP_SECONDS,
  DEFAULT_WAVEFORM_BARS,
  DownsamplePeaks,
  FindActiveCueIndex,
  FormatMediaStatusLabel,
  FormatTimeMs,
  NextPlaybackState,
  ResolveTranscriptToggleVisible,
  ResolveTranscriptVisible,
  SpeakerColor,
} from '../media/media-player-state.js';
import type {
  MediaCueEvent,
  MediaPlaybackState,
  MediaPlayerCancelableEvent,
  MediaPlayerSnapshot,
  MediaRateEvent,
  MediaSeekEvent,
  MediaStateEvent,
  MediaTrack,
  MediaTranscriptCue,
  TranscriptPosition,
} from '../media/media-player-types.js';
import { EnsureMediaPlayerStyles } from './media-player.styles.js';

const BUFFERING_DELAY_MS = 250; // Debounce brief seeks/stalls before showing the buffering overlay
const KEYBOARD_FINE_SCRUB_MS = 5_000; // Arrow key scrub step on the slider track (5 seconds)
const DEFAULT_AUDIO_ELEMENT_VOLUME = 1; // Full unmuted volume default (0..1 range)

/** Options accepted by {@link MJMediaPlayerController}. */
export interface MediaPlayerControllerOptions {
  Tracks: MediaTrack[];
  Transcript?: MediaTranscriptCue[] | null;
  Autoplay?: boolean;
  StartAtMs?: number | null;
  ShowTranscript?: boolean;
  ShowTranscriptToggle?: boolean;
  ShowSpeedControl?: boolean;
  ShowSkipControls?: boolean;
  ShowVolume?: boolean;
  ShowWaveform?: boolean;
  WaveformBarCount?: number;
  ShowFullscreen?: boolean;
  SkipSeconds?: number;
  PlaybackRates?: readonly number[];
  InitialRate?: number;
  InitialVolume?: number;
  TranscriptPosition?: TranscriptPosition;
  OnBeforePlay?: (event: MediaPlayerCancelableEvent) => void;
  OnAfterPlay?: () => void;
  OnBeforePause?: (event: MediaPlayerCancelableEvent) => void;
  OnAfterPause?: () => void;
  OnBeforeSeek?: (event: MediaSeekEvent) => void;
  OnAfterSeek?: (ms: number) => void;
  OnBeforeRateChange?: (event: MediaRateEvent) => void;
  OnAfterRateChange?: (rate: number) => void;
  OnCueActivated?: (event: MediaCueEvent) => void;
  OnCueClicked?: (event: MediaCueEvent) => void;
  OnTimeUpdate?: (ms: number) => void;
  OnDurationChange?: (ms: number) => void;
  OnEnded?: () => void;
  OnStateChanged?: (state: MediaPlaybackState) => void;
  OnTranscriptVisibilityChanged?: (visible: boolean) => void;
  /** Invoked on native media error with the current playback position in ms and optional MediaError code. */
  OnMediaError?: (positionMs: number, errorCode?: number) => void;
  OnCaptionsError?: () => void;
  OnSnapshotChanged?: (snapshot: MediaPlayerSnapshot) => void;
}

interface PrimaryMediaIdentity {
  Id: string;
  Kind: MediaTrack['Kind'];
  Url: string;
}

interface AudioContextConstructorLike {
  new (): AudioContext;
}

interface WindowWithWebkitAudio extends Window {
  AudioContext?: AudioContextConstructorLike;
  webkitAudioContext?: AudioContextConstructorLike;
}

function createEl<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const el = doc.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function createIcon(doc: Document, iconClass: string): HTMLElement {
  const i = doc.createElement('i');
  i.className = iconClass;
  i.setAttribute('aria-hidden', 'true');
  return i;
}

function resolvePrimaryIdentity(tracks: readonly MediaTrack[]): PrimaryMediaIdentity | null {
  if (tracks.length === 0) return null;
  const video = tracks.find((t) => t.Kind === 'video');
  const primary = video ?? tracks.find((t) => t.Kind === 'audio') ?? tracks[0];
  return primary ? { Id: primary.Id, Kind: primary.Kind, Url: primary.Url } : null;
}

function isSamePrimary(a: PrimaryMediaIdentity | null, b: PrimaryMediaIdentity | null): boolean {
  if (!a || !b) return a === b;
  return a.Id === b.Id && a.Kind === b.Kind && a.Url === b.Url;
}

/**
 * Pure L1 Vanilla DOM controller for MemberJunction Media Player.
 */
export class MJMediaPlayerController {
  private container: HTMLElement | null = null;
  private rootEl: HTMLDivElement | null = null;
  private primaryMediaEl: HTMLMediaElement | null = null;
  private mediaElements: HTMLMediaElement[] = [];
  private primaryIdentity: PrimaryMediaIdentity | null = null;

  private options: MediaPlayerControllerOptions;
  private currentTimeMs = 0;
  private durationMs = 0;
  private isPlaying = false;
  private playbackRate = 1;
  private volume = DEFAULT_AUDIO_ELEMENT_VOLUME;
  private muted = false;
  private activeCueIndex = -1;
  private isFullscreen = false;
  private isScrubbing = false;
  private hasError = false;
  private rateMenuOpen = false;
  private transcriptUserVisible = true;
  private mediaState: MediaPlaybackState = 'idle';
  private bufferingVisible = false;
  private bufferingTimer: ReturnType<typeof setTimeout> | null = null;
  private prefersReducedMotion = false;
  private destroyed = false;
  private suppressTimeUpdate = false;
  private readonly durationForced = new WeakSet<HTMLMediaElement>();

  private readonly peaksByTrackId = new Map<string, number[]>();
  private readonly waveformFailedTrackIds = new Set<string>();
  private readonly waveformPendingTrackIds = new Set<string>();
  private audioCtx: AudioContext | null = null;

  // Dynamic sub-elements updated in-place on timeupdate to avoid thrashing <video>/<audio> nodes
  private scrubSliderEl: HTMLElement | null = null;
  private scrubFillEl: HTMLElement | null = null;
  private scrubThumbEl: HTMLElement | null = null;
  private waveformSliderEl: HTMLElement | null = null;
  private waveformBars: HTMLElement[] = [];
  private waveformProgressEl: HTMLElement | null = null;
  private waveformFallbackSliderEl: HTMLElement | null = null;
  private waveformFallbackFillEl: HTMLElement | null = null;
  private timeDisplayEl: HTMLElement | null = null;
  private statusChipEl: HTMLElement | null = null;
  private playBtnEl: HTMLButtonElement | null = null;
  private busyOverlayEl: HTMLElement | null = null;
  private errorBannerEl: HTMLElement | null = null;
  private cueButtonEls: HTMLButtonElement[] = [];
  private rateMenuEl: HTMLElement | null = null;
  private rateToggleBtnEl: HTMLButtonElement | null = null;
  private volumeIconEl: HTMLElement | null = null;
  private volumeSliderEl: HTMLInputElement | null = null;
  private muteBtnEl: HTMLButtonElement | null = null;
  private transcriptToggleBtnEl: HTMLButtonElement | null = null;
  private fullscreenBtnEl: HTMLButtonElement | null = null;
  private transcriptPanelEl: HTMLElement | null = null;
  private stageEl: HTMLElement | null = null;

  private readonly onDocumentFullscreenChange = (): void => {
    const doc = this.container?.ownerDocument;
    this.isFullscreen = Boolean(doc && this.rootEl && doc.fullscreenElement === this.rootEl);
    this.syncControlChrome();
    this.emitSnapshot();
  };

  private readonly onDocumentClickOutside = (ev: MouseEvent): void => {
    if (!this.rateMenuOpen || !this.rootEl) return;
    const target = ev.target as Node | null;
    const rateWrap = this.rootEl.querySelector('.mj-media-rate');
    if (rateWrap && target && !rateWrap.contains(target)) {
      this.rateMenuOpen = false;
      this.renderRateMenu();
    }
  };

  constructor(options: MediaPlayerControllerOptions) {
    this.options = { ...options, Tracks: [...(options.Tracks ?? [])] };
    this.playbackRate = options.InitialRate ?? 1;
    this.volume = Clamp01(options.InitialVolume ?? DEFAULT_AUDIO_ELEMENT_VOLUME);
    this.prefersReducedMotion = this.detectReducedMotion();
  }

  /** Mounts the player into `container` and starts waveform extraction if applicable. */
  public Mount(container: HTMLElement): void {
    this.container = container;
    this.destroyed = false;
    EnsureMediaPlayerStyles(container.ownerDocument);
    container.ownerDocument.addEventListener('fullscreenchange', this.onDocumentFullscreenChange);
    container.ownerDocument.addEventListener('click', this.onDocumentClickOutside);
    this.rebuildDom(true);
    this.ensureWaveforms();
    this.emitSnapshot();
  }

  /** Updates configuration and reconciles the DOM while preserving active media playback when primary source is unchanged. */
  public Update(next: Partial<MediaPlayerControllerOptions>): void {
    const prevTracks = this.options.Tracks;
    const prevTranscript = this.options.Transcript;
    const prevPos = this.options.TranscriptPosition ?? 'bottom';
    const prevShowTranscript = this.options.ShowTranscript ?? true;
    const prevShowToggle = this.options.ShowTranscriptToggle ?? true;
    const prevShowWaveform = this.options.ShowWaveform ?? true;

    this.options = {
      ...this.options,
      ...next,
      Tracks: next.Tracks ? [...next.Tracks] : this.options.Tracks,
    };

    const nextPrimary = resolvePrimaryIdentity(this.options.Tracks);
    const samePrimary = isSamePrimary(this.primaryIdentity, nextPrimary);
    const tracksChanged =
      prevTracks.length !== this.options.Tracks.length ||
      prevTracks.some((t, idx) => {
        const other = this.options.Tracks[idx];
        return (
          !other ||
          t.Id !== other.Id ||
          t.Kind !== other.Kind ||
          t.Url !== other.Url ||
          t.PosterUrl !== other.PosterUrl ||
          t.CaptionsUrl !== other.CaptionsUrl ||
          t.CaptionsDefault !== other.CaptionsDefault ||
          t.CaptionsLang !== other.CaptionsLang ||
          t.CaptionsLabel !== other.CaptionsLabel ||
          t.Label !== other.Label ||
          t.Peaks !== other.Peaks
        );
      });

    if (!samePrimary) {
      this.resetPlaybackState();
      if (this.container) {
        this.rebuildDom(true);
      }
      this.ensureWaveforms();
      this.emitSnapshot();
      return;
    }

    if (tracksChanged && this.container) {
      this.reconcileTracksPreservingPrimary();
      this.ensureWaveforms();
    }

    const transcriptChanged = prevTranscript !== this.options.Transcript;
    const layoutChanged =
      prevPos !== (this.options.TranscriptPosition ?? 'bottom') ||
      prevShowTranscript !== (this.options.ShowTranscript ?? true) ||
      prevShowToggle !== (this.options.ShowTranscriptToggle ?? true) ||
      prevShowWaveform !== (this.options.ShowWaveform ?? true);

    if (transcriptChanged) {
      this.refreshActiveCue();
    }

    if ((transcriptChanged || layoutChanged) && this.container) {
      this.syncRootClasses();
      this.renderTranscriptPanel();
      this.syncControlChrome();
    }

    this.emitSnapshot();
  }

  /** Tears down DOM nodes, timers, listeners, and any AudioContext cleanly. */
  public Destroy(): void {
    this.destroyed = true;
    this.clearBufferingTimer();
    this.unloadMediaElements(this.resolveAllMediaElements());
    if (this.container) {
      this.container.ownerDocument.removeEventListener('fullscreenchange', this.onDocumentFullscreenChange);
      this.container.ownerDocument.removeEventListener('click', this.onDocumentClickOutside);
      this.container.innerHTML = '';
    }
    this.primaryMediaEl = null;
    this.mediaElements = [];
    this.scrubSliderEl = null;
    this.waveformSliderEl = null;
    this.waveformFallbackSliderEl = null;
    this.rootEl = null;
    this.container = null;
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => undefined);
      this.audioCtx = null;
    }
  }

  private unloadMediaElements(elements: HTMLMediaElement[]): void {
    for (const el of elements) {
      try {
        el.pause?.();
        el.querySelectorAll?.('track').forEach((t) => t.remove());
        el.removeAttribute?.('src');
        el.load?.();
      } catch {
        // Ignore teardown errors in synthetic/jsdom media elements
      }
    }
  }

  /** Returns an immutable snapshot of all player state. */
  public GetSnapshot(): MediaPlayerSnapshot {
    const hasTranscript = this.hasTranscript();
    const showTranscript = this.options.ShowTranscript ?? true;
    const showToggle = this.options.ShowTranscriptToggle ?? true;
    const waveformPeaks = this.getActiveWaveformPeaks();
    const showWaveformBars = Boolean((this.options.ShowWaveform ?? true) && waveformPeaks && waveformPeaks.length > 0);
    const scrubFraction = ComputeScrubFraction(this.currentTimeMs, this.durationMs);
    return {
      CurrentTimeMs: this.currentTimeMs,
      DurationMs: this.durationMs,
      IsPlaying: this.isPlaying,
      PlaybackRate: this.playbackRate,
      Volume: this.volume,
      Muted: this.muted,
      ActiveCueIndex: this.activeCueIndex,
      IsFullscreen: this.isFullscreen,
      HasError: this.hasError,
      MediaState: this.mediaState,
      ShowBusyIndicator: this.isBusyIndicatorVisible(),
      BusyLabel: this.mediaState === 'buffering' ? 'Buffering…' : 'Loading…',
      StatusLabel: FormatMediaStatusLabel(this.mediaState),
      TranscriptVisible: this.transcriptUserVisible,
      ShowTranscriptPanel: ResolveTranscriptVisible(hasTranscript, showTranscript, this.transcriptUserVisible),
      ShowTranscriptToggleButton: ResolveTranscriptToggleVisible(hasTranscript, showTranscript, showToggle),
      ScrubFraction: scrubFraction,
      ScrubPercent: scrubFraction * 100,
      WaveformPeaks: waveformPeaks,
      ShowWaveformBars: showWaveformBars,
    };
  }

  /** Returns the mounted root element, if mounted. */
  public GetRootElement(): HTMLDivElement | null {
    return this.rootEl;
  }

  /** Returns the primary `<audio>` or `<video>` element currently wired to transport controls. */
  public GetPrimaryMediaElement(): HTMLMediaElement | null {
    return this.primaryMediaEl;
  }

  /** Attaches a custom/mock media element (used by tests and thin wrappers). */
  public SetPrimaryMediaElement(el: HTMLMediaElement | null): void {
    this.primaryMediaEl = el;
  }

  /** Overrides duration/playing state when driving synthetic media elements in tests. */
  public SetSyntheticPlaybackState(patch: { DurationMs?: number; IsPlaying?: boolean; CurrentTimeMs?: number }): void {
    if (patch.DurationMs !== undefined) this.durationMs = patch.DurationMs;
    if (patch.IsPlaying !== undefined) this.isPlaying = patch.IsPlaying;
    if (patch.CurrentTimeMs !== undefined) {
      this.currentTimeMs = patch.CurrentTimeMs;
      this.refreshActiveCue();
    }
    this.syncProgressDom();
    this.syncControlChrome();
    this.emitSnapshot();
  }

  /** Starts playback unless canceled by `OnBeforePlay`. */
  public Play(): void {
    const targets = this.resolveAllMediaElements();
    if (targets.length === 0) return;
    const ev: MediaPlayerCancelableEvent = { Cancel: false };
    this.options.OnBeforePlay?.(ev);
    if (ev.Cancel) return;

    for (const el of targets) {
      if (el !== this.primaryMediaEl) {
        el.muted = true;
      }
      try {
        const res = el.play?.();
        if (res && typeof res.catch === 'function') {
          res.catch(() => {
            if (el === this.primaryMediaEl && !this.destroyed) {
              this.isPlaying = false;
              this.syncControlChrome();
              this.emitSnapshot();
            }
          });
        }
      } catch {
        if (el === this.primaryMediaEl) {
          this.isPlaying = false;
        }
      }
    }
    this.syncControlChrome();
    this.emitSnapshot();
  }

  /** Pauses playback unless canceled by `OnBeforePause`. */
  public Pause(): void {
    const targets = this.resolveAllMediaElements();
    if (targets.length === 0) return;
    const ev: MediaPlayerCancelableEvent = { Cancel: false };
    this.options.OnBeforePause?.(ev);
    if (ev.Cancel) return;

    for (const el of targets) {
      try {
        el.pause?.();
      } catch {
        // Ignore jsdom pause stubs
      }
    }
    this.syncControlChrome();
    this.emitSnapshot();
  }

  /** Toggles between play and pause. */
  public TogglePlay(): void {
    if (this.isPlaying) {
      this.Pause();
    } else {
      this.Play();
    }
  }

  /** Seeks to `targetMs` unless canceled by `OnBeforeSeek`. */
  public SeekToMs(targetMs: number): boolean {
    const clamped = ClampTimeMs(targetMs, this.durationMs);
    const ev: MediaSeekEvent = { Cancel: false, FromMs: this.currentTimeMs, ToMs: clamped };
    this.options.OnBeforeSeek?.(ev);
    if (ev.Cancel) return false;

    this.currentTimeMs = clamped;
    const seconds = clamped / 1000;
    for (const el of this.resolveAllMediaElements()) {
      try {
        el.currentTime = seconds;
      } catch {
        // Ignore unready media elements
      }
    }
    this.refreshActiveCue();
    this.syncProgressDom();
    this.options.OnAfterSeek?.(clamped);
    this.emitSnapshot();
    return true;
  }

  /** Seeks relative to the current playhead by `deltaSeconds`. */
  public SeekBySeconds(deltaSeconds: number): void {
    this.SeekToMs(this.currentTimeMs + deltaSeconds * 1000);
  }

  /**
   * Repositions the playhead to the transcript cue at `index`.
   * Preserves playing vs. paused state (does NOT start playing if currently paused).
   */
  public SeekToCue(index: number): void {
    const cues = this.options.Transcript;
    if (!cues || index < 0 || index >= cues.length) return;
    const cue = cues[index];
    const wasPlaying = this.isPlaying;
    const moved = this.SeekToMs(cue.StartMs);
    if (!moved) return;
    if (wasPlaying) {
      const el = this.primaryMediaEl;
      if (el) {
        try {
          const res = el.play?.();
          if (res && typeof res.catch === 'function') res.catch(() => undefined);
        } catch {
          // Ignore jsdom errors
        }
      }
    }
  }

  /** Sets playback speed multiplier unless canceled by `OnBeforeRateChange`. */
  public SetPlaybackRate(rate: number): void {
    const ev: MediaRateEvent = { Cancel: false, FromRate: this.playbackRate, ToRate: rate };
    this.options.OnBeforeRateChange?.(ev);
    if (ev.Cancel) return;

    this.playbackRate = rate;
    this.rateMenuOpen = false;
    for (const el of this.resolveAllMediaElements()) {
      el.playbackRate = rate;
    }
    this.renderRateMenu();
    this.syncControlChrome();
    this.options.OnAfterRateChange?.(rate);
    this.emitSnapshot();
  }

  /** Updates volume in `[0, 1]` and clears mute if volume > 0. */
  public SetVolume(volume: number): void {
    const clamped = Clamp01(volume);
    this.volume = clamped;
    this.muted = clamped === 0;
    for (const el of this.resolveAllMediaElements()) {
      const isPrimary = el === this.primaryMediaEl;
      el.volume = clamped;
      el.muted = isPrimary ? this.muted : true;
    }
    this.syncControlChrome();
    this.emitSnapshot();
  }

  /** Toggles muted state on the primary media element (secondary tracks stay muted). */
  public ToggleMute(): void {
    this.muted = !this.muted;
    for (const el of this.resolveAllMediaElements()) {
      const isPrimary = el === this.primaryMediaEl;
      el.muted = isPrimary ? this.muted : true;
    }
    this.syncControlChrome();
    this.emitSnapshot();
  }

  /** Toggles transcript visibility and notifies `OnTranscriptVisibilityChanged`. */
  public ToggleTranscript(): void {
    this.transcriptUserVisible = !this.transcriptUserVisible;
    this.syncRootClasses();
    this.renderTranscriptPanel();
    this.syncControlChrome();
    this.options.OnTranscriptVisibilityChanged?.(this.transcriptUserVisible);
    this.emitSnapshot();
  }

  /** Toggles fullscreen mode on the player root element. */
  public ToggleFullscreen(): void {
    const doc = this.container?.ownerDocument;
    if (!doc || !this.rootEl) return;
    if (doc.fullscreenElement === this.rootEl) {
      doc.exitFullscreen?.().catch(() => undefined);
    } else {
      this.rootEl.requestFullscreen?.().catch(() => undefined);
    }
  }

  /** Processes a `timeupdate` from a native or test media element. */
  public HandleMediaTimeUpdate(el: HTMLMediaElement): void {
    if (this.destroyed || this.isScrubbing || this.suppressTimeUpdate) return;
    if (this.primaryMediaEl && el !== this.primaryMediaEl) return;
    const ms = Number.isFinite(el.currentTime) ? Math.round(el.currentTime * 1000) : 0;
    this.currentTimeMs = ms;
    this.refreshActiveCue();
    this.syncProgressDom();
    this.options.OnTimeUpdate?.(ms);
    this.emitSnapshot();
  }

  private resolveAllMediaElements(): HTMLMediaElement[] {
    if (this.mediaElements.length > 0) {
      if (this.primaryMediaEl && !this.mediaElements.includes(this.primaryMediaEl)) {
        return [this.primaryMediaEl, ...this.mediaElements];
      }
      return this.mediaElements;
    }
    return this.primaryMediaEl ? [this.primaryMediaEl] : [];
  }

  private getVideoTracks(): MediaTrack[] {
    return this.options.Tracks.filter((t) => t.Kind === 'video');
  }

  private getAudioTracks(): MediaTrack[] {
    return this.options.Tracks.filter((t) => t.Kind === 'audio');
  }

  private isAudioOnly(): boolean {
    return this.getVideoTracks().length === 0 && this.getAudioTracks().length > 0;
  }

  private hasTranscript(): boolean {
    return Boolean(this.options.Transcript && this.options.Transcript.length > 0);
  }

  private isBusyIndicatorVisible(): boolean {
    return this.mediaState === 'loading' || (this.mediaState === 'buffering' && this.bufferingVisible);
  }

  private getActiveWaveformPeaks(): number[] | null {
    if (!this.isAudioOnly()) return null;
    const track = this.getAudioTracks()[0];
    if (!track) return null;
    if (track.Peaks && track.Peaks.length > 0) {
      return track.Peaks.map((v) => Clamp01(v));
    }
    return this.peaksByTrackId.get(track.Id) ?? null;
  }

  private rebuildDom(resetMedia: boolean): void {
    if (!this.container) return;
    const doc = this.container.ownerDocument;
    if (resetMedia) {
      this.unloadMediaElements(this.resolveAllMediaElements());
      this.primaryMediaEl = null;
      this.mediaElements = [];
    }
    this.scrubSliderEl = null;
    this.waveformSliderEl = null;
    this.waveformFallbackSliderEl = null;
    this.container.innerHTML = '';
    this.primaryIdentity = resolvePrimaryIdentity(this.options.Tracks);

    const root = createEl(doc, 'div', 'mj-media-player');
    root.tabIndex = 0;
    root.setAttribute('role', 'group');
    root.setAttribute('aria-label', 'Media player');
    root.setAttribute('data-testid', 'mj-media-player-root');
    root.addEventListener('keydown', (e) => this.handleRootKeyDown(e));
    this.rootEl = root;
    this.syncRootClasses();

    if (this.options.Tracks.length === 0) {
      const empty = createEl(doc, 'div', 'mj-media-empty');
      empty.setAttribute('role', 'status');
      empty.appendChild(createIcon(doc, 'fa-solid fa-circle-play mj-media-empty__icon'));
      empty.appendChild(createEl(doc, 'span', 'mj-media-empty__text', 'No media to play.'));
      root.appendChild(empty);
      this.container.appendChild(root);
      return;
    }

    const main = createEl(doc, 'div', 'mj-media-main');
    const stage = createEl(doc, 'div', 'mj-media-stage');
    this.stageEl = stage;
    this.renderStageContent(doc, stage);
    main.appendChild(stage);
    main.appendChild(this.buildTransportBar(doc));
    root.appendChild(main);

    const transcriptPanel = createEl(doc, 'div', 'mj-media-transcript');
    transcriptPanel.setAttribute('role', 'list');
    transcriptPanel.setAttribute('aria-label', 'Transcript');
    this.transcriptPanelEl = transcriptPanel;
    root.appendChild(transcriptPanel);

    this.container.appendChild(root);
    this.renderTranscriptPanel();
    this.syncProgressDom();
    this.syncControlChrome();
  }

  private renderStageContent(doc: Document, stage: HTMLElement): void {
    stage.innerHTML = '';
    this.mediaElements = [];
    this.waveformSliderEl = null;
    this.waveformBars = [];
    this.waveformProgressEl = null;
    this.waveformFallbackSliderEl = null;
    this.waveformFallbackFillEl = null;

    const errorEl = createEl(doc, 'div', 'mj-media-error');
    errorEl.setAttribute('role', 'alert');
    errorEl.style.display = this.hasError ? '' : 'none';
    errorEl.appendChild(createIcon(doc, 'fa-solid fa-triangle-exclamation'));
    errorEl.appendChild(createEl(doc, 'span', undefined, 'This media could not be played.'));
    this.errorBannerEl = errorEl;
    stage.appendChild(errorEl);

    const busyEl = createEl(
      doc,
      'div',
      this.prefersReducedMotion ? 'mj-media-busy mj-media-busy--static' : 'mj-media-busy',
    );
    busyEl.setAttribute('role', 'status');
    busyEl.setAttribute('aria-hidden', 'true');
    busyEl.style.display = this.isBusyIndicatorVisible() && !this.hasError ? '' : 'none';
    busyEl.appendChild(createEl(doc, 'span', 'mj-media-busy__spinner'));
    busyEl.appendChild(createEl(doc, 'span', 'mj-media-busy__label', 'Loading…'));
    this.busyOverlayEl = busyEl;
    stage.appendChild(busyEl);

    if (this.isAudioOnly()) {
      this.renderAudioStage(doc, stage);
    } else {
      this.renderVideoStage(doc, stage);
    }
  }

  private renderAudioStage(doc: Document, stage: HTMLElement): void {
    const primary = this.getAudioTracks()[0];
    if (!primary) return;
    const audio = doc.createElement('audio');
    audio.className = 'mj-media-audio';
    audio.src = primary.Url;
    audio.preload = 'metadata';
    this.wireMediaElementEvents(audio, true);
    this.primaryMediaEl = audio;
    this.mediaElements = [audio];
    this.initializeMediaElement(audio);
    stage.appendChild(audio);

    this.renderAudioWaveformInto(doc, stage);
  }

  private renderAudioWaveformInto(doc: Document, stage: HTMLElement): void {
    const existing = stage.querySelector('.mj-media-waveform, .mj-media-waveform-fallback, .mj-media-audio-art');
    if (existing) existing.remove();
    this.waveformBars = [];
    this.waveformProgressEl = null;
    this.waveformFallbackFillEl = null;

    const showWaveform = this.options.ShowWaveform ?? true;
    const peaks = this.getActiveWaveformPeaks();
    if (showWaveform && peaks && peaks.length > 0) {
      const wave = createEl(
        doc,
        'div',
        this.prefersReducedMotion ? 'mj-media-waveform mj-media-waveform--static' : 'mj-media-waveform',
      );
      wave.setAttribute('role', 'slider');
      wave.tabIndex = 0;
      wave.setAttribute('aria-label', 'Seek');
      wave.setAttribute('aria-valuemin', '0');
      wave.setAttribute('aria-valuemax', String(this.durationMs));
      wave.setAttribute('aria-valuenow', String(this.currentTimeMs));
      wave.setAttribute('data-testid', 'mj-media-waveform');
      this.wireScrubHandlers(wave);

      const bars: HTMLElement[] = [];
      for (const p of peaks) {
        const bar = createEl(doc, 'span', 'mj-media-waveform__bar');
        bar.style.height = `${2 + p * 98}%`;
        wave.appendChild(bar);
        bars.push(bar);
      }
      const progress = createEl(doc, 'div', 'mj-media-waveform__progress');
      wave.appendChild(progress);
      this.waveformSliderEl = wave;
      this.waveformBars = bars;
      this.waveformProgressEl = progress;
      stage.appendChild(wave);
    } else if (showWaveform) {
      const fb = createEl(doc, 'div', 'mj-media-waveform-fallback');
      fb.setAttribute('role', 'slider');
      fb.tabIndex = 0;
      fb.setAttribute('aria-label', 'Seek');
      this.wireScrubHandlers(fb);
      const rail = createEl(doc, 'div', 'mj-media-waveform-fallback__rail');
      const fill = createEl(doc, 'div', 'mj-media-waveform-fallback__fill');
      rail.appendChild(fill);
      fb.appendChild(rail);
      this.waveformFallbackSliderEl = fb;
      this.waveformFallbackFillEl = fill;
      stage.appendChild(fb);
    } else {
      const art = createEl(doc, 'div', 'mj-media-audio-art');
      art.setAttribute('aria-hidden', 'true');
      art.appendChild(createIcon(doc, 'fa-solid fa-music'));
      stage.appendChild(art);
    }
  }

  private renderVideoStage(doc: Document, stage: HTMLElement): void {
    const videos = this.getVideoTracks();
    const grid = createEl(
      doc,
      'div',
      videos.length > 1 ? 'mj-media-video-grid mj-media-video-grid--multi' : 'mj-media-video-grid',
    );
    videos.forEach((track, idx) => {
      const cell = this.buildVideoCell(doc, track, idx === 0);
      grid.appendChild(cell);
    });
    stage.appendChild(grid);
  }

  private buildVideoCell(doc: Document, track: MediaTrack, isPrimary: boolean): HTMLElement {
    const cell = createEl(doc, 'div', 'mj-media-video-cell');
    cell.setAttribute('data-track-id', track.Id);
    if (track.Label) {
      cell.appendChild(createEl(doc, 'span', 'mj-media-video-cell__label', track.Label));
    }
    const video = doc.createElement('video');
    video.className = 'mj-media-video';
    video.src = track.Url;
    video.preload = 'metadata';
    video.playsInline = true;
    if (track.PosterUrl) video.poster = track.PosterUrl;
    this.syncVideoCaptionsTrack(doc, video, track);
    this.wireMediaElementEvents(video, isPrimary);
    this.initializeMediaElement(video, isPrimary);
    if (isPrimary) {
      this.primaryMediaEl = video;
    }
    this.mediaElements.push(video);
    cell.appendChild(video);
    return cell;
  }

  private syncVideoCaptionsTrack(doc: Document, video: HTMLVideoElement, track: MediaTrack): void {
    const existingTrack = video.querySelector('track[kind="captions"]');
    if (!track.CaptionsUrl) {
      video.removeAttribute('crossorigin');
      existingTrack?.remove();
      return;
    }
    video.setAttribute('crossorigin', 'anonymous');
    const trackEl = (existingTrack as HTMLTrackElement | null) ?? doc.createElement('track');
    trackEl.kind = 'captions';
    trackEl.setAttribute('src', track.CaptionsUrl);
    trackEl.setAttribute('srclang', track.CaptionsLang || 'en');
    trackEl.setAttribute('label', track.CaptionsLabel || 'Captions');
    if (track.CaptionsDefault === false) {
      trackEl.removeAttribute('default');
    } else {
      trackEl.setAttribute('default', '');
    }
    if (!existingTrack) {
      trackEl.addEventListener('error', () => {
        this.options.OnCaptionsError?.();
      });
      video.appendChild(trackEl);
    }
    this.syncNativeCaptionsMode(video, track);
  }

  private syncNativeCaptionsMode(mediaEl: HTMLMediaElement | null, track?: MediaTrack): void {
    const el = mediaEl ?? this.primaryMediaEl;
    const videoTrack = track ?? this.getVideoTracks()[0];
    if (!el || !videoTrack || !el.textTracks || el.textTracks.length === 0) return;
    const desiredMode: TextTrackMode = videoTrack.CaptionsDefault !== false ? 'showing' : 'hidden';
    const textTrack = el.textTracks[0];
    if (textTrack && textTrack.mode !== desiredMode) {
      textTrack.mode = desiredMode;
    }
  }

  /**
   * Reconciles track updates (such as adding secondary video tracks or updating captions/peaks)
   * WITHOUT destroying or resetting the active primary `<video>` or `<audio>` element.
   */
  private reconcileTracksPreservingPrimary(): void {
    if (!this.stageEl) return;
    const doc = this.stageEl.ownerDocument;
    if (this.isAudioOnly()) {
      this.renderAudioWaveformInto(doc, this.stageEl);
      this.syncProgressDom();
      return;
    }
    const grid = this.stageEl.querySelector('.mj-media-video-grid');
    if (!grid) {
      this.renderStageContent(doc, this.stageEl);
      return;
    }
    const videos = this.getVideoTracks();
    grid.className =
      videos.length > 1 ? 'mj-media-video-grid mj-media-video-grid--multi' : 'mj-media-video-grid';

    const existingCells = new Map<string, HTMLElement>();
    grid.querySelectorAll<HTMLElement>('.mj-media-video-cell[data-track-id]').forEach((cell) => {
      const id = cell.getAttribute('data-track-id');
      if (id) existingCells.set(id, cell);
    });

    const nextIds = new Set(videos.map((t) => t.Id));
    for (const [id, cell] of existingCells) {
      if (!nextIds.has(id)) {
        const staleVideo = cell.querySelector('video');
        if (staleVideo) this.unloadMediaElements([staleVideo]);
        cell.remove();
      }
    }

    const updatedElements: HTMLMediaElement[] = [];
    videos.forEach((track, idx) => {
      const existing = existingCells.get(track.Id);
      if (existing) {
        const video = existing.querySelector('video');
        if (video) {
          if (track.PosterUrl) video.poster = track.PosterUrl;
          else video.removeAttribute('poster');
          this.syncVideoCaptionsTrack(doc, video, track);
          updatedElements.push(video);
          if (idx === 0) this.primaryMediaEl = video;
        }
        grid.appendChild(existing);
      } else {
        const cell = this.buildVideoCell(doc, track, idx === 0);
        grid.appendChild(cell);
        const video = cell.querySelector('video');
        if (video) updatedElements.push(video);
      }
    });
    this.mediaElements = updatedElements;
  }

  private buildTransportBar(doc: Document): HTMLElement {
    const transport = createEl(doc, 'div', 'mj-media-transport');

    const scrubber = createEl(doc, 'div', 'mj-media-scrubber');
    scrubber.setAttribute('role', 'slider');
    scrubber.tabIndex = 0;
    scrubber.setAttribute('aria-label', 'Seek');
    scrubber.setAttribute('data-testid', 'mj-media-scrubber');
    this.wireScrubHandlers(scrubber);
    const rail = createEl(doc, 'div', 'mj-media-scrubber__rail');
    const fill = createEl(doc, 'div', 'mj-media-scrubber__fill');
    const thumb = createEl(doc, 'div', 'mj-media-scrubber__thumb');
    rail.appendChild(fill);
    rail.appendChild(thumb);
    scrubber.appendChild(rail);
    this.scrubSliderEl = scrubber;
    this.scrubFillEl = fill;
    this.scrubThumbEl = thumb;
    transport.appendChild(scrubber);

    const controls = createEl(doc, 'div', 'mj-media-controls');
    controls.appendChild(this.buildLeftControls(doc));
    controls.appendChild(this.buildRightControls(doc));
    transport.appendChild(controls);
    return transport;
  }

  private buildLeftControls(doc: Document): HTMLElement {
    const left = createEl(doc, 'div', 'mj-media-controls__left');
    // Primary action button ALWAYS leftmost
    const playBtn = createEl(doc, 'button', 'mj-media-btn mj-media-btn--primary');
    playBtn.type = 'button';
    playBtn.setAttribute('data-testid', 'mj-media-play-btn');
    playBtn.addEventListener('click', () => this.TogglePlay());
    this.playBtnEl = playBtn;
    left.appendChild(playBtn);

    if (this.options.ShowSkipControls ?? true) {
      const skipSec = this.options.SkipSeconds ?? DEFAULT_SKIP_SECONDS;
      const backBtn = createEl(doc, 'button', 'mj-media-btn');
      backBtn.type = 'button';
      backBtn.setAttribute('aria-label', `Skip back ${skipSec} seconds`);
      backBtn.title = `Skip back ${skipSec}s`;
      backBtn.appendChild(createIcon(doc, 'fa-solid fa-rotate-left'));
      backBtn.appendChild(createEl(doc, 'span', undefined, `${skipSec}s`));
      backBtn.addEventListener('click', () => this.SeekBySeconds(-skipSec));
      left.appendChild(backBtn);

      const fwdBtn = createEl(doc, 'button', 'mj-media-btn');
      fwdBtn.type = 'button';
      fwdBtn.setAttribute('aria-label', `Skip forward ${skipSec} seconds`);
      fwdBtn.title = `Skip forward ${skipSec}s`;
      fwdBtn.appendChild(createIcon(doc, 'fa-solid fa-rotate-right'));
      fwdBtn.appendChild(createEl(doc, 'span', undefined, `${skipSec}s`));
      fwdBtn.addEventListener('click', () => this.SeekBySeconds(skipSec));
      left.appendChild(fwdBtn);
    }

    const timeEl = createEl(doc, 'span', 'mj-media-time', '0:00 / 0:00');
    timeEl.setAttribute('data-testid', 'mj-media-time');
    this.timeDisplayEl = timeEl;
    left.appendChild(timeEl);

    const statusEl = createEl(doc, 'span', 'mj-media-status');
    statusEl.setAttribute('role', 'status');
    statusEl.setAttribute('aria-live', 'polite');
    this.statusChipEl = statusEl;
    left.appendChild(statusEl);
    return left;
  }

  private buildRightControls(doc: Document): HTMLElement {
    const right = createEl(doc, 'div', 'mj-media-controls__right');

    if (this.options.ShowVolume ?? true) {
      const volWrap = createEl(doc, 'div', 'mj-media-volume');
      const muteBtn = createEl(doc, 'button', 'mj-media-btn');
      muteBtn.type = 'button';
      const volIcon = createIcon(doc, 'fa-solid fa-volume-high');
      muteBtn.appendChild(volIcon);
      muteBtn.addEventListener('click', () => this.ToggleMute());
      this.muteBtnEl = muteBtn;
      this.volumeIconEl = volIcon;

      const slider = doc.createElement('input');
      slider.type = 'range';
      slider.className = 'mj-media-volume__slider';
      slider.min = '0';
      slider.max = '1';
      slider.step = '0.05';
      slider.value = String(this.muted ? 0 : this.volume);
      slider.setAttribute('aria-label', 'Volume');
      slider.addEventListener('input', () => {
        this.SetVolume(parseFloat(slider.value));
      });
      this.volumeSliderEl = slider;

      volWrap.appendChild(muteBtn);
      volWrap.appendChild(slider);
      right.appendChild(volWrap);
    }

    if (this.options.ShowSpeedControl ?? true) {
      const rateWrap = createEl(doc, 'div', 'mj-media-rate');
      const toggle = createEl(doc, 'button', 'mj-media-btn mj-media-rate__toggle', `${this.playbackRate}×`);
      toggle.type = 'button';
      toggle.setAttribute('aria-haspopup', 'true');
      toggle.setAttribute('aria-label', 'Playback speed');
      toggle.addEventListener('click', () => {
        this.rateMenuOpen = !this.rateMenuOpen;
        this.renderRateMenu();
      });
      this.rateToggleBtnEl = toggle;
      rateWrap.appendChild(toggle);

      const menu = createEl(doc, 'ul', 'mj-media-rate__menu');
      menu.setAttribute('role', 'menu');
      menu.style.display = 'none';
      this.rateMenuEl = menu;
      rateWrap.appendChild(menu);
      right.appendChild(rateWrap);
    }

    const transcriptBtn = createEl(doc, 'button', 'mj-media-btn');
    transcriptBtn.type = 'button';
    transcriptBtn.setAttribute('data-testid', 'mj-media-transcript-toggle');
    transcriptBtn.appendChild(createIcon(doc, 'fa-solid fa-closed-captioning'));
    transcriptBtn.addEventListener('click', () => this.ToggleTranscript());
    this.transcriptToggleBtnEl = transcriptBtn;
    right.appendChild(transcriptBtn);

    if ((this.options.ShowFullscreen ?? true) && this.getVideoTracks().length > 0) {
      const fsBtn = createEl(doc, 'button', 'mj-media-btn');
      fsBtn.type = 'button';
      fsBtn.setAttribute('aria-label', 'Enter fullscreen');
      fsBtn.appendChild(createIcon(doc, 'fa-solid fa-expand'));
      fsBtn.addEventListener('click', () => this.ToggleFullscreen());
      this.fullscreenBtnEl = fsBtn;
      right.appendChild(fsBtn);
    }

    return right;
  }

  private renderRateMenu(): void {
    if (!this.rateMenuEl || !this.rateToggleBtnEl) return;
    this.rateToggleBtnEl.setAttribute('aria-expanded', String(this.rateMenuOpen));
    this.rateMenuEl.style.display = this.rateMenuOpen ? '' : 'none';
    if (!this.rateMenuOpen) return;

    const doc = this.rateMenuEl.ownerDocument;
    this.rateMenuEl.innerHTML = '';
    const rates = this.options.PlaybackRates ?? DEFAULT_PLAYBACK_RATES;
    for (const rate of rates) {
      const li = createEl(doc, 'li');
      li.setAttribute('role', 'none');
      const btn = createEl(
        doc,
        'button',
        rate === this.playbackRate ? 'mj-media-rate__item mj-media-rate__item--active' : 'mj-media-rate__item',
        `${rate}×`,
      );
      btn.type = 'button';
      btn.setAttribute('role', 'menuitemradio');
      btn.setAttribute('aria-checked', String(rate === this.playbackRate));
      btn.addEventListener('click', () => this.SetPlaybackRate(rate));
      li.appendChild(btn);
      this.rateMenuEl.appendChild(li);
    }
  }

  private renderTranscriptPanel(): void {
    if (!this.transcriptPanelEl) return;
    const show = ResolveTranscriptVisible(
      this.hasTranscript(),
      this.options.ShowTranscript ?? true,
      this.transcriptUserVisible,
    );
    this.transcriptPanelEl.style.display = show ? '' : 'none';
    this.cueButtonEls = [];
    if (!show || !this.options.Transcript) {
      this.transcriptPanelEl.innerHTML = '';
      return;
    }

    const doc = this.transcriptPanelEl.ownerDocument;
    this.transcriptPanelEl.innerHTML = '';
    this.options.Transcript.forEach((cue, idx) => {
      const btn = createEl(
        doc,
        'button',
        idx === this.activeCueIndex ? 'mj-media-cue mj-media-cue--active' : 'mj-media-cue',
      );
      btn.type = 'button';
      btn.setAttribute('role', 'listitem');
      btn.setAttribute('data-testid', `mj-media-cue-${cue.Id}`);
      if (idx === this.activeCueIndex) {
        btn.setAttribute('aria-current', 'true');
      }
      btn.appendChild(createEl(doc, 'span', 'mj-media-cue__time', FormatTimeMs(cue.StartMs)));
      const body = createEl(doc, 'span', 'mj-media-cue__body');
      if (cue.SpeakerLabel) {
        const spk = createEl(doc, 'span', 'mj-media-cue__speaker', cue.SpeakerLabel);
        spk.style.color = SpeakerColor(cue.SpeakerLabel);
        body.appendChild(spk);
      }
      body.appendChild(createEl(doc, 'span', 'mj-media-cue__text', cue.Text));
      btn.appendChild(body);
      btn.addEventListener('click', () => {
        this.options.OnCueClicked?.({ Index: idx, Cue: cue });
        this.SeekToCue(idx);
      });
      btn.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown' && idx + 1 < this.cueButtonEls.length) {
          e.preventDefault();
          this.cueButtonEls[idx + 1].focus();
        } else if (e.key === 'ArrowUp' && idx > 0) {
          e.preventDefault();
          this.cueButtonEls[idx - 1].focus();
        }
      });
      this.transcriptPanelEl!.appendChild(btn);
      this.cueButtonEls.push(btn);
    });
  }

  private wireMediaElementEvents(el: HTMLMediaElement, isPrimary: boolean): void {
    if (!isPrimary) return;
    const stateEvents: MediaStateEvent[] = [
      'loadstart',
      'loadedmetadata',
      'canplay',
      'canplaythrough',
      'waiting',
      'seeking',
      'seeked',
      'playing',
      'play',
      'pause',
      'ended',
      'stalled',
      'suspend',
      'emptied',
      'error',
    ];
    for (const evName of stateEvents) {
      el.addEventListener(evName, () => this.handleNativeMediaEvent(evName, el));
    }
    el.addEventListener('timeupdate', () => this.HandleMediaTimeUpdate(el));
    el.addEventListener('durationchange', () => this.syncDurationFromElement(el));
  }

  private handleNativeMediaEvent(event: MediaStateEvent, el: HTMLMediaElement): void {
    if (this.destroyed || (this.primaryMediaEl && el !== this.primaryMediaEl)) return;
    if (event === 'loadedmetadata') {
      this.hasError = false;
      this.syncNativeCaptionsMode(el);
      if (Number.isFinite(el.duration) && el.duration > 0) {
        this.syncDurationFromElement(el);
      } else {
        this.forceDurationResolution(el);
      }
      if (this.options.StartAtMs && this.options.StartAtMs > 0) {
        this.SeekToMs(this.options.StartAtMs);
      }
      if (this.options.Autoplay) {
        this.Play();
      }
    } else if (event === 'play') {
      this.isPlaying = true;
      this.options.OnAfterPlay?.();
    } else if (event === 'playing') {
      this.isPlaying = true;
    } else if (event === 'pause') {
      this.isPlaying = false;
      this.options.OnAfterPause?.();
    } else if (event === 'ended') {
      this.isPlaying = false;
      this.options.OnEnded?.();
    } else if (event === 'error') {
      const positionMs =
        Number.isFinite(el.currentTime) && el.currentTime > 0
          ? Math.round(el.currentTime * 1000)
          : this.currentTimeMs;
      this.hasError = true;
      this.isPlaying = false;
      this.options.OnMediaError?.(positionMs, el.error?.code ?? 0);
    }

    const next = NextPlaybackState(event, this.mediaState, {
      IsPlaying: this.isPlaying || (!el.paused && !el.ended),
      ReadyState: el.readyState ?? 0,
      Ended: Boolean(el.ended),
    });
    this.setMediaState(next);
    this.syncControlChrome();
    this.emitSnapshot();
  }

  private syncDurationFromElement(el: HTMLMediaElement): void {
    if (this.destroyed || (this.primaryMediaEl && el !== this.primaryMediaEl)) return;
    if (Number.isFinite(el.duration) && el.duration > 0) {
      this.durationMs = Math.round(el.duration * 1000);
      this.syncProgressDom();
      this.options.OnDurationChange?.(this.durationMs);
      this.emitSnapshot();
    }
  }

  /**
   * Forces a header-less media element (e.g. a MediaRecorder WebM reporting Infinity duration)
   * to resolve a finite duration by briefly seeking far past the end, then restoring position.
   */
  private forceDurationResolution(el: HTMLMediaElement): void {
    if (this.durationForced.has(el)) return;
    this.durationForced.add(el);
    const restoreSeconds = Number.isFinite(el.currentTime) ? el.currentTime : 0;
    this.suppressTimeUpdate = true;
    const onResolved = (): void => {
      if (!Number.isFinite(el.duration)) return;
      el.removeEventListener('durationchange', onResolved);
      this.suppressTimeUpdate = false;
      try {
        el.currentTime = restoreSeconds;
      } catch {
        // Best-effort restore
      }
    };
    el.addEventListener('durationchange', onResolved);
    try {
      el.currentTime = 1e101;
    } catch {
      el.removeEventListener('durationchange', onResolved);
      this.suppressTimeUpdate = false;
    }
  }

  private setMediaState(next: MediaPlaybackState): void {
    if (next === this.mediaState) return;
    this.mediaState = next;
    if (next === 'buffering') {
      this.clearBufferingTimer();
      this.bufferingTimer = setTimeout(() => {
        this.bufferingVisible = true;
        this.syncControlChrome();
      }, BUFFERING_DELAY_MS);
    } else {
      this.clearBufferingTimer();
      this.bufferingVisible = false;
    }
    this.options.OnStateChanged?.(next);
  }

  private clearBufferingTimer(): void {
    if (this.bufferingTimer !== null) {
      clearTimeout(this.bufferingTimer);
      this.bufferingTimer = null;
    }
  }

  private wireScrubHandlers(trackEl: HTMLElement): void {
    const scrubFromEvent = (ev: PointerEvent): void => {
      const rect = trackEl.getBoundingClientRect();
      if (rect.width <= 0 || this.durationMs <= 0) return;
      const frac = Clamp01((ev.clientX - rect.left) / rect.width);
      this.SeekToMs(Math.round(frac * this.durationMs));
    };

    trackEl.addEventListener('pointerdown', (ev) => {
      this.isScrubbing = true;
      trackEl.setPointerCapture?.(ev.pointerId);
      scrubFromEvent(ev);
    });
    trackEl.addEventListener('pointermove', (ev) => {
      if (!this.isScrubbing) return;
      scrubFromEvent(ev);
    });
    const endScrub = (): void => {
      this.isScrubbing = false;
    };
    trackEl.addEventListener('pointerup', endScrub);
    trackEl.addEventListener('pointercancel', endScrub);
    trackEl.addEventListener('keydown', (ev) => {
      if (ev.key === 'ArrowRight') {
        ev.preventDefault();
        this.SeekToMs(this.currentTimeMs + KEYBOARD_FINE_SCRUB_MS);
      } else if (ev.key === 'ArrowLeft') {
        ev.preventDefault();
        this.SeekToMs(this.currentTimeMs - KEYBOARD_FINE_SCRUB_MS);
      } else if (ev.key === 'Home') {
        ev.preventDefault();
        this.SeekToMs(0);
      } else if (ev.key === 'End' && this.durationMs > 0) {
        ev.preventDefault();
        this.SeekToMs(this.durationMs);
      }
    });
  }

  private handleRootKeyDown(ev: KeyboardEvent): void {
    if (ev.metaKey || ev.ctrlKey || ev.altKey) {
      return;
    }
    const target = ev.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.getAttribute('role') === 'slider')
    ) {
      return;
    }
    const keyLower = ev.key.toLowerCase();
    if (ev.key === ' ' || keyLower === 'k') {
      if (target?.tagName === 'BUTTON' && ev.key === ' ') return;
      ev.preventDefault();
      this.TogglePlay();
    } else if (ev.key === 'ArrowLeft') {
      ev.preventDefault();
      this.SeekBySeconds(-5);
    } else if (ev.key === 'ArrowRight') {
      ev.preventDefault();
      this.SeekBySeconds(5);
    } else if (keyLower === 'j') {
      ev.preventDefault();
      this.SeekBySeconds(-10);
    } else if (keyLower === 'l') {
      ev.preventDefault();
      this.SeekBySeconds(10);
    } else if (ev.key === 'ArrowUp') {
      ev.preventDefault();
      this.SetVolume(this.volume + 0.05);
    } else if (ev.key === 'ArrowDown') {
      ev.preventDefault();
      this.SetVolume(this.volume - 0.05);
    } else if (keyLower === 'm') {
      ev.preventDefault();
      this.ToggleMute();
    } else if (keyLower === 'c' && this.hasTranscript()) {
      ev.preventDefault();
      this.ToggleTranscript();
    } else if (keyLower === 'f' && (this.options.ShowFullscreen ?? true) && this.getVideoTracks().length > 0) {
      ev.preventDefault();
      this.ToggleFullscreen();
    }
  }

  private syncRootClasses(): void {
    if (!this.rootEl) return;
    const pos = this.options.TranscriptPosition ?? 'bottom';
    const showTranscript = ResolveTranscriptVisible(
      this.hasTranscript(),
      this.options.ShowTranscript ?? true,
      this.transcriptUserVisible,
    );
    this.rootEl.classList.toggle('mj-media-player--bottom-transcript', pos === 'bottom');
    this.rootEl.classList.toggle('mj-media-player--has-transcript', showTranscript);
    this.rootEl.classList.toggle('mj-media-player--audio', this.isAudioOnly());
    this.rootEl.classList.toggle('mj-media-player--video', this.getVideoTracks().length > 0);
  }

  private syncProgressDom(): void {
    const frac = ComputeScrubFraction(this.currentTimeMs, this.durationMs);
    const pct = `${frac * 100}%`;
    if (this.scrubFillEl) this.scrubFillEl.style.width = pct;
    if (this.scrubThumbEl) this.scrubThumbEl.style.left = pct;
    if (this.waveformProgressEl) this.waveformProgressEl.style.left = pct;
    if (this.waveformFallbackFillEl) this.waveformFallbackFillEl.style.width = pct;

    const count = this.waveformBars.length;
    for (let i = 0; i < count; i++) {
      this.waveformBars[i].classList.toggle('mj-media-waveform__bar--played', (i + 1) / count <= frac);
    }

    const ariaMax = String(Math.max(0, Math.round(this.durationMs)));
    const ariaNow = String(Math.max(0, Math.round(this.currentTimeMs)));
    const ariaText = `${FormatTimeMs(this.currentTimeMs)} of ${FormatTimeMs(this.durationMs)}`;
    const sliders = [this.scrubSliderEl, this.waveformSliderEl, this.waveformFallbackSliderEl];
    for (const slider of sliders) {
      if (!slider) continue;
      slider.setAttribute('aria-valuemin', '0');
      slider.setAttribute('aria-valuemax', ariaMax);
      slider.setAttribute('aria-valuenow', ariaNow);
      slider.setAttribute('aria-valuetext', ariaText);
    }

    if (this.timeDisplayEl) {
      this.timeDisplayEl.textContent = `${FormatTimeMs(this.currentTimeMs)} / ${FormatTimeMs(this.durationMs)}`;
    }
  }

  private syncControlChrome(): void {
    if (this.playBtnEl) {
      const doc = this.playBtnEl.ownerDocument;
      this.playBtnEl.innerHTML = '';
      this.playBtnEl.appendChild(createIcon(doc, this.isPlaying ? 'fa-solid fa-pause' : 'fa-solid fa-play'));
      this.playBtnEl.setAttribute('aria-label', this.isPlaying ? 'Pause' : 'Play');
      this.playBtnEl.title = this.isPlaying ? 'Pause' : 'Play';
    }
    if (this.errorBannerEl) {
      this.errorBannerEl.style.display = this.hasError ? '' : 'none';
    }
    if (this.busyOverlayEl) {
      const showBusy = this.isBusyIndicatorVisible() && !this.hasError;
      this.busyOverlayEl.style.display = showBusy ? '' : 'none';
      const lbl = this.busyOverlayEl.querySelector('.mj-media-busy__label');
      if (lbl) lbl.textContent = this.mediaState === 'buffering' ? 'Buffering…' : 'Loading…';
    }
    if (this.statusChipEl) {
      const label = FormatMediaStatusLabel(this.mediaState);
      this.statusChipEl.textContent = label;
      this.statusChipEl.classList.toggle(
        'mj-media-status--busy',
        this.mediaState === 'loading' || this.mediaState === 'buffering',
      );
    }
    if (this.rateToggleBtnEl) {
      this.rateToggleBtnEl.textContent = `${this.playbackRate}×`;
    }
    if (this.volumeIconEl && this.muteBtnEl) {
      const iconCls =
        this.muted || this.volume === 0
          ? 'fa-solid fa-volume-xmark'
          : this.volume <= 0.5
            ? 'fa-solid fa-volume-low'
            : 'fa-solid fa-volume-high';
      this.volumeIconEl.className = iconCls;
      this.muteBtnEl.setAttribute('aria-label', this.muted ? 'Unmute' : 'Mute');
    }
    if (this.volumeSliderEl) {
      this.volumeSliderEl.value = String(this.muted ? 0 : this.volume);
    }
    if (this.transcriptToggleBtnEl) {
      const showToggle = ResolveTranscriptToggleVisible(
        this.hasTranscript(),
        this.options.ShowTranscript ?? true,
        this.options.ShowTranscriptToggle ?? true,
      );
      this.transcriptToggleBtnEl.style.display = showToggle ? '' : 'none';
      this.transcriptToggleBtnEl.classList.toggle('mj-media-btn--active', this.transcriptUserVisible);
      this.transcriptToggleBtnEl.setAttribute('aria-pressed', String(this.transcriptUserVisible));
      this.transcriptToggleBtnEl.setAttribute(
        'aria-label',
        this.transcriptUserVisible ? 'Hide transcript' : 'Show transcript',
      );
    }
    if (this.fullscreenBtnEl) {
      const doc = this.fullscreenBtnEl.ownerDocument;
      this.fullscreenBtnEl.innerHTML = '';
      this.fullscreenBtnEl.appendChild(
        createIcon(doc, this.isFullscreen ? 'fa-solid fa-compress' : 'fa-solid fa-expand'),
      );
      this.fullscreenBtnEl.setAttribute('aria-label', this.isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen');
    }
  }

  private refreshActiveCue(): void {
    const cues = this.options.Transcript;
    const nextIdx = cues && cues.length > 0 ? FindActiveCueIndex(cues, this.currentTimeMs) : -1;
    if (nextIdx === this.activeCueIndex) return;
    this.activeCueIndex = nextIdx;
    this.cueButtonEls.forEach((btn, idx) => {
      const active = idx === nextIdx;
      btn.classList.toggle('mj-media-cue--active', active);
      if (active) {
        btn.setAttribute('aria-current', 'true');
        btn.scrollIntoView?.({ block: 'nearest' });
      } else {
        btn.removeAttribute('aria-current');
      }
    });
    if (nextIdx >= 0 && cues && cues[nextIdx]) {
      this.options.OnCueActivated?.({ Index: nextIdx, Cue: cues[nextIdx] });
    }
  }

  private initializeMediaElement(el: HTMLMediaElement, isPrimary = true): void {
    el.playbackRate = this.playbackRate;
    el.volume = this.volume;
    el.muted = isPrimary ? this.muted : true;
  }

  private resetPlaybackState(): void {
    this.clearBufferingTimer();
    this.currentTimeMs = 0;
    this.durationMs = 0;
    this.isPlaying = false;
    this.activeCueIndex = -1;
    this.hasError = false;
    this.mediaState = 'idle';
    this.bufferingVisible = false;
  }

  private ensureWaveforms(): void {
    if (!this.isAudioOnly() || !(this.options.ShowWaveform ?? true)) return;
    const track = this.getAudioTracks()[0];
    if (!track || (track.Peaks && track.Peaks.length > 0)) return;
    if (
      this.peaksByTrackId.has(track.Id) ||
      this.waveformFailedTrackIds.has(track.Id) ||
      this.waveformPendingTrackIds.has(track.Id)
    ) {
      return;
    }
    this.extractPeaks(track).catch(() => undefined);
  }

  private async extractPeaks(track: MediaTrack): Promise<void> {
    if (typeof fetch !== 'function') return;
    const ctx = this.resolveAudioContext();
    if (!ctx) return;

    this.waveformPendingTrackIds.add(track.Id);
    try {
      const response = await fetch(track.Url);
      if (!response.ok) {
        this.waveformFailedTrackIds.add(track.Id);
        return;
      }
      const buffer = await response.arrayBuffer();
      const decoded = await ctx.decodeAudioData(buffer);
      if (this.destroyed) return;
      const channelData = decoded.getChannelData(0);
      const bars = this.options.WaveformBarCount ?? DEFAULT_WAVEFORM_BARS;
      this.peaksByTrackId.set(track.Id, DownsamplePeaks(channelData, bars));
      if (this.stageEl && this.isAudioOnly()) {
        this.renderAudioWaveformInto(this.stageEl.ownerDocument, this.stageEl);
        this.syncProgressDom();
        this.emitSnapshot();
      }
    } catch {
      this.waveformFailedTrackIds.add(track.Id);
    } finally {
      this.waveformPendingTrackIds.delete(track.Id);
    }
  }

  private resolveAudioContext(): AudioContext | null {
    if (this.audioCtx) return this.audioCtx;
    if (typeof window === 'undefined') return null;
    const win = window as WindowWithWebkitAudio;
    const Ctor = win.AudioContext ?? win.webkitAudioContext;
    if (!Ctor) return null;
    try {
      this.audioCtx = new Ctor();
      return this.audioCtx;
    } catch {
      return null;
    }
  }

  private detectReducedMotion(): boolean {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  private emitSnapshot(): void {
    this.options.OnSnapshotChanged?.(this.GetSnapshot());
  }
}
