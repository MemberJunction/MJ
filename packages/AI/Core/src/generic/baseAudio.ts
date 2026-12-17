import { BaseModel, BaseParams, ModelUsage } from "./baseModel";
import { ChatResult } from "./chat.types";
import type { AIErrorInfo } from "./errorTypes";
import { TranscribeAudioWithSplitting } from "./baseSpeechToText";
import type { BaseSpeechToText } from "./baseSpeechToText";
import type { BaseTextToSpeech } from "./baseTextToSpeech";

/**
 * Word-level timing emitted inside a diarized or timestamped {@link SpeechTranscriptSegment}.
 */
export interface SpeechTranscriptWord {
    /** Transcribed token text. */
    Word: string;
    /** Start offset in milliseconds from the beginning of the audio. */
    StartMs: number;
    /** End offset in milliseconds from the beginning of the audio. */
    EndMs: number;
    /** Optional word-level recognition confidence in `[0, 1]`. */
    Confidence?: number;
}

/**
 * One speaker-attributed, time-bounded utterance produced by {@link BaseSpeechToText}.
 */
export interface SpeechTranscriptSegment {
    /** Start offset in milliseconds from the beginning of the audio. */
    StartMs: number;
    /** End offset in milliseconds from the beginning of the audio (`>= StartMs`). */
    EndMs: number;
    /** Stable machine speaker key emitted by diarization (e.g. `SPEAKER_00`, `SPEAKER_01`). */
    SpeakerKey?: string;
    /** Human-readable speaker display label when known. */
    SpeakerLabel?: string;
    /** Utterance text. */
    Text: string;
    /** Optional segment confidence in `[0, 1]`. */
    Confidence?: number;
    /** Optional word-level timings within this segment. */
    Words?: SpeechTranscriptWord[];
    /** Whether this utterance is finalized (defaults to `true` for batch STT). */
    IsFinal?: boolean;
}

/** Speaker attribution strategy reported by a speech-to-text driver. */
export type SpeechDiarizationMethod = 'CloudDiarization' | 'LocalDiarization' | 'None';

/** Execution location reported by a speech-to-text driver (`Local` for on-host/loopback inference, `Cloud` for remote APIs). */
export type SpeechExecutionLocation = 'Local' | 'Cloud';

/**
 * One piece of a transcription: the text, plus the audio duration the provider reported for it.
 *
 * `durationSeconds` is the billable quantity for per-minute/per-hour transcription pricing. It is
 * optional because not every provider or response format returns it, and an absent duration must
 * stay absent rather than becoming a zero that prices as free.
 */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export type TranscriptionPiece = {
    text: string;
    durationSeconds?: number;
    segments?: SpeechTranscriptSegment[];
};

/**
 * Base class for audio models that carries both text-to-speech and speech-to-text. Not all
 * sub-classes support all methods: an unsupported method throws, and `GetSupportedMethods` names
 * the ones a sub-class implements.
 *
 * It spans two model types (`TTS` and `Speech to Text`), so it has been split. It stays, and keeps
 * working, for drivers and callers that already use it: it implements both halves, so any of its
 * drivers can be used where either new base class is expected. The drivers MemberJunction ships
 * still extend it and are also registered against the new class or classes they implement, under
 * the same keys.
 *
 * @deprecated Use {@link BaseTextToSpeech} for text-to-speech and {@link BaseSpeechToText} for
 * speech-to-text. An application that overrides a shipped audio driver must also register the
 * override against the new class or classes that driver implements, under the same key, for example
 * `@RegisterClass(BaseTextToSpeech, 'OpenAIAudioGenerator')`. The ClassFactory keeps registrations
 * per base class, and the text-to-speech and speech-to-text runners resolve drivers through the new
 * classes, so an override registered only against `BaseAudioGenerator` is not used by them.
 */
export abstract class BaseAudioGenerator extends BaseModel implements BaseTextToSpeech, BaseSpeechToText {
    public abstract CreateSpeech(params: TextToSpeechParams): Promise<SpeechResult>;
    public abstract SpeechToText(params: SpeechToTextParams): Promise<SpeechResult>;
    public abstract GetVoices(): Promise<VoiceInfo[]>;
    public abstract GetModels(): Promise<AudioModel[]>
    public abstract GetPronounciationDictionaries(): Promise<PronounciationDictionary[]>
    public abstract GetSupportedMethods(): Promise<string[]>

    /**
     * Transcribes audio that may exceed the provider's upload ceiling, splitting it first when it
     * does. See {@link TranscribeAudioWithSplitting}, which this calls, for the behavior.
     *
     * @param audio The full audio to transcribe
     * @param maxUploadBytes The provider's hard upload ceiling
     * @param splitTargetBytes Target piece size, below the ceiling to leave room for multipart framing
     * @param splitter Splitter to use for oversized audio; may be null, in which case oversized audio fails
     * @param providerLabel Provider name, used in the size-limit error messages
     * @param transcribeOne Transcribes a single piece already known to be within the ceiling, and is
     * handed `cancellationToken` to forward to its request
     * @param cancellationToken Cancels the transcription: no further piece is sent once it aborts
     */
    protected async TranscribeWithSplitting(
        audio: Buffer,
        maxUploadBytes: number,
        splitTargetBytes: number,
        splitter: AudioSplitter | null,
        providerLabel: string,
        transcribeOne: (piece: Buffer, cancellationToken?: AbortSignal) => Promise<TranscriptionPiece>,
        cancellationToken?: AbortSignal
    ): Promise<TranscriptionPiece> {
        return TranscribeAudioWithSplitting(audio, maxUploadBytes, splitTargetBytes, splitter, providerLabel, transcribeOne, cancellationToken);
    }
}

/**
 * Character-level timing alignment returned by a text-to-speech provider when
 * `TextToSpeechParams.IncludeTimestamps` is requested and supported by the driver.
 *
 * All three arrays are parallel and indexed by character position:
 * `Characters[i]` is spoken from `StartSeconds[i]` to `EndSeconds[i]`.
 */
export interface SpeechAlignment {
    /** Characters in the synthesized text, in spoken order. */
    Characters: string[];
    /** Start timestamp (in seconds from clip start) for each entry in `Characters`. */
    StartSeconds: number[];
    /** End timestamp (in seconds from clip start) for each entry in `Characters`. */
    EndSeconds: number[];
}

/**
 * Word-level timing derived from character-level {@link SpeechAlignment}.
 */
export interface WordTiming {
    /** Non-whitespace token (with adjacent punctuation preserved). */
    Word: string;
    /** Start time in seconds of the first character in `Word`. */
    StartSeconds: number;
    /** End time in seconds of the last character in `Word`. */
    EndSeconds: number;
}

/**
 * Aggregates character-level {@link SpeechAlignment} into word-level timings.
 *
 * A "word" is defined as a contiguous run of non-whitespace characters (`!/^\s+$/`),
 * so punctuation attached to a token remains part of that word (for example, `"Hello,"`
 * or `"world!"`). Any whitespace entry (`' '`, `'\t'`, `'\n'`, `'\r'`, etc.) acts as a
 * word boundary and is not emitted as a token.
 *
 * Edge cases:
 * - Null, undefined, or empty `Characters` returns `[]`.
 * - Leading, trailing, or consecutive whitespace characters are skipped cleanly.
 * - Mismatched array lengths (`Characters.length !== StartSeconds.length` or
 *   `Characters.length !== EndSeconds.length`) return `[]` rather than throwing or
 *   emitting partial timings.
 *
 * @param alignment Character-level alignment from `SpeechResult.Alignment`
 * @returns Ordered word timings with start and end seconds
 */
export function DeriveWordTimings(alignment: SpeechAlignment | null | undefined): WordTiming[] {
    if (
        !alignment ||
        !Array.isArray(alignment.Characters) ||
        !Array.isArray(alignment.StartSeconds) ||
        !Array.isArray(alignment.EndSeconds)
    ) {
        return [];
    }

    const { Characters, StartSeconds, EndSeconds } = alignment;
    if (
        Characters.length === 0 ||
        Characters.length !== StartSeconds.length ||
        Characters.length !== EndSeconds.length
    ) {
        return [];
    }

    const words: WordTiming[] = [];
    let currentWord = '';
    let currentStart = 0;
    let currentEnd = 0;
    let inWord = false;

    for (let i = 0; i < Characters.length; i++) {
        const ch = Characters[i];
        const start = StartSeconds[i];
        const end = EndSeconds[i];

        if (ch.length === 0 || /^\s+$/.test(ch)) {
            if (inWord) {
                words.push({
                    Word: currentWord,
                    StartSeconds: currentStart,
                    EndSeconds: currentEnd,
                });
                currentWord = '';
                inWord = false;
            }
            continue;
        }

        if (!inWord) {
            inWord = true;
            currentWord = ch;
            currentStart = start;
            currentEnd = end;
        } else {
            currentWord += ch;
            currentEnd = end;
        }
    }

    if (inWord) {
        words.push({
            Word: currentWord,
            StartSeconds: currentStart,
            EndSeconds: currentEnd,
        });
    }

    return words;
}

/**
 * Return payload for each CreateSpeech request
 */
export class SpeechResult {
    /**
     * True if the request was successful, false otherwise
     */
    success: boolean;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
    /**
     * If the request failed, this will contain the error message
     */
    errorMessage?: string;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
    /**
     * If the request was successful, this will contain the results. For CreateSpeech requests, an audio file in a base 64 encoded string and for
     * SpeechToText requests, the text that was transcribed.
     */
    content: string;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
    data?: Buffer;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

    /**
     * Usage for the request, when the provider reported enough to build it.
     *
     * Audio models are billed by duration rather than by token, so this is normally a
     * {@link ModelUsage.ForMedia} instance in `Seconds` — the quantity a per-minute or per-hour
     * price unit type prices. Left undefined when the provider did not report a duration, so that
     * cost calculation declines rather than billing the request as free.
     */
    usage?: ModelUsage;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

    /**
     * How a failure is classified, when the request failed: `ErrorAnalyzer`'s reading of the error
     * the provider's SDK threw, which keeps its HTTP status. A caller deciding whether to try another
     * vendor reads this, as the failover loop reads `BaseResult.errorInfo`: a rate limit or an outage
     * is worth another vendor, and a request the vendor rejected as invalid is not. The message alone
     * cannot tell them apart. Undefined on success, and from a driver that reports only
     * `errorMessage`.
     */
    errorInfo?: AIErrorInfo;  // case-violation-ok-legacy-back-compat: named as BaseResult.errorInfo, which the failover loop reads

    /**
     * Optional character-level timestamp alignment for synthesized speech when
     * `TextToSpeechParams.IncludeTimestamps` was set and the driver supports alignment.
     * Drivers that do not support timestamp alignment leave this `undefined`.
     */
    Alignment?: SpeechAlignment;

    /**
     * Optional speaker-attributed, timestamped transcript segments returned by
     * `BaseSpeechToText.SpeechToText` when the driver returns structured segments or
     * diarization (`SpeechToTextParams.Diarize`).
     */
    Segments?: SpeechTranscriptSegment[];

    /**
     * Speaker attribution strategy applied by the driver (`CloudDiarization`, `LocalDiarization`, or `None`).
     */
    DiarizationMethod?: SpeechDiarizationMethod;

    /**
     * Execution locality reported by the speech-to-text driver (`'Local'` for loopback/local inference
     * such as `LocalWhisperSpeechToText`, or `'Cloud'` for remote cloud APIs).
     */
    ExecutionLocation?: SpeechExecutionLocation;

    /**
     * Optional audio duration in seconds reported by the speech-to-text driver.
     * Populated by token-billed multimodal STT drivers (such as `GeminiSpeechToText`) whose
     * {@link usage} carries token counts rather than `ModelUsage.ForMedia('Seconds', ...)`.
     */
    DurationSeconds?: number;
}

export class SpeechToTextParams extends BaseParams {
    /**
     * Base 64 encoded audio file to convert to text.
     *
     * Optional only in the sense that `audioData` may be supplied instead; exactly one of
     * the two is required.
     */
    audioFile: string;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply

    /**
     * The raw audio bytes, as an alternative to the base 64 `audioFile`.
     *
     * Preferred whenever the caller already holds a Buffer: base 64 encoding an hour of
     * audio costs a third more memory than the bytes themselves, for a string the
     * implementation immediately decodes again.
     */
    audioData?: Buffer;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

    /**
     * Original file name, e.g. `episode-104.mp3`. Some providers infer the container
     * format from the extension, so supplying it when known improves reliability.
     */
    fileName?: string;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

    /**
     * ISO 639-1 language code of the spoken audio. Supplying it typically improves both
     * accuracy and latency versus letting the model detect the language.
     */
    language?: string;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

    /**
     * Optional text to steer style, spelling or vocabulary — e.g. proper nouns the model
     * would otherwise mis-transcribe. Should be in the same language as the audio.
     */
    prompt?: string;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

    /**
     * Optional signal for cancelling the request. The driver is responsible for honoring it: it
     * passes the signal to the provider's SDK or HTTP call, so an aborted request is torn down
     * rather than left running. A driver that stops because the signal fired reports the failure
     * classified as `Cancelled` (see `BuildCancellationErrorInfo`), which is never failed over.
     */
    CancellationToken?: AbortSignal;

    /**
     * When `true`, requests speaker diarization and structured {@link SpeechResult.Segments}.
     * Drivers that do not support diarization ignore this flag or return un-diarized segments.
     */
    Diarize?: boolean;

    /**
     * Optional hint for the expected number of distinct speakers when `Diarize` is `true`.
     */
    SpeakerCountHint?: number;
}

/**
 * Splits an audio buffer into pieces small enough for a provider that caps upload size.
 *
 * This is a port rather than a bundled implementation on purpose. Splitting audio without
 * re-encoding it means a media tool — in practice an ffmpeg binary — and a ~70MB
 * platform-specific binary is not a dependency an AI provider package should force on
 * every consumer, most of which transcribe short clips and never need it. Applications
 * that do transcribe long audio already have such a tool and inject it here.
 */
export interface AudioSplitter {
    /**
     * Split `audio` into consecutive pieces, each no larger than `maxBytes`, ordered so
     * that concatenating their transcripts reproduces the whole.
     *
     * Implementations should split on time, not byte offsets: cutting a compressed stream
     * mid-frame produces pieces the provider cannot decode.
     */
    Split(audio: Buffer, maxBytes: number): Promise<Buffer[]>;
}

/**
 * Interface defining voice configuration settings for text-to-speech generation
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface VoiceSettings {
    /** Stability of the voice (0-1), higher values result in more consistent/stable voice output */
    stability: number;
    /** Similarity boost to original voice (0-1), higher values make the voice more similar to the original */
    similarity_boost: number;
    /** Style parameter (0-1) affecting the speech style characteristics */
    style: number;
    /** Whether to enhance speaker clarity and target voice characteristics */
    use_speaker_boost: boolean;
    /** Speed of speech (0-1), higher values result in faster speech */
    speed: number;
}

/**
 * Parameters for text-to-speech generation requests
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface TextToSpeechParams {
    /** Voice ID or name to use for speech generation */
    voice: string;
    /** Text content to convert to speech */
    text: string;
    
    /** Model ID to use, defaults to "eleven_monolingual_v1" */
    model_id?: string;
    /** Whether to stream the response */
    stream?: boolean;
    /** Voice configuration settings */
    voice_settings?: VoiceSettings;
    /** Output format specified as codec_samplerate_bitrate (e.g., "mp3_44100_128") */
    output_format?: string;
    /** Optimization level (0-4), where 0 is no optimization and 4 is maximum optimization */
    latency?: number;
    /** Text that came before this generation, used for maintaining continuity */
    previous_text?: string;
    /** ID of the previous generation request */
    previous_request_id?: string;
    /** Array of IDs for next generations */
    next_request_ids?: string[];
    /** ISO 639-1 language code for the speech generation */
    language_code?: string;
    /** Text normalization setting to control how numbers and special characters are handled */
    apply_text_normalization?: "auto" | "on" | "off";
    /** Array of pronunciation dictionary locators for custom word pronunciations */
    pronunciation_dictionary_locators?: any[];
    /** Special instructions for the voice generation */
    instructions?: string;

    /**
     * Optional signal for cancelling the request. The driver is responsible for honoring it: it
     * passes the signal to the provider's SDK or HTTP call, so an aborted request is torn down
     * rather than left running. A driver that stops because the signal fired reports the failure
     * classified as `Cancelled` (see `BuildCancellationErrorInfo`), which is never failed over.
     */
    CancellationToken?: AbortSignal;

    /**
     * When `true`, requests character-level timestamp alignment alongside the synthesized audio
     * (`SpeechResult.Alignment`). Drivers that do not support timestamp alignment ignore this flag
     * and leave `SpeechResult.Alignment` `undefined`.
     */
    IncludeTimestamps?: boolean;
}

/**
 * Contains information about a specific voice that can be used for audio generation
 */
export class VoiceInfo {
    /**
     * The ID of the voice
     */
    id: string  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply

    /**
     * The name of the voice
     */
    name: string  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply

    /**
     * Detailed text description of the voice
     */
    description?: string;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

    /**
     * Optional, array of labels for the voice
     */
    labels?: object[];  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

    /**
     * User defined category for managing voices
     */
    category?: string  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

    stability?: number  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
    similarityBoost?: number;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
    style?: number;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
    useSpeakerBoost?: number;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

    /**
     * An optional array of samples audio for the voice
     */
    samples?: VoiceSample[];  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

    /**
     * The URL to a preview of the voice
     */
    previewUrl?: string;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
}

/**
 * Information about an individual voice sample associated with a voice
 */
export class VoiceSample {
    id: string;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
    fileName: string;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
    mimeType: string;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
    sizeInBytes: number;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
    hash: string;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
}

export class AudioModel {
    /**
     * The ID of the model
     */
    id: string  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply

    /**
     * The name of the model
     */
    name: string  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply

    /**
     * Determines if the model supports text-to-speech
     */
    supportsTextToSpeech: boolean  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
    /**
     * Determines if the model supports voice conversion
     */
    supportsVoiceConversion: boolean  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
    /**
     * Determines if the model supports style adjustment
     */
    supportsStyle: boolean  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
    /**
     * Determines if the model supports speaker boost
     */
    supportsSpeakerBoost: boolean  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
    /**
     * Determines if the model supports fine tuning
     */
    supportsFineTuning: boolean  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
    /**
     * Optional, array of supported languages for the model
     */
    languages?: AudioLanguage[]  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
}

export class AudioLanguage {
    /**
     * The ID of the language
     */
    id: string  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
    /**
     * The name of the language
     */
    name: string  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
}

/**
 * Some models support using pronounciation dictionaries to provide audio generation cues for specific words and phrases
 */
export class PronounciationDictionary {
    id: string  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
    name: string;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
    description?: string;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
    latestVersionId: string;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
    createdBy: string;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
    creationTimeStamp: number;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
}