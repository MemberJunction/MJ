/**
 * Pure step payload pointer deduplication and resolution helpers shared by
 * {@link AgentMessagingHelper} and {@link AgentActionExecutionHelper}.
 *
 * Extracted from `AgentMessagingHelper` so step-persistence payload deduplication lives
 * in a small cohesive helper module while keeping both callers well under file-size limits.
 *
 * @module @memberjunction/ai-agents
 */

import type { MJAIAgentRunStepEntityExtended } from '@memberjunction/ai-core-plus';
import { UUIDsEqual } from '@memberjunction/global';
import type { AgentRunContext } from '../AgentRunContext';

/**
 * Resolves an earlier finished step whose `PayloadAtEnd` matches `serializedPayload` so callers
 * can store a 1-hop `PayloadAtEndSourceStepID` pointer instead of a duplicate copy. Does not reject
 * in-flight steps (`!IsSaved`): `CreateStepEntity` chains `Insert` after unsaved sources and
 * step finalization / `QueueStepSave` chains `Update` after `endSource`, falling back inline
 * inside the queued task only if the source save actually fails.
 */
export function FindPayloadEndSourceBefore(
    ctx: AgentRunContext,
    serializedPayload: string | null,
    beforeStep?: MJAIAgentRunStepEntityExtended
): MJAIAgentRunStepEntityExtended | undefined {
    if (serializedPayload == null) {
        return undefined;
    }
    const steps = ctx.AgentRun?.Steps ?? [];
    let startIdx = steps.length - 1;
    if (beforeStep) {
        const foundIdx = steps.indexOf(beforeStep);
        if (foundIdx >= 0) {
            startIdx = foundIdx - 1;
        }
    }
    let candidateStep: MJAIAgentRunStepEntityExtended | undefined;
    for (let i = startIdx; i >= 0; i--) {
        const step = steps[i];
        if (step.Status !== 'Running' && (step.PayloadAtEnd != null || step.PayloadAtEndSourceStepID != null)) {
            candidateStep = step;
            break;
        }
    }
    if (!candidateStep) {
        return undefined;
    }
    const source = candidateStep.PayloadAtEndSourceStepID
        ? steps.find(s => UUIDsEqual(s.ID, candidateStep.PayloadAtEndSourceStepID))
        : candidateStep;
    if (!source) {
        return undefined;
    }
    return source.PayloadAtEnd === serializedPayload ? source : undefined;
}

/**
 * Applies `rawSerializedEnd` (or a pointer to `endSource`) onto `target`. When `checkSourceSaved`
 * is true (inside a post-dependency queued save callback), falls back to storing `rawSerializedEnd`
 * inline if `endSource` failed to persist.
 */
export function ApplyResolvedEndPayload(
    target: { PayloadAtEnd: string | null; PayloadAtEndSourceStepID?: string | null },
    rawSerializedEnd: string | null,
    endSource: MJAIAgentRunStepEntityExtended | undefined,
    checkSourceSaved: boolean = false
): void {
    if (endSource && (!checkSourceSaved || endSource.IsSaved)) {
        target.PayloadAtEnd = null;
        target.PayloadAtEndSourceStepID = endSource.ID;
    } else {
        target.PayloadAtEnd = rawSerializedEnd;
        target.PayloadAtEndSourceStepID = null;
    }
}

/**
 * Resolves a step's serialized `PayloadAtStart`, following a 1-hop `PayloadAtStartSourceStepID`
 * pointer to the referenced prior step's `PayloadAtEnd` when stored deduplicated.
 */
export function ResolveStepPayloadAtStart(
    ctx: AgentRunContext,
    step: MJAIAgentRunStepEntityExtended | undefined
): string | null {
    if (!step) {
        return null;
    }
    if (step.PayloadAtStart != null) {
        return step.PayloadAtStart;
    }
    if (step.PayloadAtStartSourceStepID) {
        const source = ctx.AgentRun?.Steps?.find(s => UUIDsEqual(s.ID, step.PayloadAtStartSourceStepID));
        return source?.PayloadAtEnd ?? null;
    }
    return null;
}

/**
 * Resolves a step's serialized `PayloadAtEnd`, following a 1-hop `PayloadAtEndSourceStepID`
 * pointer to the referenced prior step's `PayloadAtEnd` when stored deduplicated.
 */
export function ResolveStepPayloadAtEnd(
    ctx: AgentRunContext,
    step: MJAIAgentRunStepEntityExtended | undefined
): string | null {
    if (!step) {
        return null;
    }
    if (step.PayloadAtEnd != null) {
        return step.PayloadAtEnd;
    }
    if (step.PayloadAtEndSourceStepID) {
        const source = ctx.AgentRun?.Steps?.find(s => UUIDsEqual(s.ID, step.PayloadAtEndSourceStepID));
        return source?.PayloadAtEnd ?? null;
    }
    return null;
}
