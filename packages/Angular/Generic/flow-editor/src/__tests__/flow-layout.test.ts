import { describe, expect, it } from 'vitest';
import {
  ComputeLabelAwareFlowLayout,
  DEFAULT_FLOW_NODE_HEIGHT,
  DEFAULT_FLOW_NODE_SEPARATION,
  DEFAULT_FLOW_NODE_WIDTH,
  DEFAULT_HORIZONTAL_RANK_GUTTER,
  EstimateEdgeLabelSize,
} from '../lib/services/flow-layout.util';
import type { FlowConnection, FlowNode } from '../lib/interfaces/flow-types';

function makeNode(id: string, label: string, width = DEFAULT_FLOW_NODE_WIDTH, height = DEFAULT_FLOW_NODE_HEIGHT): FlowNode {
  return {
    ID: id,
    Type: 'Action',
    Label: label,
    Position: { X: 0, Y: 0 },
    Size: { Width: width, Height: height },
    Ports: [
      { ID: `${id}-input`, Direction: 'input', Side: 'left' },
      { ID: `${id}-output`, Direction: 'output', Side: 'right' },
    ],
  };
}

function makeConn(id: string, src: string, tgt: string, label?: string): FlowConnection {
  return {
    ID: id,
    SourceNodeID: src,
    TargetNodeID: tgt,
    SourcePortID: `${src}-output`,
    TargetPortID: `${tgt}-input`,
    Label: label,
  };
}

describe('ComputeLabelAwareFlowLayout', () => {
  it('provides generous horizontal rank gutters and sibling branch spacing with zero card overlaps', () => {
    const nodes = [
      makeNode('s1', 'Load Grant Submissions'),
      makeNode('s2', 'Score Eligibility & Impact'),
      makeNode('s3', 'Flag Fast-Track Grant'),
      makeNode('s4', 'Queue Morning Digest'),
    ];
    const conns = [
      makeConn('p1', 's1', 's2', 'All loaded submissions'),
      makeConn('p2', 's2', 's3', 'High-impact score >= 80'),
      makeConn('p3', 's2', 's4', 'Standard review queue'),
    ];

    const result = ComputeLabelAwareFlowLayout(nodes, conns, 'horizontal');
    const p1 = result.Positions.get('s1')!;
    const p2 = result.Positions.get('s2')!;
    const p3 = result.Positions.get('s3')!;
    const p4 = result.Positions.get('s4')!;

    // Clear horizontal gutter between rank 0 and rank 1 must exceed the label pill width + generous padding
    const gap12 = p2.X - (p1.X + DEFAULT_FLOW_NODE_WIDTH);
    const label12 = EstimateEdgeLabelSize('All loaded submissions');
    expect(gap12).toBeGreaterThanOrEqual(Math.max(DEFAULT_HORIZONTAL_RANK_GUTTER, label12.Width + 56));

    // Clear horizontal gutter between rank 1 and rank 2 must exceed the widest branch label pill + padding
    const gap23 = p3.X - (p2.X + DEFAULT_FLOW_NODE_WIDTH);
    const label23 = EstimateEdgeLabelSize('High-impact score >= 80');
    expect(gap23).toBeGreaterThanOrEqual(Math.max(DEFAULT_HORIZONTAL_RANK_GUTTER, label23.Width + 56));

    // Vertical separation between sibling branch cards s3 and s4 must be generous
    const verticalGap = Math.abs(p4.Y - p3.Y) - DEFAULT_FLOW_NODE_HEIGHT;
    expect(verticalGap).toBeGreaterThanOrEqual(DEFAULT_FLOW_NODE_SEPARATION - 4);
  });

  it('dynamically widens a rank gutter for longer condition labels compared to unlabeled edges', () => {
    const nodes = [makeNode('a', 'Step A'), makeNode('b', 'Step B')];
    const unlabeled = ComputeLabelAwareFlowLayout(nodes, [makeConn('e1', 'a', 'b')], 'horizontal');
    const labeled = ComputeLabelAwareFlowLayout(
      nodes,
      [makeConn('e1', 'a', 'b', 'Priority proposals scoring 85 or higher')],
      'horizontal'
    );

    const gapUnlabeled = unlabeled.Positions.get('b')!.X - (unlabeled.Positions.get('a')!.X + DEFAULT_FLOW_NODE_WIDTH);
    const gapLabeled = labeled.Positions.get('b')!.X - (labeled.Positions.get('a')!.X + DEFAULT_FLOW_NODE_WIDTH);

    expect(gapUnlabeled).toBeGreaterThanOrEqual(DEFAULT_HORIZONTAL_RANK_GUTTER);
    expect(gapLabeled).toBeGreaterThan(gapUnlabeled);
  });

  it('keeps mixed-height sibling nodes aligned on the same row in top-to-bottom vertical layout', () => {
    const nodes = [
      makeNode('root', 'Start', 256, 100),
      makeNode('short', 'Action Step', 256, 80),
      makeNode('tall', 'ForEach Loop Step', 272, 180),
      makeNode('end', 'Summary', 256, 100),
    ];
    const conns = [
      makeConn('e1', 'root', 'short', 'Fast path'),
      makeConn('e2', 'root', 'tall', 'Batch items'),
      makeConn('e3', 'short', 'end'),
      makeConn('e4', 'tall', 'end'),
    ];

    const result = ComputeLabelAwareFlowLayout(nodes, conns, 'vertical');
    const shortPos = result.Positions.get('short')!;
    const tallPos = result.Positions.get('tall')!;
    const shortCenterY = shortPos.Y + 80 / 2;
    const tallCenterY = tallPos.Y + 180 / 2;

    // Sibling cards with 100px height difference must share the same vertical rank center
    expect(Math.abs(shortCenterY - tallCenterY)).toBeLessThan(12);
    // And the final node sits cleanly below the taller sibling
    expect(result.Positions.get('end')!.Y).toBeGreaterThan(tallPos.Y + 180);
  });
});
