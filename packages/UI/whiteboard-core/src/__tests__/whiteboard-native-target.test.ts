import { describe, expect, it, vi } from 'vitest';
import {
  BuildWhiteboardExportSvg,
  ComputeWhiteboardAlignmentGuides,
  ComputeWhiteboardConnectorGeometry,
  ComputeWhiteboardExportBounds,
  SanitizeWhiteboardNativeWidgetState,
  SerializeWhiteboardNativeWidgetState,
  TranslateWhiteboardSvgPath,
  WHITEBOARD_WIDGET_STATE_MAX_CHARS,
  WhiteboardState,
  WhiteboardWidgetBroker,
  type WhiteboardArtifactItem,
  type WhiteboardConnectorItem,
  type WhiteboardNativeWidgetActionName,
  type WhiteboardNativeWidgetBrokerCallbacks,
  type WhiteboardNativeWidgetHandler,
  type WhiteboardWidgetBrokerHost,
} from '../index.js';

const ICF_DIAGRAM_ID = 'd1000000-0000-4000-8000-000000000001';
const ICF_WORKFLOW_ID = 'w2000000-0000-4000-8000-000000000002';

function createBrokerHost(): {
  host: WhiteboardWidgetBrokerHost;
  mounts: string[];
  unmounts: string[];
  states: Map<string, string>;
} {
  const mounts: string[] = [];
  const unmounts: string[] = [];
  const states = new Map<string, string>();
  const host: WhiteboardWidgetBrokerHost = {
    RequestMount: (itemId) => mounts.push(itemId),
    ReleaseMount: (itemId) => unmounts.push(itemId),
    GetRestoreState: (itemId) => states.get(itemId) ?? null,
    StateChanged: (itemId, json) => {
      states.set(itemId, json);
    },
  };
  return { host, mounts, unmounts, states };
}

function makeArtifactItem(id: string, type: 'Diagram' | 'Workflow', x = 100, y = 100): WhiteboardArtifactItem {
  return {
    ID: id,
    Kind: 'artifact',
    Author: 'user',
    Z: 1,
    ArtifactID: type === 'Diagram' ? ICF_DIAGRAM_ID : ICF_WORKFLOW_ID,
    ArtifactType: type,
    Mode: 'Live',
    Title: type === 'Diagram' ? 'ICF Intake Diagram' : 'ICF Cup Judging Workflow',
    X: x,
    Y: y,
    W: 480,
    H: 320,
  };
}

describe('PR3-S02: Native widget broker lifecycle, target bounds, snap guides & detach parity', () => {
  it('registers trusted Diagram & Workflow factories, routes inspect/call/operate/restoreState, and enforces bounds', async () => {
    const { host, states } = createBrokerHost();
    states.set('artifact-1', JSON.stringify({ PageID: 'page-2', Zoom: 1.25, PanX: 40, PanY: -20, SecretLeak: 'drop-me' }));

    const broker = new WhiteboardWidgetBroker(host);
    const restored: Array<Record<string, unknown>> = [];
    const disposed = vi.fn();

    broker.RegisterNativeWidgetFactory('Diagram', ({ Item, DocumentToken }) => {
      const handler: WhiteboardNativeWidgetHandler = {
        LeafType: 'Diagram',
        ItemID: Item.ID,
        DocumentToken,
        GetAllowedActions: () => ['fit', 'focusElement', 'goToPage', 'open', 'refresh', 'requestFreeze', 'requestEdit'],
        Inspect: () => ({
          Outline: 'widget "ICF Intake Diagram"\npage: page-2 (4 nodes, 3 edges)',
          State: { PageID: 'page-2', Zoom: 1.25 },
        }),
        InvokeAction: (action, payload) => ({ handled: action, payload }),
        Operate: (steps) => ({
          Steps: steps.map(() => ({ Ok: true })),
          Outline: 'widget "ICF Intake Diagram"\nfocused step',
        }),
        RestoreState: (s) => {
          restored.push(s as unknown as Record<string, unknown>);
        },
        Dispose: disposed,
      };
      return handler;
    });

    expect(broker.HasNativeWidgetFactory('Diagram')).toBe(true);
    expect(broker.HasNativeWidgetFactory('Workflow')).toBe(false);
    expect(broker.ListRegisteredNativeLeaves()).toEqual(['Diagram']);

    // Rejects untrusted leaf keys
    expect(() => broker.RegisterNativeWidgetFactory('HTML' as 'Diagram', () => {
      throw new Error('should not register');
    })).toThrow(/Unsupported native whiteboard widget leaf/);

    const target = broker.MountNativeWidget({
      Item: makeArtifactItem('artifact-1', 'Diagram'),
      DocumentToken: 'doc-token-1',
      ReadOnly: false,
    });
    expect(target).not.toBeNull();
    expect(broker.IsReady('artifact-1')).toBe(true);

    // Restore delivered sanitized local viewport/page only (stripped SecretLeak)
    expect(restored).toEqual([{ PageID: 'page-2', Zoom: 1.25, PanX: 40, PanY: -20 }]);

    // Inspect succeeds through standard broker.Send
    const inspectOut = await broker.Send({ ItemID: 'artifact-1', Op: 'inspect', Args: {}, ByAgent: true });
    expect(inspectOut.Ok).toBe(true);
    if (inspectOut.Ok) {
      const rec = inspectOut.Result as Record<string, unknown>;
      expect(String(rec['outline'])).toContain('ICF Intake Diagram');
    }

    // Allowlisted call succeeds
    const callOk = await broker.Send({
      ItemID: 'artifact-1',
      Op: 'call',
      Args: { action: 'goToPage', payload: { pageId: 'page-3' } },
    });
    expect(callOk.Ok).toBe(true);

    // Non-allowlisted action is rejected
    const callBad = await broker.Send({
      ItemID: 'artifact-1',
      Op: 'call',
      Args: { action: 'evalArbitraryJs', payload: null },
    });
    expect(callBad.Ok).toBe(false);
    if (!callBad.Ok) {
      expect(callBad.Code).toBe('unknown_action');
    }

    // Operate enforces max 5 steps
    const tooManySteps = Array.from({ length: 6 }, (_, i) => ({ target: `n-${i}`, op: 'focus' }));
    const opTooMany = await broker.Send({
      ItemID: 'artifact-1',
      Op: 'operate',
      Args: { steps: tooManySteps },
    });
    expect(opTooMany.Ok).toBe(false);
    if (!opTooMany.Ok) {
      expect(opTooMany.Code).toBe('invalid_args');
    }

    // State update honors 4,000-char limit and local-only fields
    expect(target!.EmitState({ PageID: 'page-3', Zoom: 1.5 })).toBe(true);
    expect(states.get('artifact-1')).toBe('{"PageID":"page-3","Zoom":1.5}');
    expect(SerializeWhiteboardNativeWidgetState({ PageID: 'x'.repeat(WHITEBOARD_WIDGET_STATE_MAX_CHARS + 10) })).toBeNull();
    expect(SanitizeWhiteboardNativeWidgetState({ PageID: 'p1', RawData: 'hidden' })).toEqual({ PageID: 'p1' });

    // Unmount detaches target and invokes Dispose
    broker.UnmountNativeWidget('artifact-1');
    expect(target!.IsDetached).toBe(true);
    expect(disposed).toHaveBeenCalledTimes(1);
    expect(broker.IsReady('artifact-1')).toBe(false);
    broker.Dispose();
  });

  it('rejects oversize replies (> 8,000 chars) and stale replies after token reload or detach', async () => {
    const { host } = createBrokerHost();
    const broker = new WhiteboardWidgetBroker(host);
    let resolveSlow!: (v: { handled: string }) => void;

    broker.RegisterNativeWidgetFactory('Workflow', ({ Item, DocumentToken }) => ({
      LeafType: 'Workflow',
      ItemID: Item.ID,
      DocumentToken,
      GetAllowedActions: () => ['fit', 'open', 'refresh'],
      Inspect: () => ({ Outline: 'widget "ICF Workflow"' }),
      InvokeAction: (action) => {
        if (action === 'refresh') {
          return { huge: 'A'.repeat(8500) };
        }
        return new Promise((resolve) => {
          resolveSlow = resolve;
        });
      },
    }));

    const target = broker.MountNativeWidget({
      Item: makeArtifactItem('artifact-wf', 'Workflow'),
      DocumentToken: 'wf-doc-1',
      ReadOnly: true,
    })!;

    // Oversize reply rejected cleanly
    const bigRes = await broker.Send({
      ItemID: 'artifact-wf',
      Op: 'call',
      Args: { action: 'refresh', payload: null },
    });
    expect(bigRes.Ok).toBe(false);
    if (!bigRes.Ok) {
      expect(bigRes.Error).toContain('8000');
    }

    // In-flight command fails immediately on reload, and late resolution from old token is dropped
    const inFlight = broker.Send({
      ItemID: 'artifact-wf',
      Op: 'call',
      Args: { action: 'open', payload: null },
    });
    // Wait until the queued command has posted to the native target
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    target.BeginReload('wf-doc-2');
    const reloadOutcome = await inFlight;
    expect(reloadOutcome.Ok).toBe(false);
    if (!reloadOutcome.Ok) {
      expect(reloadOutcome.Code).toBe('widget_reloaded');
    }
    // Late promise resolution must not crash or settle anything
    resolveSlow({ handled: 'late' });
    await Promise.resolve();

    broker.Dispose();
  });

  it('computes shared snap guides on drag and maintains detach & export parity for orthogonal connectors', () => {
    const state = new WhiteboardState();
    const cardA = state.AddItem({
      Kind: 'artifact',
      ArtifactID: ICF_DIAGRAM_ID,
      ArtifactType: 'Diagram',
      Mode: 'Live',
      Title: 'Card A',
      X: 100,
      Y: 120,
      W: 300,
      H: 200,
    }, 'user')!;
    const cardB = state.AddItem({
      Kind: 'artifact',
      ArtifactID: ICF_WORKFLOW_ID,
      ArtifactType: 'Workflow',
      Mode: 'Live',
      Title: 'Card B',
      X: 520,
      Y: 124,
      W: 300,
      H: 200,
    }, 'user')!;

    // Dragging Card B near Card A's top edge (Y=120 vs Y=124) snaps to Y=120 and emits a horizontal guide
    const snap = ComputeWhiteboardAlignmentGuides(
      { X: 520, Y: 124, W: 300, H: 200 },
      state.Items,
      (item) => state.ItemBounds(item),
      new Set([cardB.ID]),
      8,
    );
    expect(snap.Position.Y).toBe(120);
    expect(snap.Guides.some((g) => g.Axis === 'horizontal' && g.Coordinate === 120)).toBe(true);

    // Orthogonal connector with waypoint -> remove Card B freezes endpoint cleanly with DOM/export PathD parity
    const conn = state.AddItem({
      Kind: 'connector',
      FromItemID: cardA.ID,
      ToItemID: cardB.ID,
      Routing: 'orthogonal',
      Waypoints: [{ X: 460, Y: 220 }],
    }, 'user') as WhiteboardConnectorItem;

    expect(state.RemoveItem(cardB.ID, 'user')).toBe(true);
    const detached = state.GetItem(conn.ID) as WhiteboardConnectorItem;
    expect(detached.ToItemID).toBeNull();
    expect(detached.ToPoint).toEqual({ X: 670, Y: 224 });

    const geom = ComputeWhiteboardConnectorGeometry(detached, state);
    const bounds = ComputeWhiteboardExportBounds(state);
    const svg = BuildWhiteboardExportSvg(state);
    expect(svg).toContain(`d="${TranslateWhiteboardSvgPath(geom.PathD, bounds.X, bounds.Y)}"`);
    expect(svg).toContain(`d="${TranslateWhiteboardSvgPath(geom.ArrowPathD, bounds.X, bounds.Y)}"`);
  });

  it('propagates dynamic action updates and local viewport state via AttachBrokerCallbacks and clears callbacks on detach', () => {
    const { host, states } = createBrokerHost();
    const actionEvents: Array<{ ItemID: string; Actions: string[] }> = [];
    host.ActionsChanged = (itemId, actions) => {
      actionEvents.push({ ItemID: itemId, Actions: actions.map((a) => a.Name) });
    };
    const broker = new WhiteboardWidgetBroker(host);
    let currentActions: WhiteboardNativeWidgetActionName[] = [];
    let attached: WhiteboardNativeWidgetBrokerCallbacks | null = null;

    broker.MountNativeHandler({
      LeafType: 'Diagram',
      ItemID: 'artifact-dyn',
      DocumentToken: 'tok-dyn-1',
      GetAllowedActions: () => currentActions,
      Inspect: () => ({ Outline: 'widget "ICF Dynamic"' }),
      InvokeAction: () => ({ ok: true }),
      AttachBrokerCallbacks: (cb) => {
        attached = cb;
      },
    });

    expect(attached).not.toBeNull();
    expect(broker.GetActions('artifact-dyn')).toEqual([]);

    // Transition loading -> live populates actions and persists local viewport state
    currentActions = ['fit', 'open', 'goToPage'];
    attached!.EmitActionsChanged();
    expect(broker.GetActions('artifact-dyn').map((a) => a.Name)).toEqual(['fit', 'open', 'goToPage']);
    expect(attached!.EmitState({ PageID: 'page-2', Zoom: 1.5 })).toBe(true);
    expect(states.get('artifact-dyn')).toBe('{"PageID":"page-2","Zoom":1.5}');

    // Transition live -> revoked clears actions immediately
    currentActions = [];
    attached!.EmitActionsChanged();
    expect(broker.GetActions('artifact-dyn')).toEqual([]);
    expect(actionEvents[actionEvents.length - 1]?.Actions).toEqual([]);

    // Detach nulls out callbacks cleanly
    broker.UnmountNativeWidget('artifact-dyn');
    expect(attached).toBeNull();
    broker.Dispose();
  });
});
