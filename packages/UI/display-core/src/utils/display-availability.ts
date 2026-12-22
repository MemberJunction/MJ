/**
 * Pure schema-driven availability matrix evaluator covering all 13 built-in display ViewTypes.
 * Zero MJ runtime, zero framework, zero DOM dependencies.
 */

import type { IDatasetSchema } from '../types/dataset-schema.js';
import { BUILT_IN_VIEW_TYPE_NAMES, type BuiltInViewTypeName } from '../types/display-config.js';

/** Availability verdict for a single ViewType evaluated against an {@link IDatasetSchema}. */
export interface DisplayAvailabilityEntry {
  ViewType: BuiltInViewTypeName;
  Available: boolean;
  Reason: string;
  SuggestedFields: Readonly<Record<string, string>>;
}

/** Complete 13-modality availability report returned by {@link EvaluateDisplayAvailability}. */
export type DisplayAvailabilityMap = Readonly<Record<BuiltInViewTypeName, DisplayAvailabilityEntry>>;

/**
 * Evaluates which of the 13 built-in display modalities are meaningful for `schema`.
 */
export function EvaluateDisplayAvailability(schema: IDatasetSchema): DisplayAvailabilityMap {
  const fields = schema.Fields.filter((f) => f.DataType !== 'binary' && !f.Name.startsWith('__mj_'));
  const dateFields = fields.filter((f) => f.DataType === 'date' || f.DataType === 'datetime');
  const startField = fields.find((f) => f.SemanticRole === 'start-date') ?? dateFields[0];
  const endField = fields.find((f) => f.SemanticRole === 'end-date') ?? dateFields.find((f) => f.Name !== startField?.Name);
  const categoricalField = fields.find(
    (f) =>
      !f.IsKey &&
      ((f.AllowedValues && f.AllowedValues.length > 0) ||
        f.SemanticRole === 'status' ||
        f.SemanticRole === 'category' ||
        f.SemanticRole === 'priority' ||
        f.DataType === 'boolean'),
  );
  const numericField = fields.find(
    (f) => f.DataType === 'number' && !f.IsKey && f.SemanticRole !== 'latitude' && f.SemanticRole !== 'longitude',
  );
  const latField = fields.find((f) => f.SemanticRole === 'latitude');
  const lngField = fields.find((f) => f.SemanticRole === 'longitude');
  const regionField = fields.find((f) => f.SemanticRole === 'region');
  const vectorField = fields.find((f) => f.DataType === 'vector' || f.SemanticRole === 'embedding-vector');
  const textField = fields.find(
    (f) => !f.IsKey && (f.DataType === 'string' || f.SemanticRole === 'tags' || f.SemanticRole === 'category'),
  );
  const parentField = fields.find((f) => f.SemanticRole === 'parent-key');
  const sourceField = fields.find((f) => f.SemanticRole === 'source-key');
  const targetField = fields.find((f) => f.SemanticRole === 'target-key');
  const hasAnyField = fields.length > 0;

  const map: Record<BuiltInViewTypeName, DisplayAvailabilityEntry> = {
    Grid: {
      ViewType: 'Grid',
      Available: hasAnyField,
      Reason: hasAnyField ? 'Always available for tabular datasets.' : 'Dataset has no fields.',
      SuggestedFields: {},
    },
    Cards: {
      ViewType: 'Cards',
      Available: hasAnyField,
      Reason: hasAnyField ? 'Always available for record galleries.' : 'Dataset has no fields.',
      SuggestedFields: schema.TitleField ? { titleField: schema.TitleField } : {},
    },
    Kanban: {
      ViewType: 'Kanban',
      Available: Boolean(categoricalField),
      Reason: categoricalField
        ? `Can group columns by '${categoricalField.Name}'.`
        : 'Requires a status, category, enum, or boolean grouping field.',
      SuggestedFields: categoricalField ? { groupByField: categoricalField.Name } : {},
    },
    Chart: {
      ViewType: 'Chart',
      Available: Boolean(hasAnyField && (categoricalField || dateFields.length > 0 || numericField)),
      Reason: categoricalField || dateFields.length > 0 || numericField
        ? 'Dataset has categorical, temporal, or numeric fields for charting.'
        : 'Requires at least one categorical, date, or numeric field.',
      SuggestedFields: {
        ...(categoricalField ? { categoryField: categoricalField.Name } : dateFields[0] ? { categoryField: dateFields[0].Name } : {}),
        ...(numericField ? { valueField: numericField.Name } : {}),
      },
    },
    Pivot: {
      ViewType: 'Pivot',
      Available: Boolean(categoricalField || dateFields.length > 0),
      Reason: categoricalField || dateFields.length > 0
        ? 'Dataset supports cross-tabulation dimensions.'
        : 'Requires at least one categorical or date dimension field.',
      SuggestedFields: {
        ...(categoricalField ? { rowField: categoricalField.Name } : dateFields[0] ? { rowField: dateFields[0].Name } : {}),
        ...(numericField ? { valueField: numericField.Name } : {}),
      },
    },
    Timeline: {
      ViewType: 'Timeline',
      Available: Boolean(startField),
      Reason: startField
        ? `Can plot chronology using '${startField.Name}'.`
        : 'Requires at least one date or datetime field.',
      SuggestedFields: {
        ...(startField ? { dateFieldName: startField.Name } : {}),
        ...(endField ? { endDateFieldName: endField.Name } : {}),
      },
    },
    Gantt: {
      ViewType: 'Gantt',
      Available: Boolean(startField),
      Reason: startField
        ? endField
          ? `Can schedule bars from '${startField.Name}' to '${endField.Name}'.`
          : `Can plot milestones/tasks starting on '${startField.Name}'.`
        : 'Requires at least one start date or datetime field.',
      SuggestedFields: {
        ...(startField ? { startDateField: startField.Name } : {}),
        ...(endField ? { endDateField: endField.Name } : {}),
        ...(parentField ? { parentField: parentField.Name } : {}),
      },
    },
    Calendar: {
      ViewType: 'Calendar',
      Available: Boolean(startField),
      Reason: startField
        ? `Can place calendar events using '${startField.Name}'.`
        : 'Requires at least one date or datetime field.',
      SuggestedFields: {
        ...(startField ? { startFieldName: startField.Name } : {}),
        ...(endField ? { endFieldName: endField.Name } : {}),
      },
    },
    Map: {
      ViewType: 'Map',
      Available: Boolean((latField && lngField) || regionField),
      Reason: latField && lngField
        ? `Can plot coordinates (${latField.Name}, ${lngField.Name}).`
        : regionField
          ? `Can render choropleth regions using '${regionField.Name}'.`
          : 'Requires latitude+longitude fields or a region/country field.',
      SuggestedFields: {
        ...(latField ? { latitudeField: latField.Name } : {}),
        ...(lngField ? { longitudeField: lngField.Name } : {}),
        ...(regionField ? { regionField: regionField.Name } : {}),
      },
    },
    Cluster: {
      ViewType: 'Cluster',
      Available: Boolean(vectorField),
      Reason: vectorField
        ? `Can cluster embeddings from '${vectorField.Name}'.`
        : 'Requires an embedding vector field.',
      SuggestedFields: vectorField ? { vectorField: vectorField.Name } : {},
    },
    TagCloud: {
      ViewType: 'TagCloud',
      Available: Boolean(textField),
      Reason: textField
        ? `Can aggregate weighted terms from '${textField.Name}'.`
        : 'Requires a text, category, or tags field.',
      SuggestedFields: textField ? { fieldName: textField.Name } : {},
    },
    Graph: {
      ViewType: 'Graph',
      Available: Boolean(schema.HasGraphEdges || (sourceField && targetField)),
      Reason: schema.HasGraphEdges || (sourceField && targetField)
        ? 'Dataset exposes source/target edge relationships.'
        : 'Requires source-key and target-key edge fields (or HasGraphEdges hint).',
      SuggestedFields: {
        ...(sourceField ? { sourceField: sourceField.Name } : {}),
        ...(targetField ? { targetField: targetField.Name } : {}),
      },
    },
    Hierarchy: {
      ViewType: 'Hierarchy',
      Available: Boolean(schema.HasSelfReference || parentField),
      Reason: schema.HasSelfReference || parentField
        ? `Dataset exposes self-referencing parent link${parentField ? ` '${parentField.Name}'` : ''}.`
        : 'Requires a parent-key field (or HasSelfReference hint).',
      SuggestedFields: parentField ? { parentField: parentField.Name } : {},
    },
  };

  return map;
}

/** Convenience helper returning the ordered list of available ViewType names for `schema`. */
export function ListAvailableViewTypes(schema: IDatasetSchema): BuiltInViewTypeName[] {
  const availability = EvaluateDisplayAvailability(schema);
  return BUILT_IN_VIEW_TYPE_NAMES.filter((name) => availability[name].Available);
}
