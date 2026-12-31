import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { NormalizeUUID, UUIDSet } from '@memberjunction/global';
import {
    BuildBindingKey,
    ComputeErdFieldSignatureHash,
    CreateDiagramId,
    DIAGRAM_SCHEMA_VERSION,
    DiagramIdsEqual,
    type BindingKey,
    type DiagramDocument,
    type DiagramGroup,
    type DiagramNode,
    type ErdFieldDescriptor,
    type ErdForeignKey,
    type ErdLiveEntity,
    type ErdMetadataSnapshot,
    type ErdPageDrift,
    type LiveDiagramBinding,
    type LiveEntityRecordBinding,
    type ProjectedMember,
} from '@memberjunction/diagram-core';
import type { DiagramStudioSchemaGroup } from '@memberjunction/ng-diagram-studio';

export interface GraphQLExecutableProvider {
    ExecuteGQL(query: string, variables?: Record<string, unknown>): Promise<Record<string, unknown>>;
}

export interface ResolveErdMetadataGqlResponse {
    ResolveDiagramErdMetadata?: {
        Success: boolean;
        SnapshotJson?: string;
        ErrorMessage?: string;
    };
}

export interface ResolveLiveBindingGqlResponse {
    ResolveDiagramLiveBinding?: {
        Success: boolean;
        Status: string;
        FrameJson?: string;
        ErrorMessage?: string;
    };
}

export interface ServerLiveResolutionDto {
    Status: 'ok' | 'restricted' | 'error';
    Members: ProjectedMember[];
    FlsGuardActive: boolean;
    ResolvedAt: string;
    ErrorMessage?: string;
}

export interface CollectedLiveBindingEntry {
    Kind: 'group' | 'node';
    OwnerID: string;
    Binding: LiveDiagramBinding;
    Group?: DiagramGroup;
    Node?: DiagramNode;
}

export const RESOLVE_ERD_METADATA_GQL = `
  query ResolveDiagramErdMetadata($entityIds: [String!]) {
    ResolveDiagramErdMetadata(EntityIDs: $entityIds) {
      Success
      SnapshotJson
      ErrorMessage
    }
  }
`;

export const RESOLVE_LIVE_BINDING_GQL = `
  query ResolveDiagramLiveBinding($bindingJson: String!, $artifactId: String) {
    ResolveDiagramLiveBinding(BindingJson: $bindingJson, ArtifactID: $artifactId) {
      Success
      Status
      FrameJson
      ErrorMessage
    }
  }
`;

export const DEFAULT_ERD_CARD_WIDTH_PX = 264; // default ERD entity card width matching schema column typography
export const DEFAULT_ERD_CARD_HEIGHT_PX = 220; // default ERD entity card height for up to 10 visible columns
export const INCREMENTAL_ERD_CLEARANCE_PX = 24; // minimum gap between incrementally placed ERD cards
export const INCREMENTAL_ERD_MAX_RINGS = 12; // spiral search rings before reporting no-space on dense canvases
export const MAX_HOST_UNDO_HISTORY = 50; // caps in-memory host revision snapshots per viewer instance

export function CreateEmptyErdLiveDiagramDocument(title?: string): DiagramDocument {
    return {
        SchemaVersion: DIAGRAM_SCHEMA_VERSION,
        ID: CreateDiagramId('diag'),
        Title: title || 'Untitled Diagram',
        Direction: 'horizontal',
        Nodes: [],
        Edges: [],
        Groups: [],
        Annotations: [],
        Pages: [{ ID: 'page_1', Name: 'Page 1', Order: 0 }],
        Layers: [{ ID: 'layer_main', PageID: 'page_1', Name: 'Main', Order: 0, Visible: true, Locked: false }],
    };
}

export function IsErdNodeOnPage(nodePageId: string | undefined, activePageId: string): boolean {
    if (!nodePageId) {
        return (
            DiagramIdsEqual(activePageId, 'page_1') ||
            DiagramIdsEqual(activePageId, 'page_default') ||
            DiagramIdsEqual(activePageId, 'page_erd_1') ||
            DiagramIdsEqual(activePageId, 'page-1')
        );
    }
    return DiagramIdsEqual(nodePageId, activePageId);
}

export function CountErdPageDriftItems(drift: ErdPageDrift | null): number {
    if (!drift) return 0;
    return drift.Columns.length + drift.ForeignKeys.length + drift.UnavailableEntityIDs.length;
}

export function AsGraphQLProvider(provider: IMetadataProvider | null | undefined): GraphQLExecutableProvider | null {
    if (!provider) return null;
    if ('ExecuteGQL' in provider && typeof (provider as Partial<GraphQLExecutableProvider>).ExecuteGQL === 'function') {
        return provider as unknown as GraphQLExecutableProvider;
    }
    return null;
}

export function CollectDocumentLiveBindings(doc: DiagramDocument | null | undefined): CollectedLiveBindingEntry[] {
    if (!doc) return [];
    const entries: CollectedLiveBindingEntry[] = [];
    for (const group of doc.Groups) {
        if (group.Binding) {
            entries.push({ Kind: 'group', OwnerID: group.ID, Binding: group.Binding, Group: group });
        }
    }
    for (const node of doc.Nodes) {
        if (node.Card && node.Card.Kind === 'LiveEntityRecord') {
            entries.push({ Kind: 'node', OwnerID: node.ID, Binding: node.Card as LiveEntityRecordBinding, Node: node });
        }
    }
    return entries;
}

export function StripEphemeralLiveNodes(doc: DiagramDocument): DiagramDocument {
    const hasEphemeral =
        doc.Nodes.some((n) => n.Data?.['EphemeralLiveProjection'] === true) ||
        doc.Edges.some((e) => e.ID.startsWith('live_edge_'));
    if (!hasEphemeral) return doc;
    return {
        ...doc,
        Nodes: doc.Nodes.filter((n) => n.Data?.['EphemeralLiveProjection'] !== true),
        Edges: doc.Edges.filter((e) => !e.ID.startsWith('live_edge_')),
    };
}

export function ExtractBindingKeyFromNode(node: DiagramNode): BindingKey | null {
    const dataKey = node.Data?.['BindingKey'];
    if (typeof dataKey === 'string' && dataKey.includes('::')) {
        return dataKey as BindingKey;
    }
    if (node.Card && node.Card.Kind === 'LiveEntityRecord') {
        return BuildBindingKey(node.Card.EntityName, node.Card.RecordID);
    }
    if (node.BoundRecordHandle) {
        return node.BoundRecordHandle.BindingKey;
    }
    return null;
}

export function GroupErdEntitiesBySchema(entities: readonly ErdLiveEntity[]): DiagramStudioSchemaGroup[] {
    const map = new Map<string, ErdLiveEntity[]>();
    for (const entity of entities) {
        const schema = entity.SchemaName || 'dbo';
        const list = map.get(schema) ?? [];
        list.push(entity);
        map.set(schema, list);
    }
    return Array.from(map.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([schemaName, items]) => ({
            SchemaName: schemaName,
            Entities: items
                .sort((a, b) => a.EntityName.localeCompare(b.EntityName))
                .map((e) => ({
                    EntityID: e.EntityID,
                    EntityName: e.EntityName,
                    SchemaName: e.SchemaName,
                })),
        }));
}

export function BuildAuthorizedErdSnapshotFromProvider(
    provider: IMetadataProvider,
    currentUser: UserInfo | null | undefined,
): ErdMetadataSnapshot {
    const capturedAt = new Date().toISOString();
    const entities: ErdLiveEntity[] = [];
    const readableEntityIds: string[] = [];
    const readableFieldsByEntity = new Map<string, UUIDSet>();
    const entityMap = new Map<string, (typeof provider.Entities)[number]>();

    for (const entityInfo of provider.Entities ?? []) {
        if (currentUser && !entityInfo.GetUserPermisions(currentUser).CanRead) continue;
        const deniedLower = new Set<string>();
        if (currentUser) {
            for (const fieldName of entityInfo.GetEffectiveDeniedReadFields(currentUser)) {
                deniedLower.add(fieldName.trim().toLowerCase());
            }
        }
        const fields: ErdFieldDescriptor[] = [];
        const fieldIds = new UUIDSet();

        for (const field of entityInfo.Fields) {
            if (deniedLower.has(field.Name.trim().toLowerCase())) continue;
            fieldIds.Add(field.ID);
            fields.push({
                FieldID: field.ID,
                Name: field.Name,
                Type: field.Type,
                Ordinal: field.Sequence,
                Nullable: field.AllowsNull,
                PrimaryKey: field.IsPrimaryKey,
            });
        }

        const normId = NormalizeUUID(entityInfo.ID);
        readableEntityIds.push(entityInfo.ID);
        readableFieldsByEntity.set(normId, fieldIds);
        entityMap.set(normId, entityInfo);
        entities.push({
            EntityID: entityInfo.ID,
            EntityName: entityInfo.Name,
            SchemaName: entityInfo.SchemaName || 'dbo',
            CapturedAt: capturedAt,
            FieldSignatureHash: ComputeErdFieldSignatureHash(fields),
            Fields: fields,
        });
    }

    const foreignKeys: ErdForeignKey[] = [];
    const seen = new Set<string>();
    for (const child of entityMap.values()) {
        const childKey = NormalizeUUID(child.ID);
        const childFields = readableFieldsByEntity.get(childKey);
        if (!childFields) continue;
        for (const field of child.Fields) {
            if (!field.RelatedEntityID || !childFields.Has(field.ID)) continue;
            const parentKey = NormalizeUUID(field.RelatedEntityID);
            const parent = entityMap.get(parentKey);
            if (!parent || parent.PrimaryKeys.length !== 1) continue;
            const pk = parent.FirstPrimaryKey; // first-pk-ok: FK target is single-column PK
            if (!readableFieldsByEntity.get(parentKey)?.Has(pk.ID)) continue;
            const relId = `${childKey}:${NormalizeUUID(field.ID)}->${parentKey}:${NormalizeUUID(pk.ID)}`;
            if (seen.has(relId)) continue;
            seen.add(relId);
            foreignKeys.push({
                RelationshipID: relId,
                Name: field.Name,
                ChildEntityID: child.ID,
                ParentEntityID: parent.ID,
                Pairs: [{ ChildFieldID: field.ID, ParentFieldID: pk.ID }],
                Optional: field.AllowsNull,
                Unique: field.IsUnique,
            });
        }
    }

    return {
        ComparableEntityIDs: readableEntityIds,
        Entities: entities,
        ForeignKeys: foreignKeys,
    };
}

export function FormatLiveSyncTimeShort(date: Date): string {
    const hh = String(date.getHours()).padStart(2, '0');
    const mm = String(date.getMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
}
