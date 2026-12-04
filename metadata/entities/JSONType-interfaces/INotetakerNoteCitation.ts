/**
 * Positional citation linking a claim or section in `MJ: Notetaker Notes.MarkdownBody`
 * to one or more `MJ: Transcript Segments` rows (stored in `CitationsJSON` as a JSON array).
 * Stores positional IDs/offsets only — never duplicates transcript text.
 */
export interface INotetakerNoteCitation {
    /** Citation marker key referenced inside `MarkdownBody` (e.g. `'c1'`). */
    citationKey: string;

    /** Starting `TranscriptSegment.ID` supporting this note passage. */
    startSegmentId: string;

    /** Optional ending `TranscriptSegment.ID` when the citation spans consecutive segments. */
    endSegmentId?: string;

    /** `TranscriptionRun.ID` active when this citation was minted (enables superseded-run detection). */
    transcriptionRunId?: string;

    /** Optional start timestamp in milliseconds for direct audio/transcript seek. */
    startMs?: number;

    /** Optional end timestamp in milliseconds. */
    endMs?: number;
}
