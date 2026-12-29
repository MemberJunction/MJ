import { describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { MJGlobal } from '@memberjunction/global';
import type { MJArtifactTypeEntity, MJArtifactVersionEntity } from '@memberjunction/core-entities';
import { DIAGRAM_SCHEMA_VERSION, ExportDiagramToJson, type DiagramDocument } from '@memberjunction/diagram-core';
import { BaseArtifactViewerPluginComponent, type NavigationRequest } from '../base-artifact-viewer.component';
import { ArtifactTypePluginViewerComponent } from '../artifact-type-plugin-viewer.component';
import { DiagramDiffComponent } from '../diagram/diagram-diff.component';
import { DiagramReviewComponent } from '../diagram/diagram-review.component';
import { DiagramImportComponent } from '../diagram/diagram-import.component';
import { DiagramStudioComponent } from '@memberjunction/ng-diagram-studio/component';
import { DocumentCollaborationService } from '../../services/document-collaboration.service';
import { DiagramArtifactViewerComponent } from './diagram-artifact-viewer.component';

function createIcfDiagram(): DiagramDocument {
    return {
        SchemaVersion: DIAGRAM_SCHEMA_VERSION,
        ID: 'icf-viewer-doc',
        Title: 'ICF Certification Review Flow',
        Direction: 'vertical',
        DefaultRouting: 'orthogonal',
        Pages: [{ ID: 'page-1', Name: 'Main', Order: 0 }],
        Layers: [{ ID: 'layer-1', PageID: 'page-1', Name: 'Base', Order: 0, Visible: true, Locked: false }],
        Groups: [],
        Nodes: [
            {
                ID: 'node-intake',
                Kind: 'start-end',
                Label: 'Evidence Intake',
                Position: { X: 80, Y: 60 },
                Size: { Width: 180, Height: 64 },
                Ports: [{ ID: 'out-1', Direction: 'output', Side: 'bottom' }],
                PageID: 'page-1',
                LayerID: 'layer-1',
            },
            {
                ID: 'node-review',
                Kind: 'process',
                Label: 'Claire Review',
                Position: { X: 80, Y: 180 },
                Size: { Width: 180, Height: 72 },
                Ports: [{ ID: 'in-1', Direction: 'input', Side: 'top' }],
                PageID: 'page-1',
                LayerID: 'layer-1',
            },
        ],
        Edges: [
            {
                ID: 'edge-1',
                SourceNodeID: 'node-intake',
                SourcePortID: 'out-1',
                TargetNodeID: 'node-review',
                TargetPortID: 'in-1',
                Label: 'Verified',
                PageID: 'page-1',
                LayerID: 'layer-1',
            },
        ],
    };
}

describe('DiagramArtifactViewerComponent & fallback precedence (PR1-S37 / §2.2, §5.1)', () => {
    it('registers DiagramArtifactViewerPlugin via @RegisterClass and supports historical read-only mode without opening a session', () => {
        const reg = MJGlobal.Instance.ClassFactory.GetRegistration(
            BaseArtifactViewerPluginComponent,
            'DiagramArtifactViewerPlugin',
        );
        expect(reg?.SubClass).toBe(DiagramArtifactViewerComponent);

        const createSessionSpy = vi.fn();

        TestBed.configureTestingModule({
            declarations: [DiagramArtifactViewerComponent],
            imports: [DiagramStudioComponent, DiagramReviewComponent, DiagramImportComponent],
            providers: [
                {
                    provide: DocumentCollaborationService,
                    useValue: { CreateSession: createSessionSpy },
                },
            ],
        });

        const fixture = TestBed.createComponent(DiagramArtifactViewerComponent);
        const comp = fixture.componentInstance;
        comp.IsHistoricalVersion = true;
        comp.readonly = false;
        comp.artifactVersion = {
            ID: 'ver-hist-1',
            ArtifactID: 'art-icf-1',
            VersionNumber: 1,
            Name: 'ICF Certification Review v1',
            Content: ExportDiagramToJson(createIcfDiagram(), false),
        } as MJArtifactVersionEntity;
        fixture.detectChanges();

        // Historical version MUST NOT acquire a live collaboration session
        expect(createSessionSpy).not.toHaveBeenCalled();
        expect(comp.EffectiveReadOnly).toBe(true);
        expect(comp.hasDisplayContent).toBe(true);
        expect(comp.SupportsVersionDiff).toBe(true);
        expect(comp.GetVersionDiffComponentType()).toBe(DiagramDiffComponent);
        const snap = comp.GetCurrentStateSnapshot();
        expect(snap?.title).toBe('ICF Certification Review Flow');

        fixture.destroy();
    });

    it('exports SVG, PDF, .vsdx, .lucid, .drawio, Mermaid, and native JSON cleanly and emits navigation requests', async () => {
        TestBed.configureTestingModule({
            declarations: [DiagramArtifactViewerComponent],
            imports: [DiagramStudioComponent, DiagramReviewComponent, DiagramImportComponent],
        });
        const fixture = TestBed.createComponent(DiagramArtifactViewerComponent);
        const comp = fixture.componentInstance;
        comp.IsHistoricalVersion = true;
        comp.artifactVersion = {
            ID: 'ver-exp-1',
            ArtifactID: 'art-icf-2',
            VersionNumber: 2,
            Name: 'ICF Certification Review',
            Content: ExportDiagramToJson(createIcfDiagram(), false),
        } as MJArtifactVersionEntity;
        fixture.detectChanges();

        const options = comp.GetExportOptions();
        expect(options.map((o) => o.Key)).toEqual(['png', 'svg', 'pdf', 'vsdx', 'lucid', 'drawio', 'mermaid', 'json']);

        for (const fmt of ['svg', 'pdf', 'vsdx', 'lucid', 'drawio', 'mermaid', 'json'] as const) {
            const out = await comp.ExportToFormat(fmt);
            expect(out.Bytes.byteLength).toBeGreaterThan(20);
        }

        const navs: NavigationRequest[] = [];
        comp.navigationRequest.subscribe((n) => navs.push(n));
        comp.OnStudioNavigation({ Kind: 'artifact', ArtifactID: 'art-linked-1' });
        expect(navs).toHaveLength(1);
        expect(navs[0].ArtifactID).toBe('art-linked-1');

        fixture.destroy();
    });

    it('resolves literal Diagram fallback and enforces Workflow precedence over Diagram/JSON parents', async () => {
        const viewer = Object.create(ArtifactTypePluginViewerComponent.prototype) as ArtifactTypePluginViewerComponent;
        const resolveFallback = Reflect.get(viewer, 'resolveBuiltinFallbackDriverClass') as (name: string) => string | null;
        const resolveDriver = Reflect.get(viewer, 'resolveDriverClass') as (type: MJArtifactTypeEntity) => Promise<string | null>;

        expect(resolveFallback.call(viewer, 'Diagram')).toBe('DiagramArtifactViewerPlugin');
        expect(resolveFallback.call(viewer, 'Workflow')).toBe('WorkflowArtifactViewerPlugin');

        // Workflow with missing DriverClass or misconfigured Diagram driver MUST still resolve to WorkflowArtifactViewerPlugin
        const diagramParent = {
            ID: '22222222-2222-2222-2222-222222222222',
            Name: 'Diagram',
            DriverClass: 'DiagramArtifactViewerPlugin',
        } as MJArtifactTypeEntity;
        Reflect.set(viewer, 'getArtifactTypeById', vi.fn().mockResolvedValue(diagramParent));

        const wfMissingDriver = {
            ID: 'F79C8599-A2F6-4AC4-B5CF-A58DB3FFD232',
            Name: 'Workflow',
            ParentID: diagramParent.ID,
            DriverClass: null,
        } as unknown as MJArtifactTypeEntity;
        expect(await resolveDriver.call(viewer, wfMissingDriver)).toBe('WorkflowArtifactViewerPlugin');

        const wfMisconfigured = {
            ID: 'F79C8599-A2F6-4AC4-B5CF-A58DB3FFD232',
            Name: 'Workflow',
            ParentID: diagramParent.ID,
            DriverClass: 'DiagramArtifactViewerPlugin',
        } as unknown as MJArtifactTypeEntity;
        expect(await resolveDriver.call(viewer, wfMisconfigured)).toBe('WorkflowArtifactViewerPlugin');
    });
});
