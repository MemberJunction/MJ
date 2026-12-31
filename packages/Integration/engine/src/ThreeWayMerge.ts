import type { ICompanyIntegrationFieldMap } from './entity-types.js';
import type { ConflictResolution } from './types.js';
import type { RecencyWinner } from './ConflictRecency.js';
import { NormalizeFieldName } from './SyncDirectives.js';

/**
 * Field mapping descriptor used by {@link ComputeThreeWayFieldMerge}.
 */
export interface ThreeWayFieldMapping {
    SourceFieldName: string;
    DestinationFieldName: string;
    /**
     * `'DestToSource'` marks a push-only field: MJ owns its value, so ours always wins and it is never a
     * conflict. Any other direction, or none, is merged by the three-way rules.
     */
    Direction?: ICompanyIntegrationFieldMap['Direction'];
}

/**
 * Input options for {@link ComputeThreeWayFieldMerge}.
 */
export interface ThreeWayMergeOptions {
    /** Common ancestor snapshot keyed by `DestinationFieldName`. */
    Base: Record<string, unknown>;
    /** Local ("ours") record fields keyed by `DestinationFieldName`. */
    Ours: Record<string, unknown>;
    /** Remote ("theirs") record fields keyed by `SourceFieldName`. */
    Theirs: Record<string, unknown>;
    /** Active field mappings connecting `SourceFieldName` and `DestinationFieldName`. */
    FieldMappings: ThreeWayFieldMapping[];
    /** Conflict resolution policy ('SourceWins', 'DestWins', 'MostRecent', 'Manual'). */
    ConflictResolution: ConflictResolution | string;
    /** Winner when `ConflictResolution === 'MostRecent'` ('mj' = ours, 'external' = theirs, null = fallback to DestWins). */
    MostRecentWinner?: RecencyWinner | null;
    /**
     * Whether `MergedFields` should be keyed by `SourceFieldName` (for outbound push)
     * or `DestinationFieldName` (for inbound pull/peer-sync apply). Defaults to `'source'`.
     */
    OutputKeyMode?: 'source' | 'destination';
}

/**
 * Output of {@link ComputeThreeWayFieldMerge}.
 */
export interface ThreeWayMergeResult {
    /** `'skip'` when `Manual` policy quarantined the record; `'proceed'` otherwise. */
    Action: 'proceed' | 'skip';
    /** Fields selected by the three-way merge. */
    MergedFields: Record<string, unknown>;
    /** Destination field names where both sides changed from `Base` to different values. */
    ConflictFields: string[];
    /** True when at least one conflict occurred under `Manual` conflict resolution. */
    ManualConflict: boolean;
    /** Human-readable resolution label when `ConflictFields.length > 0`. */
    ResolutionSummary?: string;
}

/**
 * Loose value equality for conflict comparison across JSON/string/number/bool/null shapes.
 */
export function ValuesEqual(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (a == null && b == null) return true;
    if (a == null || b == null) return false;
    return String(a) === String(b);
}

/** True for a value that says nothing: null, undefined or an empty string. 0 and false are values. */
export function IsBlankValue(value: unknown): boolean {
    return value == null || value === '';
}

/**
 * Reads values keyed by MJ field name in any spelling, as `BaseEntity.GetFieldByName` does. A field map, the
 * row and the snapshot can each spell a field differently, and an exact lookup would take that for no value.
 */
export function CreateMJFieldReader(values: Record<string, unknown>): (fieldName: string) => unknown {
    const byName = new Map(Object.entries(values).map(([name, value]) => [NormalizeFieldName(name), value]));
    return fieldName => byName.get(NormalizeFieldName(fieldName));
}

/**
 * Performs a pull-first / peer-sync 3-way field merge between a common ancestor (`Base`),
 * local state (`Ours`), and remote state (`Theirs`).
 *
 * - Field only `Ours` changed (`OutputKeyMode === 'source'`): emit our value.
 * - Field only `Theirs` changed (`OutputKeyMode === 'destination'`): emit their value;
 *   when `OutputKeyMode === 'source'`, omit so we don't clobber their change during push.
 * - Both changed to the same value: converged (no conflict).
 * - Both changed to different values: true conflict, resolved via `ConflictResolution`.
 * - A push-only field ({@link ThreeWayFieldMapping.Direction}) skips all of the above: our value stands.
 */
export function ComputeThreeWayFieldMerge(options: ThreeWayMergeOptions): ThreeWayMergeResult {
    const policy = options.ConflictResolution || 'DestWins';
    const mostRecentWinner = policy === 'MostRecent' ? (options.MostRecentWinner ?? null) : null;
    const oursWinsConflict =
        policy === 'DestWins' || (policy === 'MostRecent' && mostRecentWinner !== 'external');
    const outputKeyMode = options.OutputKeyMode ?? 'source';

    const mergedFields: Record<string, unknown> = {};
    const conflictFields: string[] = [];
    let manualConflict = false;
    const readBase = CreateMJFieldReader(options.Base);
    const readOurs = CreateMJFieldReader(options.Ours);

    for (const fm of options.FieldMappings) {
        const baseVal = readBase(fm.DestinationFieldName);
        const ourVal = readOurs(fm.DestinationFieldName);
        const theirVal = options.Theirs[fm.SourceFieldName];
        const weChanged = !ValuesEqual(ourVal, baseVal);
        const theyChanged = !ValuesEqual(theirVal, baseVal);
        const outKey = outputKeyMode === 'destination' ? fm.DestinationFieldName : fm.SourceFieldName;

        if (fm.Direction === 'DestToSource') {
            if (outputKeyMode === 'destination' || shouldPushOwnedValue(ourVal, theirVal, baseVal)) {
                mergedFields[outKey] = ourVal;
            }
        } else if (outputKeyMode === 'source') {
            if (weChanged && !theyChanged) {
                mergedFields[outKey] = ourVal;
            } else if (weChanged && theyChanged && !ValuesEqual(ourVal, theirVal)) {
                conflictFields.push(fm.DestinationFieldName);
                if (policy === 'Manual') {
                    manualConflict = true;
                } else if (oursWinsConflict) {
                    mergedFields[outKey] = ourVal;
                }
            }
        } else {
            // Inbound ('destination') mode: applying remote ('theirs') changes onto local ('ours')
            if (theyChanged && !weChanged) {
                mergedFields[outKey] = theirVal;
            } else if (!theyChanged && weChanged) {
                mergedFields[outKey] = ourVal;
            } else if (weChanged && theyChanged) {
                if (ValuesEqual(ourVal, theirVal)) {
                    mergedFields[outKey] = theirVal;
                } else {
                    conflictFields.push(fm.DestinationFieldName);
                    if (policy === 'Manual') {
                        manualConflict = true;
                    } else if (oursWinsConflict) {
                        mergedFields[outKey] = ourVal;
                    } else {
                        mergedFields[outKey] = theirVal;
                    }
                }
            } else {
                mergedFields[outKey] = ourVal;
            }
        }
    }

    let resolutionSummary: string | undefined;
    if (conflictFields.length > 0) {
        resolutionSummary =
            policy === 'Manual'
                ? 'quarantined'
                : policy === 'SourceWins'
                  ? 'external-wins'
                  : policy === 'MostRecent'
                    ? mostRecentWinner === 'external'
                        ? 'external-wins (most-recent)'
                        : 'mj-wins (most-recent)'
                    : 'mj-wins';
    }

    return {
        Action: manualConflict ? 'skip' : 'proceed',
        MergedFields: manualConflict ? {} : mergedFields,
        ConflictFields: conflictFields,
        ManualConflict: manualConflict,
        ResolutionSummary: resolutionSummary,
    };
}

/**
 * Whether to send a push-only field. A pull never reads one, so the snapshot normally has no ancestor for it
 * and nothing records what the vendor held: the values are simply compared. A blank is sent only when the
 * snapshot shows there was a value to clear. Otherwise an MJ field nobody ever filled in would erase the
 * vendor's.
 */
function shouldPushOwnedValue(ourVal: unknown, theirVal: unknown, baseVal: unknown): boolean {
    return !ValuesEqual(ourVal, theirVal) && (!IsBlankValue(ourVal) || !IsBlankValue(baseVal));
}

/**
 * What an update sends when no merge can run (no snapshot, or the vendor's record cannot be read): every value
 * MJ has. A blank clears the vendor's value, so like {@link ComputeThreeWayFieldMerge} this sends one only when
 * the snapshot shows there was a value to clear. An empty string in a two-way field is sent regardless: the
 * pull that filled the field could have written it.
 */
export function CollectUnmergedAttributes(
    ours: Record<string, unknown>,
    fieldMappings: readonly ThreeWayFieldMapping[],
    snapshot: Record<string, unknown> | null
): Record<string, unknown> {
    const readOurs = CreateMJFieldReader(ours);
    const readBase = CreateMJFieldReader(snapshot ?? {});
    const attributes: Record<string, unknown> = {};
    for (const { SourceFieldName, DestinationFieldName, Direction } of fieldMappings) {
        const value = readOurs(DestinationFieldName);
        const isTwoWayEmptyString = value === '' && Direction !== 'DestToSource';
        const isClear = value !== undefined && !IsBlankValue(readBase(DestinationFieldName));
        if (!IsBlankValue(value) || isTwoWayEmptyString || isClear) attributes[SourceFieldName] = value;
    }
    return attributes;
}
