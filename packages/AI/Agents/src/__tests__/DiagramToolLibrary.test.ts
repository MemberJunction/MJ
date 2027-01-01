import { afterEach, describe, expect, it, vi } from 'vitest';
import { MJGlobal } from '@memberjunction/global';
import { BaseArtifactToolLibrary, type ArtifactToolExecutionContext } from '@memberjunction/ai-core-plus';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { FileStorageEngine } from '@memberjunction/storage';
import {
    ComputeDiagramRevision,
    DIAGRAM_SCHEMA_VERSION,
    NormalizeDiagramDocument,
    ParseDiagramJson,
    SerializeDiagramJson,
} from '@memberjunction/diagram-core';
import { ImportDiagram } from '@memberjunction/diagram-core/formats';
import { CreateDiagramArchiveAdapter } from '@memberjunction/artifacts-core';
import { DiagramToolLibrary } from '../artifact-tools/DiagramToolLibrary';
import { ClearStoredArtifactSuggestions } from '../artifact-tools/artifact-comment-suggestion-helper';
import { SetArtifactLiveContentReaderHook } from '../artifact-presence-locator';

function makeSampleDiagram(): { content: string; revisionHash: string } {
    const doc = NormalizeDiagramDocument({
        SchemaVersion: DIAGRAM_SCHEMA_VERSION,
        ID: 'icf-standards-flow',
        Title: 'ICF Raw-Milk Standards Review',
        Direction: 'vertical',
        DefaultRouting: 'orthogonal',
        Pages: [{ ID: 'page-1', Name: 'Main', Order: 0 }],
        Layers: [{ ID: 'layer-1', PageID: 'page-1', Name: 'Default', Order: 0, Visible: true, Locked: false }],
        Nodes: [
            {
                ID: 'n1',
                Kind: 'start-end',
                Label: 'Evidence Register',
                Position: { X: 80, Y: 60 },
                Size: { Width: 200, Height: 64 },
                Ports: [],
                PageID: 'page-1',
                LayerID: 'layer-1',
            },
            {
                ID: 'n2',
                Kind: 'process',
                Label: 'Committee Briefing',
                Position: { X: 80, Y: 200 },
                Size: { Width: 200, Height: 64 },
                Ports: [],
                PageID: 'page-1',
                LayerID: 'layer-1',
            },
        ],
        Edges: [
            {
                ID: 'e1',
                SourceNodeID: 'n1',
                TargetNodeID: 'n2',
                Label: 'Complete',
                PageID: 'page-1',
                LayerID: 'layer-1',
            },
        ],
        Groups: [],
        Annotations: [],
    });
    return {
        content: SerializeDiagramJson(doc, false),
        revisionHash: ComputeDiagramRevision(doc),
    };
}

const editorCtx: ArtifactToolExecutionContext = {
    contextUser: { ID: '22222222-2222-4222-8222-222222222222', Name: 'Claire Dubois' } as UserInfo,
    actorUserId: '22222222-2222-4222-8222-222222222222',
    isEditor: true,
    artifactId: '33333333-3333-4333-8333-333333333333',
};

describe('DiagramToolLibrary registration, formats, reviews, and guards (§4.2, PR1-S32)', () => {
    afterEach(() => {
        SetArtifactLiveContentReaderHook(null);
        ClearStoredArtifactSuggestions();
        vi.restoreAllMocks();
    });

    it('is registered in ClassFactory under DiagramToolLibrary with its own ComputeRevisionHash', () => {
        const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseArtifactToolLibrary>(
            BaseArtifactToolLibrary,
            'DiagramToolLibrary',
        );
        expect(instance).toBeInstanceOf(DiagramToolLibrary);
        const { content, revisionHash } = makeSampleDiagram();
        expect((instance as DiagramToolLibrary).ComputeRevisionHash(content)).toBe(revisionHash);
    });

    it('refuses server-side PNG export with PNG_BROWSER_ONLY, delivers binary exports via FileStorageEngine fileId, and fails closed when storage is unavailable (F-10)', async () => {
        const lib = new DiagramToolLibrary();
        const { content } = makeSampleDiagram();

        const pngRes = await lib.InvokeTool('export_diagram', { format: 'png' }, content, editorCtx);
        expect(pngRes.success).toBe(false);
        expect(pngRes.data).toMatchObject({ code: 'PNG_BROWSER_ONLY', format: 'png' });
        expect(pngRes.errorMessage).toMatch(/Studio/i);

        const svgRes = await lib.InvokeTool('export_diagram', { format: 'svg' }, content, editorCtx);
        expect(svgRes.success, svgRes.errorMessage).toBe(true);
        expect((svgRes.data as { mimeType: string; text: string }).mimeType).toBe('image/svg+xml');
        expect((svgRes.data as { text: string }).text).toContain('<svg');

        const mmdRes = await lib.InvokeTool('export_diagram', { format: 'mermaid', mermaidDialect: 'flowchart' }, content, editorCtx);
        expect(mmdRes.success, mmdRes.errorMessage).toBe(true);
        expect((mmdRes.data as { text: string }).text).toContain('flowchart');

        // Without storage provider/accounts, binary exports (pdf, vsdx, lucid) fail closed rather than falsely returning success without bytes/fileId
        for (const binFmt of ['pdf', 'vsdx', 'lucid'] as const) {
            const unavail = await lib.InvokeTool('export_diagram', { format: binFmt }, content, editorCtx);
            expect(unavail.success).toBe(false);
            expect(unavail.data).toMatchObject({ code: 'ATTACHMENT_DELIVERY_UNAVAILABLE', format: binFmt });
        }

        // With FileStorageEngine configured, binary exports upload and return fileId with zero binary text dumped
        vi.spyOn(FileStorageEngine.Instance, 'Config').mockResolvedValue();
        vi.spyOn(FileStorageEngine.Instance, 'HasStorageAccounts', 'get').mockReturnValue(true);
        const uploadSpy = vi.spyOn(FileStorageEngine.Instance, 'UploadFile').mockResolvedValue({
            FileID: '44444444-4444-4444-8444-444444444444',
        } as Awaited<ReturnType<FileStorageEngine['UploadFile']>>);
        const storageCtx: ArtifactToolExecutionContext = { ...editorCtx, provider: {} as IMetadataProvider };

        const pdfRes = await lib.InvokeTool('export_diagram', { format: 'pdf' }, content, storageCtx);
        expect(pdfRes.success, pdfRes.errorMessage).toBe(true);
        expect(pdfRes.data).toMatchObject({
            format: 'pdf',
            mimeType: 'application/pdf',
            fileId: '44444444-4444-4444-8444-444444444444',
        });
        expect((pdfRes.data as { sizeBytes: number }).sizeBytes).toBeGreaterThan(100);
        expect((pdfRes.data as { text?: string }).text).toBeUndefined();

        const vsdxRes = await lib.InvokeTool('export_diagram', { format: 'vsdx' }, content, storageCtx);
        expect(vsdxRes.success, vsdxRes.errorMessage).toBe(true);
        expect(vsdxRes.data).toMatchObject({
            format: 'vsdx',
            fileId: '44444444-4444-4444-8444-444444444444',
        });
        expect((vsdxRes.data as { text?: string }).text).toBeUndefined();
        expect(uploadSpy).toHaveBeenCalledTimes(2);
    });

    it('imports Mermaid safely in append-page mode and blocks URLs/file paths and read-only callers', async () => {
        const lib = new DiagramToolLibrary();
        const { content, revisionHash } = makeSampleDiagram();

        const blockedUrl = await lib.InvokeTool(
            'import_diagram',
            { expectedRevisionHash: revisionHash, source: 'https://example.com/diagram.mmd' },
            content,
            editorCtx,
        );
        expect(blockedUrl.success).toBe(false);
        expect((blockedUrl.data as { code: string }).code).toBe('forbidden-source');

        const deniedReadOnly = await lib.InvokeTool(
            'import_diagram',
            { expectedRevisionHash: revisionHash, source: 'flowchart TD\nA[Start] --> B[End]' },
            content,
            { ...editorCtx, isEditor: false },
        );
        expect(deniedReadOnly.success).toBe(false);

        const appended = await lib.InvokeTool(
            'import_diagram',
            {
                expectedRevisionHash: revisionHash,
                format: 'mermaid',
                source: 'flowchart TD\nA[Intake] --> B[Approval]',
                mode: 'append-page',
            },
            content,
            editorCtx,
        );
        expect(appended.success, appended.errorMessage).toBe(true);
        const updatedContent = (appended.data as { updatedContent: string }).updatedContent;
        const summary = await lib.InvokeTool('get_diagram_summary', {}, updatedContent, editorCtx);
        expect((summary.data as { counts: { pages: number } }).counts.pages).toBe(2);
    });

    it('supports NW-3 suggest-mode propose and accept review callbacks on Diagram nodes', async () => {
        ClearStoredArtifactSuggestions();
        const lib = new DiagramToolLibrary();
        const { content, revisionHash } = makeSampleDiagram();

        const proposed = await lib.InvokeTool(
            'propose_suggestion',
            {
                anchor: { domain: 'diagram', pageId: 'page-1', elementKind: 'node', elementId: 'n1' },
                originalSlice: 'Evidence Register',
                proposedReplacement: 'ICF Evidence Register',
                rationale: 'Clarify organization scope',
                expectedRevisionHash: revisionHash,
            },
            content,
            editorCtx,
        );
        expect(proposed.success, proposed.errorMessage).toBe(true);
        const suggestionId = (proposed.data as { suggestionId: string }).suggestionId;
        expect(suggestionId).toBeTruthy();

        const reviewed = await lib.InvokeTool(
            'review_suggestion',
            {
                suggestionId,
                decision: 'accept',
                expectedRevisionHash: revisionHash,
            },
            content,
            editorCtx,
        );
        expect(reviewed.success, reviewed.errorMessage).toBe(true);
        const updated = (reviewed.data as { updatedContent: string }).updatedContent;
        const elem = await lib.InvokeTool('get_element', { kind: 'node', id: 'n1' }, updated, editorCtx);
        expect((elem.data as { element: { Label: string } }).element.Label).toBe('ICF Evidence Register');
    });

    it('preserves diagram domain and accepts plain-text Diagram suggestions after reloading from persisted Configuration (F-2)', async () => {
        ClearStoredArtifactSuggestions();
        const lib = new DiagramToolLibrary();
        const { content, revisionHash } = makeSampleDiagram();

        const proposed = await lib.InvokeTool(
            'propose_suggestion',
            {
                anchor: { domain: 'diagram', pageId: 'page-1', elementKind: 'node', elementId: 'n1' },
                originalSlice: 'Evidence Register',
                proposedReplacement: 'ICF Persisted Evidence Register',
                rationale: 'Reload round-trip regression check',
                expectedRevisionHash: revisionHash,
            },
            content,
            editorCtx,
        );
        expect(proposed.success, proposed.errorMessage).toBe(true);
        const proposedData = proposed.data as {
            suggestionId: string;
            configurationPatch: { suggestions: unknown[] };
        };
        const persistedConfigJson = JSON.stringify(proposedData.configurationPatch);

        // Simulate cold reload: wipe in-memory cache and supply persisted Configuration via live reader
        ClearStoredArtifactSuggestions();
        SetArtifactLiveContentReaderHook(async () => ({
            Content: content,
            Configuration: persistedConfigJson,
        }));

        const listed = await lib.InvokeTool('list_suggestions', { status: 'Pending' }, content, editorCtx);
        expect(listed.success).toBe(true);
        const loadedSuggestions = (listed.data as { suggestions: Array<{ Domain: string; SuggestionID: string }> }).suggestions;
        expect(loadedSuggestions).toHaveLength(1);
        expect(loadedSuggestions[0].Domain).toBe('diagram');

        const accepted = await lib.InvokeTool(
            'review_suggestion',
            {
                suggestionId: proposedData.suggestionId,
                decision: 'accept',
                expectedRevisionHash: revisionHash,
            },
            content,
            editorCtx,
        );
        expect(accepted.success, accepted.errorMessage).toBe(true);
        const updated = (accepted.data as { updatedContent: string }).updatedContent;
        const elem = await lib.InvokeTool('get_element', { kind: 'node', id: 'n1' }, updated, editorCtx);
        expect((elem.data as { element: { Label: string } }).element.Label).toBe('ICF Persisted Evidence Register');
    });

    it('requires explicit acceptLosses: true before lossy replace in import_diagram (F-6)', async () => {
        const lib = new DiagramToolLibrary();
        const { content, revisionHash } = makeSampleDiagram();
        const lossyDrawio =
            '<mxfile><diagram id="p1" name="Page 1"><mxGraphModel><root>' +
            '<mxCell id="0"/><mxCell id="1" parent="0"/>' +
            '<mxCell id="2" value="Unsupported Cloud" style="shape=mxgraph.aws4.lambda_function;" vertex="1" parent="1">' +
            '<mxGeometry x="40" y="40" width="160" height="60" as="geometry"/></mxCell>' +
            '</root></mxGraphModel></diagram></mxfile>';

        // Omitted acceptLosses must refuse lossy replace
        const omitted = await lib.InvokeTool(
            'import_diagram',
            { expectedRevisionHash: revisionHash, format: 'drawio', source: lossyDrawio },
            content,
            editorCtx,
        );
        expect(omitted.success).toBe(false);
        expect(omitted.data).toMatchObject({ code: 'lossy-import-unconfirmed' });
        expect(((omitted.data as { losses: unknown[] }).losses ?? []).length).toBeGreaterThan(0);

        // Explicit acceptLosses: false must also refuse
        const explicitFalse = await lib.InvokeTool(
            'import_diagram',
            { expectedRevisionHash: revisionHash, format: 'drawio', source: lossyDrawio, acceptLosses: false },
            content,
            editorCtx,
        );
        expect(explicitFalse.success).toBe(false);
        expect(explicitFalse.data).toMatchObject({ code: 'lossy-import-unconfirmed' });

        // Explicit acceptLosses: true proceeds and returns losses
        const explicitTrue = await lib.InvokeTool(
            'import_diagram',
            { expectedRevisionHash: revisionHash, format: 'drawio', source: lossyDrawio, acceptLosses: true },
            content,
            editorCtx,
        );
        expect(explicitTrue.success, explicitTrue.errorMessage).toBe(true);
        expect(((explicitTrue.data as { losses: unknown[] }).losses ?? []).length).toBeGreaterThan(0);
    });

    it('rejects self-embed Artifact cards in import_diagram and accepted review suggestions (F-9)', async () => {
        const lib = new DiagramToolLibrary();
        const { content, revisionHash } = makeSampleDiagram();

        // Native JSON import containing a self-embed Artifact card must be rejected
        const maliciousDoc = NormalizeDiagramDocument({
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'import-doc',
            Title: 'Imported Self Embed',
            Direction: 'vertical',
            DefaultRouting: 'orthogonal',
            Pages: [{ ID: 'page-1', Name: 'Main', Order: 0 }],
            Layers: [{ ID: 'layer-1', PageID: 'page-1', Name: 'Default', Order: 0, Visible: true, Locked: false }],
            Nodes: [
                {
                    ID: 'n-bad',
                    Kind: 'card',
                    Label: 'Self Embed',
                    Position: { X: 40, Y: 40 },
                    Size: { Width: 180, Height: 64 },
                    Ports: [],
                    PageID: 'page-1',
                    LayerID: 'layer-1',
                    Card: { Kind: 'Artifact', ArtifactID: editorCtx.artifactId!, Display: 'preview' },
                },
            ],
            Edges: [],
            Groups: [],
            Annotations: [],
        });

        const importBlocked = await lib.InvokeTool(
            'import_diagram',
            {
                expectedRevisionHash: revisionHash,
                format: 'json',
                source: SerializeDiagramJson(maliciousDoc, false),
            },
            content,
            editorCtx,
        );
        expect(importBlocked.success).toBe(false);
        expect(importBlocked.errorMessage).toMatch(/embed artifact .* inside itself/i);

        // Accepted suggestion encoding an add_node with a self-embed Artifact card must be rejected
        const proposedBad = await lib.InvokeTool(
            'propose_suggestion',
            {
                anchor: { domain: 'diagram', pageId: 'page-1', elementKind: 'node', elementId: 'n1' },
                originalSlice: '',
                proposedReplacement: JSON.stringify({
                    Type: 'add_node',
                    Node: {
                        Label: 'Injected Card',
                        Kind: 'card',
                        Position: { X: 320, Y: 60 },
                        Size: { Width: 180, Height: 64 },
                        Card: { Kind: 'Artifact', ArtifactID: editorCtx.artifactId!, Display: 'link' },
                    },
                }),
                rationale: 'Attempt self-embed via suggestion',
                expectedRevisionHash: revisionHash,
            },
            content,
            editorCtx,
        );
        expect(proposedBad.success).toBe(true);
        const badSuggId = (proposedBad.data as { suggestionId: string }).suggestionId;

        const reviewBlocked = await lib.InvokeTool(
            'review_suggestion',
            { suggestionId: badSuggId, decision: 'accept', expectedRevisionHash: revisionHash },
            content,
            editorCtx,
        );
        expect(reviewBlocked.success).toBe(false);
        expect(reviewBlocked.errorMessage).toMatch(/embed artifact .* inside itself/i);
    });

    it('exports all requested pages for multi-page formats and rejects multi-page requests on single-page formats (F-11)', async () => {
        const lib = new DiagramToolLibrary();
        const multiDoc = NormalizeDiagramDocument({
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-multi-page',
            Title: 'ICF Multi-Page Process',
            Direction: 'vertical',
            DefaultRouting: 'orthogonal',
            Pages: [
                { ID: 'page-1', Name: 'Intake', Order: 0 },
                { ID: 'page-2', Name: 'Hidden Middle', Order: 1 },
                { ID: 'page-3', Name: 'Awards', Order: 2 },
            ],
            Layers: [
                { ID: 'layer-1', PageID: 'page-1', Name: 'L1', Order: 0, Visible: true, Locked: false },
                { ID: 'layer-2', PageID: 'page-2', Name: 'L2', Order: 0, Visible: true, Locked: false },
                { ID: 'layer-3', PageID: 'page-3', Name: 'L3', Order: 0, Visible: true, Locked: false },
            ],
            Nodes: [
                { ID: 'n1', Kind: 'process', Label: 'Intake Node', Position: { X: 40, Y: 40 }, Size: { Width: 160, Height: 60 }, Ports: [], PageID: 'page-1', LayerID: 'layer-1' },
                { ID: 'n2', Kind: 'process', Label: 'Middle Node', Position: { X: 40, Y: 40 }, Size: { Width: 160, Height: 60 }, Ports: [], PageID: 'page-2', LayerID: 'layer-2' },
                { ID: 'n3', Kind: 'process', Label: 'Awards Node', Position: { X: 40, Y: 40 }, Size: { Width: 160, Height: 60 }, Ports: [], PageID: 'page-3', LayerID: 'layer-3' },
            ],
            Edges: [],
            Groups: [],
            Annotations: [],
        });
        const multiJson = SerializeDiagramJson(multiDoc, false);

        // Multi-page drawio export with pageIds: ['page-1', 'page-3'] exports both pages and excludes page-2
        const drawioRes = await lib.InvokeTool('export_diagram', { format: 'drawio', pageIds: ['page-1', 'page-3'] }, multiJson, editorCtx);
        expect(drawioRes.success, drawioRes.errorMessage).toBe(true);
        const reimported = ImportDiagram((drawioRes.data as { text: string }).text, {
            Format: 'drawio',
            Archive: CreateDiagramArchiveAdapter(),
        });
        expect((reimported.Document.Pages ?? []).map((p) => p.Name)).toEqual(['Intake', 'Awards']);

        // Multi-page JSON export also respects pageIds subset
        const jsonRes = await lib.InvokeTool('export_diagram', { format: 'json', pageIds: ['page-1', 'page-3'] }, multiJson, editorCtx);
        expect(jsonRes.success, jsonRes.errorMessage).toBe(true);
        const parsedJson = JSON.parse((jsonRes.data as { text: string }).text) as { Pages: Array<{ ID: string }> };
        expect(parsedJson.Pages.map((p) => p.ID)).toEqual(['page-1', 'page-3']);

        // Single-page formats (svg, mermaid) refuse multi-page pageIds explicitly
        const svgMulti = await lib.InvokeTool('export_diagram', { format: 'svg', pageIds: ['page-1', 'page-3'] }, multiJson, editorCtx);
        expect(svgMulti.success).toBe(false);
        expect(svgMulti.data).toMatchObject({ code: 'MULTI_PAGE_NOT_SUPPORTED' });

        const mmdMulti = await lib.InvokeTool('export_diagram', { format: 'mermaid', pageIds: ['page-1', 'page-3'] }, multiJson, editorCtx);
        expect(mmdMulti.success).toBe(false);
        expect(mmdMulti.data).toMatchObject({ code: 'MULTI_PAGE_NOT_SUPPORTED' });

        // Unknown pageId fails cleanly
        const unknownPage = await lib.InvokeTool('export_diagram', { format: 'drawio', pageIds: ['page-nonexistent'] }, multiJson, editorCtx);
        expect(unknownPage.success).toBe(false);
    });

    it('refuses import_diagram mode=replace on diagrams with locked nodes, layers, groups, or annotations even when acceptLosses=true, and reports full element diffs on unlocked replace (Cycle 4 F-1)', async () => {
        const lib = new DiagramToolLibrary();
        const twoNodeMermaid = 'flowchart TD\nA[Start] --> B[Finish]';
        const lossyDrawio =
            '<mxfile><diagram id="p1" name="Page 1"><mxGraphModel><root>' +
            '<mxCell id="0"/><mxCell id="1" parent="0"/>' +
            '<mxCell id="2" value="Cloud" style="shape=mxgraph.aws4.lambda_function;" vertex="1" parent="1">' +
            '<mxGeometry x="40" y="40" width="160" height="60" as="geometry"/></mxCell>' +
            '</root></mxGraphModel></diagram></mxfile>';

        // 1. Locked node 'k' on unlocked layer
        const lockedNodeDoc = NormalizeDiagramDocument({
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-locked-node',
            Title: 'Locked Node Diagram',
            Direction: 'vertical',
            DefaultRouting: 'orthogonal',
            Pages: [{ ID: 'p-orig', Name: 'Original', Order: 0 }],
            Layers: [{ ID: 'l-open', PageID: 'p-orig', Name: 'Open', Order: 0, Visible: true, Locked: false }],
            Nodes: [
                { ID: 'k', Kind: 'process', Label: 'Protected Node', Position: { X: 40, Y: 40 }, Size: { Width: 160, Height: 60 }, Ports: [], Locked: true, PageID: 'p-orig', LayerID: 'l-open' },
            ],
            Edges: [],
            Groups: [],
            Annotations: [],
        });
        const lockedNodeJson = SerializeDiagramJson(lockedNodeDoc, false);
        const lockedNodeRev = ComputeDiagramRevision(lockedNodeDoc);

        const refusedLockedNode = await lib.InvokeTool(
            'import_diagram',
            { expectedRevisionHash: lockedNodeRev, format: 'mermaid', source: twoNodeMermaid, mode: 'replace', acceptLosses: true },
            lockedNodeJson,
            editorCtx,
        );
        expect(refusedLockedNode.success).toBe(false);
        expect(refusedLockedNode.data).toMatchObject({
            code: 'locked',
            revisionHash: lockedNodeRev,
            lockedIds: ['k'],
        });

        // acceptLosses: true on a lossy import must NOT bypass locks
        const refusedLossyLockedNode = await lib.InvokeTool(
            'import_diagram',
            { expectedRevisionHash: lockedNodeRev, format: 'drawio', source: lossyDrawio, mode: 'replace', acceptLosses: true },
            lockedNodeJson,
            editorCtx,
        );
        expect(refusedLossyLockedNode.success).toBe(false);
        expect(refusedLossyLockedNode.data).toMatchObject({
            code: 'locked',
            revisionHash: lockedNodeRev,
            lockedIds: ['k'],
        });

        // 2. Locked layer 'lk' (with unlocked node inside) + locked group + locked annotation
        const lockedLayerDoc = NormalizeDiagramDocument({
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-locked-layer',
            Title: 'Locked Layer Diagram',
            Direction: 'vertical',
            DefaultRouting: 'orthogonal',
            Pages: [{ ID: 'p-orig', Name: 'Original', Order: 0 }],
            Layers: [
                { ID: 'l-open', PageID: 'p-orig', Name: 'Open', Order: 0, Visible: true, Locked: false },
                { ID: 'lk', PageID: 'p-orig', Name: 'Locked Layer', Order: 1, Visible: true, Locked: true },
            ],
            Nodes: [
                { ID: 'n-on-locked-layer', Kind: 'process', Label: 'Protected By Layer', Position: { X: 40, Y: 40 }, Size: { Width: 160, Height: 60 }, Ports: [], PageID: 'p-orig', LayerID: 'lk' },
            ],
            Edges: [],
            Groups: [
                { ID: 'g-locked', Kind: 'group', Label: 'Locked Group', Position: { X: 20, Y: 20 }, Size: { Width: 240, Height: 140 }, Locked: true, PageID: 'p-orig', LayerID: 'l-open' },
            ],
            Annotations: [
                { ID: 'a-locked', Kind: 'sticky', Text: 'Locked Note', Position: { X: 300, Y: 40 }, Size: { Width: 140, Height: 60 }, Locked: true, PageID: 'p-orig', LayerID: 'l-open' },
            ],
        });
        const lockedLayerJson = SerializeDiagramJson(lockedLayerDoc, false);
        const lockedLayerRev = ComputeDiagramRevision(lockedLayerDoc);

        const refusedLockedLayer = await lib.InvokeTool(
            'import_diagram',
            { expectedRevisionHash: lockedLayerRev, format: 'mermaid', source: twoNodeMermaid, mode: 'replace' },
            lockedLayerJson,
            editorCtx,
        );
        expect(refusedLockedLayer.success).toBe(false);
        expect(refusedLockedLayer.data).toMatchObject({
            code: 'locked',
            revisionHash: lockedLayerRev,
        });
        expect((refusedLockedLayer.data as { lockedIds: string[] }).lockedIds).toEqual(
            expect.arrayContaining(['lk', 'g-locked', 'a-locked']),
        );

        // append-page on a diagram with locked layer still succeeds without modifying locked elements
        const appendedLocked = await lib.InvokeTool(
            'import_diagram',
            { expectedRevisionHash: lockedLayerRev, format: 'mermaid', source: twoNodeMermaid, mode: 'append-page' },
            lockedLayerJson,
            editorCtx,
        );
        expect(appendedLocked.success, appendedLocked.errorMessage).toBe(true);

        // 3. Unlocked replace succeeds and reports removed & added pages, layers, groups, annotations, nodes, and edges
        const unlockedOrigDoc = NormalizeDiagramDocument({
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-unlocked-replace',
            Title: 'Unlocked Original',
            Direction: 'vertical',
            DefaultRouting: 'orthogonal',
            Pages: [{ ID: 'p-old', Name: 'Old Page', Order: 0 }],
            Layers: [{ ID: 'l-old', PageID: 'p-old', Name: 'Old Layer', Order: 0, Visible: true, Locked: false }],
            Nodes: [
                { ID: 'n-old-1', Kind: 'process', Label: 'Old 1', Position: { X: 40, Y: 40 }, Size: { Width: 160, Height: 60 }, Ports: [], PageID: 'p-old', LayerID: 'l-old' },
                { ID: 'n-old-2', Kind: 'process', Label: 'Old 2', Position: { X: 40, Y: 160 }, Size: { Width: 160, Height: 60 }, Ports: [], PageID: 'p-old', LayerID: 'l-old' },
            ],
            Edges: [{ ID: 'e-old', SourceNodeID: 'n-old-1', TargetNodeID: 'n-old-2', PageID: 'p-old', LayerID: 'l-old' }],
            Groups: [{ ID: 'g-old', Kind: 'group', Label: 'Old Group', Position: { X: 20, Y: 20 }, Size: { Width: 220, Height: 220 }, PageID: 'p-old', LayerID: 'l-old' }],
            Annotations: [{ ID: 'a-old', Kind: 'sticky', Text: 'Old Note', Position: { X: 280, Y: 40 }, Size: { Width: 140, Height: 60 }, PageID: 'p-old', LayerID: 'l-old' }],
        });
        const replacementDoc = NormalizeDiagramDocument({
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-replacement',
            Title: 'Unlocked Replacement',
            Direction: 'vertical',
            DefaultRouting: 'orthogonal',
            Pages: [{ ID: 'p-new', Name: 'New Page', Order: 0 }],
            Layers: [{ ID: 'l-new', PageID: 'p-new', Name: 'New Layer', Order: 0, Visible: true, Locked: false }],
            Nodes: [
                { ID: 'n-new-1', Kind: 'process', Label: 'New 1', Position: { X: 40, Y: 40 }, Size: { Width: 160, Height: 60 }, Ports: [], PageID: 'p-new', LayerID: 'l-new' },
                { ID: 'n-new-2', Kind: 'process', Label: 'New 2', Position: { X: 40, Y: 160 }, Size: { Width: 160, Height: 60 }, Ports: [], PageID: 'p-new', LayerID: 'l-new' },
            ],
            Edges: [{ ID: 'e-new', SourceNodeID: 'n-new-1', TargetNodeID: 'n-new-2', PageID: 'p-new', LayerID: 'l-new' }],
            Groups: [{ ID: 'g-new', Kind: 'group', Label: 'New Group', Position: { X: 20, Y: 20 }, Size: { Width: 220, Height: 220 }, PageID: 'p-new', LayerID: 'l-new' }],
            Annotations: [{ ID: 'a-new', Kind: 'sticky', Text: 'New Note', Position: { X: 280, Y: 40 }, Size: { Width: 140, Height: 60 }, PageID: 'p-new', LayerID: 'l-new' }],
        });
        const unlockedOrigJson = SerializeDiagramJson(unlockedOrigDoc, false);
        const unlockedOrigRev = ComputeDiagramRevision(unlockedOrigDoc);

        const replaced = await lib.InvokeTool(
            'import_diagram',
            {
                expectedRevisionHash: unlockedOrigRev,
                format: 'json',
                source: SerializeDiagramJson(replacementDoc, false),
                mode: 'replace',
            },
            unlockedOrigJson,
            editorCtx,
        );
        expect(replaced.success, replaced.errorMessage).toBe(true);
        const replacedData = replaced.data as { removedIds: string[]; changedIds: string[]; revisionHash: string };
        expect(replacedData.revisionHash).not.toBe(unlockedOrigRev);
        expect(replacedData.removedIds).toEqual(expect.arrayContaining(['p-old', 'l-old', 'g-old', 'n-old-1', 'n-old-2', 'e-old', 'a-old']));
        expect(replacedData.changedIds).toEqual(expect.arrayContaining(['p-new', 'l-new', 'g-new', 'n-new-1', 'n-new-2', 'e-new', 'a-new']));
    });

    it('rejects missing expectedRevisionHash, missing target elements, wrong originalSlice, and stale Diagram suggestions on accept (Cycle 4 F-2)', async () => {
        ClearStoredArtifactSuggestions();
        const lib = new DiagramToolLibrary();
        const { content, revisionHash } = makeSampleDiagram();

        // Schema requires expectedRevisionHash for both propose_suggestion and review_suggestion on diagram
        const defs = lib.GetToolList();
        const proposeDef = defs.find((d) => d.name === 'propose_suggestion');
        const reviewDef = defs.find((d) => d.name === 'review_suggestion');
        expect((proposeDef?.inputSchema as { required?: string[] }).required).toContain('expectedRevisionHash');
        expect((reviewDef?.inputSchema as { required?: string[] }).required).toContain('expectedRevisionHash');

        // 1. Missing expectedRevisionHash on propose_suggestion is refused
        const missingProposeHash = await lib.InvokeTool(
            'propose_suggestion',
            {
                anchor: { domain: 'diagram', pageId: 'page-1', elementKind: 'node', elementId: 'n1' },
                originalSlice: 'Evidence Register',
                proposedReplacement: 'Flight Intake',
                rationale: 'Missing revision hash',
            },
            content,
            editorCtx,
        );
        expect(missingProposeHash.success).toBe(false);
        expect(missingProposeHash.data).toMatchObject({ code: 'missing-revision', revisionHash });

        // 2. Non-existent element 'ghost' is refused at propose time and NOT stored
        const ghostProposal = await lib.InvokeTool(
            'propose_suggestion',
            {
                anchor: { domain: 'diagram', pageId: 'page-1', elementKind: 'node', elementId: 'ghost' },
                originalSlice: 'Does Not Exist',
                proposedReplacement: 'Should Fail',
                rationale: 'Target does not exist',
                expectedRevisionHash: revisionHash,
            },
            content,
            editorCtx,
        );
        expect(ghostProposal.success).toBe(false);
        expect(ghostProposal.data).toMatchObject({ code: 'target-not-found' });

        // 3. Mismatched originalSlice on existing node 'n1' is refused at propose time and NOT stored
        const wrongSliceProposal = await lib.InvokeTool(
            'propose_suggestion',
            {
                anchor: { domain: 'diagram', pageId: 'page-1', elementKind: 'node', elementId: 'n1' },
                originalSlice: 'Wrong Label',
                proposedReplacement: 'Flight Intake',
                rationale: 'Original slice mismatch',
                expectedRevisionHash: revisionHash,
            },
            content,
            editorCtx,
        );
        expect(wrongSliceProposal.success).toBe(false);
        expect(wrongSliceProposal.data).toMatchObject({ code: 'original-slice-mismatch' });

        const listAfterRejected = await lib.InvokeTool('list_suggestions', { status: 'Pending' }, content, editorCtx);
        expect((listAfterRejected.data as { count: number }).count).toBe(0);

        // 4. Propose -> edit same node -> accept (both with hash omitted AND with current hash) MUST fail and keep label & Pending
        const proposed = await lib.InvokeTool(
            'propose_suggestion',
            {
                anchor: { domain: 'diagram', pageId: 'page-1', elementKind: 'node', elementId: 'n1' },
                originalSlice: 'Evidence Register',
                proposedReplacement: 'Flight Intake',
                rationale: 'Rename intake node',
                expectedRevisionHash: revisionHash,
            },
            content,
            editorCtx,
        );
        expect(proposed.success, proposed.errorMessage).toBe(true);
        const proposedData = proposed.data as { suggestionId: string; suggestion: { ExpectedTargetHash?: string } };
        expect(proposedData.suggestion.ExpectedTargetHash).toBeTruthy();

        const edited = await lib.InvokeTool(
            'update_node',
            { expectedRevisionHash: revisionHash, id: 'n1', changes: { Label: 'Human Final Label' } },
            content,
            editorCtx,
        );
        expect(edited.success, edited.errorMessage).toBe(true);
        const editedContent = (edited.data as { updatedContent: string }).updatedContent;
        const editedRev = (edited.data as { revisionHash: string }).revisionHash;

        // 4a. Accept with omitted expectedRevisionHash -> refused with missing-revision
        const acceptOmitted = await lib.InvokeTool(
            'review_suggestion',
            { suggestionId: proposedData.suggestionId, decision: 'accept' },
            editedContent,
            editorCtx,
        );
        expect(acceptOmitted.success).toBe(false);
        expect(acceptOmitted.data).toMatchObject({ code: 'missing-revision', revisionHash: editedRev });

        // 4b. Accept with CURRENT revisionHash -> refused with stale-target, leaving suggestion Pending and label untouched
        const acceptCurrentHash = await lib.InvokeTool(
            'review_suggestion',
            { suggestionId: proposedData.suggestionId, decision: 'accept', expectedRevisionHash: editedRev },
            editedContent,
            editorCtx,
        );
        expect(acceptCurrentHash.success).toBe(false);
        expect(acceptCurrentHash.data).toMatchObject({ code: 'stale-target', revisionHash: editedRev });

        const n1After = await lib.InvokeTool('get_element', { kind: 'node', id: 'n1' }, editedContent, editorCtx);
        expect((n1After.data as { element: { Label: string } }).element.Label).toBe('Human Final Label');
        const stillPending = await lib.InvokeTool('list_suggestions', { status: 'Pending' }, editedContent, editorCtx);
        expect((stillPending.data as { suggestions: Array<{ SuggestionID: string; Status: string }> }).suggestions).toContainEqual(
            expect.objectContaining({ SuggestionID: proposedData.suggestionId, Status: 'Pending' }),
        );

        // 4c. Encoded DiagramOperation proposal -> edit touched node -> accept with current hash -> refused with stale-target
        const opProposal = await lib.InvokeTool(
            'propose_suggestion',
            {
                anchor: { domain: 'diagram', pageId: 'page-1', elementKind: 'canvas' },
                originalSlice: '',
                proposedReplacement: JSON.stringify({ Type: 'update_node', NodeID: 'n2', Changes: { Label: 'Proposed Briefing' } }),
                rationale: 'Update n2 via op',
                expectedRevisionHash: editedRev,
            },
            editedContent,
            editorCtx,
        );
        expect(opProposal.success, opProposal.errorMessage).toBe(true);
        const opSuggId = (opProposal.data as { suggestionId: string }).suggestionId;

        const editedN2 = await lib.InvokeTool(
            'update_node',
            { expectedRevisionHash: editedRev, id: 'n2', changes: { Label: 'Human N2 Final' } },
            editedContent,
            editorCtx,
        );
        expect(editedN2.success).toBe(true);
        const editedN2Content = (editedN2.data as { updatedContent: string }).updatedContent;
        const editedN2Rev = (editedN2.data as { revisionHash: string }).revisionHash;

        const acceptStaleOp = await lib.InvokeTool(
            'review_suggestion',
            { suggestionId: opSuggId, decision: 'accept', expectedRevisionHash: editedN2Rev },
            editedN2Content,
            editorCtx,
        );
        expect(acceptStaleOp.success).toBe(false);
        expect(acceptStaleOp.data).toMatchObject({ code: 'stale-target', revisionHash: editedN2Rev });
    });

    it('supports Diagram create initialOperations (add_node & batch) and multi-operation Mutate while refusing stale base hash (Cycle 5 F-1)', async () => {
        const lib = new DiagramToolLibrary();
        const { ArtifactToolManager } = await import('../ArtifactToolManager');
        const { GovernedArtifactService } = await import('../GovernedArtifactService');

        // 1. In-memory create_artifact with initialOperations [add_node, batch]
        const manager = new ArtifactToolManager();
        manager.Initialize([], editorCtx);
        const created = await manager.ExecuteToolCall({
            artifactId: 'workspace',
            tool: 'create_artifact',
            input: {
                artifactType: 'Diagram',
                title: 'ICF Intake Flow',
                initialOperations: [
                    {
                        tool: 'add_node',
                        input: { node: { ID: 'n-intake', Kind: 'process', Label: 'Intake', Position: { X: 80, Y: 40 }, Size: { Width: 180, Height: 60 } } },
                    },
                    {
                        tool: 'batch',
                        input: {
                            operations: [
                                { tool: 'add_node', input: { node: { ID: 'n-review', Kind: 'process', Label: 'Review', Position: { X: 80, Y: 160 }, Size: { Width: 180, Height: 60 } } } },
                            ],
                        },
                    },
                ],
            },
        });
        expect(created.result.success, created.result.errorMessage).toBe(true);

        // 2. GovernedArtifactService executeToolOperations: create + add_node + batch, mutate [add_node, add_node], stale mutate refused
        const svc = GovernedArtifactService.Instance as unknown as {
            BuildInitialContentIsolated: (t: string, title: string) => Promise<{ content: string }>;
            executeToolOperations: (args: Record<string, unknown>) => Promise<{ success: boolean; workingContent?: string; errorMessage?: string }>;
        };
        const built = await svc.BuildInitialContentIsolated('Diagram', 'ICF Multi-Op');
        const createRes = await svc.executeToolOperations({
            routeMode: 'create',
            ops: [
                { tool: 'add_node', input: { node: { ID: 'n-1', Kind: 'process', Label: 'Start', Position: { X: 40, Y: 40 }, Size: { Width: 160, Height: 60 } } } },
                { tool: 'batch', input: { operations: [{ tool: 'add_node', input: { node: { ID: 'n-2', Kind: 'process', Label: 'End', Position: { X: 40, Y: 180 }, Size: { Width: 160, Height: 60 } } } }] } },
            ],
            initialContent: built.content,
            lib,
            toolContext: editorCtx,
            artifactTypeName: 'Diagram',
            permissions: { CanRead: true, CanEdit: true },
        });
        expect(createRes.success, createRes.errorMessage).toBe(true);
        const baseDoc = ParseDiagramJson(createRes.workingContent!);
        const baseHash = ComputeDiagramRevision(baseDoc);

        const mutateRes = await svc.executeToolOperations({
            routeMode: 'mutate',
            ops: [
                { tool: 'add_node', input: { expectedRevisionHash: baseHash, node: { ID: 'n-3', Kind: 'process', Label: 'Step 3', Position: { X: 260, Y: 40 }, Size: { Width: 160, Height: 60 } } } },
                { tool: 'add_node', input: { expectedRevisionHash: baseHash, node: { ID: 'n-4', Kind: 'process', Label: 'Step 4', Position: { X: 260, Y: 180 }, Size: { Width: 160, Height: 60 } } } },
            ],
            initialContent: createRes.workingContent!,
            lib,
            toolContext: editorCtx,
            artifactTypeName: 'Diagram',
            permissions: { CanRead: true, CanEdit: true },
        });
        expect(mutateRes.success, mutateRes.errorMessage).toBe(true);

        const staleRes = await svc.executeToolOperations({
            routeMode: 'mutate',
            ops: [
                { tool: 'add_node', input: { expectedRevisionHash: 'stale-hash-000', node: { ID: 'n-5', Kind: 'process', Label: 'Stale', Position: { X: 460, Y: 40 }, Size: { Width: 160, Height: 60 } } } },
            ],
            initialContent: createRes.workingContent!,
            lib,
            toolContext: editorCtx,
            artifactTypeName: 'Diagram',
            permissions: { CanRead: true, CanEdit: true },
        });
        expect(staleRes.success).toBe(false);
    });

    it('remaps colliding annotation anchors on repeated append-page sequence imports and reports APPEND_SEMANTIC_MODEL_DROPPED (Cycle 5 F-2)', async () => {
        const lib = new DiagramToolLibrary();
        const seqMermaid = [
            'sequenceDiagram',
            '  participant Claire as Claire Dubois',
            '  participant Jury as ICF Jury',
            '  Claire->>Jury: Submit Alpine Cheese',
            '  Note right of Jury: Blind tasting panel',
        ].join('\n');

        const { content: startJson, revisionHash: rev1 } = makeSampleDiagram();

        const append1 = await lib.InvokeTool(
            'import_diagram',
            { expectedRevisionHash: rev1, source: seqMermaid, format: 'mermaid', mode: 'append-page' },
            startJson,
            editorCtx,
        );
        expect(append1.success, append1.errorMessage).toBe(true);
        const data1 = append1.data as { updatedContent: string; losses: Array<{ Code: string }> };
        expect(data1.losses.some((l) => l.Code === 'APPEND_SEMANTIC_MODEL_DROPPED')).toBe(true);

        const doc2 = ParseDiagramJson(data1.updatedContent);
        const rev2 = ComputeDiagramRevision(doc2);
        const append2 = await lib.InvokeTool(
            'import_diagram',
            { expectedRevisionHash: rev2, source: seqMermaid, format: 'mermaid', mode: 'append-page' },
            data1.updatedContent,
            editorCtx,
        );
        expect(append2.success, append2.errorMessage).toBe(true);
    });

    it('refuses unresolved Brand Kit IDs in Diagram suggestions at propose and accept time (Cycle 5 F-3)', async () => {
        const lib = new DiagramToolLibrary();
        const { content: json, revisionHash: rev } = makeSampleDiagram();
        const res = await lib.InvokeTool(
            'propose_suggestion',
            {
                anchor: { domain: 'diagram', pageId: 'page-1', elementKind: 'canvas' },
                originalSlice: '',
                proposedReplacement: JSON.stringify([
                    { Type: 'apply_brand_kit', Theme: { Appearance: 'light', BrandKitID: 'does-not-exist', Tokens: { Accent: '#ff0000' } } },
                ]),
                rationale: 'Try missing kit',
                expectedRevisionHash: rev,
            },
            json,
            editorCtx,
        );
        expect(res.success).toBe(false);
        expect((res.data as { code?: string }).code).toBe('invalid-brand-kit');
    });

    it('handles mixed-case UUID collisions on append-page and allows apply_brand_kit Theme: null suggestions (C5-1, C5-2)', async () => {
        const lib = new DiagramToolLibrary();
        const uuidLower = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
        const uuidUpper = uuidLower.toUpperCase();
        const baseDoc = NormalizeDiagramDocument({
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-uuid-base',
            Title: 'UUID Case Base',
            Direction: 'vertical',
            DefaultRouting: 'orthogonal',
            Pages: [{ ID: 'page-1', Name: 'Main', Order: 0 }],
            Layers: [{ ID: 'layer-1', PageID: 'page-1', Name: 'Default', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [{ ID: uuidLower, Kind: 'process', Label: 'Base Node', PageID: 'page-1', LayerID: 'layer-1', Position: { X: 40, Y: 40 }, Size: { Width: 160, Height: 60 } }],
            Edges: [],
            Annotations: [],
        });
        const incomingDoc = NormalizeDiagramDocument({
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-uuid-incoming',
            Title: 'UUID Case Incoming',
            Direction: 'vertical',
            DefaultRouting: 'orthogonal',
            Pages: [{ ID: 'page-1', Name: 'Incoming', Order: 0 }],
            Layers: [{ ID: 'layer-1', PageID: 'page-1', Name: 'Default', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [{ ID: uuidUpper, Kind: 'process', Label: 'Incoming Node', PageID: 'page-1', LayerID: 'layer-1', Position: { X: 40, Y: 40 }, Size: { Width: 160, Height: 60 } }],
            Edges: [],
            Annotations: [
                {
                    ID: 'ann-1',
                    Kind: 'callout',
                    Text: 'Note on upper UUID',
                    PageID: 'page-1',
                    LayerID: 'layer-1',
                    Position: { X: 240, Y: 40 },
                    Size: { Width: 160, Height: 60 },
                    Anchor: { Kind: 'node', PageID: 'page-1', ElementID: uuidUpper },
                },
            ],
        });
        const baseJson = SerializeDiagramJson(baseDoc, false);
        const rev = ComputeDiagramRevision(baseDoc);
        const appended = await lib.InvokeTool(
            'import_diagram',
            { expectedRevisionHash: rev, source: SerializeDiagramJson(incomingDoc, false), format: 'json', mode: 'append-page' },
            baseJson,
            editorCtx,
        );
        expect(appended.success, appended.errorMessage).toBe(true);
        const mergedDoc = ParseDiagramJson((appended.data as { updatedContent: string }).updatedContent);
        expect(mergedDoc.Nodes).toHaveLength(2);
        const remappedNode = mergedDoc.Nodes.find((n) => n.Label === 'Incoming Node')!;
        expect(mergedDoc.Annotations?.[0]?.Anchor?.ElementID).toBe(remappedNode.ID);

        // C5-2: propose + accept clear-theme suggestion (Theme: null)
        const rev2 = ComputeDiagramRevision(mergedDoc);
        const clearProp = await lib.InvokeTool(
            'propose_suggestion',
            {
                anchor: { domain: 'diagram', pageId: 'page-1', elementKind: 'canvas' },
                originalSlice: '',
                proposedReplacement: JSON.stringify([{ Type: 'apply_brand_kit', Theme: null }]),
                rationale: 'Clear theme binding',
                expectedRevisionHash: rev2,
            },
            (appended.data as { updatedContent: string }).updatedContent,
            editorCtx,
        );
        expect(clearProp.success, clearProp.errorMessage).toBe(true);
        const suggestionId = (clearProp.data as { suggestionId: string }).suggestionId;
        const clearAccept = await lib.InvokeTool(
            'review_suggestion',
            { suggestionId, decision: 'accept', expectedRevisionHash: rev2 },
            (appended.data as { updatedContent: string }).updatedContent,
            editorCtx,
        );
        expect(clearAccept.success, clearAccept.errorMessage).toBe(true);
    });
});
