import { describe, it, expect, vi } from 'vitest';
import { renderComponentFixture } from '@memberjunction/ng-test-utils';
import { MJMediaPlayerComponent } from './media-player.component';
import { MediaTrack, MediaTranscriptCue } from '../media-player.types';

const audioTrack: MediaTrack = { Id: 't1', Kind: 'audio', Url: 'blob:fake-audio' };

const cues: MediaTranscriptCue[] = [
  { Id: 'a', StartMs: 0, EndMs: 1000, Text: 'first' },
  { Id: 'b', StartMs: 2000, EndMs: 3000, SpeakerLabel: 'Alex', Text: 'second' },
  { Id: 'c', StartMs: 5000, Text: 'third' },
];

/**
 * Installs a fake media element so SeekToMs/Play have a stable target without a real
 * <audio>/<video> decoding pipeline (jsdom has no media engine). Returns the fake so
 * the test can assert on currentTime.
 */
function installFakeMedia(instance: MJMediaPlayerComponent): { currentTime: number; play: ReturnType<typeof vi.fn>; pause: ReturnType<typeof vi.fn> } {
  const fake = {
    currentTime: 0,
    play: vi.fn().mockResolvedValue(undefined),
    pause: vi.fn(),
    duration: 10, // seconds
    playbackRate: 1,
    volume: 1,
    muted: false,
  };
  // The component resolves its media element via the private `resolveMediaElement()`,
  // which prefers the cached `_activeMediaEl`. Seed it directly.
  (instance as unknown as { _activeMediaEl: unknown })._activeMediaEl = fake;
  (instance as unknown as { _durationMs: number })._durationMs = 10000;
  return fake;
}

describe('MJMediaPlayerComponent — SeekToCue play/reposition decision', () => {
  it('repositions the timeline WITHOUT playing when paused', () => {
    const fixture = renderComponentFixture(MJMediaPlayerComponent, {
      inputs: { Tracks: [audioTrack], Transcript: cues },
    });
    const instance = fixture.componentInstance;
    const fake = installFakeMedia(instance);

    // not playing (default)
    expect(instance.IsPlaying).toBe(false);

    instance.SeekToCue(1); // cue b at 2000ms

    expect(fake.currentTime).toBeCloseTo(2.0, 5); // seconds
    expect(instance.CurrentTimeMs).toBe(2000);
    expect(fake.play).not.toHaveBeenCalled(); // stayed paused
  });

  it('keeps playing (calls play) when already playing', () => {
    const fixture = renderComponentFixture(MJMediaPlayerComponent, {
      inputs: { Tracks: [audioTrack], Transcript: cues },
    });
    const instance = fixture.componentInstance;
    const fake = installFakeMedia(instance);

    // simulate "currently playing"
    (instance as unknown as { _isPlaying: boolean })._isPlaying = true;
    expect(instance.IsPlaying).toBe(true);

    instance.SeekToCue(2); // cue c at 5000ms

    expect(fake.currentTime).toBeCloseTo(5.0, 5);
    expect(instance.CurrentTimeMs).toBe(5000);
    expect(fake.play).toHaveBeenCalled(); // continued playing
  });

  it('is a no-op for an out-of-range cue index', () => {
    const fixture = renderComponentFixture(MJMediaPlayerComponent, {
      inputs: { Tracks: [audioTrack], Transcript: cues },
    });
    const instance = fixture.componentInstance;
    const fake = installFakeMedia(instance);

    instance.SeekToCue(99);
    instance.SeekToCue(-1);

    expect(fake.currentTime).toBe(0);
    expect(fake.play).not.toHaveBeenCalled();
  });

  it('honors a canceled BeforeSeek (SeekToCue does not move the timeline)', () => {
    const fixture = renderComponentFixture(MJMediaPlayerComponent, {
      inputs: { Tracks: [audioTrack], Transcript: cues },
      setup: (c) => c.BeforeSeek.subscribe((e) => (e.Cancel = true)),
    });
    const instance = fixture.componentInstance;
    const fake = installFakeMedia(instance);

    instance.SeekToCue(1);

    expect(fake.currentTime).toBe(0); // seek was canceled
    expect(instance.CurrentTimeMs).toBe(0);
  });

  it('updates ActiveCueIndex as time advances (EndMs-absent → next-cue-start)', () => {
    const fixture = renderComponentFixture(MJMediaPlayerComponent, {
      inputs: { Tracks: [audioTrack], Transcript: cues },
    });
    const instance = fixture.componentInstance;
    const fake = installFakeMedia(instance);

    // Drive a time update through the public media handler
    fake.currentTime = 5.5; // within cue c (StartMs 5000, no EndMs → +Infinity)
    instance.OnMediaTimeUpdate(fake as unknown as HTMLMediaElement);
    expect(instance.ActiveCueIndex).toBe(2);

    fake.currentTime = 0.5; // within cue a
    instance.OnMediaTimeUpdate(fake as unknown as HTMLMediaElement);
    expect(instance.ActiveCueIndex).toBe(0);
  });
});

describe('MJMediaPlayerComponent — transcript default position + show/hide toggle', () => {
  it('defaults TranscriptPosition to "bottom"', () => {
    const fixture = renderComponentFixture(MJMediaPlayerComponent, {
      inputs: { Tracks: [audioTrack], Transcript: cues },
    });
    expect(fixture.componentInstance.TranscriptPosition).toBe('bottom');
  });

  it('shows the transcript by default when one is provided', () => {
    const fixture = renderComponentFixture(MJMediaPlayerComponent, {
      inputs: { Tracks: [audioTrack], Transcript: cues },
    });
    const instance = fixture.componentInstance;
    expect(instance.TranscriptVisible).toBe(true);
    expect(instance.ShowTranscriptPanel).toBe(true);
    expect(instance.ShowTranscriptToggleButton).toBe(true);
  });

  it('ToggleTranscript hides/shows the panel and emits the new visibility', () => {
    const fixture = renderComponentFixture(MJMediaPlayerComponent, {
      inputs: { Tracks: [audioTrack], Transcript: cues },
    });
    const instance = fixture.componentInstance;
    const emitted: boolean[] = [];
    instance.TranscriptVisibilityChanged.subscribe((v) => emitted.push(v));

    instance.ToggleTranscript();
    expect(instance.TranscriptVisible).toBe(false);
    expect(instance.ShowTranscriptPanel).toBe(false); // panel reclaimed
    // Toggle button stays present so the user can re-show it.
    expect(instance.ShowTranscriptToggleButton).toBe(true);

    instance.ToggleTranscript();
    expect(instance.TranscriptVisible).toBe(true);
    expect(instance.ShowTranscriptPanel).toBe(true);

    expect(emitted).toEqual([false, true]);
  });

  it('does not render the toggle button when ShowTranscriptToggle is false', () => {
    const fixture = renderComponentFixture(MJMediaPlayerComponent, {
      inputs: { Tracks: [audioTrack], Transcript: cues, ShowTranscriptToggle: false },
    });
    expect(fixture.componentInstance.ShowTranscriptToggleButton).toBe(false);
  });

  it('has no transcript panel or toggle when no transcript is supplied', () => {
    const fixture = renderComponentFixture(MJMediaPlayerComponent, {
      inputs: { Tracks: [audioTrack] },
    });
    const instance = fixture.componentInstance;
    expect(instance.ShowTranscriptPanel).toBe(false);
    expect(instance.ShowTranscriptToggleButton).toBe(false);
  });
});

describe('MJMediaPlayerComponent — native <track kind="captions"> wiring', () => {
  it('renders <track kind="captions"> with default and crossorigin="anonymous" on video tracks with CaptionsUrl', () => {
    const videoWithCaptions: MediaTrack = {
      Id: 'v1',
      Kind: 'video',
      Url: 'http://localhost:4000/media/v1?token=v1',
      PosterUrl: 'http://localhost:4000/media/p1?token=p1',
      CaptionsUrl: 'http://localhost:4000/media/c1/captions.vtt?token=c1',
      CaptionsLang: 'en-US',
      CaptionsLabel: 'English',
      CaptionsDefault: true,
    };
    const fixture = renderComponentFixture(MJMediaPlayerComponent, {
      inputs: { Tracks: [videoWithCaptions] },
    });
    const videoEl = fixture.nativeElement.querySelector('video.mj-media-video') as HTMLVideoElement | null;
    expect(videoEl).not.toBeNull();
    expect(videoEl?.getAttribute('crossorigin')).toBe('anonymous');

    const trackEl = videoEl?.querySelector('track[kind="captions"]') as HTMLTrackElement | null;
    expect(trackEl).not.toBeNull();
    expect(trackEl?.getAttribute('src')).toBe('http://localhost:4000/media/c1/captions.vtt?token=c1');
    expect(trackEl?.getAttribute('srclang')).toBe('en-US');
    expect(trackEl?.getAttribute('label')).toBe('English');
    expect(trackEl?.hasAttribute('default')).toBe(true);
  });

  it('omits the default attribute when CaptionsDefault is false (e.g. burned captions) and omits <track> when CaptionsUrl is absent', () => {
    const burnedCaptionsTrack: MediaTrack = {
      Id: 'v2',
      Kind: 'video',
      Url: 'http://localhost:4000/media/v2?token=v2',
      CaptionsUrl: 'http://localhost:4000/media/c2/captions.vtt?token=c2',
      CaptionsDefault: false,
    };
    const fixture = renderComponentFixture(MJMediaPlayerComponent, {
      inputs: { Tracks: [burnedCaptionsTrack] },
    });
    const trackEl = fixture.nativeElement.querySelector('video.mj-media-video track[kind="captions"]');
    expect(trackEl).not.toBeNull();
    expect(trackEl?.hasAttribute('default')).toBe(false);

    fixture.componentRef.setInput('Tracks', [{ Id: 'v3', Kind: 'video', Url: 'http://localhost:4000/media/v3' }]);
    fixture.detectChanges();
    const videoEl = fixture.nativeElement.querySelector('video.mj-media-video') as HTMLVideoElement | null;
    expect(videoEl?.getAttribute('crossorigin')).toBeNull();
    expect(videoEl?.querySelector('track')).toBeNull();
  });

  it('preserves primary video playback position and duration when adding a secondary video track (Round 10 M19)', () => {
    const primary: MediaTrack = {
      Id: 'v-primary',
      Kind: 'video',
      Url: 'http://localhost:4000/media/v-primary?token=1',
    };
    const secondary: MediaTrack = {
      Id: 'v-secondary',
      Kind: 'video',
      Url: 'http://localhost:4000/media/v-secondary?token=2',
    };
    const fixture = renderComponentFixture(MJMediaPlayerComponent, {
      inputs: { Tracks: [primary] },
    });
    const videoEl = fixture.nativeElement.querySelector('video.mj-media-video') as HTMLVideoElement;
    expect(videoEl).not.toBeNull();

    Object.defineProperty(videoEl, 'duration', { value: 42, configurable: true });
    Object.defineProperty(videoEl, 'currentTime', { value: 3, configurable: true, writable: true });
    videoEl.dispatchEvent(new Event('loadedmetadata'));
    videoEl.dispatchEvent(new Event('timeupdate'));
    fixture.detectChanges();
    expect(fixture.componentInstance.DurationMs).toBe(42_000);
    expect(fixture.componentInstance.CurrentTimeMs).toBe(3_000);

    // Adding a secondary video keeps the same primary <video> element and must NOT reset playback state!
    fixture.componentRef.setInput('Tracks', [primary, secondary]);
    fixture.detectChanges();
    expect(fixture.componentInstance.DurationMs).toBe(42_000);
    expect(fixture.componentInstance.CurrentTimeMs).toBe(3_000);
  });
});
