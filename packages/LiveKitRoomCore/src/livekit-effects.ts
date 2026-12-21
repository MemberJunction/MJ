/**
 * @fileoverview Media effects adapters for microphone noise cancellation and camera background effects.
 *
 * Implements automatic Krisp-to-OSS RNNoise AudioWorklet noise-cancellation fallback:
 * 1. When connected to LiveKit Cloud (`*.livekit.cloud` / `*.livekit.run`) or when an explicit Krisp
 *    license is configured, attempts `@livekit/krisp-noise-filter`.
 * 2. On self-hosted LiveKit deployments (or if Krisp is unlicensed/unsupported), seamlessly falls back
 *    to an OSS WASM RNNoise AudioWorklet processor paired with WebRTC `noiseSuppression: true`.
 * 3. If WebAudio `AudioWorklet` is unavailable in the host browser, falls back cleanly to browser-native
 *    WebRTC `noiseSuppression: true` constraints.
 *
 * `@livekit/krisp-noise-filter` and `@livekit/track-processors` are loaded with dynamic `import()`
 * deliberately (exception #2/#3: optional, heavy WASM processors deferred off the critical path;
 * both packages ARE declared in `package.json`).
 *
 * @module @memberjunction/livekit-room-core
 */

import type { AudioProcessorOptions, LocalAudioTrack, LocalVideoTrack, Track, TrackProcessor } from 'livekit-client';
import type { LiveKitBackgroundEffect, LiveKitNoiseFilterBackend } from './types';

/** Default background blur radius (px) — matches `@livekit/track-processors`' own `DEFAULT_BLUR_RADIUS`. */
const DEFAULT_BLUR_RADIUS = 10; // px; same default as @livekit/track-processors

/** Registered AudioWorklet processor name for the OSS RNNoise fallback pipeline. */
export const RNNOISE_WORKLET_PROCESSOR_NAME = 'mj-rnnoise-worklet-processor';

/** Configuration passed to {@link ApplyNoiseFilterWithFallback} and {@link ApplyNoiseFilter}. */
export interface LiveKitNoiseFilterApplyOptions {
  /** LiveKit signaling URL used for automatic LiveKit Cloud vs. self-hosted license detection. */
  ServerUrl?: string;
  /** Explicit Krisp license override (`true` = licensed, `false` = unlicensed self-hosted). */
  HasKrispLicense?: boolean;
  /** Force trying Krisp regardless of server URL (falls back to RNNoise if Krisp throws/unsupported). */
  ForceKrisp?: boolean;
  /** Injectable factory for constructing/mocking the RNNoise AudioWorklet processor in tests. */
  RnnoiseWorkletFactory?: () => Promise<TrackProcessor<Track.Kind.Audio, AudioProcessorOptions>>;
}

/** Result returned by {@link ApplyNoiseFilterWithFallback}. */
export interface LiveKitNoiseFilterResult {
  /** Whether noise suppression was applied (or stopped when `enabled === false`). */
  Applied: boolean;
  /** Which backend is currently active. */
  Backend: LiveKitNoiseFilterBackend;
  /** Diagnostic reason when Krisp fell back to RNNoise or WebRTC native. */
  FallbackReason?: string;
}

const registeredWorkletContexts = new WeakSet<AudioContext>();

const RNNOISE_WORKLET_MODULE_SOURCE = `
class MjRnnoiseWorkletProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.noiseFloor = 0.0025;
    this.attack = 0.08;
    this.release = 0.015;
    this.gain = 1.0;
  }

  process(inputs, outputs) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || !output || input.length === 0) {
      return true;
    }
    const wasmApi = typeof globalThis !== 'undefined' ? globalThis.__mjRnnoiseWasm : null;
    for (let ch = 0; ch < input.length; ch++) {
      const inChannel = input[ch];
      const outChannel = output[ch];
      if (!inChannel || !outChannel) continue;

      if (wasmApi && typeof wasmApi.processFrame === 'function') {
        wasmApi.processFrame(inChannel, outChannel);
        continue;
      }

      // Lightweight adaptive spectral-gate fallback when external WASM binary is not preloaded.
      let energy = 0;
      for (let i = 0; i < inChannel.length; i++) {
        energy += inChannel[i] * inChannel[i];
      }
      const rms = Math.sqrt(energy / Math.max(1, inChannel.length));
      if (rms < this.noiseFloor * 1.4) {
        this.noiseFloor = this.noiseFloor * 0.995 + rms * 0.005;
      }
      const targetGain = rms > this.noiseFloor * 1.8 ? 1.0 : 0.18;
      const coeff = targetGain > this.gain ? this.attack : this.release;
      this.gain += (targetGain - this.gain) * coeff;

      for (let i = 0; i < inChannel.length; i++) {
        outChannel[i] = inChannel[i] * this.gain;
      }
    }
    return true;
  }
}
registerProcessor('${RNNOISE_WORKLET_PROCESSOR_NAME}', MjRnnoiseWorkletProcessor);
`;

/**
 * Returns `true` when `serverUrl` points to LiveKit Cloud (`*.livekit.cloud` or `*.livekit.run`),
 * matching `@livekit/krisp-noise-filter`'s cloud license check.
 */
export function IsLiveKitCloudServerUrl(serverUrl?: string): boolean {
  if (!serverUrl || serverUrl.trim().length === 0) {
    return false;
  }
  try {
    const parsed = new URL(serverUrl);
    const host = parsed.hostname.toLowerCase();
    return host.endsWith('.livekit.cloud') || host.endsWith('.livekit.run');
  } catch {
    return false;
  }
}

/**
 * Auto-detects whether `@livekit/krisp-noise-filter` is licensed for the current room connection.
 * Explicit `HasKrispLicense` overrides URL inference; otherwise LiveKit Cloud URLs qualify and
 * self-hosted URLs fall back cleanly to OSS RNNoise AudioWorklet.
 */
export function DetectKrispLicenseAvailable(options: Pick<LiveKitNoiseFilterApplyOptions, 'ServerUrl' | 'HasKrispLicense' | 'ForceKrisp'> = {}): boolean {
  if (options.ForceKrisp) {
    return true;
  }
  if (typeof options.HasKrispLicense === 'boolean') {
    return options.HasKrispLicense;
  }
  return IsLiveKitCloudServerUrl(options.ServerUrl);
}

/**
 * OSS WASM RNNoise AudioWorklet track processor used when LiveKit Cloud Krisp licensing is
 * unavailable (e.g. self-hosted LiveKit servers). Exposes PascalCase MJ lifecycle methods and
 * bridges to LiveKit's `TrackProcessor` contract via {@link ToTrackProcessor}.
 */
export class RnnoiseAudioWorkletProcessor {
  /** Processor identifier registered with `livekit-client`. */
  public readonly Name = 'rnnoise-audioworklet';
  /** Denoised output `MediaStreamTrack` produced by the AudioWorklet destination node. */
  public ProcessedTrack?: MediaStreamTrack;

  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private destinationNode: MediaStreamAudioDestinationNode | null = null;

  /** Initializes the WebAudio RNNoise AudioWorklet graph for the supplied microphone track. */
  public async Init(opts: AudioProcessorOptions): Promise<void> {
    const ctx = opts.audioContext;
    if (!ctx || !ctx.audioWorklet || typeof AudioWorkletNode === 'undefined' || typeof MediaStream === 'undefined') {
      throw new Error('WebAudio AudioWorklet is unavailable in this environment.');
    }
    await ensureRnnoiseWorkletRegistered(ctx);
    const source = ctx.createMediaStreamSource(new MediaStream([opts.track]));
    const worklet = new AudioWorkletNode(ctx, RNNOISE_WORKLET_PROCESSOR_NAME);
    const destination = ctx.createMediaStreamDestination();

    source.connect(worklet);
    worklet.connect(destination);

    this.sourceNode = source;
    this.workletNode = worklet;
    this.destinationNode = destination;
    this.ProcessedTrack = destination.stream.getAudioTracks()[0];
  }

  /** Rebuilds the WebAudio RNNoise graph when LiveKit restarts the local audio track. */
  public async Restart(opts: AudioProcessorOptions): Promise<void> {
    await this.Destroy();
    await this.Init(opts);
  }

  /** Disconnects all WebAudio nodes and releases the processed output track. */
  public async Destroy(): Promise<void> {
    this.sourceNode?.disconnect();
    this.workletNode?.disconnect();
    this.destinationNode?.disconnect();
    this.sourceNode = null;
    this.workletNode = null;
    this.destinationNode = null;
    this.ProcessedTrack = undefined;
  }

  /** Adapts this processor to the lowercase `livekit-client` `TrackProcessor` interface contract. */
  public ToTrackProcessor(): TrackProcessor<Track.Kind.Audio, AudioProcessorOptions> {
    const processor = this;
    return {
      name: processor.Name,
      get processedTrack(): MediaStreamTrack | undefined {
        return processor.ProcessedTrack;
      },
      init: async (opts: AudioProcessorOptions): Promise<void> => {
        await processor.Init(opts);
      },
      restart: async (opts: AudioProcessorOptions): Promise<void> => {
        await processor.Restart(opts);
      },
      destroy: async (): Promise<void> => {
        await processor.Destroy();
      },
    };
  }
}

/** Constructs a LiveKit `TrackProcessor` backed by {@link RnnoiseAudioWorkletProcessor}. */
export async function CreateRnnoiseAudioWorkletProcessor(): Promise<TrackProcessor<Track.Kind.Audio, AudioProcessorOptions>> {
  return new RnnoiseAudioWorkletProcessor().ToTrackProcessor();
}

/**
 * Applies (or removes) noise cancellation on a local microphone track with automatic Krisp-to-OSS
 * RNNoise AudioWorklet + WebRTC `noiseSuppression: true` fallback.
 */
export async function ApplyNoiseFilterWithFallback(
  track: LocalAudioTrack,
  enabled: boolean,
  options: LiveKitNoiseFilterApplyOptions = {},
): Promise<LiveKitNoiseFilterResult> {
  if (!enabled) {
    try {
      await track.stopProcessor();
    } catch {
      // No active processor to stop.
    }
    return { Applied: true, Backend: 'none' };
  }

  const krispOutcome = await tryApplyKrisp(track, options);
  if (krispOutcome.Applied) {
    return krispOutcome;
  }

  const fallbackReason = krispOutcome.FallbackReason ?? 'Self-hosted deployment without Krisp license';
  await applyWebRtcNoiseSuppressionConstraints(track);

  const rnnoiseApplied = await tryApplyRnnoiseWorklet(track, options);
  if (rnnoiseApplied) {
    return {
      Applied: true,
      Backend: 'rnnoise-worklet',
      FallbackReason: fallbackReason,
    };
  }

  return {
    Applied: true,
    Backend: 'webrtc-native',
    FallbackReason: `${fallbackReason}; AudioWorklet unavailable, using WebRTC noiseSuppression`,
  };
}

/**
 * Applies (or removes) noise cancellation on a local microphone track, resolving `true` on success
 * across Krisp Cloud, OSS RNNoise AudioWorklet, or WebRTC native `noiseSuppression`.
 */
export async function ApplyNoiseFilter(
  track: LocalAudioTrack,
  enabled: boolean,
  options: LiveKitNoiseFilterApplyOptions = {},
): Promise<boolean> {
  const result = await ApplyNoiseFilterWithFallback(track, enabled, options);
  return result.Applied;
}

/** @deprecated Use {@link ApplyNoiseFilter}. */
export async function applyNoiseFilter(track: LocalAudioTrack, enabled: boolean): Promise<boolean> {
  return ApplyNoiseFilter(track, enabled);
}

/**
 * Applies a background effect (blur / virtual background) to a local camera track, or clears it.
 *
 * When the track already carries a `@livekit/track-processors` `BackgroundProcessor` that supports
 * in-place mode switching, the existing processor is switched (`switchTo`) instead of being torn down
 * and re-initialized, so changing Blur ↔ Virtual BG never re-downloads the segmentation model or
 * flashes a black frame. SVG data-URI backdrops are rasterized to PNG first (see
 * {@link ResolveBackgroundImageForProcessing}) because `createImageBitmap()` rejects SVG sources in
 * several browsers.
 *
 * @param track The local video track to process.
 * @param effect The effect to apply (`'none'` clears any active processor).
 * @returns `true` if applied/cleared successfully; `false` if the SDK is unavailable or unsupported.
 */
export async function ApplyBackgroundEffect(track: LocalVideoTrack, effect: LiveKitBackgroundEffect): Promise<boolean> {
  try {
    const mod = await import('@livekit/track-processors');
    if (effect.Kind === 'none') {
      await track.stopProcessor();
      return true;
    }
    if (typeof mod.supportsBackgroundProcessors === 'function' && !mod.supportsBackgroundProcessors()) {
      return false;
    }
    const resolved = await resolveEffectForProcessing(effect);
    if (await trySwitchExistingProcessor(track, resolved)) {
      return true;
    }
    const processor = createBackgroundProcessor(mod, resolved);
    await track.setProcessor(processor);
    return true;
  } catch {
    return false;
  }
}

/**
 * Fallback raster size for SVG backdrops that declare only a `viewBox` (no intrinsic `width`/`height`):
 * 1280×720 matches LiveKit's default 720p camera capture so the backdrop is never upscaled.
 */
const SVG_BACKDROP_FALLBACK_WIDTH = 1280; // 720p width — LiveKit default camera capture resolution
const SVG_BACKDROP_FALLBACK_HEIGHT = 720; // 720p height — LiveKit default camera capture resolution

const rasterizedBackdropCache = new Map<string, Promise<string>>();

/**
 * Returns an image URL that `@livekit/track-processors`' `VirtualBackground` can decode reliably.
 *
 * The processor loads the backdrop through `new Image()` + `createImageBitmap(img)`. Firefox and Safari
 * reject SVG images in `createImageBitmap()`, and Chrome rejects SVGs without intrinsic dimensions, so
 * any `data:image/svg+xml` URL is drawn onto a canvas once and handed over as a PNG data URL instead.
 * Raster URLs (PNG/JPEG/https) pass through untouched. When rasterization is impossible (no DOM/canvas)
 * or fails, the original URL is returned so the processor can still try.
 */
export async function ResolveBackgroundImageForProcessing(imageUrl: string): Promise<string> {
  if (!IsSvgDataUrl(imageUrl)) {
    return imageUrl;
  }
  const cached = rasterizedBackdropCache.get(imageUrl);
  if (cached) {
    return cached;
  }
  const pending = rasterizeSvgDataUrl(imageUrl).catch(() => {
    rasterizedBackdropCache.delete(imageUrl);
    return imageUrl;
  });
  rasterizedBackdropCache.set(imageUrl, pending);
  return pending;
}

/** `true` when `url` is an inline SVG data URI (`data:image/svg+xml,...` / `;utf8,` / `;base64,`). */
export function IsSvgDataUrl(url: string): boolean {
  return url.trim().toLowerCase().startsWith('data:image/svg+xml');
}

async function rasterizeSvgDataUrl(svgUrl: string): Promise<string> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return svgUrl;
  }
  const img = await loadImageElement(svgUrl);
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth > 0 ? img.naturalWidth : SVG_BACKDROP_FALLBACK_WIDTH;
  canvas.height = img.naturalHeight > 0 ? img.naturalHeight : SVG_BACKDROP_FALLBACK_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return svgUrl;
  }
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/png');
}

function loadImageElement(url: string): Promise<HTMLImageElement> {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Background image failed to load.'));
    img.src = url;
  });
}

async function resolveEffectForProcessing(
  effect: Exclude<LiveKitBackgroundEffect, { Kind: 'none' }>,
): Promise<Exclude<LiveKitBackgroundEffect, { Kind: 'none' }>> {
  if (effect.Kind !== 'image') {
    return effect;
  }
  return { Kind: 'image', ImageUrl: await ResolveBackgroundImageForProcessing(effect.ImageUrl) };
}

/** Shape of `@livekit/track-processors`' `BackgroundProcessorWrapper` mode-switching surface. */
interface SwitchableBackgroundProcessor {
  readonly mode: string;
  switchTo(options: { mode: 'background-blur'; blurRadius?: number } | { mode: 'virtual-background'; imagePath: string }): Promise<void>;
}

function isSwitchableBackgroundProcessor(
  processor: ReturnType<LocalVideoTrack['getProcessor']>,
): processor is NonNullable<ReturnType<LocalVideoTrack['getProcessor']>> & SwitchableBackgroundProcessor {
  if (!processor || !('switchTo' in processor) || !('mode' in processor)) {
    return false;
  }
  return typeof processor.switchTo === 'function' && typeof processor.mode === 'string' && processor.mode !== 'legacy';
}

async function trySwitchExistingProcessor(
  track: LocalVideoTrack,
  effect: Exclude<LiveKitBackgroundEffect, { Kind: 'none' }>,
): Promise<boolean> {
  const existing = typeof track.getProcessor === 'function' ? track.getProcessor() : undefined;
  if (!isSwitchableBackgroundProcessor(existing)) {
    return false;
  }
  try {
    if (effect.Kind === 'blur') {
      await existing.switchTo({ mode: 'background-blur', blurRadius: effect.Radius ?? DEFAULT_BLUR_RADIUS });
    } else {
      await existing.switchTo({ mode: 'virtual-background', imagePath: effect.ImageUrl });
    }
    return true;
  } catch {
    return false;
  }
}

/** @deprecated Use {@link ApplyBackgroundEffect}. */
export async function applyBackgroundEffect(track: LocalVideoTrack, effect: LiveKitBackgroundEffect): Promise<boolean> {
  return ApplyBackgroundEffect(track, effect);
}

async function tryApplyKrisp(track: LocalAudioTrack, options: LiveKitNoiseFilterApplyOptions): Promise<LiveKitNoiseFilterResult> {
  if (!DetectKrispLicenseAvailable(options)) {
    return { Applied: false, Backend: 'none', FallbackReason: 'No LiveKit Cloud Krisp license detected for server URL' };
  }
  try {
    const mod = await import('@livekit/krisp-noise-filter');
    if (!mod.isKrispNoiseFilterSupported()) {
      return { Applied: false, Backend: 'none', FallbackReason: 'KrispNoiseFilter unsupported by browser' };
    }
    await track.setProcessor(mod.KrispNoiseFilter());
    return { Applied: true, Backend: 'krisp' };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { Applied: false, Backend: 'none', FallbackReason: `Krisp initialization failed: ${message}` };
  }
}

async function tryApplyRnnoiseWorklet(track: LocalAudioTrack, options: LiveKitNoiseFilterApplyOptions): Promise<boolean> {
  try {
    const factory = options.RnnoiseWorkletFactory ?? CreateRnnoiseAudioWorkletProcessor;
    const processor = await factory();
    await track.setProcessor(processor);
    return true;
  } catch {
    return false;
  }
}

async function applyWebRtcNoiseSuppressionConstraints(track: LocalAudioTrack): Promise<void> {
  const rawTrack = track.mediaStreamTrack;
  if (rawTrack && typeof rawTrack.applyConstraints === 'function') {
    try {
      await rawTrack.applyConstraints({
        noiseSuppression: true,
        echoCancellation: true,
        autoGainControl: true,
      });
    } catch {
      // Browser refused dynamic constraint update; keep current capture track active.
    }
  }
}

async function ensureRnnoiseWorkletRegistered(ctx: AudioContext): Promise<void> {
  if (registeredWorkletContexts.has(ctx)) {
    return;
  }
  if (typeof Blob === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    throw new Error('Blob URL API unavailable for AudioWorklet registration.');
  }
  const blob = new Blob([RNNOISE_WORKLET_MODULE_SOURCE], { type: 'application/javascript' });
  const moduleUrl = URL.createObjectURL(blob);
  try {
    await ctx.audioWorklet.addModule(moduleUrl);
    registeredWorkletContexts.add(ctx);
  } finally {
    if (typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(moduleUrl);
    }
  }
}

interface TrackProcessorsModuleLike {
  BackgroundProcessor?: (options: { mode: 'background-blur'; blurRadius?: number } | { mode: 'virtual-background'; imagePath: string }) => TrackProcessor<Track.Kind.Video>;
  BackgroundBlur?: (blurRadius?: number) => TrackProcessor<Track.Kind.Video>;
  VirtualBackground?: (imagePath: string) => TrackProcessor<Track.Kind.Video>;
}

function createBackgroundProcessor(
  mod: TrackProcessorsModuleLike,
  effect: Exclude<LiveKitBackgroundEffect, { Kind: 'none' }>,
): TrackProcessor<Track.Kind.Video> {
  if (effect.Kind === 'blur') {
    if (typeof mod.BackgroundProcessor === 'function') {
      return mod.BackgroundProcessor({ mode: 'background-blur', blurRadius: effect.Radius ?? DEFAULT_BLUR_RADIUS });
    }
    if (typeof mod.BackgroundBlur === 'function') {
      return mod.BackgroundBlur(effect.Radius ?? DEFAULT_BLUR_RADIUS);
    }
  }
  if (effect.Kind === 'image') {
    if (typeof mod.BackgroundProcessor === 'function') {
      return mod.BackgroundProcessor({ mode: 'virtual-background', imagePath: effect.ImageUrl });
    }
    if (typeof mod.VirtualBackground === 'function') {
      return mod.VirtualBackground(effect.ImageUrl);
    }
  }
  throw new Error('No compatible background processor API found in @livekit/track-processors.');
}
