/**
 * Pure schema inference and smart display defaults engine.
 * Zero MJ runtime, zero framework, zero DOM dependencies.
 */

import type {
  DataFieldSemanticRole,
  DataFieldType,
  DisplayFieldValue,
  DisplayRecord,
  IDataFieldSchema,
  IDatasetSchema,
} from '../types/dataset-schema.js';
import { BARE_DATE_PATTERN } from './date-utils.js';

/** Category ranking tier for a scored field candidate. */
export type FieldCandidateTier = 'hint' | 'enum' | 'fk' | 'boolean' | 'date' | 'measure' | 'text' | 'penalized';

/** Field candidate annotated with its heuristic score and recommendation tier. */
export interface ScoredFieldCandidate {
  Field: IDataFieldSchema;
  Score: number;
  Tier: FieldCandidateTier;
  IsRecommended: boolean;
}

/** Smart defaults resolved across Chart, Pivot, Kanban, Gantt, Hierarchy, Graph, Map, and Calendar. */
export interface SmartDisplayDefaultsResult {
  ChartCategoryField: string | null;
  ChartSeriesField: string | null;
  ChartMeasureField: string | null;
  PivotRowField: string | null;
  PivotColumnField: string | null;
  PivotMeasureField: string | null;
  KanbanGroupByField: string | null;
  StartDateField: string | null;
  EndDateField: string | null;
  BaselineStartField: string | null;
  BaselineEndField: string | null;
  ProgressField: string | null;
  ParentKeyField: string | null;
  DependencyKeyField: string | null;
  SourceKeyField: string | null;
  TargetKeyField: string | null;
  LatitudeField: string | null;
  LongitudeField: string | null;
  AssigneeField: string | null;
  TitleField: string | null;
  RankedCategoricalFields: ScoredFieldCandidate[];
  RankedMeasureFields: ScoredFieldCandidate[];
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ISO_DATETIME_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/;
/** Maximum distinct values sampled as allowed values during pure schema inference. */
const MAX_INFERRED_ALLOWED_VALUES = 20; // Heuristic: bounds low-cardinality enum inference from sample rows
/** Minimum vector array length treated as an embedding vector. */
const MIN_EMBEDDING_VECTOR_LENGTH = 8; // Heuristic: distinguishes embeddings from small coordinate tuples
/** Score assigned to explicit schema hints. */
const HINT_BASE_SCORE = 1000; // Ensures explicit hints always outrank heuristic tiers
const ENUM_BASE_SCORE = 500; // Lowest cardinality / strongest grouping signal
const ROLE_BASE_SCORE = 400; // Strong semantic role signal
const BOOLEAN_BASE_SCORE = 250; // Clean 2-bucket grouping
const DATE_BASE_SCORE = 150; // Bucketable temporal dimension
const SHORT_TEXT_BASE_SCORE = 50; // Fallback grouping tier
const RECOMMENDED_THRESHOLD = 100; // Minimum score for recommended categorical picker badge

const CLASSIFICATION_PATTERNS = [
  'status', 'state', 'type', 'category', 'stage', 'priority', 'tier',
  'level', 'kind', 'role', 'channel', 'source', 'region', 'country', 'department', 'severity', 'scope',
];
const MEASURE_BOOST_PATTERNS = [
  'amount', 'total', 'revenue', 'price', 'cost', 'budget', 'value', 'balance',
  'score', 'count', 'quantity', 'qty', 'hours', 'duration', 'rate', 'percent', 'margin', 'profit', 'weight', 'effort',
];
const MEASURE_PENALTY_PATTERNS = ['sequence', 'sortorder', 'displayorder', 'year', 'month', 'day', 'version', 'port', 'zip', 'postal'];
const PENALIZED_TEXT_PATTERNS = ['description', 'notes', 'summary', 'body', 'content', 'html', 'json', 'config', 'prompt', 'sql', 'url', 'email', 'phone', 'address', 'token', 'hash', 'secret', 'password'];

/** Converts a field identifier such as `StartDate` or `parent_id` into a readable display label. */
export function FormatFieldDisplayName(fieldName: string): string {
  return fieldName
    .replace(/_/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^./, (c) => c.toUpperCase());
}

/** Infers a field's semantic role strictly from its name and logical type. */
export function InferFieldSemanticRole(fieldName: string, dataType: DataFieldType): DataFieldSemanticRole | undefined {
  const lower = fieldName.trim().toLowerCase();
  if (dataType === 'vector' || lower.includes('embedding')) return 'embedding-vector';
  if (dataType === 'number') {
    if (lower === 'lat' || lower === 'latitude' || lower.endsWith('_lat') || lower.endsWith('latitude')) return 'latitude';
    if (lower === 'lng' || lower === 'lon' || lower === 'long' || lower === 'longitude' || lower.endsWith('_lng') || lower.endsWith('longitude')) return 'longitude';
    if (lower.includes('progress') || lower.includes('percentcomplete') || lower === 'pct') return 'progress';
    if (lower.includes('effort') || lower.includes('hours')) return 'effort';
    if (['amount', 'revenue', 'price', 'cost', 'budget', 'salary', 'total', 'balance', 'value'].some((p) => lower.includes(p))) return 'currency';
  }
  if (dataType === 'date' || dataType === 'datetime') {
    if (lower.includes('baselinestart') || lower.includes('baseline_start')) return 'baseline-start';
    if (lower.includes('baselineend') || lower.includes('baseline_end')) return 'baseline-end';
    if (lower.includes('start') || lower.includes('begin') || lower.includes('created') || lower.includes('opened')) return 'start-date';
    if (lower.includes('end') || lower.includes('due') || lower.includes('finish') || lower.includes('completed') || lower.includes('closed')) return 'end-date';
  }
  if (lower === 'parentid' || lower === 'parent_id' || lower === 'parentkey' || lower === 'parent_key' || /^parent.*id$/.test(lower)) return 'parent-key';
  if (lower.includes('dependenc') || lower === 'predecessors' || lower === 'predecessorids') return 'dependency-key';
  if (lower === 'sourceid' || lower === 'source_id' || lower === 'sourcekey' || lower === 'fromid') return 'source-key';
  if (lower === 'targetid' || lower === 'target_id' || lower === 'targetkey' || lower === 'toid') return 'target-key';
  if (lower === 'assignee' || lower === 'owner' || lower === 'assignedto' || lower === 'assigned_to') return 'assignee';
  if (lower === 'status' || lower === 'stage' || lower === 'state' || lower === 'phase') return 'status';
  if (lower === 'category' || lower === 'type' || lower === 'kind' || lower === 'group') return 'category';
  if (lower === 'priority' || lower === 'severity') return 'priority';
  if (lower === 'name' || lower === 'title' || lower === 'label') return 'title';
  if (lower === 'subtitle') return 'subtitle';
  if (lower === 'description' || lower === 'notes' || lower === 'summary') return 'description';
  if (lower === 'tags' || lower === 'keywords' || lower === 'labels') return 'tags';
  if (lower.includes('avatar') || lower.includes('image') || lower.includes('thumbnail') || lower.includes('cover')) return 'image';
  if (lower === 'icon' || lower === 'iconclass') return 'icon';
  if (lower === 'country' || lower === 'region' || lower === 'statecode' || lower === 'province') return 'region';
  return undefined;
}

/**
 * Infers a canonical {@link IDatasetSchema} purely from runtime row objects without any MJ metadata.
 */
export function InferDatasetSchema(
  records: readonly DisplayRecord[],
  name: string = 'Dataset',
): IDatasetSchema {
  const fieldNames: string[] = [];
  const seen = new Set<string>();
  for (const row of records) {
    for (const key of Object.keys(row)) {
      if (!seen.has(key)) {
        seen.add(key);
        fieldNames.push(key);
      }
    }
  }

  const fields: IDataFieldSchema[] = fieldNames.map((fieldName, idx) => {
    const inferred = inferSingleField(fieldName, records, idx);
    return inferred;
  });

  const keyFields = fields.filter((f) => f.IsKey).map((f) => f.Name);
  const titleField = fields.find((f) => f.SemanticRole === 'title')?.Name;
  const hasParent = fields.some((f) => f.SemanticRole === 'parent-key');
  const hasSource = fields.some((f) => f.SemanticRole === 'source-key');
  const hasTarget = fields.some((f) => f.SemanticRole === 'target-key');

  return {
    Name: name,
    DisplayName: FormatFieldDisplayName(name),
    Fields: fields,
    ...(keyFields.length > 0 ? { KeyFields: keyFields } : {}),
    ...(titleField ? { TitleField: titleField } : {}),
    RowCount: records.length,
    HasSelfReference: hasParent,
    HasGraphEdges: hasSource && hasTarget,
  };
}

function inferSingleField(fieldName: string, records: readonly DisplayRecord[], sequence: number): IDataFieldSchema {
  let hasDateOnly = false;
  let hasDateTime = false;
  let hasNumber = false;
  let hasBoolean = false;
  let hasUuid = false;
  let hasVector = false;
  let hasObject = false;
  let hasString = false;
  const distinctStrings = new Set<string>();
  let nonNullCount = 0;

  for (const row of records) {
    const val: DisplayFieldValue = row[fieldName];
    if (val === null || val === undefined || val === '') continue;
    nonNullCount++;
    if (val instanceof Date) {
      hasDateTime = true;
    } else if (typeof val === 'boolean') {
      hasBoolean = true;
    } else if (typeof val === 'number') {
      hasNumber = true;
    } else if (Array.isArray(val)) {
      if (val.length >= MIN_EMBEDDING_VECTOR_LENGTH && typeof val[0] === 'number') hasVector = true;
      else hasObject = true;
    } else if (typeof val === 'object') {
      hasObject = true;
    } else if (typeof val === 'string') {
      const trimmed = val.trim();
      if (BARE_DATE_PATTERN.test(trimmed)) hasDateOnly = true;
      else if (ISO_DATETIME_RE.test(trimmed)) hasDateTime = true;
      else if (UUID_RE.test(trimmed)) hasUuid = true;
      else {
        hasString = true;
        if (distinctStrings.size <= MAX_INFERRED_ALLOWED_VALUES) distinctStrings.add(trimmed);
      }
    }
  }

  let dataType: DataFieldType = 'string';
  if (hasVector) dataType = 'vector';
  else if (hasDateTime) dataType = 'datetime';
  else if (hasDateOnly) dataType = 'date';
  else if (hasNumber && !hasString) dataType = 'number';
  else if (hasBoolean && !hasString && !hasNumber) dataType = 'boolean';
  else if (hasUuid && !hasString) dataType = 'uuid';
  else if (hasObject && !hasString) dataType = 'json';

  const lower = fieldName.toLowerCase();
  const isKey = lower === 'id' || lower === 'key' || (lower === `${lower.replace(/id$/, '')}id` && lower.length <= 4 && nonNullCount > 0 && distinctStrings.size === 0);
  const semanticRole = InferFieldSemanticRole(fieldName, dataType);
  const allowedValues =
    dataType === 'string' &&
    nonNullCount >= 2 &&
    distinctStrings.size >= 1 &&
    distinctStrings.size <= MAX_INFERRED_ALLOWED_VALUES &&
    (semanticRole === 'status' || semanticRole === 'category' || semanticRole === 'priority' || distinctStrings.size < nonNullCount)
      ? Array.from(distinctStrings).sort((a, b) => a.localeCompare(b))
      : undefined;

  return {
    Name: fieldName,
    DisplayName: FormatFieldDisplayName(fieldName),
    DataType: dataType,
    ...(semanticRole ? { SemanticRole: semanticRole } : {}),
    IsDateOnly: dataType === 'date',
    IsKey: isKey || lower === 'id',
    ...(allowedValues ? { AllowedValues: allowedValues } : {}),
    ...(semanticRole === 'currency' ? { Format: { Kind: 'currency', CurrencyCode: 'USD', Decimals: 2 } } : {}),
    Capabilities: {
      Sortable: dataType !== 'vector' && dataType !== 'json',
      Filterable: dataType !== 'vector',
      Groupable: dataType !== 'vector' && dataType !== 'json',
      Aggregatable: dataType === 'number',
      Searchable: dataType === 'string',
      DefaultVisible: !lower.startsWith('__mj_') && dataType !== 'vector',
    },
    Sequence: sequence,
  };
}

/**
 * Resolves smart default fields across all analytical and structural display modalities
 * from a pure {@link IDatasetSchema}.
 */
export function ResolveSmartDisplayDefaults(
  schema: IDatasetSchema | null | undefined,
  deniedFields?: ReadonlySet<string> | null,
): SmartDisplayDefaultsResult {
  const empty: SmartDisplayDefaultsResult = {
    ChartCategoryField: null,
    ChartSeriesField: null,
    ChartMeasureField: null,
    PivotRowField: null,
    PivotColumnField: null,
    PivotMeasureField: null,
    KanbanGroupByField: null,
    StartDateField: null,
    EndDateField: null,
    BaselineStartField: null,
    BaselineEndField: null,
    ProgressField: null,
    ParentKeyField: null,
    DependencyKeyField: null,
    SourceKeyField: null,
    TargetKeyField: null,
    LatitudeField: null,
    LongitudeField: null,
    AssigneeField: null,
    TitleField: null,
    RankedCategoricalFields: [],
    RankedMeasureFields: [],
  };
  if (!schema || schema.Fields.length === 0) return empty;

  const denied = new Set(Array.from(deniedFields ?? []).map((f) => f.trim().toLowerCase()));
  const readable = schema.Fields.filter(
    (f) => f.DataType !== 'binary' && !f.Name.startsWith('__mj_') && !denied.has(f.Name.toLowerCase()),
  );
  const hints = schema.Hints;

  const rankedCategorical = readable
    .filter((f) => !f.IsKey)
    .map((f) => scoreCategorical(f, schema))
    .sort((a, b) => b.Score - a.Score || (a.Field.Sequence ?? 0) - (b.Field.Sequence ?? 0));

  const rankedMeasures = readable
    .filter((f) => f.DataType === 'number')
    .map((f) => scoreMeasure(f, schema))
    .sort((a, b) => b.Score - a.Score || (a.Field.Sequence ?? 0) - (b.Field.Sequence ?? 0));

  const byName = (name?: string): string | null => {
    if (!name) return null;
    const match = readable.find((f) => f.Name.toLowerCase() === name.trim().toLowerCase());
    return match?.Name ?? null;
  };
  const byRole = (role: DataFieldSemanticRole): string | null =>
    readable.find((f) => f.SemanticRole === role)?.Name ?? null;

  const bestCat1 = rankedCategorical[0]?.Field.Name ?? null;
  const bestCat2 =
    rankedCategorical.find((c) => c.Field.Name !== bestCat1 && c.Score >= 0)?.Field.Name ??
    rankedCategorical.find((c) => c.Field.Name !== bestCat1)?.Field.Name ??
    null;
  const bestMeasure = rankedMeasures.find((m) => m.Score > 0)?.Field.Name ?? null;

  const dateFields = readable.filter((f) => f.DataType === 'date' || f.DataType === 'datetime');
  const startDateField = byName(hints?.DefaultStartDateField) ?? byRole('start-date') ?? dateFields[0]?.Name ?? null;
  const endDateField =
    byName(hints?.DefaultEndDateField) ??
    byRole('end-date') ??
    dateFields.find((f) => f.Name !== startDateField)?.Name ??
    null;

  const pivotRowField = byName(hints?.DefaultPivotRowField) ?? bestCat1;
  const pivotColumnField =
    byName(hints?.DefaultPivotColumnField) ??
    (bestCat2 && bestCat2 !== pivotRowField
      ? bestCat2
      : rankedCategorical.find((c) => c.Field.Name !== pivotRowField && c.Score >= 0)?.Field.Name ?? null);

  return {
    ChartCategoryField: byName(hints?.DefaultChartCategoryField) ?? bestCat1,
    ChartSeriesField: byName(hints?.DefaultChartSeriesField) ?? null,
    ChartMeasureField: byName(hints?.DefaultChartMeasureField) ?? bestMeasure,
    PivotRowField: pivotRowField,
    PivotColumnField: pivotColumnField,
    PivotMeasureField: byName(hints?.DefaultPivotMeasureField) ?? bestMeasure,
    KanbanGroupByField:
      byName(hints?.DefaultGroupByField) ??
      rankedCategorical.find((c) => c.Tier === 'hint' || c.Tier === 'enum' || c.Tier === 'boolean')?.Field.Name ??
      bestCat1,
    StartDateField: startDateField,
    EndDateField: endDateField,
    BaselineStartField: byRole('baseline-start'),
    BaselineEndField: byRole('baseline-end'),
    ProgressField: byRole('progress'),
    ParentKeyField: byName(hints?.DefaultParentKeyField) ?? byRole('parent-key'),
    DependencyKeyField: byName(hints?.DefaultDependencyKeyField) ?? byRole('dependency-key'),
    SourceKeyField: byName(hints?.DefaultSourceKeyField) ?? byRole('source-key'),
    TargetKeyField: byName(hints?.DefaultTargetKeyField) ?? byRole('target-key'),
    LatitudeField: byName(hints?.DefaultLatitudeField) ?? byRole('latitude'),
    LongitudeField: byName(hints?.DefaultLongitudeField) ?? byRole('longitude'),
    AssigneeField: byRole('assignee'),
    TitleField: byName(hints?.DefaultTitleField) ?? byName(schema.TitleField) ?? byRole('title'),
    RankedCategoricalFields: rankedCategorical,
    RankedMeasureFields: rankedMeasures,
  };
}

function scoreCategorical(field: IDataFieldSchema, schema: IDatasetSchema): ScoredFieldCandidate {
  const lower = field.Name.toLowerCase();
  const hintNames = [
    schema.Hints?.DefaultChartCategoryField,
    schema.Hints?.DefaultPivotRowField,
    schema.Hints?.DefaultPivotColumnField,
    schema.Hints?.DefaultGroupByField,
    ...(schema.Hints?.RecommendedGroupByFields ?? []),
  ].filter((n): n is string => Boolean(n));
  const hintIdx = hintNames.findIndex((n) => n.toLowerCase() === lower);
  if (hintIdx >= 0) {
    return { Field: field, Score: HINT_BASE_SCORE - hintIdx * 10, Tier: 'hint', IsRecommended: true };
  }
  if (field.IsKey) return { Field: field, Score: -1000, Tier: 'penalized', IsRecommended: false };
  if (field.SemanticRole === 'title') return { Field: field, Score: -500, Tier: 'penalized', IsRecommended: false };
  if (PENALIZED_TEXT_PATTERNS.some((p) => lower.includes(p))) {
    return { Field: field, Score: -350, Tier: 'penalized', IsRecommended: false };
  }
  if (field.AllowedValues && field.AllowedValues.length > 0) {
    const bonus = CLASSIFICATION_PATTERNS.some((p) => lower.includes(p)) ? 40 : 0;
    return { Field: field, Score: ENUM_BASE_SCORE + bonus, Tier: 'enum', IsRecommended: true };
  }
  if (field.SemanticRole === 'status' || field.SemanticRole === 'category' || field.SemanticRole === 'priority' || field.SemanticRole === 'assignee') {
    return { Field: field, Score: ROLE_BASE_SCORE, Tier: 'enum', IsRecommended: true };
  }
  if (field.DataType === 'uuid') return { Field: field, Score: -450, Tier: 'penalized', IsRecommended: false };
  if (field.DataType === 'boolean') return { Field: field, Score: BOOLEAN_BASE_SCORE, Tier: 'boolean', IsRecommended: true };
  if (field.DataType === 'date' || field.DataType === 'datetime') {
    return { Field: field, Score: DATE_BASE_SCORE, Tier: 'date', IsRecommended: true };
  }
  if (field.DataType === 'number') return { Field: field, Score: -100, Tier: 'penalized', IsRecommended: false };
  const classBonus = CLASSIFICATION_PATTERNS.some((p) => lower.includes(p)) ? 120 : 0;
  const total = SHORT_TEXT_BASE_SCORE + classBonus;
  return { Field: field, Score: total, Tier: classBonus > 0 ? 'enum' : 'text', IsRecommended: total >= RECOMMENDED_THRESHOLD };
}

function scoreMeasure(field: IDataFieldSchema, schema: IDatasetSchema): ScoredFieldCandidate {
  const lower = field.Name.toLowerCase();
  if (
    schema.Hints?.DefaultChartMeasureField?.toLowerCase() === lower ||
    schema.Hints?.DefaultPivotMeasureField?.toLowerCase() === lower
  ) {
    return { Field: field, Score: HINT_BASE_SCORE, Tier: 'hint', IsRecommended: true };
  }
  if (field.IsKey || field.SemanticRole === 'latitude' || field.SemanticRole === 'longitude') {
    return { Field: field, Score: -500, Tier: 'penalized', IsRecommended: false };
  }
  let score = 100;
  if (field.SemanticRole === 'currency' || field.Format?.Kind === 'currency') score += 80;
  if (MEASURE_BOOST_PATTERNS.some((p) => lower.includes(p))) score += 120;
  if (MEASURE_PENALTY_PATTERNS.some((p) => lower === p || lower.endsWith(p))) score -= 180;
  return { Field: field, Score: score, Tier: score > 0 ? 'measure' : 'penalized', IsRecommended: score >= 100 };
}
