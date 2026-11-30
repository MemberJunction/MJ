/**
 * Guards that keep automated memory maintenance from retiring an approved canonical note
 * (review finding 68, D54). Only a person approves or retires Canon; contradiction resolution,
 * expiry and cleanup must leave adapter-`Approved` canonical notes alone.
 */
import { UUIDsEqual } from '@memberjunction/global';
import type { MJAIAgentNoteEntity } from '@memberjunction/core-entities';
import { IsCanonicalApprovedNote } from './memory-note-sources';

/**
 * True when a contradiction decision names the two notes being compared: one to revoke and the
 * other to keep. A model's answer that names any third note, or the same note twice, is refused.
 */
export function IsContradictionDecisionWithinPair(
    noteA: Pick<MJAIAgentNoteEntity, 'ID'>,
    noteB: Pick<MJAIAgentNoteEntity, 'ID'>,
    revokeNoteId: string,
    keepNoteId: string,
): boolean {
    const revokeIsA = UUIDsEqual(revokeNoteId, noteA.ID);
    const revokeIsB = UUIDsEqual(revokeNoteId, noteB.ID);
    const keepIsA = UUIDsEqual(keepNoteId, noteA.ID);
    const keepIsB = UUIDsEqual(keepNoteId, noteB.ID);
    return (revokeIsA && keepIsB) || (revokeIsB && keepIsA);
}

/** The notes automated archival may touch: every note except adapter-`Approved` canonical notes. */
export function ExcludeCanonicalApprovedNotes<T extends MJAIAgentNoteEntity>(notes: readonly T[]): T[] {
    return notes.filter((note) => !IsCanonicalApprovedNote(note));
}
