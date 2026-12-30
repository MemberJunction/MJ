import { IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import type { WorkflowRebaseDraftInput } from '@memberjunction/ai-core-plus';
import {
    ApplyWorkflowDraftChange,
    ComputeWorkflowDraftDiff,
    DetectWorkflowDraftConflicts,
    ReconcileLegacyWorkflowGeometry,
    RemapWorkflowDiagramIdentifiers,
    SyncWorkflowVisualMirrorsInPlace,
    type WorkflowDraftDocument,
    type WorkflowDraftChange,
    type WorkflowObject,
} from '@memberjunction/workflow-studio-core';

function location(change: WorkflowDraftChange): string {
    return [change.Section, change.Key, change.Field].filter(Boolean).join('.');
}

/**
 * A deleted live row restored from a draft is a new row. Never reuse a vanished persisted ID.
 * Collects EVERY restored and collision-suffixed replacement across both `StepsByID` and `PathsByID`
 * and applies `RemapWorkflowDiagramIdentifiers` so visual rows and anchors follow restored IDs (§2.5.3).
 */
function remapRestoredRows(merged: WorkflowDraftDocument, live: WorkflowDraftDocument): WorkflowDraftDocument {
    const stepRemap = new Map<string, string>();
    const pathRemap = new Map<string, string>();

    for (const section of ['StepsByID', 'PathsByID', 'ActionsByID'] as const) {
        const rows = merged[section];
        for (const key of Object.keys(rows)) {
            if (!IsValidUUID(key) || Object.hasOwn(live[section], key)) continue;
            let replacement = 'restored-' + key;
            while (Object.hasOwn(rows, replacement)) replacement += '-copy';
            Object.defineProperty(rows, replacement, { value: rows[key], writable: true, enumerable: true, configurable: true });
            delete rows[key];

            // Record both step and path replacements BEFORE the non-step continue (§2.5.3).
            if (section === 'StepsByID') {
                stepRemap.set(key, replacement);
            } else if (section === 'PathsByID') {
                pathRemap.set(key, replacement);
            }

            if (section !== 'StepsByID') continue;
            const step = merged.StepsByID[replacement];
            if (step) delete step.OwnedPromptID;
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

    if (stepRemap.size > 0 || pathRemap.size > 0) {
        const remapped = RemapWorkflowDiagramIdentifiers(merged, {
            StepIDMap: stepRemap,
            PathIDMap: pathRemap,
        });
        return remapped.Draft;
    }
    return merged;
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
    const reconciledDraft = ReconcileLegacyWorkflowGeometry(baseline, draft);
    const liveForMerge = ReconcileLegacyWorkflowGeometry(baseline, {
        ...live,
        FixtureRefsByStepID: Object.fromEntries(
            Object.entries(baseline.FixtureRefsByStepID).filter(([key]) => Object.hasOwn(live.StepsByID, key)),
        ),
    });
    const conflicts = DetectWorkflowDraftConflicts(baseline, reconciledDraft, liveForMerge);
    const labels = stale
        ? ComputeWorkflowDraftDiff(live, reconciledDraft).map(location)
        : conflicts.flatMap(({ Local, Remote }) => [location(Local), location(Remote)]);
    const rejected = new Set(conflicts.map((pair) => location(resolution === 'keep-draft' ? pair.Remote : pair.Local)));
    const liveDiff = ComputeWorkflowDraftDiff(baseline, liveForMerge);
    if (resolution === 'keep-draft') {
        const restoredSteps = new Set(
            liveDiff
                .filter((c) => c.Section === 'StepsByID' && c.Kind === 'Removed' && !c.Field && rejected.has(location(c)))
                .map((c) => c.Key),
        );
        const restoredPaths = new Set(
            liveDiff
                .filter((c) => c.Section === 'PathsByID' && c.Kind === 'Removed' && !c.Field && rejected.has(location(c)))
                .map((c) => c.Key),
        );
        // When keep-draft rejects a live step/path deletion, also reject live's cascade prune of its visuals & anchors.
        for (const change of liveDiff) {
            if (change.Kind !== 'Removed') continue;
            if (change.Section === 'VisualNodesByID' && !change.Field && restoredSteps.has(change.Key)) {
                rejected.add(location(change));
            } else if (change.Section === 'VisualEdgesByID' && !change.Field && restoredPaths.has(change.Key)) {
                rejected.add(location(change));
            } else if (change.Section === 'VisualAnnotationsByID' && change.Field === 'Anchor') {
                const anchor = baseline.VisualAnnotationsByID?.[change.Key]?.Anchor;
                if (
                    anchor &&
                    ((anchor.Kind === 'step' && restoredSteps.has(anchor.ElementID)) ||
                        (anchor.Kind === 'path' && restoredPaths.has(anchor.ElementID)))
                ) {
                    rejected.add(location(change));
                }
            }
        }
    }
    const result: WorkflowObject = JSON.parse(JSON.stringify(baseline));
    for (const change of liveDiff) {
        if (resolution !== 'keep-draft' || !rejected.has(location(change))) ApplyWorkflowDraftChange(result, change);
    }
    for (const change of ComputeWorkflowDraftDiff(baseline, reconciledDraft)) {
        if (resolution === 'keep-draft' || !rejected.has(location(change))) ApplyWorkflowDraftChange(result, change);
    }
    let merged: WorkflowDraftDocument = stale
        ? structuredClone(resolution === 'keep-draft' ? reconciledDraft : live)
        : (JSON.parse(JSON.stringify(result)) as WorkflowDraftDocument);
    merged.Base = { ...live.Base };
    merged.Revision = Math.max(reconciledDraft.Revision, live.Revision, baseline.Revision) + 1;
    merged = remapRestoredRows(merged, live);
    SyncWorkflowVisualMirrorsInPlace(merged);
    return { Draft: merged, Conflicts: [...new Set(labels)].sort() };
}
