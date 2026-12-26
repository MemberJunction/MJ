/**
 * @fileoverview Canonical L0-rooted event classes for `@memberjunction/ng-timeline`.
 *
 * All `Before*` events extend `MJCancellableEventArgs` (strict PascalCase `Cancel`,
 * `CancelReason`, `Handled`), and all `After*` events extend `MJEventArgs`
 * (strict PascalCase `Success`, `ErrorMessage`). Zero `any`, zero MJ runtime deps.
 */

import { MJCancellableEventArgs, MJEventArgs } from '@memberjunction/display-core';
import type { MJTimelineEvent, TimelineAction, TimelineSegment } from './types';
import type { TimelineGroup } from './timeline-group';

/** Base class for cancelable `Before*` timeline event arguments. */
export class TimelineBeforeEventArgs<TSource = unknown> extends MJCancellableEventArgs<TSource> {
  constructor(source: TSource) {
    super(source);
  }
}

/** Base class for informational `After*` timeline event arguments. */
export class TimelineAfterEventArgs<TSource = unknown> extends MJEventArgs<TSource> {
  public readonly Success: boolean;
  public readonly ErrorMessage?: string;

  constructor(source: TSource, success: boolean = true, errorMessage?: string) {
    super(source);
    this.Success = success;
    this.ErrorMessage = errorMessage;
  }
}

/** Shared payload shape for timeline item interaction events. */
export interface TimelineEventPayload<T = Record<string, unknown>> {
  Event: MJTimelineEvent<T>;
  Group: TimelineGroup<T>;
  Index: number;
  DomEvent?: Event;
}

/** Emitted before an event card is clicked. Set `args.Cancel = true` to suppress. */
export class BeforeEventClickArgs<T = Record<string, unknown>, TSource = unknown> extends TimelineBeforeEventArgs<TSource> {
  public readonly Event: MJTimelineEvent<T>;
  public readonly Group: TimelineGroup<T>;
  public readonly Index: number;
  public readonly DomEvent?: Event;

  constructor(source: TSource, payload: TimelineEventPayload<T>) {
    super(source);
    this.Event = payload.Event;
    this.Group = payload.Group;
    this.Index = payload.Index;
    this.DomEvent = payload.DomEvent;
  }
}

/** Emitted after an event card click is processed. */
export class AfterEventClickArgs<T = Record<string, unknown>, TSource = unknown> extends TimelineAfterEventArgs<TSource> {
  public readonly Event: MJTimelineEvent<T>;
  public readonly Group: TimelineGroup<T>;
  public readonly Index: number;
  public readonly DomEvent?: Event;

  constructor(source: TSource, payload: TimelineEventPayload<T>, success: boolean = true, errorMessage?: string) {
    super(source, success, errorMessage);
    this.Event = payload.Event;
    this.Group = payload.Group;
    this.Index = payload.Index;
    this.DomEvent = payload.DomEvent;
  }
}

/** Emitted before an event card expands. Set `args.Cancel = true` to suppress. */
export class BeforeEventExpandArgs<T = Record<string, unknown>, TSource = unknown> extends TimelineBeforeEventArgs<TSource> {
  public readonly Event: MJTimelineEvent<T>;
  public readonly Group: TimelineGroup<T>;
  public readonly Index: number;
  public readonly DomEvent?: Event;

  constructor(source: TSource, payload: TimelineEventPayload<T>) {
    super(source);
    this.Event = payload.Event;
    this.Group = payload.Group;
    this.Index = payload.Index;
    this.DomEvent = payload.DomEvent;
  }
}

/** Emitted after an event card expands. */
export class AfterEventExpandArgs<T = Record<string, unknown>, TSource = unknown> extends TimelineAfterEventArgs<TSource> {
  public readonly Event: MJTimelineEvent<T>;
  public readonly Group: TimelineGroup<T>;
  public readonly Index: number;
  public readonly DomEvent?: Event;

  constructor(source: TSource, payload: TimelineEventPayload<T>, success: boolean = true, errorMessage?: string) {
    super(source, success, errorMessage);
    this.Event = payload.Event;
    this.Group = payload.Group;
    this.Index = payload.Index;
    this.DomEvent = payload.DomEvent;
  }
}

/** Emitted before an event card collapses. Set `args.Cancel = true` to suppress. */
export class BeforeEventCollapseArgs<T = Record<string, unknown>, TSource = unknown> extends TimelineBeforeEventArgs<TSource> {
  public readonly Event: MJTimelineEvent<T>;
  public readonly Group: TimelineGroup<T>;
  public readonly Index: number;
  public readonly DomEvent?: Event;

  constructor(source: TSource, payload: TimelineEventPayload<T>) {
    super(source);
    this.Event = payload.Event;
    this.Group = payload.Group;
    this.Index = payload.Index;
    this.DomEvent = payload.DomEvent;
  }
}

/** Emitted after an event card collapses. */
export class AfterEventCollapseArgs<T = Record<string, unknown>, TSource = unknown> extends TimelineAfterEventArgs<TSource> {
  public readonly Event: MJTimelineEvent<T>;
  public readonly Group: TimelineGroup<T>;
  public readonly Index: number;
  public readonly DomEvent?: Event;

  constructor(source: TSource, payload: TimelineEventPayload<T>, success: boolean = true, errorMessage?: string) {
    super(source, success, errorMessage);
    this.Event = payload.Event;
    this.Group = payload.Group;
    this.Index = payload.Index;
    this.DomEvent = payload.DomEvent;
  }
}

/** Emitted before hover state changes on an event card. */
export class BeforeEventHoverArgs<T = Record<string, unknown>, TSource = unknown> extends TimelineBeforeEventArgs<TSource> {
  public readonly Event: MJTimelineEvent<T>;
  public readonly Group: TimelineGroup<T>;
  public readonly Index: number;
  public readonly DomEvent?: Event;
  public readonly HoverState: 'enter' | 'leave';

  constructor(source: TSource, payload: TimelineEventPayload<T> & { HoverState: 'enter' | 'leave' }) {
    super(source);
    this.Event = payload.Event;
    this.Group = payload.Group;
    this.Index = payload.Index;
    this.DomEvent = payload.DomEvent;
    this.HoverState = payload.HoverState;
  }
}

/** Emitted after hover state changes on an event card. */
export class AfterEventHoverArgs<T = Record<string, unknown>, TSource = unknown> extends TimelineAfterEventArgs<TSource> {
  public readonly Event: MJTimelineEvent<T>;
  public readonly Group: TimelineGroup<T>;
  public readonly Index: number;
  public readonly DomEvent?: Event;
  public readonly HoverState: 'enter' | 'leave';

  constructor(
    source: TSource,
    payload: TimelineEventPayload<T> & { HoverState: 'enter' | 'leave' },
    success: boolean = true,
    errorMessage?: string,
  ) {
    super(source, success, errorMessage);
    this.Event = payload.Event;
    this.Group = payload.Group;
    this.Index = payload.Index;
    this.DomEvent = payload.DomEvent;
    this.HoverState = payload.HoverState;
  }
}

/** Emitted before a card action button runs. */
export class BeforeActionClickArgs<T = Record<string, unknown>, TSource = unknown> extends TimelineBeforeEventArgs<TSource> {
  public readonly Event: MJTimelineEvent<T>;
  public readonly Group: TimelineGroup<T>;
  public readonly Index: number;
  public readonly DomEvent?: Event;
  public readonly Action: TimelineAction;

  constructor(source: TSource, payload: TimelineEventPayload<T> & { Action: TimelineAction }) {
    super(source);
    this.Event = payload.Event;
    this.Group = payload.Group;
    this.Index = payload.Index;
    this.DomEvent = payload.DomEvent;
    this.Action = payload.Action;
  }
}

/** Emitted after a card action button is processed. */
export class AfterActionClickArgs<T = Record<string, unknown>, TSource = unknown> extends TimelineAfterEventArgs<TSource> {
  public readonly Event: MJTimelineEvent<T>;
  public readonly Group: TimelineGroup<T>;
  public readonly Index: number;
  public readonly DomEvent?: Event;
  public readonly Action: TimelineAction;

  constructor(
    source: TSource,
    payload: TimelineEventPayload<T> & { Action: TimelineAction },
    success: boolean = true,
    errorMessage?: string,
  ) {
    super(source, success, errorMessage);
    this.Event = payload.Event;
    this.Group = payload.Group;
    this.Index = payload.Index;
    this.DomEvent = payload.DomEvent;
    this.Action = payload.Action;
  }
}

/** Shared payload shape for time-segment events. */
export interface TimelineSegmentPayload<T = Record<string, unknown>> {
  Segment: TimelineSegment<T>;
  Label: string;
  StartDate: Date;
  EndDate: Date;
  EventCount: number;
}

/** Emitted before a time segment expands. */
export class BeforeSegmentExpandArgs<T = Record<string, unknown>, TSource = unknown> extends TimelineBeforeEventArgs<TSource> {
  public readonly Segment: TimelineSegment<T>;
  public readonly Label: string;
  public readonly StartDate: Date;
  public readonly EndDate: Date;
  public readonly EventCount: number;

  constructor(source: TSource, payload: TimelineSegmentPayload<T>) {
    super(source);
    this.Segment = payload.Segment;
    this.Label = payload.Label;
    this.StartDate = payload.StartDate;
    this.EndDate = payload.EndDate;
    this.EventCount = payload.EventCount;
  }
}

/** Emitted after a time segment expands. */
export class AfterSegmentExpandArgs<T = Record<string, unknown>, TSource = unknown> extends TimelineAfterEventArgs<TSource> {
  public readonly Segment: TimelineSegment<T>;
  public readonly Label: string;
  public readonly StartDate: Date;
  public readonly EndDate: Date;
  public readonly EventCount: number;

  constructor(source: TSource, payload: TimelineSegmentPayload<T>, success: boolean = true, errorMessage?: string) {
    super(source, success, errorMessage);
    this.Segment = payload.Segment;
    this.Label = payload.Label;
    this.StartDate = payload.StartDate;
    this.EndDate = payload.EndDate;
    this.EventCount = payload.EventCount;
  }
}

/** Emitted before a time segment collapses. */
export class BeforeSegmentCollapseArgs<T = Record<string, unknown>, TSource = unknown> extends TimelineBeforeEventArgs<TSource> {
  public readonly Segment: TimelineSegment<T>;
  public readonly Label: string;
  public readonly StartDate: Date;
  public readonly EndDate: Date;
  public readonly EventCount: number;

  constructor(source: TSource, payload: TimelineSegmentPayload<T>) {
    super(source);
    this.Segment = payload.Segment;
    this.Label = payload.Label;
    this.StartDate = payload.StartDate;
    this.EndDate = payload.EndDate;
    this.EventCount = payload.EventCount;
  }
}

/** Emitted after a time segment collapses. */
export class AfterSegmentCollapseArgs<T = Record<string, unknown>, TSource = unknown> extends TimelineAfterEventArgs<TSource> {
  public readonly Segment: TimelineSegment<T>;
  public readonly Label: string;
  public readonly StartDate: Date;
  public readonly EndDate: Date;
  public readonly EventCount: number;

  constructor(source: TSource, payload: TimelineSegmentPayload<T>, success: boolean = true, errorMessage?: string) {
    super(source, success, errorMessage);
    this.Segment = payload.Segment;
    this.Label = payload.Label;
    this.StartDate = payload.StartDate;
    this.EndDate = payload.EndDate;
    this.EventCount = payload.EventCount;
  }
}

/** Emitted before data loading starts. */
export class BeforeLoadArgs<T = Record<string, unknown>, TSource = unknown> extends TimelineBeforeEventArgs<TSource> {
  public readonly Groups: TimelineGroup<T>[];
  public readonly IsIncremental: boolean;
  public readonly Offset?: number;
  public readonly BatchSize?: number;

  constructor(
    source: TSource,
    payload: { Groups: TimelineGroup<T>[]; IsIncremental: boolean; Offset?: number; BatchSize?: number },
  ) {
    super(source);
    this.Groups = payload.Groups;
    this.IsIncremental = payload.IsIncremental;
    this.Offset = payload.Offset;
    this.BatchSize = payload.BatchSize;
  }
}

/** Emitted after data loading completes. */
export class AfterLoadArgs<TSource = unknown> extends TimelineAfterEventArgs<TSource> {
  public readonly EventsLoaded: number;
  public readonly TotalEvents: number;
  public readonly LoadTimeMs: number;
  public readonly HasMore: boolean;

  constructor(
    source: TSource,
    payload: { EventsLoaded: number; TotalEvents: number; LoadTimeMs: number; HasMore: boolean },
    success: boolean = true,
    errorMessage?: string,
  ) {
    super(source, success, errorMessage);
    this.EventsLoaded = payload.EventsLoaded;
    this.TotalEvents = payload.TotalEvents;
    this.LoadTimeMs = payload.LoadTimeMs;
    this.HasMore = payload.HasMore;
  }
}

/** Emitted before keyboard navigation moves focus. */
export class BeforeKeyboardNavigateArgs<T = Record<string, unknown>, TSource = unknown> extends TimelineBeforeEventArgs<TSource> {
  public readonly CurrentEvent?: MJTimelineEvent<T>;
  public readonly TargetEvent?: MJTimelineEvent<T>;
  public readonly Key: string;
  public readonly DomEvent: KeyboardEvent;

  constructor(
    source: TSource,
    payload: { CurrentEvent?: MJTimelineEvent<T>; TargetEvent?: MJTimelineEvent<T>; Key: string; DomEvent: KeyboardEvent },
  ) {
    super(source);
    this.CurrentEvent = payload.CurrentEvent;
    this.TargetEvent = payload.TargetEvent;
    this.Key = payload.Key;
    this.DomEvent = payload.DomEvent;
  }
}

/** Emitted after keyboard navigation moves focus. */
export class AfterKeyboardNavigateArgs<T = Record<string, unknown>, TSource = unknown> extends TimelineAfterEventArgs<TSource> {
  public readonly CurrentEvent?: MJTimelineEvent<T>;
  public readonly TargetEvent?: MJTimelineEvent<T>;
  public readonly Key: string;
  public readonly DomEvent: KeyboardEvent;

  constructor(
    source: TSource,
    payload: { CurrentEvent?: MJTimelineEvent<T>; TargetEvent?: MJTimelineEvent<T>; Key: string; DomEvent: KeyboardEvent },
    success: boolean = true,
    errorMessage?: string,
  ) {
    super(source, success, errorMessage);
    this.CurrentEvent = payload.CurrentEvent;
    this.TargetEvent = payload.TargetEvent;
    this.Key = payload.Key;
    this.DomEvent = payload.DomEvent;
  }
}

/** Emitted before virtual scroll requests more data. */
export class BeforeScrollLoadMoreArgs<TSource = unknown> extends TimelineBeforeEventArgs<TSource> {
  public readonly ScrollTop: number;
  public readonly ScrollHeight: number;
  public readonly ClientHeight: number;
  public readonly DistanceFromBottom: number;

  constructor(
    source: TSource,
    payload: { ScrollTop: number; ScrollHeight: number; ClientHeight: number; DistanceFromBottom: number },
  ) {
    super(source);
    this.ScrollTop = payload.ScrollTop;
    this.ScrollHeight = payload.ScrollHeight;
    this.ClientHeight = payload.ClientHeight;
    this.DistanceFromBottom = payload.DistanceFromBottom;
  }
}

/** Emitted after virtual scroll load-more completes. */
export class AfterScrollLoadMoreArgs<TSource = unknown> extends TimelineAfterEventArgs<TSource> {
  public readonly ScrollTop: number;
  public readonly ScrollHeight: number;
  public readonly ClientHeight: number;
  public readonly DistanceFromBottom: number;
  public readonly EventsLoaded: number;

  constructor(
    source: TSource,
    payload: {
      ScrollTop: number;
      ScrollHeight: number;
      ClientHeight: number;
      DistanceFromBottom: number;
      EventsLoaded: number;
    },
    success: boolean = true,
    errorMessage?: string,
  ) {
    super(source, success, errorMessage);
    this.ScrollTop = payload.ScrollTop;
    this.ScrollHeight = payload.ScrollHeight;
    this.ClientHeight = payload.ClientHeight;
    this.DistanceFromBottom = payload.DistanceFromBottom;
    this.EventsLoaded = payload.EventsLoaded;
  }
}

/** Union of all cancelable `Before*` timeline event arg classes. */
export type AnyBeforeEventArgs<T = Record<string, unknown>> =
  | BeforeEventClickArgs<T>
  | BeforeEventExpandArgs<T>
  | BeforeEventCollapseArgs<T>
  | BeforeEventHoverArgs<T>
  | BeforeActionClickArgs<T>
  | BeforeSegmentExpandArgs
  | BeforeSegmentCollapseArgs
  | BeforeLoadArgs<T>
  | BeforeKeyboardNavigateArgs<T>
  | BeforeScrollLoadMoreArgs;

/** Union of all informational `After*` timeline event arg classes. */
export type AnyAfterEventArgs<T = Record<string, unknown>> =
  | AfterEventClickArgs<T>
  | AfterEventExpandArgs<T>
  | AfterEventCollapseArgs<T>
  | AfterEventHoverArgs<T>
  | AfterActionClickArgs<T>
  | AfterSegmentExpandArgs
  | AfterSegmentCollapseArgs
  | AfterLoadArgs
  | AfterKeyboardNavigateArgs<T>
  | AfterScrollLoadMoreArgs;
