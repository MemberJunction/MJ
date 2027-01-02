import { InboxServiceBackgroundSyncExecutor } from './engine/inbox-background-sync-executor.js';
// MemberJunction Unified Inbox v3 — Core Primitive Server Engine
// ZERO agent coupling: no imports of Chief of Staff or any specific agent.

export * from './crypto/inbox-crypto.js';
export * from './parsers/ics-parser.js';
export * from './parsers/outlook-meeting-parser.js';
export * from './governance/governance-policy-engine.js';
export * from './rules/deterministic-rule-engine.js';
export * from './promotion/promotion-service.js';
export * from './registries/base-agent-extension.js';
export * from './registries/inbox-agent-extension-registry.js';
export * from './registries/base-message-action.js';
export * from './registries/project-link-message-action.js';
export * from './registries/base-promotion-sink.js';
export * from './registries/inbox-promotion-sink-registry.js';
export * from './registries/base-entity-resolver.js';
export * from './registries/snooze-mirror-helpers.js';
export * from './registries/collaboration-scope-guard.js';
export * from './registries/base-channel-provider.js';
export * from './registries/inbox-email-branching.js';
export * from './registries/gmail-channel-provider.js';
export * from './registries/google-chat-channel-provider.js';
export * from './registries/slack-channel-provider.js';
export * from './registries/teams-channels-provider.js';
export * from './registries/local-json-multisource-helpers.js';
export * from './entities/inbox-server-scope.js';
export * from './entities/inbox-agent-binding-entity-guard.js';
export * from './entities/MJInboxAccountEntityServer.server.js';
export * from './entities/MJInboxRuleEntityServer.server.js';
export * from './entities/MJInboxMessageEntityServer.server.js';
export * from './entities/MJInboxEntityLinkEntityServer.server.js';
export * from './entities/MJInboxThreadEntityServer.server.js';
export * from './ai/inbox-decision-service.js';
export * from './ai/inbox-ai-service.js';
export * from './engine/inbox-agent-binding-gate.js';
export * from './engine/inbox-triage-workflow-helpers.js';
export * from './engine/inbox-triage-workflow-types.js';
export * from './engine/inbox-triage-workflow-runner.js';
export * from './front-door/front-door-context.js';
export * from './search/inbox-semantic-search.js';
export * from './engine/inbox-user-views.js';
export * from './engine/inbox-recipient-search.js';
export * from './engine/inbox-person-profile.js';
export * from './engine/inbox-account-sync-lease.js';
export * from './engine/inbox-background-sync-policy.js';
export * from './engine/inbox-service.js';
export * from './engine/inbox-background-sync-executor.js';
export * from './engine/inbox-calendar-service.js';
export * from './engine/inbox-outbox-dispatcher.js';
export * from './feed/notification-email-dedup.js';
export * from './feed/unified-feed-service.js';
export * from './diagnostics/inbox-deployment-preflight.js';
export * from './operations/inbox-remote-operations.js';
export * from './operations/calendar-remote-operations.js';
export * from './actions/inbox-actions.js';
export * from './actions/triage-workflow-actions.js';
export * from './graph/inbox-graph-contributor.js';
export * from './registries/semantic-span-types.js';
export * from './registries/semantic-span-entity-resolver.js';
export * from './registries/semantic-mention-recall.js';
export * from './ai/semantic-span-extraction.js';
export * from './ai/semantic-span-decision.js';
export * from './engine/inbox-semantic-link-service.js';
export * from './scheduling/index.js';

import { SemanticSpanEntityResolver } from './registries/semantic-span-entity-resolver.js';
import { LinkThreadToProjectMessageAction } from './registries/project-link-message-action.js';
import { LoadInboxCalendarOperations } from './operations/calendar-remote-operations.js';
import {
  FindMutualMeetingTimesAction,
  FindUnifiedAvailabilityAction,
  InboxDispatchTeamBookingServerOperation,
  InboxFindMutualMeetingTimesServerOperation,
  InboxGetUnifiedAvailabilityServerOperation,
  InboxRespondHostPoolConsentServerOperation,
  InboxSaveCalendarAvailabilityAccountServerOperation,
  RescheduleOrCancelBookingAction,
  ScheduleCalendarInviteAction,
} from './scheduling/index.js';
import { GoogleChatInboxProvider } from './registries/google-chat-channel-provider.js';
import { TeamsDelegatedChannelsInboxProvider } from './registries/teams-channels-provider.js';
import {
  GetSharedInboxService,
  InboxGetNotificationServerOperation,
  InboxGetViewCountsServerOperation,
  InboxListDeletedItemsServerOperation,
  InboxDeleteThreadServerOperation,
  InboxRestoreThreadServerOperation,
  InboxPermanentDeleteThreadServerOperation,
  InboxEmptyTrashServerOperation,
  InboxCheckAgentEmailAvailabilityServerOperation,
  InboxListDiscoverableChannelsServerOperation,
  InboxUpdateChannelSubscriptionServerOperation,
  InboxListFeedServerOperation,
  InboxPreviewNotificationEmailServerOperation,
  InboxSendTestNotificationEmailServerOperation,
  type InboxCheckAgentEmailAvailabilityInput,
  type InboxCheckAgentEmailAvailabilityOutput,
  InboxSearchRecipientsServerOperation,
  InboxGetPersonProfileServerOperation,
} from './operations/inbox-remote-operations.js';
import { NotificationEngine } from '@memberjunction/notifications';
import { RunView } from '@memberjunction/core';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import type { MJInboxAccountEntity } from '@memberjunction/core-entities';

import { RegisterInboxZeroBypassRlsGuard } from '@memberjunction/core-entities-server';
import { RegisterInboxAgentBindingEntityGuard } from './entities/inbox-agent-binding-entity-guard.js';
import { InboxGraphContributor, RegisterInboxGraphContributor } from './graph/inbox-graph-contributor.js';
import {
  ApplyInboxTriagePlanAction,
  AttachInboxMessageToRecordAction,
  CategorizeAndTagInboxThreadAction,
  DraftInboxReplyAction,
  ExecuteInboxProviderActionAction,
  ExplainInboxThreadTriageAction,
  GetInboxThreadAction,
  RollbackInboxTriagePlanAction,
  GetInboxBriefingSummaryAction,
  SearchInboxMessagesAction,
  SendInboxMessageAction,
  SimulateInboxTriagePlanAction,
  SnoozeOrArchiveInboxThreadAction,
} from './actions/inbox-actions.js';
import {
  InboxAIClassifyThreadAction,
  InboxApplyTriageOutcomesAction,
  InboxEvaluateDeterministicRulesAction,
  InboxFastDecisionTriageAction,
  InboxHandleUrgentEscalationAction,
  InboxLoadTriageContextAction,
} from './actions/triage-workflow-actions.js';

// Register Entity-Layer Agent Inbox Binding Guard and Zero-Bypass Inbox RLS hooks at module load
// so RunView/RunViews, SearchEngine, GraphQL single-record resolvers, and BaseEntity Load/Save/Delete
// enforce per-user bindings and strict owner isolation unconditionally on every server runtime.
RegisterInboxAgentBindingEntityGuard();
RegisterInboxZeroBypassRlsGuard();
RegisterInboxGraphContributor();

function registerNotificationAgentInboxSender(): void {
  NotificationEngine.Instance.RegisterAgentInboxEmailSender(async (params) => {
    // Verify under CallerUser RLS that the target mailbox is an active Agent Inbox account
    // and (when a SourceAgentID is supplied) matches the originating agent.
    const rv = RunView.FromMetadataProvider(params.Provider);
    const acctRes = await rv.RunView<Pick<MJInboxAccountEntity, 'ID' | 'AgentID' | 'IsActive'>>(
      {
        EntityName: 'MJ: Inbox Accounts',
        ExtraFilter: `ID='${EscapeSQLString(params.AccountID)}' AND AgentID IS NOT NULL AND IsActive=1`,
        Fields: ['ID', 'AgentID', 'IsActive'],
        MaxRows: 1,
        ResultType: 'simple',
      },
      params.CallerUser,
    );
    const account = acctRes.Success ? acctRes.Results?.[0] : undefined;
    if (!account || !account.AgentID) {
      return {
        Success: false,
        ErrorMessage: 'Requested Agent Inbox account is not accessible or is not an active agent mailbox.',
      };
    }
    if (params.SourceAgentID && !UUIDsEqual(account.AgentID, params.SourceAgentID)) {
      return {
        Success: false,
        ErrorMessage: 'Requested Agent Inbox account is bound to a different AI agent than the notification source.',
      };
    }

    // Never hardcode IsExternal: SendOrReply classifies internal vs. external server-side
    // and enforces governance policy under CallerUser.
    const res = await GetSharedInboxService().SendOrReply(params.Provider, params.CallerUser, {
      AccountID: params.AccountID,
      MessageKind: 'Original',
      Subject: params.Subject,
      BodyPlainText: params.TextBody,
      BodyHTML: params.HtmlBody,
      Recipients: [{ Address: params.ToEmail, Role: 'To' }],
      ...(params.Headers ? { ExtraHeaders: params.Headers } : {}),
    });
    return {
      Success: res.Success,
      ...(res.ErrorMessage ? { ErrorMessage: res.ErrorMessage } : {}),
    };
  });
}
registerNotificationAgentInboxSender();

/** Tree-shaking anchor called by ServerBootstrap / manifests to register all Inbox classes. */
export function LoadInboxServer(): void {
  RegisterInboxAgentBindingEntityGuard();
  RegisterInboxZeroBypassRlsGuard();
  RegisterInboxGraphContributor();
  registerNotificationAgentInboxSender();
  void InboxListFeedServerOperation;
  void InboxGetNotificationServerOperation;
  void InboxPreviewNotificationEmailServerOperation;
  void InboxSendTestNotificationEmailServerOperation;
  void InboxGraphContributor;
  void SemanticSpanEntityResolver;
  void LinkThreadToProjectMessageAction;
  LoadInboxCalendarOperations();
  void InboxGetViewCountsServerOperation;
  void InboxListDeletedItemsServerOperation;
  void InboxDeleteThreadServerOperation;
  void InboxRestoreThreadServerOperation;
  void InboxPermanentDeleteThreadServerOperation;
  void InboxEmptyTrashServerOperation;
  void InboxCheckAgentEmailAvailabilityServerOperation;
  void InboxListDiscoverableChannelsServerOperation;
  void InboxUpdateChannelSubscriptionServerOperation;
  void InboxSearchRecipientsServerOperation;
  void InboxGetPersonProfileServerOperation;
  void TeamsDelegatedChannelsInboxProvider;
  void GoogleChatInboxProvider;
  void InboxServiceBackgroundSyncExecutor;
  void GetInboxBriefingSummaryAction;
  void SearchInboxMessagesAction;
  void GetInboxThreadAction;
  void DraftInboxReplyAction;
  void SendInboxMessageAction;
  void CategorizeAndTagInboxThreadAction;
  void AttachInboxMessageToRecordAction;
  void SnoozeOrArchiveInboxThreadAction;
  void SimulateInboxTriagePlanAction;
  void ApplyInboxTriagePlanAction;
  void RollbackInboxTriagePlanAction;
  void ExplainInboxThreadTriageAction;
  void ExecuteInboxProviderActionAction;
  void InboxLoadTriageContextAction;
  void InboxEvaluateDeterministicRulesAction;
  void InboxFastDecisionTriageAction;
  void InboxAIClassifyThreadAction;
  void InboxApplyTriageOutcomesAction;
  void InboxHandleUrgentEscalationAction;
  void FindUnifiedAvailabilityAction;
  void FindMutualMeetingTimesAction;
  void ScheduleCalendarInviteAction;
  void RescheduleOrCancelBookingAction;
  void InboxGetUnifiedAvailabilityServerOperation;
  void InboxFindMutualMeetingTimesServerOperation;
  void InboxDispatchTeamBookingServerOperation;
  void InboxSaveCalendarAvailabilityAccountServerOperation;
  void InboxRespondHostPoolConsentServerOperation;
}

export * from './registries/sendgrid-channel-provider.js';
export * from './security/inbox-tier0-sanitizer.js';
export * from './actions/inbox-untrusted-summary.action.js';
export * from './ai/inbox-untrusted-trust-rater.js';
export * from './operations/inbox-untrusted-summary.operation';
export * from './actions/agent-inbox-briefing.action.js';
