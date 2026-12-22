import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { FrameSampler, ScaleToMaxDimension, type FrameSamplerOptions, type SampledFrame } from '../media/frameSampler';
import { FakeMediaStream, FakeTrack } from './helpers/realtime-fakes';
import { FAKE_FRAME_BASE64, InstallFakeDom, type FakeDom } from './helpers/fake-dom';

describe('FrameSampler', () => {
    let dom: FakeDom;
    let stream: FakeMediaStream;
    let track: FakeTrack;
    let frames: SampledFrame[];

    function start(options: Partial<FrameSamplerOptions> = {}): FrameSampler {
        const sampler = new FrameSampler(stream, { Rate: 1, OnFrame: (frame) => frames.push(frame), ...options });
        sampler.Start();
        dom.Videos.at(-1)?.SetFrameSize(1280, 720);
        return sampler;
    }

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-10-05T12:00:00Z'));
        dom = InstallFakeDom();
        track = new FakeTrack();
        stream = new FakeMediaStream([track]);
        frames = [];
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    describe('rate', () => {
        it('Rate 1 gives one frame a second', () => {
            start({ Rate: 1 });
            vi.advanceTimersByTime(3000);
            expect(frames).toHaveLength(3);
        });

        it('Rate 5 gives five frames a second: there is no 1 fps ceiling', () => {
            start({ Rate: 5 });
            vi.advanceTimersByTime(1000);
            expect(frames).toHaveLength(5);
        });

        it('an absent or invalid rate means one frame a second', () => {
            start({ Rate: Number.NaN });
            vi.advanceTimersByTime(2000);
            expect(frames).toHaveLength(2);
        });
    });

    describe('frames', () => {
        it('carries the image, its format, its size and when it was taken', () => {
            start();
            vi.advanceTimersByTime(1000);
            expect(frames[0]).toEqual({
                Data: FAKE_FRAME_BASE64,
                MimeType: 'image/jpeg',
                Width: 1280,
                Height: 720,
                TimestampMs: new Date('2026-10-05T12:00:01Z').getTime(),
            });
        });

        it('encodes as JPEG at quality 0.8 by default, or as the caller asks', () => {
            start();
            vi.advanceTimersByTime(1000);
            start({ MimeType: 'image/png', Quality: 0.5 });
            vi.advanceTimersByTime(1000);
            expect(dom.Canvases[0].Encodes[0]).toEqual({ MimeType: 'image/jpeg', Quality: 0.8 });
            expect(dom.Canvases[1].Encodes[0]).toEqual({ MimeType: 'image/png', Quality: 0.5 });
        });

        it('takes no frame until the video has one to draw', () => {
            const sampler = new FrameSampler(stream, { Rate: 1, OnFrame: (frame) => frames.push(frame) });
            sampler.Start();
            vi.advanceTimersByTime(2000);
            expect(frames).toHaveLength(0);

            dom.Videos[0].SetFrameSize(640, 480);
            vi.advanceTimersByTime(1000);
            expect(frames).toHaveLength(1);
        });

        it('plays the stream in a muted, inline video', () => {
            start();
            expect(dom.Videos[0]).toMatchObject({ muted: true, playsInline: true, srcObject: stream, Paused: false });
        });
    });

    describe('MaxDimension', () => {
        it('encodes at the stream size when no cap is set', () => {
            start();
            vi.advanceTimersByTime(1000);
            expect(dom.Canvases[0].Draws[0]).toEqual({ Width: 1280, Height: 720 });
        });

        it('caps the longer side and keeps the aspect ratio', () => {
            start({ MaxDimension: 640 });
            vi.advanceTimersByTime(1000);
            expect(dom.Canvases[0].Draws[0]).toEqual({ Width: 640, Height: 360 });
            expect(frames[0]).toMatchObject({ Width: 640, Height: 360 });
        });

        it('never enlarges a smaller frame', () => {
            start({ MaxDimension: 4096 });
            vi.advanceTimersByTime(1000);
            expect(dom.Canvases[0].Draws[0]).toEqual({ Width: 1280, Height: 720 });
        });
    });

    describe('MaxFrameBytes', () => {
        function stubEncodedSize(
            canvas: FakeDom['Canvases'][number],
            sizeFor: (info: { Width: number; Height: number; MimeType: string; Quality: number | undefined }) => number
        ): void {
            const orig = canvas.toDataURL.bind(canvas);
            canvas.toDataURL = (mimeType: string, quality?: number): string => {
                orig(mimeType, quality);
                const size = sizeFor({ Width: canvas.width, Height: canvas.height, MimeType: mimeType, Quality: quality });
                return `data:${mimeType};base64,${'A'.repeat(size)}`;
            };
        }

        it('fast path: emits immediately with one draw and encode when within budget or unbounded', () => {
            start({ MaxFrameBytes: 100 });
            vi.advanceTimersByTime(1000);
            expect(frames).toHaveLength(1);
            expect(dom.Canvases[0].Draws).toHaveLength(1);
            expect(dom.Canvases[0].Encodes).toHaveLength(1);

            start({ MaxFrameBytes: () => undefined });
            vi.advanceTimersByTime(1000);
            expect(dom.Canvases[1].Draws).toHaveLength(1);
            expect(dom.Canvases[1].Encodes).toHaveLength(1);

            start({ MaxFrameBytes: 0 });
            vi.advanceTimersByTime(1000);
            expect(dom.Canvases[2].Draws).toHaveLength(1);
            expect(dom.Canvases[2].Encodes).toHaveLength(1);
        });

        it('steps down JPEG quality (0.8 -> 0.6 -> 0.45) before downscaling dimensions', () => {
            start({ MaxFrameBytes: 500 });
            const canvas = dom.Canvases[0];
            stubEncodedSize(canvas, ({ Quality }) => {
                if (Quality === 0.8) return 900;
                if (Quality === 0.6) return 650;
                return 420;
            });
            vi.advanceTimersByTime(1000);
            expect(frames).toHaveLength(1);
            expect(frames[0]).toMatchObject({ Width: 1280, Height: 720 });
            expect(frames[0].Data).toHaveLength(420);
            expect(canvas.Draws).toHaveLength(1);
            expect(canvas.Encodes.map((e) => e.Quality)).toEqual([0.8, 0.6, 0.45]);
        });

        it('skips quality steps >= the starting JPEG quality', () => {
            start({ Quality: 0.55, MaxFrameBytes: 500 });
            const canvas = dom.Canvases[0];
            stubEncodedSize(canvas, ({ Quality }) => (Quality === 0.55 ? 800 : 400));
            vi.advanceTimersByTime(1000);
            expect(frames).toHaveLength(1);
            expect(canvas.Encodes.map((e) => e.Quality)).toEqual([0.55, 0.45]);
        });

        it('downscales dimensions by 0.75 after JPEG quality steps when still over budget', () => {
            start({ MaxFrameBytes: 500 });
            const canvas = dom.Canvases[0];
            stubEncodedSize(canvas, ({ Width }) => (Width <= 960 ? 450 : 900));
            vi.advanceTimersByTime(1000);
            expect(frames).toHaveLength(1);
            expect(frames[0]).toMatchObject({ Width: 960, Height: 540 });
            expect(frames[0].Data).toHaveLength(450);
            expect(canvas.Encodes.map((e) => e.Quality)).toEqual([0.8, 0.6, 0.45, 0.45]);
            expect(canvas.Draws).toEqual([
                { Width: 1280, Height: 720 },
                { Width: 960, Height: 540 },
            ]);
        });

        it('for PNG, skips quality step-down and downscales dimensions directly', () => {
            start({ MimeType: 'image/png', Quality: 0.8, MaxFrameBytes: 500 });
            const canvas = dom.Canvases[0];
            stubEncodedSize(canvas, ({ Width }) => (Width <= 960 ? 350 : 800));
            vi.advanceTimersByTime(1000);
            expect(frames).toHaveLength(1);
            expect(frames[0]).toMatchObject({ MimeType: 'image/png', Width: 960, Height: 540 });
            expect(canvas.Draws).toEqual([
                { Width: 1280, Height: 720 },
                { Width: 960, Height: 540 },
            ]);
            expect(canvas.Encodes).toHaveLength(2);
        });

        it('stops at the 320 px longer-side floor and emits nothing when still oversized', () => {
            start({ MaxFrameBytes: 100 });
            const canvas = dom.Canvases[0];
            stubEncodedSize(canvas, () => 500);
            vi.advanceTimersByTime(1000);
            expect(frames).toHaveLength(0);
            const lastDraw = canvas.Draws.at(-1);
            expect(lastDraw).toEqual({ Width: 320, Height: 180 });
        });

        it('reads a dynamic MaxFrameBytes getter on every tick', () => {
            let limit = 1000;
            start({ MaxFrameBytes: () => limit });
            const canvas = dom.Canvases[0];
            stubEncodedSize(canvas, ({ Width }) => (Width <= 960 ? 400 : 800));

            vi.advanceTimersByTime(1000);
            expect(frames[0]).toMatchObject({ Width: 1280, Height: 720 });

            limit = 500;
            vi.advanceTimersByTime(1000);
            expect(frames[1]).toMatchObject({ Width: 960, Height: 540 });
        });
    });

    describe('Start and Stop', () => {
        it('Stop ends the frames and releases the elements, but leaves the stream running', () => {
            const sampler = start();
            vi.advanceTimersByTime(1000);
            sampler.Stop();
            vi.advanceTimersByTime(3000);

            expect(frames).toHaveLength(1);
            expect(sampler.IsRunning).toBe(false);
            expect(dom.Videos[0]).toMatchObject({ srcObject: null, Paused: true });
            expect(dom.Canvases[0]).toMatchObject({ width: 0, height: 0 });
            expect(track.Stopped).toBe(false);
        });

        it('a second Start while running keeps one timer', () => {
            const sampler = start();
            expect(sampler.Start()).toBe(true);
            vi.advanceTimersByTime(2000);
            expect(frames).toHaveLength(2);
            expect(dom.Videos).toHaveLength(1);
        });

        it('without a DOM, Start returns false, warns, and no frames come', () => {
            vi.unstubAllGlobals();
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
            const sampler = new FrameSampler(stream, { Rate: 1, OnFrame: (frame) => frames.push(frame) });

            expect(sampler.Start()).toBe(false);
            vi.advanceTimersByTime(2000);
            expect(frames).toHaveLength(0);
            expect(sampler.IsRunning).toBe(false);
            expect(warn).toHaveBeenCalledTimes(1);
            warn.mockRestore();
        });

        it('CaptureNow emits one frame immediately while running and returns false when stopped', () => {
            const sampler = new FrameSampler(stream, { Rate: 1 / 3, OnFrame: (frame) => frames.push(frame) });
            expect(sampler.CaptureNow()).toBe(false);
            expect(frames).toHaveLength(0);

            expect(sampler.Start()).toBe(true);
            dom.Videos.at(-1)?.SetFrameSize(1280, 720);
            expect(sampler.CaptureNow()).toBe(true);
            expect(frames).toHaveLength(1);

            sampler.Stop();
            expect(sampler.CaptureNow()).toBe(false);
            expect(frames).toHaveLength(1);
        });
    });
});

describe('ScaleToMaxDimension', () => {
    it('scales by the longer side, in either orientation', () => {
        expect(ScaleToMaxDimension({ Width: 3840, Height: 2160 }, 1280)).toEqual({ Width: 1280, Height: 720 });
        expect(ScaleToMaxDimension({ Width: 720, Height: 1280 }, 640)).toEqual({ Width: 360, Height: 640 });
    });

    it('leaves the size alone with no cap, a non-positive cap, or a frame already within it', () => {
        expect(ScaleToMaxDimension({ Width: 800, Height: 600 })).toEqual({ Width: 800, Height: 600 });
        expect(ScaleToMaxDimension({ Width: 800, Height: 600 }, 0)).toEqual({ Width: 800, Height: 600 });
        expect(ScaleToMaxDimension({ Width: 800, Height: 600 }, 800)).toEqual({ Width: 800, Height: 600 });
    });

    it('never returns a side below one pixel', () => {
        expect(ScaleToMaxDimension({ Width: 10000, Height: 1 }, 100)).toEqual({ Width: 100, Height: 1 });
    });
});
