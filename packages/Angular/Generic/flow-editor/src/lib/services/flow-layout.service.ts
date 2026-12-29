import { Injectable } from '@angular/core';
import { FlowNode, FlowConnection, FlowLayoutDirection, FlowLayoutResult } from '../interfaces/flow-types';
import { ComputeLabelAwareFlowLayout, type FlowNodeSizeMap } from './flow-layout.util';

/**
 * Auto-layout service using Dagre + label-aware rank-gutter expansion.
 * Calculates optimal node positions with generous breathing room for cards,
 * obstacle-avoiding orthogonal connectors, and unobstructed edge label pills.
 */
@Injectable()
export class FlowLayoutService {
  /**
   * Calculate optimal positions for all nodes using label-aware Dagre layout.
   * Returns a map of node ID → new position.
   */
  CalculateLayout(
    nodes: FlowNode[],
    connections: FlowConnection[],
    direction: FlowLayoutDirection = 'vertical',
    measuredSizes?: FlowNodeSizeMap
  ): FlowLayoutResult {
    return ComputeLabelAwareFlowLayout(nodes, connections, direction, measuredSizes);
  }
}
