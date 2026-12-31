import {
  CompositeKey,
  EntityPermissionType,
  ReadRelationshipJoinFields,
  type EntityFieldInfo,
  type EntityInfo,
  type EntityRelationshipInfo,
  type IMetadataProvider,
  type PlatformSQL,
  type UserInfo,
} from '@memberjunction/core';
import {
  EscapeSqlFilterLiteral,
  FormatSqlFilterIdentifier,
  type DisplayRecord,
  type GridDetailRelationshipKind,
  type SqlFilterDialect,
} from '@memberjunction/display-core';
import { UUIDsEqual } from '@memberjunction/global';

const INSTANCE_CODE_COLUMN = '__mj_integration_InstanceCode';

/** Discovery channel that emitted an {@link InboundRelationshipDescriptor}. */
export type InboundRelationshipSource =
  | 'entity-relationship'
  | 'inbound-fk'
  | 'multi-fk-group'
  | 'polymorphic';

/** Concise badge displayed next to an inbound relationship option in UI pickers. */
export type InboundRelationshipKindBadge = '1:N' | 'Multi-FK (Any)' | 'M:N' | 'Polymorphic';

/**
 * Strongly typed descriptor for any inbound relationship pointing at a master entity,
 * discovered across all 4 channels: declared `EntityRelationships` (1:N + M:N),
 * physical/metadata inbound FKs, multi-FK OR groups, and polymorphic `EntityIDFieldName` links.
 */
export interface InboundRelationshipDescriptor {
  readonly Key: string;
  readonly Kind: GridDetailRelationshipKind;
  readonly Source: InboundRelationshipSource;
  readonly RelatedEntityName: string;
  readonly RelatedEntityID: string;
  readonly DisplayLabel: string;
  readonly KindBadge: InboundRelationshipKindBadge;
  readonly ForeignKeyField: string;
  readonly ForeignKeyFields?: readonly string[];
  readonly ParentKeyField?: string;
  readonly JoinView?: string;
  readonly JoinViewSchema?: string;
  readonly JoinEntityJoinField?: string;
  readonly JoinEntityInverseJoinField?: string;
  readonly EntityIDFieldName?: string;
  readonly ParentEntityID: string;
  readonly DefaultSavedViewID?: string;
  readonly Icon?: string;
}

function stripSqlBrackets(identifier: string | null | undefined): string {
  return (identifier ?? '').trim().replace(/^[\["]|[\]"]$/g, '');
}

function canReadEntity(entity: EntityInfo | null | undefined, user: UserInfo | null | undefined): boolean {
  if (!entity) {
    return false;
  }
  if (!user) {
    return false;
  }
  try {
    const perms = entity.GetUserPermisions(user);
    return perms?.CanRead === true;
  } catch {
    return false;
  }
}

function findJoinEntityByView(
  joinView: string,
  provider: IMetadataProvider,
): EntityInfo | undefined {
  const trimmed = joinView.trim();
  const dotIdx = trimmed.indexOf('.');
  const rawSchema = dotIdx >= 0 ? trimmed.slice(0, dotIdx).replace(/^[\["]|[\]"]$/g, '').toLowerCase() : null;
  const rawView = (dotIdx >= 0 ? trimmed.slice(dotIdx + 1) : trimmed).replace(/^[\["]|[\]"]$/g, '').toLowerCase();
  return (provider.Entities ?? []).find((e) => {
    const baseMatch = e.BaseView?.trim().toLowerCase() === rawView;
    if (!baseMatch) return false;
    if (rawSchema && e.SchemaName?.trim().toLowerCase() !== rawSchema) return false;
    return true;
  });
}

function resolveSinglePrimaryKeyName(entity: EntityInfo | null | undefined): string | null {
  const pks = entity?.PrimaryKeys ?? [];
  if (pks.length !== 1) {
    return null;
  }
  const name = pks[0]?.Name?.trim();
  return name && name.length > 0 ? name : null;
}

/**
 * Checks whether `entity` has active Row-Level Security or Field-Level Security read restrictions
 * for `user`, matching MJServer's `ClientClauseScreen` subquery guard so M:N subqueries are
 * hidden in discovery and blocked cleanly client-side before hitting the server.
 */
export function IsEntityRestrictedForClientSubquery(
  entity: EntityInfo | null | undefined,
  user: UserInfo | null | undefined,
): { readonly Restricted: boolean; readonly Reason?: string } {
  if (!entity || !user) {
    return { Restricted: true, Reason: 'Entity metadata and user context are required.' };
  }
  try {
    const rlsFilters = typeof entity.GetUserRowLevelSecurityInfo === 'function'
      ? entity.GetUserRowLevelSecurityInfo(user, EntityPermissionType.Read)
      : [];
    if (Array.isArray(rlsFilters) && rlsFilters.length > 0) {
      return {
        Restricted: true,
        Reason: `Many-to-many join entity "${entity.Name}" is governed by row-level security and cannot be queried via a client subquery.`,
      };
    }
    const deniedFields = typeof entity.GetEffectiveDeniedReadFields === 'function'
      ? entity.GetEffectiveDeniedReadFields(user)
      : null;
    if (deniedFields && deniedFields.size > 0) {
      return {
        Restricted: true,
        Reason: `Many-to-many join entity "${entity.Name}" has field-level security restrictions and cannot be queried via a client subquery.`,
      };
    }
  } catch {
    return {
      Restricted: true,
      Reason: `Unable to verify row-level and field-level security for join entity "${entity.Name}".`,
    };
  }
  return { Restricted: false };
}

function resolveFieldLabel(targetEntity: EntityInfo | null | undefined, fieldName: string): string {
  const field = targetEntity?.Fields?.find((f) => f.Name.toLowerCase() === fieldName.toLowerCase());
  return field?.DisplayNameOrName?.trim() || fieldName;
}

function resolveJoinViewSchema(
  joinView: string,
  provider: IMetadataProvider,
  fallbackEntity?: EntityInfo | null,
): string | undefined {
  if (joinView.includes('.')) {
    return undefined;
  }
  const lowerView = joinView.toLowerCase();
  const matchingEntity = (provider.Entities ?? []).find(
    (e) => e.BaseView?.trim().toLowerCase() === lowerView,
  );
  if (matchingEntity?.SchemaName?.trim()) {
    return matchingEntity.SchemaName.trim();
  }
  return fallbackEntity?.SchemaName?.trim() || undefined;
}

function buildMultiFkGroupKey(relatedEntityName: string, fields: readonly string[], parentKeyField: string): string {
  const sorted = [...fields].map((f) => f.trim().toLowerCase()).sort().join('+');
  return `multi::${relatedEntityName.toLowerCase()}::${sorted}::${parentKeyField.toLowerCase()}`;
}

function buildSingleFkKey(relatedEntityName: string, fkField: string, parentKeyField: string): string {
  return `1n::${relatedEntityName.toLowerCase()}::${fkField.toLowerCase()}::${parentKeyField.toLowerCase()}`;
}

function buildManyToManyKey(
  relatedEntityName: string,
  joinView: string,
  joinField: string,
  inverseField: string,
  parentKeyField: string,
): string {
  return `mn::${relatedEntityName.toLowerCase()}::${joinView.toLowerCase()}::${joinField.toLowerCase()}::${inverseField.toLowerCase()}::${parentKeyField.toLowerCase()}`;
}

function buildPolymorphicKey(relatedEntityName: string, entityIdField: string, recordIdField: string): string {
  return `poly::${relatedEntityName.toLowerCase()}::${entityIdField.toLowerCase()}::${recordIdField.toLowerCase()}`;
}

function formatMultiFkLabel(
  entityDisplayName: string,
  targetEntity: EntityInfo | null | undefined,
  fields: readonly string[],
): string {
  const fieldLabels = fields.map((f) => resolveFieldLabel(targetEntity, f));
  return `${entityDisplayName} (Any: ${fieldLabels.join(' OR ')})`;
}

function isFieldPointingAtEntity(field: EntityFieldInfo, parentEntity: EntityInfo): boolean {
  if (field.IsVirtual) {
    return false;
  }
  if (field.EntityIDFieldName && field.EntityIDFieldName.trim().length > 0) {
    return false;
  }
  if (field.RelatedEntityID && parentEntity.ID && UUIDsEqual(field.RelatedEntityID, parentEntity.ID)) {
    return true;
  }
  if (field.RelatedEntity && parentEntity.Name) {
    return field.RelatedEntity.trim().toLowerCase() === parentEntity.Name.trim().toLowerCase();
  }
  return false;
}

function processDeclaredRelationships(
  entity: EntityInfo,
  provider: IMetadataProvider,
  user: UserInfo,
  defaultParentPk: string | null,
  descriptors: InboundRelationshipDescriptor[],
  seenKeys: Set<string>,
  coveredSingleFks: Set<string>,
): void {
  const relationships: readonly EntityRelationshipInfo[] = entity.RelatedEntities ?? [];
  for (const rel of relationships) {
    const relatedEntityName = rel.RelatedEntity?.trim();
    if (!relatedEntityName) {
      continue;
    }
    const targetEntity =
      (rel.RelatedEntityID ? provider.EntityByID?.(rel.RelatedEntityID) : undefined) ??
      provider.EntityByName?.(relatedEntityName);
    if (!canReadEntity(targetEntity, user)) {
      continue;
    }

    const effectiveEntityName = targetEntity!.Name;
    const effectiveEntityId = targetEntity!.ID;
    const parentKeyField = stripSqlBrackets(rel.EntityKeyField) || defaultParentPk;
    if (!parentKeyField) {
      continue;
    }
    const relType = (rel.Type ?? '').trim().toLowerCase();
    const joinView = stripSqlBrackets(rel.JoinView);
    const defaultSavedViewId = rel.DisplayUserViewID?.trim() || undefined;
    const icon = targetEntity?.Icon?.trim() || rel.DisplayIcon?.trim() || undefined;

    // 1a. Multi-FK join fields declared in EntityRelationship.Configuration.UI.join.fields
    const configuredJoinFields = ReadRelationshipJoinFields(rel.Configuration);
    if (configuredJoinFields && configuredJoinFields.length > 1) {
      const cleanedFields = configuredJoinFields.map(stripSqlBrackets).filter((f) => f.length > 0);
      if (cleanedFields.length > 1) {
        const groupKey = buildMultiFkGroupKey(effectiveEntityName, cleanedFields, parentKeyField);
        if (!seenKeys.has(groupKey)) {
          seenKeys.add(groupKey);
          const baseLabel = rel.DisplayName?.trim() || targetEntity?.DisplayNameOrName || effectiveEntityName;
          descriptors.push({
            Key: groupKey,
            Kind: 'one-to-many',
            Source: 'multi-fk-group',
            RelatedEntityName: effectiveEntityName,
            RelatedEntityID: effectiveEntityId,
            DisplayLabel: baseLabel,
            KindBadge: 'Multi-FK (Any)',
            ForeignKeyField: cleanedFields[0]!,
            ForeignKeyFields: cleanedFields,
            ParentKeyField: parentKeyField,
            ParentEntityID: entity.ID,
            ...(defaultSavedViewId ? { DefaultSavedViewID: defaultSavedViewId } : {}),
            ...(icon ? { Icon: icon } : {}),
          });
        }
        continue;
      }
    }

    // 1b. Many-to-many relationship
    if (relType === 'many to many' || joinView.length > 0) {
      const childJoinField = stripSqlBrackets(rel.RelatedEntityJoinField) || resolveSinglePrimaryKeyName(targetEntity) || '';
      const joinParentField = stripSqlBrackets(rel.JoinEntityJoinField);
      const joinInverseField = stripSqlBrackets(rel.JoinEntityInverseJoinField);
      if (!joinView || !joinParentField || !joinInverseField || !childJoinField) {
        continue;
      }
      const joinEntity = findJoinEntityByView(joinView, provider);
      if (!joinEntity || !canReadEntity(joinEntity, user)) {
        continue;
      }
      if (IsEntityRestrictedForClientSubquery(joinEntity, user).Restricted) {
        continue;
      }
      const key = buildManyToManyKey(effectiveEntityName, joinView, joinParentField, joinInverseField, parentKeyField);
      if (seenKeys.has(key)) {
        continue;
      }
      seenKeys.add(key);
      const joinViewSchema = joinEntity.SchemaName?.trim() || undefined;
      descriptors.push({
        Key: key,
        Kind: 'many-to-many',
        Source: 'entity-relationship',
        RelatedEntityName: effectiveEntityName,
        RelatedEntityID: effectiveEntityId,
        DisplayLabel: rel.DisplayName?.trim() || targetEntity?.DisplayNameOrName || effectiveEntityName,
        KindBadge: 'M:N',
        ForeignKeyField: childJoinField,
        ParentKeyField: parentKeyField,
        JoinView: joinView,
        ...(joinViewSchema ? { JoinViewSchema: joinViewSchema } : {}),
        JoinEntityJoinField: joinParentField,
        JoinEntityInverseJoinField: joinInverseField,
        ParentEntityID: entity.ID,
        ...(defaultSavedViewId ? { DefaultSavedViewID: defaultSavedViewId } : {}),
        ...(icon ? { Icon: icon } : {}),
      });
      continue;
    }

    // 1c. Standard One-to-many relationship (regardless of DisplayInForm)
    const fkField = stripSqlBrackets(rel.RelatedEntityJoinField);
    if (!fkField) {
      continue;
    }
    const key = buildSingleFkKey(effectiveEntityName, fkField, parentKeyField);
    coveredSingleFks.add(`${effectiveEntityName.toLowerCase()}::${fkField.toLowerCase()}`);
    if (seenKeys.has(key)) {
      continue;
    }
    seenKeys.add(key);
    descriptors.push({
      Key: key,
      Kind: 'one-to-many',
      Source: 'entity-relationship',
      RelatedEntityName: effectiveEntityName,
      RelatedEntityID: effectiveEntityId,
      DisplayLabel: rel.DisplayName?.trim() || targetEntity?.DisplayNameOrName || effectiveEntityName,
      KindBadge: '1:N',
      ForeignKeyField: fkField,
      ParentKeyField: parentKeyField,
      ParentEntityID: entity.ID,
      ...(defaultSavedViewId ? { DefaultSavedViewID: defaultSavedViewId } : {}),
      ...(icon ? { Icon: icon } : {}),
    });
  }
}

function processPhysicalInboundForeignKeys(
  entity: EntityInfo,
  provider: IMetadataProvider,
  user: UserInfo,
  defaultParentPk: string | null,
  descriptors: InboundRelationshipDescriptor[],
  seenKeys: Set<string>,
  coveredSingleFks: Set<string>,
): void {
  const allEntities = provider.Entities ?? [];
  for (const candidate of allEntities) {
    if (!canReadEntity(candidate, user)) {
      continue;
    }
    const matchingFields = (candidate.Fields ?? []).filter((f) => isFieldPointingAtEntity(f, entity));
    if (matchingFields.length === 0) {
      continue;
    }
    const candidateDisplay = candidate.DisplayNameOrName?.trim() || candidate.Name;
    const icon = candidate.Icon?.trim() || undefined;

    for (const field of matchingFields) {
      const fkField = field.Name.trim();
      const fkLookupKey = `${candidate.Name.toLowerCase()}::${fkField.toLowerCase()}`;
      if (coveredSingleFks.has(fkLookupKey)) {
        continue;
      }
      const parentKeyField = stripSqlBrackets(field.RelatedEntityFieldName) || defaultParentPk;
      if (!parentKeyField) {
        continue;
      }
      const key = buildSingleFkKey(candidate.Name, fkField, parentKeyField);
      if (seenKeys.has(key)) {
        continue;
      }
      seenKeys.add(key);
      coveredSingleFks.add(fkLookupKey);
      const displayLabel =
        matchingFields.length > 1
          ? `${candidateDisplay} (${field.DisplayNameOrName?.trim() || fkField})`
          : candidateDisplay;
      descriptors.push({
        Key: key,
        Kind: 'one-to-many',
        Source: 'inbound-fk',
        RelatedEntityName: candidate.Name,
        RelatedEntityID: candidate.ID,
        DisplayLabel: displayLabel,
        KindBadge: '1:N',
        ForeignKeyField: fkField,
        ParentKeyField: parentKeyField,
        ParentEntityID: entity.ID,
        ...(icon ? { Icon: icon } : {}),
      });
    }
  }
}

function emitSyntheticMultiFkGroups(
  entity: EntityInfo,
  provider: IMetadataProvider,
  defaultParentPk: string | null,
  descriptors: InboundRelationshipDescriptor[],
  seenKeys: Set<string>,
): void {
  // Group single-FK 1:N descriptors by (relatedEntityName, parentKeyField)
  const grouped = new Map<string, InboundRelationshipDescriptor[]>();
  for (const desc of descriptors) {
    if (desc.Kind !== 'one-to-many' || desc.Source === 'multi-fk-group') {
      continue;
    }
    const parentKey = (desc.ParentKeyField || defaultParentPk || '').toLowerCase();
    if (!parentKey) continue;
    const bucketKey = `${desc.RelatedEntityName.toLowerCase()}::${parentKey}`;
    const list = grouped.get(bucketKey) ?? [];
    list.push(desc);
    grouped.set(bucketKey, list);
  }

  for (const bucket of grouped.values()) {
    if (bucket.length < 2) {
      continue;
    }
    const first = bucket[0]!;
    const uniqueFields: string[] = [];
    const seenLower = new Set<string>();
    for (const item of bucket) {
      const lower = item.ForeignKeyField.toLowerCase();
      if (!seenLower.has(lower)) {
        seenLower.add(lower);
        uniqueFields.push(item.ForeignKeyField);
      }
    }
    if (uniqueFields.length < 2) {
      continue;
    }

    const parentKeyField = first.ParentKeyField || defaultParentPk;
    if (!parentKeyField) continue;
    const groupKey = buildMultiFkGroupKey(first.RelatedEntityName, uniqueFields, parentKeyField);
    if (seenKeys.has(groupKey)) {
      continue;
    }
    seenKeys.add(groupKey);

    const targetEntity = provider.EntityByName(first.RelatedEntityName);
    const entityDisplay = targetEntity?.DisplayNameOrName?.trim() || first.RelatedEntityName;
    descriptors.push({
      Key: groupKey,
      Kind: 'one-to-many',
      Source: 'multi-fk-group',
      RelatedEntityName: first.RelatedEntityName,
      RelatedEntityID: first.RelatedEntityID,
      DisplayLabel: formatMultiFkLabel(entityDisplay, targetEntity, uniqueFields),
      KindBadge: 'Multi-FK (Any)',
      ForeignKeyField: uniqueFields[0]!,
      ForeignKeyFields: uniqueFields,
      ParentKeyField: parentKeyField,
      ParentEntityID: entity.ID,
      ...(first.Icon ? { Icon: first.Icon } : {}),
    });
  }
}

function processPolymorphicInboundLinks(
  entity: EntityInfo,
  provider: IMetadataProvider,
  user: UserInfo,
  defaultParentPk: string | null,
  descriptors: InboundRelationshipDescriptor[],
  seenKeys: Set<string>,
): void {
  if (!entity.ID || !defaultParentPk) {
    return;
  }
  const allEntities = provider.Entities ?? [];
  for (const candidate of allEntities) {
    if (!canReadEntity(candidate, user)) {
      continue;
    }
    const fields = candidate.Fields ?? [];
    for (const field of fields) {
      const entityIdFieldName = field.EntityIDFieldName?.trim();
      if (!entityIdFieldName || field.IsVirtual) {
        continue;
      }
      const hasSibling = fields.some(
        (sibling) => sibling.Name.toLowerCase() === entityIdFieldName.toLowerCase(),
      );
      if (!hasSibling) {
        continue;
      }
      const key = buildPolymorphicKey(candidate.Name, entityIdFieldName, field.Name);
      if (seenKeys.has(key)) {
        continue;
      }
      seenKeys.add(key);
      const icon = candidate.Icon?.trim() || undefined;
      descriptors.push({
        Key: key,
        Kind: 'polymorphic',
        Source: 'polymorphic',
        RelatedEntityName: candidate.Name,
        RelatedEntityID: candidate.ID,
        DisplayLabel: candidate.DisplayNameOrName?.trim() || candidate.Name,
        KindBadge: 'Polymorphic',
        ForeignKeyField: field.Name.trim(),
        EntityIDFieldName: entityIdFieldName,
        ParentKeyField: defaultParentPk,
        ParentEntityID: entity.ID,
        ...(icon ? { Icon: icon } : {}),
      });
    }
  }
}

const BADGE_SORT_RANK: Readonly<Record<InboundRelationshipKindBadge, number>> = {
  'Multi-FK (Any)': 0,
  '1:N': 1,
  'M:N': 2,
  Polymorphic: 3,
};

/**
 * Discovers and deduplicates ALL inbound relationships pointing to `entity` across 4 channels:
 * 1. All `entity.RelatedEntities` (both 1:N and M:N, regardless of `DisplayInForm`)
 * 2. All physical/metadata inbound FKs across `provider.Entities`
 * 3. Multi-FK OR groups when a related entity has 2+ inbound FKs to `entity`
 * 4. Polymorphic inbound FKs declared via `EntityField.EntityIDFieldName`
 *
 * Strictly permission-gated via `targetEntity.GetUserPermisions(user).CanRead`.
 */
export function DiscoverInboundRelationships(
  entity: EntityInfo | null | undefined,
  provider: IMetadataProvider | null | undefined,
  contextUser?: UserInfo | null,
): InboundRelationshipDescriptor[] {
  if (!entity || !provider) {
    return [];
  }

  const user = contextUser ?? provider.CurrentUser;
  if (!user) {
    return [];
  }
  const defaultParentPk = resolveSinglePrimaryKeyName(entity);
  const descriptors: InboundRelationshipDescriptor[] = [];
  const seenKeys = new Set<string>();
  const coveredSingleFks = new Set<string>();

  processDeclaredRelationships(entity, provider, user, defaultParentPk, descriptors, seenKeys, coveredSingleFks);
  processPhysicalInboundForeignKeys(entity, provider, user, defaultParentPk, descriptors, seenKeys, coveredSingleFks);
  emitSyntheticMultiFkGroups(entity, provider, defaultParentPk, descriptors, seenKeys);
  processPolymorphicInboundLinks(entity, provider, user, defaultParentPk, descriptors, seenKeys);

  descriptors.sort((a, b) => {
    const labelCmp = a.DisplayLabel.localeCompare(b.DisplayLabel);
    if (labelCmp !== 0) {
      return labelCmp;
    }
    const rankDiff = BADGE_SORT_RANK[a.KindBadge] - BADGE_SORT_RANK[b.KindBadge];
    if (rankDiff !== 0) {
      return rankDiff;
    }
    return a.ForeignKeyField.localeCompare(b.ForeignKeyField);
  });

  return descriptors;
}

function readRecordFieldCaseInsensitive(record: DisplayRecord, fieldName: string): unknown {
  if (fieldName in record) {
    return record[fieldName];
  }
  const lower = fieldName.toLowerCase();
  for (const key of Object.keys(record)) {
    if (key.toLowerCase() === lower) {
      return record[key];
    }
  }
  return undefined;
}

/**
 * Builds the `__mj_integration_InstanceCode` scoping clause when both parent and related
 * entities carry a non-virtual `__mj_integration_InstanceCode` column and the parent record
 * has a non-empty instance code value (matching `EntityInfo.BuildRelationshipViewParams`).
 */
export function BuildInstanceCodeFilterClause(
  parentEntity: EntityInfo | null | undefined,
  parentRecord: DisplayRecord | null | undefined,
  relatedEntity: EntityInfo | null | undefined,
  dialect: SqlFilterDialect = 'ansi',
): string | null {
  if (!parentEntity || !parentRecord || !relatedEntity) {
    return null;
  }
  const parentField = parentEntity.FieldByName?.(INSTANCE_CODE_COLUMN);
  if (!parentField || parentField.IsVirtual) {
    return null;
  }
  const relatedField = relatedEntity.FieldByName?.(INSTANCE_CODE_COLUMN);
  if (!relatedField || relatedField.IsVirtual) {
    return null;
  }
  const rawVal = readRecordFieldCaseInsensitive(parentRecord, INSTANCE_CODE_COLUMN);
  if (rawVal === null || rawVal === undefined) {
    return null;
  }
  const trimmed = String(rawVal).trim();
  if (trimmed.length === 0) {
    return null;
  }
  const col = FormatSqlFilterIdentifier(INSTANCE_CODE_COLUMN, dialect);
  return `${col} = '${EscapeSqlFilterLiteral(trimmed)}'`;
}

/** Cross-platform `PlatformSQL` wrapper for {@link BuildInstanceCodeFilterClause}. */
export function BuildInstanceCodePlatformSQL(
  parentEntity: EntityInfo | null | undefined,
  parentRecord: DisplayRecord | null | undefined,
  relatedEntity: EntityInfo | null | undefined,
): PlatformSQL | null {
  const sqlserver = BuildInstanceCodeFilterClause(parentEntity, parentRecord, relatedEntity, 'sqlserver');
  const postgresql = BuildInstanceCodeFilterClause(parentEntity, parentRecord, relatedEntity, 'postgresql');
  if (!sqlserver || !postgresql) {
    return null;
  }
  return {
    default: sqlserver,
    sqlserver,
    postgresql,
  };
}

/** Safely combines two `PlatformSQL` filter predicates with `AND` while preserving dialect quoting. */
export function ComposePlatformSQLAnd(
  left: PlatformSQL,
  right: PlatformSQL | null | undefined,
): PlatformSQL {
  if (!right) {
    return left;
  }
  const join = (a: string | undefined, b: string | undefined): string => {
    const at = (a ?? '').trim();
    const bt = (b ?? '').trim();
    if (!at) return bt;
    if (!bt) return at;
    return `(${at}) AND (${bt})`;
  };
  const def = join(left.default, right.default);
  return {
    default: def,
    sqlserver: join(left.sqlserver ?? left.default, right.sqlserver ?? right.default),
    postgresql: join(left.postgresql ?? left.default, right.postgresql ?? right.default),
  };
}

/**
 * Produces candidate `RecordID` values for polymorphic MJ tables (e.g. both bare GUID used by
 * `MJ: Tagged Items` / `MJ: File Entity Record Links` and canonical `CompositeKey.ToConcatenatedString()`
 * `ID|<guid>` used by `MJ: Record Changes` / `MJ: Audit Logs`).
 */
export function BuildPolymorphicRecordIdCandidates(
  parentEntity: EntityInfo | null | undefined,
  parentRecord: DisplayRecord | null | undefined,
  parentKeyField: string = 'ID',
): string[] {
  if (!parentRecord) {
    return [];
  }
  const candidates: string[] = [];
  const addUnique = (val: string): void => {
    const trimmed = val.trim();
    if (trimmed && !candidates.includes(trimmed)) {
      candidates.push(trimmed);
    }
  };

  const rawKey = readRecordFieldCaseInsensitive(parentRecord, parentKeyField);
  if (rawKey !== null && rawKey !== undefined && String(rawKey).trim().length > 0) {
    addUnique(String(rawKey));
  }

  const pkFields = parentEntity?.PrimaryKeys ?? [];
  if (pkFields.length > 0) {
    const kvPairs: Array<{ FieldName: string; Value: unknown }> = [];
    for (const pk of pkFields) {
      const val = readRecordFieldCaseInsensitive(parentRecord, pk.Name);
      if (val !== null && val !== undefined && String(val).trim().length > 0) {
        kvPairs.push({ FieldName: pk.Name, Value: val });
      }
    }
    if (kvPairs.length === pkFields.length) {
      const ck = new CompositeKey(kvPairs);
      addUnique(ck.ToConcatenatedString());
    }
  }

  return candidates;
}
