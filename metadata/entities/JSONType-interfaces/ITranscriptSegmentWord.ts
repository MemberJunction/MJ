/**
 * Word-level timing and confidence entry inside `MJ: Transcript Segments.WordsJSON` (JSON array).
 */
export interface ITranscriptSegmentWord {
    /** Transcribed word or token text. */
    word: string;

    /** Offset in milliseconds from the start of the recording where this word begins. */
    startMs: number;

    /** Offset in milliseconds from the start of the recording where this word ends. */
    endMs: number;

    /** Optional STT confidence score between 0 and 1. */
    confidence?: number;

    /** Optional speaker key attributed to this specific word. */
    speakerKey?: string;
}
