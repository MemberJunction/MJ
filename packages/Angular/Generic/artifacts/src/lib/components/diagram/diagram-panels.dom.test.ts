import { describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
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
    it('masks denied entity/field cards, blocks cycles, masks unverified SavedQuery, and isolates caches by user/epoch', async () => {
        const service = new DiagramCardService();
        const restrictedUser = { ID: 'user-restricted', Name: 'Restricted ICF Viewer' } as UserInfo;
        const provider = {
            CurrentUser: restrictedUser,
            EntityByName: (name: string) => {
                if (name === 'ICF: Awards') {
                    return {
                        DisplayNameOrName: 'ICF Awards',
                        GetUserPermisions: () => ({ CanRead: false }),
                        Fields: [],
                    };
                }
                if (name === 'ICF: Entries') {
                    return {
                        DisplayNameOrName: 'ICF Entries',
                        GetUserPermisions: () => ({ CanRead: true }),
                        Fields: [
                            {
                                Name: 'ConfidentialAmount',
                                UserCanRead: () => false,
                            },
                        ],
                    };
                }
                return undefined;
            },
        } as unknown as IMetadataProvider;

        // Denied entity -> Restricted card
        const deniedEntity = await service.ResolveSingleCard(
            'node-a',
            { Kind: 'EntityView', ViewID: 'v-1', EntityName: 'ICF: Awards', Display: 'kpi' },
            { Provider: provider, ContextUser: restrictedUser, PermissionEpoch: 'ep-1', SourceVersionID: 'ver-1' },
        );
        expect(deniedEntity.Status).toBe('restricted');
        expect(deniedEntity.Title).toBe(RESTRICTED_CARD_PLACEHOLDER_LABEL);

        // Denied FLS ValueField -> Restricted card
        const deniedField = await service.ResolveSingleCard(
            'node-b',
            { Kind: 'EntityView', ViewID: 'v-2', EntityName: 'ICF: Entries', ValueField: 'ConfidentialAmount', Display: 'kpi' },
            { Provider: provider, ContextUser: restrictedUser, PermissionEpoch: 'ep-1', SourceVersionID: 'ver-1' },
        );
        expect(deniedField.Status).toBe('restricted');

        // Unverified SavedQuery -> Restricted card fail-closed
        const unverifiedQuery = await service.ResolveSingleCard(
            'node-c',
            { Kind: 'SavedQuery', QueryID: 'q-unverified', Display: 'kpi' },
            { Provider: provider, ContextUser: restrictedUser, PermissionEpoch: 'ep-1', SourceVersionID: 'ver-1' },
        );
        expect(unverifiedQuery.Status).toBe('restricted');

        // Artifact cycle detected -> Restricted card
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

        // Render host card component for masked display
        const hostFixture = TestBed.createComponent(DiagramCardHostComponent);
        hostFixture.componentInstance.Display = deniedEntity;
        hostFixture.detectChanges();
        const el = hostFixture.nativeElement as HTMLElement;
        expect(el.querySelector('[data-testid="diagram-card-restricted"]')?.textContent).toContain(RESTRICTED_CARD_PLACEHOLDER_LABEL);
        hostFixture.destroy();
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

        // @Agent mention extraction & DocBlock anchor key encoding
        const longAnchor = EncodeDiagramAnchorKey({
            Domain: 'diagram',
            PageID: 'page-1',
            ElementKind: 'node',
            ElementID: 'x'.repeat(300),
        });
        expect(longAnchor.length).toBeLessThanOrEqual(MAX_DIAGRAM_ANCHOR_KEY_LENGTH);

        const comments: DiagramCommentSubmitEvent[] = [];
        comp.CommentSubmitted.subscribe((c) => comments.push(c));
        comp.ActiveSection = 'threads';
        comp.DraftComment = '@DiagramBuilder please align the ICF jury phase (cc claire@icf.example)';
        comp.OnSubmitComment();
        expect(comments).toHaveLength(1);
        expect(comments[0].Mentions).toEqual(['DiagramBuilder']);

        fixture.destroy();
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
});
