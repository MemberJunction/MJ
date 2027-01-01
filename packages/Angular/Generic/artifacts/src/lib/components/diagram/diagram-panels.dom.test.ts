import { describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { EntityInfo, RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { MJArtifactVersionEntity } from '@memberjunction/core-entities';
import {
    DIAGRAM_SCHEMA_VERSION,
    ExportDiagramToJson,
    RESTRICTED_CARD_PLACEHOLDER_LABEL,
    type DiagramDocument,
} from '@memberjunction/diagram-core';
import { DiagramCardService } from '../../services/diagram-card.service';
import { DiagramCardHostComponent } from './diagram-card-host.component';
import { DiagramImportComponent, type DiagramImportConfirmEvent } from './diagram-import.component';
import {
    DiagramReviewComponent,
    EncodeDiagramAnchorKey,
    MAX_DIAGRAM_ANCHOR_KEY_LENGTH,
    type DiagramCommentSubmitEvent,
    type DiagramSuggestionReviewActionEvent,
} from './diagram-review.component';
import {
    AppendImportedDiagramPages,
    DecodeAndVerifyDiagramAnchor,
    EncodeDiagramAnchor,
    ToStudioSuggestionOverlay,
} from './diagram-review-utils';
import { ComputeDiagramStructuralDiff, DiagramDiffComponent } from './diagram-diff.component';

function makeDoc(title: string, nodeLabel: string, x = 80): DiagramDocument {
    return {
        SchemaVersion: DIAGRAM_SCHEMA_VERSION,
        ID: 'icf-panel-doc',
        Title: title,
        Direction: 'vertical',
        DefaultRouting: 'orthogonal',
        Pages: [{ ID: 'page-1', Name: 'Main', Order: 0 }],
        Layers: [{ ID: 'layer-1', PageID: 'page-1', Name: 'Base', Order: 0, Visible: true, Locked: false }],
        Groups: [],
        Nodes: [
            {
                ID: 'node-1',
                Kind: 'process',
                Label: nodeLabel,
                Position: { X: x, Y: 60 },
                Size: { Width: 180, Height: 70 },
                Ports: [{ ID: 'out-1', Direction: 'output', Side: 'bottom' }],
                PageID: 'page-1',
                LayerID: 'layer-1',
            },
        ],
        Edges: [],
    };
}

describe('Diagram review, import, card slots, and structural diff (PR1-S36 / §2.6–2.7, §5.1)', () => {
    it('enforces EntityInfo.IsFieldReadableByUser (F-10), saved ViewID filtering, TotalRowCount > 5, and non-ID primary keys (F-6)', async () => {
        const service = new DiagramCardService();
        const restrictedUser = { ID: 'user-restricted', Name: 'Restricted ICF Viewer' } as UserInfo;
        const makeRealEntityInfo = (opts: {
            id: string;
            name: string;
            pkNames: string[];
            fields: string[];
            canReadEntity: boolean;
            deniedFields?: string[];
        }): EntityInfo => {
            const info = Object.create(EntityInfo.prototype) as EntityInfo;
            Object.defineProperties(info, {
                ID: { value: opts.id, enumerable: true },
                Name: { value: opts.name, enumerable: true },
                DisplayNameOrName: { value: opts.name, enumerable: true },
                FieldLevelSecurityApplies: { value: (opts.deniedFields?.length ?? 0) > 0, enumerable: true },
                Fields: {
                    value: [...new Set([...opts.pkNames, ...opts.fields])].map((n) => ({
                        Name: n,
                        IsPrimaryKey: opts.pkNames.includes(n),
                        DeclaredColumnRecord: { Kind: 'None' },
                    })),
                    enumerable: true,
                },
                PrimaryKeys: {
                    value: opts.pkNames.map((n) => ({ Name: n, IsPrimaryKey: true })),
                    enumerable: true,
                },
            });
            vi.spyOn(info, 'GetUserPermisions').mockReturnValue({ CanRead: opts.canReadEntity } as ReturnType<EntityInfo['GetUserPermisions']>);
            vi.spyOn(info, 'GetDeniedReadFields').mockReturnValue(new Set((opts.deniedFields ?? []).map((f) => f.toLowerCase())));
            return info;
        };

        const awardsEntity = makeRealEntityInfo({ id: 'ent-awards', name: 'ICF: Awards', pkNames: ['ID'], fields: ['Amount'], canReadEntity: false });
        const entriesEntity = makeRealEntityInfo({
            id: 'ent-entries',
            name: 'ICF: Entries',
            pkNames: ['EntryCode'],
            fields: ['Score', 'ConfidentialAmount'],
            canReadEntity: true,
            deniedFields: ['ConfidentialAmount'],
        });

        const runViewCalls: Array<{ EntityName?: string; ViewID?: string; Fields?: string[] }> = [];
        const provider = {
            CurrentUser: restrictedUser,
            EntityByName: (name: string) => (name === 'ICF: Awards' ? awardsEntity : name === 'ICF: Entries' ? entriesEntity : undefined),
            RunView: vi.fn(async (params: { EntityName?: string; ViewID?: string; ExtraFilter?: string; Fields?: string[] }) => {
                runViewCalls.push(params);
                if (params.EntityName === 'MJ: User Views') {
                    if (params.ExtraFilter?.includes('view-filtered-icf')) {
                        return {
                            Success: true,
                            Results: [{ ID: 'view-filtered-icf', Name: 'Finalist Entries', EntityID: 'ent-entries', Entity: 'ICF: Entries' }],
                        };
                    }
                    if (params.ExtraFilter?.includes('view-wrong-entity')) {
                        return {
                            Success: true,
                            Results: [{ ID: 'view-wrong-entity', Name: 'Awards View', EntityID: 'ent-awards', Entity: 'ICF: Awards' }],
                        };
                    }
                    return { Success: true, Results: [] }; // denied or missing saved view
                }
                if (params.ViewID === 'view-filtered-icf') {
                    return {
                        Success: true,
                        TotalRowCount: 42,
                        Results: Array.from({ length: 5 }, (_, i) => ({ EntryCode: `ICF-${i + 1}`, Score: 96 - i })),
                    };
                }
                return { Success: false, Results: [] };
            }),
        } as unknown as IMetadataProvider;

        const rvSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: (provider as unknown as { RunView: ReturnType<typeof vi.fn> }).RunView,
        } as unknown as RunView);

        try {
            // 1. Denied entity -> Restricted card
            const deniedEntity = await service.ResolveSingleCard(
                'node-a',
                { Kind: 'EntityView', ViewID: 'view-filtered-icf', EntityName: 'ICF: Awards', Display: 'kpi' },
                { Provider: provider, ContextUser: restrictedUser, PermissionEpoch: 'ep-1', SourceVersionID: 'ver-1' },
            );
            expect(deniedEntity.Status).toBe('restricted');
            expect(deniedEntity.Title).toBe(RESTRICTED_CARD_PLACEHOLDER_LABEL);

            // 2. Denied FLS ValueField checked via real EntityInfo.IsFieldReadableByUser (F-10)
            const deniedField = await service.ResolveSingleCard(
                'node-b',
                { Kind: 'EntityView', ViewID: 'view-filtered-icf', EntityName: 'ICF: Entries', ValueField: 'ConfidentialAmount', Display: 'kpi' },
                { Provider: provider, ContextUser: restrictedUser, PermissionEpoch: 'ep-1', SourceVersionID: 'ver-1' },
            );
            expect(deniedField.Status).toBe('restricted');

            // 3. Denied saved view -> Restricted card (F-6)
            const deniedView = await service.ResolveSingleCard(
                'node-denied-view',
                { Kind: 'EntityView', ViewID: 'view-denied-403', EntityName: 'ICF: Entries', ValueField: 'Score', Display: 'summary' },
                { Provider: provider, ContextUser: restrictedUser, PermissionEpoch: 'ep-1', SourceVersionID: 'ver-1' },
            );
            expect(deniedView.Status).toBe('restricted');

            // 4. Saved view belonging to a different entity -> Restricted card (F-6)
            const wrongEntityView = await service.ResolveSingleCard(
                'node-wrong-view',
                { Kind: 'EntityView', ViewID: 'view-wrong-entity', EntityName: 'ICF: Entries', ValueField: 'Score', Display: 'summary' },
                { Provider: provider, ContextUser: restrictedUser, PermissionEpoch: 'ep-1', SourceVersionID: 'ver-1' },
            );
            expect(wrongEntityView.Status).toBe('restricted');

            // 5. Authorized filtered saved view with TotalRowCount=42 (>5) and non-ID PK 'EntryCode' (F-6)
            const allowedSummary = await service.ResolveSingleCard(
                'node-ok-summary',
                { Kind: 'EntityView', ViewID: 'view-filtered-icf', EntityName: 'ICF: Entries', ValueField: 'Score', Display: 'summary' },
                { Provider: provider, ContextUser: restrictedUser, PermissionEpoch: 'ep-1', SourceVersionID: 'ver-1' },
            );
            expect(allowedSummary.Status).toBe('ready');
            expect(allowedSummary.Title).toBe('Finalist Entries');
            expect(allowedSummary.PrimaryValue).toBe('42 records');
            const viewExecCall = runViewCalls.find((c) => c.ViewID === 'view-filtered-icf');
            expect(viewExecCall).toBeDefined();
            expect(viewExecCall?.Fields).toEqual(['EntryCode', 'Score']); // Never hardcoded 'ID'
            expect(viewExecCall?.Fields).not.toContain('ID');

            // 5b. Table card returns permitted Columns & Rows and renders accessible table in DiagramCardHostComponent (F-10)
            const allowedTable = await service.ResolveSingleCard(
                'node-ok-table',
                { Kind: 'EntityView', ViewID: 'view-filtered-icf', EntityName: 'ICF: Entries', ValueField: 'Score', Display: 'table' },
                { Provider: provider, ContextUser: restrictedUser, PermissionEpoch: 'ep-1', SourceVersionID: 'ver-1' },
            );
            expect(allowedTable.Status).toBe('ready');
            expect(allowedTable.Columns).toEqual(['EntryCode', 'Score']);
            expect(allowedTable.Rows).toHaveLength(5);
            expect(allowedTable.Rows?.[0]).toEqual(['ICF-1', '96']);

            const tableHostFixture = TestBed.createComponent(DiagramCardHostComponent);
            tableHostFixture.componentInstance.Display = allowedTable;
            tableHostFixture.detectChanges();
            const tblEl = (tableHostFixture.nativeElement as HTMLElement).querySelector('[data-testid="diagram-card-table"]');
            expect(tblEl?.querySelectorAll('th')).toHaveLength(2);
            expect(tblEl?.querySelectorAll('tbody tr')).toHaveLength(5);
            tableHostFixture.destroy();

            // 6. Unverified SavedQuery & Artifact cycle remain masked fail-closed
            const unverifiedQuery = await service.ResolveSingleCard(
                'node-c',
                { Kind: 'SavedQuery', QueryID: 'q-unverified', Display: 'kpi' },
                { Provider: provider, ContextUser: restrictedUser, PermissionEpoch: 'ep-1', SourceVersionID: 'ver-1' },
            );
            expect(unverifiedQuery.Status).toBe('restricted');

            const cycleArtifact = await service.ResolveSingleCard(
                'node-d',
                { Kind: 'Artifact', ArtifactID: '11111111-1111-1111-1111-111111111111', Display: 'preview' },
                {
                    Provider: provider,
                    ContextUser: restrictedUser,
                    PermissionEpoch: 'ep-1',
                    SourceVersionID: 'ver-1',
                    AncestorArtifactIDs: new Set(['11111111-1111-1111-1111-111111111111']),
                },
            );
            expect(cycleArtifact.Status).toBe('restricted');
            expect(cycleArtifact.Subtitle).toContain('Cycle');

            const hostFixture = TestBed.createComponent(DiagramCardHostComponent);
            hostFixture.componentInstance.Display = deniedEntity;
            hostFixture.detectChanges();
            const el = hostFixture.nativeElement as HTMLElement;
            expect(el.querySelector('[data-testid="diagram-card-restricted"]')?.textContent).toContain(RESTRICTED_CARD_PLACEHOLDER_LABEL);
            hostFixture.destroy();
        } finally {
            rvSpy.mockRestore();
        }
    });

    it('rejects stale proposals on accept, enforces keyboard Alt+A/Alt+R, and extracts @Agent comment mentions', () => {
        const fixture = TestBed.createComponent(DiagramReviewComponent);
        const comp = fixture.componentInstance;
        comp.CurrentTargetHash = 'rev-hash-2';
        comp.Suggestions = [
            {
                SuggestionID: 'sug-fresh',
                Kind: 'modify',
                Label: 'Update intake step',
                OriginalSummary: 'Intake',
                ProposedSummary: 'Flight Intake',
                AuthorName: 'Diagram Builder',
                Status: 'Pending',
                IsStale: false,
            },
            {
                SuggestionID: 'sug-stale',
                Kind: 'move',
                Label: 'Stale relocation',
                AuthorName: 'Diagram Builder',
                Status: 'Pending',
                IsStale: true,
            },
        ];
        fixture.detectChanges();

        const actions: DiagramSuggestionReviewActionEvent[] = [];
        comp.ReviewAction.subscribe((a) => actions.push(a));

        // Stale suggestion cannot be accepted
        comp.OnReview(comp.Suggestions[1], 'accept');
        expect(actions).toHaveLength(0);
        // Stale suggestion can still be rejected
        comp.OnReview(comp.Suggestions[1], 'reject');
        expect(actions).toEqual([{ SuggestionID: 'sug-stale', Decision: 'reject', ExpectedTargetHash: 'rev-hash-2' }]);

        // Keyboard Alt+A accepts focused fresh suggestion
        comp.FocusedSuggestionID = 'sug-fresh';
        comp.OnKeyDown(new KeyboardEvent('keydown', { key: 'a', altKey: true }));
        expect(actions).toHaveLength(2);
        expect(actions[1]).toEqual({ SuggestionID: 'sug-fresh', Decision: 'accept', ExpectedTargetHash: 'rev-hash-2' });

        // @Agent mention extraction & verified SHA-256 DocBlock anchor encoding (F-15)
        const longElementId = 'icf-node-' + 'x'.repeat(300);
        const longAnchor = EncodeDiagramAnchor({
            Domain: 'diagram',
            PageID: 'page-1',
            ElementKind: 'node',
            ElementID: longElementId,
        });
        expect(longAnchor.UsedDigest).toBe(true);
        expect(longAnchor.AnchorKey).toMatch(/^dig:sha256:[0-9a-f]{64}$/);
        expect(longAnchor.AnchorKey.length).toBeLessThanOrEqual(MAX_DIAGRAM_ANCHOR_KEY_LENGTH);
        expect(EncodeDiagramAnchorKey({ Domain: 'diagram', PageID: 'page-1', ElementKind: 'node', ElementID: longElementId })).toBe(longAnchor.AnchorKey);
        expect(DecodeAndVerifyDiagramAnchor(longAnchor.AnchorKey, longAnchor.AnchorMetadata)?.ElementID).toBe(longElementId);

        // Long anchor & pipe/colon IDs are NOT falsely marked orphaned when element exists (F-15)
        const pipeElementId = 'node:pipe|alpha:1';
        const pipeAnchor = EncodeDiagramAnchor({ Domain: 'diagram', PageID: 'page|1:main', ElementKind: 'node', ElementID: pipeElementId });
        expect(DecodeAndVerifyDiagramAnchor(pipeAnchor.AnchorKey, pipeAnchor.AnchorMetadata)?.ElementID).toBe(pipeElementId);

        comp.KnownElementIDs = new Set([longElementId, pipeElementId]);
        comp.ThreadAnchorMetadata = { 't-long': longAnchor.AnchorMetadata, 't-pipe': pipeAnchor.AnchorMetadata };
        expect(comp.IsOrphanedThread({ ConversationID: 't-long', AnchorKey: longAnchor.AnchorKey, AnchorLabel: 'Long', QuotedText: '', Status: 'Open', AgentMode: 'suggest', CreatedAt: '', Messages: [] })).toBe(false);
        expect(comp.IsOrphanedThread({ ConversationID: 't-pipe', AnchorKey: pipeAnchor.AnchorKey, AnchorLabel: 'Pipe', QuotedText: '', Status: 'Open', AgentMode: 'suggest', CreatedAt: '', Messages: [] })).toBe(false);
        comp.KnownElementIDs = new Set(['other-node']);
        expect(comp.IsOrphanedThread({ ConversationID: 't-long', AnchorKey: longAnchor.AnchorKey, AnchorLabel: 'Long', QuotedText: '', Status: 'Open', AgentMode: 'suggest', CreatedAt: '', Messages: [] })).toBe(true);

        // Canvas anchors preserve X,Y coordinates (never 'root')
        const canvasAnchor = EncodeDiagramAnchor({ Domain: 'diagram', PageID: 'page-1', ElementKind: 'canvas', Point: { X: 245.5, Y: 112.25 } });
        expect(DecodeAndVerifyDiagramAnchor(canvasAnchor.AnchorKey, canvasAnchor.AnchorMetadata)?.Point).toEqual({ X: 245.5, Y: 112.25 });

        const comments: DiagramCommentSubmitEvent[] = [];
        comp.CommentSubmitted.subscribe((c) => comments.push(c));
        comp.ActiveSection = 'threads';
        comp.DraftComment = '@DiagramBuilder please align the ICF jury phase (cc claire@icf.example)';
        comp.OnSubmitComment();
        expect(comments).toHaveLength(1);
        expect(comments[0].Mentions).toEqual(['DiagramBuilder']);

        fixture.destroy();
    });

    it('remaps all colliding IDs, ports, anchors, and orders when appending imported pages (F-5)', () => {
        const base = makeDoc('Base', 'Base Node', 80);
        const imported = makeDoc('Imported', 'Imported Node', 120);
        imported.Nodes.push({
            ID: 'node-2',
            Kind: 'process',
            Label: 'Step 2',
            Position: { X: 300, Y: 60 },
            Size: { Width: 180, Height: 70 },
            Ports: [{ ID: 'in-1', Direction: 'input', Side: 'left' }],
            PageID: 'page-1',
            LayerID: 'layer-1',
        });
        imported.Edges.push({
            ID: 'edge-1',
            SourceNodeID: 'node-1',
            SourcePortID: 'out-1',
            TargetNodeID: 'node-2',
            TargetPortID: 'in-1',
            PageID: 'page-1',
            LayerID: 'layer-1',
        });
        const merged = AppendImportedDiagramPages(base, imported);
        expect(merged.Pages).toHaveLength(2);
        expect(merged.Pages![0].ID).toBe('page-1');
        expect(merged.Pages![1].ID).toBe('page-1-2');
        expect(merged.Pages![1].Order).toBe(1);
        expect(merged.Nodes).toHaveLength(3);
        expect(new Set(merged.Nodes.map((n) => n.ID)).size).toBe(3);
        const remappedEdge = merged.Edges[0];
        expect(remappedEdge.PageID).toBe('page-1-2');
        expect(remappedEdge.SourceNodeID).toBe('node-1-2');
        expect(remappedEdge.SourcePortID).toBe('out-1-2');
    });

    it('rejects unsupported PNG/PDF imports, previews Mermaid import, and requires explicit lossy confirmation', () => {
        const fixture = TestBed.createComponent(DiagramImportComponent);
        const comp = fixture.componentInstance;
        fixture.detectChanges();

        // PNG and PDF rejected cleanly
        comp.PreviewPayload(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'diagram.png');
        expect(comp.ErrorMessage).toContain('Unsupported import format');
        expect(comp.PreviewResult).toBeNull();

        comp.PreviewPayload(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]), 'export.pdf');
        expect(comp.ErrorMessage).toContain('Unsupported import format');

        // Valid Mermaid flowchart imports cleanly
        comp.RawText = 'flowchart TD\n  A[ICF Intake] --> B[Blind Scoring]';
        comp.PreviewTextInput('icf.mmd');
        expect(comp.ErrorMessage).toBeNull();
        expect(comp.PreviewResult?.Format).toBe('mermaid');
        expect(comp.PreviewResult?.Document.Nodes.length).toBe(2);

        // If losses exist, CanApplyImport stays false until acknowledged
        comp.PreviewResult = {
            ...comp.PreviewResult!,
            Losses: [{ Code: 'test-loss', Message: 'Unsupported shadow dropped' }],
        };
        expect(comp.CanApplyImport).toBe(false);
        comp.LossyAccepted = true;
        expect(comp.CanApplyImport).toBe(true);

        const confirmed: DiagramImportConfirmEvent[] = [];
        comp.ImportConfirmed.subscribe((e) => confirmed.push(e));
        comp.OnApplyImport();
        expect(confirmed).toHaveLength(1);
        expect(confirmed[0].LossyAccepted).toBe(true);

        fixture.destroy();
    });

    it('computes structural diff by canonical ID, geometry, label, and ports', () => {
        const baseDoc = makeDoc('ICF Flow v1', 'Intake', 80);
        const targetDoc = makeDoc('ICF Flow v2', 'Flight Intake', 140);
        const diff = ComputeDiagramStructuralDiff(baseDoc, targetDoc);
        expect(diff.Modified).toBe(2); // document meta + node-1
        expect(diff.Entries.some((e) => e.Category === 'node' && e.Details.includes('Pos: (80,60) → (140,60)'))).toBe(true);

        const fixture = TestBed.createComponent(DiagramDiffComponent);
        fixture.componentInstance.BaseVersion = {
            Content: ExportDiagramToJson(baseDoc, false),
            VersionNumber: 1,
        } as MJArtifactVersionEntity;
        fixture.componentInstance.TargetVersion = {
            Content: ExportDiagramToJson(targetDoc, false),
            VersionNumber: 2,
        } as MJArtifactVersionEntity;
        fixture.detectChanges();

        const el = fixture.nativeElement as HTMLElement;
        expect(el.querySelector('[data-testid="diagram-structural-diff"]')?.textContent).toContain('~2 modified');
        fixture.destroy();
    });

    it('derives readable before/after summaries and per-operation VisualOps for add, move, delete, and reroute suggestions (F-5)', () => {
        const doc = makeDoc('ICF Judging', 'Intake', 80);
        doc.Nodes.push({
            ID: 'node-2',
            Kind: 'process',
            Label: 'Jury Calibration',
            Position: { X: 320, Y: 60 },
            Size: { Width: 180, Height: 70 },
            Ports: [{ ID: 'in-2', Direction: 'input', Side: 'left' }],
            PageID: 'page-1',
            LayerID: 'layer-1',
        });
        doc.Edges.push({
            ID: 'edge-1',
            SourceNodeID: 'node-1',
            TargetNodeID: 'node-2',
            Label: 'Assign',
            Routing: 'orthogonal',
            PageID: 'page-1',
            LayerID: 'layer-1',
        });

        const addOverlay = ToStudioSuggestionOverlay(doc, {
            SuggestionID: 's-add',
            Domain: 'diagram',
            OriginalSlice: 'ICF Judging',
            ProposedReplacement: JSON.stringify([
                { Kind: 'upsert-node', Node: { ID: 'node-3', Kind: 'decision', Label: 'Pass Check?', Position: { X: 520, Y: 80 }, Size: { Width: 160, Height: 90 }, Ports: [], PageID: 'page-1', LayerID: 'layer-1' } },
            ]),
            Status: 'Pending',
        });
        expect(addOverlay.Kind).toBe('add');
        expect(addOverlay.OriginalSummary).toContain('None');
        expect(addOverlay.ProposedSummary).toContain('Pass Check?');
        expect(addOverlay.VisualOps?.[0].ProposedBounds).toEqual({ X: 520, Y: 80, Width: 160, Height: 90 });

        const moveOverlay = ToStudioSuggestionOverlay(doc, {
            SuggestionID: 's-move',
            Domain: 'diagram',
            ProposedReplacement: JSON.stringify([
                { Kind: 'upsert-node', Node: { ...doc.Nodes[0], Position: { X: 180, Y: 140 } } },
            ]),
            Status: 'Pending',
        });
        expect(moveOverlay.Kind).toBe('move');
        expect(moveOverlay.OriginalSummary).toContain('(80, 60)');
        expect(moveOverlay.ProposedSummary).toContain('(180, 140)');
        expect(moveOverlay.VisualOps?.[0].OriginalBounds?.X).toBe(80);
        expect(moveOverlay.VisualOps?.[0].ProposedBounds?.X).toBe(180);

        const delOverlay = ToStudioSuggestionOverlay(doc, {
            SuggestionID: 's-del',
            Domain: 'diagram',
            ProposedReplacement: JSON.stringify([{ Kind: 'delete-node', NodeID: 'node-2', CascadeEdges: true }]),
            Status: 'Pending',
        });
        expect(delOverlay.Kind).toBe('delete');
        expect(delOverlay.OriginalSummary).toContain('Jury Calibration');
        expect(delOverlay.ProposedSummary).toBe('Removed');
        expect(delOverlay.VisualOps?.[0].OriginalBounds?.X).toBe(320);

        const rerouteOverlay = ToStudioSuggestionOverlay(doc, {
            SuggestionID: 's-reroute',
            Domain: 'diagram',
            ProposedReplacement: JSON.stringify([
                { Kind: 'upsert-edge', Edge: { ...doc.Edges[0], Routing: 'curved', Waypoints: [{ X: 250, Y: 160 }] } },
            ]),
            Status: 'Pending',
        });
        expect(rerouteOverlay.Kind).toBe('reroute');
        expect(rerouteOverlay.OriginalSummary).toContain('0 waypoints');
        expect(rerouteOverlay.ProposedSummary).toContain('1 waypoints');
        expect(rerouteOverlay.VisualOps?.[0].OriginalEdgePoints).toHaveLength(2);
        expect(rerouteOverlay.VisualOps?.[0].ProposedEdgePoints).toHaveLength(3);
    });
});
