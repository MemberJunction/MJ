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
  ParseCalendarDateKey,
  ShiftDatePreservingTime,
  StartOfDay,
  ToCalendarDate,
  type CalendarEventDossierModel,
  type CalendarEventModel,
  type CalendarField,
  type CalendarFreeBusyInterval,
  type CalendarIncompleteSourceModel,
  type CalendarMode,
  type CalendarRsvpAction,
  type CalendarSourceSummary,
} from '@memberjunction/calendar-core';
import {
  MJUnifiedCalendarController,
  type UnifiedCalendarCallbacks,
  type UnifiedCalendarOptions,
  type UnifiedCalendarSlotHooks,
} from '@memberjunction/calendar-core/dom';
import {
  EscapeXmlText,
  ExportRecordsToCsv,
  ExportRecordsToJson,
  ExportRecordsToTsv,
  type CalendarItem,
  type DisplayRecord,
  type IDatasetSchema,
} from '@memberjunction/display-core';
import type { DisplayExportFormat } from '@memberjunction/display-core/dom';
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
 * Pure L1A standalone Angular unified calendar — thin containment shell over
 * `@memberjunction/calendar-core/dom` {@link MJUnifiedCalendarController}.
 *
 * Works cleanly for BOTH:
 * - Data Viewing (`Records`/`Schema` — 100% backwards-compatible, zero Inbox chrome by default)
 * - Unified Inbox / Multi-Account Calendars (`Events` + opt-in `ShowCalendarSources`,
 *   `ShowConflictIndicators`, `ShowRsvpIndicators`, `ShowCurrentTimeLine`, `ShowDetailDrawer`, etc.)
 */
@Component({
  standalone: true,
  selector: 'mj-calendar',
  host: { 'data-mj-ui-layer': 'L1A', 'data-mj-ui-name': 'mj-calendar' },
  templateUrl: './calendar.component.html',
  styleUrls: ['./calendar.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MJCalendarComponent implements AfterViewInit, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly viewContainerRef = inject(ViewContainerRef);

  @ViewChild('l1Host', { static: true }) private l1Host?: ElementRef<HTMLElement>;

  private controller: MJUnifiedCalendarController | null = null;
  private readonly chromeSlotViews: EmbeddedViewRef<unknown>[] = [];
  private readonly contentSlotViews = new Map<HTMLElement, EmbeddedViewRef<unknown>>();
  private isMounted = false;

  // Data-Viewing state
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
  private deniedFields: readonly string[] = [];
  private _ariaLabelledBy?: string;
  private _summary?: string;
  private _hideTableToggle = false;

  // Opt-in Multi-Account / Unified Inbox state (ALL OFF by default)
  private events: CalendarEventModel[] | undefined;
  private showCalendarSources = false;
  private hasCalendarSourcesInput = false;
  private calendarSources: CalendarSourceSummary[] = [];
  private showConflictIndicators = false;
  private conflicts: CalendarFreeBusyInterval[] = [];
  private incompleteSources: CalendarIncompleteSourceModel[] = [];
  private showRsvpIndicators = false;
  private showCurrentTimeLine = false;
  private showNewEventButton = false;
  private showTimeZonePill = false;
  private showDetailDrawer = false;
  private hasExternalActiveDossier = false;
  private activeDossier: CalendarEventDossierModel | null = null;
  private hasExternalLoadingDossier = false;
  private isLoadingDossier = false;
  private enabledModes: readonly CalendarMode[] = ['month', 'week', 'day', 'agenda'];
  private workweekOnly: boolean | undefined;
  private now: Date | undefined;
  private externalCallbacks: UnifiedCalendarCallbacks | undefined;

  private eventTemplate: TemplateRef<CalendarEventTemplateContext> | null = null;
  private agendaItemTemplate: TemplateRef<CalendarEventTemplateContext> | null = null;
  private toolbarTemplate: TemplateRef<unknown> | null = null;
  private emptyStateTemplate: TemplateRef<unknown> | null = null;

  // ── Data-Viewing Inputs (100% backwards-compatible PascalCase) ─────────────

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
  public set DeniedFields(value: readonly string[] | null | undefined) {
    this.deniedFields = value ? [...value] : [];
    this.syncController();
  }
  public get DeniedFields(): readonly string[] {
    return this.deniedFields;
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
    this.controller?.SetMode(value);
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
    this.controller?.Update({ AnchorDate: this.anchorDate });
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
    this.syncController();
    this.cdr.markForCheck();
  }
  public get Loading(): boolean {
    return this.loading;
  }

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

  // ── Opt-In Multi-Account / Unified Inbox Inputs (all OFF by default) ───────

  @Input()
  public set Events(value: CalendarEventModel[] | null | undefined) {
    this.events = value ? [...value] : undefined;
    this.syncController();
  }
  public get Events(): CalendarEventModel[] | undefined {
    return this.events;
  }

  @Input()
  public set ShowCalendarSources(value: boolean) {
    this.showCalendarSources = Boolean(value);
    this.syncController();
  }
  public get ShowCalendarSources(): boolean {
    return this.showCalendarSources;
  }

  @Input()
  public set CalendarSources(value: CalendarSourceSummary[] | null | undefined) {
    this.hasCalendarSourcesInput = value !== undefined && value !== null;
    this.calendarSources = value ? [...value] : [];
    this.syncController();
  }
  public get CalendarSources(): CalendarSourceSummary[] {
    return this.calendarSources;
  }

  @Input()
  public set ShowConflictIndicators(value: boolean) {
    this.showConflictIndicators = Boolean(value);
    this.syncController();
  }
  public get ShowConflictIndicators(): boolean {
    return this.showConflictIndicators;
  }

  @Input()
  public set Conflicts(value: CalendarFreeBusyInterval[] | null | undefined) {
    this.conflicts = value ? [...value] : [];
    this.syncController();
  }
  public get Conflicts(): CalendarFreeBusyInterval[] {
    return this.conflicts;
  }

  @Input()
  public set IncompleteSources(value: CalendarIncompleteSourceModel[] | null | undefined) {
    this.incompleteSources = value ? [...value] : [];
    this.syncController();
  }
  public get IncompleteSources(): CalendarIncompleteSourceModel[] {
    return this.incompleteSources;
  }

  @Input()
  public set ShowRsvpIndicators(value: boolean) {
    this.showRsvpIndicators = Boolean(value);
    this.syncController();
  }
  public get ShowRsvpIndicators(): boolean {
    return this.showRsvpIndicators;
  }

  @Input()
  public set ShowCurrentTimeLine(value: boolean) {
    this.showCurrentTimeLine = Boolean(value);
    this.syncController();
  }
  public get ShowCurrentTimeLine(): boolean {
    return this.showCurrentTimeLine;
  }

  @Input()
  public set ShowNewEventButton(value: boolean) {
    this.showNewEventButton = Boolean(value);
    this.syncController();
  }
  public get ShowNewEventButton(): boolean {
    return this.showNewEventButton;
  }

  @Input()
  public set ShowTimeZonePill(value: boolean) {
    this.showTimeZonePill = Boolean(value);
    this.syncController();
  }
  public get ShowTimeZonePill(): boolean {
    return this.showTimeZonePill;
  }

  @Input()
  public set ShowDetailDrawer(value: boolean) {
    this.showDetailDrawer = Boolean(value);
    this.syncController();
  }
  public get ShowDetailDrawer(): boolean {
    return this.showDetailDrawer;
  }

  @Input()
  public set ActiveDossier(value: CalendarEventDossierModel | null) {
    this.hasExternalActiveDossier = true;
    this.activeDossier = value;
    this.syncController();
  }
  public get ActiveDossier(): CalendarEventDossierModel | null {
    return this.activeDossier;
  }

  @Input()
  public set IsLoadingDossier(value: boolean) {
    this.hasExternalLoadingDossier = true;
    this.isLoadingDossier = Boolean(value);
    this.syncController();
  }
  public get IsLoadingDossier(): boolean {
    return this.isLoadingDossier;
  }

  @Input()
  public set EnabledModes(value: readonly CalendarMode[] | null | undefined) {
    this.enabledModes = value && value.length > 0 ? [...value] : ['month', 'week', 'day', 'agenda'];
    this.syncController();
  }
  public get EnabledModes(): readonly CalendarMode[] {
    return this.enabledModes;
  }

  @Input()
  public set WorkweekOnly(value: boolean | undefined) {
    this.workweekOnly = value;
    this.syncController();
  }
  public get WorkweekOnly(): boolean | undefined {
    return this.workweekOnly;
  }

  @Input()
  public set Now(value: Date | undefined) {
    this.now = value;
    this.syncController();
  }
  public get Now(): Date | undefined {
    return this.now;
  }

  @Input()
  public set Callbacks(value: UnifiedCalendarCallbacks | undefined) {
    this.externalCallbacks = value;
    this.syncController();
  }
  public get Callbacks(): UnifiedCalendarCallbacks | undefined {
    return this.externalCallbacks;
  }

  // ── Outputs (uniform MJCancellableEventArgs Before* / After* + Inbox events)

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

  // Opt-in Multi-Account / Inbox Outputs
  @Output() public readonly ToggleCalendarSource = new EventEmitter<{ SourceID: string; Visible: boolean }>();
  @Output() public readonly RespondRsvp = new EventEmitter<{ Event: CalendarEventModel; Response: CalendarRsvpAction }>();
  @Output() public readonly ProposeNewTime = new EventEmitter<CalendarEventModel>();
  @Output() public readonly EventClick = new EventEmitter<CalendarEventModel>();
  @Output() public readonly SlotClick = new EventEmitter<{ DateKey: string; StartHour?: number }>();
  @Output() public readonly DateRangeChanged = new EventEmitter<{ WindowStartIso: string; WindowEndIso: string; AnchorDateKey: string }>();
  @Output() public readonly OpenRecordRequested = new EventEmitter<{ EntityName: string; RecordID: string }>();
  @Output() public readonly OpenThreadRequested = new EventEmitter<string>();
  @Output() public readonly AttachRecordRequested = new EventEmitter<CalendarEventModel>();
  @Output() public readonly BeforeExport = new EventEmitter<{ Format: DisplayExportFormat; Cancel: boolean }>();
  @Output() public readonly AfterExport = new EventEmitter<{ Format: DisplayExportFormat; Length: number }>();

  // ── Public Getters ─────────────────────────────────────────────────────────

  /** Contained L1 vanilla DOM controller instance (available after view init). */
  public get Controller(): MJUnifiedCalendarController | null {
    return this.controller;
  }

  public get HasDateFields(): boolean {
    return this.resolveFields().Start !== null;
  }

  public get SelectedEventKey(): string | null {
    return this.controller ? this.controller.SelectedEventKey : this.selectedEventKey;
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

  // ── Imperative Public API ──────────────────────────────────────────────────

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
      this.controller?.Update({ AnchorDate: target });
    });
  }

  public SetMode(nextMode: CalendarMode): boolean {
    return this.controller?.SetMode(nextMode) ?? false;
  }

  public MoveEventByDays(eventKey: string, deltaDays: number): boolean {
    if (this.readOnly || !this.allowDragReschedule || deltaDays === 0) return false;
    return this.controller?.MoveEvent(eventKey, deltaDays) ?? false;
  }

  public ResizeEventByDays(eventKey: string, deltaEndDays: number): boolean {
    if (this.readOnly || !this.allowResize || deltaEndDays === 0) return false;
    const fields = this.resolveFields();
    if (!fields.End || !fields.Start || fields.End.Name.toLowerCase() === fields.Start.Name.toLowerCase()) {
      return false;
    }
    const item = this.findCalendarItem(eventKey);
    if (!item) return false;
    const origEnd = ToCalendarDate(item.Record[fields.End.Name], fields.End.DateOnly) ?? item.LastDay;
    const nextEnd = ShiftDatePreservingTime(origEnd, deltaEndDays, fields.End.DateOnly);
    return this.controller?.ResizeEvent(eventKey, nextEnd) ?? false;
  }

  public QuickCreate(day: Date): boolean {
    return this.controller?.QuickCreate(day) ?? false;
  }

  public OpenCreateModal(defaultDateKey?: string, defaultStartHour?: number): void {
    this.controller?.OpenCreateModal(defaultDateKey, defaultStartHour);
  }

  public SelectEvent(eventKey: string): boolean {
    const selected = this.controller?.SelectRecord(eventKey) ?? false;
    if (selected) {
      this.selectedEventKey = eventKey;
    }
    return selected;
  }

  public ClearSelection(): void {
    this.selectedEventKey = null;
    this.controller?.ClearSelection();
  }

  public SelectEventByID(eventId: string | null): void {
    if (this.controller) {
      this.controller.SelectEventByID(eventId);
      this.selectedEventKey = this.controller.SelectedEventKey;
      return;
    }
    this.selectedEventKey = eventId;
  }

  public Refresh(): void {
    this.controller?.Refresh();
  }

  public Export(format: DisplayExportFormat = 'csv'): string {
    const beforeArgs = { Format: format, Cancel: false };
    this.BeforeExport.emit(beforeArgs);
    if (beforeArgs.Cancel) return '';
    const result = this.serializeExport(format);
    this.AfterExport.emit({ Format: format, Length: result.length });
    return result;
  }

  private serializeExport(format: DisplayExportFormat): string {
    if (format === 'svg') {
      const svg = this.l1Host?.nativeElement?.querySelector('svg');
      if (svg) return svg.outerHTML;
      const safeTitle = EscapeXmlText(this.ariaLabel);
      return `<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${safeTitle}"><title>${safeTitle}</title></svg>`;
    }
    if (this.events !== undefined) {
      const denied = new Set(this.deniedFields.map((f) => f.toLowerCase()));
      const safeEventFields = (['ID', 'Subject', 'StartIso', 'EndIso', 'IsAllDay', 'Location', 'ProviderLabel', 'ResponseStatus', 'ShowAs'] as const).filter(
        (f) => !denied.has(f.toLowerCase()),
      );
      const eventRows: DisplayRecord[] = this.events.map((evt) => ({
        ID: evt.ID,
        Subject: evt.Subject,
        StartIso: evt.StartIso,
        EndIso: evt.EndIso,
        IsAllDay: evt.IsAllDay,
        Location: evt.Location ?? '',
        ProviderLabel: evt.ProviderLabel,
        ResponseStatus: evt.ResponseStatus,
        ShowAs: evt.ShowAs,
      }));
      if (format === 'json') return ExportRecordsToJson(eventRows, safeEventFields);
      if (format === 'tsv') return ExportRecordsToTsv(eventRows, safeEventFields, true);
      return ExportRecordsToCsv(eventRows, safeEventFields);
    }
    const visibleFields = this.resolveExportableRecordFields();
    if (format === 'json') return ExportRecordsToJson(this.records, visibleFields);
    if (format === 'tsv') return ExportRecordsToTsv(this.records, visibleFields, true);
    return ExportRecordsToCsv(this.records, visibleFields);
  }

  public GetState(): CalendarComponentState {
    const l1 = this.controller?.GetState();
    return {
      Mode: l1?.Mode ?? this.mode,
      AnchorDateIso: l1?.AnchorDateIso ?? FormatIsoDateLocal(this.anchorDate),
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
    this.controller?.RestoreState({
      Mode: this.mode,
      AnchorDateIso: FormatIsoDateLocal(this.anchorDate),
      SelectedEventID: this.selectedEventKey,
    });
  }

  // ── Private L1 Containment Plumbing ────────────────────────────────────────

  private mountController(): void {
    const host = this.l1Host?.nativeElement;
    if (!host) return;
    this.destroyController();

    const ctrl = new MJUnifiedCalendarController(this.buildOptions(true));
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
      this.controller?.RestoreState(snapshot);
      return;
    }
    this.controller.Refresh();
  }

  private syncController(): void {
    if (!this.controller || !this.isMounted) return;
    this.controller.Sync(this.buildOptions(false));
  }

  private buildOptions(isInitialMount: boolean): UnifiedCalendarOptions {
    return {
      Records: this.records,
      Schema: this.schema,
      StartField: this.startFieldName,
      EndField: this.endFieldName,
      TitleField: this.titleFieldName || 'Name',
      ColorByField: this.colorByField,
      RowKeyField: this.rowKeyField,
      DeniedFields: this.deniedFields,
      MaxVisibleLanes: this.maxVisibleLanes,
      ShowColorLegend: this.showColorLegend,
      AllowDragReschedule: !this.readOnly && this.allowDragReschedule,
      AllowResize: !this.readOnly && this.allowResize,
      EnableQuickCreate: !this.readOnly && this.enableQuickCreate,
      ReadOnly: this.readOnly,
      AriaLabel: this.ariaLabel,
      EmptyMessage: this.emptyMessage,
      Events: this.events,
      ShowCalendarSources: this.showCalendarSources,
      CalendarSources: this.hasCalendarSourcesInput ? this.calendarSources : undefined,
      ShowMiniMonth: this.showMiniMonth,
      ShowConflictIndicators: this.showConflictIndicators,
      Conflicts: this.conflicts,
      IncompleteSources: this.incompleteSources,
      ShowRsvpIndicators: this.showRsvpIndicators,
      ShowCurrentTimeLine: this.showCurrentTimeLine,
      IsLoading: this.loading,
      ShowNewEventButton: this.showNewEventButton,
      ShowTimeZonePill: this.showTimeZonePill,
      ShowDetailDrawer: this.showDetailDrawer,
      ActiveDossier: this.hasExternalActiveDossier ? this.activeDossier : undefined,
      IsLoadingDossier: this.hasExternalLoadingDossier ? this.isLoadingDossier : undefined,
      Mode: isInitialMount ? this.mode : undefined,
      EnabledModes: this.enabledModes,
      WorkweekOnly: this.workweekOnly,
      AnchorDate: isInitialMount ? this.anchorDate : undefined,
      Now: this.now,
      SelectedEventID: isInitialMount ? this.selectedEventKey : undefined,
      Slots: this.buildSlots(),
      Callbacks: this.buildCallbacks(),
    };
  }

  private buildSlots(): UnifiedCalendarSlotHooks {
    const slots: UnifiedCalendarSlotHooks = {};
    if (this.toolbarTemplate) {
      slots.RenderToolbar = (container: HTMLElement) => {
        if (this.toolbarTemplate) this.mountChromeSlot(container, this.toolbarTemplate, {});
      };
    }
    if (this.emptyStateTemplate) {
      slots.RenderEmpty = (container: HTMLElement) => {
        if (this.emptyStateTemplate) this.mountContentSlot(container, this.emptyStateTemplate, {});
      };
    }
    if (this.eventTemplate) {
      slots.RenderEvent = (container, item, eventKey, title, colorToken) => {
        if (!this.eventTemplate) return;
        const ctx: CalendarEventTemplateContext = {
          $implicit: item as CalendarItem,
          Item: item as CalendarItem,
          Record: item.Record as DisplayRecord,
          Title: title,
          ColorToken: colorToken,
          EventKey: eventKey,
        };
        this.mountContentSlot(container, this.eventTemplate, ctx);
      };
    }
    if (this.agendaItemTemplate) {
      slots.RenderAgendaItem = (container, item, eventKey, title, colorToken) => {
        if (!this.agendaItemTemplate) return;
        const ctx: CalendarEventTemplateContext = {
          $implicit: item as CalendarItem,
          Item: item as CalendarItem,
          Record: item.Record as DisplayRecord,
          Title: title,
          ColorToken: colorToken,
          EventKey: eventKey,
        };
        this.mountContentSlot(container, this.agendaItemTemplate, ctx);
      };
    }
    return slots;
  }

  private buildCallbacks(): UnifiedCalendarCallbacks {
    return {
      ...(this.externalCallbacks ?? {}),
      OnBeforeModeChange: (currentMode, nextMode) => {
        const args = new BeforeCalendarModeChangeEventArgs(this, currentMode, nextMode);
        this.BeforeModeChange.emit(args);
        return !args.Cancel;
      },
      OnViewModeChanged: (nextMode) => {
        this.mode = nextMode;
        this.ModeChange.emit(nextMode);
        this.AfterModeChange.emit(new AfterCalendarModeChangeEventArgs(this, nextMode));
        this.externalCallbacks?.OnViewModeChanged?.(nextMode);
      },
      OnDateRangeChanged: (windowStartIso, windowEndIso, anchorDateKey) => {
        this.anchorDate = StartOfDay(ParseCalendarDateKey(anchorDateKey));
        this.DateRangeChanged.emit({ WindowStartIso: windowStartIso, WindowEndIso: windowEndIso, AnchorDateKey: anchorDateKey });
        this.externalCallbacks?.OnDateRangeChanged?.(windowStartIso, windowEndIso, anchorDateKey);
      },
      OnBeforeRecordSelect: (eventKey, item) => {
        const typedItem = item as CalendarItem;
        const before = new BeforeCalendarEventSelectEventArgs(this, eventKey, typedItem);
        this.BeforeEventSelect.emit(before);
        return !before.Cancel;
      },
      OnRecordSelect: (eventKey, item) => {
        const typedItem = item as CalendarItem;
        this.selectedEventKey = eventKey;
        this.AfterEventSelect.emit(new AfterCalendarEventSelectEventArgs(this, eventKey, typedItem));
      },
      OnBeforeRecordMove: (eventKey, item, targetDay, deltaDays, patch) => {
        if (this.readOnly || !this.allowDragReschedule) return false;
        const args = new BeforeCalendarEventMoveEventArgs(this, eventKey, item as CalendarItem, targetDay, deltaDays, patch);
        this.BeforeEventMove.emit(args);
        return !args.Cancel;
      },
      OnAfterRecordMove: (eventKey, item, targetDay, deltaDays, patch) => {
        this.records = (this.controller?.Records ?? this.records) as DisplayRecord[];
        this.AfterEventMove.emit(
          new AfterCalendarEventMoveEventArgs(this, eventKey, item as CalendarItem, targetDay, deltaDays, patch),
        );
      },
      OnBeforeRecordResize: (eventKey, item, nextEndDate, deltaEndDays, patch) => {
        if (this.readOnly || !this.allowResize) return false;
        const args = new BeforeCalendarEventResizeEventArgs(
          this,
          eventKey,
          item as CalendarItem,
          deltaEndDays,
          nextEndDate,
          patch,
        );
        this.BeforeEventResize.emit(args);
        return !args.Cancel;
      },
      OnAfterRecordResize: (eventKey, item, nextEndDate, deltaEndDays, patch) => {
        this.records = (this.controller?.Records ?? this.records) as DisplayRecord[];
        this.AfterEventResize.emit(
          new AfterCalendarEventResizeEventArgs(this, eventKey, item as CalendarItem, deltaEndDays, nextEndDate, patch),
        );
      },
      OnBeforeQuickCreate: (day, dateIso) => {
        if (this.readOnly || !this.enableQuickCreate) return false;
        const args = new BeforeCalendarQuickCreateEventArgs(this, day, dateIso);
        this.BeforeQuickCreate.emit(args);
        return !args.Cancel;
      },
      OnAfterQuickCreate: (day, dateIso) => {
        this.AfterQuickCreate.emit(new AfterCalendarQuickCreateEventArgs(this, day, dateIso));
      },
      OnToggleCalendarSource: (sourceId, visible) => {
        this.ToggleCalendarSource.emit({ SourceID: sourceId, Visible: visible });
        this.externalCallbacks?.OnToggleCalendarSource?.(sourceId, visible);
      },
      OnRespondRsvp: this.externalCallbacks?.OnRespondRsvp
        ? async (event, response) => {
            this.RespondRsvp.emit({ Event: event, Response: response });
            return this.externalCallbacks!.OnRespondRsvp!(event, response);
          }
        : undefined,
      OnProposeNewTime: (event) => {
        this.ProposeNewTime.emit(event);
        this.externalCallbacks?.OnProposeNewTime?.(event);
      },
      OnEventClick: (event) => {
        this.selectedEventKey = event.ID;
        this.EventClick.emit(event);
        this.externalCallbacks?.OnEventClick?.(event);
      },
      OnSlotClick:
        this.SlotClick.observed || Boolean(this.externalCallbacks?.OnSlotClick)
          ? (dateKey, startHour) => {
              this.SlotClick.emit({ DateKey: dateKey, StartHour: startHour });
              this.externalCallbacks?.OnSlotClick?.(dateKey, startHour);
            }
          : undefined,
      OnOpenRecord: (entityName, recordId) => {
        this.OpenRecordRequested.emit({ EntityName: entityName, RecordID: recordId });
        this.externalCallbacks?.OnOpenRecord?.(entityName, recordId);
      },
      OnOpenThread: (threadId) => {
        this.OpenThreadRequested.emit(threadId);
        this.externalCallbacks?.OnOpenThread?.(threadId);
      },
      OnAttachEventToRecord: (event) => {
        this.AttachRecordRequested.emit(event);
        this.externalCallbacks?.OnAttachEventToRecord?.(event);
      },
      OnEventsChanged: (updatedEvents) => {
        if (this.events !== undefined) {
          this.events = [...updatedEvents];
        }
        if (this.activeDossier) {
          const match = updatedEvents.find((e) => e.ID.toLowerCase() === this.activeDossier!.Event.ID.toLowerCase());
          if (match) {
            this.activeDossier = { ...this.activeDossier, Event: match };
          }
        }
      },
      OnAfterRefresh: () => {
        if (this.controller) {
          this.selectedEventKey = this.controller.SelectedEventKey;
        }
        this.pruneDisconnectedSlotViews();
      },
    };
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
    for (let i = 0; i < this.records.length; i++) {
      const rec = this.records[i]!;
      const raw = rec[this.rowKeyField];
      const key = raw !== null && raw !== undefined && String(raw).length > 0 ? String(raw) : `row-${i}`;
      if (key === eventKey) {
        const built = CalendarPlacementEngine.BuildItems([rec], fields.Start, fields.End)[0];
        return (built as CalendarItem | undefined) ?? null;
      }
    }
    return null;
  }

  private resolveExportableRecordFields(): string[] {
    const denied = new Set(this.deniedFields.map((f) => f.toLowerCase()));
    if (this.schema && this.schema.Fields.length > 0) {
      return this.schema.Fields
        .filter((f) => !denied.has(f.Name.toLowerCase()))
        .map((f) => f.Name);
    }
    if (this.records.length === 0) return [];
    return Object.keys(this.records[0]!).filter((k) => !denied.has(k.toLowerCase()));
  }

  private mountChromeSlot<TContext>(container: HTMLElement, template: TemplateRef<TContext>, context: TContext): void {
    while (this.chromeSlotViews.length > 0) {
      const prev = this.chromeSlotViews.pop();
      if (prev && !prev.destroyed) prev.destroy();
    }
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
    if (existing && !existing.destroyed) existing.destroy();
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
