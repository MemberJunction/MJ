/**
 * @fileoverview Live background effects (blur / virtual background) for a PRE-JOIN camera preview.
 *
 * The Green Room preview camera is a plain `MediaStreamTrack` owned by the host's preview controller —
 * there is no room and no published `LocalVideoTrack` yet. {@link LiveKitPreviewBackgroundEffects} wraps
 * that raw track in a user-provided `LocalVideoTrack`, runs {@link ApplyBackgroundEffect} on it, and hands
 * back a `MediaStream` carrying the processed output for the preview `<video>`.
 *
 * Ownership rules (why teardown never calls `LocalVideoTrack.stop()`): `Track.stop()` stops the underlying
 * `MediaStreamTrack` even for user-provided tracks, which would kill the host's camera. Teardown therefore
 * only calls `stopProcessor(false)`, which destroys the processor (MediaPipe segmenter, WebGL context,
 * processed output track) and removes the hidden processor `<video>` element, leaving the camera live for
 * whoever opened it.
 *
 * @module @memberjunction/livekit-room-core
 */

import { LocalVideoTrack } from 'livekit-client';
import { ApplyBackgroundEffect } from './livekit-effects';
import type { LiveKitBackgroundEffect } from './types';

/** Outcome of {@link ILiveKitPreviewBackgroundEffects.Apply}. */
export type LiveKitPreviewEffectStatus =
  /** No effect requested (or no camera): show the raw camera. */
  | 'none'
  /** The effect is live; render {@link LiveKitPreviewEffectResult.Stream}. */
  | 'applied'
  /** The browser/SDK cannot run background processors (no WebGL2, no insertable streams, headless test). */
  | 'unsupported'
  /** A newer request arrived before this one ran; ignore the result. */
  | 'superseded';

/** Result of applying a preview background effect. */
export interface LiveKitPreviewEffectResult {
  /** Processed stream to render when {@link Status} is `'applied'`; otherwise `null` (render the raw camera). */
  Stream: MediaStream | null;
  /** What happened. */
  Status: LiveKitPreviewEffectStatus;
}

/** Framework-agnostic contract for applying background effects to a pre-join camera preview. */
export interface ILiveKitPreviewBackgroundEffects {
  /**
   * Applies `effect` to `rawTrack` (the preview's live camera track) and resolves with the stream to render.
   * Passing `null` for `rawTrack` (camera off) or `{ Kind: 'none' }` releases any active processor.
   * Calls are serialized; an older call that has not started yet resolves `'superseded'`.
   */
  Apply(rawTrack: MediaStreamTrack | null, effect: LiveKitBackgroundEffect): Promise<LiveKitPreviewEffectResult>;
  /** Stops any active processor and releases MediaPipe/WebGL resources. The camera track itself is left running. */
  Dispose(): Promise<void>;
}

/** Minimal surface of a `LocalVideoTrack` that the preview effects pipeline needs (injectable for tests). */
export interface LiveKitPreviewEffectTrack {
  /** The processed track when a processor is active, else the raw camera track. */
  readonly mediaStreamTrack: MediaStreamTrack;
  /** Stops the active processor; `keepElement = false` also removes the hidden processor element. */
  stopProcessor(keepElement?: boolean): Promise<void>;
}

/** Dependencies for {@link LiveKitPreviewBackgroundEffects}. */
export interface LiveKitPreviewBackgroundEffectsOptions<TTrack extends LiveKitPreviewEffectTrack> {
  /** Wraps the raw preview camera track (must NOT take ownership of it). */
  CreateTrack: (rawTrack: MediaStreamTrack) => TTrack;
  /** Applies or clears the effect on the wrapper; resolves `false` when unsupported. */
  ApplyEffect: (track: TTrack, effect: LiveKitBackgroundEffect) => Promise<boolean>;
}

/**
 * Applies live background effects to a pre-join camera preview track. See the module docs for ownership rules.
 *
 * @example
 * const effects = LiveKitPreviewBackgroundEffects.Create();
 * const result = await effects.Apply(cameraStream.getVideoTracks()[0], { Kind: 'blur' });
 * video.srcObject = result.Stream ?? cameraStream;
 * // later
 * await effects.Dispose();
 */
export class LiveKitPreviewBackgroundEffects<TTrack extends LiveKitPreviewEffectTrack = LocalVideoTrack>
  implements ILiveKitPreviewBackgroundEffects
{
  private wrapper: TTrack | null = null;
  private wrappedRaw: MediaStreamTrack | null = null;
  private outputStream: MediaStream | null = null;
  private queue: Promise<void> = Promise.resolve();
  private latestTicket = 0;
  private disposed = false;

  public constructor(private readonly options: LiveKitPreviewBackgroundEffectsOptions<TTrack>) {}

  /** Creates the production pipeline backed by `livekit-client` + `@livekit/track-processors`. */
  public static Create(): LiveKitPreviewBackgroundEffects<LocalVideoTrack> {
    return new LiveKitPreviewBackgroundEffects<LocalVideoTrack>({
      // userProvidedTrack = true: the SDK must never re-acquire or manage the host's camera track.
      CreateTrack: (rawTrack) => new LocalVideoTrack(rawTrack, undefined, true),
      ApplyEffect: ApplyBackgroundEffect,
    });
  }

  /** {@inheritDoc ILiveKitPreviewBackgroundEffects.Apply} */
  public Apply(rawTrack: MediaStreamTrack | null, effect: LiveKitBackgroundEffect): Promise<LiveKitPreviewEffectResult> {
    const ticket = ++this.latestTicket;
    const run = this.queue.then(() => this.applyNow(ticket, rawTrack, effect));
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** {@inheritDoc ILiveKitPreviewBackgroundEffects.Dispose} */
  public Dispose(): Promise<void> {
    this.disposed = true;
    this.latestTicket++;
    const run = this.queue.then(() => this.releaseWrapper());
    this.queue = run;
    return run;
  }

  private async applyNow(
    ticket: number,
    rawTrack: MediaStreamTrack | null,
    effect: LiveKitBackgroundEffect,
  ): Promise<LiveKitPreviewEffectResult> {
    if (this.disposed || ticket !== this.latestTicket) {
      return { Stream: null, Status: 'superseded' };
    }
    if (!rawTrack || rawTrack.readyState === 'ended' || effect.Kind === 'none') {
      await this.releaseWrapper();
      return { Stream: null, Status: 'none' };
    }
    const track = await this.ensureWrapper(rawTrack);
    const applied = await this.safeApply(track, effect);
    if (!applied) {
      await this.releaseWrapper();
      return { Stream: null, Status: 'unsupported' };
    }
    return { Stream: this.resolveOutputStream(track), Status: 'applied' };
  }

  private async ensureWrapper(rawTrack: MediaStreamTrack): Promise<TTrack> {
    if (this.wrapper && this.wrappedRaw === rawTrack) {
      return this.wrapper;
    }
    await this.releaseWrapper();
    const track = this.options.CreateTrack(rawTrack);
    this.wrapper = track;
    this.wrappedRaw = rawTrack;
    return track;
  }

  private async safeApply(track: TTrack, effect: LiveKitBackgroundEffect): Promise<boolean> {
    try {
      return await this.options.ApplyEffect(track, effect);
    } catch {
      return false;
    }
  }

  /** Reuses the output `MediaStream` while the processed track is unchanged so the `<video>` is not re-bound. */
  private resolveOutputStream(track: TTrack): MediaStream | null {
    const processed = track.mediaStreamTrack;
    if (!processed || processed === this.wrappedRaw) {
      // Processor reported success but produced no separate output track: render the raw camera.
      return null;
    }
    const current = this.outputStream?.getVideoTracks()[0];
    if (this.outputStream && current === processed) {
      return this.outputStream;
    }
    if (typeof MediaStream === 'undefined') {
      return null;
    }
    this.outputStream = new MediaStream([processed]);
    return this.outputStream;
  }

  private async releaseWrapper(): Promise<void> {
    const track = this.wrapper;
    this.wrapper = null;
    this.wrappedRaw = null;
    this.outputStream = null;
    if (!track) {
      return;
    }
    try {
      // Never track.stop(): Track.stop() stops the host-owned camera MediaStreamTrack too.
      await track.stopProcessor(false);
    } catch {
      // Processor already gone (or never initialized) — nothing left to release.
    }
  }
}
