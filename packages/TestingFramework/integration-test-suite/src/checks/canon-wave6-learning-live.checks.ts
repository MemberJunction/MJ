/**
 * @fileoverview Integration check bundle `'canon-wave6-learning-live'` (`IT232`, `W6L1`) —
 * Live-model end-to-end verification of all four Wave 6 learning Actions (Follow-Up Slice 2):
 *
 * 1. `Build Canon Concept Profiles`
 * 2. `Propose Canon Usage Measures`
 * 3. `Run Canon Dreaming Cycle`
 * 4. `Run Canon Harness Refiner`
 *
 * For EVERY action, executes through `ActionEngineServer.Instance.RunAction` with **zero injected
 * runs, zero injected synthesizers, and zero mocked prompt runners**:
 * - As a restricted user -> MUST be refused (`Success === false`).
 * - As an approver/developer -> MUST succeed and record real ledger proposals in
 *   `MJ: AI Agent Learning Cycle Proposals` carrying real persisted `MJ: AI Prompt Runs` IDs
 *   (and for `Propose Canon Usage Measures`, counting real `'Run Query'` audit log rows).
 *
 * Belongs to `Integration Tests — Live Model` (`RequiresLiveModel: true`). Skips cleanly via
 * `SkipCheck` when no non-Anthropic live LLM keys (Gemini + OpenAI) are configured.
 *
 * @module @memberjunction/integration-test-suite
 */

import {
    CompositeKey,
    RunQuery,
    RunView,
    type IMetadataProvider,
    type IRunQueryProvider,
} from '@memberjunction/core';
import { ActionEngineServer } from '@memberjunction/actions';
import { ActionParam } from '@memberjunction/actions-base';
import '@memberjunction/actions-content-autotag';
import '@memberjunction/core-actions';
import '@memberjunction/ai-gemini';
import '@memberjunction/ai-openai';
import {
    ApplicationSettingEngine,
    GraphEngine,
    PROPOSAL_LEDGER_ENTITY,
    QueryEngine,
    type MJAIAgentEntity,
    type MJAIAgentLearningCycleProposalEntity,
    type MJAIAgentNoteEntity,
    type MJAIAgentNoteTypeEntity,
    type MJAIAgentRunEntity,
    type MJAIAgentTypeEntity,
    type MJAIPromptRunEntity,
    type MJApplicationSettingEntity,
    type MJAuditLogEntity,
    type MJContentItemChunkEntity,
    type MJContentItemEntity,
    type MJGraphEdgeEntity,
    type MJGraphEdgeTypeEntity,
    type MJQueryEntity,
    type MJQueryEntityEntity,
} from '@memberjunction/core-entities';
import { CANON_CONTEXT_SETTING_KEYS } from '@memberjunction/ai-agents';
import { EscapeSQLString, SafeJSONParse, UUIDSet } from '@memberjunction/global';
import {
    Assert,
    AssertEqual,
    IntegrationCheckRegistry,
    SkipCheck,
    type IntegrationCheckContext,
    type NamedCheck,
} from '@memberjunction/testing-integration';
import {
    CleanupWave5Fixtures,
    CreateWave5Concept,
    CreateWave5ContentSource,
    CreateWave5Graph,
    CreateWave5TeardownTracker,
    CreateWave5User,
    GrantWave5GraphPermission,
    ResolveWave5Lookups,
    type Wave5TeardownTracker,
} from './canon-wave5-promotion.fixtures';
import { ExecDialectSQL, QuoteIdent, QuoteTable } from './canon-wave2-security.fixtures';

export const CANON_WAVE6_LEARNING_LIVE_BUNDLE = 'canon-wave6-learning-live';

function makeSuffix(): string {
    return `w6l_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function hasLiveLearningKeys(): boolean {
    const gemini = Boolean(process.env['AI_VENDOR_API_KEY__GeminiLLM']?.trim());
    const openai = Boolean(process.env['AI_VENDOR_API_KEY__OpenAILLM']?.trim());
    return gemini && openai;
}

async function resolveEdgeTypeId(ctx: IntegrationCheckContext, name: string): Promise<string> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const res = await rv.RunView<Pick<MJGraphEdgeTypeEntity, 'ID'>>(
        {
            EntityName: 'MJ: Graph Edge Types',
            Fields: ['ID'],
            ExtraFilter: `[Name] = '${EscapeSQLString(name)}'`,
            MaxRows: 1,
            ResultType: 'simple',
        },
        ctx.User,
    );
    const id = res.Results?.[0]?.ID;
    Assert(Boolean(id), `W6L1: edge type '${name}' must be seeded`);
    return id!;
}

async function setKnowledgeHubAppSettingTemp(
    ctx: IntegrationCheckContext,
    name: string,
    value: string,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    const khApp = ctx.Provider.Applications?.find(
        (a) => a.Name?.trim().toLowerCase() === 'knowledge hub',
    );
    Assert(Boolean(khApp?.ID), 'W6L1: Knowledge Hub application must exist');

    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const existingRes = await rv.RunView<Pick<MJApplicationSettingEntity, 'ID' | 'Value'>>(
        {
            EntityName: 'MJ: Application Settings',
            Fields: ['ID', 'Value'],
            ExtraFilter: `[ApplicationID] = '${EscapeSQLString(khApp!.ID)}' AND [Name] = '${EscapeSQLString(name)}'`,
            MaxRows: 1,
            ResultType: 'simple',
        },
        ctx.User,
    );
    const existing = existingRes.Results?.[0];
    if (existing) {
        const prevVal = existing.Value;
        const entity = await ctx.Provider.GetEntityObject<MJApplicationSettingEntity>('MJ: Application Settings', ctx.User);
        Assert(await entity.InnerLoad(CompositeKey.FromID(existing.ID)), `W6L1: failed loading setting ${name}`);
        entity.Value = value;
        Assert(await entity.Save(), `W6L1: failed updating setting ${name}: ${entity.LatestResult?.CompleteMessage}`);
        tracker.Cleanups.push(async () => {
            const restore = await ctx.Provider.GetEntityObject<MJApplicationSettingEntity>('MJ: Application Settings', ctx.User);
            if (await restore.InnerLoad(CompositeKey.FromID(existing.ID))) {
                restore.Value = prevVal;
                await restore.Save();
            }
            await ApplicationSettingEngine.Instance.Config(true, ctx.User, ctx.Provider);
        });
    } else {
        const entity = await ctx.Provider.GetEntityObject<MJApplicationSettingEntity>('MJ: Application Settings', ctx.User);
        entity.NewRecord();
        entity.ApplicationID = khApp!.ID;
        entity.Name = name;
        entity.Value = value;
        Assert(await entity.Save(), `W6L1: failed creating setting ${name}: ${entity.LatestResult?.CompleteMessage}`);
        const createdId = entity.ID;
        tracker.Cleanups.push(async () => {
            await ExecDialectSQL(
                ctx,
                `DELETE FROM ${QuoteTable(ctx, 'ApplicationSetting')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(createdId)}'`,
            );
            await ApplicationSettingEngine.Instance.Config(true, ctx.User, ctx.Provider);
        });
    }
    await ApplicationSettingEngine.Instance.Config(true, ctx.User, ctx.Provider);
}

async function assertPromptRunsExistInDb(
    ctx: IntegrationCheckContext,
    promptRunIds: readonly string[],
    label: string,
): Promise<void> {
    Assert(promptRunIds.length > 0, `${label}: expected >= 1 persisted PromptRunID`);
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const idList = promptRunIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
    const res = await rv.RunView<Pick<MJAIPromptRunEntity, 'ID' | 'ModelID'>>(
        {
            EntityName: 'MJ: AI Prompt Runs',
            Fields: ['ID', 'ModelID'],
            ExtraFilter: `[ID] IN (${idList})`,
            ResultType: 'simple',
        },
        ctx.User,
    );
    Assert(res.Success, `${label}: querying MJ: AI Prompt Runs failed: ${res.ErrorMessage}`);
    const foundSet = new UUIDSet((res.Results ?? []).map((r) => r.ID));
    for (const expectedId of promptRunIds) {
        Assert(
            foundSet.Has(expectedId),
            `${label}: expected PromptRunID '${expectedId}' to exist in MJ: AI Prompt Runs`,
        );
    }
}

async function waitForRunQueryAuditLogs(
    ctx: IntegrationCheckContext,
    queryId: string,
    minCount: number,
    timeoutMs: number = 10_000,
): Promise<number> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const deadline = Date.now() + timeoutMs;
    let count = 0;
    while (Date.now() < deadline) {
        const res = await rv.RunView<Pick<MJAuditLogEntity, 'ID'>>(
            {
                EntityName: 'MJ: Audit Logs',
                Fields: ['ID'],
                ExtraFilter: `[AuditLogType] = 'Run Query' AND [RecordID] = '${EscapeSQLString(queryId)}' AND [Status] = 'Success'`,
                ResultType: 'simple',
            },
            ctx.User,
        );
        if (res.Success) {
            count = res.Results?.length ?? 0;
            if (count >= minCount) return count;
        }
        await new Promise((resolve) => setTimeout(resolve, 150));
    }
    return count;
}

async function runW6LearningLiveCheck(ctx: IntegrationCheckContext): Promise<void> {
    if (!hasLiveLearningKeys()) {
        SkipCheck(
            'canon-wave6-learning-live skipped: requires both AI_VENDOR_API_KEY__GeminiLLM and AI_VENDOR_API_KEY__OpenAILLM',
        );
        return;
    }

    const suffix = makeSuffix();
    const lookups = await ResolveWave5Lookups(ctx);
    const tracker = CreateWave5TeardownTracker();
    let failed = false;

    try {
        await ActionEngineServer.Instance.Config(false, ctx.User, ctx.Provider);
        const profileAction = ActionEngineServer.Instance.Actions.find((a) => a.Name === 'Build Canon Concept Profiles');
        const usageAction = ActionEngineServer.Instance.Actions.find((a) => a.Name === 'Propose Canon Usage Measures');
        const dreamingAction = ActionEngineServer.Instance.Actions.find((a) => a.Name === 'Run Canon Dreaming Cycle');
        const refinerAction = ActionEngineServer.Instance.Actions.find((a) => a.Name === 'Run Canon Harness Refiner');
        Assert(
            Boolean(profileAction && usageAction && dreamingAction && refinerAction),
            'W6L1: all four Wave 6 learning actions must be registered',
        );

        const uiRole = ctx.Provider.Roles?.find((r) => (r.Name ?? '').trim().toLowerCase() === 'ui');
        Assert(Boolean(uiRole?.ID), 'W6L1: UI role must exist');

        const graph = await CreateWave5Graph(ctx, lookups, `W6L1 Live Learning Graph ${suffix}`, tracker);
        const restrictedUser = await CreateWave5User(ctx, uiRole!.ID, 'UI', 'w6l_restricted', suffix, tracker);
        const approverUser = await CreateWave5User(ctx, lookups.DeveloperRoleID, 'Developer', 'w6l_approver', suffix, tracker);
        const secondHumanAuthor = await CreateWave5User(ctx, lookups.DeveloperRoleID, 'Developer', 'w6l_author', suffix, tracker);
        await GrantWave5GraphPermission(ctx, graph.ID, restrictedUser.ID, 'Read', tracker);
        await GrantWave5GraphPermission(ctx, graph.ID, approverUser.ID, 'Approve', tracker);
        const approverUserId = approverUser.ID;
        tracker.Cleanups.push(async () => {
            await ExecDialectSQL(
                ctx,
                `DELETE FROM ${QuoteTable(ctx, 'AIPromptRun')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${EscapeSQLString(approverUserId)}'`,
            );
        });

        // =====================================================================
        // 1. Build Canon Concept Profiles (real managed prompt, zero mocks)
        // =====================================================================
        const csId = await CreateWave5ContentSource(
            ctx,
            lookups,
            `w6l_${suffix}`,
            { Enabled: true, GraphID: graph.ID, SourceTrustTier: 'Verified Active' },
            tracker,
        );
        const ci = await ctx.Provider.GetEntityObject<MJContentItemEntity>('MJ: Content Items', ctx.User);
        ci.NewRecord();
        ci.ContentSourceID = csId;
        ci.ContentTypeID = lookups.Wave3Seeds.ContentTypeID;
        ci.ContentFileTypeID = lookups.Wave3Seeds.ContentFileTypeID;
        ci.ContentSourceTypeID = lookups.Wave3Seeds.ContentSourceTypeID;
        ci.Name = `W6L1 ARR Policy ${suffix}`;
        ci.Text = 'Annual Recurring Revenue (ARR) is calculated as 12 times Monthly Recurring Revenue and strictly excludes one-time setup fees.';
        ci.Checksum = `w6l-checksum-${suffix}`;
        ci.URL = `https://example.invalid/w6l/${suffix}`;
        Assert(await ci.Save(), `W6L1: failed saving ContentItem: ${ci.LatestResult?.CompleteMessage}`);
        const ciId = ci.ID;
        tracker.Cleanups.push(async () => {
            await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'ContentItem')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(ciId)}'`);
        });

        const chunk = await ctx.Provider.GetEntityObject<MJContentItemChunkEntity>('MJ: Content Item Chunks', ctx.User);
        chunk.NewRecord();
        chunk.ContentItemID = ci.ID;
        chunk.Sequence = 1;
        chunk.Text = 'Annual Recurring Revenue (ARR) is calculated as 12 times Monthly Recurring Revenue and strictly excludes one-time setup fees.';
        Assert(await chunk.Save(), `W6L1: failed saving ContentItemChunk: ${chunk.LatestResult?.CompleteMessage}`);
        const chunkId = chunk.ID;
        tracker.Cleanups.push(async () => {
            await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'ContentItemChunk')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(chunkId)}'`);
        });

        const arrConcept = await CreateWave5Concept(
            ctx,
            lookups,
            {
                GraphID: graph.ID,
                ConceptTypeID: lookups.TermConceptTypeID,
                Name: `ARR Live Profile ${suffix}`,
                Description: 'Annual Recurring Revenue definition.',
                Status: 'Approved',
                Origin: 'Declared',
                SourcedFromChunkID: chunk.ID,
            },
            tracker,
        );

        await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

        const restrictedProfileRes = await ActionEngineServer.Instance.RunAction({
            Action: profileAction!,
            ContextUser: restrictedUser,
            Provider: ctx.Provider,
            Filters: [],
            Params: [
                Object.assign(new ActionParam(), { Name: 'GraphName', Type: 'Input', Value: graph.Name }),
                Object.assign(new ActionParam(), { Name: 'ConceptIDs', Type: 'Input', Value: arrConcept.ID }),
            ],
        });
        AssertEqual(restrictedProfileRes.Success, false, 'W6L1: Build Canon Concept Profiles must refuse restricted user');

        const approverProfileParams = [
            Object.assign(new ActionParam(), { Name: 'GraphName', Type: 'Input', Value: graph.Name }),
            Object.assign(new ActionParam(), { Name: 'ConceptIDs', Type: 'Input', Value: arrConcept.ID }),
        ];
        const approverProfileRes = await ActionEngineServer.Instance.RunAction({
            Action: profileAction!,
            ContextUser: approverUser,
            Provider: ctx.Provider,
            Filters: [],
            Params: approverProfileParams,
        });
        Assert(approverProfileRes.Success, `W6L1: Build Canon Concept Profiles failed: ${approverProfileRes.Message}`);
        const profilePromptRunIds = SafeJSONParse<string[]>(
            String(approverProfileParams.find((p) => p.Name === 'PromptRunIDsJSON')?.Value ?? '[]'),
        ) ?? [];
        await assertPromptRunsExistInDb(ctx, profilePromptRunIds, 'W6L1 Build Canon Concept Profiles');
        const profileCreatedCount = Number(approverProfileParams.find((p) => p.Name === 'CreatedProposals')?.Value ?? 0);
        AssertEqual(profileCreatedCount, 1, 'W6L1: Build Canon Concept Profiles must create 1 ledger proposal');

        const profileGraphResults = SafeJSONParse<Array<{ Outcomes: Array<{ ProposalID: string | null }> }>>(
            String(approverProfileParams.find((p) => p.Name === 'ResultsJSON')?.Value ?? '[]'),
        );
        const profileProposalId = profileGraphResults?.[0]?.Outcomes?.[0]?.ProposalID;
        Assert(Boolean(profileProposalId), 'W6L1: Build Canon Concept Profiles must return ProposalID');
        const loadedProfileProposal = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
            PROPOSAL_LEDGER_ENTITY,
            ctx.User,
        );
        Assert(await loadedProfileProposal.InnerLoad(CompositeKey.FromID(profileProposalId!)), 'W6L1: profile proposal must load');
        const profileGenMeta = SafeJSONParse<{ promptRunIds?: string[] }>(loadedProfileProposal.GeneratorMetadata ?? '');
        Assert(
            Array.isArray(profileGenMeta?.promptRunIds) && profileGenMeta!.promptRunIds.length >= 1,
            'W6L1: profile proposal GeneratorMetadata must persist PromptRunIDs',
        );

        // =====================================================================
        // 2. Propose Canon Usage Measures (real RunQuery audit logs, zero mocks)
        // =====================================================================
        const entitiesEntityId = ctx.Provider.EntityByName('MJ: Entities')?.ID;
        const usersEntity = ctx.Provider.EntityByName('MJ: Users');
        Assert(Boolean(entitiesEntityId && usersEntity?.ID), 'W6L1: core entity metadata required');
        const describesEdgeTypeId = await resolveEdgeTypeId(ctx, 'Describes');

        const descEdge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
        descEdge.NewRecord();
        descEdge.GraphID = graph.ID;
        descEdge.EdgeTypeID = describesEdgeTypeId;
        descEdge.SourceEntityID = entitiesEntityId!;
        descEdge.SourceRecordID = usersEntity!.ID;
        descEdge.TargetEntityID = lookups.ConceptsEntityID;
        descEdge.TargetRecordID = arrConcept.ID;
        descEdge.Status = 'Approved';
        Assert(await descEdge.Save(), `W6L1: failed saving Describes edge: ${descEdge.LatestResult?.CompleteMessage}`);
        tracker.EdgeIDs.push(descEdge.ID);

        const schemaPrefix = usersEntity!.SchemaName ? `${QuoteIdent(ctx, usersEntity!.SchemaName)}.` : '';
        const testQuery = await ctx.Provider.GetEntityObject<MJQueryEntity>('MJ: Queries', ctx.User);
        testQuery.NewRecord();
        testQuery.Name = `W6L1 Usage Query ${suffix}`;
        testQuery.SQL = `SELECT COUNT(*) AS ${QuoteIdent(ctx, 'UserCount')} FROM ${schemaPrefix}${QuoteIdent(ctx, usersEntity!.BaseView)}`;
        testQuery.Status = 'Approved';
        testQuery.AuditQueryRuns = true;
        Assert(await testQuery.Save(), `W6L1: failed saving MJ: Queries row: ${testQuery.LatestResult?.CompleteMessage}`);
        const testQueryId = testQuery.ID;
        tracker.Cleanups.push(async () => {
            await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'AuditLog')} WHERE ${QuoteIdent(ctx, 'RecordID')} = '${EscapeSQLString(testQueryId)}'`);
            await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'QueryField')} WHERE ${QuoteIdent(ctx, 'QueryID')} = '${EscapeSQLString(testQueryId)}'`);
            await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'QueryEntity')} WHERE ${QuoteIdent(ctx, 'QueryID')} = '${EscapeSQLString(testQueryId)}'`);
            await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'Query')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(testQueryId)}'`);
            await QueryEngine.Instance.Config(true, ctx.User, ctx.Provider);
        });

        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const existingQe = await rv.RunView<Pick<MJQueryEntityEntity, 'ID'>>(
            {
                EntityName: 'MJ: Query Entities',
                Fields: ['ID'],
                ExtraFilter: `[QueryID] = '${EscapeSQLString(testQueryId)}' AND [EntityID] = '${EscapeSQLString(usersEntity!.ID)}'`,
                MaxRows: 1,
                ResultType: 'simple',
            },
            ctx.User,
        );
        if (!existingQe.Success || (existingQe.Results?.length ?? 0) === 0) {
            const qe = await ctx.Provider.GetEntityObject<MJQueryEntityEntity>('MJ: Query Entities', ctx.User);
            qe.NewRecord();
            qe.QueryID = testQueryId;
            qe.EntityID = usersEntity!.ID;
            Assert(await qe.Save(), `W6L1: failed saving QueryEntity: ${qe.LatestResult?.CompleteMessage}`);
        }
        await QueryEngine.Instance.Config(true, ctx.User, ctx.Provider);

        const rq = new RunQuery(ctx.Provider as IMetadataProvider & IRunQueryProvider);
        for (let i = 0; i < 3; i++) {
            const r = await rq.RunQuery({ QueryID: testQueryId, ForceAuditLog: true }, ctx.User);
            Assert(r.Success, `W6L1: RunQuery ${i + 1} failed: ${r.ErrorMessage}`);
        }
        const auditedCount = await waitForRunQueryAuditLogs(ctx, testQueryId, 3);
        Assert(auditedCount >= 3, `W6L1: expected >= 3 Run Query audit logs, got ${auditedCount}`);

        const restrictedUsageRes = await ActionEngineServer.Instance.RunAction({
            Action: usageAction!,
            ContextUser: restrictedUser,
            Provider: ctx.Provider,
            Filters: [],
            Params: [
                Object.assign(new ActionParam(), { Name: 'GraphName', Type: 'Input', Value: graph.Name }),
                Object.assign(new ActionParam(), { Name: 'MinRunCount', Type: 'Input', Value: 3 }),
                Object.assign(new ActionParam(), { Name: 'IncludeApprovedQueries', Type: 'Input', Value: false }),
            ],
        });
        AssertEqual(restrictedUsageRes.Success, false, 'W6L1: Propose Canon Usage Measures must refuse restricted user');

        const approverUsageParams = [
            Object.assign(new ActionParam(), { Name: 'GraphName', Type: 'Input', Value: graph.Name }),
            Object.assign(new ActionParam(), { Name: 'MinRunCount', Type: 'Input', Value: 3 }),
            Object.assign(new ActionParam(), { Name: 'IncludeApprovedQueries', Type: 'Input', Value: false }),
        ];
        const approverUsageRes = await ActionEngineServer.Instance.RunAction({
            Action: usageAction!,
            ContextUser: approverUser,
            Provider: ctx.Provider,
            Filters: [],
            Params: approverUsageParams,
        });
        Assert(approverUsageRes.Success, `W6L1: Propose Canon Usage Measures failed: ${approverUsageRes.Message}`);
        const usageCreatedCount = Number(approverUsageParams.find((p) => p.Name === 'CreatedProposals')?.Value ?? 0);
        AssertEqual(usageCreatedCount, 1, 'W6L1: Propose Canon Usage Measures must create 1 ledger proposal');
        const usageGraphResults = SafeJSONParse<Array<{ Outcomes: Array<{ EdgeID: string | null; ProposalID: string | null }> }>>(
            String(approverUsageParams.find((p) => p.Name === 'ResultsJSON')?.Value ?? '[]'),
        );
        const usageEdgeId = usageGraphResults?.[0]?.Outcomes?.[0]?.EdgeID;
        if (usageEdgeId) tracker.EdgeIDs.push(usageEdgeId);

        // =====================================================================
        // Seed isolated AI Agent + 2 shared Active Notes + 2 Agent Runs for 3 & 4
        // =====================================================================
        const agentTypeRes = await rv.RunView<Pick<MJAIAgentTypeEntity, 'ID'>>(
            { EntityName: 'MJ: AI Agent Types', Fields: ['ID'], MaxRows: 1, ResultType: 'simple' },
            ctx.User,
        );
        Assert(agentTypeRes.Success && Boolean(agentTypeRes.Results?.[0]?.ID), 'W6L1: requires at least one AI Agent Type');

        const noteTypeRes = await rv.RunView<Pick<MJAIAgentNoteTypeEntity, 'ID' | 'Name'>>(
            { EntityName: 'MJ: AI Agent Note Types', Fields: ['ID', 'Name'], MaxRows: 2, ResultType: 'simple' },
            ctx.User,
        );
        Assert(noteTypeRes.Success && (noteTypeRes.Results?.length ?? 0) >= 1, 'W6L1: requires at least one AI Agent Note Type');
        const noteTypeA = noteTypeRes.Results![0].ID;
        const noteTypeB = noteTypeRes.Results![1]?.ID ?? noteTypeA;

        const testAgent = await ctx.Provider.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents', ctx.User);
        testAgent.NewRecord();
        testAgent.Name = `W6L1 Test Agent ${suffix}`;
        testAgent.Description = 'Isolated agent for Wave 6 live learning actions verification.';
        testAgent.TypeID = agentTypeRes.Results![0].ID;
        testAgent.Status = 'Active';
        Assert(await testAgent.Save(), `W6L1: failed creating test AI Agent: ${testAgent.LatestResult?.CompleteMessage}`);
        const testAgentId = testAgent.ID;

        const createdNoteIds: string[] = [];
        const createdRunIds: string[] = [];
        const createdCycleIds: string[] = [];
        const createdProposalIds: string[] = [];

        tracker.Cleanups.push(async () => {
            await ExecDialectSQL(
                ctx,
                `UPDATE ${QuoteTable(ctx, 'AIAgentLearningCycleProposal')} SET ${QuoteIdent(ctx, 'ApprovalRequestID')} = NULL, ${QuoteIdent(ctx, 'AppliedNoteID')} = NULL WHERE ${QuoteIdent(ctx, 'TargetAgentID')} = '${EscapeSQLString(testAgentId)}'`,
            );
            await ExecDialectSQL(
                ctx,
                `DELETE FROM ${QuoteTable(ctx, 'AIAgentLearningCycleProposalSource')} WHERE ${QuoteIdent(ctx, 'ProposalID')} IN (SELECT ${QuoteIdent(ctx, 'ID')} FROM ${QuoteTable(ctx, 'AIAgentLearningCycleProposal')} WHERE ${QuoteIdent(ctx, 'TargetAgentID')} = '${EscapeSQLString(testAgentId)}') OR ${QuoteIdent(ctx, 'SourceNoteID')} IN (SELECT ${QuoteIdent(ctx, 'ID')} FROM ${QuoteTable(ctx, 'AIAgentNote')} WHERE ${QuoteIdent(ctx, 'AgentID')} = '${EscapeSQLString(testAgentId)}')`,
            );
            await ExecDialectSQL(
                ctx,
                `DELETE FROM ${QuoteTable(ctx, 'AIAgentNote')} WHERE ${QuoteIdent(ctx, 'AgentID')} = '${EscapeSQLString(testAgentId)}' OR ${QuoteIdent(ctx, 'OriginProposalID')} IN (SELECT ${QuoteIdent(ctx, 'ID')} FROM ${QuoteTable(ctx, 'AIAgentLearningCycleProposal')} WHERE ${QuoteIdent(ctx, 'TargetAgentID')} = '${EscapeSQLString(testAgentId)}')`,
            );
            await ExecDialectSQL(
                ctx,
                `DELETE FROM ${QuoteTable(ctx, 'AIAgentLearningCycleProposal')} WHERE ${QuoteIdent(ctx, 'TargetAgentID')} = '${EscapeSQLString(testAgentId)}'`,
            );
            await ExecDialectSQL(
                ctx,
                `DELETE FROM ${QuoteTable(ctx, 'AIAgentLearningCycle')} WHERE ${QuoteIdent(ctx, 'AgentID')} = '${EscapeSQLString(testAgentId)}'`,
            );
            for (const rid of createdRunIds) {
                await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'AIAgentRun')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(rid)}'`);
            }
            for (const nid of createdNoteIds) {
                await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'AIAgentNote')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(nid)}'`);
            }
            await ExecDialectSQL(
                ctx,
                `DELETE FROM ${QuoteTable(ctx, 'AIAgentRequest')} WHERE ${QuoteIdent(ctx, 'Request')} LIKE '%${EscapeSQLString(suffix)}%'`,
            );
            await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'AIAgent')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(testAgentId)}'`);
        });

        // Opus R4-M12 + D61: Seed the two notes under two distinct active human authors (never
        // ctx.User / System, which D61 excludes from human-author corroboration) so live dreaming
        // clears the cross-user corroboration pre-screen legitimately.
        const seededNotesSpec = [
            {
                noteTypeId: noteTypeA,
                noteCategory: 'Constraint' as const,
                author: secondHumanAuthor,
                text: `Billing rule (${suffix}): Enterprise annual invoices must ALWAYS exclude one-time onboarding fees when reporting ARR.`,
            },
            {
                noteTypeId: noteTypeB,
                noteCategory: 'Issue' as const,
                author: approverUser,
                text: `Customer escalation pattern (${suffix}): Three enterprise customers challenged ARR reports this quarter because one-time onboarding fees were accidentally summed into ARR.`,
            },
        ];
        for (const spec of seededNotesSpec) {
            const note = await ctx.Provider.GetEntityObject<MJAIAgentNoteEntity>('MJ: AI Agent Notes', spec.author);
            note.NewRecord();
            note.AgentID = testAgentId;
            note.AgentNoteTypeID = spec.noteTypeId;
            note.Note = spec.text;
            note.Status = 'Active';
            note.Type = spec.noteCategory;
            Assert(await note.Save(), `W6L1: failed creating AgentNote: ${note.LatestResult?.CompleteMessage}`);
            createdNoteIds.push(note.ID);
        }

        for (const errMsg of [
            `Run failed (${suffix}): Cited unverified ARR metric without checking onboarding fee exclusion.`,
            `Run failed (${suffix}): Returned invoice total instead of recurring revenue excluding setup fees.`,
        ]) {
            const run = await ctx.Provider.GetEntityObject<MJAIAgentRunEntity>('MJ: AI Agent Runs', ctx.User);
            run.NewRecord();
            run.AgentID = testAgentId;
            run.Status = 'Failed';
            run.StartedAt = new Date(Date.now() - 60_000);
            run.CompletedAt = new Date();
            run.ErrorMessage = errMsg;
            run.UserID = ctx.User.ID;
            Assert(await run.Save(), `W6L1: failed creating AgentRun: ${run.LatestResult?.CompleteMessage}`);
            createdRunIds.push(run.ID);
        }

        // =====================================================================
        // 3. Run Canon Dreaming Cycle (real managed prompts, zero mocks)
        // =====================================================================
        await setKnowledgeHubAppSettingTemp(ctx, CANON_CONTEXT_SETTING_KEYS.DreamingEnabled, 'true', tracker);

        const restrictedDreamRes = await ActionEngineServer.Instance.RunAction({
            Action: dreamingAction!,
            ContextUser: restrictedUser,
            Provider: ctx.Provider,
            Filters: [],
            Params: [Object.assign(new ActionParam(), { Name: 'AgentID', Type: 'Input', Value: testAgentId })],
        });
        AssertEqual(restrictedDreamRes.Success, false, 'W6L1: Run Canon Dreaming Cycle must refuse restricted UI user');

        const approverDreamParams = [
            Object.assign(new ActionParam(), { Name: 'AgentID', Type: 'Input', Value: testAgentId }),
            Object.assign(new ActionParam(), { Name: 'MaxSamples', Type: 'Input', Value: 1 }),
            Object.assign(new ActionParam(), { Name: 'MinGateProbability', Type: 'Input', Value: 0.0 }),
            Object.assign(new ActionParam(), { Name: 'MaxCostUSD', Type: 'Input', Value: 0.5 }),
        ];
        const approverDreamRes = await ActionEngineServer.Instance.RunAction({
            Action: dreamingAction!,
            ContextUser: approverUser,
            Provider: ctx.Provider,
            Filters: [],
            Params: approverDreamParams,
        });
        Assert(approverDreamRes.Success, `W6L1: Run Canon Dreaming Cycle failed: ${approverDreamRes.Message}`);
        const dreamCycleId = String(approverDreamParams.find((p) => p.Name === 'LearningCycleID')?.Value ?? '');
        if (dreamCycleId) createdCycleIds.push(dreamCycleId);
        Assert(Boolean(dreamCycleId), 'W6L1: Dreaming cycle must persist LearningCycleID');

        const dreamPromptRunIds = SafeJSONParse<string[]>(
            String(approverDreamParams.find((p) => p.Name === 'PromptRunIDsJSON')?.Value ?? '[]'),
        ) ?? [];
        await assertPromptRunsExistInDb(ctx, dreamPromptRunIds, 'W6L1 Run Canon Dreaming Cycle');

        const dreamResultObj = SafeJSONParse<{ Outcomes?: Array<{ ProposalID?: string | null; Kept?: boolean }> }>(
            String(approverDreamParams.find((p) => p.Name === 'ResultJSON')?.Value ?? '{}'),
        );
        const dreamProposalIds = (dreamResultObj?.Outcomes ?? [])
            .map((o) => o.ProposalID)
            .filter((id): id is string => Boolean(id));
        createdProposalIds.push(...dreamProposalIds);
        Assert(dreamProposalIds.length >= 1, 'W6L1: Dreaming cycle must record >= 1 ledger proposal with real prompt runs');
        const dreamProp = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
            PROPOSAL_LEDGER_ENTITY,
            ctx.User,
        );
        Assert(await dreamProp.InnerLoad(CompositeKey.FromID(dreamProposalIds[0])), 'W6L1: dreaming proposal must load');
        const dreamGenMeta = SafeJSONParse<{ promptRunIds?: string[] }>(dreamProp.GeneratorMetadata ?? '');
        Assert(
            Array.isArray(dreamGenMeta?.promptRunIds) && dreamGenMeta!.promptRunIds.length >= 1,
            'W6L1: dreaming proposal GeneratorMetadata must persist PromptRunIDs',
        );

        // =====================================================================
        // 4. Run Canon Harness Refiner (real managed prompts + D33, zero mocks)
        // =====================================================================
        await setKnowledgeHubAppSettingTemp(ctx, CANON_CONTEXT_SETTING_KEYS.HarnessRefinerEnabled, 'true', tracker);

        const restrictedRefinerRes = await ActionEngineServer.Instance.RunAction({
            Action: refinerAction!,
            ContextUser: restrictedUser,
            Provider: ctx.Provider,
            Filters: [],
            Params: [Object.assign(new ActionParam(), { Name: 'TargetAgentID', Type: 'Input', Value: testAgentId })],
        });
        AssertEqual(restrictedRefinerRes.Success, false, 'W6L1: Run Canon Harness Refiner must refuse restricted UI user');

        const approverRefinerParams = [
            Object.assign(new ActionParam(), { Name: 'TargetAgentID', Type: 'Input', Value: testAgentId }),
            Object.assign(new ActionParam(), { Name: 'ProblemKey', Type: 'Input', Value: `w6l-arr-accuracy-${suffix}` }),
            Object.assign(new ActionParam(), {
                Name: 'ProblemSummary',
                Type: 'Input',
                Value: 'Agent occasionally includes one-time onboarding fees in ARR instead of citing recurring revenue policy.',
            }),
            Object.assign(new ActionParam(), { Name: 'MinObservedEffect', Type: 'Input', Value: -1.0 }),
            Object.assign(new ActionParam(), { Name: 'MaxCostUSD', Type: 'Input', Value: 0.5 }),
        ];
        const approverRefinerRes = await ActionEngineServer.Instance.RunAction({
            Action: refinerAction!,
            ContextUser: approverUser,
            Provider: ctx.Provider,
            Filters: [],
            Params: approverRefinerParams,
        });
        Assert(approverRefinerRes.Success, `W6L1: Run Canon Harness Refiner failed: ${approverRefinerRes.Message}`);
        const refinerCycleId = String(approverRefinerParams.find((p) => p.Name === 'LearningCycleID')?.Value ?? '');
        if (refinerCycleId) createdCycleIds.push(refinerCycleId);
        Assert(Boolean(refinerCycleId), 'W6L1: Harness Refiner must persist LearningCycleID');

        const refinerPromptRunIds = SafeJSONParse<string[]>(
            String(approverRefinerParams.find((p) => p.Name === 'PromptRunIDsJSON')?.Value ?? '[]'),
        ) ?? [];
        await assertPromptRunsExistInDb(ctx, refinerPromptRunIds, 'W6L1 Run Canon Harness Refiner');

        const refinerResultObj = SafeJSONParse<{ Outcomes?: Array<{ ProposalID?: string | null }> }>(
            String(approverRefinerParams.find((p) => p.Name === 'ResultJSON')?.Value ?? '{}'),
        );
        const refinerProposalIds = (refinerResultObj?.Outcomes ?? [])
            .map((o) => o.ProposalID)
            .filter((id): id is string => Boolean(id));
        createdProposalIds.push(...refinerProposalIds);
        Assert(refinerProposalIds.length >= 1, 'W6L1: Harness Refiner must record >= 1 ledger proposal with real prompt runs');
        const refinerProp = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
            PROPOSAL_LEDGER_ENTITY,
            ctx.User,
        );
        Assert(await refinerProp.InnerLoad(CompositeKey.FromID(refinerProposalIds[0])), 'W6L1: refiner proposal must load');
        const refinerGenMeta = SafeJSONParse<{ promptRunIds?: string[] }>(refinerProp.GeneratorMetadata ?? '');
        Assert(
            Array.isArray(refinerGenMeta?.promptRunIds) && refinerGenMeta!.promptRunIds.length >= 2,
            'W6L1: refiner proposal GeneratorMetadata must persist proposer + blind-judge PromptRunIDs',
        );

        console.log(
            `[W6L1] All 4 Wave 6 learning actions verified live (restricted refused + approver succeeded): ` +
                `profileRuns=${profilePromptRunIds.length}, usageCreated=${usageCreatedCount}, ` +
                `dreamRuns=${dreamPromptRunIds.length} (proposals=${dreamProposalIds.length}), ` +
                `refinerRuns=${refinerPromptRunIds.length} (proposals=${refinerProposalIds.length})`,
        );
    } catch (err: unknown) {
        failed = true;
        throw err;
    } finally {
        await CleanupWave5Fixtures(`${CANON_WAVE6_LEARNING_LIVE_BUNDLE}.W6L1`, ctx, tracker, failed);
    }
}

export const CanonWave6LearningLiveChecks: readonly NamedCheck[] = [
    {
        Id: `${CANON_WAVE6_LEARNING_LIVE_BUNDLE}.W6L1`,
        Name: 'W6L1: Live-model end-to-end execution of all 4 Wave 6 learning Actions (restricted refusal + approver ledger proposals with real PromptRunIDs)',
        RequiresLiveModel: true,
        Fn: runW6LearningLiveCheck,
    },
];

for (const check of CanonWave6LearningLiveChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
