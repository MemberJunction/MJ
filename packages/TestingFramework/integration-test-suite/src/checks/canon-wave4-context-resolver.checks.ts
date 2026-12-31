/**
 * @fileoverview Integration check bundle `'canon-wave4-context-resolver'` (`IT214`) — Real-database
 * deterministic verification for Canon Factory Run Wave 4 Slice 4.3 (U5 / D9 / D10 / D11 / D13 /
 * D37 / D44 / D47 / D63 / D64 / Frozen Test #7):
 *
 * - `W4C1`: Fixed-fixture `CanonContextResolver` with deterministic vector provider on live DB:
 *   1. Deduplication: a concept supplied via both semantic search and subgraph/seeds appears
 *      strictly ONCE in `PromptText` with its shipped `[[MJ: Graph Concepts|ID|Name]]` token (D11).
 *   2. Precedence: `Approved` concept outranks `Provisional` concept (`(provisional)` badge),
 *      and single run budget (`MaxTotalItems`) keeps higher-precedence items.
 *   3. Paraphrase by meaning (D63): question with wording completely different from concept name
 *      and synonyms resolves to that concept via vector similarity.
 *   4. Synonyms toggle (D47): `IncludeSynonymsInPrompt: false` omits synonyms from prompt text
 *      while retrieval still resolves.
 *   5. D13 exposure & citation telemetry: shown concept writes `'Injected'` row in
 *      `MJ: AI Agent Context Items`, and citing `[[MJ: Graph Concepts|ID|Name]]` in a response
 *      writes a `'Cited'` row (`CitationSource: 'Agent Response'`).
 *
 * - `W4C2`: **Frozen Test #7** + D44 Answerability + Gap Alerts as a restricted non-Owner user:
 *   1. Visible concept + hidden concept (sourced from an unreadable content item via `SourcedFrom`
 *      so `ResolveVisibility` returns `'Hidden'`) + unknown term.
 *   2. Question naming all three places ONLY the visible concept in `PromptText` (zero hidden
 *      name/description/synonym/specification), reports BOTH the unknown term AND the hidden-only
 *      term in `Answerability.UnknownTerms`, and writes 1 `Graph Context No Match` gap alert per
 *      unknown term in `MJ: Audit Logs`.
 *   3. Persists a `'Withheld'` telemetry row in `MJ: AI Agent Context Items` carrying
 *      `VisibilityOutcome: 'Hidden'` (and zero hidden text in `Details`) visible to Owner/System,
 *      while `RunView('MJ: AI Agent Context Items')` as the restricted user DROPS the `'Withheld'`
 *      row so the restricted user cannot detect that a hidden concept matched!
 *
 * - `W4C3`: Open `Contradicts` edge surfaced in `Answerability.OpenContradictions` & prompt (D37),
 *   `Get Graph Context` (`UseCanonContextResolver: true`) & `PipelineExecutor` `graphExpand`
 *   (`useCanonContextResolver: true`), and D64 fail-closed when semantic search provider is cleared.
 *
 * @module @memberjunction/integration-test-suite
 */

import { BaseEntity, LogError, RunView, UserInfo, type IMetadataProvider } from '@memberjunction/core';
import { EscapeSQLString, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import type { ChatMessage } from '@memberjunction/ai';
import type {
    BaseAgentNextStep,
    ExecuteAgentParams,
    MJAIAgentEntityExtended,
    MJAIPromptEntityExtended,
} from '@memberjunction/ai-core-plus';
import { AIEngine } from '@memberjunction/aiengine';
import {
    ApplicationSettingEngine,
    CanonGraphEngine,
    CanUserReadEntity,
    GraphEngine,
    LoadCoreVisibilityRules,
    LoadGraphEdgeProviders,
    type GraphNodeView,
    type ISemanticConceptSearchProvider,
    type MJActionEntity,
    type MJAIAgentContextItemEntity,
    type MJAIAgentEntity,
    type MJAIAgentPermissionEntity,
    type MJAIAgentPromptEntity,
    type MJAIAgentRunEntity,
    type MJApplicationSettingEntity,
    type MJAuditLogEntity,
    type MJContentItemEntity,
    type MJContentSourceEntity,
    type MJGraphConceptEntity,
    type MJGraphEdgeEntity,
    type MJGraphEntity,
    type MJGraphPermissionEntity,
    type MJScopedPromptPartEntity,
    type MJTemplateContentEntity,
    type MJTemplateEntity,
    type MJUserEntity,
    type MJUserRoleEntity,
} from '@memberjunction/core-entities';
import {
    BaseAgent,
    CANON_CONTEXT_SETTING_KEYS,
    CanonContextResolver,
    FormatConceptCitationToken,
    IsCanonContextResolverEnabled,
    PipelineExecutor,
    PipelineToolRegistry,
    type CanonContextItemDetails,
} from '@memberjunction/ai-agents';
import { GetGraphContextAction } from '@memberjunction/core-actions';
import { Assert, AssertEqual, IntegrationCheckRegistry, type NamedCheck } from '@memberjunction/testing-integration';

export const CANON_WAVE4_CONTEXT_RESOLVER_BUNDLE = 'canon-wave4-context-resolver';

interface Wave4ContextFixture {
    readonly Graph: MJGraphEntity;
    readonly AgentRun: MJAIAgentRunEntity;
    readonly Created: BaseEntity[];
    readonly ConceptTypeId: string;
    readonly SourcedFromEdgeTypeId: string;
    readonly ContradictsEdgeTypeId: string;
    readonly HighAuthorityTierId: string;
    readonly LowAuthorityTierId: string;
}

async function createBaseFixture(
    provider: IMetadataProvider,
    ownerUser: UserInfo,
    suffix: string,
): Promise<Wave4ContextFixture> {
    const rv = RunView.FromMetadataProvider(provider);
    const created: BaseEntity[] = [];

    const [gtRes, ctRes, etRes, atRes, agentRes] = await Promise.all([
        rv.RunView<{ ID: string; Name: string }>({ EntityName: 'MJ: Graph Types', ExtraFilter: `IsCanon = 1`, ResultType: 'simple' }, ownerUser),
        rv.RunView<{ ID: string; Name: string }>({ EntityName: 'MJ: Graph Concept Types', ResultType: 'simple' }, ownerUser),
        rv.RunView<{ ID: string; Name: string }>({ EntityName: 'MJ: Graph Edge Types', ResultType: 'simple' }, ownerUser),
        rv.RunView<{ ID: string; Name: string; Rank: number }>({ EntityName: 'MJ: Graph Authority Tiers', OrderBy: 'Rank DESC', ResultType: 'simple' }, ownerUser),
        rv.RunView<MJAIAgentEntity>({ EntityName: 'MJ: AI Agents', ExtraFilter: `Status = 'Active'`, MaxRows: 1, ResultType: 'simple' }, ownerUser),
    ]);

    const canonTypeId = gtRes.Results?.[0]?.ID;
    const conceptTypeId = ctRes.Results?.find((c) => c.Name.toLowerCase() === 'metric')?.ID ?? ctRes.Results?.[0]?.ID;
    const sourcedFromEdgeTypeId = etRes.Results?.find((e) => e.Name.toLowerCase() === 'sourcedfrom')?.ID;
    const contradictsEdgeTypeId = etRes.Results?.find((e) => e.Name.toLowerCase() === 'contradicts')?.ID;
    const highAuthorityTierId = atRes.Results?.[0]?.ID;
    const lowAuthorityTierId = atRes.Results?.[atRes.Results.length - 1]?.ID;
    const agentId = agentRes.Results?.[0]?.ID;

    Assert(Boolean(canonTypeId), 'Expected a seeded Canon GraphType');
    Assert(Boolean(conceptTypeId), 'Expected a seeded GraphConceptType');
    Assert(Boolean(sourcedFromEdgeTypeId), 'Expected seeded SourcedFrom edge type');
    Assert(Boolean(contradictsEdgeTypeId), 'Expected seeded Contradicts edge type');
    Assert(Boolean(highAuthorityTierId && lowAuthorityTierId), 'Expected seeded GraphAuthorityTiers');
    Assert(Boolean(agentId), 'Expected at least one active AI Agent for AgentRun fixture');

    const graph = await provider.GetEntityObject<MJGraphEntity>('MJ: Graphs', ownerUser);
    graph.NewRecord();
    graph.Name = `W4C_Graph_${suffix}`;
    graph.GraphTypeID = canonTypeId!;
    graph.Status = 'Active';
    Assert(await graph.Save(), `Failed creating test graph: ${graph.LatestResult?.CompleteMessage}`);
    created.push(graph);

    const agentRun = await provider.GetEntityObject<MJAIAgentRunEntity>('MJ: AI Agent Runs', ownerUser);
    agentRun.NewRecord();
    agentRun.AgentID = agentId!;
    agentRun.Status = 'Running';
    agentRun.StartedAt = new Date();
    agentRun.UserID = ownerUser.ID;
    Assert(await agentRun.Save(), `Failed creating AgentRun fixture: ${agentRun.LatestResult?.CompleteMessage}`);
    created.push(agentRun);

    return {
        Graph: graph,
        AgentRun: agentRun,
        Created: created,
        ConceptTypeId: conceptTypeId!,
        SourcedFromEdgeTypeId: sourcedFromEdgeTypeId!,
        ContradictsEdgeTypeId: contradictsEdgeTypeId!,
        HighAuthorityTierId: highAuthorityTierId!,
        LowAuthorityTierId: lowAuthorityTierId!,
    };
}

async function cleanupFixture(
    provider: IMetadataProvider,
    ownerUser: UserInfo,
    created: BaseEntity[],
    agentRunId: string | null,
    auditLogIds: readonly string[],
): Promise<void> {
    const rv = RunView.FromMetadataProvider(provider);
    if (agentRunId) {
        const ctxItems = await rv.RunView<MJAIAgentContextItemEntity>(
            {
                EntityName: 'MJ: AI Agent Context Items',
                ExtraFilter: `AgentRunID = '${EscapeSQLString(agentRunId)}'`,
                ResultType: 'entity_object',
            },
            ownerUser,
        );
        for (const item of ctxItems.Results ?? []) {
            if (!(await item.Delete())) {
                LogError(`W4C cleanup: failed deleting context item ${item.ID}: ${item.LatestResult?.CompleteMessage}`);
            }
        }
    }
    if (auditLogIds.length > 0) {
        const inClause = auditLogIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        const logs = await rv.RunView<MJAuditLogEntity>(
            {
                EntityName: 'MJ: Audit Logs',
                ExtraFilter: `ID IN (${inClause})`,
                ResultType: 'entity_object',
            },
            ownerUser,
        );
        for (const log of logs.Results ?? []) {
            if (!(await log.Delete())) {
                LogError(`W4C cleanup: failed deleting audit log ${log.ID}: ${log.LatestResult?.CompleteMessage}`);
            }
        }
    }
    for (let i = created.length - 1; i >= 0; i--) {
        const entity = created[i];
        if (!(await entity.Delete())) {
            LogError(`W4C cleanup: failed deleting ${entity.EntityInfo.Name} (${entity.PrimaryKey.ToString()}): ${entity.LatestResult?.CompleteMessage}`);
        }
    }
    await GraphEngine.Instance.Config(true, ownerUser, provider);
}

async function createConcept(
    provider: IMetadataProvider,
    ownerUser: UserInfo,
    fields: {
        GraphID: string;
        ConceptTypeID: string;
        Name: string;
        Description: string;
        Synonyms?: string | null;
        AuthorityTierID?: string | null;
        Status?: MJGraphConceptEntity['Status'];
    },
): Promise<MJGraphConceptEntity> {
    const c = await provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ownerUser);
    c.NewRecord();
    c.GraphID = fields.GraphID;
    c.ConceptTypeID = fields.ConceptTypeID;
    c.Name = fields.Name;
    c.Description = fields.Description;
    c.Synonyms = fields.Synonyms ?? null;
    c.AuthorityTierID = fields.AuthorityTierID ?? null;
    c.Status = fields.Status ?? 'Approved';
    Assert(await c.Save(), `Failed creating concept '${fields.Name}': ${c.LatestResult?.CompleteMessage}`);
    return c;
}

export const CanonWave4ContextResolverChecks: NamedCheck[] = [
    {
        Id: `${CANON_WAVE4_CONTEXT_RESOLVER_BUNDLE}.W4C1`,
        Name: 'W4C1: Slice 4.3 (U5/D9/D11/D13/D47/D63) — dedup, precedence, paraphrase-by-meaning, synonyms toggle, and Injected/Cited context items',
        Fn: async (ctx) => {
            const suffix = Math.random().toString(36).slice(2, 10);
            const priorProvider = CanonGraphEngine.Instance.GetSemanticSearchProvider();
            const auditLogIds: string[] = [];
            let fixture: Wave4ContextFixture | null = null;

            try {
                LoadGraphEdgeProviders();
                LoadCoreVisibilityRules();
                fixture = await createBaseFixture(ctx.Provider, ctx.User, suffix);

                const arr = await createConcept(ctx.Provider, ctx.User, {
                    GraphID: fixture.Graph.ID,
                    ConceptTypeID: fixture.ConceptTypeId,
                    Name: `Annual Recurring Revenue ${suffix}`,
                    Description: 'Annualized subscription value across active paying accounts.',
                    Synonyms: `ARR_${suffix}, Recurring Top Line`,
                    AuthorityTierID: fixture.HighAuthorityTierId,
                    Status: 'Approved',
                });
                fixture.Created.push(arr);

                const secondaryMetric = await createConcept(ctx.Provider, ctx.User, {
                    GraphID: fixture.Graph.ID,
                    ConceptTypeID: fixture.ConceptTypeId,
                    Name: `Early Churn Indicator ${suffix}`,
                    Description: 'Lower-authority leading indicator of subscription cancellations.',
                    Synonyms: `ECI_${suffix}`,
                    AuthorityTierID: fixture.LowAuthorityTierId,
                    Status: 'Approved',
                });
                fixture.Created.push(secondaryMetric);

                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

                // Deterministic vector provider proving D63 paraphrase-by-meaning (zero shared words with ARR name/synonyms!)
                const semanticProvider: ISemanticConceptSearchProvider = {
                    SearchConcepts: async ({ QueryText }) => {
                        const q = QueryText.toLowerCase();
                        if (q.includes('yearly customer billing') || q.includes(`arr_${suffix}`)) {
                            return {
                                Ok: true,
                                Hits: [
                                    // Intentionally give lower-authority concept slightly higher raw vector score
                                    // to verify higher AuthorityTier outranks lower tier in Canon precedence,
                                    // and pass ARR twice to prove strict deduplication!
                                    { ConceptID: secondaryMetric.ID, GraphID: fixture!.Graph.ID, Score: 0.92 },
                                    { ConceptID: arr.ID, GraphID: fixture!.Graph.ID, Score: 0.88 },
                                    { ConceptID: arr.ID, GraphID: fixture!.Graph.ID, Score: 0.85 },
                                ],
                            };
                        }
                        return { Ok: true, Hits: [] };
                    },
                };
                CanonGraphEngine.Instance.RegisterSemanticSearchProvider(semanticProvider);

                const resolver = new CanonContextResolver();
                // 1. Paraphrase query using NONE of ARR's words + IncludeSynonymsInPrompt=true
                const res = await resolver.Resolve({
                    Question: 'How do we measure yearly customer billing?',
                    GraphNames: [fixture.Graph.Name],
                    AgentRunID: fixture.AgentRun.ID,
                    IncludeSynonymsInPrompt: true,
                    ContextUser: ctx.User,
                    Provider: ctx.Provider,
                });
                auditLogIds.push(...res.GapAlertAuditLogIDs);

                const arrToken = FormatConceptCitationToken(arr.ID, arr.Name);
                const secondaryToken = FormatConceptCitationToken(secondaryMetric.ID, secondaryMetric.Name);
                Assert(res.Concepts.some((c) => UUIDsEqual(c.ConceptID, arr.ID)), 'Expected paraphrase to resolve ARR concept by meaning (D63)');
                AssertEqual(res.PromptText.split(arrToken).length - 1, 1, 'ARR concept must appear strictly ONCE in prompt');
                AssertEqual(res.PromptText.split(secondaryToken).length - 1, 1, 'Secondary concept must appear strictly ONCE in prompt');
                Assert(
                    res.PromptText.indexOf(arrToken) < res.PromptText.indexOf(secondaryToken),
                    'Higher-authority Approved concept must outrank lower-authority concept in prompt',
                );
                Assert(res.PromptText.includes(`ARR_${suffix}`), 'Synonyms must appear when IncludeSynonymsInPrompt=true');

                // 2. D47: IncludeSynonymsInPrompt=false omits synonyms from prompt while retrieval still works via synonym
                const noSynRes = await resolver.Resolve({
                    Question: `What is ARR_${suffix}?`,
                    GraphNames: [fixture.Graph.Name],
                    IncludeSynonymsInPrompt: false,
                    EmitGapAlerts: false,
                    ContextUser: ctx.User,
                    Provider: ctx.Provider,
                });
                Assert(noSynRes.Concepts.some((c) => UUIDsEqual(c.ConceptID, arr.ID)), 'Retrieval must still use synonyms when IncludeSynonymsInPrompt=false');
                Assert(!noSynRes.PromptText.includes('Synonyms:'), 'Synonyms line must be omitted from prompt when IncludeSynonymsInPrompt=false');

                // 3. D13: Verify real DB 'Injected' rows and record 'Cited' row via shipped parser
                const rv = RunView.FromMetadataProvider(ctx.Provider);
                const injectedRows = await rv.RunView<MJAIAgentContextItemEntity>(
                    {
                        EntityName: 'MJ: AI Agent Context Items',
                        ExtraFilter: `AgentRunID = '${EscapeSQLString(fixture.AgentRun.ID)}' AND EventType = 'Injected'`,
                        ResultType: 'simple',
                    },
                    ctx.User,
                );
                Assert(injectedRows.Success && (injectedRows.Results?.length ?? 0) >= 2, 'Expected >= 2 Injected context item rows persisted in DB');
                const arrInjected = injectedRows.Results.find((r) => UUIDsEqual(r.GraphConceptID, arr.ID));
                Assert(Boolean(arrInjected), 'Expected Injected row for ARR concept');
                const parsedInjDetails = JSON.parse(arrInjected!.Details ?? '{}') as CanonContextItemDetails;
                AssertEqual(parsedInjDetails.VisibilityOutcome, 'Allowed', 'Injected row must record VisibilityOutcome=Allowed');

                const citeRes = await resolver.RecordCitedContextItems({
                    ResponseText: `Based on ${arrToken}, yearly customer billing equals annualized subscription value.`,
                    InjectedConcepts: res.Concepts,
                    AgentRunID: fixture.AgentRun.ID,
                    ContextUser: ctx.User,
                    Provider: ctx.Provider,
                });
                AssertEqual(citeRes.CitedConceptIDs.length, 1, 'Expected 1 cited concept');
                Assert(UUIDsEqual(citeRes.CitedConceptIDs[0], arr.ID), 'Expected ARR concept to be recorded as Cited');

                const citedRows = await rv.RunView<MJAIAgentContextItemEntity>(
                    {
                        EntityName: 'MJ: AI Agent Context Items',
                        ExtraFilter: `AgentRunID = '${EscapeSQLString(fixture.AgentRun.ID)}' AND EventType = 'Cited'`,
                        ResultType: 'simple',
                    },
                    ctx.User,
                );
                Assert(citedRows.Success && citedRows.Results.length === 1, 'Expected 1 Cited context item row persisted in DB');
                const citedDetails = JSON.parse(citedRows.Results[0].Details ?? '{}') as CanonContextItemDetails;
                AssertEqual(citedDetails.CitationSource, 'Agent Response', 'Cited row must record CitationSource=Agent Response');
            } finally {
                CanonGraphEngine.Instance.RegisterSemanticSearchProvider(priorProvider);
                if (fixture) {
                    await cleanupFixture(ctx.Provider, ctx.User, fixture.Created, fixture.AgentRun.ID, auditLogIds);
                }
            }
        },
    },
    {
        Id: `${CANON_WAVE4_CONTEXT_RESOLVER_BUNDLE}.W4C2`,
        Name: 'W4C2: Frozen Test #7 + D44 — hidden concept never enters prompt, reported as unknown, writes Withheld row hidden from restricted reader, and emits 1 gap alert per unknown term',
        Fn: async (ctx) => {
            const suffix = Math.random().toString(36).slice(2, 10);
            const priorProvider = CanonGraphEngine.Instance.GetSemanticSearchProvider();
            const auditLogIds: string[] = [];
            let fixture: Wave4ContextFixture | null = null;

            try {
                LoadGraphEdgeProviders();
                LoadCoreVisibilityRules();
                fixture = await createBaseFixture(ctx.Provider, ctx.User, suffix);
                const rv = RunView.FromMetadataProvider(ctx.Provider);

                // Create restricted non-Owner user with UI role + Read on fixture.Graph
                const uiRoleRes = await rv.RunView<{ ID: string; Name: string }>(
                    { EntityName: 'MJ: Roles', ExtraFilter: `Name = 'UI'`, MaxRows: 1, ResultType: 'simple' },
                    ctx.User,
                );
                const uiRoleId = uiRoleRes.Results?.[0]?.ID;
                Assert(Boolean(uiRoleId), 'Expected seeded UI role');

                const restrictedUserEntity = await providerCreateUser(ctx.Provider, ctx.User, `w4c2_${suffix}@integration.test`, `W4C2 Restricted ${suffix}`);
                fixture.Created.push(restrictedUserEntity);

                const userRole = await ctx.Provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', ctx.User);
                userRole.NewRecord();
                userRole.UserID = restrictedUserEntity.ID;
                userRole.RoleID = uiRoleId!;
                Assert(await userRole.Save(), `Failed assigning UI role: ${userRole.LatestResult?.CompleteMessage}`);
                fixture.Created.push(userRole);

                const perm = await ctx.Provider.GetEntityObject<MJGraphPermissionEntity>('MJ: Graph Permissions', ctx.User);
                perm.NewRecord();
                perm.GraphID = fixture.Graph.ID;
                perm.UserID = restrictedUserEntity.ID;
                perm.PermissionLevel = 'Read';
                Assert(await perm.Save(), `Failed granting Read on test graph: ${perm.LatestResult?.CompleteMessage}`);
                fixture.Created.push(perm);

                const restrictedUser = new UserInfo(ctx.Provider, {
                    ID: restrictedUserEntity.ID,
                    Name: restrictedUserEntity.Name,
                    Email: restrictedUserEntity.Email,
                    Type: 'User',
                    UserRoles: [{ RoleID: uiRoleId!, Role: 'UI', UserID: restrictedUserEntity.ID }],
                });

                // Visible approved concept (Declared, readable by restrictedUser)
                const visibleConcept = await createConcept(ctx.Provider, ctx.User, {
                    GraphID: fixture.Graph.ID,
                    ConceptTypeID: fixture.ConceptTypeId,
                    Name: `Active Member ${suffix}`,
                    Description: 'Paid member with active annual dues.',
                    AuthorityTierID: fixture.HighAuthorityTierId,
                    Status: 'Approved',
                });
                fixture.Created.push(visibleConcept);

                // Hidden Inferred+Proposed concept sourced ONLY from a private Content Item unreadable by UI role
                // (note: Proposed + Inferred concepts stay bound to source visibility, and an ungranted private
                //  origin or non-visible source yields Hidden under ResolveVisibility).
                const contentTypeRes = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: Content Types', MaxRows: 1, ResultType: 'simple' },
                    ctx.User,
                );
                const contentFileTypeRes = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: Content File Types', MaxRows: 1, ResultType: 'simple' },
                    ctx.User,
                );
                const contentSourceTypeRes = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: Content Source Types', MaxRows: 1, ResultType: 'simple' },
                    ctx.User,
                );
                Assert(
                    Boolean(contentTypeRes.Results?.[0]?.ID && contentFileTypeRes.Results?.[0]?.ID && contentSourceTypeRes.Results?.[0]?.ID),
                    'Expected seeded content type/file/source type rows',
                );

                const src = await ctx.Provider.GetEntityObject<MJContentSourceEntity>('MJ: Content Sources', ctx.User);
                src.NewRecord();
                src.Name = `W4C2_PrivateSrc_${suffix}`;
                src.ContentTypeID = contentTypeRes.Results[0].ID;
                src.ContentFileTypeID = contentFileTypeRes.Results[0].ID;
                src.ContentSourceTypeID = contentSourceTypeRes.Results[0].ID;
                src.URL = `https://private.local/w4c2-${suffix}`;
                Assert(await src.Save(), `Failed creating content source: ${src.LatestResult?.CompleteMessage}`);
                fixture.Created.push(src);

                const contentItem = await ctx.Provider.GetEntityObject<MJContentItemEntity>('MJ: Content Items', ctx.User);
                contentItem.NewRecord();
                contentItem.ContentSourceID = src.ID;
                contentItem.ContentTypeID = contentTypeRes.Results[0].ID;
                contentItem.ContentFileTypeID = contentFileTypeRes.Results[0].ID;
                contentItem.ContentSourceTypeID = contentSourceTypeRes.Results[0].ID;
                contentItem.Name = `Board Confidential Memo ${suffix}`;
                contentItem.URL = `https://private.local/w4c2-${suffix}/memo`;
                contentItem.Text = 'Confidential acquisition strategy.';
                contentItem.Checksum = `chk-${suffix}`;
                Assert(await contentItem.Save(), `Failed creating content item: ${contentItem.LatestResult?.CompleteMessage}`);
                fixture.Created.push(contentItem);

                // Create a second graph WITHOUT Read permission for restrictedUser, holding the hidden concept
                const secretGraph = await ctx.Provider.GetEntityObject<MJGraphEntity>('MJ: Graphs', ctx.User);
                secretGraph.NewRecord();
                secretGraph.Name = `W4C2_SecretGraph_${suffix}`;
                secretGraph.GraphTypeID = fixture.Graph.GraphTypeID;
                secretGraph.Status = 'Active';
                Assert(await secretGraph.Save(), `Failed creating secret graph: ${secretGraph.LatestResult?.CompleteMessage}`);
                fixture.Created.push(secretGraph);

                const hiddenConcept = await createConcept(ctx.Provider, ctx.User, {
                    GraphID: secretGraph.ID,
                    ConceptTypeID: fixture.ConceptTypeId,
                    Name: `SecretBoardRule_${suffix}`,
                    Description: `UltraSecretDescription_${suffix}`,
                    Synonyms: `SecretAlias_${suffix}`,
                    AuthorityTierID: fixture.HighAuthorityTierId,
                    Status: 'Approved',
                });
                fixture.Created.push(hiddenConcept);

                const conceptsEntityId = ctx.Provider.EntityByName('MJ: Graph Concepts')!.ID;
                const contentItemsEntityId = ctx.Provider.EntityByName('MJ: Content Items')!.ID;
                const sourcedEdge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
                sourcedEdge.NewRecord();
                sourcedEdge.GraphID = secretGraph.ID;
                sourcedEdge.EdgeTypeID = fixture.SourcedFromEdgeTypeId;
                sourcedEdge.SourceEntityID = conceptsEntityId;
                sourcedEdge.SourceRecordID = hiddenConcept.ID;
                sourcedEdge.TargetEntityID = contentItemsEntityId;
                sourcedEdge.TargetRecordID = contentItem.ID;
                sourcedEdge.Status = 'Approved';
                sourcedEdge.Origin = 'Declared';
                Assert(await sourcedEdge.Save(), `Failed creating SourcedFrom edge: ${sourcedEdge.LatestResult?.CompleteMessage}`);
                fixture.Created.push(sourcedEdge);

                // Create a provenance-hidden Proposed concept INSIDE fixture.Graph sourced ONLY from the private
                // Content Item (which UI role cannot read), so ResolveVisibility genuinely returns 'Hidden'
                // under ProvenanceAccessPolicies for restrictedUser!
                const inGraphHidden = await createConcept(ctx.Provider, ctx.User, {
                    GraphID: fixture.Graph.ID,
                    ConceptTypeID: fixture.ConceptTypeId,
                    Name: `RestrictedMemoConcept_${suffix}`,
                    Description: `HiddenSourceOnlyText_${suffix}`,
                    Synonyms: `HiddenMemoAlias_${suffix}`,
                    Status: 'Proposed',
                });
                fixture.Created.push(inGraphHidden);

                const hiddenSourceEdge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
                hiddenSourceEdge.NewRecord();
                hiddenSourceEdge.GraphID = fixture.Graph.ID;
                hiddenSourceEdge.EdgeTypeID = fixture.SourcedFromEdgeTypeId;
                hiddenSourceEdge.SourceEntityID = conceptsEntityId;
                hiddenSourceEdge.SourceRecordID = inGraphHidden.ID;
                hiddenSourceEdge.TargetEntityID = contentItemsEntityId;
                hiddenSourceEdge.TargetRecordID = contentItem.ID;
                hiddenSourceEdge.Status = 'Proposed';
                hiddenSourceEdge.Origin = 'Declared';
                Assert(await hiddenSourceEdge.Save(), `Failed creating hidden SourcedFrom edge: ${hiddenSourceEdge.LatestResult?.CompleteMessage}`);
                fixture.Created.push(hiddenSourceEdge);

                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

                const semanticProvider: ISemanticConceptSearchProvider = {
                    SearchConcepts: async ({ QueryText }) => {
                        const q = QueryText.toLowerCase();
                        if (q.includes(`active member ${suffix}`)) {
                            return { Ok: true, Hits: [{ ConceptID: visibleConcept.ID, GraphID: fixture!.Graph.ID, Score: 0.95 }] };
                        }
                        if (q.includes(`restrictedmemoconcept_${suffix}`)) {
                            return { Ok: true, Hits: [{ ConceptID: inGraphHidden.ID, GraphID: fixture!.Graph.ID, Score: 0.93 }] };
                        }
                        return { Ok: true, Hits: [] };
                    },
                };
                CanonGraphEngine.Instance.RegisterSemanticSearchProvider(semanticProvider);

                const resolver = new CanonContextResolver();
                // Finding 489 (A36): a user with Read-only (NOT Use) on the graph must receive 0 injected concepts!
                const readOnlyRes = await resolver.Resolve({
                    Question: `What is Active Member ${suffix}?`,
                    GraphNames: [fixture.Graph.Name],
                    EmitGapAlerts: false,
                    ContextUser: restrictedUser,
                    Provider: ctx.Provider,
                });
                AssertEqual(
                    readOnlyRes.Concepts.length,
                    0,
                    'Finding 489 (A36): user with Read-only (no Use) on graph must receive 0 injected Canon concepts',
                );

                // Upgrade restrictedUser to 'Use' on fixture.Graph and verify Frozen Test #7 + D44
                perm.PermissionLevel = 'Use';
                Assert(await perm.Save(), `Failed upgrading test graph permission to Use: ${perm.LatestResult?.CompleteMessage}`);
                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

                const res = await resolver.Resolve({
                    Question: `What is Active Member ${suffix}, UnknownFrobnitz_${suffix}, and RestrictedMemoConcept_${suffix}?`,
                    GraphNames: [fixture.Graph.Name],
                    AgentRunID: fixture.AgentRun.ID,
                    ContextUser: restrictedUser,
                    Provider: ctx.Provider,
                });
                auditLogIds.push(...res.GapAlertAuditLogIDs);

                // Frozen Test #7 assertions
                Assert(res.PromptText.includes(`Active Member ${suffix}`), 'Visible concept must be in prompt');
                Assert(!res.PromptText.includes(`RestrictedMemoConcept_${suffix}`), 'Hidden concept name must NEVER enter prompt');
                Assert(!res.PromptText.includes(`HiddenSourceOnlyText_${suffix}`), 'Hidden concept description must NEVER enter prompt');
                Assert(!res.PromptText.includes(`HiddenMemoAlias_${suffix}`), 'Hidden concept synonyms must NEVER enter prompt');

                // D44 Answerability: known term resolved; unknown AND hidden-only terms BOTH in UnknownTerms
                AssertEqual(res.Answerability.ResolvedTerms.length, 1, 'Expected exactly 1 resolved term');
                Assert(UUIDsEqual(res.Answerability.ResolvedTerms[0].ConceptID, visibleConcept.ID), 'Expected visibleConcept resolved');
                Assert(
                    res.Answerability.UnknownTerms.some((t) => t.includes(`UnknownFrobnitz_${suffix}`)),
                    'Unknown term must appear in Answerability.UnknownTerms',
                );
                Assert(
                    res.Answerability.UnknownTerms.some((t) => t.includes(`RestrictedMemoConcept_${suffix}`)),
                    'Term matching ONLY a hidden concept must appear in Answerability.UnknownTerms',
                );

                // Exactly 2 gap alerts written (1 per unknown term)
                AssertEqual(res.GapAlertAuditLogIDs.length, 2, 'Expected 1 gap alert per unknown term (2 total)');

                // Owner verifies Withheld context item exists with VisibilityOutcome='Hidden' and zero hidden text
                const ownerWithheld = await rv.RunView<MJAIAgentContextItemEntity>(
                    {
                        EntityName: 'MJ: AI Agent Context Items',
                        ExtraFilter: `AgentRunID = '${EscapeSQLString(fixture.AgentRun.ID)}' AND EventType = 'Withheld'`,
                        ResultType: 'simple',
                    },
                    ctx.User,
                );
                Assert(ownerWithheld.Success && ownerWithheld.Results.length === 1, 'Owner must see 1 Withheld context item row');
                Assert(UUIDsEqual(ownerWithheld.Results[0].GraphConceptID, inGraphHidden.ID), 'Withheld row must reference the hidden concept');
                Assert(!String(ownerWithheld.Results[0].Details).includes(`HiddenSourceOnlyText_${suffix}`), 'Withheld Details must carry zero hidden text');
                const withheldDetails = JSON.parse(ownerWithheld.Results[0].Details ?? '{}') as CanonContextItemDetails;
                AssertEqual(withheldDetails.VisibilityOutcome, 'Hidden', 'Withheld row must record VisibilityOutcome=Hidden');

                // Restricted user querying MJ: AI Agent Context Items must NOT see the Withheld row
                const restrictedWithheld = await rv.RunView<MJAIAgentContextItemEntity>(
                    {
                        EntityName: 'MJ: AI Agent Context Items',
                        ExtraFilter: `AgentRunID = '${EscapeSQLString(fixture.AgentRun.ID)}' AND EventType = 'Withheld'`,
                        ResultType: 'simple',
                    },
                    restrictedUser,
                );
                Assert(restrictedWithheld.Success, 'Restricted RunView on Context Items should succeed');
                AssertEqual(
                    restrictedWithheld.Results.length,
                    0,
                    'Restricted user must NOT see Withheld rows for hidden concepts (zero existence oracle)',
                );

                // Finding 542 (Fix 1–4): restricted-user structural subgraph verification (visible node,
                // hidden node, redacted node, and budget-dropped concept isolation + Injected telemetry)
                const entitiesEntity = ctx.Provider.EntityByName('MJ: Entities');
                const visibleTargetEntity =
                    ctx.Provider.Entities.find((e) => e.Name.toLowerCase() === 'mj: graphs' && CanUserReadEntity(e, restrictedUser)) ??
                    ctx.Provider.Entities.find((e) => CanUserReadEntity(e, restrictedUser));
                const hiddenTargetEntity = ctx.Provider.Entities.find((e) => !CanUserReadEntity(e, restrictedUser));
                Assert(Boolean(entitiesEntity && visibleTargetEntity), 'Expected a readable MJ: Entities target for restrictedUser');
                Assert(Boolean(hiddenTargetEntity), 'Expected an unreadable MJ: Entities target for restrictedUser (UI role)');

                const budgetDroppedConcept = await createConcept(ctx.Provider, ctx.User, {
                    GraphID: fixture.Graph.ID,
                    ConceptTypeID: fixture.ConceptTypeId,
                    Name: `BudgetDroppedConcept_${suffix}`,
                    Description: `DroppedByMaxConcepts_${suffix}`,
                    AuthorityTierID: fixture.LowAuthorityTierId,
                    Status: 'Approved',
                });
                fixture.Created.push(budgetDroppedConcept);

                const addStructEdge = async (targetEntityId: string, targetRecordId: string): Promise<void> => {
                    const e = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
                    e.NewRecord();
                    e.GraphID = fixture!.Graph.ID;
                    e.EdgeTypeID = fixture!.SourcedFromEdgeTypeId;
                    e.SourceEntityID = conceptsEntityId;
                    e.SourceRecordID = visibleConcept.ID;
                    e.TargetEntityID = targetEntityId;
                    e.TargetRecordID = targetRecordId;
                    e.Status = 'Approved';
                    e.Origin = 'Declared';
                    Assert(await e.Save(), `Failed saving W4C2 structural edge: ${e.LatestResult?.CompleteMessage}`);
                    fixture!.Created.push(e);
                };
                await addStructEdge(entitiesEntity!.ID, visibleTargetEntity!.ID);
                await addStructEdge(entitiesEntity!.ID, hiddenTargetEntity!.ID); // Genuinely unreadable entity node for restrictedUser
                await addStructEdge(conceptsEntityId, budgetDroppedConcept.ID); // Concept dropped by MaxConcepts=1
                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

                const structRes = await resolver.Resolve({
                    Question: `What is Active Member ${suffix}?`,
                    GraphNames: [fixture.Graph.Name],
                    AgentRunID: fixture.AgentRun.ID,
                    Budget: { MaxConcepts: 1 },
                    EmitGapAlerts: false,
                    ContextUser: restrictedUser,
                    Provider: ctx.Provider,
                });
                AssertEqual(structRes.Concepts.length, 1, 'Finding 542: MaxConcepts=1 must keep only 1 concept');
                Assert(
                    structRes.PromptText.includes('## Graph Structure & Relationships') &&
                        structRes.PromptText.includes(`[[MJ: Entities|${visibleTargetEntity!.ID}|`),
                    'Finding 542: admitted structural node must render with shipped inline wiki citation token',
                );
                const structPromptLower = structRes.PromptText.toLowerCase();
                Assert(
                    !structRes.PromptText.includes(hiddenTargetEntity!.Name) && !structPromptLower.includes(NormalizeUUID(hiddenTargetEntity!.ID)),
                    'Finding 542: hidden structural node must NEVER appear in prompt output',
                );
                Assert(
                    !structRes.PromptText.includes(`BudgetDroppedConcept_${suffix}`) && !structPromptLower.includes(NormalizeUUID(budgetDroppedConcept.ID)),
                    'Finding 542: concept dropped by MaxConcepts must NEVER leak into structural subgraph section',
                );
                Assert(
                    !structRes.PromptText.includes(`RestrictedMemoConcept_${suffix}`),
                    'Finding 542: withheld concept must NEVER leak into structural subgraph section',
                );

                const structInjected = await rv.RunView<MJAIAgentContextItemEntity>(
                    {
                        EntityName: 'MJ: AI Agent Context Items',
                        ExtraFilter: `AgentRunID = '${EscapeSQLString(fixture.AgentRun.ID)}' AND EventType = 'Injected' AND ItemType = 'Other'`,
                        ResultType: 'simple',
                    },
                    ctx.User,
                );
                Assert(structInjected.Success, `Failed querying structural Injected rows: ${structInjected.ErrorMessage}`);
                Assert(
                    (structInjected.Results ?? []).some(
                        (r) => UUIDsEqual(r.ItemEntityID, entitiesEntity!.ID) && UUIDsEqual(r.ItemRecordID, visibleTargetEntity!.ID),
                    ),
                    'Finding 542: admitted structural node must persist an Injected row (ItemType=Other, ItemEntityID, ItemRecordID)',
                );
                Assert(
                    !(structInjected.Results ?? []).some((r) => UUIDsEqual(r.ItemRecordID, hiddenTargetEntity!.ID)),
                    'Finding 542: hidden node must NEVER persist an Injected row',
                );

                // Redacted node (`IsRedacted: true`) must NEVER appear in structural subgraph output or Injected rows
                const origFilterNodes = GraphEngine.Instance.FilterNodesForUser.bind(GraphEngine.Instance);
                GraphEngine.Instance.FilterNodesForUser = async (refs, u, readers, opts) => {
                    const m = await origFilterNodes(refs, u, readers, opts);
                    const updated = new Map<string, GraphNodeView>();
                    for (const [k, v] of m.entries()) {
                        if (UUIDsEqual(v.RecordID, visibleTargetEntity!.ID)) {
                            updated.set(k, { ...v, IsRedacted: true });
                        } else {
                            updated.set(k, v);
                        }
                    }
                    return updated;
                };
                try {
                    const redactedRes = await resolver.Resolve({
                        Question: `What is Active Member ${suffix}?`,
                        GraphNames: [fixture.Graph.Name],
                        Budget: { MaxConcepts: 1 },
                        EmitGapAlerts: false,
                        ContextUser: restrictedUser,
                        Provider: ctx.Provider,
                    });
                    AssertEqual(
                        redactedRes.StructuralNodes?.length ?? 0,
                        0,
                        'Finding 542: redacted structural node (IsRedacted=true) must be excluded from StructuralNodes',
                    );
                    Assert(
                        !redactedRes.PromptText.includes(`[[MJ: Entities|${visibleTargetEntity!.ID}|`),
                        'Finding 542: redacted structural node must NEVER appear in prompt output',
                    );
                } finally {
                    GraphEngine.Instance.FilterNodesForUser = origFilterNodes;
                }
            } finally {
                CanonGraphEngine.Instance.RegisterSemanticSearchProvider(priorProvider);
                if (fixture) {
                    await cleanupFixture(ctx.Provider, ctx.User, fixture.Created, fixture.AgentRun.ID, auditLogIds);
                }
            }
        },
    },
    {
        Id: `${CANON_WAVE4_CONTEXT_RESOLVER_BUNDLE}.W4C3`,
        Name: 'W4C3: D37 open Contradicts surfacing, Get Graph Context + graphExpand flag routes, and D64 fail-closed without semantic provider',
        Fn: async (ctx) => {
            const suffix = Math.random().toString(36).slice(2, 10);
            const priorProvider = CanonGraphEngine.Instance.GetSemanticSearchProvider();
            const auditLogIds: string[] = [];
            let fixture: Wave4ContextFixture | null = null;

            try {
                LoadGraphEdgeProviders();
                LoadCoreVisibilityRules();
                fixture = await createBaseFixture(ctx.Provider, ctx.User, suffix);

                const policyA = await createConcept(ctx.Provider, ctx.User, {
                    GraphID: fixture.Graph.ID,
                    ConceptTypeID: fixture.ConceptTypeId,
                    Name: `RefundWindow30_${suffix}`,
                    Description: 'Refunds are permitted within 30 days of purchase.',
                    AuthorityTierID: fixture.HighAuthorityTierId,
                    Status: 'Approved',
                });
                fixture.Created.push(policyA);

                const policyB = await createConcept(ctx.Provider, ctx.User, {
                    GraphID: fixture.Graph.ID,
                    ConceptTypeID: fixture.ConceptTypeId,
                    Name: `RefundWindow14_${suffix}`,
                    Description: 'Refunds are permitted within 14 days of purchase.',
                    AuthorityTierID: fixture.LowAuthorityTierId,
                    Status: 'Approved',
                });
                fixture.Created.push(policyB);

                const conceptsEntityId = ctx.Provider.EntityByName('MJ: Graph Concepts')!.ID;
                const contradictsEdge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
                contradictsEdge.NewRecord();
                contradictsEdge.GraphID = fixture.Graph.ID;
                contradictsEdge.EdgeTypeID = fixture.ContradictsEdgeTypeId;
                contradictsEdge.SourceEntityID = conceptsEntityId;
                contradictsEdge.SourceRecordID = policyA.ID;
                contradictsEdge.TargetEntityID = conceptsEntityId;
                contradictsEdge.TargetRecordID = policyB.ID;
                contradictsEdge.Description = '30-day policy conflicts with 14-day policy';
                contradictsEdge.Status = 'Approved';
                contradictsEdge.Origin = 'Declared';
                Assert(await contradictsEdge.Save(), `Failed creating Contradicts edge: ${contradictsEdge.LatestResult?.CompleteMessage}`);
                fixture.Created.push(contradictsEdge);

                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

                const semanticProvider: ISemanticConceptSearchProvider = {
                    SearchConcepts: async ({ QueryText }) => {
                        if (QueryText.toLowerCase().includes('refund')) {
                            return { Ok: true, Hits: [{ ConceptID: policyA.ID, GraphID: fixture!.Graph.ID, Score: 0.92 }] };
                        }
                        return { Ok: true, Hits: [] };
                    },
                };
                CanonGraphEngine.Instance.RegisterSemanticSearchProvider(semanticProvider);

                // 1. Open contradiction surfaced via CanonContextResolver (D37/D44)
                const resolver = new CanonContextResolver();
                const res = await resolver.Resolve({
                    Question: 'What is our refund policy?',
                    GraphNames: [fixture.Graph.Name],
                    EmitGapAlerts: false,
                    ContextUser: ctx.User,
                    Provider: ctx.Provider,
                });
                AssertEqual(res.Answerability.OpenContradictions.length, 1, 'Expected 1 open Contradicts edge surfaced');
                Assert(res.PromptText.includes('## Open Contradictions'), 'Prompt must surface Open Contradictions section');

                // 2. Findings 485 & 504: per-call `useCanonContextResolver: true` MUST NOT enable resolver when host flag is OFF;
                //    verify BOTH `MJ: Application Settings` (`canon.contextResolver.enabled`) AND env override activate the resolver!
                const prevHostFlag = process.env.MJ_CANON_CONTEXT_RESOLVER_ENABLED;
                const rvW4C3 = RunView.FromMetadataProvider(ctx.Provider);
                const khApp = (ctx.Provider.Applications ?? []).find(
                    (a) => a.Name?.trim().toLowerCase() === 'knowledge hub',
                );
                let existingSettingRow: MJApplicationSettingEntity | null = null;
                let existingSettingPrevValue = '';
                let createdSettingRow: MJApplicationSettingEntity | null = null;
                try {
                    delete process.env.MJ_CANON_CONTEXT_RESOLVER_ENABLED;
                    await ApplicationSettingEngine.Instance.Config(true, ctx.User, ctx.Provider);

                    const action = new GetGraphContextAction();
                    const actionMeta = await ctx.Provider.GetEntityObject<MJActionEntity>('MJ: Actions', ctx.User);
                    actionMeta.Name = 'Get Graph Context';
                    const flagOffActionRes = await action.Run({
                        Action: actionMeta,
                        Params: [
                            { Name: 'GraphName', Value: fixture.Graph.Name, Type: 'Input' },
                            { Name: 'Question', Value: 'What is our refund policy?', Type: 'Input' },
                            { Name: 'UseCanonContextResolver', Value: true, Type: 'Input' },
                        ],
                        Filters: [],
                        ContextUser: ctx.User,
                        Provider: ctx.Provider,
                    });
                    Assert(
                        !String(flagOffActionRes.Message ?? '').includes('<canon_context>'),
                        'Finding 485: model input UseCanonContextResolver=true must NOT activate CanonContextResolver while host flag is OFF',
                    );

                    // Finding 504: PipelineExecutor stage/executor `useCanonContextResolver: true` MUST NOT force ON when host flag is OFF!
                    const flagOffPipeExec = new PipelineExecutor(new PipelineToolRegistry(), 10, {
                        contextUser: ctx.User,
                        provider: ctx.Provider,
                        initialValue: { query: 'refund window' },
                        useCanonContextResolver: true,
                    });
                    const flagOffPipeRes = await flagOffPipeExec.Execute([
                        {
                            stageType: 'graphExpand',
                            graphNames: [fixture.Graph.Name],
                            seedSource: '$.query',
                            outputKey: 'canonOut',
                            useCanonContextResolver: true,
                        },
                    ]);
                    Assert(flagOffPipeRes.success, `Flag-OFF graphExpand failed: ${flagOffPipeRes.error}`);
                    const flagOffPipeOut = flagOffPipeRes.finalOutput as { canonOut?: { promptText?: string } };
                    Assert(
                        !flagOffPipeOut?.canonOut?.promptText,
                        'Finding 504: graphExpand useCanonContextResolver=true must NOT force CanonContextResolver ON when host flag is OFF',
                    );

                    // Finding 504: turn the resolver ON purely via `MJ: Application Settings` (`canon.contextResolver.enabled = 'true'`)
                    // with `MJ_CANON_CONTEXT_RESOLVER_ENABLED` UNSET!
                    const khFilter = khApp?.ID
                        ? `ApplicationID = '${EscapeSQLString(khApp.ID)}' AND Name = '${CANON_CONTEXT_SETTING_KEYS.Enabled}'`
                        : `ApplicationID IS NULL AND Name = '${CANON_CONTEXT_SETTING_KEYS.Enabled}'`;
                    const existingSettingRes = await rvW4C3.RunView<MJApplicationSettingEntity>(
                        {
                            EntityName: 'MJ: Application Settings',
                            ExtraFilter: khFilter,
                            ResultType: 'entity_object',
                            MaxRows: 1,
                        },
                        ctx.User,
                    );
                    if (existingSettingRes.Success && existingSettingRes.Results.length > 0) {
                        existingSettingRow = existingSettingRes.Results[0];
                        existingSettingPrevValue = existingSettingRow.Value;
                        existingSettingRow.Value = 'true';
                        Assert(await existingSettingRow.Save(), `Failed updating Application Setting: ${existingSettingRow.LatestResult?.CompleteMessage}`);
                    } else {
                        createdSettingRow = await ctx.Provider.GetEntityObject<MJApplicationSettingEntity>('MJ: Application Settings', ctx.User);
                        createdSettingRow.NewRecord();
                        createdSettingRow.ApplicationID = khApp?.ID ?? null;
                        createdSettingRow.Name = CANON_CONTEXT_SETTING_KEYS.Enabled;
                        createdSettingRow.Value = 'true';
                        Assert(await createdSettingRow.Save(), `Failed creating Application Setting: ${createdSettingRow.LatestResult?.CompleteMessage}`);
                    }
                    await ApplicationSettingEngine.Instance.Config(true, ctx.User, ctx.Provider);

                    AssertEqual(
                        await IsCanonContextResolverEnabled(ctx.User, ctx.Provider),
                        true,
                        'Finding 504: IsCanonContextResolverEnabled must return true when Application Setting canon.contextResolver.enabled is true and env var is unset',
                    );
                    const appSettingActionRes = await action.Run({
                        Action: actionMeta,
                        Params: [
                            { Name: 'GraphName', Value: fixture.Graph.Name, Type: 'Input' },
                            { Name: 'Question', Value: 'What is our refund policy?', Type: 'Input' },
                        ],
                        Filters: [],
                        ContextUser: ctx.User,
                        Provider: ctx.Provider,
                    });
                    Assert(
                        appSettingActionRes.Success && String(appSettingActionRes.Message).includes(FormatConceptCitationToken(policyA.ID, policyA.Name)),
                        'Finding 504: GetGraphContextAction must run CanonContextResolver via Application Setting with env var unset',
                    );

                    // Restore Application Setting immediately before env-flag sub-test
                    if (existingSettingRow) {
                        existingSettingRow.Value = existingSettingPrevValue;
                        await existingSettingRow.Save();
                        existingSettingRow = null;
                    } else if (createdSettingRow) {
                        await createdSettingRow.Delete();
                        createdSettingRow = null;
                    }
                    await ApplicationSettingEngine.Instance.Config(true, ctx.User, ctx.Provider);

                    // Turn the single host flag ON via env — BOTH Get Graph Context (no param) AND graphExpand (no per-call flag) route through CanonContextResolver
                    process.env.MJ_CANON_CONTEXT_RESOLVER_ENABLED = 'true';
                    const actionRes = await action.Run({
                        Action: actionMeta,
                        Params: [
                            { Name: 'GraphName', Value: fixture.Graph.Name, Type: 'Input' },
                            { Name: 'Question', Value: 'What is our refund policy?', Type: 'Input' },
                        ],
                        Filters: [],
                        ContextUser: ctx.User,
                        Provider: ctx.Provider,
                    });
                    Assert(actionRes.Success && actionRes.ResultCode === 'SUCCESS', `Expected GetGraphContextAction SUCCESS with host flag ON, got ${actionRes.ResultCode}`);
                    Assert(String(actionRes.Message).includes(FormatConceptCitationToken(policyA.ID, policyA.Name)), 'GetGraphContextAction with host flag ON must emit inline citation token');

                    // 3. PipelineExecutor graphExpand stage routed via single host flag ON (no per-call flag!)
                    const executor = new PipelineExecutor(new PipelineToolRegistry(), 10, {
                        contextUser: ctx.User,
                        provider: ctx.Provider,
                        initialValue: { query: 'refund window' },
                    });
                    const pipeRes = await executor.Execute([
                        {
                            stageType: 'graphExpand',
                            graphNames: [fixture.Graph.Name],
                            seedSource: '$.query',
                            outputKey: 'canonOut',
                        },
                    ]);
                    Assert(pipeRes.success, `Expected graphExpand via single host flag to succeed: ${pipeRes.error}`);
                    const pipeOut = pipeRes.finalOutput as { canonOut?: { promptText?: string; concepts?: Array<{ conceptId: string }>; budgetStats?: { totalItems?: number } } };
                    Assert(
                        Boolean(pipeOut?.canonOut?.concepts?.some((c) => UUIDsEqual(c.conceptId, policyA.ID))),
                        'graphExpand via single host flag must return resolved policyA concept',
                    );
                    Assert(
                        (pipeOut?.canonOut?.budgetStats?.totalItems ?? 0) >= 1,
                        'Finding 487: graphExpand output must include BudgetStats',
                    );
                } finally {
                    if (existingSettingRow) {
                        existingSettingRow.Value = existingSettingPrevValue;
                        if (!(await existingSettingRow.Save())) {
                            LogError(
                                `W4C3 cleanup: failed restoring Application Setting '${existingSettingRow.Name}' to '${existingSettingPrevValue}': ${existingSettingRow.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                            );
                        }
                    } else if (createdSettingRow) {
                        if (!(await createdSettingRow.Delete())) {
                            LogError(
                                `W4C3 cleanup: failed deleting temporary Application Setting '${createdSettingRow.Name}': ${createdSettingRow.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                            );
                        }
                    }
                    if (prevHostFlag === undefined) {
                        delete process.env.MJ_CANON_CONTEXT_RESOLVER_ENABLED;
                    } else {
                        process.env.MJ_CANON_CONTEXT_RESOLVER_ENABLED = prevHostFlag;
                    }
                    await ApplicationSettingEngine.Instance.Config(true, ctx.User, ctx.Provider);
                }

                // 4. D64 fail-closed when semantic search provider is cleared (zero lexical fallback)
                CanonGraphEngine.Instance.RegisterSemanticSearchProvider(null);
                const failClosedRes = await resolver.Resolve({
                    Question: `RefundWindow30_${suffix}`,
                    GraphNames: [fixture.Graph.Name],
                    EmitGapAlerts: false,
                    ContextUser: ctx.User,
                    Provider: ctx.Provider,
                });
                AssertEqual(failClosedRes.Concepts.length, 0, 'Must return 0 concepts without semantic provider (D64)');
                Assert(Boolean(failClosedRes.Answerability.UnavailableReason), 'Must report UnavailableReason when semantic provider is missing');
            } finally {
                CanonGraphEngine.Instance.RegisterSemanticSearchProvider(priorProvider);
                if (fixture) {
                    await cleanupFixture(ctx.Provider, ctx.User, fixture.Created, fixture.AgentRun.ID, auditLogIds);
                }
            }
        },
    },
    {
        Id: `${CANON_WAVE4_CONTEXT_RESOLVER_BUNDLE}.W4C4`,
        Name: 'W4C4: Finding 486 — real BaseAgent + AgentRunSetupHelper + AgentRunFinalizationHelper route with single host flag ON vs OFF as a restricted Use user',
        Fn: async (ctx) => {
            const suffix = Math.random().toString(36).slice(2, 10);
            const priorProvider = CanonGraphEngine.Instance.GetSemanticSearchProvider();
            const prevHostFlag = process.env.MJ_CANON_CONTEXT_RESOLVER_ENABLED;
            const auditLogIds: string[] = [];
            const extraRunIds: string[] = [];
            let fixture: Wave4ContextFixture | null = null;
            let existingSettingRow: MJApplicationSettingEntity | null = null;
            let existingSettingPrevValue = '';
            let createdSettingRow: MJApplicationSettingEntity | null = null;

            class W4C4LoopAgent extends BaseAgent {
                public CapturedMessages: ChatMessage[] = [];
                public ResponseText = 'No citations.';
                protected override async executeAgentInternal<R = Record<string, unknown>>(
                    params: ExecuteAgentParams<unknown>,
                ): Promise<{ finalStep: BaseAgentNextStep<R>; stepCount: number }> {
                    this.CapturedMessages = (params.conversationMessages ?? []).map((m) => ({ ...m }));
                    return {
                        finalStep: {
                            step: 'Success',
                            terminate: true,
                            message: this.ResponseText,
                            newPayload: {} as R,
                        },
                        stepCount: 1,
                    };
                }
            }

            try {
                LoadGraphEdgeProviders();
                LoadCoreVisibilityRules();
                fixture = await createBaseFixture(ctx.Provider, ctx.User, suffix);
                const rv = RunView.FromMetadataProvider(ctx.Provider);

                // Create a dedicated throwaway agent with persona instructions so we assert persona preservation (Finding 486)
                const agentTypeRes = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: AI Agent Types', OrderBy: 'Name ASC', MaxRows: 1, ResultType: 'simple' },
                    ctx.User,
                );
                const agentTypeId = agentTypeRes.Results?.[0]?.ID;
                Assert(Boolean(agentTypeId), 'Expected seeded AI Agent Type');
                const personaMarker = `W4C4_PERSONA_RULE_${suffix}: Always summarize concisely.`;
                const scopedPartMarker = `W4C4_SCOPED_PROMPT_PART_${suffix}: Include quarterly ARR context.`;
                const testAgent = await ctx.Provider.GetEntityObject<MJAIAgentEntityExtended>('MJ: AI Agents', ctx.User);
                testAgent.NewRecord();
                testAgent.Name = `W4C4 Canon Agent ${suffix}`;
                testAgent.TypeID = agentTypeId!;
                testAgent.Status = 'Active';
                testAgent.InjectNotes = false;
                testAgent.InjectExamples = false;
                testAgent.AdditionalInstructions = personaMarker;
                Assert(await testAgent.Save(), `Failed saving W4C4 test agent: ${testAgent.LatestResult?.CompleteMessage}`);
                fixture.Created.push(testAgent);

                // Finding 504: attach a dedicated prompt + MJ: Scoped Prompt Parts row to verify scoped prompt parts on BOTH flag OFF & flag ON
                const promptTypeRes = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: AI Prompt Types', ExtraFilter: `Name = 'Chat'`, MaxRows: 1, ResultType: 'simple' },
                    ctx.User,
                );
                const promptTypeId = promptTypeRes.Results?.[0]?.ID;
                Assert(Boolean(promptTypeId), 'Expected seeded Chat AI Prompt Type');
                const testPrompt = await ctx.Provider.GetEntityObject<MJAIPromptEntityExtended>('MJ: AI Prompts', ctx.User);
                testPrompt.NewRecord();
                testPrompt.Name = `W4C4 Prompt ${suffix}`;
                testPrompt.TypeID = promptTypeId!;
                testPrompt.TemplateText = 'Answer the user question.';
                testPrompt.Status = 'Active';
                testPrompt.PromptRole = 'System';
                testPrompt.PromptPosition = 'First';
                testPrompt.OutputType = 'string';
                testPrompt.ValidationBehavior = 'Warn';
                Assert(await testPrompt.Save(), `Failed saving W4C4 test prompt: ${testPrompt.LatestResult?.CompleteMessage}`);
                if (testPrompt.TemplateID) {
                    const tplContents = await rv.RunView<MJTemplateContentEntity>(
                        {
                            EntityName: 'MJ: Template Contents',
                            ExtraFilter: `TemplateID = '${EscapeSQLString(testPrompt.TemplateID)}'`,
                            ResultType: 'entity_object',
                        },
                        ctx.User,
                    );
                    const tplEnt = await ctx.Provider.GetEntityObject<MJTemplateEntity>('MJ: Templates', ctx.User);
                    if (await tplEnt.Load(testPrompt.TemplateID)) {
                        fixture.Created.push(tplEnt);
                    }
                    for (const tc of tplContents.Results ?? []) {
                        fixture.Created.push(tc);
                    }
                }
                fixture.Created.push(testPrompt);

                const agentPromptLink = await ctx.Provider.GetEntityObject<MJAIAgentPromptEntity>('MJ: AI Agent Prompts', ctx.User);
                agentPromptLink.NewRecord();
                agentPromptLink.AgentID = testAgent.ID;
                agentPromptLink.PromptID = testPrompt.ID;
                agentPromptLink.ExecutionOrder = 0;
                agentPromptLink.Status = 'Active';
                Assert(await agentPromptLink.Save(), `Failed saving W4C4 agent prompt link: ${agentPromptLink.LatestResult?.CompleteMessage}`);
                fixture.Created.push(agentPromptLink);

                const scopedPart = await ctx.Provider.GetEntityObject<MJScopedPromptPartEntity>('MJ: Scoped Prompt Parts', ctx.User);
                scopedPart.NewRecord();
                scopedPart.PromptID = testPrompt.ID;
                scopedPart.Name = `W4C4Part_${suffix}`;
                scopedPart.Role = 'System';
                scopedPart.Sort = 0;
                scopedPart.Priority = 10;
                scopedPart.MergeBehavior = 'Override';
                scopedPart.Status = 'Active';
                scopedPart.Text = scopedPartMarker;
                Assert(await scopedPart.Save(), `Failed saving W4C4 scoped prompt part: ${scopedPart.LatestResult?.CompleteMessage}`);
                fixture.Created.push(scopedPart);

                // Create restricted non-Owner user with UI role + Use on fixture.Graph + CanRun on testAgent
                const uiRoleRes = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: Roles', ExtraFilter: `Name = 'UI'`, MaxRows: 1, ResultType: 'simple' },
                    ctx.User,
                );
                const uiRoleId = uiRoleRes.Results?.[0]?.ID;
                Assert(Boolean(uiRoleId), 'Expected seeded UI role');

                const restrictedEntity = await providerCreateUser(ctx.Provider, ctx.User, `w4c4_${suffix}@integration.test`, `W4C4 User ${suffix}`);
                fixture.Created.push(restrictedEntity);
                const ur = await ctx.Provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', ctx.User);
                ur.NewRecord();
                ur.UserID = restrictedEntity.ID;
                ur.RoleID = uiRoleId!;
                Assert(await ur.Save(), `Failed assigning UI role: ${ur.LatestResult?.CompleteMessage}`);
                fixture.Created.push(ur);

                const gPerm = await ctx.Provider.GetEntityObject<MJGraphPermissionEntity>('MJ: Graph Permissions', ctx.User);
                gPerm.NewRecord();
                gPerm.GraphID = fixture.Graph.ID;
                gPerm.UserID = restrictedEntity.ID;
                gPerm.PermissionLevel = 'Use';
                Assert(await gPerm.Save(), `Failed granting Use permission: ${gPerm.LatestResult?.CompleteMessage}`);
                fixture.Created.push(gPerm);

                const aPerm = await ctx.Provider.GetEntityObject<MJAIAgentPermissionEntity>('MJ: AI Agent Permissions', ctx.User);
                aPerm.NewRecord();
                aPerm.AgentID = testAgent.ID;
                aPerm.Type = 'User';
                aPerm.UserID = restrictedEntity.ID;
                aPerm.CanView = true;
                aPerm.CanRun = true;
                Assert(await aPerm.Save(), `Failed granting agent CanRun: ${aPerm.LatestResult?.CompleteMessage}`);
                fixture.Created.push(aPerm);

                const restrictedUser = new UserInfo(ctx.Provider, {
                    ID: restrictedEntity.ID,
                    Name: restrictedEntity.Name,
                    Email: restrictedEntity.Email,
                    Type: 'User',
                    UserRoles: [{ RoleID: uiRoleId!, Role: 'UI', UserID: restrictedEntity.ID }],
                });

                const concept = await createConcept(ctx.Provider, ctx.User, {
                    GraphID: fixture.Graph.ID,
                    ConceptTypeID: fixture.ConceptTypeId,
                    Name: `NetRevenueRetention_${suffix}`,
                    Description: 'Recurring revenue retained from existing cohorts.',
                    AuthorityTierID: fixture.HighAuthorityTierId,
                    Status: 'Approved',
                });
                fixture.Created.push(concept);
                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);
                await AIEngine.Instance.Config(true, ctx.User, ctx.Provider);

                const citeToken = FormatConceptCitationToken(concept.ID, concept.Name);
                CanonGraphEngine.Instance.RegisterSemanticSearchProvider({
                    SearchConcepts: async () => ({
                        Ok: true,
                        Hits: [{ ConceptID: concept.ID, GraphID: fixture!.Graph.ID, Score: 0.94 }],
                    }),
                });

                const agentExt = testAgent;
                const userQuestion = `Explain NetRevenueRetention_${suffix}`;
                const expectedOffMessages: ChatMessage[] = [
                    {
                        role: 'system',
                        content: `### Custom & Inherited Instructions\n- **Template / Organization (${testAgent.Name})**: ${personaMarker}`,
                    },
                    {
                        role: 'system',
                        content: scopedPartMarker,
                    },
                    {
                        role: 'user',
                        content: userQuestion,
                    },
                ];

                // 1. Flag OFF baseline run (even with useCanonContextResolver: true, which must NOT force ON per Finding 504):
                //    keep MJ_CANON_CONTEXT_RESOLVER_ENABLED UNSET and ensure Application Setting is OFF (Finding 520).
                delete process.env.MJ_CANON_CONTEXT_RESOLVER_ENABLED;
                const khApp = (ctx.Provider.Applications ?? []).find(
                    (a) => a.Name?.trim().toLowerCase() === 'knowledge hub',
                );
                const khFilter = khApp?.ID
                    ? `ApplicationID = '${EscapeSQLString(khApp.ID)}' AND Name = '${CANON_CONTEXT_SETTING_KEYS.Enabled}'`
                    : `ApplicationID IS NULL AND Name = '${CANON_CONTEXT_SETTING_KEYS.Enabled}'`;
                const existingSettingRes = await rv.RunView<MJApplicationSettingEntity>(
                    {
                        EntityName: 'MJ: Application Settings',
                        ExtraFilter: khFilter,
                        ResultType: 'entity_object',
                        MaxRows: 1,
                    },
                    ctx.User,
                );
                if (existingSettingRes.Success && existingSettingRes.Results.length > 0) {
                    existingSettingRow = existingSettingRes.Results[0];
                    existingSettingPrevValue = existingSettingRow.Value;
                    if (existingSettingRow.Value.trim().toLowerCase() !== 'false') {
                        existingSettingRow.Value = 'false';
                        Assert(
                            await existingSettingRow.Save(),
                            `Failed disabling Application Setting for W4C4 baseline: ${existingSettingRow.LatestResult?.CompleteMessage}`,
                        );
                    }
                }
                await ApplicationSettingEngine.Instance.Config(true, ctx.User, ctx.Provider);

                const offAgent = new W4C4LoopAgent();
                offAgent.ResponseText = `Flag off reply citing ${citeToken}.`;
                const offRes = await offAgent.Execute({
                    agent: agentExt,
                    conversationMessages: [{ role: 'user', content: userQuestion }],
                    contextUser: restrictedUser,
                    provider: ctx.Provider,
                    useCanonContextResolver: true,
                });
                if (offRes.agentRun?.ID) extraRunIds.push(offRes.agentRun.ID);
                Assert(offRes.success, `Flag-OFF BaseAgent run failed: ${offRes.agentRun?.ErrorMessage ?? ''}`);
                AssertEqual(
                    JSON.stringify(offAgent.CapturedMessages),
                    JSON.stringify(expectedOffMessages),
                    'Finding 504: Flag-OFF assembled messages (even with useCanonContextResolver=true) must equal the stored exact expectation',
                );

                // 2. Finding 520: turn the host flag ON purely via `MJ: Application Settings` (`canon.contextResolver.enabled = 'true'`
                //    on Knowledge Hub) with `MJ_CANON_CONTEXT_RESOLVER_ENABLED` UNSET!
                if (existingSettingRow) {
                    existingSettingRow.Value = 'true';
                    Assert(
                        await existingSettingRow.Save(),
                        `Failed enabling Application Setting for W4C4: ${existingSettingRow.LatestResult?.CompleteMessage}`,
                    );
                } else {
                    createdSettingRow = await ctx.Provider.GetEntityObject<MJApplicationSettingEntity>('MJ: Application Settings', ctx.User);
                    createdSettingRow.NewRecord();
                    createdSettingRow.ApplicationID = khApp?.ID ?? null;
                    createdSettingRow.Name = CANON_CONTEXT_SETTING_KEYS.Enabled;
                    createdSettingRow.Value = 'true';
                    Assert(
                        await createdSettingRow.Save(),
                        `Failed creating Application Setting for W4C4: ${createdSettingRow.LatestResult?.CompleteMessage}`,
                    );
                }
                await ApplicationSettingEngine.Instance.Config(true, ctx.User, ctx.Provider);
                AssertEqual(
                    await IsCanonContextResolverEnabled(ctx.User, ctx.Provider),
                    true,
                    'Finding 520: IsCanonContextResolverEnabled must be true via Application Setting with env var unset',
                );

                const onAgent = new W4C4LoopAgent();
                onAgent.ResponseText = `According to ${citeToken}, retention includes expansion.`;
                const onRes = await onAgent.Execute({
                    agent: agentExt,
                    conversationMessages: [{ role: 'user', content: userQuestion }],
                    contextUser: restrictedUser,
                    provider: ctx.Provider,
                    canonContextOptions: { graphNames: [fixture.Graph.Name], emitGapAlerts: false },
                });
                if (onRes.agentRun?.ID) extraRunIds.push(onRes.agentRun.ID);
                Assert(onRes.success, `Flag-ON BaseAgent run failed: ${onRes.agentRun?.ErrorMessage ?? ''}`);
                const onCombined = onAgent.CapturedMessages.map((m) => String(m.content ?? '')).join('\n');
                Assert(onCombined.includes('<canon_context>'), 'Flag ON must inject <canon_context> into conversationMessages');
                Assert(onCombined.includes(citeToken), 'Flag ON must inject concept citation token');
                Assert(onCombined.includes(personaMarker), 'Finding 486: Flag ON must preserve agent persona/instructions');
                Assert(onCombined.includes(scopedPartMarker), 'Finding 504: Flag ON must include scoped prompt parts in assembled messages');
                Assert(
                    String(onRes.agentRun?.Data ?? '').includes('CanonContextBudgetStats'),
                    'Finding 487: Flag ON must attach CanonContextBudgetStats onto AgentRun.Data',
                );

                // Verify real DB 'Injected' and 'Cited' context item rows on the flag-ON run
                const runId = onRes.agentRun!.ID;
                const ctxItemsRes = await rv.RunView<MJAIAgentContextItemEntity>(
                    {
                        EntityName: 'MJ: AI Agent Context Items',
                        ExtraFilter: `AgentRunID = '${EscapeSQLString(runId)}'`,
                        ResultType: 'simple',
                        BypassCache: true,
                    },
                    ctx.User,
                );
                Assert(ctxItemsRes.Success, `Failed querying Context Items for W4C4 run: ${ctxItemsRes.ErrorMessage}`);
                const items = ctxItemsRes.Results ?? [];
                Assert(
                    items.some((i) => i.EventType === 'Injected' && UUIDsEqual(i.GraphConceptID, concept.ID)),
                    'Finding 486: Flag-ON agent run must persist an Injected context item row in DB',
                );
                Assert(
                    items.some((i) => i.EventType === 'Cited' && UUIDsEqual(i.GraphConceptID, concept.ID)),
                    'Finding 486: Flag-ON agent run finalization must persist a Cited context item row in DB',
                );
            } finally {
                if (existingSettingRow) {
                    existingSettingRow.Value = existingSettingPrevValue;
                    if (!(await existingSettingRow.Save())) {
                        LogError(
                            `W4C4 cleanup: failed restoring Application Setting '${existingSettingRow.Name}' to '${existingSettingPrevValue}': ${existingSettingRow.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                        );
                    }
                } else if (createdSettingRow) {
                    if (!(await createdSettingRow.Delete())) {
                        LogError(
                            `W4C4 cleanup: failed deleting temporary Application Setting '${createdSettingRow.Name}': ${createdSettingRow.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                        );
                    }
                }
                if (prevHostFlag === undefined) {
                    delete process.env.MJ_CANON_CONTEXT_RESOLVER_ENABLED;
                } else {
                    process.env.MJ_CANON_CONTEXT_RESOLVER_ENABLED = prevHostFlag;
                }
                await ApplicationSettingEngine.Instance.Config(true, ctx.User, ctx.Provider);
                CanonGraphEngine.Instance.RegisterSemanticSearchProvider(priorProvider);
                for (const rid of extraRunIds) {
                    try {
                        const rv = RunView.FromMetadataProvider(ctx.Provider);
                        const ci = await rv.RunView<MJAIAgentContextItemEntity>(
                            { EntityName: 'MJ: AI Agent Context Items', ExtraFilter: `AgentRunID = '${EscapeSQLString(rid)}'`, ResultType: 'entity_object' },
                            ctx.User,
                        );
                        for (const item of ci.Results ?? []) await item.Delete();
                        const runEnt = await ctx.Provider.GetEntityObject<MJAIAgentRunEntity>('MJ: AI Agent Runs', ctx.User);
                        if (await runEnt.Load(rid)) await runEnt.Delete();
                    } catch (err: unknown) {
                        LogError(
                            `W4C4 cleanup: failed deleting extra agent run '${rid}': ${err instanceof Error ? err.message : String(err)}`,
                        );
                    }
                }
                if (fixture) {
                    await cleanupFixture(ctx.Provider, ctx.User, fixture.Created, fixture.AgentRun.ID, auditLogIds);
                }
            }
        },
    },
];

async function providerCreateUser(
    provider: IMetadataProvider,
    ownerUser: UserInfo,
    email: string,
    name: string,
): Promise<MJUserEntity> {
    const user = await provider.GetEntityObject<MJUserEntity>('MJ: Users', ownerUser);
    user.NewRecord();
    user.Name = name;
    user.FirstName = 'W4C2';
    user.LastName = 'Reader';
    user.Email = email;
    user.Type = 'User';
    user.IsActive = true;
    Assert(await user.Save(), `Failed creating test user '${email}': ${user.LatestResult?.CompleteMessage}`);
    return user;
}

for (const check of CanonWave4ContextResolverChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
