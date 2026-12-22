import {
  Component,
  Input,
  Output,
  EventEmitter,
  OnChanges,
  SimpleChanges,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  ElementRef,
  inject,
} from '@angular/core';
import {
  BeforeWordCloudLayoutEventArgs,
  BeforeWordHoverEventArgs,
  BeforeWordSelectEventArgs,
  WordCloudItem,
  WordCloudItemEvent,
  WordCloudLayoutItem,
  WordCloudLayoutRecomputedEventArgs,
  WordCloudViewState,
  WordHoverEventArgs,
  WordSelectedEventArgs,
} from './word-cloud.types';
import { ComputeWordCloudLayout, WordCloudLayoutConfig } from './word-cloud.layout';

/** Fixed palette for categorical color mode, using MJ design-token-friendly CSS values. */
const CATEGORICAL_PALETTE: string[] = [
  'var(--mj-brand-primary)',
  'var(--mj-status-success)',
  'var(--mj-status-warning)',
  'var(--mj-status-error)',
  'var(--mj-status-info)',
  'var(--mj-brand-primary-hover)',
  'var(--mj-status-success-text)',
  'var(--mj-status-warning-text)',
];

/**
 * A reusable, pure L1A SVG-based word cloud component.
 *
 * Renders weighted text items in a spiral or rectangular layout with
 * collision detection. Supports multiple color modes using MJ design tokens,
 * optional entry animation, keyboard navigation, screen-reader data table,
 * imperative API, and cancelable `Before*`/`After*` events.
 */
@Component({
  selector: 'mj-word-cloud',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="mj-word-cloud-wrapper"
      role="region"
      [attr.aria-label]="AriaLabel"
      [attr.aria-describedby]="KeyboardHelpId"
      (keydown)="OnWrapperKeyDown($event)">
      <span class="mj-sr-only" [attr.id]="KeyboardHelpId">
        Use arrow keys, Home, and End to move between words. Press Enter or Space to select, and Escape to clear selection.
      </span>
      <div class="mj-sr-only" aria-live="polite">{{ LiveAnnouncement }}</div>
      <svg
        [attr.viewBox]="ViewBox"
        class="mj-word-cloud"
        [attr.role]="Interactive && LayoutItems.length > 0 ? 'group' : 'img'"
        [attr.aria-label]="AriaLabel + ' with ' + LayoutItems.length + ' terms'"
        [class.mj-word-cloud-animated]="Animate"
        preserveAspectRatio="xMidYMid meet">
        @for (item of LayoutItems; track item.Text; let idx = $index) {
          <text
            [attr.x]="item.X"
            [attr.y]="item.Y"
            [attr.font-size]="item.FontSize + 'px'"
            [attr.transform]="'rotate(' + item.Rotation + ' ' + item.X + ' ' + item.Y + ')'"
            [attr.data-word-index]="idx"
            [attr.tabindex]="Interactive && KeyboardNavigation ? 0 : null"
            [attr.role]="Interactive ? 'button' : null"
            [attr.aria-label]="BuildWordAriaLabel(item)"
            [attr.aria-pressed]="Interactive ? IsItemSelected(item.Text) : null"
            [style.fill]="item.Color"
            [style.opacity]="item.Opacity"
            [style.animation-delay]="Animate ? (item.Index * 30) + 'ms' : '0ms'"
            class="mj-word-cloud-item"
            [class.mj-word-cloud-interactive]="Interactive"
            [class.mj-word-cloud-selected]="IsItemSelected(item.Text)"
            text-anchor="middle"
            dominant-baseline="central"
            (click)="OnItemClick(item, $event)"
            (keydown)="OnItemKeyDown(item, idx, $event)"
            (mouseenter)="OnItemHover(item, $event)"
            (mouseleave)="OnItemLeave(item, $event)">
            {{ item.Text }}
          </text>
        }
      </svg>

      <!-- Screen-reader accessible fallback data table (WCAG 2.1 AA) -->
      <div class="mj-sr-only">
        <table>
          <caption>{{ AriaLabel }}</caption>
          <thead>
            <tr>
              <th scope="col">Term</th>
              <th scope="col">Weight</th>
              <th scope="col">Category</th>
            </tr>
          </thead>
          <tbody>
            @for (item of LayoutItems; track item.Text) {
              <tr>
                <th scope="row">{{ item.Text }}</th>
                <td>{{ item.Weight }}</td>
                <td>{{ item.Category || 'Uncategorized' }}</td>
              </tr>
            }
          </tbody>
        </table>
      </div>
    </div>
  `,
  styles: [`
    :host {
      display: block;
      width: 100%;
      height: 100%;
    }

    .mj-word-cloud-wrapper {
      position: relative;
      width: 100%;
      height: 100%;
    }

    .mj-word-cloud {
      width: 100%;
      height: 100%;
    }

    .mj-word-cloud-item {
      font-family: var(--mj-font-family, inherit);
      transition: opacity 0.2s ease, filter 0.2s ease;
      user-select: none;
    }

    .mj-word-cloud-interactive {
      cursor: pointer;
    }

    .mj-word-cloud-interactive:hover {
      opacity: 0.8 !important;
      filter: brightness(1.2);
    }

    .mj-word-cloud-interactive:focus-visible {
      outline: 2px solid var(--mj-border-focus, var(--mj-brand-primary));
      outline-offset: 2px;
    }

    .mj-word-cloud-selected {
      text-decoration: underline;
      font-weight: 700;
    }

    .mj-word-cloud-animated .mj-word-cloud-item {
      animation: mj-word-cloud-fade-in 0.4s ease-out both;
    }

    .mj-sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      padding: 0;
      margin: -1px;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
      white-space: nowrap;
      border: 0;
    }

    @keyframes mj-word-cloud-fade-in {
      from {
        opacity: 0;
      }
      to {
        opacity: 1;
      }
    }

    @media (prefers-reduced-motion: reduce) {
      .mj-word-cloud-animated .mj-word-cloud-item,
      .mj-word-cloud-item {
        animation: none !important;
        transition: none !important;
      }
    }
  `],
})
export class MJWordCloudComponent implements OnChanges {
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly hostRef = inject<ElementRef<HTMLElement>>(ElementRef);
  private static nextInstanceId = 0;

  // --------------- Inputs ---------------

  /** Data items to display in the cloud. */
  @Input() Items: WordCloudItem[] = [];

  /** Minimum font size in pixels for the lowest-weighted item. */
  @Input() MinFontSize = 12;

  /** Maximum font size in pixels for the highest-weighted item. */
  @Input() MaxFontSize = 48;

  /** Layout algorithm used for word placement. */
  @Input() Layout: 'spiral' | 'rectangular' = 'spiral';

  /**
   * How colors are assigned to words.
   * - `brand`: all words use --mj-brand-primary with opacity based on weight.
   * - `categorical`: distinct colors from a fixed palette, assigned by Category.
   * - `weight-gradient`: interpolates from muted to brand-primary based on weight.
   */
  @Input() ColorMode: 'brand' | 'categorical' | 'weight-gradient' = 'brand';

  /** Whether words are clickable / hoverable. */
  @Input() Interactive = true;

  /** Maximum number of items to display (heaviest are kept). */
  @Input() MaxItems = 100;

  /** Whether to animate words in with a staggered fade. */
  @Input() Animate = true;

  /** Accessible label for the word cloud region and fallback table caption. */
  @Input() AriaLabel = 'Word cloud';

  /** Enables keyboard focus traversal and selection on words. */
  @Input() KeyboardNavigation = true;

  // --------------- Outputs ---------------

  /** Cancelable event fired BEFORE a word is selected. Set `Cancel = true` to veto. */
  @Output() BeforeWordSelect = new EventEmitter<BeforeWordSelectEventArgs<MJWordCloudComponent>>();

  /** Event fired AFTER a non-canceled word selection completes. */
  @Output() AfterWordSelect = new EventEmitter<WordSelectedEventArgs<MJWordCloudComponent>>();

  /** Cancelable event fired BEFORE a word hover event emits. */
  @Output() BeforeWordHover = new EventEmitter<BeforeWordHoverEventArgs<MJWordCloudComponent>>();

  /** Event fired AFTER a word hover event emits. */
  @Output() AfterWordHover = new EventEmitter<WordHoverEventArgs<MJWordCloudComponent>>();

  /** Cancelable event fired BEFORE recomputing word cloud layout. */
  @Output() BeforeLayoutRecompute = new EventEmitter<BeforeWordCloudLayoutEventArgs<MJWordCloudComponent>>();

  /** Event fired AFTER word cloud layout recomputation completes. */
  @Output() AfterLayoutRecompute = new EventEmitter<WordCloudLayoutRecomputedEventArgs<MJWordCloudComponent>>();

  /** Emitted when a word is clicked (backward compatible). */
  @Output() ItemClick = new EventEmitter<WordCloudItemEvent>();

  /** Emitted when the pointer enters a word (backward compatible). */
  @Output() ItemHover = new EventEmitter<WordCloudItemEvent>();

  /** Emitted when the pointer leaves a word (backward compatible). */
  @Output() ItemLeave = new EventEmitter<WordCloudItemEvent>();

  // --------------- Public computed state ---------------

  /** Positioned items ready for rendering. */
  public LayoutItems: WordCloudLayoutItem[] = [];

  /** SVG viewBox attribute value. */
  public ViewBox = '0 0 100 100';

  /** Currently selected word item, if any. */
  public SelectedItem: WordCloudItem | null = null;

  /** Active category filter applied via imperative API, if any. */
  public ActiveCategoryFilter: string | null = null;

  /** Live screen-reader announcement text. */
  public LiveAnnouncement = '';

  public readonly KeyboardHelpId = `mj-word-cloud-help-${++MJWordCloudComponent.nextInstanceId}`;

  // --------------- Lifecycle ---------------

  ngOnChanges(_changes: SimpleChanges): void {
    this.recomputeLayout();
  }

  // --------------- Imperative API ---------------

  /** Recomputes word cloud layout immediately. */
  public Refresh(): void {
    this.recomputeLayout();
    this.cdr.markForCheck();
  }

  /** Programmatically selects a word by exact (case-insensitive) text. */
  public SelectItem(text: string): boolean {
    const found = this.LayoutItems.find((i) => i.Text.toLowerCase() === text.trim().toLowerCase());
    if (!found) {
      return false;
    }
    return this.selectWord(found, null);
  }

  /** Clears the active word selection. */
  public ClearSelection(): void {
    this.SelectedItem = null;
    this.announce('Word selection cleared.');
  }

  /** Moves DOM focus to the word matching `text`. */
  public FocusItem(text: string): boolean {
    const idx = this.LayoutItems.findIndex((i) => i.Text.toLowerCase() === text.trim().toLowerCase());
    if (idx < 0) return false;
    const el = this.hostRef.nativeElement.querySelector<SVGTextElement>(`[data-word-index="${idx}"]`);
    el?.focus();
    return Boolean(el);
  }

  /** Filters displayed words to a single category (or `null` to show all). */
  public FilterByCategory(category: string | null): void {
    this.ActiveCategoryFilter = category;
    this.recomputeLayout();
    this.announce(category ? `Filtered word cloud to category ${category}.` : 'Word cloud category filter cleared.');
  }

  /** Resets any category filter and clears selection. */
  public ResetFilter(): void {
    this.ActiveCategoryFilter = null;
    this.SelectedItem = null;
    this.recomputeLayout();
    this.announce('Word cloud reset.');
  }

  /** Captures serializable word cloud state. */
  public GetState(): WordCloudViewState {
    return {
      SelectedText: this.SelectedItem?.Text ?? null,
      ActiveCategoryFilter: this.ActiveCategoryFilter,
      Layout: this.Layout,
      ColorMode: this.ColorMode,
    };
  }

  /** Restores serializable word cloud state. */
  public ApplyState(state: Partial<WordCloudViewState>): void {
    if (state.Layout !== undefined) this.Layout = state.Layout;
    if (state.ColorMode !== undefined) this.ColorMode = state.ColorMode;
    if (state.ActiveCategoryFilter !== undefined) this.ActiveCategoryFilter = state.ActiveCategoryFilter;
    this.recomputeLayout();
    if (state.SelectedText) {
      this.SelectedItem = this.LayoutItems.find((i) => i.Text.toLowerCase() === state.SelectedText?.toLowerCase()) ?? null;
    } else if (state.SelectedText === null) {
      this.SelectedItem = null;
    }
    this.cdr.markForCheck();
  }

  /** Exports visible words as formula-neutralized CSV. */
  public ExportCsv(): string {
    const esc = (v: string): string => {
      const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
      return `"${safe.replace(/"/g, '""')}"`;
    };
    const rows = ['Text,Weight,Category'];
    for (const item of this.LayoutItems) {
      rows.push([esc(item.Text), String(item.Weight), esc(item.Category ?? '')].join(','));
    }
    return rows.join('\n');
  }

  // --------------- Event handlers ---------------

  public OnItemClick(item: WordCloudLayoutItem, event: MouseEvent): void {
    if (!this.Interactive) return;
    this.selectWord(item, event);
  }

  public OnItemKeyDown(item: WordCloudLayoutItem, index: number, event: KeyboardEvent): void {
    if (!this.Interactive || !this.KeyboardNavigation) return;
    switch (event.key) {
      case 'Enter':
      case ' ':
        event.preventDefault();
        this.selectWord(item, event);
        break;
      case 'ArrowRight':
      case 'ArrowDown':
        event.preventDefault();
        this.focusByIndex((index + 1) % Math.max(1, this.LayoutItems.length));
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        event.preventDefault();
        this.focusByIndex((index - 1 + this.LayoutItems.length) % Math.max(1, this.LayoutItems.length));
        break;
      case 'Home':
        event.preventDefault();
        this.focusByIndex(0);
        break;
      case 'End':
        event.preventDefault();
        this.focusByIndex(Math.max(0, this.LayoutItems.length - 1));
        break;
    }
  }

  public OnWrapperKeyDown(event: KeyboardEvent): void {
    if (this.KeyboardNavigation && event.key === 'Escape' && this.SelectedItem) {
      this.ClearSelection();
    }
  }

  public OnItemHover(item: WordCloudLayoutItem, event: MouseEvent): void {
    if (!this.Interactive) return;
    const before = new BeforeWordHoverEventArgs(item, event, this);
    this.BeforeWordHover.emit(before);
    if (before.Cancel) return;
    this.AfterWordHover.emit(new WordHoverEventArgs(item, event, this));
    this.ItemHover.emit({ Item: item, Event: event });
  }

  public OnItemLeave(item: WordCloudLayoutItem, event: MouseEvent): void {
    if (this.Interactive) {
      this.ItemLeave.emit({ Item: item, Event: event });
    }
  }

  public IsItemSelected(text: string): boolean {
    return this.SelectedItem?.Text === text;
  }

  public BuildWordAriaLabel(item: WordCloudLayoutItem): string {
    const cat = item.Category ? `, category ${item.Category}` : '';
    return `${item.Text}, weight ${item.Weight}${cat}`;
  }

  // --------------- Private helpers ---------------

  private selectWord(item: WordCloudLayoutItem, event: MouseEvent | KeyboardEvent | null): boolean {
    const before = new BeforeWordSelectEventArgs(item, this.SelectedItem, event, this);
    this.BeforeWordSelect.emit(before);
    if (before.Cancel) {
      return false;
    }
    const prev = this.SelectedItem;
    this.SelectedItem = item;
    this.AfterWordSelect.emit(new WordSelectedEventArgs(item, prev, event, this));
    if (event) {
      this.ItemClick.emit({ Item: item, Event: event });
    }
    this.announce(`Selected ${item.Text}, weight ${item.Weight}.`);
    return true;
  }

  private focusByIndex(index: number): void {
    const el = this.hostRef.nativeElement.querySelector<SVGTextElement>(`[data-word-index="${index}"]`);
    el?.focus();
  }

  private announce(message: string): void {
    this.LiveAnnouncement = message;
    this.cdr.markForCheck();
  }

  private recomputeLayout(): void {
    const catFilter = this.ActiveCategoryFilter?.trim().toLowerCase() ?? null;
    const sourceItems = catFilter
      ? this.Items.filter((item) => (item.Category ?? '').trim().toLowerCase() === catFilter)
      : this.Items;

    const before = new BeforeWordCloudLayoutEventArgs(sourceItems.length, this.Layout, this);
    this.BeforeLayoutRecompute.emit(before);
    if (before.Cancel) {
      return;
    }

    const config: WordCloudLayoutConfig = {
      MinFontSize: this.MinFontSize,
      MaxFontSize: this.MaxFontSize,
      Layout: this.Layout,
      MaxItems: this.MaxItems,
    };

    const result = ComputeWordCloudLayout(sourceItems, config);
    this.ViewBox = result.ViewBox;
    this.LayoutItems = this.applyColors(result.Items);
    this.AfterLayoutRecompute.emit(new WordCloudLayoutRecomputedEventArgs(this.LayoutItems.length, this.Layout, this));
  }

  /**
   * Applies color and opacity to each layout item based on the current ColorMode.
   */
  private applyColors(items: WordCloudLayoutItem[]): WordCloudLayoutItem[] {
    switch (this.ColorMode) {
      case 'brand':
        return this.applyBrandColors(items);
      case 'categorical':
        return this.applyCategoricalColors(items);
      case 'weight-gradient':
        return this.applyWeightGradientColors(items);
      default:
        return items;
    }
  }

  /**
   * Brand mode: all words use --mj-brand-primary; opacity varies with weight.
   */
  private applyBrandColors(items: WordCloudLayoutItem[]): WordCloudLayoutItem[] {
    return items.map(item => ({
      ...item,
      Color: 'var(--mj-brand-primary)',
      Opacity: 0.4 + item.Weight * 0.6, // range 0.4 - 1.0
    }));
  }

  /**
   * Categorical mode: words with the same Category share a color from the palette.
   */
  private applyCategoricalColors(items: WordCloudLayoutItem[]): WordCloudLayoutItem[] {
    const categoryIndex = new Map<string, number>();
    let nextIndex = 0;

    return items.map(item => {
      const key = item.Category ?? item.Text;
      if (!categoryIndex.has(key)) {
        categoryIndex.set(key, nextIndex);
        nextIndex++;
      }
      const colorIdx = categoryIndex.get(key)! % CATEGORICAL_PALETTE.length;
      return {
        ...item,
        Color: CATEGORICAL_PALETTE[colorIdx],
        Opacity: 1,
      };
    });
  }

  /**
   * Weight-gradient mode: low-weight words use --mj-text-muted, high-weight
   * words use --mj-brand-primary, interpolated via color-mix().
   */
  private applyWeightGradientColors(items: WordCloudLayoutItem[]): WordCloudLayoutItem[] {
    return items.map(item => {
      const pct = Math.round(item.Weight * 100);
      return {
        ...item,
        Color: `color-mix(in srgb, var(--mj-brand-primary) ${pct}%, var(--mj-text-muted))`,
        Opacity: 1,
      };
    });
  }
}
