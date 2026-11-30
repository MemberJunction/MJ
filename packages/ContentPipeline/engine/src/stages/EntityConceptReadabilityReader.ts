/**
 * @fileoverview Database side of the finding-82 rule: which existing concepts every reader of a content
 * item may already read. Reads the facts `GraphConceptProvenancePolicy` reads (each concept's
 * `SourcedFrom` targets, their chunks, items and source records) plus the graph's grants, then applies
 * {@link IsConceptReadableByEveryItemReader}. Any failed or over-large read leaves every concept out.
 *
 * @module @memberjunction/content-pipeline
 */

import { IMetadataProvider, LogError, RunView, UserInfo } from '@memberjunction/core';
import type {
    MJContentItemChunkEntity,
    MJContentItemEntity,
    MJEntityRecordDocumentEntity,
    MJGraphConceptEntity,
    MJGraphEdgeEntity,
    MJGraphPermissionEntity,
} from '@memberjunction/core-entities';
import { UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type { ExistingGraphConceptSeed } from '@memberjunction/content-pipeline-base';
import { WhereAnyOf, WhereEqual } from '../Filters.js';
import {
    type ConceptProvenance,
    type ContentItemAudienceRef,
    IsConceptReadableByEveryItemReader,
} from './GraphPromptCandidates.js';

const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const CONTENT_ITEMS_ENTITY = 'MJ: Content Items';
const CONTENT_CHUNKS_ENTITY = 'MJ: Content Item Chunks';

/** Upper bound on rows one read may return; past it the reader fails closed, like the provenance policy. */
const MAX_READABILITY_ROWS = 5000; // Same bound GraphConceptProvenancePolicy uses

/** Graph permission levels that include `Read` (see `GRAPH_PERMISSION_LEVEL_ACTIONS`). */
const GRAPH_READ_LEVELS: ReadonlySet<MJGraphPermissionEntity['PermissionLevel']> = new Set(['Read', 'Use', 'Approve']);

type ConceptRow = Pick<MJGraphConceptEntity, 'ID' | 'GraphID' | 'Status' | 'Origin' | 'Description' | 'Specification'>;
type SourcedFromRow = Pick<MJGraphEdgeEntity, 'SourceRecordID' | 'TargetEntityID' | 'TargetRecordID'>;
type ChunkRow = Pick<MJContentItemChunkEntity, 'ID' | 'ContentItemID'>;
type ItemRow = Pick<MJContentItemEntity, 'ID' | 'ContentSourceID' | 'EntityRecordDocumentID'>;
type RecordDocRow = Pick<MJEntityRecordDocumentEntity, 'ID' | 'EntityID' | 'RecordID'>;
type GraphPermissionRow = Pick<MJGraphPermissionEntity, 'UserID' | 'RoleID' | 'PermissionLevel'>;

/** One bounded read; `null` when it fails or returns more than {@link MAX_READABILITY_ROWS} rows. */
async function readRows<T>(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    entityName: string,
    fields: string[],
    filter: string,
): Promise<T[] | null> {
    const rv = RunView.FromMetadataProvider(provider);
    const result = await rv.RunView<T>(
        { EntityName: entityName, Fields: fields, ExtraFilter: filter, MaxRows: MAX_READABILITY_ROWS + 1, ResultType: 'simple' },
        contextUser,
    );
    if (!result.Success) {
        LogError(`Graph prompt readability: reading ${entityName} failed: ${result.ErrorMessage}`);
        return null;
    }
    const rows = result.Results ?? [];
    if (rows.length > MAX_READABILITY_ROWS) {
        LogError(`Graph prompt readability: ${entityName} returned more than ${MAX_READABILITY_ROWS} rows; leaving the concepts out.`);
        return null;
    }
    return rows;
}

/**
 * True when every reader of a content item can read the graph, judged by `MJ: Graph Permissions` the
 * way `GraphPermissionProvider` judges it. Reading an item needs a role with an Allow `CanRead` row on
 * `MJ: Content Items`, so it holds when every such role has a Read, Use or Approve grant on the graph
 * and no user has a direct `'None'` row (which beats any role grant). `false` when it cannot be shown.
 */
export async function IsGraphReadableByEveryContentReader(
    graphID: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<boolean> {
    const itemsEntity = provider.EntityByName(CONTENT_ITEMS_ENTITY);
    const readerRoleIDs = (itemsEntity?.Permissions ?? [])
        .filter((p) => !p.IsDeny && p.CanRead && p.RoleID)
        .map((p) => p.RoleID);
    if (readerRoleIDs.length === 0) {
        return false;
    }
    const grants = await readRows<GraphPermissionRow>(
        provider,
        contextUser,
        'MJ: Graph Permissions',
        ['UserID', 'RoleID', 'PermissionLevel'],
        WhereEqual({ GraphID: graphID }),
    );
    if (!grants) {
        return false;
    }
    if (grants.some((g) => g.UserID && g.PermissionLevel === 'None')) {
        return false;
    }
    const grantedRoleIDs = new UUIDSet(grants.filter((g) => g.RoleID && GRAPH_READ_LEVELS.has(g.PermissionLevel)).map((g) => g.RoleID));
    return readerRoleIDs.every((roleID) => grantedRoleIDs.Has(roleID));
}

/** Audience refs for the given item IDs; `null` on a failed read. Items that cannot be read are absent. */
async function loadItemAudiences(
    itemIDs: readonly string[],
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<UUIDMap<ContentItemAudienceRef> | null> {
    const audiences = new UUIDMap<ContentItemAudienceRef>();
    if (itemIDs.length === 0) {
        return audiences;
    }
    const items = await readRows<ItemRow>(provider, contextUser, CONTENT_ITEMS_ENTITY, ['ID', 'ContentSourceID', 'EntityRecordDocumentID'], WhereAnyOf('ID', [...new Set(itemIDs)]));
    if (!items) {
        return null;
    }
    const docIDs = items.map((i) => i.EntityRecordDocumentID).filter((id): id is string => !!id);
    const docs = docIDs.length > 0
        ? await readRows<RecordDocRow>(provider, contextUser, 'MJ: Entity Record Documents', ['ID', 'EntityID', 'RecordID'], WhereAnyOf('ID', [...new Set(docIDs)]))
        : [];
    if (!docs) {
        return null;
    }
    const docKeyByID = new UUIDMap<string>();
    for (const doc of docs) {
        docKeyByID.Set(doc.ID, `${doc.EntityID.trim().toLowerCase()}|${doc.RecordID.trim().toLowerCase()}`);
    }
    for (const item of items) {
        if (item.EntityRecordDocumentID && !docKeyByID.Has(item.EntityRecordDocumentID)) {
            continue; // its source record is unreadable here: leave the item out, so it counts as unresolved
        }
        audiences.Set(item.ID, {
            ItemID: item.ID,
            ContentSourceID: item.ContentSourceID ?? null,
            SourceRecordKey: item.EntityRecordDocumentID ? (docKeyByID.Get(item.EntityRecordDocumentID) ?? null) : null,
        });
    }
    return audiences;
}

/** Each concept's `SourcedFrom` source items; `null` on a failed read. */
async function loadConceptSourceItems(
    conceptIDs: readonly string[],
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{ SourcesByConcept: UUIDMap<{ ItemIDs: string[]; Unresolved: number }>; ItemIDs: string[] } | null> {
    const conceptsEntity = provider.EntityByName(GRAPH_CONCEPTS_ENTITY);
    const chunksEntity = provider.EntityByName(CONTENT_CHUNKS_ENTITY);
    const itemsEntity = provider.EntityByName(CONTENT_ITEMS_ENTITY);
    if (!conceptsEntity || !chunksEntity || !itemsEntity) {
        LogError('Graph prompt readability: graph concept, chunk or item entity metadata is missing.');
        return null;
    }
    const edges = await readRows<SourcedFromRow>(
        provider,
        contextUser,
        'MJ: Graph Edges',
        ['SourceRecordID', 'TargetEntityID', 'TargetRecordID'],
        `${WhereEqual({ SourceEntityID: conceptsEntity.ID, EdgeType: 'SourcedFrom' })} AND (${WhereAnyOf('SourceRecordID', [...conceptIDs])})`,
    );
    if (!edges) {
        return null;
    }
    const chunkIDs = edges.filter((e) => UUIDsEqual(e.TargetEntityID, chunksEntity.ID)).map((e) => e.TargetRecordID);
    const chunks = chunkIDs.length > 0
        ? await readRows<ChunkRow>(provider, contextUser, CONTENT_CHUNKS_ENTITY, ['ID', 'ContentItemID'], WhereAnyOf('ID', [...new Set(chunkIDs)]))
        : [];
    if (!chunks) {
        return null;
    }
    const itemIDByChunkID = new UUIDMap<string>();
    for (const chunk of chunks) {
        itemIDByChunkID.Set(chunk.ID, chunk.ContentItemID);
    }
    const sourcesByConcept = new UUIDMap<{ ItemIDs: string[]; Unresolved: number }>();
    const allItemIDs: string[] = [];
    for (const edge of edges) {
        const sources = sourcesByConcept.Get(edge.SourceRecordID) ?? { ItemIDs: [], Unresolved: 0 };
        const itemID = UUIDsEqual(edge.TargetEntityID, chunksEntity.ID)
            ? itemIDByChunkID.Get(edge.TargetRecordID)
            : UUIDsEqual(edge.TargetEntityID, itemsEntity.ID)
              ? edge.TargetRecordID
              : undefined;
        if (itemID) {
            sources.ItemIDs.push(itemID);
            allItemIDs.push(itemID);
        } else {
            sources.Unresolved++;
        }
        sourcesByConcept.Set(edge.SourceRecordID, sources);
    }
    return { SourcesByConcept: sourcesByConcept, ItemIDs: allItemIDs };
}

/**
 * Of `concepts` (all from `graphID`), the ones every reader of `contentItemID` may already read, with
 * `Description` and `Specification` loaded from the row. A concept whose row is not in `graphID` is
 * left out. Returns `[]` when any read fails.
 */
export async function LoadConceptsReadableByItemReaders(
    graphID: string,
    isCanonGraph: boolean,
    contentItemID: string,
    concepts: readonly ExistingGraphConceptSeed[],
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<ExistingGraphConceptSeed[]> {
    if (concepts.length === 0) {
        return [];
    }
    const conceptIDs = concepts.map((c) => c.ConceptID);
    const [rows, sources] = await Promise.all([
        readRows<ConceptRow>(provider, contextUser, GRAPH_CONCEPTS_ENTITY, ['ID', 'GraphID', 'Status', 'Origin', 'Description', 'Specification'], WhereAnyOf('ID', conceptIDs)),
        loadConceptSourceItems(conceptIDs, contextUser, provider),
    ]);
    if (!rows || !sources) {
        return [];
    }
    const audiences = await loadItemAudiences([contentItemID, ...sources.ItemIDs], contextUser, provider);
    const sectionItem = audiences?.Get(contentItemID);
    if (!audiences || !sectionItem) {
        if (audiences) {
            LogError(`Graph prompt readability: content item '${contentItemID}' could not be read; offering no existing concepts.`);
        }
        return [];
    }

    const rowByID = new UUIDMap<ConceptRow>();
    for (const row of rows) {
        rowByID.Set(row.ID, row);
    }
    const needsGraphCheck = rows.some((r) => (r.Status === 'Approved' && isCanonGraph) || !sources.SourcesByConcept.Has(r.ID));
    const graphReadable = needsGraphCheck ? await IsGraphReadableByEveryContentReader(graphID, contextUser, provider) : false;

    const readable: ExistingGraphConceptSeed[] = [];
    for (const concept of concepts) {
        const row = rowByID.Get(concept.ConceptID);
        if (!row || !UUIDsEqual(row.GraphID, graphID)) {
            continue;
        }
        const conceptSources = sources.SourcesByConcept.Get(row.ID) ?? { ItemIDs: [], Unresolved: 0 };
        const sourceItems: ContentItemAudienceRef[] = [];
        let unresolved = conceptSources.Unresolved;
        for (const itemID of conceptSources.ItemIDs) {
            const audience = audiences.Get(itemID);
            if (audience) {
                sourceItems.push(audience);
            } else {
                unresolved++;
            }
        }
        const provenance: ConceptProvenance = {
            ConceptID: row.ID,
            Status: row.Status,
            Origin: row.Origin,
            SourceItems: sourceItems,
            UnresolvedSourceCount: unresolved,
        };
        if (IsConceptReadableByEveryItemReader(provenance, sectionItem, isCanonGraph, graphReadable)) {
            readable.push({ ...concept, Status: row.Status, Description: row.Description, Specification: row.Specification });
        }
    }
    return readable;
}
