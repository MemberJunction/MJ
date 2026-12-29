/**
 * @fileoverview Pure deterministic completion evidence evaluator shared by all ComputerUse
 * hosts (`@memberjunction/computer-use/controls`).
 *
 * @module @memberjunction/computer-use/controls
 */

import type {
    AggregateEffectState,
    CompletionEvidence,
    CompletionOutcome,
    EvidenceItem,
    GoalRequirement,
} from '../contracts/index.js';

/** Perceptual hash sentinel returned when an image is unavailable; must never count as change. */
export const MISSING_PERCEPTUAL_HASH_DISTANCE = 64; // Perceptual hash distance sentinel indicating unavailable input

/** Inputs to {@link EvaluateCompletionEvidence}. */
export interface EvaluateCompletionEvidenceInput {
    readonly GoalID: string;
    readonly CurrentObservationID: string;
    readonly Requirements: readonly GoalRequirement[];
    readonly Evidence: readonly EvidenceItem[];
    readonly EffectState: AggregateEffectState;
    readonly MutatingActionsIssued?: number;
    readonly ValidationErrors?: readonly string[];
    readonly SafeSummary?: string;
}

const DETERMINISTIC_EVIDENCE_KINDS = new Set<EvidenceItem['Kind']>([
    'record',
    'receipt',
    'widget',
    'dom',
    'ax',
]);

/** Evaluates fresh evidence against every admitted requirement to produce {@link CompletionEvidence}. */
export function EvaluateCompletionEvidence(input: EvaluateCompletionEvidenceInput): CompletionEvidence {
    const validCurrentItems = filterCurrentValidItems(input.Evidence, input.CurrentObservationID, input.Requirements);
    const passingIds = validCurrentItems.filter((item) => item.Passed).map((item) => item.EvidenceID);

    if (input.EffectState === 'unresolved') {
        return {
            GoalID: input.GoalID,
            Status: 'ambiguous',
            Success: false,
            EffectState: 'unresolved',
            EvidenceIDs: passingIds,
            NextStep: 'ask_user',
            Summary: input.SafeSummary ?? 'Action may have been submitted but could not be confirmed.',
        };
    }

    if (input.Requirements.length === 0) {
        return {
            GoalID: input.GoalID,
            Status: 'unverified_no_change',
            Success: false,
            EffectState: input.EffectState,
            EvidenceIDs: [],
            NextStep: 'observe',
            Summary: input.SafeSummary ?? 'No verifiable goal requirements were admitted.',
        };
    }

    if (input.ValidationErrors && input.ValidationErrors.length > 0) {
        return {
            GoalID: input.GoalID,
            Status: 'unverified_no_change',
            Success: false,
            EffectState: input.EffectState,
            EvidenceIDs: passingIds,
            NextStep: 'observe',
            Summary: input.SafeSummary ?? 'Target validation rejected the requested change.',
        };
    }

    const allSatisfied = input.Requirements.every((req) => requirementSatisfied(req.RequirementID, validCurrentItems));
    if (!allSatisfied) {
        return {
            GoalID: input.GoalID,
            Status: 'unverified_no_change',
            Success: false,
            EffectState: input.EffectState,
            EvidenceIDs: passingIds,
            NextStep: 'observe',
            Summary: input.SafeSummary ?? 'Requested outcome could not be verified from fresh state.',
        };
    }

    const outcome = resolveCompletionOutcome(input.Requirements, input.MutatingActionsIssued ?? 0, input.EffectState);
    return {
        GoalID: input.GoalID,
        Status: 'verified_done',
        Success: true,
        EffectState: input.EffectState,
        Outcome: outcome,
        EvidenceIDs: passingIds,
        Summary: input.SafeSummary ?? formatVerifiedSummary(outcome),
    };
}

/** Returns `true` only when both perceptual hashes are present and the distance reflects a real delta. */
export function IsValidPerceptualHashChange(
    beforeHash: string | null | undefined,
    afterHash: string | null | undefined,
    distance: number,
    minChangeThreshold: number = 1
): boolean {
    if (!beforeHash || !afterHash) {
        return false;
    }
    if (!Number.isFinite(distance) || distance >= MISSING_PERCEPTUAL_HASH_DISTANCE) {
        return false;
    }
    return distance >= minChangeThreshold;
}

function filterCurrentValidItems(
    evidence: readonly EvidenceItem[],
    currentObservationId: string,
    requirements: readonly GoalRequirement[]
): readonly EvidenceItem[] {
    if (!currentObservationId) {
        return [];
    }
    const admittedReqIds = new Set(requirements.map((r) => r.RequirementID));
    return evidence.filter(
        (item) =>
            Boolean(item.EvidenceID) &&
            item.ObservationID === currentObservationId &&
            admittedReqIds.has(item.RequirementID)
    );
}

function requirementSatisfied(requirementId: string, items: readonly EvidenceItem[]): boolean {
    const forReq = items.filter((i) => i.RequirementID === requirementId);
    if (forReq.length === 0) {
        return false;
    }
    const hasDeterministicFailure = forReq.some(
        (i) => !i.Passed && DETERMINISTIC_EVIDENCE_KINDS.has(i.Kind)
    );
    if (hasDeterministicFailure) {
        return false;
    }
    return forReq.some((i) => i.Passed);
}

function resolveCompletionOutcome(
    requirements: readonly GoalRequirement[],
    mutatingActionsIssued: number,
    effectState: 'none' | 'confirmed'
): CompletionOutcome {
    const allReadOnly = requirements.every((r) => r.Kind === 'read' || r.Kind === 'visual_check');
    if (allReadOnly && mutatingActionsIssued === 0) {
        return 'read';
    }
    if (mutatingActionsIssued === 0 && effectState === 'none') {
        return 'already_satisfied';
    }
    return 'changed';
}

function formatVerifiedSummary(outcome: CompletionOutcome): string {
    switch (outcome) {
        case 'already_satisfied':
            return 'Requested state was already satisfied; no changes were needed.';
        case 'read':
            return 'Requested value was verified from current state.';
        case 'changed':
            return 'Requested change was verified from fresh state.';
    }
}
