import { LogError, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { MJSchedulingBookingEntity, MJSchedulingEventTypeEntity } from '@memberjunction/core-entities';
import { MJEventType, MJGlobal, RequiresSubclass, type ClassRegistration } from '@memberjunction/global';

/** `MJGlobal` event code emitted after a scheduling booking commits cleanly (non-replayable, minimal IDs only). */
export const SCHEDULING_BOOKING_CREATED_EVENT_CODE = 'MJ:Scheduling:BookingCreated' as const;

/** `MJGlobal` event code emitted after an existing scheduling booking is rescheduled (non-replayable, minimal IDs only). */
export const SCHEDULING_BOOKING_RESCHEDULED_EVENT_CODE = 'MJ:Scheduling:BookingRescheduled' as const;

/** `MJGlobal` event code emitted after an existing scheduling booking is cancelled (non-replayable, minimal IDs only). */
export const SCHEDULING_BOOKING_CANCELLED_EVENT_CODE = 'MJ:Scheduling:BookingCancelled' as const;

/** Default per-handler timeout preventing a hung downstream listener from stalling the HTTP booking response. */
export const DEFAULT_BOOKING_HOOK_TIMEOUT_MS = 10_000; // 10s ceiling per downstream scheduling lifecycle handler

// Prevent scheduling lifecycle notifications from being retained in MJGlobal's 30s process-wide ReplaySubject.
MJGlobal.NonReplayableEventCodes.add(SCHEDULING_BOOKING_CREATED_EVENT_CODE);
MJGlobal.NonReplayableEventCodes.add(SCHEDULING_BOOKING_RESCHEDULED_EVENT_CODE);
MJGlobal.NonReplayableEventCodes.add(SCHEDULING_BOOKING_CANCELLED_EVENT_CODE);

/** Normalized attendee descriptor carried on authorized post-booking lifecycle handler invocations. */
export interface SchedulingBookingAttendee {
  Email: string;
  Name?: string | null;
}

/**
 * Minimal, PII-free identifier notification published on the process-global `MJGlobal` event bus.
 * Contains ONLY internal correlation identifiers and revision (never `Title`, `Attendees`, `JoinUrl`,
 * `ExternalEventID`, `ICalUID`, or `Origin`) so unrelated in-process listeners cannot observe restricted
 * booking or external calendar details without reloading under their own principal.
 */
export interface SchedulingBookingGlobalNotification {
  BookingID: string;
  EventTypeID?: string | null;
  CoreMeetingID?: string | null;
  CalendarEventLinkID: string | null;
  OrganizerUserID: string;
  Revision: number;
}

/**
 * Strongly-typed post-booking event payload delivered to authorized server-side
 * {@link BaseSchedulingBookingCreatedHandler} subclasses registered via `@RegisterClassEx`.
 */
export interface SchedulingBookingCreatedEvent {
  BookingID: string;
  EventTypeID: string | null;
  ICalUID: string | null;
  ExternalEventID: string | null;
  CoreMeetingID: string | null;
  CalendarEventLinkID: string | null;
  OrganizerUserID: string;
  AssignedHostUserIDs: readonly string[];
  Title: string;
  StartsAt: Date;
  EndsAt: Date;
  TimeZone: string;
  LocationMode: MJSchedulingEventTypeEntity['LocationMode'] | null;
  Attendees: readonly SchedulingBookingAttendee[];
  JoinUrl: string | null;
  Origin: MJSchedulingBookingEntity['Origin'];
  Revision: number;
}

/** Strongly-typed payload emitted when a confirmed scheduling booking is rescheduled. */
export interface SchedulingBookingRescheduledEvent {
  BookingID: string;
  ICalUID: string | null;
  ExternalEventID: string | null;
  CalendarEventLinkID: string | null;
  OrganizerUserID: string;
  StartsAt: Date;
  EndsAt: Date;
  TimeZone: string;
  Revision: number;
  Reason: string | null;
}

/** Strongly-typed payload emitted when a scheduling booking is cancelled. */
export interface SchedulingBookingCancelledEvent {
  BookingID: string;
  ICalUID: string | null;
  ExternalEventID: string | null;
  CalendarEventLinkID: string | null;
  OrganizerUserID: string;
  Revision: number;
  Reason: string | null;
}

/**
 * Pluggable post-booking lifecycle handler contract implemented by downstream Open Apps
 * (such as `bizapps-tasks` materializing a structured `Meeting` or `bizapps-common` logging CRM `Activity`).
 */
export interface ISchedulingBookingCreatedHandler {
  OnBookingCreated(
    event: SchedulingBookingCreatedEvent,
    contextUser: UserInfo,
    provider: IMetadataProvider,
  ): Promise<void>;

  OnBookingRescheduled?(
    event: SchedulingBookingRescheduledEvent,
    contextUser: UserInfo,
    provider: IMetadataProvider,
  ): Promise<void>;

  OnBookingCancelled?(
    event: SchedulingBookingCancelledEvent,
    contextUser: UserInfo,
    provider: IMetadataProvider,
  ): Promise<void>;
}

/**
 * Abstract ClassFactory base class for {@link ISchedulingBookingCreatedHandler}.
 * Register concrete downstream listeners with:
 * ```ts
 * @RegisterClassEx(BaseSchedulingBookingCreatedHandler, { key: 'MyAppBookingHandler', priority: 100 })
 * export class MyAppBookingHandler extends BaseSchedulingBookingCreatedHandler { ... }
 * ```
 */
@RequiresSubclass()
export abstract class BaseSchedulingBookingCreatedHandler implements ISchedulingBookingCreatedHandler {
  public abstract OnBookingCreated(
    event: SchedulingBookingCreatedEvent,
    contextUser: UserInfo,
    provider: IMetadataProvider,
  ): Promise<void>;

  public OnBookingRescheduled?(
    event: SchedulingBookingRescheduledEvent,
    contextUser: UserInfo,
    provider: IMetadataProvider,
  ): Promise<void>;

  public OnBookingCancelled?(
    event: SchedulingBookingCancelledEvent,
    contextUser: UserInfo,
    provider: IMetadataProvider,
  ): Promise<void>;
}

/** Summary returned by post-booking lifecycle dispatchers (errors are isolated per handler). */
export interface SchedulingBookingHookDispatchResult {
  HandledCount: number;
  Errors: string[];
}

/** Optional dispatch controls (primarily for bounded timeout tuning in tests or deployments). */
export interface SchedulingBookingHookDispatchOptions {
  HandlerTimeoutMs?: number;
}

/**
 * Publishes a minimal, PII-free {@link SchedulingBookingGlobalNotification} on `MJGlobal` (non-replayable)
 * and invokes all registered {@link BaseSchedulingBookingCreatedHandler} subclasses in descending priority order.
 * Individual handler failures and timeouts are logged and isolated so an already-committed booking never fails.
 */
export async function DispatchSchedulingBookingCreated(
  event: SchedulingBookingCreatedEvent,
  contextUser: UserInfo,
  provider: IMetadataProvider,
  options?: SchedulingBookingHookDispatchOptions,
): Promise<SchedulingBookingHookDispatchResult> {
  const minimalNotification: SchedulingBookingGlobalNotification = {
    BookingID: event.BookingID,
    EventTypeID: event.EventTypeID,
    CoreMeetingID: event.CoreMeetingID,
    CalendarEventLinkID: event.CalendarEventLinkID,
    OrganizerUserID: event.OrganizerUserID,
    Revision: event.Revision,
  };
  raiseSchedulingGlobalEvent(SCHEDULING_BOOKING_CREATED_EVENT_CODE, minimalNotification);
  return invokeBookingHandlers(
    'OnBookingCreated',
    (handler) => handler.OnBookingCreated(cloneCreatedEvent(event), contextUser, provider),
    options?.HandlerTimeoutMs,
  );
}

/**
 * Publishes a minimal {@link SchedulingBookingGlobalNotification} for reschedules on `MJGlobal`
 * and invokes every registered handler that implements `OnBookingRescheduled`.
 */
export async function DispatchSchedulingBookingRescheduled(
  event: SchedulingBookingRescheduledEvent,
  contextUser: UserInfo,
  provider: IMetadataProvider,
  options?: SchedulingBookingHookDispatchOptions,
): Promise<SchedulingBookingHookDispatchResult> {
  const minimalNotification: SchedulingBookingGlobalNotification = {
    BookingID: event.BookingID,
    CalendarEventLinkID: event.CalendarEventLinkID,
    OrganizerUserID: event.OrganizerUserID,
    Revision: event.Revision,
  };
  raiseSchedulingGlobalEvent(SCHEDULING_BOOKING_RESCHEDULED_EVENT_CODE, minimalNotification);
  return invokeBookingHandlers(
    'OnBookingRescheduled',
    (handler) =>
      typeof handler.OnBookingRescheduled === 'function'
        ? handler.OnBookingRescheduled(cloneRescheduledEvent(event), contextUser, provider)
        : null,
    options?.HandlerTimeoutMs,
  );
}

/**
 * Publishes a minimal {@link SchedulingBookingGlobalNotification} for cancellations on `MJGlobal`
 * and invokes every registered handler that implements `OnBookingCancelled`.
 */
export async function DispatchSchedulingBookingCancelled(
  event: SchedulingBookingCancelledEvent,
  contextUser: UserInfo,
  provider: IMetadataProvider,
  options?: SchedulingBookingHookDispatchOptions,
): Promise<SchedulingBookingHookDispatchResult> {
  const minimalNotification: SchedulingBookingGlobalNotification = {
    BookingID: event.BookingID,
    CalendarEventLinkID: event.CalendarEventLinkID,
    OrganizerUserID: event.OrganizerUserID,
    Revision: event.Revision,
  };
  raiseSchedulingGlobalEvent(SCHEDULING_BOOKING_CANCELLED_EVENT_CODE, minimalNotification);
  return invokeBookingHandlers(
    'OnBookingCancelled',
    (handler) =>
      typeof handler.OnBookingCancelled === 'function'
        ? handler.OnBookingCancelled(cloneCancelledEvent(event), contextUser, provider)
        : null,
    options?.HandlerTimeoutMs,
  );
}

function cloneCreatedEvent(ev: SchedulingBookingCreatedEvent): SchedulingBookingCreatedEvent {
  return {
    ...ev,
    AssignedHostUserIDs: [...ev.AssignedHostUserIDs],
    StartsAt: new Date(ev.StartsAt.getTime()),
    EndsAt: new Date(ev.EndsAt.getTime()),
    Attendees: ev.Attendees.map((a) => ({ Email: a.Email, Name: a.Name })),
  };
}

function cloneRescheduledEvent(ev: SchedulingBookingRescheduledEvent): SchedulingBookingRescheduledEvent {
  return {
    ...ev,
    StartsAt: new Date(ev.StartsAt.getTime()),
    EndsAt: new Date(ev.EndsAt.getTime()),
  };
}

function cloneCancelledEvent(ev: SchedulingBookingCancelledEvent): SchedulingBookingCancelledEvent {
  return { ...ev };
}

function raiseSchedulingGlobalEvent(eventCode: string, payload: SchedulingBookingGlobalNotification): void {
  try {
    MJGlobal.Instance.RaiseEvent({
      component: {},
      event: MJEventType.ComponentEvent,
      eventCode,
      args: payload,
    });
  } catch (err) {
    LogError(`Scheduling global event '${eventCode}' failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function invokeBookingHandlers(
  hookName: 'OnBookingCreated' | 'OnBookingRescheduled' | 'OnBookingCancelled',
  invoke: (handler: ISchedulingBookingCreatedHandler) => Promise<void> | null,
  timeoutMs: number = DEFAULT_BOOKING_HOOK_TIMEOUT_MS,
): Promise<SchedulingBookingHookDispatchResult> {
  const registrations = MJGlobal.Instance.ClassFactory.GetAllRegistrations(BaseSchedulingBookingCreatedHandler);
  const ordered = deduplicateAndSortRegistrations(registrations);
  let handledCount = 0;
  const errors: string[] = [];

  for (const reg of ordered) {
    const instantiated = instantiateHandler(reg);
    if ('ErrorMessage' in instantiated) {
      errors.push(`${reg.Key ?? 'unknown'}.constructor: ${instantiated.ErrorMessage}`);
      continue;
    }
    try {
      const promise = invoke(instantiated.Handler);
      if (promise) {
        await runBoundedHandler(promise, timeoutMs, `${reg.Key ?? 'unknown'}.${hookName}`);
        handledCount++;
      }
    } catch (err) {
      const msg = `${reg.Key ?? 'unknown'}.${hookName}: ${err instanceof Error ? err.message : String(err)}`;
      LogError(`Scheduling booking hook error (${msg})`);
      errors.push(msg);
    }
  }
  return { HandledCount: handledCount, Errors: errors };
}

async function runBoundedHandler(promise: Promise<void>, timeoutMs: number, label: string): Promise<void> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    await promise;
    return;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Handler '${label}' timed out after ${timeoutMs}ms`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

function deduplicateAndSortRegistrations(registrations: readonly ClassRegistration[]): ClassRegistration[] {
  const bestByCtor = new Map<unknown, { Reg: ClassRegistration; Index: number }>();
  for (let i = 0; i < registrations.length; i++) {
    const reg = registrations[i]!;
    const existing = bestByCtor.get(reg.SubClass);
    if (!existing || reg.Priority > existing.Reg.Priority) {
      bestByCtor.set(reg.SubClass, { Reg: reg, Index: i });
    }
  }
  return [...bestByCtor.values()]
    .sort((a, b) => {
      if (b.Reg.Priority !== a.Reg.Priority) {
        return b.Reg.Priority - a.Reg.Priority;
      }
      return a.Index - b.Index;
    })
    .map((entry) => entry.Reg);
}

function instantiateHandler(
  reg: ClassRegistration,
): { Ok: true; Handler: ISchedulingBookingCreatedHandler } | { Ok: false; ErrorMessage: string } {
  try {
    const Ctor = reg.SubClass as new () => ISchedulingBookingCreatedHandler;
    if (typeof Ctor !== 'function') {
      return { Ok: false, ErrorMessage: 'Registration SubClass is not constructible.' };
    }
    return { Ok: true, Handler: new Ctor() };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    LogError(`Failed instantiating scheduling booking handler '${reg.Key ?? 'unknown'}': ${msg}`);
    return { Ok: false, ErrorMessage: msg };
  }
}
