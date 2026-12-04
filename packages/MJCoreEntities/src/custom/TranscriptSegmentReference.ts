import { UUIDsEqual } from '@memberjunction/global';
import type {
    MJNotetakerNoteEntity_INotetakerNoteCitation,
    MJTranscriptEntity,
    MJTranscriptSegmentEntity,
} from '../generated/entities/__mj';

/** Minimal segment projection required to resolve a transcript citation or suggestion reference. */
export type TranscriptSegmentReferenceTarget = Pick<
    MJTranscriptSegmentEntity,
    'ID' | 'TranscriptID' | 'TranscriptionRunID' | 'Sequence' | 'StartMs' | 'EndMs' | 'SpeakerLabel' | 'Text'
>;

/** Minimal transcript header projection required to determine whether a segment's run is still active. */
export type TranscriptActiveRunHeader = Pick<MJTranscriptEntity, 'ID' | 'ActiveTranscriptionRunID'>;

/**
 * Resolution status for a reference pointing at a `MJ: Transcript Segments` row:
 * - `'Active'`: segment belongs to the transcript's current `ActiveTranscriptionRunID` (or no active run is set yet).
 * - `'Superseded'`: transcript was re-transcribed (`ActiveTranscriptionRunID` moved to a newer run); the original
 *   segment row is preserved non-destructively so its text still renders with an explicit superseded notice.
 * - `'Missing'`: referenced segment ID could not be loaded (for example, viewer lacks permission or segment was deleted).
 */
export type TranscriptSegmentReferenceStatus = 'Active' | 'Superseded' | 'Missing';

/** Result of resolving a single `TranscriptSegment.ID` reference against its parent transcript. */
export interface ResolvedTranscriptSegmentReference {
    readonly SegmentID: string;
    readonly Status: TranscriptSegmentReferenceStatus;
    readonly IsSuperseded: boolean;
    readonly SupersededNotice: string | null;
    readonly Segment: TranscriptSegmentReferenceTarget | null;
    readonly TranscriptionRunID: string | null;
    readonly ActiveTranscriptionRunID: string | null;
}

/** Result of resolving a `NotetakerNote.CitationsJSON` entry against loaded segments. */
export interface ResolvedNotetakerNoteCitation {
    readonly Citation: MJNotetakerNoteEntity_INotetakerNoteCitation;
    readonly Status: TranscriptSegmentReferenceStatus;
    readonly IsSuperseded: boolean;
    readonly SupersededNotice: string | null;
    readonly StartSegment: TranscriptSegmentReferenceTarget | null;
    readonly EndSegment: TranscriptSegmentReferenceTarget | null;
}

const SUPERSEDED_RUN_NOTICE =
    'This citation points to a segment from an earlier transcription run that has been superseded; the original text is preserved below.';

/**
 * Non-destructive re-transcription rule: when `Transcript.ActiveTranscriptionRunID` advances to a newer
 * `TranscriptionRun`, prior runs and their `TranscriptSegment` rows are never deleted or renumbered.
 * Callers rendering `NotetakerNote.CitationsJSON` or `FieldSuggestion` evidence references use this helper
 * to surface whether a referenced segment belongs to the active run or a superseded prior run.
 */
export function ResolveTranscriptSegmentReference(
    segmentId: string,
    segment: TranscriptSegmentReferenceTarget | null | undefined,
    transcript: TranscriptActiveRunHeader | null | undefined
): ResolvedTranscriptSegmentReference {
    const activeRunId = transcript?.ActiveTranscriptionRunID ?? null;
    if (!segment) {
        return {
            SegmentID: segmentId,
            Status: 'Missing',
            IsSuperseded: false,
            SupersededNotice: null,
            Segment: null,
            TranscriptionRunID: null,
            ActiveTranscriptionRunID: activeRunId,
        };
    }

    const isSuperseded =
        activeRunId != null &&
        !UUIDsEqual(segment.TranscriptionRunID, activeRunId);

    return {
        SegmentID: segment.ID,
        Status: isSuperseded ? 'Superseded' : 'Active',
        IsSuperseded: isSuperseded,
        SupersededNotice: isSuperseded ? SUPERSEDED_RUN_NOTICE : null,
        Segment: segment,
        TranscriptionRunID: segment.TranscriptionRunID,
        ActiveTranscriptionRunID: activeRunId,
    };
}

/**
 * Resolves all `CitationsJSON` entries on a `MJ: Notetaker Notes` row against a lookup of loaded
 * `TranscriptSegment` rows and the parent transcript's `ActiveTranscriptionRunID`.
 */
export function ResolveNotetakerNoteCitations(
    citations: readonly MJNotetakerNoteEntity_INotetakerNoteCitation[],
    segmentsById: ReadonlyMap<string, TranscriptSegmentReferenceTarget>,
    transcript: TranscriptActiveRunHeader | null | undefined
): ResolvedNotetakerNoteCitation[] {
    return citations.map((citation) => {
        const startSeg = findSegmentCaseInsensitive(segmentsById, citation.startSegmentId);
        const endSeg = citation.endSegmentId
            ? findSegmentCaseInsensitive(segmentsById, citation.endSegmentId)
            : startSeg;
        const resolved = ResolveTranscriptSegmentReference(citation.startSegmentId, startSeg, transcript);
        return {
            Citation: citation,
            Status: resolved.Status,
            IsSuperseded: resolved.IsSuperseded,
            SupersededNotice: resolved.SupersededNotice,
            StartSegment: startSeg ?? null,
            EndSegment: endSeg ?? null,
        };
    });
}

function findSegmentCaseInsensitive(
    segmentsById: ReadonlyMap<string, TranscriptSegmentReferenceTarget>,
    segmentId: string
): TranscriptSegmentReferenceTarget | undefined {
    const direct = segmentsById.get(segmentId);
    if (direct) {
        return direct;
    }
    for (const [id, seg] of segmentsById.entries()) {
        if (UUIDsEqual(id, segmentId)) {
            return seg;
        }
    }
    return undefined;
}
