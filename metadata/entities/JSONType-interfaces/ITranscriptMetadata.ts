/**
 * Structured metadata stored in `MJ: Transcripts.MetadataJSON`.
 */
export interface ITranscriptMetadata {
    /** Optional source provider identifier (e.g. Zoom, Google Meet, Teams, LiveKit, Twilio). */
    sourceProvider?: string;

    /** Optional external meeting or recording identifier from the source provider. */
    externalRecordingId?: string;

    /** Optional detected languages when the transcript contains multiple spoken languages. */
    detectedLanguages?: string[];

    /** Optional non-secret provider metadata fields. */
    providerMetadata?: Record<string, string | number | boolean | null>;
}
