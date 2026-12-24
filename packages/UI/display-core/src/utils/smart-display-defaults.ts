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
import type { BuiltInViewTypeName } from '../types/display-config.js';
import { BARE_DATE_PATTERN } from './date-utils.js';
import {
  ComputeSampleMaxAbs,
  InferDateBoundRole,
  InferPercentScaleFromSamples,
  IsCurrencyFieldName,
  IsNonGroupedIntegerFieldName,
  IsPercentFieldName,
  TokenizeFieldName,
} from './field-name-tokens.util.js';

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
  TagCloudField: string | null;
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
  const tokens = TokenizeFieldName(fieldName);
  if (dataType === 'number') {
    if (lower === 'lat' || lower === 'latitude' || lower.endsWith('_lat') || lower.endsWith('latitude')) return 'latitude';
    if (lower === 'lng' || lower === 'lon' || lower === 'long' || lower === 'longitude' || lower.endsWith('_lng') || lower.endsWith('longitude')) return 'longitude';
    if (tokens.includes('progress') || lower.includes('percentcomplete') || lower === 'pct') return 'progress';
    if (tokens.includes('effort') || tokens.includes('hours')) return 'effort';
    if (IsCurrencyFieldName(fieldName)) return 'currency';
  }
  if (dataType === 'date' || dataType === 'datetime') {
    if (lower.includes('baselinestart') || lower.includes('baseline_start')) return 'baseline-start';
    if (lower.includes('baselineend') || lower.includes('baseline_end')) return 'baseline-end';
    const boundRole = InferDateBoundRole(fieldName);
    if (boundRole) return boundRole;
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

function inferFormatFromSamples(
  fieldName: string,
  dataType: DataFieldType,
  isKey: boolean,
  semanticRole: DataFieldSemanticRole | undefined,
  values: readonly unknown[],
): { Format?: IDataFieldSchema['Format'] } {
  if (dataType !== 'number' || isKey) return {};
  if (semanticRole === 'currency') {
    return { Format: { Kind: 'currency', CurrencyCode: 'USD', Decimals: 2 } };
  }
  const sampleMaxAbs = ComputeSampleMaxAbs(values);
  if (semanticRole === 'progress' || IsPercentFieldName(fieldName, { SampleMaxAbs: sampleMaxAbs })) {
    return { Format: { Kind: 'percent', Decimals: 1, Scale: InferPercentScaleFromSamples(values) } };
  }
  const numericVals = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  const allIntegers = numericVals.length > 0 && numericVals.every((n) => Number.isInteger(n));
  if (fieldName.trim().toLowerCase() === 'total' && numericVals.length > 0 && !allIntegers) {
    return { Format: { Kind: 'currency', CurrencyCode: 'USD', Decimals: 2 } };
  }
  if (allIntegers && IsNonGroupedIntegerFieldName(fieldName)) {
    return { Format: { Kind: 'integer', UseGrouping: false } };
  }
  return {};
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
    ...inferFormatFromSamples(fieldName, dataType, isKey, semanticRole, records.map((r) => r[fieldName])),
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

interface FieldSampleStats {
  NonNullCount: number;
  DistinctCount: number;
  UuidCount: number;
  FillRate: number;
  AvgTextLength: number;
}

const MAX_SAMPLE_ROWS = 250; // Caps sample scan cost while remaining statistically representative
const LOW_CARDINALITY_MAX = 20; // Maximum distinct buckets for clean Chart/Pivot/Kanban grouping
const HIGH_UNIQUENESS_RATIO = 0.85; // Ratio above which a column is treated as unique/identifier-like
const MIN_TAG_CLOUD_DISTINCT = 3; // Minimum distinct terms for a meaningful Tag Cloud
const MIN_TITLE_FILL_RATE = 0.75; // Minimum non-null ratio required for default TitleField
const MAX_TAG_AVG_LENGTH = 90; // Avoids long SQL/JSON text blobs in Tag Cloud
const TITLE_FIELD_PRIORITY = [
  "name", "title", "displayname", "label", "description", "subject", "summary", "script",
];

function computeFieldSampleStats(
  fields: readonly IDataFieldSchema[],
  sampleRecords: readonly DisplayRecord[] | null | undefined,
): Map<string, FieldSampleStats> {
  const stats = new Map<string, FieldSampleStats>();
  if (!sampleRecords || sampleRecords.length === 0) return stats;
  const limit = Math.min(sampleRecords.length, MAX_SAMPLE_ROWS);
  for (const field of fields) {
    let nonNull = 0;
    let uuidCount = 0;
    let totalLen = 0;
    const distinct = new Set<string>();
    for (let i = 0; i < limit; i++) {
      const rec = sampleRecords[i];
      if (!rec) continue;
      const val = rec[field.Name];
      if (val === null || val === undefined) continue;
      const str = String(val).trim();
      if (!str) continue;
      nonNull++;
      totalLen += str.length;
      if (UUID_RE.test(str)) uuidCount++;
      distinct.add(str.toLowerCase());
    }
    stats.set(field.Name.toLowerCase(), {
      NonNullCount: nonNull,
      DistinctCount: distinct.size,
      UuidCount: uuidCount,
      FillRate: limit > 0 ? nonNull / limit : 0,
      AvgTextLength: nonNull > 0 ? totalLen / nonNull : 0,
    });
  }
  return stats;
}

function isUuidLikeField(field: IDataFieldSchema, stat: FieldSampleStats | undefined): boolean {
  if (field.DataType === "uuid") return true;
  if (stat && stat.NonNullCount > 0 && stat.UuidCount / stat.NonNullCount >= 0.5) return true;
  return false;
}

function findReadableDisplaySibling(
  field: IDataFieldSchema,
  readableByLower: ReadonlyMap<string, IDataFieldSchema>,
  stats: ReadonlyMap<string, FieldSampleStats>,
): IDataFieldSchema | null {
  if (field.DisplayValueField) {
    const explicit = readableByLower.get(field.DisplayValueField.trim().toLowerCase());
    if (explicit && !isUuidLikeField(explicit, stats.get(explicit.Name.toLowerCase()))) {
      return explicit;
    }
  }
  const lower = field.Name.toLowerCase();
  if (lower.endsWith("id") && lower.length > 2) {
    const stem = lower.slice(0, -2).replace(/_$/, "");
    for (const candidate of [stem, stem + "name", stem + "_name", stem + "title"]) {
      const match = readableByLower.get(candidate);
      if (match && match.Name !== field.Name && !isUuidLikeField(match, stats.get(match.Name.toLowerCase()))) {
        return match;
      }
    }
  }
  return null;
}

function resolveSmartTitleField(
  schema: IDatasetSchema,
  readable: readonly IDataFieldSchema[],
  readableByLower: ReadonlyMap<string, IDataFieldSchema>,
  stats: ReadonlyMap<string, FieldSampleStats>,
  sampleCount: number,
): string | null {
  const isViableTitle = (field: IDataFieldSchema | undefined): boolean => {
    if (!field || field.IsKey) return false;
    const st = stats.get(field.Name.toLowerCase());
    if (isUuidLikeField(field, st)) return false;
    if (field.DataType !== "string") return false;
    if (sampleCount >= 3 && st && st.FillRate < MIN_TITLE_FILL_RATE) return false;
    return true;
  };

  const candidates: Array<IDataFieldSchema | undefined> = [];
  if (schema.Hints?.DefaultTitleField) candidates.push(readableByLower.get(schema.Hints.DefaultTitleField.toLowerCase()));
  if (schema.TitleField) candidates.push(readableByLower.get(schema.TitleField.toLowerCase()));
  for (const f of readable) {
    if (f.SemanticRole === "title") candidates.push(f);
  }
  for (const key of TITLE_FIELD_PRIORITY) {
    for (const f of readable) {
      const lower = f.Name.toLowerCase();
      if (lower === key || lower.endsWith("_" + key) || lower.endsWith(key)) {
        candidates.push(f);
      }
    }
  }
  for (const f of readable) {
    if (f.DataType === "string" && !f.IsKey && !PENALIZED_TEXT_PATTERNS.some((p) => f.Name.toLowerCase().includes(p))) {
      candidates.push(f);
    }
  }
  for (const cand of candidates) {
    if (isViableTitle(cand)) return cand!.Name;
  }
  // Fallback ignoring fill rate if all string columns are sparse
  for (const cand of candidates) {
    if (cand && !cand.IsKey && cand.DataType === "string" && !isUuidLikeField(cand, stats.get(cand.Name.toLowerCase()))) {
      return cand.Name;
    }
  }
  return schema.TitleField ?? null;
}

function resolveSmartTagCloudField(
  readable: readonly IDataFieldSchema[],
  stats: ReadonlyMap<string, FieldSampleStats>,
  rankedCategorical: readonly ScoredFieldCandidate[],
  sampleCount: number,
): string | null {
  const isGoodTagField = (field: IDataFieldSchema): boolean => {
    if (field.IsKey || field.DataType !== "string") return false;
    const lower = field.Name.toLowerCase();
    if (["sql", "html", "json", "config", "hash", "token", "secret", "password", "url", "email"].some((p) => lower.includes(p))) {
      return false;
    }
    const st = stats.get(lower);
    if (isUuidLikeField(field, st)) return false;
    if (sampleCount >= 3 && st) {
      if (st.DistinctCount < MIN_TAG_CLOUD_DISTINCT) return false;
      if (st.AvgTextLength > MAX_TAG_AVG_LENGTH) return false;
    }
    return true;
  };

  const tagged = readable.find((f) => f.SemanticRole === "tags" && isGoodTagField(f));
  if (tagged) return tagged.Name;

  for (const c of rankedCategorical) {
    if (c.Score >= 0 && isGoodTagField(c.Field)) return c.Field.Name;
  }

  for (const kw of ["category", "type", "status", "description", "name", "title", "label", "tags", "keywords"]) {
    const match = readable.find((f) => f.Name.toLowerCase().includes(kw) && isGoodTagField(f));
    if (match) return match.Name;
  }

  const anyMulti = readable.find((f) => isGoodTagField(f));
  if (anyMulti) return anyMulti.Name;
  return readable.find((f) => f.DataType === "string" && !f.IsKey)?.Name ?? null;
}

/**
 * Resolves smart default fields across all analytical and structural display modalities
 * from a pure {@link IDatasetSchema} and optional live sample records.
 */
export function ResolveSmartDisplayDefaults(
  schema: IDatasetSchema | null | undefined,
  deniedFields?: ReadonlySet<string> | null,
  sampleRecords?: readonly DisplayRecord[] | null,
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
    TagCloudField: null,
    RankedCategoricalFields: [],
    RankedMeasureFields: [],
  };
  if (!schema || schema.Fields.length === 0) return empty;

  const denied = new Set(Array.from(deniedFields ?? []).map((f) => f.trim().toLowerCase()));
  const readable = schema.Fields.filter(
    (f) => f.DataType !== "binary" && !f.Name.startsWith("__mj_") && !denied.has(f.Name.toLowerCase()),
  );
  const readableByLower = new Map<string, IDataFieldSchema>();
  for (const f of readable) readableByLower.set(f.Name.toLowerCase(), f);

  const stats = computeFieldSampleStats(readable, sampleRecords);
  const sampleCount = sampleRecords?.length ?? 0;
  const hints = schema.Hints;

  const byName = (name?: string | null): string | null => {
    if (!name) return null;
    const hit = readableByLower.get(name.trim().toLowerCase());
    if (!hit) return null;
    const sibling = findReadableDisplaySibling(hit, readableByLower, stats);
    return sibling ? sibling.Name : hit.Name;
  };
  const byRole = (role: DataFieldSemanticRole): string | null => {
    const hit = readable.find((f) => f.SemanticRole === role);
    if (!hit) return null;
    if (role === "category" || role === "status" || role === "assignee") {
      const sibling = findReadableDisplaySibling(hit, readableByLower, stats);
      if (sibling) return sibling.Name;
    }
    return hit.Name;
  };

  const rankedCategorical = readable
    .filter((f) => !f.IsKey)
    .map((f) => scoreCategorical(f, schema, readableByLower, stats, sampleCount))
    .sort((a, b) => b.Score - a.Score || (a.Field.Sequence ?? 0) - (b.Field.Sequence ?? 0));

  const rankedMeasures = readable
    .filter((f) => f.DataType === "number" && !f.IsKey)
    .map((f) => scoreMeasure(f, schema))
    .sort((a, b) => b.Score - a.Score || (a.Field.Sequence ?? 0) - (b.Field.Sequence ?? 0));

  const dateFields = readable.filter((f) => f.DataType === "date" || f.DataType === "datetime");
  const startDateField =
    byName(hints?.DefaultStartDateField) ??
    byRole("start-date") ??
    dateFields[0]?.Name ??
    null;
  const endDateField =
    byName(hints?.DefaultEndDateField) ??
    byRole("end-date") ??
    dateFields.find((f) => f.Name !== startDateField)?.Name ??
    null;

  const bestCat1 = rankedCategorical.find((c) => c.Score >= 0)?.Field.Name ?? null;
  const bestCat2 = rankedCategorical.find((c) => c.Field.Name !== bestCat1 && c.Score >= 0)?.Field.Name ?? null;
  const bestMeasure = rankedMeasures.find((m) => m.Score >= 100)?.Field.Name ?? null;

  const pivotRowField = byName(hints?.DefaultPivotRowField) ?? bestCat1;
  const pivotColumnField =
    byName(hints?.DefaultPivotColumnField) ??
    (bestCat2 && bestCat2 !== pivotRowField
      ? bestCat2
      : rankedCategorical.find((c) => c.Field.Name !== pivotRowField && c.Score >= 0)?.Field.Name ?? null);

  const titleField = resolveSmartTitleField(schema, readable, readableByLower, stats, sampleCount);
  const tagCloudField = resolveSmartTagCloudField(readable, stats, rankedCategorical, sampleCount);

  return {
    ChartCategoryField: byName(hints?.DefaultChartCategoryField) ?? bestCat1,
    ChartSeriesField: byName(hints?.DefaultChartSeriesField) ?? null,
    ChartMeasureField: byName(hints?.DefaultChartMeasureField) ?? bestMeasure,
    PivotRowField: pivotRowField,
    PivotColumnField: pivotColumnField,
    PivotMeasureField: byName(hints?.DefaultPivotMeasureField) ?? bestMeasure,
    KanbanGroupByField:
      byName(hints?.DefaultGroupByField) ??
      rankedCategorical.find((c) => (c.Tier === "hint" || c.Tier === "enum" || c.Tier === "boolean") && c.Score >= 0)?.Field.Name ??
      bestCat1,
    StartDateField: startDateField,
    EndDateField: endDateField,
    BaselineStartField: byRole("baseline-start"),
    BaselineEndField: byRole("baseline-end"),
    ProgressField: byRole("progress"),
    ParentKeyField: byName(hints?.DefaultParentKeyField) ?? byRole("parent-key"),
    DependencyKeyField: byName(hints?.DefaultDependencyKeyField) ?? byRole("dependency-key"),
    SourceKeyField: byName(hints?.DefaultSourceKeyField) ?? byRole("source-key"),
    TargetKeyField: byName(hints?.DefaultTargetKeyField) ?? byRole("target-key"),
    LatitudeField: byName(hints?.DefaultLatitudeField) ?? byRole("latitude"),
    LongitudeField: byName(hints?.DefaultLongitudeField) ?? byRole("longitude"),
    AssigneeField: byRole("assignee"),
    TitleField: titleField,
    TagCloudField: tagCloudField,
    RankedCategoricalFields: rankedCategorical,
    RankedMeasureFields: rankedMeasures,
  };
}

/**
 * Canonical L0 smart-default config builder shared by Angular (`<mj-data-viewer>`) and React
 * (`@memberjunction/react-display-showcase`). Populates ONLY unset/empty modality config fields
 * so persisted user view configs are always preserved verbatim.
 */
export function BuildSmartDisplayConfigForModality(
  modality: BuiltInViewTypeName,
  schema: IDatasetSchema | null | undefined,
  records?: readonly DisplayRecord[] | null,
  existingConfig?: Record<string, unknown> | null,
  deniedFields?: ReadonlySet<string> | null,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...(existingConfig ?? {}) };
  if (!schema || schema.Fields.length === 0) return next;
  const defaults = ResolveSmartDisplayDefaults(schema, deniedFields, records);
  const validFields = new Set(
    schema.Fields.filter((f) => !deniedFields?.has(f.Name.toLowerCase())).map((f) => f.Name.toLowerCase()),
  );
  const isValidField = (val: unknown): val is string =>
    typeof val === "string" && val.trim().length > 0 && validFields.has(val.trim().toLowerCase());
  const validOrNull = (val: unknown): string | null => (isValidField(val) ? val : null);
  const firstReadable =
    schema.Fields.find(
      (f) => !f.IsKey && !f.Name.startsWith("__mj_") && f.DataType !== "binary" && !deniedFields?.has(f.Name.toLowerCase()),
    )?.Name ??
    schema.Fields[0]?.Name ??
    "ID";

  switch (modality) {
    case "Pivot": {
      const existingRows = Array.isArray(next["rowFields"])
        ? (next["rowFields"] as unknown[]).filter(isValidField)
        : [];
      const existingCols = Array.isArray(next["columnFields"])
        ? (next["columnFields"] as unknown[]).filter(isValidField)
        : [];
      const existingVals = Array.isArray(next["values"])
        ? (next["values"] as Array<{ field?: unknown; op?: unknown }>).filter((v) => v && isValidField(v.field))
        : [];
      next["rowFields"] =
        existingRows.length > 0 ? existingRows : defaults.PivotRowField ? [defaults.PivotRowField] : [];
      if (existingCols.length > 0) {
        next["columnFields"] = existingCols;
      } else if (defaults.PivotColumnField) {
        const rowSet = new Set((next["rowFields"] as string[]).map((f) => f.toLowerCase()));
        next["columnFields"] = !rowSet.has(defaults.PivotColumnField.toLowerCase()) ? [defaults.PivotColumnField] : [];
      } else {
        next["columnFields"] = [];
      }
      if (existingVals.length > 0) {
        next["values"] = existingVals;
      } else {
        next["values"] = defaults.PivotMeasureField
          ? [{ field: defaults.PivotMeasureField, op: "sum" }]
          : [{ field: defaults.TitleField ?? firstReadable, op: "count" }];
      }
      if (!next["cellVisualization"] && !next["heatmapMode"]) {
        next["cellVisualization"] = "heatmap";
      }
      return next;
    }
    case "Kanban": {
      next["groupByField"] = validOrNull(next["groupByField"]) ?? defaults.KanbanGroupByField ?? null;
      next["titleField"] = validOrNull(next["titleField"]) ?? defaults.TitleField ?? null;
      if (next["subtitleField"] !== undefined && !isValidField(next["subtitleField"])) {
        next["subtitleField"] = null;
      }
      return next;
    }
    case "Chart": {
      next["categoryField"] = validOrNull(next["categoryField"]) ?? defaults.ChartCategoryField ?? null;
      next["valueField"] = validOrNull(next["valueField"]) ?? defaults.ChartMeasureField ?? null;
      if (next["seriesField"] !== undefined && !isValidField(next["seriesField"])) {
        next["seriesField"] = null;
      }
      if (!next["op"]) {
        next["op"] = next["valueField"] ? "sum" : "count";
      }
      if (!next["chartType"]) {
        next["chartType"] = "bar";
      }
      return next;
    }
    case "TagCloud": {
      next["fieldName"] = validOrNull(next["fieldName"]) ?? defaults.TagCloudField ?? null;
      if (next["maxTags"] === undefined) next["maxTags"] = 32;
      if (next["minFrequency"] === undefined) next["minFrequency"] = 1;
      return next;
    }
    case "Cards": {
      next["titleField"] = validOrNull(next["titleField"]) ?? defaults.TitleField ?? null;
      next["badgeField"] = validOrNull(next["badgeField"]) ?? defaults.KanbanGroupByField ?? null;
      next["metricField"] = validOrNull(next["metricField"]) ?? defaults.ChartMeasureField ?? null;
      if (next["subtitleField"] !== undefined && !isValidField(next["subtitleField"])) {
        next["subtitleField"] = null;
      }
      if (next["descriptionField"] !== undefined && !isValidField(next["descriptionField"])) {
        next["descriptionField"] = null;
      }
      if (next["groupByField"] !== undefined && !isValidField(next["groupByField"])) {
        next["groupByField"] = null;
      }
      return next;
    }
    case "Timeline": {
      const existingDate = validOrNull(next["dateFieldName"]) ?? validOrNull(next["dateField"]);
      next["dateFieldName"] = existingDate ?? defaults.StartDateField ?? null;
      next["titleField"] = validOrNull(next["titleField"]) ?? defaults.TitleField ?? null;
      return next;
    }
    case "Gantt": {
      next["startDateField"] = validOrNull(next["startDateField"]) ?? validOrNull(next["startField"]) ?? defaults.StartDateField ?? null;
      next["endDateField"] = validOrNull(next["endDateField"]) ?? validOrNull(next["endField"]) ?? defaults.EndDateField ?? null;
      next["titleField"] = validOrNull(next["titleField"]) ?? defaults.TitleField ?? null;
      next["parentField"] = validOrNull(next["parentField"]) ?? defaults.ParentKeyField ?? null;
      next["dependencyField"] = validOrNull(next["dependencyField"]) ?? defaults.DependencyKeyField ?? null;
      next["progressField"] = validOrNull(next["progressField"]) ?? defaults.ProgressField ?? null;
      return next;
    }
    case "Calendar": {
      next["startFieldName"] = validOrNull(next["startFieldName"]) ?? defaults.StartDateField ?? null;
      next["endFieldName"] = validOrNull(next["endFieldName"]) ?? defaults.EndDateField ?? null;
      next["titleField"] = validOrNull(next["titleField"]) ?? defaults.TitleField ?? null;
      next["colorByField"] = validOrNull(next["colorByField"]) ?? defaults.KanbanGroupByField ?? null;
      return next;
    }
    case "Map": {
      next["latitudeField"] = validOrNull(next["latitudeField"]) ?? defaults.LatitudeField ?? null;
      next["longitudeField"] = validOrNull(next["longitudeField"]) ?? defaults.LongitudeField ?? null;
      next["labelField"] = validOrNull(next["labelField"]) ?? defaults.TitleField ?? null;
      next["colorByField"] = validOrNull(next["colorByField"]) ?? defaults.KanbanGroupByField ?? null;
      return next;
    }
    case "Graph": {
      next["sourceField"] = validOrNull(next["sourceField"]) ?? defaults.SourceKeyField ?? null;
      next["targetField"] = validOrNull(next["targetField"]) ?? defaults.TargetKeyField ?? null;
      next["nodeLabelField"] = validOrNull(next["nodeLabelField"]) ?? defaults.TitleField ?? null;
      next["nodeCategoryField"] = validOrNull(next["nodeCategoryField"]) ?? defaults.KanbanGroupByField ?? null;
      return next;
    }
    case "Hierarchy": {
      next["parentField"] = validOrNull(next["parentField"]) ?? defaults.ParentKeyField ?? null;
      next["nameField"] = validOrNull(next["nameField"]) ?? defaults.TitleField ?? null;
      next["colorField"] = validOrNull(next["colorField"]) ?? defaults.KanbanGroupByField ?? null;
      return next;
    }
    default:
      return next;
  }
}

function scoreCategorical(
  field: IDataFieldSchema,
  schema: IDatasetSchema,
  readableByLower: ReadonlyMap<string, IDataFieldSchema>,
  stats: ReadonlyMap<string, FieldSampleStats>,
  sampleCount: number,
): ScoredFieldCandidate {
  const lower = field.Name.toLowerCase();
  const st = stats.get(lower);

  // Never pick raw UUID/FK ID column when a human-readable sibling exists or values are UUIDs
  if (field.IsKey) return { Field: field, Score: -1000, Tier: "penalized", IsRecommended: false };
  if (isUuidLikeField(field, st)) return { Field: field, Score: -500, Tier: "penalized", IsRecommended: false };
  if (findReadableDisplaySibling(field, readableByLower, stats)) {
    return { Field: field, Score: -480, Tier: "penalized", IsRecommended: false };
  }

  // Evaluate live sample cardinality when sample records are available
  let cardinalityDelta = 0;
  if (sampleCount >= 3 && st) {
    if (st.NonNullCount === 0 || st.DistinctCount <= 1) {
      return { Field: field, Score: -450, Tier: "penalized", IsRecommended: false };
    }
    if (st.NonNullCount >= 5 && st.DistinctCount / st.NonNullCount >= HIGH_UNIQUENESS_RATIO) {
      return { Field: field, Score: -380, Tier: "penalized", IsRecommended: false };
    }
    if (st.DistinctCount >= 3 && st.DistinctCount <= 12 && st.DistinctCount < st.NonNullCount) {
      cardinalityDelta = 420;
    } else if (st.DistinctCount >= 2 && st.DistinctCount <= LOW_CARDINALITY_MAX && st.DistinctCount < st.NonNullCount) {
      cardinalityDelta = 220;
    }
  }

  const hintNames = [
    schema.Hints?.DefaultChartCategoryField,
    schema.Hints?.DefaultPivotRowField,
    schema.Hints?.DefaultPivotColumnField,
    schema.Hints?.DefaultGroupByField,
    ...(schema.Hints?.RecommendedGroupByFields ?? []),
  ].filter((n): n is string => Boolean(n));
  const hintIdx = hintNames.findIndex((n) => n.toLowerCase() === lower);
  if (hintIdx >= 0) {
    return { Field: field, Score: HINT_BASE_SCORE - hintIdx * 10 + cardinalityDelta, Tier: "hint", IsRecommended: true };
  }
  if (field.SemanticRole === "title") return { Field: field, Score: -500, Tier: "penalized", IsRecommended: false };
  if (PENALIZED_TEXT_PATTERNS.some((p) => lower.includes(p))) {
    return { Field: field, Score: -350, Tier: "penalized", IsRecommended: false };
  }
  if (field.AllowedValues && field.AllowedValues.length > 0) {
    const bonus = CLASSIFICATION_PATTERNS.some((p) => lower.includes(p)) ? 40 : 0;
    return { Field: field, Score: ENUM_BASE_SCORE + bonus + cardinalityDelta, Tier: "enum", IsRecommended: true };
  }
  if (field.SemanticRole === "status" || field.SemanticRole === "category" || field.SemanticRole === "priority" || field.SemanticRole === "assignee") {
    return { Field: field, Score: ROLE_BASE_SCORE + cardinalityDelta, Tier: "enum", IsRecommended: true };
  }
  if (field.DataType === "boolean") return { Field: field, Score: BOOLEAN_BASE_SCORE + cardinalityDelta, Tier: "boolean", IsRecommended: true };
  if (field.DataType === "date" || field.DataType === "datetime") {
    return { Field: field, Score: DATE_BASE_SCORE, Tier: "date", IsRecommended: true };
  }
  if (field.DataType === "number") return { Field: field, Score: -100, Tier: "penalized", IsRecommended: false };
  const classBonus = CLASSIFICATION_PATTERNS.some((p) => lower.includes(p)) ? 140 : 0;
  const total = SHORT_TEXT_BASE_SCORE + classBonus + cardinalityDelta;
  return { Field: field, Score: total, Tier: classBonus > 0 || cardinalityDelta > 0 ? "enum" : "text", IsRecommended: total >= RECOMMENDED_THRESHOLD };
}

function scoreMeasure(field: IDataFieldSchema, schema: IDatasetSchema): ScoredFieldCandidate {
  const lower = field.Name.toLowerCase();
  if (
    schema.Hints?.DefaultChartMeasureField?.toLowerCase() === lower ||
    schema.Hints?.DefaultPivotMeasureField?.toLowerCase() === lower
  ) {
    return { Field: field, Score: HINT_BASE_SCORE, Tier: "hint", IsRecommended: true };
  }
  if (field.IsKey || field.SemanticRole === "latitude" || field.SemanticRole === "longitude") {
    return { Field: field, Score: -500, Tier: "penalized", IsRecommended: false };
  }
  if (field.Capabilities?.Aggregatable === false) {
    return { Field: field, Score: -500, Tier: "penalized", IsRecommended: false };
  }
  let score = 100;
  if (field.SemanticRole === "currency" || field.Format?.Kind === "currency") score += 80;
  if (MEASURE_BOOST_PATTERNS.some((p) => lower.includes(p))) score += 120;
  if (IsNonGroupedIntegerFieldName(field.Name) || MEASURE_PENALTY_PATTERNS.some((p) => lower === p || lower.endsWith(p))) score -= 180;
  return { Field: field, Score: score, Tier: score > 0 ? "measure" : "penalized", IsRecommended: score >= 100 };
}
