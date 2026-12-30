import { describe, expect, it } from 'vitest';
import {
  ApplyWhiteboardAgentTool,
  BuildResizeCommitPatch,
  BuildWhiteboardExportHtml,
  BuildWhiteboardExportSvg,
  ComputeWhiteboardConnectorGeometry,
  ComputeWhiteboardExportBounds,
  IsHtmlBridgeEligibleItem,
  IsNativeArtifactPlacementAllowed,
  IsResizableKind,
  NormalizePersistedWhiteboardArtifactItem,
  TranslateWhiteboardSvgPath,
  WHITEBOARD_RESTRICTED_CARD_LABEL,
  WHITEBOARD_TOOL_NAMES,
  WhiteboardState,
  type WhiteboardArtifactItem,
  type WhiteboardConnectorItem,
} from '../index.js';

const ICF_DIAGRAM_ID = 'a1b2c3d4-1111-4111-8111-111111111111';
const ICF_WORKFLOW_ID = 'b2c3d4e5-2222-4222-8222-222222222222';
const ICF_VERSION_ID = 'c3d4e5f6-3333-4333-8333-333333333333';

describe('PR3-S01: Native Whiteboard artifact items & shared orthogonal connectors', () => {
  it('supports adding, sizing, moving, patching, duplicating, and round-tripping Diagram and Workflow cards', () => {
    const state = new WhiteboardState();
    const diagram = state.AddItem({
      Kind: 'artifact',
      ArtifactID: ICF_DIAGRAM_ID,
      ArtifactType: 'Diagram',
      Mode: 'Live',
      VersionID: ICF_VERSION_ID,
      PageID: 'page-overview',
      Title: 'ICF Member Renewal Architecture',
      BlockRef: {
        BlockID: 'slot-icf-1',
        ArtifactID: ICF_DIAGRAM_ID,
        ArtifactType: 'Diagram',
        Mode: 'Live',
        VersionID: ICF_VERSION_ID,
        PageID: 'page-overview',
      },
      X: 120,
      Y: 80,
      W: 480,
      H: 320,
      Tag: 'architecture',
    }, 'user') as WhiteboardArtifactItem;

    expect(diagram).not.toBeNull();
    expect(diagram.Kind).toBe('artifact');
    expect(state.ItemBounds(diagram)).toEqual({ X: 120, Y: 80, W: 480, H: 320 });
    expect(IsResizableKind('artifact')).toBe(true);
    expect(BuildResizeCommitPatch('artifact', { X: 100, Y: 60, W: 520, H: 360 })).toEqual({
      X: 100, Y: 60, W: 520, H: 360,
    });
    expect(IsHtmlBridgeEligibleItem(diagram)).toBe(false);
    expect(IsNativeArtifactPlacementAllowed(['select', 'connector'])).toBe(true);
    expect(IsNativeArtifactPlacementAllowed(['pan'])).toBe(false);

    // Move + resize + immutable identity guard
    expect(state.MoveItem(diagram.ID, 200, 140, 'user')).toBe(true);
    expect(state.UpdateItem(diagram.ID, {
      W: 540,
      H: 360,
      Mode: 'Frozen',
      Title: 'ICF Architecture (Frozen)',
      Html: '<script>alert(1)</script>',
    }, 'user')).toBe(true);

    const updated = state.GetItem(diagram.ID) as WhiteboardArtifactItem;
    expect(updated.X).toBe(200);
    expect(updated.Y).toBe(140);
    expect(updated.W).toBe(540);
    expect(updated.H).toBe(360);
    expect(updated.Mode).toBe('Frozen');
    expect('Html' in updated).toBe(false);

    // Duplicate creates a new slot without inheriting a slot-bound BlockRef
    const copy = state.DuplicateItem(diagram.ID, 'user') as WhiteboardArtifactItem;
    expect(copy).not.toBeNull();
    expect(copy.ID).not.toBe(diagram.ID);
    expect(copy.X).toBe(216);
    expect(copy.Y).toBe(156);
    expect(copy.BlockRef).toBeUndefined();

    // Compact summary & deltas NEVER expose source content or live KPI data
    const summary = state.BuildSceneSummary();
    const compact = summary.items.find((entry) => entry.id === diagram.ID);
    expect(compact).toMatchObject({
      id: diagram.ID,
      type: 'artifact',
      author: 'user',
      x: 200,
      y: 140,
      w: 540,
      h: 360,
      name: 'ICF Architecture (Frozen)',
      artifactId: ICF_DIAGRAM_ID,
      artifactType: 'Diagram',
      mode: 'Frozen',
      versionId: ICF_VERSION_ID,
      pageId: 'page-overview',
      tag: 'architecture',
    });
    expect(compact?.text).toBeUndefined();

    // Parse / Save / Restore round-trip
    const json = state.ToJSON();
    const rehydrated = WhiteboardState.FromJSON(json);
    const loaded = rehydrated.GetItem(diagram.ID) as WhiteboardArtifactItem;
    expect(loaded).toEqual(updated);
  });

  it('rejects malformed artifact inputs and strips hostile fields on persistence restore', () => {
    const state = new WhiteboardState();
    // Invalid ArtifactType rejected
    const badType = state.AddItem({
      Kind: 'artifact',
      ArtifactID: ICF_DIAGRAM_ID,
      ArtifactType: 'Html' as 'Diagram',
      Mode: 'Live',
      X: 10,
      Y: 10,
      W: 300,
      H: 200,
    }, 'user');
    expect(badType).toBeNull();

    // Non-finite geometry rejected
    const badGeom = state.AddItem({
      Kind: 'artifact',
      ArtifactID: ICF_DIAGRAM_ID,
      ArtifactType: 'Workflow',
      Mode: 'Live',
      X: Number.NaN,
      Y: 10,
      W: 300,
      H: 200,
    }, 'user');
    expect(badGeom).toBeNull();

    // Persisted JSON with extra raw content/KPI/HTML fields gets stripped cleanly
    const normalized = NormalizePersistedWhiteboardArtifactItem({
      ID: 'artifact-9',
      Kind: 'artifact',
      Author: 'agent',
      Z: 4,
      ArtifactID: ICF_WORKFLOW_ID,
      ArtifactType: 'Workflow',
      Mode: 'Frozen',
      Title: 'Claire Dubois Cup Judging Flow',
      X: 40,
      Y: 60,
      W: 440,
      H: 280,
      Html: '<script>steal()</script>',
      RawKpiValue: '$999,999',
    });
    expect(normalized).not.toBeNull();
    expect(normalized?.ArtifactType).toBe('Workflow');
    expect('Html' in (normalized as unknown as Record<string, unknown>)).toBe(false);
    expect('RawKpiValue' in (normalized as unknown as Record<string, unknown>)).toBe(false);
  });

  it('never treats artifact cards as HTML in UpdateContent and renders masked offline cards in HTML & SVG export', () => {
    const state = new WhiteboardState();
    const card = state.AddItem({
      Kind: 'artifact',
      ArtifactID: ICF_WORKFLOW_ID,
      ArtifactType: 'Workflow',
      Mode: 'Live',
      Title: 'ICF Standards <Review>',
      X: 100,
      Y: 100,
      W: 420,
      H: 260,
    }, 'user') as WhiteboardArtifactItem;

    const updateRes = JSON.parse(
      ApplyWhiteboardAgentTool(state, WHITEBOARD_TOOL_NAMES.UpdateContent, JSON.stringify({
        itemId: card.ID,
        html: '<p>hijack</p>',
      })),
    ) as { success: boolean; error?: string };
    expect(updateRes.success).toBe(false);
    expect(updateRes.error).toContain('only apply to HTML widgets');

    const html = BuildWhiteboardExportHtml(state, {
      Title: 'ICF Board',
      AgentName: 'Sage',
      GeneratedAt: '2026-12-29',
    });
    expect(html).toContain('ICF Standards &lt;Review&gt;');
    expect(html).toContain('Workflow &middot; Live');
    expect(html).toContain(WHITEBOARD_RESTRICTED_CARD_LABEL);
    expect(html).not.toContain('class="it htmlw"');
    expect(html).not.toContain('<details');

    const svg = BuildWhiteboardExportSvg(state);
    expect(svg).toContain('ICF Standards &lt;Review&gt;');
    expect(svg).toContain('Workflow · Live');
    expect(svg).toContain(WHITEBOARD_RESTRICTED_CARD_LABEL);
  });

  it('routes new orthogonal card connectors around obstacles with identical PathD in geometry & SVG/HTML export while preserving legacy connectors', () => {
    const state = new WhiteboardState();
    const leftCard = state.AddItem({
      Kind: 'artifact',
      ArtifactID: ICF_DIAGRAM_ID,
      ArtifactType: 'Diagram',
      Mode: 'Live',
      Title: 'ICF Intake',
      X: 40,
      Y: 100,
      W: 240,
      H: 160,
    }, 'user')!;
    const blocker = state.AddItem({
      Kind: 'shape',
      Shape: 'rect',
      X: 360,
      Y: 80,
      W: 160,
      H: 200,
      Label: 'Obstacle Card',
    }, 'user')!;
    const rightCard = state.AddItem({
      Kind: 'artifact',
      ArtifactID: ICF_WORKFLOW_ID,
      ArtifactType: 'Workflow',
      Mode: 'Frozen',
      Title: 'ICF Judging',
      X: 620,
      Y: 100,
      W: 240,
      H: 160,
    }, 'user')!;

    // DrawConnector tool defaults to orthogonal when anchored to an artifact card
    const drawRes = JSON.parse(
      ApplyWhiteboardAgentTool(state, WHITEBOARD_TOOL_NAMES.DrawConnector, JSON.stringify({
        fromId: leftCard.ID,
        toId: rightCard.ID,
      })),
    ) as { success: boolean; itemId?: string };
    expect(drawRes.success).toBe(true);
    const orthoConn = state.GetItem(drawRes.itemId!) as WhiteboardConnectorItem;
    expect(orthoConn.Routing).toBe('orthogonal');

    const geom = ComputeWhiteboardConnectorGeometry(orthoConn, state);
    expect(geom.Routing).toBe('orthogonal');
    expect(geom.Points.length).toBeGreaterThanOrEqual(4);

    // Export SVG & HTML must contain the exact translated PathD and ArrowPathD
    const exportBounds = ComputeWhiteboardExportBounds(state);
    const expectedPathD = TranslateWhiteboardSvgPath(geom.PathD, exportBounds.X, exportBounds.Y);
    const expectedArrowD = TranslateWhiteboardSvgPath(geom.ArrowPathD, exportBounds.X, exportBounds.Y);

    const svg = BuildWhiteboardExportSvg(state);
    expect(svg).toContain(`d="${expectedPathD}"`);
    expect(svg).toContain(`d="${expectedArrowD}"`);

    const html = BuildWhiteboardExportHtml(state, {
      Title: 'ICF Flow Board',
      AgentName: 'Sage',
      GeneratedAt: '2026-12-29',
    });
    expect(html).toContain(`d="${expectedPathD}"`);
    expect(html).toContain(`d="${expectedArrowD}"`);

    // Every orthogonal route elbow sits strictly inside the exported SVG bounds (no detour clipping)
    for (const pt of geom.Points) {
      expect(pt.X).toBeGreaterThanOrEqual(exportBounds.X);
      expect(pt.X).toBeLessThanOrEqual(exportBounds.X + exportBounds.W);
      expect(pt.Y).toBeGreaterThanOrEqual(exportBounds.Y);
      expect(pt.Y).toBeLessThanOrEqual(exportBounds.Y + exportBounds.H);
    }

    // Legacy connector (omitting Routing) keeps legacy <line> export and curved DOM geometry
    const legacy = state.AddItem({
      Kind: 'connector',
      FromItemID: blocker.ID,
      ToPoint: { X: 560, Y: 360 },
    }, 'user') as WhiteboardConnectorItem;
    expect(legacy.Routing).toBeUndefined();
    const legacyGeom = ComputeWhiteboardConnectorGeometry(legacy, state);
    expect(legacyGeom.Routing).toBe('curved');
    expect(BuildWhiteboardExportSvg(state)).toContain('<line x1=');
  });

  it('embeds verified projected SVGs without duplicate width/height XML attributes and masks active/unsafe SVG markup', () => {
    const state = new WhiteboardState();
    const safeCard = state.AddItem({
      Kind: 'artifact',
      ArtifactID: ICF_DIAGRAM_ID,
      ArtifactType: 'Diagram',
      Mode: 'Live',
      Title: 'ICF Championship Operations',
      X: 40,
      Y: 40,
      W: 480,
      H: 320,
    }, 'user') as WhiteboardArtifactItem;
    const hostileCard = state.AddItem({
      Kind: 'artifact',
      ArtifactID: ICF_WORKFLOW_ID,
      ArtifactType: 'Workflow',
      Mode: 'Live',
      Title: 'Hostile Payload Card',
      X: 560,
      Y: 40,
      W: 420,
      H: 260,
    }, 'user') as WhiteboardArtifactItem;

    const svg = BuildWhiteboardExportSvg(state, {
      ArtifactVisuals: {
        [safeCard.ID]: {
          Masked: false,
          SvgMarkup: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400" viewBox="0 0 640 400"><rect width="100" height="50"/></svg>',
        },
        [hostileCard.ID]: {
          Masked: false,
          SvgMarkup: '<svg xmlns="http://www.w3.org/2000/svg"><use href="https://evil.example/a.svg#x"/></svg>',
        },
      },
    });

    // Nested <svg> inside safeCard must carry exactly one width and one height attribute (valid XML)
    const nestedOpenTagMatch = svg.match(/<g data-artifact-id="artifact-1">[\s\S]*?(<svg\b[^>]*>)/);
    expect(nestedOpenTagMatch).not.toBeNull();
    const nestedOpenTag = nestedOpenTagMatch![1]!;
    expect(nestedOpenTag.match(/\bwidth=/g)).toHaveLength(1);
    expect(nestedOpenTag.match(/\bheight=/g)).toHaveLength(1);
    expect(nestedOpenTag).toContain('preserveAspectRatio="xMidYMid meet"');
    expect(nestedOpenTag).toContain('viewBox="0 0 640 400"');

    // Hostile SVG containing external <use href="https://..."> is rejected and masked
    expect(svg).not.toContain('evil.example');
    expect(svg).toContain(WHITEBOARD_RESTRICTED_CARD_LABEL);
  });

  it('replaces artifact items immutably in UpdateItem, rejects invalid patches before beforeMutate, and preserves valid state across save/reload (M6, M7)', () => {
    const state = new WhiteboardState();
    const initial = state.AddItem({
      Kind: 'artifact',
      ArtifactID: ICF_DIAGRAM_ID,
      ArtifactType: 'Diagram',
      Mode: 'Live',
      VersionID: ICF_VERSION_ID,
      PageID: 'page-overview',
      Title: 'ICF Renewal Map',
      BlockRef: {
        BlockID: 'slot-m6-1',
        ArtifactID: ICF_DIAGRAM_ID,
        ArtifactType: 'Diagram',
        Mode: 'Live',
        VersionID: ICF_VERSION_ID,
        PageID: 'page-overview',
      },
      X: 80,
      Y: 60,
      W: 480,
      H: 320,
    }, 'user') as WhiteboardArtifactItem;

    const seqBeforeValidUpdate = state.CurrentSeq;
    const validUpdated = state.UpdateItem(initial.ID, {
      Mode: 'Frozen',
      PageID: 'page-summary',
      BlockRef: {
        BlockID: 'slot-m6-1',
        ArtifactID: ICF_DIAGRAM_ID,
        ArtifactType: 'Diagram',
        Mode: 'Frozen',
        VersionID: ICF_VERSION_ID,
        PageID: 'page-summary',
        FrozenSnapshot: {
          ArtifactContentSnapshot: '{"SceneSchema":1}',
          ArtifactTypeSnapshot: 'Diagram',
          SnapshotContentHash: 'hmac-sha256:deadbeef',
          FrozenAt: '2026-12-29T12:00:00.000Z',
          FrozenByUserID: 'user-1',
          FrozenByUserName: 'ICF Owner',
          SecurityWarningAcknowledged: true,
          VersionPinnedByFreeze: true,
          PagePinnedByFreeze: false,
        },
      },
    }, 'user');
    expect(validUpdated).toBe(true);
    expect(state.CurrentSeq).toBe(seqBeforeValidUpdate + 1);

    // M6: UpdateItem replaces the artifact item immutably with a brand-new object reference
    const afterValid = state.GetItem(initial.ID) as WhiteboardArtifactItem;
    expect(afterValid).not.toBe(initial);
    expect(initial.Mode).toBe('Live');
    expect(afterValid.Mode).toBe('Frozen');
    expect(afterValid.PageID).toBe('page-summary');
    expect(afterValid.BlockRef?.FrozenSnapshot?.VersionPinnedByFreeze).toBe(true);
    expect(afterValid.BlockRef?.FrozenSnapshot?.PagePinnedByFreeze).toBe(false);

    // M7: Invalid patches fail ValidateWhiteboardArtifactFields BEFORE beforeMutate() (zero undo pollution, zero seq bump, zero mutation)
    const savedSeq = state.CurrentSeq;
    const undoBefore = state.CanUndo;
    expect(state.UpdateItem(initial.ID, { Mode: 'Bogus' as 'Live' }, 'user')).toBe(false);
    expect(state.UpdateItem(initial.ID, { X: Number.NaN }, 'user')).toBe(false);
    expect(state.UpdateItem(initial.ID, { W: -50 }, 'user')).toBe(false);
    expect(state.UpdateItem(initial.ID, { H: 0 }, 'user')).toBe(false);
    expect(state.UpdateItem(initial.ID, {
      BlockRef: {
        BlockID: 'slot-m6-1',
        ArtifactID: ICF_WORKFLOW_ID, // mismatched ArtifactID
        ArtifactType: 'Diagram',
        Mode: 'Frozen',
      },
    }, 'user')).toBe(false);

    expect(state.CurrentSeq).toBe(savedSeq);
    expect(state.CanUndo).toBe(undoBefore);
    expect(state.GetItem(initial.ID)).toBe(afterValid);

    // Save / reload round-trip keeps the validated artifact item intact (never dropped on FromJSON / LoadFromJSON)
    const persisted = state.ToJSON();
    const reloaded = WhiteboardState.FromJSON(persisted);
    expect(reloaded.GetItem(initial.ID)).toEqual(afterValid);

    const inPlace = new WhiteboardState();
    expect(inPlace.LoadFromJSON(persisted)).toBe(true);
    expect(inPlace.GetItem(initial.ID)).toEqual(afterValid);

    // Undo restores the pre-update Live item (proving invalid patches did NOT push spurious undo frames)
    expect(state.Undo()).toBe(true);
    const undone = state.GetItem(initial.ID) as WhiteboardArtifactItem;
    expect(undone.Mode).toBe('Live');
    expect(undone.PageID).toBe('page-overview');
  });
});
