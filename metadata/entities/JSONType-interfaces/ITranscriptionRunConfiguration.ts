/**
 * Configuration snapshot stored in `MJ: Transcription Runs.ConfigurationJSON`.
 */
export interface ITranscriptionRunConfiguration {
    /** Whether speaker diarization was requested for this pass. */
    diarize?: boolean;

    /** Optional hint for expected speaker count passed to the STT / diarization engine. */
    speakerCountHint?: number;

    /** Optional explicit BCP-47 language code hint (e.g. `'en-US'`). */
    languageHint?: string;

    /** Whether word-level timestamps (`WordsJSON`) were requested. */
    includeWordTimestamps?: boolean;

    /** Optional model or provider tuning parameters (non-secret). */
    providerOptions?: Record<string, string | number | boolean | null>;
}
