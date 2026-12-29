import {
    AudioModel,
    BaseSpeechToText,
    BuildCancellationErrorInfo,
    ErrorAnalyzer,
    IsRequestAborted,
    ModelUsage,
    SpeechResult,
    SpeechToTextParams,
    SpeechTranscriptSegment,
    SpeechTranscriptWord,
} from '@memberjunction/ai';
import { RegisterClass } from '@memberjunction/global';

const DEFAULT_LOCAL_WHISPER_ENDPOINT = 'http://127.0.0.1:8080/inference';
const DEFAULT_LOCAL_WHISPER_MODEL = 'whisper-large-v3-turbo';
const SPEAKER_TURN_MARKER = '[SPEAKER_TURN]';
/** Standard 44-byte canonical mono PCM16 WAV header size. */
const PCM16_HEADER_BYTES = 44;
/** Maximum characters of raw upstream error body logged server-side (never returned to callers). */
const MAX_LOCAL_WHISPER_LOG_ERROR_CHARS = 500;
/** Strict loopback hostnames permitted for LocalWhisperSpeechToText (F26). */
const ALLOWED_LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', '::1', 'localhost']);

/**
 * Validates that a Local Whisper endpoint URL targets strictly a loopback host
 * (`127.0.0.1`, `::1`, or `localhost`) over `http:`/`https:` with no embedded credentials (F26).
 */
export function AssertLoopbackLocalWhisperUrl(rawUrl: string): string {
    let parsed: URL;
    try {
        parsed = new URL(rawUrl);
    } catch {
        throw new Error('Local Whisper endpoint URL is malformed; expected a loopback URL (127.0.0.1, ::1, or localhost).');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error(`Local Whisper endpoint must use http or https protocol (received '${parsed.protocol}').`);
    }
    if (parsed.username || parsed.password) {
        throw new Error('Local Whisper loopback endpoint URL must not include embedded credentials.');
    }
    const normalizedHost = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!ALLOWED_LOOPBACK_HOSTS.has(normalizedHost)) {
        throw new Error(
            `Local Whisper endpoint host '${parsed.hostname}' is not permitted; only loopback hosts (127.0.0.1, ::1, localhost) are allowed.`
        );
    }
    return parsed.toString();
}

/** Injectable fetch function signature for {@link LocalWhisperSpeechToText} unit testing and custom transports. */
export type LocalWhisperFetchFn = (url: string, init: RequestInit) => Promise<Response>;

/** Configuration options for {@link LocalWhisperSpeechToText}. */
export interface LocalWhisperConfig {
    /** Local whisper.cpp HTTP endpoint (defaults to `MJ_LOCAL_WHISPER_URL` or `http://127.0.0.1:8080/inference`). */
    EndpointUrl?: string;
    /** Default model identifier reported to local server and metadata. */
    DefaultModel?: string;
    /** Optional custom fetch implementation (primarily for tests). */
    FetchFn?: LocalWhisperFetchFn;
}

/** Result emitted by {@link BenchmarkLocalWhisper} for laptop/local hardware verification. */
export interface LocalWhisperBenchmarkResult {
    Model: string;
    AudioDurationMs: number;
    WallClockMs: number;
    /** Real-time factor (`WallClockMs / AudioDurationMs`); `< 1.0` means faster than real time. */
    RealTimeFactor: number;
    SegmentCount: number;
    Success: boolean;
    ErrorMessage?: string;
}

interface RawWhisperCppToken {
    text?: string;
    t_dtw?: number;
    offsets?: { from?: number; to?: number };
    p?: number;
}

interface RawWhisperCppItem {
    offsets?: { from?: number; to?: number };
    text?: string;
    speaker?: string;
    tokens?: RawWhisperCppToken[];
}

interface RawOpenAICompatSegment {
    start?: number;
    end?: number;
    text?: string;
    speaker?: string;
    words?: Array<{ word?: string; start?: number; end?: number; probability?: number }>;
}

interface RawLocalWhisperResponse {
    text?: string;
    duration?: number;
    transcription?: RawWhisperCppItem[];
    segments?: RawOpenAICompatSegment[];
}

/**
 * Local Whisper-class speech-to-text driver targeting a local `whisper.cpp` HTTP server
 * (`whisper-server` `/inference` or OpenAI-compatible `/v1/audio/transcriptions`) with zero
 * cloud audio egress. Supports timestamped segment parsing and `tinydiarize` (`[SPEAKER_TURN]`)
 * local speaker segmentation.
 */
@RegisterClass(BaseSpeechToText, 'LocalWhisperSpeechToText')
export class LocalWhisperSpeechToText extends BaseSpeechToText {
    private readonly endpointUrl: string;
    private readonly defaultModel: string;
    private readonly fetchFn: LocalWhisperFetchFn;

    constructor(apiKey: string = 'local', config?: LocalWhisperConfig) {
        super(apiKey || 'local');
        const envUrl = typeof process !== 'undefined' ? process.env['MJ_LOCAL_WHISPER_URL'] : undefined;
        // Validate strictly at call time in SpeechToText() so ClassFactory construction never crashes
        // startup in environments where MJ_LOCAL_WHISPER_URL is unset or set to a sidecar address.
        this.endpointUrl = (config?.EndpointUrl || envUrl || DEFAULT_LOCAL_WHISPER_ENDPOINT).trim();
        this.defaultModel = (config?.DefaultModel || DEFAULT_LOCAL_WHISPER_MODEL).trim();
        this.fetchFn = config?.FetchFn ?? ((url, init) => fetch(url, init));
    }

    public async SpeechToText(params: SpeechToTextParams): Promise<SpeechResult> {
        const result = new SpeechResult();
        try {
            const trustedEndpoint = AssertLoopbackLocalWhisperUrl(this.endpointUrl);
            const audio = this.resolveAudio(params);
            const model = params.model || this.defaultModel;
            const form = new FormData();
            const fileName = params.fileName || 'audio.wav';
            const blobBytes = new Uint8Array(audio.buffer, audio.byteOffset, audio.byteLength);
            form.append('file', new Blob([new Uint8Array(blobBytes)], { type: 'audio/wav' }), fileName);
            form.append('model', model);
            form.append('response_format', 'verbose_json');
            if (params.language) {
                form.append('language', params.language);
            }
            if (params.prompt) {
                form.append('prompt', params.prompt);
            }
            if (typeof params.temperature === 'number' && Number.isFinite(params.temperature)) {
                form.append('temperature', String(params.temperature));
            }
            if (params.Diarize) {
                form.append('diarize', 'true');
                if (typeof params.SpeakerCountHint === 'number' && params.SpeakerCountHint > 0) {
                    form.append('speaker_count_hint', String(Math.floor(params.SpeakerCountHint)));
                }
            }

            const headers: Record<string, string> = {};
            if (this.apiKey && this.apiKey !== 'local') {
                headers['Authorization'] = `Bearer ${this.apiKey}`;
            }

            const response = await this.fetchFn(trustedEndpoint, {
                method: 'POST',
                headers,
                body: form,
                redirect: 'error',
                signal: params.CancellationToken,
            });

            if (!response.ok) {
                const bodyText = await response.text().catch(() => '');
                const sanitizedDetail = bodyText
                    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
                    .slice(0, MAX_LOCAL_WHISPER_LOG_ERROR_CHARS);
                console.error(
                    `LocalWhisperSpeechToText HTTP ${response.status}: ${sanitizedDetail || response.statusText}`
                );
                throw new Error(`Local Whisper transcription request failed (HTTP ${response.status}).`);
            }

            const payload = (await response.json()) as RawLocalWhisperResponse;
            const segments = parseLocalWhisperSegments(payload, Boolean(params.Diarize));
            const fullText = (payload.text ?? '').trim() || segments.map((s) => s.Text).join(' ').trim();

            if (!fullText) {
                throw new Error('Local Whisper transcription returned no text; the audio may be silent or unreadable.');
            }

            result.success = true;
            result.content = fullText;
            if (segments.length > 0) {
                result.Segments = segments;
            }
            result.DiarizationMethod = segments.some((s) => Boolean(s.SpeakerKey)) ? 'LocalDiarization' : 'None';
            result.ExecutionLocation = 'Local';

            const durationSec = resolveReportedDurationSeconds(payload, segments);
            if (durationSec != null && durationSec > 0) {
                result.usage = ModelUsage.ForMedia('Seconds', durationSec);
            }
        } catch (error) {
            result.success = false;
            result.errorMessage = error instanceof Error ? error.message : String(error);
            result.errorInfo = IsRequestAborted(error, params.CancellationToken)
                ? BuildCancellationErrorInfo({ error, signal: params.CancellationToken, provider: 'LocalWhisper' })
                : ErrorAnalyzer.analyzeError(error, 'LocalWhisper');
        }
        return result;
    }

    public async GetModels(): Promise<AudioModel[]> {
        return [
            {
                id: DEFAULT_LOCAL_WHISPER_MODEL,
                name: 'Whisper Large v3 Turbo (Local)',
                supportsTextToSpeech: false,
                supportsVoiceConversion: false,
                supportsStyle: false,
                supportsSpeakerBoost: false,
                supportsFineTuning: false,
            },
            {
                id: 'whisper-medium.en',
                name: 'Whisper Medium EN (Local)',
                supportsTextToSpeech: false,
                supportsVoiceConversion: false,
                supportsStyle: false,
                supportsSpeakerBoost: false,
                supportsFineTuning: false,
            },
        ];
    }

    public async GetSupportedMethods(): Promise<string[]> {
        return ['SpeechToText', 'GetModels'];
    }

    private resolveAudio(params: SpeechToTextParams): Buffer {
        if (params.audioData && params.audioData.byteLength > 0) {
            return params.audioData;
        }
        if (params.audioFile && params.audioFile.length > 0) {
            return Buffer.from(params.audioFile, 'base64');
        }
        throw new Error('LocalWhisperSpeechToText requires either audioData (Buffer) or audioFile (base64 string)');
    }
}

/**
 * Generates a valid mono 16 kHz PCM16 WAV buffer of the requested duration and runs it through
 * a {@link BaseSpeechToText} driver to measure real-time factor (RTF) on the local machine.
 */
export async function BenchmarkLocalWhisper(
    driver: BaseSpeechToText,
    options?: { DurationMs?: number; Model?: string; Diarize?: boolean }
): Promise<LocalWhisperBenchmarkResult> {
    const durationMs = Math.max(500, Math.floor(options?.DurationMs ?? 5_000));
    const model = options?.Model ?? DEFAULT_LOCAL_WHISPER_MODEL;
    const wav = buildSyntheticPcm16Wav(durationMs, 16_000);

    const params = new SpeechToTextParams();
    params.model = model;
    params.audioData = wav;
    params.fileName = 'benchmark.wav';
    params.Diarize = options?.Diarize ?? true;

    const start = performance.now();
    const res = await driver.SpeechToText(params);
    const wallClockMs = Math.max(0.01, performance.now() - start);

    return {
        Model: model,
        AudioDurationMs: durationMs,
        WallClockMs: Math.round(wallClockMs * 100) / 100,
        RealTimeFactor: Math.round((wallClockMs / durationMs) * 10_000) / 10_000,
        SegmentCount: res.Segments?.length ?? 0,
        Success: res.success,
        ErrorMessage: res.errorMessage,
    };
}

function buildSyntheticPcm16Wav(durationMs: number, sampleRate: number): Buffer {
    const sampleCount = Math.floor((durationMs / 1000) * sampleRate);
    const dataBytes = sampleCount * 2;
    const buf = Buffer.alloc(PCM16_HEADER_BYTES + dataBytes);
    buf.write('RIFF', 0, 'ascii');
    buf.writeUInt32LE(36 + dataBytes, 4);
    buf.write('WAVE', 8, 'ascii');
    buf.write('fmt ', 12, 'ascii');
    buf.writeUInt32LE(16, 16);
    buf.writeUInt16LE(1, 20); // PCM
    buf.writeUInt16LE(1, 22); // mono
    buf.writeUInt32LE(sampleRate, 24);
    buf.writeUInt32LE(sampleRate * 2, 28);
    buf.writeUInt16LE(2, 32);
    buf.writeUInt16LE(16, 34);
    buf.write('data', 36, 'ascii');
    buf.writeUInt32LE(dataBytes, 40);
    // Low-amplitude 440 Hz tone so synthetic benchmark audio is non-silent PCM16
    for (let i = 0; i < sampleCount; i++) {
        const sample = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 1200);
        buf.writeInt16LE(sample, PCM16_HEADER_BYTES + i * 2);
    }
    return buf;
}

function parseLocalWhisperSegments(payload: RawLocalWhisperResponse, diarizeRequested: boolean): SpeechTranscriptSegment[] {
    if (Array.isArray(payload.segments) && payload.segments.length > 0) {
        return parseOpenAICompatSegments(payload.segments, diarizeRequested);
    }
    if (Array.isArray(payload.transcription) && payload.transcription.length > 0) {
        return parseWhisperCppItems(payload.transcription, diarizeRequested);
    }
    return [];
}

function parseOpenAICompatSegments(raw: RawOpenAICompatSegment[], diarizeRequested: boolean): SpeechTranscriptSegment[] {
    const out: SpeechTranscriptSegment[] = [];
    let speakerIdx = 0;
    for (const seg of raw) {
        let text = typeof seg.text === 'string' ? seg.text.trim() : '';
        if (!text) continue;
        const hasTurnMarker = text.includes(SPEAKER_TURN_MARKER);
        if (hasTurnMarker) {
            text = text.replaceAll(SPEAKER_TURN_MARKER, '').trim();
        }
        if (!text) {
            if (hasTurnMarker) speakerIdx += 1;
            continue;
        }
        const startMs = typeof seg.start === 'number' && Number.isFinite(seg.start) ? Math.max(0, Math.round(seg.start * 1000)) : 0;
        const endMs = typeof seg.end === 'number' && Number.isFinite(seg.end) ? Math.max(startMs, Math.round(seg.end * 1000)) : startMs;
        const speakerKey =
            typeof seg.speaker === 'string' && seg.speaker.trim().length > 0
                ? seg.speaker.trim()
                : diarizeRequested
                  ? `SPEAKER_${String(speakerIdx).padStart(2, '0')}`
                  : undefined;
        let words: SpeechTranscriptWord[] | undefined;
        if (Array.isArray(seg.words) && seg.words.length > 0) {
            words = seg.words
                .filter((w) => typeof w.word === 'string' && w.word.trim().length > 0)
                .map((w) => {
                    const ws = typeof w.start === 'number' && Number.isFinite(w.start) ? Math.max(0, Math.round(w.start * 1000)) : startMs;
                    const we = typeof w.end === 'number' && Number.isFinite(w.end) ? Math.max(ws, Math.round(w.end * 1000)) : ws;
                    return {
                        Word: w.word!.trim(),
                        StartMs: ws,
                        EndMs: we,
                        Confidence: typeof w.probability === 'number' ? w.probability : undefined,
                    };
                });
        }
        out.push({
            StartMs: startMs,
            EndMs: endMs,
            SpeakerKey: speakerKey,
            SpeakerLabel: speakerKey,
            Text: text,
            Words: words,
            IsFinal: true,
        });
        if (hasTurnMarker) {
            speakerIdx += 1;
        }
    }
    return out;
}

function parseWhisperCppItems(raw: RawWhisperCppItem[], diarizeRequested: boolean): SpeechTranscriptSegment[] {
    const out: SpeechTranscriptSegment[] = [];
    let speakerIdx = 0;
    for (const item of raw) {
        let text = typeof item.text === 'string' ? item.text.trim() : '';
        if (!text) continue;
        const hasTurnMarker = text.includes(SPEAKER_TURN_MARKER);
        if (hasTurnMarker) {
            text = text.replaceAll(SPEAKER_TURN_MARKER, '').trim();
        }
        if (!text) {
            if (hasTurnMarker) speakerIdx += 1;
            continue;
        }
        const startMs = Math.max(0, Math.round(item.offsets?.from ?? 0));
        const endMs = Math.max(startMs, Math.round(item.offsets?.to ?? startMs));
        const speakerKey =
            typeof item.speaker === 'string' && item.speaker.trim().length > 0
                ? item.speaker.trim()
                : diarizeRequested
                  ? `SPEAKER_${String(speakerIdx).padStart(2, '0')}`
                  : undefined;
        out.push({
            StartMs: startMs,
            EndMs: endMs,
            SpeakerKey: speakerKey,
            SpeakerLabel: speakerKey,
            Text: text,
            IsFinal: true,
        });
        if (hasTurnMarker) {
            speakerIdx += 1;
        }
    }
    return out;
}

function resolveReportedDurationSeconds(
    payload: RawLocalWhisperResponse,
    segments: SpeechTranscriptSegment[]
): number | undefined {
    if (typeof payload.duration === 'number' && Number.isFinite(payload.duration) && payload.duration > 0) {
        return payload.duration;
    }
    if (segments.length > 0) {
        const maxEndMs = Math.max(...segments.map((s) => s.EndMs));
        if (maxEndMs > 0) {
            return maxEndMs / 1000;
        }
    }
    return undefined;
}
