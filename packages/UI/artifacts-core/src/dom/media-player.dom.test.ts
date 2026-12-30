import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MediaTrack, MediaTranscriptCue } from '../media/media-player-types.js';
import { MJMediaPlayerController } from './media-player.controller.js';

const audioTrack: MediaTrack = {
  Id: 'icf-audio-1',
  Kind: 'audio',
  Url: 'blob:icf-briefing',
  Peaks: [0.2, 0.6, 0.9, 0.4, 0.7],
};

const cues: MediaTranscriptCue[] = [
  { Id: 'c1', StartMs: 0, EndMs: 2000, SpeakerLabel: 'Claire Dubois', Text: 'Alpine Reserve grew 18.4%.' },
  { Id: 'c2', StartMs: 3000, EndMs: 6000, SpeakerLabel: 'Marcus Vance', Text: '42 certified creameries.' },
];

describe('MJMediaPlayerController (L1 Vanilla DOM)', () => {
  let host: HTMLDivElement;

  afterEach(() => {
    host?.remove();
  });

  it('mounts audio waveform bars, synced transcript, cancelable Before* events, and keyboard shortcuts', () => {
    host = document.createElement('div');
    document.body.appendChild(host);

    let blockSeek = false;
    const afterSeeks: number[] = [];
    const visChanges: boolean[] = [];

    const ctrl = new MJMediaPlayerController({
      Tracks: [audioTrack],
      Transcript: cues,
      OnBeforeSeek: (ev) => {
        if (blockSeek) ev.Cancel = true;
      },
      OnAfterSeek: (ms) => afterSeeks.push(ms),
      OnTranscriptVisibilityChanged: (v) => visChanges.push(v),
    });
    ctrl.Mount(host);

    expect(host.querySelectorAll('.mj-media-waveform__bar')).toHaveLength(5);
    expect(host.querySelectorAll('.mj-media-cue')).toHaveLength(2);
    // Primary action button (Play) is leftmost in controls
    const firstBtn = host.querySelector('.mj-media-controls__left button');
    expect(firstBtn?.getAttribute('data-testid')).toBe('mj-media-play-btn');

    ctrl.SetSyntheticPlaybackState({ DurationMs: 10_000, IsPlaying: false });
    ctrl.SeekToCue(1);
    expect(ctrl.GetSnapshot().CurrentTimeMs).toBe(3000);
    expect(ctrl.GetSnapshot().ActiveCueIndex).toBe(1);
    expect(ctrl.GetSnapshot().IsPlaying).toBe(false); // stayed paused
    expect(afterSeeks).toEqual([3000]);

    // Cancelable BeforeSeek blocks reposition
    blockSeek = true;
    expect(ctrl.SeekToMs(8000)).toBe(false);
    expect(ctrl.GetSnapshot().CurrentTimeMs).toBe(3000);

    // Keyboard shortcuts on root: 'm' mute, 'c' toggle transcript
    const root = ctrl.GetRootElement()!;
    root.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true }));
    expect(ctrl.GetSnapshot().Muted).toBe(true);
    root.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', bubbles: true }));
    expect(ctrl.GetSnapshot().TranscriptVisible).toBe(false);
    expect(visChanges).toEqual([false]);

    ctrl.Destroy();
    expect(host.innerHTML).toBe('');
  });

  it('renders video <track kind="captions"> and preserves primary <video> element when adding secondary tracks', () => {
    host = document.createElement('div');
    document.body.appendChild(host);

    const onCaptionsError = vi.fn();
    const primary: MediaTrack = {
      Id: 'v-main',
      Kind: 'video',
      Url: 'https://icf.example/main.mp4',
      CaptionsUrl: 'https://icf.example/main.vtt',
      CaptionsLang: 'fr',
      CaptionsDefault: false,
    };
    const ctrl = new MJMediaPlayerController({
      Tracks: [primary],
      OnCaptionsError: onCaptionsError,
    });
    ctrl.Mount(host);

    const videoBefore = host.querySelector('video.mj-media-video') as HTMLVideoElement;
    expect(videoBefore).not.toBeNull();
    expect(videoBefore.getAttribute('crossorigin')).toBe('anonymous');
    const trackEl = videoBefore.querySelector('track[kind="captions"]') as HTMLTrackElement;
    expect(trackEl?.getAttribute('srclang')).toBe('fr');
    expect(trackEl?.hasAttribute('default')).toBe(false);
    trackEl.dispatchEvent(new Event('error'));
    expect(onCaptionsError).toHaveBeenCalledTimes(1);

    ctrl.SetSyntheticPlaybackState({ DurationMs: 25_000, CurrentTimeMs: 4_000 });
    ctrl.Update({
      Tracks: [primary, { Id: 'v-cam2', Kind: 'video', Url: 'https://icf.example/cam2.mp4', Label: 'Camera 2' }],
    });

    const videosAfter = host.querySelectorAll('video.mj-media-video');
    expect(videosAfter).toHaveLength(2);
    expect(videosAfter[0]).toBe(videoBefore); // Same DOM node preserved!
    expect(ctrl.GetSnapshot().CurrentTimeMs).toBe(4_000);
    ctrl.Destroy();
  });
});

describe('MJMediaPlayerController (Round 1 regression coverage: H9, H10, M1-M5, M10)', () => {
  it('H9: forces one-time duration resolution for Infinity-duration WebM and enables scrubbing', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const onDuration = vi.fn();
    const ctrl = new MJMediaPlayerController({
      Tracks: [{ Id: 'v-webm', Kind: 'video', Url: 'https://example.invalid/recording.webm' }],
      OnDurationChange: onDuration,
    });
    ctrl.Mount(host);

    const video = ctrl.GetPrimaryMediaElement() as HTMLVideoElement;
    let fakeDuration = Infinity;
    let fakeCurrentTime = 0;
    Object.defineProperty(video, 'duration', { configurable: true, get: () => fakeDuration });
    Object.defineProperty(video, 'currentTime', {
      configurable: true,
      get: () => fakeCurrentTime,
      set: (v: number) => {
        fakeCurrentTime = v;
      },
    });

    video.dispatchEvent(new Event('loadedmetadata'));
    // Nudge sought far past end to trigger seek-index resolution
    expect(fakeCurrentTime).toBe(1e101);
    // Transient timeupdate during resolution is suppressed
    ctrl.HandleMediaTimeUpdate(video);
    expect(ctrl.GetSnapshot().CurrentTimeMs).toBe(0);

    // Browser clamps and fires durationchange with finite duration
    fakeDuration = 42.5;
    video.dispatchEvent(new Event('durationchange'));
    expect(fakeCurrentTime).toBe(0);
    expect(ctrl.GetSnapshot().DurationMs).toBe(42500);
    expect(onDuration).toHaveBeenCalledWith(42500);

    // Scrubbing now works
    expect(ctrl.SeekToMs(21250)).toBe(true);
    expect(ctrl.GetSnapshot().CurrentTimeMs).toBe(21250);

    ctrl.Destroy();
    host.remove();
  });

  it('H10: emits current playback positionMs (not error code) as first arg to OnMediaError', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const onErr = vi.fn();
    const ctrl = new MJMediaPlayerController({
      Tracks: [{ Id: 'a-exp', Kind: 'audio', Url: 'https://example.invalid/expired.mp3' }],
      OnMediaError: onErr,
    });
    ctrl.Mount(host);

    const audio = ctrl.GetPrimaryMediaElement() as HTMLAudioElement;
    Object.defineProperty(audio, 'currentTime', { configurable: true, value: 18.4 });
    Object.defineProperty(audio, 'error', { configurable: true, value: { code: 4 } });

    audio.dispatchEvent(new Event('error'));
    expect(onErr).toHaveBeenCalledWith(18400, 4);

    ctrl.Destroy();
    host.remove();
  });

  it('M1, M2, M3: ignores stale element events, keeps secondary videos muted, and drives play state from native events', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const onAfterPlay = vi.fn();
    const onAfterPause = vi.fn();
    const ctrl = new MJMediaPlayerController({
      Tracks: [
        { Id: 'cam-1', Kind: 'video', Url: 'https://example.invalid/cam1.mp4', Label: 'Main' },
        { Id: 'cam-2', Kind: 'video', Url: 'https://example.invalid/cam2.mp4', Label: 'Angle 2' },
      ],
      OnAfterPlay: onAfterPlay,
      OnAfterPause: onAfterPause,
    });
    ctrl.Mount(host);

    const videos = host.querySelectorAll('video');
    expect(videos.length).toBe(2);
    const primary = videos[0];
    const secondary = videos[1];
    expect(secondary.muted).toBe(true);

    // M3: SetVolume & ToggleMute keep secondary track muted
    ctrl.SetVolume(0.75);
    expect(primary.muted).toBe(false);
    expect(secondary.muted).toBe(true);
    ctrl.ToggleMute();
    expect(primary.muted).toBe(true);
    expect(secondary.muted).toBe(true);
    ctrl.ToggleMute();
    expect(primary.muted).toBe(false);
    expect(secondary.muted).toBe(true);

    // M2: Blocked play() rejection does NOT mark IsPlaying=true or fire OnAfterPlay
    primary.play = vi.fn().mockRejectedValue(new Error('NotAllowedError'));
    secondary.play = vi.fn().mockResolvedValue(undefined);
    ctrl.Play();
    await Promise.resolve();
    expect(ctrl.GetSnapshot().IsPlaying).toBe(false);
    expect(onAfterPlay).not.toHaveBeenCalled();

    // Native play/pause events drive IsPlaying & After events
    primary.dispatchEvent(new Event('play'));
    expect(ctrl.GetSnapshot().IsPlaying).toBe(true);
    expect(onAfterPlay).toHaveBeenCalledTimes(1);

    // M1: Secondary element pause is ignored
    secondary.dispatchEvent(new Event('pause'));
    expect(ctrl.GetSnapshot().IsPlaying).toBe(true);
    expect(onAfterPause).not.toHaveBeenCalled();

    primary.dispatchEvent(new Event('pause'));
    expect(ctrl.GetSnapshot().IsPlaying).toBe(false);
    expect(onAfterPause).toHaveBeenCalledTimes(1);

    // M1: Destroy unloads src and ignores subsequent stale events
    ctrl.Destroy();
    expect(primary.hasAttribute('src')).toBe(false);
    primary.dispatchEvent(new Event('play'));
    expect(onAfterPlay).toHaveBeenCalledTimes(1);
    host.remove();
  });

  it('M4, M5, M10: respects modifier keys on Cmd/Ctrl+C, restores arrow/J/L shortcuts, updates slider ARIA, and syncs native captions mode', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const onTranscriptToggle = vi.fn();
    const ctrl = new MJMediaPlayerController({
      Tracks: [
        {
          Id: 'v-cap',
          Kind: 'video',
          Url: 'https://example.invalid/cut.mp4',
          CaptionsUrl: 'https://example.invalid/cut.vtt',
          CaptionsDefault: true,
        },
      ],
      Transcript: [{ StartMs: 0, EndMs: 5000, Text: 'Hello world' }],
      OnTranscriptVisibilityChanged: onTranscriptToggle,
    });
    ctrl.Mount(host);
    ctrl.SetSyntheticPlaybackState({ DurationMs: 60000, CurrentTimeMs: 20000 });

    const root = host.querySelector<HTMLElement>('[data-testid="mj-media-player-root"]')!;
    const scrubber = host.querySelector<HTMLElement>('[data-testid="mj-media-scrubber"]')!;

    // M5: Slider ARIA values reflect position & duration
    expect(scrubber.getAttribute('aria-valuemin')).toBe('0');
    expect(scrubber.getAttribute('aria-valuemax')).toBe('60000');
    expect(scrubber.getAttribute('aria-valuenow')).toBe('20000');
    expect(scrubber.getAttribute('aria-valuetext')).toBe('0:20 of 1:00');

    // M4: Cmd+C / Ctrl+C must NOT toggle transcript
    root.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', metaKey: true, bubbles: true }));
    root.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true }));
    expect(onTranscriptToggle).not.toHaveBeenCalled();

    // M4: ArrowRight (+5s), ArrowLeft (-5s), j (-10s), l (+10s), ArrowUp/Down volume
    root.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(ctrl.GetSnapshot().CurrentTimeMs).toBe(25000);
    root.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true }));
    expect(ctrl.GetSnapshot().CurrentTimeMs).toBe(15000);
    root.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', bubbles: true }));
    expect(ctrl.GetSnapshot().CurrentTimeMs).toBe(25000);
    const volBefore = ctrl.GetSnapshot().Volume;
    root.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(ctrl.GetSnapshot().Volume).toBeCloseTo(volBefore - 0.05, 5);

    // M10: Switching CaptionsDefault to false updates native textTrack mode to 'hidden'
    const video = ctrl.GetPrimaryMediaElement() as HTMLVideoElement;
    const fakeTrack = { mode: 'showing' as TextTrackMode };
    Object.defineProperty(video, 'textTracks', { configurable: true, value: [fakeTrack] });
    ctrl.Update({
      Tracks: [
        {
          Id: 'v-cap',
          Kind: 'video',
          Url: 'https://example.invalid/cut.mp4',
          CaptionsUrl: 'https://example.invalid/cut.vtt',
          CaptionsDefault: false,
        },
      ],
    });
    expect(fakeTrack.mode).toBe('hidden');

    ctrl.Destroy();
    host.remove();
  });
});
