import 'reflect-metadata';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildSchema } from 'type-graphql';
import type * as GraphQLModule from 'graphql';
const { graphql, parse, validate } = createRequire(import.meta.url)('graphql') as typeof GraphQLModule;
import { UserInfo, type IMetadataProvider, type IRunViewProvider, type RunViewParams } from '@memberjunction/core';
import { ArtifactMetadataEngine, ArtifactPermissionEngine } from '@memberjunction/core-entities';
import { AgentRunner } from '@memberjunction/ai-agents';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { ExportDiagramToJson, ImportDiagramFromJson, type DiagramDocument } from '@memberjunction/diagram-core';
import { ArtifactCollaborationServer } from '../collaboration/ArtifactCollaborationServer.js';
import { ComputeSuggestionTargetHash } from '../collaboration/diagram-room-compaction.js';
import { DocumentCollaborationResolver } from '../resolvers/DocumentCollaborationResolver.js';
import type { AppContext } from '../types.js';

vi.mock('../config.js', () => ({ configInfo: { apiBasePath: '/', cors: { allowedOrigins: ['*'] } } }));
vi.mock('../context.js', () => ({ getUserPayload: vi.fn(async () => null) }));

const DIAGRAM_ID = 'dd110000-1111-4111-8111-111111111111';
const WORKFLOW_VISUAL_ID = 'dd220000-2222-4222-8222-222222222222';
const WORKFLOW_LEGACY_ID = 'dd330000-3333-4333-8333-333333333333';
const SQL_ARTIFACT_ID = 'dd440000-4444-4444-8444-444444444444';
const PYTHON_ARTIFACT_ID = 'dd550000-5555-4555-8555-555555555555';

const claireOwner = Object.assign(new UserInfo(), { ID: '41000000-0000-4000-8000-000000000001', Name: 'Claire Dubois', Email: 'claire@icf.example', IsActive: true });
const icfCommenter = Object.assign(new UserInfo(), { ID: '41000000-0000-4000-8000-000000000002', Name: 'ICF Commenter', Email: 'commenter@icf.example', IsActive: true });
const revokedUser = Object.assign(new UserInfo(), { ID: '41000000-0000-4000-8000-000000000003', Name: 'Revoked Member', Email: 'revoked@icf.example', IsActive: true });
const guestUser = Object.assign(new UserInfo(), { ID: '41000000-0000-4000-8000-000000000004', Name: 'Guest Viewer', Email: 'guest@icf.example', IsActive: true, IsMagicLinkAnonymous: true });

function makeDiagram(): DiagramDocument {
    return {
        SchemaVersion: 2,
        ID: 'icf-schema-diagram',
        Title: 'ICF Certification Review',
        Direction: 'vertical',
        Pages: [{ ID: 'page-1', Name: 'Certification', Order: 0 }],
        Layers: [{ ID: 'layer-1', PageID: 'page-1', Name: 'Main', Order: 0, Visible: true, Locked: false }],
        Nodes: [
            { ID: 'n-intake', Kind: 'start-end', Label: 'Application Intake', Position: { X: 80, Y: 40 }, Size: { Width: 200, Height: 60 }, Ports: [], PageID: 'page-1', LayerID: 'layer-1' },
            { ID: 'n-panel', Kind: 'process', Label: 'Panel Review', Position: { X: 80, Y: 180 }, Size: { Width: 200, Height: 60 }, Ports: [], PageID: 'page-1', LayerID: 'layer-1' },
        ],
        Edges: [{ ID: 'e-1', SourceNodeID: 'n-intake', TargetNodeID: 'n-panel', Label: 'Forward', PageID: 'page-1', LayerID: 'layer-1' }],
        Groups: [],
    };
}

function makeWorkflowDraft(withVisuals: boolean): string {
    return JSON.stringify({
        SchemaVersion: 1,
        Kind: 'Flow',
        Revision: 2,
        Agent: { Name: 'ICF Renewal Flow', TypeConfiguration: null },
        Base: {},
        StepsByID: { 'step-1': { Name: 'Renewal Check', StepType: 'Human', StartingStep: true } },
        PathsByID: {},
        TriggersByID: {},
        ActionsByID: {},
        PromptsByID: {},
        SubAgentsByID: {},
        Notifications: null,
        FixtureRefsByStepID: {},
        ...(withVisuals
            ? {
                  VisualNodesByID: { 'step-1': { Position: { X: 140, Y: 90 }, Size: { Width: 220, Height: 72 } } },
                  VisualSettings: { Direction: 'TB' },
              }
            : {}),
    });
}

function buildInMemoryProvider(options: {
    artifacts: Record<string, { Type: string; Content: string; Configuration?: string | null }>;
    conversations?: Record<string, { ID: string; LinkedRecordID: string; AnchorMetadata?: string | null; AnchorKey?: string | null }>;
    failVersionSave?: boolean;
}) {
    const workingStates = new Map<string, string>();
    const savedConversationDetails: Array<{ ConversationID: string; Role: string; Message: string }> = [];
    const versionsByArtifact = new Map<
        string,
        Array<{ ID: string; ArtifactID: string; VersionNumber: number; Content: string; Configuration: string | null }>
    >();
    for (const [artId, entry] of Object.entries(options.artifacts)) {
        versionsByArtifact.set(artId, [
            { ID: `ver-${artId}-1`, ArtifactID: artId, VersionNumber: 1, Content: entry.Content, Configuration: entry.Configuration ?? null },
        ]);
    }
    const extractArtifactId = (filter: unknown): string | null => {
        const str = typeof filter === 'string' ? filter : '';
        for (const id of Object.keys(options.artifacts)) {
            if (str.toLowerCase().includes(id.toLowerCase())) return id;
        }
        return null;
    };

    const query = (req: RunViewParams) => {
        const artId = extractArtifactId(req.ExtraFilter);
        if (req.EntityName === 'MJ: Conversations') {
            const filterStr = typeof req.ExtraFilter === 'string' ? req.ExtraFilter.toLowerCase() : '';
            const matches = Object.values(options.conversations ?? {}).filter((c) =>
                filterStr.includes(c.ID.toLowerCase())
            );
            return { Success: true, Results: matches };
        }
        if (req.EntityName === 'MJ: Artifacts') {
            const art = artId ? options.artifacts[artId] : undefined;
            return { Success: true, Results: art ? [{ ID: artId, Type: art.Type, UserID: claireOwner.ID }] : [] };
        }
        if (req.EntityName === 'MJ: Artifact Versions') {
            const list = artId ? (versionsByArtifact.get(artId) ?? []) : [];
            const latest = list[list.length - 1];
            if (!latest) return { Success: true, Results: [] };
            if (req.ResultType === 'entity_object') {
                const entityObj = {
                    ...latest,
                    LatestResult: { CompleteMessage: options.failVersionSave ? 'Simulated version save failure' : '' },
                    async Save() {
                        if (options.failVersionSave) return false;
                        latest.Configuration = this.Configuration;
                        latest.Content = this.Content;
                        return true;
                    },
                };
                return { Success: true, Results: [entityObj] };
            }
            return { Success: true, Results: [latest] };
        }
        if (req.EntityName === 'MJ: Artifact Working States') {
            const ws = artId ? workingStates.get(artId) : undefined;
            return { Success: true, Results: ws ? [{ ID: `ws-${artId}`, ArtifactID: artId, YjsState: ws }] : [] };
        }
        return { Success: true, Results: [] };
    };

    const provider = {
        ProviderKey: 'icf-schema-provider',
        RunView: (async (req: RunViewParams) => query(req)) as IRunViewProvider['RunView'],
        RunViews: (async (reqs: RunViewParams[]) => reqs.map(query)) as IRunViewProvider['RunViews'],
        GetEntityObject: (async (entityName: string) => {
            if (entityName === 'MJ: Artifact Versions') {
                return {
                    ID: '',
                    ArtifactID: '',
                    VersionNumber: 0,
                    Content: '',
                    Configuration: null as string | null,
                    LatestResult: { CompleteMessage: options.failVersionSave ? 'Simulated version save failure' : '' },
                    NewRecord() {},
                    async LoadFromData() { return true; },
                    async Save() {
                        if (options.failVersionSave) return false;
                        const list = versionsByArtifact.get(this.ArtifactID) ?? [];
                        const nextNum = list.length + 1;
                        this.VersionNumber = this.VersionNumber || nextNum;
                        this.ID = this.ID || `ver-${this.ArtifactID}-${nextNum}`;
                        list.push({
                            ID: this.ID,
                            ArtifactID: this.ArtifactID,
                            VersionNumber: this.VersionNumber,
                            Content: this.Content,
                            Configuration: this.Configuration,
                        });
                        versionsByArtifact.set(this.ArtifactID, list);
                        return true;
                    },
                };
            }
            if (entityName === 'MJ: Artifact Working States') {
                return {
                    ID: '',
                    ArtifactID: '',
                    YjsState: '',
                    LastModifiedByUserID: '',
                    NewRecord() {},
                    async LoadFromData() { return true; },
                    async Save() {
                        workingStates.set(this.ArtifactID, this.YjsState);
                        return true;
                    },
                };
            }
            if (entityName === 'MJ: Conversation Details') {
                return {
                    ID: '',
                    ConversationID: '',
                    UserID: '',
                    AgentID: '',
                    Role: '',
                    Message: '',
                    Status: '',
                    NewRecord() {},
                    MarkServerAuthoredReply() {},
                    async Save() {
                        savedConversationDetails.push({
                            ConversationID: this.ConversationID,
                            Role: this.Role,
                            Message: this.Message,
                        });
                        return true;
                    },
                };
            }
            return {
                NewRecord() {},
                MarkServerAuthoredReply() {},
                async Save() { return true; },
            };
        }) as IMetadataProvider['GetEntityObject'],
    } as unknown as IMetadataProvider;

    return { provider, versionsByArtifact, workingStates, savedConversationDetails };
}

describe('GraphQL schema-level tests for ReviewArtifactSuggestion (F-3), Workflow capability negotiation (F-6), read-only proposals (F-5), and text-backed types (F-2)', () => {
    let schema: Awaited<ReturnType<typeof buildSchema>>;

    beforeEach(async () => {
        schema = await buildSchema({
            resolvers: [DocumentCollaborationResolver],
            validate: false,
        });
        ArtifactCollaborationServer.Instance.SetTicketHmacSecret('icf-schema-test-ticket-secret-at-least-32-bytes!!');
        vi.spyOn(ArtifactMetadataEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockImplementation(async (_p, artId, user) => {
            if (user.ID === claireOwner.ID) {
                return { ArtifactID: artId, CanRead: true, CanEdit: true, CanDelete: true, CanShare: true, Source: 'Owner', Reason: 'Owner' };
            }
            if (user.ID === icfCommenter.ID) {
                return { ArtifactID: artId, CanRead: true, CanEdit: false, CanDelete: false, CanShare: false, Source: 'DirectShare', Reason: 'Commenter' };
            }
            return { ArtifactID: artId, CanRead: false, CanEdit: false, CanDelete: false, CanShare: false, Source: 'Denied', Reason: 'Revoked' };
        });
    });

    afterEach(async () => {
        await ArtifactCollaborationServer.Instance.Shutdown();
        vi.restoreAllMocks();
    });

    function makeContext(user: UserInfo, provider: IMetadataProvider): AppContext {
        return {
            userPayload: { userRecord: user, email: user.Email, sessionId: 'schema-test-sess', isSystemUser: false },
            providers: [{ type: 'Read-Write', provider }],
        } as unknown as AppContext;
    }

    it('exposes ReviewArtifactSuggestion as a real GraphQL mutation and executes accept-by-ID, stale-reject, and auth denials through the schema (F-3, F-4)', async () => {
        const mutationFields = schema.getMutationType()?.getFields();
        expect(mutationFields?.['ReviewArtifactSuggestion']).toBeDefined();
        expect(mutationFields?.['MintArtifactCollaborationTicket']?.args.some((a) => a.name === 'clientProtocolVersion')).toBe(true);

        const baseJson = ExportDiagramToJson(makeDiagram(), false);
        const targetAnchor = { domain: 'diagram', pageId: 'page-1', kind: 'node', elementId: 'n-panel' };
        const targetHash = ComputeSuggestionTargetHash('diagram', baseJson, {
            Anchor: { Domain: 'diagram', PageID: 'page-1', Kind: 'node', ElementID: 'n-panel' },
            OriginalSlice: 'Panel Review',
            ProposedReplacement: 'ICF Certification Panel Sign-Off',
        });
        const pendingSuggestions = [
            {
                SuggestionID: 'sugg-schema-1',
                Domain: 'diagram',
                ArtifactID: DIAGRAM_ID,
                Anchor: targetAnchor,
                OriginalSlice: 'Panel Review',
                ProposedReplacement: 'ICF Certification Panel Sign-Off',
                ExpectedRevisionHash: targetHash,
                Status: 'Pending',
            },
            {
                SuggestionID: 'sugg-schema-2',
                Domain: 'diagram',
                ArtifactID: DIAGRAM_ID,
                Anchor: targetAnchor,
                OriginalSlice: 'Panel Review',
                ProposedReplacement: 'Outdated Proposal',
                ExpectedRevisionHash: 'stale-hash-from-older-revision',
                Status: 'Pending',
            },
        ];

        const db = buildInMemoryProvider({
            artifacts: {
                [DIAGRAM_ID]: { Type: 'Diagram', Content: baseJson, Configuration: JSON.stringify({ suggestions: pendingSuggestions }) },
            },
        });
        ArtifactCollaborationServer.Instance.SetMetadataProviderOverride(db.provider);

        const REVIEW_MUTATION = `
            mutation ReviewArtifactSuggestion(
                $artifactId: String!
                $suggestionId: String!
                $decision: String!
                $reviewComment: String
            ) {
                ReviewArtifactSuggestion(
                    artifactId: $artifactId
                    suggestionId: $suggestionId
                    decision: $decision
                    reviewComment: $reviewComment
                ) {
                    Success
                    Status
                    ErrorCode
                    ErrorMessage
                    VersionSaved
                    VersionSaveError
                    VersionID
                    VersionNumber
                    ReviewedAt
                }
            }
        `;

        // 1. Read-only commenter and revoked/guest users are denied through GraphQL schema
        for (const deniedActor of [icfCommenter, revokedUser, guestUser]) {
            const deniedRes = await graphql({
                schema,
                source: REVIEW_MUTATION,
                variableValues: { artifactId: DIAGRAM_ID, suggestionId: 'sugg-schema-1', decision: 'accept' },
                contextValue: makeContext(deniedActor, db.provider),
            });
            expect(deniedRes.errors).toBeUndefined();
            const payload = deniedRes.data?.['ReviewArtifactSuggestion'] as { Success: boolean };
            expect(payload.Success).toBe(false);
        }

        // 2. Owner accepts by SuggestionID alone (no ProposedContent supplied!) -> derives and applies stored replacement
        const acceptRes = await graphql({
            schema,
            source: REVIEW_MUTATION,
            variableValues: { artifactId: DIAGRAM_ID, suggestionId: 'sugg-schema-1', decision: 'accept' },
            contextValue: makeContext(claireOwner, db.provider),
        });
        expect(acceptRes.errors).toBeUndefined();
        const acceptPayload = acceptRes.data?.['ReviewArtifactSuggestion'] as {
            Success: boolean;
            Status?: string;
            VersionSaved?: boolean;
            VersionSaveError?: string | null;
            VersionNumber?: number;
            ReviewedAt?: string;
        };
        expect(acceptPayload.Success).toBe(true);
        expect(acceptPayload.Status).toBe('Accepted');
        expect(acceptPayload.VersionSaved).toBe(true);
        expect(acceptPayload.VersionSaveError).toBeNull();
        expect(acceptPayload.VersionNumber).toBe(2);
        expect(typeof acceptPayload.ReviewedAt).toBe('string');
        const latestContent = db.versionsByArtifact.get(DIAGRAM_ID)!.slice(-1)[0]!.Content;
        expect(ImportDiagramFromJson(latestContent).Nodes.find((n) => n.ID === 'n-panel')?.Label).toBe('ICF Certification Panel Sign-Off');

        // 3. Rejecting a stale suggestion (with stale stored hash and NO caller hash) succeeds and leaves content untouched
        const rejectStaleRes = await graphql({
            schema,
            source: REVIEW_MUTATION,
            variableValues: {
                artifactId: DIAGRAM_ID,
                suggestionId: 'sugg-schema-2',
                decision: 'reject',
                reviewComment: 'Superseded by sugg-schema-1',
            },
            contextValue: makeContext(claireOwner, db.provider),
        });
        expect(rejectStaleRes.errors).toBeUndefined();
        const rejectPayload = rejectStaleRes.data?.['ReviewArtifactSuggestion'] as { Success: boolean; Status?: string };
        expect(rejectPayload.Success).toBe(true);
        expect(rejectPayload.Status).toBe('Rejected');
        expect(
            ImportDiagramFromJson(db.versionsByArtifact.get(DIAGRAM_ID)!.slice(-1)[0]!.Content).Nodes.find((n) => n.ID === 'n-panel')?.Label
        ).toBe('ICF Certification Panel Sign-Off');

        // 4. Workflow visual-only suggestion acceptance & non-visual rejection through real GraphQL schema (F-3, F-4)
        const wfDraft = makeWorkflowDraft(true);
        const execMutatedWf = JSON.parse(wfDraft) as Record<string, unknown>;
        (execMutatedWf['StepsByID'] as Record<string, { Name: string }>)['step-1'].Name = 'Unauthorized Step Edit';
        const visualPatch = JSON.stringify({
            VisualNodesByID: { 'step-1': { Position: { X: 260, Y: 120 }, Size: { Width: 220, Height: 72 } } },
        });
        const wfTargetHash = ComputeSuggestionTargetHash('workflow', wfDraft, { ProposedReplacement: visualPatch });
        const wfExecTargetHash = ComputeSuggestionTargetHash('workflow', wfDraft, { ProposedReplacement: JSON.stringify(execMutatedWf) });
        const wfDb = buildInMemoryProvider({
            artifacts: {
                [WORKFLOW_VISUAL_ID]: {
                    Type: 'Workflow',
                    Content: wfDraft,
                    Configuration: JSON.stringify({
                        suggestions: [
                            { SuggestionID: 'wf-exec-sugg', Domain: 'workflow', ArtifactID: WORKFLOW_VISUAL_ID, Status: 'Pending', ExpectedRevisionHash: wfExecTargetHash, ProposedReplacement: JSON.stringify(execMutatedWf) },
                            { SuggestionID: 'wf-vis-sugg', Domain: 'workflow', ArtifactID: WORKFLOW_VISUAL_ID, Status: 'Pending', ExpectedRevisionHash: wfTargetHash, ProposedReplacement: visualPatch },
                        ],
                    }),
                },
            },
        });
        ArtifactCollaborationServer.Instance.SetMetadataProviderOverride(wfDb.provider);

        const wfBadRes = await graphql({
            schema,
            source: REVIEW_MUTATION,
            variableValues: { artifactId: WORKFLOW_VISUAL_ID, suggestionId: 'wf-exec-sugg', decision: 'accept' },
            contextValue: makeContext(claireOwner, wfDb.provider),
        });
        expect(wfBadRes.errors).toBeUndefined();
        expect((wfBadRes.data?.['ReviewArtifactSuggestion'] as { Success: boolean; ErrorCode?: string }).Success).toBe(false);
        expect((wfBadRes.data?.['ReviewArtifactSuggestion'] as { ErrorCode?: string }).ErrorCode).toBe('INVALID_CONTENT');

        const wfGoodRes = await graphql({
            schema,
            source: REVIEW_MUTATION,
            variableValues: { artifactId: WORKFLOW_VISUAL_ID, suggestionId: 'wf-vis-sugg', decision: 'accept' },
            contextValue: makeContext(claireOwner, wfDb.provider),
        });
        expect(wfGoodRes.errors).toBeUndefined();
        expect((wfGoodRes.data?.['ReviewArtifactSuggestion'] as { Success: boolean; Status?: string }).Success).toBe(true);
        expect((wfGoodRes.data?.['ReviewArtifactSuggestion'] as { Status?: string }).Status).toBe('Accepted');
        const savedWf = JSON.parse(wfDb.versionsByArtifact.get(WORKFLOW_VISUAL_ID)!.slice(-1)[0]!.Content) as {
            VisualNodesByID: Record<string, { Position: { X: number; Y: number } }>;
        };
        expect(savedWf.VisualNodesByID['step-1'].Position).toEqual({ X: 260, Y: 120 });
    });

    it('negotiates WorkflowVisualsWritable via clientProtocolVersion and opens SQL/Python rooms via GraphQL MintArtifactCollaborationTicket (F-2, F-6)', async () => {
        const db = buildInMemoryProvider({
            artifacts: {
                [WORKFLOW_VISUAL_ID]: { Type: 'Workflow', Content: makeWorkflowDraft(true) },
                [WORKFLOW_LEGACY_ID]: { Type: 'Workflow', Content: makeWorkflowDraft(false) },
                [SQL_ARTIFACT_ID]: { Type: 'SQL', Content: 'SELECT * FROM icf.CheeseJudges;' },
                [PYTHON_ARTIFACT_ID]: { Type: 'Python', Content: 'def score_flight(points):\n    return sum(points)\n' },
            },
        });
        ArtifactCollaborationServer.Instance.SetMetadataProviderOverride(db.provider);

        const MINT_OLD_CLIENT = `
            mutation MintOld($artifactId: String!) {
                MintArtifactCollaborationTicket(artifactId: $artifactId) {
                    Success
                    CanRead
                    CanEdit
                    RoomKind
                    CapabilitiesJson
                    ErrorMessage
                }
            }
        `;
        const MINT_NEW_CLIENT = `
            mutation MintNew($artifactId: String!, $clientProtocolVersion: Int) {
                MintArtifactCollaborationTicket(artifactId: $artifactId, clientProtocolVersion: $clientProtocolVersion) {
                    Success
                    CanRead
                    CanEdit
                    RoomKind
                    CapabilitiesJson
                    ErrorMessage
                }
            }
        `;

        // 1. Old client (omits clientProtocolVersion) on Workflow with visual roots -> WorkflowVisualsWritable=false, CanEdit=false
        const oldOnVisual = await graphql({
            schema,
            source: MINT_OLD_CLIENT,
            variableValues: { artifactId: WORKFLOW_VISUAL_ID },
            contextValue: makeContext(claireOwner, db.provider),
        });
        expect(oldOnVisual.errors).toBeUndefined();
        const oldVisualData = oldOnVisual.data?.['MintArtifactCollaborationTicket'] as {
            Success: boolean;
            CanEdit: boolean;
            RoomKind: string;
            CapabilitiesJson: string;
        };
        expect(oldVisualData.Success).toBe(true);
        expect(oldVisualData.RoomKind).toBe('workflow');
        expect(oldVisualData.CanEdit).toBe(false);
        expect(JSON.parse(oldVisualData.CapabilitiesJson).WorkflowVisualsWritable).toBe(false);

        // 2. Old client with explicit clientProtocolVersion=1 on Workflow with visual roots -> WorkflowVisualsWritable=false, CanEdit=false
        const v1OnVisual = await graphql({
            schema,
            source: MINT_NEW_CLIENT,
            variableValues: { artifactId: WORKFLOW_VISUAL_ID, clientProtocolVersion: 1 },
            contextValue: makeContext(claireOwner, db.provider),
        });
        const v1Data = v1OnVisual.data?.['MintArtifactCollaborationTicket'] as { CanEdit: boolean; CapabilitiesJson: string };
        expect(v1Data.CanEdit).toBe(false);
        expect(JSON.parse(v1Data.CapabilitiesJson).WorkflowVisualsWritable).toBe(false);

        // 3. New client (clientProtocolVersion=2) on Workflow with visual roots -> WorkflowVisualsWritable=true, CanEdit=true
        const newOnVisual = await graphql({
            schema,
            source: MINT_NEW_CLIENT,
            variableValues: { artifactId: WORKFLOW_VISUAL_ID, clientProtocolVersion: 2 },
            contextValue: makeContext(claireOwner, db.provider),
        });
        const newVisualData = newOnVisual.data?.['MintArtifactCollaborationTicket'] as { CanEdit: boolean; CapabilitiesJson: string };
        expect(newVisualData.CanEdit).toBe(true);
        expect(JSON.parse(newVisualData.CapabilitiesJson).WorkflowVisualsWritable).toBe(true);

        // 4. Old client on legacy Workflow WITHOUT visual roots -> WorkflowVisualsWritable=true, CanEdit=true
        const oldOnLegacy = await graphql({
            schema,
            source: MINT_OLD_CLIENT,
            variableValues: { artifactId: WORKFLOW_LEGACY_ID },
            contextValue: makeContext(claireOwner, db.provider),
        });
        const oldLegacyData = oldOnLegacy.data?.['MintArtifactCollaborationTicket'] as { CanEdit: boolean; CapabilitiesJson: string };
        expect(oldLegacyData.CanEdit).toBe(true);
        expect(JSON.parse(oldLegacyData.CapabilitiesJson).WorkflowVisualsWritable).toBe(true);

        // 5. Shipped SQL & Python text-backed artifacts mint valid 'text' tickets (F-2)
        for (const artId of [SQL_ARTIFACT_ID, PYTHON_ARTIFACT_ID]) {
            const res = await graphql({
                schema,
                source: MINT_NEW_CLIENT,
                variableValues: { artifactId: artId, clientProtocolVersion: 2 },
                contextValue: makeContext(claireOwner, db.provider),
            });
            expect(res.errors).toBeUndefined();
            const data = res.data?.['MintArtifactCollaborationTicket'] as { Success: boolean; RoomKind: string; CanEdit: boolean };
            expect(data.Success).toBe(true);
            expect(data.RoomKind).toBe('text');
            expect(data.CanEdit).toBe(true);
        }
    });

    it('persists suggestions proposed by a read-only user via ExecuteAnchoredCommentAgentMention and surfaces persistence failures to caller (F-5)', async () => {
        vi.spyOn(AIEngineBase, 'GetProviderInstance').mockReturnValue({
            Config: vi.fn().mockResolvedValue(undefined),
            Agents: [{ ID: 'agent-icf-1', Name: 'ICFReviewer', Status: 'Active' }],
            CanUserRunAgent: vi.fn().mockResolvedValue(true),
        } as unknown as AIEngineBase);
        vi.spyOn(AgentRunner.prototype, 'RunAgent').mockResolvedValue({
            success: true,
            payload: { reply: 'Clarify panel title.', replacement: 'ICF Grand Jury Panel' },
            agentRun: { ID: 'run-icf-1', Status: 'Completed' },
        } as never);

        const baseJson = ExportDiagramToJson(makeDiagram(), false);
        const MENTION_MUTATION = `
            mutation MentionSuggest(
                $artifactId: String!
                $agentHandle: String!
                $agentMode: String!
                $commentBody: String!
                $anchorQuote: String
            ) {
                ExecuteAnchoredCommentAgentMention(
                    artifactId: $artifactId
                    agentHandle: $agentHandle
                    agentMode: $agentMode
                    commentBody: $commentBody
                    anchorQuote: $anchorQuote
                ) {
                    Success
                    ReplyBody
                    UpdatedContent
                    ErrorMessage
                }
            }
        `;

        // 1. Read-only user (`icfCommenter`: CanRead=true, CanEdit=false) proposes a suggestion -> persisted in room + version config!
        const okDb = buildInMemoryProvider({ artifacts: { [DIAGRAM_ID]: { Type: 'Diagram', Content: baseJson } } });
        ArtifactCollaborationServer.Instance.SetMetadataProviderOverride(okDb.provider);
        const okRes = await graphql({
            schema,
            source: MENTION_MUTATION,
            variableValues: {
                artifactId: DIAGRAM_ID,
                agentHandle: 'ICFReviewer',
                agentMode: 'suggest',
                commentBody: '@ICFReviewer clarify panel label',
                anchorQuote: 'Panel Review',
            },
            contextValue: makeContext(icfCommenter, okDb.provider),
        });
        expect(okRes.errors).toBeUndefined();
        const okData = okRes.data?.['ExecuteAnchoredCommentAgentMention'] as { Success: boolean; UpdatedContent?: string };
        expect(okData.Success).toBe(true);
        const persistedCfg = JSON.parse(okDb.versionsByArtifact.get(DIAGRAM_ID)![0]!.Configuration ?? '{}') as {
            suggestions?: Array<{ ProposedReplacement?: string; AuthorUserID?: string; Status?: string }>;
        };
        expect(persistedCfg.suggestions).toHaveLength(1);
        expect(persistedCfg.suggestions![0]).toMatchObject({
            ProposedReplacement: 'ICF Grand Jury Panel',
            AuthorUserID: icfCommenter.ID,
            Status: 'Pending',
        });

        await ArtifactCollaborationServer.Instance.Shutdown();

        // 2. When version persistence fails, ExecuteAnchoredCommentAgentMention returns Success=false instead of silently dropping the suggestion!
        const failDb = buildInMemoryProvider({
            artifacts: { [DIAGRAM_ID]: { Type: 'Diagram', Content: baseJson } },
            failVersionSave: true,
        });
        ArtifactCollaborationServer.Instance.SetMetadataProviderOverride(failDb.provider);
        const failRes = await graphql({
            schema,
            source: MENTION_MUTATION,
            variableValues: {
                artifactId: DIAGRAM_ID,
                agentHandle: 'ICFReviewer',
                agentMode: 'suggest',
                commentBody: '@ICFReviewer clarify panel label',
                anchorQuote: 'Panel Review',
            },
            contextValue: makeContext(icfCommenter, failDb.provider),
        });
        expect(failRes.errors).toBeUndefined();
        const failData = failRes.data?.['ExecuteAnchoredCommentAgentMention'] as { Success: boolean; ErrorMessage?: string };
        expect(failData.Success).toBe(false);
        expect(failData.ErrorMessage).toMatch(/Simulated version save failure/i);
    });

    it('validates Workflow suggest-mode replacements with the same candidate derivation as accept, supplies Workflow-specific agent prompt guidance, and round-trips typed Diagram operations through GraphQL (FINAL F-3, F-5)', async () => {
        vi.spyOn(AIEngineBase, 'GetProviderInstance').mockReturnValue({
            Config: vi.fn().mockResolvedValue(undefined),
            Agents: [{ ID: 'agent-icf-wf', Name: 'ICFWorkflowAdvisor', Status: 'Active' }],
            CanUserRunAgent: vi.fn().mockResolvedValue(true),
        } as unknown as AIEngineBase);

        const MENTION_MUTATION = `
            mutation MentionSuggest(
                $artifactId: String!
                $agentHandle: String!
                $agentMode: String!
                $commentBody: String!
                $anchorQuote: String
            ) {
                ExecuteAnchoredCommentAgentMention(
                    artifactId: $artifactId
                    agentHandle: $agentHandle
                    agentMode: $agentMode
                    commentBody: $commentBody
                    anchorQuote: $anchorQuote
                ) {
                    Success
                    ReplyBody
                    UpdatedContent
                    ErrorMessage
                }
            }
        `;
        const REVIEW_MUTATION = `
            mutation ReviewArtifactSuggestion($artifactId: String!, $suggestionId: String!, $decision: String!) {
                ReviewArtifactSuggestion(artifactId: $artifactId, suggestionId: $suggestionId, decision: $decision) {
                    Success
                    Status
                    ErrorCode
                    ErrorMessage
                }
            }
        `;

        const wfDb = buildInMemoryProvider({
            artifacts: { [WORKFLOW_VISUAL_ID]: { Type: 'Workflow', Content: makeWorkflowDraft(true) } },
        });
        ArtifactCollaborationServer.Instance.SetMetadataProviderOverride(wfDb.provider);

        // 1. Plain-text Workflow replacement ('Renamed step') MUST be rejected at proposal time AND prompt must NOT ask for markdown!
        const capturedPrompts: string[] = [];
        const runAgentSpy = vi.spyOn(AgentRunner.prototype, 'RunAgent').mockImplementation(async (args) => {
            const firstMsg = args.conversationMessages?.[0]?.content;
            capturedPrompts.push(typeof firstMsg === 'string' ? firstMsg : JSON.stringify(firstMsg));
            return {
                success: true,
                payload: { reply: 'Rename step.', replacement: 'Renamed step' },
                agentRun: { ID: 'run-wf-plain', Status: 'Completed' },
            } as never;
        });

        const plainRes = await graphql({
            schema,
            source: MENTION_MUTATION,
            variableValues: {
                artifactId: WORKFLOW_VISUAL_ID,
                agentHandle: 'ICFWorkflowAdvisor',
                agentMode: 'suggest',
                commentBody: '@ICFWorkflowAdvisor adjust layout',
                anchorQuote: 'Renewal Check',
            },
            contextValue: makeContext(icfCommenter, wfDb.provider),
        });
        expect(plainRes.errors).toBeUndefined();
        const plainData = plainRes.data?.['ExecuteAnchoredCommentAgentMention'] as { Success: boolean; ErrorMessage?: string };
        expect(plainData.Success).toBe(false);
        expect(plainData.ErrorMessage).toMatch(/visual overlay/i);
        expect(wfDb.versionsByArtifact.get(WORKFLOW_VISUAL_ID)![0]!.Configuration).toBeNull();
        expect(capturedPrompts[0]).toContain('VisualNodesByID');
        expect(capturedPrompts[0]).not.toContain('suggested replacement markdown');

        // 2. Bare {Position, Size} Workflow replacement MUST also be rejected at proposal time!
        runAgentSpy.mockResolvedValueOnce({
            success: true,
            payload: { reply: 'Move node.', replacement: JSON.stringify({ Position: { X: 220, Y: 100 }, Size: { Width: 220, Height: 72 } }) },
            agentRun: { ID: 'run-wf-bare', Status: 'Completed' },
        } as never);
        const bareRes = await graphql({
            schema,
            source: MENTION_MUTATION,
            variableValues: {
                artifactId: WORKFLOW_VISUAL_ID,
                agentHandle: 'ICFWorkflowAdvisor',
                agentMode: 'suggest',
                commentBody: '@ICFWorkflowAdvisor shift step right',
                anchorQuote: 'Renewal Check',
            },
            contextValue: makeContext(icfCommenter, wfDb.provider),
        });
        expect((bareRes.data?.['ExecuteAnchoredCommentAgentMention'] as { Success: boolean; ErrorMessage?: string }).Success).toBe(false);
        expect((bareRes.data?.['ExecuteAnchoredCommentAgentMention'] as { ErrorMessage?: string }).ErrorMessage).toMatch(/non-visual root 'Position'/i);
        expect(wfDb.versionsByArtifact.get(WORKFLOW_VISUAL_ID)![0]!.Configuration).toBeNull();

        // 3. Valid Workflow visual overlay JSON replacement succeeds at proposal time AND accepts cleanly via GraphQL ReviewArtifactSuggestion!
        const validVisualPatch = { VisualNodesByID: { 'step-1': { Position: { X: 310, Y: 150 }, Size: { Width: 220, Height: 72 } } } };
        runAgentSpy.mockResolvedValueOnce({
            success: true,
            payload: { reply: 'Align Renewal Check to grid.', replacement: validVisualPatch },
            agentRun: { ID: 'run-wf-ok', Status: 'Completed' },
        } as never);
        const okWfRes = await graphql({
            schema,
            source: MENTION_MUTATION,
            variableValues: {
                artifactId: WORKFLOW_VISUAL_ID,
                agentHandle: 'ICFWorkflowAdvisor',
                agentMode: 'suggest',
                commentBody: '@ICFWorkflowAdvisor align Renewal Check',
                anchorQuote: 'Renewal Check',
            },
            contextValue: makeContext(icfCommenter, wfDb.provider),
        });
        expect((okWfRes.data?.['ExecuteAnchoredCommentAgentMention'] as { Success: boolean }).Success).toBe(true);
        const storedWfSuggs = (JSON.parse(wfDb.versionsByArtifact.get(WORKFLOW_VISUAL_ID)![0]!.Configuration ?? '{}') as {
            suggestions: Array<{ SuggestionID: string }>;
        }).suggestions;
        expect(storedWfSuggs).toHaveLength(1);

        const acceptWfRes = await graphql({
            schema,
            source: REVIEW_MUTATION,
            variableValues: { artifactId: WORKFLOW_VISUAL_ID, suggestionId: storedWfSuggs[0]!.SuggestionID, decision: 'accept' },
            contextValue: makeContext(claireOwner, wfDb.provider),
        });
        expect((acceptWfRes.data?.['ReviewArtifactSuggestion'] as { Success: boolean; Status?: string }).Success).toBe(true);
        expect((acceptWfRes.data?.['ReviewArtifactSuggestion'] as { Status?: string }).Status).toBe('Accepted');
        const finalWf = JSON.parse(wfDb.versionsByArtifact.get(WORKFLOW_VISUAL_ID)!.slice(-1)[0]!.Content) as {
            VisualNodesByID: Record<string, { Position: { X: number; Y: number } }>;
        };
        expect(finalWf.VisualNodesByID['step-1'].Position).toEqual({ X: 310, Y: 150 });

        await ArtifactCollaborationServer.Instance.Shutdown();

        // 4. GraphQL mention-propose -> ReviewArtifactSuggestion accept round-trip for typed Diagram operation payload (F-3)
        const diagDb = buildInMemoryProvider({
            artifacts: { [DIAGRAM_ID]: { Type: 'Diagram', Content: ExportDiagramToJson(makeDiagram(), false) } },
        });
        ArtifactCollaborationServer.Instance.SetMetadataProviderOverride(diagDb.provider);
        runAgentSpy.mockResolvedValueOnce({
            success: true,
            payload: {
                reply: 'Remove obsolete panel node.',
                replacement: JSON.stringify({ Kind: 'delete-node', NodeID: 'n-panel', CascadeEdges: true }),
            },
            agentRun: { ID: 'run-diag-op', Status: 'Completed' },
        } as never);
        const diagOpPropose = await graphql({
            schema,
            source: MENTION_MUTATION,
            variableValues: {
                artifactId: DIAGRAM_ID,
                agentHandle: 'ICFWorkflowAdvisor',
                agentMode: 'suggest',
                commentBody: '@ICFWorkflowAdvisor delete panel node',
                anchorQuote: 'Panel Review',
            },
            contextValue: makeContext(icfCommenter, diagDb.provider),
        });
        expect((diagOpPropose.data?.['ExecuteAnchoredCommentAgentMention'] as { Success: boolean }).Success).toBe(true);
        const diagSuggs = (JSON.parse(diagDb.versionsByArtifact.get(DIAGRAM_ID)![0]!.Configuration ?? '{}') as {
            suggestions: Array<{ SuggestionID: string }>;
        }).suggestions;
        expect(diagSuggs).toHaveLength(1);

        const diagOpAccept = await graphql({
            schema,
            source: REVIEW_MUTATION,
            variableValues: { artifactId: DIAGRAM_ID, suggestionId: diagSuggs[0]!.SuggestionID, decision: 'accept' },
            contextValue: makeContext(claireOwner, diagDb.provider),
        });
        expect((diagOpAccept.data?.['ReviewArtifactSuggestion'] as { Success: boolean; Status?: string }).Success).toBe(true);
        expect((diagOpAccept.data?.['ReviewArtifactSuggestion'] as { Status?: string }).Status).toBe('Accepted');
        expect(ImportDiagramFromJson(diagDb.versionsByArtifact.get(DIAGRAM_ID)!.slice(-1)[0]!.Content).Nodes.find((n) => n.ID === 'n-panel')).toBeUndefined();
    });

    it('routes Diagram and Workflow agent edit mode through structured derivation (duplicate labels, labels with quotes, valid Workflow patch, and executable updatedContent denial) (Repair F-4, F-5)', async () => {
        vi.spyOn(AIEngineBase, 'GetProviderInstance').mockReturnValue({
            Config: vi.fn().mockResolvedValue(undefined),
            Agents: [{ ID: 'agent-icf-editor', Name: 'ICFEditorAgent', Status: 'Active' }],
            CanUserRunAgent: vi.fn().mockResolvedValue(true),
        } as unknown as AIEngineBase);

        const MENTION_MUTATION = `
            mutation MentionEdit(
                $artifactId: String!
                $agentHandle: String!
                $agentMode: String!
                $commentBody: String!
                $anchorQuote: String
                $conversationId: String
            ) {
                ExecuteAnchoredCommentAgentMention(
                    artifactId: $artifactId
                    agentHandle: $agentHandle
                    agentMode: $agentMode
                    commentBody: $commentBody
                    anchorQuote: $anchorQuote
                    conversationId: $conversationId
                ) {
                    Success
                    ReplyBody
                    UpdatedContent
                    ErrorMessage
                }
            }
        `;

        // Diagram with duplicate labels ('Review' on n-final FIRST and n-intake SECOND) plus a quoted label node
        const dupAndQuotedDiagram: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'icf-edit-diagram',
            Title: 'ICF Judging Pipeline',
            Direction: 'vertical',
            Pages: [{ ID: 'page-1', Name: 'Main', Order: 0 }],
            Layers: [{ ID: 'layer-1', PageID: 'page-1', Name: 'Default', Order: 0, Visible: true, Locked: false }],
            Nodes: [
                { ID: 'n-final', Kind: 'process', Label: 'Review', Position: { X: 80, Y: 40 }, Size: { Width: 200, Height: 60 }, Ports: [], PageID: 'page-1', LayerID: 'layer-1' },
                { ID: 'n-intake', Kind: 'process', Label: 'Review', Position: { X: 80, Y: 160 }, Size: { Width: 200, Height: 60 }, Ports: [], PageID: 'page-1', LayerID: 'layer-1' },
                { ID: 'n-quoted', Kind: 'process', Label: 'Review "Final" Draft', Position: { X: 80, Y: 280 }, Size: { Width: 220, Height: 60 }, Ports: [], PageID: 'page-1', LayerID: 'layer-1' },
            ],
            Edges: [],
            Groups: [],
        };
        const convIntakeId = 'cc110000-1111-4111-8111-111111111111';
        const convQuotedId = 'cc220000-2222-4222-8222-222222222222';
        const convWfStepId = 'cc330000-3333-4333-8333-333333333333';

        const db = buildInMemoryProvider({
            artifacts: {
                [DIAGRAM_ID]: { Type: 'Diagram', Content: ExportDiagramToJson(dupAndQuotedDiagram, false) },
                [WORKFLOW_VISUAL_ID]: { Type: 'Workflow', Content: makeWorkflowDraft(true) },
            },
            conversations: {
                [convIntakeId]: {
                    ID: convIntakeId,
                    LinkedRecordID: DIAGRAM_ID,
                    AnchorMetadata: JSON.stringify({ Domain: 'diagram', PageID: 'page-1', Kind: 'node', ElementID: 'n-intake', Quote: 'Review' }),
                },
                [convQuotedId]: {
                    ID: convQuotedId,
                    LinkedRecordID: DIAGRAM_ID,
                    AnchorMetadata: JSON.stringify({ Domain: 'diagram', PageID: 'page-1', Kind: 'node', ElementID: 'n-quoted', Quote: 'Review "Final" Draft' }),
                },
                [convWfStepId]: {
                    ID: convWfStepId,
                    LinkedRecordID: WORKFLOW_VISUAL_ID,
                    AnchorMetadata: JSON.stringify({ Domain: 'workflow', PageID: 'flow', Kind: 'node', ElementID: 'step-1', Quote: 'Renewal Check' }),
                },
            },
        });
        ArtifactCollaborationServer.Instance.SetMetadataProviderOverride(db.provider);

        const runAgentSpy = vi.spyOn(AgentRunner.prototype, 'RunAgent');

        // 1. Duplicate labels: anchor on n-intake MUST update ONLY n-intake, leaving n-final as 'Review'
        runAgentSpy.mockResolvedValueOnce({
            success: true,
            payload: { reply: 'Clarified intake review step.', replacement: 'Intake Screening' },
            agentRun: { ID: 'run-edit-dup', Status: 'Completed' },
        } as never);
        const dupRes = await graphql({
            schema,
            source: MENTION_MUTATION,
            variableValues: {
                artifactId: DIAGRAM_ID,
                agentHandle: 'ICFEditorAgent',
                agentMode: 'edit',
                commentBody: '@ICFEditorAgent rename this review step to Intake Screening',
                anchorQuote: 'Review',
                conversationId: convIntakeId,
            },
            contextValue: makeContext(claireOwner, db.provider),
        });
        expect(dupRes.errors).toBeUndefined();
        const dupPayload = dupRes.data?.['ExecuteAnchoredCommentAgentMention'] as { Success: boolean; UpdatedContent?: string; ErrorMessage?: string };
        expect(dupPayload.Success, dupPayload.ErrorMessage).toBe(true);
        const afterDup = ImportDiagramFromJson(dupPayload.UpdatedContent!);
        expect(afterDup.Nodes.find((n) => n.ID === 'n-final')?.Label).toBe('Review');
        expect(afterDup.Nodes.find((n) => n.ID === 'n-intake')?.Label).toBe('Intake Screening');

        // 2. Label containing quotes: Review "Final" Draft -> Approved "Final" Draft (valid JSON, no raw substring failure!)
        runAgentSpy.mockResolvedValueOnce({
            success: true,
            payload: { reply: 'Updated quoted label.', replacement: 'Approved "Final" Draft' },
            agentRun: { ID: 'run-edit-quote', Status: 'Completed' },
        } as never);
        const quoteRes = await graphql({
            schema,
            source: MENTION_MUTATION,
            variableValues: {
                artifactId: DIAGRAM_ID,
                agentHandle: 'ICFEditorAgent',
                agentMode: 'edit',
                commentBody: '@ICFEditorAgent mark final draft approved',
                anchorQuote: 'Review "Final" Draft',
                conversationId: convQuotedId,
            },
            contextValue: makeContext(claireOwner, db.provider),
        });
        expect(quoteRes.errors).toBeUndefined();
        const quotePayload = quoteRes.data?.['ExecuteAnchoredCommentAgentMention'] as { Success: boolean; UpdatedContent?: string; ErrorMessage?: string };
        expect(quotePayload.Success, quotePayload.ErrorMessage).toBe(true);
        const afterQuote = ImportDiagramFromJson(quotePayload.UpdatedContent!);
        expect(afterQuote.Nodes.find((n) => n.ID === 'n-quoted')?.Label).toBe('Approved "Final" Draft');

        // 3. Workflow edit mode with valid visual-overlay JSON patch -> applies cleanly without splicing into JSON!
        runAgentSpy.mockResolvedValueOnce({
            success: true,
            payload: {
                reply: 'Aligned step-1 visually.',
                replacement: JSON.stringify({ VisualNodesByID: { 'step-1': { Position: { X: 280, Y: 140 }, Size: { Width: 220, Height: 72 } } } }),
            },
            agentRun: { ID: 'run-edit-wf-ok', Status: 'Completed' },
        } as never);
        const wfOkRes = await graphql({
            schema,
            source: MENTION_MUTATION,
            variableValues: {
                artifactId: WORKFLOW_VISUAL_ID,
                agentHandle: 'ICFEditorAgent',
                agentMode: 'edit',
                commentBody: '@ICFEditorAgent align Renewal Check to 280,140',
                anchorQuote: 'Renewal Check',
                conversationId: convWfStepId,
            },
            contextValue: makeContext(claireOwner, db.provider),
        });
        expect(wfOkRes.errors).toBeUndefined();
        const wfOkPayload = wfOkRes.data?.['ExecuteAnchoredCommentAgentMention'] as { Success: boolean; UpdatedContent?: string; ErrorMessage?: string };
        expect(wfOkPayload.Success, wfOkPayload.ErrorMessage).toBe(true);
        const wfAfter = JSON.parse(wfOkPayload.UpdatedContent!) as {
            StepsByID: Record<string, { Name: string }>;
            VisualNodesByID: Record<string, { Position: { X: number; Y: number } }>;
        };
        expect(wfAfter.VisualNodesByID['step-1'].Position).toEqual({ X: 280, Y: 140 });
        expect(wfAfter.StepsByID['step-1'].Name).toBe('Renewal Check');

        // 4. Workflow edit mode via `updatedContent` attempting to mutate executable step Name MUST be rejected!
        const mutatedExecDraft = JSON.parse(wfOkPayload.UpdatedContent!) as Record<string, unknown>;
        (mutatedExecDraft['StepsByID'] as Record<string, { Name: string }>)['step-1'].Name = 'Hacked Executable Step';
        runAgentSpy.mockResolvedValueOnce({
            success: true,
            payload: { reply: 'Changed executable step.', updatedContent: JSON.stringify(mutatedExecDraft) },
            agentRun: { ID: 'run-edit-wf-exec', Status: 'Completed' },
        } as never);
        const wfDeniedRes = await graphql({
            schema,
            source: MENTION_MUTATION,
            variableValues: {
                artifactId: WORKFLOW_VISUAL_ID,
                agentHandle: 'ICFEditorAgent',
                agentMode: 'edit',
                commentBody: '@ICFEditorAgent rename executable step',
                anchorQuote: 'Renewal Check',
                conversationId: convWfStepId,
            },
            contextValue: makeContext(claireOwner, db.provider),
        });
        expect(wfDeniedRes.errors).toBeUndefined();
        const wfDeniedPayload = wfDeniedRes.data?.['ExecuteAnchoredCommentAgentMention'] as { Success: boolean; ErrorMessage?: string };
        expect(wfDeniedPayload.Success).toBe(false);
        expect(wfDeniedPayload.ErrorMessage).toMatch(/cannot mutate executable/i);

        // 5. Diagram suggest mode with bare {Kind:'upsert-node'} fails cleanly without throwing TypeError (Repair F-5)
        runAgentSpy.mockResolvedValueOnce({
            success: true,
            payload: { reply: 'Add node.', replacement: JSON.stringify({ Kind: 'upsert-node' }) },
            agentRun: { ID: 'run-sugg-bad-op', Status: 'Completed' },
        } as never);
        const badOpRes = await graphql({
            schema,
            source: MENTION_MUTATION,
            variableValues: {
                artifactId: DIAGRAM_ID,
                agentHandle: 'ICFEditorAgent',
                agentMode: 'suggest',
                commentBody: '@ICFEditorAgent add a node',
                anchorQuote: 'Review',
            },
            contextValue: makeContext(icfCommenter, db.provider),
        });
        expect(badOpRes.errors).toBeUndefined();
        const badOpPayload = badOpRes.data?.['ExecuteAnchoredCommentAgentMention'] as { Success: boolean; ErrorMessage?: string };
        expect(badOpPayload.Success).toBe(false);
        expect(badOpPayload.ErrorMessage).toMatch(/upsert-node/i);
    });

    it('exposes VersionSaved=false and VersionSaveError through GraphQL ReviewArtifactSuggestion when version compaction fails after review apply (Cycle 3 Repair F-3)', async () => {
        const baseJson = ExportDiagramToJson(makeDiagram(), false);
        const targetHash = ComputeSuggestionTargetHash('diagram', baseJson, {
            Anchor: { Domain: 'diagram', PageID: 'page-1', Kind: 'node', ElementID: 'n-panel' },
            OriginalSlice: 'Panel Review',
            ProposedReplacement: 'ICF Panel Approval',
        });
        const failDb = buildInMemoryProvider({
            artifacts: {
                [DIAGRAM_ID]: {
                    Type: 'Diagram',
                    Content: baseJson,
                    Configuration: JSON.stringify({
                        suggestions: [
                            {
                                SuggestionID: 'sugg-schema-save-fail',
                                Domain: 'diagram',
                                ArtifactID: DIAGRAM_ID,
                                Anchor: { domain: 'diagram', pageId: 'page-1', kind: 'node', elementId: 'n-panel' },
                                OriginalSlice: 'Panel Review',
                                ProposedReplacement: 'ICF Panel Approval',
                                ExpectedRevisionHash: targetHash,
                                Status: 'Pending',
                            },
                        ],
                    }),
                },
            },
            failVersionSave: true,
        });
        ArtifactCollaborationServer.Instance.SetMetadataProviderOverride(failDb.provider);

        const res = await graphql({
            schema,
            source: `
                mutation ReviewFailSave($artifactId: String!, $suggestionId: String!, $decision: String!) {
                    ReviewArtifactSuggestion(artifactId: $artifactId, suggestionId: $suggestionId, decision: $decision) {
                        Success
                        Status
                        VersionSaved
                        VersionSaveError
                        VersionID
                        VersionNumber
                        ErrorMessage
                    }
                }
            `,
            variableValues: { artifactId: DIAGRAM_ID, suggestionId: 'sugg-schema-save-fail', decision: 'accept' },
            contextValue: makeContext(claireOwner, failDb.provider),
        });
        expect(res.errors).toBeUndefined();
        const payload = res.data?.['ReviewArtifactSuggestion'] as {
            Success: boolean;
            Status?: string;
            VersionSaved?: boolean;
            VersionSaveError?: string | null;
            VersionID?: string | null;
            VersionNumber?: number | null;
            ErrorMessage?: string | null;
        };
        expect(payload.Success).toBe(true);
        expect(payload.Status).toBe('Accepted');
        expect(payload.VersionSaved).toBe(false);
        expect(payload.VersionID).toBeNull();
        expect(payload.VersionNumber).toBeNull();
        expect(payload.VersionSaveError).toMatch(/Simulated version save failure/i);
        expect(payload.ErrorMessage).toMatch(/Simulated version save failure/i);
    });

    it('maps browser paragraph-N / heading-N segment IDs and bold/link-crossing or duplicate quotes in Docs @agent suggest, and persists agent replies with explicit suggestion errors on failure (Cycle 3 Repair F-3)', async () => {
        vi.spyOn(AIEngineBase, 'GetProviderInstance').mockReturnValue({
            Config: vi.fn().mockResolvedValue(undefined),
            Agents: [{ ID: 'agent-icf-docs', Name: 'ICFDocsAdvisor', Status: 'Active' }],
            CanUserRunAgent: vi.fn().mockResolvedValue(true),
        } as unknown as AIEngineBase);

        const DOC_ARTIFACT_ID = 'dd660000-6666-4666-8666-666666666666';
        const CONV_BOLD_ID = 'cc440000-4444-4444-8444-444444444444';
        const CONV_LINK_ID = 'cc550000-5555-4555-8555-555555555555';
        const CONV_DUP_ID = 'cc660000-6666-4666-8666-666666666666';
        const CONV_FAIL_ID = 'cc770000-7777-4777-8777-777777777777';

        const docsMarkdown = [
            '# ICF Q3 Sponsorship Brief',
            '',
            '**Q3 revenue** grew by 14% after Claire Dubois opened [the artisan tier](https://icf.example/artisan).',
            '',
            'Judges must sign before release.',
            '',
            'Judges must sign before release.',
        ].join('\n');

        const MENTION_SUGGEST = `
            mutation DocsSuggest(
                $artifactId: String!
                $agentHandle: String!
                $agentMode: String!
                $commentBody: String!
                $anchorQuote: String
                $conversationId: String
            ) {
                ExecuteAnchoredCommentAgentMention(
                    artifactId: $artifactId
                    agentHandle: $agentHandle
                    agentMode: $agentMode
                    commentBody: $commentBody
                    anchorQuote: $anchorQuote
                    conversationId: $conversationId
                ) {
                    Success
                    ReplyBody
                    UpdatedContent
                    SuggestionSaved
                    SuggestionError
                    ErrorMessage
                }
            }
        `;
        const REVIEW_ACCEPT = `
            mutation DocsReview($artifactId: String!, $suggestionId: String!, $decision: String!) {
                ReviewArtifactSuggestion(artifactId: $artifactId, suggestionId: $suggestionId, decision: $decision) {
                    Success
                    Status
                    ErrorCode
                    ErrorMessage
                }
            }
        `;

        const db = buildInMemoryProvider({
            artifacts: {
                [DOC_ARTIFACT_ID]: { Type: 'Markdown Document', Content: docsMarkdown },
            },
            conversations: {
                [CONV_BOLD_ID]: {
                    ID: CONV_BOLD_ID,
                    LinkedRecordID: DOC_ARTIFACT_ID,
                    AnchorKey: 'paragraph-3',
                    AnchorMetadata: JSON.stringify({ blockId: 'paragraph-3', quote: 'Q3 revenue grew' }),
                },
                [CONV_LINK_ID]: {
                    ID: CONV_LINK_ID,
                    LinkedRecordID: DOC_ARTIFACT_ID,
                    AnchorKey: 'paragraph-3',
                    AnchorMetadata: JSON.stringify({ label: 'Paragraph 3', quote: 'opened the artisan tier', status: 'Open' }),
                },
                [CONV_DUP_ID]: {
                    ID: CONV_DUP_ID,
                    LinkedRecordID: DOC_ARTIFACT_ID,
                    AnchorKey: 'paragraph-7',
                    AnchorMetadata: JSON.stringify({ blockId: 'paragraph-7', quote: 'Judges must sign before release.' }),
                },
            },
        });
        ArtifactCollaborationServer.Instance.SetMetadataProviderOverride(db.provider);

        const runAgentSpy = vi.spyOn(AgentRunner.prototype, 'RunAgent');

        // 1. Bold-crossing quote (`Q3 revenue grew` over `**Q3 revenue** grew`) anchored with browser `paragraph-3`
        runAgentSpy.mockResolvedValueOnce({
            success: true,
            payload: { reply: 'Tighten phrasing for the Q3 brief.', replacement: '**Q3 revenue** expanded' },
            agentRun: { ID: 'run-doc-bold', Status: 'Completed' },
        } as never);
        const boldRes = await graphql({
            schema,
            source: MENTION_SUGGEST,
            variableValues: {
                artifactId: DOC_ARTIFACT_ID,
                agentHandle: 'ICFDocsAdvisor',
                agentMode: 'suggest',
                commentBody: '@ICFDocsAdvisor tighten this phrase',
                anchorQuote: 'Q3 revenue grew',
                conversationId: CONV_BOLD_ID,
            },
            contextValue: makeContext(claireOwner, db.provider),
        });
        expect(boldRes.errors).toBeUndefined();
        const boldData = boldRes.data?.['ExecuteAnchoredCommentAgentMention'] as {
            Success: boolean;
            ReplyBody?: string;
            SuggestionSaved?: boolean;
            ErrorMessage?: string;
        };
        expect(boldData.Success, boldData.ErrorMessage).toBe(true);
        expect(boldData.SuggestionSaved).toBe(true);
        expect(boldData.ReplyBody).toBe('Tighten phrasing for the Q3 brief.');

        const boldSuggs = (JSON.parse(db.versionsByArtifact.get(DOC_ARTIFACT_ID)!.slice(-1)[0]!.Configuration ?? '{}') as {
            suggestions: Array<{ SuggestionID: string; BlockID?: string; Anchor?: { blockId?: string }; OriginalSlice?: string }>;
        }).suggestions;
        expect(boldSuggs).toHaveLength(1);
        expect(boldSuggs[0]!.Anchor?.blockId).toBe('blk-2');
        expect(boldSuggs[0]!.OriginalSlice).toBe('**Q3 revenue** grew');

        // Accept bold-crossing suggestion -> replaces ONLY `**Q3 revenue** grew`, preserving link & rest of paragraph!
        const acceptBold = await graphql({
            schema,
            source: REVIEW_ACCEPT,
            variableValues: { artifactId: DOC_ARTIFACT_ID, suggestionId: boldSuggs[0]!.SuggestionID, decision: 'accept' },
            contextValue: makeContext(claireOwner, db.provider),
        });
        expect((acceptBold.data?.['ReviewArtifactSuggestion'] as { Success: boolean }).Success).toBe(true);
        const contentAfterBold = db.versionsByArtifact.get(DOC_ARTIFACT_ID)!.slice(-1)[0]!.Content;
        expect(contentAfterBold).toContain('**Q3 revenue** expanded by 14% after Claire Dubois opened [the artisan tier](https://icf.example/artisan).');

        // 2. Link-crossing quote (`opened the artisan tier` over `opened [the artisan tier](https://icf.example/artisan)`) via `AnchorKey: 'paragraph-3'`
        runAgentSpy.mockResolvedValueOnce({
            success: true,
            payload: { reply: 'Clarify sponsorship launch verb.', replacement: 'launched [the artisan tier](https://icf.example/artisan)' },
            agentRun: { ID: 'run-doc-link', Status: 'Completed' },
        } as never);
        const linkRes = await graphql({
            schema,
            source: MENTION_SUGGEST,
            variableValues: {
                artifactId: DOC_ARTIFACT_ID,
                agentHandle: 'ICFDocsAdvisor',
                agentMode: 'suggest',
                commentBody: '@ICFDocsAdvisor strengthen launch verb',
                anchorQuote: 'opened the artisan tier',
                conversationId: CONV_LINK_ID,
            },
            contextValue: makeContext(claireOwner, db.provider),
        });
        const linkData = linkRes.data?.['ExecuteAnchoredCommentAgentMention'] as { Success: boolean; SuggestionSaved?: boolean; ErrorMessage?: string };
        expect(linkData.Success, linkData.ErrorMessage).toBe(true);
        expect(linkData.SuggestionSaved).toBe(true);
        const linkSuggs = (JSON.parse(db.versionsByArtifact.get(DOC_ARTIFACT_ID)!.slice(-1)[0]!.Configuration ?? '{}') as {
            suggestions: Array<{ SuggestionID: string; OriginalSlice?: string; Status?: string }>;
        }).suggestions;
        const linkSugg = linkSuggs.find((s) => s.Status === 'Pending')!;
        expect(linkSugg.OriginalSlice).toBe('opened [the artisan tier](https://icf.example/artisan)');

        const acceptLink = await graphql({
            schema,
            source: REVIEW_ACCEPT,
            variableValues: { artifactId: DOC_ARTIFACT_ID, suggestionId: linkSugg.SuggestionID, decision: 'accept' },
            contextValue: makeContext(claireOwner, db.provider),
        });
        expect((acceptLink.data?.['ReviewArtifactSuggestion'] as { Success: boolean }).Success).toBe(true);
        expect(db.versionsByArtifact.get(DOC_ARTIFACT_ID)!.slice(-1)[0]!.Content).toContain(
            'Claire Dubois launched [the artisan tier](https://icf.example/artisan).'
        );

        // 3. Duplicate quote present in BOTH paragraph-5 (blk-3) and paragraph-7 (blk-4), anchored specifically to `paragraph-7`
        runAgentSpy.mockResolvedValueOnce({
            success: true,
            payload: { reply: 'Distinguish final sign-off paragraph.', replacement: 'Stewards must countersign before release.' },
            agentRun: { ID: 'run-doc-dup', Status: 'Completed' },
        } as never);
        const dupRes = await graphql({
            schema,
            source: MENTION_SUGGEST,
            variableValues: {
                artifactId: DOC_ARTIFACT_ID,
                agentHandle: 'ICFDocsAdvisor',
                agentMode: 'suggest',
                commentBody: '@ICFDocsAdvisor clarify second sign-off sentence',
                anchorQuote: 'Judges must sign before release.',
                conversationId: CONV_DUP_ID,
            },
            contextValue: makeContext(claireOwner, db.provider),
        });
        const dupData = dupRes.data?.['ExecuteAnchoredCommentAgentMention'] as { Success: boolean; SuggestionSaved?: boolean; ErrorMessage?: string };
        expect(dupData.Success, dupData.ErrorMessage).toBe(true);
        expect(dupData.SuggestionSaved).toBe(true);
        const dupSugg = (JSON.parse(db.versionsByArtifact.get(DOC_ARTIFACT_ID)!.slice(-1)[0]!.Configuration ?? '{}') as {
            suggestions: Array<{ SuggestionID: string; BlockID?: string; Anchor?: { blockId?: string }; Status?: string }>;
        }).suggestions.find((s) => s.Status === 'Pending')!;
        expect(dupSugg.Anchor?.blockId).toBe('blk-4');

        const acceptDup = await graphql({
            schema,
            source: REVIEW_ACCEPT,
            variableValues: { artifactId: DOC_ARTIFACT_ID, suggestionId: dupSugg.SuggestionID, decision: 'accept' },
            contextValue: makeContext(claireOwner, db.provider),
        });
        expect((acceptDup.data?.['ReviewArtifactSuggestion'] as { Success: boolean }).Success).toBe(true);
        const afterDup = db.versionsByArtifact.get(DOC_ARTIFACT_ID)!.slice(-1)[0]!.Content;
        expect(afterDup).toContain('Judges must sign before release.\n\nStewards must countersign before release.');

        await ArtifactCollaborationServer.Instance.Shutdown();

        // 4. When suggestion persistence fails, the completed AI reply is STILL persisted to MJ: Conversation Details AND returned alongside explicit SuggestionSaved=false + SuggestionError!
        const failDb = buildInMemoryProvider({
            artifacts: { [DOC_ARTIFACT_ID]: { Type: 'Markdown Document', Content: docsMarkdown } },
            conversations: {
                [CONV_FAIL_ID]: {
                    ID: CONV_FAIL_ID,
                    LinkedRecordID: DOC_ARTIFACT_ID,
                    AnchorKey: 'paragraph-3',
                    AnchorMetadata: JSON.stringify({ blockId: 'paragraph-3', quote: 'Q3 revenue grew' }),
                },
            },
            failVersionSave: true,
        });
        ArtifactCollaborationServer.Instance.SetMetadataProviderOverride(failDb.provider);
        runAgentSpy.mockResolvedValueOnce({
            success: true,
            payload: { reply: 'Keep this valuable Q3 narrative advice.', replacement: '**Q3 revenue** surged' },
            agentRun: { ID: 'run-doc-fail-save', Status: 'Completed' },
        } as never);
        const failRes = await graphql({
            schema,
            source: MENTION_SUGGEST,
            variableValues: {
                artifactId: DOC_ARTIFACT_ID,
                agentHandle: 'ICFDocsAdvisor',
                agentMode: 'suggest',
                commentBody: '@ICFDocsAdvisor suggest stronger verb',
                anchorQuote: 'Q3 revenue grew',
                conversationId: CONV_FAIL_ID,
            },
            contextValue: makeContext(claireOwner, failDb.provider),
        });
        expect(failRes.errors).toBeUndefined();
        const failPayload = failRes.data?.['ExecuteAnchoredCommentAgentMention'] as {
            Success: boolean;
            ReplyBody?: string;
            UpdatedContent?: string | null;
            SuggestionSaved?: boolean;
            SuggestionError?: string;
            ErrorMessage?: string;
        };
        expect(failPayload.Success).toBe(false);
        expect(failPayload.ReplyBody).toBe('Keep this valuable Q3 narrative advice.');
        expect(failPayload.UpdatedContent).toBeNull();
        expect(failPayload.SuggestionSaved).toBe(false);
        expect(failPayload.SuggestionError).toMatch(/Simulated version save failure/i);
        expect(failDb.savedConversationDetails).toContainEqual({
            ConversationID: CONV_FAIL_ID,
            Role: 'AI',
            Message: 'Keep this valuable Q3 narrative advice.',
        });
    });

    it('validates client GraphQL collaboration mutation selection sets against the compiled DocumentCollaborationResolver schema', () => {
        const validDocuments = [
            `mutation MintArtifactCollaborationTicket($artifactId: String!, $clientProtocolVersion: Int) {
                MintArtifactCollaborationTicket(artifactId: $artifactId, clientProtocolVersion: $clientProtocolVersion) {
                    Success Ticket WsPath WsUrl ExpiresAt CanRead CanEdit RoomKind CapabilitiesJson ErrorCode ErrorMessage
                }
            }`,
            `mutation ProposeArtifactSuggestion(
                $artifactId: String!, $proposedReplacement: String!,
                $suggestionId: String, $anchorJson: String, $originalSlice: String,
                $rationale: String, $expectedRevisionHash: String, $operationsJson: String
            ) {
                ProposeArtifactSuggestion(
                    artifactId: $artifactId, proposedReplacement: $proposedReplacement,
                    suggestionId: $suggestionId, anchorJson: $anchorJson, originalSlice: $originalSlice,
                    rationale: $rationale, expectedRevisionHash: $expectedRevisionHash, operationsJson: $operationsJson
                ) {
                    Success SuggestionID ErrorCode ErrorMessage VersionID VersionNumber
                }
            }`,
            `mutation ReviewArtifactSuggestion(
                $artifactId: String!, $suggestionId: String!, $decision: String!,
                $expectedRevisionHash: String, $proposedContent: String, $reviewComment: String
            ) {
                ReviewArtifactSuggestion(
                    artifactId: $artifactId, suggestionId: $suggestionId, decision: $decision,
                    expectedRevisionHash: $expectedRevisionHash, proposedContent: $proposedContent, reviewComment: $reviewComment
                ) {
                    Success Status ErrorCode ErrorMessage VersionSaved VersionSaveError VersionID VersionNumber ReviewedAt
                }
            }`,
            `mutation CommitArtifactInlineEdit($artifactId: String!, $content: String!, $saveVersion: Boolean, $thumbnailDataUrl: String) {
                CommitArtifactInlineEdit(artifactId: $artifactId, content: $content, saveVersion: $saveVersion, thumbnailDataUrl: $thumbnailDataUrl) {
                    Success VersionID VersionNumber ErrorMessage
                }
            }`,
            `mutation RestoreArtifactVersion($artifactId: String!, $sourceVersionId: String!) {
                RestoreArtifactVersion(artifactId: $artifactId, sourceVersionId: $sourceVersionId) {
                    Success ErrorMessage VersionID VersionNumber
                }
            }`,
            `mutation ExecuteAnchoredCommentAgentMention(
                $artifactId: String!, $agentHandle: String!, $agentMode: String!,
                $commentBody: String!, $anchorQuote: String, $conversationId: String
            ) {
                ExecuteAnchoredCommentAgentMention(
                    artifactId: $artifactId, agentHandle: $agentHandle, agentMode: $agentMode,
                    commentBody: $commentBody, anchorQuote: $anchorQuote, conversationId: $conversationId
                ) {
                    Success AgentHandle AgentMode ReplyBody UpdatedContent VersionID VersionNumber SuggestionSaved SuggestionError ErrorMessage
                }
            }`,
        ];
        for (const docSource of validDocuments) {
            const errors = validate(schema, parse(docSource));
            expect(errors, `Unexpected GraphQL validation errors for:\n${docSource}`).toEqual([]);
        }

        // Negative guard: CommitArtifactInlineEditResultOutput must not expose SuggestionSaved/SuggestionError
        const invalidCommitErrors = validate(
            schema,
            parse(`mutation BadCommit($artifactId: String!, $content: String!) {
                CommitArtifactInlineEdit(artifactId: $artifactId, content: $content) {
                    Success SuggestionSaved SuggestionError
                }
            }`),
        );
        expect(invalidCommitErrors.length).toBeGreaterThan(0);
    });

    it('exposes ProposeArtifactSuggestion as an authenticated GraphQL mutation authorizing CanRead/non-guest and round-tripping through ReviewArtifactSuggestion (PR1-M04 F-1)', async () => {
        const mutationFields = schema.getMutationType()?.getFields();
        expect(mutationFields?.['ProposeArtifactSuggestion']).toBeDefined();

        const baseDoc = makeDiagram();
        const baseJson = ExportDiagramToJson(baseDoc, false);
        const db = buildInMemoryProvider({
            artifacts: {
                [DIAGRAM_ID]: { Type: 'Diagram', Content: baseJson },
            },
        });
        ArtifactCollaborationServer.Instance.SetMetadataProviderOverride(db.provider);

        const PROPOSE_MUTATION = `
            mutation ProposeArtifactSuggestion(
                $artifactId: String!
                $proposedReplacement: String!
                $suggestionId: String
                $anchorJson: String
                $originalSlice: String
                $rationale: String
                $expectedRevisionHash: String
                $operationsJson: String
            ) {
                ProposeArtifactSuggestion(
                    artifactId: $artifactId
                    proposedReplacement: $proposedReplacement
                    suggestionId: $suggestionId
                    anchorJson: $anchorJson
                    originalSlice: $originalSlice
                    rationale: $rationale
                    expectedRevisionHash: $expectedRevisionHash
                    operationsJson: $operationsJson
                ) {
                    Success
                    SuggestionID
                    ErrorCode
                    ErrorMessage
                    VersionID
                    VersionNumber
                }
            }
        `;
        const REVIEW_MUTATION = `
            mutation ReviewArtifactSuggestion($artifactId: String!, $suggestionId: String!, $decision: String!) {
                ReviewArtifactSuggestion(artifactId: $artifactId, suggestionId: $suggestionId, decision: $decision) {
                    Success Status ErrorCode ErrorMessage VersionSaved VersionNumber
                }
            }
        `;

        const movedNode = { ...baseDoc.Nodes[1]!, Label: 'Panel Sign-Off (Proposed)', Position: { X: 260, Y: 220 } };
        const ops = [{ Kind: 'upsert-node' as const, Node: movedNode }];
        const opsJson = JSON.stringify(ops);
        const anchorObj = { domain: 'diagram', pageId: 'page-1', kind: 'node', elementId: 'n-panel' };

        // 1. Revoked and Magic Link guest callers are denied
        for (const deniedActor of [revokedUser, guestUser]) {
            const deniedRes = await graphql({
                schema,
                source: PROPOSE_MUTATION,
                variableValues: {
                    artifactId: DIAGRAM_ID,
                    proposedReplacement: opsJson,
                    anchorJson: JSON.stringify(anchorObj),
                    originalSlice: 'Panel Review',
                    rationale: 'Unauthorized attempt',
                    operationsJson: opsJson,
                },
                contextValue: makeContext(deniedActor, db.provider),
            });
            expect(deniedRes.errors).toBeUndefined();
            const payload = deniedRes.data?.['ProposeArtifactSuggestion'] as { Success: boolean; ErrorCode?: string };
            expect(payload.Success).toBe(false);
            expect(payload.ErrorCode).toBe('LOCK_VIOLATION');
        }

        // 2. Read-only commenter (CanRead=true, CanEdit=false) proposes successfully without mutating document content
        const proposeRes = await graphql({
            schema,
            source: PROPOSE_MUTATION,
            variableValues: {
                artifactId: DIAGRAM_ID,
                suggestionId: 'sugg-user-propose-1',
                proposedReplacement: opsJson,
                anchorJson: JSON.stringify(anchorObj),
                originalSlice: 'Move node "Panel Review" from (80, 180)',
                rationale: 'Proposed move-nodes',
                operationsJson: opsJson,
            },
            contextValue: makeContext(icfCommenter, db.provider),
        });
        expect(proposeRes.errors).toBeUndefined();
        const proposePayload = proposeRes.data?.['ProposeArtifactSuggestion'] as {
            Success: boolean;
            SuggestionID?: string;
            ErrorMessage?: string | null;
        };
        expect(proposePayload.Success, proposePayload.ErrorMessage ?? '').toBe(true);
        expect(proposePayload.SuggestionID).toBe('sugg-user-propose-1');

        // Document content stays untouched while pending suggestion is durably stored in Configuration.suggestions
        const v1AfterPropose = db.versionsByArtifact.get(DIAGRAM_ID)!.slice(-1)[0]!;
        expect(ImportDiagramFromJson(v1AfterPropose.Content).Nodes.find((n) => n.ID === 'n-panel')?.Position).toEqual({ X: 80, Y: 180 });
        const persistedSuggestions = (JSON.parse(v1AfterPropose.Configuration || '{}') as { suggestions?: Array<{ SuggestionID: string; AuthorUserID?: string; Status?: string }> }).suggestions ?? [];
        const storedProposal = persistedSuggestions.find((s) => s.SuggestionID === 'sugg-user-propose-1');
        expect(storedProposal?.Status).toBe('Pending');
        expect(storedProposal?.AuthorUserID).toBe(icfCommenter.ID);

        // 3. Invalid operation payload is rejected at proposal time
        const badOpRes = await graphql({
            schema,
            source: PROPOSE_MUTATION,
            variableValues: {
                artifactId: DIAGRAM_ID,
                proposedReplacement: JSON.stringify([{ Kind: 'upsert-node' }]),
                operationsJson: JSON.stringify([{ Kind: 'upsert-node' }]),
            },
            contextValue: makeContext(icfCommenter, db.provider),
        });
        expect(badOpRes.errors).toBeUndefined();
        expect((badOpRes.data?.['ProposeArtifactSuggestion'] as { Success: boolean }).Success).toBe(false);

        // 4. Owner accepts the commenter's proposal -> saves version 2 with applied move/rename
        const acceptRes = await graphql({
            schema,
            source: REVIEW_MUTATION,
            variableValues: { artifactId: DIAGRAM_ID, suggestionId: 'sugg-user-propose-1', decision: 'accept' },
            contextValue: makeContext(claireOwner, db.provider),
        });
        expect(acceptRes.errors).toBeUndefined();
        const acceptPayload = acceptRes.data?.['ReviewArtifactSuggestion'] as {
            Success: boolean;
            Status?: string;
            VersionSaved?: boolean;
            VersionNumber?: number;
        };
        expect(acceptPayload.Success).toBe(true);
        expect(acceptPayload.Status).toBe('Accepted');
        expect(acceptPayload.VersionSaved).toBe(true);
        expect(acceptPayload.VersionNumber).toBe(2);
        const latestNode = ImportDiagramFromJson(db.versionsByArtifact.get(DIAGRAM_ID)!.slice(-1)[0]!.Content).Nodes.find((n) => n.ID === 'n-panel');
        expect(latestNode?.Label).toBe('Panel Sign-Off (Proposed)');
        expect(latestNode?.Position).toEqual({ X: 260, Y: 220 });
    });
});
