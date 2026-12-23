import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  EmbeddedViewRef,
  EventEmitter,
  Input,
  OnDestroy,
  Output,
  TemplateRef,
  ViewChild,
  ViewContainerRef,
  inject,
} from '@angular/core';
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
  MJCardGalleryController,
  type CardSlotHooks,
  type DisplayExportFormat,
} from '@memberjunction/display-core/dom';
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
  CardGalleryItemVM,
  CardGallerySelectionMode,
  CardGalleryState,
  CardGalleryTemplateContext,
} from './card-gallery.types';

const SYNTHETIC_CARD_KEY_FIELD = '__mjNgCardKey';

/**
 * Pure L1A standalone Angular card gallery — thin containment shell over
 * `@memberjunction/display-core/dom` {@link MJCardGalleryController}.
 * Zero recreated card rendering, zero duplicated widget CSS, zero MJ runtime deps.
 */
@Component({
  standalone: true,
  selector: 'mj-card-gallery',
  templateUrl: './card-gallery.component.html',
  styleUrls: ['./card-gallery.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MJCardGalleryComponent implements AfterViewInit, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly viewContainerRef = inject(ViewContainerRef);

  @ViewChild('l1Host', { static: true }) private l1Host?: ElementRef<HTMLElement>;

  private controller: MJCardGalleryController | null = null;
  private readonly chromeSlotViews: EmbeddedViewRef<unknown>[] = [];
  private readonly contentSlotViews = new Map<HTMLElement, EmbeddedViewRef<unknown>>();
  private isMounted = false;
  private recordByKey = new Map<string, DisplayRecord>();
  private flatItemsCache: CardGalleryItemVM[] = [];
  private lastSelectionEmitKey = '';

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
  private selectedKeys: string[] = [];
  private focusedKey: string | null = null;
  private showToolbar = false;
  private showAvatar = true;
  private loading = false;
  private ariaLabel = 'Card gallery';
  private emptyMessage = 'No cards to display.';

  private cardHeaderTemplate: TemplateRef<CardGalleryTemplateContext> | null = null;
  private cardBodyTemplate: TemplateRef<CardGalleryTemplateContext> | null = null;
  private cardBadgeTemplate: TemplateRef<CardGalleryTemplateContext> | null = null;
  private cardFooterTemplate: TemplateRef<CardGalleryTemplateContext> | null = null;
  private toolbarTemplate: TemplateRef<unknown> | null = null;
  private emptyStateTemplate: TemplateRef<unknown> | null = null;

  // ── Inputs (strict PascalCase, setter-driven) ───────────

  @Input()
  public set Records(value: DisplayRecord[] | null | undefined) {
    this.records = value ? [...value] : [];
    this.rebuildFlatCacheAndSync();
  }
  public get Records(): DisplayRecord[] {
    return this.records;
  }

  @Input()
  public set Schema(value: IDatasetSchema | null | undefined) {
    this.schema = value ?? null;
    this.rebuildFlatCacheAndSync();
  }
  public get Schema(): IDatasetSchema | null {
    return this.schema;
  }

  @Input()
  public set RowKeyField(value: string) {
    const next = value || 'ID';
    if (next === this.rowKeyField) return;
    this.rowKeyField = next;
    this.rebuildFlatCacheAndSync();
  }
  public get RowKeyField(): string {
    return this.rowKeyField;
  }

  @Input()
  public set GetRowKey(value: ((record: DisplayRecord, index: number) => string) | null | undefined) {
    this.getRowKey = value ?? null;
    this.rebuildFlatCacheAndSync();
  }
  public get GetRowKey(): ((record: DisplayRecord, index: number) => string) | null {
    return this.getRowKey;
  }

  @Input()
  public set CardTemplate(value: CardTemplate | null | undefined) {
    this.customTemplate = value ?? null;
    this.rebuildFlatCacheAndSync();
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
      this.selectionMode = value.enableMultiSelect
        ? 'multiple'
        : this.selectionMode === 'none'
          ? 'none'
          : 'single';
    }
    this.rebuildFlatCacheAndSync();
  }
  public get Config(): CardsViewConfigSpec | null {
    return this.config;
  }

  @Input()
  public set Layout(value: CardsLayoutMode) {
    if (value === this.layout) return;
    this.layout = value;
    this.syncController();
  }
  public get Layout(): CardsLayoutMode {
    return this.layout;
  }

  @Input()
  public set GroupByField(value: string | null | undefined) {
    const next = value ?? null;
    if (next === this.groupByField) return;
    this.groupByField = next;
    this.rebuildFlatCacheAndSync();
  }
  public get GroupByField(): string | null {
    return this.groupByField;
  }

  @Input()
  public set SearchText(value: string) {
    const next = value ?? '';
    if (next === this.searchText) return;
    this.searchText = next;
    this.rebuildFlatCacheAndSync();
  }
  public get SearchText(): string {
    return this.searchText;
  }

  @Input()
  public set SelectionMode(value: CardGallerySelectionMode) {
    if (value === this.selectionMode) return;
    this.selectionMode = value;
    this.syncController();
  }
  public get SelectionMode(): CardGallerySelectionMode {
    return this.selectionMode;
  }

  @Input()
  public set SelectedKeys(value: string[] | null | undefined) {
    this.selectedKeys = value ? [...value] : [];
    if (this.controller) {
      this.controller.SelectItems(this.selectedKeys);
    }
    this.syncSelectedFlags();
  }
  public get SelectedKeys(): string[] {
    return this.controller ? [...this.controller.SelectedKeys] : [...this.selectedKeys];
  }

  @Input()
  public set ShowToolbar(value: boolean) {
    if (value === this.showToolbar) return;
    this.showToolbar = value;
    this.syncController();
  }
  public get ShowToolbar(): boolean {
    return this.showToolbar;
  }

  @Input()
  public set ShowAvatar(value: boolean) {
    if (value === this.showAvatar) return;
    this.showAvatar = value;
    this.syncController();
  }
  public get ShowAvatar(): boolean {
    return this.showAvatar;
  }

  @Input()
  public set Loading(value: boolean) {
    if (value === this.loading) return;
    this.loading = value;
    this.cdr.markForCheck();
  }
  public get Loading(): boolean {
    return this.loading;
  }

  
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
  public set AriaLabel(value: string) {
    const next = value ?? 'Card gallery';
    if (next === this.ariaLabel) return;
    this.ariaLabel = next;
    this.syncController();
  }
  public get AriaLabel(): string {
    return this.ariaLabel;
  }

  @Input()
  public set EmptyMessage(value: string) {
    const next = value ?? 'No cards to display.';
    if (next === this.emptyMessage) return;
    this.emptyMessage = next;
    this.syncController();
  }
  public get EmptyMessage(): string {
    return this.emptyMessage;
  }

  @Input()
  public set CardHeaderTemplate(value: TemplateRef<CardGalleryTemplateContext> | null) {
    const presenceChanged = Boolean(value) !== Boolean(this.cardHeaderTemplate);
    this.cardHeaderTemplate = value;
    this.handleSlotTemplateChange(presenceChanged);
  }
  public get CardHeaderTemplate(): TemplateRef<CardGalleryTemplateContext> | null {
    return this.cardHeaderTemplate;
  }

  @Input()
  public set CardBodyTemplate(value: TemplateRef<CardGalleryTemplateContext> | null) {
    const presenceChanged = Boolean(value) !== Boolean(this.cardBodyTemplate);
    this.cardBodyTemplate = value;
    this.handleSlotTemplateChange(presenceChanged);
  }
  public get CardBodyTemplate(): TemplateRef<CardGalleryTemplateContext> | null {
    return this.cardBodyTemplate;
  }

  @Input()
  public set CardBadgeTemplate(value: TemplateRef<CardGalleryTemplateContext> | null) {
    const presenceChanged = Boolean(value) !== Boolean(this.cardBadgeTemplate);
    this.cardBadgeTemplate = value;
    this.handleSlotTemplateChange(presenceChanged);
  }
  public get CardBadgeTemplate(): TemplateRef<CardGalleryTemplateContext> | null {
    return this.cardBadgeTemplate;
  }

  @Input()
  public set CardFooterTemplate(value: TemplateRef<CardGalleryTemplateContext> | null) {
    const presenceChanged = Boolean(value) !== Boolean(this.cardFooterTemplate);
    this.cardFooterTemplate = value;
    this.handleSlotTemplateChange(presenceChanged);
  }
  public get CardFooterTemplate(): TemplateRef<CardGalleryTemplateContext> | null {
    return this.cardFooterTemplate;
  }

  @Input()
  public set ToolbarTemplate(value: TemplateRef<unknown> | null) {
    const presenceChanged = Boolean(value) !== Boolean(this.toolbarTemplate);
    this.toolbarTemplate = value;
    this.handleSlotTemplateChange(presenceChanged);
  }
  public get ToolbarTemplate(): TemplateRef<unknown> | null {
    return this.toolbarTemplate;
  }

  @Input()
  public set EmptyStateTemplate(value: TemplateRef<unknown> | null) {
    const presenceChanged = Boolean(value) !== Boolean(this.emptyStateTemplate);
    this.emptyStateTemplate = value;
    this.handleSlotTemplateChange(presenceChanged);
  }
  public get EmptyStateTemplate(): TemplateRef<unknown> | null {
    return this.emptyStateTemplate;
  }

  // ── Outputs (uniform MJCancellableEventArgs Before* / After*) ──────────────

  @Output() public readonly BeforeCardSelect = new EventEmitter<BeforeCardSelectEventArgs>();
  @Output() public readonly AfterCardSelect = new EventEmitter<AfterCardSelectEventArgs>();
  @Output() public readonly BeforeCardOpen = new EventEmitter<BeforeCardOpenEventArgs>();
  @Output() public readonly AfterCardOpen = new EventEmitter<AfterCardOpenEventArgs>();
  @Output() public readonly BeforeCardAction = new EventEmitter<BeforeCardActionEventArgs>();
  @Output() public readonly AfterCardAction = new EventEmitter<AfterCardActionEventArgs>();
  @Output() public readonly SelectionChanged = new EventEmitter<string[]>();
  @Output() public readonly CardCountChanged = new EventEmitter<number>();

  // ── Public Getters ─────────────────────────────────────────────────────────

  /** Contained L1 vanilla DOM controller instance (available after view init). */
  public get Controller(): MJCardGalleryController | null {
    return this.controller;
  }

  public get EffectiveTemplate(): CardTemplate | null {
    const base = this.customTemplate ?? CardTemplateEngine.GenerateTemplate(this.schema);
    return CardTemplateEngine.ApplyRoleConfig(this.schema, base, this.buildConfig());
  }

  public get FlatItems(): CardGalleryItemVM[] {
    return this.flatItemsCache;
  }

  public get IsSelectable(): boolean {
    return this.selectionMode !== 'none';
  }

  public get IsMultiSelect(): boolean {
    return this.selectionMode === 'multiple';
  }

  // ── Lifecycle ──────────────────────────────────────────────────────────────

  public ngAfterViewInit(): void {
    this.rebuildFlatCache();
    this.mountController();
  }

  public ngOnDestroy(): void {
    this.destroyController();
  }

  // ── Imperative Public API (100% delegated to contained MJCardGalleryController)

  public Refresh(): void {
    this.rebuildFlatCache();
    this.controller?.Refresh();
  }

  public SelectCard(key: string, additive: boolean = false): boolean {
    if (!this.IsSelectable) return false;
    const record = this.recordByKey.get(key);
    if (!record) return false;
    const useAdditive = additive && this.selectionMode === 'multiple';
    const current = new Set(this.SelectedKeys);
    const nextSelected = useAdditive ? !current.has(key) : true;

    const beforeArgs = new BeforeCardSelectEventArgs(this, key, record, useAdditive, nextSelected);
    this.BeforeCardSelect.emit(beforeArgs);
    if (beforeArgs.Cancel) return false;

    if (useAdditive) {
      if (nextSelected) current.add(key);
      else current.delete(key);
    } else {
      current.clear();
      current.add(key);
    }
    const nextKeys = Array.from(current);
    this.selectedKeys = nextKeys;
    this.focusedKey = key;
    if (this.controller) {
      this.controller.SelectItems(nextKeys);
    }
    this.syncSelectedFlags();
    this.emitSelectionIfChanged(nextKeys);
    this.AfterCardSelect.emit(new AfterCardSelectEventArgs(this, key, record, nextKeys));
    return true;
  }

  public SelectCards(keys: readonly string[]): void {
    if (!this.IsSelectable) return;
    const allowed = this.selectionMode === 'single' ? keys.slice(0, 1) : keys;
    const valid = allowed.filter((k) => this.recordByKey.has(k));
    this.selectedKeys = [...valid];
    this.controller?.SelectItems(valid);
    this.syncSelectedFlags();
    this.emitSelectionIfChanged(valid);
  }

  public SelectItems(keys: readonly string[]): boolean {
    return this.controller?.SelectItems(keys) ?? false;
  }

  public ClearSelection(): void {
    this.selectedKeys = [];
    this.controller?.ClearSelection();
    this.syncSelectedFlags();
    this.emitSelectionIfChanged([]);
  }

  public OpenCard(key: string): boolean {
    const record = this.recordByKey.get(key);
    if (!record) return false;
    const beforeArgs = new BeforeCardOpenEventArgs(this, key, record);
    this.BeforeCardOpen.emit(beforeArgs);
    if (beforeArgs.Cancel) return false;
    this.AfterCardOpen.emit(new AfterCardOpenEventArgs(this, key, record));
    return true;
  }

  public TriggerCardAction(key: string, actionName: string): boolean {
    return this.controller?.TriggerCardAction(key, actionName) ?? false;
  }

  public FocusCard(key: string): void {
    this.focusedKey = key;
    this.controller?.ScrollToItem(key);
  }

  public ScrollToCard(key: string): void {
    this.controller?.ScrollToItem(key);
  }

  public Export(format: DisplayExportFormat = 'csv'): string {
    return this.controller?.Export(format) ?? '';
  }

  public GetState(): CardGalleryState {
    return {
      SelectedKeys: this.SelectedKeys,
      SearchText: this.searchText,
      FocusedKey: this.focusedKey,
    };
  }

  public ApplyState(state: CardGalleryState): void {
    this.selectedKeys = [...(state.SelectedKeys ?? [])];
    this.searchText = state.SearchText ?? '';
    this.focusedKey = state.FocusedKey ?? null;
    this.rebuildFlatCacheAndSync();
    if (this.controller) {
      this.controller.SelectItems(this.selectedKeys);
    }
  }

  // ── Private L1 Containment Plumbing ────────────────────────────────────────

  private mountController(): void {
    const host = this.l1Host?.nativeElement;
    if (!host) return;
    this.destroyController();

    const prepared = this.prepareRecordsForController();
    const ctrl = new MJCardGalleryController({
      Records: prepared.Records,
      Schema: this.schema,
      Config: this.buildConfig(),
      KeyField: prepared.KeyField,
      DeniedFields: prepared.DeniedFields,
      AriaLabel: this.ariaLabel,
      ...(this._ariaLabelledBy !== undefined ? { AriaLabelledBy: this._ariaLabelledBy } : {}),
      ...(this._summary !== undefined ? { Summary: this._summary } : {}),
      HideTableToggle: this._hideTableToggle,
      EmptyMessage: this.emptyMessage,
      SearchTerm: this.searchText,
      Slots: this.buildSlots(),
    });

    this.wireControllerEvents(ctrl);
    this.controller = ctrl;
    ctrl.Mount(host);
    if (this.selectedKeys.length > 0) {
      ctrl.SelectItems(this.selectedKeys);
    }
    this.isMounted = true;
  }

  private destroyController(): void {
    this.isMounted = false;
    this.destroyAllSlotViews();
    if (this.controller) {
      this.controller.Destroy();
      this.controller = null;
    }
  }

  private handleSlotTemplateChange(presenceChanged: boolean): void {
    if (!this.isMounted || !this.controller) return;
    if (presenceChanged) {
      const snapshot = this.controller.GetState();
      this.mountController();
      this.controller?.ApplyState(snapshot);
      return;
    }
    this.controller.Refresh();
  }

  private rebuildFlatCacheAndSync(): void {
    this.rebuildFlatCache();
    this.syncController();
  }

  private syncController(): void {
    if (!this.controller || !this.isMounted) return;
    const prepared = this.prepareRecordsForController();
    this.controller.Update({
      Records: prepared.Records,
      Schema: this.schema,
      Config: this.buildConfig(),
      KeyField: prepared.KeyField,
      DeniedFields: prepared.DeniedFields,
      AriaLabel: this.ariaLabel,
      ...(this._ariaLabelledBy !== undefined ? { AriaLabelledBy: this._ariaLabelledBy } : {}),
      ...(this._summary !== undefined ? { Summary: this._summary } : {}),
      HideTableToggle: this._hideTableToggle,
      EmptyMessage: this.emptyMessage,
    });
    this.controller.SetSearchTerm(this.searchText);
  }

  private buildConfig(): CardsViewConfigSpec {
    return {
      ...(this.config ?? {}),
      layout: this.layout,
      groupByField: this.groupByField,
      enableMultiSelect: this.selectionMode === 'multiple',
    };
  }

  private prepareRecordsForController(): {
    Records: DisplayRecord[];
    KeyField: string;
    DeniedFields: string[];
  } {
    const useSynthetic = Boolean(this.getRowKey);
    const out: DisplayRecord[] = [];
    for (const item of this.flatItemsCache) {
      if (useSynthetic) {
        out.push({ ...item.Record, [SYNTHETIC_CARD_KEY_FIELD]: item.Key });
      } else {
        out.push(item.Record);
      }
    }
    return {
      Records: out,
      KeyField: useSynthetic ? SYNTHETIC_CARD_KEY_FIELD : this.rowKeyField,
      DeniedFields: useSynthetic ? [SYNTHETIC_CARD_KEY_FIELD] : [],
    };
  }

  private rebuildFlatCache(): void {
    const sourceIndexByRef = new Map<DisplayRecord, number[]>();
    this.records.forEach((rec, i) => {
      const bucket = sourceIndexByRef.get(rec);
      if (bucket) bucket.push(i);
      else sourceIndexByRef.set(rec, [i]);
    });

    const q = this.searchText.trim().toLowerCase();
    const filtered = q
      ? this.records.filter((rec) =>
          Object.values(rec).some((val) => val !== null && val !== undefined && String(val).toLowerCase().includes(q)),
        )
      : this.records;

    const groups = CardTemplateEngine.GroupCardsByField(filtered, this.groupByField);
    const tpl = this.EffectiveTemplate;
    const selectedSet = new Set(this.SelectedKeys);
    const nextMap = new Map<string, DisplayRecord>();
    const items: CardGalleryItemVM[] = [];
    let flatIdx = 0;

    for (const group of groups) {
      for (const rec of group.Records) {
        const idx = flatIdx++;
        const srcIdx = sourceIndexByRef.get(rec)?.shift() ?? idx;
        const rawKey = rec[this.rowKeyField];
        const key = this.getRowKey
          ? this.getRowKey(rec, srcIdx)
          : rawKey !== null && rawKey !== undefined && String(rawKey).length > 0
            ? String(rawKey)
            : `card-${idx}`;
        nextMap.set(key, rec);

        const title =
          CardTemplateEngine.GetCombinedTitle(rec, tpl) ||
          String(rec['Title'] ?? rec['Name'] ?? key);
        const fields: CardGalleryFieldVM[] = (tpl?.DisplayFields ?? []).map((f) => ({
          Field: f,
          RawValue: rec[f.Name],
          FormattedValue: FieldFormatterEngine.FormatDisplayValue(rec[f.Name], {
            Name: f.Name,
            DataType: f.Type === 'number' ? 'number' : f.Type === 'boolean' ? 'boolean' : f.Type === 'date' ? 'date' : 'string',
          }),
        }));
        items.push({
          Key: key,
          Record: rec,
          Title: title,
          Subtitle: tpl?.SubtitleField ? String(rec[tpl.SubtitleField] ?? '').trim() : '',
          Description: tpl?.DescriptionField ? String(rec[tpl.DescriptionField] ?? '').trim() : '',
          Badge: tpl?.BadgeField ? String(rec[tpl.BadgeField] ?? '').trim() : '',
          Initials: CardTemplateEngine.GetInitials(title),
          AvatarColor: CardTemplateEngine.ComputeRecordColor(key),
          ThumbnailUrl: null,
          MetricFormatted: this.config?.metricField
            ? FieldFormatterEngine.FormatCompactNumber(rec[this.config.metricField], this.config.metricField)
            : '',
          Fields: fields,
          Selected: selectedSet.has(key),
          FlatIndex: idx,
        });
      }
    }

    this.recordByKey = nextMap;
    this.flatItemsCache = items;
    this.CardCountChanged.emit(items.length);
  }

  private syncSelectedFlags(): void {
    const selectedSet = new Set(this.SelectedKeys);
    for (const item of this.flatItemsCache) {
      item.Selected = selectedSet.has(item.Key);
    }
  }

  private buildSlots(): Partial<CardSlotHooks> {
    const slots: Partial<CardSlotHooks> = {};
    if (this.cardBodyTemplate) {
      slots.RenderCardBody = (container: HTMLElement, record: DisplayRecord, template: CardTemplate | null) => {
        const tpl = this.cardBodyTemplate;
        if (!tpl) return;
        const item = this.findItemForRecord(record);
        this.mountContentSlot(container, tpl, this.buildTemplateContext(item, record, template));
      };
    }
    if (this.cardFooterTemplate) {
      slots.RenderCardFooter = (container: HTMLElement, record: DisplayRecord, cardKey: string) => {
        const tpl = this.cardFooterTemplate;
        if (!tpl) return;
        const item = this.flatItemsCache.find((i) => i.Key === cardKey) ?? this.findItemForRecord(record);
        this.mountContentSlot(container, tpl, this.buildTemplateContext(item, this.recordByKey.get(cardKey) ?? record, this.EffectiveTemplate));
      };
    }
    if (this.toolbarTemplate) {
      slots.RenderToolbar = (container: HTMLElement) => {
        const tpl = this.toolbarTemplate;
        if (tpl) this.mountChromeSlot(container, tpl, {});
      };
    }
    if (this.emptyStateTemplate) {
      slots.RenderEmpty = (container: HTMLElement) => {
        const tpl = this.emptyStateTemplate;
        if (tpl) this.mountContentSlot(container, tpl, {});
      };
    }
    return slots;
  }

  private buildTemplateContext(
    item: CardGalleryItemVM | undefined,
    record: DisplayRecord,
    template: CardTemplate | null,
  ): CardGalleryTemplateContext {
    const key = item?.Key ?? String(record[this.rowKeyField] ?? '');
    const resolvedItem: CardGalleryItemVM = item ?? {
      Key: key,
      Record: record,
      Title: String(record['Name'] ?? record['Title'] ?? key),
      Subtitle: '',
      Description: '',
      Badge: '',
      Initials: '',
      AvatarColor: '',
      ThumbnailUrl: null,
      MetricFormatted: '',
      Fields: [],
      Selected: this.SelectedKeys.includes(key),
      FlatIndex: 0,
    };
    return {
      $implicit: resolvedItem.Record,
      Record: resolvedItem.Record,
      Item: resolvedItem,
      Template: template,
      Key: key,
      Selected: resolvedItem.Selected,
      Select: (additive = false) => {
        this.SelectCard(key, additive);
      },
      Open: () => {
        this.OpenCard(key);
      },
    };
  }

  private findItemForRecord(record: DisplayRecord): CardGalleryItemVM | undefined {
    const keyVal = record[SYNTHETIC_CARD_KEY_FIELD] ?? record[this.rowKeyField];
    if (keyVal !== null && keyVal !== undefined) {
      const byKey = this.flatItemsCache.find((i) => i.Key === String(keyVal));
      if (byKey) return byKey;
    }
    return this.flatItemsCache.find((i) => i.Record === record);
  }

  private wireControllerEvents(ctrl: MJCardGalleryController): void {
    ctrl.On('BeforeCardSelect', (ev) => {
      if (!this.IsSelectable) {
        ev.Cancel = true;
        return;
      }
      const origRecord = this.recordByKey.get(ev.CardKey) ?? ev.Record ?? {};
      const isSelected = ctrl.SelectedKeys.includes(ev.CardKey);
      const isAdditive = this.selectionMode === 'multiple';
      const args = new BeforeCardSelectEventArgs(this, ev.CardKey, origRecord, isAdditive, !isSelected);
      this.BeforeCardSelect.emit(args);
      if (args.Cancel) {
        ev.Cancel = true;
        ev.CancelReason = args.CancelReason;
      }
    });

    ctrl.On('AfterCardSelect', (ev) => {
      const keys = [...ev.SelectedKeys];
      this.selectedKeys = keys;
      this.focusedKey = ev.CardKey;
      this.syncSelectedFlags();
      const origRecord = this.recordByKey.get(ev.CardKey) ?? {};
      this.emitSelectionIfChanged(keys);
      this.AfterCardSelect.emit(new AfterCardSelectEventArgs(this, ev.CardKey, origRecord, keys));
    });

    ctrl.On('AfterSelectionChange', (ev) => {
      const keys = [...ev.SelectedKeys];
      this.selectedKeys = keys;
      this.syncSelectedFlags();
      this.emitSelectionIfChanged(keys);
    });

    ctrl.On('BeforeItemActivate', (ev) => {
      const origRecord = this.recordByKey.get(ev.ItemKey) ?? ev.Record ?? {};
      const args = new BeforeCardOpenEventArgs(this, ev.ItemKey, origRecord);
      this.BeforeCardOpen.emit(args);
      if (args.Cancel) {
        ev.Cancel = true;
        ev.CancelReason = args.CancelReason;
      }
    });

    ctrl.On('AfterItemActivate', (ev) => {
      const origRecord = this.recordByKey.get(ev.ItemKey) ?? ev.Record ?? {};
      this.AfterCardOpen.emit(new AfterCardOpenEventArgs(this, ev.ItemKey, origRecord));
    });

    ctrl.On('BeforeCardAction', (ev) => {
      const origRecord = this.recordByKey.get(ev.CardKey) ?? {};
      const args = new BeforeCardActionEventArgs(this, ev.CardKey, origRecord, ev.ActionId);
      this.BeforeCardAction.emit(args);
      if (args.Cancel) {
        ev.Cancel = true;
        ev.CancelReason = args.CancelReason;
      }
    });

    ctrl.On('AfterCardAction', (ev) => {
      const origRecord = this.recordByKey.get(ev.CardKey) ?? {};
      this.AfterCardAction.emit(new AfterCardActionEventArgs(this, ev.CardKey, origRecord, ev.ActionId));
    });

    ctrl.On('AfterRefresh', () => {
      this.pruneDisconnectedSlotViews();
    });
  }

  private emitSelectionIfChanged(keys: string[]): void {
    const sig = keys.join('\u0000');
    if (sig === this.lastSelectionEmitKey) return;
    this.lastSelectionEmitKey = sig;
    this.SelectionChanged.emit(keys);
  }

  private mountChromeSlot<TContext>(container: HTMLElement, template: TemplateRef<TContext>, context: TContext): void {
    const viewRef = this.viewContainerRef.createEmbeddedView(template, context);
    this.chromeSlotViews.push(viewRef);
    container.textContent = '';
    for (const node of viewRef.rootNodes) {
      container.appendChild(node as Node);
    }
    viewRef.detectChanges();
  }

  private mountContentSlot<TContext>(container: HTMLElement, template: TemplateRef<TContext>, context: TContext): void {
    const existing = this.contentSlotViews.get(container);
    if (existing && !existing.destroyed) {
      existing.destroy();
    }
    const viewRef = this.viewContainerRef.createEmbeddedView(template, context);
    this.contentSlotViews.set(container, viewRef);
    container.textContent = '';
    for (const node of viewRef.rootNodes) {
      container.appendChild(node as Node);
    }
    viewRef.detectChanges();
  }

  private pruneDisconnectedSlotViews(): void {
    for (const [container, view] of Array.from(this.contentSlotViews.entries())) {
      if (!container.isConnected) {
        if (!view.destroyed) view.destroy();
        this.contentSlotViews.delete(container);
      }
    }
  }

  private destroyAllSlotViews(): void {
    while (this.chromeSlotViews.length > 0) {
      const view = this.chromeSlotViews.pop();
      if (view && !view.destroyed) view.destroy();
    }
    for (const view of this.contentSlotViews.values()) {
      if (!view.destroyed) view.destroy();
    }
    this.contentSlotViews.clear();
  }
}
