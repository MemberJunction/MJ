/**
 * Pure L0 type contracts for MemberJunction Media Player (audio & video playback,
 * waveform scrubbing, captions, and synchronized transcripts).
 *
 * Zero DOM, Angular, React, or MemberJunction runtime dependencies.
 */

/** Whether a playable media track is rendered with an `<audio>` or `<video>` element. */
export type MediaTrackKind = 'audio' | 'video';

/**
 * High-level playback lifecycle of the primary media element, derived from native
 * HTMLMediaElement lifecycle events.
 */
export type MediaPlaybackState =
  | 'idle'
  | 'loading'
  | 'buffering'
  | 'ready'
  | 'playing'
  | 'paused'
  | 'ended'
  | 'error';

/** Where the synchronized transcript panel sits relative to the media stage. */
export type TranscriptPosition = 'side' | 'bottom';

/** Per-bucket reducer used when downsampling decoded audio PCM samples into waveform bars. */
export type WaveformAggregation = 'max-abs' | 'rms';

/** A single playable audio or video track. */
export interface MediaTrack {
  /** Stable identifier used for DOM reconciliation and event correlation. */
  Id: string;
  /** Audio vs. video — drives which native media element is created. */
  Kind: MediaTrackKind;
  /** Media source URL (`http(s):` or `blob:`). */
  Url: string;
  /** Optional MIME type hint (e.g. `audio/mpeg`, `video/mp4`). */
  MimeType?: string;
  /** Optional human label (speaker or camera name) shown in multi-track video layouts. */
  Label?: string;
  /** Optional poster image URL for video tracks shown prior to playback. */
  PosterUrl?: string;
  /** Optional WebVTT captions URL rendered via `<track kind="captions">` on video tracks. */
  CaptionsUrl?: string;
  /** Optional BCP-47 language code for WebVTT captions (defaults to `'en'`). */
  CaptionsLang?: string;
  /** Optional human-readable label for WebVTT captions (defaults to `'Captions'`). */
  CaptionsLabel?: string;
  /** Whether `<track kind="captions">` carries the `default` attribute (defaults to `true`). */
  CaptionsDefault?: boolean;
  /**
   * Optional precomputed normalized `0..1` waveform peak amplitudes.
   * When present, the player renders them directly without client-side audio decoding.
   */
  Peaks?: number[];
}

/** A single synchronized transcript cue tied to a millisecond time span. */
export interface MediaTranscriptCue {
  /** Stable cue identifier. */
  Id: string;
  /** Cue start time in milliseconds from the beginning of the media. */
  StartMs: number;
  /** Optional cue end time in milliseconds; when omitted, spans until the next cue start. */
  EndMs?: number;
  /** Optional speaker label rendered with a deterministic color badge. */
  SpeakerLabel?: string;
  /** Spoken text content for this cue. */
  Text: string;
}

/** Base shape for cancelable `Before*` media player events. */
export interface MediaPlayerCancelableEvent {
  /** Set to `true` by a handler to veto the pending action. */
  Cancel: boolean;
}

/** Cancelable seek event emitted prior to repositioning the playhead. */
export interface MediaSeekEvent extends MediaPlayerCancelableEvent {
  /** Current playback position in milliseconds. */
  FromMs: number;
  /** Target playback position in milliseconds. */
  ToMs: number;
}

/** Cancelable playback rate change event. */
export interface MediaRateEvent extends MediaPlayerCancelableEvent {
  /** Current playback speed multiplier. */
  FromRate: number;
  /** Requested playback speed multiplier. */
  ToRate: number;
}

/** Informational event emitted when a transcript cue activates or is clicked. */
export interface MediaCueEvent {
  /** Zero-based index of the cue in the `Transcript` array. */
  Index: number;
  /** The cue payload. */
  Cue: MediaTranscriptCue;
}

/** Native HTMLMediaElement event names mapped into {@link MediaPlaybackState}. */
export type MediaStateEvent =
  | 'loadstart'
  | 'loadedmetadata'
  | 'canplay'
  | 'canplaythrough'
  | 'waiting'
  | 'seeking'
  | 'seeked'
  | 'playing'
  | 'play'
  | 'pause'
  | 'ended'
  | 'stalled'
  | 'suspend'
  | 'emptied'
  | 'error';

/** Minimal HTMLMediaElement state snapshot needed by {@link NextPlaybackState}. */
export interface MediaStateContext {
  /** Whether playback is actively running (`!el.paused && !el.ended`). */
  IsPlaying: boolean;
  /** Numeric `HTMLMediaElement.readyState` (`0..4`). */
  ReadyState: number;
  /** Whether `HTMLMediaElement.ended` is true. */
  Ended: boolean;
}

/** Immutable snapshot of the player runtime state exposed to framework wrappers and tests. */
export interface MediaPlayerSnapshot {
  CurrentTimeMs: number;
  DurationMs: number;
  IsPlaying: boolean;
  PlaybackRate: number;
  Volume: number;
  Muted: boolean;
  ActiveCueIndex: number;
  IsFullscreen: boolean;
  HasError: boolean;
  MediaState: MediaPlaybackState;
  ShowBusyIndicator: boolean;
  BusyLabel: string;
  StatusLabel: string;
  TranscriptVisible: boolean;
  ShowTranscriptPanel: boolean;
  ShowTranscriptToggleButton: boolean;
  ScrubFraction: number;
  ScrubPercent: number;
  WaveformPeaks: number[] | null;
  ShowWaveformBars: boolean;
}
