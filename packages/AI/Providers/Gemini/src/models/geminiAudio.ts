import {
    GenerateContentConfig,
    GenerateContentResponse,
    GenerateContentResponseUsageMetadata,
    GoogleGenAI,
} from '@google/genai';
import {
    AIErrorInfo,
    AudioModel,
    BaseTextToSpeech,
    BuildCancellationErrorInfo,
    ErrorAnalyzer,
    IsRequestAborted,
    ModelUsage,
    ParseSystemOneCredential,
    PronounciationDictionary,
    RedactSecret,
    SpeechResult,
    TextToSpeechParams,
    ThrowIfAborted,
    VoiceInfo,
} from '@memberjunction/ai';
import { RegisterClass } from '@memberjunction/global';

/** Default Gemini text-to-speech model aligned with `metadata/ai-models/.ai-models.json`. */
const DEFAULT_GEMINI_TTS_MODEL = 'gemini-3.1-flash-tts-preview';

/** Default prebuilt Gemini TTS voice when the caller omits `params.voice`. */
const DEFAULT_GEMINI_VOICE = 'Kore';

/** Default PCM sample rate emitted by Gemini native audio responses (24 kHz mono 16-bit PCM). */
const DEFAULT_PCM_SAMPLE_RATE = 24_000; // Gemini generateContent AUDIO output default rate

/** Standard RIFF/WAVE PCM header byte length (44 bytes). */
const WAV_HEADER_BYTES = 44; // Standard canonical 44-byte PCM WAV header

/** Bits per sample for linear 16-bit signed PCM (`audio/L16`). */
const PCM_BITS_PER_SAMPLE = 16; // 16-bit signed little-endian PCM

/** Mono channel count for Gemini native TTS output. */
const PCM_MONO_CHANNELS = 1; // Single-channel narration output

/** Finish reasons indicating Gemini refused to synthesize audio. */
const BLOCKED_FINISH_REASONS: ReadonlySet<string> = new Set([
    'SAFETY',
    'RECITATION',
    'BLOCKLIST',
    'PROHIBITED_CONTENT',
    'MODEL_ARMOR',
]);

/** Curated Google Gemini prebuilt TTS voices supported by Gemini 2.5 / 3.1 Flash TTS. */
const GEMINI_PREBUILT_VOICES: ReadonlyArray<VoiceInfo> = [
    { id: 'Kore', name: 'Kore', description: 'Firm, clear executive narration', category: 'prebuilt' },
    { id: 'Aoede', name: 'Aoede', description: 'Breezy, natural editorial warmth', category: 'prebuilt' },
    { id: 'Sulafat', name: 'Sulafat', description: 'Warm, articulate documentary voice', category: 'prebuilt' },
    { id: 'Charon', name: 'Charon', description: 'Informative, steady analytical host', category: 'prebuilt' },
    { id: 'Puck', name: 'Puck', description: 'Upbeat, energetic modern presenter', category: 'prebuilt' },
    { id: 'Fenrir', name: 'Fenrir', description: 'Deep, confident broadcast delivery', category: 'prebuilt' },
    { id: 'Zephyr', name: 'Zephyr', description: 'Bright, friendly conversational voice', category: 'prebuilt' },
    { id: 'Orus', name: 'Orus', description: 'Grounded, composed executive briefing', category: 'prebuilt' },
    { id: 'Leda', name: 'Leda', description: 'Youthful, articulate presenter', category: 'prebuilt' },
];

/** Raised when the driver's API key / MJ Platform Credential JSON is malformed or missing `apiKey`. */
class GeminiAudioCredentialError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'GeminiAudioCredentialError';
    }
}

/**
 * Wraps raw signed 16-bit little-endian PCM bytes in a canonical 44-byte RIFF/WAVE header so
 * browser `<audio>` elements, FFmpeg, and MJ File Storage receive a self-describing WAV file.
 */
export function WrapPcmAsWav(
    pcmBytes: Buffer,
    sampleRate: number = DEFAULT_PCM_SAMPLE_RATE,
    channels: number = PCM_MONO_CHANNELS,
): Buffer {
    const byteRate = sampleRate * channels * (PCM_BITS_PER_SAMPLE / 8);
    const blockAlign = channels * (PCM_BITS_PER_SAMPLE / 8);
    const header = Buffer.alloc(WAV_HEADER_BYTES);
    header.write('RIFF', 0, 4, 'ascii');
    header.writeUInt32LE(36 + pcmBytes.byteLength, 4);
    header.write('WAVE', 8, 4, 'ascii');
    header.write('fmt ', 12, 4, 'ascii');
    header.writeUInt32LE(16, 16); // Subchunk1Size for PCM
    header.writeUInt16LE(1, 20); // AudioFormat = 1 (PCM)
    header.writeUInt16LE(channels, 22);
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(byteRate, 28);
    header.writeUInt16LE(blockAlign, 32);
    header.writeUInt16LE(PCM_BITS_PER_SAMPLE, 34);
    header.write('data', 36, 4, 'ascii');
    header.writeUInt32LE(pcmBytes.byteLength, 40);
    return Buffer.concat([header, pcmBytes]);
}

function parsePcmSampleRate(mimeType: string): number {
    const match = /(?:^|;\s*)rate=(\d+)/i.exec(mimeType);
    if (!match) {
        return DEFAULT_PCM_SAMPLE_RATE;
    }
    const parsed = Number.parseInt(match[1], 10);
    return Number.isFinite(parsed) && parsed >= 8_000 && parsed <= 192_000
        ? parsed
        : DEFAULT_PCM_SAMPLE_RATE;
}

function isRawPcmMimeType(mimeType: string): boolean {
    const lower = mimeType.toLowerCase();
    return lower.startsWith('audio/l16') || lower.startsWith('audio/pcm');
}

function buildGeminiSpeechPrompt(params: TextToSpeechParams): string {
    const instructions = typeof params.instructions === 'string' ? params.instructions.trim() : '';
    const speed = params.voice_settings?.speed;
    const pacingHint =
        typeof speed === 'number' && Number.isFinite(speed) && Math.abs(speed - 1) >= 0.05
            ? `Pacing: speak at approximately ${speed.toFixed(2)}x normal speaking speed.`
            : '';
    const directives = [instructions, pacingHint].filter((d) => d.length > 0).join(' ');
    if (directives.length === 0) {
        return params.text;
    }
    return `Delivery guidance (do not speak this guidance aloud): ${directives}\n\nSpeak the following text verbatim:\n${params.text}`;
}

/**
 * Google Gemini native Text-to-Speech driver (`gemini-3.1-flash-tts-preview` / `gemini-2.5-flash-preview-tts`).
 *
 * Uses `@google/genai` `models.generateContent` with `responseModalities: ['AUDIO']` and
 * `speechConfig.voiceConfig.prebuiltVoiceConfig`. Raw PCM audio returned by Gemini (`audio/L16`)
 * is wrapped in a canonical WAV container automatically so downstream audio players and FFmpeg
 * pipelines decode it directly.
 */
@RegisterClass(BaseTextToSpeech, 'GeminiAudioGenerator')
export class GeminiAudioGenerator extends BaseTextToSpeech {
    private geminiClient: GoogleGenAI | null = null;
    private geminiClientPromise: Promise<GoogleGenAI> | null = null;
    private resolvedApiKey: string | null = null;

    constructor(apiKey: string) {
        super(apiKey);
    }

    /** Factory method for creating the underlying {@link GoogleGenAI} client (overridable in subclasses/tests). */
    protected async CreateClient(): Promise<GoogleGenAI> {
        const apiKey = this.resolveApiKey();
        return new GoogleGenAI({ apiKey });
    }

    /** Synthesizes speech using Google Gemini native audio generation. */
    public async CreateSpeech(params: TextToSpeechParams): Promise<SpeechResult> {
        const result = new SpeechResult();
        try {
            ThrowIfAborted(params.CancellationToken, 'Gemini');
            const text = params.text?.trim();
            if (!text) {
                throw new Error('Gemini CreateSpeech requires non-empty text');
            }
            const client = await this.ensureGeminiClient();
            const modelName = params.model_id?.trim() || DEFAULT_GEMINI_TTS_MODEL;
            const voiceName = params.voice?.trim() || DEFAULT_GEMINI_VOICE;

            const config: GenerateContentConfig = {
                responseModalities: ['AUDIO'],
                speechConfig: {
                    voiceConfig: {
                        prebuiltVoiceConfig: {
                            voiceName,
                        },
                    },
                },
                ...(params.CancellationToken ? { abortSignal: params.CancellationToken } : {}),
            };

            const response = await client.models.generateContent({
                model: modelName,
                contents: [{ role: 'user', parts: [{ text: buildGeminiSpeechPrompt(params) }] }],
                config,
            });

            const audioPart = this.extractInlineAudio(response);
            const rawBytes = Buffer.from(audioPart.DataBase64, 'base64');
            if (rawBytes.byteLength === 0) {
                throw new Error('Gemini TTS returned an empty audio payload');
            }

            const audioBuffer = isRawPcmMimeType(audioPart.MimeType)
                ? WrapPcmAsWav(rawBytes, parsePcmSampleRate(audioPart.MimeType))
                : rawBytes;

            result.success = true;
            result.data = audioBuffer;
            result.content = audioBuffer.toString('base64');
            result.usage = this.buildUsage(response.usageMetadata, text);
        } catch (error: unknown) {
            this.populateErrorResult(result, error, params.CancellationToken);
        }
        return result;
    }

    /** Returns the curated prebuilt Google Gemini TTS voices. */
    public async GetVoices(): Promise<VoiceInfo[]> {
        return GEMINI_PREBUILT_VOICES.map((voice) => ({ ...voice }));
    }

    /** Returns the Google Gemini TTS models supported by this driver. */
    public async GetModels(): Promise<AudioModel[]> {
        return [
            {
                id: DEFAULT_GEMINI_TTS_MODEL,
                name: 'Gemini 3.1 Flash TTS',
                supportsTextToSpeech: true,
                supportsVoiceConversion: false,
                supportsStyle: true,
                supportsSpeakerBoost: false,
                supportsFineTuning: false,
            },
            {
                id: 'gemini-2.5-flash-preview-tts',
                name: 'Gemini 2.5 Flash TTS',
                supportsTextToSpeech: true,
                supportsVoiceConversion: false,
                supportsStyle: true,
                supportsSpeakerBoost: false,
                supportsFineTuning: false,
            },
        ];
    }

    /** Gemini TTS does not use server-side pronunciation dictionary objects. */
    public async GetPronounciationDictionaries(): Promise<PronounciationDictionary[]> {
        return [];
    }

    /** Returns the supported methods of this text-to-speech driver. */
    public async GetSupportedMethods(): Promise<string[]> {
        return ['CreateSpeech', 'GetVoices', 'GetModels'];
    }

    private async ensureGeminiClient(): Promise<GoogleGenAI> {
        if (this.geminiClient) {
            return this.geminiClient;
        }
        if (!this.geminiClientPromise) {
            this.geminiClientPromise = this.CreateClient().catch((err: unknown) => {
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
            throw new GeminiAudioCredentialError(`Gemini TTS: ${credential.ParseError}`);
        }
        if (trimmed.startsWith('{') && !credential.APIKey) {
            throw new GeminiAudioCredentialError(
                'Gemini TTS: JSON credential is missing a non-empty "apiKey" field',
            );
        }
        this.resolvedApiKey = credential.APIKey;
        return credential.APIKey;
    }

    private extractInlineAudio(response: GenerateContentResponse): { DataBase64: string; MimeType: string } {
        const candidates = response.candidates;
        if (!candidates || candidates.length === 0) {
            const blockReason = response.promptFeedback?.blockReason;
            const detail = blockReason ? `: Blocked (${blockReason})` : '';
            throw new Error(`No audio output received from Gemini TTS${detail}`);
        }
        const candidate = candidates[0];
        const finishReason = candidate.finishReason;
        if (finishReason && BLOCKED_FINISH_REASONS.has(finishReason)) {
            throw new Error(`Gemini TTS generation blocked by model: ${finishReason}`);
        }

        const parts = candidate.content?.parts ?? [];
        for (const part of parts) {
            const data = part.inlineData?.data;
            if (typeof data === 'string' && data.length > 0) {
                return {
                    DataBase64: data,
                    MimeType: part.inlineData?.mimeType || 'audio/L16;codec=pcm;rate=24000',
                };
            }
        }
        throw new Error('Gemini TTS response did not include an inline audio part');
    }

    private buildUsage(
        metadata: GenerateContentResponseUsageMetadata | undefined,
        text: string,
    ): ModelUsage {
        const cached = metadata?.cachedContentTokenCount ?? 0;
        const promptTokens = Math.max(0, (metadata?.promptTokenCount ?? 0) - cached);
        const completionTokens = metadata?.candidatesTokenCount ?? 0;
        if (promptTokens + completionTokens + cached > 0) {
            const usage = new ModelUsage(promptTokens, completionTokens);
            usage.cacheReadTokens = cached;
            return usage;
        }
        return ModelUsage.ForMedia('Characters', Array.from(text).length, 0);
    }

    private populateErrorResult(result: SpeechResult, error: unknown, signal: AbortSignal | undefined): void {
        const errorInfo = classifyGeminiAudioError(error, signal);
        const rawMessage = error instanceof Error ? error.message : String(error || 'Unknown error occurred');
        const safeMessage = this.redactCredentials(rawMessage);
        result.success = false;
        result.errorMessage = safeMessage;
        result.errorInfo = errorInfo;
        console.error('Gemini TTS error:', safeMessage, errorInfo);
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

function classifyGeminiAudioError(error: unknown, signal: AbortSignal | undefined): AIErrorInfo {
    if (error instanceof GeminiAudioCredentialError) {
        return { errorType: 'Authentication', severity: 'Retriable', canFailover: true };
    }
    if (IsRequestAborted(error, signal)) {
        return BuildCancellationErrorInfo({ error, signal, provider: 'Gemini' });
    }
    return ErrorAnalyzer.analyzeError(error, 'Gemini');
}
