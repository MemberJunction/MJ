import { Component, Input, OnDestroy, OnInit, ViewChild } from '@angular/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderComponentFixture } from '@memberjunction/ng-test-utils';
import {
  BuildWhiteboardExportSvg,
  ComputeWhiteboardConnectorGeometry,
  ComputeWhiteboardExportBounds,
  MIN_WHITEBOARD_ARTIFACT_HEIGHT_PX,
  MIN_WHITEBOARD_ARTIFACT_WIDTH_PX,
  TranslateWhiteboardSvgPath,
  WHITEBOARD_RESTRICTED_CARD_LABEL,
  type WhiteboardArtifactItem,
  type WhiteboardConnectorItem,
  type WhiteboardNativeWidgetHandler,
} from '@memberjunction/whiteboard-core';
import {
  RealtimeWhiteboardBoardComponent,
  type WhiteboardNativeWidgetIntentEvent,
} from './whiteboard-board.component';
import { RealtimeWhiteboardHostComponent } from './whiteboard-host.component';
import { WhiteboardState } from './whiteboard-state';

@Component({
  standalone: true,
  selector: 'test-native-slot-stub',
  template: `<div class="native-slot-stub" [attr.data-artifact-id]="Item.ArtifactID" [attr.data-leaf]="Item.ArtifactType">{{ Item.Title }}</div>`,
})
class TestNativeSlotStubComponent implements OnInit, OnDestroy {
  @Input({ required: true }) Item!: WhiteboardArtifactItem;
  @Input({ required: true }) RegisterNativeHandler!: (handler: WhiteboardNativeWidgetHandler) => () => void;
  private unregister: (() => void) | null = null;

  public ngOnInit(): void {
    const item = this.Item;
    this.unregister = this.RegisterNativeHandler({
      LeafType: item.ArtifactType,
      ItemID: item.ID,
      DocumentToken: `tok-${item.ID}`,
      GetAllowedActions: () => ['fit', 'focusElement', 'goToPage', 'open', 'refresh'],
      Inspect: () => ({
        Outline: `widget "${item.Title ?? item.ArtifactType}"\nleaf: ${item.ArtifactType}`,
        State: { PageID: item.PageID ?? 'page-1', Zoom: 1 },
      }),
      InvokeAction: (action, payload) => ({ ok: true, action, payload }),
    });
  }

  public ngOnDestroy(): void {
    this.unregister?.();
    this.unregister = null;
  }
}

@Component({
  standalone: true,
  selector: 'test-whiteboard-native-host-harness',
  imports: [RealtimeWhiteboardHostComponent, TestNativeSlotStubComponent],
  template: `
    <ng-template #nativeTpl let-item let-register="RegisterNativeHandler">
      <test-native-slot-stub [Item]="item" [RegisterNativeHandler]="register" />
    </ng-template>
    <mj-realtime-whiteboard-host
      #wbHost
      [State]="State"
      [ReadOnly]="ReadOnly"
      [NativeWidgetTemplate]="UseTemplate ? nativeTpl : null"
      (NativeWidgetIntent)="Intents.push($event)"
    />
  `,
})
class TestNativeHostHarnessComponent {
  @Input({ required: true }) State!: WhiteboardState;
  @Input() ReadOnly = false;
  @Input() UseTemplate = true;
  @ViewChild('wbHost', { static: true }) Host!: RealtimeWhiteboardHostComponent;
  public Intents: WhiteboardNativeWidgetIntentEvent[] = [];
}

const ICF_DIAGRAM_ID = 'aa111111-1111-4111-8111-111111111111';
const ICF_WORKFLOW_ID = 'bb222222-2222-4222-8222-222222222222';

describe('PR3-S03: Native Whiteboard template slots, isolation, broker callbacks, snap guides, keyboard & connector PathD', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('mounts typed native templates without iframes, keeps HTML widgets isolated, and routes broker commands', async () => {
    const state = new WhiteboardState();
    const diag = state.AddItem({
      Kind: 'artifact',
      ArtifactID: ICF_DIAGRAM_ID,
      ArtifactType: 'Diagram',
      Mode: 'Live',
      PageID: 'page-1',
      Title: 'ICF Architecture Map',
      X: 40,
      Y: 60,
      W: 420,
      H: 260,
    }, 'user') as WhiteboardArtifactItem;
    const htmlItem = state.AddItem({
      Kind: 'html',
      X: 520,
      Y: 60,
      W: 320,
      H: 220,
      Html: '<p>Sandboxed</p>',
      Title: 'HTML Widget',
    }, 'agent')!;

    const fix = renderComponentFixture(TestNativeHostHarnessComponent, {
      inputs: { State: state, UseTemplate: true },
    });
    fix.detectChanges();

    const card = fix.nativeElement.querySelector(`.artifact-card[data-item-id="${diag.ID}"]`) as HTMLElement | null;
    expect(card).not.toBeNull();
    // Native artifact card mounts the typed slot and NEVER mounts a sandboxed iframe
    expect(card!.querySelector('.native-slot-stub')?.textContent).toContain('ICF Architecture Map');
    expect(card!.querySelector('iframe')).toBeNull();

    // HTML widget stays strictly isolated inside its own sandboxed iframe
    const htmlFrame = fix.nativeElement.querySelector(`iframe.html-card__frame[data-item-id="${htmlItem.ID}"]`);
    expect(htmlFrame).not.toBeNull();
    expect(htmlFrame?.getAttribute('sandbox')).toBe('allow-scripts');

    // Broker routes inspect + allowlisted call cleanly to the registered native target
    const inspectJson = await fix.componentInstance.Host.ApplyAgentToolAsync(
      'Whiteboard_InspectWidget',
      JSON.stringify({ itemId: diag.ID }),
    );
    const inspectResult = JSON.parse(inspectJson) as { success: boolean; outline?: string };
    expect(inspectResult.success).toBe(true);
    expect(inspectResult.outline).toContain('ICF Architecture Map');

    const callJson = await fix.componentInstance.Host.ApplyAgentToolAsync(
      'Whiteboard_CallWidget',
      JSON.stringify({ itemId: diag.ID, action: 'fit' }),
    );
    const callResult = JSON.parse(callJson) as { success: boolean; result?: Record<string, unknown> };
    expect(callResult.success).toBe(true);
    expect(callResult.result?.['action']).toBe('fit');
  });

  it('renders masked fallback when no template is supplied and supports keyboard nudge & Enter open intent', () => {
    const state = new WhiteboardState();
    const wf = state.AddItem({
      Kind: 'artifact',
      ArtifactID: ICF_WORKFLOW_ID,
      ArtifactType: 'Workflow',
      Mode: 'Frozen',
      Title: 'ICF Cup Judging',
      X: 100,
      Y: 120,
      W: 400,
      H: 260,
    }, 'user') as WhiteboardArtifactItem;

    const fix = renderComponentFixture(TestNativeHostHarnessComponent, {
      inputs: { State: state, UseTemplate: false },
    });
    fix.detectChanges();

    const card = fix.nativeElement.querySelector(`.artifact-card[data-item-id="${wf.ID}"]`) as HTMLElement;
    expect(card.textContent).toContain(WHITEBOARD_RESTRICTED_CARD_LABEL);

    // Shift+ArrowRight nudges card by +10px
    card.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }));
    fix.detectChanges();
    expect((state.GetItem(wf.ID) as WhiteboardArtifactItem).X).toBe(110);

    // Enter emits open host intent
    card.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    fix.detectChanges();
    expect(fix.componentInstance.Intents).toHaveLength(1);
    expect(fix.componentInstance.Intents[0]).toMatchObject({
      ItemID: wf.ID,
      ArtifactID: ICF_WORKFLOW_ID,
      ArtifactType: 'Workflow',
      Action: 'open',
    });
  });

  it('renders shared orthogonal connector PathD matching SVG export and paints magnetic snap guides during drag', () => {
    const state = new WhiteboardState();
    const left = state.AddItem({
      Kind: 'artifact',
      ArtifactID: ICF_DIAGRAM_ID,
      ArtifactType: 'Diagram',
      Mode: 'Live',
      Title: 'Left Card',
      X: 60,
      Y: 100,
      W: 260,
      H: 180,
    }, 'user')!;
    const midObstacle = state.AddItem({
      Kind: 'shape',
      Shape: 'rect',
      X: 380,
      Y: 80,
      W: 140,
      H: 220,
      Label: 'Blocker',
    }, 'user')!;
    const right = state.AddItem({
      Kind: 'artifact',
      ArtifactID: ICF_WORKFLOW_ID,
      ArtifactType: 'Workflow',
      Mode: 'Live',
      Title: 'Right Card',
      X: 600,
      Y: 100,
      W: 260,
      H: 180,
    }, 'user')!;
    const conn = state.AddItem({
      Kind: 'connector',
      FromItemID: left.ID,
      ToItemID: right.ID,
      Routing: 'orthogonal',
    }, 'user') as WhiteboardConnectorItem;

    const fix = renderComponentFixture(RealtimeWhiteboardBoardComponent, {
      inputs: { State: state },
    });
    fix.detectChanges();

    const board = fix.componentInstance;
    const expected = ComputeWhiteboardConnectorGeometry(conn, state);
    expect(board.ConnectorPath(conn)).toBe(expected.PathD);
    expect(board.ConnectorArrow(conn)).toBe(expected.ArrowPathD);

    const bounds = ComputeWhiteboardExportBounds(state);
    const svg = BuildWhiteboardExportSvg(state);
    expect(svg).toContain(`d="${TranslateWhiteboardSvgPath(expected.PathD, bounds.X, bounds.Y)}"`);

    // Simulate dragging midObstacle horizontally so its top edge snaps to left/right Y=100
    board.Interaction = {
      Type: 'move',
      ItemID: midObstacle.ID,
      StartX: 380,
      StartY: 80,
      OrigBounds: state.ItemBounds(midObstacle),
      DX: 0,
      DY: 0,
      Moved: true,
      Group: false,
    };
    const canvasEl = fix.nativeElement.querySelector('.board-canvas') as HTMLElement;
    vi.spyOn(canvasEl, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, width: 1200, height: 800, right: 1200, bottom: 800, x: 0, y: 0, toJSON: () => ({}),
    });
    const clientX = board.PanX + 380 * board.Zoom;
    const clientY = board.PanY + 98 * board.Zoom;
    board.OnWindowPointerMove(new MouseEvent('pointermove', { clientX, clientY }) as PointerEvent);
    fix.changeDetectorRef.markForCheck();
    fix.detectChanges();

    expect(board.ActiveSnapGuides.some((g) => g.Axis === 'horizontal' && g.Coordinate === 100)).toBe(true);
    expect(fix.nativeElement.querySelectorAll('line.wb-snap-guide').length).toBeGreaterThan(0);

    // Live drag reroutes orthogonal connectors dynamically using transient bounds
    const draggedPath = board.ConnectorPath(conn);
    expect(draggedPath).not.toBe(expected.PathD);

    board.OnWindowPointerUp();
    fix.changeDetectorRef.markForCheck();
    fix.detectChanges();
    expect(board.ActiveSnapGuides).toHaveLength(0);

    // Resizing a native artifact card clamps live preview at MIN_WHITEBOARD_ARTIFACT_WIDTH_PX x MIN_WHITEBOARD_ARTIFACT_HEIGHT_PX
    board.Interaction = {
      Type: 'resize',
      ItemID: left.ID,
      Handle: 'se',
      StartX: 320,
      StartY: 280,
      OrigBounds: state.ItemBounds(left),
      CurBounds: state.ItemBounds(left),
      MinW: MIN_WHITEBOARD_ARTIFACT_WIDTH_PX,
      MinH: MIN_WHITEBOARD_ARTIFACT_HEIGHT_PX,
      Moved: true,
    };
    board.OnWindowPointerMove(new MouseEvent('pointermove', {
      clientX: board.PanX + 100 * board.Zoom,
      clientY: board.PanY + 120 * board.Zoom,
    }) as PointerEvent);
    expect(board.ItemW(left)).toBe(MIN_WHITEBOARD_ARTIFACT_WIDTH_PX);
    expect(board.ItemH(left)).toBe(MIN_WHITEBOARD_ARTIFACT_HEIGHT_PX);
    board.OnWindowPointerUp();
  });
});
