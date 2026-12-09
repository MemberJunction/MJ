/**
 * Guards that keep automated memory maintenance from retiring an approved canonical note
 * (review findings 68 and 72, D54). Only a person approves or retires Canon; contradiction
 * resolution, consolidation, expiry, decay, stale-reference pruning, hardening dedupe, merge
 * revocation and the cleanup agent must leave adapter-`Approved` canonical notes alone.
 *
 * {@link RetireAgentNoteAsync} is the ONLY code in this package that moves a note to `Archived` or
 * `Revoked`. It loads the row itself and checks the loaded row with the adapter, so no caller can
 * retire a note on the strength of a cached or stale copy. `__tests__/canonical-note-retirement.test.ts`
 * scans the package source and fails if any other code assigns one of those statuses to a note.
 */
import { IMetadataProvider, LogError, LogStatus, UserInfo } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import type { MJAIAgentNoteEntity } from '@memberjunction/core-entities';
import { AgentNoteCanonFieldsUnreadable, IsCanonicalApprovedNote } from './memory-note-sources';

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

/** The statuses that retire a note, taken from the generated entity's `Status` union. */
export type AgentNoteRetirementStatus = Extract<MJAIAgentNoteEntity['Status'], 'Archived' | 'Revoked'>;

/**
 * Outcome of {@link RetireAgentNoteAsync}:
 * - `Retired`: the loaded row was not an approved canonical note and was saved with the new status.
 * - `NotFound`: the row could not be loaded.
 * - `ApprovedCanonical`: the loaded row is an adapter-approved canonical note; nothing was changed.
 * - `Refused`: the caller's own rule (`RefuseReason`) refused the loaded row; nothing was changed.
 * - `CheckFailed`: loading or the canonical check threw, or the loading user may not read a field the
 *   adapter reads (it would load empty and look unapproved); nothing was changed (fails closed).
 * - `SaveFailed`: the save returned false or threw.
 */
export type RetireAgentNoteOutcome = 'Retired' | 'NotFound' | 'ApprovedCanonical' | 'Refused' | 'CheckFailed' | 'SaveFailed';

export interface RetireAgentNoteParams {
    /** ID of the note to retire. The row is always loaded fresh; a caller's copy is never trusted. */
    NoteID: string;
    /** `Archived` or `Revoked`. */
    Status: AgentNoteRetirementStatus;
    /** Names the maintenance path in log lines, e.g. `'Memory Manager decay'`. */
    Actor: string;
    /**
     * Optional caller rule, run on the freshly loaded row after the canonical check. Return a reason
     * to refuse (the row is left unchanged), or `null` to allow.
     */
    RefuseReason?: (loaded: MJAIAgentNoteEntity) => string | null;
    /**
     * Writes the caller's audit fields (`Comments`, `ConsolidatedIntoNoteID`, `ImportanceScore`) on
     * the loaded row. Runs only when the note will be retired; the status is set after it.
     */
    Annotate?: (loaded: MJAIAgentNoteEntity) => void;
    MetadataProvider: IMetadataProvider;
    ContextUser: UserInfo;
}

export interface RetireAgentNoteResult {
    Outcome: RetireAgentNoteOutcome;
    /** The row as loaded, or `null` when it could not be loaded. Callers may annotate a refused row. */
    Note: MJAIAgentNoteEntity | null;
    /** Why the note was not retired, when it was not. */
    Reason?: string;
}

/** The reason {@link RetireAgentNoteAsync} reports for an adapter-approved canonical note. */
export const APPROVED_CANONICAL_RETIREMENT_REASON = 'approved canonical note: only a person retires Canon (D54)';

function describeError(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/**
 * The one way this package retires a note. Loads the row, checks the loaded row with the
 * `MJ: AI Agent Notes` canon member adapter (via {@link IsCanonicalApprovedNote}), applies the
 * caller's rule and audit fields, then sets `Archived`/`Revoked` and saves. An approved canonical
 * note is never changed, and a load or check that throws refuses rather than retiring.
 */
export async function RetireAgentNoteAsync(params: RetireAgentNoteParams): Promise<RetireAgentNoteResult> {
    let note: MJAIAgentNoteEntity;
    try {
        note = await params.MetadataProvider.GetEntityObject<MJAIAgentNoteEntity>('MJ: AI Agent Notes', params.ContextUser);
        if (!(await note.Load(params.NoteID))) {
            return { Outcome: 'NotFound', Note: null, Reason: `note ${params.NoteID} could not be loaded` };
        }
    } catch (error) {
        const reason = `could not load note ${params.NoteID}: ${describeError(error)}`;
        LogError(`${params.Actor}: refused to retire note — ${reason}`);
        return { Outcome: 'CheckFailed', Note: null, Reason: reason };
    }

    let approved: boolean;
    try {
        // A field the loading user may not read loads empty, which the adapter would read as "not approved".
        const unreadable = AgentNoteCanonFieldsUnreadable(note);
        if (unreadable.length > 0) {
            const reason = `the canonical check cannot read ${unreadable.join(', ')} on note ${note.ID} as the loading user`;
            LogError(`${params.Actor}: refused to retire note — ${reason}`);
            return { Outcome: 'CheckFailed', Note: note, Reason: reason };
        }
        approved = IsCanonicalApprovedNote(note);
    } catch (error) {
        const reason = `canonical check failed for note ${note.ID}: ${describeError(error)}`;
        LogError(`${params.Actor}: refused to retire note — ${reason}`);
        return { Outcome: 'CheckFailed', Note: note, Reason: reason };
    }
    if (approved) {
        LogStatus(`${params.Actor}: left note ${note.ID} unchanged — ${APPROVED_CANONICAL_RETIREMENT_REASON}`);
        return { Outcome: 'ApprovedCanonical', Note: note, Reason: APPROVED_CANONICAL_RETIREMENT_REASON };
    }

    const refusal = params.RefuseReason ? params.RefuseReason(note) : null;
    if (refusal) {
        return { Outcome: 'Refused', Note: note, Reason: refusal };
    }

    params.Annotate?.(note);
    note.Status = params.Status;
    try {
        if (await note.Save()) {
            return { Outcome: 'Retired', Note: note };
        }
        const reason = note.LatestResult?.CompleteMessage || 'save returned false';
        LogError(`${params.Actor}: failed to set note ${note.ID} to ${params.Status}: ${reason}`);
        return { Outcome: 'SaveFailed', Note: note, Reason: reason };
    } catch (error) {
        const reason = describeError(error);
        LogError(`${params.Actor}: failed to set note ${note.ID} to ${params.Status}: ${reason}`);
        return { Outcome: 'SaveFailed', Note: note, Reason: reason };
    }
}
