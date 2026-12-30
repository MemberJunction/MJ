import { CommonModule } from '@angular/common';
import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  EventEmitter,
  Input,
  OnChanges,
  OnDestroy,
  Output,
  ViewChild,
  inject,
} from '@angular/core';
import {
  DEFAULT_WAVEFORM_BARS,
  type MediaPlayerSnapshot,
} from '@memberjunction/artifacts-core';
import {
  MJMediaPlayerController,
  type MediaPlayerControllerOptions,
} from '@memberjunction/artifacts-core/dom';
import {
  MediaCueEvent,
  MediaPlaybackState,
  MediaPlayerCancelableEvent,
  MediaRateEvent,
  MediaSeekEvent,
  MediaTrack,
  MediaTranscriptCue,
} from '../media-player.types';
import { TranscriptPosition } from './transcript-layout';

/**
 * `mj-media-player` — Thin Angular L2A wrapper mounting the shared framework-free L1
 * {@link MJMediaPlayerController} from `@memberjunction/artifacts-core/dom` with zero
 * duplicated markup or CSS.
 */
@Component({
  selector: 'mj-media-player',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './media-player.component.html',
  styleUrls: ['./media-player.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MJMediaPlayerComponent implements AfterViewInit, OnChanges, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);

  @ViewChild('playerHost', { static: true })
  private playerHostRef!: ElementRef<HTMLDivElement>;

  private controller: MJMediaPlayerController | null = null;
  private mounted = false;

  private _tracks: MediaTrack[] = [];
  private _transcript: MediaTranscriptCue[] | null = null;

  @Input()
  public set Tracks(value: MediaTrack[]) {
    this._tracks = Array.isArray(value) ? [...value] : [];
    this.syncController();
  }
  public get Tracks(): MediaTrack[] {
    return this._tracks;
  }

  @Input()
  public set Transcript(value: MediaTranscriptCue[] | null) {
    this._transcript = Array.isArray(value) ? [...value] : null;
    this.syncController();
  }
  public get Transcript(): MediaTranscriptCue[] | null {
    return this._transcript;
  }

  @Input() Autoplay = false;
  @Input() StartAtMs: number | null = null;
  @Input() ShowTranscript = true;
  @Input() ShowTranscriptToggle = true;
  @Input() ShowSpeedControl = true;
  @Input() ShowSkipControls = true;
  @Input() ShowVolume = true;
  @Input() ShowWaveform = true;
  @Input() WaveformBarCount = DEFAULT_WAVEFORM_BARS;
  @Input() ShowFullscreen = true;
  @Input() SkipSeconds = 30;
  @Input() PlaybackRates: number[] = [0.5, 1, 1.25, 1.5, 2];
  @Input() InitialRate = 1;
  @Input() InitialVolume = 1;
  @Input() TranscriptPosition: TranscriptPosition = 'bottom';

  @Output() BeforePlay = new EventEmitter<MediaPlayerCancelableEvent>();
  @Output() AfterPlay = new EventEmitter<void>();
  @Output() BeforePause = new EventEmitter<MediaPlayerCancelableEvent>();
  @Output() AfterPause = new EventEmitter<void>();
  @Output() BeforeSeek = new EventEmitter<MediaSeekEvent>();
  @Output() AfterSeek = new EventEmitter<number>();
  @Output() BeforeRateChange = new EventEmitter<MediaRateEvent>();
  @Output() AfterRateChange = new EventEmitter<number>();
  @Output() CueActivated = new EventEmitter<MediaCueEvent>();
  @Output() CueClicked = new EventEmitter<MediaCueEvent>();
  @Output() TimeUpdate = new EventEmitter<number>();
  @Output() DurationChange = new EventEmitter<number>();
  @Output() Ended = new EventEmitter<void>();
  @Output() StateChanged = new EventEmitter<MediaPlaybackState>();
  @Output() TranscriptVisibilityChanged = new EventEmitter<boolean>();
  @Output() MediaError = new EventEmitter<number>();
  @Output() CaptionsError = new EventEmitter<void>();

  // Test-compatibility bridge accessors delegating straight to the L1 controller
  private set _activeMediaEl(el: HTMLMediaElement | null) {
    this.ensureController().SetPrimaryMediaElement(el);
  }
  private get _activeMediaEl(): HTMLMediaElement | null {
    return this.ensureController().GetPrimaryMediaElement();
  }
  private set _durationMs(ms: number) {
    this.ensureController().SetSyntheticPlaybackState({ DurationMs: ms });
  }
  private get _durationMs(): number {
    return this.snapshot.DurationMs;
  }
  private set _isPlaying(playing: boolean) {
    this.ensureController().SetSyntheticPlaybackState({ IsPlaying: playing });
  }
  private get _isPlaying(): boolean {
    return this.snapshot.IsPlaying;
  }

  public ngAfterViewInit(): void {
    const ctrl = this.ensureController();
    if (!this.mounted && this.playerHostRef?.nativeElement) {
      ctrl.Mount(this.playerHostRef.nativeElement);
      this.mounted = true;
    }
  }

  public ngOnChanges(): void {
    this.syncController();
  }

  public ngOnDestroy(): void {
    this.controller?.Destroy();
    this.controller = null;
    this.mounted = false;
  }

  private get snapshot(): MediaPlayerSnapshot {
    return this.ensureController().GetSnapshot();
  }

  public get CurrentTimeMs(): number {
    return this.snapshot.CurrentTimeMs;
  }
  public get DurationMs(): number {
    return this.snapshot.DurationMs;
  }
  public get IsPlaying(): boolean {
    return this.snapshot.IsPlaying;
  }
  public get PlaybackRate(): number {
    return this.snapshot.PlaybackRate;
  }
  public get ActiveCueIndex(): number {
    return this.snapshot.ActiveCueIndex;
  }
  public get Muted(): boolean {
    return this.snapshot.Muted;
  }
  public get Volume(): number {
    return this.snapshot.Volume;
  }
  public get IsFullscreen(): boolean {
    return this.snapshot.IsFullscreen;
  }
  public get HasError(): boolean {
    return this.snapshot.HasError;
  }
  public get MediaState(): MediaPlaybackState {
    return this.snapshot.MediaState;
  }
  public get IsLoading(): boolean {
    return this.snapshot.MediaState === 'loading';
  }
  public get IsBuffering(): boolean {
    return this.snapshot.MediaState === 'buffering';
  }
  public get ShowBusyIndicator(): boolean {
    return this.snapshot.ShowBusyIndicator;
  }
  public get BusyLabel(): string {
    return this.snapshot.BusyLabel;
  }
  public get StatusLabel(): string {
    return this.snapshot.StatusLabel;
  }
  public get HasTracks(): boolean {
    return this._tracks.length > 0;
  }
  public get HasTranscript(): boolean {
    return Boolean(this._transcript && this._transcript.length > 0);
  }
  public get ShowTranscriptPanel(): boolean {
    return this.snapshot.ShowTranscriptPanel;
  }
  public get TranscriptVisible(): boolean {
    return this.snapshot.TranscriptVisible;
  }
  public get ShowTranscriptToggleButton(): boolean {
    return this.snapshot.ShowTranscriptToggleButton;
  }
  public get ScrubFraction(): number {
    return this.snapshot.ScrubFraction;
  }
  public get ScrubPercent(): number {
    return this.snapshot.ScrubPercent;
  }
  public get ShowWaveformBars(): boolean {
    return this.snapshot.ShowWaveformBars;
  }
  public get WaveformPeaks(): number[] | null {
    return this.snapshot.WaveformPeaks;
  }
  public get AudioTracks(): MediaTrack[] {
    return this._tracks.filter((t) => t.Kind === 'audio');
  }
  public get VideoTracks(): MediaTrack[] {
    return this._tracks.filter((t) => t.Kind === 'video');
  }
  public get IsAudioOnly(): boolean {
    return this.VideoTracks.length === 0 && this.AudioTracks.length > 0;
  }
  public get IsMultiVideo(): boolean {
    return this.VideoTracks.length > 1;
  }

  public Play(): void {
    this.ensureController().Play();
  }
  public Pause(): void {
    this.ensureController().Pause();
  }
  public TogglePlay(): void {
    this.ensureController().TogglePlay();
  }
  public SeekToMs(ms: number): void {
    this.ensureController().SeekToMs(ms);
  }
  public SeekBySeconds(deltaSeconds: number): void {
    this.ensureController().SeekBySeconds(deltaSeconds);
  }
  public SeekToCue(index: number): void {
    this.ensureController().SeekToCue(index);
  }
  public SetPlaybackRate(rate: number): void {
    this.ensureController().SetPlaybackRate(rate);
  }
  public SetVolume(volume: number): void {
    this.ensureController().SetVolume(volume);
  }
  public ToggleMute(): void {
    this.ensureController().ToggleMute();
  }
  public ToggleTranscript(): void {
    this.ensureController().ToggleTranscript();
  }
  public ToggleFullscreen(): void {
    this.ensureController().ToggleFullscreen();
  }
  public OnMediaTimeUpdate(el: HTMLMediaElement): void {
    this.ensureController().HandleMediaTimeUpdate(el);
  }

  private buildControllerOptions(): MediaPlayerControllerOptions {
    return {
      Tracks: this._tracks,
      Transcript: this._transcript,
      Autoplay: this.Autoplay,
      StartAtMs: this.StartAtMs,
      ShowTranscript: this.ShowTranscript,
      ShowTranscriptToggle: this.ShowTranscriptToggle,
      ShowSpeedControl: this.ShowSpeedControl,
      ShowSkipControls: this.ShowSkipControls,
      ShowVolume: this.ShowVolume,
      ShowWaveform: this.ShowWaveform,
      WaveformBarCount: this.WaveformBarCount,
      ShowFullscreen: this.ShowFullscreen,
      SkipSeconds: this.SkipSeconds,
      PlaybackRates: this.PlaybackRates,
      InitialRate: this.InitialRate,
      InitialVolume: this.InitialVolume,
      TranscriptPosition: this.TranscriptPosition,
      OnBeforePlay: (e) => this.BeforePlay.emit(e),
      OnAfterPlay: () => this.AfterPlay.emit(),
      OnBeforePause: (e) => this.BeforePause.emit(e),
      OnAfterPause: () => this.AfterPause.emit(),
      OnBeforeSeek: (e) => this.BeforeSeek.emit(e),
      OnAfterSeek: (ms) => this.AfterSeek.emit(ms),
      OnBeforeRateChange: (e) => this.BeforeRateChange.emit(e),
      OnAfterRateChange: (rate) => this.AfterRateChange.emit(rate),
      OnCueActivated: (e) => this.CueActivated.emit(e),
      OnCueClicked: (e) => this.CueClicked.emit(e),
      OnTimeUpdate: (ms) => this.TimeUpdate.emit(ms),
      OnDurationChange: (ms) => this.DurationChange.emit(ms),
      OnEnded: () => this.Ended.emit(),
      OnStateChanged: (state) => this.StateChanged.emit(state),
      OnTranscriptVisibilityChanged: (visible) => this.TranscriptVisibilityChanged.emit(visible),
      OnMediaError: (positionMs) => this.MediaError.emit(positionMs),
      OnCaptionsError: () => this.CaptionsError.emit(),
      OnSnapshotChanged: () => this.cdr.markForCheck(),
    };
  }

  private ensureController(): MJMediaPlayerController {
    if (!this.controller) {
      this.controller = new MJMediaPlayerController(this.buildControllerOptions());
    }
    return this.controller;
  }

  private syncController(): void {
    if (!this.controller) return;
    this.controller.Update(this.buildControllerOptions());
    this.cdr.markForCheck();
  }
}
