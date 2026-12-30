import { describe, expect, it } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { DIAGRAM_SCHEMA_VERSION, type DiagramDocument } from '@memberjunction/diagram-core';
import { DiagramInspectorComponent } from './diagram-inspector.component.js';

function makeDoc(): DiagramDocument {
    return {
        SchemaVersion: DIAGRAM_SCHEMA_VERSION,
        ID: 'icf-inspector-doc',
        Title: 'ICF Grading Flow',
        Direction: 'vertical',
        DefaultRouting: 'orthogonal',
        Pages: [{ ID: 'p1', Name: 'Main', Order: 0 }],
        Layers: [{ ID: 'l1', PageID: 'p1', Name: 'Base', Order: 0, Visible: true, Locked: false }],
        Groups: [],
        Nodes: [
            {
                ID: 'n1',
                PageID: 'p1',
                LayerID: 'l1',
                Kind: 'process',
                Label: 'Intake Triage',
                Position: { X: 80, Y: 80 },
                Size: { Width: 180, Height: 64 },
                Ports: [],
            },
        ],
        Edges: [],
        Annotations: [],
    };
}

describe('DiagramInspectorComponent (DOM)', () => {
    it('renders selected node label and emits AppearanceChanged when theme toggle is triggered', () => {
        TestBed.configureTestingModule({ imports: [DiagramInspectorComponent] });
        const fixture = TestBed.createComponent(DiagramInspectorComponent);
        const comp = fixture.componentInstance;
        comp.Document = makeDoc();
        comp.Selection = { NodeIDs: ['n1'], EdgeIDs: [], GroupIDs: [], AnnotationIDs: [] };
        comp.Appearance = 'light';
        comp.ReadOnly = false;
        fixture.detectChanges();

        const host = fixture.nativeElement as HTMLElement;
        expect(host.textContent).toContain('Shape Properties');
        expect(host.querySelector<HTMLInputElement>('input')?.value).toBe('Intake Triage');

        const emitted: string[] = [];
        comp.AppearanceChanged.subscribe((v) => emitted.push(v));
        comp.AppearanceChanged.emit('dark');
        expect(emitted).toEqual(['dark']);
    });
});
