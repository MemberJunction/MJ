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
  CalendarPlacementEngine,
  FormatIsoDateLocal,
  FormatRescheduledDateValue,
  ShiftDatePreservingTime,
  StartOfDay,
  ToCalendarDate,
  type CalendarField,
  type CalendarItem,
  type CalendarMode,
  type CalendarViewConfigSpec,
  type DisplayRecord,
  type IDatasetSchema,
} from '@memberjunction/display-core';
import {
  MJCalendarController,
  type DisplayExportFormat,
  type DisplaySlotHooks,
} from '@memberjunction/display-core/dom';
import {
  AfterCalendarDateNavigateEventArgs,
  AfterCalendarEventMoveEventArgs,
  AfterCalendarEventResizeEventArgs,
  AfterCalendarEventSelectEventArgs,
  AfterCalendarModeChangeEventArgs,
  AfterCalendarQuickCreateEventArgs,
  BeforeCalendarDateNavigateEventArgs,
  BeforeCalendarEventMoveEventArgs,
  BeforeCalendarEventResizeEventArgs,
  BeforeCalendarEventSelectEventArgs,
  BeforeCalendarModeChangeEventArgs,
  BeforeCalendarQuickCreateEventArgs,
} from './calendar.events';
import type {
  CalendarComponentState,
  CalendarEventTemplateContext,
} from './calendar.types';

const DEFAULT_MAX_VISIBLE_LANES = 3; // Standard month cell visible event rows before "+N more"

/**
 * Pure L1A standalone Angular calendar — thin containment shell over
 * `@memberjunction/display-core/dom` {@link MJCalendarController}.
 * Zero recreated calendar rendering, zero duplicated widget CSS, zero MJ runtime deps.
 */
@Component({
  standalone: true,
  selector: 'mj-calendar',
  templateUrl: './calendar.component.html',
  styleUrls: ['./calendar.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MJCalendarComponent implements AfterViewInit, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly viewContainerRef = inject(ViewContainerRef);

  @ViewChild('l1Host', { static: true }) private l1Host?: ElementRef<HTMLElement>;

  private controller: MJCalendarController | null = null;
  private readonly chromeSlotViews: EmbeddedViewRef<unknown>[] = [];
  private readonly contentSlotViews = new Map<HTMLElement, EmbeddedViewRef<unknown>>();
  private isMounted = false;
  private pendingMovePatch: Readonly<Record<string, string>> = {};
  private pendingMoveItem: CalendarItem | null = null;

  private records: DisplayRecord[] = [];
  private schema: IDatasetSchema | null = null;
  private startFieldName = '';
  private endFieldName = '';
  private titleFieldName = '';
  private colorByField = '';
  private rowKeyField = 'ID';
  private mode: CalendarMode = 'month';
  private anchorDate: Date = StartOfDay(new Date());
  private maxVisibleLanes = DEFAULT_MAX_VISIBLE_LANES;
  private showMiniMonth = false;
  private showColorLegend = true;
  private allowDragReschedule = true;
  private allowResize = true;
  private enableQuickCreate = false;
  private readOnly = false;
  private loading = false;
  private ariaLabel = 'Calendar';
  private emptyMessage = 'No dated records to display.';
  private selectedEventKey: string | null = null;

  private eventTemplate: TemplateRef<CalendarEventTemplateContext> | null = null;
  private agendaItemTemplate: TemplateRef<CalendarEventTemplateContext> | null = null;
  private toolbarTemplate: TemplateRef<unknown> | null = null;
  private emptyStateTemplate: TemplateRef<unknown> | null = null;

  // ── Inputs (strict PascalCase, setter-driven) ───────────

  @Input()
  public set Records(value: DisplayRecord[] | null | undefined) {
    this.records = value ? [...value] : [];
    this.syncController();
  }
  public get Records(): DisplayRecord[] {
    return this.records;
  }

  @Input()
  public set Schema(value: IDatasetSchema | null | undefined) {
    this.schema = value ?? null;
    this.syncController();
  }
  public get Schema(): IDatasetSchema | null {
    return this.schema;
  }

  @Input()
  public set StartField(value: string) {
    const next = value ?? '';
    if (next === this.startFieldName) return;
    this.startFieldName = next;
    this.syncController();
  }
  public get StartField(): string {
    return this.startFieldName;
  }

  @Input()
  public set EndField(value: string) {
    const next = value ?? '';
    if (next === this.endFieldName) return;
    this.endFieldName = next;
    this.syncController();
  }
  public get EndField(): string {
    return this.endFieldName;
  }

  @Input()
  public set TitleField(value: string) {
    const next = value ?? '';
    if (next === this.titleFieldName) return;
    this.titleFieldName = next;
    this.syncController();
  }
  public get TitleField(): string {
    return this.titleFieldName;
  }

  @Input()
  public set ColorByField(value: string) {
    const next = value ?? '';
    if (next === this.colorByField) return;
    this.colorByField = next;
    this.syncController();
  }
  public get ColorByField(): string {
    return this.colorByField;
  }

  @Input()
  public set RowKeyField(value: string) {
    const next = value || 'ID';
    if (next === this.rowKeyField) return;
    this.rowKeyField = next;
    this.syncController();
  }
  public get RowKeyField(): string {
    return this.rowKeyField;
  }

  @Input()
  public set Mode(value: CalendarMode) {
    if (value === this.mode) return;
    this.mode = value;
    if (this.controller) {
      this.controller.SetMode(value);
    }
  }
  public get Mode(): CalendarMode {
    return this.controller?.Mode ?? this.mode;
  }

  @Input()
  public set AnchorDate(value: Date | string | null | undefined) {
    if (!value) return;
    const parsed = value instanceof Date ? value : ToCalendarDate(value, true);
    if (!parsed || Number.isNaN(parsed.getTime())) return;
    this.anchorDate = StartOfDay(parsed);
    if (this.controller) {
      this.controller.ApplyState({ anchorDate: FormatIsoDateLocal(this.anchorDate) });
    }
  }
  public get AnchorDate(): Date {
    return this.controller?.AnchorDate ?? this.anchorDate;
  }

  @Input()
  public set MaxVisibleLanes(value: number) {
    const next = value > 0 ? value : DEFAULT_MAX_VISIBLE_LANES;
    if (next === this.maxVisibleLanes) return;
    this.maxVisibleLanes = next;
    this.syncController();
  }
  public get MaxVisibleLanes(): number {
    return this.maxVisibleLanes;
  }

  @Input()
  public set ShowMiniMonth(value: boolean) {
    if (value === this.showMiniMonth) return;
    this.showMiniMonth = value;
    this.syncController();
  }
  public get ShowMiniMonth(): boolean {
    return this.showMiniMonth;
  }

  @Input()
  public set ShowColorLegend(value: boolean) {
    if (value === this.showColorLegend) return;
    this.showColorLegend = value;
    this.syncController();
  }
  public get ShowColorLegend(): boolean {
    return this.showColorLegend;
  }

  @Input()
  public set AllowDragReschedule(value: boolean) {
    if (value === this.allowDragReschedule) return;
    this.allowDragReschedule = value;
    this.syncController();
  }
  public get AllowDragReschedule(): boolean {
    return this.allowDragReschedule;
  }

  @Input()
  public set AllowResize(value: boolean) {
    if (value === this.allowResize) return;
    this.allowResize = value;
    this.syncController();
  }
  public get AllowResize(): boolean {
    return this.allowResize;
  }

  @Input()
  public set EnableQuickCreate(value: boolean) {
    if (value === this.enableQuickCreate) return;
    this.enableQuickCreate = value;
    this.syncController();
  }
  public get EnableQuickCreate(): boolean {
    return this.enableQuickCreate;
  }

  @Input()
  public set ReadOnly(value: boolean) {
    if (value === this.readOnly) return;
    this.readOnly = value;
    this.syncController();
  }
  public get ReadOnly(): boolean {
    return this.readOnly;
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
    const next = value ?? 'Calendar';
    if (next === this.ariaLabel) return;
    this.ariaLabel = next;
    this.syncController();
  }
  public get AriaLabel(): string {
    return this.ariaLabel;
  }

  @Input()
  public set EmptyMessage(value: string) {
    const next = value ?? 'No dated records to display.';
    if (next === this.emptyMessage) return;
    this.emptyMessage = next;
    this.syncController();
  }
  public get EmptyMessage(): string {
    return this.emptyMessage;
  }

  @Input()
  public set EventTemplate(value: TemplateRef<CalendarEventTemplateContext> | null) {
    this.eventTemplate = value;
    this.controller?.Refresh();
  }
  public get EventTemplate(): TemplateRef<CalendarEventTemplateContext> | null {
    return this.eventTemplate;
  }

  @Input()
  public set AgendaItemTemplate(value: TemplateRef<CalendarEventTemplateContext> | null) {
    this.agendaItemTemplate = value;
    this.controller?.Refresh();
  }
  public get AgendaItemTemplate(): TemplateRef<CalendarEventTemplateContext> | null {
    return this.agendaItemTemplate;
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

  @Output() public readonly BeforeDateNavigate = new EventEmitter<BeforeCalendarDateNavigateEventArgs>();
  @Output() public readonly AfterDateNavigate = new EventEmitter<AfterCalendarDateNavigateEventArgs>();
  @Output() public readonly BeforeModeChange = new EventEmitter<BeforeCalendarModeChangeEventArgs>();
  @Output() public readonly AfterModeChange = new EventEmitter<AfterCalendarModeChangeEventArgs>();
  @Output() public readonly BeforeEventSelect = new EventEmitter<BeforeCalendarEventSelectEventArgs>();
  @Output() public readonly AfterEventSelect = new EventEmitter<AfterCalendarEventSelectEventArgs>();
  @Output() public readonly BeforeEventMove = new EventEmitter<BeforeCalendarEventMoveEventArgs>();
  @Output() public readonly AfterEventMove = new EventEmitter<AfterCalendarEventMoveEventArgs>();
  @Output() public readonly BeforeEventResize = new EventEmitter<BeforeCalendarEventResizeEventArgs>();
  @Output() public readonly AfterEventResize = new EventEmitter<AfterCalendarEventResizeEventArgs>();
  @Output() public readonly BeforeQuickCreate = new EventEmitter<BeforeCalendarQuickCreateEventArgs>();
  @Output() public readonly AfterQuickCreate = new EventEmitter<AfterCalendarQuickCreateEventArgs>();
  @Output() public readonly AnchorDateChange = new EventEmitter<Date>();
  @Output() public readonly ModeChange = new EventEmitter<CalendarMode>();

  // ── Public Getters ─────────────────────────────────────────────────────────

  /** Contained L1 vanilla DOM controller instance (available after view init). */
  public get Controller(): MJCalendarController | null {
    return this.controller;
  }

  public get HasDateFields(): boolean {
    return this.resolveFields().Start !== null;
  }

  public get SelectedEventKey(): string | null {
    return this.controller?.SelectedKeys[0] ?? this.selectedEventKey;
  }

  public get CanMutateEvents(): boolean {
    return !this.readOnly && this.HasDateFields;
  }

  public get Title(): string {
    return new Intl.DateTimeFormat('en-US', {
      month: 'long',
      year: 'numeric',
      ...(this.Mode === 'day' ? { day: 'numeric' } : {}),
    }).format(this.AnchorDate);
  }

  // ── Lifecycle ──────────────────────────────────────────────────────────────

  public ngAfterViewInit(): void {
    this.mountController();
  }

  public ngOnDestroy(): void {
    this.destroyController();
  }

  // ── Imperative Public API (100% delegated to contained MJCalendarController)

  public Previous(): boolean {
    const target = CalendarPlacementEngine.ShiftAnchor(this.Mode, this.AnchorDate, -1);
    return this.navigateWithAction(target, () => this.controller?.Previous());
  }

  public Next(): boolean {
    const target = CalendarPlacementEngine.ShiftAnchor(this.Mode, this.AnchorDate, 1);
    return this.navigateWithAction(target, () => this.controller?.Next());
  }

  public Today(): boolean {
    const target = StartOfDay(new Date());
    return this.navigateWithAction(target, () => this.controller?.Today());
  }

  public JumpToDate(date: Date): boolean {
    const target = StartOfDay(date);
    return this.navigateWithAction(target, () => {
      this.controller?.ApplyState({ anchorDate: FormatIsoDateLocal(target) });
    });
  }

  public SetMode(nextMode: CalendarMode): boolean {
    if (nextMode === this.Mode) return false;
    return this.controller?.SetMode(nextMode) ?? false;
  }

  public SelectEvent(eventKey: string): boolean {
    return this.controller?.SelectItems([eventKey]) ?? false;
  }

  public ClearSelection(): void {
    this.selectedEventKey = null;
    this.controller?.ClearSelection();
  }

  public MoveEventByDays(eventKey: string, deltaDays: number): boolean {
    if (!this.CanMutateEvents || !this.allowDragReschedule || deltaDays === 0) return false;
    return this.controller?.MoveEvent(eventKey, deltaDays) ?? false;
  }

  public ResizeEventByDays(eventKey: string, deltaEndDays: number): boolean {
    const fields = this.resolveFields();
    if (!this.CanMutateEvents || !this.allowResize || !fields.End || deltaEndDays === 0) return false;
    const item = this.findCalendarItem(eventKey);
    if (!item) return false;

    const currentEnd = ToCalendarDate(item.Record[fields.End.Name], fields.End.DateOnly) ?? item.LastDay;
    const candidateEnd = ShiftDatePreservingTime(currentEnd, deltaEndDays, fields.End.DateOnly);
    const nextEnd = StartOfDay(candidateEnd) < item.FirstDay ? item.Start : candidateEnd;
    const patch: Record<string, string> = {
      [fields.End.Name]: FormatRescheduledDateValue(nextEnd, fields.End.DateOnly),
    };

    const beforeArgs = new BeforeCalendarEventResizeEventArgs(this, eventKey, item, deltaEndDays, nextEnd, patch);
    this.BeforeEventResize.emit(beforeArgs);
    if (beforeArgs.Cancel) return false;

    item.Record[fields.End.Name] = patch[fields.End.Name]!;
    this.syncController();
    this.AfterEventResize.emit(new AfterCalendarEventResizeEventArgs(this, eventKey, item, deltaEndDays, nextEnd, patch));
    return true;
  }

  public QuickCreate(day: Date): boolean {
    return this.controller?.QuickCreate(day) ?? false;
  }

  public Refresh(): void {
    this.controller?.Refresh();
  }

  public Export(format: DisplayExportFormat = 'csv'): string {
    return this.controller?.Export(format) ?? '';
  }

  public GetState(): CalendarComponentState {
    const l1 = this.controller?.GetState();
    return {
      Mode: l1?.mode ?? this.mode,
      AnchorDateIso: l1?.anchorDate ?? FormatIsoDateLocal(this.anchorDate),
      ShowMiniMonth: this.showMiniMonth,
      SelectedEventKey: this.SelectedEventKey,
    };
  }

  public ApplyState(state: CalendarComponentState): void {
    this.mode = state.Mode ?? 'month';
    this.showMiniMonth = Boolean(state.ShowMiniMonth);
    this.selectedEventKey = state.SelectedEventKey ?? null;
    if (state.AnchorDateIso) {
      const parsed = ToCalendarDate(state.AnchorDateIso, true);
      if (parsed && !Number.isNaN(parsed.getTime())) {
        this.anchorDate = StartOfDay(parsed);
      }
    }
    this.controller?.ApplyState({
      mode: this.mode,
      anchorDate: FormatIsoDateLocal(this.anchorDate),
      selectedKeys: this.selectedEventKey ? [this.selectedEventKey] : [],
    });
  }

  // ── Private L1 Containment Plumbing ────────────────────────────────────────

  private mountController(): void {
    const host = this.l1Host?.nativeElement;
    if (!host) return;
    this.destroyController();

    const ctrl = new MJCalendarController({
      Records: this.records,
      Schema: this.schema,
      Config: this.buildConfig(),
      KeyField: this.rowKeyField,
      AriaLabel: this.ariaLabel,
      ...(this._ariaLabelledBy !== undefined ? { AriaLabelledBy: this._ariaLabelledBy } : {}),
      ...(this._summary !== undefined ? { Summary: this._summary } : {}),
      HideTableToggle: this._hideTableToggle,
      EmptyMessage: this.emptyMessage,
      AnchorDate: this.anchorDate,
      Slots: this.buildSlots(),
    });

    this.wireControllerEvents(ctrl);
    this.controller = ctrl;
    ctrl.Mount(host);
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

  private syncController(): void {
    if (!this.controller || !this.isMounted) return;
    this.controller.Update({
      Records: this.records,
      Schema: this.schema,
      Config: this.buildConfig(),
      KeyField: this.rowKeyField,
      AriaLabel: this.ariaLabel,
      ...(this._ariaLabelledBy !== undefined ? { AriaLabelledBy: this._ariaLabelledBy } : {}),
      ...(this._summary !== undefined ? { Summary: this._summary } : {}),
      HideTableToggle: this._hideTableToggle,
      EmptyMessage: this.emptyMessage,
    });
  }

  private buildConfig(): CalendarViewConfigSpec {
    return {
      startFieldName: this.startFieldName || undefined,
      endFieldName: this.endFieldName || undefined,
      titleField: this.titleFieldName || undefined,
      colorByField: this.colorByField || undefined,
      mode: this.mode,
      showMiniMonth: this.showMiniMonth,
      allowDragReschedule: !this.readOnly && this.allowDragReschedule,
      enableQuickCreate: !this.readOnly && this.enableQuickCreate,
      maxEventsPerDayCell: this.maxVisibleLanes,
    };
  }

  private buildSlots(): Partial<DisplaySlotHooks> {
    const slots: Partial<DisplaySlotHooks> = {};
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

  private wireControllerEvents(ctrl: MJCalendarController): void {
    ctrl.On('BeforeCalendarModeChange', (ev) => {
      const args = new BeforeCalendarModeChangeEventArgs(this, ev.PreviousMode, ev.NextMode);
      this.BeforeModeChange.emit(args);
      if (args.Cancel) {
        ev.Cancel = true;
        ev.CancelReason = args.CancelReason;
      }
    });

    ctrl.On('AfterCalendarModeChange', (ev) => {
      this.mode = ev.Mode;
      this.ModeChange.emit(ev.Mode);
      this.AfterModeChange.emit(new AfterCalendarModeChangeEventArgs(this, ev.Mode));
    });

    ctrl.On('BeforeSelectionChange', (ev) => {
      const nextKey = ev.NextKeys[0];
      if (!nextKey) return;
      const item = this.findCalendarItem(nextKey);
      if (!item) return;
      const args = new BeforeCalendarEventSelectEventArgs(this, nextKey, item);
      this.BeforeEventSelect.emit(args);
      if (args.Cancel) {
        ev.Cancel = true;
        ev.CancelReason = args.CancelReason;
      }
    });

    ctrl.On('AfterSelectionChange', (ev) => {
      const key = ev.SelectedKeys[0] ?? null;
      this.selectedEventKey = key;
      if (!key) return;
      const item = this.findCalendarItem(key);
      if (item) {
        this.AfterEventSelect.emit(new AfterCalendarEventSelectEventArgs(this, key, item));
      }
    });

    ctrl.On('BeforeEventMove', (ev) => {
      const item = this.findCalendarItem(ev.EventKey);
      const fields = this.resolveFields();
      if (!item || !fields.Start) return;
      const patch = CalendarPlacementEngine.ComputeRescheduledDatePatch(
        item,
        StartOfDay(ev.NextStart),
        fields.Start,
        fields.End,
      );
      this.pendingMoveItem = item;
      this.pendingMovePatch = patch;
      const args = new BeforeCalendarEventMoveEventArgs(
        this,
        ev.EventKey,
        item,
        StartOfDay(ev.NextStart),
        ev.DeltaDays,
        patch,
      );
      this.BeforeEventMove.emit(args);
      if (args.Cancel) {
        ev.Cancel = true;
        ev.CancelReason = args.CancelReason;
      }
    });

    ctrl.On('AfterEventMove', (ev) => {
      this.records = [...ctrl.Records];
      const item = this.findCalendarItem(ev.EventKey) ?? this.pendingMoveItem;
      if (item) {
        this.AfterEventMove.emit(
          new AfterCalendarEventMoveEventArgs(
            this,
            ev.EventKey,
            item,
            StartOfDay(ev.NextStart),
            ev.DeltaDays,
            this.pendingMovePatch,
          ),
        );
      }
      this.pendingMoveItem = null;
      this.pendingMovePatch = {};
    });

    ctrl.On('BeforeCalendarCreate', (ev) => {
      if (this.readOnly || !this.enableQuickCreate) {
        ev.Cancel = true;
        return;
      }
      const iso = FormatIsoDateLocal(ev.Date);
      const args = new BeforeCalendarQuickCreateEventArgs(this, ev.Date, iso);
      this.BeforeQuickCreate.emit(args);
      if (args.Cancel) {
        ev.Cancel = true;
        ev.CancelReason = args.CancelReason;
      }
    });

    ctrl.On('AfterCalendarCreate', (ev) => {
      const iso = FormatIsoDateLocal(ev.Date);
      this.AfterQuickCreate.emit(new AfterCalendarQuickCreateEventArgs(this, ev.Date, iso));
    });

    ctrl.On('AfterRefresh', () => {
      this.pruneDisconnectedSlotViews();
    });
  }

  private navigateWithAction(target: Date, action: () => void): boolean {
    const beforeArgs = new BeforeCalendarDateNavigateEventArgs(this, this.AnchorDate, target);
    this.BeforeDateNavigate.emit(beforeArgs);
    if (beforeArgs.Cancel) return false;
    this.anchorDate = target;
    action();
    const active = this.AnchorDate;
    this.AnchorDateChange.emit(new Date(active.getTime()));
    this.AfterDateNavigate.emit(new AfterCalendarDateNavigateEventArgs(this, active));
    return true;
  }

  private resolveFields(): { Start: CalendarField | null; End: CalendarField | null } {
    if (this.startFieldName) {
      const schemaStart = this.schema?.Fields.find((f) => f.Name.toLowerCase() === this.startFieldName.toLowerCase());
      const schemaEnd = this.endFieldName
        ? this.schema?.Fields.find((f) => f.Name.toLowerCase() === this.endFieldName.toLowerCase())
        : undefined;
      const start: CalendarField = {
        Name: schemaStart?.Name ?? this.startFieldName,
        DateOnly: Boolean(schemaStart?.IsDateOnly || schemaStart?.DataType === 'date'),
      };
      const end: CalendarField | null =
        this.endFieldName && this.endFieldName.toLowerCase() !== this.startFieldName.toLowerCase()
          ? {
              Name: schemaEnd?.Name ?? this.endFieldName,
              DateOnly: Boolean(schemaEnd?.IsDateOnly || schemaEnd?.DataType === 'date'),
            }
          : null;
      return { Start: start, End: end };
    }
    return CalendarPlacementEngine.ResolveFields(this.schema, undefined, this.endFieldName || undefined);
  }

  private findCalendarItem(eventKey: string): CalendarItem | null {
    const fields = this.resolveFields();
    if (!fields.Start) return null;
    const items = CalendarPlacementEngine.BuildItems(this.records, fields.Start, fields.End);
    for (let i = 0; i < items.length; i++) {
      const item = items[i]!;
      const raw = item.Record[this.rowKeyField];
      const key = raw !== null && raw !== undefined && String(raw).length > 0 ? String(raw) : `row-${i}`;
      if (key === eventKey) return item;
    }
    return null;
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
