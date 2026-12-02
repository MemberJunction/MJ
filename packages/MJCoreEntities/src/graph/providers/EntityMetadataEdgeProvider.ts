import type { EntityFieldInfo, EntityIndexFieldInfo, EntityIndexInfo, EntityInfo } from '@memberjunction/core';
import { RegisterClass, UUIDMap, UUIDSet } from '@memberjunction/global';
import {
    BaseGraphEdgeProvider,
    FormatGraphNodeKey,
    MatchesEdgeTypeFilter,
    type GraphEdgeRequest,
    type GraphEdgeView,
    type GraphNodeRef,
    type GraphProviderContext,
} from '../BaseGraphEdgeProvider';

/**
 * Configuration for {@link EntityMetadataEdgeProvider}.
 */
export interface EntityMetadataEdgeProviderConfig {
    Include?: Array<'References' | 'IsA' | 'FieldOf'>;
}

/** Normalized physical access path classification for a column lookup (MJ #6956). */
export type EntityReferenceAccessPath =
    | 'PrimaryKey'
    | 'UniqueIndex'
    | 'IndexSeek'
    | 'FilteredIndex'
    | 'NonLeadingIndexKey'
    | 'TableScan'
    | 'Unknown';

/** Directional physical index access facts attached to `References` edges (MJ #6956). */
export interface EntityReferenceAccessInfo {
    AccessPath: EntityReferenceAccessPath;
    IndexName: string | null;
    IndexType: string | null;
    IsUnique: boolean;
    HasFilter: boolean;
    FilterDefinition: string | null;
    IncludeColumns: string[];
}

/** Typed attributes bag attached to derived `References` edges by {@link EntityMetadataEdgeProvider}. */
export interface EntityReferenceEdgeAttributes extends Record<string, unknown> {
    FieldName: string;
    FieldID: string;
    TargetFieldName: string | null;
    SourceRowCount: number | null;
    TargetRowCount: number | null;
    SourceStatus: string;
    TargetStatus: string | null;
    EstimatedCardinality: 'OneToOne' | 'ManyToOne';
    ForwardAccess: EntityReferenceAccessInfo;
    ReverseAccess: EntityReferenceAccessInfo;
}

const ACCESS_PATH_RANK: Record<EntityReferenceAccessPath, number> = {
    PrimaryKey: 0,
    UniqueIndex: 1,
    IndexSeek: 2,
    FilteredIndex: 3,
    NonLeadingIndexKey: 4,
    TableScan: 5,
    Unknown: 6,
};

function resolveIndexFieldName(
    field: EntityIndexFieldInfo,
    fieldNameById: UUIDMap<string>,
): string | null {
    if (typeof field.EntityField === 'string' && field.EntityField.trim().length > 0) {
        return field.EntityField.trim();
    }
    if (field.EntityFieldID) {
        return fieldNameById.Get(field.EntityFieldID) ?? null;
    }
    return null;
}

function buildEntityFieldNameMap(entity: EntityInfo): UUIDMap<string> {
    const map = new UUIDMap<string>();
    for (const f of entity.Fields ?? []) {
        if (f.ID && f.Name) {
            map.Set(f.ID, f.Name);
        }
    }
    return map;
}

/**
 * Evaluates the best physical access path for looking up `columnName` on `entity` using loaded
 * `EntityInfo.ActiveIndexes` metadata (from MJ #6932), with fallback to `PrimaryKeys` and
 * `UniqueKeySets` when index catalog rows are absent. When an entity has no active index rows
 * and the column is neither a primary key nor a unique key set, reports `'Unknown'` (never
 * fabricating a `'TableScan'`). Zero database queries.
 */
export function EvaluateEntityColumnAccess(
    entity: EntityInfo | null | undefined,
    columnName: string | null | undefined,
): EntityReferenceAccessInfo {
    const unknownAccess: EntityReferenceAccessInfo = {
        AccessPath: 'Unknown',
        IndexName: null,
        IndexType: null,
        IsUnique: false,
        HasFilter: false,
        FilterDefinition: null,
        IncludeColumns: [],
    };
    const tableScan: EntityReferenceAccessInfo = {
        AccessPath: 'TableScan',
        IndexName: null,
        IndexType: null,
        IsUnique: false,
        HasFilter: false,
        FilterDefinition: null,
        IncludeColumns: [],
    };
    if (!entity || !columnName || columnName.trim().length === 0) {
        return unknownAccess;
    }
    const targetCol = columnName.trim().toLowerCase();
    const activeIndexes: readonly EntityIndexInfo[] = Array.isArray(entity.ActiveIndexes) ? entity.ActiveIndexes : [];
    const fieldNameById = buildEntityFieldNameMap(entity);
    let best: EntityReferenceAccessInfo | null = null;

    for (const idx of activeIndexes) {
        const keyFields = idx.KeyFields ?? [];
        const keyPos = keyFields.findIndex((k) => {
            const name = resolveIndexFieldName(k, fieldNameById)?.toLowerCase();
            return name === targetCol;
        });
        if (keyPos === -1) {
            continue;
        }
        const hasFilter = typeof idx.FilterDefinition === 'string' && idx.FilterDefinition.trim().length > 0;
        const isSingleColumnKey = keyFields.length === 1;
        let accessPath: EntityReferenceAccessPath;
        if (keyPos > 0) {
            accessPath = 'NonLeadingIndexKey';
        } else if (hasFilter) {
            accessPath = 'FilteredIndex';
        } else if (idx.IsPrimaryKey && isSingleColumnKey) {
            accessPath = 'PrimaryKey';
        } else if (idx.IsUnique && isSingleColumnKey) {
            accessPath = 'UniqueIndex';
        } else {
            accessPath = 'IndexSeek';
        }
        const includeColumns = (idx.IncludeFields ?? [])
            .map((f) => resolveIndexFieldName(f, fieldNameById))
            .filter((n): n is string => typeof n === 'string' && n.length > 0);
        const candidate: EntityReferenceAccessInfo = {
            AccessPath: accessPath,
            IndexName: idx.Name || null,
            IndexType: idx.IndexType || null,
            IsUnique: idx.IsUnique === true,
            HasFilter: hasFilter,
            FilterDefinition: hasFilter ? idx.FilterDefinition : null,
            IncludeColumns: includeColumns,
        };
        if (
            !best ||
            ACCESS_PATH_RANK[candidate.AccessPath] < ACCESS_PATH_RANK[best.AccessPath] ||
            (ACCESS_PATH_RANK[candidate.AccessPath] === ACCESS_PATH_RANK[best.AccessPath] &&
                !candidate.HasFilter &&
                best.HasFilter) ||
            (ACCESS_PATH_RANK[candidate.AccessPath] === ACCESS_PATH_RANK[best.AccessPath] &&
                candidate.HasFilter === best.HasFilter &&
                candidate.IncludeColumns.length > best.IncludeColumns.length)
        ) {
            best = candidate;
        }
    }

    if (best) {
        return best;
    }

    // Fallback to PrimaryKeys / UniqueKeySets when ActiveIndexes is empty (e.g. synthetic test metadata)
    const pks = Array.isArray(entity.PrimaryKeys) ? entity.PrimaryKeys : [];
    if (pks.length > 0 && pks[0]?.Name?.trim().toLowerCase() === targetCol) {
        return {
            AccessPath: 'PrimaryKey',
            IndexName: null,
            IndexType: 'BTree',
            IsUnique: true,
            HasFilter: false,
            FilterDefinition: null,
            IncludeColumns: [],
        };
    }
    if (typeof entity.IsUniqueFieldSet === 'function' && entity.IsUniqueFieldSet([columnName])) {
        return {
            AccessPath: 'UniqueIndex',
            IndexName: null,
            IndexType: 'BTree',
            IsUnique: true,
            HasFilter: false,
            FilterDefinition: null,
            IncludeColumns: [],
        };
    }
    // Without active index catalog rows, we do not know whether an index exists on this column.
    return activeIndexes.length === 0 ? unknownAccess : tableScan;
}

function estimateReferenceCardinality(entity: EntityInfo, field: EntityFieldInfo): 'OneToOne' | 'ManyToOne' {
    const targetCol = field.Name.trim().toLowerCase();
    const pks = Array.isArray(entity.PrimaryKeys) ? entity.PrimaryKeys : [];
    if (pks.length === 1 && pks[0]?.Name?.trim().toLowerCase() === targetCol) {
        return 'OneToOne';
    }
    const activeIndexes: readonly EntityIndexInfo[] = Array.isArray(entity.ActiveIndexes) ? entity.ActiveIndexes : [];
    if (activeIndexes.length > 0) {
        // When catalog indexes are loaded, trust them over legacy EntityField.IsUnique (which on
        // PostgreSQL marks every column participating in a composite UNIQUE constraint).
        const fieldNameById = buildEntityFieldNameMap(entity);
        for (const idx of activeIndexes) {
            const hasFilter = typeof idx.FilterDefinition === 'string' && idx.FilterDefinition.trim().length > 0;
            if (!idx.IsUnique || hasFilter) {
                continue;
            }
            const keys = idx.KeyFields ?? [];
            const keyName = keys[0] ? resolveIndexFieldName(keys[0], fieldNameById)?.toLowerCase() : undefined;
            if (keys.length === 1 && keyName === targetCol) {
                return 'OneToOne';
            }
        }
        return 'ManyToOne';
    }
    if (typeof entity.IsUniqueFieldSet === 'function' && entity.IsUniqueFieldSet([field.Name])) {
        return 'OneToOne';
    }
    return 'ManyToOne';
}

function finiteRowCount(entity: EntityInfo | null | undefined): number | null {
    if (!entity) {
        return null;
    }
    const rc = entity.RowCount;
    return typeof rc === 'number' && Number.isFinite(rc) && rc >= 0 ? rc : null;
}

/**
 * Metadata-scale derived edge provider that projects `References` (FK), `Is A` (IS-A parent),
 * and `Field Of` edges directly from loaded `ctx.Provider.Entities` metadata with zero database queries.
 *
 * `References` edges carry directional physical index & cardinality attributes (`ForwardAccess`,
 * `ReverseAccess`, `EstimatedCardinality`, row counts, and entity statuses) for weighted schema
 * path ranking (MJ #6956) without introducing any new edge type.
 */
@RegisterClass(BaseGraphEdgeProvider, 'EntityMetadataEdgeProvider')
export class EntityMetadataEdgeProvider extends BaseGraphEdgeProvider<EntityMetadataEdgeProviderConfig> {
    public override async GetEdges(
        request: GraphEdgeRequest,
        ctx: GraphProviderContext<EntityMetadataEdgeProviderConfig>,
    ): Promise<GraphEdgeView[]> {
        const includeList = ctx.Config?.Include ?? ['References', 'IsA', 'FieldOf'];
        const includeSet = new Set(includeList);
        if (includeSet.has('References') && typeof ctx.Provider.EnsureEntityIndexesLoaded === 'function') {
            await ctx.Provider.EnsureEntityIndexesLoaded(ctx.User);
        }
        const entities = ctx.Provider.Entities ?? [];
        const entitiesMetaEntity = ctx.Provider.EntityByName('MJ: Entities');
        const fieldsMetaEntity = ctx.Provider.EntityByName('MJ: Entity Fields');

        const frontierEntityIds = new UUIDSet();
        const frontierFieldIds = new UUIDSet();
        if (request.Nodes.length === 0) {
            return [];
        }
        for (const n of request.Nodes) {
            const nameLower = n.EntityName.trim().toLowerCase();
            if (nameLower === 'mj: entities' || nameLower === 'entities') {
                frontierEntityIds.Add(n.RecordID);
            } else if (nameLower === 'mj: entity fields' || nameLower === 'entity fields') {
                frontierFieldIds.Add(n.RecordID);
            }
        }

        const wantOut = request.Direction === 'Out' || request.Direction === 'Both';
        const wantIn = request.Direction === 'In' || request.Direction === 'Both';
        const edges: GraphEdgeView[] = [];

        for (const entity of entities) {
            const entityNode: GraphNodeRef = {
                EntityName: 'MJ: Entities',
                EntityID: entitiesMetaEntity?.ID,
                RecordID: entity.ID,
            };

            // 1. Is A (Entity -> ParentEntity)
            if (includeSet.has('IsA') && entity.ParentID && MatchesEdgeTypeFilter('Is A', request.EdgeTypes)) {
                const matchFrontier =
                    (wantOut && frontierEntityIds.Has(entity.ID)) ||
                    (wantIn && frontierEntityIds.Has(entity.ParentID));
                if (matchFrontier) {
                    const parentNode: GraphNodeRef = {
                        EntityName: 'MJ: Entities',
                        EntityID: entitiesMetaEntity?.ID,
                        RecordID: entity.ParentID,
                    };
                    const sKey = FormatGraphNodeKey(entityNode.EntityID ?? entityNode.EntityName, entityNode.RecordID);
                    const tKey = FormatGraphNodeKey(parentNode.EntityID ?? parentNode.EntityName, parentNode.RecordID);
                    edges.push({
                        ID: `derived:EntityMetadataEdgeProvider:Is A:${sKey}:${tKey}`,
                        GraphName: ctx.Graph.Name,
                        TypeName: 'Is A',
                        InverseTypeName: 'Has Subtype',
                        Source: entityNode,
                        Target: parentNode,
                        IsDirected: true,
                        Weight: 1.0,
                        Description: `${entity.Name} IS-A ${entity.ParentEntityInfo?.Name ?? entity.ParentID}`,
                        Attributes: null,
                        Origin: 'Derived',
                        Status: 'Approved',
                        Confidence: null,
                    });
                }
            }

            for (const field of entity.Fields ?? []) {
                // 2. References (Entity -> RelatedEntity via FK field)
                if (
                    includeSet.has('References') &&
                    field.RelatedEntityID &&
                    MatchesEdgeTypeFilter('References', request.EdgeTypes)
                ) {
                    const matchFrontier =
                        (wantOut && frontierEntityIds.Has(entity.ID)) ||
                        (wantIn && frontierEntityIds.Has(field.RelatedEntityID));
                    if (matchFrontier) {
                        const targetEntity = ctx.Provider.EntityByID(field.RelatedEntityID);
                        const targetFieldName =
                            field.RelatedEntityFieldName ||
                            (targetEntity && targetEntity.PrimaryKeys.length === 1 ? targetEntity.FirstPrimaryKey?.Name : null) || // first-pk-ok: single-column FK target fallback when RelatedEntityFieldName is unset
                            null;
                        const targetNode: GraphNodeRef = {
                            EntityName: 'MJ: Entities',
                            EntityID: entitiesMetaEntity?.ID,
                            RecordID: field.RelatedEntityID,
                        };
                        const sKey = FormatGraphNodeKey(
                            entityNode.EntityID ?? entityNode.EntityName,
                            entityNode.RecordID,
                        );
                        const tKey = FormatGraphNodeKey(
                            targetNode.EntityID ?? targetNode.EntityName,
                            targetNode.RecordID,
                        );
                        const attributes: EntityReferenceEdgeAttributes = {
                            FieldName: field.Name,
                            FieldID: field.ID,
                            TargetFieldName: targetFieldName,
                            SourceRowCount: finiteRowCount(entity),
                            TargetRowCount: finiteRowCount(targetEntity),
                            SourceStatus: entity.Status ?? 'Active',
                            TargetStatus: targetEntity?.Status ?? null,
                            EstimatedCardinality: estimateReferenceCardinality(entity, field),
                            ForwardAccess: EvaluateEntityColumnAccess(targetEntity, targetFieldName),
                            ReverseAccess: EvaluateEntityColumnAccess(entity, field.Name),
                        };
                        edges.push({
                            ID: `derived:EntityMetadataEdgeProvider:References:${sKey}:${tKey}:${field.Name}`,
                            GraphName: ctx.Graph.Name,
                            TypeName: 'References',
                            InverseTypeName: 'Referenced By',
                            Source: entityNode,
                            Target: targetNode,
                            IsDirected: true,
                            Weight: 0.6,
                            Description: `${entity.Name}.${field.Name} references ${field.RelatedEntity ?? field.RelatedEntityID}`,
                            Attributes: attributes,
                            Origin: 'Derived',
                            Status: 'Approved',
                            Confidence: null,
                        });
                    }
                }

                // 3. Field Of (Entity Field -> Entity) — only when expanding around a field or enumerating when requested
                if (
                    includeSet.has('FieldOf') &&
                    MatchesEdgeTypeFilter('Field Of', request.EdgeTypes) &&
                    ((wantOut && frontierFieldIds.Has(field.ID)) ||
                        (wantIn && frontierFieldIds.Size > 0 && frontierEntityIds.Has(entity.ID)))
                ) {
                    const fieldNode: GraphNodeRef = {
                        EntityName: 'MJ: Entity Fields',
                        EntityID: fieldsMetaEntity?.ID,
                        RecordID: field.ID,
                    };
                    const sKey = FormatGraphNodeKey(fieldNode.EntityID ?? fieldNode.EntityName, fieldNode.RecordID);
                    const tKey = FormatGraphNodeKey(entityNode.EntityID ?? entityNode.EntityName, entityNode.RecordID);
                    edges.push({
                        ID: `derived:EntityMetadataEdgeProvider:Field Of:${sKey}:${tKey}`,
                        GraphName: ctx.Graph.Name,
                        TypeName: 'Field Of',
                        InverseTypeName: 'Has Field',
                        Source: fieldNode,
                        Target: entityNode,
                        IsDirected: true,
                        Weight: 1.0,
                        Description: `${entity.Name}.${field.Name} is a field of ${entity.Name}`,
                        Attributes: { FieldName: field.Name },
                        Origin: 'Derived',
                        Status: 'Approved',
                        Confidence: null,
                    });
                }
            }
        }

        return edges;
    }
}

/** Tree-shaking anchor for {@link EntityMetadataEdgeProvider}. */
export function LoadEntityMetadataEdgeProvider(): void {
    void EntityMetadataEdgeProvider;
}
