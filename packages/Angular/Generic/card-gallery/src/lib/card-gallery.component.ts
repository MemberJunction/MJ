import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  EventEmitter,
  Input,
  OnInit,
  Output,
  TemplateRef,
  ViewEncapsulation,
  inject,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import {
  CardTemplateEngine,
  FieldFormatterEngine,
  type CardTemplate,
  type CardsLayoutMode,
  type CardsViewConfigSpec,
  type DisplayRecord,
  type IDatasetSchema,
} from '@memberjunction/display-core';
import {
  AfterCardActionEventArgs,
  AfterCardOpenEventArgs,
  AfterCardSelectEventArgs,
  BeforeCardActionEventArgs,
  BeforeCardOpenEventArgs,
  BeforeCardSelectEventArgs,
} from './card-gallery.events';
import type {
  CardGalleryFieldVM,
  CardGalleryGroupVM,
  CardGalleryItemVM,
  CardGallerySelectionMode,
  CardGalleryState,
  CardGalleryTemplateContext,
} from './card-gallery.types';

/**
 * Pure L1A standalone Angular card gallery wrapping {@link CardTemplateEngine}
 * and {@link FieldFormatterEngine} from `@memberjunction/display-core`.
 * Zero MemberJunction core dependencies.
 */
@Component({
  standalone: true,
  selector: 'mj-card-gallery',
  imports: [NgTemplateOutlet],
  templateUrl: './card-gallery.component.html',
  styleUrls: ['./card-gallery.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
})
export class MJCardGalleryComponent implements OnInit {
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly elementRef = inject(ElementRef<HTMLElement>);

  private records: DisplayRecord[] = [];
  private schema: IDatasetSchema | null = null;
  private rowKeyField = 'ID';
  private getRowKey: ((record: DisplayRecord, index: number) => string) | null = null;
  private customTemplate: CardTemplate | null = null;
  private config: CardsViewConfigSpec | null = null;
  private layout: CardsLayoutMode = 'magazine';
  private groupByField: string | null = null;
  private searchText = '';
  private selectionMode: CardGallerySelectionMode = 'single';
  private selectedKeys = new Set<string>();
  private focusedKey: string | null = null;

  public EffectiveTemplate: CardTemplate | null = null;
  public Groups: CardGalleryGroupVM[] = [];
  public FlatItems: CardGalleryItemVM[] = [];
  public LiveAnnouncement = '';

  // ── Inputs (strict PascalCase) ─────────────────────────────────────────────

  @Input()
  public set Records(value: DisplayRecord[] | null | undefined) {
    this.records = value ? [...value] : [];
    this.rebuild();
  }
  public get Records(): DisplayRecord[] {
    return this.records;
  }

  @Input()
  public set Schema(value: IDatasetSchema | null | undefined) {
    this.schema = value ?? null;
    this.rebuild();
  }
  public get Schema(): IDatasetSchema | null {
    return this.schema;
  }

  @Input()
  public set RowKeyField(value: string) {
    this.rowKeyField = value || 'ID';
    this.rebuild();
  }
  public get RowKeyField(): string {
    return this.rowKeyField;
  }

  /** Optional callback deriving a stable key from a record and its index in `Records`. */
  @Input()
  public set GetRowKey(value: ((record: DisplayRecord, index: number) => string) | null | undefined) {
    this.getRowKey = value ?? null;
    this.rebuild();
  }
  public get GetRowKey(): ((record: DisplayRecord, index: number) => string) | null {
    return this.getRowKey;
  }

  @Input()
  public set CardTemplate(value: CardTemplate | null | undefined) {
    this.customTemplate = value ?? null;
    this.rebuild();
  }
  public get CardTemplate(): CardTemplate | null {
    return this.customTemplate;
  }

  @Input()
  public set Config(value: CardsViewConfigSpec | null | undefined) {
    this.config = value ?? null;
    if (value?.layout) this.layout = value.layout;
    if (value?.groupByField !== undefined) this.groupByField = value.groupByField;
    if (value?.enableMultiSelect !== undefined) {
      this.selectionMode = value.enableMultiSelect ? 'multiple' : this.selectionMode === 'none' ? 'none' : 'single';
    }
    this.rebuild();
  }
  public get Config(): CardsViewConfigSpec | null {
    return this.config;
  }

  @Input()
  public set Layout(value: CardsLayoutMode) {
    this.layout = value;
    this.cdr.markForCheck();
  }
  public get Layout(): CardsLayoutMode {
    return this.layout;
  }

  @Input()
  public set GroupByField(value: string | null | undefined) {
    this.groupByField = value ?? null;
    this.rebuild();
  }
  public get GroupByField(): string | null {
    return this.groupByField;
  }

  @Input()
  public set SearchText(value: string) {
    this.searchText = value ?? '';
    this.rebuild();
  }
  public get SearchText(): string {
    return this.searchText;
  }

  @Input()
  public set SelectionMode(value: CardGallerySelectionMode) {
    this.selectionMode = value;
    this.cdr.markForCheck();
  }
  public get SelectionMode(): CardGallerySelectionMode {
    return this.selectionMode;
  }

  @Input()
  public set SelectedKeys(value: string[] | null | undefined) {
    this.selectedKeys = new Set(value ?? []);
    this.syncSelectionFlags();
  }
  public get SelectedKeys(): string[] {
    return Array.from(this.selectedKeys);
  }

  @Input() public ShowToolbar = false;
  @Input() public ShowAvatar = true;
  @Input() public Loading = false;
  @Input() public AriaLabel = 'Card gallery';
  @Input() public EmptyMessage = 'No cards to display.';

  // ── Custom TemplateRef Slots ───────────────────────────────────────────────

  @Input() public CardHeaderTemplate: TemplateRef<CardGalleryTemplateContext> | null = null;
  @Input() public CardBodyTemplate: TemplateRef<CardGalleryTemplateContext> | null = null;
  @Input() public CardBadgeTemplate: TemplateRef<CardGalleryTemplateContext> | null = null;
  @Input() public CardFooterTemplate: TemplateRef<CardGalleryTemplateContext> | null = null;
  @Input() public ToolbarTemplate: TemplateRef<unknown> | null = null;
  @Input() public EmptyStateTemplate: TemplateRef<unknown> | null = null;

  // ── Outputs (uniform MJCancellableEventArgs Before* / After*) ──────────────

  @Output() public readonly BeforeCardSelect = new EventEmitter<BeforeCardSelectEventArgs>();
  @Output() public readonly AfterCardSelect = new EventEmitter<AfterCardSelectEventArgs>();
  @Output() public readonly BeforeCardOpen = new EventEmitter<BeforeCardOpenEventArgs>();
  @Output() public readonly AfterCardOpen = new EventEmitter<AfterCardOpenEventArgs>();
  @Output() public readonly BeforeCardAction = new EventEmitter<BeforeCardActionEventArgs>();
  @Output() public readonly AfterCardAction = new EventEmitter<AfterCardActionEventArgs>();
  @Output() public readonly SelectionChanged = new EventEmitter<string[]>();
  @Output() public readonly CardCountChanged = new EventEmitter<number>();

  public get IsSelectable(): boolean {
    return this.selectionMode !== 'none';
  }

  public get IsMultiSelect(): boolean {
    return this.selectionMode === 'multiple';
  }

  public ngOnInit(): void {
    this.rebuild();
  }

  // ── Imperative Public API ──────────────────────────────────────────────────

  public Refresh(): void {
    this.rebuild();
  }

  /** Selects or toggles a card by key, honoring synchronous `BeforeCardSelect` cancellation. */
  public SelectCard(key: string, additive: boolean = false): boolean {
    if (!this.IsSelectable) return false;
    const item = this.FlatItems.find((c) => c.Key === key);
    if (!item) return false;
    const useAdditive = additive && this.selectionMode === 'multiple';
    const nextSelected = useAdditive ? !this.selectedKeys.has(key) : true;

    const beforeArgs = new BeforeCardSelectEventArgs(this, key, item.Record, useAdditive, nextSelected);
    this.BeforeCardSelect.emit(beforeArgs);
    if (beforeArgs.Cancel) {
      this.announce(`Selection canceled for ${item.Title}`);
      return false;
    }

    if (useAdditive) {
      if (nextSelected) {
        this.selectedKeys.add(key);
      } else {
        this.selectedKeys.delete(key);
      }
    } else {
      this.selectedKeys = new Set([key]);
    }
    this.focusedKey = key;
    this.syncSelectionFlags();
    const list = Array.from(this.selectedKeys);
    this.SelectionChanged.emit(list);
    this.AfterCardSelect.emit(new AfterCardSelectEventArgs(this, key, item.Record, list));
    this.announce(`${nextSelected ? 'Selected' : 'Deselected'} ${item.Title}. ${list.length} selected.`);
    return true;
  }

  public SelectCards(keys: readonly string[]): void {
    if (!this.IsSelectable) return;
    const allowed = this.selectionMode === 'single' ? keys.slice(0, 1) : keys;
    const valid = allowed.filter((k) => this.FlatItems.some((c) => c.Key === k));
    this.selectedKeys = new Set(valid);
    this.syncSelectionFlags();
    this.SelectionChanged.emit(Array.from(this.selectedKeys));
    this.announce(`${this.selectedKeys.size} card(s) selected`);
  }

  public ClearSelection(): void {
    this.selectedKeys.clear();
    this.syncSelectionFlags();
    this.SelectionChanged.emit([]);
    this.announce('Selection cleared');
  }

  public OpenCard(key: string): boolean {
    const item = this.FlatItems.find((c) => c.Key === key);
    if (!item) return false;
    const beforeArgs = new BeforeCardOpenEventArgs(this, key, item.Record);
    this.BeforeCardOpen.emit(beforeArgs);
    if (beforeArgs.Cancel) return false;
    this.AfterCardOpen.emit(new AfterCardOpenEventArgs(this, key, item.Record));
    this.announce(`Opened ${item.Title}`);
    return true;
  }

  public TriggerCardAction(key: string, actionName: string): boolean {
    const item = this.FlatItems.find((c) => c.Key === key);
    if (!item) return false;
    const beforeArgs = new BeforeCardActionEventArgs(this, key, item.Record, actionName);
    this.BeforeCardAction.emit(beforeArgs);
    if (beforeArgs.Cancel) return false;
    this.AfterCardAction.emit(new AfterCardActionEventArgs(this, key, item.Record, actionName));
    return true;
  }

  public FocusCard(key: string): void {
    this.focusedKey = key;
    this.cdr.markForCheck();
    this.findCardElement(key)?.focus();
  }

  public ScrollToCard(key: string): void {
    this.findCardElement(key)?.scrollIntoView({ block: 'nearest' });
  }

  private findCardElement(key: string): HTMLElement | null {
    const nodes = this.elementRef.nativeElement.querySelectorAll('[data-card-key]') as NodeListOf<HTMLElement>;
    for (const node of Array.from(nodes)) {
      if (node.getAttribute('data-card-key') === key) {
        return node;
      }
    }
    return null;
  }

  public GetState(): CardGalleryState {
    return {
      SelectedKeys: Array.from(this.selectedKeys),
      SearchText: this.searchText,
      FocusedKey: this.focusedKey,
    };
  }

  public ApplyState(state: CardGalleryState): void {
    this.selectedKeys = new Set(state.SelectedKeys ?? []);
    this.searchText = state.SearchText ?? '';
    this.focusedKey = state.FocusedKey ?? null;
    this.rebuild();
  }

  // ── Template & Keyboard Accessibility Helpers ──────────────────────────────

  public GetTabIndex(item: CardGalleryItemVM): number {
    if (this.focusedKey) {
      return this.focusedKey === item.Key ? 0 : -1;
    }
    return item.FlatIndex === 0 ? 0 : -1;
  }

  public BuildTemplateContext(item: CardGalleryItemVM): CardGalleryTemplateContext {
    return {
      $implicit: item.Record,
      Record: item.Record,
      Item: item,
      Template: this.EffectiveTemplate,
      Key: item.Key,
      Selected: item.Selected,
      Select: (additive = false) => {
        this.SelectCard(item.Key, additive);
      },
      Open: () => {
        this.OpenCard(item.Key);
      },
    };
  }

  public OnCardClick(event: MouseEvent, item: CardGalleryItemVM): void {
    this.focusedKey = item.Key;
    if (this.IsSelectable) {
      this.SelectCard(item.Key, event.metaKey || event.ctrlKey || event.shiftKey);
    }
  }

  public OnCardKeyDown(event: KeyboardEvent, item: CardGalleryItemVM): void {
    const count = this.FlatItems.length;
    if (count === 0) return;
    if (event.key === ' ') {
      event.preventDefault();
      this.SelectCard(item.Key, this.selectionMode === 'multiple');
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      this.OpenCard(item.Key);
      return;
    }
    let nextIndex = -1;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIndex = Math.min(count - 1, item.FlatIndex + 1);
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIndex = Math.max(0, item.FlatIndex - 1);
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = count - 1;
    }
    if (nextIndex >= 0 && nextIndex !== item.FlatIndex) {
      event.preventDefault();
      const target = this.FlatItems[nextIndex];
      if (target) this.FocusCard(target.Key);
    }
  }

  // ── Private helpers ────────────────────────────────────────────────────────

  private rebuild(): void {
    const baseTemplate = this.customTemplate ?? CardTemplateEngine.GenerateTemplate(this.schema);
    this.EffectiveTemplate = CardTemplateEngine.ApplyRoleConfig(this.schema, baseTemplate, this.config);

    const sourceIndexByRef = this.buildSourceIndexMap();
    const filtered = this.filterRecords();
    const rawGroups = CardTemplateEngine.GroupCardsByField(filtered, this.groupByField);
    const flat: CardGalleryItemVM[] = [];
    let flatIndex = 0;

    this.Groups = rawGroups.map((group) => ({
      Key: group.Key,
      Label: group.Label,
      Items: group.Records.map((record) => {
        const currentFlatIndex = flatIndex++;
        const sourceIndex = sourceIndexByRef.get(record)?.shift() ?? currentFlatIndex;
        const vm = this.buildItemVM(record, currentFlatIndex, sourceIndex);
        flat.push(vm);
        return vm;
      }),
    }));
    this.FlatItems = flat;

    if (this.focusedKey && !flat.some((c) => c.Key === this.focusedKey)) {
      this.focusedKey = flat[0]?.Key ?? null;
    }
    this.CardCountChanged.emit(flat.length);
    this.cdr.markForCheck();
  }

  private buildSourceIndexMap(): Map<DisplayRecord, number[]> {
    const map = new Map<DisplayRecord, number[]>();
    this.records.forEach((record, index) => {
      const existing = map.get(record);
      if (existing) {
        existing.push(index);
      } else {
        map.set(record, [index]);
      }
    });
    return map;
  }

  private resolveDefaultKey(record: DisplayRecord, flatIndex: number): string {
    const rawKey = record[this.rowKeyField];
    return rawKey !== null && rawKey !== undefined && String(rawKey).length > 0
      ? String(rawKey)
      : `card-${flatIndex}`;
  }

  private buildItemVM(record: DisplayRecord, flatIndex: number, sourceIndex: number): CardGalleryItemVM {
    const key = this.getRowKey
      ? this.getRowKey(record, sourceIndex)
      : this.resolveDefaultKey(record, flatIndex);
    const tpl = this.EffectiveTemplate;
    const title = CardTemplateEngine.GetCombinedTitle(record, tpl) || this.fallbackTitle(record, key);
    const subtitle = tpl?.SubtitleField ? this.stringVal(record[tpl.SubtitleField]) : '';
    const description = tpl?.DescriptionField ? this.stringVal(record[tpl.DescriptionField]) : '';
    const badge = tpl?.BadgeField ? this.stringVal(record[tpl.BadgeField]) : '';
    const thumbField = tpl?.ThumbnailFields[0];
    const thumbRaw = thumbField ? this.stringVal(record[thumbField]) : '';
    const thumbnailUrl = thumbRaw && /^https?:|^data:image\//i.test(thumbRaw) ? thumbRaw : null;
    const metricFormatted = this.config?.metricField
      ? FieldFormatterEngine.FormatCompactNumber(record[this.config.metricField], this.config.metricField)
      : '';
    const fields: CardGalleryFieldVM[] = (tpl?.DisplayFields ?? []).map((f) => ({
      Field: f,
      RawValue: record[f.Name],
      FormattedValue: FieldFormatterEngine.FormatDisplayValue(record[f.Name], {
        Name: f.Name,
        DataType: f.Type === 'number' ? 'number' : f.Type === 'boolean' ? 'boolean' : f.Type === 'date' ? 'date' : 'string',
      }),
    }));

    return {
      Key: key,
      Record: record,
      Title: title,
      Subtitle: subtitle,
      Description: description,
      Badge: badge,
      Initials: CardTemplateEngine.GetInitials(title),
      AvatarColor: CardTemplateEngine.ComputeRecordColor(key),
      ThumbnailUrl: thumbnailUrl,
      MetricFormatted: metricFormatted,
      Fields: fields,
      Selected: this.selectedKeys.has(key),
      FlatIndex: flatIndex,
    };
  }

  private filterRecords(): DisplayRecord[] {
    const q = this.searchText.trim().toLowerCase();
    if (!q) return this.records;
    return this.records.filter((rec) =>
      Object.values(rec).some((val) => val !== null && val !== undefined && String(val).toLowerCase().includes(q)),
    );
  }

  private syncSelectionFlags(): void {
    for (const item of this.FlatItems) {
      item.Selected = this.selectedKeys.has(item.Key);
    }
    this.cdr.markForCheck();
  }

  private fallbackTitle(record: DisplayRecord, key: string): string {
    const candidate = record['Title'] ?? record['Name'];
    return candidate !== null && candidate !== undefined && String(candidate).trim().length > 0
      ? String(candidate)
      : key;
  }

  private stringVal(value: unknown): string {
    if (value === null || value === undefined) return '';
    return value instanceof Date ? value.toISOString() : String(value).trim();
  }

  private announce(message: string): void {
    this.LiveAnnouncement = message;
    this.cdr.markForCheck();
  }
}
