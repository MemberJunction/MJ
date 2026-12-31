import {
  BaseRemotableOperation,
  IsAnonymousUserIdentity,
  IsOwnerOrSystemUser,
  IsScopeLimitedBulkEditPrincipal,
  WellKnownUserSource,
  RunView,
  type IMetadataProvider,
  type RemoteOpServerContext,
  type UserInfo,
} from '@memberjunction/core';
import {
  InboxApprovePendingBookingOperation,
  InboxDispatchTeamBookingOperation,
  InboxFindMutualMeetingTimesOperation,
  InboxGetUnifiedAvailabilityOperation,
  InboxRespondHostPoolConsentOperation,
  InboxSaveCalendarAvailabilityAccountOperation,
  type InboxApprovePendingBookingInput,
  type InboxApprovePendingBookingOutput,
  type InboxDispatchTeamBookingInput,
  type InboxDispatchTeamBookingOutput,
  type InboxFindMutualMeetingTimesInput,
  type InboxFindMutualMeetingTimesOutput,
  type InboxGetUnifiedAvailabilityInput,
  type InboxGetUnifiedAvailabilityOutput,
  type InboxRespondHostPoolConsentInput,
  type InboxRespondHostPoolConsentOutput,
  type InboxSaveCalendarAvailabilityAccountInput,
  type InboxSaveCalendarAvailabilityAccountOutput,
  type MJCalendarAvailabilityAccountEntity,
  type MJSchedulingEventTypeEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { AvailabilityProjectionService } from './availability-projection.service.js';
import { BookingTransactionService } from './booking-transaction.service.js';

async function resolveServerPrincipal(provider: IMetadataProvider, callerUser: UserInfo): Promise<UserInfo> {
  try {
    const sys = await WellKnownUserSource.Instance.GetSystemUser(provider);
    if (sys) {
      return sys;
    }
  } catch {
    // Fallback for unit harnesses without seeded system user
  }
  return callerUser;
}

@RegisterClass(BaseRemotableOperation, 'Inbox.GetUnifiedAvailability')
export class InboxGetUnifiedAvailabilityServerOperation extends InboxGetUnifiedAvailabilityOperation {
  protected async InternalExecute(
    input: InboxGetUnifiedAvailabilityInput,
    provider: IMetadataProvider,
    contextUser: UserInfo,
  ): Promise<InboxGetUnifiedAvailabilityOutput> {
    const tz = input.TimeZone ?? 'America/Chicago';
    const perspective = input.Perspective ?? 'Owner';
    const duration = input.DurationMinutes ?? 45;
    const rangeStart = new Date(`${input.DateIso}T00:00:00Z`);
    const rangeEnd = new Date(rangeStart.getTime() + 36 * 60 * 60 * 1000);

    const readUser = await resolveServerPrincipal(provider, contextUser);
    const rv = RunView.FromMetadataProvider(provider);
    const acctsRes = await rv.RunView<MJCalendarAvailabilityAccountEntity>(
      {
        EntityName: 'MJ: Calendar Availability Accounts',
        ExtraFilter: `OwnerUserID='${EscapeSQLString(contextUser.ID)}' AND Status='Active'`,
        OrderBy: 'IsDefaultWriteTarget DESC, DisplayName ASC',
        ResultType: 'entity_object',
        BypassCache: true,
      },
      readUser,
    );
    const accounts = acctsRes.Success ? acctsRes.Results : [];

    const svc = new AvailabilityProjectionService(provider);
    const avail = await svc.QueryUnifiedAvailability({
      TargetUserIDs: input.ParticipantUserIDs ?? [contextUser.ID],
      RangeStart: rangeStart,
      RangeEnd: rangeEnd,
      DurationMinutes: duration,
      TimeZone: tz,
      ForceColleagueProjection: perspective === 'Colleague',
      ContextUser: contextUser,
    });

    if (!avail.Success) {
      return {
        Success: false,
        ErrorMessage: avail.ErrorMessage,
        DateIso: input.DateIso,
        TimeZone: tz,
        Perspective: perspective,
        Accounts: [],
        BusyBlocks: [],
        RecommendedSlots: [],
      };
    }

    return {
      Success: true,
      DateIso: input.DateIso,
      TimeZone: tz,
      Perspective: perspective,
      Accounts: accounts.map((a) => ({
        ID: a.ID,
        ProviderKey: a.ProviderKey,
        AccountIdentifier: a.AccountIdentifier,
        CalendarID: a.CalendarID,
        DisplayName: a.DisplayName,
        IncludeInFreeBusy: a.IncludeInFreeBusy,
        AvailabilityScope: a.AvailabilityScope,
        ConflictCheckOnly: a.ConflictCheckOnly,
        IsDefaultWriteTarget: a.IsDefaultWriteTarget,
        HealthStatus: a.HealthStatus,
        LastSyncedAtIso: a.LastSyncedAt ? a.LastSyncedAt.toISOString() : null,
      })),
      BusyBlocks: avail.Blocks,
      RecommendedSlots: avail.AvailableSlots.slice(0, 6).map((s) => ({
        StartIso: s.StartIso,
        EndIso: s.EndIso,
        DurationMinutes: s.DurationMinutes,
        Score: s.Score,
        Label: s.Label,
        Note: s.Note,
      })),
    };
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.FindMutualMeetingTimes')
export class InboxFindMutualMeetingTimesServerOperation extends InboxFindMutualMeetingTimesOperation {
  protected async InternalExecute(
    input: InboxFindMutualMeetingTimesInput,
    provider: IMetadataProvider,
    contextUser: UserInfo,
  ): Promise<InboxFindMutualMeetingTimesOutput> {
    const svc = new AvailabilityProjectionService(provider);
    const result = await svc.QueryUnifiedAvailability({
      TargetUserIDs: input.ParticipantUserIDs,
      RangeStart: new Date(input.StartIso),
      RangeEnd: new Date(input.EndIso),
      DurationMinutes: input.DurationMinutes,
      TimeZone: input.TimeZone ?? 'America/Chicago',
      ContextUser: contextUser,
    });
    if (!result.Success) {
      return { Success: false, ErrorMessage: result.ErrorMessage, Slots: [] };
    }
    return {
      Success: true,
      Slots: result.AvailableSlots.map((s) => ({
        StartIso: s.StartIso,
        EndIso: s.EndIso,
        DurationMinutes: s.DurationMinutes,
        Score: s.Score,
        Label: s.Label,
        Note: s.Note,
        EligibleHostUserIDs: s.EligibleHostUserIDs,
      })),
    };
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.DispatchTeamBooking')
export class InboxDispatchTeamBookingServerOperation extends InboxDispatchTeamBookingOperation {
  protected override async Authorize(
    _input: InboxDispatchTeamBookingInput,
    user: UserInfo,
  ): Promise<boolean> {
    return Boolean(user && user.ID && user.IsActive !== false && !IsAnonymousUserIdentity(user) && !IsScopeLimitedBulkEditPrincipal(user));
  }

  protected async InternalExecute(
    input: InboxDispatchTeamBookingInput,
    provider: IMetadataProvider,
    contextUser: UserInfo,
  ): Promise<InboxDispatchTeamBookingOutput> {
    if (input.WriteAvailabilityAccountID && !IsOwnerOrSystemUser(contextUser)) {
      const writeUser = await resolveServerPrincipal(provider, contextUser);
      const acct = await provider.GetEntityObject<MJCalendarAvailabilityAccountEntity>(
        'MJ: Calendar Availability Accounts',
        writeUser,
      );
      if (!(await acct.Load(input.WriteAvailabilityAccountID)) || !UUIDsEqual(acct.OwnerUserID, contextUser.ID)) {
        return { Success: false, ErrorMessage: 'Calendar availability account does not exist or you do not have access to it.' };
      }
    }
    const txSvc = new BookingTransactionService(provider);
    const res = await txSvc.DispatchDirectBooking(
      {
        Title: input.Title,
        StartAtIso: input.StartIso,
        DurationMinutes: input.DurationMinutes,
        InviteeName: input.InviteeName,
        InviteeEmail: input.InviteeEmail,
        AnchorTimeZone: input.TimeZone ?? 'America/Chicago',
        AdditionalHostUserIDs: input.HostUserIDs,
        WriteAvailabilityAccountID: input.WriteAvailabilityAccountID ?? null,
        LocationMode: (input.LocationMode ?? 'AutoConference') as MJSchedulingEventTypeEntity['LocationMode'],
        Origin: 'InboxScheduler',
        OperationKey: input.OperationKey,
      },
      contextUser,
    );
    return {
      Success: res.Success,
      ErrorMessage: res.ErrorMessage,
      BookingID: res.BookingID,
      ExternalEventID: res.ExternalEventID,
      ConferenceURL: res.ConferenceURL,
      Status: res.Status,
      Revision: res.Revision,
    };
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.SaveCalendarAvailabilityAccount')
export class InboxSaveCalendarAvailabilityAccountServerOperation extends InboxSaveCalendarAvailabilityAccountOperation {
  protected override async Authorize(
    _input: InboxSaveCalendarAvailabilityAccountInput,
    user: UserInfo,
    context?: RemoteOpServerContext,
  ): Promise<boolean> {
    if (!user || !user.ID || user.IsActive === false || IsAnonymousUserIdentity(user) || IsScopeLimitedBulkEditPrincipal(user)) {
      return false;
    }
    if (IsOwnerOrSystemUser(user)) {
      return true;
    }
    const entity = context?.provider?.EntityByName('MJ: Calendar Availability Accounts');
    return entity ? entity.GetUserPermisions(user).CanRead : true;
  }

  protected async InternalExecute(
    input: InboxSaveCalendarAvailabilityAccountInput,
    provider: IMetadataProvider,
    contextUser: UserInfo,
  ): Promise<InboxSaveCalendarAvailabilityAccountOutput> {
    const writeUser = await resolveServerPrincipal(provider, contextUser);
    const acct = await provider.GetEntityObject<MJCalendarAvailabilityAccountEntity>(
      'MJ: Calendar Availability Accounts',
      writeUser,
    );
    if (input.ID) {
      const loaded = await acct.Load(input.ID);
      if (!loaded) {
        return { Success: false, ErrorMessage: 'Calendar availability account does not exist or you do not have access to it.' };
      }
      if (!IsOwnerOrSystemUser(contextUser) && !UUIDsEqual(acct.OwnerUserID, contextUser.ID)) {
        return { Success: false, ErrorMessage: 'Calendar availability account does not exist or you do not have access to it.' };
      }
    } else {
      acct.OwnerUserID = contextUser.ID;
    }

    acct.ProviderKey = input.ProviderKey;
    acct.AccountIdentifier = input.AccountIdentifier;
    acct.CalendarID = input.CalendarID ?? 'primary';
    acct.DisplayName = input.DisplayName;
    acct.IncludeInFreeBusy = input.IncludeInFreeBusy;
    acct.AvailabilityScope = input.AvailabilityScope;
    acct.ConflictCheckOnly = Boolean(input.ConflictCheckOnly);
    acct.IsDefaultWriteTarget = acct.ConflictCheckOnly ? false : Boolean(input.IsDefaultWriteTarget);
    acct.BlockTentative = input.BlockTentative ?? true;
    acct.ShadowSyncConfigJSON = input.ShadowSyncConfigJSON ?? null;

    const saved = await acct.Save();
    if (!saved) {
      return { Success: false, ErrorMessage: acct.LatestResult?.CompleteMessage ?? 'Failed saving calendar availability account.' };
    }
    return { Success: true, AccountID: acct.ID };
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.RespondHostPoolConsent')
export class InboxRespondHostPoolConsentServerOperation extends InboxRespondHostPoolConsentOperation {
  protected async InternalExecute(
    input: InboxRespondHostPoolConsentInput,
    provider: IMetadataProvider,
    contextUser: UserInfo,
  ): Promise<InboxRespondHostPoolConsentOutput> {
    const txSvc = new BookingTransactionService(provider);
    return txSvc.RespondHostPoolConsent(input.HostPoolID, input.Decision, contextUser);
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.ApprovePendingBooking')
export class InboxApprovePendingBookingServerOperation extends InboxApprovePendingBookingOperation {
  protected async InternalExecute(
    input: InboxApprovePendingBookingInput,
    provider: IMetadataProvider,
    contextUser: UserInfo,
  ): Promise<InboxApprovePendingBookingOutput> {
    const txSvc = new BookingTransactionService(provider);
    const res = await txSvc.ApprovePendingBooking(input.BookingID, contextUser, input.ManageBaseUrl);
    return {
      Success: res.Success,
      ErrorCode: res.ErrorCode,
      ErrorMessage: res.ErrorMessage,
      BookingID: res.BookingID,
      Status: res.Status,
      Revision: res.Revision,
      ExternalEventID: res.ExternalEventID,
      ConferenceURL: res.ConferenceURL,
    };
  }
}
