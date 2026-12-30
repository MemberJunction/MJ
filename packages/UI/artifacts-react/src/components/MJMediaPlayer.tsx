/**
 * Pure L1R React 19 wrapper mounting {@link MJMediaPlayerController} from
 * `@memberjunction/artifacts-core/dom` with zero MJ runtime dependencies and zero duplicated HTML.
 */

import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  type CSSProperties,
} from 'react';
import type {
  MediaCueEvent,
  MediaPlaybackState,
  MediaPlayerCancelableEvent,
  MediaPlayerSnapshot,
  MediaRateEvent,
  MediaSeekEvent,
  MediaTrack,
  MediaTranscriptCue,
  TranscriptPosition,
} from '@memberjunction/artifacts-core';
import { MJMediaPlayerController } from '@memberjunction/artifacts-core/dom';

/** Imperative ref handle exposed by {@link MJMediaPlayer}. */
export interface MJMediaPlayerHandle {
  Play: () => void;
  Pause: () => void;
  TogglePlay: () => void;
  SeekToMs: (ms: number) => boolean;
  SeekBySeconds: (deltaSeconds: number) => void;
  SeekToCue: (index: number) => void;
  SetPlaybackRate: (rate: number) => void;
  SetVolume: (volume: number) => void;
  ToggleMute: () => void;
  ToggleTranscript: () => void;
  ToggleFullscreen: () => void;
  GetSnapshot: () => MediaPlayerSnapshot | null;
  GetRootElement: () => HTMLDivElement | null;
}

/** Props for the pure L1R {@link MJMediaPlayer} React 19 widget. */
export interface MJMediaPlayerProps {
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
  OnMediaError?: (positionMs: number, errorCode?: number) => void;
  OnCaptionsError?: () => void;
  ClassName?: string;
  Style?: CSSProperties;
  TestId?: string;
}

/** Pure L1R React 19 Media Player widget mounting {@link MJMediaPlayerController}. */
export const MJMediaPlayer = forwardRef<MJMediaPlayerHandle, MJMediaPlayerProps>(
  function MJMediaPlayer(props, ref) {
    const hostRef = useRef<HTMLDivElement | null>(null);
    const ctrlRef = useRef<MJMediaPlayerController | null>(null);

    useEffect(() => {
      const host = hostRef.current;
      if (!host) return;
      const ctrl = new MJMediaPlayerController({
        Tracks: props.Tracks,
        Transcript: props.Transcript,
        Autoplay: props.Autoplay,
        StartAtMs: props.StartAtMs,
        ShowTranscript: props.ShowTranscript,
        ShowTranscriptToggle: props.ShowTranscriptToggle,
        ShowSpeedControl: props.ShowSpeedControl,
        ShowSkipControls: props.ShowSkipControls,
        ShowVolume: props.ShowVolume,
        ShowWaveform: props.ShowWaveform,
        WaveformBarCount: props.WaveformBarCount,
        ShowFullscreen: props.ShowFullscreen,
        SkipSeconds: props.SkipSeconds,
        PlaybackRates: props.PlaybackRates,
        InitialRate: props.InitialRate,
        InitialVolume: props.InitialVolume,
        TranscriptPosition: props.TranscriptPosition,
        OnBeforePlay: props.OnBeforePlay,
        OnAfterPlay: props.OnAfterPlay,
        OnBeforePause: props.OnBeforePause,
        OnAfterPause: props.OnAfterPause,
        OnBeforeSeek: props.OnBeforeSeek,
        OnAfterSeek: props.OnAfterSeek,
        OnBeforeRateChange: props.OnBeforeRateChange,
        OnAfterRateChange: props.OnAfterRateChange,
        OnCueActivated: props.OnCueActivated,
        OnCueClicked: props.OnCueClicked,
        OnTimeUpdate: props.OnTimeUpdate,
        OnDurationChange: props.OnDurationChange,
        OnEnded: props.OnEnded,
        OnStateChanged: props.OnStateChanged,
        OnTranscriptVisibilityChanged: props.OnTranscriptVisibilityChanged,
        OnMediaError: props.OnMediaError,
        OnCaptionsError: props.OnCaptionsError,
      });
      ctrl.Mount(host);
      ctrlRef.current = ctrl;
      return () => {
        ctrl.Destroy();
        ctrlRef.current = null;
      };
      // Mount once; prop updates synchronize via controller.Update below.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
      ctrlRef.current?.Update({
        Tracks: props.Tracks,
        Transcript: props.Transcript,
        Autoplay: props.Autoplay,
        StartAtMs: props.StartAtMs,
        ShowTranscript: props.ShowTranscript,
        ShowTranscriptToggle: props.ShowTranscriptToggle,
        ShowSpeedControl: props.ShowSpeedControl,
        ShowSkipControls: props.ShowSkipControls,
        ShowVolume: props.ShowVolume,
        ShowWaveform: props.ShowWaveform,
        WaveformBarCount: props.WaveformBarCount,
        ShowFullscreen: props.ShowFullscreen,
        SkipSeconds: props.SkipSeconds,
        PlaybackRates: props.PlaybackRates,
        TranscriptPosition: props.TranscriptPosition,
        OnBeforePlay: props.OnBeforePlay,
        OnAfterPlay: props.OnAfterPlay,
        OnBeforePause: props.OnBeforePause,
        OnAfterPause: props.OnAfterPause,
        OnBeforeSeek: props.OnBeforeSeek,
        OnAfterSeek: props.OnAfterSeek,
        OnBeforeRateChange: props.OnBeforeRateChange,
        OnAfterRateChange: props.OnAfterRateChange,
        OnCueActivated: props.OnCueActivated,
        OnCueClicked: props.OnCueClicked,
        OnTimeUpdate: props.OnTimeUpdate,
        OnDurationChange: props.OnDurationChange,
        OnEnded: props.OnEnded,
        OnStateChanged: props.OnStateChanged,
        OnTranscriptVisibilityChanged: props.OnTranscriptVisibilityChanged,
        OnMediaError: props.OnMediaError,
        OnCaptionsError: props.OnCaptionsError,
      });
    }, [
      props.Tracks,
      props.Transcript,
      props.Autoplay,
      props.StartAtMs,
      props.ShowTranscript,
      props.ShowTranscriptToggle,
      props.ShowSpeedControl,
      props.ShowSkipControls,
      props.ShowVolume,
      props.ShowWaveform,
      props.WaveformBarCount,
      props.ShowFullscreen,
      props.SkipSeconds,
      props.PlaybackRates,
      props.TranscriptPosition,
      props.OnBeforePlay,
      props.OnAfterPlay,
      props.OnBeforePause,
      props.OnAfterPause,
      props.OnBeforeSeek,
      props.OnAfterSeek,
      props.OnBeforeRateChange,
      props.OnAfterRateChange,
      props.OnCueActivated,
      props.OnCueClicked,
      props.OnTimeUpdate,
      props.OnDurationChange,
      props.OnEnded,
      props.OnStateChanged,
      props.OnTranscriptVisibilityChanged,
      props.OnMediaError,
      props.OnCaptionsError,
    ]);

    useImperativeHandle(
      ref,
      () => ({
        Play: () => ctrlRef.current?.Play(),
        Pause: () => ctrlRef.current?.Pause(),
        TogglePlay: () => ctrlRef.current?.TogglePlay(),
        SeekToMs: (ms: number) => ctrlRef.current?.SeekToMs(ms) ?? false,
        SeekBySeconds: (delta: number) => ctrlRef.current?.SeekBySeconds(delta),
        SeekToCue: (idx: number) => ctrlRef.current?.SeekToCue(idx),
        SetPlaybackRate: (rate: number) => ctrlRef.current?.SetPlaybackRate(rate),
        SetVolume: (vol: number) => ctrlRef.current?.SetVolume(vol),
        ToggleMute: () => ctrlRef.current?.ToggleMute(),
        ToggleTranscript: () => ctrlRef.current?.ToggleTranscript(),
        ToggleFullscreen: () => ctrlRef.current?.ToggleFullscreen(),
        GetSnapshot: () => ctrlRef.current?.GetSnapshot() ?? null,
        GetRootElement: () => hostRef.current,
      }),
      [],
    );

    return (
      <div
        ref={hostRef}
        className={props.ClassName}
        style={props.Style}
        data-testid={props.TestId ?? 'mj-media-player-react'}
      />
    );
  },
);
