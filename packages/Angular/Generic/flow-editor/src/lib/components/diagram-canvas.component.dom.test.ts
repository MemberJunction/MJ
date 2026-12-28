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
});
