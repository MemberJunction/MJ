/**
 * Canonical L0 cancelable Before/After event args classes for the Unified Inbox stack.
 * Follows MemberJunction's synchronous `Before*` veto + `After*` notification contract.
 */

import type {
  InboxAttachSubmission,
  InboxComposeSubmission,
  InboxDraftRequestModel,
  InboxDraftResultModel,
  InboxGovernancePolicyModel,
  InboxLinkFeedbackKind,
  InboxReplySubmission,
  InboxRuleModel,
  InboxSendResultModel,
  InboxThreadActionKind,
  InboxViewKey,
} from '../types/inbox-models.js';
import type {
  InboxBulkActionExecutionResult,
  InboxBulkActionKind,
} from '../engines/multi-select.engine.js';

/** Base cancelable event args class for all Inbox actions. */
export class CancellableInboxEventArgs {
  public Cancel = false;
  public CancelReason?: string;
}

/** Fired BEFORE selecting a thread; set `Cancel = true` to veto selection. */
export class BeforeThreadSelectEventArgs extends CancellableInboxEventArgs {
  constructor(
    public readonly ThreadID: string,
    public readonly PreviousThreadID: string | null,
  ) {
    super();
  }
}

/** Fired AFTER a thread is selected (not fired when canceled). */
export class AfterThreadSelectEventArgs {
  constructor(
    public readonly ThreadID: string,
    public readonly PreviousThreadID: string | null,
  ) {}
}

/** Fired BEFORE applying a thread action (Archive, MarkRead, Snooze, Star). */
export class BeforeThreadActionEventArgs extends CancellableInboxEventArgs {
  constructor(
    public readonly ThreadID: string,
    public readonly Action: InboxThreadActionKind,
    public readonly SnoozedUntil?: string | null,
  ) {
    super();
  }
}

/** Fired AFTER a thread action completes. */
export class AfterThreadActionEventArgs {
  constructor(
    public readonly ThreadID: string,
    public readonly Action: InboxThreadActionKind,
    public readonly Success: boolean,
    public readonly ErrorMessage?: string | null,
  ) {}
}

/** Fired BEFORE executing a bulk action across multiple selected threads; set `Cancel = true` to veto. */
export class BeforeBulkThreadActionEventArgs extends CancellableInboxEventArgs {
  constructor(
    public readonly ThreadIDs: ReadonlyArray<string>,
    public readonly Action: InboxBulkActionKind,
    public readonly SnoozedUntil?: string | null,
    public readonly Tag?: string | null,
  ) {
    super();
  }
}

/** Fired AFTER a bulk thread action completes across one or more threads (not fired when canceled). */
export class AfterBulkThreadActionEventArgs {
  constructor(
    public readonly ThreadIDs: ReadonlyArray<string>,
    public readonly Result: InboxBulkActionExecutionResult,
  ) {}
}

/** Informational event emitted whenever the thread list multi-selection changes. */
export class InboxMultiSelectChangedEventArgs {
  constructor(public readonly SelectedThreadIDs: ReadonlyArray<string>) {}
}

/** Fired BEFORE queuing a brand-new outbound Compose message. */
export class BeforeSendMessageEventArgs extends CancellableInboxEventArgs {
  constructor(public readonly Payload: InboxComposeSubmission) {
    super();
  }
}

/** Fired AFTER queuing a brand-new outbound Compose message. */
export class AfterSendMessageEventArgs {
  constructor(
    public readonly Payload: InboxComposeSubmission,
    public readonly Result: InboxSendResultModel,
  ) {}
}

/** Fired BEFORE queuing a Reply / Reply All / Forward. */
export class BeforeReplySendEventArgs extends CancellableInboxEventArgs {
  constructor(public readonly Payload: InboxReplySubmission) {
    super();
  }
}

/** Fired AFTER queuing a Reply / Reply All / Forward. */
export class AfterReplySendEventArgs {
  constructor(
    public readonly Payload: InboxReplySubmission,
    public readonly Result: InboxSendResultModel,
  ) {}
}

/** Fired BEFORE invoking user-requested `Draft Reply` inside the composer. */
export class BeforeDraftReplyEventArgs extends CancellableInboxEventArgs {
  constructor(public readonly Request: InboxDraftRequestModel) {
    super();
  }
}

/** Fired AFTER `Draft Reply` completes. */
export class AfterDraftReplyEventArgs {
  constructor(
    public readonly Request: InboxDraftRequestModel,
    public readonly Result: InboxDraftResultModel,
  ) {}
}

/** Fired BEFORE canceling a queued Server Undo Outbox message. */
export class BeforeCancelUndoOutboxEventArgs extends CancellableInboxEventArgs {
  constructor(public readonly MessageID: string) {
    super();
  }
}

/** Fired AFTER canceling a queued Server Undo Outbox message. */
export class AfterCancelUndoOutboxEventArgs {
  constructor(
    public readonly MessageID: string,
    public readonly Success: boolean,
  ) {}
}

/** Fired BEFORE attaching/promoting a thread to a business record. */
export class BeforeAttachToRecordEventArgs extends CancellableInboxEventArgs {
  constructor(public readonly Submission: InboxAttachSubmission) {
    super();
  }
}

/** Fired AFTER attaching/promoting a thread to a business record. */
export class AfterAttachToRecordEventArgs {
  constructor(
    public readonly Submission: InboxAttachSubmission,
    public readonly Success: boolean,
    public readonly ErrorMessage?: string | null,
  ) {}
}

/** Fired BEFORE submitting Confirm/Dismiss/Correct link feedback. */
export class BeforeLinkFeedbackEventArgs extends CancellableInboxEventArgs {
  constructor(
    public readonly LinkID: string,
    public readonly Feedback: InboxLinkFeedbackKind,
  ) {
    super();
  }
}

/** Fired AFTER submitting link feedback. */
export class AfterLinkFeedbackEventArgs {
  constructor(
    public readonly LinkID: string,
    public readonly Feedback: InboxLinkFeedbackKind,
    public readonly Success: boolean,
  ) {}
}

/** Fired BEFORE saving a deterministic T0 Inbox rule. */
export class BeforeRuleSaveEventArgs extends CancellableInboxEventArgs {
  constructor(public readonly Rule: InboxRuleModel) {
    super();
  }
}

/** Fired AFTER saving a deterministic T0 Inbox rule. */
export class AfterRuleSaveEventArgs {
  constructor(
    public readonly Rule: InboxRuleModel,
    public readonly Success: boolean,
  ) {}
}

/** Fired BEFORE saving user governance settings overrides. */
export class BeforeGovernanceSaveEventArgs extends CancellableInboxEventArgs {
  constructor(public readonly Patch: Partial<InboxGovernancePolicyModel>) {
    super();
  }
}

/** Fired AFTER saving user governance settings overrides. */
export class AfterGovernanceSaveEventArgs {
  constructor(
    public readonly Patch: Partial<InboxGovernancePolicyModel>,
    public readonly Success: boolean,
  ) {}
}

/** Intent-only event requesting the host to open a linked MJ entity record (L4A routes via NavigationService). */
export class RecordOpenRequestedEventArgs {
  constructor(
    public readonly EntityName: string,
    public readonly RecordID: string,
    public readonly EntityID?: string | null,
    public readonly OpenInNewTab: boolean = false,
  ) {}
}

/** Intent-only event requesting the host to navigate to `My Connected Accounts`. */
export class OpenConnectedAccountsRequestedEventArgs {
  constructor(public readonly Reason: 'EmptyOnboarding' | 'ChannelRegistry' | 'AccountReconnect') {}
}

/** Informational event emitted when navigation state changes (so L4A syncs `?view=&channel=&account=&thread=`). */
export class InboxViewStateChangedEventArgs {
  public readonly HasAttachmentsOnly?: boolean;
  public readonly AccountID?: string | null;
  constructor(
    public readonly View: InboxViewKey,
    public readonly ChannelID: string | null,
    public readonly SelectedThreadID: string | null,
    hasAttachmentsOnly = false,
    accountID: string | null = null,
  ) {
    this.HasAttachmentsOnly = hasAttachmentsOnly;
    this.AccountID = accountID;
  }
}
