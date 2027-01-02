import {
  BaseRemotableOperation,
  IsAnonymousUserIdentity,
  IsOwnerOrSystemUser,
  IsScopeLimitedBulkEditPrincipal,
  RunView,
  WellKnownUserSource,
  type IMetadataProvider,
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
  type MJUserConnectedAccountEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { AvailabilityProjectionService } from './availability-projection.service.js';
import { BookingTransactionService } from './booking-transaction.service.js';
import { DetectSchedulingCalendarProviderKey } from './connected-calendar-availability.js';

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

    const svc = new AvailabilityProjectionService(provider);
    const initialAccounts = await svc.EnsureConnectedCalendarAccountsForUser(contextUser.ID, contextUser, {
      PersistNewAccounts: true,
    });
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

    const refreshedAccounts = await svc.EnsureConnectedCalendarAccountsForUser(contextUser.ID, contextUser, {
      PersistNewAccounts: false,
    });
    const accounts = refreshedAccounts.length > 0 ? refreshedAccounts : initialAccounts;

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

type SaveCalendarAvailabilityAccountRequest = InboxSaveCalendarAvailabilityAccountInput & {
  UserConnectedAccountID?: string | null;
};

type ConnectedAccountVerificationRow = Pick<
  MJUserConnectedAccountEntity,
  'ID' | 'UserID' | 'Status' | 'ExternalEmail' | 'TypeID' | 'Type' | 'Label' | 'DisplayName'
>;

async function resolveVerifiedConnectedAccountForCalendarSave(params: {
  Provider: IMetadataProvider;
  OwnerUserID: string;
  QueryUser: UserInfo;
  Input: SaveCalendarAvailabilityAccountRequest;
  ExistingConnectedAccountID: string | null;
}): Promise<
  | { Verified: true; ConnectedAccountID: string; VerifiedEmail: string }
  | { Verified: false; ErrorMessage: string }
> {
  const { Provider, OwnerUserID, QueryUser, Input, ExistingConnectedAccountID } = params;
  if (Input.UserConnectedAccountID !== undefined && !Input.UserConnectedAccountID?.trim()) {
    return {
      Verified: false,
      ErrorMessage: 'External calendar availability accounts require a verified UserConnectedAccountID.',
    };
  }
  if (Input.ProviderKey !== 'MSGraph' && Input.ProviderKey !== 'Google') {
    return {
      Verified: false,
      ErrorMessage: `External calendar provider '${Input.ProviderKey}' requires a verified delegated OAuth calendar provider ('MSGraph' or 'Google').`,
    };
  }
  if (typeof (Provider as { RunView?: unknown }).RunView !== 'function') {
    return {
      Verified: false,
      ErrorMessage: 'A verified connected calendar account owned by the calendar owner is required.',
    };
  }
  const rv = RunView.FromMetadataProvider(Provider);
  const requestedUcaId = Input.UserConnectedAccountID?.trim() || ExistingConnectedAccountID?.trim() || '';
  const ownerIdEscaped = EscapeSQLString(OwnerUserID);

  const ucaRes = await rv.RunView<ConnectedAccountVerificationRow>(
    {
      EntityName: 'MJ: User Connected Accounts',
      Fields: ['ID', 'UserID', 'Status', 'ExternalEmail', 'TypeID', 'Type', 'Label', 'DisplayName'],
      ExtraFilter: requestedUcaId
        ? `ID='${EscapeSQLString(requestedUcaId)}' AND UserID='${ownerIdEscaped}' AND Status='Connected'`
        : `UserID='${ownerIdEscaped}' AND Status='Connected'`,
      BypassCache: true,
      ResultType: 'simple',
    },
    QueryUser,
  );
  if (!ucaRes.Success) {
    return {
      Verified: false,
      ErrorMessage: 'Unable to verify connected calendar account ownership.',
    };
  }

  const ownedConnected = (ucaRes.Results ?? []).filter(
    (row) =>
      Boolean(row.ID) &&
      Boolean(row.UserID && UUIDsEqual(row.UserID, OwnerUserID)) &&
      row.Status === 'Connected' &&
      Boolean(row.ExternalEmail?.trim()),
  );

  let matched: ConnectedAccountVerificationRow | undefined;
  const suppliedIdentifier = Input.AccountIdentifier?.trim() ?? '';
  if (requestedUcaId) {
    matched = ownedConnected.find((row) => UUIDsEqual(row.ID, requestedUcaId));
  } else if (suppliedIdentifier) {
    const suppliedLower = suppliedIdentifier.toLowerCase();
    matched = ownedConnected.find((row) => row.ExternalEmail?.trim().toLowerCase() === suppliedLower);
  }

  if (!matched || !matched.ExternalEmail?.trim()) {
    return {
      Verified: false,
      ErrorMessage: 'External calendar availability accounts must link to an active verified UserConnectedAccount owned by the calendar owner.',
    };
  }

  const verifiedEmail = matched.ExternalEmail.trim();
  if (suppliedIdentifier && suppliedIdentifier.toLowerCase() !== verifiedEmail.toLowerCase()) {
    return {
      Verified: false,
      ErrorMessage: 'AccountIdentifier must match the verified connected account email.',
    };
  }

  // Enforce provider-key compatibility against the connected account's type hints when present.
  const typeHintParts = [matched.Type ?? '', matched.Label ?? '', matched.DisplayName ?? ''];
  if (matched.TypeID) {
    const typeRes = await rv.RunView<{ ID: string; Code?: string | null; Name?: string | null }>(
      {
        EntityName: 'MJ: User Connected Account Types',
        Fields: ['ID', 'Code', 'Name'],
        ExtraFilter: `ID='${EscapeSQLString(matched.TypeID)}'`,
        MaxRows: 1,
        ResultType: 'simple',
      },
      QueryUser,
    );
    const typeRow = typeRes.Success ? typeRes.Results?.[0] : undefined;
    if (typeRow) {
      typeHintParts.unshift(typeRow.Code ?? '', typeRow.Name ?? '');
    }
  }
  const detectedKey = DetectSchedulingCalendarProviderKey(typeHintParts.filter(Boolean).join(' '), false);
  // P2-10: Fail closed whenever the connected account's provider cannot be positively identified
  // as a supported calendar provider matching Input.ProviderKey.
  if (!detectedKey || detectedKey !== Input.ProviderKey) {
    return {
      Verified: false,
      ErrorMessage: 'Connected account provider does not match the requested calendar provider.',
    };
  }

  return {
    Verified: true,
    ConnectedAccountID: matched.ID,
    VerifiedEmail: verifiedEmail,
  };
}

@RegisterClass(BaseRemotableOperation, 'Inbox.SaveCalendarAvailabilityAccount')
export class InboxSaveCalendarAvailabilityAccountServerOperation extends InboxSaveCalendarAvailabilityAccountOperation {
  /**
   * Any signed-in, non-anonymous, non-scope-limited user may run this operation. Entity
   * permissions on `MJ: Calendar Availability Accounts` are deliberately not consulted: the
   * entity grants ordinary users no direct access because this operation is the supported way
   * to create or edit an account. Ownership of an existing account and connected-account
   * identity binding (F-04) are enforced in {@link InternalExecute}.
   */
  protected override async Authorize(
    _input: InboxSaveCalendarAvailabilityAccountInput,
    user: UserInfo,
  ): Promise<boolean> {
    return Boolean(user && user.ID && user.IsActive !== false && !IsAnonymousUserIdentity(user) && !IsScopeLimitedBulkEditPrincipal(user));
  }

  protected async InternalExecute(
    input: InboxSaveCalendarAvailabilityAccountInput,
    provider: IMetadataProvider,
    contextUser: UserInfo,
  ): Promise<InboxSaveCalendarAvailabilityAccountOutput> {
    const extInput = input as SaveCalendarAvailabilityAccountRequest;
    const isAdmin = IsOwnerOrSystemUser(contextUser);
    const writeUser = await resolveServerPrincipal(provider, contextUser);
    const acct = await provider.GetEntityObject<MJCalendarAvailabilityAccountEntity>(
      'MJ: Calendar Availability Accounts',
      writeUser,
    );
    if (extInput.ID) {
      const loaded = await acct.Load(extInput.ID);
      if (!loaded) {
        return { Success: false, ErrorMessage: 'Calendar availability account does not exist or you do not have access to it.' };
      }
      if (!isAdmin && !UUIDsEqual(acct.OwnerUserID, contextUser.ID)) {
        return { Success: false, ErrorMessage: 'Calendar availability account does not exist or you do not have access to it.' };
      }
    } else {
      acct.OwnerUserID = contextUser.ID;
    }

    if (extInput.ProviderKey === 'LocalJson') {
      if (!isAdmin) {
        return { Success: false, ErrorMessage: "Provider 'LocalJson' requires administrator privileges." };
      }
      const localIdentifier = extInput.AccountIdentifier?.trim() ?? '';
      if (!localIdentifier) {
        return { Success: false, ErrorMessage: 'LocalJson calendar account is missing AccountIdentifier.' };
      }
      if (extInput.UserConnectedAccountID !== undefined) {
        acct.UserConnectedAccountID = extInput.UserConnectedAccountID ?? null;
      }
      acct.AccountIdentifier = localIdentifier;
    } else {
      // Security (F-04): Every external Calendar Availability Account (including Owner/System/Admin)
      // MUST link to a verified active UserConnectedAccount owned by acct.OwnerUserID, and
      // AccountIdentifier is derived exclusively from uca.ExternalEmail so every saved external
      // calendar is dispatchable by live-scheduling-adapters.ts without ambient org credentials.
      const ownerUserId = acct.OwnerUserID?.trim() ?? '';
      if (!ownerUserId) {
        return { Success: false, ErrorMessage: 'Calendar availability account is missing OwnerUserID.' };
      }
      const verified = await resolveVerifiedConnectedAccountForCalendarSave({
        Provider: provider,
        OwnerUserID: ownerUserId,
        QueryUser: writeUser,
        Input: extInput,
        ExistingConnectedAccountID: extInput.ID ? (acct.UserConnectedAccountID ?? null) : null,
      });
      if ('ErrorMessage' in verified) {
        return { Success: false, ErrorMessage: verified.ErrorMessage };
      }
      acct.UserConnectedAccountID = verified.ConnectedAccountID;
      acct.AccountIdentifier = verified.VerifiedEmail;
    }

    acct.ProviderKey = extInput.ProviderKey;
    acct.CalendarID = extInput.CalendarID ?? 'primary';
    acct.DisplayName = extInput.DisplayName;
    acct.IncludeInFreeBusy = extInput.IncludeInFreeBusy;
    acct.AvailabilityScope = extInput.AvailabilityScope;
    acct.ConflictCheckOnly = Boolean(extInput.ConflictCheckOnly);
    acct.IsDefaultWriteTarget = acct.ConflictCheckOnly ? false : Boolean(extInput.IsDefaultWriteTarget);
    acct.BlockTentative = extInput.BlockTentative ?? true;
    acct.ShadowSyncConfigJSON = extInput.ShadowSyncConfigJSON ?? null;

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
