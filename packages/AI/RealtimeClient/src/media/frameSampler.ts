/**
 * @fileoverview FRAME SAMPLER: takes still frames from any `MediaStream` at the rate the caller asks
 * for, and returns each as a base64 JPEG or PNG.
 *
 * The rate is the caller's: pass the rate the inbound video track negotiated
 * (`BaseRealtimeClient.InboundVideoRate`). The sampler applies no ceiling of its own, so the stream itself
 * can run at its native frame rate (a smooth self-view) while the model receives only the frames it can
 * take. An absent or invalid rate means one frame per second, like every pacer in this package
 * ({@link NominalVideoFrameIntervalMs}).
 *
 * Frames are drawn from a hidden `<video>` onto a `<canvas>`. Without a DOM (Node, SSR) the sampler emits
 * nothing, and {@link FrameSampler.Start} says so by returning `false`.
 *
 * @module @memberjunction/ai-realtime-client/media
 */

import { ScaleRealtimeVideoFrame } from '@memberjunction/ai';
import { NominalVideoFrameIntervalMs } from './videoPacing';

/** Image formats a frame can be encoded as. */
export type SampledFrameMimeType = 'image/jpeg' | 'image/png';

/** A width and height in pixels. */
export interface FrameSize {
    Width: number;
    Height: number;
}

/** One frame taken from the stream. */
export interface SampledFrame {
    /** The encoded image, base64 (no `data:` prefix). */
    Data: string;
    MimeType: SampledFrameMimeType;
    /** The encoded image's width in pixels, after any {@link FrameSamplerOptions.MaxDimension} scaling. */
    Width: number;
    /** The encoded image's height in pixels, after any scaling. */
    Height: number;
    /** Epoch milliseconds when the frame was taken. */
    TimestampMs: number;
}

export interface FrameSamplerOptions {
    /**
     * Frames per second. Pass the rate the inbound video track negotiated; there is no ceiling. An
     * absent, zero, negative or non-finite rate means one frame per second.
     */
    Rate: number;
    /** Defaults to `'image/jpeg'`. */
    MimeType?: SampledFrameMimeType;
    /** JPEG quality from 0 to 1. Defaults to 0.8. Ignored for PNG. */
    Quality?: number;
    /**
     * Caps the longer side of each frame, in pixels, keeping the aspect ratio. A smaller frame is never
     * enlarged. Defaults to no cap: frames are encoded at the stream's own size.
     */
    MaxDimension?: number;
    /**
     * Maximum base64 payload bytes per emitted frame, or a getter read on each tick so limits negotiated
     * after capture starts (such as WebRTC SCTP message sizes) apply immediately. An `undefined` or
     * non-positive value means no byte cap. When exceeded, JPEG quality steps down first, then dimensions
     * step down to a 320 px longer-side floor; frames that still exceed the cap at that floor are skipped.
     */
    MaxFrameBytes?: number | (() => number | undefined);
    /** Receives each frame. */
    OnFrame: (frame: SampledFrame) => void;
}

/** JPEG quality when the caller doesn't set one. */
const DEFAULT_JPEG_QUALITY = 0.8;
/** Adaptive JPEG quality ladder tried before downscaling dimensions to fit `MaxFrameBytes`. */
const JPEG_QUALITY_STEPS: readonly number[] = [0.6, 0.45];
/** Multiplicative dimension step applied when quality reduction alone exceeds `MaxFrameBytes`. */
const FRAME_DOWNSCALE_FACTOR = 0.75;
/** Minimum longer-side pixel floor below which adaptive downscaling stops to keep content legible. */
const MIN_ADAPTIVE_MAX_DIMENSION = 320;
/** Upper bound on adaptive downscale passes so encoding stays bounded on unexpected frame sizes. */
const MAX_DOWNSCALE_STEPS = 12;

/**
 * The size a frame is encoded at: its own size, or scaled down so the longer side is at most
 * `maxDimension` pixels. Never enlarges, and never returns a side smaller than 1. The math is
 * `@memberjunction/ai`'s `ScaleRealtimeVideoFrame`, shared with the meeting bot.
 *
 * @param size The frame's own size.
 * @param maxDimension The cap on the longer side; `undefined` or a non-positive value means no cap.
 */
export function ScaleToMaxDimension(size: FrameSize, maxDimension?: number): FrameSize {
    return ScaleRealtimeVideoFrame(size, maxDimension);
}

/**
 * Samples still frames from a `MediaStream`. The caller owns the stream: {@link FrameSampler.Stop}
 * releases the sampler's elements and timer but never stops the stream's tracks.
 */
export class FrameSampler {
    private readonly intervalMs: number;
    private timer: ReturnType<typeof setInterval> | null = null;
    private video: HTMLVideoElement | null = null;
    private canvas: HTMLCanvasElement | null = null;

    /**
     * @param stream The stream to sample. Its first video track is drawn.
     * @param options Rate, format, size cap and the frame callback.
     */
    constructor(
        private readonly stream: MediaStream,
        private readonly options: FrameSamplerOptions
    ) {
        this.intervalMs = NominalVideoFrameIntervalMs(options.Rate);
    }

    /** The stream being sampled. */
    public get Stream(): MediaStream {
        return this.stream;
    }

    /** Whether the sampler is taking frames. */
    public get IsRunning(): boolean {
        return this.timer !== null;
    }

    /**
     * Starts taking frames. Calling it while running does nothing.
     *
     * @returns `false` when there is no DOM to draw frames in, so no frames will come.
     */
    public Start(): boolean {
        if (this.timer) {
            return true;
        }
        if (!this.createElements()) {
            console.warn('[FrameSampler] No DOM to draw frames in, or element creation failed: this sampler emits no frames.');
            return false;
        }
        this.timer = setInterval(() => this.sampleFrame(), this.intervalMs);
        return true;
    }

    /** Stops taking frames and releases the elements. The stream's tracks keep running. */
    public Stop(): void {
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
        }
        if (this.video) {
            this.video.pause();
            this.video.srcObject = null;
            this.video = null;
        }
        if (this.canvas) {
            // A zero-size canvas lets the browser free the backing store now rather than at collection.
            this.canvas.width = 0;
            this.canvas.height = 0;
            this.canvas = null;
        }
    }

    private createElements(): boolean {
        if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
            return false;
        }
        try {
            const video = document.createElement('video');
            video.muted = true;
            video.playsInline = true;
            video.srcObject = this.stream;
            void video.play().catch(() => {
                // Autoplay can wait for a user gesture; frames start once the video plays.
            });
            this.video = video;
            this.canvas = document.createElement('canvas');
            return true;
        } catch (err) {
            console.error('[FrameSampler] Failed to create the video and canvas elements:', err);
            this.Stop();
            return false;
        }
    }

    /**
     * Immediately draws, encodes, and emits one frame through `OnFrame` without waiting for the
     * next scheduled interval tick. Only runs while the sampler is started.
     *
     * @returns `true` if a frame was emitted; `false` if stopped, no frame is ready, or it exceeded `MaxFrameBytes`.
     */
    public CaptureNow(): boolean {
        if (!this.timer) {
            return false;
        }
        return this.sampleFrame();
    }

    /** Draws and encodes the current frame. Skips the tick until the video has a frame to draw. */
    private sampleFrame(): boolean {
        const video = this.video;
        const canvas = this.canvas;
        if (!video || !canvas || video.videoWidth <= 0 || video.videoHeight <= 0) {
            return false;
        }
        const context = canvas.getContext('2d');
        if (!context) {
            return false;
        }
        const initialSize = ScaleToMaxDimension({ Width: video.videoWidth, Height: video.videoHeight }, this.options.MaxDimension);
        const mimeType = this.options.MimeType ?? 'image/jpeg';
        const initialQuality = this.options.Quality ?? DEFAULT_JPEG_QUALITY;
        const data = this.drawAndEncode(video, canvas, context, initialSize, mimeType, initialQuality);
        if (data.length === 0) {
            return false;
        }
        const fitted = this.fitFrameToByteLimit(video, canvas, context, initialSize, data, mimeType, initialQuality);
        if (!fitted) {
            return false;
        }
        this.options.OnFrame({
            Data: fitted.Data,
            MimeType: mimeType,
            Width: fitted.Size.Width,
            Height: fitted.Size.Height,
            TimestampMs: Date.now(),
        });
        return true;
    }

    private resolveMaxFrameBytes(): number | undefined {
        const raw = typeof this.options.MaxFrameBytes === 'function' ? this.options.MaxFrameBytes() : this.options.MaxFrameBytes;
        return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : undefined;
    }

    private drawAndEncode(
        video: HTMLVideoElement,
        canvas: HTMLCanvasElement,
        context: CanvasRenderingContext2D,
        size: FrameSize,
        mimeType: SampledFrameMimeType,
        quality: number
    ): string {
        if (canvas.width !== size.Width) {
            canvas.width = size.Width;
        }
        if (canvas.height !== size.Height) {
            canvas.height = size.Height;
        }
        context.drawImage(video, 0, 0, size.Width, size.Height);
        return this.encodeCanvas(canvas, mimeType, quality);
    }

    private encodeCanvas(canvas: HTMLCanvasElement, mimeType: SampledFrameMimeType, quality: number): string {
        const dataUrl = canvas.toDataURL(mimeType, quality);
        const commaIdx = dataUrl.indexOf(',');
        return commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : '';
    }

    private fitFrameToByteLimit(
        video: HTMLVideoElement,
        canvas: HTMLCanvasElement,
        context: CanvasRenderingContext2D,
        initialSize: FrameSize,
        initialData: string,
        mimeType: SampledFrameMimeType,
        initialQuality: number
    ): { Data: string; Size: FrameSize } | null {
        const maxBytes = this.resolveMaxFrameBytes();
        if (maxBytes === undefined || initialData.length <= maxBytes) {
            return { Data: initialData, Size: initialSize };
        }
        let quality = initialQuality;
        if (mimeType === 'image/jpeg') {
            for (const step of JPEG_QUALITY_STEPS) {
                if (step >= initialQuality) {
                    continue;
                }
                quality = step;
                const candidate = this.encodeCanvas(canvas, mimeType, quality);
                if (candidate.length > 0 && candidate.length <= maxBytes) {
                    return { Data: candidate, Size: initialSize };
                }
            }
        }
        return this.downscaleToByteLimit(video, canvas, context, initialSize, mimeType, quality, maxBytes);
    }

    private downscaleToByteLimit(
        video: HTMLVideoElement,
        canvas: HTMLCanvasElement,
        context: CanvasRenderingContext2D,
        initialSize: FrameSize,
        mimeType: SampledFrameMimeType,
        quality: number,
        maxBytes: number
    ): { Data: string; Size: FrameSize } | null {
        let currentSize = initialSize;
        for (let step = 0; step < MAX_DOWNSCALE_STEPS; step++) {
            const longestSide = Math.max(currentSize.Width, currentSize.Height);
            if (longestSide <= MIN_ADAPTIVE_MAX_DIMENSION) {
                return null;
            }
            const nextMax = Math.max(MIN_ADAPTIVE_MAX_DIMENSION, Math.floor(longestSide * FRAME_DOWNSCALE_FACTOR));
            const nextSize = ScaleToMaxDimension(currentSize, nextMax);
            if (nextSize.Width === currentSize.Width && nextSize.Height === currentSize.Height) {
                return null;
            }
            currentSize = nextSize;
            const candidate = this.drawAndEncode(video, canvas, context, currentSize, mimeType, quality);
            if (candidate.length > 0 && candidate.length <= maxBytes) {
                return { Data: candidate, Size: currentSize };
            }
        }
        return null;
    }
}
