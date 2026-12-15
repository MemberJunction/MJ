/**
 * @fileoverview Local WebAudio RMS muted-speech detector. Monitors the local microphone track while
 * muted (`stopMicTrackOnMute: false` keeps the capture alive) and notifies the UI when sustained vocal
 * RMS energy is detected so the user sees `'You appear to be speaking — press Space to unmute'`.
 *
 * @module @memberjunction/livekit-room-core
 */

/** Default normalized RMS amplitude threshold (`0..1`) distinguishing active speech from background noise. */
export const DEFAULT_MUTED_SPEECH_RMS_THRESHOLD = 0.035; // ~-29 dBFS speech floor above ambient room noise

/** Number of consecutive frames above threshold required before surfacing the muted-speech prompt. */
export const DEFAULT_MUTED_SPEECH_HOLD_FRAMES = 3; // Avoid triggering on transient keyboard clicks or taps

/** Minimum interval in milliseconds between repeated muted-speech notifications while muted. */
export const DEFAULT_MUTED_SPEECH_COOLDOWN_MS = 8000; // Prevent repetitive toast/banner flicker during continuous speech

/** Polling interval in milliseconds for WebAudio `AnalyserNode` time-domain sampling. */
export const DEFAULT_MUTED_SPEECH_POLL_MS = 60; // ~16 Hz sampling matches 3-frame (~180ms) vocal onset detection

/** Canonical user-facing alert shown when speaking into a muted microphone. */
export const MUTED_SPEECH_ALERT_MESSAGE = 'You appear to be speaking — press Space to unmute';

/** Options configuring {@link MutedSpeechDetector}. */
export interface MutedSpeechDetectorOptions {
  /** RMS threshold in `0..1` above which speech is suspected (default: {@link DEFAULT_MUTED_SPEECH_RMS_THRESHOLD}). */
  Threshold?: number;
  /** Consecutive above-threshold frames required to trigger (default: {@link DEFAULT_MUTED_SPEECH_HOLD_FRAMES}). */
  HoldFrames?: number;
  /** Cooldown in milliseconds between triggers while muted (default: {@link DEFAULT_MUTED_SPEECH_COOLDOWN_MS}). */
  CooldownMs?: number;
  /** Poll interval in milliseconds for live WebAudio sampling (default: {@link DEFAULT_MUTED_SPEECH_POLL_MS}). */
  PollIntervalMs?: number;
  /** Callback fired when muted speech is detected or cleared. */
  OnMutedSpeechChange: (speaking: boolean, rms: number) => void;
}

const ANALYSER_FFT_SIZE = 512; // 512-sample time-domain window (~10.6ms at 48kHz) balances latency and stability

/**
 * Computes root-mean-square (`0..1`) energy over normalized `[-1, 1]` floating-point PCM samples.
 */
export function ComputeRmsLevel(samples: Float32Array | readonly number[]): number {
  if (samples.length === 0) {
    return 0;
  }
  let sumSquares = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    sumSquares += s * s;
  }
  return Math.sqrt(sumSquares / samples.length);
}

/**
 * Monitors local microphone RMS energy while muted and emits a muted-speech alert without transmitting
 * audio over WebRTC. Works with WebAudio `AnalyserNode` in browsers and accepts direct RMS / PCM samples
 * for deterministic headless unit tests.
 */
export class MutedSpeechDetector {
  private readonly threshold: number;
  private readonly holdFrames: number;
  private readonly cooldownMs: number;
  private readonly pollIntervalMs: number;
  private readonly onMutedSpeechChange: (speaking: boolean, rms: number) => void;

  private isMuted = false;
  private speakingAlertActive = false;
  private consecutiveFrames = 0;
  private lastTriggerMs = -Infinity;

  private audioContext: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private sampleBuffer: Float32Array<ArrayBuffer> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private attachedTrackId: string | null = null;

  constructor(options: MutedSpeechDetectorOptions) {
    this.threshold = options.Threshold ?? DEFAULT_MUTED_SPEECH_RMS_THRESHOLD;
    this.holdFrames = Math.max(1, options.HoldFrames ?? DEFAULT_MUTED_SPEECH_HOLD_FRAMES);
    this.cooldownMs = options.CooldownMs ?? DEFAULT_MUTED_SPEECH_COOLDOWN_MS;
    this.pollIntervalMs = options.PollIntervalMs ?? DEFAULT_MUTED_SPEECH_POLL_MS;
    this.onMutedSpeechChange = options.OnMutedSpeechChange;
  }

  /** Whether the detector currently considers the microphone muted. */
  public get IsMuted(): boolean {
    return this.isMuted;
  }

  /** Whether a muted-speech alert is currently active. */
  public get IsAlertActive(): boolean {
    return this.speakingAlertActive;
  }

  /** Updates the mute state; unmuting immediately clears any active muted-speech alert. */
  public SetMuted(muted: boolean): void {
    this.isMuted = muted;
    if (!muted) {
      this.ResetAlert();
    }
  }

  /** Clears the active muted-speech alert and resets consecutive frame counters. */
  public ResetAlert(): void {
    this.consecutiveFrames = 0;
    if (this.speakingAlertActive) {
      this.speakingAlertActive = false;
      this.onMutedSpeechChange(false, 0);
    }
  }

  /**
   * Attaches the detector to a live `MediaStreamTrack` using WebAudio `AudioContext` + `AnalyserNode`.
   * Gracefully no-ops in environments without WebAudio (`AudioContext` / `MediaStream`).
   */
  public AttachTrack(track: MediaStreamTrack | null): void {
    if (!track) {
      this.Detach();
      return;
    }
    if (this.attachedTrackId === track.id && this.pollTimer !== null) {
      return;
    }
    this.Detach();
    if (typeof AudioContext === 'undefined' || typeof MediaStream === 'undefined') {
      return;
    }
    try {
      const ctx = new AudioContext();
      const stream = new MediaStream([track]);
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = ANALYSER_FFT_SIZE;
      source.connect(analyser);

      this.audioContext = ctx;
      this.sourceNode = source;
      this.analyser = analyser;
      this.sampleBuffer = new Float32Array(new ArrayBuffer(analyser.fftSize * Float32Array.BYTES_PER_ELEMENT));
      this.attachedTrackId = track.id;
      this.pollTimer = setInterval(() => this.sampleAnalyser(), this.pollIntervalMs);
    } catch {
      this.Detach();
    }
  }

  /** Detaches any active WebAudio graph and stops polling. */
  public Detach(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.sourceNode?.disconnect();
    this.sourceNode = null;
    this.analyser?.disconnect();
    this.analyser = null;
    this.sampleBuffer = null;
    this.attachedTrackId = null;
    if (this.audioContext && this.audioContext.state !== 'closed') {
      void this.audioContext.close().catch(() => undefined);
    }
    this.audioContext = null;
  }

  /** Releases WebAudio resources and clears any active alert. */
  public Dispose(): void {
    this.Detach();
    this.ResetAlert();
  }

  /** Evaluates a PCM sample buffer directly and updates muted-speech alert state. */
  public EvaluateSamples(samples: Float32Array | readonly number[], nowMs = Date.now()): boolean {
    return this.EvaluateRms(ComputeRmsLevel(samples), nowMs);
  }

  /**
   * Evaluates a scalar RMS energy reading (`0..1`) and fires `OnMutedSpeechChange(true, rms)` when
   * sustained speech occurs while muted.
   */
  public EvaluateRms(rms: number, nowMs = Date.now()): boolean {
    if (!this.isMuted) {
      this.consecutiveFrames = 0;
      return false;
    }
    if (rms >= this.threshold) {
      this.consecutiveFrames++;
      if (this.consecutiveFrames >= this.holdFrames && !this.speakingAlertActive && nowMs - this.lastTriggerMs >= this.cooldownMs) {
        this.speakingAlertActive = true;
        this.lastTriggerMs = nowMs;
        this.onMutedSpeechChange(true, rms);
        return true;
      }
      return false;
    }
    this.consecutiveFrames = 0;
    return false;
  }

  private sampleAnalyser(): void {
    if (!this.analyser || !this.sampleBuffer || !this.isMuted) {
      return;
    }
    this.analyser.getFloatTimeDomainData(this.sampleBuffer);
    this.EvaluateSamples(this.sampleBuffer);
  }
}
