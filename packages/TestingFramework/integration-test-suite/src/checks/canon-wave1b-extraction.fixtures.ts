/**
 * @fileoverview Shared database fixtures for the `canon-wave1b-extraction` (IT201) check files: a Canon
 * graph, content sources with items and chunks, cleanup, and a live `GraphStage` context.
 */

import { randomUUID } from 'node:crypto';
import { CompositeKey, RunView } from '@memberjunction/core';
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
    MJGraphEntity,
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
import { EntityGraphOverlayStore, EXTRACTION_SECTION_ALIAS, TAG_STAGE } from '@memberjunction/content-pipeline';
import { EscapeSQLString } from '@memberjunction/global';
import { Assert } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext } from '@memberjunction/testing-integration';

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

async function deleteRecordChangesForRecord(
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
        await deleteRecordChangesForRecord(ctx, entityName, row.ID);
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

/** A Canon test graph whose cleanup deletes its edges and concepts first. */
async function createFixtureGraph(ctx: IntegrationCheckContext, cleanups: CleanupFn[], suffix: string, graphTypeID: string): Promise<MJGraphEntity> {
    const graph = await ctx.Provider.GetEntityObject<MJGraphEntity>('MJ: Graphs', ctx.User);
    graph.NewRecord();
    graph.Name = `W1B Graph ${suffix} ${FIXTURE_TAG}`;
    graph.GraphTypeID = graphTypeID;
    graph.LoadMode = 'OnDemand';
    graph.Status = 'Active';
    Assert(await graph.Save(), `Failed saving Graph: ${graph.LatestResult?.CompleteMessage}`);

    cleanups.push(async () => {
        await DeleteEntitiesByFilter(ctx, 'MJ: Graph Edges', `GraphID = '${EscapeSQLString(graph.ID)}'`);
        await DeleteEntitiesByFilter(ctx, 'MJ: Graph Concepts', `GraphID = '${EscapeSQLString(graph.ID)}'`);
        await deleteRecordChangesForRecord(ctx, 'MJ: Graphs', graph.ID);
        await graph.Delete();
    });
    return graph;
}

export async function CreateDbFixture(
    ctx: IntegrationCheckContext,
    cleanups: CleanupFn[],
    options: {
        suffix: string;
        chunkTexts: readonly string[];
        tags?: readonly string[];
        sourceConfiguration?: StageContext['Configuration'];
        /** Reuse this graph (and leave its cleanup to whoever created it) instead of creating one. */
        graph?: MJGraphEntity;
    },
): Promise<DbFixture> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const [gtRes, ctRes, cstRes, cftRes] = await rv.RunViews(
        [
            { EntityName: 'MJ: Graph Types', ExtraFilter: `Name = 'Canon'`, ResultType: 'simple' },
            { EntityName: 'MJ: Content Types', ResultType: 'simple', MaxRows: 1 },
            { EntityName: 'MJ: Content Source Types', ResultType: 'simple', MaxRows: 1 },
            { EntityName: 'MJ: Content File Types', ResultType: 'simple', MaxRows: 1 },
        ],
        ctx.User,
    );
    Assert(gtRes?.Success && gtRes.Results.length > 0, 'Seeded Canon GraphType must exist');
    Assert(ctRes?.Success && ctRes.Results.length > 0, 'Seeded ContentType must exist');
    Assert(cstRes?.Success && cstRes.Results.length > 0, 'Seeded ContentSourceType must exist');
    Assert(cftRes?.Success && cftRes.Results.length > 0, 'Seeded ContentFileType must exist');

    const contentTypeID = (ctRes.Results[0] as MJContentTypeEntity).ID;
    const sourceTypeID = (cstRes.Results[0] as MJContentSourceTypeEntity).ID;
    const fileTypeID = (cftRes.Results[0] as MJContentFileTypeEntity).ID;

    const graph = options.graph ?? (await createFixtureGraph(ctx, cleanups, options.suffix, (gtRes.Results[0] as { ID: string }).ID));

    const source = await ctx.Provider.GetEntityObject<MJContentSourceEntity>('MJ: Content Sources', ctx.User);
    source.NewRecord();
    source.Name = `W1B Source ${options.suffix} ${FIXTURE_TAG}`;
    source.ContentTypeID = contentTypeID;
    source.ContentSourceTypeID = sourceTypeID;
    source.ContentFileTypeID = fileTypeID;
    source.URL = `https://canon.integration.test/${options.suffix}`;
    source.GraphID = graph.ID;
    source.Configuration = JSON.stringify(
        options.sourceConfiguration ?? {
            GraphOverlay: { EnableGraphOverlay: true, GraphID: graph.ID },
        },
    );
    Assert(await source.Save(), `Failed saving ContentSource: ${source.LatestResult?.CompleteMessage}`);
    cleanups.push(async () => {
        await deleteRecordChangesForRecord(ctx, 'MJ: Content Sources', source.ID);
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
    item.EmbeddingStatus = 'Complete';
    Assert(await item.Save(), `Failed saving ContentItem: ${item.LatestResult?.CompleteMessage}`);
    cleanups.push(async () => {
        await DeleteEntitiesByFilter(ctx, 'MJ: Content Item Attributes', `ContentItemID = '${EscapeSQLString(item.ID)}'`);
        await DeleteEntitiesByFilter(ctx, 'MJ: Content Item Tags', `ItemID = '${EscapeSQLString(item.ID)}'`);
        await DeleteEntitiesByFilter(ctx, 'MJ: Content Item Chunks', `ContentItemID = '${EscapeSQLString(item.ID)}'`);
        await deleteRecordChangesForRecord(ctx, 'MJ: Content Items', item.ID);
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

    return { Graph: graph, Source: source, Item: item, Chunks: chunks };
}

/** The columns of an existing concept that model output must never change (finding 84). */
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

/** Every concept row of a graph. */
export async function ReadGraphConcepts(ctx: IntegrationCheckContext, graphID: string): Promise<MJGraphConceptEntity[]> {
    const res = await RunView.FromMetadataProvider(ctx.Provider).RunView<MJGraphConceptEntity>(
        { EntityName: 'MJ: Graph Concepts', ExtraFilter: `GraphID = '${EscapeSQLString(graphID)}'`, ResultType: 'simple' },
        ctx.User,
    );
    Assert(res.Success, `RunView MJ: Graph Concepts failed: ${res.ErrorMessage}`);
    return res.Results;
}

/** A concept's ID and governed columns, each as a string or null, for byte-for-byte comparison. */
export function SnapshotConcept(row: MJGraphConceptEntity): ConceptSnapshot {
    const snap: Record<string, string | null> = { ID: row.ID };
    for (const field of GOVERNED_CONCEPT_FIELDS) {
        const value = row[field];
        snap[field] = value == null ? null : String(value);
    }
    return snap as ConceptSnapshot;
}

/**
 * An entity the checks name in a section so it becomes a relevant grounding target (finding 105: only
 * targets the section mentions are offered; the entity catalog is open to every user).
 */
export const DESCRIBED_ENTITY_NAME = 'MJ: Content Items';

export type OfferedGroundingTarget = ExtractSectionConceptsRequest['GroundingTargets'][number];

/** The {@link DESCRIBED_ENTITY_NAME} grounding target offered for a section, if it was offered. */
export function FindDescribedEntityTarget(req: ExtractSectionConceptsRequest): OfferedGroundingTarget | undefined {
    return req.GroundingTargets.find((t) => t.Name === DESCRIBED_ENTITY_NAME);
}

/** A hand-written model `Describes` edge (entity -> concept, the direction its endpoint rows allow). */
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

/** A hand-written model concept (a stub extractor's output, never a recorded model response). */
export function ModelConcept(name: string, extra: Partial<SynthesizedGraphConcept> = {}): SynthesizedGraphConcept {
    return { Name: name, ConceptType: 'Policy', Description: `${name}.`, Specification: `${name}.`, Synonyms: [], AuthorityTier: null, Confidence: 0.9, Citations: [], ...extra };
}

/** A hand-written model `SourcedFrom` edge from a concept to the section being extracted (its provenance). */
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

export function BuildWorkingRecord(fixture: DbFixture, tags: readonly string[]): WorkingRecord {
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

export function BuildLiveStageContext(
    ctx: IntegrationCheckContext,
    overlayOverrides: StageContext['Configuration'],
    extraConfig: StageContext['Configuration'] = {},
): StageContext {
    return {
        ContextUser: ctx.User,
        Provider: ctx.Provider,
        Configuration: {
            GraphOverlayStore: new EntityGraphOverlayStore(),
            GraphOverlay: overlayOverrides,
            ...extraConfig,
        },
        IsTest: false,
        Signal: new AbortController().signal,
        ReportProgress: () => {},
        Log: { Info: () => {}, Warning: () => {}, Error: () => {} },
        ResolveAccess: async () => null,
    };
}
