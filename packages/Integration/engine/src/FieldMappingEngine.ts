import { FieldTransformEngine } from '@memberjunction/global';
import { ComputeUnmappedFields } from './CustomOverflow.js';
import { IsPullEligibleFieldMap } from './FieldMapEligibility.js';
import { CreateExclusionTest, StripExcludedFields } from './SyncDirectives.js';
import { FlattenRecord, HasNestedObject } from './RecordFlatten.js';
import type { ICompanyIntegrationFieldMap } from './entity-types.js';
import type { ExternalRecord, MappedRecord } from './types.js';
import type { TransformStep } from './transforms.js';

/**
 * Engine responsible for applying field-level mappings and transformations from external records to
 * MJ entity fields.
 *
 * The per-value transform pipeline (direct / regex / split / combine / lookup / format / coerce /
 * substring / custom) is owned by the shared {@link FieldTransformEngine} in `@memberjunction/global`
 * and reused here, so integration sync and the rules-based bulk-update processor run the *exact same*
 * transform implementation — one place to fix, one place to extend. This engine keeps only the
 * integration-specific concerns: source flattening, field-map iteration, and unmapped-field overflow
 * capture. See the Field Rules guide in `@memberjunction/global` for the shared engine, and
 * `EntityFieldRules` in `@memberjunction/core` for the metadata-aware entity-update sibling.
 */
/** Shared empty set for the common no-exclusions call. */
const EMPTY_EXCLUSIONS: ReadonlySet<string> = new Set();

export class FieldMappingEngine {
    /** The shared transform pipeline. Holds its own LRU cache of compiled custom expressions. */
    private readonly transformEngine = new FieldTransformEngine();

    /**
     * Applies field mappings to a batch of external records, producing mapped records ready for match
     * resolution and persistence.
     *
     * @param records - External records to map
     * @param fieldMaps - The entity map's field maps. Only active ones that pull are applied; an active
     *   push-only map writes nothing, but its source field still counts as mapped and stays out of overflow
     * @param entityName - Target MJ entity name
     * @param excludedSourceNames - Source fields that must not be synced. A map of one is not run at all: its
     *   transforms could otherwise make up a value (a default) for a field that was deliberately left out
     * @returns Array of mapped records with transformed field values
     */
    public Apply(
        records: ExternalRecord[],
        fieldMaps: ICompanyIntegrationFieldMap[],
        entityName: string,
        excludedSourceNames?: ReadonlySet<string>
    ): MappedRecord[] {
        const excluded = excludedSourceNames ?? EMPTY_EXCLUSIONS;
        const isExcluded = CreateExclusionTest(excluded);
        const pullMaps = fieldMaps.filter(fm => IsPullEligibleFieldMap(fm) && !isExcluded(fm.SourceFieldName));
        const pushOnlySourceNames = new Set(fieldMaps
            .filter(fm => fm.Status === 'Active' && !IsPullEligibleFieldMap(fm) && fm.SourceFieldName)
            .map(fm => fm.SourceFieldName));
        return records.map(record => this.mapSingleRecord(record, pullMaps, pushOnlySourceNames, entityName, excluded));
    }

    /**
     * Maps a single external record through the pull field maps. `pushOnlySourceNames` holds the source
     * fields of the active push-only maps, which are neither mapped nor kept in overflow.
     */
    private mapSingleRecord(
        record: ExternalRecord,
        pullMaps: ICompanyIntegrationFieldMap[],
        pushOnlySourceNames: ReadonlySet<string>,
        entityName: string,
        excludedSourceNames: ReadonlySet<string>
    ): MappedRecord {
        // Field-level exclusions strip BEFORE flatten and BEFORE mapping, so an excluded
        // key reaches neither MappedFields, nor computeUnmappedFields (-> CustomOverflow),
        // nor the content hash (whose basis is MappedFields). Deactivating a field map
        // does NOT do this - the unmapped key would flow into overflow instead.
        // No-exclusions and no-match paths return the original object: zero allocation.
        const stripped = StripExcludedFields(record.Fields, excludedSourceNames);
        if (stripped !== record.Fields) {
            record = { ...record, Fields: stripped };
        }
        // Flatten nested source objects to scalar columns (e.g. checkin_question.id →
        // checkin_question_id) BEFORE mapping. The match keys on the mapped PK VALUE
        // (MatchEngine.FindByKeyFields), so an object-valued source field would produce a
        // per-occurrence / per-version key → duplicate rows. Discovery flattens identically, so
        // the field maps reference the flattened scalar names. A record with no nested objects
        // passes through unchanged — every flat-record connector is a no-op here.
        // Exclusions apply again to the flattened names: `profile_note` can only be matched once
        // `{ profile: { note } }` has become it. The pass above still handles a whole excluded parent.
        const ext: ExternalRecord = HasNestedObject(record.Fields)
            ? { ...record, Fields: StripExcludedFields(FlattenRecord(record.Fields), excludedSourceNames) }
            : record;

        const mappedFields: Record<string, unknown> = {};

        for (const fieldMap of pullMaps) {
            const value = this.applyFieldMapping(ext, fieldMap);
            if (value !== undefined) {
                mappedFields[fieldMap.DestinationFieldName] = value;
            }
        }

        // Capture the source keys with no field map (gaps.md §2). Cheap O(columns) diff;
        // the result is empty (and discarded by the writer) in the common all-mapped case,
        // so this adds no measurable cost to a customs-free sync. The engine parks any extras
        // in the __mj_integration_CustomOverflow system column — see {@link CustomOverflow}.
        // A push-only field is ours to send, not an unmapped extra, whatever spelling it came back in.
        const pulledSourceNames = new Set(pullMaps.map(fm => fm.SourceFieldName));
        const unmappedFields = StripExcludedFields(ComputeUnmappedFields(ext.Fields, pulledSourceNames), pushOnlySourceNames);

        return {
            ExternalRecord: ext,
            MJEntityName: entityName,
            MappedFields: mappedFields,
            ChangeType: ext.IsDeleted ? 'Delete' : 'Create',
            UnmappedFields: unmappedFields,
        };
    }

    /**
     * Applies a single field mapping, including the full transform pipeline (delegated to the shared
     * {@link FieldTransformEngine}). Returns undefined if the field should be skipped (OnError: Skip).
     */
    private applyFieldMapping(
        record: ExternalRecord,
        fieldMap: ICompanyIntegrationFieldMap
    ): unknown {
        const value: unknown = record.Fields[fieldMap.SourceFieldName];
        const pipeline = ParseTransformPipeline(fieldMap.TransformPipeline);
        const result = this.transformEngine.ExecutePipeline(value, record.Fields, pipeline);
        return result.Skipped ? undefined : result.Value;
    }
}

/**
 * Parses a field map's JSON transform pipeline into typed steps. A blank, unparseable or non-array
 * pipeline is an empty one, so the value passes through unchanged.
 */
export function ParseTransformPipeline(pipelineJson: string | null | undefined): TransformStep[] {
    if (!pipelineJson || pipelineJson.trim() === '') return [];

    try {
        const parsed: unknown = JSON.parse(pipelineJson);
        if (!Array.isArray(parsed)) return [];
        return parsed as TransformStep[];
    } catch {
        return [];
    }
}
