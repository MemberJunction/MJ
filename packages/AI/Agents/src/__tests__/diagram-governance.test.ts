import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    ArtifactMetadataEngine,
    ArtifactPermissionEngine,
    ConversationEngine,
    type MJArtifactTypeEntity,
} from '@memberjunction/core-entities';
import { CreateWorkflowDraft } from '@memberjunction/workflow-studio-core';
import { ParseWorkflowDraftContent } from '@memberjunction/ai-core-plus';
import { GovernedArtifactService } from '../GovernedArtifactService';
import { ArtifactToolManager } from '../ArtifactToolManager';
import { AGENT_MANAGER_METADATA_ID, type WorkflowDraftWithVisuals } from '../artifact-tools/workflow-visual-tools';
import { ClearStoredArtifactSuggestions } from '../artifact-tools/artifact-comment-suggestion-helper';
import { DiagramToolLibrary } from '../artifact-tools/DiagramToolLibrary';
import { WorkflowToolLibrary } from '../artifact-tools/WorkflowToolLibrary';
import { ComputeDiagramRevision, DIAGRAM_SCHEMA_VERSION, NormalizeDiagramDocument, SerializeDiagramJson } from '@memberjunction/diagram-core';

// Ensure ClassFactory decorators run
void DiagramToolLibrary;
void WorkflowToolLibrary;

const JSON_ID = 'AE674C7E-EA0D-49EA-89E4-0649F5EB20D4';
const DIAGRAM_ID = '09FC9968-3B68-4266-98C8-D55E79A62885';
const WORKFLOW_ID = 'F79C8599-A2F6-4AC4-B5CF-A58DB3FFD232';
const MARKETING_ID = '931E8903-7937-4ED1-8C00-6A6568133C7A';
const RESEARCH_ID = 'A7B8C9D0-E1F2-3A4B-5C6D-7E8F9A0B1C2D';

function setArtifactTypes(
    rows: Array<{ ID: string; Name: string; ParentID: string | null; ToolLibraryClass?: string | null; DriverClass?: string | null }>,
): void {
    const engine = ArtifactMetadataEngine.Instance as unknown as { _artifactTypes: MJArtifactTypeEntity[] };
    engine._artifactTypes = rows as unknown as MJArtifactTypeEntity[];
}

describe('Atomic Opt-In Parent Inheritance & Metadata Switch (§4.3, PR1-S38)', () => {
    beforeEach(() => {
        setArtifactTypes([
            { ID: JSON_ID, Name: 'JSON', ParentID: null, ToolLibraryClass: 'JSONToolLibrary', DriverClass: 'JsonArtifactViewerPlugin' },
            { ID: DIAGRAM_ID, Name: 'Diagram', ParentID: JSON_ID, ToolLibraryClass: 'DiagramToolLibrary', DriverClass: 'DiagramArtifactViewerPlugin' },
            { ID: WORKFLOW_ID, Name: 'Workflow', ParentID: DIAGRAM_ID, ToolLibraryClass: 'WorkflowToolLibrary', DriverClass: 'WorkflowArtifactViewerPlugin' },
            { ID: MARKETING_ID, Name: 'Marketing Content', ParentID: JSON_ID, ToolLibraryClass: null },
            { ID: RESEARCH_ID, Name: 'Research Content', ParentID: JSON_ID, ToolLibraryClass: null },
        ]);
    });

    afterEach(() => {
        setArtifactTypes([]);
        ClearStoredArtifactSuggestions();
        vi.restoreAllMocks();
    });

    it('ships atomic Diagram (ParentID=JSON) and Workflow (ParentID=Diagram) metadata in .artifact-types.json', () => {
        const metaPath = resolve(__dirname, '../../../../../metadata/artifact-types/.artifact-types.json');
        const records = JSON.parse(readFileSync(metaPath, 'utf-8')) as Array<{
            fields: Record<string, unknown>;
            primaryKey: { ID: string };
        }>;

        const jsonIdx = records.findIndex((r) => r.fields.Name === 'JSON');
        const diagramIdx = records.findIndex((r) => r.fields.Name === 'Diagram');
        const workflowIdx = records.findIndex((r) => r.fields.Name === 'Workflow');

        expect(jsonIdx).toBeGreaterThanOrEqual(0);
        expect(diagramIdx).toBeGreaterThan(jsonIdx);
        expect(workflowIdx).toBeGreaterThan(diagramIdx);

        expect(records[diagramIdx].fields).toMatchObject({
            Name: 'Diagram',
            ParentID: '@lookup:MJ: Artifact Types.Name=JSON',
            ContentType: 'application/vnd.mj.diagram+json',
            ContentCategory: 'Text',
            DriverClass: 'DiagramArtifactViewerPlugin',
            ToolLibraryClass: 'DiagramToolLibrary',
            ExtractRules: '@file:extract-rules/diagram-artifact.json',
            IsEnabled: true,
        });

        expect(records[workflowIdx].primaryKey.ID).toBe(WORKFLOW_ID);
        expect(records[workflowIdx].fields).toMatchObject({
            Name: 'Workflow',
            ParentID: '@lookup:MJ: Artifact Types.Name=Diagram',
            DriverClass: 'WorkflowArtifactViewerPlugin',
            ToolLibraryClass: 'WorkflowToolLibrary',
        });
    });

    it('exposes JSON inspection tools on Diagram, Marketing Content, and Research Content without leaking grandparent tools to Workflow', () => {
        const gas = GovernedArtifactService.Instance;

        const diagramLib = gas.ResolveLibrary('Diagram');
        const diagramTools = new Set(diagramLib.GetToolList().map((t) => t.name));
        expect(diagramTools.has('get_full')).toBe(true);
        expect(diagramTools.has('json_path')).toBe(true);
        expect(diagramTools.has('json_keys')).toBe(true);
        expect(diagramTools.has('json_search')).toBe(true);
        expect(diagramTools.has('json_iterate')).toBe(true);
        expect(diagramTools.has('add_node')).toBe(true);

        // Marketing Content & Research Content preserve JSON inspection even with no leaf class
        for (const typeName of ['Marketing Content', 'Research Content']) {
            const lib = gas.ResolveLibrary(typeName);
            const names = new Set(lib.GetToolList().map((t) => t.name));
            expect(names).toEqual(new Set(['get_full', 'json_path', 'json_keys', 'json_search', 'json_iterate']));
        }

        // Workflow inherits ONLY the 5 safe Diagram inspection/export tools — NO JSON grandparent, NO Diagram mutators
        const wfLib = gas.ResolveLibrary('Workflow');
        const wfTools = new Set(wfLib.GetToolList().map((t) => t.name));
        expect(wfTools.has('get_diagram_summary')).toBe(true);
        expect(wfTools.has('list_elements')).toBe(true);
        expect(wfTools.has('get_element')).toBe(true);
        expect(wfTools.has('validate_diagram')).toBe(true);
        expect(wfTools.has('export_diagram')).toBe(true);
        // Forbidden parent mutators and grandparent JSON tools
        for (const forbidden of ['json_path', 'json_keys', 'json_search', 'json_iterate', 'add_node', 'batch', 'apply_brand_kit', 'import_diagram', 'upsert_card']) {
            expect(wfTools.has(forbidden), `Workflow must NOT inherit ${forbidden}`).toBe(false);
        }
    });

    it('projects Workflow drafts safely through inherited Diagram reads/exports and uses Workflow leaf revision hashing', async () => {
        const gas = GovernedArtifactService.Instance;
        const wfLib = gas.ResolveLibrary('Workflow');
        const draft = CreateWorkflowDraft({ Name: 'ICF Member Renewal' });
        draft.StepsByID['intake'] = {
            Name: 'Member Intake',
            StepType: 'Human',
            StartingStep: true,
            PromptText: 'SECRET_PROMPT_SENTINEL_DO_NOT_LEAK',
        };
        draft.StepsByID['review'] = {
            Name: 'Retention Review',
            StepType: 'Human',
            StartingStep: false,
        };
        draft.PathsByID['p1'] = {
            OriginStepID: 'intake',
            DestinationStepID: 'review',
            Priority: 1,
            Sequence: 1,
            Condition: 'payload.secretScore > 9000',
        };
        const draftJson = JSON.stringify(draft);

        const summary = await wfLib.InvokeTool('get_diagram_summary', {}, draftJson);
        expect(summary.success, summary.errorMessage).toBe(true);
        const summaryData = summary.data as { title: string; counts: { nodes: number; edges: number }; revisionHash: string; workflowRevision: number };
        expect(summaryData.title).toBe('ICF Member Renewal');
        expect(summaryData.counts.nodes).toBe(2);
        expect(summaryData.counts.edges).toBe(1);
        expect(summaryData.workflowRevision).toBe(0);
        // Revision hash must be the Workflow leaf hash (prefixed wf:), never Diagram's hash
        expect(summaryData.revisionHash.startsWith('wf:0:')).toBe(true);

        const exportedSvg = await wfLib.InvokeTool('export_diagram', { format: 'svg' }, draftJson);
        expect(exportedSvg.success, exportedSvg.errorMessage).toBe(true);
        const svgText = (exportedSvg.data as { text: string }).text;
        expect(svgText).toContain('Member Intake');
        expect(svgText).not.toContain('SECRET_PROMPT_SENTINEL_DO_NOT_LEAK');
        expect(svgText).not.toContain('secretScore');

        // Direct invocation of forbidden parent Diagram write tool on Workflow fails closed
        const forbiddenBatch = await wfLib.InvokeTool('batch', { expectedRevisionHash: summaryData.revisionHash, operations: [] }, draftJson);
        expect(forbiddenBatch.success).toBe(false);
    });

    it('fails closed on missing protected leaf registration and cyclic metadata chains', async () => {
        const gas = GovernedArtifactService.Instance;

        setArtifactTypes([
            { ID: JSON_ID, Name: 'JSON', ParentID: null, ToolLibraryClass: 'JSONToolLibrary' },
            { ID: DIAGRAM_ID, Name: 'Diagram', ParentID: JSON_ID, ToolLibraryClass: 'MissingDiagramLibrary' },
        ]);
        const missingLeaf = gas.ResolveLibrary('Diagram');
        expect(missingLeaf.GetToolList()).toEqual([]);
        expect((await missingLeaf.InvokeTool('json_path', { path: '' }, '{}')).success).toBe(false);

        setArtifactTypes([
            { ID: DIAGRAM_ID, Name: 'Diagram', ParentID: WORKFLOW_ID, ToolLibraryClass: 'DiagramToolLibrary' },
            { ID: WORKFLOW_ID, Name: 'Workflow', ParentID: DIAGRAM_ID, ToolLibraryClass: 'WorkflowToolLibrary' },
        ]);
        const cyclic = gas.ResolveLibrary('Workflow');
        expect(cyclic.GetToolList()).toEqual([]);
        expect((await cyclic.InvokeTool('get_workflow', {}, '{}')).success).toBe(false);
    });

    it('builds valid empty v2 initial Diagram content and refuses generic blank Workflow creation', () => {
        const gas = GovernedArtifactService.Instance;
        expect(gas.NormalizeArtifactTypeName('diagram')).toBe('Diagram');
        expect(gas.NormalizeArtifactTypeName('workflow')).toBe('Workflow');

        const initial = gas.BuildInitialContent('Diagram', 'ICF Cup Bracket');
        expect(initial.mimeType).toBe('application/vnd.mj.diagram+json');
        const parsed = JSON.parse(initial.content) as { SchemaVersion: number; Title: string; Pages: unknown[]; Layers: unknown[] };
        expect(parsed.SchemaVersion).toBe(2);
        expect(parsed.Title).toBe('ICF Cup Bracket');
        expect(parsed.Pages).toHaveLength(1);
        expect(parsed.Layers).toHaveLength(1);

        expect(() => gas.BuildInitialContent('Workflow', 'Bypass')).toThrow(/create_workflow_draft/i);
    });

    it('enforces Workflow Agent Manager permission matrix in ArtifactToolManager', async () => {
        const draft = CreateWorkflowDraft({ Name: 'ICF Board Motion' });
        draft.StepsByID['intake'] = { Name: 'Motion Intake', StepType: 'Human', StartingStep: true };
        const draftJson = JSON.stringify(draft);

        const nonManager = new ArtifactToolManager();
        nonManager.Initialize(
            [{ name: 'ICF Board Motion', typeName: 'Workflow', content: draftJson }],
            {
                contextUser: { ID: 'u-1', Name: 'Claire Dubois' } as UserInfo,
                provider: {} as IMetadataProvider,
                agentName: 'Sage',
            },
        );
        const deniedVisual = await nonManager.ExecuteSingleToolCall({
            artifactId: 'A',
            tool: 'set_visual_geometry',
            input: { ExpectedRevision: 0, StepID: 'intake', Position: { X: 120, Y: 160 } },
        });
        expect(deniedVisual.result.success).toBe(false);

        const allowedRead = await nonManager.ExecuteSingleToolCall({
            artifactId: 'A',
            tool: 'get_diagram_summary',
            input: {},
        });
        expect(allowedRead.result.success, allowedRead.result.errorMessage).toBe(true);

        const manager = new ArtifactToolManager();
        manager.Initialize(
            [{ name: 'ICF Board Motion', typeName: 'Workflow', content: draftJson }],
            {
                contextUser: { ID: 'u-1', Name: 'Claire Dubois' } as UserInfo,
                provider: {} as IMetadataProvider,
                agentId: AGENT_MANAGER_METADATA_ID,
                agentName: 'Agent Manager',
            },
        );
        const allowedVisual = await manager.ExecuteSingleToolCall({
            artifactId: 'A',
            tool: 'set_visual_geometry',
            input: { ExpectedRevision: 0, StepID: 'intake', Position: { X: 120, Y: 160 } },
        });
        expect(allowedVisual.result.success, allowedVisual.result.errorMessage).toBe(true);
    });

    it('verifies trusted AgentID via MJ: AI Agent Runs on GovernedArtifactService Workflow routes and refuses missing/wrong IDs (F-4)', async () => {
        const gas = GovernedArtifactService.Instance;
        const wfArtifactId = '77777777-7777-4777-8777-777777777777';
        const managerRunId = '88888888-8888-4888-8888-888888888888';
        const spoofedRunId = '99999999-9999-4999-8999-999999999999';
        const draft = CreateWorkflowDraft({ Name: 'ICF Sponsorship Flow' });
        draft.StepsByID['qualify'] = { Name: 'Qualification', StepType: 'Human', StartingStep: true };
        const draftJson = JSON.stringify(draft);

        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
            CanRead: true,
            CanEdit: true,
            CanShare: false,
            CanDelete: false,
            IsOwner: true,
        });

        let savedContent = '';
        const makeMockProvider = (runAgentMap: Record<string, string>): IMetadataProvider =>
            ({
                RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
                    if (params.EntityName === 'MJ: Artifacts') {
                        return {
                            Success: true,
                            Results: [{ ID: wfArtifactId, Name: 'ICF Sponsorship Flow', TypeID: WORKFLOW_ID, Type: 'Workflow', UserID: 'u-1' }],
                        };
                    }
                    if (params.EntityName === 'MJ: Artifact Versions') {
                        return {
                            Success: true,
                            Results: [{ ID: 'v-1', VersionNumber: 1, ContentMode: 'Text', Content: draftJson, Configuration: null }],
                        };
                    }
                    if (params.EntityName === 'MJ: AI Agent Runs') {
                        const matched = Object.entries(runAgentMap).find(([runId]) => params.ExtraFilter?.includes(runId));
                        return {
                            Success: true,
                            Results: matched ? [{ ID: matched[0], AgentID: matched[1] }] : [],
                        };
                    }
                    return { Success: true, Results: [] };
                }),
                GetEntityObject: vi.fn(async () => ({
                    ID: 'v-2',
                    NewRecord: vi.fn(),
                    Save: vi.fn(async function (this: { Content?: string }) {
                        savedContent = this.Content ?? '';
                        return true;
                    }),
                    Delete: vi.fn().mockResolvedValue(true),
                })),
            }) as unknown as IMetadataProvider;

        const claire = { ID: 'u-1', Name: 'Claire Dubois' } as UserInfo;
        const provider = makeMockProvider({
            [managerRunId]: AGENT_MANAGER_METADATA_ID,
            [spoofedRunId]: '12345678-1234-4123-8123-1234567890ab',
        });

        // Missing both agentId and agentRunId -> refused even when agentName is 'Agent Manager'
        const missingId = await gas.MutateGovernedArtifact({
            provider,
            contextUser: claire,
            artifactId: wfArtifactId,
            tool: 'set_visual_geometry',
            input: { ExpectedRevision: 0, StepID: 'qualify', Position: { X: 160, Y: 120 } },
            agentName: 'Agent Manager',
        });
        expect(missingId.success).toBe(false);
        expect(missingId.errorMessage).toMatch(/Agent Manager agent ID/i);

        // Spoofed run whose AgentID is NOT Agent Manager -> refused
        const wrongRunAgent = await gas.MutateGovernedArtifact({
            provider,
            contextUser: claire,
            artifactId: wfArtifactId,
            tool: 'set_visual_geometry',
            input: { ExpectedRevision: 0, StepID: 'qualify', Position: { X: 160, Y: 120 } },
            agentName: 'Agent Manager',
            agentRunId: spoofedRunId,
        });
        expect(wrongRunAgent.success).toBe(false);
        expect(wrongRunAgent.errorMessage).toMatch(/Agent Manager agent ID/i);

        // Trusted run bound to Agent Manager metadata ID (the governed Action route) -> succeeds
        const trustedRun = await gas.MutateGovernedArtifact({
            provider,
            contextUser: claire,
            artifactId: wfArtifactId,
            tool: 'set_visual_geometry',
            input: { ExpectedRevision: 0, StepID: 'qualify', Position: { X: 160, Y: 120 } },
            agentName: 'Agent Manager',
            agentRunId: managerRunId,
        });
        expect(trustedRun.success, trustedRun.errorMessage).toBe(true);
        const savedDraft = JSON.parse(savedContent) as WorkflowDraftWithVisuals;
        expect(savedDraft.VisualNodesByID?.qualify?.Position).toEqual({ X: 160, Y: 120 });
    });

    it('allows read-only users with thread rights to add and reply to comments via MutateGovernedArtifact while refusing edits and Inspect writes (F-13)', async () => {
        const gas = GovernedArtifactService.Instance;
        const diagArtifactId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
        const threadId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
        const diagramJson = SerializeDiagramJson(
            NormalizeDiagramDocument({
                SchemaVersion: DIAGRAM_SCHEMA_VERSION,
                ID: 'icf-review-doc',
                Title: 'ICF Judging Notes',
                Direction: 'vertical',
                DefaultRouting: 'orthogonal',
                Pages: [{ ID: 'page-1', Name: 'Main', Order: 0 }],
                Layers: [{ ID: 'layer-1', PageID: 'page-1', Name: 'Default', Order: 0, Visible: true, Locked: false }],
                Nodes: [{ ID: 'n1', Kind: 'process', Label: 'Intake', Position: { X: 40, Y: 40 }, Size: { Width: 160, Height: 60 }, Ports: [], PageID: 'page-1', LayerID: 'layer-1' }],
                Edges: [],
                Groups: [],
                Annotations: [],
            }),
            false,
        );

        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
            CanRead: true,
            CanEdit: false,
            CanShare: false,
            CanDelete: false,
            IsOwner: false,
        });
        vi.spyOn(ConversationEngine.Instance, 'CreateAnchoredConversation').mockResolvedValue({
            Conversation: { ID: threadId } as never,
            InitialDetail: { ID: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' } as never,
        });
        vi.spyOn(ConversationEngine.Instance, 'LoadAnchoredConversations').mockResolvedValue([
            { ID: threadId, UserID: 'reader-1', IsResolved: false } as never,
        ]);

        const readerProvider = {
            EntityByName: vi.fn((name: string) => (name === 'MJ: Artifacts' ? { ID: 'ent-artifacts' } : undefined)),
            RunView: vi.fn(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: Artifacts') {
                    return {
                        Success: true,
                        Results: [{ ID: diagArtifactId, Name: 'ICF Judging Notes', TypeID: DIAGRAM_ID, Type: 'Diagram', UserID: 'owner-1' }],
                    };
                }
                if (params.EntityName === 'MJ: Artifact Versions') {
                    return {
                        Success: true,
                        Results: [{ ID: 'v-1', VersionNumber: 1, ContentMode: 'Text', Content: diagramJson, Configuration: null }],
                    };
                }
                return { Success: true, Results: [] };
            }),
            GetEntityObject: vi.fn(async () => ({
                ID: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
                NewRecord: vi.fn(),
                Save: vi.fn().mockResolvedValue(true),
            })),
        } as unknown as IMetadataProvider;

        const readerUser = { ID: 'reader-1', Name: 'ICF Reviewer' } as UserInfo;

        // Inspect refuses Mutates=true add_comment
        const inspectBlocked = await gas.InspectGovernedArtifact({
            provider: readerProvider,
            contextUser: readerUser,
            artifactId: diagArtifactId,
            tool: 'add_comment',
            input: { anchor: { domain: 'diagram', pageId: 'page-1', elementKind: 'node', elementId: 'n1' }, body: 'Review note' },
        });
        expect(inspectBlocked.success).toBe(false);

        // Mutate authorizes add_comment and reply_comment via typed Permission='comment' for CanRead user
        const addRes = await gas.MutateGovernedArtifact({
            provider: readerProvider,
            contextUser: readerUser,
            artifactId: diagArtifactId,
            tool: 'add_comment',
            input: { anchor: { domain: 'diagram', pageId: 'page-1', elementKind: 'node', elementId: 'n1' }, body: 'Check blind scoring rules.' },
        });
        expect(addRes.success, addRes.errorMessage).toBe(true);

        const replyRes = await gas.MutateGovernedArtifact({
            provider: readerProvider,
            contextUser: readerUser,
            artifactId: diagArtifactId,
            tool: 'reply_comment',
            input: { threadId, body: 'Confirmed blind rubric.' },
        });
        expect(replyRes.success, replyRes.errorMessage).toBe(true);

        // Edit tool remains strictly refused for read-only user
        const editBlocked = await gas.MutateGovernedArtifact({
            provider: readerProvider,
            contextUser: readerUser,
            artifactId: diagArtifactId,
            tool: 'add_node',
            input: { expectedRevisionHash: 'any', node: { Label: 'Unauthorized', Position: { X: 10, Y: 10 }, Size: { Width: 100, Height: 40 } } },
        });
        expect(editBlocked.success).toBe(false);
        expect(editBlocked.errorMessage).toMatch(/Permission denied/i);
    });

    it('rejects invalid Workflow visual inputs through GovernedArtifactService and keeps inherited Diagram reads/exports green after every visual tool (F-1)', async () => {
        const gas = GovernedArtifactService.Instance;
        const wfArtifactId = '71717171-7171-4717-8717-717171717171';
        const draft = CreateWorkflowDraft({ Name: 'ICF Visual Validation Flow' });
        draft.StepsByID['intake'] = { Name: 'Intake', StepType: 'Human', StartingStep: true };
        draft.StepsByID['jury'] = { Name: 'Jury', StepType: 'Human', StartingStep: false };
        draft.PathsByID['path-1'] = { OriginStepID: 'intake', DestinationStepID: 'jury', Priority: 1, Sequence: 1 };

        let currentDraftJson = JSON.stringify(draft);
        let currentVersionNumber = 1;

        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
            CanRead: true,
            CanEdit: true,
            CanShare: false,
            CanDelete: false,
            IsOwner: true,
        });

        const provider = {
            RunView: vi.fn(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: Artifacts') {
                    return {
                        Success: true,
                        Results: [{ ID: wfArtifactId, Name: 'ICF Visual Validation Flow', TypeID: WORKFLOW_ID, Type: 'Workflow', UserID: 'u-1' }],
                    };
                }
                if (params.EntityName === 'MJ: Artifact Versions') {
                    return {
                        Success: true,
                        Results: [{ ID: `v-${currentVersionNumber}`, VersionNumber: currentVersionNumber, ContentMode: 'Text', Content: currentDraftJson, Configuration: null }],
                    };
                }
                return { Success: true, Results: [] };
            }),
            GetEntityObject: vi.fn(async () => ({
                ID: `v-${currentVersionNumber + 1}`,
                Content: '',
                LatestResult: { CompleteMessage: '' },
                NewRecord: vi.fn(),
                Save: vi.fn(async function (this: { Content?: string; LatestResult: { CompleteMessage: string } }) {
                    if (!ParseWorkflowDraftContent(this.Content ?? '')) {
                        this.LatestResult.CompleteMessage = 'Invalid workflow draft content.';
                        return false;
                    }
                    currentDraftJson = this.Content ?? '';
                    currentVersionNumber += 1;
                    return true;
                }),
                Delete: vi.fn().mockResolvedValue(true),
            })),
        } as unknown as IMetadataProvider;

        const claire = { ID: 'u-1', Name: 'Claire Dubois' } as UserInfo;
        const baseCall = {
            provider,
            contextUser: claire,
            artifactId: wfArtifactId,
            agentId: AGENT_MANAGER_METADATA_ID,
            agentName: 'Agent Manager',
        };

        // Invalid Shape ('rectangle', 'diamond') and invalid Routing ('zigzag') and AccentToken must be refused before Save
        for (const bad of [
            { tool: 'set_visual_geometry', input: { ExpectedRevision: 0, StepID: 'intake', Shape: 'rectangle' } },
            { tool: 'set_visual_geometry', input: { ExpectedRevision: 0, StepID: 'intake', Shape: 'diamond' } },
            { tool: 'set_visual_geometry', input: { ExpectedRevision: 0, StepID: 'intake', AccentToken: 'not-a-color!' } },
            { tool: 'set_visual_edge', input: { ExpectedRevision: 0, PathID: 'path-1', Routing: 'zigzag' } },
            { tool: 'set_visual_edge', input: { ExpectedRevision: 0, PathID: 'path-1', Routing: 'bezier' } },
            { tool: 'set_visual_edge', input: { ExpectedRevision: 0, PathID: 'path-1', LabelPlacement: 'offside' } },
        ]) {
            const refused = await gas.MutateGovernedArtifact({ ...baseCall, tool: bad.tool, input: bad.input });
            expect(refused.success, `Expected ${bad.tool} ${JSON.stringify(bad.input)} to fail`).toBe(false);
        }
        expect(currentVersionNumber).toBe(1);

        // Apply every visual tool in sequence and assert inherited Diagram reads/validation/export succeed after EACH one
        const visualSequence: Array<{ tool: string; input: Record<string, unknown> }> = [
            {
                tool: 'upsert_visual_group',
                input: {
                    ExpectedRevision: 0,
                    GroupID: 'phase-intake',
                    Group: { Kind: 'swimlane', Label: 'Intake Lane', Position: { X: 40, Y: 40 }, Size: { Width: 360, Height: 240 }, Orientation: 'horizontal', AccentToken: 'var(--mj-brand-primary)' },
                },
            },
            {
                tool: 'set_visual_geometry',
                input: { ExpectedRevision: 1, StepID: 'intake', Position: { X: 80, Y: 80 }, Size: { Width: 240, Height: 88 }, GroupID: 'phase-intake', Shape: 'decision', AccentToken: 'var(--mj-status-info)' },
            },
            {
                tool: 'set_visual_edge',
                input: { ExpectedRevision: 2, PathID: 'path-1', Routing: 'curved', LabelPlacement: 'center', Waypoints: [{ X: 200, Y: 168 }] },
            },
            {
                tool: 'upsert_visual_annotation',
                input: {
                    ExpectedRevision: 3,
                    AnnotationID: 'note-rubric',
                    Annotation: { Kind: 'sticky', Text: 'ICF blind scoring note', Position: { X: 420, Y: 80 }, Size: { Width: 180, Height: 80 } },
                },
            },
            { tool: 'layout_workflow', input: { ExpectedRevision: 4, Direction: 'LR' } },
            { tool: 'apply_workflow_theme', input: { ExpectedRevision: 5, Appearance: 'light', PresetID: 'icf-clean' } },
            { tool: 'import_flowchart', input: { ExpectedRevision: 6, Format: 'mermaid', Source: 'flowchart TD\nA[Start] --> B[End]' } },
            { tool: 'remove_visual_annotation', input: { ExpectedRevision: 7, AnnotationID: 'note-rubric' } },
            { tool: 'remove_visual_group', input: { ExpectedRevision: 8, GroupID: 'phase-intake' } },
        ];

        for (const step of visualSequence) {
            const mutated = await gas.MutateGovernedArtifact({ ...baseCall, tool: step.tool, input: step.input as never });
            expect(mutated.success, `${step.tool} failed: ${mutated.errorMessage ?? ''}`).toBe(true);

            for (const readCheck of [
                { tool: 'get_diagram_summary', input: {} },
                { tool: 'validate_diagram', input: {} },
                { tool: 'export_diagram', input: { format: 'svg' } },
            ]) {
                const inspected = await gas.InspectGovernedArtifact({
                    provider,
                    contextUser: claire,
                    artifactId: wfArtifactId,
                    tool: readCheck.tool,
                    input: readCheck.input,
                });
                expect(inspected.success, `${readCheck.tool} after ${step.tool} failed: ${inspected.errorMessage ?? ''}`).toBe(true);
            }
        }
    });

    it('denies read-only propose_suggestion and rolls back in-memory suggestion store on persistence failure so editors see zero leaked suggestions (F-2)', async () => {
        ClearStoredArtifactSuggestions();
        const gas = GovernedArtifactService.Instance;
        const diagArtifactId = 'efefefef-efef-4efe-8efe-efefefefefef';
        const diagramDoc = NormalizeDiagramDocument({
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-proposal-guard',
            Title: 'ICF Proposal Guard',
            Direction: 'vertical',
            DefaultRouting: 'orthogonal',
            Pages: [{ ID: 'page-1', Name: 'Main', Order: 0 }],
            Layers: [{ ID: 'layer-1', PageID: 'page-1', Name: 'Default', Order: 0, Visible: true, Locked: false }],
            Nodes: [{ ID: 'n1', Kind: 'process', Label: 'Original Label', Position: { X: 40, Y: 40 }, Size: { Width: 160, Height: 60 }, Ports: [], PageID: 'page-1', LayerID: 'layer-1' }],
            Edges: [],
            Groups: [],
            Annotations: [],
        });
        const diagramJson = SerializeDiagramJson(diagramDoc, false);
        const diagramRevisionHash = ComputeDiagramRevision(diagramDoc);

        const readerUser = { ID: 'reader-u1', Name: 'ICF Reader' } as UserInfo;
        const editorUser = { ID: 'editor-u2', Name: 'Claire Dubois' } as UserInfo;

        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockImplementation(async (_provider, _artifactId, user) => ({
            CanRead: true,
            CanEdit: user.ID === editorUser.ID,
            CanShare: false,
            CanDelete: false,
            IsOwner: user.ID === editorUser.ID,
        }));

        let forceSaveFailure = false;
        const saveMock = vi.fn(async function (this: { UserID?: string; LatestResult: { CompleteMessage: string } }) {
            // Mirrors MJArtifactVersionEntityServer.Save requiring CanEdit
            if (this.UserID !== editorUser.ID) {
                this.LatestResult.CompleteMessage = 'Permission denied: CanEdit required to save artifact version.';
                return false;
            }
            if (forceSaveFailure) {
                this.LatestResult.CompleteMessage = 'Simulated persistence failure';
                return false;
            }
            return true;
        });

        const provider = {
            RunView: vi.fn(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: Artifacts') {
                    return {
                        Success: true,
                        Results: [{ ID: diagArtifactId, Name: 'ICF Proposal Guard', TypeID: DIAGRAM_ID, Type: 'Diagram', UserID: editorUser.ID }],
                    };
                }
                if (params.EntityName === 'MJ: Artifact Versions') {
                    return {
                        Success: true,
                        Results: [{ ID: 'v-1', VersionNumber: 1, ContentMode: 'Text', Content: diagramJson, Configuration: null }],
                    };
                }
                return { Success: true, Results: [] };
            }),
            GetEntityObject: vi.fn(async () => ({
                ID: 'v-2',
                UserID: '',
                LatestResult: { CompleteMessage: '' },
                NewRecord: vi.fn(),
                Save: saveMock,
                Delete: vi.fn().mockResolvedValue(true),
            })),
        } as unknown as IMetadataProvider;

        const proposalInput = {
            anchor: { domain: 'diagram', pageId: 'page-1', elementKind: 'node', elementId: 'n1' },
            originalSlice: 'Original Label',
            proposedReplacement: 'Tampered Label',
            rationale: 'Attempt unauthorized proposal',
            expectedRevisionHash: diagramRevisionHash,
        };

        // 1. Reader proposes via MutateGovernedArtifact -> refused; editor lists 0 suggestions
        const readerMutateRes = await gas.MutateGovernedArtifact({
            provider,
            contextUser: readerUser,
            artifactId: diagArtifactId,
            tool: 'propose_suggestion',
            input: proposalInput,
        });
        expect(readerMutateRes.success).toBe(false);
        expect(readerMutateRes.errorMessage).toMatch(/Permission denied/i);
        expect(saveMock).not.toHaveBeenCalled();

        const editorListAfterReader = await gas.InspectGovernedArtifact({
            provider,
            contextUser: editorUser,
            artifactId: diagArtifactId,
            tool: 'list_suggestions',
            input: {},
        });
        expect(editorListAfterReader.success).toBe(true);
        expect((editorListAfterReader.data as { suggestions: unknown[]; count: number }).count).toBe(0);
        expect((editorListAfterReader.data as { suggestions: unknown[] }).suggestions).toEqual([]);

        // 2. Reader proposes via ArtifactToolManager -> refused; editor still lists 0 suggestions
        const readerAtm = new ArtifactToolManager();
        readerAtm.Initialize(
            [{ artifactId: diagArtifactId, name: 'ICF Proposal Guard', typeName: 'Diagram', content: diagramJson }],
            { contextUser: readerUser, provider },
        );
        const atmReaderRes = await readerAtm.ExecuteSingleToolCall({
            artifactId: 'A',
            tool: 'propose_suggestion',
            input: proposalInput,
        });
        expect(atmReaderRes.result.success).toBe(false);
        expect(atmReaderRes.result.errorMessage).toMatch(/Permission denied/i);

        const editorListAfterAtmReader = await gas.InspectGovernedArtifact({
            provider,
            contextUser: editorUser,
            artifactId: diagArtifactId,
            tool: 'list_suggestions',
            input: {},
        });
        expect((editorListAfterAtmReader.data as { count: number }).count).toBe(0);

        // 3. Editor proposes when DB Save() fails -> call fails AND in-memory store rolls back to 0 suggestions
        forceSaveFailure = true;
        const failedEditorGas = await gas.MutateGovernedArtifact({
            provider,
            contextUser: editorUser,
            artifactId: diagArtifactId,
            tool: 'propose_suggestion',
            input: proposalInput,
        });
        expect(failedEditorGas.success).toBe(false);
        expect(failedEditorGas.errorMessage).toMatch(/Simulated persistence failure/i);

        const listAfterGasSaveFail = await gas.InspectGovernedArtifact({
            provider,
            contextUser: editorUser,
            artifactId: diagArtifactId,
            tool: 'list_suggestions',
            input: {},
        });
        expect((listAfterGasSaveFail.data as { count: number }).count).toBe(0);

        // Same persistence failure rollback through ArtifactToolManager
        const editorAtm = new ArtifactToolManager();
        editorAtm.Initialize(
            [{ artifactId: diagArtifactId, name: 'ICF Proposal Guard', typeName: 'Diagram', content: diagramJson }],
            { contextUser: editorUser, provider },
        );
        const failedEditorAtm = await editorAtm.ExecuteSingleToolCall({
            artifactId: 'A',
            tool: 'propose_suggestion',
            input: proposalInput,
        });
        expect(failedEditorAtm.result.success).toBe(false);

        const listAfterAtmSaveFail = await gas.InspectGovernedArtifact({
            provider,
            contextUser: editorUser,
            artifactId: diagArtifactId,
            tool: 'list_suggestions',
            input: {},
        });
        expect((listAfterAtmSaveFail.data as { count: number }).count).toBe(0);
    });
});
