import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { LogError, type IMetadataProvider } from '@memberjunction/core';
import type { MJSchedulingEventTypeEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { ComputeMutualMeetingSlots } from '@memberjunction/scheduling-core';
import { AvailabilityProjectionService } from './availability-projection.service.js';
import {
  BookingTransactionService,
  type ICalendarDispatchAdapter,
} from './booking-transaction.service.js';

const DEFAULT_SLOT_DURATION_MINUTES = 30; // Standard 30-minute default meeting duration when omitted by caller
const MAX_ACTION_QUERY_DAYS = 60; // Bounds date span for AI agent availability queries against event-loop abuse (Opus 5.6 C5)
const MS_PER_DAY = 24 * 60 * 60 * 1000; // Standard 24-hour day in milliseconds // Standard 30-minute meeting default when omitted by caller

abstract class BaseSchedulingAgentAction extends BaseAction {
  protected ReadStringParam(params: RunActionParams, name: string): string | undefined {
    const found = params.Params.find((p) => p.Name.trim().toLowerCase() === name.toLowerCase());
    if (!found || found.Value === null || found.Value === undefined) {
      return undefined;
    }
    const val = String(found.Value).trim();
    return val.length > 0 ? val : undefined;
  }

  protected ReadNumberParam(params: RunActionParams, name: string, fallback: number): number {
    const raw = this.ReadStringParam(params, name);
    if (!raw) {
      return fallback;
    }
    const n = Number(raw);
    return Number.isFinite(n) ? n : fallback;
  }

  protected ReadStringArrayParam(params: RunActionParams, name: string): string[] {
    const found = params.Params.find((p) => p.Name.trim().toLowerCase() === name.toLowerCase());
    if (!found || found.Value === null || found.Value === undefined) {
      return [];
    }
    if (Array.isArray(found.Value)) {
      return found.Value.map((v) => String(v).trim()).filter(Boolean);
    }
    const raw = String(found.Value).trim();
    if (!raw) {
      return [];
    }
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        return parsed.map((v) => String(v).trim()).filter(Boolean);
      }
    } catch {
      return raw.split(',').map((v) => v.trim()).filter(Boolean);
    }
    return [];
  }

  protected SetOutputParam(params: RunActionParams, name: string, value: unknown): void {
    params.Params.push({
      Name: name,
      Type: 'Output',
      Value: value,
    });
  }

  protected ResolveProvider(params: RunActionParams): IMetadataProvider | undefined {
    const withProvider = params as RunActionParams & { Provider?: IMetadataProvider };
    return withProvider.Provider;
  }
}

/**
 * Governed AI Agent Action #1: `Find Unified Availability`
 * Strictly runs on behalf of `contextUser` — refuses when `contextUser` is missing and
 * enforces per-host `ConsentStatus` + `AvailabilityScope` so agents can NEVER peek at
 * unconsented colleagues, `OwnerOnly` calendars, or private event titles.
 */
@RegisterClass(BaseAction, 'FindUnifiedAvailabilityAction')
export class FindUnifiedAvailabilityAction extends BaseSchedulingAgentAction {
  protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    try {
      if (!params.ContextUser) {
        return { Success: false, ResultCode: 'MISSING_CONTEXT_USER', Message: 'ContextUser is required for unified availability queries.' };
      }
      const startStr = this.ReadStringParam(params, 'StartDate');
      const endStr = this.ReadStringParam(params, 'EndDate');
      if (!startStr || !endStr || !Number.isFinite(Date.parse(startStr)) || !Number.isFinite(Date.parse(endStr))) {
        return { Success: false, ResultCode: 'INVALID_PARAMETER', Message: 'Valid ISO-8601 StartDate and EndDate are required.' };
      }
      const targetUserIDs = this.ReadStringArrayParam(params, 'TargetUserIDs');
      const durationMinutes = this.ReadNumberParam(params, 'DurationMinutes', DEFAULT_SLOT_DURATION_MINUTES);
      const timeZone = this.ReadStringParam(params, 'TimeZone') ?? 'America/Chicago';

      const svc = new AvailabilityProjectionService(this.ResolveProvider(params));
      const result = await svc.QueryUnifiedAvailability({
        TargetUserIDs: targetUserIDs,
        RangeStart: new Date(startStr),
        RangeEnd: new Date(endStr),
        DurationMinutes: durationMinutes,
        TimeZone: timeZone,
        ContextUser: params.ContextUser,
      });

      if (!result.Success) {
        const isConsent = result.ErrorMessage?.includes('CONSENT_REQUIRED');
        return {
          Success: false,
          ResultCode: isConsent ? 'CONSENT_REQUIRED' : 'INVALID_PARAMETER',
          Message: result.ErrorMessage ?? 'Failed querying unified availability.',
        };
      }

      this.SetOutputParam(params, 'AvailableSlots', result.AvailableSlots);
      this.SetOutputParam(params, 'BusyWindows', result.Blocks);
      this.SetOutputParam(params, 'HasUnverifiedSource', result.HasUnverifiedSource);
      return {
        Success: true,
        ResultCode: 'SUCCESS',
        Message: JSON.stringify({
          Audience: result.Audience,
          AvailableSlotCount: result.AvailableSlots.length,
          BusyWindowCount: result.Blocks.length,
          HasUnverifiedSource: result.HasUnverifiedSource,
          AvailableSlots: result.AvailableSlots,
          BusyWindows: result.Blocks,
        }),
      };
    } catch (error) {
      LogError(`FindUnifiedAvailabilityAction error: ${error}`);
      return { Success: false, ResultCode: 'UNEXPECTED_ERROR', Message: error instanceof Error ? error.message : String(error) };
    }
  }
}

/**
 * Governed AI Agent Action #2: `Find Mutual Meeting Times`
 * Computes ranked mutual meeting slots across 1+ consented internal participants + optional external attendees.
 */
@RegisterClass(BaseAction, 'FindMutualMeetingTimesAction')
export class FindMutualMeetingTimesAction extends BaseSchedulingAgentAction {
  protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    try {
      if (!params.ContextUser) {
        return { Success: false, ResultCode: 'MISSING_CONTEXT_USER', Message: 'ContextUser is required.' };
      }
      const participantIDs = this.ReadStringArrayParam(params, 'ParticipantUserIDs');
      const externalEmails = this.ReadStringArrayParam(params, 'ExternalEmails');
      const startStr = this.ReadStringParam(params, 'StartDate');
      const endStr = this.ReadStringParam(params, 'EndDate');
      if (participantIDs.length === 0 || !startStr || !endStr || !Number.isFinite(Date.parse(startStr)) || !Number.isFinite(Date.parse(endStr))) {
        return { Success: false, ResultCode: 'INVALID_PARAMETER', Message: 'ParticipantUserIDs, StartDate, and EndDate are required.' };
      }
      const durationMinutes = this.ReadNumberParam(params, 'DurationMinutes', DEFAULT_SLOT_DURATION_MINUTES);
      const bufferMinutes = this.ReadNumberParam(params, 'BufferMinutes', 0);
      const timeZone = this.ReadStringParam(params, 'TimeZone') ?? 'America/Chicago';

      const svc = new AvailabilityProjectionService(this.ResolveProvider(params));
      for (const uid of participantIDs) {
        const consented = await svc.HasActiveColleagueAvailabilityConsent(uid, params.ContextUser);
        if (!consented) {
          return {
            Success: false,
            ResultCode: 'CONSENT_REQUIRED',
            Message: `CONSENT_REQUIRED: Participant '${uid}' has not consented to share unified availability.`,
          };
        }
      }

      const rangeStart = new Date(startStr);
      const rangeEnd = new Date(endStr);
      if (!Number.isFinite(rangeStart.getTime()) || !Number.isFinite(rangeEnd.getTime()) || rangeEnd.getTime() <= rangeStart.getTime() || rangeEnd.getTime() - rangeStart.getTime() > MAX_ACTION_QUERY_DAYS * MS_PER_DAY) {
        return { Success: false, ResultCode: 'INVALID_PARAMETER', Message: `Date range must be valid and at most ${MAX_ACTION_QUERY_DAYS} days.` };
      }
      const hosts = [];
      for (const uid of participantIDs) {
        hosts.push(
          await svc.BuildHostAvailabilityFromProjection({
            UserID: uid,
            DisplayName: 'Participant',
            RangeStart: rangeStart,
            RangeEnd: rangeEnd,
            Audience: 'Colleague',
            ConsentStatus: 'Accepted',
            ConsentedPolicyRevision: 1,
            RequiredPolicyRevision: 1,
            FallbackTimeZone: timeZone,
            AllowLiveFreeBusyFallback: true,
            ContextUser: params.ContextUser,
          }),
        );
      }
      for (const extEmail of externalEmails) {
        hosts.push({
          UserID: `ext:${extEmail}`,
          DisplayName: extEmail,
          ConsentStatus: 'Accepted' as const,
          ConsentedPolicyRevision: 1,
          RequiredPolicyRevision: 1,
          Weight: 1,
          Priority: 999,
          RecentConfirmedCount: 0,
          ColdStartBaselineCount: 0,
          Schedule: { TimeZone: timeZone, WeeklyWindows: [] },
          BusyBlocks: [],
          ExistingBookings: [],
          IsExternal: true,
        });
      }

      const slots = ComputeMutualMeetingSlots({
        Hosts: hosts,
        RangeStartMs: rangeStart.getTime(),
        RangeEndMs: rangeEnd.getTime(),
        DurationMinutes: durationMinutes,
        StartIncrementMinutes: 15,
        BufferBeforeMinutes: bufferMinutes,
        BufferAfterMinutes: bufferMinutes,
        NowMs: Date.now(),
        MaxSlots: 15,
      });

      this.SetOutputParam(params, 'MutualSlots', slots);
      return {
        Success: true,
        ResultCode: 'SUCCESS',
        Message: JSON.stringify({ SlotCount: slots.length, MutualSlots: slots }),
      };
    } catch (error) {
      LogError(`FindMutualMeetingTimesAction error: ${error}`);
      return { Success: false, ResultCode: 'UNEXPECTED_ERROR', Message: error instanceof Error ? error.message : String(error) };
    }
  }
}

/**
 * Governed AI Agent Action #3: `Schedule Calendar Invite`
 * Atomically books and dispatches a calendar invite on behalf of `contextUser` using sorted host locks.
 */
@RegisterClass(BaseAction, 'ScheduleCalendarInviteAction')
export class ScheduleCalendarInviteAction extends BaseSchedulingAgentAction {
  public AdapterOverride?: ICalendarDispatchAdapter;

  protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    try {
      if (!params.ContextUser) {
        return { Success: false, ResultCode: 'MISSING_CONTEXT_USER', Message: 'ContextUser is required.' };
      }
      const title = this.ReadStringParam(params, 'Title');
      const startAt = this.ReadStringParam(params, 'StartAt');
      const inviteeName = this.ReadStringParam(params, 'InviteeName');
      const inviteeEmail = this.ReadStringParam(params, 'InviteeEmail');
      const durationMinutes = this.ReadNumberParam(params, 'DurationMinutes', DEFAULT_SLOT_DURATION_MINUTES);
      if (!title || !startAt || !inviteeName || !inviteeEmail) {
        return { Success: false, ResultCode: 'INVALID_PARAMETER', Message: 'Title, StartAt, InviteeName, and InviteeEmail are required.' };
      }

      const txSvc = new BookingTransactionService(this.ResolveProvider(params), this.AdapterOverride);
      const locationMode = (this.ReadStringParam(params, 'LocationMode') ?? 'AutoConference') as MJSchedulingEventTypeEntity['LocationMode'];
      const result = await txSvc.DispatchDirectBooking(
        {
          Title: title,
          StartAtIso: startAt,
          DurationMinutes: durationMinutes,
          InviteeName: inviteeName,
          InviteeEmail: inviteeEmail,
          AnchorTimeZone: this.ReadStringParam(params, 'TimeZone') ?? 'America/Chicago',
          AdditionalHostUserIDs: this.ReadStringArrayParam(params, 'AdditionalHostUserIDs'),
          WriteAvailabilityAccountID: this.ReadStringParam(params, 'WriteAvailabilityAccountID') ?? null,
          LocationMode: locationMode,
          Origin: 'AgentAction',
          OperationKey: this.ReadStringParam(params, 'OperationKey'),
        },
        params.ContextUser,
      );

      if (!result.Success) {
        const isConsent = result.ErrorMessage?.includes('CONSENT_REQUIRED');
        return {
          Success: false,
          ResultCode: isConsent ? 'CONSENT_REQUIRED' : 'SLOT_CONFLICT',
          Message: result.ErrorMessage ?? 'Unable to schedule calendar invite.',
        };
      }

      this.SetOutputParam(params, 'BookingID', result.BookingID);
      this.SetOutputParam(params, 'ExternalEventID', result.ExternalEventID);
      this.SetOutputParam(params, 'ConferenceURL', result.ConferenceURL);
      this.SetOutputParam(params, 'Status', result.Status);
      return {
        Success: true,
        ResultCode: 'SUCCESS',
        Message: JSON.stringify(result),
      };
    } catch (error) {
      LogError(`ScheduleCalendarInviteAction error: ${error}`);
      return { Success: false, ResultCode: 'UNEXPECTED_ERROR', Message: error instanceof Error ? error.message : String(error) };
    }
  }
}

/**
 * Governed AI Agent Action #4: `Reschedule or Cancel Booking`
 * Safely updates or cancels an existing booking on behalf of `contextUser`,
 * excluding the booking's own event ID from conflict checks on reschedule.
 */
@RegisterClass(BaseAction, 'RescheduleOrCancelBookingAction')
export class RescheduleOrCancelBookingAction extends BaseSchedulingAgentAction {
  public AdapterOverride?: ICalendarDispatchAdapter;

  protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    try {
      if (!params.ContextUser) {
        return { Success: false, ResultCode: 'MISSING_CONTEXT_USER', Message: 'ContextUser is required.' };
      }
      const bookingID = this.ReadStringParam(params, 'BookingID');
      const opRaw = this.ReadStringParam(params, 'Operation');
      if (!bookingID || (opRaw !== 'Reschedule' && opRaw !== 'Cancel' && opRaw !== 'Approve')) {
        return { Success: false, ResultCode: 'INVALID_PARAMETER', Message: 'BookingID and Operation (Reschedule, Cancel, or Approve) are required.' };
      }
      const newStartAt = this.ReadStringParam(params, 'NewStartAt');
      if (opRaw === 'Reschedule' && !newStartAt) {
        return { Success: false, ResultCode: 'INVALID_PARAMETER', Message: 'NewStartAt is required for Reschedule.' };
      }

      const txSvc = new BookingTransactionService(this.ResolveProvider(params), this.AdapterOverride);
      const newDurRaw = this.ReadStringParam(params, 'NewDurationMinutes');
      const result =
        opRaw === 'Approve'
          ? await txSvc.ApprovePendingBooking(bookingID, params.ContextUser)
          : await txSvc.RescheduleOrCancelBooking({
              BookingID: bookingID,
              Operation: opRaw,
              NewStartAtIso: newStartAt,
              NewDurationMinutes: newDurRaw ? Number(newDurRaw) : undefined,
              Reason: this.ReadStringParam(params, 'Reason'),
              ContextUser: params.ContextUser,
            });

      if (!result.Success) {
        return {
          Success: false,
          ResultCode: result.ErrorCode === 'NOT_FOUND' ? 'NOT_FOUND' : result.ErrorCode === 'SLOT_CONFLICT' ? 'SLOT_CONFLICT' : 'NOT_FOUND',
          Message: result.ErrorMessage ?? 'Unable to update booking.',
        };
      }

      this.SetOutputParam(params, 'UpdatedBookingID', result.BookingID);
      this.SetOutputParam(params, 'Status', result.Status);
      this.SetOutputParam(params, 'Revision', result.Revision);
      const { RescheduleToken: _rt, CancelToken: _ct, NeutralIcs: _ics, ...safeSummary } = result;
      return {
        Success: true,
        ResultCode: 'SUCCESS',
        Message: JSON.stringify(safeSummary),
      };
    } catch (error) {
      LogError(`RescheduleOrCancelBookingAction error: ${error}`);
      return { Success: false, ResultCode: 'UNEXPECTED_ERROR', Message: error instanceof Error ? error.message : String(error) };
    }
  }
}
