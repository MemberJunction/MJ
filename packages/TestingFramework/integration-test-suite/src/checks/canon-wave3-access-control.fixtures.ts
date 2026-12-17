/**
 * @fileoverview Shared cross-database (SQL Server + PostgreSQL) fixture helpers for Canon Wave 3
 * integration checks (`canon-wave3-access-control`, `IT211`).
 */
import { randomUUID } from 'node:crypto';
import { RunView, UserInfo } from '@memberjunction/core';
import { LoadLiveRLSEnforcementState, ReconcileRLSEnforcement } from '@memberjunction/codegen-lib';
import { GenericDatabaseProvider } from '@memberjunction/generic-database-provider';
import { CreateCodeGenConnectionForProvider } from './rls-test-reconcile-helper';
import {
    ArtifactPermissionEngine,
    LoadCoreVisibilityRules,
    LoadGraphEdgeProviders,
    MJArtifactEntity,
    MJArtifactPermissionEntity,
    MJGraphConceptEntity,
    MJGraphEdgeEntity,
    MJGraphEntity,
} from '@memberjunction/core-entities';
import {
    EnsureArtifactPermissionReadHookRegistered,
    EnsureArtifactReadHookRegistered,
    EnsureArtifactVersionReadHookRegistered,
    EnsureCollectionArtifactReadHookRegistered,
    EnsureCollectionPermissionReadHookRegistered,
    EnsureCollectionReadHookRegistered,
    EnsureGraphConceptReadHookRegistered,
    EnsureGraphRecordChangesReadHookRegistered,
    RegisterArtifactPostRunViewProtectedEntityRegistry,
} from '@memberjunction/core-entities-server';
import { SearchEngine, type SearchParams, type SearchResultItem } from '@memberjunction/search-engine';
import { EscapeSQLString } from '@memberjunction/global';
import { Assert } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext } from '@memberjunction/testing-integration';
import {
    DeleteRecordChangesForEntityRecord,
    ExecDialectSQL,
    QuoteIdent,
    QuoteTable,
    type SecurityCleanupFn,
} from './canon-wave2-security.fixtures';

export const W3_FIXTURE_TAG = '(mj-it211-w3 — safe to delete)';

export const W3_STANDARD_READ_ENTITIES = [
    'MJ: Graphs',
    'MJ: Graph Types',
    'MJ: Graph Concept Types',
    'MJ: Graph Authority Tiers',
    'MJ: Graph Edge Types',
    'MJ: Graph Edge Type Endpoints',
    'MJ: Graph Concepts',
    'MJ: Graph Edges',
    'MJ: Graph Links',
    'MJ: Artifacts',
    'MJ: Artifact Versions',
    'MJ: Artifact Permissions',
    'MJ: Content Sources',
    'MJ: Content Items',
    'MJ: Content Item Chunks',
    'MJ: Entity Record Documents',
    'MJ: Companies',
    'MJ: Record Changes',
] as const;

class Wave3SearchEngineHarness extends SearchEngine {
    private readonly _customProvider: IntegrationCheckContext['Provider'];

    public constructor(provider: IntegrationCheckContext['Provider']) {
        super();
        this._customProvider = provider;
    }

    protected override get ProviderToUse(): IntegrationCheckContext['Provider'] {
        return this._customProvider;
    }

    public async RunSearchVisibility(
        results: SearchResultItem[],
        contextUser: UserInfo,
        audienceReaders?: readonly UserInfo[],
    ): Promise<SearchResultItem[]> {
        const filtered = await this.filterByPermissions(results, contextUser);
        if (!audienceReaders || audienceReaders.length === 0) {
            return filtered;
        }
        const params: SearchParams = {
            Query: 'wave3-visibility-check',
            Audience: { Readers: [...audienceReaders] },
        };
        return this.FilterForAudience(filtered, params, contextUser);
    }
}

export async function FilterSearchHitsForAudience(
    hits: SearchResultItem[],
    primaryUser: UserInfo,
    audienceReaders: readonly UserInfo[] | undefined,
    provider: IntegrationCheckContext['Provider'],
): Promise<SearchResultItem[]> {
    const harness = new Wave3SearchEngineHarness(provider);
    return harness.RunSearchVisibility(hits, primaryUser, audienceReaders);
}

export function InstallWave3SecurityHooks(): void {
    LoadCoreVisibilityRules();
    LoadGraphEdgeProviders();
    EnsureArtifactReadHookRegistered();
    EnsureArtifactVersionReadHookRegistered();
    EnsureArtifactPermissionReadHookRegistered();
    EnsureCollectionReadHookRegistered();
    EnsureCollectionPermissionReadHookRegistered();
    EnsureCollectionArtifactReadHookRegistered();
    RegisterArtifactPostRunViewProtectedEntityRegistry();
    EnsureGraphConceptReadHookRegistered();
    EnsureGraphRecordChangesReadHookRegistered();
}

export async function RunWave3Cleanups(
    bundleName: string,
    cleanups: SecurityCleanupFn[],
    primaryFailed: boolean,
): Promise<void> {
    const errors: string[] = [];
    for (let i = cleanups.length - 1; i >= 0; i--) {
        try {
            await cleanups[i]();
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            errors.push(`cleanup[${i}]: ${msg}`);
            console.error(`[${bundleName}] Cleanup step ${i} failed: ${msg}`);
        }
    }
    if (errors.length > 0 && !primaryFailed) {
        throw new Error(`${bundleName} teardown encountered ${errors.length} error(s): ${errors.join('; ')}`);
    }
}

export async function CreateWave3Graph(
    ctx: IntegrationCheckContext,
    graphTypeName: 'Canon' | 'Knowledge',
    suffix: string,
    cleanups: SecurityCleanupFn[],
): Promise<MJGraphEntity> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const gtRes = await rv.RunView<{ ID: string }>(
        { EntityName: 'MJ: Graph Types', ExtraFilter: `Name = '${EscapeSQLString(graphTypeName)}'`, ResultType: 'simple' },
        ctx.User,
    );
    Assert(gtRes.Success && gtRes.Results.length > 0, `Seeded GraphType '${graphTypeName}' required`);
    const g = await ctx.Provider.GetEntityObject<MJGraphEntity>('MJ: Graphs', ctx.User);
    g.NewRecord();
    g.Name = `W3 ${graphTypeName} ${suffix} ${W3_FIXTURE_TAG}`;
    g.GraphTypeID = gtRes.Results[0].ID;
    g.LoadMode = 'OnDemand';
    g.Status = 'Active';
    Assert(await g.Save(), `Failed creating graph: ${g.LatestResult?.CompleteMessage}`);
    cleanups.push(async () => {
        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Graphs', g.ID);
        await g.Delete();
    });
    return g;
}

export interface Wave3SeededIds {
    readonly ConceptTypeID: string;
    readonly SourcedFromID: string;
    readonly RelatedToID: string;
    readonly ArtifactTypeID: string;
    readonly EnvID: string;
    readonly ContentSourceTypeID: string;
    readonly ContentTypeID: string;
    readonly ContentFileTypeID: string;
}

export async function GetWave3SeededIds(ctx: IntegrationCheckContext): Promise<Wave3SeededIds> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const [ct, sf, rel, at, env, cst, cty, cft] = await rv.RunViews<{ ID: string }>(
        [
            { EntityName: 'MJ: Graph Concept Types', MaxRows: 1, ResultType: 'simple' },
            { EntityName: 'MJ: Graph Edge Types', ExtraFilter: `Name = 'SourcedFrom'`, MaxRows: 1, ResultType: 'simple' },
            { EntityName: 'MJ: Graph Edge Types', ExtraFilter: `Name = 'RelatedTo'`, MaxRows: 1, ResultType: 'simple' },
            { EntityName: 'MJ: Artifact Types', MaxRows: 1, ResultType: 'simple' },
            { EntityName: 'MJ: Environments', MaxRows: 1, ResultType: 'simple' },
            { EntityName: 'MJ: Content Source Types', MaxRows: 1, ResultType: 'simple' },
            { EntityName: 'MJ: Content Types', MaxRows: 1, ResultType: 'simple' },
            { EntityName: 'MJ: Content File Types', MaxRows: 1, ResultType: 'simple' },
        ],
        ctx.User,
    );
    Assert(
        ct.Success && ct.Results.length > 0 &&
        sf.Success && sf.Results.length > 0 &&
        at.Success && at.Results.length > 0 &&
        env.Success && env.Results.length > 0 &&
        cst.Success && cst.Results.length > 0 &&
        cty.Success && cty.Results.length > 0 &&
        cft.Success && cft.Results.length > 0,
        'Required seeded metadata rows must exist for Wave 3 security checks',
    );
    return {
        ConceptTypeID: ct.Results[0].ID,
        SourcedFromID: sf.Results[0].ID,
        RelatedToID: rel.Success && rel.Results.length > 0 ? rel.Results[0].ID : sf.Results[0].ID,
        ArtifactTypeID: at.Results[0].ID,
        EnvID: env.Results[0].ID,
        ContentSourceTypeID: cst.Results[0].ID,
        ContentTypeID: cty.Results[0].ID,
        ContentFileTypeID: cft.Results[0].ID,
    };
}

export interface ArtifactChunkFixture {
    readonly Artifact: MJArtifactEntity;
    readonly ErdID: string;
    readonly ContentItemID: string;
    readonly ChunkID: string;
}

export async function CreateWave3ContentSource(
    ctx: IntegrationCheckContext,
    seeds: Wave3SeededIds,
    suffix: string,
    cleanups: SecurityCleanupFn[],
): Promise<string> {
    const srcID = randomUUID().toUpperCase();
    const csTable = QuoteTable(ctx, 'ContentSource');
    await ExecDialectSQL(
        ctx,
        `INSERT INTO ${csTable} (${QuoteIdent(ctx, 'ID')}, ${QuoteIdent(ctx, 'ContentSourceTypeID')}, ${QuoteIdent(ctx, 'ContentTypeID')}, ${QuoteIdent(ctx, 'ContentFileTypeID')}, ${QuoteIdent(ctx, 'Name')}, ${QuoteIdent(ctx, 'URL')})
         VALUES ('${srcID}', '${EscapeSQLString(seeds.ContentSourceTypeID)}', '${EscapeSQLString(seeds.ContentTypeID)}', '${EscapeSQLString(seeds.ContentFileTypeID)}', 'W3 Source ${suffix} ${W3_FIXTURE_TAG}', 'https://w3-${suffix}.local')`,
    );
    cleanups.push(async () => {
        await ExecDialectSQL(ctx, `DELETE FROM ${csTable} WHERE ${QuoteIdent(ctx, 'ID')} = '${srcID}'`);
    });
    return srcID;
}

export async function CreateArtifactWithChunk(
    ctx: IntegrationCheckContext,
    seeds: Wave3SeededIds,
    contentSourceID: string,
    name: string,
    cleanups: SecurityCleanupFn[],
    delegate?: { EntityID: string; RecordID: string },
): Promise<ArtifactChunkFixture> {
    const art = await ctx.Provider.GetEntityObject<MJArtifactEntity>('MJ: Artifacts', ctx.User);
    art.NewRecord();
    art.Name = name;
    art.TypeID = seeds.ArtifactTypeID;
    art.UserID = ctx.User.ID;
    art.EnvironmentID = seeds.EnvID;
    art.Visibility = 'Always';
    if (delegate) {
        art.DelegateEntityID = delegate.EntityID;
        art.DelegateRecordID = delegate.RecordID;
    }
    Assert(await art.Save(), `Failed creating artifact '${name}': ${art.LatestResult?.CompleteMessage}`);
    cleanups.push(async () => {
        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Artifacts', art.ID);
        await art.Delete();
    });

    const artifactsEntity = ctx.Provider.EntityByName('MJ: Artifacts')!;
    const erdID = randomUUID().toUpperCase();
    const itemID = randomUUID().toUpperCase();
    const chunkID = randomUUID().toUpperCase();

    const erdTable = QuoteTable(ctx, 'EntityRecordDocument');
    const ciTable = QuoteTable(ctx, 'ContentItem');
    const ccTable = QuoteTable(ctx, 'ContentItemChunk');

    const edRows = await ExecDialectSQL<{ ID: string }>(
        ctx,
        `SELECT ${QuoteIdent(ctx, 'ID')} FROM ${QuoteTable(ctx, 'EntityDocument')} WHERE ${QuoteIdent(ctx, 'EntityID')} = '${EscapeSQLString(artifactsEntity.ID)}'`,
    );
    let entityDocID = edRows[0]?.ID;
    if (!entityDocID) {
        const anyEd = await ExecDialectSQL<{ ID: string }>(
            ctx,
            `SELECT ${QuoteIdent(ctx, 'ID')} FROM ${QuoteTable(ctx, 'EntityDocument')}`,
        );
        if (anyEd[0]?.ID) {
            entityDocID = anyEd[0].ID;
        } else {
            const edtRows = await ExecDialectSQL<{ ID: string }>(
                ctx,
                `SELECT ${QuoteIdent(ctx, 'ID')} FROM ${QuoteTable(ctx, 'EntityDocumentType')}`,
            );
            Assert(edtRows.length > 0, 'Seeded EntityDocumentType required');
            const createdEdID = randomUUID().toUpperCase();
            await ExecDialectSQL(
                ctx,
                `INSERT INTO ${QuoteTable(ctx, 'EntityDocument')} (${QuoteIdent(ctx, 'ID')}, ${QuoteIdent(ctx, 'Name')}, ${QuoteIdent(ctx, 'EntityID')}, ${QuoteIdent(ctx, 'TypeID')}, ${QuoteIdent(ctx, 'Status')})
                 VALUES ('${createdEdID}', 'W3 Artifact Doc ${createdEdID.slice(0, 8)}', '${EscapeSQLString(artifactsEntity.ID)}', '${EscapeSQLString(edtRows[0].ID)}', 'Active')`,
            );
            cleanups.push(async () => {
                await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'EntityDocument')} WHERE ${QuoteIdent(ctx, 'ID')} = '${createdEdID}'`);
            });
            entityDocID = createdEdID;
        }
    }

    const viRows = await ExecDialectSQL<{ ID: string }>(
        ctx,
        `SELECT ${QuoteIdent(ctx, 'ID')} FROM ${QuoteTable(ctx, 'VectorIndex')}`,
    );
    let vectorIndexID = viRows[0]?.ID;
    if (!vectorIndexID) {
        const vdbRows = await ExecDialectSQL<{ ID: string }>(
            ctx,
            `SELECT ${QuoteIdent(ctx, 'ID')} FROM ${QuoteTable(ctx, 'VectorDatabase')}`,
        );
        const embRows = await ExecDialectSQL<{ ID: string }>(
            ctx,
            `SELECT ${QuoteIdent(ctx, 'ID')} FROM ${QuoteTable(ctx, 'AIModel')}`,
        );
        Assert(vdbRows.length > 0 && embRows.length > 0, 'Seeded VectorDatabase and AIModel required to create throwaway VectorIndex');
        const createdViID = randomUUID().toUpperCase();
        await ExecDialectSQL(
            ctx,
            `INSERT INTO ${QuoteTable(ctx, 'VectorIndex')} (${QuoteIdent(ctx, 'ID')}, ${QuoteIdent(ctx, 'Name')}, ${QuoteIdent(ctx, 'VectorDatabaseID')}, ${QuoteIdent(ctx, 'EmbeddingModelID')})
             VALUES ('${createdViID}', 'W3 VectorIndex ${createdViID.slice(0, 8)}', '${EscapeSQLString(vdbRows[0].ID)}', '${EscapeSQLString(embRows[0].ID)}')`,
        );
        cleanups.push(async () => {
            await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'VectorIndex')} WHERE ${QuoteIdent(ctx, 'ID')} = '${createdViID}'`);
        });
        vectorIndexID = createdViID;
    }

    await ExecDialectSQL(
        ctx,
        `INSERT INTO ${erdTable} (${QuoteIdent(ctx, 'ID')}, ${QuoteIdent(ctx, 'EntityDocumentID')}, ${QuoteIdent(ctx, 'EntityID')}, ${QuoteIdent(ctx, 'RecordID')}, ${QuoteIdent(ctx, 'DocumentText')}, ${QuoteIdent(ctx, 'VectorIndexID')}, ${QuoteIdent(ctx, 'EntityRecordUpdatedAt')})
         VALUES ('${erdID}', '${EscapeSQLString(entityDocID)}', '${EscapeSQLString(artifactsEntity.ID)}', '${EscapeSQLString(art.ID)}', '${EscapeSQLString(name)} body', '${EscapeSQLString(vectorIndexID)}', '2026-01-01T00:00:00Z')`,
    );
    cleanups.push(async () => {
        await ExecDialectSQL(ctx, `DELETE FROM ${erdTable} WHERE ${QuoteIdent(ctx, 'ID')} = '${erdID}'`);
    });

    await ExecDialectSQL(
        ctx,
        `INSERT INTO ${ciTable} (${QuoteIdent(ctx, 'ID')}, ${QuoteIdent(ctx, 'ContentSourceID')}, ${QuoteIdent(ctx, 'ContentTypeID')}, ${QuoteIdent(ctx, 'ContentFileTypeID')}, ${QuoteIdent(ctx, 'ContentSourceTypeID')}, ${QuoteIdent(ctx, 'Name')}, ${QuoteIdent(ctx, 'URL')}, ${QuoteIdent(ctx, 'Text')}, ${QuoteIdent(ctx, 'Checksum')}, ${QuoteIdent(ctx, 'EntityRecordDocumentID')})
         VALUES ('${itemID}', '${EscapeSQLString(contentSourceID)}', '${EscapeSQLString(seeds.ContentTypeID)}', '${EscapeSQLString(seeds.ContentFileTypeID)}', '${EscapeSQLString(seeds.ContentSourceTypeID)}', '${EscapeSQLString(name)}', 'record://MJ: Artifacts/${EscapeSQLString(art.ID)}', '${EscapeSQLString(name)} text', 'chk-${itemID.slice(0, 8)}', '${erdID}')`,
    );
    cleanups.push(async () => {
        await ExecDialectSQL(ctx, `DELETE FROM ${ciTable} WHERE ${QuoteIdent(ctx, 'ID')} = '${itemID}'`);
    });

    await ExecDialectSQL(
        ctx,
        `INSERT INTO ${ccTable} (${QuoteIdent(ctx, 'ID')}, ${QuoteIdent(ctx, 'ContentItemID')}, ${QuoteIdent(ctx, 'Text')}, ${QuoteIdent(ctx, 'Sequence')})
         VALUES ('${chunkID}', '${itemID}', '${EscapeSQLString(name)} chunk text', 0)`,
    );
    cleanups.push(async () => {
        await ExecDialectSQL(ctx, `DELETE FROM ${ccTable} WHERE ${QuoteIdent(ctx, 'ID')} = '${chunkID}'`);
    });

    return { Artifact: art, ErdID: erdID, ContentItemID: itemID, ChunkID: chunkID };
}

export async function ShareArtifactWithUser(
    ctx: IntegrationCheckContext,
    artifactID: string,
    userID: string,
    cleanups: SecurityCleanupFn[],
): Promise<void> {
    const share = await ctx.Provider.GetEntityObject<MJArtifactPermissionEntity>('MJ: Artifact Permissions', ctx.User);
    share.NewRecord();
    share.ArtifactID = artifactID;
    share.UserID = userID;
    share.CanRead = true;
    share.CanEdit = false;
    share.CanDelete = false;
    share.CanShare = false;
    Assert(await share.Save(), `Failed sharing artifact with user: ${share.LatestResult?.CompleteMessage}`);
    await ArtifactPermissionEngine.Instance.NotifyPermissionsChanged({
        ArtifactID: artifactID,
        TargetUserID: userID,
        ChangedByUserID: ctx.User.ID,
    });
    cleanups.push(async () => {
        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Artifact Permissions', share.ID);
        await share.Delete();
    });
}

export async function CreateConceptWithSources(
    ctx: IntegrationCheckContext,
    seeds: Wave3SeededIds,
    opts: {
        GraphID: string;
        Name: string;
        Synonyms: string;
        Description: string;
        Specification: string;
        Status: MJGraphConceptEntity['Status'];
        Origin: MJGraphConceptEntity['Origin'];
        ChunkIDs: readonly string[];
        ForceApprovalMode?: MJGraphConceptEntity['ApprovalMode'];
    },
    cleanups: SecurityCleanupFn[],
): Promise<MJGraphConceptEntity> {
    const concept = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
    concept.NewRecord();
    concept.GraphID = opts.GraphID;
    concept.ConceptTypeID = seeds.ConceptTypeID;
    concept.Name = opts.Name;
    concept.Synonyms = opts.Synonyms;
    concept.Description = opts.Description;
    concept.Specification = opts.Specification;
    concept.Status = opts.Status;
    concept.Origin = opts.Origin;
    Assert(await concept.Save(), `Failed saving concept '${opts.Name}': ${concept.LatestResult?.CompleteMessage}`);
    cleanups.push(async () => {
        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Graph Concepts', concept.ID);
        await concept.Delete();
    });

    if (opts.ForceApprovalMode) {
        const gcTable = QuoteTable(ctx, 'GraphConcept');
        await ExecDialectSQL(
            ctx,
            `UPDATE ${gcTable} SET ${QuoteIdent(ctx, 'ApprovalMode')} = '${EscapeSQLString(opts.ForceApprovalMode)}', ${QuoteIdent(ctx, 'ApprovedByUserID')} = NULL WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(concept.ID)}'`,
        );
    }

    const conceptEntity = ctx.Provider.EntityByName('MJ: Graph Concepts')!;
    const chunkEntity = ctx.Provider.EntityByName('MJ: Content Item Chunks')!;
    for (const chunkID of opts.ChunkIDs) {
        const edge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
        edge.NewRecord();
        edge.GraphID = opts.GraphID;
        edge.EdgeTypeID = seeds.SourcedFromID;
        edge.SourceEntityID = conceptEntity.ID;
        edge.SourceRecordID = concept.ID;
        edge.TargetEntityID = chunkEntity.ID;
        edge.TargetRecordID = chunkID;
        edge.Weight = 1.0;
        edge.Origin = 'Inferred';
        edge.Status = 'Approved';
        Assert(await edge.Save(), `Failed saving SourcedFrom edge: ${edge.LatestResult?.CompleteMessage}`);
        cleanups.push(async () => {
            await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Graph Edges', edge.ID);
            await edge.Delete();
        });
    }
    return concept;
}

export function MakeConceptSearchHit(concept: MJGraphConceptEntity): SearchResultItem {
    return {
        ID: concept.ID,
        EntityName: 'MJ: Graph Concepts',
        RecordID: concept.ID,
        SourceType: 'SemanticGraph',
        ResultType: 'entity-record',
        Title: concept.Name,
        Snippet: concept.Description ?? '',
        Score: 0.9,
        ScoreBreakdown: { Graph: 0.9 },
        Tags: [],
        MatchedAt: new Date(),
    };
}

/**
 * When live native RLS policies govern `MJ: Artifacts` / `MJ: Artifact Permissions` on a
 * non-exempt database connection (e.g. SQL Server `sa` after Slice 4 promoted artifacts to
 * `SENSITIVE_RLS_ENTITY_NAMES`), newly created temporary roles in `CreateRestrictedRoleAndUser`
 * are absent from the pre-compiled `fn_rls_Artifact*` TVFs until `ReconcileRLSEnforcement`
 * refreshes those policies.
 *
 * Call this BEFORE `CreateRestrictedRoleAndUser` (so reverse-order teardown restores policies
 * AFTER temporary roles/permissions are deleted and provider metadata is refreshed), then await
 * the returned `sync()` callback once all temporary roles for the check have been created.
 * No-op when the connection bypasses native RLS (`LoginExempt === true`) or when no native
 * artifact RLS policy is live on the database.
 */
export async function PrepareWave3ArtifactRlsReconcile(
    ctx: IntegrationCheckContext,
    cleanups: SecurityCleanupFn[],
): Promise<() => Promise<void>> {
    if (!(ctx.Provider instanceof GenericDatabaseProvider)) {
        return async () => undefined;
    }
    const adminProvider = ctx.Provider;
    const bypassRoleName = 'mj_rls_bypass';
    const rawCoreSchema = adminProvider.ConfigData.MJCoreSchemaName || '__mj';
    const coreSchema = rawCoreSchema.toLowerCase();
    const { conn, platform } = CreateCodeGenConnectionForProvider(adminProvider);
    const beforeState = await LoadLiveRLSEnforcementState(conn, platform, bypassRoleName, rawCoreSchema);

    const hasArtifactPolicy =
        beforeState.PolicyHashesByTable.has(`${coreSchema}.artifact`) ||
        beforeState.PolicyHashesByTable.has(`${coreSchema}.artifactversion`) ||
        beforeState.PolicyHashesByTable.has(`${coreSchema}.artifactpermission`);

    if (beforeState.LoginExempt || !hasArtifactPolicy) {
        return async () => undefined;
    }

    let attempted = false;
    const runReconcile = async (phase: string): Promise<void> => {
        const res = await ReconcileRLSEnforcement(
            adminProvider,
            ctx.User,
            {
                mode: 'sensitive',
                allowBootstrapEntities: false,
                bypassRoleName,
                classifyFilters: false,
            },
            null,
            conn,
            {
                AllowDropPolicies: false,
                SkipExemptionCheck: true,
                ReconcileDeclarativeTriggers: false,
                OnlyEntities: ['MJ: Artifacts', 'MJ: Artifact Versions', 'MJ: Artifact Permissions'],
            },
        );
        Assert(
            res.Success && res.FailedApplyEntities.length === 0,
            `Wave 3 artifact RLS reconcile (${phase}) failed: failed=[${res.FailedApplyEntities.join(', ')}] warnings=[${res.Warnings.join('; ')}]`,
        );
    };

    cleanups.push(async () => {
        if (!attempted) {
            return;
        }
        await runReconcile('teardown-restore');
    });

    return async () => {
        attempted = true;
        await runReconcile('apply-temp-roles');
    };
}
