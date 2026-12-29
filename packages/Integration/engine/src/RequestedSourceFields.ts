/**
 * Works out which source fields a pull of one entity map reads, for `FetchContext.RequestedSourceFields`.
 *
 * An API that returns only the properties it is asked for (HubSpot, SFMC, Elevate) never sends a mapped
 * custom property unless the connector requests it by name, and the connector can only do that when the
 * engine tells it which names the maps use (MJ#6171).
 *
 * `SourceFieldName` alone is not enough. A `combine` step reads its own `SourceFields`, a `custom`
 * expression reads `fields.X`, the entity map's record filter tests a field that need not be mapped, and
 * so does its source delete flag. Any of those left out would be read as blank from a record that never
 * carried it, with nothing to say why.
 */
import { FieldTransformEngine } from '@memberjunction/global';
import { IsPullEligibleFieldMap } from './FieldMapEligibility.js';
import { ParseTransformPipeline } from './FieldMappingEngine.js';
import { CreateExclusionTest } from './SyncDirectives.js';
import type { ICompanyIntegrationFieldMap } from './entity-types.js';
import type { RecordFilterCondition } from './RecordFilter.js';
import type { CombineConfig, CustomConfig, TransformStep } from './transforms.js';

/** The parts of a field map this module reads. */
export type RequestableFieldMap = Pick<
    ICompanyIntegrationFieldMap,
    'SourceFieldName' | 'Direction' | 'Status' | 'TransformPipeline'
>;

/** Everything on one entity map that reads a source field during a pull. */
export interface RequestedSourceFieldInputs {
    /** The entity map's field maps. Inactive and push-only ones are ignored. */
    FieldMaps: readonly RequestableFieldMap[];
    /** The entity map's parsed record filter. */
    RecordFilter?: readonly RecordFilterCondition[];
    /** The source field that marks a record deleted, when the entity map names one. */
    SourceDeleteField?: string | null;
    /** Fields the engine strips from every record before mapping, so asking for them is waste. */
    ExcludedSourceNames?: ReadonlySet<string>;
}

/**
 * The distinct source field names a pull must have, or `undefined` when there are none. Never an empty
 * array: a connector may read `[]` as "no fields", while `undefined` means "use your own list".
 *
 * Each name is exactly as configured, case and surrounding spaces included, because mapping, transforms and
 * the record filter all look the value up by that exact key.
 */
export function CollectRequestedSourceFields(inputs: RequestedSourceFieldInputs): string[] | undefined {
    const isExcluded = CreateExclusionTest(inputs.ExcludedSourceNames ?? new Set());
    const mapped = inputs.FieldMaps.filter(IsPullEligibleFieldMap).flatMap(sourceFieldsOfMap);
    // The record filter runs BEFORE excluded fields are stripped, so it still needs an excluded field.
    // Mapping and the delete flag both run after, and could never see one.
    const strippable = [...mapped, inputs.SourceDeleteField].filter(isFieldName).filter(name => !isExcluded(name));
    const filtered = (inputs.RecordFilter ?? []).map(condition => condition.Field).filter(isFieldName);

    const names = new Set([...strippable, ...filtered]);
    return names.size > 0 ? [...names] : undefined;
}

function sourceFieldsOfMap(fieldMap: RequestableFieldMap): Array<string | null | undefined> {
    return [fieldMap.SourceFieldName, ...ParseTransformPipeline(fieldMap.TransformPipeline).flatMap(sourceFieldsOfStep)];
}

/**
 * The extra record fields one transform step reads. Every other built-in step sees only the mapped value.
 * The pipeline is hand-editable JSON, so a malformed step yields nothing here and fails where it always
 * has, on the record, under its own OnError policy. It must not stop the fetch.
 */
function sourceFieldsOfStep(step: TransformStep | null): string[] {
    if (step?.Type === 'combine') {
        const sourceFields = (step.Config as CombineConfig | undefined)?.SourceFields;
        return Array.isArray(sourceFields) ? sourceFields : [];
    }
    if (step?.Type === 'custom') {
        const expression = (step.Config as CustomConfig | undefined)?.Expression;
        return typeof expression === 'string' ? new FieldTransformEngine().GetReferencedFields(expression) : [];
    }
    return [];
}

/** False for a missing or blank name, and for anything that is not text. */
function isFieldName(name: string | null | undefined): name is string {
    return typeof name === 'string' && name.trim() !== '';
}
