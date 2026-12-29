import { IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import type { WorkflowRebaseDraftInput } from '@memberjunction/ai-core-plus';
import {
    ComputeWorkflowDraftDiff,
    DetectWorkflowDraftConflicts,
    type WorkflowDraftDocument,
    type WorkflowDraftChange,
    type WorkflowObject,
} from '@memberjunction/workflow-studio-core';

function location(change: WorkflowDraftChange): string {
    return [change.Section, change.Key, change.Field].filter(Boolean).join('.');
}

/** Apply one typed diff to a private copy. In particular, deleting a field is distinct from setting null. */
function apply(target: WorkflowObject, change: WorkflowDraftChange): void {
    const { Section, Key, Field, After } = change;
    const scalar = Section === 'Notifications' || Section === 'Unsupported' || Section === 'Losses';
    const section = scalar ? target : (target[Section] as WorkflowObject);
    const row = Field ? (section[Key] as WorkflowObject) : section;
    const key = scalar ? Section : (Field ?? Key);
    if (After === undefined) delete row[key];
    else Object.defineProperty(row, key, { value: structuredClone(After), writable: true, enumerable: true, configurable: true });
}

/** A deleted live row restored from a draft is a new row. Never reuse a vanished persisted ID. */
function remapRestoredRows(merged: WorkflowDraftDocument, live: WorkflowDraftDocument): void {
    for (const section of ['StepsByID', 'PathsByID', 'ActionsByID'] as const) {
        const rows = merged[section];
        for (const key of Object.keys(rows)) {
            if (!IsValidUUID(key) || Object.hasOwn(live[section], key)) continue;
            let replacement = 'restored-' + key;
            while (Object.hasOwn(rows, replacement)) replacement += '-copy';
            Object.defineProperty(rows, replacement, { value: rows[key], writable: true, enumerable: true, configurable: true });
            delete rows[key];
            if (section !== 'StepsByID') continue;
            const step = merged.StepsByID[replacement];
            delete step.OwnedPromptID;
            for (const path of Object.values(merged.PathsByID)) {
                if (UUIDsEqual(path.OriginStepID, key)) path.OriginStepID = replacement;
                if (UUIDsEqual(path.DestinationStepID, key)) path.DestinationStepID = replacement;
                if (UUIDsEqual(path.ExclusiveGroup, key)) path.ExclusiveGroup = replacement;
            }
            if (merged.FixtureRefsByStepID[key]) {
                merged.FixtureRefsByStepID[replacement] = merged.FixtureRefsByStepID[key];
                delete merged.FixtureRefsByStepID[key];
            }
        }
    }
}

/** Reconcile by stable key and field. A superseded receipt is no longer a trusted
 * common ancestor, so require explicit resolution of all differences in that case. */
export function RebaseWorkflowDraft(
    baseline: WorkflowDraftDocument,
    draft: WorkflowDraftDocument,
    live: WorkflowDraftDocument,
    resolution?: WorkflowRebaseDraftInput['Resolution'],
): { Draft: WorkflowDraftDocument; Conflicts: string[] } {
    const stale = baseline.Base.LiveFingerprint !== draft.Base?.LiveFingerprint;
    // Shared definitions are read-only in the studio. Exclude them from both conflict
    // resolution and the stale keep-draft snapshot. Only step bindings can be edited here.
    const shared = { SubAgentsByID: live.SubAgentsByID, PromptsByID: live.PromptsByID };
    baseline = { ...baseline, ...shared };
    draft = { ...draft, ...shared };
    // Fixture references live only in the artifact. A database import cannot express
    // removal of a sample, only removal of the step it belongs to.
    const liveForMerge = {
        ...live,
        FixtureRefsByStepID: Object.fromEntries(
            Object.entries(baseline.FixtureRefsByStepID).filter(([key]) => Object.hasOwn(live.StepsByID, key)),
        ),
    };
    const conflicts = DetectWorkflowDraftConflicts(baseline, draft, liveForMerge);
    const labels = stale
        ? ComputeWorkflowDraftDiff(live, draft).map(location)
        : conflicts.flatMap(({ Local, Remote }) => [location(Local), location(Remote)]);
    const rejected = new Set(conflicts.map((pair) => location(resolution === 'keep-draft' ? pair.Remote : pair.Local)));
    const result: WorkflowObject = JSON.parse(JSON.stringify(baseline));
    for (const change of ComputeWorkflowDraftDiff(baseline, liveForMerge)) {
        if (resolution !== 'keep-draft' || !rejected.has(location(change))) apply(result, change);
    }
    for (const change of ComputeWorkflowDraftDiff(baseline, draft)) {
        if (resolution === 'keep-draft' || !rejected.has(location(change))) apply(result, change);
    }
    const merged: WorkflowDraftDocument = stale
        ? structuredClone(resolution === 'keep-draft' ? draft : live)
        : JSON.parse(JSON.stringify(result));
    merged.Base = { ...live.Base };
    merged.Revision = Math.max(draft.Revision, live.Revision, baseline.Revision) + 1;
    remapRestoredRows(merged, live);
    return { Draft: merged, Conflicts: [...new Set(labels)].sort() };
}
