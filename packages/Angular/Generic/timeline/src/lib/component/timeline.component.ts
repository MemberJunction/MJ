import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ContentChild,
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
import type { DisplayRecord } from '@memberjunction/display-core';
import {
  MJTimelineController,
  type TimelineControllerConfig,
  type TimelineSlotHooks,
} from '@memberjunction/display-core/dom';
import {
  DEFAULT_CARD_CONFIG,
  DEFAULT_VIRTUAL_SCROLL_CONFIG,
  MJTimelineEvent,
  TimeSegmentGrouping,
  TimelineAction,
  TimelineCardConfig,
  TimelineDisplayField,
  TimelineLayout,
  TimelineOrientation,
  TimelineSegment,
  TimelineSortOrder,
  VirtualScrollConfig,
} from '../types';
import {
  AfterActionClickArgs,
  AfterEventClickArgs,
  AfterEventCollapseArgs,
  AfterEventExpandArgs,
  AfterEventHoverArgs,
  AfterLoadArgs,
  AfterSegmentCollapseArgs,
  AfterSegmentExpandArgs,
  BeforeActionClickArgs,
  BeforeEventClickArgs,
  BeforeEventCollapseArgs,
  BeforeEventExpandArgs,
  BeforeEventHoverArgs,
  BeforeLoadArgs,
  BeforeSegmentCollapseArgs,
  BeforeSegmentExpandArgs,
} from '../events';
import { TimelineGroup, type TimelineGroupDataLoader } from '../timeline-group';

/**
 * Pure L1A Angular thin containment shell over {@link MJTimelineController}
 * (`@memberjunction/display-core/dom`). Zero recreated timeline markup or widget CSS.
 */
@Component({
  selector: 'mj-timeline',
  host: { 'data-mj-ui-layer': 'L1A', 'data-mj-ui-name': 'mj-timeline' },
  standalone: false,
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
export class TimelineComponent<T = Record<string, unknown>> implements AfterViewInit, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly vcr = inject(ViewContainerRef);

  @ViewChild('l1Host', { static: true })
  private l1HostRef!: ElementRef<HTMLDivElement>;

  private controller: MJTimelineController | null = null;
  private readonly embeddedViews: EmbeddedViewRef<unknown>[] = [];
  private readonly hostCleanups: Array<() => void> = [];
  private eventsList: MJTimelineEvent<T>[] = [];
  private eventById = new Map<string, MJTimelineEvent<T>>();
  private lastDomEvent: Event | undefined = undefined;
  private loadSequence = 0;
  private suppressSelectionEmit = false;

  private _groups: TimelineGroup<T>[] = [];
  private _allowLoad = true;
  private _orientation: TimelineOrientation = 'vertical';
  private _layout: TimelineLayout = 'alternating';
  private _sortOrder: TimelineSortOrder = 'desc';
  private _segmentGrouping: TimeSegmentGrouping = 'month';
  private _selectedEventId: string | null = null;
  private _segmentsCollapsible = true;
  private _segmentsDefaultExpanded = true;
  private _emptyMessage = 'No events to display';
  private _emptyIcon = 'fa-regular fa-calendar-xmark';
  private _loadingMessage = 'Loading timeline...';
  private _ariaLabel = 'Timeline';
  private _enableKeyboardNavigation = true;
  private _configOverride: Partial<TimelineControllerConfig> | null = null;

  public LiveAnnouncement = '';
  public IsLoading = false;
  public HasMore = false;

  // --------------- Inputs (setter pattern + camelCase legacy aliases) ---------------

  @Input() DataLoader?: TimelineGroupDataLoader<T>;

  @Input()
  public get Groups(): TimelineGroup<T>[] {
    return this._groups;
  }
  public set Groups(value: TimelineGroup<T>[]) {
    this._groups = Array.isArray(value) ? [...value] : [];
    if (this.controller && this._allowLoad) {
      void this.Refresh();
    }
  }

  /** @deprecated Use `Groups` (PascalCase) instead. */
  @Input()
  public set groups(value: TimelineGroup<T>[]) {
    this.Groups = value;
  }

  @Input()
  public get AllowLoad(): boolean {
    return this._allowLoad;
  }
  public set AllowLoad(value: boolean) {
    const prev = this._allowLoad;
    this._allowLoad = value;
    if (!prev && value && this.controller) {
      void this.Refresh();
    }
  }

  /** @deprecated Use `AllowLoad` (PascalCase) instead. */
  @Input()
  public set allowLoad(value: boolean) {
    this.AllowLoad = value;
  }

  @Input()
  public get Orientation(): TimelineOrientation {
    return this._orientation;
  }
  public set Orientation(value: TimelineOrientation) {
    this._orientation = value;
    this.syncController();
  }

  /** @deprecated Use `Orientation` (PascalCase) instead. */
  @Input()
  public set orientation(value: TimelineOrientation) {
    this.Orientation = value;
  }

  @Input()
  public get Layout(): TimelineLayout {
    return this._layout;
  }
  public set Layout(value: TimelineLayout) {
    this._layout = value;
    this.syncController();
  }

  /** @deprecated Use `Layout` (PascalCase) instead. */
  @Input()
  public set layout(value: TimelineLayout) {
    this.Layout = value;
  }

  @Input()
  public get SortOrder(): TimelineSortOrder {
    return this._sortOrder;
  }
  public set SortOrder(value: TimelineSortOrder) {
    this._sortOrder = value;
    this.syncController();
  }

  /** @deprecated Use `SortOrder` (PascalCase) instead. */
  @Input()
  public set sortOrder(value: TimelineSortOrder) {
    this.SortOrder = value;
  }

  @Input()
  public get SegmentGrouping(): TimeSegmentGrouping {
    return this._segmentGrouping;
  }
  public set SegmentGrouping(value: TimeSegmentGrouping) {
    this._segmentGrouping = value;
    this.syncController();
  }

  /** @deprecated Use `SegmentGrouping` (PascalCase) instead. */
  @Input()
  public set segmentGrouping(value: TimeSegmentGrouping) {
    this.SegmentGrouping = value;
  }

  @Input() DefaultCardConfig: TimelineCardConfig = { ...DEFAULT_CARD_CONFIG };

  /** @deprecated Use `DefaultCardConfig` (PascalCase) instead. */
  @Input()
  public set defaultCardConfig(value: TimelineCardConfig) {
    this.DefaultCardConfig = value;
    this.syncController();
  }

  @Input() VirtualScroll: VirtualScrollConfig = { ...DEFAULT_VIRTUAL_SCROLL_CONFIG };

  /** @deprecated Use `VirtualScroll` (PascalCase) instead. */
  @Input()
  public set virtualScroll(value: VirtualScrollConfig) {
    this.VirtualScroll = value;
  }

  @Input()
  public get segmentsCollapsible(): boolean { // case-violation-ok-legacy-back-compat: legacy camelCase Angular @Input binding
    return this._segmentsCollapsible;
  }
  public set segmentsCollapsible(value: boolean) { // case-violation-ok-legacy-back-compat: origin/next ng-timeline public API back-compat
    this._segmentsCollapsible = value;
    this.syncController();
  }

  @Input()
  public get segmentsDefaultExpanded(): boolean { // case-violation-ok-legacy-back-compat: legacy camelCase Angular @Input binding
    return this._segmentsDefaultExpanded;
  }
  public set segmentsDefaultExpanded(value: boolean) { // case-violation-ok-legacy-back-compat: origin/next ng-timeline public API back-compat
    this._segmentsDefaultExpanded = value;
    this.syncController();
  }

  @Input()
  public get emptyMessage(): string { // case-violation-ok-legacy-back-compat: legacy camelCase Angular @Input binding
    return this._emptyMessage;
  }
  public set emptyMessage(value: string) {
    this._emptyMessage = value;
    this.syncController();
  }

  @Input()
  public get emptyIcon(): string { // case-violation-ok-legacy-back-compat: legacy camelCase Angular @Input binding
    return this._emptyIcon;
  }
  public set emptyIcon(value: string) { // case-violation-ok-legacy-back-compat: origin/next ng-timeline public API back-compat
    this._emptyIcon = value;
  }

  @Input()
  public get loadingMessage(): string { // case-violation-ok-legacy-back-compat: legacy camelCase Angular @Input binding
    return this._loadingMessage;
  }
  public set loadingMessage(value: string) { // case-violation-ok-legacy-back-compat: origin/next ng-timeline public API back-compat
    this._loadingMessage = value;
  }

  @Input()
  public get ariaLabel(): string { // case-violation-ok-legacy-back-compat: legacy camelCase Angular @Input binding
    return this._ariaLabel;
  }
  public set ariaLabel(value: string) {
    this._ariaLabel = value;
    this.syncController();
  }

  @Input()
  public get enableKeyboardNavigation(): boolean { // case-violation-ok-legacy-back-compat: legacy camelCase Angular @Input binding
    return this._enableKeyboardNavigation;
  }
  public set enableKeyboardNavigation(value: boolean) { // case-violation-ok-legacy-back-compat: origin/next ng-timeline public API back-compat
    this._enableKeyboardNavigation = value;
    this.syncController();
  }

  @Input()
  public get SelectedEventId(): string | null {
    return this._selectedEventId;
  }
  public set SelectedEventId(value: string | null) {
    this._selectedEventId = value ?? null;
    if (this.controller) {
      this.suppressSelectionEmit = true;
      try {
        if (this._selectedEventId) {
          this.controller.SelectItems([this._selectedEventId]);
        } else {
          this.controller.ClearSelection();
        }
      } finally {
        this.suppressSelectionEmit = false;
      }
    }
  }

  /** @deprecated Use `SelectedEventId` (PascalCase) instead. */
  @Input()
  public set selectedEventId(value: string | null) {
    this.SelectedEventId = value;
  }

  @Input()
  public get Config(): Partial<TimelineControllerConfig> | null {
    return this._configOverride;
  }
  public set Config(value: Partial<TimelineControllerConfig> | null) {
    this._configOverride = value;
    this.syncController();
  }

  // --------------- Outputs (PascalCase + camelCase aliases) ---------------

  @Output() public ConfigChange = new EventEmitter<Partial<TimelineControllerConfig>>();
  @Output() BeforeEventClick = new EventEmitter<BeforeEventClickArgs<T>>();
  @Output() beforeEventClick = this.BeforeEventClick; // case-violation-ok-legacy-back-compat: origin/next ng-timeline public API back-compat
  @Output() BeforeEventExpand = new EventEmitter<BeforeEventExpandArgs<T>>();
  @Output() beforeEventExpand = this.BeforeEventExpand; // case-violation-ok-legacy-back-compat: origin/next ng-timeline public API back-compat
  @Output() BeforeEventCollapse = new EventEmitter<BeforeEventCollapseArgs<T>>();
  @Output() beforeEventCollapse = this.BeforeEventCollapse; // case-violation-ok-legacy-back-compat: origin/next ng-timeline public API back-compat
  @Output() BeforeEventHover = new EventEmitter<BeforeEventHoverArgs<T>>();
  @Output() beforeEventHover = this.BeforeEventHover; // case-violation-ok-legacy-back-compat: origin/next ng-timeline public API back-compat
  @Output() BeforeActionClick = new EventEmitter<BeforeActionClickArgs<T>>();
  @Output() beforeActionClick = this.BeforeActionClick; // case-violation-ok-legacy-back-compat: origin/next ng-timeline public API back-compat
  @Output() BeforeSegmentExpand = new EventEmitter<BeforeSegmentExpandArgs<T>>();
  @Output() beforeSegmentExpand = this.BeforeSegmentExpand; // case-violation-ok-legacy-back-compat: origin/next ng-timeline public API back-compat
  @Output() BeforeSegmentCollapse = new EventEmitter<BeforeSegmentCollapseArgs<T>>();
  @Output() beforeSegmentCollapse = this.BeforeSegmentCollapse; // case-violation-ok-legacy-back-compat: origin/next ng-timeline public API back-compat
  @Output() BeforeLoad = new EventEmitter<BeforeLoadArgs<T>>();
  @Output() beforeLoad = this.BeforeLoad; // case-violation-ok-legacy-back-compat: origin/next ng-timeline public API back-compat

  @Output() AfterEventClick = new EventEmitter<AfterEventClickArgs<T>>();
  @Output() afterEventClick = this.AfterEventClick; // case-violation-ok-legacy-back-compat: origin/next ng-timeline public API back-compat
  @Output() AfterEventExpand = new EventEmitter<AfterEventExpandArgs<T>>();
  @Output() afterEventExpand = this.AfterEventExpand; // case-violation-ok-legacy-back-compat: origin/next ng-timeline public API back-compat
  @Output() AfterEventCollapse = new EventEmitter<AfterEventCollapseArgs<T>>();
  @Output() afterEventCollapse = this.AfterEventCollapse; // case-violation-ok-legacy-back-compat: origin/next ng-timeline public API back-compat
  @Output() AfterEventHover = new EventEmitter<AfterEventHoverArgs<T>>();
  @Output() afterEventHover = this.AfterEventHover; // case-violation-ok-legacy-back-compat: origin/next ng-timeline public API back-compat
  @Output() AfterActionClick = new EventEmitter<AfterActionClickArgs<T>>();
  @Output() afterActionClick = this.AfterActionClick; // case-violation-ok-legacy-back-compat: origin/next ng-timeline public API back-compat
  @Output() AfterSegmentExpand = new EventEmitter<AfterSegmentExpandArgs<T>>();
  @Output() afterSegmentExpand = this.AfterSegmentExpand; // case-violation-ok-legacy-back-compat: origin/next ng-timeline public API back-compat
  @Output() AfterSegmentCollapse = new EventEmitter<AfterSegmentCollapseArgs<T>>();
  @Output() afterSegmentCollapse = this.AfterSegmentCollapse; // case-violation-ok-legacy-back-compat: origin/next ng-timeline public API back-compat
  @Output() AfterLoad = new EventEmitter<AfterLoadArgs>();
  @Output() afterLoad = this.AfterLoad; // case-violation-ok-legacy-back-compat: origin/next ng-timeline public API back-compat

  // --------------- TemplateRef Slots ---------------

  @ContentChild('cardTemplate') CardTemplate?: TemplateRef<{ event: MJTimelineEvent<T>; group: TimelineGroup<T> }>;
  @ContentChild('headerTemplate') HeaderTemplate?: TemplateRef<{ event: MJTimelineEvent<T> }>;
  @ContentChild('bodyTemplate') BodyTemplate?: TemplateRef<{ event: MJTimelineEvent<T> }>;
  @ContentChild('actionsTemplate') ActionsTemplate?: TemplateRef<{ event: MJTimelineEvent<T>; actions: TimelineAction[] }>;
  @ContentChild('segmentHeaderTemplate') SegmentHeaderTemplate?: TemplateRef<{ segment: TimelineSegment<T> }>;
  @ContentChild('emptyTemplate') EmptyTemplate?: TemplateRef<void>;
  @ContentChild('loadingTemplate') LoadingTemplate?: TemplateRef<void>;

  /** Underlying L1 vanilla DOM controller instance. */
  public get Controller(): MJTimelineController | null {
    return this.controller;
  }

  // --------------- Lifecycle ---------------

  private _ariaLabelledBy?: string;
  private _summary?: string;
  private _hideTableToggle = false;

  @Input()
  public get AriaLabel(): string {
    return this._ariaLabel;
  }
  public set AriaLabel(value: string | null | undefined) {
    this._ariaLabel = value ?? 'Timeline';
    this.syncController();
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


  public ngAfterViewInit(): void {
    const hostEl = this.l1HostRef.nativeElement;
    this.controller = new MJTimelineController({
      KeyField: 'ID',
      AriaLabel: this._ariaLabel,
      AriaLabelledBy: this._ariaLabelledBy,
      Summary: this._summary,
      HideTableToggle: this._hideTableToggle,
      KeyboardNavigation: this._enableKeyboardNavigation,
      EmptyMessage: this._emptyMessage,
      Config: this.buildControllerConfig(),
      Slots: this.buildSlotHooks(),
    });

    this.wireControllerEvents();
    this.attachHostListeners(hostEl);
    this.controller.Mount(hostEl);

    if (this._allowLoad) {
      void this.Refresh();
    }
  }

  public ngOnDestroy(): void {
    for (const cleanup of this.hostCleanups) {
      cleanup();
    }
    this.hostCleanups.length = 0;
    this.clearEmbeddedViews();
    this.controller?.Destroy();
    this.controller = null;
  }

  // --------------- Public Imperative API (PascalCase + camelCase aliases) ---------------

  public async Refresh(_force: boolean = false): Promise<void> {
    if (!this._allowLoad) return;
    const seq = ++this.loadSequence;
    const startMs = Date.now();

    const beforeLoad = new BeforeLoadArgs<T, TimelineComponent<T>>(this, {
      Groups: this._groups,
      IsIncremental: false,
    });
    this.BeforeLoad.emit(beforeLoad);
    if (beforeLoad.Cancel) return;

    this.IsLoading = true;
    const loaded: MJTimelineEvent<T>[] = [];
    this.eventById.clear();

    try {
      for (let gIdx = 0; gIdx < this._groups.length; gIdx++) {
        const group = this._groups[gIdx]!;
        let records: T[] = [];
        if (group.DataSourceType === 'array') {
          records = Array.isArray(group.EntityObjects) ? group.EntityObjects : [];
        } else {
          const loader = group.DataLoader ?? this.DataLoader;
          if (loader) {
            records = await loader(group);
          }
        }
        if (seq !== this.loadSequence) return;

        for (let rIdx = 0; rIdx < records.length; rIdx++) {
          const rec = records[rIdx]!;
          const id = group.GetId(rec) || `tl-${gIdx}-${rIdx}`;
          const ev: MJTimelineEvent<T> = {
            id,
            entity: rec,
            title: group.GetTitle(rec),
            date: group.GetDate(rec),
            subtitle: group.GetSubtitle(rec),
            description: group.GetDescription(rec),
            imageUrl: group.GetImageUrl(rec),
            config: group.GetEventConfig(rec),
            groupIndex: gIdx,
            isExpanded: false,
          };
          loaded.push(ev);
          this.eventById.set(id, ev);
        }
      }

      if (seq !== this.loadSequence) return;
      this.eventsList = loaded;
      this.IsLoading = false;
      this.syncController();
      if (this._selectedEventId) {
        this.suppressSelectionEmit = true;
        try { this.controller?.SelectItems([this._selectedEventId]); } finally { this.suppressSelectionEmit = false; }
      }

      this.AfterLoad.emit(
        new AfterLoadArgs(this, {
          EventsLoaded: loaded.length,
          TotalEvents: loaded.length,
          LoadTimeMs: Date.now() - startMs,
          HasMore: false,
        }),
      );
      this.cdr.markForCheck();
    } catch (err) {
      if (seq !== this.loadSequence) return;
      this.IsLoading = false;
      const msg = err instanceof Error ? err.message : String(err);
      this.AfterLoad.emit(
        new AfterLoadArgs(
          this,
          { EventsLoaded: 0, TotalEvents: 0, LoadTimeMs: Date.now() - startMs, HasMore: false },
          false,
          msg,
        ),
      );
      this.cdr.markForCheck();
    }
  }

  public async refresh(force: boolean = false): Promise<void> { // case-violation-ok-legacy-back-compat: origin/next ng-timeline public API back-compat
    return this.Refresh(force);
  }

  public async LoadMore(): Promise<void> {
    return this.Refresh(false);
  }

  public async loadMore(): Promise<void> { // case-violation-ok-legacy-back-compat: origin/next ng-timeline public API back-compat
    return this.LoadMore();
  }

  public ExpandAllEvents(): void {
    for (const ev of this.eventsList) ev.isExpanded = true;
    this.controller?.ExpandAll();
  }

  public expandAllEvents(): void { // case-violation-ok-legacy-back-compat: origin/next ng-timeline public API back-compat
    this.ExpandAllEvents();
  }

  public CollapseAllEvents(): void {
    for (const ev of this.eventsList) ev.isExpanded = false;
    this.controller?.CollapseAll();
  }

  public collapseAllEvents(): void { // case-violation-ok-legacy-back-compat: origin/next ng-timeline public API back-compat
    this.CollapseAllEvents();
  }

  public ExpandAllSegments(): void {
    this.controller?.ExpandAll();
  }

  public expandAllSegments(): void { // case-violation-ok-legacy-back-compat: origin/next ng-timeline public API back-compat
    this.ExpandAllSegments();
  }

  public CollapseAllSegments(): void {
    this.controller?.CollapseAll();
  }

  public collapseAllSegments(): void { // case-violation-ok-legacy-back-compat: origin/next ng-timeline public API back-compat
    this.CollapseAllSegments();
  }

  public ExpandEvent(eventId: string): void {
    const ev = this.eventById.get(eventId);
    if (!ev || ev.isExpanded) return;
    const group = this._groups[ev.groupIndex] ?? new TimelineGroup<T>();
    const idx = this.GetGlobalIndex(ev);
    const before = new BeforeEventExpandArgs(this, { Event: ev, Group: group, Index: idx });
    this.BeforeEventExpand.emit(before);
    if (before.Cancel) return;
    ev.isExpanded = true;
    this.controller?.ToggleEventExpand(eventId);
    this.AfterEventExpand.emit(new AfterEventExpandArgs(this, { Event: ev, Group: group, Index: idx }));
  }

  public expandEvent(eventId: string): void { // case-violation-ok-legacy-back-compat: origin/next ng-timeline public API back-compat
    this.ExpandEvent(eventId);
  }

  public CollapseEvent(eventId: string): void {
    const ev = this.eventById.get(eventId);
    if (!ev || !ev.isExpanded) return;
    const group = this._groups[ev.groupIndex] ?? new TimelineGroup<T>();
    const idx = this.GetGlobalIndex(ev);
    const before = new BeforeEventCollapseArgs(this, { Event: ev, Group: group, Index: idx });
    this.BeforeEventCollapse.emit(before);
    if (before.Cancel) return;
    ev.isExpanded = false;
    this.controller?.ToggleEventExpand(eventId);
    this.AfterEventCollapse.emit(new AfterEventCollapseArgs(this, { Event: ev, Group: group, Index: idx }));
  }

  public collapseEvent(eventId: string): void { // case-violation-ok-legacy-back-compat: origin/next ng-timeline public API back-compat
    this.CollapseEvent(eventId);
  }

  public ScrollToEvent(eventId: string, _behavior: ScrollBehavior = 'smooth'): void {
    this.controller?.ScrollToItem(eventId);
  }

  public scrollToEvent(eventId: string, behavior: ScrollBehavior = 'smooth'): void { // case-violation-ok-legacy-back-compat: origin/next ng-timeline public API back-compat
    this.ScrollToEvent(eventId, behavior);
  }

  public ScrollToDate(date: Date, _behavior: ScrollBehavior = 'smooth'): void {
    const targetMs = date.getTime();
    let closest: MJTimelineEvent<T> | null = null;
    let minDiff = Infinity;
    for (const ev of this.eventsList) {
      const diff = Math.abs(ev.date.getTime() - targetMs);
      if (diff < minDiff) {
        minDiff = diff;
        closest = ev;
      }
    }
    if (closest) {
      this.controller?.ScrollToItem(closest.id);
    }
  }

  public scrollToDate(date: Date, behavior: ScrollBehavior = 'smooth'): void { // case-violation-ok-legacy-back-compat: origin/next ng-timeline public API back-compat
    this.ScrollToDate(date, behavior);
  }

  public GetEvent(eventId: string): MJTimelineEvent<T> | undefined {
    return this.eventById.get(eventId);
  }

  public getEvent(eventId: string): MJTimelineEvent<T> | undefined { // case-violation-ok-legacy-back-compat: origin/next ng-timeline public API back-compat
    return this.GetEvent(eventId);
  }

  public GetAllEvents(): MJTimelineEvent<T>[] {
    return [...this.eventsList];
  }

  public getAllEvents(): MJTimelineEvent<T>[] { // case-violation-ok-legacy-back-compat: origin/next ng-timeline public API back-compat
    return this.GetAllEvents();
  }

  public OnEventClick(event: MJTimelineEvent<T>, index: number, domEvent: Event): void {
    const group = this._groups[event.groupIndex] ?? new TimelineGroup<T>();
    const before = new BeforeEventClickArgs(this, { Event: event, Group: group, Index: index, DomEvent: domEvent });
    this.BeforeEventClick.emit(before);
    if (before.Cancel) return;
    this._selectedEventId = event.id;
    this.controller?.SelectItems([event.id]);
    this.AfterEventClick.emit(new AfterEventClickArgs(this, { Event: event, Group: group, Index: index, DomEvent: domEvent }));
  }

  public onEventClick(event: MJTimelineEvent<T>, index: number, domEvent: Event): void { // case-violation-ok-legacy-back-compat: origin/next ng-timeline public API back-compat
    this.OnEventClick(event, index, domEvent);
  }

  public OnActionClick(event: MJTimelineEvent<T>, action: TimelineAction, index: number, domEvent: Event): void {
    domEvent.stopPropagation();
    const group = this._groups[event.groupIndex] ?? new TimelineGroup<T>();
    const before = new BeforeActionClickArgs(this, {
      Event: event,
      Group: group,
      Index: index,
      Action: action,
      DomEvent: domEvent,
    });
    this.BeforeActionClick.emit(before);
    if (before.Cancel) return;
    this.AfterActionClick.emit(
      new AfterActionClickArgs(this, {
        Event: event,
        Group: group,
        Index: index,
        Action: action,
        DomEvent: domEvent,
      }),
    );
  }

  public onActionClick(event: MJTimelineEvent<T>, action: TimelineAction, index: number, domEvent: Event): void { // case-violation-ok-legacy-back-compat: origin/next ng-timeline public API back-compat
    this.OnActionClick(event, action, index, domEvent);
  }

  public GetEffectiveCardConfig(event: MJTimelineEvent<T>): TimelineCardConfig {
    const group = this._groups[event.groupIndex];
    return { ...this.DefaultCardConfig, ...(group?.GetEffectiveCardConfig() ?? {}) };
  }

  public getEffectiveCardConfig(event: MJTimelineEvent<T>): TimelineCardConfig { // case-violation-ok-legacy-back-compat: origin/next ng-timeline public API back-compat
    return this.GetEffectiveCardConfig(event);
  }

  public GetActions(event: MJTimelineEvent<T>): TimelineAction[] {
    return event.config?.actions ?? [];
  }

  public getActions(event: MJTimelineEvent<T>): TimelineAction[] { // case-violation-ok-legacy-back-compat: origin/next ng-timeline public API back-compat
    return this.GetActions(event);
  }

  public GetFieldValue(event: MJTimelineEvent<T>, field: TimelineDisplayField): string {
    const group = this._groups[event.groupIndex];
    const raw = group ? group.GetValue(event.entity, field.fieldName) : undefined;
    if (raw == null) return '';
    return field.formatter ? field.formatter(raw) : String(raw);
  }

  public getFieldValue(event: MJTimelineEvent<T>, field: TimelineDisplayField): string { // case-violation-ok-legacy-back-compat: origin/next ng-timeline public API back-compat
    return this.GetFieldValue(event, field);
  }

  public GetGlobalIndex(event: MJTimelineEvent<T>): number {
    return this.eventsList.findIndex((e) => e.id === event.id);
  }

  public getGlobalIndex(event: MJTimelineEvent<T>): number { // case-violation-ok-legacy-back-compat: origin/next ng-timeline public API back-compat
    return this.GetGlobalIndex(event);
  }

  public IsEventSelected(event: MJTimelineEvent<T>, _globalIndex: number): boolean {
    return this._selectedEventId === event.id;
  }

  public isEventSelected(event: MJTimelineEvent<T>, globalIndex: number): boolean { // case-violation-ok-legacy-back-compat: origin/next ng-timeline public API back-compat
    return this.IsEventSelected(event, globalIndex);
  }

  // --------------- Private helpers ---------------

  private syncController(): void {
    if (!this.controller) return;
    this.clearEmbeddedViews();

    const records: DisplayRecord[] = this.eventsList.map((ev) => {
      const group = this._groups[ev.groupIndex];
      return {
        ID: ev.id,
        Title: ev.title,
        Date: ev.date.toISOString(),
        Subtitle: ev.subtitle ?? '',
        Description: ev.description ?? '',
        Color: ev.config?.color ?? group?.DisplayColor ?? '',
        Icon: ev.config?.icon ?? group?.DisplayIcon ?? '',
      };
    });

    this.controller.Update({
      Records: records,
      KeyField: 'ID',
      AriaLabel: this._ariaLabel,
      AriaLabelledBy: this._ariaLabelledBy,
      Summary: this._summary,
      HideTableToggle: this._hideTableToggle,
      KeyboardNavigation: this._enableKeyboardNavigation,
      EmptyMessage: this._emptyMessage,
      Config: this.buildControllerConfig(),
      Slots: this.buildSlotHooks(),
    });
  }

  private buildControllerConfig(): TimelineControllerConfig {
    return {
      dateField: 'Date',
      dateFieldName: 'Date',
      titleField: 'Title',
      subtitleField: 'Subtitle',
      descriptionField: 'Description',
      colorField: 'Color',
      iconField: 'Icon',
      orientation: this._orientation,
      layout: this._layout,
      sortOrder: this._sortOrder,
      segmentGrouping: this._segmentGrouping,
      collapsibleSegments: this._segmentsCollapsible,
      showToolbar: false,
      showTodayMarker: false,
      ...(this._configOverride ?? {}),
    };
  }

  private buildSlotHooks(): Partial<TimelineSlotHooks> {
    const slots: Partial<TimelineSlotHooks> = {};

    if (this.CardTemplate) {
      const tpl = this.CardTemplate;
      slots.RenderEventCard = (container, _rec, itemKey) => {
        const ev = this.eventById.get(itemKey);
        if (!ev) return;
        const group = this._groups[ev.groupIndex] ?? new TimelineGroup<T>();
        this.mountTemplate(container, tpl, { event: ev, group });
      };
    }

    if (this.SegmentHeaderTemplate) {
      const tpl = this.SegmentHeaderTemplate;
      slots.RenderGroupHeader = (container, _segKey, label, count) => {
        const segment: TimelineSegment<T> = {
          label,
          startDate: new Date(),
          endDate: new Date(),
          events: [],
          isExpanded: true,
          eventCount: count,
        };
        this.mountTemplate(container, tpl, { segment });
      };
    }

    if (this.EmptyTemplate) {
      const tpl = this.EmptyTemplate;
      slots.RenderEmpty = (container) => {
        this.mountTemplate(container, tpl, undefined);
      };
    }

    return slots;
  }

  private wireControllerEvents(): void {
    if (!this.controller) return;

    this.controller.On('BeforeRefresh', () => {
      this.clearEmbeddedViews();
    });

    this.controller.On('BeforeSelectionChange', (args) => {
      if (this.suppressSelectionEmit || args.NextKeys.length === 0) return;
      const key = args.NextKeys[0]!;
      const ev = this.eventById.get(key);
      if (!ev) return;
      const group = this._groups[ev.groupIndex] ?? new TimelineGroup<T>();
      const idx = this.GetGlobalIndex(ev);
      const before = new BeforeEventClickArgs(this, {
        Event: ev,
        Group: group,
        Index: idx,
        DomEvent: this.lastDomEvent,
      });
      this.BeforeEventClick.emit(before);
      if (before.Cancel) {
        args.Cancel = true;
        args.CancelReason = before.CancelReason;
      }
    });

    this.controller.On('AfterSelectionChange', (args) => {
      if (this.suppressSelectionEmit || args.SelectedKeys.length === 0) return;
      const key = args.SelectedKeys[0]!;
      const ev = this.eventById.get(key);
      if (!ev) return;
      const group = this._groups[ev.groupIndex] ?? new TimelineGroup<T>();
      const idx = this.GetGlobalIndex(ev);
      this._selectedEventId = ev.id;
      this.AfterEventClick.emit(
        new AfterEventClickArgs(this, {
          Event: ev,
          Group: group,
          Index: idx,
          DomEvent: this.lastDomEvent,
        }),
      );
      this.cdr.markForCheck();
    });

    this.controller.On('BeforeItemActivate', (args) => {
      const ev = this.eventById.get(args.ItemKey);
      if (!ev) return;
      const group = this._groups[ev.groupIndex] ?? new TimelineGroup<T>();
      const idx = this.GetGlobalIndex(ev);
      const before = new BeforeEventClickArgs(this, {
        Event: ev,
        Group: group,
        Index: idx,
        DomEvent: this.lastDomEvent,
      });
      this.BeforeEventClick.emit(before);
      if (before.Cancel) {
        args.Cancel = true;
        args.CancelReason = before.CancelReason;
      }
    });

    this.controller.On('AfterItemActivate', (args) => {
      const ev = this.eventById.get(args.ItemKey);
      if (!ev) return;
      const group = this._groups[ev.groupIndex] ?? new TimelineGroup<T>();
      const idx = this.GetGlobalIndex(ev);
      this._selectedEventId = ev.id;
      this.AfterEventClick.emit(
        new AfterEventClickArgs(this, {
          Event: ev,
          Group: group,
          Index: idx,
          DomEvent: this.lastDomEvent,
        }),
      );
      this.cdr.markForCheck();
    });
  }

  private attachHostListeners(hostEl: HTMLElement): void {
    const captureEvent = (ev: Event): void => {
      this.lastDomEvent = ev;
    };
    hostEl.addEventListener('click', captureEvent, true);
    hostEl.addEventListener('keydown', captureEvent, true);
    this.hostCleanups.push(
      () => hostEl.removeEventListener('click', captureEvent, true),
      () => hostEl.removeEventListener('keydown', captureEvent, true),
    );
  }

  private mountTemplate<TCtx>(
    container: HTMLElement,
    template: TemplateRef<TCtx>,
    context: TCtx,
  ): void {
    const view = this.vcr.createEmbeddedView(template, context);
    view.detectChanges();
    for (const rootNode of view.rootNodes) {
      container.appendChild(rootNode as Node);
    }
    this.embeddedViews.push(view);
  }

  private clearEmbeddedViews(): void {
    for (const view of this.embeddedViews) {
      view.destroy();
    }
    this.embeddedViews.length = 0;
  }
}
