import { describe, expect, it } from 'vitest';
import {
  BuildRoundedOrthogonalSvgPath,
  ComputeObstacleAvoidingOrthogonalRoute,
  SegmentIntersectsBox,
  type FlowObstacleRect,
  type OrthogonalPoint,
} from '../lib/services/orthogonal-router.util';

function assertOrthogonal(points: readonly OrthogonalPoint[]): void {
  expect(points.length).toBeGreaterThanOrEqual(2);
  for (let i = 0; i < points.length - 1; i++) {
    const dx = Math.abs(points[i + 1].X - points[i].X);
    const dy = Math.abs(points[i + 1].Y - points[i].Y);
    expect(dx < 0.5 || dy < 0.5).toBe(true);
  }
}

describe('ComputeObstacleAvoidingOrthogonalRoute', () => {
  it('produces a crisp straight-or-stepped orthogonal route with rounded corners for unobstructed horizontal flow', () => {
    const res = ComputeObstacleAvoidingOrthogonalRoute({
      Source: { X: 290, Y: 206 },
      SourceSide: 'right',
      Target: { X: 420, Y: 120 },
      TargetSide: 'left',
      Obstacles: [
        { ID: 'n1', X: 60, Y: 160, Width: 230, Height: 92 },
        { ID: 'n2', X: 420, Y: 74, Width: 230, Height: 92 },
      ],
      Radius: 10,
      Offset: 22,
    });

    assertOrthogonal(res.Points);
    expect(res.PathD).toMatch(/^M /);
    expect(res.PathD).toContain(' Q ');
    expect(res.LabelPosition).toBeGreaterThan(0.1);
    expect(res.LabelPosition).toBeLessThan(0.9);
  });

  it('routes cleanly around an intervening sibling node bounding box instead of cutting underneath it', () => {
    const sourceRect: FlowObstacleRect = { ID: 'start', X: 0, Y: 100, Width: 200, Height: 90 };
    const blockerRect: FlowObstacleRect = { ID: 'middle', X: 260, Y: 90, Width: 220, Height: 110 };
    const targetRect: FlowObstacleRect = { ID: 'end', X: 560, Y: 100, Width: 200, Height: 90 };

    const res = ComputeObstacleAvoidingOrthogonalRoute({
      Source: { X: 200, Y: 145 },
      SourceSide: 'right',
      Target: { X: 560, Y: 145 },
      TargetSide: 'left',
      Obstacles: [sourceRect, blockerRect, targetRect],
      Radius: 10,
      Offset: 22,
      Clearance: 16,
    });

    assertOrthogonal(res.Points);
    const blockerBox = {
      Left: blockerRect.X,
      Right: blockerRect.X + blockerRect.Width,
      Top: blockerRect.Y,
      Bottom: blockerRect.Y + blockerRect.Height,
    };
    for (let i = 0; i < res.Points.length - 1; i++) {
      expect(SegmentIntersectsBox(res.Points[i], res.Points[i + 1], blockerBox)).toBe(false);
    }
    const detoured = res.Points.some((p) => p.Y <= blockerRect.Y - 10 || p.Y >= blockerRect.Y + blockerRect.Height + 10);
    expect(detoured).toBe(true);
    expect(res.PathD).toContain(' Q ');
  });

  it('routes back-edges cleanly outside the real source and target card rectangles with no 180-degree reversal', () => {
    const leftCard: FlowObstacleRect = { ID: 'left', X: 60, Y: 120, Width: 220, Height: 90 };
    const rightCard: FlowObstacleRect = { ID: 'right', X: 400, Y: 120, Width: 220, Height: 90 };

    const res = ComputeObstacleAvoidingOrthogonalRoute({
      Source: { X: 620, Y: 165 },
      SourceSide: 'right',
      Target: { X: 60, Y: 165 },
      TargetSide: 'left',
      Obstacles: [leftCard, rightCard],
      Radius: 10,
      Offset: 24,
      Clearance: 16,
    });

    assertOrthogonal(res.Points);
    // Check against the EXACT un-inset card rectangles!
    for (const card of [leftCard, rightCard]) {
      const exactBox = { Left: card.X, Right: card.X + card.Width, Top: card.Y, Bottom: card.Y + card.Height };
      for (let i = 0; i < res.Points.length - 1; i++) {
        expect(SegmentIntersectsBox(res.Points[i], res.Points[i + 1], exactBox)).toBe(false);
      }
    }
    // Must wrap strictly above Y=120 or strictly below Y=210
    const clearedVertically = res.Points.some((p) => p.Y <= leftCard.Y - 10 || p.Y >= leftCard.Y + leftCard.Height + 10);
    expect(clearedVertically).toBe(true);
  });

  it('escapes cleanly when a sibling sits very close to a port and preserves exact endpoints above 64 grid coords', () => {
    const manyObstacles: FlowObstacleRect[] = [];
    for (let i = 0; i < 40; i++) {
      manyObstacles.push({ ID: `obs-${i}`, X: 300 + i * 30, Y: (i % 5) * 80, Width: 180, Height: 60 });
    }
    // Place a tight sibling just 20px away from the source port so s1 falls inside its inflated clearance
    manyObstacles.push({ ID: 'tight', X: 220, Y: 110, Width: 180, Height: 90 });

    const res = ComputeObstacleAvoidingOrthogonalRoute({
      Source: { X: 200, Y: 155 },
      SourceSide: 'right',
      Target: { X: 1600, Y: 155 },
      TargetSide: 'left',
      Obstacles: manyObstacles,
      Radius: 10,
      Offset: 22,
      Clearance: 16,
    });

    assertOrthogonal(res.Points);
    expect(res.Points[0]).toEqual({ X: 200, Y: 155 });
    expect(res.Points[res.Points.length - 1]).toEqual({ X: 1600, Y: 155 });
    const tightBox = { Left: 220, Right: 400, Top: 110, Bottom: 200 };
    expect(res.Points.slice(1).some((p, i) => SegmentIntersectsBox(res.Points[i], p, tightBox))).toBe(false);
  });

  it('draws a clean direct connector with zero hairpin loop for closely spaced facing cards (30px gap)', () => {
    const leftCard: FlowObstacleRect = { ID: 'left', X: 40, Y: 120, Width: 260, Height: 90 };
    const rightCard: FlowObstacleRect = { ID: 'right', X: 330, Y: 120, Width: 260, Height: 90 };

    const res = ComputeObstacleAvoidingOrthogonalRoute({
      Source: { X: 300, Y: 165 },
      SourceSide: 'right',
      Target: { X: 330, Y: 165 },
      TargetSide: 'left',
      Obstacles: [leftCard, rightCard],
      Radius: 10,
      Offset: 22,
      Clearance: 16,
    });

    assertOrthogonal(res.Points);
    // Must stay straight at Y=165 (no upward/downward hairpin detour!)
    for (const pt of res.Points) {
      expect(Math.abs(pt.Y - 165)).toBeLessThan(1);
    }
    expect(res.Points[0]).toEqual({ X: 300, Y: 165 });
    expect(res.Points[res.Points.length - 1]).toEqual({ X: 330, Y: 165 });
  });

  it('clamps corner radius safely on short segments and falls back gracefully when obstacles overlap', () => {
    const shortPath = BuildRoundedOrthogonalSvgPath(
      [{ X: 0, Y: 0 }, { X: 6, Y: 0 }, { X: 6, Y: 6 }],
      20,
    );
    expect(shortPath).toMatch(/^M 0 0 /);
    expect(shortPath).not.toContain('NaN');

    const overlapping: FlowObstacleRect[] = [
      { ID: 'a', X: 0, Y: 0, Width: 300, Height: 300 },
      { ID: 'b', X: 50, Y: 50, Width: 300, Height: 300 },
    ];
    const fallback = ComputeObstacleAvoidingOrthogonalRoute({
      Source: { X: 100, Y: 150 },
      SourceSide: 'right',
      Target: { X: 200, Y: 150 },
      TargetSide: 'left',
      Obstacles: overlapping,
    });
    expect(fallback.Points.length).toBeGreaterThanOrEqual(2);
    expect(fallback.PathD).toMatch(/^M /);
    expect(fallback.PathD).not.toContain('NaN');
  });

  it('splits fan-out branches cleanly near the source port so each branch label rides its own horizontal wire', () => {
    const obstacles: FlowObstacleRect[] = [
      { ID: 'score', X: 40, Y: 140, Width: 240, Height: 100 },
      { ID: 'flag', X: 500, Y: 40, Width: 240, Height: 100 },
      { ID: 'queue', X: 500, Y: 260, Width: 240, Height: 100 },
    ];
    const upper = ComputeObstacleAvoidingOrthogonalRoute({
      Source: { X: 280, Y: 190 },
      SourceSide: 'right',
      Target: { X: 500, Y: 90 },
      TargetSide: 'left',
      Obstacles: obstacles,
      LabelWidth: 150,
    });
    const lower = ComputeObstacleAvoidingOrthogonalRoute({
      Source: { X: 280, Y: 190 },
      SourceSide: 'right',
      Target: { X: 500, Y: 310 },
      TargetSide: 'left',
      Obstacles: obstacles,
      LabelWidth: 150,
    });

    // Both branch labels must sit on their respective target's horizontal straightaway (Y = 90 and Y = 310)
    expect(Math.abs(upper.LabelPoint.Y - 90)).toBeLessThan(2);
    expect(Math.abs(lower.LabelPoint.Y - 310)).toBeLessThan(2);
  });
});
