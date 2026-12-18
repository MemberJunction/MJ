import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { LiveKitPreviewBackgroundEffects, type LiveKitPreviewEffectTrack } from '../livekit-preview-effects';
import { IsSvgDataUrl, ResolveBackgroundImageForProcessing } from '../livekit-effects';
import type { LiveKitBackgroundEffect } from '../types';

/** Minimal MediaStream stand-in for the node test environment. */
class FakeMediaStream {
  public constructor(private readonly tracks: MediaStreamTrack[]) {}
  public getVideoTracks(): MediaStreamTrack[] {
    return this.tracks;
  }
}

function makeRawTrack(id: string): MediaStreamTrack {
  const track = { id, kind: 'video', readyState: 'live' as MediaStreamTrackState, stop: vi.fn() };
  return track as Partial<MediaStreamTrack> as MediaStreamTrack;
}

/** Fake LocalVideoTrack: processed output appears once an effect is applied, disappears on stopProcessor. */
class FakePreviewTrack implements LiveKitPreviewEffectTrack {
  public Processed: MediaStreamTrack | null = null;
  public readonly StopProcessor = vi.fn(async (_keepElement?: boolean) => {
    this.Processed = null;
  });
  public constructor(public readonly Raw: MediaStreamTrack) {}
  public get mediaStreamTrack(): MediaStreamTrack {
    return this.Processed ?? this.Raw;
  }
  public stopProcessor(keepElement?: boolean): Promise<void> {
    return this.StopProcessor(keepElement);
  }
}

function makePipeline(supported = true) {
  const created: FakePreviewTrack[] = [];
  const applyEffect = vi.fn(async (track: FakePreviewTrack, effect: LiveKitBackgroundEffect) => {
    if (!supported) {
      return false;
    }
    if (effect.Kind === 'none') {
      await track.stopProcessor();
      return true;
    }
    // Same processed output track across mode switches, like BackgroundProcessorWrapper.switchTo.
    track.Processed ??= makeRawTrack(`${track.Raw.id}-processed`);
    return true;
  });
  const pipeline = new LiveKitPreviewBackgroundEffects<FakePreviewTrack>({
    CreateTrack: (raw) => {
      const t = new FakePreviewTrack(raw);
      created.push(t);
      return t;
    },
    ApplyEffect: applyEffect,
  });
  return { pipeline, created, applyEffect };
}

describe('LiveKitPreviewBackgroundEffects', () => {
  beforeEach(() => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('applies blur to the raw preview track and returns the processed stream', async () => {
    const { pipeline, created, applyEffect } = makePipeline();
    const raw = makeRawTrack('cam-1');
    const result = await pipeline.Apply(raw, { Kind: 'blur' });

    expect(result.Status).toBe('applied');
    expect(result.Stream?.getVideoTracks()[0]?.id).toBe('cam-1-processed');
    expect(created).toHaveLength(1);
    expect(created[0].Raw).toBe(raw);
    expect(applyEffect).toHaveBeenCalledWith(created[0], { Kind: 'blur' });
  });

  it('switches None ↔ Blur ↔ Virtual BG on the same wrapper and reuses the output stream', async () => {
    const { pipeline, created } = makePipeline();
    const raw = makeRawTrack('cam-1');
    const blur = await pipeline.Apply(raw, { Kind: 'blur' });
    const image = await pipeline.Apply(raw, { Kind: 'image', ImageUrl: 'https://cdn.example/bg.png' });

    expect(created).toHaveLength(1);
    expect(image.Status).toBe('applied');
    expect(image.Stream).toBe(blur.Stream);

    const none = await pipeline.Apply(raw, { Kind: 'none' });
    expect(none).toEqual({ Stream: null, Status: 'none' });
    expect(created[0].StopProcessor).toHaveBeenCalledWith(false);
    expect(raw.stop).not.toHaveBeenCalled();
  });

  it('re-wraps on camera switch and releases the previous processor without stopping either camera', async () => {
    const { pipeline, created } = makePipeline();
    const camA = makeRawTrack('cam-a');
    const camB = makeRawTrack('cam-b');
    await pipeline.Apply(camA, { Kind: 'blur' });
    const result = await pipeline.Apply(camB, { Kind: 'blur' });

    expect(created).toHaveLength(2);
    expect(created[0].StopProcessor).toHaveBeenCalledWith(false);
    expect(result.Stream?.getVideoTracks()[0]?.id).toBe('cam-b-processed');
    expect(camA.stop).not.toHaveBeenCalled();
    expect(camB.stop).not.toHaveBeenCalled();
  });

  it('releases the processor when the camera turns off (null track)', async () => {
    const { pipeline, created } = makePipeline();
    await pipeline.Apply(makeRawTrack('cam-1'), { Kind: 'blur' });
    const result = await pipeline.Apply(null, { Kind: 'blur' });

    expect(result).toEqual({ Stream: null, Status: 'none' });
    expect(created[0].StopProcessor).toHaveBeenCalledWith(false);
  });

  it('degrades to unsupported (raw camera) when processors cannot run, and when ApplyEffect throws', async () => {
    const unsupported = makePipeline(false);
    const result = await unsupported.pipeline.Apply(makeRawTrack('cam-1'), { Kind: 'blur' });
    expect(result).toEqual({ Stream: null, Status: 'unsupported' });
    expect(unsupported.created[0].StopProcessor).toHaveBeenCalledWith(false);

    const throwing = new LiveKitPreviewBackgroundEffects<FakePreviewTrack>({
      CreateTrack: (raw) => new FakePreviewTrack(raw),
      ApplyEffect: async () => {
        throw new Error('WebGL2 unavailable');
      },
    });
    expect(await throwing.Apply(makeRawTrack('cam-2'), { Kind: 'image', ImageUrl: 'x.png' })).toEqual({
      Stream: null,
      Status: 'unsupported',
    });
  });

  it('serializes rapid requests: older queued requests resolve superseded and only the latest runs', async () => {
    const { pipeline, applyEffect } = makePipeline();
    const raw = makeRawTrack('cam-1');
    const first = pipeline.Apply(raw, { Kind: 'blur' });
    const second = pipeline.Apply(raw, { Kind: 'image', ImageUrl: 'a.png' });
    const third = pipeline.Apply(raw, { Kind: 'image', ImageUrl: 'b.png' });

    expect((await first).Status).toBe('superseded');
    expect((await second).Status).toBe('superseded');
    expect((await third).Status).toBe('applied');
    expect(applyEffect).toHaveBeenCalledTimes(1);
    expect(applyEffect).toHaveBeenCalledWith(expect.anything(), { Kind: 'image', ImageUrl: 'b.png' });
  });

  it('Dispose stops the processor once and makes later Apply calls no-ops', async () => {
    const { pipeline, created, applyEffect } = makePipeline();
    await pipeline.Apply(makeRawTrack('cam-1'), { Kind: 'blur' });
    await pipeline.Dispose();

    expect(created[0].StopProcessor).toHaveBeenCalledTimes(1);
    expect((await pipeline.Apply(makeRawTrack('cam-2'), { Kind: 'blur' })).Status).toBe('superseded');
    expect(applyEffect).toHaveBeenCalledTimes(1);
  });
});

describe('ResolveBackgroundImageForProcessing', () => {
  it('passes raster URLs through untouched', async () => {
    expect(await ResolveBackgroundImageForProcessing('https://cdn.example/bg.jpg')).toBe('https://cdn.example/bg.jpg');
    expect(await ResolveBackgroundImageForProcessing('data:image/png;base64,AAAA')).toBe('data:image/png;base64,AAAA');
  });

  it('detects SVG data URIs and falls back to the original URL when no DOM is available', async () => {
    const svg = "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg'/>";
    expect(IsSvgDataUrl(svg)).toBe(true);
    expect(IsSvgDataUrl('https://cdn.example/bg.svg')).toBe(false);
    expect(await ResolveBackgroundImageForProcessing(svg)).toBe(svg);
  });

  it('rasterizes SVG data URIs to a PNG data URL through a canvas', async () => {
    const drawImage = vi.fn();
    const toDataURL = vi.fn(() => 'data:image/png;base64,RASTER');
    const canvas = { width: 0, height: 0, getContext: vi.fn(() => ({ drawImage })), toDataURL };
    class FakeImage {
      public naturalWidth = 1280;
      public naturalHeight = 720;
      public onload: (() => void) | null = null;
      public onerror: (() => void) | null = null;
      public set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal('document', { createElement: vi.fn(() => canvas) });
    vi.stubGlobal('Image', FakeImage);
    try {
      const svg = "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='1280' height='720' data-test='raster'/>";
      expect(await ResolveBackgroundImageForProcessing(svg)).toBe('data:image/png;base64,RASTER');
      expect(canvas.width).toBe(1280);
      expect(canvas.height).toBe(720);
      expect(toDataURL).toHaveBeenCalledWith('image/png');
      // Cached: a second resolve does not redraw.
      expect(await ResolveBackgroundImageForProcessing(svg)).toBe('data:image/png;base64,RASTER');
      expect(drawImage).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
