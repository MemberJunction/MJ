import {
  Component,
  Input,
  Output,
  EventEmitter,
  ElementRef,
  ViewChild,
  AfterViewInit,
  OnChanges,
  SimpleChanges,
  OnDestroy,
  ChangeDetectorRef
} from '@angular/core';
import * as d3 from 'd3';
import { VennData, VennSet, VennIntersection } from '../../services/list-set-operations.service';

/**
 * Event emitted when a Venn region is clicked
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface VennRegionClickEvent {
  intersection: VennIntersection;
  recordIds: string[];
}

/**
 * Interactive D3-based Venn diagram component for visualizing list overlaps.
 *
 * Features:
 * - Proportional circle sizing based on list size
 * - Animated transitions
 * - Hover highlighting
 * - Click to select regions
 * - Responsive sizing
 */
@Component({
  standalone: false,
  selector: 'mj-venn-diagram',
  template: `
    <div class="venn-container" #vennContainer>
      <svg #vennSvg class="venn-svg"></svg>
    
      <!-- Tooltip -->
      <div class="venn-tooltip" [class.visible]="tooltipVisible"
        [style.left.px]="tooltipX" [style.top.px]="tooltipY">
        <div class="tooltip-title">{{ tooltipTitle }}</div>
        <div class="tooltip-count">{{ tooltipCount }} records</div>
      </div>
    
      <!-- Legend -->
      @if (data && data.sets.length > 0) {
        <div class="venn-legend">
          @for (set of data.sets; track set) {
            <div class="legend-item">
              <div class="legend-color" [style.background-color]="set.color"></div>
              <div class="legend-info">
                <span class="legend-name">{{ set.listName }}</span>
                <span class="legend-count">{{ set.size }} items</span>
              </div>
            </div>
          }
        </div>
      }
    
      <!-- Empty state -->
      @if (!data || data.sets.length === 0) {
        <mj-empty-state class="venn-empty-overlay" Size="compact"
          Icon="fa-solid fa-diagram-project"
          Title="Add lists to visualize their overlaps" />
      }
    </div>
    `,
  styles: [`
    :host {
      display: block;
      width: 100%;
      height: 100%;
    }

    .venn-container {
      position: relative;
      width: 100%;
      height: 100%;
      min-height: 300px;
      background: linear-gradient(135deg, var(--mj-bg-surface-sunken) 0%, var(--mj-bg-surface-card) 100%);
      border-radius: 8px;
      overflow: hidden;
    }

    .venn-svg {
      width: 100%;
      height: 100%;
    }

    .venn-tooltip {
      position: absolute;
      background: rgba(0, 0, 0, 0.85);
      color: white;
      padding: 8px 12px;
      border-radius: 6px;
      font-size: 13px;
      pointer-events: none;
      opacity: 0;
      transform: translateY(8px);
      transition: opacity 0.15s, transform 0.15s;
      z-index: 100;
      white-space: nowrap;
    }

    .venn-tooltip.visible {
      opacity: 1;
      transform: translateY(0);
    }

    .tooltip-title {
      font-weight: 600;
      margin-bottom: 2px;
    }

    .tooltip-count {
      color: rgba(255, 255, 255, 0.8);
      font-size: 12px;
    }

    .venn-legend {
      position: absolute;
      bottom: 16px;
      left: 16px;
      display: flex;
      flex-direction: column;
      gap: 8px;
      background: var(--mj-bg-surface-card);
      padding: 12px;
      border-radius: 8px;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.1);
    }

    .legend-item {
      display: flex;
      align-items: center;
      gap: 10px;
    }

    .legend-color {
      width: 16px;
      height: 16px;
      border-radius: 4px;
      flex-shrink: 0;
    }

    .legend-info {
      display: flex;
      flex-direction: column;
    }

    .legend-name {
      font-size: 13px;
      font-weight: 500;
      color: var(--mj-text-primary);
    }

    .legend-count {
      font-size: 11px;
      color: var(--mj-text-muted);
    }

    .venn-empty-overlay {
      position: absolute;
      top: 50%;
      left: 50%;
      transform: translate(-50%, -50%);
    }

    /* SVG styles */
    :host ::ng-deep .venn-circle {
      cursor: pointer;
      transition: opacity 0.2s;
    }

    :host ::ng-deep .venn-circle:hover {
      opacity: 0.9;
    }

    :host ::ng-deep .venn-label {
      font-size: 12px;
      font-weight: 600;
      fill: var(--mj-text-inverse);
      text-anchor: middle;
      pointer-events: none;
    }

    :host ::ng-deep .intersection-region {
      cursor: pointer;
      transition: all 0.2s;
    }

    :host ::ng-deep .intersection-region:hover {
      fill: color-mix(in srgb, var(--mj-text-primary) 75%, transparent);
    }

    :host ::ng-deep .intersection-region.selected {
      fill: color-mix(in srgb, var(--mj-text-violet) 90%, transparent);
      stroke: var(--mj-text-violet);
      stroke-width: 2;
    }

    :host ::ng-deep .intersection-label-group {
      transition: transform 0.15s ease;
    }

    :host ::ng-deep .intersection-label-group:hover {
      transform: scale(1.05);
    }
  `]
})
export class VennDiagramComponent implements AfterViewInit, OnChanges, OnDestroy {
  @ViewChild('vennContainer') ContainerRef!: ElementRef<HTMLDivElement>;

  /** @deprecated Use {@link ContainerRef}. */
  get containerRef(): ElementRef<HTMLDivElement> {
    return this.ContainerRef;
  }
  /** @deprecated Use {@link ContainerRef}. */
  set containerRef(value: ElementRef<HTMLDivElement>) {
    this.ContainerRef = value;
  }
  @ViewChild('vennSvg') SvgRef!: ElementRef<SVGSVGElement>;

  /** @deprecated Use {@link SvgRef}. */
  get svgRef(): ElementRef<SVGSVGElement> {
    return this.SvgRef;
  }
  /** @deprecated Use {@link SvgRef}. */
  set svgRef(value: ElementRef<SVGSVGElement>) {
    this.SvgRef = value;
  }

  @Input() Data: VennData | null = null;

  /** @deprecated Use {@link Data}. */
  @Input() set data(value: VennData | null) {
    this.Data = value;
  }
  /** @deprecated Use {@link Data}. */
  get data(): VennData | null {
    return this.Data;
  }
  @Input() SelectedRegion: VennIntersection | null = null;

  /** @deprecated Use {@link SelectedRegion}. */
  @Input() set selectedRegion(value: VennIntersection | null) {
    this.SelectedRegion = value;
  }
  /** @deprecated Use {@link SelectedRegion}. */
  get selectedRegion(): VennIntersection | null {
    return this.SelectedRegion;
  }

  @Output() RegionClick = new EventEmitter<VennRegionClickEvent>();

  /**
   * @deprecated Use {@link RegionClick}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (regionClick) keeps working. Must stay AFTER RegionClick: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() regionClick = this.RegionClick;
  @Output() RegionHover = new EventEmitter<VennIntersection | null>();

  /**
   * @deprecated Use {@link RegionHover}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (regionHover) keeps working. Must stay AFTER RegionHover: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() regionHover = this.RegionHover;

  // Tooltip state
  TooltipVisible = false;

  /** @deprecated Use {@link TooltipVisible}. */
  get tooltipVisible() {
    return this.TooltipVisible;
  }
  /** @deprecated Use {@link TooltipVisible}. */
  set tooltipVisible(value) {
    this.TooltipVisible = value;
  }
  TooltipX = 0;

  /** @deprecated Use {@link TooltipX}. */
  get tooltipX() {
    return this.TooltipX;
  }
  /** @deprecated Use {@link TooltipX}. */
  set tooltipX(value) {
    this.TooltipX = value;
  }
  TooltipY = 0;

  /** @deprecated Use {@link TooltipY}. */
  get tooltipY() {
    return this.TooltipY;
  }
  /** @deprecated Use {@link TooltipY}. */
  set tooltipY(value) {
    this.TooltipY = value;
  }
  TooltipTitle = '';

  /** @deprecated Use {@link TooltipTitle}. */
  get tooltipTitle() {
    return this.TooltipTitle;
  }
  /** @deprecated Use {@link TooltipTitle}. */
  set tooltipTitle(value) {
    this.TooltipTitle = value;
  }
  TooltipCount = 0;

  /** @deprecated Use {@link TooltipCount}. */
  get tooltipCount() {
    return this.TooltipCount;
  }
  /** @deprecated Use {@link TooltipCount}. */
  set tooltipCount(value) {
    this.TooltipCount = value;
  }

  // Track if hovering an intersection label (to suppress circle tooltips)
  private isHoveringIntersectionLabel = false;

  private svg: d3.Selection<SVGSVGElement, unknown, null, undefined> | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private width = 0;
  private height = 0;

  constructor(private cdr: ChangeDetectorRef) {}

  /**
   * Apply the view-vs-list visual distinction to a circle selection: views
   * get a dashed colored stroke; lists get nothing extra (fill-only).
   * Centralized here so all 5 circle-drawing sites stay consistent.
   */
  private applyOperandStyle<TElement extends SVGElement>(
    selection: d3.Selection<TElement, unknown, null, undefined>,
    set: VennSet,
  ): void {
    if (set.kind === 'view') {
      selection
        .attr('stroke', set.color)
        .attr('stroke-width', 3)
        .attr('stroke-dasharray', '6 4');
    }
  }

  ngAfterViewInit(): void {
    this.initializeSvg();
    this.setupResizeObserver();
    this.render();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if ((changes['data'] || changes['selectedRegion']) && this.svg) {
      this.render();
    }
  }

  ngOnDestroy(): void {
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
    }
  }

  private initializeSvg(): void {
    if (!this.SvgRef) return;

    this.svg = d3.select(this.SvgRef.nativeElement);
    this.updateDimensions();
  }

  private setupResizeObserver(): void {
    if (!this.ContainerRef) return;

    this.resizeObserver = new ResizeObserver(() => {
      this.updateDimensions();
      this.render();
    });

    this.resizeObserver.observe(this.ContainerRef.nativeElement);
  }

  private updateDimensions(): void {
    if (!this.ContainerRef) return;

    const rect = this.ContainerRef.nativeElement.getBoundingClientRect();
    this.width = rect.width;
    this.height = rect.height;
  }

  private render(): void {
    if (!this.svg || !this.Data || this.Data.sets.length === 0) {
      if (this.svg) {
        this.svg.selectAll('*').remove();
      }
      return;
    }

    // Clear previous content
    this.svg.selectAll('*').remove();

    const margin = { top: 40, right: 40, bottom: 80, left: 40 };
    const drawWidth = this.width - margin.left - margin.right;
    const drawHeight = this.height - margin.top - margin.bottom;

    if (drawWidth <= 0 || drawHeight <= 0) return;

    const g = this.svg
      .append('g')
      .attr('transform', `translate(${margin.left}, ${margin.top})`);

    // Render based on number of sets
    const sets = this.Data.sets;

    if (sets.length === 1) {
      this.renderSingleSet(g, sets[0], drawWidth, drawHeight);
    } else if (sets.length === 2) {
      this.renderTwoSets(g, sets, drawWidth, drawHeight);
    } else if (sets.length === 3) {
      this.renderThreeSets(g, sets, drawWidth, drawHeight);
    } else if (sets.length === 4) {
      this.renderFourSets(g, sets, drawWidth, drawHeight);
    } else {
      this.renderMultipleSets(g, sets, drawWidth, drawHeight);
    }
  }

  private renderSingleSet(
    g: d3.Selection<SVGGElement, unknown, null, undefined>,
    set: VennSet,
    width: number,
    height: number
  ): void {
    const cx = width / 2;
    const cy = height / 2;
    const radius = Math.min(width, height) * 0.35;

    // Draw circle
    const circle = g.append('circle')
      .attr('class', 'venn-circle')
      .attr('cx', cx)
      .attr('cy', cy)
      .attr('r', radius)
      .attr('fill', set.color)
      .attr('opacity', 0.6)
      .on('mouseenter', (event: MouseEvent) => this.showCircleTooltip(event, set.listName, set.size))
      .on('mousemove', (event: MouseEvent) => this.moveTooltip(event))
      .on('mouseleave', () => this.hideTooltip())
      .on('click', () => this.onCircleClick(set));
    this.applyOperandStyle(circle, set);

    // Draw label
    g.append('text')
      .attr('class', 'venn-label')
      .attr('x', cx)
      .attr('y', cy)
      .text(set.size.toString());
  }

  private renderTwoSets(
    g: d3.Selection<SVGGElement, unknown, null, undefined>,
    sets: VennSet[],
    width: number,
    height: number
  ): void {
    const cy = height / 2;

    // Calculate proportional radii based on list sizes
    const { radii, baseRadius } = this.calculateProportionalRadii(sets, width, height, 2);
    const r1 = radii[0];
    const r2 = radii[1];

    // Size the overlap by the **actual** intersection count, not a fixed
    // fraction. Otherwise the diagram lies: it always draws the circles
    // overlapping even when the lists share zero records, leading users
    // to expect a non-zero intersection that the math correctly returns
    // as 0. Math: as fraction of (r1+r2)/2, scale by share of records
    // common to both sets vs. the smaller set's size. Clamped so even
    // big intersections don't make one circle swallow the other.
    const intersectionSize = this.Data?.intersections.find(
      i => i.setIds.length === 2 && i.setIds.includes(sets[0].listId) && i.setIds.includes(sets[1].listId)
    )?.size ?? 0;
    const smallerSize = Math.min(sets[0].size, sets[1].size);
    const overlapFraction = smallerSize > 0 ? Math.min(0.85, intersectionSize / smallerSize) : 0;
    const avgRadius = (r1 + r2) / 2;
    // Visual gap when truly disjoint, so users can see "no overlap = no shared records".
    const overlap = intersectionSize > 0 ? avgRadius * Math.max(0.1, overlapFraction * 0.7) : -avgRadius * 0.15;

    const positions = [
      { cx: width / 2 - r1 + overlap / 2, r: r1, set: sets[0] },
      { cx: width / 2 + r2 - overlap / 2, r: r2, set: sets[1] }
    ];

    // Draw circles
    for (const pos of positions) {
      const circle = g.append('circle')
        .attr('class', 'venn-circle')
        .attr('cx', pos.cx)
        .attr('cy', cy)
        .attr('r', pos.r)
        .attr('fill', pos.set.color)
        .attr('opacity', 0.5)
        .on('mouseenter', (event: MouseEvent) => this.showCircleTooltip(event, pos.set.listName, pos.set.size))
        .on('mousemove', (event: MouseEvent) => this.moveTooltip(event))
        .on('mouseleave', () => this.hideTooltip())
        .on('click', () => this.onCircleClick(pos.set));
      this.applyOperandStyle(circle, pos.set);
    }

    // Find intersection data
    const intersection = this.Data?.intersections.find(
      i => i.setIds.length === 2 && i.setIds.includes(sets[0].listId) && i.setIds.includes(sets[1].listId)
    );

    // Draw intersection labels
    const leftOnlyIntersection = this.Data?.intersections.find(
      i => i.setIds.length === 1 && i.setIds[0] === sets[0].listId
    );
    const rightOnlyIntersection = this.Data?.intersections.find(
      i => i.setIds.length === 1 && i.setIds[0] === sets[1].listId
    );

    // Left only - clickable region
    if (leftOnlyIntersection) {
      this.addClickableLabel(g, positions[0].cx - positions[0].r * 0.3, cy, leftOnlyIntersection);
    }

    // Right only - clickable region
    if (rightOnlyIntersection) {
      this.addClickableLabel(g, positions[1].cx + positions[1].r * 0.3, cy, rightOnlyIntersection);
    }

    // Intersection - clickable region (center between the two circles)
    if (intersection && intersection.size > 0) {
      this.addClickableLabel(g, width / 2, cy, intersection);
    }
  }

  /**
   * Add a clickable label with background for intersection regions
   */
  private addClickableLabel(
    g: d3.Selection<SVGGElement, unknown, null, undefined>,
    x: number,
    y: number,
    intersection: VennIntersection
  ): void {
    const labelGroup = g.append('g')
      .attr('class', 'intersection-label-group')
      .style('cursor', 'pointer');

    // Add background circle/pill for better click target
    const text = intersection.size.toString();
    const padding = 8;
    const fontSize = intersection.setIds.length >= 3 ? 14 : 12;
    const rectWidth = Math.max(text.length * fontSize * 0.7 + padding * 2, 32);

    // The rect is the main hover/click target
    const rect = labelGroup.append('rect')
      .attr('x', x - rectWidth / 2)
      .attr('y', y - fontSize / 2 - padding / 2)
      .attr('width', rectWidth)
      .attr('height', fontSize + padding)
      .attr('rx', (fontSize + padding) / 2)
      .attr('ry', (fontSize + padding) / 2)
      .attr('fill', 'rgba(0,0,0,0.6)')
      .attr('class', this.isRegionSelected(intersection) ? 'intersection-region selected' : 'intersection-region');

    // Text has pointer-events: none to prevent hover flickering
    labelGroup.append('text')
      .attr('class', 'venn-label')
      .attr('x', x)
      .attr('y', y + fontSize * 0.35)
      .style('font-size', `${fontSize}px`)
      .style('pointer-events', 'none')
      .text(text);

    // Attach events to the rect (the main clickable area)
    // Show tooltip for intersection labels with proper event handling to prevent flickering
    rect
      .on('mouseenter', (event: MouseEvent) => {
        event.stopPropagation();
        // Set flag to suppress circle tooltips and prevent their mousemove from calling detectChanges
        this.isHoveringIntersectionLabel = true;
        // Hide any existing tooltip immediately without triggering detectChanges
        this.TooltipVisible = false;
        // Show the label's tooltip
        this.showLabelTooltip(event, intersection);
      })
      .on('mousemove', (event: MouseEvent) => {
        event.stopPropagation();
        // Update tooltip position without calling detectChanges (avoid flicker)
        this.moveLabelTooltipPosition(event);
      })
      .on('mouseleave', (event: MouseEvent) => {
        event.stopPropagation();
        this.isHoveringIntersectionLabel = false;
        this.TooltipVisible = false;
        this.cdr.detectChanges();
      })
      .on('click', (event: MouseEvent) => {
        event.stopPropagation();
        this.onIntersectionClick(intersection);
      });
  }

  /**
   * Check if a region is currently selected
   */
  private isRegionSelected(intersection: VennIntersection): boolean {
    if (!this.SelectedRegion) return false;
    return this.SelectedRegion.setIds.length === intersection.setIds.length &&
           this.SelectedRegion.setIds.every(id => intersection.setIds.includes(id));
  }

  /**
   * Calculate proportional radii using a small/medium/large approach
   * This avoids extreme size differences (e.g., 1000 vs 10 items)
   */
  private calculateProportionalRadii(
    sets: VennSet[],
    width: number,
    height: number,
    numSets: number
  ): { radii: number[]; baseRadius: number } {
    // Determine base radius based on number of sets
    let baseRadius: number;
    if (numSets === 1) {
      baseRadius = Math.min(width, height) * 0.35;
    } else if (numSets === 2) {
      baseRadius = Math.min(width / 2.5, height / 2) * 0.8;
    } else if (numSets === 3) {
      baseRadius = Math.min(width, height) * 0.28;
    } else {
      const cols = Math.ceil(Math.sqrt(numSets));
      const cellSize = Math.min(width / cols, height / cols);
      baseRadius = cellSize * 0.35;
    }

    // Find the size range
    const sizes = sets.map(s => s.size);
    const maxSize = Math.max(...sizes, 1);
    const minSize = Math.min(...sizes, 1);

    // If all same size or very close, use same radius
    if (maxSize === minSize || maxSize / minSize < 1.5) {
      return {
        radii: sets.map(() => baseRadius),
        baseRadius
      };
    }

    // Use logarithmic scaling with bounds for visual balance
    // Scale factor ranges from 0.7 to 1.0 based on relative size
    const minScale = 0.7;
    const maxScale = 1.0;

    const radii = sets.map(set => {
      // Use log scale for smoother visual representation
      const logMin = Math.log(minSize + 1);
      const logMax = Math.log(maxSize + 1);
      const logSize = Math.log(set.size + 1);

      // Normalize to 0-1 range
      const normalized = (logSize - logMin) / (logMax - logMin);

      // Scale to minScale-maxScale range
      const scale = minScale + normalized * (maxScale - minScale);

      return baseRadius * scale;
    });

    return { radii, baseRadius };
  }

  private renderThreeSets(
    g: d3.Selection<SVGGElement, unknown, null, undefined>,
    sets: VennSet[],
    width: number,
    height: number
  ): void {
    const cx = width / 2;
    const cy = height / 2;

    // Calculate proportional radii based on list sizes
    const { radii, baseRadius } = this.calculateProportionalRadii(sets, width, height, 3);
    const avgRadius = radii.reduce((a, b) => a + b, 0) / radii.length;
    const offset = avgRadius * 0.65; // Distance from center

    // Position circles in a triangle with individual radii
    const positions = [
      { cx: cx, cy: cy - offset * 0.8, r: radii[0], set: sets[0] }, // Top
      { cx: cx - offset * 0.9, cy: cy + offset * 0.5, r: radii[1], set: sets[1] }, // Bottom left
      { cx: cx + offset * 0.9, cy: cy + offset * 0.5, r: radii[2], set: sets[2] } // Bottom right
    ];

    // Draw circles
    for (const pos of positions) {
      const circle = g.append('circle')
        .attr('class', 'venn-circle')
        .attr('cx', pos.cx)
        .attr('cy', pos.cy)
        .attr('r', pos.r)
        .attr('fill', pos.set.color)
        .attr('opacity', 0.5)
        .on('mouseenter', (event: MouseEvent) => this.showCircleTooltip(event, pos.set.listName, pos.set.size))
        .on('mousemove', (event: MouseEvent) => this.moveTooltip(event))
        .on('mouseleave', () => this.hideTooltip())
        .on('click', () => this.onCircleClick(pos.set));
      this.applyOperandStyle(circle, pos.set);
    }

    // Draw clickable intersection labels
    for (const intersection of this.Data?.intersections || []) {
      const labelPos = this.getIntersectionLabelPosition(intersection, positions, cx, cy, avgRadius);
      if (labelPos && intersection.size > 0) {
        this.addClickableLabel(g, labelPos.x, labelPos.y, intersection);
      }
    }
  }

  private getIntersectionLabelPosition(
    intersection: VennIntersection,
    positions: Array<{ cx: number; cy: number; r?: number; set: VennSet }>,
    cx: number,
    cy: number,
    radius: number
  ): { x: number; y: number } | null {
    const n = intersection.setIds.length;

    if (n === 1) {
      // Find the single set position
      const pos = positions.find(p => p.set.listId === intersection.setIds[0]);
      if (!pos) return null;

      // Use individual radius if available, otherwise use provided radius
      const r = pos.r || radius;

      // Move label towards the outer edge, away from center
      const dx = pos.cx - cx;
      const dy = pos.cy - cy;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const offsetFactor = 0.6;

      return {
        x: pos.cx + (dx / dist) * r * offsetFactor,
        y: pos.cy + (dy / dist) * r * offsetFactor
      };
    } else if (n === 2) {
      // Average of two positions
      const pos1 = positions.find(p => p.set.listId === intersection.setIds[0]);
      const pos2 = positions.find(p => p.set.listId === intersection.setIds[1]);
      if (!pos1 || !pos2) return null;

      return {
        x: (pos1.cx + pos2.cx) / 2,
        y: (pos1.cy + pos2.cy) / 2
      };
    } else if (n === 3) {
      // Center of all three
      return { x: cx, y: cy };
    }

    return null;
  }

  /**
   * Render a 4-set Venn diagram using overlapping ellipses.
   * This is a simplified approach - true 4-set Venn diagrams use complex curves.
   * We use two pairs of rotated ellipses to create all 15 possible regions.
   */
  private renderFourSets(
    g: d3.Selection<SVGGElement, unknown, null, undefined>,
    sets: VennSet[],
    width: number,
    height: number
  ): void {
    const cx = width / 2;
    const cy = height / 2;

    // Use ellipses for 4-set Venn
    const baseSize = Math.min(width, height) * 0.35;
    const rx = baseSize * 1.2; // Ellipse horizontal radius
    const ry = baseSize * 0.7; // Ellipse vertical radius

    // Position ellipses with rotations to create overlapping regions
    // Two ellipses rotated ~45 degrees and two rotated ~-45 degrees
    const positions = [
      { cx: cx - baseSize * 0.3, cy: cy - baseSize * 0.15, rx, ry, rotation: 45, set: sets[0] },
      { cx: cx + baseSize * 0.3, cy: cy - baseSize * 0.15, rx, ry, rotation: -45, set: sets[1] },
      { cx: cx - baseSize * 0.3, cy: cy + baseSize * 0.15, rx, ry, rotation: -45, set: sets[2] },
      { cx: cx + baseSize * 0.3, cy: cy + baseSize * 0.15, rx, ry, rotation: 45, set: sets[3] }
    ];

    // Draw ellipses
    for (const pos of positions) {
      const ellipse = g.append('ellipse')
        .attr('class', 'venn-circle')
        .attr('cx', pos.cx)
        .attr('cy', pos.cy)
        .attr('rx', pos.rx)
        .attr('ry', pos.ry)
        .attr('transform', `rotate(${pos.rotation}, ${pos.cx}, ${pos.cy})`)
        .attr('fill', pos.set.color)
        .attr('opacity', 0.4)
        .on('mouseenter', (event: MouseEvent) => this.showCircleTooltip(event, pos.set.listName, pos.set.size))
        .on('mousemove', (event: MouseEvent) => this.moveTooltip(event))
        .on('mouseleave', () => this.hideTooltip())
        .on('click', () => this.onCircleClick(pos.set));
      this.applyOperandStyle(ellipse, pos.set);
    }

    // Draw clickable intersection labels
    // For 4 sets, we need to calculate positions for all 15 regions
    for (const intersection of this.Data?.intersections || []) {
      const labelPos = this.getFourSetIntersectionPosition(intersection, positions, cx, cy, baseSize);
      if (labelPos && intersection.size > 0) {
        this.addClickableLabel(g, labelPos.x, labelPos.y, intersection);
      }
    }
  }

  /**
   * Calculate label position for 4-set Venn intersections
   */
  private getFourSetIntersectionPosition(
    intersection: VennIntersection,
    positions: Array<{ cx: number; cy: number; set: VennSet }>,
    cx: number,
    cy: number,
    baseSize: number
  ): { x: number; y: number } | null {
    const n = intersection.setIds.length;
    const setIndices = intersection.setIds.map(id =>
      positions.findIndex(p => p.set.listId === id)
    ).filter(i => i >= 0);

    if (setIndices.length !== n) return null;

    if (n === 1) {
      // Single set - position at outer edge
      const pos = positions[setIndices[0]];
      const dx = pos.cx - cx;
      const dy = pos.cy - cy;
      const dist = Math.sqrt(dx * dx + dy * dy) || 1;
      return {
        x: pos.cx + (dx / dist) * baseSize * 0.6,
        y: pos.cy + (dy / dist) * baseSize * 0.6
      };
    } else if (n === 2) {
      // Two sets - average position, offset from center
      const pos1 = positions[setIndices[0]];
      const pos2 = positions[setIndices[1]];
      const avgX = (pos1.cx + pos2.cx) / 2;
      const avgY = (pos1.cy + pos2.cy) / 2;
      // Offset slightly from the center
      const dx = avgX - cx;
      const dy = avgY - cy;
      const dist = Math.sqrt(dx * dx + dy * dy) || 1;
      return {
        x: avgX + (dx / dist) * baseSize * 0.2,
        y: avgY + (dy / dist) * baseSize * 0.2
      };
    } else if (n === 3) {
      // Three sets - find the set NOT in the intersection
      const missingIndex = [0, 1, 2, 3].find(i => !setIndices.includes(i));
      if (missingIndex === undefined) return { x: cx, y: cy };

      // Position opposite to the missing set
      const missingPos = positions[missingIndex];
      const dx = cx - missingPos.cx;
      const dy = cy - missingPos.cy;
      const dist = Math.sqrt(dx * dx + dy * dy) || 1;
      return {
        x: cx + (dx / dist) * baseSize * 0.25,
        y: cy + (dy / dist) * baseSize * 0.25
      };
    } else if (n === 4) {
      // All four sets - center
      return { x: cx, y: cy };
    }

    return null;
  }

  private renderMultipleSets(
    g: d3.Selection<SVGGElement, unknown, null, undefined>,
    sets: VennSet[],
    width: number,
    height: number
  ): void {
    // For more than 3 sets, use a grid layout
    const cols = Math.ceil(Math.sqrt(sets.length));
    const rows = Math.ceil(sets.length / cols);
    const cellWidth = width / cols;
    const cellHeight = height / rows;
    const radius = Math.min(cellWidth, cellHeight) * 0.35;

    sets.forEach((set, i) => {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const cx = cellWidth * col + cellWidth / 2;
      const cy = cellHeight * row + cellHeight / 2;

      const circle = g.append('circle')
        .attr('class', 'venn-circle')
        .attr('cx', cx)
        .attr('cy', cy)
        .attr('r', radius)
        .attr('fill', set.color)
        .attr('opacity', 0.6)
        .on('mouseenter', (event: MouseEvent) => this.showCircleTooltip(event, set.listName, set.size))
        .on('mousemove', (event: MouseEvent) => this.moveTooltip(event))
        .on('mouseleave', () => this.hideTooltip())
        .on('click', () => this.onCircleClick(set));
      this.applyOperandStyle(circle, set);

      g.append('text')
        .attr('class', 'venn-label')
        .attr('x', cx)
        .attr('y', cy)
        .text(set.size.toString());

      // Add list name below
      g.append('text')
        .attr('x', cx)
        .attr('y', cy + radius + 16)
        .attr('text-anchor', 'middle')
        .attr('fill', 'var(--mj-text-secondary)')
        .attr('font-size', '11px')
        .text(set.listName.length > 15 ? set.listName.substring(0, 15) + '...' : set.listName);
    });
  }

  /**
   * Show tooltip for circle/ellipse elements.
   * This is suppressed when hovering an intersection label.
   */
  private showCircleTooltip(event: MouseEvent, title: string, count: number): void {
    // Don't show circle tooltip if hovering an intersection label
    if (this.isHoveringIntersectionLabel) {
      return;
    }
    this.showTooltip(event, title, count);
  }

  private showTooltip(event: MouseEvent, title: string, count: number): void {
    this.TooltipTitle = title;
    this.TooltipCount = count;
    this.TooltipVisible = true;
    this.moveTooltip(event);
    this.cdr.detectChanges();
  }

  private moveTooltip(event: MouseEvent): void {
    // Skip updating if hovering an intersection label (prevents flicker from circle mousemove events)
    if (this.isHoveringIntersectionLabel) {
      return;
    }

    const container = this.ContainerRef?.nativeElement;
    if (!container) return;

    const rect = container.getBoundingClientRect();
    this.TooltipX = event.clientX - rect.left + 10;
    this.TooltipY = event.clientY - rect.top - 30;
    this.cdr.detectChanges();
  }

  /**
   * Show tooltip for intersection label with proper intersection name
   */
  private showLabelTooltip(event: MouseEvent, intersection: VennIntersection): void {
    // Build the tooltip title from the intersection
    const setNames = intersection.setIds.map(id => {
      const set = this.Data?.sets.find(s => s.listId === id);
      return set?.listName || 'Unknown';
    });

    if (intersection.setIds.length === 1) {
      this.TooltipTitle = `Only in ${setNames[0]}`;
    } else {
      this.TooltipTitle = setNames.join(' ∩ ');
    }
    this.TooltipCount = intersection.size;
    this.TooltipVisible = true;
    this.moveLabelTooltipPosition(event);
    this.cdr.detectChanges();
  }

  /**
   * Update tooltip position for label without triggering extra change detection
   */
  private moveLabelTooltipPosition(event: MouseEvent): void {
    const container = this.ContainerRef?.nativeElement;
    if (!container) return;

    const rect = container.getBoundingClientRect();
    this.TooltipX = event.clientX - rect.left + 10;
    this.TooltipY = event.clientY - rect.top - 30;
    // Don't call detectChanges here - we call it once in showLabelTooltip
    // and the Angular zone will handle the position updates
  }

  private hideTooltip(): void {
    // Don't hide tooltip if we're hovering an intersection label
    if (this.isHoveringIntersectionLabel) {
      return;
    }
    this.TooltipVisible = false;
    this.cdr.detectChanges();
  }

  private onCircleClick(set: VennSet): void {
    // Find the "only in this set" intersection
    const intersection = this.Data?.intersections.find(
      i => i.setIds.length === 1 && i.setIds[0] === set.listId
    );

    if (intersection) {
      this.RegionClick.emit({
        intersection,
        recordIds: intersection.recordIds
      });
    }
  }

  private onIntersectionClick(intersection: VennIntersection): void {
    this.RegionClick.emit({
      intersection,
      recordIds: intersection.recordIds
    });
  }
}
