/**
 * L2 Bidirectional Drilldown Discovery Engine (`DiscoverDrilldownTargets` & `ResolveAccessibleQueryDetailConfig`).
 *
 * Produces ranked, permission-filtered drilldown targets across:
 * - `RelatedViews` (all inbound relationships for every `DatasetEntityAnchor` + G2 dimension-matched Entity Views)
 * - `RelatedQueries` (accessible parameterized queries via `QueryEngine`, filtered by `UserCanRun` & approval status,
 *   pre-populating row-field, date-bucket, and `parent-param` pass-through bindings with match explanations)
 * - `FormContributions` (registered `BaseFormPanel` & metadata contributions for every `DatasetEntityAnchor`)
 */

import {
  RunView,
  type EntityInfo,
  type IMetadataProvider,
  type QueryInfo,
  type QueryParameterInfo,
  type UserInfo,
} from '@memberjunction/core';
import {
  QueryEngine,
  type MJQueryEntity,
  type MJQueryEntityExtended,
} from '@memberjunction/core-entities';
import {
  NormalizeBuiltInViewTypeName,
  type BuiltInViewTypeName,
  type DisplayRecord,
  type GridDetailFormContributionPanelConfig,
  type GridDetailQueryParamBinding,
  type GridDetailRelatedQueryPanelConfig,
  type GridDetailRelatedViewPanelConfig,
  type GridDetailRowFilterBinding,
  type IDatasetSchema,
  type IDisplayConfiguration,
} from '@memberjunction/display-core';
import { EscapeSQLString, IndexByUUID, MJGlobal, UUIDSet, UUIDsEqual, type UUIDMap } from '@memberjunction/global';
import {
  BaseFormDetailContributionDriver,
  FORM_DETAIL_CONTRIBUTION_DRIVER_KEY,
  type FormDetailContributionDescriptor,
} from '../contracts/form-detail-contribution.contracts.js';
import { ViewTypeRegistryCore } from '../registry/view-type-registry.core.js';
import {
  DiscoverInboundRelationships,
  type InboundRelationshipDescriptor,
  type InboundRelationshipKindBadge,
} from '../relationships/inbound-relationships.js';
import { IsMJDatasetSchema, type IMJDatasetSchema } from '../schema/mj-dataset-schema.js';
import {
  AnalyzeDatasetGrain,
  type DatasetEntityAnchor,
  type DatasetGrainAnalysis,
  type DimensionFieldDescriptor,
} from './dataset-grain.analyzer.js';
import { GetIncludeNonApprovedDrilldownQueries } from './drilldown-preferences.helper.js';
import type { TargetQueryParameterMeta } from './target-binding.compiler.js';

/** Lightweight parameter summary exposed for Query picker & visual binding mapper UIs. */
export interface DrilldownQueryParamSummary extends TargetQueryParameterMeta {
  readonly Description?: string | null;
}

/** Accessible saved query entry exposed in the manual Related Query picker. */
export interface AccessibleDrilldownQueryOption {
  readonly QueryID: string;
  readonly QueryName: string;
  readonly CategoryName?: string | null;
  readonly Status: MJQueryEntity['Status'];
  readonly Description?: string | null;
  readonly ViewTypeName: BuiltInViewTypeName;
  readonly Parameters: readonly DrilldownQueryParamSummary[];
}

/** Ranked recommended Related Entity View target. */
export interface RecommendedRelatedViewTarget {
  readonly Key: string;
  readonly RelatedEntityName: string;
  readonly RelatedEntityID: string;
  readonly DisplayLabel: string;
  readonly AnchorEntityName?: string;
  readonly AnchorKeyField?: string;
  readonly KindBadge: InboundRelationshipKindBadge | 'Dimension Filter';
  readonly MatchReason: string;
  readonly Score: number;
  readonly SuggestedPanel: GridDetailRelatedViewPanelConfig;
  readonly InboundRelationship?: InboundRelationshipDescriptor;
}

/** Ranked recommended Parameterized Query target with auto-wired parameter bindings. */
export interface RecommendedRelatedQueryTarget {
  readonly Key: string;
  readonly QueryID: string;
  readonly QueryName: string;
  readonly CategoryName?: string | null;
  readonly Status: MJQueryEntity['Status'];
  readonly Description?: string | null;
  readonly ViewTypeName: BuiltInViewTypeName;
  readonly MatchReason: string;
  readonly Score: number;
  readonly SuggestedBindings: readonly GridDetailQueryParamBinding[];
  readonly SuggestedPanel: GridDetailRelatedQueryPanelConfig;
  readonly ParameterCount: number;
  readonly UnboundRequiredCount: number;
}

/** Recommended Form Contribution target anchored to an entity column on the source dataset. */
export interface RecommendedFormContributionTarget {
  readonly Key: string;
  readonly AnchorEntityName: string;
  readonly AnchorKeyField: string;
  readonly Descriptor: FormDetailContributionDescriptor;
  readonly SuggestedPanel: GridDetailFormContributionPanelConfig;
}

/** Complete ranked drilldown catalog produced by {@link DiscoverDrilldownTargets}. */
export interface DrilldownDiscoveryResult {
  readonly Grain: DatasetGrainAnalysis;
  readonly RelatedViews: readonly RecommendedRelatedViewTarget[];
  readonly RelatedQueries: readonly RecommendedRelatedQueryTarget[];
  readonly FormContributions: readonly RecommendedFormContributionTarget[];
  readonly AccessibleQueries: readonly AccessibleDrilldownQueryOption[];
}

/** Optional parent parameter hint when the source schema is a Query. */
export interface ParentQueryParamDescriptor {
  readonly Name: string;
  readonly Type?: QueryParameterInfo['Type'];
}

/** Options controlling {@link DiscoverDrilldownTargets}. */
export interface DiscoverDrilldownTargetsOptions {
  /** Override for the per-user `MJ.Drilldown.IncludeNonApprovedQueries` preference. */
  IncludeNonApprovedQueries?: boolean;
  /** Optional loaded sample rows enabling accurate uniqueness & date-bucket inference. */
  SampleRows?: readonly DisplayRecord[];
  /** Optional parent query parameter definitions (falls back to `sourceSchema.QueryInfo.Parameters`). */
  ParentQueryParameters?: readonly ParentQueryParamDescriptor[];
  /** Optional cap on recommended query suggestions returned in `RelatedQueries`. */
  MaxQuerySuggestions?: number;
}

/** Resolved runtime metadata for a saved query mounted inside a `related-query` detail panel. */
export interface ResolvedAccessibleQueryDetail {
  readonly QueryID: string;
  readonly QueryName: string;
  readonly Status: MJQueryEntity['Status'];
  readonly ViewTypeID: string | null;
  readonly ViewTypeName: BuiltInViewTypeName;
  readonly DisplayConfiguration: IDisplayConfiguration | null;
  readonly QueryInfo: QueryInfo | null;
  readonly Parameters: readonly DrilldownQueryParamSummary[];
}

const SCORE_PRIMARY_ANCHOR_MATCH = 55; // Strongest match: row entity PK/FK maps directly to target query ID parameter
const SCORE_DATE_BUCKET_PAIR_MATCH = 45; // Strong match: time-bucket column expands into StartDate/EndDate pair
const SCORE_DIMENSION_NAME_MATCH = 35; // Direct attribute/dimension column name match against target query parameter
const SCORE_PARENT_PARAM_PASSTHROUGH = 20; // Context pass-through from active parent query parameter
const SCORE_SHARED_ENTITY_BONUS = 15; // Target query references the same MJ entity in QueryEntities
const SCORE_UNBOUND_REQUIRED_PENALTY = 25; // Penalizes queries that still leave required parameters unbound
const DEFAULT_MAX_QUERY_SUGGESTIONS = 12; // Concise top-ranked recommendation list in property sheets

const START_DATE_PARAM_RE = /^(?:start|from|begin|min)(?:_?date|_?dt)?$/i;
const END_DATE_PARAM_RE = /^(?:end|to|through|until|max)(?:_?date|_?dt)?$/i;

function isEngineScopedToProvider(
  engine: { ProviderToUse?: IMetadataProvider | null; Loaded?: boolean } | null | undefined,
  provider: IMetadataProvider,
): boolean {
  if (!engine) return false;
  const engineProvider = engine.ProviderToUse;
  // Never reconfigure a process-wide singleton engine onto an arbitrary non-default provider.
  return Boolean(engineProvider && engineProvider === provider);
}

function parseDisplayStateJson(raw: string | null | undefined): IDisplayConfiguration | null {
  if (!raw || raw.trim().length === 0) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as IDisplayConfiguration;
    }
    return null;
  } catch {
    return null;
  }
}

function resolveViewTypeName(
  viewTypeId: string | null | undefined,
  provider: IMetadataProvider,
): BuiltInViewTypeName {
  if (!viewTypeId || viewTypeId.trim().length === 0) return 'Grid';
  const direct = NormalizeBuiltInViewTypeName(viewTypeId);
  if (direct) return direct;
  try {
    const registry = ViewTypeRegistryCore.Instance;
    if (registry && isEngineScopedToProvider(registry, provider)) {
      const vt = registry.ViewTypes.find((entry) => UUIDsEqual(entry.ID, viewTypeId));
      if (vt) {
        return (
          NormalizeBuiltInViewTypeName(vt.Name) ??
          NormalizeBuiltInViewTypeName(vt.DriverClass) ??
          'Grid'
        );
      }
    }
  } catch {
    // Registry may not be initialized in headless tests
  }
  return 'Grid';
}

function normalizeToken(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

function toSingularStem(entityName: string): string {
  const withoutPrefix = entityName.includes(':') ? entityName.split(':').pop() ?? entityName : entityName;
  const cleaned = normalizeToken(withoutPrefix);
  if (cleaned.endsWith('ies') && cleaned.length > 4) {
    return `${cleaned.slice(0, -3)}y`;
  }
  if (cleaned.endsWith('ses') && cleaned.length > 4) {
    return cleaned.slice(0, -2);
  }
  if (cleaned.endsWith('s') && cleaned.length > 3 && !cleaned.endsWith('ss')) {
    return cleaned.slice(0, -1);
  }
  return cleaned;
}

interface QueryCandidateLike {
  readonly ID: string;
  readonly Name: string;
  readonly CategoryName: string | null;
  readonly Status: MJQueryEntity['Status'];
  readonly Description: string | null;
  readonly ViewTypeID: string | null;
  readonly DisplayState: string | null;
  readonly Parameters: readonly DrilldownQueryParamSummary[];
  readonly EntityIDs: readonly string[];
  readonly QueryInfo: QueryInfo | null;
  readonly CanRun: boolean;
}

function toParameterSummariesFromExtended(query: MJQueryEntityExtended): DrilldownQueryParamSummary[] {
  return (query.QueryParameters ?? []).map((p) => ({
    Name: p.Name,
    Type: p.Type,
    IsRequired: Boolean(p.IsRequired),
    DefaultValue: p.DefaultValue ?? null,
    Description: p.Description ?? null,
    IsServerSet: Boolean(p.IsServerSet),
  }));
}

function toParameterSummariesFromQueryInfo(query: QueryInfo): DrilldownQueryParamSummary[] {
  return (query.Parameters ?? []).map((p) => ({
    Name: p.Name,
    Type: p.Type,
    IsRequired: Boolean(p.IsRequired),
    DefaultValue: p.DefaultValue ?? null,
    Description: p.Description ?? null,
    IsServerSet: Boolean(p.IsServerSet),
  }));
}

async function collectQueryCandidates(
  provider: IMetadataProvider,
  user?: UserInfo | null,
): Promise<QueryCandidateLike[]> {
  const effectiveUser = user ?? provider.CurrentUser;
  const providerQueries = provider.Queries ?? [];
  const providerQueryById = IndexByUUID(providerQueries);

  // Prefer QueryEngine when scoped to the same provider
  try {
    const qe = QueryEngine.Instance;
    if (qe && isEngineScopedToProvider(qe, provider)) {
      if (!qe.Loaded && typeof qe.Config === 'function') {
        await qe.Config(false, effectiveUser, provider);
      }
      if (qe.Loaded && qe.Queries.length > 0) {
        return qe.Queries.map((q) => {
          const canRun = effectiveUser ? q.UserCanRun(effectiveUser).canRun : false;
          const matchingInfo = providerQueryById.Get(q.ID) ?? null;
          return {
            ID: q.ID,
            Name: q.Name,
            CategoryName: q.Category ?? null,
            Status: q.Status,
            Description: q.Description ?? null,
            ViewTypeID: q.ViewTypeID ?? null,
            DisplayState: q.DisplayState ?? null,
            Parameters: toParameterSummariesFromExtended(q),
            EntityIDs: (q.QueryEntities ?? []).map((qeRow) => qeRow.EntityID).filter(Boolean),
            QueryInfo: matchingInfo,
            CanRun: canRun,
          };
        });
      }
    }
  } catch {
    // Fall back to provider.Queries metadata when QueryEngine is unavailable in tests or alternate providers
  }

  return providerQueries.map((q) => ({
    ID: q.ID,
    Name: q.Name,
    CategoryName: q.Category ?? null,
    Status: q.Status,
    Description: q.Description ?? null,
    ViewTypeID: null,
    DisplayState: null,
    Parameters: toParameterSummariesFromQueryInfo(q),
    EntityIDs: (q.Entities ?? []).map((e) => e.EntityID).filter(Boolean),
    QueryInfo: q,
    CanRun: effectiveUser ? q.UserCanRun(effectiveUser) : false,
  }));
}

function findEntityByAnchor(
  anchor: DatasetEntityAnchor,
  provider: IMetadataProvider,
  entityById: UUIDMap<EntityInfo>,
): EntityInfo | undefined {
  if (anchor.EntityID) {
    const byId = entityById.Get(anchor.EntityID);
    if (byId) return byId;
  }
  return provider.EntityByName(anchor.EntityName);
}

function discoverRelatedViewsForGrain(
  sourceSchema: IMJDatasetSchema | IDatasetSchema,
  grain: DatasetGrainAnalysis,
  provider: IMetadataProvider,
  user?: UserInfo | null,
): RecommendedRelatedViewTarget[] {
  const results: RecommendedRelatedViewTarget[] = [];
  const seenKeys = new Set<string>();
  const isEntitySource = IsMJDatasetSchema(sourceSchema) && sourceSchema.SourceKind === 'entity';
  const entityById = IndexByUUID(provider.Entities ?? []);

  // 1. Inbound relationships for every Entity Anchor (G1a & G1b)
  for (let anchorIdx = 0; anchorIdx < grain.Anchors.length; anchorIdx++) {
    const anchor = grain.Anchors[anchorIdx]!;
    const entityInfo = findEntityByAnchor(anchor, provider, entityById);
    if (!entityInfo) continue;

    const inbound = DiscoverInboundRelationships(entityInfo, provider, user);
    for (const rel of inbound) {
      const dedupeKey = `${anchor.KeyField.toLowerCase()}::${rel.Key}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);

      const panelId = `rv-${normalizeToken(rel.RelatedEntityName)}-${normalizeToken(rel.ForeignKeyField || 'rel')}`;
      const suggestedPanel: GridDetailRelatedViewPanelConfig = {
        id: panelId,
        type: 'related-view',
        title: rel.DisplayLabel,
        relatedEntityName: rel.RelatedEntityName,
        foreignKeyField: rel.ForeignKeyField,
        ...(rel.ForeignKeyFields ? { foreignKeyFields: rel.ForeignKeyFields } : {}),
        parentKeyField: isEntitySource && anchorIdx === 0 ? rel.ParentKeyField : anchor.KeyField,
        relationshipKind: rel.Kind,
        ...(rel.JoinView ? { joinView: rel.JoinView } : {}),
        ...(rel.JoinEntityJoinField ? { joinEntityJoinField: rel.JoinEntityJoinField } : {}),
        ...(rel.JoinEntityInverseJoinField ? { joinEntityInverseJoinField: rel.JoinEntityInverseJoinField } : {}),
        ...(rel.EntityIDFieldName ? { entityIdField: rel.EntityIDFieldName } : {}),
        ...(rel.ParentEntityID ? { parentEntityId: rel.ParentEntityID } : {}),
        ...(rel.DefaultSavedViewID ? { savedViewId: rel.DefaultSavedViewID } : {}),
        viewType: rel.DefaultSavedViewID ? 'inherit' : 'Grid',
        showOpenFullButton: true,
      };

      results.push({
        Key: dedupeKey,
        RelatedEntityName: rel.RelatedEntityName,
        RelatedEntityID: rel.RelatedEntityID,
        DisplayLabel: grain.Anchors.length > 1 ? `${rel.DisplayLabel} (via ${anchor.KeyDisplayName})` : rel.DisplayLabel,
        AnchorEntityName: anchor.EntityName,
        AnchorKeyField: anchor.KeyField,
        KindBadge: rel.KindBadge,
        MatchReason: `${anchor.KeyField} → ${rel.RelatedEntityName}.${rel.ForeignKeyField}`,
        Score: anchor.Kind === 'primary-key' ? 90 : 75,
        SuggestedPanel: suggestedPanel,
        InboundRelationship: rel,
      });
    }
  }

  // 2. Dimension-matched Entity Views for G2 (no PK anchor covering that entity)
  const anchoredEntityIds = new UUIDSet(grain.Anchors.map((a) => a.EntityID).filter((id): id is string => Boolean(id)));
  const dimsByEntity = new Map<string, { Entity: EntityInfo; Dims: DimensionFieldDescriptor[] }>();

  for (const dim of grain.Dimensions) {
    if (dim.IsComputed) continue;
    const entity = dim.SourceEntityID
      ? entityById.Get(dim.SourceEntityID)
      : dim.SourceEntityName
        ? provider.EntityByName(dim.SourceEntityName)
        : undefined;
    if (!entity || anchoredEntityIds.Has(entity.ID)) continue;
    if (user && !entity.GetUserPermisions(user).CanRead) continue;

    const bucketKey = entity.ID.toLowerCase();
    const existing = dimsByEntity.get(bucketKey) ?? { Entity: entity, Dims: [] };
    existing.Dims.push(dim);
    dimsByEntity.set(bucketKey, existing);
  }

  for (const { Entity, Dims } of dimsByEntity.values()) {
    const filterBindings: GridDetailRowFilterBinding[] = Dims
      .filter((d) => Boolean(d.SourceFieldName))
      .map((d): GridDetailRowFilterBinding => ({
        targetField: d.SourceFieldName!,
        op: d.DetectedDateBucket ? 'date-bucket' : 'eq',
        source: 'row-field',
        parentField: d.FieldName,
        ...(d.DetectedDateBucket ? { dateGranularity: d.DetectedDateBucket } : {}),
        matchNullAsIsNull: true,
        provenance: d.DetectedDateBucket ? 'date-bucket-range' : 'exact-attribute',
      }));
    if (filterBindings.length === 0) continue;

    const key = `dim::${Entity.ID.toLowerCase()}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    results.push({
      Key: key,
      RelatedEntityName: Entity.Name,
      RelatedEntityID: Entity.ID,
      DisplayLabel: Entity.DisplayNameOrName || Entity.Name,
      KindBadge: 'Dimension Filter',
      MatchReason: `Filters ${Entity.Name} by ${filterBindings.map((b) => b.targetField).join(', ')}`,
      Score: 65,
      SuggestedPanel: {
        id: `rv-dim-${normalizeToken(Entity.Name)}`,
        type: 'related-view',
        title: Entity.DisplayNameOrName || Entity.Name,
        relatedEntityName: Entity.Name,
        foreignKeyField: '',
        filterBindings,
        viewType: 'Grid',
        showOpenFullButton: true,
      },
    });
  }

  return results.sort((a, b) => b.Score - a.Score || a.DisplayLabel.localeCompare(b.DisplayLabel));
}

function scoreAndBindQueryCandidate(
  candidate: QueryCandidateLike,
  sourceSchema: IMJDatasetSchema | IDatasetSchema,
  grain: DatasetGrainAnalysis,
  parentParams: readonly ParentQueryParamDescriptor[],
  provider: IMetadataProvider,
): RecommendedRelatedQueryTarget | null {
  const bindableParams = candidate.Parameters.filter((p) => !p.IsServerSet);
  if (bindableParams.length === 0) {
    return null;
  }

  const candidateEntitySet = new UUIDSet(candidate.EntityIDs);
  const sourceEntityIds = new UUIDSet([
    ...grain.Anchors.map((a) => a.EntityID).filter((id): id is string => Boolean(id)),
    ...grain.Dimensions.map((d) => d.SourceEntityID).filter((id): id is string => Boolean(id)),
  ]);

  let sharedEntityCount = 0;
  for (const id of sourceEntityIds) {
    if (candidateEntitySet.Has(id)) sharedEntityCount++;
  }

  const bindings: GridDetailQueryParamBinding[] = [];
  const boundParamLower = new Set<string>();
  const reasons: string[] = [];
  let score = sharedEntityCount > 0 ? SCORE_SHARED_ENTITY_BONUS : 0;

  // 1. Match Entity Anchors -> ID parameters
  for (const anchor of grain.Anchors) {
    const stem = toSingularStem(anchor.EntityName);
    const keyNorm = normalizeToken(anchor.KeyField);
    for (const param of bindableParams) {
      const pLower = param.Name.toLowerCase();
      if (boundParamLower.has(pLower)) continue;
      const pNorm = normalizeToken(param.Name);
      const matchesAnchor =
        pNorm === keyNorm ||
        pNorm === `${stem}id` ||
        (anchor.EntityID && candidateEntitySet.Has(anchor.EntityID) && (pNorm === 'id' || pNorm === 'recordid' || pNorm === 'entityid'));
      if (matchesAnchor) {
        boundParamLower.add(pLower);
        bindings.push({
          parameterName: param.Name,
          source: 'row-field',
          parentField: anchor.KeyField,
          transform: param.Type === 'array' ? 'as-array' : 'identity',
          required: Boolean(param.IsRequired),
        });
        score += SCORE_PRIMARY_ANCHOR_MATCH;
        reasons.push(`${anchor.KeyField} → @${param.Name}`);
      }
    }
  }

  // 2. Match Date-Bucket Dimensions -> StartDate / EndDate parameter pairs
  const dateDims = grain.Dimensions.filter((d) => Boolean(d.DetectedDateBucket));
  if (dateDims.length > 0) {
    const primaryDateDim = dateDims[0]!;
    for (const param of bindableParams) {
      const pLower = param.Name.toLowerCase();
      if (boundParamLower.has(pLower)) continue;
      if (START_DATE_PARAM_RE.test(param.Name)) {
        boundParamLower.add(pLower);
        bindings.push({
          parameterName: param.Name,
          source: 'row-field',
          parentField: primaryDateDim.FieldName,
          transform: 'date-bucket-start',
          dateGranularity: primaryDateDim.DetectedDateBucket!,
          required: Boolean(param.IsRequired),
        });
        score += SCORE_DATE_BUCKET_PAIR_MATCH;
        reasons.push(`${primaryDateDim.FieldName} → @${param.Name}`);
      } else if (END_DATE_PARAM_RE.test(param.Name)) {
        boundParamLower.add(pLower);
        bindings.push({
          parameterName: param.Name,
          source: 'row-field',
          parentField: primaryDateDim.FieldName,
          transform: 'date-bucket-end-exclusive',
          dateGranularity: primaryDateDim.DetectedDateBucket!,
          required: Boolean(param.IsRequired),
        });
        score += SCORE_DATE_BUCKET_PAIR_MATCH;
        reasons.push(`${primaryDateDim.FieldName} → @${param.Name}`);
      }
    }
  }

  // 3. Match Dimension / Output columns by normalized name
  for (const dim of grain.Dimensions) {
    const dimNorm = normalizeToken(dim.FieldName);
    const srcFieldNorm = dim.SourceFieldName ? normalizeToken(dim.SourceFieldName) : '';
    for (const param of bindableParams) {
      const pLower = param.Name.toLowerCase();
      if (boundParamLower.has(pLower)) continue;
      const pNorm = normalizeToken(param.Name);
      if (pNorm === dimNorm || (srcFieldNorm && pNorm === srcFieldNorm)) {
        boundParamLower.add(pLower);
        bindings.push({
          parameterName: param.Name,
          source: 'row-field',
          parentField: dim.FieldName,
          transform: param.Type === 'array' ? 'as-array' : 'identity',
          required: Boolean(param.IsRequired),
        });
        score += SCORE_DIMENSION_NAME_MATCH;
        reasons.push(`${dim.FieldName} → @${param.Name}`);
      }
    }
  }

  // 4. Match parent-param pass-through when source is a Query
  if (IsMJDatasetSchema(sourceSchema) && sourceSchema.SourceKind === 'query') {
    for (const parentParam of parentParams) {
      const ppNorm = normalizeToken(parentParam.Name);
      for (const param of bindableParams) {
        const pLower = param.Name.toLowerCase();
        if (boundParamLower.has(pLower)) continue;
        if (normalizeToken(param.Name) === ppNorm) {
          boundParamLower.add(pLower);
          bindings.push({
            parameterName: param.Name,
            source: 'parent-param',
            parentParam: parentParam.Name,
            transform: param.Type === 'array' ? 'as-array' : 'identity',
            required: Boolean(param.IsRequired),
          });
          score += SCORE_PARENT_PARAM_PASSTHROUGH;
          reasons.push(`Passes @${parentParam.Name}`);
        }
      }
    }
  }

  if (bindings.length === 0) {
    return null;
  }

  const unboundRequiredCount = bindableParams.filter(
    (p) => p.IsRequired && !p.DefaultValue && !boundParamLower.has(p.Name.toLowerCase()),
  ).length;
  score -= unboundRequiredCount * SCORE_UNBOUND_REQUIRED_PENALTY;

  const viewTypeName = resolveViewTypeName(candidate.ViewTypeID, provider);
  const suggestedPanel: GridDetailRelatedQueryPanelConfig = {
    id: `rq-${normalizeToken(candidate.Name)}`,
    type: 'related-query',
    title: candidate.Name,
    queryId: candidate.ID,
    queryName: candidate.Name,
    parameterBindings: bindings,
    viewType: 'inherit',
    showOpenFullButton: true,
  };

  return {
    Key: `query::${candidate.ID.toLowerCase()}`,
    QueryID: candidate.ID,
    QueryName: candidate.Name,
    CategoryName: candidate.CategoryName,
    Status: candidate.Status,
    Description: candidate.Description,
    ViewTypeName: viewTypeName,
    MatchReason: reasons.slice(0, 3).join(' · '),
    Score: score,
    SuggestedBindings: bindings,
    SuggestedPanel: suggestedPanel,
    ParameterCount: bindableParams.length,
    UnboundRequiredCount: unboundRequiredCount,
  };
}

async function discoverFormContributionsForGrain(
  sourceSchema: IMJDatasetSchema | IDatasetSchema,
  grain: DatasetGrainAnalysis,
  provider: IMetadataProvider,
  user?: UserInfo | null,
): Promise<RecommendedFormContributionTarget[]> {
  if (grain.Anchors.length === 0) return [];
  let driver: BaseFormDetailContributionDriver | null = null;
  try {
    driver = MJGlobal.Instance.ClassFactory.CreateInstance<BaseFormDetailContributionDriver>(
      BaseFormDetailContributionDriver,
      FORM_DETAIL_CONTRIBUTION_DRIVER_KEY,
    );
  } catch {
    driver = null;
  }
  if (!driver) return [];

  const isEntitySource = IsMJDatasetSchema(sourceSchema) && sourceSchema.SourceKind === 'entity';
  const out: RecommendedFormContributionTarget[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < grain.Anchors.length; i++) {
    const anchor = grain.Anchors[i]!;
    try {
      const list = await driver.ListContributionsForEntity(anchor.EntityName, provider, user ?? provider.CurrentUser);
      for (const desc of list) {
        if (!desc.DetailEligible) continue;
        const key = `${anchor.EntityName.toLowerCase()}::${anchor.KeyField.toLowerCase()}::${desc.ContributionKey}`;
        if (seen.has(key)) continue;
        seen.add(key);

        const needsExplicitAnchor = !isEntitySource || i > 0;
        const suggestedPanel: GridDetailFormContributionPanelConfig = {
          id: `fc-${normalizeToken(desc.ContributionKey)}`,
          type: 'form-contribution',
          title: desc.Title,
          contributionKey: desc.ContributionKey,
          ...(desc.RegistrationKey ? { registrationKey: desc.RegistrationKey } : {}),
          ...(desc.RowId ? { rowId: desc.RowId } : {}),
          source: desc.Source,
          showChrome: false,
          ...(needsExplicitAnchor
            ? { entityAnchor: { entityName: anchor.EntityName, keyField: anchor.KeyField } }
            : {}),
        };

        out.push({
          Key: key,
          AnchorEntityName: anchor.EntityName,
          AnchorKeyField: anchor.KeyField,
          Descriptor: desc,
          SuggestedPanel: suggestedPanel,
        });
      }
    } catch {
      // Skip failing anchor without blocking remaining anchors
    }
  }
  return out;
}

/**
 * Discovers ranked, permission-filtered drilldown targets (Related Views, Parameterized Queries,
 * and Form Contributions) for any Entity View or Saved Query schema.
 */
export async function DiscoverDrilldownTargets(
  sourceSchema: IMJDatasetSchema | IDatasetSchema | null | undefined,
  provider: IMetadataProvider | null | undefined,
  user?: UserInfo | null,
  options?: DiscoverDrilldownTargetsOptions,
): Promise<DrilldownDiscoveryResult> {
  const grain = AnalyzeDatasetGrain(sourceSchema, options?.SampleRows);
  if (!sourceSchema || !provider) {
    return {
      Grain: grain,
      RelatedViews: [],
      RelatedQueries: [],
      FormContributions: [],
      AccessibleQueries: [],
    };
  }

  const effectiveUser = user ?? provider.CurrentUser;
  const includeNonApproved =
    options?.IncludeNonApprovedQueries ?? GetIncludeNonApprovedDrilldownQueries();
  const sourceQueryId =
    IsMJDatasetSchema(sourceSchema) && sourceSchema.SourceKind === 'query'
      ? sourceSchema.QueryInfo?.ID ?? null
      : null;

  const parentParams: readonly ParentQueryParamDescriptor[] =
    options?.ParentQueryParameters ??
    (IsMJDatasetSchema(sourceSchema) && sourceSchema.QueryInfo?.Parameters
      ? sourceSchema.QueryInfo.Parameters
          .filter((p) => !p.IsServerSet)
          .map((p) => ({ Name: p.Name, Type: p.Type }))
      : []);

  const [candidates, formContributions] = await Promise.all([
    collectQueryCandidates(provider, effectiveUser),
    discoverFormContributionsForGrain(sourceSchema, grain, provider, effectiveUser),
  ]);

  const accessibleCandidates = candidates.filter((c) => {
    if (!c.CanRun) return false;
    if (!includeNonApproved && c.Status !== 'Approved') return false;
    return true;
  });

  const accessibleQueries: AccessibleDrilldownQueryOption[] = accessibleCandidates
    .map((c) => ({
      QueryID: c.ID,
      QueryName: c.Name,
      CategoryName: c.CategoryName,
      Status: c.Status,
      Description: c.Description,
      ViewTypeName: resolveViewTypeName(c.ViewTypeID, provider),
      Parameters: c.Parameters.filter((p) => !p.IsServerSet),
    }))
    .sort((a, b) => a.QueryName.localeCompare(b.QueryName));

  const rankedQueries: RecommendedRelatedQueryTarget[] = [];
  for (const candidate of accessibleCandidates) {
    if (sourceQueryId && UUIDsEqual(candidate.ID, sourceQueryId) && candidate.Parameters.filter((p) => !p.IsServerSet).length === 0) {
      continue;
    }
    const scored = scoreAndBindQueryCandidate(candidate, sourceSchema, grain, parentParams, provider);
    if (scored && scored.Score > 0) {
      rankedQueries.push(scored);
    }
  }
  rankedQueries.sort((a, b) => b.Score - a.Score || a.QueryName.localeCompare(b.QueryName));

  const maxQueries = options?.MaxQuerySuggestions ?? DEFAULT_MAX_QUERY_SUGGESTIONS;
  const relatedViews = discoverRelatedViewsForGrain(sourceSchema, grain, provider, effectiveUser);

  return {
    Grain: grain,
    RelatedViews: relatedViews,
    RelatedQueries: rankedQueries.slice(0, Math.max(1, maxQueries)),
    FormContributions: formContributions,
    AccessibleQueries: accessibleQueries,
  };
}

/**
 * Resolves an accessible saved query by ID for `related-query` detail execution (enforcing
 * `UserCanRun`, per-provider scoping, `ViewTypeID` resolution, and `DisplayState` parsing).
 */
/** Optional overrides & diagnostic callback for {@link ResolveAccessibleQueryDetailConfig}. */
export interface ResolveAccessibleQueryDetailOptions {
  /** Overrides per-user `MJ.Drilldown.IncludeNonApprovedQueries` preference when explicitly set. */
  IncludeNonApprovedQueries?: boolean;
  /** Optional callback invoked when resolution fails closed so UI surfaces can render a specific blocked message. */
  OnBlocked?: (reason: 'not-approved' | 'unauthorized' | 'not-found', message: string) => void;
}

export async function ResolveAccessibleQueryDetailConfig(
  queryId: string,
  provider: IMetadataProvider | null | undefined,
  user?: UserInfo | null,
  options?: ResolveAccessibleQueryDetailOptions,
): Promise<ResolvedAccessibleQueryDetail | null> {
  const trimmedId = queryId?.trim();
  if (!trimmedId || !provider) {
    options?.OnBlocked?.('not-found', 'Related query is unavailable.');
    return null;
  }
  const effectiveUser = user ?? provider.CurrentUser;
  if (!effectiveUser) {
    options?.OnBlocked?.('unauthorized', 'User context is required to run this related query.');
    return null;
  }
  const includeNonApproved =
    options?.IncludeNonApprovedQueries ?? GetIncludeNonApprovedDrilldownQueries();
  const providerQueryInfo = (provider.Queries ?? []).find((q) => UUIDsEqual(q.ID, trimmedId)) ?? null;

  // 1. Try already-scoped QueryEngine first (never reconfigure process-wide singleton for another provider)
  try {
    const qe = QueryEngine.Instance;
    if (qe && isEngineScopedToProvider(qe, provider)) {
      if (!qe.Loaded && typeof qe.Config === 'function') {
        await qe.Config(false, effectiveUser, provider);
      }
      const match = qe.Queries.find((q) => UUIDsEqual(q.ID, trimmedId));
      if (match) {
        if (!match.UserCanRun(effectiveUser).canRun) {
          options?.OnBlocked?.('unauthorized', `You do not have permission to run query "${match.Name}".`);
          return null;
        }
        if (match.Status !== 'Approved' && !includeNonApproved) {
          options?.OnBlocked?.(
            'not-approved',
            `Query "${match.Name}" has status "${match.Status}". Enable "Include Draft/Pending Queries" in Drill-Down preferences to run non-approved queries.`,
          );
          return null;
        }
        return {
          QueryID: match.ID,
          QueryName: match.Name,
          Status: match.Status,
          ViewTypeID: match.ViewTypeID ?? null,
          ViewTypeName: resolveViewTypeName(match.ViewTypeID, provider),
          DisplayConfiguration: parseDisplayStateJson(match.DisplayState),
          QueryInfo: providerQueryInfo,
          Parameters: toParameterSummariesFromExtended(match),
        };
      }
    }
  } catch {
    // Fall through to provider metadata / RunView lookup
  }

  // 2. Fallback to provider.Queries + optional RunView metadata hydration
  if (providerQueryInfo) {
    if (!providerQueryInfo.UserCanRun(effectiveUser)) {
      options?.OnBlocked?.('unauthorized', `You do not have permission to run query "${providerQueryInfo.Name}".`);
      return null;
    }
    if (providerQueryInfo.Status !== 'Approved' && !includeNonApproved) {
      options?.OnBlocked?.(
        'not-approved',
        `Query "${providerQueryInfo.Name}" has status "${providerQueryInfo.Status}". Enable "Include Draft/Pending Queries" in Drill-Down preferences to run non-approved queries.`,
      );
      return null;
    }
    let viewTypeId: string | null = null;
    let displayState: string | null = null;
    try {
      const rv = RunView.FromMetadataProvider(provider);
      const res = await rv.RunView<Pick<MJQueryEntity, 'ID' | 'ViewTypeID' | 'DisplayState'>>({
        EntityName: 'MJ: Queries',
        ExtraFilter: {
          default: `[ID] = '${EscapeSQLString(trimmedId)}'`,
          sqlserver: `[ID] = '${EscapeSQLString(trimmedId)}'`,
          postgresql: `"ID" = '${EscapeSQLString(trimmedId)}'`,
        },
        Fields: ['ID', 'ViewTypeID', 'DisplayState'],
        MaxRows: 1,
        ResultType: 'simple',
      });
      const rec = res.Success ? res.Results?.[0] : undefined;
      if (rec) {
        viewTypeId = rec.ViewTypeID ?? null;
        displayState = rec.DisplayState ?? null;
      }
    } catch {
      // Non-fatal: continue with QueryInfo defaults
    }
    return {
      QueryID: providerQueryInfo.ID,
      QueryName: providerQueryInfo.Name,
      Status: providerQueryInfo.Status,
      ViewTypeID: viewTypeId,
      ViewTypeName: resolveViewTypeName(viewTypeId, provider),
      DisplayConfiguration: parseDisplayStateJson(displayState),
      QueryInfo: providerQueryInfo,
      Parameters: toParameterSummariesFromQueryInfo(providerQueryInfo),
    };
  }

  options?.OnBlocked?.('not-found', 'Related query is unavailable or could not be found.');
  return null;
}
