/**
 * Pure L1 Vanilla DOM Word Cloud / Tag Cloud Controller (`MJWordCloudController`).
 * Wraps L0 `TagCloudEngine` with a weighted Archimedean spiral & rectangular collision-free
 * SVG layout, smooth font scaling (13px–42px), `--mj-*` semantic color ramps, hover elevation
 * + floating frequency/share tooltip, active selection ring, summary header with filter chip,
 * and WCAG 2.1 AA screen-reader table fallback.
 */

import {
  TagCloudEngine,
  type TagCloudItem,
  type TagCloudProjection,
  type TaggedItemLink,
} from '../engines/tag-cloud.engine.js';
import type { DisplayRecord } from '../types/dataset-schema.js';
import type { TagCloudViewConfigSpec } from '../types/display-config.js';
import {
  BuildAccessibleDataTable,
  CreateHtmlElement,
  CreateSvgElement,
  FocusElementWithClearance,
  MoveRovingFocus,
  SetRovingTabIndex,
} from './dom-a11y.js';
import {
  BaseDisplayController,
  type BaseDisplayControllerOptions,
  type BaseDisplayControllerState,
} from './dom-controller-base.js';
import {
  AfterTagSelectEventArgs,
  BeforeTagSelectEventArgs,
  type BaseDisplayEventMap,
} from './dom-events.js';

/** Extended WordCloud configuration supporting spiral/rectangular layout and font bounds. */
export interface WordCloudControllerConfig extends TagCloudViewConfigSpec {
  layout?: 'spiral' | 'rectangular'; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  minFontSize?: number; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  maxFontSize?: number; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  allowRotation?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showHeader?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Positioned tag item produced by the Archimedean spiral collision-free layout. */
export interface WordCloudLayoutPoint {
  Tag: string;
  Weight: number;
  NormalizedWeight: number;
  RecordCount: number;
  SharePct: number;
  FontSize: number;
  X: number;
  Y: number;
  Rotation: number;
  BoxWidth: number;
  BoxHeight: number;
  Color: string;
  Opacity: number;
}

/** Persisted WordCloud controller state. */
export interface WordCloudControllerState extends BaseDisplayControllerState<WordCloudControllerConfig> {
  selectedTag: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** WordCloud controller event map. */
export interface WordCloudEventMap extends BaseDisplayEventMap<WordCloudControllerState> {
  BeforeTagSelect: BeforeTagSelectEventArgs;
  AfterTagSelect: AfterTagSelectEventArgs;
}

interface LayoutBoundingBox {
  Left: number;
  Top: number;
  Right: number;
  Bottom: number;
}

const DEFAULT_TAG_CLOUD_CONFIG: WordCloudControllerConfig = {
  sourceMode: 'field',
  fieldName: 'Tags',
  weightOp: 'count',
  maxTags: 50,
  minFrequency: 1,
  colorScheme: 'categorical',
  layout: 'spiral',
  minFontSize: 13,
  maxFontSize: 42,
  allowRotation: false,
  showHeader: true,
};

const DEFAULT_MIN_FONT_PX = 13; // Minimum readable tag cloud font size in SVG user pixels
const DEFAULT_MAX_FONT_PX = 42; // Maximum hero tag cloud font size in SVG user pixels
const AVG_CHAR_WIDTH_RATIO = 0.62; // Sans-serif proportional character width estimate
const LINE_HEIGHT_RATIO = 1.25; // Vertical height factor preventing ascender/descender collisions
const WORD_PADDING_RATIO = 0.24; // Breathing margin around each word bounding box
const SPIRAL_ANGLE_STEP = 0.14; // Angular increment in radians along the Archimedean spiral
const SPIRAL_RADIUS_GROWTH = 2.6; // Radial expansion in pixels per radian
const SPIRAL_ELLIPSE_X_RATIO = 1.45; // Widescreen aspect bias matching typical dashboard cards
const RECT_RING_STEP_PX = 10; // Grid ring spacing for rectangular layout mode
const MAX_PLACEMENT_ATTEMPTS = 750; // Upper bound on spiral search iterations per word
const VIEWBOX_PADDING_PX = 24; // Outer margin around computed cloud bounds
const ROTATE_INTERVAL = 5; // Deterministic rotation frequency when allowRotation is enabled
const ROTATE_OFFSET = 3; // Deterministic offset selecting rotated words
const MIN_BRAND_OPACITY = 0.45; // Minimum legible opacity for lowest-weighted brand tags
const BRAND_OPACITY_SPAN = 0.55; // Opacity range mapped from NormalizedWeight (0.45..1.0)
const PERCENT_SCALE = 100; // Percentage multiplier for share calculations
const PILL_PAD_X = 8; // Horizontal pill ring padding around selected/hovered tag
const PILL_PAD_Y = 4; // Vertical pill ring padding around selected/hovered tag
const PILL_RADIUS_PX = 6; // Corner radius of the active tag selection ring
const TOOLTIP_OFFSET_Y = 12; // Clearance between cursor/word and floating tooltip

/** Semantic design-token categorical palette (zero hardcoded colors). */
const SEMANTIC_CATEGORICAL_RAMP: readonly string[] = [
  'var(--mj-brand-primary)',
  'var(--mj-status-info)',
  'var(--mj-status-success)',
  'var(--mj-status-warning)',
  'var(--mj-status-error)',
  'color-mix(in srgb, var(--mj-brand-primary) 75%, var(--mj-status-info))',
  'color-mix(in srgb, var(--mj-status-success) 75%, var(--mj-status-info))',
  'color-mix(in srgb, var(--mj-brand-primary) 72%, var(--mj-status-error))',
];

/** Pure L1 vanilla DOM Word Cloud / Tag Cloud controller. */
export class MJWordCloudController extends BaseDisplayController<
  WordCloudControllerConfig,
  WordCloudControllerState,
  WordCloudEventMap
> {
  public readonly Modality = 'TagCloud';
  private selectedTag: string | null = null;
  private taggedLinks: TaggedItemLink[] = [];
  private taggedRecordsById: Map<string, DisplayRecord> = new Map();
  private lastProjection: TagCloudProjection | null = null;
  private lastLayoutPoints: WordCloudLayoutPoint[] = [];

  constructor(options: BaseDisplayControllerOptions<WordCloudControllerConfig> = {}) {
    super(DEFAULT_TAG_CLOUD_CONFIG, options);
    this.MountIfProvided(options.Container);
  }

  public get SelectedTag(): string | null {
    return this.selectedTag;
  }

  public get Projection(): TagCloudProjection | null {
    return this.lastProjection;
  }

  public get LayoutPoints(): readonly WordCloudLayoutPoint[] {
    return this.lastLayoutPoints;
  }

  /** Supplies pre-joined tagged-item links for `tagged_items` source mode. */
  public SetTaggedItems(
    links: readonly TaggedItemLink[],
    recordsById: ReadonlyMap<string, DisplayRecord>,
  ): void {
    this.taggedLinks = [...links];
    this.taggedRecordsById = new Map(recordsById);
    this.config = { ...this.config, sourceMode: 'tagged_items' };
    if (this.IsMounted) this.Refresh();
  }

  /** Selects a tag; cancelable via `BeforeTagSelect`. */
  public SelectTag(tag: string, weight: number = 0, matchCount: number = 0): boolean {
    if (this.destroyed) return false;
    const before = new BeforeTagSelectEventArgs(this, tag, weight);
    if (!this.EmitBefore('BeforeTagSelect', before)) return false;

    this.selectedTag = tag;
    if (this.IsMounted) this.Refresh();
    this.EmitAfter('AfterTagSelect', new AfterTagSelectEventArgs(this, tag, weight, matchCount));
    this.Announce(`Selected tag ${tag} (${matchCount} matching records).`);
    return true;
  }

  /** Clears the active tag filter selection. */
  public ClearTagSelection(): void {
    if (this.destroyed || this.selectedTag === null) return;
    this.selectedTag = null;
    if (this.IsMounted) this.Refresh();
    this.Announce('Cleared tag selection.');
  }

  public override GetState(): WordCloudControllerState {
    return {
      ...super.GetState(),
      selectedTag: this.selectedTag,
    };
  }

  protected override OnStateApply(state: Partial<WordCloudControllerState>): void {
    if (state.selectedTag !== undefined) this.selectedTag = state.selectedTag;
  }

  protected override HasExternalData(): boolean {
    return this.config.sourceMode === 'tagged_items' && this.taggedLinks.length > 0;
  }

  protected RenderContent(doc: Document, content: HTMLElement, records: readonly DisplayRecord[]): void {
    const projection = this.config.sourceMode === 'tagged_items'
      ? TagCloudEngine.BuildFromTaggedItems(this.taggedLinks, this.taggedRecordsById, {
          MaxTags: this.config.maxTags,
          MinFrequency: this.config.minFrequency,
          WeightOp: this.config.weightOp,
          WeightField: this.config.weightField,
        })
      : TagCloudEngine.Build(
          records,
          {
            FieldName: this.config.fieldName ?? 'Tags',
            WeightField: this.config.weightField,
            WeightOp: this.config.weightOp,
            MaxTags: this.config.maxTags,
            MinFrequency: this.config.minFrequency,
            SplitDelimiters: this.config.splitDelimiters,
            ColorScheme: this.config.colorScheme,
          },
          this.GetDeniedFieldSet(),
        );
    this.lastProjection = projection;

    const wrap = CreateHtmlElement(doc, 'div', {
      class: 'mj-wc-shell',
      'data-mj-word-cloud': 'true',
    });

    if (projection.RestrictedByFls) {
      wrap.appendChild(CreateHtmlElement(doc, 'div', { class: 'mj-wc-alert' }, 'Tag cloud field is restricted.'));
      content.appendChild(wrap);
      return;
    }

    if (projection.Items.length === 0) {
      wrap.appendChild(CreateHtmlElement(doc, 'div', { class: 'mj-wc-empty' }, this.emptyMessage));
      content.appendChild(wrap);
      return;
    }

    const totalMentions = projection.Items.reduce((sum, item) => sum + item.RecordCount, 0);
    const activeLayout = this.config.layout ?? 'spiral';

    // Summary header with unique tag count, active filter chip, and layout toggle
    if (this.config.showHeader !== false) {
      wrap.appendChild(this.renderHeader(doc, projection, totalMentions, activeLayout));
    }

    // Compute collision-free Archimedean spiral (or rectangular) layout
    const minFont = this.config.minFontSize ?? DEFAULT_MIN_FONT_PX;
    const maxFont = this.config.maxFontSize ?? DEFAULT_MAX_FONT_PX;
    const { Points, ViewBox } = this.computeLayout(
      projection.Items,
      totalMentions,
      minFont,
      maxFont,
      activeLayout,
      Boolean(this.config.allowRotation),
    );
    this.lastLayoutPoints = Points;

    const stage = CreateHtmlElement(doc, 'div', {
      class: 'mj-wc-stage',
      role: 'group',
      'aria-label': this.ariaLabel,
    });

    // Floating hover tooltip (hidden until pointer/focus enters a word)
    const tooltip = CreateHtmlElement(doc, 'div', {
      class: 'mj-wc-tooltip',
      role: 'tooltip',
      'aria-hidden': 'true',
      'data-mj-wc-tooltip': 'true',
    });
    stage.appendChild(tooltip);

    let tooltipHideTimer: ReturnType<typeof setTimeout> | null = null;
    const cancelTooltipHide = (): void => {
      if (tooltipHideTimer !== null) {
        clearTimeout(tooltipHideTimer);
        tooltipHideTimer = null;
      }
    };
    const hideTooltipNow = (): void => {
      cancelTooltipHide();
      tooltip.classList.remove('is-visible');
      tooltip.setAttribute('aria-hidden', 'true');
    };
    const scheduleTooltipHide = (): void => {
      cancelTooltipHide();
      tooltipHideTimer = setTimeout(hideTooltipNow, 120); // Grace window for hoverable tooltip (WCAG 1.4.13)
    };
    // Keep tooltip open while hovered (V4)
    this.Listen(tooltip, 'mouseenter', () => {
      cancelTooltipHide();
      tooltip.classList.add('is-visible');
      tooltip.setAttribute('aria-hidden', 'false');
    });
    this.Listen(tooltip, 'mouseleave', scheduleTooltipHide);

    const svg = CreateSvgElement(doc, 'svg', {
      class: 'mj-wc-svg',
      viewBox: ViewBox,
      preserveAspectRatio: 'xMidYMid meet',
      role: 'list',
      'aria-label': `${this.ariaLabel} (ordered by weight descending)`,
    });

    const wordEls: SVGGElement[] = [];

    Points.forEach((pt, idx) => {
      const isSelected = this.selectedTag !== null && this.selectedTag.toLowerCase() === pt.Tag.toLowerCase();
      const shareLabel = `${pt.SharePct.toFixed(1)}%`;

      const itemWrapper = CreateSvgElement(doc, 'g', { role: 'listitem' });
      const group = CreateSvgElement(doc, 'g', {
        class: `mj-wc-word${isSelected ? ' is-selected' : ''}`,
        role: 'button',
        'aria-pressed': String(isSelected),
        'aria-label': `${pt.Tag}, ${pt.Weight} (${pt.RecordCount} record(s), ${shareLabel} share)`,
        'data-tag': pt.Tag,
        'data-weight': String(pt.Weight),
        'data-count': String(pt.RecordCount),
        transform: pt.Rotation !== 0
          ? `translate(${pt.X.toFixed(1)}, ${pt.Y.toFixed(1)}) rotate(${pt.Rotation})`
          : `translate(${pt.X.toFixed(1)}, ${pt.Y.toFixed(1)})`,
      });

      const pillW = pt.BoxWidth + PILL_PAD_X * 2;
      const pillH = pt.BoxHeight + PILL_PAD_Y * 2;
      const ring = CreateSvgElement(doc, 'rect', {
        class: 'mj-wc-ring',
        x: (-pillW / 2).toFixed(1),
        y: (-pillH / 2).toFixed(1),
        width: pillW.toFixed(1),
        height: pillH.toFixed(1),
        rx: String(PILL_RADIUS_PX),
        ry: String(PILL_RADIUS_PX),
      });
      group.appendChild(ring);

      const fontWeight = pt.NormalizedWeight > 0.65 ? '700' : pt.NormalizedWeight > 0.3 ? '600' : '500';
      const textEl = CreateSvgElement(doc, 'text', {
        class: 'mj-wc-text',
        x: '0',
        y: '0',
        'text-anchor': 'middle',
        'dominant-baseline': 'central',
        'font-size': `${pt.FontSize.toFixed(1)}`,
        'font-weight': fontWeight,
        fill: pt.Color,
        opacity: pt.Opacity.toFixed(2),
      }, pt.Tag);
      group.appendChild(textEl);

      const showTooltip = (clientX?: number, clientY?: number): void => {
        tooltip.textContent = '';
        tooltip.appendChild(CreateHtmlElement(doc, 'strong', { class: 'mj-wc-tooltip-tag' }, pt.Tag));
        tooltip.appendChild(
          CreateHtmlElement(
            doc,
            'span',
            { class: 'mj-wc-tooltip-meta' },
            `${pt.RecordCount} ${pt.RecordCount === 1 ? 'record' : 'records'} · ${shareLabel}`,
          ),
        );
        tooltip.classList.add('is-visible');
        tooltip.setAttribute('aria-hidden', 'false');

        if (clientX !== undefined && clientY !== undefined) {
          const rect = stage.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) {
            const relX = Math.max(12, Math.min(rect.width - 12, clientX - rect.left));
            const relY = Math.max(12, clientY - rect.top - TOOLTIP_OFFSET_Y);
            tooltip.style.left = `${relX}px`;
            tooltip.style.top = `${relY}px`;
          }
        }
      };

      this.Listen(group, 'click', () => this.SelectTag(pt.Tag, pt.Weight, pt.RecordCount));
      this.Listen(group, 'mouseenter', (ev) => {
        cancelTooltipHide();
        const me = ev as MouseEvent;
        showTooltip(me.clientX, me.clientY);
      });
      this.Listen(group, 'mousemove', (ev) => {
        const me = ev as MouseEvent;
        showTooltip(me.clientX, me.clientY);
      });
      this.Listen(group, 'mouseleave', scheduleTooltipHide);
      this.Listen(group, 'focus', () => {
        cancelTooltipHide();
        showTooltip();
      });
      this.Listen(group, 'blur', hideTooltipNow);
      this.Listen(group, 'keydown', (ev) => {
        if (!this.keyboardNavigation) return;
        const ke = ev as KeyboardEvent;
        if (ke.key === 'ArrowRight' || ke.key === 'ArrowDown') {
          ke.preventDefault();
          MoveRovingFocus(wordEls, idx, 1);
        } else if (ke.key === 'ArrowLeft' || ke.key === 'ArrowUp') {
          ke.preventDefault();
          MoveRovingFocus(wordEls, idx, -1);
        } else if (ke.key === 'Enter' || ke.key === ' ') {
          ke.preventDefault();
          this.SelectTag(pt.Tag, pt.Weight, pt.RecordCount);
        } else if (ke.key === 'Home') {
          ke.preventDefault();
          SetRovingTabIndex(wordEls, 0);
          FocusElementWithClearance(wordEls[0]);
        } else if (ke.key === 'End') {
          ke.preventDefault();
          SetRovingTabIndex(wordEls, wordEls.length - 1);
          FocusElementWithClearance(wordEls[wordEls.length - 1]);
        } else if (ke.key === 'Escape') {
          if (tooltip.getAttribute('aria-hidden') === 'false') {
            ke.preventDefault();
            hideTooltipNow();
          } else if (this.selectedTag !== null) {
            ke.preventDefault();
            this.ClearTagSelection();
          }
        }
      });

      wordEls.push(group);
      itemWrapper.appendChild(group);
      svg.appendChild(itemWrapper);
    });

    SetRovingTabIndex(wordEls, 0);
    stage.appendChild(svg);
    wrap.appendChild(stage);

    const rows = projection.Items.map((i) => {
      const pct = totalMentions > 0 ? `${((i.RecordCount / totalMentions) * PERCENT_SCALE).toFixed(1)}%` : '0.0%';
      return [i.Tag, String(i.Weight), String(i.RecordCount), pct];
    });
    const topTag = projection.Items[0];
    const summaryText = `${this.ariaLabel}: ${projection.Items.length} tags ordered by weight descending${topTag ? `; top tag: ${topTag.Tag} (${topTag.Weight})` : ''}.`;

    this.RenderVisualA11yHost(doc, content, {
      SummaryText: summaryText,
      TableCaption: `${this.ariaLabel} tag frequencies`,
      Headers: ['Tag', 'Weight', 'Records', 'Share'],
      Rows: rows,
      RenderVisual: (visualHost) => {
        visualHost.appendChild(wrap);
      },
    });
  }

  private renderHeader(
    doc: Document,
    projection: TagCloudProjection,
    totalMentions: number,
    activeLayout: 'spiral' | 'rectangular',
  ): HTMLElement {
    const header = CreateHtmlElement(doc, 'div', { class: 'mj-wc-header' });
    const left = CreateHtmlElement(doc, 'div', { class: 'mj-wc-header-left' });

    left.appendChild(
      CreateHtmlElement(
        doc,
        'span',
        { class: 'mj-wc-summary' },
        `${projection.DistinctTagCount} unique ${projection.DistinctTagCount === 1 ? 'tag' : 'tags'} · ${totalMentions} ${totalMentions === 1 ? 'mention' : 'mentions'}`,
      ),
    );

    if (this.selectedTag !== null) {
      const chip = CreateHtmlElement(doc, 'span', {
        class: 'mj-wc-filter-chip',
        'data-mj-wc-active-chip': this.selectedTag,
      });
      chip.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-wc-filter-chip-label' }, `Selected: ${this.selectedTag}`));
      const clearBtn = CreateHtmlElement(doc, 'button', {
        type: 'button',
        class: 'mj-wc-filter-chip-clear',
        'aria-label': `Clear ${this.selectedTag} filter`,
      });
      clearBtn.appendChild(CreateHtmlElement(doc, 'i', { class: 'fa-solid fa-xmark', 'aria-hidden': 'true' }));
      this.Listen(clearBtn, 'click', () => this.ClearTagSelection());
      chip.appendChild(clearBtn);
      left.appendChild(chip);
    }

    header.appendChild(left);

    const toggleGroup = CreateHtmlElement(doc, 'div', {
      class: 'mj-wc-layout-toggle',
      role: 'group',
      'aria-label': 'Word cloud layout',
    });
    const layouts: Array<{ Key: 'spiral' | 'rectangular'; Label: string }> = [
      { Key: 'spiral', Label: 'Spiral' },
      { Key: 'rectangular', Label: 'Grid' },
    ];
    for (const l of layouts) {
      const btn = CreateHtmlElement(doc, 'button', {
        type: 'button',
        class: `mj-wc-layout-btn${activeLayout === l.Key ? ' is-active' : ''}`,
        'aria-pressed': String(activeLayout === l.Key),
        'data-mj-wc-layout': l.Key,
      }, l.Label);
      this.Listen(btn, 'click', () => {
        if (this.config.layout !== l.Key) {
          this.config = { ...this.config, layout: l.Key };
          this.Refresh();
        }
      });
      toggleGroup.appendChild(btn);
    }
    header.appendChild(toggleGroup);

    return header;
  }

  private computeLayout(
    items: readonly TagCloudItem[],
    totalMentions: number,
    minFont: number,
    maxFont: number,
    layout: 'spiral' | 'rectangular',
    allowRotation: boolean,
  ): { Points: WordCloudLayoutPoint[]; ViewBox: string } {
    const placedBoxes: LayoutBoundingBox[] = [];
    const points: WordCloudLayoutPoint[] = [];

    for (let i = 0; i < items.length; i++) {
      const item = items[i]!;
      const norm = Math.max(0, Math.min(1, item.NormalizedWeight));
      const fontSize = minFont + norm * (maxFont - minFont);
      const rotation = allowRotation && i % ROTATE_INTERVAL === ROTATE_OFFSET ? 90 : 0;
      const textWidth = Math.max(fontSize * 1.4, item.Tag.length * fontSize * AVG_CHAR_WIDTH_RATIO);
      const textHeight = fontSize * LINE_HEIGHT_RATIO;
      const pad = fontSize * WORD_PADDING_RATIO;

      const gen = layout === 'rectangular'
        ? this.rectangularPositions(MAX_PLACEMENT_ATTEMPTS)
        : this.spiralPositions(MAX_PLACEMENT_ATTEMPTS);

      for (const pos of gen) {
        const effW = rotation === 90 ? textHeight : textWidth;
        const effH = rotation === 90 ? textWidth : textHeight;
        const box: LayoutBoundingBox = {
          Left: pos.X - effW / 2 - pad,
          Top: pos.Y - effH / 2 - pad,
          Right: pos.X + effW / 2 + pad,
          Bottom: pos.Y + effH / 2 + pad,
        };
        if (!this.hasCollision(box, placedBoxes)) {
          placedBoxes.push(box);
          const { Color, Opacity } = this.resolveWordColor(item, i, norm);
          points.push({
            Tag: item.Tag,
            Weight: item.Weight,
            NormalizedWeight: norm,
            RecordCount: item.RecordCount,
            SharePct: totalMentions > 0 ? (item.RecordCount / totalMentions) * PERCENT_SCALE : 0,
            FontSize: fontSize,
            X: pos.X,
            Y: pos.Y,
            Rotation: rotation,
            BoxWidth: textWidth,
            BoxHeight: textHeight,
            Color,
            Opacity,
          });
          break;
        }
      }
    }

    return { Points: points, ViewBox: this.computeViewBox(placedBoxes) };
  }

  private *spiralPositions(maxAttempts: number): Generator<{ X: number; Y: number }> {
    for (let i = 0; i < maxAttempts; i++) {
      const angle = i * SPIRAL_ANGLE_STEP;
      const radius = SPIRAL_RADIUS_GROWTH * angle;
      yield {
        X: radius * SPIRAL_ELLIPSE_X_RATIO * Math.cos(angle),
        Y: radius * Math.sin(angle),
      };
    }
  }

  private *rectangularPositions(maxAttempts: number): Generator<{ X: number; Y: number }> {
    yield { X: 0, Y: 0 };
    let attempt = 1;
    for (let ring = 1; attempt < maxAttempts; ring++) {
      const offset = ring * RECT_RING_STEP_PX;
      for (let dx = -offset; dx <= offset && attempt < maxAttempts; dx += RECT_RING_STEP_PX) {
        yield { X: dx * SPIRAL_ELLIPSE_X_RATIO, Y: -offset };
        attempt++;
        yield { X: dx * SPIRAL_ELLIPSE_X_RATIO, Y: offset };
        attempt++;
      }
      for (let dy = -offset + RECT_RING_STEP_PX; dy < offset && attempt < maxAttempts; dy += RECT_RING_STEP_PX) {
        yield { X: -offset * SPIRAL_ELLIPSE_X_RATIO, Y: dy };
        attempt++;
        yield { X: offset * SPIRAL_ELLIPSE_X_RATIO, Y: dy };
        attempt++;
      }
    }
  }

  private hasCollision(candidate: LayoutBoundingBox, placed: readonly LayoutBoundingBox[]): boolean {
    for (const box of placed) {
      if (
        candidate.Left < box.Right &&
        candidate.Right > box.Left &&
        candidate.Top < box.Bottom &&
        candidate.Bottom > box.Top
      ) {
        return true;
      }
    }
    return false;
  }

  private computeViewBox(boxes: readonly LayoutBoundingBox[]): string {
    if (boxes.length === 0) return '0 0 200 120';
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const box of boxes) {
      if (box.Left < minX) minX = box.Left;
      if (box.Top < minY) minY = box.Top;
      if (box.Right > maxX) maxX = box.Right;
      if (box.Bottom > maxY) maxY = box.Bottom;
    }
    const x = minX - VIEWBOX_PADDING_PX;
    const y = minY - VIEWBOX_PADDING_PX;
    const w = Math.max(120, maxX - minX + VIEWBOX_PADDING_PX * 2);
    const h = Math.max(80, maxY - minY + VIEWBOX_PADDING_PX * 2);
    return `${x.toFixed(1)} ${y.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)}`;
  }

  private resolveWordColor(_item: TagCloudItem, idx: number, normWeight: number): { Color: string; Opacity: number } {
    const scheme = this.config.colorScheme ?? 'categorical';
    if (scheme === 'brand') {
      return {
        Color: 'var(--mj-display-tag-color-primary, var(--mj-brand-primary))',
        Opacity: MIN_BRAND_OPACITY + normWeight * BRAND_OPACITY_SPAN,
      };
    }
    if (scheme === 'sequential') {
      const pct = Math.round(normWeight * PERCENT_SCALE);
      return {
        Color: `color-mix(in srgb, var(--mj-brand-primary) ${pct}%, var(--mj-text-secondary))`,
        Opacity: 1,
      };
    }
    return {
      Color: SEMANTIC_CATEGORICAL_RAMP[idx % SEMANTIC_CATEGORICAL_RAMP.length]!,
      Opacity: 1,
    };
  }
}
