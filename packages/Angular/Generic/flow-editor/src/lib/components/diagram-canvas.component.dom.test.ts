import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import type { DiagramDocument } from '@memberjunction/diagram-core';
import { DiagramCanvasComponent } from './diagram-canvas.component';

function buildTestDocument(): DiagramDocument {
  return {
    ID: 'ng-diagram-test',
    Title: 'Data Pipeline',
    Direction: 'horizontal',
    DefaultRouting: 'orthogonal',
    Groups: [
      {
        ID: 'g-ingest',
        Kind: 'swimlane',
        Label: 'Ingestion',
        Position: { X: 20, Y: 20 },
        Size: { Width: 560, Height: 220 },
      },
    ],
    Nodes: [
      {
        ID: 'a',
        Kind: 'start-end',
        Label: 'Webhook',
        Position: { X: 60, Y: 90 },
        Size: { Width: 160, Height: 64 },
        GroupID: 'g-ingest',
        Ports: [{ ID: 'a-out', Direction: 'output', Side: 'right' }],
      },
      {
        ID: 'b',
        Kind: 'process',
        Label: 'Transform',
        Subtitle: 'Normalize rows',
        Position: { X: 340, Y: 80 },
        Size: { Width: 200, Height: 88 },
        GroupID: 'g-ingest',
        Ports: [{ ID: 'b-in', Direction: 'input', Side: 'left' }],
      },
    ],
    Edges: [
      { ID: 'e1', SourceNodeID: 'a', SourcePortID: 'a-out', TargetNodeID: 'b', TargetPortID: 'b-in', Label: 'JSON event' },
    ],
  };
}

describe('DiagramCanvasComponent (<mj-diagram-canvas>)', () => {
  it('mounts MJDiagramCanvasController, forwards Before*/After* events, exports SVG/Mermaid, and cleans up on destroy', () => {
    TestBed.configureTestingModule({
      imports: [DiagramCanvasComponent],
    });

    const fixture = TestBed.createComponent(DiagramCanvasComponent);
    const cmp = fixture.componentInstance;
    cmp.Document = buildTestDocument();
    cmp.AriaLabel = 'Data pipeline architecture';
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(cmp.Controller).not.toBeNull();
    expect(el.querySelectorAll('.mj-diagram-node').length).toBe(2);
    expect(el.querySelectorAll('.mj-diagram-edge-path').length).toBe(1);
    expect(el.querySelector('.mj-diagram-edge-label')?.textContent).toBe('JSON event');

    // Verify cancelable BeforeSelectionChange veto works synchronously across Angular EventEmitter
    const afterSpy = vi.fn();
    cmp.BeforeSelectionChange.subscribe((args) => {
      if (args.NextSelection.NodeIDs.includes('b')) args.Cancel = true;
    });
    cmp.AfterSelectionChange.subscribe(afterSpy);
    expect(cmp.Select({ NodeIDs: ['b'] })).toBe(false);
    expect(afterSpy).not.toHaveBeenCalled();

    expect(cmp.Select({ NodeIDs: ['a'] })).toBe(true);
    expect(afterSpy).toHaveBeenCalledTimes(1);

    expect(cmp.ExportSvg()).toContain('Webhook');
    expect(cmp.ExportMermaid()).toContain('flowchart LR');

    const ctrl = cmp.Controller!;
    fixture.destroy();
    expect(ctrl.IsDestroyed).toBe(true);
  });

  it('preserves undo history when host echoes DocumentChanged back into [Document] and honors Document defaults (M16, M17)', () => {
    TestBed.configureTestingModule({
      imports: [DiagramCanvasComponent],
    });

    const fixture = TestBed.createComponent(DiagramCanvasComponent);
    const cmp = fixture.componentInstance;
    const verticalCurvedDoc: DiagramDocument = {
      ...buildTestDocument(),
      Direction: 'vertical',
      DefaultRouting: 'curved',
      GridSize: 24,
    };
    cmp.Document = verticalCurvedDoc;
    // Simulate typical Angular two-way pattern: (DocumentChanged)="doc = $event.Document"
    cmp.DocumentChanged.subscribe((args) => {
      cmp.Document = args.Document;
    });
    fixture.detectChanges();

    // Unbound inputs must NOT override the document's own Direction / DefaultRouting (M16)
    expect(cmp.ExportMermaid()).toContain('flowchart TD');
    expect(cmp.ExportSvg()).toContain(' C ');

    // Perform a local edit via stencil palette -> host echoes Document back -> undo stack stays intact (M17)
    const addBtn = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('[data-stencil-kind="process"]')!;
    addBtn.click();
    expect(cmp.Controller?.Document.Nodes.length).toBe(3);
    expect(cmp.CanUndo).toBe(true);
    expect(cmp.Undo()).toBe(true);
    expect(cmp.Controller?.Document.Nodes.length).toBe(2);

    fixture.destroy();
  });

  it('resets controlled history on document ID switch and preserves toolbar toggles on unrelated input changes (R3-H1, R3-L1)', () => {
    TestBed.configureTestingModule({
      imports: [DiagramCanvasComponent],
    });

    const fixture = TestBed.createComponent(DiagramCanvasComponent);
    const cmp = fixture.componentInstance;
    cmp.Controlled = true;
    cmp.Document = { ...buildTestDocument(), ID: 'A' };
    fixture.detectChanges();

    // Same-document edit records history in controlled mode
    const editedA: DiagramDocument = { ...buildTestDocument(), ID: 'A', Title: 'Updated A' };
    cmp.Document = editedA;
    expect(cmp.CanUndo).toBe(true);

    // Switching to a different document ID resets controlled history cleanly (R3-H1)
    cmp.Document = { ...buildTestDocument(), ID: 'B' };
    expect(cmp.CanUndo).toBe(false);

    // Toggling ShowStatusBar must NOT clobber toolbar-selected grid visibility or routing style (R3-L1)
    const el = fixture.nativeElement as HTMLElement;
    const gridBtn = el.querySelector<HTMLButtonElement>('[data-tool-id="grid"]')!;
    const routeBtn = el.querySelector<HTMLButtonElement>('[data-tool-id="routing"]')!;
    gridBtn.click();
    routeBtn.click();
    expect(el.querySelector('.mj-diagram-stage')?.classList.contains('mj-diagram-stage--grid')).toBe(false);
    expect(cmp.ExportSvg()).toContain(' C ');

    cmp.ShowStatusBar = false;
    expect(el.querySelector('.mj-diagram-stage')?.classList.contains('mj-diagram-stage--grid')).toBe(false);
    expect(cmp.ExportSvg()).toContain(' C ');

    fixture.destroy();
  });
});
