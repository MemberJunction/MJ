import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    ComputeDiagramRevision,
    DIAGRAM_SCHEMA_VERSION,
    NormalizeDiagramDocument,
    SerializeDiagramJson,
    type DiagramDocument,
} from '@memberjunction/diagram-core';
import { DiagramToolLibrary } from '../artifact-tools/DiagramToolLibrary';
import type { ArtifactToolExecutionContext } from '@memberjunction/ai-core-plus';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { ArtifactPermissionEngine, BrandKitEngine } from '@memberjunction/core-entities';

function makeIcfDiagram(): { content: string; revisionHash: string } {
    const doc: DiagramDocument = NormalizeDiagramDocument({
        SchemaVersion: DIAGRAM_SCHEMA_VERSION,
        ID: 'icf-judging-flow',
        Title: 'ICF World Cheese Cup Judging',
        Direction: 'vertical',
        DefaultRouting: 'orthogonal',
        Pages: [{ ID: 'page-1', Name: 'Judging Pipeline', Order: 0 }],
        Layers: [
            { ID: 'layer-1', PageID: 'page-1', Name: 'Main', Order: 0, Visible: true, Locked: false },
            { ID: 'layer-locked', PageID: 'page-1', Name: 'Locked Reference', Order: 1, Visible: true, Locked: true },
        ],
        Nodes: [
            {
                ID: 'node-intake',
                Kind: 'start-end',
                Label: 'Flight Intake',
                Position: { X: 100, Y: 80 },
                Size: { Width: 200, Height: 64 },
                Ports: [],
                PageID: 'page-1',
                LayerID: 'layer-1',
            },
            {
                ID: 'node-locked',
                Kind: 'process',
                Label: 'ICF Rubric Anchor',
                Position: { X: 400, Y: 80 },
                Size: { Width: 200, Height: 64 },
                Ports: [],
                Locked: true,
                PageID: 'page-1',
                LayerID: 'layer-locked',
            },
        ],
        Edges: [],
        Groups: [],
        Annotations: [],
    });
    return {
        content: SerializeDiagramJson(doc, false),
        revisionHash: ComputeDiagramRevision(doc),
    };
}

const editorContext: ArtifactToolExecutionContext = {
    contextUser: { ID: '11111111-1111-4111-8111-111111111111', Name: 'Claire Dubois' } as UserInfo,
    actorUserId: '11111111-1111-4111-8111-111111111111',
    artifactId: '55555555-5555-4555-8555-555555555555',
    isEditor: true,
};

describe('DiagramToolLibrary native reads, CRUD, layout, and atomic batch (§4.2, PR1-S31)', () => {
    const library = new DiagramToolLibrary();
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('summarizes, lists, fetches, and validates native Diagram elements', async () => {
        const { content, revisionHash } = makeIcfDiagram();

        const summary = await library.InvokeTool('get_diagram_summary', {}, content, editorContext);
        expect(summary.success).toBe(true);
        expect(summary.data).toMatchObject({
            id: 'icf-judging-flow',
            title: 'ICF World Cheese Cup Judging',
            counts: { nodes: 2, edges: 0, groups: 0, annotations: 0, pages: 1, layers: 2 },
            revisionHash,
        });

        const listed = await library.InvokeTool('list_elements', { kinds: ['node'] }, content, editorContext);
        expect(listed.success).toBe(true);
        expect((listed.data as { nodes: unknown[] }).nodes).toHaveLength(2);

        const elem = await library.InvokeTool('get_element', { kind: 'node', id: 'node-intake' }, content, editorContext);
        expect(elem.success).toBe(true);
        expect((elem.data as { element: { Label: string } }).element.Label).toBe('Flight Intake');

        const validated = await library.InvokeTool('validate_diagram', {}, content, editorContext);
        expect(validated.success).toBe(true);
        expect((validated.data as { valid: boolean }).valid).toBe(true);
    });

    it('rejects missing expectedRevisionHash, stale hashes, and locked element mutations', async () => {
        const { content, revisionHash } = makeIcfDiagram();

        const missingRev = await library.InvokeTool(
            'add_node',
            { node: { Label: 'Tasting Review', Position: { X: 100, Y: 220 }, Size: { Width: 200, Height: 64 } } },
            content,
            editorContext,
        );
        expect(missingRev.success).toBe(false);
        expect(missingRev.errorMessage).toMatch(/expectedRevisionHash/i);

        const staleRev = await library.InvokeTool(
            'add_node',
            {
                expectedRevisionHash: 'stale-hash-0000',
                node: { Label: 'Tasting Review', Position: { X: 100, Y: 220 }, Size: { Width: 200, Height: 64 } },
            },
            content,
            editorContext,
        );
        expect(staleRev.success).toBe(false);
        expect((staleRev.data as { revisionHash: string }).revisionHash).toBe(revisionHash);

        const lockedEdit = await library.InvokeTool(
            'update_node',
            { expectedRevisionHash: revisionHash, id: 'node-locked', changes: { Label: 'Tampered' } },
            content,
            editorContext,
        );
        expect(lockedEdit.success).toBe(false);
        expect((lockedEdit.data as { code: string }).code).toBe('locked');
    });

    it('resolves temporary IDs in order inside an atomic batch and runs auto_layout TB/LR', async () => {
        const { content, revisionHash } = makeIcfDiagram();

        const batchRes = await library.InvokeTool(
            'batch',
            {
                expectedRevisionHash: revisionHash,
                operations: [
                    {
                        tool: 'add_node',
                        input: {
                            tempId: 'tmp-review',
                            node: { Label: 'Jury Review', Kind: 'decision', Position: { X: 100, Y: 220 }, Size: { Width: 200, Height: 80 } },
                        },
                    },
                    {
                        tool: 'add_node',
                        input: {
                            tempId: 'tmp-award',
                            node: { Label: 'Medal Draft', Kind: 'start-end', Position: { X: 100, Y: 380 }, Size: { Width: 200, Height: 64 } },
                        },
                    },
                    {
                        tool: 'add_edge',
                        input: {
                            edge: { SourceNodeID: 'node-intake', TargetNodeID: 'tmp-review', Label: 'Scored' },
                        },
                    },
                    {
                        tool: 'add_edge',
                        input: {
                            edge: { SourceNodeID: 'tmp-review', TargetNodeID: 'tmp-award', Label: 'Approved' },
                        },
                    },
                    {
                        tool: 'add_group',
                        input: {
                            group: { Kind: 'group', Label: 'ICF Adjudication', Position: { X: 60, Y: 180 }, Size: { Width: 300, Height: 280 } },
                            memberIds: ['tmp-review', 'tmp-award'],
                        },
                    },
                    {
                        tool: 'add_annotation',
                        input: {
                            annotation: { Kind: 'sticky', Text: 'Claire Dubois reviews final medal draft', Position: { X: 380, Y: 220 }, Size: { Width: 180, Height: 90 } },
                        },
                    },
                    {
                        tool: 'auto_layout',
                        input: { direction: 'LR' },
                    },
                ],
            },
            content,
            editorContext,
        );
        expect(batchRes.success, batchRes.errorMessage).toBe(true);
        const batchData = batchRes.data as {
            updatedContent: string;
            revisionHash: string;
            allocatedIds: Record<string, string>;
            operationsExecuted: number;
        };
        expect(batchData.operationsExecuted).toBe(7);
        expect(batchData.allocatedIds['tmp-review']).toBeTruthy();
        expect(batchData.allocatedIds['tmp-award']).toBeTruthy();
        expect(batchData.revisionHash).not.toBe(revisionHash);

        const summaryAfter = await library.InvokeTool('get_diagram_summary', {}, batchData.updatedContent, editorContext);
        expect(summaryAfter.data).toMatchObject({
            counts: { nodes: 4, edges: 2, groups: 1, annotations: 1, pages: 1, layers: 2 },
            revisionHash: batchData.revisionHash,
        });
    });

    it('rolls back completely and reports failedIndex with unchanged hash when a batch step fails', async () => {
        const { content, revisionHash } = makeIcfDiagram();

        const failedBatch = await library.InvokeTool(
            'batch',
            {
                expectedRevisionHash: revisionHash,
                operations: [
                    {
                        tool: 'add_node',
                        input: {
                            tempId: 'tmp-ok',
                            node: { Label: 'Valid Step', Position: { X: 100, Y: 240 }, Size: { Width: 180, Height: 64 } },
                        },
                    },
                    {
                        tool: 'update_node',
                        input: { id: 'node-locked', changes: { Label: 'Blocked' } },
                    },
                ],
            },
            content,
            editorContext,
        );
        expect(failedBatch.success).toBe(false);
        expect(failedBatch.data).toMatchObject({
            failedIndex: 1,
            revisionHash,
            code: 'locked',
        });

        // Forbids nested batch or review tools inside batch
        const nestedBatch = await library.InvokeTool(
            'batch',
            {
                expectedRevisionHash: revisionHash,
                operations: [{ tool: 'batch', input: { operations: [] } }],
            },
            content,
            editorContext,
        );
        expect(nestedBatch.success).toBe(false);
        expect((nestedBatch.data as { failedIndex: number }).failedIndex).toBe(0);
    });

    it('enforces reference-only card schemas on upsert_card', async () => {
        const { content, revisionHash } = makeIcfDiagram();

        const okCard = await library.InvokeTool(
            'upsert_card',
            {
                expectedRevisionHash: revisionHash,
                nodeId: 'node-intake',
                card: { Kind: 'EntityView', ViewID: 'view-icf-entries', EntityName: 'ICF: Competition Entries', Display: 'kpi' },
            },
            content,
            editorContext,
        );
        expect(okCard.success, okCard.errorMessage).toBe(true);

        const badCard = await library.InvokeTool(
            'upsert_card',
            {
                expectedRevisionHash: revisionHash,
                nodeId: 'node-intake',
                card: { Kind: 'EntityView', ViewID: 'view-1', EntityName: 'ICF: Entries', Display: 'kpi', CachedRows: [{ secret: 42 }] },
            },
            content,
            editorContext,
        );
        expect(badCard.success).toBe(false);
        expect(badCard.errorMessage).toMatch(/not allowed/i);
    });

    it('validates raw Card inputs on add_node, update_node, add_annotation, update_annotation, and batch against self-embed and unauthorized artifacts (F-9)', async () => {
        const { content, revisionHash } = makeIcfDiagram();
        const selfEmbedCard = { Kind: 'Artifact', ArtifactID: editorContext.artifactId!, Display: 'preview' };

        const addNodeSelf = await library.InvokeTool(
            'add_node',
            {
                expectedRevisionHash: revisionHash,
                node: { Label: 'Self Card', Kind: 'card', Position: { X: 100, Y: 220 }, Size: { Width: 200, Height: 64 }, Card: selfEmbedCard },
            },
            content,
            editorContext,
        );
        expect(addNodeSelf.success).toBe(false);
        expect(addNodeSelf.errorMessage).toMatch(/embed artifact .* inside itself/i);

        const updateNodeSelf = await library.InvokeTool(
            'update_node',
            {
                expectedRevisionHash: revisionHash,
                id: 'node-intake',
                changes: { Card: selfEmbedCard },
            },
            content,
            editorContext,
        );
        expect(updateNodeSelf.success).toBe(false);
        expect(updateNodeSelf.errorMessage).toMatch(/embed artifact .* inside itself/i);

        const addAnnSelf = await library.InvokeTool(
            'add_annotation',
            {
                expectedRevisionHash: revisionHash,
                annotation: { Kind: 'callout', Text: 'Linked Note', Position: { X: 100, Y: 220 }, Size: { Width: 180, Height: 80 }, Card: selfEmbedCard },
            },
            content,
            editorContext,
        );
        expect(addAnnSelf.success).toBe(false);
        expect(addAnnSelf.errorMessage).toMatch(/embed artifact .* inside itself/i);

        // Add a valid annotation first, then verify update_annotation rejects a self-embed card
        const addedAnn = await library.InvokeTool(
            'add_annotation',
            {
                expectedRevisionHash: revisionHash,
                tempId: 'tmp-ann-1',
                annotation: { Kind: 'callout', Text: 'Valid Note', Position: { X: 100, Y: 220 }, Size: { Width: 180, Height: 80 } },
            },
            content,
            editorContext,
        );
        expect(addedAnn.success, addedAnn.errorMessage).toBe(true);
        const annData = addedAnn.data as { updatedContent: string; revisionHash: string; allocatedIds?: Record<string, string>; changedIds?: string[] };
        const createdAnnId = annData.allocatedIds?.['tmp-ann-1'] ?? annData.changedIds?.[0] ?? '';
        expect(createdAnnId).toBeTruthy();
        const updateAnnSelf = await library.InvokeTool(
            'update_annotation',
            {
                expectedRevisionHash: annData.revisionHash,
                id: createdAnnId,
                changes: { Card: selfEmbedCard },
            },
            annData.updatedContent,
            editorContext,
        );
        expect(updateAnnSelf.success).toBe(false);
        expect(updateAnnSelf.errorMessage).toMatch(/embed artifact .* inside itself/i);

        // Unauthorized foreign artifact card is rejected inside batch via ValidateEmbeddedArtifactAccess
        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
            CanRead: false,
            CanEdit: false,
            CanShare: false,
            CanDelete: false,
            IsOwner: false,
        });
        const providerCtx: ArtifactToolExecutionContext = { ...editorContext, provider: {} as IMetadataProvider };
        const batchDenied = await library.InvokeTool(
            'batch',
            {
                expectedRevisionHash: revisionHash,
                operations: [
                    {
                        tool: 'add_node',
                        input: {
                            node: {
                                Label: 'Forbidden Embed',
                                Kind: 'card',
                                Position: { X: 120, Y: 260 },
                                Size: { Width: 200, Height: 64 },
                                Card: { Kind: 'Artifact', ArtifactID: '66666666-6666-4666-8666-666666666666', Display: 'link' },
                            },
                        },
                    },
                ],
            },
            content,
            providerCtx,
        );
        expect(batchDenied.success).toBe(false);
        expect(batchDenied.errorMessage).toMatch(/Access denied|do not have read permission/i);
    });

    it('refuses apply_brand_kit when provider is missing or BrandKitEngine cannot resolve the kit (Cycle 4 F-3)', async () => {
        const { content, revisionHash } = makeIcfDiagram();

        // Without provider -> refused rather than silently accepting unverified brandKitId
        const noProvider = await library.InvokeTool(
            'apply_brand_kit',
            { expectedRevisionHash: revisionHash, brandKitId: '99999999-9999-4999-8999-999999999999', appearance: 'light' },
            content,
            editorContext,
        );
        expect(noProvider.success).toBe(false);
        expect(noProvider.errorMessage).toMatch(/provider/i);

        // With provider when BrandKitEngine returns null -> refused
        vi.spyOn(BrandKitEngine.Instance, 'Config').mockResolvedValue();
        vi.spyOn(BrandKitEngine.Instance, 'ResolveBrandKit').mockResolvedValue(null);
        const missing = await library.InvokeTool(
            'apply_brand_kit',
            { expectedRevisionHash: revisionHash, brandKitId: '99999999-9999-4999-8999-999999999999', appearance: 'light' },
            content,
            { ...editorContext, provider: {} as IMetadataProvider },
        );
        expect(missing.success).toBe(false);
        expect(missing.errorMessage).toMatch(/not found|unpublished|not accessible/i);
    });
});
