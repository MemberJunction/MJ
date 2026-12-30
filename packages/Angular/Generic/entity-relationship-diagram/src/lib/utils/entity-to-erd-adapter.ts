import { EntityInfo, EntityFieldInfo, UserInfo } from '@memberjunction/core';
import { IndexByUUID, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import { ERDNode, ERDField, ERDFieldValue, ERDLink } from '../interfaces/erd-types';

/**
 * Normalizes a per-entity denied-field map by canonical lowercased UUID/ID key and
 * lowercased field names so grid layout, Dagre layout, search, ports, and exports all
 * share identical O(1) case-insensitive FLS lookups regardless of SQL Server/Postgres UUID casing.
 */
export function BuildNormalizedDeniedFieldsMap(
  deniedFieldsByEntityId?: ReadonlyMap<string, ReadonlySet<string>>,
): Map<string, ReadonlySet<string>> {
  const normalized = new Map<string, Set<string>>();
  if (!deniedFieldsByEntityId) return normalized;
  for (const [id, names] of deniedFieldsByEntityId.entries()) {
    const key = NormalizeUUID(id);
    if (!key) continue;
    let bucket = normalized.get(key);
    if (!bucket) {
      bucket = new Set<string>();
      normalized.set(key, bucket);
    }
    for (const name of names) {
      const clean = name.trim().toLowerCase();
      if (clean) bucket.add(clean);
    }
  }
  return normalized;
}

/**
 * Looks up the denied field-name set for an entity ID using UUID-case-insensitive matching.
 */
export function LookupDeniedFieldSet(
  entityId: string,
  deniedFieldsByEntityId?: ReadonlyMap<string, ReadonlySet<string>>,
): ReadonlySet<string> | undefined {
  if (!deniedFieldsByEntityId || deniedFieldsByEntityId.size === 0) return undefined;
  const direct = deniedFieldsByEntityId.get(entityId);
  if (direct) return direct;
  const normalizedKey = NormalizeUUID(entityId);
  const byNorm = deniedFieldsByEntityId.get(normalizedKey);
  if (byNorm) return byNorm;
  for (const [k, v] of deniedFieldsByEntityId.entries()) {
    if (UUIDsEqual(k, entityId) || NormalizeUUID(k) === normalizedKey) {
      return v;
    }
  }
  return undefined;
}

/**
 * Derives a UUID-normalized per-entity denied read-field map from MJ `EntityInfo`
 * metadata for `user` via `EntityInfo.GetEffectiveDeniedReadFields(user)`
 * (honoring `EntityInfo.EffectiveReadFieldSecurityApplies`: IS-A inherited rules and hidden declared columns).
 */
export function DeriveDeniedFieldsByEntityId(
  entities: readonly EntityInfo[],
  user: UserInfo | null | undefined,
): Map<string, ReadonlySet<string>> {
  const deniedMap = new Map<string, ReadonlySet<string>>();
  if (!user || entities.length === 0) return deniedMap;
  for (const entity of entities) {
    if (!entity?.ID) continue;
    if (entity.EffectiveReadFieldSecurityApplies === false) continue;
    if (typeof entity.GetEffectiveDeniedReadFields !== 'function') continue;
    const denied = entity.GetEffectiveDeniedReadFields(user);
    if (denied && denied.size > 0) {
      const key = NormalizeUUID(entity.ID);
      const lower = new Set<string>();
      for (const name of denied) {
        const clean = name.trim().toLowerCase();
        if (clean) lower.add(clean);
      }
      if (lower.size > 0) {
        deniedMap.set(key, lower);
      }
    }
  }
  return deniedMap;
}

/**
 * Filters a list of ERD fields to only those authorized for the active viewer.
 * Strips fields with `isAuthorized === false` or names listed in `deniedFieldNames`.
 */
export function FilterAuthorizedERDFields(
  fields: readonly ERDField[],
  deniedFieldNames?: ReadonlySet<string>,
): ERDField[] {
  const deniedLower = deniedFieldNames && deniedFieldNames.size > 0
    ? new Set(Array.from(deniedFieldNames, (name) => name.trim().toLowerCase()))
    : null;
  return fields.filter((field) => {
    if (field.isAuthorized === false) return false;
    if (deniedLower && deniedLower.has(field.name.trim().toLowerCase())) return false;
    return true;
  });
}

/**
 * Projects an array of ERD nodes through an optional per-entity denied-field map,
 * removing forbidden fields from cards and exports without mutating caller inputs.
 */
export function FilterAuthorizedERDNodes(
  nodes: readonly ERDNode[],
  deniedFieldsByEntityId?: ReadonlyMap<string, ReadonlySet<string>>,
): ERDNode[] {
  const normalizedMap = BuildNormalizedDeniedFieldsMap(deniedFieldsByEntityId);
  return nodes.map((node) => {
    const denied = normalizedMap.get(NormalizeUUID(node.id));
    const filteredFields = FilterAuthorizedERDFields(node.fields, denied);
    if (filteredFields.length === node.fields.length) return node;
    return { ...node, fields: filteredFields };
  });
}

/**
 * Converts MemberJunction EntityFieldInfo to generic ERDField format.
 */
export function EntityFieldToERDField(field: EntityFieldInfo, isAuthorized?: boolean): ERDField {
  const erdField: ERDField = {
    id: field.ID,
    name: field.Name,
    type: field.Type,
    isPrimaryKey: field.IsPrimaryKey,
    description: field.Description,
    allowsNull: field.AllowsNull,
    defaultValue: field.DefaultValue,
    length: field.Length,
    precision: field.Precision,
    scale: field.Scale,
    isVirtual: field.IsVirtual,
    autoIncrement: field.AutoIncrement,
    ...(isAuthorized !== undefined ? { isAuthorized } : {}),
  };

  // Add related entity info for foreign keys
  if (field.RelatedEntityID) {
    erdField.relatedNodeId = field.RelatedEntityID;
    erdField.relatedNodeName = field.RelatedEntity;
    erdField.relatedFieldName = field.RelatedEntityFieldName;
  }

  // Add possible values if they exist
  if (field.EntityFieldValues && field.EntityFieldValues.length > 0) {
    erdField.possibleValues = field.EntityFieldValues.map(v => ({
      id: v.ID,
      value: v.Value,
      code: v.Code,
      description: v.Description,
      sequence: v.Sequence
    } as ERDFieldValue));
  }

  return erdField;
}

/** @deprecated Use {@link EntityFieldToERDField}. */
export function entityFieldToERDField(field: EntityFieldInfo): ERDField {
  return EntityFieldToERDField(field);
}

/**
 * Converts MemberJunction EntityInfo to generic ERDNode format, optionally omitting
 * field names denied to the current viewer by field-level security.
 */
export function EntityInfoToERDNode(
  entity: EntityInfo,
  deniedFieldNames?: ReadonlySet<string>,
): ERDNode {
  const converted = entity.Fields.map(f => EntityFieldToERDField(f));
  const authorizedFields = FilterAuthorizedERDFields(converted, deniedFieldNames);
  return {
    id: entity.ID,
    name: entity.Name,
    schemaName: entity.SchemaName,
    description: entity.Description,
    status: entity.Status,
    baseTable: entity.BaseTable,
    fields: authorizedFields,
    customData: {
      // Store original entity for reverse lookup if needed
      originalEntity: entity
    }
  };
}

/** @deprecated Use {@link EntityInfoToERDNode}. */
export function entityInfoToERDNode(entity: EntityInfo): ERDNode {
  return EntityInfoToERDNode(entity);
}

/**
 * Converts an array of MemberJunction EntityInfo objects to ERDNode format.
 */
export function EntitiesToERDNodes(entities: EntityInfo[]): ERDNode[] {
  return entities.map(e => EntityInfoToERDNode(e));
}

/** @deprecated Use {@link EntitiesToERDNodes}. */
export function entitiesToERDNodes(entities: EntityInfo[]): ERDNode[] {
  return EntitiesToERDNodes(entities);
}

/**
 * Extracts the original EntityInfo from an ERDNode's customData.
 * Returns null if not found.
 */
export function GetOriginalEntityFromERDNode(node: ERDNode): EntityInfo | null {
  if (node.customData && node.customData['originalEntity']) {
    return node.customData['originalEntity'] as EntityInfo;
  }
  return null;
}

/** @deprecated Use {@link GetOriginalEntityFromERDNode}. */
export function getOriginalEntityFromERDNode(node: ERDNode): EntityInfo | null {
  return GetOriginalEntityFromERDNode(node);
}

/**
 * Finds an EntityInfo by node ID from an array.
 */
export function FindEntityByNodeId(nodeId: string, entities: EntityInfo[]): EntityInfo | undefined {
  return entities.find(e => UUIDsEqual(e.ID, nodeId));
}

/** @deprecated Use {@link FindEntityByNodeId}. */
export function findEntityByNodeId(nodeId: string, entities: EntityInfo[]): EntityInfo | undefined {
  return FindEntityByNodeId(nodeId, entities);
}

/**
 * Options for building ERD data from entities.
 */
export interface BuildERDDataOptions {
  /** Include incoming relationships (entities that reference these entities). Default: true */
  includeIncoming?: boolean;
  /** Include outgoing relationships (entities these reference via FK). Default: true */
  includeOutgoing?: boolean;
  /** All entities in the system (for relationship lookups). Required for includeIncoming/includeOutgoing. */
  allEntities?: EntityInfo[];
  /** Relationship depth - how many hops to include. Default: 1 */
  depth?: number;
  /** Optional map of Entity ID -> denied field names omitted for FLS-restricted viewers. */
  deniedFieldsByEntityId?: ReadonlyMap<string, ReadonlySet<string>>;
  /** Optional acting user used to derive FLS denied fields when `deniedFieldsByEntityId` is omitted. */
  contextUser?: UserInfo | null;
}

/**
 * Result of building ERD data from entities.
 */
export interface BuildERDDataResult {
  nodes: ERDNode[];
  links: ERDLink[];
}

/**
 * Builds ERD nodes and links from an array of EntityInfo objects.
 * This handles the transformation and automatic relationship discovery.
 *
 * @param entities - The primary entities to display
 * @param options - Options for relationship discovery
 * @returns Object containing nodes and links arrays
 *
 * @example
 * ```typescript
 * // Single entity with all related entities
 * const result = buildERDDataFromEntities([myEntity], {
 *   allEntities: metadata.Entities,
 *   includeIncoming: true,
 *   includeOutgoing: true,
 *   depth: 1
 * });
 * ```
 */
export function BuildERDDataFromEntities(
  entities: EntityInfo[],
  options: BuildERDDataOptions = {}
): BuildERDDataResult {
  const {
    includeIncoming = true,
    includeOutgoing = true,
    allEntities = [],
    depth = 1,
    deniedFieldsByEntityId,
    contextUser,
  } = options;

  const effectiveDenied = deniedFieldsByEntityId !== undefined
    ? BuildNormalizedDeniedFieldsMap(deniedFieldsByEntityId)
    : contextUser
      ? DeriveDeniedFieldsByEntityId([...entities, ...allEntities], contextUser)
      : new Map<string, ReadonlySet<string>>();

  const isFieldDenied = (entityId: string, fieldName: string): boolean => {
    const denied = effectiveDenied.get(NormalizeUUID(entityId));
    if (!denied || denied.size === 0) return false;
    return denied.has(fieldName.trim().toLowerCase());
  };

  // Built once: the outgoing-relationship loops look a related entity up per field, which was a
  // scan of every entity per field.
  const allEntitiesByID = IndexByUUID(allEntities);

  const nodes: ERDNode[] = [];
  const links: ERDLink[] = [];
  const addedNodeIds = new Set<string>();
  const addedLinkKeys = new Set<string>();

  // Helper to add a node if not already added
  const addNode = (entity: EntityInfo): void => {
    const normId = NormalizeUUID(entity.ID);
    if (!addedNodeIds.has(normId)) {
      nodes.push(EntityInfoToERDNode(entity, effectiveDenied.get(normId)));
      addedNodeIds.add(normId);
    }
  };

  // Helper to add a link if not already added
  const addLink = (link: ERDLink): void => {
    if (isFieldDenied(link.sourceNodeId, link.sourceField.name)) return;
    if (link.targetField && isFieldDenied(link.targetNodeId, link.targetField.name)) return;
    const key = `${NormalizeUUID(link.sourceNodeId)}->${NormalizeUUID(link.targetNodeId)}:${NormalizeUUID(link.sourceField.id)}`;
    if (!addedLinkKeys.has(key)) {
      links.push(link);
      addedLinkKeys.add(key);
    }
  };

  // First, add all primary entities
  for (const entity of entities) {
    addNode(entity);
  }

  // Process relationships for each primary entity
  for (const entity of entities) {
    // Outgoing relationships (this entity references others via FK)
    if (includeOutgoing) {
      for (const field of entity.Fields) {
        if (field.RelatedEntityID) {
          const relatedEntity = allEntitiesByID.Get(field.RelatedEntityID);
          if (relatedEntity) {
            addNode(relatedEntity);

            const pkField = relatedEntity.Fields.find(f => f.IsPrimaryKey);
            addLink({
              sourceNodeId: entity.ID,
              targetNodeId: field.RelatedEntityID,
              sourceField: EntityFieldToERDField(field),
              targetField: pkField ? EntityFieldToERDField(pkField) : undefined,
              isSelfReference: UUIDsEqual(entity.ID, field.RelatedEntityID),
              relationshipType: 'many-to-one'
            });
          }
        }
      }
    }

    // Incoming relationships (other entities reference this one)
    if (includeIncoming) {
      for (const rel of entity.RelatedEntities) {
        // rel.RelatedEntity is the entity that has the FK pointing to this entity
        const relEntity = allEntities.find(e => e.Name === rel.RelatedEntity);
        if (relEntity) {
          addNode(relEntity);

          const fkField = relEntity.Fields.find(f => f.Name === rel.RelatedEntityJoinField);
          const pkField = entity.Fields.find(f => f.IsPrimaryKey);

          if (fkField) {
            addLink({
              sourceNodeId: relEntity.ID,
              targetNodeId: entity.ID,
              sourceField: EntityFieldToERDField(fkField),
              targetField: pkField ? EntityFieldToERDField(pkField) : undefined,
              isSelfReference: UUIDsEqual(relEntity.ID, entity.ID),
              relationshipType: 'many-to-one'
            });
          }
        }
      }
    }
  }

  // If depth > 1, recursively expand relationships
  if (depth > 1) {
    const processedIds = new Set(entities.map(e => NormalizeUUID(e.ID)));
    let currentDepthEntities = [...nodes]
      .map(n => GetOriginalEntityFromERDNode(n))
      .filter((e): e is EntityInfo => e !== null && !processedIds.has(NormalizeUUID(e.ID)));

    for (let d = 1; d < depth; d++) {
      const nextDepthEntities: EntityInfo[] = [];

      for (const entity of currentDepthEntities) {
        const entityNormId = NormalizeUUID(entity.ID);
        if (processedIds.has(entityNormId)) continue;
        processedIds.add(entityNormId);

        // Outgoing
        if (includeOutgoing) {
          for (const field of entity.Fields) {
            if (field.RelatedEntityID && !addedNodeIds.has(NormalizeUUID(field.RelatedEntityID))) {
              const relatedEntity = allEntitiesByID.Get(field.RelatedEntityID);
              if (relatedEntity) {
                addNode(relatedEntity);
                nextDepthEntities.push(relatedEntity);

                const pkField = relatedEntity.Fields.find(f => f.IsPrimaryKey);
                addLink({
                  sourceNodeId: entity.ID,
                  targetNodeId: field.RelatedEntityID,
                  sourceField: EntityFieldToERDField(field),
                  targetField: pkField ? EntityFieldToERDField(pkField) : undefined,
                  isSelfReference: UUIDsEqual(entity.ID, field.RelatedEntityID),
                  relationshipType: 'many-to-one'
                });
              }
            }
          }
        }

        // Incoming
        if (includeIncoming) {
          for (const rel of entity.RelatedEntities) {
            // rel.RelatedEntity is the entity that has the FK pointing to this entity
            const relEntity = allEntities.find(e => e.Name === rel.RelatedEntity);
            if (relEntity && !addedNodeIds.has(NormalizeUUID(relEntity.ID))) {
              addNode(relEntity);
              nextDepthEntities.push(relEntity);

              const fkField = relEntity.Fields.find(f => f.Name === rel.RelatedEntityJoinField);
              const pkField = entity.Fields.find(f => f.IsPrimaryKey);

              if (fkField) {
                addLink({
                  sourceNodeId: relEntity.ID,
                  targetNodeId: entity.ID,
                  sourceField: EntityFieldToERDField(fkField),
                  targetField: pkField ? EntityFieldToERDField(pkField) : undefined,
                  isSelfReference: UUIDsEqual(relEntity.ID, entity.ID),
                  relationshipType: 'many-to-one'
                });
              }
            }
          }
        }
      }

      currentDepthEntities = nextDepthEntities;
    }
  }

  return { nodes, links };
}

/** @deprecated Use {@link BuildERDDataFromEntities}. */
export function buildERDDataFromEntities(
  entities: EntityInfo[],
  options: BuildERDDataOptions = {}
): BuildERDDataResult {
  return BuildERDDataFromEntities(entities, options);
}
