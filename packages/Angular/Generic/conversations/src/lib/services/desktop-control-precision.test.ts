import { beforeEach, describe, expect, it, vi } from 'vitest';

const aiEngineState = {
  Prompts: [] as Array<{ ID: string; Name: string; Status: string }>,
  Models: [] as Array<{ ID: string; Name: string; APIName?: string; IsActive: boolean }>,
  Config: vi.fn(async () => undefined),
};

vi.mock('@memberjunction/ai-engine-base', () => ({
  AIEngineBase: {
    get Instance() {
      return aiEngineState;
    },
  },
}));

import {
  ComputeLumaDiff,
  ComputeZoomCropRect,
  ExtractInteractiveAccessibilityElements,
  FormatAccessibilityCatalog,
  INITIAL_CLICK_SETTLE_MS,
  MAX_SETTLE_WAIT_MS,
  MapNormalizedToLogical,
  MapZoomCropToNormalized,
  WaitForPostClickSettle,
  type AccessibilityTreeNodeLike,
  type DesktopGoalFrameProcessor,
  type FrameLumaSample,
  type PreparedDesktopFrame,
  type SharedDisplayRect,
} from './desktop-control-precision-helpers';
import { RunDesktopControlGoal, type DesktopGoalBridge } from './desktop-control-goal-runner';

function makeUniformLuma(value: number, width = 64, height = 64): FrameLumaSample {
  const pixels = new Uint8Array(width * height);
  pixels.fill(value);
  return { Width: width, Height: height, Pixels: pixels };
}

function makePatchedLuma(
  baseValue: number,
  patchNormX: number,
  patchNormY: number,
  patchValue: number,
  radius = 3,
  width = 64,
  height = 64
): FrameLumaSample {
  const sample = makeUniformLuma(baseValue, width, height);
  const cx = Math.round((patchNormX / 1000) * (width - 1));
  const cy = Math.round((patchNormY / 1000) * (height - 1));
  for (let y = Math.max(0, cy - radius); y <= Math.min(height - 1, cy + radius); y += 1) {
    for (let x = Math.max(0, cx - radius); x <= Math.min(width - 1, cx + radius); x += 1) {
      sample.Pixels[y * width + x] = patchValue;
    }
  }
  return sample;
}

beforeEach(() => {
  aiEngineState.Prompts = [];
  aiEngineState.Models = [];
  aiEngineState.Config.mockReset().mockResolvedValue(undefined);
});

describe('Part 2B: Normalized OS Accessibility Tree Catalog Grounding', () => {
  it('formats interactive controls with exact 0..1000 centers & sizes, handles negative monitor origins, and excludes password fields', () => {
    const display: SharedDisplayRect = { X: -1920, Y: -200, Width: 2560, Height: 1440 };
    const tree: AccessibilityTreeNodeLike = {
      Role: 'AXWindow',
      Name: 'Appearance',
      Bounds: { X: -1500, Y: 0, Width: 900, Height: 700 },
      Children: [
        {
          Role: 'AXGroup',
          Bounds: { X: -1400, Y: 100, Width: 600, Height: 400 },
          Children: [
            {
              Role: 'AXRadioButton',
              Name: 'Pink',
              Enabled: true,
              Selected: false,
              Bounds: { X: -1093, Y: 694, Width: 16, Height: 16 },
            },
            {
              Role: 'AXRadioButton',
              Name: 'Purple',
              Enabled: true,
              Selected: true,
              Bounds: { X: -1060, Y: 694, Width: 16, Height: 16 },
            },
            {
              Role: 'AXTextField',
              Subrole: 'AXSecureTextField',
              Name: 'Admin Password',
              Value: 'TOP_SECRET',
              IsPasswordField: true,
              Bounds: { X: -1200, Y: 500, Width: 200, Height: 24 },
            },
            {
              // Off-monitor element (lives on another display at X = 900 > -1920 + 2560 = 640)
              Role: 'AXButton',
              Name: 'Other Monitor Button',
              Enabled: true,
              Bounds: { X: 900, Y: 200, Width: 100, Height: 30 },
            },
          ],
        },
      ],
    };

    const elements = ExtractInteractiveAccessibilityElements(tree, display);
    expect(elements).toHaveLength(2);
    expect(elements[0]).toMatchObject({
      Index: 1,
      ShortRole: 'radio',
      Label: 'Pink',
      CenterX: Math.round(((-1093 + 8 - -1920) / 2560) * 1000),
      CenterY: Math.round(((694 + 8 - -200) / 1440) * 1000),
      Width: Math.round((16 / 2560) * 1000),
      Height: Math.round((16 / 1440) * 1000),
      Selected: false,
    });
    expect(elements[1]).toMatchObject({ ShortRole: 'radio', Label: 'Purple', Selected: true });

    const catalog = FormatAccessibilityCatalog(tree, display);
    expect(catalog).toContain('[#1] radio "Pink" center=(326,626) size=(6x11)');
    expect(catalog).toContain('[#2] radio "Purple" center=(339,626) size=(6x11) selected');
    expect(catalog).not.toContain('Admin Password');
    expect(catalog).not.toContain('TOP_SECRET');
    expect(catalog).not.toContain('Other Monitor Button');
  });

  it('includes range=[min..max] for AXSlider nodes with finite MinValue and MaxValue', () => {
    const display: SharedDisplayRect = { X: 0, Y: 0, Width: 1000, Height: 1000 };
    const tree: AccessibilityTreeNodeLike = {
      Role: 'AXWindow',
      Name: 'Desktop & Dock',
      Children: [
        {
          Role: 'AXSlider',
          Name: 'Size',
          Value: '0.5',
          MinValue: 0,
          MaxValue: 1,
          Enabled: true,
          Bounds: { X: 400, Y: 290, Width: 200, Height: 20 },
        },
      ],
    };
    const catalog = FormatAccessibilityCatalog(tree, display);
    expect(catalog).toContain('[#1] slider "Size" center=(500,300) size=(200x20) val="0.5" range=[0..1]');
  });

  it('prioritizes enabled Tier-1 controls, deduplicates identical wrappers, and enforces element/character caps', () => {
    const display: SharedDisplayRect = { X: 0, Y: 0, Width: 1000, Height: 1000 };
    const children: AccessibilityTreeNodeLike[] = [
      { Role: 'AXButton', Name: 'Disabled Save', Enabled: false, Bounds: { X: 10, Y: 10, Width: 80, Height: 24 } },
      { Role: 'AXRow', Name: 'Displays Row', Enabled: true, Bounds: { X: 20, Y: 80, Width: 200, Height: 28 } },
      { Role: 'AXButton', Name: 'Apply', Enabled: true, Bounds: { X: 500, Y: 100, Width: 60, Height: 24 } },
      // Duplicate wrapper within 2 units of Apply -> collapsed
      { Role: 'AXButton', Name: 'Apply', Enabled: true, Bounds: { X: 501, Y: 101, Width: 60, Height: 24 } },
    ];
    for (let i = 0; i < 80; i += 1) {
      children.push({
        Role: 'AXRadioButton',
        Name: `Option ${i} with a reasonably descriptive label`,
        Enabled: true,
        Bounds: { X: 50 + (i % 10) * 80, Y: 150 + Math.floor(i / 10) * 40, Width: 20, Height: 20 },
      });
    }

    const catalog = FormatAccessibilityCatalog({ Role: 'AXWindow', Children: children }, display, 20);
    const lines = catalog.split('\n');
    expect(lines.length).toBeLessThanOrEqual(20);
    expect(catalog.length).toBeLessThanOrEqual(2500);
    // Apply appears once (deduplicated) and ahead of Disabled Save & Tier-2 Displays Row
    const applyMatches = lines.filter((l) => l.includes('"Apply"'));
    expect(applyMatches).toHaveLength(1);
    expect(catalog).not.toContain('Disabled Save');
  });

  it('injects grounded OS accessibility elements into RunDesktopControlGoal planner prompt and falls back cleanly if unavailable', async () => {
    const bridge: DesktopGoalBridge = {
      GetState: vi.fn(async () => ({
        ActiveLease: { Status: 'active' },
        SharedDisplayBounds: { X: 0, Y: 0, Width: 2560, Height: 1440 },
      })),
      ExecuteAction: vi.fn(async (payload: Record<string, unknown>) => {
        if (payload['Kind'] === 'snapshot') {
          return {
            Allowed: true,
            Executed: true,
            ScreenshotBase64: 'RAW_PNG',
            SharedDisplayBounds: { X: 0, Y: 0, Width: 2560, Height: 1440 },
          };
        }
        if (payload['Kind'] === 'getActiveWindowInfo') {
          return { Allowed: true, Executed: true, ActiveWindow: { AppName: 'System Settings', WindowTitle: 'Appearance' } };
        }
        if (payload['Kind'] === 'getAccessibilityTree') {
          return {
            Allowed: true,
            Executed: true,
            AccessibilityTree: {
              Role: 'AXWindow',
              Name: 'Appearance',
              Children: [
                {
                  Role: 'AXRadioButton',
                  Name: 'Pink',
                  Enabled: true,
                  Bounds: { X: 827, Y: 893, Width: 16, Height: 16 },
                },
              ],
            },
          };
        }
        return { Allowed: true, Executed: true, AuditId: 'a1' };
      }),
    };
    const executeGql = vi.fn().mockResolvedValueOnce({
      RunAIPrompt: {
        success: true,
        modelName: 'Gemini 3.5 Flash-Lite',
        parsedResult: JSON.stringify({ action: 'done', summary: 'Pink already selected.' }),
      },
    });

    const res = await RunDesktopControlGoal({
      Goal: 'Select Pink accent color',
      Bridge: bridge,
      Provider: { ExecuteGQL: executeGql },
    });
    expect(res.Success).toBe(true);
    const firstMsg = JSON.parse((executeGql.mock.calls[0][1] as Record<string, unknown>)['messages'] as string) as Array<{
      content: Array<{ content: string }>;
    }>;
    expect(firstMsg[0].content[0].content).toContain('Interactive UI elements (exact OS accessibility coordinates');
    expect(firstMsg[0].content[0].content).toContain('radio "Pink" center=(326,626)');

    // Fallback when getAccessibilityTree rejects: still completes smoothly with pure vision
    const fallbackBridge: DesktopGoalBridge = {
      GetState: bridge.GetState,
      ExecuteAction: vi.fn(async (payload: Record<string, unknown>) => {
        if (payload['Kind'] === 'getAccessibilityTree') {
          throw new Error('AX unsupported on host');
        }
        return bridge.ExecuteAction(payload);
      }),
    };
    const fallbackGql = vi.fn().mockResolvedValueOnce({
      RunAIPrompt: {
        success: true,
        modelName: 'Gemini 3.5 Flash-Lite',
        parsedResult: JSON.stringify({ action: 'done', summary: 'Done via vision.' }),
      },
    });
    const fallbackRes = await RunDesktopControlGoal({
      Goal: 'Verify screen',
      Bridge: fallbackBridge,
      Provider: { ExecuteGQL: fallbackGql },
    });
    expect(fallbackRes.Success).toBe(true);
  });
});

describe('Part 3: Zoom-Crop Coordinate Math, Pixel-Diff Miss Detection & Per-Target Escalation', () => {
  it('computes 1:1 Retina 2x zoom-crops with edge clamping and <= 1 logical px round-trip accuracy across center, corners, and negative monitor origins', () => {
    const scenarios = [
      // 5K Retina (2560x1440 logical, 5120x2880 raw physical, scaleFactor=2) — center target
      { Name: '5K Retina center', LogicalW: 2560, LogicalH: 1440, RawW: 5120, RawH: 2880, TargetLogX: 835, TargetLogY: 901, OriginX: 0, OriginY: 0 },
      // Top-left corner clamping
      { Name: 'Top-left corner', LogicalW: 2560, LogicalH: 1440, RawW: 5120, RawH: 2880, TargetLogX: 18, TargetLogY: 14, OriginX: 0, OriginY: 0 },
      // Bottom-right corner clamping
      { Name: 'Bottom-right corner', LogicalW: 2560, LogicalH: 1440, RawW: 5120, RawH: 2880, TargetLogX: 2542, TargetLogY: 1425, OriginX: 0, OriginY: 0 },
      // Multi-monitor negative origin display at (-1920, -200)
      { Name: 'Negative origin multi-monitor', LogicalW: 1920, LogicalH: 1080, RawW: 3840, RawH: 2160, TargetLogX: 1400, TargetLogY: 850, OriginX: -1920, OriginY: -200 },
    ];

    for (const s of scenarios) {
      const approxCenterNormX = ((s.TargetLogX + 25) / s.LogicalW) * 1000;
      const approxCenterNormY = ((s.TargetLogY - 18) / s.LogicalH) * 1000;
      const crop = ComputeZoomCropRect({
        CenterNormX: approxCenterNormX,
        CenterNormY: approxCenterNormY,
        LogicalWidth: s.LogicalW,
        LogicalHeight: s.LogicalH,
        RawImageWidth: s.RawW,
        RawImageHeight: s.RawH,
      });

      // Strict bounds containment
      expect(crop.LogicalX).toBeGreaterThanOrEqual(0);
      expect(crop.LogicalY).toBeGreaterThanOrEqual(0);
      expect(crop.LogicalX + crop.LogicalWidth).toBeLessThanOrEqual(s.LogicalW);
      expect(crop.LogicalY + crop.LogicalHeight).toBeLessThanOrEqual(s.LogicalH);
      expect(crop.PixelX + crop.PixelWidth).toBeLessThanOrEqual(s.RawW);
      expect(crop.PixelY + crop.PixelHeight).toBeLessThanOrEqual(s.RawH);
      // 2x Retina produces 800x800 physical pixels for a 400x400 logical crop
      expect(crop.PixelWidth).toBe(800);
      expect(crop.PixelHeight).toBe(800);

      // Compute exact target position inside the crop's 0..1000 grid, then round-trip back to full-screen logical & global coords
      const cropGridX = ((s.TargetLogX - crop.LogicalX) / crop.LogicalWidth) * 1000;
      const cropGridY = ((s.TargetLogY - crop.LogicalY) / crop.LogicalHeight) * 1000;
      const fullNorm = MapZoomCropToNormalized(crop, cropGridX, cropGridY);
      const mappedLogical = MapNormalizedToLogical(fullNorm.X, fullNorm.Y, s.LogicalW, s.LogicalH);

      expect(Math.abs(mappedLogical.X - s.TargetLogX)).toBeLessThanOrEqual(1);
      expect(Math.abs(mappedLogical.Y - s.TargetLogY)).toBeLessThanOrEqual(1);

      const mappedGlobalX = s.OriginX + mappedLogical.X;
      const mappedGlobalY = s.OriginY + mappedLogical.Y;
      expect(Math.abs(mappedGlobalX - (s.OriginX + s.TargetLogX))).toBeLessThanOrEqual(1);
      expect(Math.abs(mappedGlobalY - (s.OriginY + s.TargetLogY))).toBeLessThanOrEqual(1);
    }
  });

  it('ComputeLumaDiff distinguishes missed clicks (zero change), small local swatch hits, and large screen transitions', () => {
    const base = makeUniformLuma(120);
    const same = makeUniformLuma(120);
    const miss = ComputeLumaDiff(base, same, { X: 326, Y: 626 });
    expect(miss?.HasVisualChange).toBe(false);
    expect(miss?.IsLargeTransition).toBe(false);

    // Small 7x7 patch change right around click point (326, 626): tiny global diff, clear local hit!
    const smallHitFrame = makePatchedLuma(120, 326, 626, 230, 3);
    const localHit = ComputeLumaDiff(base, smallHitFrame, { X: 326, Y: 626 });
    expect(localHit?.HasVisualChange).toBe(true);
    expect(localHit?.IsLargeTransition).toBe(false);

    // Full-screen switch / fade animation
    const majorShift = makeUniformLuma(200);
    const transition = ComputeLumaDiff(base, majorShift, { X: 500, Y: 500 });
    expect(transition?.HasVisualChange).toBe(true);
    expect(transition?.IsLargeTransition).toBe(true);
  });

  it('triggers 1:1 zoom-crop + Gemini Helium on pixel-diff missed clicks for MULTIPLE distinct targets in one goal (no longer one-shot)', async () => {
    vi.useFakeTimers();
    try {
      aiEngineState.Models = [{ ID: 'model-helium', Name: 'Gemini Helium', IsActive: true }];
      const frameLumas: Record<string, FrameLumaSample> = {
        FRAME_A: makeUniformLuma(100),
        FRAME_A_SAME: makeUniformLuma(100),
        FRAME_B: makePatchedLuma(100, 220, 300, 220, 3),
        FRAME_B_SAME: makePatchedLuma(100, 220, 300, 220, 3),
        FRAME_C: makePatchedLuma(100, 780, 700, 220, 3),
      };
      const snapSequence = ['FRAME_A', 'FRAME_A_SAME', 'FRAME_B', 'FRAME_B_SAME', 'FRAME_C'];
      let snapIdx = 0;
      const clicks: Array<{ X: number; Y: number }> = [];

      const bridge: DesktopGoalBridge = {
        GetState: vi.fn(async () => ({
          ActiveLease: { Status: 'active' },
          SharedDisplayBounds: { X: 0, Y: 0, Width: 2000, Height: 1000 },
        })),
        ExecuteAction: vi.fn(async (payload: Record<string, unknown>) => {
          if (payload['Kind'] === 'snapshot') {
            const b64 = snapSequence[Math.min(snapIdx++, snapSequence.length - 1)];
            return {
              Allowed: true,
              Executed: true,
              ScreenshotBase64: b64,
              SharedDisplayBounds: { X: 0, Y: 0, Width: 2000, Height: 1000 },
            };
          }
          if (payload['Kind'] === 'getActiveWindowInfo') {
            return { Allowed: true, Executed: true, ActiveWindow: { AppName: 'System Settings', WindowTitle: 'Appearance' } };
          }
          if (payload['Kind'] === 'getAccessibilityTree') {
            return { Allowed: true, Executed: true, AccessibilityTree: null };
          }
          if (payload['Kind'] === 'click') {
            clicks.push({ X: Number(payload['X']), Y: Number(payload['Y']) });
          }
          return { Allowed: true, Executed: true };
        }),
      };

      const renderZoomSpy = vi.fn(async (_raw, crop) => ({
        Base64: 'ZOOM_CROP_JPEG',
        MimeType: 'image/jpeg',
        Crop: crop,
      }));
      const frameProcessor: DesktopGoalFrameProcessor = {
        PrepareFrame: async (raw): Promise<PreparedDesktopFrame> => ({
          Base64: raw,
          MimeType: 'image/jpeg',
          Width: 1600,
          Height: 800,
          NaturalWidth: 4000,
          NaturalHeight: 2000,
          LumaSample: frameLumas[raw] ?? makeUniformLuma(100),
        }),
        RenderZoomCrop: renderZoomSpy,
      };

      const executeGql = vi
        .fn()
        // Round 1 (Target 1): misses at (200, 300) -> FRAME_A vs FRAME_A_SAME has zero diff -> triggers zoom + Helium!
        .mockResolvedValueOnce({
          RunAIPrompt: { success: true, modelName: 'Gemini 3.5 Flash-Lite', parsedResult: JSON.stringify({ action: 'click', x: 200, y: 300, summary: 'Click target 1' }) },
        })
        // Round 2 (Zoomed Helium for Target 1): clicks crop center (500, 500) -> transitions to FRAME_B!
        .mockResolvedValueOnce({
          RunAIPrompt: { success: true, modelName: 'Gemini Helium', parsedResult: JSON.stringify({ action: 'click', x: 600, y: 500, summary: 'Refine target 1' }) },
        })
        // Round 3 (Target 2 in a DIFFERENT region 800, 700): misses -> FRAME_B vs FRAME_B_SAME has zero diff -> triggers zoom + Helium AGAIN!
        .mockResolvedValueOnce({
          RunAIPrompt: { success: true, modelName: 'Gemini 3.5 Flash-Lite', parsedResult: JSON.stringify({ action: 'click', x: 800, y: 700, summary: 'Click target 2' }) },
        })
        // Round 4 (Zoomed Helium for Target 2): refines target 2 -> transitions to FRAME_C!
        .mockResolvedValueOnce({
          RunAIPrompt: { success: true, modelName: 'Gemini Helium', parsedResult: JSON.stringify({ action: 'click', x: 400, y: 500, summary: 'Refine target 2' }) },
        })
        // Round 5: Done!
        .mockResolvedValueOnce({
          RunAIPrompt: { success: true, modelName: 'Gemini 3.5 Flash-Lite', parsedResult: JSON.stringify({ action: 'done', summary: 'Both targets clicked.' }) },
        });

      const promise = RunDesktopControlGoal({
        Goal: 'Click two tiny swatches',
        Bridge: bridge,
        Provider: { ExecuteGQL: executeGql },
        FrameProcessor: frameProcessor,
      });
      await vi.runAllTimersAsync();
      const result = await promise;

      expect(result.Success).toBe(true);
      expect(result.Status).toBe('done');
      // BOTH Target 1 and Target 2 triggered 1:1 native zoom-crops AND Gemini Helium escalation!
      expect(renderZoomSpy).toHaveBeenCalledTimes(2);
      expect((executeGql.mock.calls[1][1] as Record<string, unknown>)['overrideModelId']).toBe('model-helium');
      expect((executeGql.mock.calls[3][1] as Record<string, unknown>)['overrideModelId']).toBe('model-helium');

      // Verify zoomed round 2 sent ZOOM_CROP_JPEG and remapped crop (600, 500) accurately:
      // Crop around (200,300) on 2000x1000 => logicalX = 400 - 200 = 200, width = 400 => crop x=600 -> 200 + 0.6*400 = 440!
      expect(clicks[1]).toEqual({ X: 440, Y: 300 });
      // Target 2 around (800,700) on 2000x1000 => logicalX = 1600 - 200 = 1400, width = 400 => crop x=400 -> 1400 + 0.4*400 = 1560!
      expect(clicks[3]).toEqual({ X: 1560, Y: 700 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('supports explicit planner-requested zoom_click without wasting a misclick or extra snapshot', async () => {
    vi.useFakeTimers();
    try {
      let snapshotCalls = 0;
      const clicks: Array<{ X: number; Y: number }> = [];
      const bridge: DesktopGoalBridge = {
        GetState: vi.fn(async () => ({
          ActiveLease: { Status: 'active' },
          SharedDisplayBounds: { X: 0, Y: 0, Width: 2000, Height: 1000 },
        })),
        ExecuteAction: vi.fn(async (payload: Record<string, unknown>) => {
          if (payload['Kind'] === 'snapshot') {
            snapshotCalls += 1;
            return {
              Allowed: true,
              Executed: true,
              ScreenshotBase64: snapshotCalls === 1 ? 'RAW_BEFORE' : 'RAW_AFTER',
              SharedDisplayBounds: { X: 0, Y: 0, Width: 2000, Height: 1000 },
            };
          }
          if (payload['Kind'] === 'getActiveWindowInfo') {
            return { Allowed: true, Executed: true, ActiveWindow: { AppName: 'Safari', WindowTitle: 'Canvas App' } };
          }
          if (payload['Kind'] === 'getAccessibilityTree') {
            return { Allowed: true, Executed: true, AccessibilityTree: null };
          }
          if (payload['Kind'] === 'click') {
            clicks.push({ X: Number(payload['X']), Y: Number(payload['Y']) });
          }
          return { Allowed: true, Executed: true };
        }),
      };

      const frameProcessor: DesktopGoalFrameProcessor = {
        PrepareFrame: async (raw) => ({
          Base64: raw,
          MimeType: 'image/jpeg',
          Width: 1600,
          Height: 800,
          NaturalWidth: 4000,
          NaturalHeight: 2000,
          LumaSample: raw === 'RAW_BEFORE' ? makeUniformLuma(100) : makePatchedLuma(100, 450, 600, 220, 3),
        }),
        RenderZoomCrop: async (_raw, crop) => ({ Base64: 'EXPLICIT_ZOOM_CROP', MimeType: 'image/jpeg', Crop: crop }),
      };

      const executeGql = vi
        .fn()
        // Round 1: planner requests zoom_click around (500, 500)
        .mockResolvedValueOnce({
          RunAIPrompt: { success: true, modelName: 'Gemini 3.5 Flash-Lite', parsedResult: JSON.stringify({ action: 'zoom_click', x: 500, y: 500, summary: 'Zoom tiny icon' }) },
        })
        // Round 2 (zoom mode): planner reads grid (250, 750) -> clicks accurately on first try!
        .mockResolvedValueOnce({
          RunAIPrompt: { success: true, modelName: 'Gemini 3.5 Flash-Lite', parsedResult: JSON.stringify({ action: 'click', x: 250, y: 750, summary: 'Click icon center' }) },
        })
        // Round 3: done
        .mockResolvedValueOnce({
          RunAIPrompt: { success: true, modelName: 'Gemini 3.5 Flash-Lite', parsedResult: JSON.stringify({ action: 'done', summary: 'Icon clicked.' }) },
        });

      const promise = RunDesktopControlGoal({
        Goal: 'Click tiny canvas icon',
        Bridge: bridge,
        Provider: { ExecuteGQL: executeGql },
        FrameProcessor: frameProcessor,
      });
      await vi.runAllTimersAsync();
      const result = await promise;

      expect(result.Success).toBe(true);
      expect(result.StepsExecuted).toBe(1);
      // Reused round 1 snapshot for zoom round 2; only captured 1 post-click snapshot -> 2 total snapshots!
      expect(snapshotCalls).toBe(2);
      // Crop around (500, 500) on 2000x1000 => logical [800..1200] x [300..700]; (250, 750) -> (900, 600)!
      expect(clicks).toEqual([{ X: 900, Y: 600 }]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Part 4: Post-Click Frame-Stability Settle Check', () => {
  it('fast path adds zero extra latency and zero extra polls for normal UI clicks settling within 200ms', async () => {
    const delays: number[] = [];
    const prevFrame: PreparedDesktopFrame = {
      Base64: 'F0',
      MimeType: 'image/jpeg',
      Width: 1600,
      Height: 900,
      NaturalWidth: 1600,
      NaturalHeight: 900,
      LumaSample: makeUniformLuma(100),
    };
    const nextFrame: PreparedDesktopFrame = {
      ...prevFrame,
      Base64: 'F1',
      LumaSample: makePatchedLuma(100, 326, 626, 220, 3),
    };

    const settled = await WaitForPostClickSettle({
      CaptureObservation: async () => ({
        Snapshot: { Allowed: true, Executed: true, ScreenshotBase64: 'F1', SharedDisplayBounds: { X: 0, Y: 0, Width: 2560, Height: 1440 } },
        ActiveWindowRes: { Allowed: true, Executed: true, ActiveWindow: { AppName: 'System Settings', WindowTitle: 'Appearance' } },
      }),
      PrepareFrame: async () => nextFrame,
      PreviousBounds: { X: 0, Y: 0, Width: 2560, Height: 1440 },
      PreviousActiveWindow: { AppName: 'System Settings', WindowTitle: 'Appearance' },
      PreviousFrame: prevFrame,
      Delay: async (ms) => {
        delays.push(ms);
      },
    });

    expect(settled.Aborted).toBe(false);
    expect(settled.SettlePolls).toBe(0);
    expect(settled.TotalWaitMs).toBe(INITIAL_CLICK_SETTLE_MS);
    expect(delays).toEqual([INITIAL_CLICK_SETTLE_MS]);
  });

  it('polls on display resolution scaling / slow transitions until consecutive frames stabilize, and caps at 1500ms', async () => {
    const delays: number[] = [];
    const frames = [
      makeUniformLuma(40), // Poll 0 (200ms): bounds just changed + dark transition
      makeUniformLuma(90), // Poll 1 (450ms): still fading in
      makeUniformLuma(91), // Poll 2 (700ms): stabilized!
    ];
    let captureIdx = 0;

    const settled = await WaitForPostClickSettle({
      CaptureObservation: async () => {
        const idx = captureIdx++;
        return {
          Snapshot: {
            Allowed: true,
            Executed: true,
            ScreenshotBase64: `F${idx}`,
            SharedDisplayBounds: { X: 0, Y: 0, Width: 2048, Height: 1152 },
          },
          ActiveWindowRes: {
            Allowed: true,
            Executed: true,
            ActiveWindow: { AppName: 'System Settings', WindowTitle: idx === 0 ? '' : 'Displays' },
          },
        };
      },
      PrepareFrame: async (raw) => {
        const idx = Number(raw.slice(1));
        return {
          Base64: raw,
          MimeType: 'image/jpeg',
          Width: 1600,
          Height: 900,
          NaturalWidth: 2048,
          NaturalHeight: 1152,
          LumaSample: frames[Math.min(idx, frames.length - 1)],
        };
      },
      PreviousBounds: { X: 0, Y: 0, Width: 2560, Height: 1440 },
      PreviousActiveWindow: { AppName: 'System Settings', WindowTitle: 'Displays' },
      PreviousFrame: {
        Base64: 'PREV',
        MimeType: 'image/jpeg',
        Width: 1600,
        Height: 900,
        NaturalWidth: 2560,
        NaturalHeight: 1440,
        LumaSample: makeUniformLuma(120),
      },
      Delay: async (ms) => {
        delays.push(ms);
      },
    });

    expect(settled.Aborted).toBe(false);
    expect(settled.SettlePolls).toBe(2);
    expect(settled.TotalWaitMs).toBe(700);
    expect(delays).toEqual([200, 250, 250]);

    // Continuous changing animation hits MAX_SETTLE_WAIT_MS (1500ms) cap cleanly
    let animTick = 0;
    const capped = await WaitForPostClickSettle({
      CaptureObservation: async () => ({
        Snapshot: { Allowed: true, Executed: true, ScreenshotBase64: `A${animTick++}`, SharedDisplayBounds: { X: 0, Y: 0, Width: 2560, Height: 1440 } },
        ActiveWindowRes: { Allowed: true, Executed: true, ActiveWindow: { AppName: 'System Settings', WindowTitle: 'Displays' } },
      }),
      PrepareFrame: async (raw) => {
        const idx = Number(raw.slice(1));
        return {
          Base64: raw,
          MimeType: 'image/jpeg',
          Width: 1600,
          Height: 900,
          NaturalWidth: 2560,
          NaturalHeight: 1440,
          LumaSample: makeUniformLuma((idx * 50) % 255),
        };
      },
      PreviousBounds: { X: 0, Y: 0, Width: 2560, Height: 1440 },
      PreviousActiveWindow: { AppName: 'System Settings', WindowTitle: 'Displays' },
      PreviousFrame: {
        Base64: 'PREV',
        MimeType: 'image/jpeg',
        Width: 1600,
        Height: 900,
        NaturalWidth: 2560,
        NaturalHeight: 1440,
        LumaSample: makeUniformLuma(200),
      },
      Delay: async () => undefined,
    });
    expect(capped.Aborted).toBe(false);
    expect(capped.TotalWaitMs).toBe(MAX_SETTLE_WAIT_MS);
  });

  it('aborts immediately when AbortSignal fires mid-settle without extra captures', async () => {
    const controller = new AbortController();
    const captureSpy = vi.fn();
    const settled = await WaitForPostClickSettle({
      CaptureObservation: captureSpy,
      PrepareFrame: async () => ({
        Base64: 'X',
        MimeType: 'image/jpeg',
        Width: 1600,
        Height: 900,
        NaturalWidth: 1600,
        NaturalHeight: 900,
        LumaSample: null,
      }),
      PreviousBounds: null,
      PreviousFrame: null,
      Delay: async () => {
        controller.abort();
      },
      Signal: controller.signal,
    });

    expect(settled.Aborted).toBe(true);
    expect(captureSpy).not.toHaveBeenCalled();
  });
});
