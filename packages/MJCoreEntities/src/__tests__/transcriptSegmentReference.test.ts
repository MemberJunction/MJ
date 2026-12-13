import { describe, it, expect } from 'vitest';
import {
    ResolveNotetakerNoteCitations,
    ResolveTranscriptSegmentReference,
    type TranscriptActiveRunHeader,
    type TranscriptSegmentReferenceTarget,
} from '../custom/TranscriptSegmentReference';
import type { MJNotetakerNoteEntity_INotetakerNoteCitation } from '../generated/entities/__mj';

const TRANSCRIPT_ID = '11111111-1111-4111-8111-111111111111';
const RUN_1_ID = '22222222-2222-4222-8222-222222222222';
const RUN_2_ID = '33333333-3333-4333-8333-333333333333';
const SEG_RUN1_ID = '44444444-4444-4444-8444-444444444444';
const SEG_RUN2_ID = '55555555-5555-4555-8555-555555555555';

describe('Non-destructive re-transcription segment reference resolution', () => {
    const oldSegment: TranscriptSegmentReferenceTarget = {
        ID: SEG_RUN1_ID,
        TranscriptID: TRANSCRIPT_ID,
        TranscriptionRunID: RUN_1_ID,
        Sequence: 4,
        StartMs: 12000,
        EndMs: 16500,
        SpeakerLabel: 'Alice',
        Text: 'We will ship the Q3 roadmap by Friday.',
    };

    const newSegment: TranscriptSegmentReferenceTarget = {
        ID: SEG_RUN2_ID,
        TranscriptID: TRANSCRIPT_ID,
        TranscriptionRunID: RUN_2_ID,
        Sequence: 4,
        StartMs: 12000,
        EndMs: 16500,
        SpeakerLabel: 'Alice Chen',
        Text: 'We will ship the Q3 roadmap by Friday afternoon.',
    };

    it('marks a segment belonging to the current ActiveTranscriptionRunID as Active', () => {
        const transcript: TranscriptActiveRunHeader = {
            ID: TRANSCRIPT_ID,
            ActiveTranscriptionRunID: RUN_1_ID,
        };
        const resolved = ResolveTranscriptSegmentReference(SEG_RUN1_ID, oldSegment, transcript);
        expect(resolved.Status).toBe('Active');
        expect(resolved.IsSuperseded).toBe(false);
        expect(resolved.SupersededNotice).toBeNull();
        expect(resolved.Segment?.Text).toBe(oldSegment.Text);
    });

    it('preserves and clearly flags a citation to an old segment after re-transcription advances ActiveTranscriptionRunID', () => {
        const retranscribed: TranscriptActiveRunHeader = {
            ID: TRANSCRIPT_ID,
            ActiveTranscriptionRunID: RUN_2_ID,
        };
        const resolvedOld = ResolveTranscriptSegmentReference(SEG_RUN1_ID, oldSegment, retranscribed);
        expect(resolvedOld.Status).toBe('Superseded');
        expect(resolvedOld.IsSuperseded).toBe(true);
        expect(resolvedOld.SupersededNotice).toContain('superseded');
        expect(resolvedOld.Segment?.Text).toBe(oldSegment.Text);
        expect(resolvedOld.TranscriptionRunID).toBe(RUN_1_ID);
        expect(resolvedOld.ActiveTranscriptionRunID).toBe(RUN_2_ID);

        const resolvedNew = ResolveTranscriptSegmentReference(SEG_RUN2_ID, newSegment, retranscribed);
        expect(resolvedNew.Status).toBe('Active');
        expect(resolvedNew.IsSuperseded).toBe(false);
        expect(resolvedNew.SupersededNotice).toBeNull();
    });

    it('resolves mixed active, superseded, and missing CitationsJSON entries without dropping references', () => {
        const retranscribed: TranscriptActiveRunHeader = {
            ID: TRANSCRIPT_ID,
            ActiveTranscriptionRunID: RUN_2_ID,
        };
        const segments = new Map<string, TranscriptSegmentReferenceTarget>([
            [SEG_RUN1_ID, oldSegment],
            [SEG_RUN2_ID, newSegment],
        ]);
        const citations: MJNotetakerNoteEntity_INotetakerNoteCitation[] = [
            { citationKey: 'c1', startSegmentId: SEG_RUN1_ID.toLowerCase(), transcriptionRunId: RUN_1_ID },
            { citationKey: 'c2', startSegmentId: SEG_RUN2_ID, transcriptionRunId: RUN_2_ID },
            { citationKey: 'c3', startSegmentId: '99999999-9999-4999-8999-999999999999' },
        ];

        const resolved = ResolveNotetakerNoteCitations(citations, segments, retranscribed);
        expect(resolved).toHaveLength(3);
        expect(resolved[0].Status).toBe('Superseded');
        expect(resolved[0].IsSuperseded).toBe(true);
        expect(resolved[0].StartSegment?.ID).toBe(SEG_RUN1_ID);
        expect(resolved[1].Status).toBe('Active');
        expect(resolved[1].IsSuperseded).toBe(false);
        expect(resolved[2].Status).toBe('Missing');
        expect(resolved[2].StartSegment).toBeNull();
    });
});
