import { describe, expect, it, vi } from 'vitest';
import type { WorkflowDraftDocument } from '@memberjunction/workflow-studio-core';
import {
    AGENT_MANAGER_AGENT_ID,
    AGENT_MANAGER_AGENT_NAME,
    AuthorizeArtifactToolInvocation,
    IsTrustedAgentManagerIdentity,
    ValidateArtifactToolCatalog,
    ValidateArtifactToolDefinition,
    type ArtifactToolAuthorizationContext,
    type ClassifiedArtifactToolDefinition,
} from '../artifact-tool-policy';
import {
    BuildImmutableArtifactDispatchTable,
    CreateWorkflowToDiagramLeafAdapter,
    DispatchArtifactToolFromTable,
    GetArtifactParentToolPolicy,
    type ArtifactTypeDispatchNode,
    type ClassifiedArtifactToolLibraryLike,
} from '../artifact-parent-policy';

const JSON_ID = '11111111-1111-1111-1111-111111111111';
const DIAGRAM_ID = '22222222-2222-2222-2222-222222222222';
const WORKFLOW_ID = 'F79C8599-A2F6-4AC4-B5CF-A58DB3FFD232';
const MARKETING_ID = '33333333-3333-3333-3333-333333333333';
const OTHER_CHILD_ID = '44444444-4444-4444-4444-444444444444';

function makeTool(
    name: string,
    mutates: boolean,
    permission: ClassifiedArtifactToolDefinition['Permission'],
): ClassifiedArtifactToolDefinition {
    return { name, description: name, inputSchema: {}, Mutates: mutates, Permission: permission };
}

function makeLib(
    tools: ClassifiedArtifactToolDefinition[],
    hashPrefix?: string,
    onInvoke?: (name: string, content: string | Buffer) => { success: boolean; data: object },
): ClassifiedArtifactToolLibraryLike {
    return {
        GetToolList: () => tools,
        InvokeTool: vi.fn(async (name, _input, content) =>
            onInvoke ? onInvoke(name, content) : { success: true, data: { tool: name, revisionHash: `${hashPrefix ?? 'lib'}-rev` } },
        ),
        ...(hashPrefix ? { ComputeRevisionHash: (c: string) => `${hashPrefix}:${c.length}` } : {}),
    };
}

function baseAuthContext(overrides: Partial<ArtifactToolAuthorizationContext> = {}): ArtifactToolAuthorizationContext {
    return {
        LeafTypeName: 'Diagram',
        Route: 'mutate',
        HasProvider: true,
        ActorUserID: 'user-icf-owner',
        CanRead: true,
        CanEdit: true,
        CanComment: true,
        CanPropose: true,
        CanResolveThread: true,
        CanCreateDraft: true,
        IsAgentRun: true,
        TrustedAgentID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        TrustedAgentName: 'Diagram Builder',
        ...overrides,
    };
}

describe('Artifact tool classification & authorization matrix (PR1-S33 / §4.1)', () => {
    it('validates Mutates boolean and Permission consistency and rejects contradictory or missing classifications', () => {
        expect(ValidateArtifactToolDefinition(makeTool('get_diagram_summary', false, 'read'))).toEqual([]);
        expect(ValidateArtifactToolDefinition(makeTool('add_node', true, 'edit'))).toEqual([]);
        expect(ValidateArtifactToolDefinition(makeTool('add_comment', true, 'comment'))).toEqual([]);
        expect(ValidateArtifactToolDefinition(makeTool('propose_suggestion', true, 'propose'))).toEqual([]);
        expect(ValidateArtifactToolDefinition(makeTool('resolve_comment', true, 'resolve-thread'))).toEqual([]);
        expect(ValidateArtifactToolDefinition(makeTool('create_workflow_draft', true, 'create-draft'))).toEqual([]);

        // Contradictory pairs fail
        expect(
            ValidateArtifactToolDefinition({ name: 'bad_read', description: '', inputSchema: {}, Mutates: true, Permission: 'read' }),
        ).toHaveLength(1);
        expect(
            ValidateArtifactToolDefinition({ name: 'bad_edit', description: '', inputSchema: {}, Mutates: false, Permission: 'edit' }),
        ).toHaveLength(1);
        // Missing Mutates fails
        expect(
            ValidateArtifactToolDefinition({ name: 'legacy_unclassified', description: '', inputSchema: {} }),
        ).toHaveLength(2);

        const dupCheck = ValidateArtifactToolCatalog([
            makeTool('get_full', false, 'read'),
            makeTool('get_full', false, 'read'),
        ]);
        expect(dupCheck.Valid).toBe(false);
        expect(dupCheck.Issues.some((i) => i.Code === 'duplicate-tool')).toBe(true);
    });

    it('enforces inspect-blocks-mutation, forged identity rejection, comment-only limits, and Agent Manager Workflow lock', () => {
        const editTool = makeTool('add_node', true, 'edit');
        const readTool = makeTool('get_diagram_summary', false, 'read');
        const commentTool = makeTool('add_comment', true, 'comment');
        const proposeTool = makeTool('propose_suggestion', true, 'propose');
        const wfVisualEdit = makeTool('set_visual_geometry', true, 'edit');

        // Unclassified / null fails closed
        expect(AuthorizeArtifactToolInvocation(null, baseAuthContext()).Code).toBe('unclassified-tool');

        // Inspect route blocks every mutating tool
        expect(AuthorizeArtifactToolInvocation(editTool, baseAuthContext({ Route: 'inspect' })).Code).toBe('inspect-blocks-mutation');
        expect(AuthorizeArtifactToolInvocation(commentTool, baseAuthContext({ Route: 'inspect' })).Code).toBe('inspect-blocks-mutation');
        expect(AuthorizeArtifactToolInvocation(readTool, baseAuthContext({ Route: 'inspect' })).Allowed).toBe(true);

        // Forged model identity input keys rejected
        expect(
            AuthorizeArtifactToolInvocation(editTool, baseAuthContext({ RawInputKeys: ['nodeId', 'agentName'] })).Code,
        ).toBe('forged-identity-input');

        // Comment-only user can comment & propose on Diagram, never edit
        const commentOnlyCtx = baseAuthContext({ CanEdit: false, CanComment: true, CanPropose: true });
        expect(AuthorizeArtifactToolInvocation(commentTool, commentOnlyCtx).Allowed).toBe(true);
        expect(AuthorizeArtifactToolInvocation(proposeTool, commentOnlyCtx).Allowed).toBe(true);
        expect(AuthorizeArtifactToolInvocation(editTool, commentOnlyCtx).Code).toBe('edit-denied');

        // Workflow agent edits and proposals require BOTH CanEdit AND exact authenticated Agent Manager ID + Name
        expect(IsTrustedAgentManagerIdentity(AGENT_MANAGER_AGENT_NAME, AGENT_MANAGER_AGENT_ID.toUpperCase())).toBe(true);
        expect(IsTrustedAgentManagerIdentity('Diagram Builder', AGENT_MANAGER_AGENT_ID)).toBe(false);
        expect(IsTrustedAgentManagerIdentity(AGENT_MANAGER_AGENT_NAME, '00000000-0000-0000-0000-000000000000')).toBe(false);

        const nonManagerWfCtx = baseAuthContext({
            LeafTypeName: 'Workflow',
            CanEdit: true,
            IsAgentRun: true,
            TrustedAgentName: 'Diagram Builder',
            TrustedAgentID: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
        });
        expect(AuthorizeArtifactToolInvocation(wfVisualEdit, nonManagerWfCtx).Code).toBe('workflow-requires-agent-manager');
        expect(AuthorizeArtifactToolInvocation(proposeTool, nonManagerWfCtx).Code).toBe('workflow-requires-agent-manager');

        const managerWfCtx = baseAuthContext({
            LeafTypeName: 'Workflow',
            CanEdit: true,
            IsAgentRun: true,
            TrustedAgentName: AGENT_MANAGER_AGENT_NAME,
            TrustedAgentID: AGENT_MANAGER_AGENT_ID.toUpperCase(),
        });
        expect(AuthorizeArtifactToolInvocation(wfVisualEdit, managerWfCtx).Allowed).toBe(true);
        expect(AuthorizeArtifactToolInvocation(proposeTool, managerWfCtx).Allowed).toBe(true);

        // Read-only Agent Manager still denied
        expect(
            AuthorizeArtifactToolInvocation(wfVisualEdit, { ...managerWfCtx, CanEdit: false }).Code,
        ).toBe('edit-denied');
    });
});

describe('Opt-in child→immediate-parent dispatch table & Workflow leaf adapter (PR1-S33 / §4.3)', () => {
    const jsonLib = makeLib(
        [
            makeTool('get_full', false, 'read'),
            makeTool('json_path', false, 'read'),
            makeTool('json_keys', false, 'read'),
            makeTool('json_search', false, 'read'),
            makeTool('json_iterate', false, 'read'),
            makeTool('json_mutate_secret', true, 'edit'),
        ],
        'json',
    );
    const diagramLib = makeLib(
        [
            makeTool('get_full', false, 'read'),
            makeTool('get_diagram_summary', false, 'read'),
            makeTool('list_elements', false, 'read'),
            makeTool('get_element', false, 'read'),
            makeTool('validate_diagram', false, 'read'),
            makeTool('export_diagram', false, 'read'),
            makeTool('add_node', true, 'edit'),
            makeTool('batch', true, 'edit'),
        ],
        'diagram',
    );
    const workflowLib = makeLib(
        [
            makeTool('get_workflow', false, 'read'),
            makeTool('set_visual_geometry', true, 'edit'),
        ],
        'workflow',
    );

    const catalog: ArtifactTypeDispatchNode[] = [
        { ID: JSON_ID, Name: 'JSON', ToolLibraryClass: 'JsonToolLibrary' },
        { ID: DIAGRAM_ID, Name: 'Diagram', ParentID: JSON_ID, ToolLibraryClass: 'DiagramToolLibrary' },
        { ID: WORKFLOW_ID, Name: 'Workflow', ParentID: DIAGRAM_ID, ToolLibraryClass: 'WorkflowToolLibrary' },
        { ID: MARKETING_ID, Name: 'Marketing Content', ParentID: JSON_ID, ToolLibraryClass: null },
        { ID: OTHER_CHILD_ID, Name: 'Unlisted Child', ParentID: JSON_ID, ToolLibraryClass: null },
    ];

    const libraries: Record<string, ClassifiedArtifactToolLibraryLike> = {
        JsonToolLibrary: jsonLib,
        DiagramToolLibrary: diagramLib,
        WorkflowToolLibrary: workflowLib,
    };

    it('exposes only explicitly opt-in immediate parent reads, blocks grandparent propagation, and keeps leaf hashing exclusive', () => {
        expect(GetArtifactParentToolPolicy('Unlisted Child')).toBeNull();

        // Diagram inherits only json_path/keys/search/iterate from JSON, keeps its own get_full & hash
        const diagramTable = BuildImmutableArtifactDispatchTable({
            LeafTypeID: DIAGRAM_ID,
            Catalog: catalog,
            ResolveLibraryByClass: (cls) => libraries[cls] ?? null,
        });
        expect(diagramTable.Valid).toBe(true);
        expect(diagramTable.Entries.get('get_full')?.Source).toBe('leaf');
        expect(diagramTable.Entries.get('json_path')?.Source).toBe('immediate-parent');
        expect(diagramTable.Entries.has('json_mutate_secret')).toBe(false);
        expect(diagramTable.ComputeLeafRevisionHash?.('abc')).toBe('diagram:3');

        // Workflow inherits ONLY 5 safe Diagram reads through adapter — ZERO json_* grandparent tools, ZERO Diagram writes, ZERO get_full
        const workflowTable = BuildImmutableArtifactDispatchTable({
            LeafTypeID: WORKFLOW_ID,
            Catalog: catalog,
            ResolveLibraryByClass: (cls) => libraries[cls] ?? null,
            ResolveParentAdapter: () => CreateWorkflowToDiagramLeafAdapter(),
        });
        expect(workflowTable.Valid).toBe(true);
        expect(workflowTable.Entries.has('get_diagram_summary')).toBe(true);
        expect(workflowTable.Entries.has('export_diagram')).toBe(true);
        expect(workflowTable.Entries.has('json_path')).toBe(false); // Zero grandparent propagation!
        expect(workflowTable.Entries.has('get_full')).toBe(false);
        expect(workflowTable.Entries.has('add_node')).toBe(false);
        expect(workflowTable.Entries.has('batch')).toBe(false);
        // Revision hashing belongs exclusively to Workflow leaf
        expect(workflowTable.ComputeLeafRevisionHash?.('draft')).toBe('workflow:5');

        // Marketing Content preserves JSON reads even without a leaf library; Unlisted Child gets zero inherited tools
        const mktTable = BuildImmutableArtifactDispatchTable({
            LeafTypeID: MARKETING_ID,
            Catalog: catalog,
            ResolveLibraryByClass: (cls) => libraries[cls] ?? null,
        });
        expect(mktTable.Valid).toBe(true);
        expect(mktTable.Entries.has('json_path')).toBe(true);
        expect(mktTable.ComputeLeafRevisionHash).toBeNull(); // No ancestor hash fallback!

        const unlistedTable = BuildImmutableArtifactDispatchTable({
            LeafTypeID: OTHER_CHILD_ID,
            Catalog: catalog,
            ResolveLibraryByClass: (cls) => libraries[cls] ?? null,
        });
        expect(unlistedTable.Valid).toBe(true);
        expect(unlistedTable.Entries.size).toBe(0);
    });

    it('projects Workflow drafts safely through WorkflowToDiagramLeafAdapter and maps results back to Workflow revision', async () => {
        let seenParentContent = '';
        const inspectingDiagramLib = makeLib(
            [makeTool('get_diagram_summary', false, 'read')],
            'diagram',
            (_name, content) => {
                seenParentContent = String(content);
                return { success: true, data: { revisionHash: 'diagram-hash-ignored', nodeCount: 1 } };
            },
        );
        const table = BuildImmutableArtifactDispatchTable({
            LeafTypeID: WORKFLOW_ID,
            Catalog: catalog,
            ResolveLibraryByClass: (cls) => (cls === 'DiagramToolLibrary' ? inspectingDiagramLib : libraries[cls] ?? null),
            ResolveParentAdapter: () => CreateWorkflowToDiagramLeafAdapter(),
        });
        expect(table.Valid).toBe(true);

        const draft: WorkflowDraftDocument = {
            Kind: 'Flow',
            SchemaVersion: 1,
            Revision: 7,
            Agent: { Name: 'ICF Standards Review', Status: 'Active' },
            StepsByID: {
                'step-1': {
                    Name: 'Intake Evidence',
                    StepType: 'Human',
                    StartingStep: true,
                    Status: 'Active',
                    ActionInputMapping: '{"secret":"DO_NOT_LEAK_MAPPING"}',
                },
            },
            PathsByID: {},
            ActionsByID: {},
            PromptsByID: {},
            SubAgentsByID: {},
            TriggersByID: {},
            Notifications: null,
            FixtureRefsByStepID: {},
            Base: {},
        };

        const result = await DispatchArtifactToolFromTable(table, 'get_diagram_summary', {}, JSON.stringify(draft));
        expect(result.success).toBe(true);
        expect((result.data as Record<string, unknown>)['revisionHash']).toBe('7');
        expect(seenParentContent).toContain('Intake Evidence');
        expect(seenParentContent).not.toContain('DO_NOT_LEAK_MAPPING');
    });

    it('fails closed on missing protected leaf libraries and metadata ParentID cycles', () => {
        const missingWorkflow = BuildImmutableArtifactDispatchTable({
            LeafTypeID: WORKFLOW_ID,
            Catalog: catalog,
            ResolveLibraryByClass: (cls) => (cls === 'WorkflowToolLibrary' ? null : libraries[cls] ?? null),
        });
        expect(missingWorkflow.Valid).toBe(false);
        expect(missingWorkflow.Entries.size).toBe(0);

        const cyclicCatalog: ArtifactTypeDispatchNode[] = [
            { ID: JSON_ID, Name: 'JSON', ParentID: WORKFLOW_ID, ToolLibraryClass: 'JsonToolLibrary' },
            { ID: DIAGRAM_ID, Name: 'Diagram', ParentID: JSON_ID, ToolLibraryClass: 'DiagramToolLibrary' },
            { ID: WORKFLOW_ID, Name: 'Workflow', ParentID: DIAGRAM_ID, ToolLibraryClass: 'WorkflowToolLibrary' },
        ];
        const cyclic = BuildImmutableArtifactDispatchTable({
            LeafTypeID: WORKFLOW_ID,
            Catalog: cyclicCatalog,
            ResolveLibraryByClass: (cls) => libraries[cls] ?? null,
            ResolveParentAdapter: () => CreateWorkflowToDiagramLeafAdapter(),
        });
        expect(cyclic.Valid).toBe(false);
        expect(cyclic.Errors.some((e) => e.includes('cycle'))).toBe(true);
    });
});
