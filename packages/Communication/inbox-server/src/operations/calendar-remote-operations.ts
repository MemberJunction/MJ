import { RegisterClass } from '@memberjunction/global';
import {
  BaseRemotableOperation,
  type IMetadataProvider,
  type UserInfo,
} from '@memberjunction/core';
import type { CalendarEventDraftInput } from '@memberjunction/calendar-core';
import {
  GetSharedInboxCalendarService,
  type CalendarAttachEventOutput,
  type CalendarAttachEventToRecordInput,
  type CalendarCancelEventInput,
  type CalendarGetEventDossierInput,
  type CalendarGetEventDossierOutput,
  type CalendarGetFreeBusyInput,
  type CalendarGetFreeBusyOutput,
  type CalendarListEventsInput,
  type CalendarListEventsOutput,
  type CalendarListSourcesOutput,
  type CalendarMutationOutput,
  type CalendarRespondToEventInput,
  type CalendarSuggestTimesInput,
  type CalendarSuggestTimesOutput,
  type InboxCheckInviteConflictsInput,
  type InboxCheckInviteConflictsOutput,
} from '../engine/inbox-calendar-service.js';

export interface CalendarListSourcesInput {
  /** Optional flag to refresh provider calendar discovery. */
  Refresh?: boolean;
}

@RegisterClass(BaseRemotableOperation, 'Calendar.ListSources')
export class CalendarListSourcesServerOperation extends BaseRemotableOperation<
  CalendarListSourcesInput,
  CalendarListSourcesOutput
> {
  public readonly OperationKey = 'Calendar.ListSources';

  protected override async InternalExecute(
    _input: CalendarListSourcesInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<CalendarListSourcesOutput> {
    return GetSharedInboxCalendarService().ListSources(provider, user);
  }
}

@RegisterClass(BaseRemotableOperation, 'Calendar.ListEvents')
export class CalendarListEventsServerOperation extends BaseRemotableOperation<
  CalendarListEventsInput,
  CalendarListEventsOutput
> {
  public readonly OperationKey = 'Calendar.ListEvents';

  protected override async InternalExecute(
    input: CalendarListEventsInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<CalendarListEventsOutput> {
    return GetSharedInboxCalendarService().ListEvents(provider, user, input);
  }
}

@RegisterClass(BaseRemotableOperation, 'Calendar.GetEventDossier')
export class CalendarGetEventDossierServerOperation extends BaseRemotableOperation<
  CalendarGetEventDossierInput,
  CalendarGetEventDossierOutput
> {
  public readonly OperationKey = 'Calendar.GetEventDossier';

  protected override async InternalExecute(
    input: CalendarGetEventDossierInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<CalendarGetEventDossierOutput> {
    return GetSharedInboxCalendarService().GetEventDossier(provider, user, input);
  }
}

@RegisterClass(BaseRemotableOperation, 'Calendar.GetFreeBusy')
export class CalendarGetFreeBusyServerOperation extends BaseRemotableOperation<
  CalendarGetFreeBusyInput,
  CalendarGetFreeBusyOutput
> {
  public readonly OperationKey = 'Calendar.GetFreeBusy';

  protected override async InternalExecute(
    input: CalendarGetFreeBusyInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<CalendarGetFreeBusyOutput> {
    return GetSharedInboxCalendarService().GetFreeBusy(provider, user, input);
  }
}

@RegisterClass(BaseRemotableOperation, 'Calendar.SuggestTimes')
export class CalendarSuggestTimesServerOperation extends BaseRemotableOperation<
  CalendarSuggestTimesInput,
  CalendarSuggestTimesOutput
> {
  public readonly OperationKey = 'Calendar.SuggestTimes';

  protected override async InternalExecute(
    input: CalendarSuggestTimesInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<CalendarSuggestTimesOutput> {
    return GetSharedInboxCalendarService().SuggestTimes(provider, user, input);
  }
}

@RegisterClass(BaseRemotableOperation, 'Calendar.CreateEvent')
export class CalendarCreateEventServerOperation extends BaseRemotableOperation<
  CalendarEventDraftInput,
  CalendarMutationOutput
> {
  public readonly OperationKey = 'Calendar.CreateEvent';

  protected override async InternalExecute(
    input: CalendarEventDraftInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<CalendarMutationOutput> {
    return GetSharedInboxCalendarService().CreateEvent(provider, user, input);
  }
}

@RegisterClass(BaseRemotableOperation, 'Calendar.UpdateEvent')
export class CalendarUpdateEventServerOperation extends BaseRemotableOperation<
  CalendarEventDraftInput,
  CalendarMutationOutput
> {
  public readonly OperationKey = 'Calendar.UpdateEvent';

  protected override async InternalExecute(
    input: CalendarEventDraftInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<CalendarMutationOutput> {
    return GetSharedInboxCalendarService().UpdateEvent(provider, user, input);
  }
}

@RegisterClass(BaseRemotableOperation, 'Calendar.CancelEvent')
export class CalendarCancelEventServerOperation extends BaseRemotableOperation<
  CalendarCancelEventInput,
  CalendarMutationOutput
> {
  public readonly OperationKey = 'Calendar.CancelEvent';

  protected override async InternalExecute(
    input: CalendarCancelEventInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<CalendarMutationOutput> {
    return GetSharedInboxCalendarService().CancelEvent(provider, user, input);
  }
}

@RegisterClass(BaseRemotableOperation, 'Calendar.RespondToEvent')
export class CalendarRespondToEventServerOperation extends BaseRemotableOperation<
  CalendarRespondToEventInput,
  CalendarMutationOutput
> {
  public readonly OperationKey = 'Calendar.RespondToEvent';

  protected override async InternalExecute(
    input: CalendarRespondToEventInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<CalendarMutationOutput> {
    return GetSharedInboxCalendarService().RespondToEvent(provider, user, input);
  }
}

@RegisterClass(BaseRemotableOperation, 'Calendar.AttachEventToRecord')
export class CalendarAttachEventToRecordServerOperation extends BaseRemotableOperation<
  CalendarAttachEventToRecordInput,
  CalendarAttachEventOutput
> {
  public readonly OperationKey = 'Calendar.AttachEventToRecord';

  protected override async InternalExecute(
    input: CalendarAttachEventToRecordInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<CalendarAttachEventOutput> {
    return GetSharedInboxCalendarService().AttachEventToRecord(provider, user, input);
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.CheckInviteConflicts')
export class InboxCheckInviteConflictsServerOperation extends BaseRemotableOperation<
  InboxCheckInviteConflictsInput,
  InboxCheckInviteConflictsOutput
> {
  public readonly OperationKey = 'Inbox.CheckInviteConflicts';

  protected override async InternalExecute(
    input: InboxCheckInviteConflictsInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxCheckInviteConflictsOutput> {
    return GetSharedInboxCalendarService().CheckInviteConflicts(provider, user, input);
  }
}

/** Tree-shaking anchor called from `LoadInboxServer()` to register all Calendar Remote Operations. */
export function LoadInboxCalendarOperations(): void {
  void CalendarListSourcesServerOperation;
  void CalendarListEventsServerOperation;
  void CalendarGetEventDossierServerOperation;
  void CalendarGetFreeBusyServerOperation;
  void CalendarSuggestTimesServerOperation;
  void CalendarCreateEventServerOperation;
  void CalendarUpdateEventServerOperation;
  void CalendarCancelEventServerOperation;
  void CalendarRespondToEventServerOperation;
  void CalendarAttachEventToRecordServerOperation;
  void InboxCheckInviteConflictsServerOperation;
}
