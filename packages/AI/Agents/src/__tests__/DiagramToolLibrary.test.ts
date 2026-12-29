import { describe, expect, it } from 'vitest';
import { MJGlobal } from '@memberjunction/global';
import { BaseArtifactToolLibrary, type ArtifactToolExecutionContext } from '@memberjunction/ai-core-plus';
import type { UserInfo } from '@memberjunction/core';
import {
    ComputeDiagramRevision,
    DIAGRAM_SCHEMA_VERSION,
    NormalizeDiagramDocument,
    SerializeDiagramJson,
} from '@memberjunction/diagram-core';
import { DiagramToolLibrary } from '../artifact-tools/DiagramToolLibrary';
import { ClearStoredArtifactSuggestions } from '../artifact-tools/artifact-comment-suggestion-helper';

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
    it('is registered in ClassFactory under DiagramToolLibrary with its own ComputeRevisionHash', () => {
        const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseArtifactToolLibrary>(
            BaseArtifactToolLibrary,
            'DiagramToolLibrary',
        );
        expect(instance).toBeInstanceOf(DiagramToolLibrary);
        const { content, revisionHash } = makeSampleDiagram();
        expect((instance as DiagramToolLibrary).ComputeRevisionHash(content)).toBe(revisionHash);
    });

    it('refuses server-side PNG export with PNG_BROWSER_ONLY and exports SVG, Mermaid, and PDF cleanly', async () => {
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

        const pdfRes = await lib.InvokeTool('export_diagram', { format: 'pdf' }, content, editorCtx);
        expect(pdfRes.success, pdfRes.errorMessage).toBe(true);
        expect(pdfRes.data).toMatchObject({
            format: 'pdf',
            mimeType: 'application/pdf',
            delivery: 'attachment-required',
        });
        expect((pdfRes.data as { sizeBytes: number }).sizeBytes).toBeGreaterThan(100);
        // Binary bytes are never dumped into chat text
        expect((pdfRes.data as { text?: string }).text).toBeUndefined();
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
});
