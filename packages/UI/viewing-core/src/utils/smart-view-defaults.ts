import { EntityFieldInfo, EntityInfo, IsDateOnlySQLType, UserInfo } from '@memberjunction/core';
import { SafeJSONParse } from '@memberjunction/global';

/**
 * Optional per-entity viewing hints read from `EntityInfo.Configuration` JSON under the
 * `viewing` key (zero SQL migrations required).
 */
export interface EntityViewingConfigHints {
  /** Preferred default Chart category / group-by field name. */
  DefaultChartGroupBy?: string;
  /** Preferred default Chart series breakdown field name. */
  DefaultChartSeries?: string;
  /** Preferred default Chart numeric measure field name. */
  DefaultChartMeasure?: string;
  /** Preferred default Pivot row grouping field name. */
  DefaultPivotRowField?: string;
  /** Preferred default Pivot column grouping field name. */
  DefaultPivotColumnField?: string;
  /** Preferred default Pivot numeric measure field name. */
  DefaultPivotMeasure?: string;
  /** Preferred default Kanban lane grouping field name. */
  DefaultKanbanGroupBy?: string;
  /** Ordered list of recommended low-cardinality group-by field names. */
  RecommendedGroupByFields?: string[];
}

/** Category ranking tier for a scored field candidate. */
export type FieldCandidateTier =
  | 'hint'
  | 'enum'
  | 'fk'
  | 'boolean'
  | 'date'
  | 'measure'
  | 'text'
  | 'penalized';

/**
 * Strongly typed field candidate annotated with its heuristic score and recommendation tier.
 */
export interface ScoredFieldCandidate {
  Field: EntityFieldInfo;
  Score: number;
  Tier: FieldCandidateTier;
  IsRecommended: boolean;
}

/**
 * Complete resolved smart defaults for Chart, Pivot, and Kanban views on an entity,
 * plus ranked categorical and numeric measure lists for filterable dropdown pickers.
 */
export interface SmartViewDefaultsResult {
  ChartCategoryField: string | null;
  ChartSeriesField: string | null;
  ChartMeasureField: string | null;
  PivotRowField: string | null;
  PivotColumnField: string | null;
  PivotMeasureField: string | null;
  KanbanGroupByField: string | null;
  RankedCategoricalFields: ScoredFieldCandidate[];
  RankedMeasureFields: ScoredFieldCandidate[];
}

interface RawEntityViewingHintsJson {
  defaultChartGroupBy?: string;
  defaultChartSeries?: string;
  defaultChartMeasure?: string;
  defaultPivotRowField?: string;
  defaultPivotColumnField?: string;
  defaultPivotMeasure?: string;
  defaultKanbanGroupBy?: string;
  recommendedGroupByFields?: string[];
  DefaultChartGroupBy?: string;
  DefaultChartSeries?: string;
  DefaultChartMeasure?: string;
  DefaultPivotRowField?: string;
  DefaultPivotColumnField?: string;
  DefaultPivotMeasure?: string;
  DefaultKanbanGroupBy?: string;
  RecommendedGroupByFields?: string[];
}

interface RawEntityConfigBag {
  viewing?: RawEntityViewingHintsJson;
  Viewing?: RawEntityViewingHintsJson;
}

const NUMERIC_SQL_TYPES = new Set([
  'int',
  'bigint',
  'smallint',
  'tinyint',
  'decimal',
  'numeric',
  'float',
  'real',
  'money',
  'smallmoney',
  'integer',
  'double precision',
]);

const CLASSIFICATION_NAME_PATTERNS = [
  'status',
  'state',
  'type',
  'category',
  'stage',
  'priority',
  'tier',
  'level',
  'kind',
  'role',
  'channel',
  'source',
  'region',
  'country',
  'department',
  'severity',
  'scope',
];

const PENALIZED_TEXT_NAME_PATTERNS = [
  'description',
  'notes',
  'summary',
  'body',
  'content',
  'html',
  'json',
  'config',
  'prompt',
  'sql',
  'url',
  'uri',
  'email',
  'phone',
  'address',
  'token',
  'hash',
  'secret',
  'password',
  'comment',
  'explanation',
];

const MEASURE_BOOST_PATTERNS = [
  'amount',
  'total',
  'revenue',
  'price',
  'cost',
  'budget',
  'value',
  'balance',
  'score',
  'count',
  'quantity',
  'qty',
  'hours',
  'duration',
  'rate',
  'percent',
  'margin',
  'profit',
  'weight',
  'size',
  'tokens',
];

const MEASURE_PENALTY_PATTERNS = [
  'sequence',
  'sortorder',
  'displayorder',
  'order',
  'year',
  'month',
  'day',
  'version',
  'port',
  'zip',
  'postal',
  'code',
  'length',
  'maxlength',
];

/** Score boost for explicitly configured viewing hints. */
const HINT_BASE_SCORE = 1000; // ensures explicit entity Configuration hints always outrank heuristics
/** Score for ValueList enum fields. */
const ENUM_BASE_SCORE = 500; // highest-priority heuristic tier (guaranteed low cardinality)
/** Score for FK display / related lookup fields. */
const FK_BASE_SCORE = 350; // second-priority heuristic tier (categorical parent grouping)
/** Score for boolean flag fields. */
const BOOLEAN_BASE_SCORE = 250; // third-priority heuristic tier (clean 2-bucket grouping)
/** Score for date/datetime fields. */
const DATE_BASE_SCORE = 150; // fourth-priority heuristic tier (bucketable time dimensions)
/** Score for short non-unique text fields. */
const SHORT_TEXT_BASE_SCORE = 50; // fallback tier when no enum/FK/boolean/date field exists
/** Threshold above which a field is considered a strong categorical recommendation. */
const RECOMMENDED_CATEGORICAL_THRESHOLD = 100; // enum, FK, boolean, date, or hinted fields
/** Maximum character length treated as short categorical text (longer columns are free-text). */
const SHORT_TEXT_MAX_LENGTH = 255; // standard VARCHAR categorical column upper bound

function isNumericSqlType(type: string | null | undefined): boolean {
  return NUMERIC_SQL_TYPES.has((type ?? '').trim().toLowerCase());
}

function isBooleanSqlType(type: string | null | undefined): boolean {
  const lower = (type ?? '').trim().toLowerCase();
  return lower === 'bit' || lower === 'boolean' || lower === 'bool';
}

function isDateSqlType(type: string | null | undefined): boolean {
  const lower = (type ?? '').trim().toLowerCase();
  return IsDateOnlySQLType(type) || lower.includes('date') || lower.includes('timestamp');
}

function isGuidSqlType(type: string | null | undefined): boolean {
  const lower = (type ?? '').trim().toLowerCase();
  return lower === 'uniqueidentifier' || lower === 'uuid';
}

function isLongTextField(field: EntityFieldInfo): boolean {
  const lowerType = (field.Type ?? '').trim().toLowerCase();
  if (lowerType === 'text' || lowerType === 'ntext' || lowerType === 'xml') {
    return true;
  }
  if (typeof field.Length === 'number') {
    return field.Length < 0 || field.Length > SHORT_TEXT_MAX_LENGTH;
  }
  return false;
}

function normalizeHintString(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Safely parses optional `viewing` hints from `EntityInfo.Configuration` (if present).
 */
export function ParseEntityViewingHints(
  entity: EntityInfo | null | undefined
): EntityViewingConfigHints | null {
  if (!entity) {
    return null;
  }
  const rawConfig = (entity as { Configuration?: unknown }).Configuration;
  if (!rawConfig) {
    return null;
  }
  let bag: RawEntityConfigBag | null = null;
  if (typeof rawConfig === 'string') {
    bag = SafeJSONParse<RawEntityConfigBag>(rawConfig, false);
  } else if (typeof rawConfig === 'object' && !Array.isArray(rawConfig)) {
    bag = rawConfig as RawEntityConfigBag;
  }
  const raw = bag?.viewing ?? bag?.Viewing;
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const recRaw = raw.recommendedGroupByFields ?? raw.RecommendedGroupByFields;
  const recommended = Array.isArray(recRaw)
    ? recRaw.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).map((s) => s.trim())
    : undefined;

  return {
    DefaultChartGroupBy: normalizeHintString(raw.defaultChartGroupBy ?? raw.DefaultChartGroupBy),
    DefaultChartSeries: normalizeHintString(raw.defaultChartSeries ?? raw.DefaultChartSeries),
    DefaultChartMeasure: normalizeHintString(raw.defaultChartMeasure ?? raw.DefaultChartMeasure),
    DefaultPivotRowField: normalizeHintString(raw.defaultPivotRowField ?? raw.DefaultPivotRowField),
    DefaultPivotColumnField: normalizeHintString(raw.defaultPivotColumnField ?? raw.DefaultPivotColumnField),
    DefaultPivotMeasure: normalizeHintString(raw.defaultPivotMeasure ?? raw.DefaultPivotMeasure),
    DefaultKanbanGroupBy: normalizeHintString(raw.defaultKanbanGroupBy ?? raw.DefaultKanbanGroupBy),
    RecommendedGroupByFields: recommended,
  };
}

function buildFkDisplayFieldNames(entity: EntityInfo): Set<string> {
  const displayNames = new Set<string>();
  const fkFieldNames = new Set<string>();
  for (const field of entity.Fields) {
    if (field.RelatedEntityID && !field.IsPrimaryKey) {
      fkFieldNames.add(field.Name.toLowerCase());
      if (field.Name.endsWith('ID') && field.Name.length > 2) {
        displayNames.add(field.Name.slice(0, -2).toLowerCase());
      }
      if (field.RelatedEntityNameFieldMap) {
        displayNames.add(field.RelatedEntityNameFieldMap.trim().toLowerCase());
      }
    }
  }
  return displayNames;
}

function hasVirtualDisplaySibling(field: EntityFieldInfo, entity: EntityInfo): boolean {
  if (!field.RelatedEntityID || !field.Name.endsWith('ID') || field.Name.length <= 2) {
    return false;
  }
  const baseLower = field.Name.slice(0, -2).toLowerCase();
  const explicitMapLower = field.RelatedEntityNameFieldMap?.trim().toLowerCase();
  return entity.Fields.some((other) => {
    if (other.Name === field.Name) {
      return false;
    }
    const lower = other.Name.toLowerCase();
    return lower === baseLower || (explicitMapLower != null && lower === explicitMapLower);
  });
}

/**
 * Scores a readable entity field for suitability as a categorical group-by dimension
 * (Chart X-axis/Series, Pivot Row/Column, Kanban Lane).
 *
 * Priority order:
 *  1. Entity `Configuration.viewing` hints
 *  2. Value-list enums (`ValueListType !== 'None'`)
 *  3. FK lookup display fields (`RelatedEntityID` / virtual display sibling)
 *  4. Booleans
 *  5. Date fields
 * Explicitly penalizes PKs, unique columns, NameField, raw GUIDs, Description, and max-length text.
 */
export function ScoreCategoricalField(
  field: EntityFieldInfo,
  entity: EntityInfo,
  hints?: EntityViewingConfigHints | null
): ScoredFieldCandidate {
  const lower = field.Name.trim().toLowerCase();
  const fkDisplaySet = buildFkDisplayFieldNames(entity);

  // Check explicit hints first
  const hintNames = [
    hints?.DefaultChartGroupBy,
    hints?.DefaultPivotRowField,
    hints?.DefaultPivotColumnField,
    hints?.DefaultKanbanGroupBy,
    ...(hints?.RecommendedGroupByFields ?? []),
  ].filter((n): n is string => Boolean(n));
  const hintIdx = hintNames.findIndex((n) => n.toLowerCase() === lower);
  if (hintIdx >= 0) {
    return {
      Field: field,
      Score: HINT_BASE_SCORE - hintIdx * 10,
      Tier: 'hint',
      IsRecommended: true,
    };
  }

  // Hard disqualifiers / high-cardinality penalties
  if (field.IsPrimaryKey) {
    return { Field: field, Score: -1000, Tier: 'penalized', IsRecommended: false };
  }
  if (field.IsUnique) {
    return { Field: field, Score: -600, Tier: 'penalized', IsRecommended: false };
  }
  if (field.IsNameField) {
    return { Field: field, Score: -500, Tier: 'penalized', IsRecommended: false };
  }
  if (isLongTextField(field)) {
    return { Field: field, Score: -400, Tier: 'penalized', IsRecommended: false };
  }
  if (PENALIZED_TEXT_NAME_PATTERNS.some((p) => lower.includes(p))) {
    return { Field: field, Score: -350, Tier: 'penalized', IsRecommended: false };
  }

  // (a) Value-list / enum fields
  const hasValueList =
    Boolean(field.ValueListType && field.ValueListType !== 'None') ||
    (Array.isArray(field.EntityFieldValues) && field.EntityFieldValues.length > 0);
  if (hasValueList) {
    const classBonus = CLASSIFICATION_NAME_PATTERNS.some((p) => lower.includes(p)) ? 40 : 0;
    const defaultInViewBonus = field.DefaultInView ? 15 : 0;
    return {
      Field: field,
      Score: ENUM_BASE_SCORE + classBonus + defaultInViewBonus,
      Tier: 'enum',
      IsRecommended: true,
    };
  }

  // (b) FK lookup display fields (prefer human-readable virtual display column over raw GUID FK ID)
  if (field.IsVirtual && fkDisplaySet.has(lower)) {
    const defaultInViewBonus = field.DefaultInView ? 25 : 0;
    const classBonus = CLASSIFICATION_NAME_PATTERNS.some((p) => lower.includes(p)) ? 20 : 0;
    return {
      Field: field,
      Score: FK_BASE_SCORE + 30 + defaultInViewBonus + classBonus,
      Tier: 'fk',
      IsRecommended: true,
    };
  }
  if (field.RelatedEntityID) {
    if (hasVirtualDisplaySibling(field, entity)) {
      // Prefer the readable sibling over raw GUID ID
      return { Field: field, Score: -420, Tier: 'penalized', IsRecommended: false };
    }
    const defaultInViewBonus = field.DefaultInView ? 15 : 0;
    return {
      Field: field,
      Score: FK_BASE_SCORE + defaultInViewBonus,
      Tier: 'fk',
      IsRecommended: true,
    };
  }

  // Non-FK GUIDs are unique-like identifiers — penalize heavily
  if (isGuidSqlType(field.Type)) {
    return { Field: field, Score: -450, Tier: 'penalized', IsRecommended: false };
  }

  // (c) Booleans
  if (isBooleanSqlType(field.Type)) {
    const defaultInViewBonus = field.DefaultInView ? 15 : 0;
    return {
      Field: field,
      Score: BOOLEAN_BASE_SCORE + defaultInViewBonus,
      Tier: 'boolean',
      IsRecommended: true,
    };
  }

  // (d) Date/datetime fields
  if (isDateSqlType(field.Type)) {
    const defaultInViewBonus = field.DefaultInView ? 15 : 0;
    return {
      Field: field,
      Score: DATE_BASE_SCORE + defaultInViewBonus,
      Tier: 'date',
      IsRecommended: true,
    };
  }

  // Numeric non-ID columns are poor categorical dimensions compared to enums/FKs/booleans/dates
  if (isNumericSqlType(field.Type)) {
    return { Field: field, Score: -100, Tier: 'penalized', IsRecommended: false };
  }

  // Short text field: boost if its name looks like a classification column
  const classBonus = CLASSIFICATION_NAME_PATTERNS.some((p) => lower.includes(p)) ? 120 : 0;
  const defaultInViewBonus = field.DefaultInView ? 15 : 0;
  const total = SHORT_TEXT_BASE_SCORE + classBonus + defaultInViewBonus;
  return {
    Field: field,
    Score: total,
    Tier: classBonus > 0 ? 'enum' : 'text',
    IsRecommended: total >= RECOMMENDED_CATEGORICAL_THRESHOLD,
  };
}

/**
 * Scores a numeric entity field for suitability as an aggregation measure (Sum / Avg / Min / Max).
 * Penalizes PKs, FKs, Sequence/Order/Code/Year fields and boosts currency/amount/total/score/count fields.
 */
export function ScoreMeasureField(
  field: EntityFieldInfo,
  _entity: EntityInfo,
  hints?: EntityViewingConfigHints | null
): ScoredFieldCandidate {
  const lower = field.Name.trim().toLowerCase();
  if (!isNumericSqlType(field.Type)) {
    return { Field: field, Score: -1000, Tier: 'penalized', IsRecommended: false };
  }

  if (
    (hints?.DefaultChartMeasure && hints.DefaultChartMeasure.toLowerCase() === lower) ||
    (hints?.DefaultPivotMeasure && hints.DefaultPivotMeasure.toLowerCase() === lower)
  ) {
    return { Field: field, Score: HINT_BASE_SCORE, Tier: 'hint', IsRecommended: true };
  }

  if (field.IsPrimaryKey || field.IsUnique || field.RelatedEntityID || lower.endsWith('id')) {
    return { Field: field, Score: -500, Tier: 'penalized', IsRecommended: false };
  }

  let score = 100;
  const lowerType = (field.Type ?? '').trim().toLowerCase();
  if (lowerType === 'money' || lowerType === 'smallmoney' || lowerType === 'decimal' || lowerType === 'numeric') {
    score += 80;
  }
  if (MEASURE_BOOST_PATTERNS.some((p) => lower.includes(p))) {
    score += 120;
  }
  if (MEASURE_PENALTY_PATTERNS.some((p) => lower === p || lower.endsWith(p))) {
    score -= 180;
  }
  if (field.DefaultInView) {
    score += 20;
  }

  return {
    Field: field,
    Score: score,
    Tier: score > 0 ? 'measure' : 'penalized',
    IsRecommended: score >= 100,
  };
}

function resolveFieldByNameCaseInsensitive(
  fields: readonly EntityFieldInfo[],
  name: string | undefined
): string | null {
  if (!name) {
    return null;
  }
  const lower = name.trim().toLowerCase();
  const match = fields.find((f) => f.Name.toLowerCase() === lower);
  return match?.Name ?? null;
}

/**
 * Resolves smart default Chart, Pivot, and Kanban columns for an entity — consulting optional
 * `EntityInfo.Configuration.viewing` hints first, then falling back to FLS-safe heuristic ranking.
 */
export function ResolveSmartViewDefaults(
  entity: EntityInfo | null | undefined,
  user?: UserInfo
): SmartViewDefaultsResult {
  if (!entity) {
    return {
      ChartCategoryField: null,
      ChartSeriesField: null,
      ChartMeasureField: null,
      PivotRowField: null,
      PivotColumnField: null,
      PivotMeasureField: null,
      KanbanGroupByField: null,
      RankedCategoricalFields: [],
      RankedMeasureFields: [],
    };
  }

  const denied = user && entity.EffectiveReadFieldSecurityApplies
    ? new Set(Array.from(entity.GetEffectiveDeniedReadFields(user)).map((n) => n.trim().toLowerCase()))
    : new Set<string>();

  const readable = entity.Fields.filter(
    (f) =>
      !f.IsBinaryFieldType &&
      !f.Name.startsWith('__mj_') &&
      !denied.has(f.Name.trim().toLowerCase())
  );

  const hints = ParseEntityViewingHints(entity);

  const rankedCategorical = readable
    .filter((f) => !f.IsPrimaryKey)
    .map((f) => ScoreCategoricalField(f, entity, hints))
    .sort((a, b) => {
      if (b.Score !== a.Score) {
        return b.Score - a.Score;
      }
      return (a.Field.Sequence ?? 0) - (b.Field.Sequence ?? 0);
    });

  const rankedMeasures = readable
    .filter((f) => isNumericSqlType(f.Type))
    .map((f) => ScoreMeasureField(f, entity, hints))
    .sort((a, b) => {
      if (b.Score !== a.Score) {
        return b.Score - a.Score;
      }
      return (a.Field.Sequence ?? 0) - (b.Field.Sequence ?? 0);
    });

  const bestCat1 = rankedCategorical[0]?.Field.Name ?? null;
  const bestCat2 =
    rankedCategorical.find(
      (c) => c.Field.Name !== bestCat1 && c.Score >= 0
    )?.Field.Name ??
    rankedCategorical.find((c) => c.Field.Name !== bestCat1)?.Field.Name ??
    null;

  const bestMeasure = rankedMeasures.find((m) => m.Score > 0)?.Field.Name ?? null;

  const chartCategoryField =
    resolveFieldByNameCaseInsensitive(readable, hints?.DefaultChartGroupBy) ?? bestCat1;
  const chartSeriesField =
    resolveFieldByNameCaseInsensitive(readable, hints?.DefaultChartSeries) ?? null;
  const chartMeasureField =
    resolveFieldByNameCaseInsensitive(readable, hints?.DefaultChartMeasure) ?? bestMeasure;

  const pivotRowField =
    resolveFieldByNameCaseInsensitive(readable, hints?.DefaultPivotRowField) ?? bestCat1;
  const pivotColumnField =
    resolveFieldByNameCaseInsensitive(readable, hints?.DefaultPivotColumnField) ??
    (bestCat2 && bestCat2 !== pivotRowField
      ? bestCat2
      : rankedCategorical.find((c) => c.Field.Name !== pivotRowField && c.Score >= 0)?.Field.Name ?? null);
  const pivotMeasureField =
    resolveFieldByNameCaseInsensitive(readable, hints?.DefaultPivotMeasure) ?? bestMeasure;

  const kanbanGroupByField =
    resolveFieldByNameCaseInsensitive(readable, hints?.DefaultKanbanGroupBy) ??
    rankedCategorical.find((c) => c.Tier === 'hint' || c.Tier === 'enum' || c.Tier === 'fk' || c.Tier === 'boolean')
      ?.Field.Name ??
    bestCat1;

  return {
    ChartCategoryField: chartCategoryField,
    ChartSeriesField: chartSeriesField,
    ChartMeasureField: chartMeasureField,
    PivotRowField: pivotRowField,
    PivotColumnField: pivotColumnField,
    PivotMeasureField: pivotMeasureField,
    KanbanGroupByField: kanbanGroupByField,
    RankedCategoricalFields: rankedCategorical,
    RankedMeasureFields: rankedMeasures,
  };
}
