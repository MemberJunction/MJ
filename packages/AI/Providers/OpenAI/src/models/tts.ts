import { RegisterClass } from "@memberjunction/global";
import { AIErrorInfo, AudioSplitter, BaseAudioGenerator, BaseSpeechToText, BaseTextToSpeech, BuildCancellationErrorInfo, IsRequestAborted, TextToSpeechParams, SpeechResult, SpeechToTextParams, SpeechTranscriptSegment, SpeechTranscriptWord, TranscriptionPiece, VoiceInfo, AudioModel, ModelUsage, PronounciationDictionary, ErrorAnalyzer } from "@memberjunction/ai";
import { OpenAI, toFile } from "openai";

/**
 * OpenAI's documented upload ceiling for the transcription endpoint. Requests above it are
 * rejected outright, so it is a hard boundary rather than a tuning knob.
 */
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

/**
 * Leave headroom under the ceiling: multipart framing and the form fields ride along with the
 * audio, and a piece sized exactly at the limit fails for the overhead alone.
 */
const SPLIT_TARGET_BYTES = 24 * 1024 * 1024;

/**
 * OpenAI's transcription model. Note this endpoint serves Whisper large-v2 weights, not the v3
 * checkpoint other providers host under the "Whisper Large v3" name.
 */
const DEFAULT_TRANSCRIPTION_MODEL = "whisper-1";

/**
 * Whether a transcription model accepts `response_format: 'verbose_json'`.
 *
 * Only the Whisper endpoint does. OpenAI's GPT-4o transcription models accept `json` and `text`
 * ONLY and reject `verbose_json` outright, so asking for it unconditionally would turn a working
 * transcription into a 400 for anyone passing one of those model names. They report no duration
 * either way, so those runs stay uncosted — which is the honest outcome, and far better than
 * failing the transcription to chase a number the endpoint never returns.
 */
function supportsVerboseJson(model: string): boolean {
    return model.toLowerCase().startsWith("whisper");
}

function supportsDiarizedJson(model: string): boolean {
    return model.toLowerCase().includes("diarize");
}

/**
 * Only OpenAI's GPT-4o TTS family (e.g. `gpt-4o-mini-tts`) accepts `instructions`.
 * Sending `instructions` to `tts-1` or `tts-1-hd` is ignored or rejected, and forcing a
 * hardcoded cheerful tone overrides editorial/executive delivery when the caller leaves
 * instructions unset.
 */
function supportsTtsInstructions(model: string): boolean {
    const lower = model.toLowerCase();
    return lower.includes("gpt-4o") || lower.includes("mini-tts");
}

interface RawOpenAIWord {
    word?: string;
    start?: number;
    end?: number;
}

interface RawOpenAISegment {
    start?: number;
    end?: number;
    text?: string;
    speaker?: string;
    words?: RawOpenAIWord[];
}

interface RawOpenAITranscriptionResponse {
    text?: string;
    duration?: number;
    segments?: RawOpenAISegment[];
}

function parseOpenAISegments(rawSegments: RawOpenAISegment[] | undefined): SpeechTranscriptSegment[] | undefined {
    if (!Array.isArray(rawSegments) || rawSegments.length === 0) {
        return undefined;
    }
    const parsed: SpeechTranscriptSegment[] = [];
    for (const seg of rawSegments) {
        const text = typeof seg.text === "string" ? seg.text.trim() : "";
        if (!text) continue;
        const startMs = typeof seg.start === "number" && Number.isFinite(seg.start) ? Math.max(0, Math.round(seg.start * 1000)) : 0;
        const rawEndMs = typeof seg.end === "number" && Number.isFinite(seg.end) ? Math.round(seg.end * 1000) : startMs;
        const endMs = Math.max(startMs, rawEndMs);
        const speakerKey = typeof seg.speaker === "string" && seg.speaker.trim().length > 0 ? seg.speaker.trim() : undefined;
        let words: SpeechTranscriptWord[] | undefined;
        if (Array.isArray(seg.words) && seg.words.length > 0) {
            words = seg.words
                .filter((w) => typeof w.word === "string" && w.word.trim().length > 0)
                .map((w) => {
                    const ws = typeof w.start === "number" && Number.isFinite(w.start) ? Math.max(0, Math.round(w.start * 1000)) : startMs;
                    const we = typeof w.end === "number" && Number.isFinite(w.end) ? Math.max(ws, Math.round(w.end * 1000)) : ws;
                    return { Word: w.word!.trim(), StartMs: ws, EndMs: we };
                });
        }
        parsed.push({
            StartMs: startMs,
            EndMs: endMs,
            SpeakerKey: speakerKey,
            SpeakerLabel: speakerKey,
            Text: text,
            Words: words,
            IsFinal: true,
        });
    }
    return parsed.length > 0 ? parsed : undefined;
}

/**
 * Classifies a failed audio request. A request ended by its `CancellationToken` is a cancellation
 * (never failed over), or a network error when the signal was aborted by a timeout; anything else is
 * the analyzer's reading of the SDK's error, which keeps its HTTP status.
 */
function classifyAudioError(error: unknown, signal: AbortSignal | undefined, provider: string): AIErrorInfo {
    if (IsRequestAborted(error, signal)) {
        return BuildCancellationErrorInfo({ error, signal, provider });
    }
    return ErrorAnalyzer.analyzeError(error, provider);
}

/**
 * OpenAI audio: text-to-speech (`gpt-4o-mini-tts`) and speech-to-text (Whisper).
 *
 * It does both, so it is registered against {@link BaseTextToSpeech} and {@link BaseSpeechToText}
 * under the key model metadata names. It still extends, and is registered against,
 * `BaseAudioGenerator`, so callers that resolve it through the old base keep working.
 */
@RegisterClass(BaseAudioGenerator, "OpenAIAudioGenerator")
@RegisterClass(BaseTextToSpeech, "OpenAIAudioGenerator")
@RegisterClass(BaseSpeechToText, "OpenAIAudioGenerator")
export class OpenAIAudioGenerator extends BaseAudioGenerator {
    private _openAI: OpenAI;

    constructor(apiKey: string) {
        super(apiKey);
        this._openAI = new OpenAI({apiKey: apiKey});
    }

    /**
     * Optional splitter used only when audio exceeds OpenAI's upload ceiling. See
     * {@link AudioSplitter} for why splitting is injected rather than bundled.
     */
    public Splitter: AudioSplitter | null = null;

    /**
     * Speaks `params.text`. `params.CancellationToken` is passed to the request, so aborting it tears
     * the request down; the failure is then classified as a cancellation.
     */
    public async CreateSpeech(params: TextToSpeechParams): Promise<SpeechResult> {
        const speechResult = new SpeechResult();
        try {
            const resolvedModel = params.model_id || (await this.GetModels())[0].id;
            const resolvedVoice = params.voice || (await this.GetVoices())[0].id;
            const requestedSpeed = params.voice_settings?.speed;
            const trimmedInstructions = typeof params.instructions === "string" ? params.instructions.trim() : "";
            const audio = await this._openAI.audio.speech.create({
                model: resolvedModel,
                voice: resolvedVoice,
                input: params.text,
                ...(typeof requestedSpeed === 'number' && Number.isFinite(requestedSpeed) && requestedSpeed > 0
                    ? { speed: requestedSpeed }
                    : {}),
                ...(trimmedInstructions.length > 0 && supportsTtsInstructions(resolvedModel)
                    ? { instructions: trimmedInstructions }
                    : {}),
            }, { signal: params.CancellationToken });

            const arrayBuffer = await audio.arrayBuffer();
            const audioBuffer = Buffer.from(arrayBuffer);
            speechResult.data = audioBuffer;
            speechResult.success = true;
            speechResult.content = audioBuffer.toString('base64');
        } catch (error) {
            const errorInfo = classifyAudioError(error, params.CancellationToken, 'OpenAI TTS');
            speechResult.success = false;
            speechResult.errorMessage = error?.message || 'Unknown error occurred';
            // Kept so a caller can tell a rejected request (a 400) from an outage: the message alone
            // loses the SDK error's HTTP status.
            speechResult.errorInfo = errorInfo;
            console.error(`OpenAI TTS error:`, error, errorInfo);
        }
        return speechResult;
    }

    /**
     * Transcribes audio to text using OpenAI's Whisper endpoint.
     *
     * Audio above the 25MB upload ceiling requires an {@link AudioSplitter} on {@link Splitter};
     * without one, oversized audio fails with a message naming the option rather than silently
     * transcribing a truncated prefix. Pieces are transcribed sequentially — see
     * {@link BaseAudioGenerator.TranscribeWithSplitting}. `params.CancellationToken` is passed to
     * each piece's request, and no further piece is sent once it aborts.
     */
    public async SpeechToText(params: SpeechToTextParams): Promise<SpeechResult> {
        const result = new SpeechResult();
        try {
            const audio = this.resolveAudio(params);
            const model = params.model || DEFAULT_TRANSCRIPTION_MODEL;

            const transcription = await this.TranscribeWithSplitting(
                audio,
                MAX_UPLOAD_BYTES,
                SPLIT_TARGET_BYTES,
                this.Splitter,
                "OpenAI",
                (piece, signal) => this.transcribeOne(piece, model, params, signal),
                params.CancellationToken
            );

            if (transcription.text.trim().length === 0) {
                // Whisper returns an empty string both for silence and for audio it could not
                // decode. Reported as success, an empty transcript gets stored as if it were
                // the content.
                throw new Error("Transcription returned no text; the audio may be silent or in an unsupported format");
            }

            result.success = true;
            result.content = transcription.text;
            if (transcription.segments && transcription.segments.length > 0) {
                result.Segments = transcription.segments;
                result.DiarizationMethod = transcription.segments.some((s) => Boolean(s.SpeakerKey))
                    ? "CloudDiarization"
                    : "None";
            } else {
                result.DiarizationMethod = "None";
            }
            if (transcription.durationSeconds != null) {
                // OpenAI bills whisper-1 per minute of audio, so duration is the billable
                // quantity — without it a transcription run prices as free.
                result.usage = ModelUsage.ForMedia("Seconds", transcription.durationSeconds);
            }
        } catch (error) {
            const errorInfo = classifyAudioError(error, params.CancellationToken, 'OpenAI Whisper');
            result.success = false;
            result.errorMessage = error?.message || 'Unknown error occurred';
            // Kept so a caller can tell a rejected upload (a 400 for an unsupported format) from an
            // outage: the message alone loses the SDK error's HTTP status.
            result.errorInfo = errorInfo;
            console.error(`OpenAI Whisper error:`, error, errorInfo);
        }
        return result;
    }

    /**
     * Resolve the audio bytes from whichever of the two input forms the caller used.
     */
    private resolveAudio(params: SpeechToTextParams): Buffer {
        if (params.audioData && params.audioData.byteLength > 0) {
            return params.audioData;
        }
        if (params.audioFile && params.audioFile.length > 0) {
            return Buffer.from(params.audioFile, 'base64');
        }
        throw new Error('SpeechToText requires either audioData (Buffer) or audioFile (base 64 string)');
    }

    private async transcribeOne(audio: Buffer, model: string, params: SpeechToTextParams, signal: AbortSignal | undefined): Promise<TranscriptionPiece> {
        // Use `diarized_json` when diarization is requested on a diarization-capable model (e.g.
        // `gpt-4o-transcribe-diarize`), `verbose_json` on Whisper models for duration + timestamps,
        // and `json` on other GPT-4o transcription models.
        const isDiarized = Boolean(params.Diarize && supportsDiarizedJson(model));
        const responseFormat = isDiarized
            ? ('diarized_json' as 'verbose_json')
            : supportsVerboseJson(model)
              ? 'verbose_json'
              : 'json';
        // OpenAI `gpt-4o-transcribe-diarize` requires `chunking_strategy: 'auto'` for >30s audio and rejects `prompt`.
        const reqBody = {
            file: await toFile(audio, params.fileName || 'audio.mp3'),
            model,
            response_format: responseFormat,
            language: params.language,
            temperature: params.temperature,
            ...(isDiarized ? { chunking_strategy: 'auto' } : { prompt: params.prompt }),
        };
        const response = (await this._openAI.audio.transcriptions.create(
            reqBody as Parameters<typeof this._openAI.audio.transcriptions.create>[0],
            { signal }
        )) as RawOpenAITranscriptionResponse;

        // `> 0`, not `>= 0`: a zero duration is not a billable quantity. Accepting it produces
        // `ForMedia('Seconds', 0)`, which the pricing layer then refuses as "a measure with no
        // quantity" and logs as an error — the right outcome reached by a route that reports
        // genuinely silent audio as a fault. Leaving usage undefined says the same thing quietly.
        const reported = response.duration;
        const duration = typeof reported === 'number' && isFinite(reported) && reported > 0
            ? reported
            : undefined;
        const segments = parseOpenAISegments(response.segments);

        return { text: response.text ?? '', durationSeconds: duration, segments };
    }

    public async GetVoices(): Promise<VoiceInfo[]> {
        return [
            { id: "alloy", name: "Alloy", description: "Balanced, clear neutral narrator" },
            { id: "ash", name: "Ash", description: "Crisp, grounded analytical delivery" },
            { id: "ballad", name: "Ballad", description: "Warm, expressive storytelling cadence" },
            { id: "coral", name: "Coral", description: "Engaging, articulate broadcast host" },
            { id: "echo", name: "Echo", description: "Smooth, resonant baritone narrator" },
            { id: "fable", name: "Fable", description: "Storyteller voice with subtle British inflection" },
            { id: "nova", name: "Nova", description: "Bright, energetic modern presenter" },
            { id: "onyx", name: "Onyx", description: "Deep, authoritative executive anchor" },
            { id: "sage", name: "Sage", description: "Calm, measured explainer and strategist" },
            { id: "shimmer", name: "Shimmer", description: "Light, welcoming conversational tone" },
            { id: "verse", name: "Verse", description: "Dynamic, expressive editorial host" },
            { id: "marin", name: "Marin", description: "Natural, refined studio narration" },
            { id: "cedar", name: "Cedar", description: "Warm, steady documentary voice" }
        ];
    }

    public async GetModels(): Promise<AudioModel[]> {
        return [
            { 
                id: "gpt-4o-mini-tts", 
                name: "GPT-4o Mini TTS",
                supportsTextToSpeech: true,
                supportsVoiceConversion: false,
                supportsStyle: true,
                supportsSpeakerBoost: false,
                supportsFineTuning: false
            },
            {
                id: "tts-1-hd",
                name: "TTS-1 HD",
                supportsTextToSpeech: true,
                supportsVoiceConversion: false,
                supportsStyle: false,
                supportsSpeakerBoost: false,
                supportsFineTuning: false
            },
            {
                id: "tts-1",
                name: "TTS-1",
                supportsTextToSpeech: true,
                supportsVoiceConversion: false,
                supportsStyle: false,
                supportsSpeakerBoost: false,
                supportsFineTuning: false
            },
            {
                id: DEFAULT_TRANSCRIPTION_MODEL,
                name: "Whisper 1",
                supportsTextToSpeech: false,
                supportsVoiceConversion: false,
                supportsStyle: false,
                supportsSpeakerBoost: false,
                supportsFineTuning: false
            }
        ];
    }

    public async GetPronounciationDictionaries(): Promise<PronounciationDictionary[]> {
        return [];
    }

    public async GetSupportedMethods() {
        return ["CreateSpeech", "SpeechToText", "GetVoices", "GetModels"];
    }
}