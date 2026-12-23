import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  EventEmitter,
  Input,
  OnDestroy,
  Output,
  ViewChild,
  inject,
} from '@angular/core';
import type { DisplayRecord, TagCloudColorScheme } from '@memberjunction/display-core';
import {
  MJWordCloudController,
  type WordCloudControllerConfig,
  type WordCloudLayoutPoint,
} from '@memberjunction/display-core/dom';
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

const DEFAULT_MIN_FONT_SIZE_PX = 12; // Lower font-size bound for lowest-weighted cloud items
const DEFAULT_MAX_FONT_SIZE_PX = 48; // Upper font-size bound for highest-weighted cloud items
const DEFAULT_MAX_ITEMS = 100; // Default maximum number of words displayed in the cloud
const FALLBACK_VIEWBOX = '0 0 100 100'; // Initial placeholder viewBox before L1 SVG renders

/**
 * Pure L1A Angular thin containment shell over {@link MJWordCloudController}
 * (`@memberjunction/display-core/dom`). Zero recreated SVG rendering or widget CSS.
 */
@Component({
  selector: 'mj-word-cloud',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div #l1Host class="mj-ng-l1-host"></div>`,
  styles: [`
    :host {
      display: flex;
      flex-direction: column;
      width: 100%;
      height: 100%;
      min-width: 0;
      min-height: 0;
    }

    .mj-ng-l1-host {
      display: flex;
      flex-direction: column;
      flex: 1 1 auto;
      width: 100%;
      height: 100%;
      min-width: 0;
      min-height: 0;
    }
  `],
})
export class MJWordCloudComponent implements AfterViewInit, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);
  private static nextInstanceId = 0;

  @ViewChild('l1Host', { static: true })
  private l1HostRef!: ElementRef<HTMLDivElement>;

  private controller: MJWordCloudController | null = null;
  private itemByLowerText = new Map<string, WordCloudItem>();
  private lastDomEvent: MouseEvent | KeyboardEvent | null = null;
  private hoveredTag: string | null = null;
  private readonly hostCleanups: Array<() => void> = [];

  private items: WordCloudItem[] = [];
  private minFontSize = DEFAULT_MIN_FONT_SIZE_PX;
  private maxFontSize = DEFAULT_MAX_FONT_SIZE_PX;
  private layout: 'spiral' | 'rectangular' = 'spiral';
  private colorMode: 'brand' | 'categorical' | 'weight-gradient' = 'brand';
  private interactive = true;
  private maxItems = DEFAULT_MAX_ITEMS;
  private animate = true;
  private ariaLabel = 'Word cloud';
  private keyboardNavigation = true;
  private configOverride: Partial<WordCloudControllerConfig> | null = null;
  private showHeader = false;

  // --------------- Inputs (setter pattern) ---------------

  /** Data items to display in the cloud. */
  @Input()
  public get Items(): WordCloudItem[] {
    return this.items;
  }
  public set Items(value: WordCloudItem[]) {
    this.items = Array.isArray(value) ? value : [];
    this.scheduleSync();
  }

  /** Minimum font size in pixels for the lowest-weighted item. */
  @Input()
  public get MinFontSize(): number {
    return this.minFontSize;
  }
  public set MinFontSize(value: number) {
    this.minFontSize = value;
    this.scheduleSync();
  }

  /** Maximum font size in pixels for the highest-weighted item. */
  @Input()
  public get MaxFontSize(): number {
    return this.maxFontSize;
  }
  public set MaxFontSize(value: number) {
    this.maxFontSize = value;
    this.scheduleSync();
  }

  /** Layout algorithm used for word placement. */
  @Input()
  public get Layout(): 'spiral' | 'rectangular' {
    return this.layout;
  }
  public set Layout(value: 'spiral' | 'rectangular') {
    this.layout = value;
    this.scheduleSync();
  }

  /** How colors are assigned to words. */
  @Input()
  public get ColorMode(): 'brand' | 'categorical' | 'weight-gradient' {
    return this.colorMode;
  }
  public set ColorMode(value: 'brand' | 'categorical' | 'weight-gradient') {
    this.colorMode = value;
    this.scheduleSync();
  }

  /** Whether words are clickable / hoverable. */
  @Input()
  public get Interactive(): boolean {
    return this.interactive;
  }
  public set Interactive(value: boolean) {
    this.interactive = value;
    this.scheduleSync();
  }

  /** Maximum number of items to display (heaviest are kept). */
  @Input()
  public get MaxItems(): number {
    return this.maxItems;
  }
  public set MaxItems(value: number) {
    this.maxItems = value;
    this.scheduleSync();
  }

  /** Whether to animate words in. */
  @Input()
  public get Animate(): boolean {
    return this.animate;
  }
  public set Animate(value: boolean) {
    this.animate = value;
    this.scheduleSync();
  }

  /** Accessible label for the word cloud region and fallback table caption. */
  
  private _ariaLabelledBy?: string;
  private _summary?: string;
  private _hideTableToggle = false;

  @Input()
  public get AriaLabelledBy(): string | undefined {
    return this._ariaLabelledBy;
  }
  public set AriaLabelledBy(value: string | undefined) {
    this._ariaLabelledBy = value;
    this.syncController();
  }

  @Input()
  public get Summary(): string | undefined {
    return this._summary;
  }
  public set Summary(value: string | undefined) {
    this._summary = value;
    this.syncController();
  }

  @Input()
  public get HideTableToggle(): boolean {
    return this._hideTableToggle;
  }
  public set HideTableToggle(value: boolean) {
    this._hideTableToggle = Boolean(value);
    this.syncController();
  }

  @Input()
  public get AriaLabel(): string {
    return this.ariaLabel;
  }
  public set AriaLabel(value: string) {
    this.ariaLabel = value;
    this.scheduleSync();
  }

  /** Enables keyboard focus traversal and selection on words. */
  @Input()
  public get KeyboardNavigation(): boolean {
    return this.keyboardNavigation;
  }
  public set KeyboardNavigation(value: boolean) {
    this.keyboardNavigation = value;
    this.scheduleSync();
  }

  /** Optional L1 controller configuration override. */
  @Input()
  public get Config(): Partial<WordCloudControllerConfig> | null {
    return this.configOverride;
  }
  public set Config(value: Partial<WordCloudControllerConfig> | null) {
    this.configOverride = value;
    this.scheduleSync();
  }

  /** Whether to show the L1 summary header bar above the cloud. */
  @Input()
  public get ShowHeader(): boolean {
    return this.showHeader;
  }
  public set ShowHeader(value: boolean) {
    this.showHeader = value;
    this.scheduleSync();
  }

  // --------------- Outputs ---------------

  @Output() BeforeWordSelect = new EventEmitter<BeforeWordSelectEventArgs<MJWordCloudComponent>>();
  @Output() AfterWordSelect = new EventEmitter<WordSelectedEventArgs<MJWordCloudComponent>>();
  @Output() BeforeWordHover = new EventEmitter<BeforeWordHoverEventArgs<MJWordCloudComponent>>();
  @Output() AfterWordHover = new EventEmitter<WordHoverEventArgs<MJWordCloudComponent>>();
  @Output() BeforeLayoutRecompute = new EventEmitter<BeforeWordCloudLayoutEventArgs<MJWordCloudComponent>>();
  @Output() AfterLayoutRecompute = new EventEmitter<WordCloudLayoutRecomputedEventArgs<MJWordCloudComponent>>();
  @Output() ItemClick = new EventEmitter<WordCloudItemEvent>();
  @Output() ItemHover = new EventEmitter<WordCloudItemEvent>();
  @Output() ItemLeave = new EventEmitter<WordCloudItemEvent>();

  // --------------- Public state mirrored from L1 ---------------

  public LayoutItems: WordCloudLayoutItem[] = [];
  public ViewBox = FALLBACK_VIEWBOX;
  public SelectedItem: WordCloudItem | null = null;
  public ActiveCategoryFilter: string | null = null;
  public LiveAnnouncement = '';
  public readonly KeyboardHelpId = `mj-word-cloud-help-${++MJWordCloudComponent.nextInstanceId}`;

  /** Underlying L1 vanilla DOM controller instance (available after view init). */
  public get Controller(): MJWordCloudController | null {
    return this.controller;
  }

  // --------------- Lifecycle ---------------

  public ngAfterViewInit(): void {
    const hostEl = this.l1HostRef.nativeElement;
    this.controller = new MJWordCloudController({
      AriaLabel: this.ariaLabel,
      ...(this._ariaLabelledBy !== undefined ? { AriaLabelledBy: this._ariaLabelledBy } : {}),
      ...(this._summary !== undefined ? { Summary: this._summary } : {}),
      HideTableToggle: this._hideTableToggle,
      KeyboardNavigation: this.keyboardNavigation,
      Config: this.buildControllerConfig(),
    });

    this.controller.On('BeforeTagSelect', (args) => {
      if (!this.interactive) {
        args.Cancel = true;
        return;
      }
      const item = this.findItemByText(args.Tag);
      if (!item) return;
      const before = new BeforeWordSelectEventArgs(item, this.SelectedItem, this.lastDomEvent, this);
      this.BeforeWordSelect.emit(before);
      if (before.Cancel) {
        args.Cancel = true;
        args.CancelReason = before.CancelReason;
      }
    });

    this.controller.On('AfterTagSelect', (args) => {
      const item = this.findItemByText(args.Tag);
      if (!item) return;
      const prev = this.SelectedItem;
      this.SelectedItem = item;
      this.LiveAnnouncement = `Selected ${item.Text}, weight ${item.Weight}.`;
      this.AfterWordSelect.emit(new WordSelectedEventArgs(item, prev, this.lastDomEvent, this));
      if (this.lastDomEvent) {
        this.ItemClick.emit({ Item: item, Event: this.lastDomEvent });
      }
      this.cdr.markForCheck();
    });

    this.attachHostListeners(hostEl);
    this.controller.Mount(hostEl);
    this.syncController();
  }

  public ngOnDestroy(): void {
    for (const cleanup of this.hostCleanups) {
      cleanup();
    }
    this.hostCleanups.length = 0;
    this.controller?.Destroy();
    this.controller = null;
  }

  // --------------- Imperative API ---------------

  /** Recomputes word cloud layout immediately. */
  public Refresh(): void {
    this.syncController();
    this.cdr.markForCheck();
  }

  /** Programmatically selects a word by exact (case-insensitive) text. */
  public SelectItem(text: string): boolean {
    const found = this.findItemByText(text);
    if (!found || !this.controller) {
      return false;
    }
    this.lastDomEvent = null;
    return this.controller.SelectTag(found.Text, found.Weight, 1);
  }

  /** Clears the active word selection. */
  public ClearSelection(): void {
    this.SelectedItem = null;
    this.controller?.ClearTagSelection();
    this.LiveAnnouncement = 'Word selection cleared.';
    this.cdr.markForCheck();
  }

  /** Moves DOM focus to the word matching `text`. */
  public FocusItem(text: string): boolean {
    const hostEl = this.l1HostRef?.nativeElement;
    if (!hostEl) return false;
    const needle = text.trim().toLowerCase();
    const candidates = hostEl.querySelectorAll<SVGElement>('[data-tag]');
    for (const el of Array.from(candidates)) {
      if ((el.getAttribute('data-tag') ?? '').trim().toLowerCase() === needle) {
        el.focus();
        return true;
      }
    }
    return false;
  }

  /** Filters displayed words to a single category (or `null` to show all). */
  public FilterByCategory(category: string | null): void {
    this.ActiveCategoryFilter = category;
    this.syncController();
    this.LiveAnnouncement = category
      ? `Filtered word cloud to category ${category}.`
      : 'Word cloud category filter cleared.';
    this.cdr.markForCheck();
  }

  /** Resets any category filter and clears selection. */
  public ResetFilter(): void {
    this.ActiveCategoryFilter = null;
    this.SelectedItem = null;
    this.controller?.ClearTagSelection();
    this.syncController();
    this.LiveAnnouncement = 'Word cloud reset.';
    this.cdr.markForCheck();
  }

  /** Captures serializable word cloud state. */
  public GetState(): WordCloudViewState {
    return {
      SelectedText: this.SelectedItem?.Text ?? null,
      ActiveCategoryFilter: this.ActiveCategoryFilter,
      Layout: this.layout,
      ColorMode: this.colorMode,
    };
  }

  /** Restores serializable word cloud state. */
  public ApplyState(state: Partial<WordCloudViewState>): void {
    if (state.Layout !== undefined) this.layout = state.Layout;
    if (state.ColorMode !== undefined) this.colorMode = state.ColorMode;
    if (state.ActiveCategoryFilter !== undefined) this.ActiveCategoryFilter = state.ActiveCategoryFilter;
    this.syncController();
    if (state.SelectedText) {
      this.SelectedItem = this.findItemByText(state.SelectedText);
    } else if (state.SelectedText === null) {
      this.SelectedItem = null;
      this.controller?.ClearTagSelection();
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

  public IsItemSelected(text: string): boolean {
    return this.SelectedItem?.Text.toLowerCase() === text.trim().toLowerCase();
  }

  public BuildWordAriaLabel(item: WordCloudLayoutItem): string {
    const cat = item.Category ? `, category ${item.Category}` : '';
    return `${item.Text}, weight ${item.Weight}${cat}`;
  }

  // --------------- Private helpers ---------------

  private scheduleSync(): void {
    if (this.controller) {
      this.syncController();
    }
  }

  private syncController(): void {
    if (!this.controller) return;
    const catFilter = this.ActiveCategoryFilter?.trim().toLowerCase() ?? null;
    const sourceItems = catFilter
      ? this.items.filter((item) => (item.Category ?? '').trim().toLowerCase() === catFilter)
      : this.items;

    const before = new BeforeWordCloudLayoutEventArgs(sourceItems.length, this.layout, this);
    this.BeforeLayoutRecompute.emit(before);
    if (before.Cancel) {
      return;
    }

    this.itemByLowerText.clear();
    const records: DisplayRecord[] = [];
    for (let i = 0; i < sourceItems.length; i++) {
      const item = sourceItems[i]!;
      const text = item.Text?.trim();
      if (!text) continue;
      this.itemByLowerText.set(text.toLowerCase(), item);
      records.push({
        ID: `wc-${i}`,
        Tag: text,
        Weight: item.Weight,
        Category: item.Category ?? '',
      });
    }

    this.controller.Update({
      Records: records,
      Config: this.buildControllerConfig(),
      AriaLabel: this.ariaLabel,
      ...(this._ariaLabelledBy !== undefined ? { AriaLabelledBy: this._ariaLabelledBy } : {}),
      ...(this._summary !== undefined ? { Summary: this._summary } : {}),
      HideTableToggle: this._hideTableToggle,
      KeyboardNavigation: this.keyboardNavigation,
    });

    this.mirrorControllerLayout();
    this.AfterLayoutRecompute.emit(
      new WordCloudLayoutRecomputedEventArgs(this.LayoutItems.length, this.layout, this),
    );
  }

  private buildControllerConfig(): WordCloudControllerConfig {
    return {
      sourceMode: 'field',
      fieldName: 'Tag',
      weightField: 'Weight',
      weightOp: 'avg',
      maxTags: this.maxItems,
      minFrequency: 1,
      splitDelimiters: '',
      colorScheme: this.mapColorScheme(this.colorMode),
      layout: this.layout,
      minFontSize: this.minFontSize,
      maxFontSize: this.maxFontSize,
      allowRotation: false,
      showHeader: this.showHeader,
      ...(this.configOverride ?? {}),
    };
  }

  private mapColorScheme(mode: 'brand' | 'categorical' | 'weight-gradient'): TagCloudColorScheme {
    if (mode === 'categorical') return 'categorical';
    if (mode === 'weight-gradient') return 'sequential';
    return 'brand';
  }

  private mirrorControllerLayout(): void {
    if (!this.controller) return;
    const points: readonly WordCloudLayoutPoint[] = this.controller.LayoutPoints;
    this.LayoutItems = points.map((pt, index) => {
      const original = this.findItemByText(pt.Tag);
      return {
        Text: pt.Tag,
        Weight: original?.Weight ?? pt.Weight,
        Category: original?.Category,
        Metadata: original?.Metadata,
        FontSize: pt.FontSize,
        X: pt.X,
        Y: pt.Y,
        Rotation: pt.Rotation,
        Color: pt.Color,
        Opacity: pt.Opacity,
        Index: index,
      };
    });

    const svg = this.l1HostRef?.nativeElement.querySelector('svg.mj-wc-svg');
    this.ViewBox = svg?.getAttribute('viewBox') ?? FALLBACK_VIEWBOX;
  }

  private findItemByText(text: string): WordCloudItem | null {
    return this.itemByLowerText.get(text.trim().toLowerCase()) ?? null;
  }

  private attachHostListeners(hostEl: HTMLElement): void {
    const capturePointerOrKey = (ev: Event): void => {
      if (ev instanceof MouseEvent || ev instanceof KeyboardEvent) {
        this.lastDomEvent = ev;
      }
    };
    const onKeyDown = (ev: Event): void => {
      if (ev instanceof KeyboardEvent) {
        this.lastDomEvent = ev;
        if (this.keyboardNavigation && ev.key === 'Escape' && this.SelectedItem) {
          this.ClearSelection();
        }
      }
    };
    const onMouseOver = (ev: Event): void => {
      if (!this.interactive || !(ev instanceof MouseEvent)) return;
      const target = (ev.target as Element | null)?.closest<Element>('[data-tag]');
      const tag = target?.getAttribute('data-tag') ?? null;
      if (!tag || tag === this.hoveredTag) return;
      this.hoveredTag = tag;
      const item = this.findItemByText(tag);
      if (!item) return;
      const before = new BeforeWordHoverEventArgs(item, ev, this);
      this.BeforeWordHover.emit(before);
      if (before.Cancel) return;
      this.AfterWordHover.emit(new WordHoverEventArgs(item, ev, this));
      this.ItemHover.emit({ Item: item, Event: ev });
    };
    const onMouseOut = (ev: Event): void => {
      if (!this.interactive || !(ev instanceof MouseEvent) || !this.hoveredTag) return;
      const related = (ev.relatedTarget as Element | null)?.closest<Element>('[data-tag]');
      if (related?.getAttribute('data-tag') === this.hoveredTag) return;
      const prevTag = this.hoveredTag;
      this.hoveredTag = null;
      const item = this.findItemByText(prevTag);
      if (item) {
        this.ItemLeave.emit({ Item: item, Event: ev });
      }
    };

    hostEl.addEventListener('click', capturePointerOrKey, true);
    hostEl.addEventListener('keydown', onKeyDown, true);
    hostEl.addEventListener('mouseover', onMouseOver);
    hostEl.addEventListener('mouseout', onMouseOut);

    this.hostCleanups.push(
      () => hostEl.removeEventListener('click', capturePointerOrKey, true),
      () => hostEl.removeEventListener('keydown', onKeyDown, true),
      () => hostEl.removeEventListener('mouseover', onMouseOver),
      () => hostEl.removeEventListener('mouseout', onMouseOut),
    );
  }
}
