import {
  MJCancellableEventArgs,
  MJEventArgs,
  type CalendarItem,
  type CalendarMode,
} from '@memberjunction/display-core';

/** Fired synchronously before the anchor date navigates. */
export class BeforeCalendarDateNavigateEventArgs extends MJCancellableEventArgs<unknown> {
  public readonly CurrentDate: Date;
  public readonly TargetDate: Date;

  constructor(source: unknown, currentDate: Date, targetDate: Date) {
    super(source);
    this.CurrentDate = new Date(currentDate.getTime());
    this.TargetDate = new Date(targetDate.getTime());
  }
}

/** Fired after the anchor date navigates. */
export class AfterCalendarDateNavigateEventArgs extends MJEventArgs<unknown> {
  public readonly AnchorDate: Date;

  constructor(source: unknown, anchorDate: Date) {
    super(source);
    this.AnchorDate = new Date(anchorDate.getTime());
  }
}

/** Fired synchronously before calendar mode switches (`month` / `week` / `day` / `agenda`). */
export class BeforeCalendarModeChangeEventArgs extends MJCancellableEventArgs<unknown> {
  public readonly CurrentMode: CalendarMode;
  public readonly NextMode: CalendarMode;

  constructor(source: unknown, currentMode: CalendarMode, nextMode: CalendarMode) {
    super(source);
    this.CurrentMode = currentMode;
    this.NextMode = nextMode;
  }
}

/** Fired after calendar mode switches. */
export class AfterCalendarModeChangeEventArgs extends MJEventArgs<unknown> {
  public readonly Mode: CalendarMode;

  constructor(source: unknown, mode: CalendarMode) {
    super(source);
    this.Mode = mode;
  }
}

/** Fired synchronously before an event pill is selected. */
export class BeforeCalendarEventSelectEventArgs extends MJCancellableEventArgs<unknown> {
  public readonly EventKey: string;
  public readonly Item: CalendarItem;

  constructor(source: unknown, eventKey: string, item: CalendarItem) {
    super(source);
    this.EventKey = eventKey;
    this.Item = item;
  }
}

/** Fired after an event pill is selected. */
export class AfterCalendarEventSelectEventArgs extends MJEventArgs<unknown> {
  public readonly EventKey: string;
  public readonly Item: CalendarItem;

  constructor(source: unknown, eventKey: string, item: CalendarItem) {
    super(source);
    this.EventKey = eventKey;
    this.Item = item;
  }
}

/** Fired synchronously before an event is moved via drag or keyboard. Set `args.Cancel = true` to revert. */
export class BeforeCalendarEventMoveEventArgs extends MJCancellableEventArgs<unknown> {
  public readonly EventKey: string;
  public readonly Item: CalendarItem;
  public readonly TargetDay: Date;
  public readonly DeltaDays: number;
  public readonly Patch: Readonly<Record<string, string>>;

  constructor(
    source: unknown,
    eventKey: string,
    item: CalendarItem,
    targetDay: Date,
    deltaDays: number,
    patch: Readonly<Record<string, string>>,
  ) {
    super(source);
    this.EventKey = eventKey;
    this.Item = item;
    this.TargetDay = new Date(targetDay.getTime());
    this.DeltaDays = deltaDays;
    this.Patch = { ...patch };
  }
}

/** Fired after an event move commits locally. */
export class AfterCalendarEventMoveEventArgs extends MJEventArgs<unknown> {
  public readonly EventKey: string;
  public readonly Item: CalendarItem;
  public readonly TargetDay: Date;
  public readonly DeltaDays: number;
  public readonly Patch: Readonly<Record<string, string>>;

  constructor(
    source: unknown,
    eventKey: string,
    item: CalendarItem,
    targetDay: Date,
    deltaDays: number,
    patch: Readonly<Record<string, string>>,
  ) {
    super(source);
    this.EventKey = eventKey;
    this.Item = item;
    this.TargetDay = new Date(targetDay.getTime());
    this.DeltaDays = deltaDays;
    this.Patch = { ...patch };
  }
}

/** Fired synchronously before an event end date is resized via drag or keyboard. */
export class BeforeCalendarEventResizeEventArgs extends MJCancellableEventArgs<unknown> {
  public readonly EventKey: string;
  public readonly Item: CalendarItem;
  public readonly DeltaEndDays: number;
  public readonly NextEndDate: Date;
  public readonly Patch: Readonly<Record<string, string>>;

  constructor(
    source: unknown,
    eventKey: string,
    item: CalendarItem,
    deltaEndDays: number,
    nextEndDate: Date,
    patch: Readonly<Record<string, string>>,
  ) {
    super(source);
    this.EventKey = eventKey;
    this.Item = item;
    this.DeltaEndDays = deltaEndDays;
    this.NextEndDate = new Date(nextEndDate.getTime());
    this.Patch = { ...patch };
  }
}

/** Fired after an event resize commits locally. */
export class AfterCalendarEventResizeEventArgs extends MJEventArgs<unknown> {
  public readonly EventKey: string;
  public readonly Item: CalendarItem;
  public readonly DeltaEndDays: number;
  public readonly NextEndDate: Date;
  public readonly Patch: Readonly<Record<string, string>>;

  constructor(
    source: unknown,
    eventKey: string,
    item: CalendarItem,
    deltaEndDays: number,
    nextEndDate: Date,
    patch: Readonly<Record<string, string>>,
  ) {
    super(source);
    this.EventKey = eventKey;
    this.Item = item;
    this.DeltaEndDays = deltaEndDays;
    this.NextEndDate = new Date(nextEndDate.getTime());
    this.Patch = { ...patch };
  }
}

/** Fired synchronously before a quick-create action runs on a day slot. */
export class BeforeCalendarQuickCreateEventArgs extends MJCancellableEventArgs<unknown> {
  public readonly Day: Date;
  public readonly DateIso: string;

  constructor(source: unknown, day: Date, dateIso: string) {
    super(source);
    this.Day = new Date(day.getTime());
    this.DateIso = dateIso;
  }
}

/** Fired after a quick-create action is accepted. */
export class AfterCalendarQuickCreateEventArgs extends MJEventArgs<unknown> {
  public readonly Day: Date;
  public readonly DateIso: string;

  constructor(source: unknown, day: Date, dateIso: string) {
    super(source);
    this.Day = new Date(day.getTime());
    this.DateIso = dateIso;
  }
}
