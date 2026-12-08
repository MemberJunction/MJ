import { type EntityFieldInfo, type EntityInfo } from '@memberjunction/core';
import {
    AreOverrideFieldValuesEqual,
    type MJMetadataOverrideEntity,
    SerializeOverrideFieldValue,
} from '@memberjunction/core-entities';
import { NormalizeUUID, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    ValidateEntityForMetadataOverride,
    ValidateFieldForMetadataOverride,
} from './MetadataOverrideSecurityPolicy';

export type MetadataOverrideStatusValue = MJMetadataOverrideEntity['Status'];

/**
 * Minimal immutable snapshot of a `MetadataOverride` row consumed by
 * {@link EvaluateMetadataOverrideState}.
 */
export interface MetadataOverrideNode {
    readonly ID: string;
    readonly ParentID: string | null;
    readonly ApplicationID: string | null;
    readonly EntityID: string | null;
    readonly EntityName: string;
    readonly RecordID: string;
    readonly FieldName: string;
    readonly OverrideValue: string | null;
    readonly StoredCoreValue: string | null;
    readonly Status: MetadataOverrideStatusValue;
    readonly ValidationErrorMessage: string | null;
    readonly Reason: string | null;
    readonly UpdatedAt: Date | string | null;
    readonly CreatedAt: Date | string | null;
}

/**
 * Inputs to the canonical pure override state evaluator.
 */
export interface EvaluateMetadataOverrideStateInput {
    readonly TargetEntityInfo: EntityInfo | null;
    readonly TargetFieldInfo: EntityFieldInfo | null;
    readonly TargetRecordExists: boolean;
    readonly CurrentDbValue: unknown;
    readonly FieldOverrides: readonly MetadataOverrideNode[];
    readonly FieldName: string;
}

/**
 * Canonical verdict produced by {@link EvaluateMetadataOverrideState}.
 */
export type MetadataOverrideEvaluationVerdict =
    | 'mark-orphaned'
    | 'no-op'
    | 'revalidate-only'
    | 'apply-override'
    | 'core-changed';

/**
 * Per-row update planned by {@link EvaluateMetadataOverrideState}.
 */
export interface PlannedOverrideRowUpdate {
    readonly OverrideID: string;
    readonly NextStatus: MetadataOverrideStatusValue;
    readonly NextStoredCoreValue: string | null;
    readonly StoredCoreValueChanged: boolean;
    readonly NextValidationErrorMessage: string | null;
    readonly ShouldStampLastAppliedAt: boolean;
    readonly ShouldStampCoreChangeDetectedAt: boolean;
    readonly NeedsAlert: boolean;
}

/**
 * Deterministic plan for a single `(EntityID, RecordID, FieldName)` group.
 */
export interface EvaluatedFieldOverridePlan {
    readonly Verdict: MetadataOverrideEvaluationVerdict;
    readonly WinningOverrideID: string | null;
    readonly TargetSerializedValueToApply: string | null;
    readonly ShouldWriteTarget: boolean;
    readonly ShouldRevalidateTarget: boolean;
    readonly HasConflict: boolean;
    readonly CompetingLeafIDs: string[];
    readonly RowUpdates: PlannedOverrideRowUpdate[];
}

function toEpochMs(value: Date | string | null | undefined): number {
    if (!value) {
        return 0;
    }
    if (value instanceof Date) {
        return Number.isNaN(value.getTime()) ? 0 : value.getTime();
    }
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? 0 : parsed;
}

/**
 * Deterministic tie-breaker for competing active leaves:
 * `__mj_UpdatedAt DESC, __mj_CreatedAt DESC, NormalizeUUID(ID) DESC`.
 */
export function CompareCompetingOverrideLeaves(a: MetadataOverrideNode, b: MetadataOverrideNode): number {
    const updatedDiff = toEpochMs(b.UpdatedAt) - toEpochMs(a.UpdatedAt);
    if (updatedDiff !== 0) {
        return updatedDiff;
    }
    const createdDiff = toEpochMs(b.CreatedAt) - toEpochMs(a.CreatedAt);
    if (createdDiff !== 0) {
        return createdDiff;
    }
    const aNorm = NormalizeUUID(a.ID);
    const bNorm = NormalizeUUID(b.ID);
    if (bNorm > aNorm) return 1;
    if (bNorm < aNorm) return -1;
    return 0;
}

function buildConflictDiagnostic(
    competingLeaves: readonly MetadataOverrideNode[],
    winner: MetadataOverrideNode,
): string {
    const entries = competingLeaves.map((leaf) => {
        const layerLabel = leaf.ApplicationID ? `App:${leaf.ApplicationID}` : 'Install';
        return `${leaf.ID} (${layerLabel})`;
    });
    const winnerLabel = winner.ApplicationID ? `App:${winner.ApplicationID}` : 'Install';
    return `Competing unchained overrides detected [${entries.join(', ')}]. Deterministic precedence winner: ${winner.ID} (${winnerLabel}).`;
}

function resolveSecurityOrExistenceOrphanReason(input: EvaluateMetadataOverrideStateInput): string | null {
    if (!input.TargetEntityInfo) {
        return 'Target entity no longer exists in metadata.';
    }
    const entityError = ValidateEntityForMetadataOverride(input.TargetEntityInfo);
    if (entityError) {
        return entityError;
    }
    if (!input.TargetFieldInfo) {
        return `Target field '${input.FieldName}' no longer exists on entity '${input.TargetEntityInfo.Name}'.`;
    }
    const fieldCheck = ValidateFieldForMetadataOverride(input.TargetEntityInfo, input.TargetFieldInfo.Name);
    if (fieldCheck.Error) {
        return fieldCheck.Error;
    }
    if (!input.TargetRecordExists) {
        return 'Target record no longer exists.';
    }
    return null;
}

/**
 * Resolves the effective participating parent ID for a participating node by skipping
 * `'Disabled'` or missing ancestors (guarding against cycles).
 */
function resolveEffectiveParentID(
    node: MetadataOverrideNode,
    allById: UUIDMap<MetadataOverrideNode>,
    participatingIds: UUIDSet,
): string | null {
    const visited = new UUIDSet();
    visited.Add(node.ID);
    let cursor = node.ParentID;
    while (cursor) {
        if (visited.Has(cursor)) {
            return null;
        }
        visited.Add(cursor);
        if (participatingIds.Has(cursor)) {
            return cursor;
        }
        const parentNode = allById.Get(cursor);
        if (!parentNode) {
            return null;
        }
        cursor = parentNode.ParentID;
    }
    return null;
}

/**
 * Walks ancestors of `leaf` from root -> ... -> leaf (inclusive).
 */
function buildRootToLeafChain(
    leaf: MetadataOverrideNode,
    participatingById: UUIDMap<MetadataOverrideNode>,
    effectiveParentById: UUIDMap<string | null>,
): MetadataOverrideNode[] {
    const reversed: MetadataOverrideNode[] = [];
    const visited = new UUIDSet();
    let current: MetadataOverrideNode | undefined = leaf;
    while (current && !visited.Has(current.ID)) {
        visited.Add(current.ID);
        reversed.push(current);
        const parentId = effectiveParentById.Get(current.ID) ?? null;
        current = parentId ? participatingById.Get(parentId) : undefined;
    }
    return reversed.reverse();
}

/**
 * Canonical pure comparison, topological DAG resolution, and state-machine engine for
 * `MJ: Metadata Overrides`.
 *
 * Shared by every apply boundary (`mj migrate`, `mj app install`/`upgrade`/`remove`,
 * `mj sync push`, `MJServer.Serve()` pre-listen startup, and Admin "Apply Now").
 */
export function EvaluateMetadataOverrideState(
    input: EvaluateMetadataOverrideStateInput,
): EvaluatedFieldOverridePlan {
    const participating = input.FieldOverrides.filter((row) => row.Status !== 'Disabled');
    if (participating.length === 0) {
        return {
            Verdict: 'no-op',
            WinningOverrideID: null,
            TargetSerializedValueToApply: null,
            ShouldWriteTarget: false,
            ShouldRevalidateTarget: false,
            HasConflict: false,
            CompetingLeafIDs: [],
            RowUpdates: [],
        };
    }

    // Step 1: Orphan / security / existence checks execute first across all non-disabled rows.
    const orphanReason = resolveSecurityOrExistenceOrphanReason(input);
    if (orphanReason) {
        const rowUpdates: PlannedOverrideRowUpdate[] = [];
        for (const row of participating) {
            const alreadyOrphanedSameReason =
                row.Status === 'Orphaned' && row.ValidationErrorMessage === orphanReason;
            if (alreadyOrphanedSameReason) {
                continue;
            }
            rowUpdates.push({
                OverrideID: row.ID,
                NextStatus: 'Orphaned',
                NextStoredCoreValue: row.StoredCoreValue,
                StoredCoreValueChanged: false,
                NextValidationErrorMessage: orphanReason,
                ShouldStampLastAppliedAt: false,
                ShouldStampCoreChangeDetectedAt: true,
                NeedsAlert: true,
            });
        }
        return {
            Verdict: 'mark-orphaned',
            WinningOverrideID: null,
            TargetSerializedValueToApply: null,
            ShouldWriteTarget: false,
            ShouldRevalidateTarget: false,
            HasConflict: false,
            CompetingLeafIDs: [],
            RowUpdates: rowUpdates,
        };
    }

    const targetField = input.TargetFieldInfo!;
    const allById = new UUIDMap<MetadataOverrideNode>();
    for (const row of input.FieldOverrides) {
        allById.Set(row.ID, row);
    }

    const participatingById = new UUIDMap<MetadataOverrideNode>();
    const participatingIds = new UUIDSet();
    for (const row of participating) {
        participatingById.Set(row.ID, row);
        participatingIds.Add(row.ID);
    }

    // Resolve effective parent for every participating node and identify participating leaves.
    const effectiveParentById = new UUIDMap<string | null>();
    const hasParticipatingChild = new UUIDSet();
    for (const row of participating) {
        const effParentId = resolveEffectiveParentID(row, allById, participatingIds);
        effectiveParentById.Set(row.ID, effParentId);
        if (effParentId) {
            hasParticipatingChild.Add(effParentId);
        }
    }

    let leaves = participating.filter((row) => !hasParticipatingChild.Has(row.ID));
    if (leaves.length === 0) {
        // Defensive cycle fallback: treat all participating nodes as competing leaves.
        leaves = [...participating];
    }

    const sortedLeaves = [...leaves].sort(CompareCompetingOverrideLeaves);
    const winner = sortedLeaves[0];
    const hasConflict = sortedLeaves.length > 1;
    const competingLeafIds = hasConflict ? sortedLeaves.map((leaf) => leaf.ID) : [];
    const competingLeafSet = new UUIDSet(competingLeafIds);
    const conflictDiagnostic = hasConflict ? buildConflictDiagnostic(sortedLeaves, winner) : null;

    const winnerChain = buildRootToLeafChain(winner, participatingById, effectiveParentById);
    const winnerRoot = winnerChain[0];

    const serializedCurrentDb = SerializeOverrideFieldValue(input.CurrentDbValue, targetField);
    const dbMatchesWinner = AreOverrideFieldValuesEqual(serializedCurrentDb, winner.OverrideValue, targetField);

    // Determine whether Core shifted underneath the root override.
    // Core did NOT shift if DB already holds:
    //  - the winning leaf's OverrideValue (steady state after apply), OR
    //  - the root's StoredCoreValue (brand-new override or idempotent re-seed), OR
    //  - any ancestor's OverrideValue in the winning chain (e.g., parent was already applied and
    //    a new child override was just stacked on top).
    const dbMatchesRootBaseline = AreOverrideFieldValuesEqual(
        serializedCurrentDb,
        winnerRoot.StoredCoreValue,
        targetField,
    );
    const dbMatchesAnyAncestorOverride = winnerChain
        .slice(0, -1)
        .some((ancestor) => AreOverrideFieldValuesEqual(serializedCurrentDb, ancestor.OverrideValue, targetField));

    const rootCoreChanged = !dbMatchesWinner && !dbMatchesRootBaseline && !dbMatchesAnyAncestorOverride;

    // Detect parent -> child upstream shifts across all participating edges.
    const childUpstreamShiftedIds = new UUIDSet();
    const childNewStoredCore = new UUIDMap<string | null>();
    for (const row of participating) {
        const effParentId = effectiveParentById.Get(row.ID) ?? null;
        if (!effParentId) {
            continue;
        }
        const parentNode = participatingById.Get(effParentId);
        if (!parentNode) {
            continue;
        }
        if (!AreOverrideFieldValuesEqual(parentNode.OverrideValue, row.StoredCoreValue, targetField)) {
            childUpstreamShiftedIds.Add(row.ID);
            childNewStoredCore.Set(row.ID, parentNode.OverrideValue);
        }
    }

    const anyCoreChanged = rootCoreChanged || childUpstreamShiftedIds.Size > 0;
    const winnerWasInvalid = winner.Status === 'Invalid';

    // Determine overall verdict.
    let verdict: MetadataOverrideEvaluationVerdict;
    let shouldWriteTarget = false;
    let shouldRevalidateTarget = false;

    if (anyCoreChanged) {
        verdict = 'core-changed';
        shouldWriteTarget = !dbMatchesWinner;
        shouldRevalidateTarget = shouldWriteTarget || winnerWasInvalid;
    } else if (!dbMatchesWinner) {
        verdict = 'apply-override';
        shouldWriteTarget = true;
        shouldRevalidateTarget = true;
    } else if (winnerWasInvalid) {
        verdict = 'revalidate-only';
        shouldWriteTarget = false;
        shouldRevalidateTarget = true;
    } else {
        verdict = 'no-op';
        shouldWriteTarget = false;
        shouldRevalidateTarget = false;
    }

    // Build per-row updates deterministically.
    const rowUpdates: PlannedOverrideRowUpdate[] = [];
    for (const row of participating) {
        const isRoot = UUIDsEqual(row.ID, winnerRoot.ID);
        const isWinner = UUIDsEqual(row.ID, winner.ID);
        const isCompetingLeaf = competingLeafSet.Has(row.ID);
        const isShiftedChild = childUpstreamShiftedIds.Has(row.ID);

        let nextStoredCoreValue = row.StoredCoreValue;
        let storedCoreChanged = false;
        if (isRoot && rootCoreChanged) {
            nextStoredCoreValue = serializedCurrentDb;
            storedCoreChanged = true;
        } else if (isShiftedChild) {
            nextStoredCoreValue = childNewStoredCore.Get(row.ID) ?? null;
            storedCoreChanged = true;
        }

        let nextStatus: MetadataOverrideStatusValue = row.Status;
        let nextValidationMsg: string | null = row.ValidationErrorMessage;
        let stampCoreChange = false;
        let needsAlert = false;

        if (isCompetingLeaf) {
            // Loud persistent 'Conflict' on every competing leaf (never auto-clears to 'Active').
            const wasAlreadySameConflict =
                row.Status === 'Conflict' && row.ValidationErrorMessage === conflictDiagnostic;
            nextStatus = 'Conflict';
            nextValidationMsg = conflictDiagnostic;
            if (!wasAlreadySameConflict || storedCoreChanged) {
                stampCoreChange = true;
                needsAlert = true;
            }
        } else if ((isRoot && rootCoreChanged) || isShiftedChild) {
            nextStatus = 'CoreChanged';
            if (row.Status === 'Invalid' || row.Status === 'Orphaned' || row.Status === 'Conflict') {
                nextValidationMsg = null;
            }
            stampCoreChange = true;
            needsAlert = true;
        } else if (row.Status === 'Orphaned') {
            // Previously orphaned row recovered because entity/field/record exists again.
            nextStatus = 'Active';
            nextValidationMsg = null;
        } else if (row.Status === 'Invalid' && isWinner) {
            // If validation succeeds during apply/revalidation, promote back to Active and clear error.
            nextStatus = 'Active';
            nextValidationMsg = null;
        } else if (row.Status === 'Conflict' && !hasConflict) {
            // Previously conflicted row whose competing sibling was disabled or chained under ParentID.
            nextStatus = 'Active';
            nextValidationMsg = null;
        }
        // Note: if row.Status === 'CoreChanged' and !isCompetingLeaf and no new shift,
        // nextStatus STAYS 'CoreChanged' across restarts!

        const shouldStampLastAppliedAt = isWinner && shouldWriteTarget;
        const statusChanged = nextStatus !== row.Status;
        const msgChanged = nextValidationMsg !== row.ValidationErrorMessage;

        if (statusChanged || storedCoreChanged || msgChanged || shouldStampLastAppliedAt || stampCoreChange) {
            rowUpdates.push({
                OverrideID: row.ID,
                NextStatus: nextStatus,
                NextStoredCoreValue: nextStoredCoreValue,
                StoredCoreValueChanged: storedCoreChanged,
                NextValidationErrorMessage: nextValidationMsg,
                ShouldStampLastAppliedAt: shouldStampLastAppliedAt,
                ShouldStampCoreChangeDetectedAt: stampCoreChange,
                NeedsAlert: needsAlert,
            });
        }
    }

    return {
        Verdict: verdict,
        WinningOverrideID: winner.ID,
        TargetSerializedValueToApply: winner.OverrideValue,
        ShouldWriteTarget: shouldWriteTarget,
        ShouldRevalidateTarget: shouldRevalidateTarget,
        HasConflict: hasConflict,
        CompetingLeafIDs: competingLeafIds,
        RowUpdates: rowUpdates,
    };
}
