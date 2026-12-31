import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Input,
  OnDestroy,
  ViewChild,
} from '@angular/core';
import type { CalendarEventModel } from '@memberjunction/calendar-core';
import {
  MJCalendarEventModalController,
  MJCalendarMyDayRailController,
  type CalendarEventModalCallbacks,
  type CalendarMyDayRailCallbacks,
  type OpenCalendarEventModalParams,
} from '@memberjunction/calendar-core/dom';

/** Pure L1A Angular wrapper mounting {@link MJCalendarEventModalController}. */
@Component({
  standalone: true,
  selector: 'mj-calendar-event-modal',
  host: { 'data-mj-ui-layer': 'L1A', 'data-mj-ui-name': 'mj-calendar-event-modal' },
  template: `<div #l1Host></div>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MJCalendarEventModalComponent implements AfterViewInit, OnDestroy {
  @ViewChild('l1Host', { static: true }) private l1Host?: ElementRef<HTMLElement>;
  private controller: MJCalendarEventModalController | null = null;
  private callbacks: CalendarEventModalCallbacks = {};

  @Input()
  public set Callbacks(value: CalendarEventModalCallbacks | null | undefined) {
    this.callbacks = value ?? {};
    this.controller?.UpdateCallbacks(this.callbacks);
  }
  public get Callbacks(): CalendarEventModalCallbacks {
    return this.callbacks;
  }

  public Open(params: OpenCalendarEventModalParams): void {
    this.controller?.Open(params);
  }

  public Close(): void {
    this.controller?.Close();
  }

  public ngAfterViewInit(): void {
    const host = this.l1Host?.nativeElement;
    if (!host) return;
    this.controller = new MJCalendarEventModalController(this.callbacks);
    this.controller.Mount(host);
  }

  public ngOnDestroy(): void {
    this.controller?.Destroy();
    this.controller = null;
  }
}

/** Pure L1A Angular wrapper mounting {@link MJCalendarMyDayRailController}. */
@Component({
  standalone: true,
  selector: 'mj-calendar-my-day-rail',
  host: { 'data-mj-ui-layer': 'L1A', 'data-mj-ui-name': 'mj-calendar-my-day-rail' },
  template: `<div #l1Host></div>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MJCalendarMyDayRailComponent implements AfterViewInit, OnDestroy {
  @ViewChild('l1Host', { static: true }) private l1Host?: ElementRef<HTMLElement>;
  private controller: MJCalendarMyDayRailController | null = null;
  private events: CalendarEventModel[] = [];
  private selectedDateKey: string | undefined;
  private now: Date | undefined;
  private canCreateEvent = true;
  private callbacks: CalendarMyDayRailCallbacks = {};

  @Input()
  public set Events(value: CalendarEventModel[] | null | undefined) {
    this.events = value ? [...value] : [];
    this.sync();
  }
  public get Events(): CalendarEventModel[] {
    return this.events;
  }

  @Input()
  public set SelectedDateKey(value: string | undefined) {
    this.selectedDateKey = value;
    this.sync();
  }
  public get SelectedDateKey(): string | undefined {
    return this.selectedDateKey;
  }

  @Input()
  public set Now(value: Date | undefined) {
    this.now = value;
    this.sync();
  }
  public get Now(): Date | undefined {
    return this.now;
  }

  @Input()
  public set CanCreateEvent(value: boolean) {
    this.canCreateEvent = Boolean(value);
    this.sync();
  }
  public get CanCreateEvent(): boolean {
    return this.canCreateEvent;
  }

  @Input()
  public set Callbacks(value: CalendarMyDayRailCallbacks | null | undefined) {
    this.callbacks = value ?? {};
    this.sync();
  }
  public get Callbacks(): CalendarMyDayRailCallbacks {
    return this.callbacks;
  }

  public ngAfterViewInit(): void {
    const host = this.l1Host?.nativeElement;
    if (!host) return;
    this.controller = new MJCalendarMyDayRailController({
      Events: this.events,
      SelectedDateKey: this.selectedDateKey,
      Now: this.now,
      CanCreateEvent: this.canCreateEvent,
      Callbacks: this.callbacks,
    });
    this.controller.Mount(host);
  }

  public ngOnDestroy(): void {
    this.controller?.Destroy();
    this.controller = null;
  }

  private sync(): void {
    this.controller?.Update({
      Events: this.events,
      SelectedDateKey: this.selectedDateKey,
      Now: this.now,
      CanCreateEvent: this.canCreateEvent,
      Callbacks: this.callbacks,
    });
  }
}
