import {
    File as GeminiUploadedFile,
    GenerateContentConfig,
    GenerateContentResponse,
    GenerateContentResponseUsageMetadata,
    GoogleGenAI,
    Part,
} from '@google/genai';
import {
    AbortableDelay,
    AIErrorInfo,
    AudioModel,
    BaseSpeechToText,
    BuildCancellationErrorInfo,
    ErrorAnalyzer,
    IsRequestAborted,
    ModelUsage,
    ParseSystemOneCredential,
    RedactSecret,
    SpeechResult,
    SpeechToTextParams,
    SpeechTranscriptSegment,
    ThrowIfAborted,
} from '@memberjunction/ai';
import { RegisterClass } from '@memberjunction/global';
import { AcceptsCustomSampling } from '../geminiSampling';

/**
 * Default Gemini model for speech-to-text when a caller pins none. Matches the primary active
 * Google Flash model in MJ's AI model catalog.
 */
const DEFAULT_STT_MODEL = 'gemini-3.8-flash';

/**
 * Gemini's `generateContent` endpoint enforces a 20 MB total request ceiling; 18 MiB leaves
 * headroom for base64 expansion and JSON framing before automatically switching to the Files API.
 */
export const MAX_INLINE_AUDIO_BYTES = 18 * 1024 * 1024; // 18 MiB threshold under Gemini's 20 MB inline request ceiling

/**
 * Hard upload ceiling of the Gemini Files API (2 GiB per file).
 */
const MAX_FILES_API_AUDIO_BYTES = 2 * 1024 * 1024 * 1024; // Gemini Files API 2 GiB maximum file size

/**
 * Polling interval while waiting for a Gemini Files API audio upload to leave `PROCESSING`.
 */
const FILE_PROCESSING_POLL_INTERVAL_MS = 1_000; // 1s poll cadence for Files API ingestion state

/**
 * Maximum time to wait for a Gemini Files API upload to become `ACTIVE` before failing.
 */
const MAX_FILE_PROCESSING_WAIT_MS = 120_000; // 2-minute ceiling for Files API audio ingestion

/** Finish reasons indicating Gemini refused to produce a usable transcript. */
const BLOCKED_FINISH_REASONS: ReadonlySet<string> = new Set([
    'SAFETY',
    'RECITATION',
    'BLOCKLIST',
    'PROHIBITED_CONTENT',
    'MODEL_ARMOR',
]);

/** Extension-to-MIME lookup for audio formats supported by Gemini's multimodal audio input. */
const AUDIO_EXTENSION_MIME_TYPES: Readonly<Record<string, string>> = {
    '.wav': 'audio/wav',
    '.mp3': 'audio/mpeg',
    '.m4a': 'audio/mp4',
    '.mp4': 'audio/mp4',
    '.aac': 'audio/aac',
    '.ogg': 'audio/ogg',
    '.oga': 'audio/ogg',
    '.opus': 'audio/ogg',
    '.webm': 'audio/webm',
    '.flac': 'audio/flac',
    '.aiff': 'audio/aiff',
    '.aif': 'audio/aiff',
};

interface ResolvedAudioPayload {
    bytes: Buffer;
    mimeType: string;
}

interface RawGeminiSegment {
    startMs?: unknown;
    endMs?: unknown;
    speakerKey?: unknown;
    speakerLabel?: unknown;
    text?: unknown;
}

interface RawGeminiTranscriptPayload {
    text?: unknown;
    durationSeconds?: unknown;
    segments?: unknown;
}

interface ParsedTranscript {
    text: string;
    segments: SpeechTranscriptSegment[];
    durationSeconds?: number;
    isStructuredJson: boolean;
}

/** Raised when the driver's API key / MJ Platform Credential JSON is malformed or missing `apiKey`. */
class GeminiCredentialError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'GeminiCredentialError';
    }
}

/**
 * Detects an audio MIME type from an explicit hint (e.g., a data-URL header), the original
 * `fileName` extension, or container magic bytes. Defaults to `audio/mpeg` when none match.
 */
export function DetectAudioMimeType(audio: Buffer, fileName?: string, explicitMimeType?: string): string {
    const normalizedExplicit = explicitMimeType?.trim().toLowerCase();
    if (normalizedExplicit && normalizedExplicit.startsWith('audio/')) {
        return normalizedExplicit;
    }

    const fromExtension = mimeTypeFromFileName(fileName);
    if (fromExtension) {
        return fromExtension;
    }

    return mimeTypeFromMagicBytes(audio) ?? 'audio/mpeg';
}

function mimeTypeFromFileName(fileName: string | undefined): string | undefined {
    if (!fileName) {
        return undefined;
    }
    const trimmed = fileName.trim().toLowerCase();
    const dotIndex = trimmed.lastIndexOf('.');
    if (dotIndex < 0) {
        return undefined;
    }
    return AUDIO_EXTENSION_MIME_TYPES[trimmed.slice(dotIndex)];
}

function mimeTypeFromMagicBytes(audio: Buffer): string | undefined {
    if (audio.byteLength >= 12 && audio.toString('ascii', 0, 4) === 'RIFF' && audio.toString('ascii', 8, 12) === 'WAVE') {
        return 'audio/wav';
    }
    if (audio.byteLength >= 4 && audio.toString('ascii', 0, 4) === 'fLaC') {
        return 'audio/flac';
    }
    if (audio.byteLength >= 4 && audio.toString('ascii', 0, 4) === 'OggS') {
        return 'audio/ogg';
    }
    if (audio.byteLength >= 4 && audio[0] === 0x1a && audio[1] === 0x45 && audio[2] === 0xdf && audio[3] === 0xa3) {
        return 'audio/webm';
    }
    if (audio.byteLength >= 8 && audio.toString('ascii', 4, 8) === 'ftyp') {
        return 'audio/mp4';
    }
    if (audio.byteLength >= 3 && audio.toString('ascii', 0, 3) === 'ID3') {
        return 'audio/mpeg';
    }
    if (audio.byteLength >= 2 && audio[0] === 0xff && (audio[1] & 0xe0) === 0xe0) {
        return 'audio/mpeg';
    }
    return undefined;
}

/**
 * Google Gemini multimodal speech-to-text implementation of {@link BaseSpeechToText}.
 *
 * Uses `@google/genai` `models.generateContent` with structured JSON output to return a full
 * transcript, timestamped {@link SpeechTranscriptSegment} entries, and optional cloud speaker
 * diarization (`DiarizationMethod: 'CloudDiarization'`). Payloads up to 18 MiB are sent inline;
 * larger payloads are uploaded through the Gemini Files API and deleted in a `finally` block.
 */
@RegisterClass(BaseSpeechToText, 'GeminiSpeechToText')
export class GeminiSpeechToText extends BaseSpeechToText {
    private geminiClient: GoogleGenAI | null = null;
    private geminiClientPromise: Promise<GoogleGenAI> | null = null;
    private resolvedApiKey: string | null = null;

    constructor(apiKey: string) {
        super(apiKey);
    }

    /**
     * Factory method for creating the underlying {@link GoogleGenAI} client.
     * Parses MJ Platform Credentials JSON (`{"apiKey":"..."}`) when supplied as JSON,
     * and subclasses or tests can override this to customize endpoint or auth options.
     */
    protected async CreateClient(): Promise<GoogleGenAI> {
        const apiKey = this.resolveApiKey();
        return new GoogleGenAI({ apiKey });
    }

    /**
     * Transcribes audio supplied via `params.audioData` (Buffer/Uint8Array) or `params.audioFile`
     * (base64 string or data URL) using a Google Gemini multimodal model.
     */
    public async SpeechToText(params: SpeechToTextParams): Promise<SpeechResult> {
        const result = new SpeechResult();
        try {
            ThrowIfAborted(params.CancellationToken, 'Gemini');
            const payload = this.resolveAudioPayload(params);
            const modelName = params.model?.trim() || DEFAULT_STT_MODEL;
            const client = await this.ensureGeminiClient();

            const response = await this.executeTranscription(client, modelName, payload, params);
            const rawText = this.extractResponseText(response);
            const parsed = this.parseTranscriptResponse(rawText, Boolean(params.Diarize));

            if (!parsed.isStructuredJson && parsed.text.trim().length === 0) {
                throw new Error('Gemini transcription returned no text; the audio may be silent or in an unsupported format');
            }

            this.populateSuccessResult(result, parsed, response.usageMetadata, Boolean(params.Diarize));
        } catch (error: unknown) {
            this.populateErrorResult(result, error, params.CancellationToken);
        }
        return result;
    }

    /**
     * Returns the Google Gemini models advertised by this driver for speech-to-text.
     */
    public async GetModels(): Promise<AudioModel[]> {
        return [
            {
                id: 'gemini-3.8-flash',
                name: 'Gemini 3.8 Flash (Speech to Text)',
                supportsTextToSpeech: false,
                supportsVoiceConversion: false,
                supportsStyle: false,
                supportsSpeakerBoost: false,
                supportsFineTuning: false,
            },
            {
                id: 'gemini-3.5-flash-lite',
                name: 'Gemini 3.5 Flash-Lite (Speech to Text)',
                supportsTextToSpeech: false,
                supportsVoiceConversion: false,
                supportsStyle: false,
                supportsSpeakerBoost: false,
                supportsFineTuning: false,
            },
        ];
    }

    /**
     * Returns the method names implemented by this speech-to-text driver.
     */
    public async GetSupportedMethods(): Promise<string[]> {
        return ['SpeechToText', 'GetModels'];
    }

    private async ensureGeminiClient(): Promise<GoogleGenAI> {
        if (this.geminiClient) {
            return this.geminiClient;
        }
        if (!this.geminiClientPromise) {
            this.geminiClientPromise = this.CreateClient().catch((err: unknown) => {
                // Clear rejected promise so subsequent retries (e.g. after updating settings) aren't stuck on a stale rejection.
                this.geminiClientPromise = null;
                throw err;
            });
        }
        this.geminiClient = await this.geminiClientPromise;
        return this.geminiClient;
    }

    private resolveApiKey(): string {
        const raw = this.apiKey ?? '';
        const trimmed = raw.trim();
        const credential = ParseSystemOneCredential(raw);
        if (credential.ParseError) {
            throw new GeminiCredentialError(`Gemini SpeechToText: ${credential.ParseError}`);
        }
        if (trimmed.startsWith('{') && !credential.APIKey) {
            throw new GeminiCredentialError(
                'Gemini SpeechToText: JSON credential is missing a non-empty "apiKey" field'
            );
        }
        this.resolvedApiKey = credential.APIKey;
        return credential.APIKey;
    }

    private resolveAudioPayload(params: SpeechToTextParams): ResolvedAudioPayload {
        if (params.audioData && params.audioData.byteLength > 0) {
            const raw: Buffer | Uint8Array = params.audioData;
            const bytes = Buffer.isBuffer(raw)
                ? raw
                : Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
            return { bytes, mimeType: DetectAudioMimeType(bytes, params.fileName) };
        }
        if (params.audioFile && params.audioFile.trim().length > 0) {
            return this.decodeBase64Audio(params.audioFile, params.fileName);
        }
        throw new Error('SpeechToText requires either audioData (Buffer/Uint8Array) or audioFile (base64 string)');
    }

    private decodeBase64Audio(rawAudioFile: string, fileName: string | undefined): ResolvedAudioPayload {
        const trimmed = rawAudioFile.trim();
        let base64Body = trimmed;
        let explicitMimeType: string | undefined;

        if (trimmed.slice(0, 5).toLowerCase() === 'data:') {
            const commaIdx = trimmed.indexOf(',');
            if (commaIdx < 0) {
                throw new Error('SpeechToText audioFile data URL is missing a comma separator before base64 data');
            }
            const headerTokens = trimmed
                .slice(5, commaIdx)
                .split(';')
                .map((token) => token.trim())
                .filter((token) => token.length > 0);
            const hasBase64Token = headerTokens.some((token) => token.toLowerCase() === 'base64');
            if (!hasBase64Token) {
                throw new Error('SpeechToText audioFile data URL must include the ";base64" encoding token');
            }
            const firstToken = headerTokens[0]?.toLowerCase();
            if (firstToken && firstToken !== 'base64') {
                explicitMimeType = firstToken;
            }
            base64Body = trimmed.slice(commaIdx + 1);
        }

        const bytes = Buffer.from(base64Body, 'base64');
        if (bytes.byteLength === 0) {
            throw new Error('SpeechToText audioFile decoded to 0 bytes; expected valid base64 audio data');
        }
        return { bytes, mimeType: DetectAudioMimeType(bytes, fileName, explicitMimeType) };
    }

    private async executeTranscription(
        client: GoogleGenAI,
        modelName: string,
        payload: ResolvedAudioPayload,
        params: SpeechToTextParams
    ): Promise<GenerateContentResponse> {
        const config = this.buildGenerateConfig(modelName, params);
        const instructionPart: Part = { text: this.buildTranscriptionPrompt(params) };

        if (payload.bytes.byteLength <= MAX_INLINE_AUDIO_BYTES) {
            const audioPart: Part = {
                inlineData: { mimeType: payload.mimeType, data: payload.bytes.toString('base64') },
            };
            return client.models.generateContent({ model: modelName, contents: [audioPart, instructionPart], config });
        }

        return this.executeViaFilesApi(client, modelName, payload, instructionPart, config, params);
    }

    private async executeViaFilesApi(
        client: GoogleGenAI,
        modelName: string,
        payload: ResolvedAudioPayload,
        instructionPart: Part,
        config: GenerateContentConfig,
        params: SpeechToTextParams
    ): Promise<GenerateContentResponse> {
        if (payload.bytes.byteLength > MAX_FILES_API_AUDIO_BYTES) {
            throw new Error(
                `Audio is ${(payload.bytes.byteLength / (1024 * 1024)).toFixed(1)}MB, exceeding Gemini Files API's 2048MB limit`
            );
        }
        const blobBytes = new Uint8Array(payload.bytes.buffer, payload.bytes.byteOffset, payload.bytes.byteLength);
        const blob = new Blob([new Uint8Array(blobBytes)], { type: payload.mimeType });
        const uploaded = await client.files.upload({
            file: blob,
            config: {
                mimeType: payload.mimeType,
                displayName: params.fileName || 'audio',
                abortSignal: params.CancellationToken,
            },
        });
        try {
            const readyFile = await this.waitForUploadedFileActive(client, uploaded, params.CancellationToken);
            if (!readyFile.uri) {
                throw new Error('Gemini Files API upload succeeded without returning a file URI');
            }
            const filePart: Part = {
                fileData: { fileUri: readyFile.uri, mimeType: readyFile.mimeType || payload.mimeType },
            };
            return await client.models.generateContent({ model: modelName, contents: [filePart, instructionPart], config });
        } finally {
            if (uploaded.name) {
                await client.files.delete({ name: uploaded.name }).catch(() => undefined);
            }
        }
    }

    private async waitForUploadedFileActive(
        client: GoogleGenAI,
        uploaded: GeminiUploadedFile,
        signal: AbortSignal | undefined
    ): Promise<GeminiUploadedFile> {
        let current = uploaded;
        const deadline = Date.now() + MAX_FILE_PROCESSING_WAIT_MS;
        while (current.state === 'PROCESSING') {
            ThrowIfAborted(signal, 'Gemini');
            if (Date.now() >= deadline) {
                throw new Error('Gemini Files API processing timeout waiting for uploaded audio to become ACTIVE');
            }
            await AbortableDelay(FILE_PROCESSING_POLL_INTERVAL_MS, signal);
            if (!current.name) {
                break;
            }
            current = await client.files.get({ name: current.name, config: { abortSignal: signal } });
        }
        if (current.state === 'FAILED') {
            throw new Error(`Gemini Files API failed to process uploaded audio: ${current.error?.message || 'unknown error'}`);
        }
        return current;
    }

    private buildGenerateConfig(modelName: string, params: SpeechToTextParams): GenerateContentConfig {
        const config: GenerateContentConfig = {
            responseMimeType: 'application/json',
            responseJsonSchema: this.buildTranscriptionSchema(Boolean(params.Diarize)),
        };
        if (
            typeof params.temperature === 'number' &&
            Number.isFinite(params.temperature) &&
            AcceptsCustomSampling(modelName)
        ) {
            config.temperature = params.temperature;
        }
        if (params.CancellationToken) {
            config.abortSignal = params.CancellationToken;
        }
        return config;
    }

    private buildTranscriptionPrompt(params: SpeechToTextParams): string {
        const lines: string[] = [
            'Transcribe the provided audio accurately and verbatim into structured JSON.',
            'Return an object with keys: "text" (full transcript string), "durationSeconds" (approximate total audio duration in seconds as a number), and "segments" (ordered list of timestamped utterances).',
            'Each segment must include "startMs" (integer milliseconds from audio start), "endMs" (integer milliseconds >= startMs), and "text" (utterance text).',
            'If the audio contains only silence, background noise, or non-speech sound with no spoken words, return {"text": "", "segments": []} — never invent, guess, or insert filler phrases such as "Thank you.".',
        ];
        if (params.Diarize) {
            lines.push(
                'Perform speaker diarization: assign each distinct speaker a consistent machine key in "speakerKey" ("SPEAKER_00", "SPEAKER_01", ...) and a human-readable label in "speakerLabel" ("Speaker 1", "Speaker 2", ...).'
            );
            if (typeof params.SpeakerCountHint === 'number' && Number.isFinite(params.SpeakerCountHint) && params.SpeakerCountHint > 0) {
                lines.push(`Expected number of distinct speakers: approximately ${Math.floor(params.SpeakerCountHint)}.`);
            }
        }
        if (params.language && params.language.trim().length > 0) {
            lines.push(`Primary spoken language (ISO 639-1): ${params.language.trim()}.`);
        }
        if (params.prompt && params.prompt.trim().length > 0) {
            lines.push(`Vocabulary, spelling, and context guidance: ${params.prompt.trim()}`);
        }
        return lines.join('\n');
    }

    private buildTranscriptionSchema(diarize: boolean): Record<string, unknown> {
        const segmentProperties: Record<string, unknown> = {
            startMs: { type: 'number', description: 'Segment start offset in milliseconds from the beginning of the audio.' },
            endMs: { type: 'number', description: 'Segment end offset in milliseconds from the beginning of the audio.' },
            text: { type: 'string', description: 'Verbatim transcribed utterance for this segment.' },
        };
        const requiredSegmentFields = ['startMs', 'endMs', 'text'];
        if (diarize) {
            segmentProperties['speakerKey'] = { type: 'string', description: 'Stable speaker identifier such as SPEAKER_00 or SPEAKER_01.' };
            segmentProperties['speakerLabel'] = { type: 'string', description: 'Human-readable speaker display label such as Speaker 1 or Speaker 2.' };
            requiredSegmentFields.push('speakerKey', 'speakerLabel');
        }
        return {
            type: 'object',
            properties: {
                text: { type: 'string', description: 'Full verbatim transcript text.' },
                durationSeconds: { type: 'number', description: 'Total audio duration in seconds.' },
                segments: {
                    type: 'array',
                    items: {
                        type: 'object',
                        properties: segmentProperties,
                        required: requiredSegmentFields,
                    },
                },
            },
            required: ['text', 'segments'],
        };
    }

    private extractResponseText(response: GenerateContentResponse): string {
        const candidates = response.candidates;
        if (!candidates || candidates.length === 0) {
            const blockReason = response.promptFeedback?.blockReason;
            const detail = blockReason ? `: Blocked (${blockReason})` : '';
            throw new Error(`No output received from Gemini${detail}`);
        }

        const candidate = candidates[0];
        const finishReason = candidate.finishReason;
        if (finishReason && BLOCKED_FINISH_REASONS.has(finishReason)) {
            throw new Error(`Gemini transcription blocked by model: ${finishReason}`);
        }

        return (candidate.content?.parts ?? [])
            .filter((part) => Boolean(part.text) && !part.thought)
            .map((part) => part.text ?? '')
            .join('')
            .trim();
    }

    private parseTranscriptResponse(rawText: string, diarizeRequested: boolean): ParsedTranscript {
        const jsonCandidate = stripCodeFences(rawText);
        const parsed = tryParseObject(jsonCandidate);
        if (!parsed) {
            return { text: rawText.trim(), segments: [], isStructuredJson: false };
        }

        const segments = this.parseSegments(parsed.segments, diarizeRequested);
        const explicitText = typeof parsed.text === 'string' ? parsed.text.trim() : '';
        const text = explicitText || segments.map((s) => s.Text).join(' ').trim();
        const durationSeconds = this.resolveDurationSeconds(parsed.durationSeconds, segments);
        return { text, segments, durationSeconds, isStructuredJson: true };
    }

    private parseSegments(rawSegments: unknown, diarizeRequested: boolean): SpeechTranscriptSegment[] {
        if (!Array.isArray(rawSegments)) {
            return [];
        }
        const speakerState: SpeakerNormalizationState = {
            usedKeys: new Set<string>(),
            labelToKey: new Map<string, string>(),
        };
        const segments: SpeechTranscriptSegment[] = [];
        for (const item of rawSegments) {
            if (!item || typeof item !== 'object') {
                continue;
            }
            const seg = this.normalizeSegment(item as RawGeminiSegment, diarizeRequested, speakerState);
            if (seg) {
                segments.push(seg);
            }
        }
        return segments;
    }

    private normalizeSegment(
        raw: RawGeminiSegment,
        diarizeRequested: boolean,
        speakerState: SpeakerNormalizationState
    ): SpeechTranscriptSegment | null {
        const text = typeof raw.text === 'string' ? raw.text.trim() : '';
        if (text.length === 0) {
            return null;
        }
        const startMs = typeof raw.startMs === 'number' && Number.isFinite(raw.startMs) ? Math.max(0, Math.round(raw.startMs)) : 0;
        const endMs = typeof raw.endMs === 'number' && Number.isFinite(raw.endMs) ? Math.max(startMs, Math.round(raw.endMs)) : startMs;

        const segment: SpeechTranscriptSegment = { StartMs: startMs, EndMs: endMs, Text: text, IsFinal: true };
        if (diarizeRequested) {
            const speaker = normalizeSpeakerAttribution(raw.speakerKey, raw.speakerLabel, speakerState);
            if (speaker) {
                segment.SpeakerKey = speaker.speakerKey;
                segment.SpeakerLabel = speaker.speakerLabel;
            }
        }
        return segment;
    }

    private resolveDurationSeconds(rawDuration: unknown, segments: SpeechTranscriptSegment[]): number | undefined {
        if (typeof rawDuration === 'number' && Number.isFinite(rawDuration) && rawDuration > 0) {
            return rawDuration;
        }
        if (segments.length > 0) {
            const maxEndMs = Math.max(...segments.map((s) => s.EndMs));
            if (maxEndMs > 0) {
                return maxEndMs / 1000;
            }
        }
        return undefined;
    }

    private populateSuccessResult(
        result: SpeechResult,
        parsed: ParsedTranscript,
        usageMetadata: GenerateContentResponseUsageMetadata | undefined,
        diarizeRequested: boolean
    ): void {
        result.success = true;
        result.content = parsed.text;
        result.ExecutionLocation = 'Cloud';
        if (parsed.isStructuredJson) {
            result.Segments = parsed.segments;
        } else if (parsed.segments.length > 0) {
            result.Segments = parsed.segments;
        }
        if (parsed.durationSeconds != null && parsed.durationSeconds > 0) {
            result.DurationSeconds = parsed.durationSeconds;
        }
        const hasSpeakerAttribution = diarizeRequested && parsed.segments.some((s) => Boolean(s.SpeakerKey));
        result.DiarizationMethod = hasSpeakerAttribution ? 'CloudDiarization' : 'None';
        result.usage = this.buildUsage(usageMetadata);
    }

    private buildUsage(metadata: GenerateContentResponseUsageMetadata | undefined): ModelUsage | undefined {
        const cached = metadata?.cachedContentTokenCount ?? 0;
        const promptTokens = Math.max(0, (metadata?.promptTokenCount ?? 0) - cached);
        const completionTokens = (metadata?.candidatesTokenCount ?? 0) + (metadata?.thoughtsTokenCount ?? 0);
        if (promptTokens + completionTokens + cached > 0) {
            const usage = new ModelUsage(promptTokens, completionTokens);
            usage.cacheReadTokens = cached;
            if (typeof metadata?.thoughtsTokenCount === 'number') {
                usage.thinkingTokens = Math.max(0, metadata.thoughtsTokenCount);
            }
            return usage;
        }
        // Gemini STT models are billed by tokens (Per 1M Tokens). Leave usage undefined rather than
        // emitting ModelUsage.ForMedia('Seconds', ...) so MJAIPromptRunEntityServer never fails
        // looking up a non-existent Seconds cost row. Duration rides on SpeechResult.DurationSeconds.
        return undefined;
    }

    private populateErrorResult(result: SpeechResult, error: unknown, signal: AbortSignal | undefined): void {
        const errorInfo = classifyGeminiSpeechError(error, signal);
        const rawMessage = error instanceof Error ? error.message : String(error || 'Unknown error occurred');
        const safeMessage = this.redactCredentials(rawMessage);
        result.success = false;
        result.errorMessage = safeMessage;
        result.errorInfo = errorInfo;
        console.error('Gemini SpeechToText error:', safeMessage, errorInfo);
    }

    private redactCredentials(text: string): string {
        let redacted = RedactSecret(text, this.apiKey);
        if (this.resolvedApiKey) {
            redacted = RedactSecret(redacted, this.resolvedApiKey);
        } else if (this.apiKey && this.apiKey.trim().startsWith('{')) {
            const parsed = ParseSystemOneCredential(this.apiKey);
            if (parsed.APIKey) {
                redacted = RedactSecret(redacted, parsed.APIKey);
            }
        }
        return redacted;
    }
}

function classifyGeminiSpeechError(error: unknown, signal: AbortSignal | undefined): AIErrorInfo {
    if (error instanceof GeminiCredentialError) {
        return { errorType: 'Authentication', severity: 'Retriable', canFailover: true };
    }
    if (IsRequestAborted(error, signal)) {
        return BuildCancellationErrorInfo({ error, signal, provider: 'Gemini' });
    }
    return ErrorAnalyzer.analyzeError(error, 'Gemini');
}

function stripCodeFences(raw: string): string {
    const trimmed = raw.trim();
    const fenced = /^```(?:json)?\s*\n?([\s\S]*?)\n?\s*```$/i.exec(trimmed);
    return fenced ? fenced[1].trim() : trimmed;
}

function tryParseObject(candidate: string): RawGeminiTranscriptPayload | null {
    if (!candidate.startsWith('{')) {
        return null;
    }
    try {
        const parsed: unknown = JSON.parse(candidate);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed as RawGeminiTranscriptPayload)
            : null;
    } catch {
        return null;
    }
}

interface SpeakerNormalizationState {
    usedKeys: Set<string>;
    labelToKey: Map<string, string>;
}

function normalizeSpeakerAttribution(
    rawKey: unknown,
    rawLabel: unknown,
    state: SpeakerNormalizationState
): { speakerKey: string; speakerLabel: string } | null {
    const keyStr = typeof rawKey === 'string' ? rawKey.trim() : '';
    const labelStr = typeof rawLabel === 'string' ? rawLabel.trim() : '';
    if (!keyStr && !labelStr) {
        return null;
    }
    if (keyStr && labelStr) {
        state.usedKeys.add(keyStr);
        state.labelToKey.set(labelStr.toLowerCase(), keyStr);
        return { speakerKey: keyStr, speakerLabel: labelStr };
    }
    if (keyStr) {
        state.usedKeys.add(keyStr);
        const numMatch = /(\d+)$/.exec(keyStr);
        const label = numMatch ? `Speaker ${parseInt(numMatch[1], 10) + 1}` : keyStr;
        state.labelToKey.set(label.toLowerCase(), keyStr);
        return { speakerKey: keyStr, speakerLabel: label };
    }
    const normalizedLookup = labelStr.toLowerCase();
    let assignedKey = state.labelToKey.get(normalizedLookup);
    if (!assignedKey) {
        let idx = 0;
        while (state.usedKeys.has(`SPEAKER_${String(idx).padStart(2, '0')}`)) {
            idx += 1;
        }
        assignedKey = `SPEAKER_${String(idx).padStart(2, '0')}`;
        state.usedKeys.add(assignedKey);
        state.labelToKey.set(normalizedLookup, assignedKey);
    }
    return { speakerKey: assignedKey, speakerLabel: labelStr };
}
