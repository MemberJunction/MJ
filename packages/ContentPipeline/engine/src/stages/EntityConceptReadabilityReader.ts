/**
 * @fileoverview Database side of the finding-82 rule: which existing concepts every reader of a content
 * item may already read. Reads the facts `GraphConceptProvenancePolicy` reads (each concept's
 * `SourcedFrom` targets, their chunks, items and source records) plus the graph's grants, then applies
 * {@link IsConceptReadableByEveryItemReader}. Reads are paged to the end; a failed read throws, so the
 * section fails instead of being extracted without the concepts it should have been offered (finding 109).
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

/** Rows read per page. Reads are paged to the end, so no row limit decides what is offered (finding 109, D38). */
const READABILITY_PAGE_SIZE = 5000; // One round trip covers an ordinary concept; larger ones take more pages

/** IDs per `IN (...)`-style filter, so a concept with many sources never builds one huge filter. */
const READABILITY_ID_BATCH_SIZE = 300; // Keeps each filter well under SQL Server and PostgreSQL statement limits

/** Graph permission levels that include `Read` (see `GRAPH_PERMISSION_LEVEL_ACTIONS`). */
const GRAPH_READ_LEVELS: ReadonlySet<MJGraphPermissionEntity['PermissionLevel']> = new Set(['Read', 'Use', 'Approve']);

type ConceptRow = Pick<MJGraphConceptEntity, 'ID' | 'GraphID' | 'Status' | 'Origin' | 'Description' | 'Specification'>;
type SourcedFromRow = Pick<MJGraphEdgeEntity, 'SourceRecordID' | 'TargetEntityID' | 'TargetRecordID'>;
type ChunkRow = Pick<MJContentItemChunkEntity, 'ID' | 'ContentItemID'>;
type ItemRow = Pick<MJContentItemEntity, 'ID' | 'ContentSourceID' | 'EntityRecordDocumentID'>;
type RecordDocRow = Pick<MJEntityRecordDocumentEntity, 'ID' | 'EntityID' | 'RecordID'>;
type GraphPermissionRow = Pick<MJGraphPermissionEntity, 'UserID' | 'RoleID' | 'PermissionLevel'>;
type MultiGraphPermissionRow = Pick<MJGraphPermissionEntity, 'GraphID' | 'UserID' | 'RoleID' | 'PermissionLevel'>;

/**
 * A read the readability rule needs failed. The concepts cannot be judged, so the caller fails the
 * section (Retry, no hash saved) instead of extracting it without them (finding 109).
 */
export class ConceptReadabilityReadError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'ConceptReadabilityReadError';
    }
}

/** Answers that hold for every section of one item, read once per item (finding 114). */
export interface ConceptReadabilityMemo {
    GraphReadableByEveryContentReader?: boolean;
}

/** Every row matching `filter`, read in pages ordered by `ID`. Throws {@link ConceptReadabilityReadError} on a failed read. */
async function readAllRows<T>(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    entityName: string,
    fields: string[],
    filter: string,
): Promise<T[]> {
    const rv = RunView.FromMetadataProvider(provider);
    const rows: T[] = [];
    for (let startRow = 0; ; startRow += READABILITY_PAGE_SIZE) {
        const result = await rv.RunView<T>(
            { EntityName: entityName, Fields: fields, ExtraFilter: filter, OrderBy: 'ID', StartRow: startRow, MaxRows: READABILITY_PAGE_SIZE, ResultType: 'simple' },
            contextUser,
        );
        if (!result.Success) {
            const message = `Graph prompt readability: reading ${entityName} failed: ${result.ErrorMessage}`;
            LogError(message);
            throw new ConceptReadabilityReadError(message);
        }
        const page = result.Results ?? [];
        rows.push(...page);
        if (page.length < READABILITY_PAGE_SIZE) {
            return rows;
        }
    }
}

/** Every row whose `field` is one of `ids` (and that matches `extraFilter`), in ID batches and pages. */
async function readRowsByIDs<T>(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    entityName: string,
    fields: string[],
    field: string,
    ids: readonly string[],
    extraFilter?: string,
): Promise<T[]> {
    const unique = [...new UUIDSet(ids)];
    const rows: T[] = [];
    for (let i = 0; i < unique.length; i += READABILITY_ID_BATCH_SIZE) {
        const idFilter = WhereAnyOf(field, unique.slice(i, i + READABILITY_ID_BATCH_SIZE));
        rows.push(...(await readAllRows<T>(provider, contextUser, entityName, fields, extraFilter ? `${extraFilter} AND (${idFilter})` : idFilter)));
    }
    return rows;
}

/** Roles with an Allow `CanRead` row on `MJ: Content Items`: the roles through which anyone reads content. */
export function ContentReaderRoleIDs(provider: IMetadataProvider): string[] {
    const itemsEntity = provider.EntityByName(CONTENT_ITEMS_ENTITY);
    return [...new UUIDSet((itemsEntity?.Permissions ?? []).filter((p) => !p.IsDeny && p.CanRead && p.RoleID).map((p) => p.RoleID))];
}

/**
 * True when every reader of a content item can read the graph, judged by `MJ: Graph Permissions` the
 * way `GraphPermissionProvider` judges it. Reading an item needs a role with an Allow `CanRead` row on
 * `MJ: Content Items`, so it holds when every such role has a Read, Use or Approve grant on the graph
 * and no user has a direct `'None'` row (which beats any role grant). `false` when no role reads
 * content; throws {@link ConceptReadabilityReadError} when the grants cannot be read.
 */
export async function IsGraphReadableByEveryContentReader(
    graphID: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<boolean> {
    const readerRoleIDs = ContentReaderRoleIDs(provider);
    if (readerRoleIDs.length === 0) {
        return false;
    }
    const grants = await readAllRows<GraphPermissionRow>(
        provider,
        contextUser,
        'MJ: Graph Permissions',
        ['UserID', 'RoleID', 'PermissionLevel'],
        WhereEqual({ GraphID: graphID }),
    );
    if (grants.some((g) => g.UserID && g.PermissionLevel === 'None')) {
        return false;
    }
    const grantedRoleIDs = new UUIDSet(grants.filter((g) => g.RoleID && GRAPH_READ_LEVELS.has(g.PermissionLevel)).map((g) => g.RoleID));
    return readerRoleIDs.every((roleID) => grantedRoleIDs.Has(roleID));
}

/**
 * Finding 124 (D60): true ONLY when:
 *   1. Every reader of `MJ: Content Items` may read `sourceGraphID` (with zero user-direct `'None'`
 *      deny override on `sourceGraphID`), AND
 *   2. Every reader (role or user) holding a Read/Use/Approve grant on ANY graph in `targetGraphIDs`
 *      is ALSO covered by `sourceGraphID`'s non-denied Read/Use/Approve grants (and no other target
 *      graph has an unrestricted grant with both `UserID` and `RoleID` null).
 *
 * Loads `MJ: Graph Permissions` across `[sourceGraphID, ...targetGraphIDs]` in one batched, paged
 * read and throws {@link ConceptReadabilityReadError} on any failed database read so the caller
 * logs the failure and fails closed.
 */
export async function IsGraphReadableByAllTargetGraphReaders(
    sourceGraphID: string,
    targetGraphIDs: readonly string[],
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<boolean> {
    const readerRoleIDs = ContentReaderRoleIDs(provider);
    if (readerRoleIDs.length === 0) {
        return false;
    }
    const uniqueGraphIDs = [...new UUIDSet([sourceGraphID, ...targetGraphIDs].filter((id) => typeof id === 'string' && id.trim().length > 0))];
    if (uniqueGraphIDs.length === 0) {
        return false;
    }
    const allGrants = await readRowsByIDs<MultiGraphPermissionRow>(
        provider,
        contextUser,
        'MJ: Graph Permissions',
        ['GraphID', 'UserID', 'RoleID', 'PermissionLevel'],
        'GraphID',
        uniqueGraphIDs,
    );
    const grantsByGraph = new UUIDMap<MultiGraphPermissionRow[]>();
    for (const grant of allGrants) {
        const list = grantsByGraph.Get(grant.GraphID) ?? [];
        list.push(grant);
        grantsByGraph.Set(grant.GraphID, list);
    }

    const sourceGrants = grantsByGraph.Get(sourceGraphID) ?? [];
    if (sourceGrants.some((g) => g.UserID && g.PermissionLevel === 'None')) {
        return false;
    }
    const sourceRoleIDs = new UUIDSet(
        sourceGrants.filter((g) => g.RoleID && GRAPH_READ_LEVELS.has(g.PermissionLevel)).map((g) => g.RoleID!),
    );
    const sourceUserIDs = new UUIDSet(
        sourceGrants.filter((g) => g.UserID && GRAPH_READ_LEVELS.has(g.PermissionLevel)).map((g) => g.UserID!),
    );
    if (!readerRoleIDs.every((roleID) => sourceRoleIDs.Has(roleID))) {
        return false;
    }

    for (const targetID of uniqueGraphIDs) {
        if (UUIDsEqual(targetID, sourceGraphID)) {
            continue;
        }
        const targetGrants = grantsByGraph.Get(targetID) ?? [];
        const targetDeniedUsers = new UUIDSet(
            targetGrants.filter((g) => g.UserID && g.PermissionLevel === 'None').map((g) => g.UserID!),
        );
        for (const grant of targetGrants) {
            if (!GRAPH_READ_LEVELS.has(grant.PermissionLevel)) {
                continue;
            }
            if (!grant.UserID && !grant.RoleID) {
                return false; // Unrestricted/public grant on target graph cannot be proven covered by sourceGraphID
            }
            if (grant.RoleID) {
                if (!sourceRoleIDs.Has(grant.RoleID)) {
                    return false;
                }
            } else if (grant.UserID && !targetDeniedUsers.Has(grant.UserID) && !sourceUserIDs.Has(grant.UserID)) {
                return false;
            }
        }
    }
    return true;
}

/** Audience refs for the given item IDs. Items that cannot be read are absent; a failed read throws. */
async function loadItemAudiences(
    itemIDs: readonly string[],
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<UUIDMap<ContentItemAudienceRef>> {
    const audiences = new UUIDMap<ContentItemAudienceRef>();
    if (itemIDs.length === 0) {
        return audiences;
    }
    const items = await readRowsByIDs<ItemRow>(provider, contextUser, CONTENT_ITEMS_ENTITY, ['ID', 'ContentSourceID', 'EntityRecordDocumentID'], 'ID', itemIDs);
    const docIDs = items.map((i) => i.EntityRecordDocumentID).filter((id): id is string => !!id);
    const docs = docIDs.length > 0 ? await readRowsByIDs<RecordDocRow>(provider, contextUser, 'MJ: Entity Record Documents', ['ID', 'EntityID', 'RecordID'], 'ID', docIDs) : [];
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

/** Each concept's `SourcedFrom` source items. A failed read throws. */
async function loadConceptSourceItems(
    conceptIDs: readonly string[],
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{ SourcesByConcept: UUIDMap<{ ItemIDs: string[]; Unresolved: number }>; ItemIDs: string[] }> {
    const conceptsEntity = provider.EntityByName(GRAPH_CONCEPTS_ENTITY);
    const chunksEntity = provider.EntityByName(CONTENT_CHUNKS_ENTITY);
    const itemsEntity = provider.EntityByName(CONTENT_ITEMS_ENTITY);
    if (!conceptsEntity || !chunksEntity || !itemsEntity) {
        const message = 'Graph prompt readability: graph concept, chunk or item entity metadata is missing.';
        LogError(message);
        throw new ConceptReadabilityReadError(message);
    }
    const edges = await readRowsByIDs<SourcedFromRow>(
        provider,
        contextUser,
        'MJ: Graph Edges',
        ['SourceRecordID', 'TargetEntityID', 'TargetRecordID'],
        'SourceRecordID',
        conceptIDs,
        WhereEqual({ SourceEntityID: conceptsEntity.ID, EdgeType: 'SourcedFrom' }),
    );
    const chunkIDs = edges.filter((e) => UUIDsEqual(e.TargetEntityID, chunksEntity.ID)).map((e) => e.TargetRecordID);
    const chunks = chunkIDs.length > 0 ? await readRowsByIDs<ChunkRow>(provider, contextUser, CONTENT_CHUNKS_ENTITY, ['ID', 'ContentItemID'], 'ID', chunkIDs) : [];
    const itemIDByChunkID = new UUIDMap<string>();
    for (const chunk of chunks) {
        itemIDByChunkID.Set(chunk.ID, chunk.ContentItemID);
    }
    const sourcesByConcept = new UUIDMap<{ ItemIDs: string[]; Unresolved: number }>();
    const allItemIDs = new UUIDSet();
    for (const edge of edges) {
        const sources = sourcesByConcept.Get(edge.SourceRecordID) ?? { ItemIDs: [], Unresolved: 0 };
        const itemID = UUIDsEqual(edge.TargetEntityID, chunksEntity.ID)
            ? itemIDByChunkID.Get(edge.TargetRecordID)
            : UUIDsEqual(edge.TargetEntityID, itemsEntity.ID)
              ? edge.TargetRecordID
              : undefined;
        if (itemID) {
            sources.ItemIDs.push(itemID);
            allItemIDs.Add(itemID);
        } else {
            sources.Unresolved++;
        }
        sourcesByConcept.Set(edge.SourceRecordID, sources);
    }
    return { SourcesByConcept: sourcesByConcept, ItemIDs: [...allItemIDs] };
}

/**
 * Of `concepts` (all from `graphID`), the ones every reader of `contentItemID` may already read, with
 * `Description` and `Specification` loaded from the row. A concept whose row is not in `graphID` is
 * left out. Every read is paged to the end (finding 109): a concept with many sources is judged on all
 * of them. A failed read, or a section item that cannot be read, throws
 * {@link ConceptReadabilityReadError}, so the caller fails the section rather than extract it without
 * the concepts it should have been offered. `memo` carries the graph-permission answer between the
 * sections of one item (finding 114).
 */
export async function LoadConceptsReadableByItemReaders(
    graphID: string,
    isCanonGraph: boolean,
    contentItemID: string,
    concepts: readonly ExistingGraphConceptSeed[],
    contextUser: UserInfo,
    provider: IMetadataProvider,
    memo: ConceptReadabilityMemo = {},
): Promise<ExistingGraphConceptSeed[]> {
    if (concepts.length === 0) {
        return [];
    }
    const conceptIDs = concepts.map((c) => c.ConceptID);
    const [rows, sources] = await Promise.all([
        readRowsByIDs<ConceptRow>(provider, contextUser, GRAPH_CONCEPTS_ENTITY, ['ID', 'GraphID', 'Status', 'Origin', 'Description', 'Specification'], 'ID', conceptIDs),
        loadConceptSourceItems(conceptIDs, contextUser, provider),
    ]);
    const audiences = await loadItemAudiences([contentItemID, ...sources.ItemIDs], contextUser, provider);
    const sectionItem = audiences.Get(contentItemID);
    if (!sectionItem) {
        const message = `Graph prompt readability: content item '${contentItemID}' could not be read, so its readers cannot be judged.`;
        LogError(message);
        throw new ConceptReadabilityReadError(message);
    }

    const rowByID = new UUIDMap<ConceptRow>();
    for (const row of rows) {
        rowByID.Set(row.ID, row);
    }
    const needsGraphCheck = rows.some((r) => (r.Status === 'Approved' && isCanonGraph) || !sources.SourcesByConcept.Has(r.ID));
    if (needsGraphCheck && memo.GraphReadableByEveryContentReader === undefined) {
        memo.GraphReadableByEveryContentReader = await IsGraphReadableByEveryContentReader(graphID, contextUser, provider);
    }
    const graphReadable = memo.GraphReadableByEveryContentReader ?? false;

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
