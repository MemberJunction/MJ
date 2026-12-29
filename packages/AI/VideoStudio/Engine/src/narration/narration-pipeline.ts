/**
 * @fileoverview Narration synthesis and timeline-fitting pipeline for Video Studio (§8, §5.1).
 *
 * Resolves a provider-pinned TTS model, substitutes `{BindingKey}` placeholders from
 * caller-supplied display text, synthesizes each narration line with word-level timestamps,
 * stores clips via {@link StoreFile}, fits the storyboard timeline to measured speech durations,
 * and generates WebVTT captions when enabled.
 *
 * @module @memberjunction/video-studio
 */

import { createHash } from 'node:crypto';
import { type AIAPIKey, type AICredentialScope, DeriveWordTimings, SpeechResult } from '@memberjunction/ai';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { AITextToSpeechRunner } from '@memberjunction/ai-prompts';
import { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    NarrationLine,
    NarrationWordTiming,
    VideoGenerationSpec,
} from '@memberjunction/video-studio-core';
import { IsTerminalStorageError, StoreFile, VerifyDurableStorageAvailable } from '../storage.js';
import {
    FormatNarrationStemDescription,
    FormatNarrationStemFileName,
    type CachedNarrationStem,
    type NarrationStemCache,
} from './narration-stem-cache.js';

export type { CachedNarrationStem, NarrationStemCache };
import { BuildWebVtt } from './captions.js';
import {
    FilmDurationBounds,
    FitTimelineToNarration,
    NarrationIssue,
} from './narration-timeline.js';
import {
    MapWordTimingsToDisplay,
    NormalizeNarrationText,
    ParsePronunciationNotes,
    type NormalizedNarrationText,
    type PronunciationRule,
} from './pronunciation.js';

/** Default output format requested from TTS drivers (128 kbps MP3 at 44.1 kHz). */
export const NARRATION_OUTPUT_FORMAT = 'mp3_44100_128';

/** Bitrate in bits per second for `mp3_44100_128` fallback duration estimation. */
const MP3_128_KBPS_BITS_PER_SECOND = 128_000;

/** Regex matching `{BindingKey}` placeholders inside narration line text. */
const NARRATION_PLACEHOLDER_REGEX = /\{([^{}]+)\}/g;

/** Default speaking rate multiplier used when `NarrationOptions.Speed` is omitted. */
export const DEFAULT_NARRATION_SPEED = 1; // Normal 1.0x speaking rate for stem digest calculation

/**
 * Canonical input tuple hashed by {@link ComputeNarrationStemDigest} for content-addressed speech stem reuse.
 */
export interface NarrationStemDigestInput {
    /** Spoken or display text sent to TTS. */
    Text: string;
    /** Target TTS voice identifier (`Audio.Narration.VoiceID`). */
    VoiceID: string;
    /** Optional TTS provider identifier (e.g. `'ElevenLabs'`, `'OpenAI'`). */
    Provider?: string;
    /** Optional pronunciation rules/notes or rewritten spoken form affecting audio synthesis. */
    Pronunciation?: string;
    /** Optional speaking speed multiplier (defaults to `1`). */
    Speed?: number;
    /** Optional audio output format (defaults to {@link NARRATION_OUTPUT_FORMAT}). */
    OutputFormat?: string;
}

/**
 * Simple per-instance in-memory {@link NarrationStemCache} implementation backed by a `Map`.
 */
export class InMemoryNarrationStemCache implements NarrationStemCache {
    private readonly entries = new Map<string, CachedNarrationStem>();

    public Get(digest: string): CachedNarrationStem | undefined {
        const hit = this.entries.get(digest);
        if (!hit) {
            return undefined;
        }
        return {
            ...hit,
            Data: Buffer.from(hit.Data),
            ...(hit.WordTimings ? { WordTimings: structuredClone(hit.WordTimings) } : {}),
        };
    }

    public Set(digest: string, stem: CachedNarrationStem): void {
        this.entries.set(digest, {
            ...stem,
            Data: Buffer.from(stem.Data),
            ...(stem.WordTimings ? { WordTimings: structuredClone(stem.WordTimings) } : {}),
        });
    }

    public Has(digest: string): boolean {
        return this.entries.has(digest);
    }

    public Delete(digest: string): boolean {
        return this.entries.delete(digest);
    }

    public Clear(): void {
        this.entries.clear();
    }

    public get Size(): number {
        return this.entries.size;
    }
}

/**
 * Computes a deterministic 64-character SHA-256 hex digest over a narration line's speech synthesis
 * inputs (`Text`, `VoiceID`, `Pronunciation`, `Speed`, plus optional `Provider` and `OutputFormat`).
 * Any change to text, voice, pronunciation, or speed produces a distinct digest; identical inputs
 * yield the exact same digest so cached stems reuse with 0 redundant TTS calls.
 */
export function ComputeNarrationStemDigest(input: NarrationStemDigestInput): string {
    const normalizedText = (input.Text ?? '').trim();
    const normalizedVoiceId = (input.VoiceID ?? '').trim();
    const normalizedProvider = (input.Provider ?? '').trim().toLowerCase();
    const normalizedPronunciation = (input.Pronunciation ?? '').trim();
    const rawSpeed =
        typeof input.Speed === 'number' && Number.isFinite(input.Speed) && input.Speed > 0
            ? input.Speed
            : DEFAULT_NARRATION_SPEED;
    const normalizedSpeed = Math.round(rawSpeed * 10_000) / 10_000;
    const normalizedFormat = (input.OutputFormat ?? NARRATION_OUTPUT_FORMAT).trim().toLowerCase();

    const canonicalPayload = JSON.stringify([
        normalizedText,
        normalizedVoiceId,
        normalizedPronunciation,
        normalizedSpeed,
        normalizedProvider,
        normalizedFormat,
    ]);
    return createHash('sha256').update(canonicalPayload, 'utf8').digest('hex');
}

/**
 * Options for {@link RunNarrationPipeline}.
 */
export interface NarrationOptions {
    /** Authenticated user context for model configuration, prompt runner, and storage. */
    ContextUser: UserInfo;
    /** Optional scoped metadata provider forwarded to the runner and storage engine. */
    Provider?: IMetadataProvider;
    /** Optional explicit `AIModel.ID` override; when omitted, resolved from `Audio.Narration.Provider`. */
    ModelID?: string;
    /** Map of binding keys to pre-formatted display text for `{Key}` placeholder substitution. */
    BindingText?: Record<string, string>;
    /** Optional explicit `FileStorageAccount.ID` for clip and caption uploads. */
    StorageAccountID?: string;
    /** Optional film-level duration bounds from the video archetype. */
    FilmBounds?: FilmDurationBounds;
    /** Optional owning `AIAgent.ID` for prompt-run attribution. */
    AgentID?: string;
    /** Optional owning `AIAgentRun.ID` for prompt-run attribution. */
    AgentRunID?: string;
    /** Optional project `MJ: Artifacts` ID for governed `MJ: File Entity Record Links` creation. */
    ArtifactID?: string;
    /** Optional cancellation signal forwarded to each TTS runner invocation. */
    CancellationToken?: AbortSignal;
    /** Optional runtime API keys forwarded to `AITextToSpeechRunner`. */
    APIKeys?: AIAPIKey[];
    /** Optional credential resolution scope forwarded to `AITextToSpeechRunner`. */
    CredentialScope?: AICredentialScope;
    /**
     * Optional brand kit voice `PronunciationNotes` (`Written => Spoken` rules, one per line). Applied to
     * every line before TTS on top of the built-in defaults; captions keep the original text.
     */
    PronunciationNotes?: string;
    /**
     * Optional speaking rate multiplier included in {@link ComputeNarrationStemDigest} (defaults to `1`).
     */
    Speed?: number;
    /**
     * Optional cross-run content-hash speech stem cache keyed by {@link ComputeNarrationStemDigest}.
     * Unchanged narration lines reuse cached stems with 0 redundant TTS calls.
     */
    StemCache?: NarrationStemCache;
    /**
     * When `true`, verifies an active caller-accessible MJ File Storage account before invoking
     * paid TTS synthesis and fails with `StorageUnavailable` if none is configured (R10-M8).
     */
    RequireDurableStorage?: boolean;
}

/**
 * In-memory audio clip artifact returned for a synthesized narration line.
 */
export interface NarrationClip {
    /** Key of the `NarrationLine` that produced this clip. */
    LineKey: string;
    /** MIME type of the synthesized audio (`'audio/mpeg'`). */
    MimeType: string;
    /** Raw synthesized audio bytes. */
    Data: Buffer;
    /** Uploaded `File.ID` when storage succeeded, or `undefined` when unstored. */
    FileID?: string;
    /** `AIPromptRun.ID` recorded by `AITextToSpeechRunner`, when available. */
    PromptRunID?: string;
    /** Content-addressed SHA-256 digest computed by {@link ComputeNarrationStemDigest}. */
    StemDigest?: string;
    /** `true` when this clip was satisfied from the speech stem cache without calling TTS. */
    CacheHit?: boolean;
}

/**
 * Result returned by {@link RunNarrationPipeline}.
 */
export interface NarrationResult {
    /** Deep copy of the input spec with fitted beats, narration timings, cues, and film duration. */
    Spec: VideoGenerationSpec;
    /** Synthesized audio clips in script order. */
    Clips: NarrationClip[];
    /** Generated WebVTT document when `Audio.Captions !== 'None'`. */
    CaptionsVtt?: string;
    /** Uploaded `File.ID` for `captions.vtt` when captions were generated and stored. */
    CaptionsFileID?: string;
    /** Structured errors and warnings collected during synthesis, storage, and timeline fitting. */
    Issues: NarrationIssue[];
    /** Number of narration lines fulfilled from the speech stem cache (0 TTS calls). */
    CacheHits?: number;
    /** Number of narration lines synthesized via live TTS calls. */
    SynthesizedCount?: number;
}

function normalizeVendorKey(name: string): string {
    return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Resolves the highest-`PowerRank` active `TTS` model with an active inference vendor matching `provider`.
 *
 * Vendor names are compared after lower-casing and stripping non-alphanumerics so `'ElevenLabs'`
 * matches metadata vendor `'Eleven Labs'`. Ties on `PowerRank` prefer models with a non-empty
 * `APIName`, then break by `Name` ascending (case-insensitive).
 */
export function ResolveNarrationModelID(provider: string): string | undefined {
    const target = normalizeVendorKey(provider);
    if (!target) {
        return undefined;
    }

    const engine = AIEngineBase.Instance;
    const candidates = engine.Models.filter(
        (m) =>
            m.IsActive &&
            m.AIModelType.trim().toLowerCase() === 'tts' &&
            m.ModelVendors.some(
                (mv) =>
                    mv.Status === 'Active' &&
                    engine.IsInferenceProvider(mv) &&
                    normalizeVendorKey(mv.Vendor) === target,
            ),
    );

    if (candidates.length === 0) {
        return undefined;
    }

    candidates.sort((a, b) => {
        const rankA = a.PowerRank ?? 0;
        const rankB = b.PowerRank ?? 0;
        if (rankB !== rankA) {
            return rankB - rankA;
        }
        const hasApiA = Boolean(a.APIName && a.APIName.trim().length > 0);
        const hasApiB = Boolean(b.APIName && b.APIName.trim().length > 0);
        if (hasApiA !== hasApiB) {
            return hasApiA ? -1 : 1;
        }
        return (a.Name ?? '').toLowerCase().localeCompare((b.Name ?? '').toLowerCase());
    });

    return candidates[0].ID;
}

/**
 * Substitutes `{BindingKey}` placeholders in a narration line's text without mutating the line.
 */
function resolveSpokenText(
    rawText: string,
    bindingText: Record<string, string> | undefined,
): { spokenText?: string; unresolvedKeys: string[] } {
    const unresolvedKeys: string[] = [];
    NARRATION_PLACEHOLDER_REGEX.lastIndex = 0;

    let match: RegExpExecArray | null;
    while ((match = NARRATION_PLACEHOLDER_REGEX.exec(rawText)) !== null) {
        const key = match[1].trim();
        if (!key || !bindingText || !Object.hasOwn(bindingText, key)) {
            unresolvedKeys.push(key || match[0]);
        }
    }

    if (unresolvedKeys.length > 0) {
        return { unresolvedKeys };
    }

    const spokenText = rawText.replace(NARRATION_PLACEHOLDER_REGEX, (_full, group: string) => {
        const key = group.trim();
        return bindingText && Object.hasOwn(bindingText, key) ? bindingText[key] : '';
    });
    return { spokenText, unresolvedKeys: [] };
}

/**
 * Extracts raw audio bytes from a `SpeechResult`.
 */
function extractAudioBuffer(speechResult: SpeechResult): Buffer {
    if (Buffer.isBuffer(speechResult.data)) {
        return speechResult.data;
    }
    if (speechResult.data) {
        return Buffer.from(speechResult.data);
    }
    return Buffer.from(speechResult.content ?? '', 'base64');
}

/**
 * Computes clip duration using usage seconds > last alignment end > 128 kbps CBR byte estimate.
 */
function resolveClipDurationSeconds(
    speechResult: SpeechResult,
    wordTimings: NarrationWordTiming[],
    audioBuffer: Buffer,
): number {
    const usage = speechResult.usage;
    if (
        usage?.unitKind === 'Seconds' &&
        typeof usage.outputUnits === 'number' &&
        Number.isFinite(usage.outputUnits) &&
        usage.outputUnits > 0
    ) {
        return usage.outputUnits;
    }

    const charEnds = speechResult.Alignment?.EndSeconds;
    if (Array.isArray(charEnds) && charEnds.length > 0) {
        const lastCharEnd = charEnds[charEnds.length - 1];
        if (typeof lastCharEnd === 'number' && Number.isFinite(lastCharEnd) && lastCharEnd > 0) {
            return lastCharEnd;
        }
    }

    if (wordTimings.length > 0) {
        const lastWordEnd = wordTimings[wordTimings.length - 1].EndSeconds;
        if (Number.isFinite(lastWordEnd) && lastWordEnd > 0) {
            return lastWordEnd;
        }
    }

    // ponytail: estimate only, the ceiling is VBR or a driver that ignores output_format
    return (audioBuffer.byteLength * 8) / MP3_128_KBPS_BITS_PER_SECOND;
}

/**
 * Synthesizes a single narration line, uploads the audio clip, and populates timing metadata on `line`.
 */
async function synthesizeAndStoreLine(
    line: NarrationLine,
    normalized: NormalizedNarrationText,
    stemDigest: string,
    voiceId: string,
    modelId: string,
    runner: AITextToSpeechRunner,
    options: NarrationOptions,
    clips: NarrationClip[],
    issues: NarrationIssue[],
): Promise<{ TerminalStorageFailure: boolean; Cancelled?: boolean; CachedStem?: CachedNarrationStem }> {
    if (options.CancellationToken?.aborted) {
        issues.push({
            Code: 'Cancelled',
            Severity: 'Error',
            LineKey: line.Key,
            BeatKey: line.BeatKey,
            Message: `Narration synthesis cancelled before line "${line.Key}".`,
        });
        return { TerminalStorageFailure: false, Cancelled: true };
    }
    const requestedSpeed =
        typeof options.Speed === 'number' && Number.isFinite(options.Speed) && options.Speed > 0
            ? options.Speed
            : undefined;
    const runResult = await runner.RunTextToSpeech({
        text: normalized.SpokenText,
        voice: voiceId,
        output_format: NARRATION_OUTPUT_FORMAT,
        ...(requestedSpeed !== undefined ? { voice_settings: { speed: requestedSpeed } } : {}),
        IncludeTimestamps: true,
        ModelID: modelId,
        ContextUser: options.ContextUser,
        AgentID: options.AgentID,
        AgentRunID: options.AgentRunID,
        CancellationToken: options.CancellationToken,
        APIKeys: options.APIKeys,
        CredentialScope: options.CredentialScope,
    });

    if (!runResult.Success || !runResult.SpeechResult) {
        const isCancelled = Boolean(options.CancellationToken?.aborted);
        issues.push({
            Code: isCancelled ? 'Cancelled' : 'SynthesisFailed',
            Severity: 'Error',
            LineKey: line.Key,
            BeatKey: line.BeatKey,
            Message:
                runResult.ErrorMessage ??
                (isCancelled
                    ? `TTS synthesis was cancelled for narration line "${line.Key}".`
                    : `TTS synthesis failed for narration line "${line.Key}".`),
        });
        return { TerminalStorageFailure: false, Cancelled: isCancelled };
    }

    const speechResult = runResult.SpeechResult;
    const audioBuffer = extractAudioBuffer(speechResult);
    const spokenTimings: NarrationWordTiming[] = speechResult.Alignment
        ? DeriveWordTimings(speechResult.Alignment)
        : [];
    // Captions and mjCue address the line's display words, not the rewritten spoken ones.
    const wordTimings = normalized.Changed ? MapWordTimingsToDisplay(normalized, spokenTimings) : spokenTimings;

    if (wordTimings.length === 0) {
        issues.push({
            Code: 'NoWordTimings',
            Severity: 'Warning',
            LineKey: line.Key,
            BeatKey: line.BeatKey,
            Message: `Narration line "${line.Key}" returned no word-level alignment timings; captions will use whole-line timing.`,
        });
    }

    const durationSeconds = resolveClipDurationSeconds(speechResult, wordTimings, audioBuffer);
    const stemMetadataDescription = FormatNarrationStemDescription(
        {
            Digest: stemDigest,
            DurationSeconds: durationSeconds,
            PromptRunID: runResult.PromptRunID,
            ...(normalized.Changed ? { SpokenText: normalized.SpokenText } : {}),
            ...(wordTimings.length > 0 ? { WordTimings: wordTimings } : {}),
        },
        `AI-synthesized narration (${line.Key}), AI Prompt Run ${runResult.PromptRunID ?? 'unknown'}`,
    );
    let fileId: string | undefined;
    try {
        fileId = await StoreFile({
            Content: audioBuffer,
            FileName: FormatNarrationStemFileName(stemDigest),
            MimeType: 'audio/mpeg',
            Description: stemMetadataDescription,
            ContextUser: options.ContextUser,
            StorageAccountID: options.StorageAccountID,
            ArtifactID: options.ArtifactID,
            AgentRunID: options.AgentRunID,
            Provider: options.Provider,
        });
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        issues.push({
            Code: 'ClipStoreFailed',
            Severity: 'Error',
            LineKey: line.Key,
            BeatKey: line.BeatKey,
            Message: `Narration clip for line "${line.Key}" failed to upload to MJ Storage: ${message}`,
        });
        return { TerminalStorageFailure: IsTerminalStorageError(message) };
    }

    if (!fileId) {
        if (options.RequireDurableStorage) {
            issues.push({
                Code: 'ClipStoreFailed',
                Severity: 'Error',
                LineKey: line.Key,
                BeatKey: line.BeatKey,
                Message: `Narration clip for line "${line.Key}" could not be durably stored because no active MJ File Storage account resolved.`,
            });
            return { TerminalStorageFailure: true };
        }
        issues.push({
            Code: 'ClipNotStored',
            Severity: 'Warning',
            LineKey: line.Key,
            BeatKey: line.BeatKey,
            Message: `Narration clip for line "${line.Key}" could not be stored in MJ Storage; keeping bytes in memory.`,
        });
    }

    line.AudioFileID = fileId;
    line.DurationSeconds = durationSeconds;
    if (normalized.Changed) {
        line.SpokenText = normalized.SpokenText;
    } else {
        delete line.SpokenText;
    }
    line.WordTimings = wordTimings.length > 0 ? wordTimings : undefined;

    clips.push({
        LineKey: line.Key,
        MimeType: 'audio/mpeg',
        Data: audioBuffer,
        FileID: fileId,
        PromptRunID: runResult.PromptRunID,
        StemDigest: stemDigest,
        CacheHit: false,
    });
    return {
        TerminalStorageFailure: false,
        CachedStem: {
            Digest: stemDigest,
            MimeType: 'audio/mpeg',
            Data: audioBuffer,
            DurationSeconds: durationSeconds,
            FileID: fileId,
            PromptRunID: runResult.PromptRunID,
            ...(normalized.Changed ? { SpokenText: normalized.SpokenText } : {}),
            ...(wordTimings.length > 0 ? { WordTimings: structuredClone(wordTimings) } : {}),
        },
    };
}

async function applyCachedStemToLine(
    line: NarrationLine,
    normalized: NormalizedNarrationText,
    cached: CachedNarrationStem,
    options: NarrationOptions,
    clips: NarrationClip[],
    issues: NarrationIssue[],
): Promise<{ TerminalStorageFailure: boolean; UpdatedStem: CachedNarrationStem }> {
    let fileId = cached.FileID;
    if (!fileId && options.RequireDurableStorage) {
        try {
            fileId = await StoreFile({
                Content: cached.Data,
                FileName: FormatNarrationStemFileName(cached.Digest),
                MimeType: cached.MimeType || 'audio/mpeg',
                Description: FormatNarrationStemDescription(
                    cached,
                    `Cached AI-synthesized narration stem (${line.Key}) ${cached.Digest.slice(0, 12)}`,
                ),
                ContextUser: options.ContextUser,
                StorageAccountID: options.StorageAccountID,
                ArtifactID: options.ArtifactID,
                AgentRunID: options.AgentRunID,
                Provider: options.Provider,
            });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            issues.push({
                Code: 'ClipStoreFailed',
                Severity: 'Error',
                LineKey: line.Key,
                BeatKey: line.BeatKey,
                Message: `Cached narration clip for line "${line.Key}" failed to upload to MJ Storage: ${message}`,
            });
            return { TerminalStorageFailure: IsTerminalStorageError(message), UpdatedStem: cached };
        }
    }

    const clonedTimings =
        cached.WordTimings && cached.WordTimings.length > 0
            ? structuredClone(cached.WordTimings)
            : undefined;
    line.AudioFileID = fileId;
    line.DurationSeconds = cached.DurationSeconds;
    if (normalized.Changed) {
        line.SpokenText = cached.SpokenText ?? normalized.SpokenText;
    } else {
        delete line.SpokenText;
    }
    line.WordTimings = clonedTimings;

    clips.push({
        LineKey: line.Key,
        MimeType: cached.MimeType || 'audio/mpeg',
        Data: Buffer.from(cached.Data),
        FileID: fileId,
        PromptRunID: cached.PromptRunID,
        StemDigest: cached.Digest,
        CacheHit: true,
    });
    return {
        TerminalStorageFailure: false,
        UpdatedStem: fileId && fileId !== cached.FileID ? { ...cached, FileID: fileId } : cached,
    };
}

/**
 * Resolves the TTS model ID from `options.ModelID` or `AIEngineBase` metadata for `provider`.
 */
async function resolvePinnedModelId(
    provider: string,
    options: NarrationOptions,
): Promise<string | undefined> {
    if (options.ModelID && options.ModelID.trim().length > 0) {
        return options.ModelID;
    }
    await AIEngineBase.Instance.Config(false, options.ContextUser, options.Provider);
    return ResolveNarrationModelID(provider);
}

/**
 * Runs the Video Studio narration pre-production pipeline (§8):
 * 1. Resolves a provider-pinned TTS model.
 * 2. Substitutes `{BindingKey}` placeholders per narration line, then rewrites the text into its
 *    spoken form ({@link NormalizeNarrationText}: built-in defaults such as `A.I.` → `AI`, plus the
 *    brand kit's `PronunciationNotes`). Captions keep the display text; word timings map back to it.
 * 3. Synthesizes each line sequentially with timestamps and uploads clips via {@link StoreFile}.
 * 4. Re-fits storyboard beats, narration start times, shifted word timings, and audio cues.
 * 5. Builds and stores WebVTT captions when `Audio.Captions !== 'None'`.
 */
export async function RunNarrationPipeline(
    spec: VideoGenerationSpec,
    options: NarrationOptions,
): Promise<NarrationResult> {
    const specCopy = structuredClone(spec);
    const narration = specCopy.Audio?.Narration;
    if (
        !narration ||
        narration.Enabled === false ||
        !Array.isArray(narration.Script) ||
        narration.Script.length === 0
    ) {
        if (narration?.Enabled === false) {
            narration.Script = [];
        }
        return {
            Spec: specCopy,
            Clips: [],
            Issues: [],
            CacheHits: 0,
            SynthesizedCount: 0,
        };
    }

    const issues: NarrationIssue[] = [];
    const clips: NarrationClip[] = [];
    let cacheHits = 0;
    let synthesizedCount = 0;

    if (options.CancellationToken?.aborted) {
        issues.push({
            Code: 'Cancelled',
            Severity: 'Error',
            Message: 'Narration pipeline was cancelled before starting.',
        });
        return {
            Spec: specCopy,
            Clips: clips,
            Issues: issues,
            CacheHits: cacheHits,
            SynthesizedCount: synthesizedCount,
        };
    }

    if (options.RequireDurableStorage) {
        const storageStatus = await VerifyDurableStorageAvailable({
            StorageAccountID: options.StorageAccountID,
            ContextUser: options.ContextUser,
            Provider: options.Provider,
            ArtifactID: options.ArtifactID,
            AgentRunID: options.AgentRunID,
        });
        if (!storageStatus.Available) {
            issues.push({
                Code: 'StorageUnavailable',
                Severity: 'Error',
                Message:
                    storageStatus.Reason ??
                    'Durable MJ File Storage is required for narrated Video Studio productions.',
            });
            return {
                Spec: specCopy,
                Clips: clips,
                Issues: issues,
                CacheHits: cacheHits,
                SynthesizedCount: synthesizedCount,
            };
        }
    }

    const spokenByLineKey = new Map<string, string>();
    const pronunciationRules: PronunciationRule[] = ParsePronunciationNotes(options.PronunciationNotes).Rules;
    const runLocalCache = new InMemoryNarrationStemCache();

    // Prepare digests and inspect stem caches before resolving TTS model so 100%-cached rerenders incur 0 model/TTS calls.
    interface PreparedNarrationEntry {
        Line: NarrationLine;
        Normalized?: NormalizedNarrationText;
        Digest?: string;
        CachedStem?: CachedNarrationStem;
        UnresolvedKeys: string[];
    }
    const preparedEntries: PreparedNarrationEntry[] = [];
    let anyNeedsSynthesis = false;

    for (const line of narration.Script) {
        if (options.CancellationToken?.aborted) {
            issues.push({
                Code: 'Cancelled',
                Severity: 'Error',
                LineKey: line.Key,
                BeatKey: line.BeatKey,
                Message: `Narration pipeline cancelled while preparing line "${line.Key}".`,
            });
            return {
                Spec: specCopy,
                Clips: clips,
                Issues: issues,
                CacheHits: cacheHits,
                SynthesizedCount: synthesizedCount,
            };
        }
        const { spokenText, unresolvedKeys } = resolveSpokenText(line.Text, options.BindingText);
        if (unresolvedKeys.length > 0 || spokenText === undefined) {
            preparedEntries.push({ Line: line, UnresolvedKeys: unresolvedKeys });
            anyNeedsSynthesis = true;
            continue;
        }
        spokenByLineKey.set(line.Key, spokenText);
        const normalized = NormalizeNarrationText(spokenText, pronunciationRules);
        const pronunciationSignature = `${(options.PronunciationNotes ?? '').trim()}|${normalized.SpokenText}`;
        const digest = ComputeNarrationStemDigest({
            Text: spokenText,
            VoiceID: narration.VoiceID,
            Provider: narration.Provider,
            Pronunciation: pronunciationSignature,
            Speed: options.Speed,
            OutputFormat: NARRATION_OUTPUT_FORMAT,
        });
        const cached = options.StemCache ? await options.StemCache.Get(digest) : undefined;
        if (!cached) {
            anyNeedsSynthesis = true;
        }
        preparedEntries.push({
            Line: line,
            Normalized: normalized,
            Digest: digest,
            CachedStem: cached,
            UnresolvedKeys: [],
        });
    }

    let modelId: string | undefined;
    let runner: AITextToSpeechRunner | undefined;
    if (anyNeedsSynthesis) {
        modelId = await resolvePinnedModelId(narration.Provider, options);
        if (!modelId) {
            issues.push({
                Code: 'NarrationModelNotFound',
                Severity: 'Error',
                Message: `No active TTS model with an active inference vendor matching provider "${narration.Provider}" was found.`,
            });
            return {
                Spec: specCopy,
                Clips: clips,
                Issues: issues,
                CacheHits: cacheHits,
                SynthesizedCount: synthesizedCount,
            };
        }
        runner = new AITextToSpeechRunner();
        if (options.Provider) {
            runner.Provider = options.Provider;
        }
    }

    // ponytail: one line at a time; run a small pool if narration time matters
    let cancelledMidRun = false;
    for (const entry of preparedEntries) {
        if (options.CancellationToken?.aborted) {
            cancelledMidRun = true;
            issues.push({
                Code: 'Cancelled',
                Severity: 'Error',
                LineKey: entry.Line.Key,
                BeatKey: entry.Line.BeatKey,
                Message: `Narration pipeline cancelled before line "${entry.Line.Key}".`,
            });
            break;
        }
        if (entry.UnresolvedKeys.length > 0 || !entry.Normalized || !entry.Digest) {
            issues.push({
                Code: 'UnresolvedPlaceholder',
                Severity: 'Error',
                LineKey: entry.Line.Key,
                BeatKey: entry.Line.BeatKey,
                Message: `Narration line "${entry.Line.Key}" has unresolved placeholder(s): ${entry.UnresolvedKeys.join(', ')}.`,
            });
            continue;
        }

        const cachedStem = entry.CachedStem ?? runLocalCache.Get(entry.Digest);
        if (cachedStem) {
            const cachedOutcome = await applyCachedStemToLine(
                entry.Line,
                entry.Normalized,
                cachedStem,
                options,
                clips,
                issues,
            );
            cacheHits++;
            runLocalCache.Set(entry.Digest, cachedOutcome.UpdatedStem);
            if (options.StemCache) {
                await options.StemCache.Set(entry.Digest, cachedOutcome.UpdatedStem);
            }
            if (cachedOutcome.TerminalStorageFailure) {
                break;
            }
            if (options.CancellationToken?.aborted) {
                cancelledMidRun = true;
                issues.push({
                    Code: 'Cancelled',
                    Severity: 'Error',
                    LineKey: entry.Line.Key,
                    BeatKey: entry.Line.BeatKey,
                    Message: `Narration pipeline cancelled after cached line "${entry.Line.Key}".`,
                });
                break;
            }
            continue;
        }

        const synthOutcome = await synthesizeAndStoreLine(
            entry.Line,
            entry.Normalized,
            entry.Digest,
            narration.VoiceID,
            modelId!,
            runner!,
            options,
            clips,
            issues,
        );
        if (synthOutcome.CachedStem) {
            synthesizedCount++;
            runLocalCache.Set(entry.Digest, synthOutcome.CachedStem);
            if (options.StemCache) {
                await options.StemCache.Set(entry.Digest, synthOutcome.CachedStem);
            }
        }
        if (synthOutcome.Cancelled || options.CancellationToken?.aborted) {
            cancelledMidRun = true;
            if (!synthOutcome.Cancelled) {
                issues.push({
                    Code: 'Cancelled',
                    Severity: 'Error',
                    LineKey: entry.Line.Key,
                    BeatKey: entry.Line.BeatKey,
                    Message: `Narration pipeline cancelled after synthesizing line "${entry.Line.Key}".`,
                });
            }
            break;
        }
        if (synthOutcome.TerminalStorageFailure) {
            // Stop paid TTS synthesis for subsequent lines after a definitive storage denial (R9-M8).
            break;
        }
    }

    const fitResult = FitTimelineToNarration({
        Beats: specCopy.Beats,
        Lines: narration.Script,
        Cues: specCopy.Audio.Cues,
        Pacing: specCopy.Style?.Pacing,
        FilmBounds: options.FilmBounds,
    });

    specCopy.Beats = fitResult.Beats;
    specCopy.Audio.Narration = {
        ...narration,
        Script: fitResult.Lines,
    };
    specCopy.Audio.Cues = fitResult.Cues;
    specCopy.Film.DurationSeconds = fitResult.DurationSeconds;
    issues.push(...fitResult.Issues);

    let captionsVtt: string | undefined;
    let captionsFileId: string | undefined;
    if (!cancelledMidRun && !options.CancellationToken?.aborted && specCopy.Audio.Captions !== 'None') {
        captionsVtt = BuildWebVtt(
            fitResult.Lines.map((l) => ({ ...l, Text: spokenByLineKey.get(l.Key) ?? l.Text })),
        );
        try {
            captionsFileId = await StoreFile({
                Content: Buffer.from(captionsVtt, 'utf8'),
                FileName: 'captions.vtt',
                MimeType: 'text/vtt',
                Description: 'AI-synthesized narration captions (WebVTT)',
                ContextUser: options.ContextUser,
                StorageAccountID: options.StorageAccountID,
                ArtifactID: options.ArtifactID,
                AgentRunID: options.AgentRunID,
                Provider: options.Provider,
            });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            issues.push({
                Code: 'CaptionsStoreFailed',
                Severity: 'Error',
                Message: `Narration captions (captions.vtt) failed to upload to MJ Storage: ${message}`,
            });
        }
    }

    return {
        Spec: specCopy,
        Clips: clips,
        CaptionsVtt: captionsVtt,
        CaptionsFileID: captionsFileId,
        Issues: issues,
        CacheHits: cacheHits,
        SynthesizedCount: synthesizedCount,
    };
}
