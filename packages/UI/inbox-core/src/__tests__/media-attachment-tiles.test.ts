import { describe, expect, it, vi } from 'vitest';
import {
  ClassifyAttachmentForPreview,
  DEFAULT_AUTO_HYDRATE_VIDEO_BYTES,
  DEFAULT_MAX_INLINE_AUDIO_BYTES,
  DEFAULT_MAX_INLINE_VIDEO_BYTES,
  FormatMediaDuration,
  InboxMediaObjectUrlCache,
  InboxMediaPlaybackCoordinator,
  IsAttachmentThumbnailEligible,
  IsSafeAudioMime,
  IsSafeRasterImageMime,
  IsSafeVideoMime,
  NextMediaPlaybackRate,
  ResolveAttachmentFileTypeBadge,
  SniffSafeRasterImageMime,
} from '../index.js';

describe('L0 Media Attachment Classification, MIME Safety, LRU Cache & Playback Coordinator', () => {
  it('classifies video and audio attachments with accurate MIME types, badges, and icons', () => {
    expect(ClassifyAttachmentForPreview('cellar-tour.mp4', 'video/mp4')).toMatchObject({
      Kind: 'video',
      NormalizedContentType: 'video/mp4',
      KindLabel: 'Video',
      CanPrint: false,
    });
    expect(ClassifyAttachmentForPreview('clip.mov', 'application/octet-stream')).toMatchObject({
      Kind: 'video',
      NormalizedContentType: 'video/quicktime',
    });
    expect(ClassifyAttachmentForPreview('screen.webm', 'video/webm')).toMatchObject({
      Kind: 'video',
      NormalizedContentType: 'video/webm',
    });
    expect(ClassifyAttachmentForPreview('voice-note.m4a', 'audio/x-m4a')).toMatchObject({
      Kind: 'audio',
      NormalizedContentType: 'audio/mp4',
      KindLabel: 'Audio',
      CanPrint: false,
    });
    expect(ClassifyAttachmentForPreview('tasting-notes.mp3', 'audio/mpeg')).toMatchObject({
      Kind: 'audio',
      NormalizedContentType: 'audio/mpeg',
    });
    expect(ClassifyAttachmentForPreview('podcast.ogg', 'audio/ogg')).toMatchObject({
      Kind: 'audio',
      NormalizedContentType: 'audio/ogg',
    });
    expect(ClassifyAttachmentForPreview('studio.flac', 'audio/x-flac')).toMatchObject({
      Kind: 'audio',
      NormalizedContentType: 'audio/flac',
    });

    expect(ResolveAttachmentFileTypeBadge('cellar-tour.mp4')).toEqual({ Label: 'VID', Tone: 'vid' });
    expect(ResolveAttachmentFileTypeBadge('voice-note.wav')).toEqual({ Label: 'AUD', Tone: 'aud' });
    expect(ResolveAttachmentFileTypeBadge('teams-image-1.png')).toEqual({ Label: 'IMG', Tone: 'img' });
    expect(IsSafeVideoMime('video/mp4')).toBe(true);
    expect(IsSafeVideoMime('text/html')).toBe(false);
    expect(IsSafeAudioMime('audio/mpeg')).toBe(true);
    expect(IsSafeAudioMime('application/javascript')).toBe(false);
    expect(DEFAULT_MAX_INLINE_VIDEO_BYTES).toBeGreaterThan(DEFAULT_AUTO_HYDRATE_VIDEO_BYTES);
    expect(DEFAULT_MAX_INLINE_AUDIO_BYTES).toBeGreaterThan(0);
  });

  it('sniffs real raster image magic bytes and strictly rejects SVG/HTML/spoofed payloads', () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00]);
    const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);
    const bmp = new Uint8Array([0x42, 0x4d, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const avif = new Uint8Array([0, 0, 0, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66]);
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const html = new TextEncoder().encode('<!doctype html><script>alert(1)</script>');

    expect(SniffSafeRasterImageMime(png)).toBe('image/png');
    expect(SniffSafeRasterImageMime(jpeg)).toBe('image/jpeg');
    expect(SniffSafeRasterImageMime(gif)).toBe('image/gif');
    expect(SniffSafeRasterImageMime(webp)).toBe('image/webp');
    expect(SniffSafeRasterImageMime(bmp)).toBe('image/bmp');
    expect(SniffSafeRasterImageMime(avif)).toBe('image/avif');
    expect(SniffSafeRasterImageMime(svg)).toBeNull();
    expect(SniffSafeRasterImageMime(html)).toBeNull();
    expect(SniffSafeRasterImageMime(new Uint8Array([0x01, 0x02]))).toBeNull();

    expect(IsSafeRasterImageMime('image/png')).toBe(true);
    expect(IsSafeRasterImageMime('image/svg+xml')).toBe(false);
    expect(IsSafeRasterImageMime('text/html')).toBe(false);
  });

  it('determines thumbnail eligibility accurately for HostedImage, Reference, raster images, and excludes SVG/base64', () => {
    expect(
      IsAttachmentThumbnailEligible({
        FileName: 'teams-image-1.png',
        ContentType: 'application/octet-stream',
        AttachmentKind: 'HostedImage',
      }),
    ).toBe(true);
    expect(
      IsAttachmentThumbnailEligible({
        FileName: 'aging-room.jpg',
        ContentType: 'application/octet-stream',
      }),
    ).toBe(true);
    expect(
      IsAttachmentThumbnailEligible({
        FileName: 'deck.pptx',
        ContentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        AttachmentKind: 'Reference',
        ExternalUrl: 'https://cheesefed.sharepoint.com/sites/icf/deck.pptx',
      }),
    ).toBe(true);
    expect(
      IsAttachmentThumbnailEligible({
        FileName: 'vector-logo.svg',
        ContentType: 'image/svg+xml',
      }),
    ).toBe(false);
    expect(
      IsAttachmentThumbnailEligible({
        FileName: 'already-loaded.png',
        ContentType: 'image/png',
        ContentBase64: 'iVBORw0KGgo=',
      }),
    ).toBe(false);
  });

  it('formats media durations and cycles playback rates deterministically', () => {
    expect(FormatMediaDuration(0)).toBe('0:00');
    expect(FormatMediaDuration(9)).toBe('0:09');
    expect(FormatMediaDuration(84.9)).toBe('1:24');
    expect(FormatMediaDuration(3725)).toBe('1:02:05');
    expect(FormatMediaDuration(NaN)).toBe('--:--');
    expect(FormatMediaDuration(-5)).toBe('--:--');
    expect(FormatMediaDuration(Infinity)).toBe('--:--');

    expect(NextMediaPlaybackRate(1)).toBe(1.5);
    expect(NextMediaPlaybackRate(1.5)).toBe(2);
    expect(NextMediaPlaybackRate(2)).toBe(1);
    expect(NextMediaPlaybackRate(99)).toBe(1);
  });

  it('evicts and revokes object URLs on LRU count/byte limits, prefix clear, and teardown', () => {
    const revoked: string[] = [];
    const cache = new InboxMediaObjectUrlCache({
      MaxEntries: 2,
      MaxTotalBytes: 2048,
      RevokeUrl: (url) => revoked.push(url),
    });

    cache.Set('t1::a', { Url: 'blob:1', ContentType: 'image/png', ByteLength: 800, IsObjectUrl: true });
    cache.Set('t1::b', { Url: 'blob:2', ContentType: 'image/png', ByteLength: 800, IsObjectUrl: true });
    // Promote t1::a so t1::b is LRU
    expect(cache.Get('t1::a')?.Url).toBe('blob:1');
    cache.Set('t2::c', { Url: 'blob:3', ContentType: 'image/png', ByteLength: 800, IsObjectUrl: true });

    expect(cache.Size).toBe(2);
    expect(cache.Has('t1::b')).toBe(false);
    expect(revoked).toEqual(['blob:2']);

    // ClearByPrefix revokes matching thread scope only
    expect(cache.ClearByPrefix('t1::')).toBe(1);
    expect(revoked).toEqual(['blob:2', 'blob:1']);

    // Non-object data URL is never revoked
    cache.Set('t2::data', { Url: 'data:image/png;base64,AA==', ContentType: 'image/png', ByteLength: 10, IsObjectUrl: false });
    cache.Clear();
    expect(cache.Size).toBe(0);
    expect(cache.TotalBytes).toBe(0);
    expect(revoked).toEqual(['blob:2', 'blob:1', 'blob:3']);
  });

  it('coordinates single active media playback across multiple registered tiles', () => {
    const coord = new InboxMediaPlaybackCoordinator();
    const pause1 = vi.fn();
    const pause2 = vi.fn();
    const pausePreview = vi.fn();

    const dispose1 = coord.Register('video-1', pause1);
    coord.Register('audio-1', pause2);
    coord.Register('preview-1', pausePreview);

    coord.NotifyPlay('video-1');
    expect(coord.ActiveKey).toBe('video-1');
    expect(pause1).not.toHaveBeenCalled();
    expect(pause2).toHaveBeenCalledTimes(1);

    coord.NotifyPlay('audio-1');
    expect(coord.ActiveKey).toBe('audio-1');
    expect(pause1).toHaveBeenCalledTimes(1);

    coord.PauseAll();
    expect(coord.ActiveKey).toBeNull();
    expect(pause2).toHaveBeenCalledTimes(2);
    expect(pausePreview).toHaveBeenCalledTimes(3);

    dispose1();
    expect(coord.RegisteredCount).toBe(2);
    coord.Clear();
    expect(coord.RegisteredCount).toBe(0);
  });

  it('rejects individually oversized cache entries and immediately revokes their object URL (H2)', () => {
    const revoked: string[] = [];
    const cache = new InboxMediaObjectUrlCache({
      MaxEntries: 4,
      MaxTotalBytes: 1024,
      RevokeUrl: (url) => revoked.push(url),
    });

    const accepted = cache.Set('huge::1', {
      Url: 'blob:huge-1',
      ContentType: 'video/mp4',
      ByteLength: 2048,
      IsObjectUrl: true,
    });
    expect(accepted).toBe(false);
    expect(cache.Size).toBe(0);
    expect(cache.TotalBytes).toBe(0);
    expect(cache.Has('huge::1')).toBe(false);
    expect(revoked).toEqual(['blob:huge-1']);
  });

  it('pauses a player on disposer teardown and advances playback epoch on NotifyPlay and PauseAll (H3/M1)', () => {
    const coord = new InboxMediaPlaybackCoordinator();
    const pauseSpy = vi.fn();
    const initialEpoch = coord.GetEpoch();
    const dispose = coord.Register('clip-1', pauseSpy);

    coord.NotifyPlay('clip-1');
    expect(coord.GetEpoch()).toBe(initialEpoch + 1);
    coord.PauseAll();
    expect(coord.GetEpoch()).toBe(initialEpoch + 2);

    pauseSpy.mockClear();
    dispose();
    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(coord.RegisteredCount).toBe(0);
  });

  it('prioritizes explicit audio MIME types over ambiguous .webm/.mp4 extensions (M5)', () => {
    const audioWebm = ClassifyAttachmentForPreview('voice.webm', 'audio/webm');
    expect(audioWebm.Kind).toBe('audio');
    expect(audioWebm.NormalizedContentType).toBe('audio/webm');
    expect(ResolveAttachmentFileTypeBadge('voice.webm', 'audio/webm').Label).toBe('AUD');

    const audioMp4 = ClassifyAttachmentForPreview('recording.mp4', 'audio/mp4');
    expect(audioMp4.Kind).toBe('audio');
    expect(audioMp4.NormalizedContentType).toBe('audio/mp4');
    expect(ResolveAttachmentFileTypeBadge('recording.mp4', 'audio/mp4').Label).toBe('AUD');

    // Extension-only fallback still routes video containers to video
    const videoWebm = ClassifyAttachmentForPreview('demo.webm', 'application/octet-stream');
    expect(videoWebm.Kind).toBe('video');
    expect(videoWebm.NormalizedContentType).toBe('video/webm');
  });

  it('protects actively playing keys from LRU eviction, notifies OnEvict, and enforces budget with protected entries (R2-M1)', () => {
    const revoked: string[] = [];
    const evictedKeys: string[] = [];
    const activeKey = 't1::playing';
    const cache = new InboxMediaObjectUrlCache({
      MaxEntries: 2,
      MaxTotalBytes: 2048,
      RevokeUrl: (url) => revoked.push(url),
      IsProtected: (key) => key === activeKey,
      OnEvict: (key) => evictedKeys.push(key),
    });

    expect(cache.Set(activeKey, { Url: 'blob:active', ContentType: 'audio/mpeg', ByteLength: 1000, IsObjectUrl: true })).toBe(true);
    expect(cache.Set('t1::idle', { Url: 'blob:idle', ContentType: 'audio/mpeg', ByteLength: 900, IsObjectUrl: true })).toBe(true);
    // Adding a third entry evicts idle (not active) and calls OnEvict
    expect(cache.Set('t1::new', { Url: 'blob:new', ContentType: 'audio/mpeg', ByteLength: 900, IsObjectUrl: true })).toBe(true);
    expect(cache.Has(activeKey)).toBe(true);
    expect(cache.Has('t1::idle')).toBe(false);
    expect(evictedKeys).toEqual(['t1::idle']);
    expect(revoked).toEqual(['blob:idle']);

    // An entry that cannot fit alongside the protected active entry is rejected & revoked
    expect(cache.Set('t1::too-big-with-active', { Url: 'blob:reject', ContentType: 'audio/mpeg', ByteLength: 1500, IsObjectUrl: true })).toBe(false);
    expect(cache.Has(activeKey)).toBe(true);
    expect(revoked).toEqual(['blob:idle', 'blob:reject']);
  });
});
