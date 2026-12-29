import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Component, Input, ViewChild } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { renderComponentFixture, query, queryAll } from '@memberjunction/ng-test-utils';
import {
  MediaAnnotationOverlayComponent,
} from './media-annotation-overlay.component';
import {
  ComputeContainedMediaRect,
  type MediaAnnotationStroke,
  type MediaAnnotationTool,
} from './annotation-models';

@Component({
  standalone: true,
  imports: [MediaAnnotationOverlayComponent],
  template: `
    <mj-media-annotation-overlay
      [Strokes]="Strokes"
      [LaserStrokes]="LaserStrokes"
      [LocalIdentity]="LocalIdentity"
      [AllowAnnotations]="AllowAnnotations"
      [IsHost]="IsHost"
      [MediaWidth]="MediaWidth"
      [MediaHeight]="MediaHeight"
      [AnnotationEnabled]="AnnotationEnabled"
      [ActiveTool]="ActiveTool"
      [LaserFadeMs]="LaserFadeMs"
      (StrokeCommitted)="Committed.push($event)"
      (LaserPointerMoved)="Lasers.push($event)"
      (UndoRequested)="UndoCount = UndoCount + 1"
      (ClearMineRequested)="ClearMineCount = ClearMineCount + 1"
      (ClearAllRequested)="ClearAllCount = ClearAllCount + 1"
      (AllowAnnotationsChange)="LockChanges.push($event)"
    ></mj-media-annotation-overlay>
  `,
})
class AnnotationOverlayHostComponent {
  @ViewChild(MediaAnnotationOverlayComponent) public Overlay!: MediaAnnotationOverlayComponent;
  @Input() public Strokes: MediaAnnotationStroke[] = [];
  @Input() public LaserStrokes: MediaAnnotationStroke[] = [];
  @Input() public LocalIdentity = 'alice';
  @Input() public AllowAnnotations = true;
  @Input() public IsHost = false;
  @Input() public MediaWidth = 1920;
  @Input() public MediaHeight = 1080;
  @Input() public AnnotationEnabled = true;
  @Input() public ActiveTool: MediaAnnotationTool = 'pen';
  @Input() public LaserFadeMs = 200;

  public readonly Committed: MediaAnnotationStroke[] = [];
  public readonly Lasers: MediaAnnotationStroke[] = [];
  public readonly LockChanges: boolean[] = [];
  public UndoCount = 0;
  public ClearMineCount = 0;
  public ClearAllCount = 0;
}

function requireSvgCanvas(fixture: ComponentFixture<AnnotationOverlayHostComponent>): SVGSVGElement {
  const el = query(fixture, '[data-testid="annotation-svg-canvas"]');
  if (el === null) {
    throw new Error('Expected annotation SVG canvas element');
  }
  return el as SVGSVGElement;
}

describe('MediaAnnotationOverlayComponent (DOM)', () => {
  let hostBox = new DOMRect(0, 0, 1280, 720);

  beforeEach(() => {
    hostBox = new DOMRect(0, 0, 1280, 720);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => hostBox);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('projects normalized 0..1 SVG coordinates accurately across 16:9 and letterboxed portrait aspect ratios', () => {
    const f = renderComponentFixture(AnnotationOverlayHostComponent, {
      inputs: {
        Strokes: [
          {
            ID: 'box-1',
            AuthorIdentity: 'alice',
            Tool: 'box',
            Color: 'var(--mj-status-error)',
            Width: 4,
            Points: [
              { X: 0.25, Y: 0.25 },
              { X: 0.75, Y: 0.75 },
            ],
            CreatedAt: 1000,
          },
          {
            ID: 'arrow-1',
            AuthorIdentity: 'alice',
            Tool: 'arrow',
            Color: 'var(--mj-brand-primary)',
            Width: 4,
            Points: [
              { X: 0.1, Y: 0.2 },
              { X: 0.9, Y: 0.8 },
            ],
            CreatedAt: 1100,
          },
        ],
        MediaWidth: 1920,
        MediaHeight: 1080,
      },
    });
    f.detectChanges();

    const svg = requireSvgCanvas(f);
    expect(svg.getAttribute('viewBox')).toBe('0 0 1000 1000');
    expect(svg.getAttribute('data-viewport-rect')).toBe('0,0,1280,720');

    // Box renders in normalized 0..1000 SVG space regardless of viewport size
    const rectEl = query(f, 'rect[data-stroke-id="box-1"]') as Element;
    expect(rectEl.getAttribute('x')).toBe('250');
    expect(rectEl.getAttribute('y')).toBe('250');
    expect(rectEl.getAttribute('width')).toBe('500');
    expect(rectEl.getAttribute('height')).toBe('500');

    // Switch viewport to 800x900 portrait: 1920x1080 video fits inside 800x450 centered at top=225
    hostBox = new DOMRect(0, 0, 800, 900);
    f.componentInstance.Overlay.RefreshViewportRect();
    f.detectChanges();

    expect(svg.getAttribute('data-viewport-rect')).toBe('0,225,800,450');
    expect(ComputeContainedMediaRect(800, 900, 1920, 1080)).toEqual({
      Left: 0,
      Top: 225,
      Width: 800,
      Height: 450,
    });
  });

  it('draws pen, highlighter, arrow, box, and auto-fading laser pointer strokes', () => {
    vi.useFakeTimers();
    const f = renderComponentFixture(AnnotationOverlayHostComponent, {
      inputs: { LaserFadeMs: 200 },
    });
    f.detectChanges();

    const svg = requireSvgCanvas(f);
    vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1000, 500));
    const dispatchPointer = (type: string, x: number, y: number) =>
      svg.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y }));

    // Pen stroke
    dispatchPointer('pointerdown', 100, 100);
    dispatchPointer('pointermove', 500, 250);
    dispatchPointer('pointerup', 500, 250);
    f.detectChanges();

    expect(f.componentInstance.Committed).toHaveLength(1);
    expect(f.componentInstance.Committed[0].Tool).toBe('pen');
    expect(f.componentInstance.Committed[0].Points).toEqual([
      { X: 0.1, Y: 0.2 },
      { X: 0.5, Y: 0.5 },
    ]);

    // Highlighter + Arrow + Box
    (query(f, '[data-testid="annotate-tool-highlighter"]') as HTMLButtonElement).click();
    dispatchPointer('pointerdown', 200, 100);
    dispatchPointer('pointerup', 400, 200);

    (query(f, '[data-testid="annotate-tool-arrow"]') as HTMLButtonElement).click();
    dispatchPointer('pointerdown', 200, 250);
    dispatchPointer('pointermove', 800, 400);
    dispatchPointer('pointerup', 800, 400);

    (query(f, '[data-testid="annotate-tool-box"]') as HTMLButtonElement).click();
    dispatchPointer('pointerdown', 300, 100);
    dispatchPointer('pointermove', 700, 300);
    dispatchPointer('pointerup', 700, 300);
    f.detectChanges();

    expect(f.componentInstance.Committed.map((s) => s.Tool)).toEqual(['pen', 'highlighter', 'arrow', 'box']);

    // Laser pointer fades automatically after LaserFadeMs
    (query(f, '[data-testid="annotate-tool-laser"]') as HTMLButtonElement).click();
    dispatchPointer('pointerdown', 500, 250);
    dispatchPointer('pointerup', 500, 250);
    f.detectChanges();

    expect(f.componentInstance.Lasers).toHaveLength(1);
    expect(queryAll(f, '.mj-annot__laser')).toHaveLength(1);

    vi.advanceTimersByTime(250);
    f.detectChanges();
    expect(queryAll(f, '.mj-annot__laser')).toHaveLength(0);
  });

  it('supports undo, clear mine / clear all, and host allowAnnotations lock enforcement', () => {
    const f = renderComponentFixture(AnnotationOverlayHostComponent, {
      inputs: {
        IsHost: false,
        AllowAnnotations: true,
        Strokes: [
          {
            ID: 'mine-1',
            AuthorIdentity: 'alice',
            Tool: 'pen',
            Color: 'var(--mj-status-error)',
            Width: 4,
            Points: [{ X: 0.1, Y: 0.1 }, { X: 0.2, Y: 0.2 }],
            CreatedAt: 1000,
          },
        ],
      },
    });
    f.detectChanges();

    (query(f, '[data-testid="annotate-undo"]') as HTMLButtonElement).click();
    (query(f, '[data-testid="annotate-clear-mine"]') as HTMLButtonElement).click();
    expect(f.componentInstance.UndoCount).toBe(1);
    expect(f.componentInstance.ClearMineCount).toBe(1);
    expect(query(f, '[data-testid="annotate-clear-all"]')).toBeNull();

    // Non-host locked out when AllowAnnotations is false
    f.componentRef.setInput('AllowAnnotations', false);
    f.detectChanges();
    expect(query(f, '[data-testid="annotate-locked-badge"]')).not.toBeNull();
    const svg = requireSvgCanvas(f);
    svg.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 100, clientY: 100 }));
    svg.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, cancelable: true, button: 0, clientX: 200, clientY: 200 }));
    expect(f.componentInstance.Committed).toEqual([]);

    // Host retains drawing + lock/clear-all controls
    f.componentRef.setInput('IsHost', true);
    f.detectChanges();
    (query(f, '[data-testid="annotate-clear-all"]') as HTMLButtonElement).click();
    (query(f, '[data-testid="annotate-lock-toggle"]') as HTMLButtonElement).click();
    expect(f.componentInstance.ClearAllCount).toBe(1);
    expect(f.componentInstance.LockChanges).toEqual([true]);
  });
});
