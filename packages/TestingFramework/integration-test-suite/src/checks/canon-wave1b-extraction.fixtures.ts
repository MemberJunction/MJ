/**
 * @fileoverview Shared database fixtures for the `canon-wave1b-extraction` (IT201) and
 * `canon-wave1b-per-source-graphs` (IT204) check files: Canon graphs, content sources/items/chunks,
 * throwaway users, cleanup, and live `GraphStage` contexts backed by real `EntityGraphOverlayStore`.
 */

import { randomUUID } from 'node:crypto';
import { CompositeKey, RunView, ServerOperationScopeManager, UserInfo } from '@memberjunction/core';
import {
    KnowledgeHubMetadataEngine,
    MJContentFileTypeEntity,
    MJContentItemChunkEntity,
    MJContentItemEntity,
    MJContentItemTagEntity,
    MJContentSourceEntity,
    MJContentSourceTypeEntity,
    MJContentTypeEntity,
    MJGraphConceptEntity,
    MJGraphEdgeEntity,
    MJGraphEdgeTypeEntity,
    MJGraphEntity,
    MJGraphPermissionEntity,
    MJUserEntity,
} from '@memberjunction/core-entities';
import {
    ClassifiedTag,
    ExtractSectionConceptsRequest,
    StageContext,
    SynthesizedGraphConcept,
    SynthesizedGraphEdge,
    WorkingRecord,
    WorkingRecordIdentity,
} from '@memberjunction/content-pipeline-base';
import {
    EntityGraphOverlayStore,
    EXTRACTION_SECTION_ALIAS,
    TAG_STAGE,
} from '@memberjunction/content-pipeline';
import { EscapeSQLString } from '@memberjunction/global';
import { Assert } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext } from '@memberjunction/testing-integration';
import {
    BuildDeterministicDbVectorAdapter,
    DESCRIBED_ENTITY_NAME,
} from './canon-wave1b-extraction-vector-adapter';

export { DESCRIBED_ENTITY_NAME } from './canon-wave1b-extraction-vector-adapter';

export const CANON_WAVE1B_BUNDLE = 'canon-wave1b-extraction';
const BUNDLE = CANON_WAVE1B_BUNDLE;
export const FIXTURE_TAG = '(mj-integration-test — safe to delete)';

interface SqlExecProvider {
    PlatformKey?: string;
    ExecuteSQL?<T>(query: string): Promise<T[]>;
}

export type CleanupFn = () => Promise<void>;

export interface DbFixture {
    readonly Graph: MJGraphEntity;
    readonly Source: MJContentSourceEntity;
    readonly Item: MJContentItemEntity;
    readonly Chunks: MJContentItemChunkEntity[];
}

export interface DbFixtureNoGraph {
    readonly Source: MJContentSourceEntity;
    readonly Item: MJContentItemEntity;
    readonly Chunks: MJContentItemChunkEntity[];
}

export interface SeedConceptOptions {
    Name: string;
    Status: MJGraphConceptEntity['Status'];
    Origin: MJGraphConceptEntity['Origin'];
    Description: string;
    Specification?: string;
    Synonyms?: string[];
    ConceptTypeID: string;
    AuthorityTierID?: string | null;
    ParentID?: string | null;
}

// ─── SQL / Cleanup Utilities ──────────────────────────────────────────────────

function getSqlExecProvider(ctx: IntegrationCheckContext): SqlExecProvider {
    return ctx.Provider as IntegrationCheckContext['Provider'] & SqlExecProvider;
}

function isPostgres(ctx: IntegrationCheckContext): boolean {
    return getSqlExecProvider(ctx).PlatformKey === 'postgresql';
}

function qIdent(ctx: IntegrationCheckContext, name: string): string {
    return isPostgres(ctx) ? `"${name}"` : `[${name}]`;
}

function qTable(ctx: IntegrationCheckContext, table: string): string {
    const schema = ctx.Schema || '__mj';
    return isPostgres(ctx) ? `"${schema}"."${table}"` : `[${schema}].[${table}]`;
}

type SqlColumnValue = string | number | boolean | Date | null;

async function execSql<T = Record<string, SqlColumnValue>>(ctx: IntegrationCheckContext, sql: string): Promise<T[]> {
    const p = getSqlExecProvider(ctx);
    Assert(typeof p.ExecuteSQL === 'function', 'Integration provider must support ExecuteSQL');
    return p.ExecuteSQL!<T>(sql);
}

export async function DeleteRecordChangesForRecord(
    ctx: IntegrationCheckContext,
    entityName: string,
    recordId: string,
): Promise<void> {
    const entity = ctx.Provider.EntityByName(entityName);
    if (!entity) return;
    const rcTable = qTable(ctx, 'RecordChange');
    const safeId = EscapeSQLString(recordId.toLowerCase());
    await execSql(
        ctx,
        `DELETE FROM ${rcTable} WHERE ${qIdent(ctx, 'EntityID')} = '${entity.ID}' AND LOWER(${qIdent(ctx, 'RecordID')}) IN ('${safeId}', 'id|${safeId}')`,
    );
}

export async function DeleteEntitiesByFilter(
    ctx: IntegrationCheckContext,
    entityName: string,
    extraFilter: string,
): Promise<void> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const res = await rv.RunView<{ ID: string }>(
        { EntityName: entityName, ExtraFilter: extraFilter, Fields: ['ID'], ResultType: 'simple' },
        ctx.User,
    );
    if (!res.Success || !Array.isArray(res.Results)) return;
    for (const row of res.Results) {
        await DeleteRecordChangesForRecord(ctx, entityName, row.ID);
        const entity = await ctx.Provider.GetEntityObject(entityName, ctx.User);
        if (await entity.InnerLoad(CompositeKey.FromID(row.ID))) {
            await entity.Delete();
        }
    }
}

export async function RunCleanups(cleanups: CleanupFn[], primaryFailed: boolean): Promise<void> {
    const errors: string[] = [];
    for (let i = cleanups.length - 1; i >= 0; i--) {
        try {
            await cleanups[i]();
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            errors.push(`cleanup[${i}]: ${msg}`);
            console.error(`[${BUNDLE}] Cleanup step ${i} failed: ${msg}`);
        }
    }
    if (errors.length > 0 && !primaryFailed) {
        throw new Error(`${BUNDLE} teardown encountered ${errors.length} error(s): ${errors.join('; ')}`);
    }
}

// ─── Graph / Source / User / Concept Fixture Builders ─────────────────────────

/** Creates a Canon test graph whose cleanup clears `ParentID` and deletes permissions, edges, and concepts first. */
export async function CreateFixtureGraph(
    ctx: IntegrationCheckContext,
    cleanups: CleanupFn[],
    suffix: string,
    graphTypeName = 'Canon',
): Promise<MJGraphEntity> {
    const gtRes = await RunView.FromMetadataProvider(ctx.Provider).RunView<{ ID: string }>(
        { EntityName: 'MJ: Graph Types', ExtraFilter: `Name = '${EscapeSQLString(graphTypeName)}'`, Fields: ['ID'], ResultType: 'simple', MaxRows: 1 },
        ctx.User,
    );
    Assert(gtRes.Success && gtRes.Results.length > 0, `Seeded '${graphTypeName}' GraphType must exist`);
    const graph = await ctx.Provider.GetEntityObject<MJGraphEntity>('MJ: Graphs', ctx.User);
    graph.NewRecord();
    graph.Name = `W1B Graph ${suffix} ${FIXTURE_TAG}`;
    graph.GraphTypeID = gtRes.Results[0].ID;
    graph.LoadMode = 'OnDemand';
    graph.Status = 'Active';
    Assert(await graph.Save(), `Failed saving Graph: ${graph.LatestResult?.CompleteMessage}`);

    cleanups.push(async () => {
        const safeGraphId = EscapeSQLString(graph.ID);
        // Wave 4 (Slice 4.2 / W1B_M4): GraphStage records proposals + review requests referencing
        // concepts and edges via FK_AIAgentProposal_AppliedConcept / FK_AIAgentProposal_AppliedEdge.
        // Clean up proposal sources, proposals, and their linked review requests before deleting edges/concepts.
        if (ctx.Provider.EntityByName('MJ: AI Agent Learning Cycle Proposals')) {
            const rvCleanup = RunView.FromMetadataProvider(ctx.Provider);
            const [edgeIdRes, conceptIdRes] = await rvCleanup.RunViews(
                [
                    { EntityName: 'MJ: Graph Edges', Fields: ['ID'], ExtraFilter: `GraphID = '${safeGraphId}'`, ResultType: 'simple', IgnoreMaxRows: true },
                    { EntityName: 'MJ: Graph Concepts', Fields: ['ID'], ExtraFilter: `GraphID = '${safeGraphId}'`, ResultType: 'simple', IgnoreMaxRows: true },
                ],
                ctx.User,
            );
            const edgeIds = ((edgeIdRes?.Results ?? []) as Array<{ ID: string }>).map((r) => r.ID).filter(Boolean);
            const conceptIds = ((conceptIdRes?.Results ?? []) as Array<{ ID: string }>).map((r) => r.ID).filter(Boolean);
            const propClauses: string[] = [`PrimaryScopeRecordID = '${safeGraphId}'`];
            if (conceptIds.length > 0) {
                propClauses.push(`AppliedGraphConceptID IN (${conceptIds.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`);
            }
            if (edgeIds.length > 0) {
                propClauses.push(`AppliedGraphEdgeID IN (${edgeIds.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`);
            }
            const propRes = await rvCleanup.RunView<{ ID: string; ApprovalRequestID: string | null }>(
                {
                    EntityName: 'MJ: AI Agent Learning Cycle Proposals',
                    Fields: ['ID', 'ApprovalRequestID'],
                    ExtraFilter: propClauses.join(' OR '),
                    ResultType: 'simple',
                    IgnoreMaxRows: true,
                },
                ctx.User,
            );
            const propRows = propRes.Success ? (propRes.Results ?? []) : [];
            const propIds = propRows.map((p) => p.ID).filter(Boolean);
            const reqIds = propRows.map((p) => p.ApprovalRequestID).filter((id): id is string => typeof id === 'string' && id.length > 0);
            if (propIds.length > 0) {
                const propIn = propIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
                await DeleteEntitiesByFilter(ctx, 'MJ: AI Agent Learning Cycle Proposal Sources', `ProposalID IN (${propIn})`);
                await DeleteEntitiesByFilter(ctx, 'MJ: AI Agent Learning Cycle Proposals', `ID IN (${propIn})`);
            }
            if (reqIds.length > 0) {
                const reqIn = reqIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
                await DeleteEntitiesByFilter(ctx, 'MJ: AI Agent Requests', `ID IN (${reqIn})`);
            }
        }
        await DeleteEntitiesByFilter(ctx, 'MJ: Graph Permissions', `GraphID = '${safeGraphId}'`);
        await DeleteEntitiesByFilter(ctx, 'MJ: Graph Edges', `GraphID = '${safeGraphId}'`);
        await execSql(
            ctx,
            `UPDATE ${qTable(ctx, 'GraphConcept')} SET ${qIdent(ctx, 'ParentID')} = NULL WHERE ${qIdent(ctx, 'GraphID')} = '${safeGraphId}'`,
        );
        await DeleteEntitiesByFilter(ctx, 'MJ: Graph Concepts', `GraphID = '${safeGraphId}'`);
        await DeleteRecordChangesForRecord(ctx, 'MJ: Graphs', graph.ID);
        await graph.Delete();
    });
    return graph;
}

/** Creates a throwaway non-admin MJ User with zero roles for isolation checks. */
export async function CreateThrowawayUser(
    ctx: IntegrationCheckContext,
    suffix: string,
    cleanups: CleanupFn[],
): Promise<UserInfo> {
    const user = await ctx.Provider.GetEntityObject<MJUserEntity>('MJ: Users', ctx.User);
    user.NewRecord();
    user.Name = `w1b-user-${suffix}`;
    user.FirstName = 'W1B';
    user.LastName = suffix;
    user.Email = `w1b-${suffix}@integration.test`;
    user.Type = 'User';
    user.IsActive = true;
    Assert(await user.Save(), `Failed saving throwaway user: ${user.LatestResult?.CompleteMessage}`);
    cleanups.push(async () => {
        await DeleteRecordChangesForRecord(ctx, 'MJ: Users', user.ID);
        await user.Delete();
    });
    return new UserInfo(ctx.Provider, {
        ID: user.ID,
        Name: user.Name,
        Email: user.Email,
        FirstName: user.FirstName,
        LastName: user.LastName,
        IsActive: true,
        Type: 'User',
        UserRoles: [],
    });
}

/** Grants (or updates an existing creator-bootstrapped) `MJ: Graph Permissions` row on `graph` to a user or role. */
export async function GrantGraphPermission(
    ctx: IntegrationCheckContext,
    cleanups: CleanupFn[],
    graph: MJGraphEntity,
    principal: { UserID: string } | { RoleID: string },
    level: MJGraphPermissionEntity['PermissionLevel'] = 'Read',
): Promise<MJGraphPermissionEntity> {
    const principalFilter =
        'UserID' in principal
            ? `UserID = '${EscapeSQLString(principal.UserID)}'`
            : `RoleID = '${EscapeSQLString(principal.RoleID)}'`;
    const existingRes = await RunView.FromMetadataProvider(ctx.Provider).RunView<MJGraphPermissionEntity>(
        {
            EntityName: 'MJ: Graph Permissions',
            ExtraFilter: `GraphID = '${EscapeSQLString(graph.ID)}' AND ${principalFilter}`,
            ResultType: 'entity_object',
            MaxRows: 1,
        },
        ctx.User,
    );
    Assert(existingRes.Success, `Failed checking existing graph permission: ${existingRes.ErrorMessage}`);
    if (existingRes.Results.length > 0) {
        const existing = existingRes.Results[0];
        const priorLevel = existing.PermissionLevel;
        if (priorLevel !== level) {
            existing.PermissionLevel = level;
            Assert(await existing.Save(), `Failed updating existing graph permission: ${existing.LatestResult?.CompleteMessage}`);
            cleanups.push(async () => {
                const reload = await ctx.Provider.GetEntityObject<MJGraphPermissionEntity>('MJ: Graph Permissions', ctx.User);
                if (await reload.Load(existing.ID)) {
                    reload.PermissionLevel = priorLevel;
                    await reload.Save();
                }
            });
        }
        return existing;
    }

    const grant = await ctx.Provider.GetEntityObject<MJGraphPermissionEntity>('MJ: Graph Permissions', ctx.User);
    grant.NewRecord();
    grant.GraphID = graph.ID;
    grant.UserID = 'UserID' in principal ? principal.UserID : null;
    grant.RoleID = 'RoleID' in principal ? principal.RoleID : null;
    grant.PermissionLevel = level;
    Assert(await grant.Save(), `Failed saving graph permission: ${grant.LatestResult?.CompleteMessage}`);
    cleanups.push(async () => {
        await DeleteEntitiesByFilter(ctx, 'MJ: Graph Permissions', `ID = '${EscapeSQLString(grant.ID)}'`);
    });
    return grant;
}

/** Seeds a `MJ: Graph Concepts` row directly in the database. */
export async function SeedConcept(
    ctx: IntegrationCheckContext,
    graph: MJGraphEntity,
    options: SeedConceptOptions,
): Promise<MJGraphConceptEntity> {
    const concept = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
    concept.NewRecord();
    concept.GraphID = graph.ID;
    concept.Name = options.Name;
    concept.Status = options.Status;
    concept.Origin = options.Origin;
    concept.Description = options.Description;
    concept.Specification = options.Specification ?? null;
    concept.Synonyms = options.Synonyms && options.Synonyms.length > 0 ? JSON.stringify(options.Synonyms) : null;
    concept.ConceptTypeID = options.ConceptTypeID;
    concept.AuthorityTierID = options.AuthorityTierID ?? null;
    concept.ParentID = options.ParentID ?? null;
    Assert(await concept.Save(), `Failed saving seed concept '${options.Name}': ${concept.LatestResult?.CompleteMessage}`);
    return concept;
}

/** Seeds a `SourcedFrom` provenance edge from a concept to a content chunk. */
export async function SeedSourcedFrom(
    ctx: IntegrationCheckContext,
    graph: MJGraphEntity,
    conceptID: string,
    chunkID: string,
): Promise<void> {
    const etRes = await RunView.FromMetadataProvider(ctx.Provider).RunView<MJGraphEdgeTypeEntity>(
        { EntityName: 'MJ: Graph Edge Types', ExtraFilter: `Name = 'SourcedFrom'`, ResultType: 'simple', MaxRows: 1 },
        ctx.User,
    );
    Assert(etRes.Success && etRes.Results.length === 1, 'Seeded SourcedFrom GraphEdgeType must exist');
    const conceptsEntity = ctx.Provider.EntityByName('MJ: Graph Concepts');
    const chunksEntity = ctx.Provider.EntityByName('MJ: Content Item Chunks');
    Assert(conceptsEntity != null && chunksEntity != null, 'Graph concept and chunk entities must exist');
    const edge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
    edge.NewRecord();
    edge.GraphID = graph.ID;
    edge.EdgeTypeID = etRes.Results[0].ID;
    edge.SourceEntityID = conceptsEntity!.ID;
    edge.SourceRecordID = conceptID;
    edge.TargetEntityID = chunksEntity!.ID;
    edge.TargetRecordID = chunkID;
    edge.Weight = 1;
    edge.Origin = 'Inferred';
    edge.Status = 'Proposed';
    Assert(await edge.Save(), `Failed saving seed SourcedFrom edge: ${edge.LatestResult?.CompleteMessage}`);
}

export async function CreateDbFixture(
    ctx: IntegrationCheckContext,
    cleanups: CleanupFn[],
    options: {
        suffix: string;
        chunkTexts: readonly string[];
        tags?: readonly string[];
        sourceConfiguration?: StageContext['Configuration'] | null;
        graph?: MJGraphEntity;
        embeddingStatus?: MJContentItemEntity['EmbeddingStatus'];
        omitVectorRecordID?: boolean;
    },
): Promise<DbFixture> {
    const graph = options.graph ?? (await CreateFixtureGraph(ctx, cleanups, options.suffix));
    const base = await createSourceItemAndChunks(ctx, cleanups, {
        suffix: options.suffix,
        chunkTexts: options.chunkTexts,
        tags: options.tags,
        graphID: graph.ID,
        sourceConfiguration:
            options.sourceConfiguration === undefined
                ? { GraphOverlay: { Enabled: true, GraphID: graph.ID } }
                : options.sourceConfiguration,
        embeddingStatus: options.embeddingStatus,
        omitVectorRecordID: options.omitVectorRecordID,
    });
    return { Graph: graph, ...base };
}

/** Creates a Content Source (with `GraphID = null` and graph overlay disabled), Item, and Chunks. */
export async function CreateDbFixtureWithoutGraph(
    ctx: IntegrationCheckContext,
    cleanups: CleanupFn[],
    options: {
        suffix: string;
        chunkTexts: readonly string[];
        sourceConfiguration?: StageContext['Configuration'] | null;
        embeddingStatus?: MJContentItemEntity['EmbeddingStatus'];
    },
): Promise<DbFixtureNoGraph> {
    return createSourceItemAndChunks(ctx, cleanups, {
        suffix: options.suffix,
        chunkTexts: options.chunkTexts,
        graphID: null,
        sourceConfiguration: options.sourceConfiguration ?? null,
        embeddingStatus: options.embeddingStatus,
    });
}

async function createSourceItemAndChunks(
    ctx: IntegrationCheckContext,
    cleanups: CleanupFn[],
    options: {
        suffix: string;
        chunkTexts: readonly string[];
        tags?: readonly string[];
        graphID: string | null;
        sourceConfiguration: StageContext['Configuration'] | null;
        embeddingStatus?: MJContentItemEntity['EmbeddingStatus'];
        omitVectorRecordID?: boolean;
    },
): Promise<DbFixtureNoGraph> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const [ctRes, cstRes, cftRes] = await rv.RunViews(
        [
            { EntityName: 'MJ: Content Types', ResultType: 'simple', MaxRows: 1 },
            { EntityName: 'MJ: Content Source Types', ResultType: 'simple', MaxRows: 1 },
            { EntityName: 'MJ: Content File Types', ResultType: 'simple', MaxRows: 1 },
        ],
        ctx.User,
    );
    Assert(ctRes?.Success && ctRes.Results.length > 0, 'Seeded ContentType must exist');
    Assert(cstRes?.Success && cstRes.Results.length > 0, 'Seeded ContentSourceType must exist');
    Assert(cftRes?.Success && cftRes.Results.length > 0, 'Seeded ContentFileType must exist');

    const contentTypeID = (ctRes.Results[0] as MJContentTypeEntity).ID;
    const sourceTypeID = (cstRes.Results[0] as MJContentSourceTypeEntity).ID;
    const fileTypeID = (cftRes.Results[0] as MJContentFileTypeEntity).ID;

    const source = await ctx.Provider.GetEntityObject<MJContentSourceEntity>('MJ: Content Sources', ctx.User);
    source.NewRecord();
    source.Name = `W1B Source ${options.suffix} ${FIXTURE_TAG}`;
    source.ContentTypeID = contentTypeID;
    source.ContentSourceTypeID = sourceTypeID;
    source.ContentFileTypeID = fileTypeID;
    source.URL = `https://canon.integration.test/${options.suffix}`;
    source.GraphID = options.graphID;
    source.Configuration = options.sourceConfiguration ? JSON.stringify(options.sourceConfiguration) : null;
    // Fixture creation simulates a direct human steward configuring the Content Source (Finding 657).
    const sourceSaved = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => source.Save());
    Assert(sourceSaved, `Failed saving ContentSource: ${source.LatestResult?.CompleteMessage}`);
    cleanups.push(async () => {
        await DeleteRecordChangesForRecord(ctx, 'MJ: Content Sources', source.ID);
        await source.Delete();
    });

    await KnowledgeHubMetadataEngine.Instance.Config(true, ctx.User, ctx.Provider);

    const item = await ctx.Provider.GetEntityObject<MJContentItemEntity>('MJ: Content Items', ctx.User);
    item.NewRecord();
    item.ContentSourceID = source.ID;
    item.ContentTypeID = contentTypeID;
    item.ContentFileTypeID = fileTypeID;
    item.ContentSourceTypeID = sourceTypeID;
    item.URL = `https://canon.integration.test/${options.suffix}/doc.md`;
    item.Name = `W1B Doc ${options.suffix}`;
    item.Description = 'Integration test fixture document';
    item.Text = options.chunkTexts.join('\n\n');
    item.Checksum = randomUUID();
    item.ExtractionStatus = 'Complete';
    item.TaggingStatus = 'Complete';
    item.SegmentationStatus = 'Complete';
    item.EmbeddingStatus = options.embeddingStatus ?? 'Complete';
    Assert(await item.Save(), `Failed saving ContentItem: ${item.LatestResult?.CompleteMessage}`);
    cleanups.push(async () => {
        await DeleteEntitiesByFilter(ctx, 'MJ: Content Item Attributes', `ContentItemID = '${EscapeSQLString(item.ID)}'`);
        await DeleteEntitiesByFilter(ctx, 'MJ: Content Item Tags', `ItemID = '${EscapeSQLString(item.ID)}'`);
        await DeleteEntitiesByFilter(ctx, 'MJ: Content Item Chunks', `ContentItemID = '${EscapeSQLString(item.ID)}'`);
        await DeleteRecordChangesForRecord(ctx, 'MJ: Content Items', item.ID);
        await item.Delete();
    });

    const chunks: MJContentItemChunkEntity[] = [];
    for (let i = 0; i < options.chunkTexts.length; i++) {
        const chunk = await ctx.Provider.GetEntityObject<MJContentItemChunkEntity>('MJ: Content Item Chunks', ctx.User);
        chunk.NewRecord();
        chunk.ContentItemID = item.ID;
        chunk.Sequence = i;
        chunk.SegmentTitle = `Section ${i + 1}`;
        chunk.Text = options.chunkTexts[i];
        chunk.Modality = 'text';
        chunk.TaggingStatus = 'Complete';
        chunk.EmbeddingStatus = 'Complete';
        chunk.VectorRecordID = options.omitVectorRecordID ? null : randomUUID();
        Assert(await chunk.Save(), `Failed saving ContentItemChunk: ${chunk.LatestResult?.CompleteMessage}`);
        chunks.push(chunk);
    }

    for (const tag of options.tags ?? []) {
        const tagRow = await ctx.Provider.GetEntityObject<MJContentItemTagEntity>('MJ: Content Item Tags', ctx.User);
        tagRow.NewRecord();
        tagRow.ItemID = item.ID;
        tagRow.Tag = tag;
        Assert(await tagRow.Save(), `Failed saving ContentItemTag: ${tagRow.LatestResult?.CompleteMessage}`);
    }

    return { Source: source, Item: item, Chunks: chunks };
}

// ─── Graph Inspection & Model Helpers ─────────────────────────────────────────

export const GOVERNED_CONCEPT_FIELDS = [
    'Name',
    'ConceptTypeID',
    'AuthorityTierID',
    'Description',
    'Specification',
    'Synonyms',
    'ParentID',
    'Status',
    'Origin',
    'GraphID',
] as const satisfies readonly (keyof MJGraphConceptEntity)[];

export type ConceptSnapshot = Pick<MJGraphConceptEntity, (typeof GOVERNED_CONCEPT_FIELDS)[number] | 'ID'>;

export async function ReadGraphConcepts(ctx: IntegrationCheckContext, graphID: string): Promise<MJGraphConceptEntity[]> {
    const res = await RunView.FromMetadataProvider(ctx.Provider).RunView<MJGraphConceptEntity>(
        { EntityName: 'MJ: Graph Concepts', ExtraFilter: `GraphID = '${EscapeSQLString(graphID)}'`, ResultType: 'simple' },
        ctx.User,
    );
    Assert(res.Success, `RunView MJ: Graph Concepts failed: ${res.ErrorMessage}`);
    return res.Results;
}

export async function ReadGraphEdges(ctx: IntegrationCheckContext, graphID: string): Promise<MJGraphEdgeEntity[]> {
    const res = await RunView.FromMetadataProvider(ctx.Provider).RunView<MJGraphEdgeEntity>(
        { EntityName: 'MJ: Graph Edges', ExtraFilter: `GraphID = '${EscapeSQLString(graphID)}'`, ResultType: 'simple' },
        ctx.User,
    );
    Assert(res.Success, `RunView MJ: Graph Edges failed: ${res.ErrorMessage}`);
    return res.Results;
}

export function SnapshotConcept(row: MJGraphConceptEntity): ConceptSnapshot {
    const snap: Record<string, string | null> = { ID: row.ID };
    for (const field of GOVERNED_CONCEPT_FIELDS) {
        const value = row[field];
        snap[field] = value == null ? null : String(value);
    }
    return snap as ConceptSnapshot;
}

export type OfferedGroundingTarget = ExtractSectionConceptsRequest['GroundingTargets'][number];

export function FindDescribedEntityTarget(req: ExtractSectionConceptsRequest): OfferedGroundingTarget | undefined {
    return req.GroundingTargets.find((t) => t.Name === DESCRIBED_ENTITY_NAME);
}

export function ModelDescribesEdge(target: OfferedGroundingTarget, conceptName: string, reversed = false): SynthesizedGraphEdge {
    const entityEnd = { EntityName: target.EntityName, RecordID: target.RecordID };
    const conceptEnd = { EntityName: 'MJ: Graph Concepts', RecordID: `concept:${conceptName}` };
    const [from, to] = reversed ? [conceptEnd, entityEnd] : [entityEnd, conceptEnd];
    return {
        EdgeTypeName: 'Describes',
        SourceEntityName: from.EntityName,
        SourceRecordID: from.RecordID,
        TargetEntityName: to.EntityName,
        TargetRecordID: to.RecordID,
        Weight: 0.85,
        Confidence: 0.85,
        Origin: 'Inferred',
        Description: `${reversed ? 'Reversed ' : ''}Describes edge between ${target.Name} and ${conceptName}`,
    };
}

export function ModelConcept(name: string, extra: Partial<SynthesizedGraphConcept> = {}): SynthesizedGraphConcept {
    return { Name: name, ConceptType: 'Policy', Description: `${name}.`, Specification: `${name}.`, Synonyms: [], AuthorityTier: null, Confidence: 0.9, Citations: [], ...extra };
}

export function ModelSourcedFromSection(conceptName: string): SynthesizedGraphEdge {
    return {
        EdgeTypeName: 'SourcedFrom',
        SourceEntityName: 'MJ: Graph Concepts',
        SourceRecordID: `concept:${conceptName}`,
        TargetEntityName: 'MJ: Content Item Chunks',
        TargetRecordID: EXTRACTION_SECTION_ALIAS,
        Weight: 1,
        Confidence: 0.9,
        Origin: 'Inferred',
        Description: `${conceptName} is sourced from this section`,
    };
}

export function BuildWorkingRecord(fixture: Pick<DbFixture, 'Source' | 'Item'>, tags: readonly string[]): WorkingRecord {
    const rec = new WorkingRecord(
        new WorkingRecordIdentity('Content Item', fixture.Item.URL, fixture.Item.ID),
    );
    rec.Propose('Title', fixture.Item.Name, 1.0, 'Extract');
    rec.SetExtension('Pipeline', 'contentSourceID', fixture.Source.ID);
    if (tags.length > 0) {
        rec.SetExtension(
            TAG_STAGE,
            'tags',
            tags.map((Name) => ({ Name, Score: 0.95 } satisfies ClassifiedTag)),
        );
    }
    return rec;
}

/**
 * Builds a live `StageContext` backed by the real `EntityGraphOverlayStore` and, unless
 * `extraConfig` explicitly provides `CanonVectorAdapter` (including `undefined`), a deterministic
 * in-memory `CanonVectorAdapter` wired to the real DB store.
 */
export function BuildLiveStageContext(
    ctx: IntegrationCheckContext,
    overlayOverrides: StageContext['Configuration'],
    extraConfig: StageContext['Configuration'] = {},
    providerOverride?: IntegrationCheckContext['Provider'],
): StageContext {
    const store =
        extraConfig['GraphOverlayStore'] instanceof EntityGraphOverlayStore
            ? (extraConfig['GraphOverlayStore'] as EntityGraphOverlayStore)
            : new EntityGraphOverlayStore();
    const hasExplicitAdapter = Object.prototype.hasOwnProperty.call(extraConfig, 'CanonVectorAdapter');
    const defaultAdapter = hasExplicitAdapter
        ? undefined
        : BuildDeterministicDbVectorAdapter(ctx, store, {
              AutoIndexGraphConcepts: true,
              Provider: providerOverride,
              SettingsOverrides: {
                  PromptConceptMinScore: 0.0,
                  PromptGroundingMinScore: 0.0,
                  ConceptMatchMinScore: 0.95,
              },
          }).Adapter;

    return {
        ContextUser: ctx.User,
        Provider: providerOverride ?? ctx.Provider,
        Configuration: {
            GraphOverlayStore: store,
            GraphOverlay: overlayOverrides,
            ...(defaultAdapter ? { CanonVectorAdapter: defaultAdapter } : {}),
            ...extraConfig,
        },
        IsTest: false,
        Signal: new AbortController().signal,
        ReportProgress: () => {},
        Log: { Info: () => {}, Warning: () => {}, Error: () => {} },
        ResolveAccess: async () => null,
    };
}
