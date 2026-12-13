/**
 * Timestamp anchor linking a user-typed scratchpad line/block to a moment in the recording,
 * stored in `MJ: Notetaker Sessions.ScratchpadAnchorsJSON` (JSON array).
 */
export interface INotetakerScratchpadAnchor {
    /** Stable client-assigned anchor identifier. */
    anchorId: string;

    /** Character offset in `ScratchpadMarkdown` where the anchored line or bullet starts. */
    charOffset: number;

    /** Recording offset in milliseconds when the user typed or bookmarked this line. */
    timestampMs: number;

    /** Optional `TranscriptSegment.ID` resolved once transcription completes. */
    transcriptSegmentId?: string;
}
