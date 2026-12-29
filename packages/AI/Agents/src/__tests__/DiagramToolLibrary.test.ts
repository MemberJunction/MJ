import { afterEach, describe, expect, it, vi } from 'vitest';
import { MJGlobal } from '@memberjunction/global';
import { BaseArtifactToolLibrary, type ArtifactToolExecutionContext } from '@memberjunction/ai-core-plus';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { FileStorageEngine } from '@memberjunction/storage';
import {
    ComputeDiagramRevision,
    DIAGRAM_SCHEMA_VERSION,
    NormalizeDiagramDocument,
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
});
