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
