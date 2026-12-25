/**
 * FLS-safe schema smart-defaults helper delegating directly to `@memberjunction/display-core`'s
 * `ResolveSmartDisplayDefaults` and `EvaluateDisplayAvailability` across all 13 view types.
 */

import {
  EvaluateDisplayAvailability,
  ResolveSmartDisplayDefaults,
  type DisplayAvailabilityMap,
  type IDatasetSchema,
  type SmartDisplayDefaultsResult,
} from '@memberjunction/display-core';
import { GetDeniedFieldSet } from './mj-dataset-schema.js';

/**
 * Resolves smart default field assignments across Chart, Pivot, Kanban, Gantt, Timeline,
 * Calendar, Map, Graph, and Hierarchy while excluding any FLS-denied fields on `schema`.
 */
export function ResolveSmartDisplayDefaultsForSchema(
  schema: IDatasetSchema,
): SmartDisplayDefaultsResult {
  const denied = GetDeniedFieldSet(schema);
  return ResolveSmartDisplayDefaults(schema, denied);
}

/**
 * Evaluates 13-modality display availability for any Entity, Query, or Runtime schema,
 * hiding fields marked FLS-denied so restricted fields never unlock or suggest a modality.
 */
export function EvaluateMJDisplayAvailability(
  schema: IDatasetSchema,
): DisplayAvailabilityMap {
  const denied = GetDeniedFieldSet(schema);
  if (denied.size === 0) {
    return EvaluateDisplayAvailability(schema);
  }
  const readableFields = schema.Fields.filter((f) => !denied.has(f.Name.trim().toLowerCase()));
  const filtered: IDatasetSchema = {
    ...schema,
    Fields: readableFields,
    TitleField: schema.TitleField && !denied.has(schema.TitleField.trim().toLowerCase())
      ? schema.TitleField
      : undefined,
    HasSelfReference: readableFields.some((f) => f.SemanticRole === 'parent-key'),
    HasGraphEdges:
      readableFields.some((f) => f.SemanticRole === 'source-key') &&
      readableFields.some((f) => f.SemanticRole === 'target-key'),
  };
  return EvaluateDisplayAvailability(filtered);
}
