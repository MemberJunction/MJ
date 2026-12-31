import { Injectable, OnDestroy } from '@angular/core';
import { BehaviorSubject, Subject, Observable } from 'rxjs';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import {
  ExportDiagramToJson,
  ImportDiagramFromJson,
  type DiagramDocument,
} from '@memberjunction/diagram-core';
import {
  DIAGRAM_COMMENTS_SIGNAL_ROOT,
  type BrowserCollaborationCapabilities,
  type BrowserCollaborationRoomKind,
  type CommentThreadInvalidationSignal,
} from './diagram-session';
import {
  ApplyMinimalTextDiffToYText,
  AttachDiagramUndoRowGuard,
  BatchUpdateSpreadsheetCellsInYDoc,
  COLLAB_SECRET_UNCONFIGURED_CODE as CoreCollabSecretUnconfiguredCode,
  ComputeDocumentLineDiff,
  ComputeDocumentWordDiff,
  ComputeDocumentWordStats,
  DIAGRAM_CONTENT_ROOT_NAMES,
  DecodeCollaborationBinaryFrame,
  DeleteSharedSuggestionFromYDoc,
  DeleteSlideFromYDoc,
  DeleteSpreadsheetCellInYDoc,
  EncodeAwarenessUpdateFrame,
  EncodeControlSaveVersionFrame,
  EncodeYjsSyncStep1Frame,
  EncodeYjsUpdateFrame,
  ExtractAnchoredCommentMentions as CoreExtractAnchoredCommentMentions,
  ExtractCollaboratorsFromAwareness,
  ExtractDocumentOutline,
  FilterDocumentSlashCommands,
  HasDiagramCrdtContent,
  HasStructuredSlideDeck,
  HasYDocStructuredContent,
  HydrateYDocFromRoomResetPayload,
  IsDiagramJsonPayload,
  MAX_RECONNECT_ATTEMPTS as CoreMaxReconnectAttempts,
  MERGE_CONFLICT_WARNING_MESSAGE as CoreMergeConflictWarningMessage,
  ParseDocumentSegments as CoreParseDocumentSegments,
  ParseMergeConflictEvent,
  PopulateDiagramCrdt,
  PopulateSlideDeckCrdt,
  PopulateSpreadsheetCrdt,
  ReadDiagramFromCrdt,
  ReadEffectiveContentFromYDoc,
  ReadRawDiagramFromCrdt,
  ReadSharedSuggestionsFromYDoc,
  ReconstructDiagramJsonFromCrdt,
  ReorderSlidesInYDoc,
  SanitizeAwarenessColor as CoreSanitizeAwarenessColor,
  SanitizeSpreadsheetContent,
  SyncContentTextFromSlideCrdt, SlideIdentityErrors,
  UpdateDeckMetaInYDoc,
  UpdateSlideInYDoc,
  UpdateSpreadsheetCellInYDoc,
  UpdateWorkbookMetadataInYDoc,
  UpdateWorksheetStructureInYDoc,
  WriteSharedSuggestionToYDoc,
  type CollaborationConnectionStatus as CoreCollaborationConnectionStatus,
  type CollaborationControlFramePayload,
  type CollaborationMergeConflictEvent as CoreCollaborationMergeConflictEvent,
  type CollaborationResetConflictDraft as CoreCollaborationResetConflictDraft,
  type CollaboratorAgentLocation as CoreCollaboratorAgentLocation,
  type CollaboratorPresence as CoreCollaboratorPresence,
  type CommentAgentMode as CoreCommentAgentMode,
  type DiagramCrdtOperation,
  type DocumentAnchoredThread as CoreDocumentAnchoredThread,
  type DocumentDiffLine as CoreDocumentDiffLine,
  type DocumentDiffResult as CoreDocumentDiffResult,
  type DocumentOutlineItem as CoreDocumentOutlineItem,
  type DocumentRenderSegment as CoreDocumentRenderSegment,
  type DocumentSlashCommand as CoreDocumentSlashCommand,
  type DocumentSuggestionItem as CoreDocumentSuggestionItem,
  type DocumentWordChangeHunk as CoreDocumentWordChangeHunk,
  type DocumentWordDiffResult as CoreDocumentWordDiffResult,
  type DocumentWordDiffSpan as CoreDocumentWordDiffSpan,
} from '@memberjunction/artifacts-core';
import {
  ParseWorkflowDraftContent, ReadWorkflowDraftMap, WORKFLOW_DRAFT_MAP, WriteWorkflowDraftMap, type WorkflowMapValue
} from '@memberjunction/ai-core-plus';
import { LogError, Metadata, type IMetadataProvider } from '@memberjunction/core';
import { GetGlobalObjectStore, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import { GraphQLDataProvider } from '@memberjunction/graphql-dataprovider';
import {
  ArtifactPermissionEngine,
  DocumentLiveBlockEngine,
  SpreadsheetEngine,
  type DocumentBlockSpec,
  type MJConversationEntity,
  type MJScheduledJobEntity,
  type ResolvedArtifactPermissions,
  type SlideDeckSpec,
  type SlideSpec,
  type WorkbookSpec,
  type WorksheetSpec,
  type SpreadsheetCellSpec,
} from '@memberjunction/core-entities';
import {
  ComputeBoundedSequenceDiff as computeBoundedSequenceDiffFromUtil,
  type SequenceDiffOp,
} from '../utils/line-diff';
import { ARTIFACT_AI_ASSISTANT_ENABLED } from './artifact-ai-assistant-bridge';

export type { SequenceDiffOp } from '../utils/line-diff';
export type ArtifactEffectivePermissions = ResolvedArtifactPermissions;

/**
 * Extended artifact permission verification result distinguishing explicit server denial
 * (`AccessRevoked === true`) from transient network/GraphQL verification errors
 * (`PermissionVerifyError === true`, which still fails closed as read-only while offering Retry).
 */
export interface VerifiedArtifactPermissions extends ResolvedArtifactPermissions {
  AccessRevoked?: boolean;
  PermissionVerifyError?: boolean;
}

export const SanitizeAwarenessColor = CoreSanitizeAwarenessColor;
export const ExtractAnchoredCommentMentions = CoreExtractAnchoredCommentMentions;

function isLoopbackHostname(hostname: string): boolean {
  const normalized = (hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  return normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '::1';
}

export const COLLAB_BROWSER_PROTOCOL_VERSION = 2; // Protocol revision 2 negotiates leaf RoomKind and Workflow visual write capabilities

const MINT_COLLABORATION_TICKET_MUTATION = `
  mutation MintArtifactCollaborationTicket($artifactId: String!, $clientProtocolVersion: Int) {
    MintArtifactCollaborationTicket(artifactId: $artifactId, clientProtocolVersion: $clientProtocolVersion) {
      Success
      Ticket
      WsPath
      WsUrl
      ExpiresAt
      CanRead
      CanEdit
      RoomKind
      CapabilitiesJson
      ErrorCode
      ErrorMessage
    }
  }
`;

export const PROPOSE_ARTIFACT_SUGGESTION_MUTATION = `
  mutation ProposeArtifactSuggestion(
    $artifactId: String!
    $proposedReplacement: String!
    $suggestionId: String
    $anchorJson: String
    $originalSlice: String
    $rationale: String
    $expectedRevisionHash: String
    $operationsJson: String
  ) {
    ProposeArtifactSuggestion(
      artifactId: $artifactId
      proposedReplacement: $proposedReplacement
      suggestionId: $suggestionId
      anchorJson: $anchorJson
      originalSlice: $originalSlice
      rationale: $rationale
      expectedRevisionHash: $expectedRevisionHash
      operationsJson: $operationsJson
    ) {
      Success
      SuggestionID
      ErrorCode
      ErrorMessage
      VersionID
      VersionNumber
    }
  }
`;

export const REVIEW_ARTIFACT_SUGGESTION_MUTATION = `
  mutation ReviewArtifactSuggestion(
    $artifactId: String!
    $suggestionId: String!
    $decision: String!
    $expectedRevisionHash: String
    $proposedContent: String
    $reviewComment: String
  ) {
    ReviewArtifactSuggestion(
      artifactId: $artifactId
      suggestionId: $suggestionId
      decision: $decision
      expectedRevisionHash: $expectedRevisionHash
      proposedContent: $proposedContent
      reviewComment: $reviewComment
    ) {
      Success
      Status
      ErrorCode
      ErrorMessage
      VersionSaved
      VersionSaveError
      VersionID
      VersionNumber
      ReviewedAt
    }
  }
`;

const COMMIT_ARTIFACT_INLINE_EDIT_MUTATION = `
  mutation CommitArtifactInlineEdit($artifactId: String!, $content: String!, $saveVersion: Boolean, $thumbnailDataUrl: String) {
    CommitArtifactInlineEdit(artifactId: $artifactId, content: $content, saveVersion: $saveVersion, thumbnailDataUrl: $thumbnailDataUrl) {
      Success
      VersionID
      VersionNumber
      ErrorMessage
    }
  }
`;

export const RESTORE_ARTIFACT_VERSION_MUTATION = `
  mutation RestoreArtifactVersion($artifactId: String!, $sourceVersionId: String!) {
    RestoreArtifactVersion(artifactId: $artifactId, sourceVersionId: $sourceVersionId) {
      Success
      ErrorMessage
      VersionID
      VersionNumber
    }
  }
`;

const EXECUTE_ANCHORED_COMMENT_AGENT_MENTION_MUTATION = `
  mutation ExecuteAnchoredCommentAgentMention(
    $artifactId: String!
    $agentHandle: String!
    $agentMode: String!
    $commentBody: String!
    $anchorQuote: String
    $conversationId: String
  ) {
    ExecuteAnchoredCommentAgentMention(
      artifactId: $artifactId
      agentHandle: $agentHandle
      agentMode: $agentMode
      commentBody: $commentBody
      anchorQuote: $anchorQuote
      conversationId: $conversationId
    ) {
      Success
      AgentHandle
      AgentMode
      ReplyBody
      UpdatedContent
      VersionID
      VersionNumber
      SuggestionSaved
      SuggestionError
      ErrorMessage
    }
  }
`;

export const INVOKE_AGENT_IN_COMMENT_THREAD_MUTATION = `
  mutation InvokeAgentInCommentThread(
    $conversationId: String!
    $commentBody: String!
    $agentId: String
    $agentHandle: String
    $agentMode: String
    $linkedEntityName: String
    $linkedRecordId: String
    $anchorType: String
    $anchorKey: String
    $quotedText: String
    $sessionId: String
  ) {
    InvokeAgentInCommentThread(
      conversationId: $conversationId
      commentBody: $commentBody
      agentId: $agentId
      agentHandle: $agentHandle
      agentMode: $agentMode
      linkedEntityName: $linkedEntityName
      linkedRecordId: $linkedRecordId
      anchorType: $anchorType
      anchorKey: $anchorKey
      quotedText: $quotedText
      sessionId: $sessionId
    ) {
      Success
      SessionID
      ConversationID
      AgentID
      AgentName
      Status
      ErrorMessage
    }
  }
`;

const RESOLVE_ARTIFACT_PERMISSIONS_QUERY = `
  query ResolveArtifactPermissions($artifactId: String!) {
    ResolveArtifactPermissions(artifactId: $artifactId) {
      ArtifactID
      CanRead
      CanEdit
      CanDelete
      CanShare
      Source
      Reason
    }
  }
`;

const FREEZE_DOCUMENT_LIVE_BLOCK_MUTATION = `
  mutation FreezeDocumentLiveBlock($specJson: String!, $acknowledgeSecurityWarning: Boolean!, $hostArtifactId: String) {
    FreezeDocumentLiveBlock(
      specJson: $specJson
      acknowledgeSecurityWarning: $acknowledgeSecurityWarning
      hostArtifactId: $hostArtifactId
    ) {
      Success
      ErrorMessage
      UpdatedSpecJSON
    }
  }
`;

const VERIFY_FROZEN_BLOCK_SNAPSHOT_QUERY = `
  query VerifyFrozenBlockSnapshot($specJson: String!, $hostArtifactId: String!) {
    VerifyFrozenBlockSnapshot(specJson: $specJson, hostArtifactId: $hostArtifactId) {
      Valid
      SnapshotVerified
      ErrorMessage
    }
  }
`;

const REFRESH_LIVING_ARTIFACT_MUTATION = `
  mutation RefreshLivingArtifact($artifactId: String!, $versionComments: String, $forceSaveIfUnchanged: Boolean) {
    RefreshLivingArtifact(
      artifactId: $artifactId
      versionComments: $versionComments
      forceSaveIfUnchanged: $forceSaveIfUnchanged
    ) {
      Success
      Changed
      SavedNewVersion
      ArtifactVersionID
      VersionNumber
      DiffSummary
      HighlightLines
      ErrorMessage
    }
  }
`;

const GET_LIVING_REPORT_SCHEDULE_QUERY = `
  query GetArtifactLivingReportSchedule($artifactId: String!) {
    GetArtifactLivingReportSchedule(artifactId: $artifactId) {
      Success
      ErrorMessage
      Schedule {
        ScheduleID
        Name
        CronExpression
        Timezone
        Status
        Enabled
        ForceSaveIfUnchanged
        LastRunAt
        NextRunAt
        RunCount
        SuccessCount
        FailureCount
        IsCallerScheduleOwner
        CanDelete
      }
    }
  }
`;

const UPSERT_LIVING_REPORT_SCHEDULE_MUTATION = `
  mutation UpsertArtifactLivingReportSchedule(
    $artifactId: String!
    $cronExpression: String!
    $timezone: String
    $name: String
    $enabled: Boolean
    $forceSaveIfUnchanged: Boolean
    $scheduleId: String
  ) {
    UpsertArtifactLivingReportSchedule(
      artifactId: $artifactId
      cronExpression: $cronExpression
      timezone: $timezone
      name: $name
      enabled: $enabled
      forceSaveIfUnchanged: $forceSaveIfUnchanged
      scheduleId: $scheduleId
    ) {
      Success
      ErrorMessage
      Schedule {
        ScheduleID
        Name
        CronExpression
        Timezone
        Status
        Enabled
        ForceSaveIfUnchanged
        LastRunAt
        NextRunAt
        RunCount
        SuccessCount
        FailureCount
        IsCallerScheduleOwner
        CanDelete
      }
    }
  }
`;

const DELETE_LIVING_REPORT_SCHEDULE_MUTATION = `
  mutation DeleteArtifactLivingReportSchedule($artifactId: String!, $scheduleId: String!) {
    DeleteArtifactLivingReportSchedule(artifactId: $artifactId, scheduleId: $scheduleId) {
      Success
      Deleted
      ErrorMessage
    }
  }
`;

const RECONNECT_BACKOFF_MS = [1000, 2000, 4000, 8000, 15000, 30000] as const;
export const MAX_RECONNECT_ATTEMPTS = CoreMaxReconnectAttempts;
export const COLLAB_SECRET_UNCONFIGURED_CODE = CoreCollabSecretUnconfiguredCode;
export const MERGE_CONFLICT_WARNING_MESSAGE = CoreMergeConflictWarningMessage;
export type CollaborationMergeConflictEvent = CoreCollaborationMergeConflictEvent;

/**
 * Minimal structural contract for displaying non-blocking collaboration toast notifications.
 */
export interface CollaborationNotificationSink {
  CreateSimpleNotification: (
    message: string,
    style?: 'none' | 'success' | 'error' | 'warning' | 'info',
    hideAfter?: number,
  ) => void;
}

/**
 * Strict fallback check for thrown errors or legacy responses without `ErrorCode`.
 * Returns `true` strictly when `message` explicitly contains the structured error code token
 * `'COLLAB_SECRET_UNCONFIGURED'` or one of the exact environment variable identifiers
 * `'MJ_ARTIFACT_COLLAB_HMAC_SECRET'` / `'MJ_COLLABORATION_TICKET_SECRET'`.
 *
 * Never uses generic `/ticket.*not configured/i` regexes so unrelated errors (such as
 * `"Jira ticket integration is not configured"`) never lock documents read-only.
 */
function isCollaborationSecretUnconfiguredMessage(message: string | null | undefined): boolean {
  if (!message) {
    return false;
  }
  return (
    message.includes(COLLAB_SECRET_UNCONFIGURED_CODE) ||
    message.includes('MJ_ARTIFACT_COLLAB_HMAC_SECRET') ||
    message.includes('MJ_COLLABORATION_TICKET_SECRET')
  );
}

function isCollaborationSecretUnconfiguredTicket(ticketData: CollaborationTicketPayload): boolean {
  if (ticketData.ErrorCode === COLLAB_SECRET_UNCONFIGURED_CODE) {
    return true;
  }
  if (ticketData.ErrorCode && ticketData.ErrorCode.trim().length > 0) {
    return false;
  }
  return isCollaborationSecretUnconfiguredMessage(ticketData.ErrorMessage);
}

export interface CollaborationTicketPayload {
  Success: boolean;
  Ticket?: string | null;
  WsPath?: string | null;
  WsUrl?: string | null;
  wsUrl?: string | null;
  ExpiresAt?: string | null;
  CanRead?: boolean | null;
  CanEdit?: boolean | null;
  RoomKind?: BrowserCollaborationRoomKind | string | null;
  CapabilitiesJson?: string | null;
  ErrorCode?: string | null;
  ErrorMessage?: string | null;
}

export interface ServerArtifactPermissionsPayload {
  ArtifactID?: string | null;
  CanRead?: boolean | null;
  CanEdit?: boolean | null;
  CanDelete?: boolean | null;
  CanShare?: boolean | null;
  Source?: ResolvedArtifactPermissions['Source'] | string | null;
  Reason?: string | null;
}

export interface ServerFreezeLiveBlockPayload {
  Success: boolean;
  ErrorMessage?: string | null;
  UpdatedSpecJSON?: string | null;
  UpdatedBlockSpecJson?: string | null;
}

export interface ServerVerifyFrozenSnapshotPayload {
  Valid?: boolean | null;
  SnapshotVerified?: boolean | null;
  ErrorMessage?: string | null;
}

export interface ServerCommitInlineEditPayload {
  Success: boolean;
  VersionID?: string | null;
  VersionNumber?: number | null;
  ErrorMessage?: string | null;
}

export interface ServerAnchoredCommentAgentMentionPayload {
  Success: boolean;
  AgentHandle?: string | null;
  AgentMode?: string | null;
  ReplyBody?: string | null;
  UpdatedContent?: string | null;
  VersionID?: string | null;
  VersionNumber?: number | null;
  SuggestionSaved?: boolean | null;
  SuggestionError?: string | null;
  ErrorMessage?: string | null;
}

export type CommentAgentMode = CoreCommentAgentMode;

export interface ServerInvokeAgentInCommentThreadPayload {
  Success: boolean;
  SessionID?: string | null;
  ConversationID?: string | null;
  AgentID?: string | null;
  AgentName?: string | null;
  Status: 'Started' | 'Error';
  ErrorMessage?: string | null;
}

export interface InvokeAgentInCommentThreadRequest {
  ConversationID: string;
  CommentBody: string;
  AgentID?: string;
  AgentHandle?: string;
  AgentMode?: CommentAgentMode;
  LinkedEntityName?: string;
  LinkedRecordID?: string;
  AnchorType?: MJConversationEntity['AnchorType'];
  AnchorKey?: string;
  QuotedText?: string;
  SessionID?: string;
}

export interface InvokeAgentInCommentThreadResult {
  HandledByServer: boolean;
  Success: boolean;
  SessionID?: string;
  ConversationID?: string;
  AgentID?: string;
  AgentName?: string;
  Status: 'Started' | 'Error';
  ErrorMessage?: string;
}

export interface CommentAgentProgressEvent {
  SessionID: string;
  AgentRunID?: string;
  Step?: string;
  Message?: string;
  AgentName?: string;
  IsStreaming: boolean;
}

export interface CommentAgentCompletionEvent {
  SessionID: string;
  ConversationDetailID?: string;
  Success: boolean;
  ErrorMessage?: string;
  TimedOut?: boolean;
}

/** Minimal provider contract supporting `PushStatusUpdates(sessionId)` (satisfied by `GraphQLDataProvider`). */
export interface CommentAgentStatusProviderLike {
  PushStatusUpdates: (sessionId?: string | null) => Observable<string>;
}

export interface SubscribeCommentAgentCompletionOptions {
  SessionID: string;
  Provider?: IMetadataProvider | CommentAgentStatusProviderLike | null;
  OnProgress?: (event: CommentAgentProgressEvent) => void;
  OnComplete: (event: CommentAgentCompletionEvent) => void;
  /** Optional explicit timeout (ms). When omitted or non-positive, no client timeout is scheduled. */
  TimeoutMs?: number;
  /** Optional fallback check invoked every `PollIntervalMs` when `PushStatusUpdates` is unavailable or fails. */
  PollFallback?: () => Promise<boolean>;
  /** Poll interval (ms) used exclusively when `PollFallback` is supplied. */
  PollIntervalMs?: number;
}

interface ParsedStatusEnvelope {
  resolver?: string;
  type?: string;
  status?: string;
  data?: {
    sessionId?: string;
    agentRunId?: string;
    type?: string;
    conversationDetailId?: string;
    success?: boolean;
    errorMessage?: string;
    progress?: {
      currentStep?: string;
      message?: string;
      agentName?: string;
    };
    streaming?: {
      content?: string;
      isPartial?: boolean;
      stepName?: string;
      agentName?: string;
    };
  };
}

function isCommentAgentStatusProvider(
  provider: IMetadataProvider | CommentAgentStatusProviderLike | null | undefined,
): provider is CommentAgentStatusProviderLike {
  if (!provider || typeof provider !== 'object') {
    return false;
  }
  return 'PushStatusUpdates' in provider && typeof provider.PushStatusUpdates === 'function';
}

function handleStatusEnvelopeMessage(
  rawMessage: string,
  sessionId: string,
  onProgress: ((event: CommentAgentProgressEvent) => void) | undefined,
  finish: (event: CommentAgentCompletionEvent) => void,
): void {
  const envelope = SafeJSONParse<ParsedStatusEnvelope>(rawMessage);
  const data = envelope?.data;
  if (!data) {
    return;
  }
  if (data.sessionId && !UUIDsEqual(data.sessionId, sessionId)) {
    return;
  }
  if (data.type === 'complete') {
    finish({
      SessionID: sessionId,
      ConversationDetailID: data.conversationDetailId ?? undefined,
      Success: Boolean(data.success),
      ErrorMessage: data.errorMessage ?? undefined,
    });
    return;
  }
  if (data.type === 'progress' && onProgress) {
    onProgress({
      SessionID: sessionId,
      AgentRunID: data.agentRunId ?? undefined,
      Step: data.progress?.currentStep ?? undefined,
      Message: data.progress?.message ?? undefined,
      AgentName: data.progress?.agentName ?? undefined,
      IsStreaming: false,
    });
    return;
  }
  if (data.type === 'streaming' && onProgress) {
    onProgress({
      SessionID: sessionId,
      AgentRunID: data.agentRunId ?? undefined,
      Step: data.streaming?.stepName ?? undefined,
      Message: data.streaming?.content ?? undefined,
      AgentName: data.streaming?.agentName ?? undefined,
      IsStreaming: true,
    });
  }
}

/**
 * Subscribes to `PushStatusUpdates(sessionId)` for an in-flight `InvokeAgentInCommentThread` run,
 * streaming progress callbacks for the active shimmer pill and invoking `OnComplete` exactly once
 * when the server publishes `data.type === 'complete'`. Falls back to `PollFallback` when the
 * provider does not expose `PushStatusUpdates` or the subscription errors.
 *
 * Returns an idempotent teardown callback suitable for `ngOnDestroy`.
 */
export function SubscribeCommentAgentCompletion(
  options: SubscribeCommentAgentCompletionOptions,
): () => void {
  let settled = false;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let timeoutTimer: ReturnType<typeof setTimeout> | null = null;
  let statusSubscription: { unsubscribe: () => void } | null = null;
  let pollInFlight = false;

  const cleanup = (): void => {
    settled = true;
    if (statusSubscription) {
      statusSubscription.unsubscribe();
      statusSubscription = null;
    }
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (timeoutTimer !== null) {
      clearTimeout(timeoutTimer);
      timeoutTimer = null;
    }
  };

  const finish = (event: CommentAgentCompletionEvent): void => {
    if (settled) {
      return;
    }
    cleanup();
    options.OnComplete(event);
  };

  const startPollFallback = (): void => {
    const pollFallback = options.PollFallback;
    if (settled || pollTimer !== null || !pollFallback) {
      return;
    }
    const intervalMs =
      options.PollIntervalMs && options.PollIntervalMs > 0
        ? options.PollIntervalMs
        : 2000; // 2s poll fallback when WebSocket status push is unavailable
    pollTimer = setInterval(() => {
      if (settled || pollInFlight) {
        return;
      }
      pollInFlight = true;
      void pollFallback()
        .then((completed) => {
          if (completed) {
            finish({ SessionID: options.SessionID, Success: true });
          }
        })
        .catch(() => {
          // Transient poll failures are retried on the next tick until settled or unsubscribed.
        })
        .finally(() => {
          pollInFlight = false;
        });
    }, intervalMs);
  };

  if (options.TimeoutMs && options.TimeoutMs > 0) {
    timeoutTimer = setTimeout(() => {
      finish({
        SessionID: options.SessionID,
        Success: false,
        ErrorMessage: 'Timed out waiting for agent reply.',
        TimedOut: true,
      });
    }, options.TimeoutMs);
  }

  const provider: IMetadataProvider | CommentAgentStatusProviderLike | null =
    isCommentAgentStatusProvider(options.Provider)
      ? options.Provider
      : resolveDefaultMetadataProvider(options.Provider ?? null);

  if (isCommentAgentStatusProvider(provider)) {
    const stream = provider.PushStatusUpdates(options.SessionID);
    statusSubscription = stream.subscribe({
      next: (rawMessage) => {
        handleStatusEnvelopeMessage(rawMessage, options.SessionID, options.OnProgress, finish);
      },
      error: () => {
        statusSubscription = null;
        startPollFallback();
      },
    });
  } else {
    startPollFallback();
  }

  return cleanup;
}

export interface ServerRestoreArtifactVersionPayload {
  Success: boolean;
  ErrorMessage?: string | null;
  VersionID?: string | null;
  VersionNumber?: number | null;
}

export interface ServerProposeArtifactSuggestionPayload {
  Success: boolean;
  SuggestionID?: string | null;
  ErrorCode?: string | null;
  ErrorMessage?: string | null;
  VersionID?: string | null;
  VersionNumber?: number | null;
}

export interface ProposeArtifactSuggestionRequest {
  SuggestionID?: string;
  Anchor?: Record<string, unknown>;
  OriginalSlice?: string;
  ProposedReplacement: string;
  Rationale?: string;
  ExpectedRevisionHash?: string;
  Operations?: readonly DiagramCrdtOperation[];
}

export interface ProposeArtifactSuggestionOptions {
  ProviderOverride?: IMetadataProvider | null;
}

export interface ProposeArtifactSuggestionResult {
  HandledByServer: boolean;
  Success: boolean;
  SuggestionID?: string;
  ErrorCode?: string;
  ErrorMessage?: string;
  VersionID?: string;
  VersionNumber?: number;
}

export interface ServerReviewArtifactSuggestionPayload {
  Success: boolean;
  Status?: string | null;
  ErrorCode?: string | null;
  ErrorMessage?: string | null;
  VersionSaved?: boolean | null;
  VersionSaveError?: string | null;
  VersionID?: string | null;
  VersionNumber?: number | null;
  ReviewedAt?: string | null;
}

export interface ReviewArtifactSuggestionOptions {
  ExpectedRevisionHash?: string;
  ProposedContent?: string;
  ReviewComment?: string;
  ProviderOverride?: IMetadataProvider | null;
}

export interface ReviewArtifactSuggestionResult {
  HandledByServer: boolean;
  Success: boolean;
  Status?: 'Accepted' | 'Rejected';
  ErrorCode?: string;
  ErrorMessage?: string;
  VersionSaved?: boolean;
  VersionSaveError?: string;
  VersionID?: string;
  VersionNumber?: number;
  ReviewedAt?: string;
}

export interface ServerRefreshLivingArtifactPayload {
  Success: boolean;
  Changed: boolean;
  SavedNewVersion: boolean;
  ArtifactVersionID?: string | null;
  VersionNumber?: number | null;
  DiffSummary?: string | null;
  HighlightLines?: string[] | null;
  ErrorMessage?: string | null;
}

export interface ServerLivingReportScheduleItemPayload {
  ScheduleID: string;
  Name: string;
  CronExpression: string;
  Timezone: string;
  Status: MJScheduledJobEntity['Status'];
  Enabled: boolean;
  ForceSaveIfUnchanged: boolean;
  LastRunAt?: string | null;
  NextRunAt?: string | null;
  RunCount: number;
  SuccessCount: number;
  FailureCount: number;
  IsCallerScheduleOwner?: boolean | null;
  CanDelete?: boolean | null;
}

export interface ServerLivingReportScheduleResultPayload {
  Success: boolean;
  Schedule?: ServerLivingReportScheduleItemPayload | null;
  ErrorMessage?: string | null;
}

export interface ServerDeleteLivingReportSchedulePayload {
  Success: boolean;
  Deleted: boolean;
  ErrorMessage?: string | null;
}

export interface LivingReportScheduleSummary {
  ScheduleID: string;
  Name: string;
  CronExpression: string;
  Timezone: string;
  Status: MJScheduledJobEntity['Status'];
  Enabled: boolean;
  ForceSaveIfUnchanged: boolean;
  LastRunAt?: string;
  NextRunAt?: string;
  RunCount: number;
  SuccessCount: number;
  FailureCount: number;
  IsCallerScheduleOwner: boolean;
  CanDelete: boolean;
}

export interface RefreshLivingArtifactResult {
  HandledByServer: boolean;
  Success: boolean;
  Changed: boolean;
  SavedNewVersion: boolean;
  ArtifactVersionID?: string;
  VersionNumber?: number;
  DiffSummary?: string;
  HighlightLines: string[];
  ErrorMessage?: string;
}

export interface LivingReportScheduleResult {
  HandledByServer: boolean;
  Success: boolean;
  Schedule?: LivingReportScheduleSummary;
  ErrorMessage?: string;
}

export interface DeleteLivingReportScheduleResult {
  HandledByServer: boolean;
  Success: boolean;
  Deleted: boolean;
  ErrorMessage?: string;
}

export interface CollaborationGraphQLResponseMap {
  MintArtifactCollaborationTicket?: CollaborationTicketPayload | null;
  ResolveArtifactPermissions?: ServerArtifactPermissionsPayload | null;
  ResolveArtifactUserPermissions?: ServerArtifactPermissionsPayload | null;
  FreezeDocumentLiveBlock?: ServerFreezeLiveBlockPayload | null;
  VerifyFrozenBlockSnapshot?: ServerVerifyFrozenSnapshotPayload | null;
  CommitArtifactInlineEdit?: ServerCommitInlineEditPayload | null;
  ExecuteAnchoredCommentAgentMention?: ServerAnchoredCommentAgentMentionPayload | null;
  InvokeAgentInCommentThread?: ServerInvokeAgentInCommentThreadPayload | null;
  RestoreArtifactVersion?: ServerRestoreArtifactVersionPayload | null;
  ProposeArtifactSuggestion?: ServerProposeArtifactSuggestionPayload | null;
  ReviewArtifactSuggestion?: ServerReviewArtifactSuggestionPayload | null;
  RefreshLivingArtifact?: ServerRefreshLivingArtifactPayload | null;
  GetArtifactLivingReportSchedule?: ServerLivingReportScheduleResultPayload | null;
  UpsertArtifactLivingReportSchedule?: ServerLivingReportScheduleResultPayload | null;
  DeleteArtifactLivingReportSchedule?: ServerDeleteLivingReportSchedulePayload | null;
  errors?: Array<{ message?: string }> | null;
  error?: string | null;
}

export type CollaborationGraphQLVariables = Record<
  string,
  string | number | boolean | null | undefined
>;

export interface CollaborationGraphQLProviderLike {
  ExecuteGQL: (
    query: string,
    variables?: CollaborationGraphQLVariables,
  ) => Promise<CollaborationGraphQLResponseMap | null | undefined>;
  ConfigData?: {
    URL?: string;
    WSURL?: string;
    MJAPIURL?: string;
  };
}

export interface ResolvedCollaborationEndpoint {
  Mode: 'connect' | 'local' | 'revoked';
  WsUrl: string;
  CanEdit?: boolean;
  RoomKind?: BrowserCollaborationRoomKind;
  Capabilities?: BrowserCollaborationCapabilities;
  HasBackend?: boolean;
  LiveSyncUnavailable?: boolean;
  LiveSyncErrorReason?: string;
}

function isGraphQLCollaborationProvider(
  provider: IMetadataProvider | CollaborationGraphQLProviderLike | null | undefined,
): provider is CollaborationGraphQLProviderLike {
  if (!provider || typeof provider !== 'object') {
    return false;
  }
  if (provider instanceof GraphQLDataProvider) {
    return true;
  }
  return 'ExecuteGQL' in provider && typeof provider.ExecuteGQL === 'function';
}

function resolveDefaultMetadataProvider(explicitProvider?: IMetadataProvider | null): IMetadataProvider | null {
  if (explicitProvider) {
    return explicitProvider;
  }
  return Metadata.Provider ?? null; // global-provider-ok: fallback when Angular caller did not supply a bound provider
}

function extractGraphQLErrorMessage(gqlRes: CollaborationGraphQLResponseMap | null | undefined): string {
  if (!gqlRes) {
    return '';
  }
  if (Array.isArray(gqlRes.errors) && gqlRes.errors.length > 0) {
    const messages = gqlRes.errors
      .map((e) => (e?.message ?? '').trim())
      .filter((m) => m.length > 0);
    if (messages.length > 0) {
      return messages.join('; ');
    }
  }
  return typeof gqlRes.error === 'string' ? gqlRes.error.trim() : '';
}

function normalizeLivingReportSchedule(
  raw: ServerLivingReportScheduleItemPayload | null | undefined,
): LivingReportScheduleSummary | undefined {
  if (!raw || !raw.ScheduleID) {
    return undefined;
  }
  return {
    ScheduleID: raw.ScheduleID,
    Name: raw.Name,
    CronExpression: raw.CronExpression,
    Timezone: raw.Timezone,
    Status: raw.Status,
    Enabled: Boolean(raw.Enabled),
    ForceSaveIfUnchanged: Boolean(raw.ForceSaveIfUnchanged),
    LastRunAt: raw.LastRunAt ?? undefined,
    NextRunAt: raw.NextRunAt ?? undefined,
    RunCount: Number(raw.RunCount ?? 0),
    SuccessCount: Number(raw.SuccessCount ?? 0),
    FailureCount: Number(raw.FailureCount ?? 0),
    IsCallerScheduleOwner: Boolean(raw.IsCallerScheduleOwner),
    CanDelete: Boolean(raw.CanDelete),
  };
}

function isUnsupportedRestoreMutationError(message: string): boolean {
  return /Cannot query field ['"]?RestoreArtifactVersion['"]?|Unknown field ['"]?RestoreArtifactVersion['"]?|RestoreArtifactVersion.*not defined/i.test(
    message,
  );
}

/**
 * Bounded Myers O((M+N)D) sequence diff with common prefix/suffix trimming and
 * linear Patience-style unique-hash-anchor fallback when `(m + n) > maxSequenceSum`
 * or edit distance `D` exceeds `maxEditDistance`.
 */
export function ComputeBoundedSequenceDiff<T>(
  oldItems: readonly T[],
  newItems: readonly T[],
  equals: (a: T, b: T) => boolean,
  keyFn: (item: T) => string,
  maxEditDistance = 2000,
  maxSequenceSum = 10000,
): SequenceDiffOp[] {
  return computeBoundedSequenceDiffFromUtil(
    oldItems,
    newItems,
    equals,
    keyFn,
    maxEditDistance,
    maxSequenceSum,
  );
}

export type CollaborationConnectionStatus = CoreCollaborationConnectionStatus;
export type CollaboratorAgentLocation = CoreCollaboratorAgentLocation;
export type CollaboratorPresence = CoreCollaboratorPresence;
export type DocumentOutlineItem = CoreDocumentOutlineItem;
export type DocumentRenderSegment = CoreDocumentRenderSegment;
export type DocumentSlashCommand = CoreDocumentSlashCommand;
export type DocumentSuggestionItem = CoreDocumentSuggestionItem;
export type DocumentAnchoredThread = CoreDocumentAnchoredThread;
export type DocumentDiffLine = CoreDocumentDiffLine;
export type DocumentDiffResult = CoreDocumentDiffResult;
export type DocumentWordDiffSpan = CoreDocumentWordDiffSpan;
export type DocumentWordChangeHunk = CoreDocumentWordChangeHunk;
export type DocumentWordDiffResult = CoreDocumentWordDiffResult;
export type CollaborationResetConflictDraft = CoreCollaborationResetConflictDraft;

const FROZEN_VERIFICATION_CACHE_MAX_SIZE = 200; // LRU cache ceiling for verified snapshot hashes per browser session

/**
 * Active Yjs collaboration session bound to a single artifact.
 */
export class DocumentCollaborationSession {
  public readonly ArtifactID: string;
  public Doc: Y.Doc;
  /** Slide JSON is derived locally. Only plain documents and sheets use the shared text directly. */
  public get ContentText(): Y.Text {
    if (this.trustedRoomKind === 'text') {
      return this.Doc.getText('content');
    }
    return SyncContentTextFromSlideCrdt(this.Doc);
  }
  public Awareness: awarenessProtocol.Awareness;

  private socket: WebSocket | null = null;
  private status: CollaborationConnectionStatus = 'local';
  private transport: 'websocket' | 'local-only';
  private canEdit: boolean;
  private applyingRemote = false;
  private readonly initialSeedContent: string;
  /** Persists across Y.Doc swaps, including a deferred seed while reconnecting after an HTTP save. */
  private roomKind: BrowserCollaborationRoomKind;
  /** Non-null once roomKind was explicitly passed or negotiated from the server ticket. */
  private trustedRoomKind: BrowserCollaborationRoomKind | null = null;
  private capabilities: BrowserCollaborationCapabilities | null = null;
  private overrideSeedContent: string | null = null;
  private seededInDoc = false;
  private hasCompletedInitialSync = false;
  private liveSyncUnavailable = false;
  private liveSyncErrorReason = '';
  private lastSyncedRemoteContent = '';
  private lastValidLocalContent: string | null = null;
  private hasUnsentLocalEdits = false;
  private awaitingReconnectSync = false;
  /** syncStep2 frames still expected on this connection: the server's own one, and one per syncStep1 sent. */
  private expectedSyncReplies = 0;
  /** Whether a syncStep1 was sent on this connection to learn that the server has handled the offline edits. */
  private editConfirmationRequested = false;
  private hasRetried4401Ticket = false;
  private retrying4401 = false;
  private pendingResetConflictDraft: CollaborationResetConflictDraft | null = null;
  private docUpdateHandler:
    | ((update: Uint8Array, origin: string | number | symbol | object | null | undefined) => void)
    | null = null;
  private suggestionsMapRef: Y.Map<string> | null = null;
  private suggestionsObserver:
    | ((event: Y.YMapEvent<string>, tr: Y.Transaction) => void)
    | null = null;
  private commentsMapRef: Y.Map<string> | null = null;
  private commentsObserver:
    | ((event: Y.YMapEvent<string>, tr: Y.Transaction) => void)
    | null = null;
  private awarenessChangeHandler: (() => void) | null = null;
  private awarenessUpdateHandler:
    | ((
        changed: { added: number[]; updated: number[]; removed: number[] },
        origin: string | number | symbol | object | null | undefined,
      ) => void)
    | null = null;
  private destroyed = false;
  private recoverable = true;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private connectGeneration = 0;
  private configuredWsUrlOverride: string | null = null;
  private configuredProvider: IMetadataProvider | null = null;
  private readonly localUser: { id: string; name: string; email?: string; color?: string };
  private readonly endpointResolver?: (
    artifactId: string,
    wsUrlOverride?: string | null,
    provider?: IMetadataProvider | null,
  ) => Promise<ResolvedCollaborationEndpoint>;
  private readonly onMergeConflict?: (event: CollaborationMergeConflictEvent) => void;
  private readonly onDestroyed?: (session: DocumentCollaborationSession) => void;

  private readonly contentChanged$ = new Subject<string>();
  private readonly statusChanged$ = new Subject<CollaborationConnectionStatus>();
  private readonly collaboratorsChanged$ = new Subject<CollaboratorPresence[]>();
  private readonly versionSaved$ = new Subject<{ versionId: string; versionNumber: number }>();
  private readonly mergeConflict$ = new Subject<CollaborationMergeConflictEvent>();
  private readonly roomResetConflict$ = new Subject<CollaborationResetConflictDraft | null>();
  private readonly suggestionsChanged$ = new Subject<void>();
  private readonly commentsInvalidated$ = new Subject<CommentThreadInvalidationSignal>();
  private readonly liveSyncUnavailable$ = new BehaviorSubject<boolean>(false);
  private readonly canUndo$ = new BehaviorSubject<boolean>(false);
  private readonly canRedo$ = new BehaviorSubject<boolean>(false);
  private undoManager: Y.UndoManager | null = null;
  private disposeDiagramUndoGuard: (() => void) | null = null;
  private readonly undoStateListener = (): void => {
    this.syncUndoRedoSubjects();
  };

  public get YDoc(): Y.Doc {
    return this.Doc;
  }

  public get Transport(): 'websocket' | 'local-only' {
    return this.transport;
  }

  public get HasCompletedInitialSync(): boolean {
    return this.hasCompletedInitialSync;
  }

  public get IsAwaitingReconnectSync(): boolean {
    return this.awaitingReconnectSync;
  }

  /**
   * True when the current connection has completed its Yjs sync handshake (`syncStep2` or
   * `room-reset`) and is not awaiting reconnect synchronization.
   */
  public get IsCurrentConnectionSynced(): boolean {
    if (this.transport === 'local-only') {
      return true;
    }
    return this.hasCompletedInitialSync && !this.awaitingReconnectSync && !this.liveSyncUnavailable;
  }

  public get LiveSyncUnavailable(): boolean {
    return this.liveSyncUnavailable;
  }

  public get HasPendingReconnect(): boolean {
    return this.reconnectTimer !== null;
  }

  public get ReconnectAttempts(): number {
    return this.reconnectAttempts;
  }

  public get IsReconnectExhausted(): boolean {
    return (
      this.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS &&
      !this.HasPendingReconnect &&
      (!this.socket || this.socket.readyState !== WebSocket.OPEN)
    );
  }

  public get LiveSyncErrorReason(): string {
    return this.liveSyncErrorReason;
  }

  public get OnLiveSyncUnavailable$(): Observable<boolean> {
    return this.liveSyncUnavailable$.asObservable();
  }

  /**
   * True only when live sync is not degraded/unavailable, the user has edit permission,
   * AND (either the session is local-only or the initial `syncStep2` handshake from
   * `/collaboration/yjs` has completed).
   */
  public get CanMutateDocument(): boolean {
    return (
      !this.liveSyncUnavailable &&
      this.canEdit &&
      (this.transport === 'local-only' || this.hasCompletedInitialSync)
    );
  }

  public get ContentChanged$(): Observable<string> {
    return this.contentChanged$.asObservable();
  }

  public get RemoteContent$(): Observable<string> {
    return this.contentChanged$.asObservable();
  }

  public get StatusChanged$(): Observable<CollaborationConnectionStatus> {
    return this.statusChanged$.asObservable();
  }

  public get CollaboratorsChanged$(): Observable<CollaboratorPresence[]> {
    return this.collaboratorsChanged$.asObservable();
  }

  public get VersionSaved$(): Observable<{ versionId: string; versionNumber: number }> {
    return this.versionSaved$.asObservable();
  }

  public get MergeConflict$(): Observable<CollaborationMergeConflictEvent> {
    return this.mergeConflict$.asObservable();
  }

  public get RoomResetConflict$(): Observable<CollaborationResetConflictDraft | null> {
    return this.roomResetConflict$.asObservable();
  }

  public get PendingResetConflictDraft(): CollaborationResetConflictDraft | null {
    return this.pendingResetConflictDraft;
  }

  public ApplyResetConflictDraft(): boolean {
    const draft = this.pendingResetConflictDraft;
    if (!draft || !this.CanMutateDocument) {
      return false;
    }
    try {
      this.SetContent(draft.LocalDraft);
    } catch (err) {
      LogError(err);
      return false;
    }
    this.pendingResetConflictDraft = null;
    this.roomResetConflict$.next(null);
    return true;
  }

  public DismissResetConflictDraft(): void {
    if (this.pendingResetConflictDraft !== null) {
      this.pendingResetConflictDraft = null;
      this.roomResetConflict$.next(null);
    }
  }

  public get RoomKind(): BrowserCollaborationRoomKind {
    return this.roomKind;
  }

  public get Capabilities(): BrowserCollaborationCapabilities | null {
    return this.capabilities;
  }

  public get CommentsInvalidated$(): Observable<CommentThreadInvalidationSignal> {
    return this.commentsInvalidated$.asObservable();
  }

  /**
   * Applies server-negotiated room kind and capability metadata from a minted ticket,
   * rebinding the selective `Y.UndoManager` when the room kind changes (§2.4.1–2.4.3).
   */
  public ApplyNegotiatedCapabilities(
    roomKind?: BrowserCollaborationRoomKind,
    capabilities?: BrowserCollaborationCapabilities | null,
  ): void {
    if (this.destroyed) {
      return;
    }
    const previousKind = this.roomKind;
    const previousTrusted = this.trustedRoomKind;
    const negotiatedKind = roomKind ?? capabilities?.RoomKind;
    if (negotiatedKind) {
      this.roomKind = negotiatedKind;
      this.trustedRoomKind = negotiatedKind;
    }
    if (capabilities !== undefined) {
      this.capabilities = capabilities;
    }
    if (this.roomKind !== previousKind || this.trustedRoomKind !== previousTrusted) {
      this.initUndoManager(this.Doc);
    }
    if (
      this.roomKind === 'workflow' &&
      this.capabilities &&
      this.capabilities.WorkflowVisualsWritable === false &&
      this.canEdit
    ) {
      this.canEdit = false;
      this.setLiveSyncUnavailable(
        false,
        'Upgraded Workflow draft requires a refreshed client for visual edits; opened read-only.',
      );
      this.setStatus('readonly');
    }
  }

  public get SuggestionsChanged$(): Observable<void> {
    return this.suggestionsChanged$.asObservable();
  }

  public GetSharedSuggestionsRaw(): Map<string, string> {
    return ReadSharedSuggestionsFromYDoc(this.Doc);
  }

  public SetSharedSuggestionRaw(id: string, serializedJson: string): void {
    if (this.destroyed || !this.CanMutateDocument || !id) {
      return;
    }
    if (this.roomKind === 'diagram' || this.roomKind === 'workflow') {
      return;
    }
    WriteSharedSuggestionToYDoc(this.Doc, id, serializedJson);
  }

  public DeleteSharedSuggestion(id: string): void {
    if (this.destroyed || !this.CanMutateDocument || !id) {
      return;
    }
    if (this.roomKind === 'diagram' || this.roomKind === 'workflow') {
      return;
    }
    if (this.Doc.getMap<string>('suggestions').has(id)) {
      DeleteSharedSuggestionFromYDoc(this.Doc, id);
    }
  }

  public get CanUndo(): boolean {
    return this.canUndo$.value;
  }

  public get CanRedo(): boolean {
    return this.canRedo$.value;
  }

  public get CanUndo$(): Observable<boolean> {
    return this.canUndo$.asObservable();
  }

  public get CanRedo$(): Observable<boolean> {
    return this.canRedo$.asObservable();
  }

  public Undo(): boolean {
    if (!this.CanMutateDocument || !this.undoManager || !this.undoManager.canUndo()) {
      return false;
    }
    this.undoManager.undo();
    this.syncUndoRedoSubjects();
    return true;
  }

  public Redo(): boolean {
    if (!this.CanMutateDocument || !this.undoManager || !this.undoManager.canRedo()) {
      return false;
    }
    this.undoManager.redo();
    this.syncUndoRedoSubjects();
    return true;
  }

  /**
   * Closes the current undo capture window so subsequent edits form a distinct undo step
   * (e.g., when moving focus between blocks, cells, or slides).
   */
  public StopUndoCapture(): void {
    this.undoManager?.stopCapturing();
  }

  public get Recoverable(): boolean {
    return this.recoverable;
  }

  public ResetReconnectAttempts(): void {
    this.reconnectAttempts = 0;
  }

  public get Status(): CollaborationConnectionStatus {
    return this.status;
  }

  public get CanEdit(): boolean {
    return this.canEdit;
  }

  public get IsDestroyed(): boolean {
    return this.destroyed;
  }

  /**
   * Updates the session's client-side edit capability after async permission resolution or `[readonly]` changes.
   */
  public SetCanEdit(canEdit: boolean): void {
    if (this.destroyed || this.status === 'revoked') {
      return;
    }
    this.canEdit = canEdit;
    const currentState = this.Awareness.getLocalState() ?? {};
    const userState =
      (currentState['user'] as {
        userId?: string | number;
        name?: string;
        email?: string;
        color?: string;
        activeBlockId?: string;
        canEdit?: boolean;
      } | undefined) ?? {};
    this.Awareness.setLocalStateField('user', {
      ...userState,
      canEdit,
    });
    if (this.liveSyncUnavailable) {
      this.setStatus('readonly');
    } else if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      this.setStatus(canEdit ? 'connected' : 'readonly');
    } else if (!canEdit && this.status !== 'error') {
      this.setStatus('readonly');
    } else if (
      this.status !== 'connecting' &&
      this.status !== 'error' &&
      this.status !== 'disconnected'
    ) {
      this.setStatus('local');
    }
  }

  /**
   * Returns the current string content of the shared Yjs `Y.Text('content')` CRDT
   * (or the reconstructed JSON when the room hosts a workflow, deck or workbook).
   */
  public GetContent(): string {
    if (this.trustedRoomKind === 'text') {
      const yText = this.Doc.getText('content').toString();
      if (yText.length === 0 && !this.seededInDoc) {
        return this.overrideSeedContent ?? this.initialSeedContent;
      }
      return yText;
    }
    if (HasDiagramCrdtContent(this.Doc)) {
      const reconstructedDiagram = ReconstructDiagramJsonFromCrdt(this.Doc);
      if (reconstructedDiagram !== null) {
        return reconstructedDiagram;
      }
      if (this.lastValidLocalContent !== null) {
        return this.lastValidLocalContent;
      }
      if (this.lastSyncedRemoteContent.length > 0) {
        return this.lastSyncedRemoteContent;
      }
    }
    const workflow = ReadWorkflowDraftMap(this.Doc.getMap<WorkflowMapValue>(WORKFLOW_DRAFT_MAP));
    if (workflow !== null) return workflow;
    const seedFallback = this.overrideSeedContent ?? this.initialSeedContent;
    return ReadEffectiveContentFromYDoc(
      this.Doc,
      this.seededInDoc,
      seedFallback,
      SpreadsheetEngine.Instance,
    );
  }

  constructor(
    artifactId: string,
    initialContent: string,
    user: {
      id: string;
      name: string;
      email?: string;
      color?: string;
      isAgent?: boolean;
      role?: string;
    },
    canEdit = true,
    deferInitialSeedForRemoteSync = false,
    endpointResolver?: (
      artifactId: string,
      wsUrlOverride?: string | null,
      provider?: IMetadataProvider | null,
    ) => Promise<ResolvedCollaborationEndpoint>,
    onMergeConflict?: (event: CollaborationMergeConflictEvent) => void,
    onDestroyed?: (session: DocumentCollaborationSession) => void,
    explicitRoomKind?: BrowserCollaborationRoomKind,
  ) {
    this.localUser = user;
    this.ArtifactID = artifactId;
    this.canEdit = canEdit;
    this.transport = deferInitialSeedForRemoteSync ? 'websocket' : 'local-only';
    this.hasCompletedInitialSync = this.transport === 'local-only';
    this.trustedRoomKind = explicitRoomKind ?? null;
    this.initialSeedContent =
      this.trustedRoomKind !== null && this.trustedRoomKind !== 'workbook'
        ? (initialContent ?? '')
        : SanitizeSpreadsheetContent(initialContent ?? '');
    this.roomKind = explicitRoomKind ?? this.inferInitialLocalRoomKind(this.initialSeedContent);
    this.lastSyncedRemoteContent = this.initialSeedContent;
    this.endpointResolver = endpointResolver;
    this.onMergeConflict = onMergeConflict;
    this.onDestroyed = onDestroyed;
    this.Doc = new Y.Doc();
    if (initialContent && this.transport === 'local-only') {
      this.Doc.transact(() => {
        this.seedDocument(this.initialSeedContent);
      }, 'init');
      this.seededInDoc = true;
    }

    this.Awareness = new awarenessProtocol.Awareness(this.Doc);
    this.Awareness.setLocalStateField('user', {
      userId: user.id,
      name: user.name,
      email: user.email,
      color: SanitizeAwarenessColor(user.color),
      canEdit,
      isAgent: user.isAgent,
      role: user.role,
    });

    this.bindDocObservers(this.Doc);
    this.initUndoManager(this.Doc);
    this.bindAwarenessObservers(this.Awareness);
  }

  private bindAwarenessObservers(awareness: awarenessProtocol.Awareness): void {
    this.detachAwarenessObservers(awareness);
    const changeHandler = (): void => {
      if (!this.destroyed && awareness === this.Awareness) {
        this.collaboratorsChanged$.next(this.GetCollaborators());
      }
    };
    const updateHandler = (
      changed: { added: number[]; updated: number[]; removed: number[] },
      origin: string | number | symbol | object | null | undefined,
    ): void => {
      if (
        this.destroyed ||
        awareness !== this.Awareness ||
        origin === 'remote' ||
        !this.socket ||
        this.socket.readyState !== WebSocket.OPEN
      ) {
        return;
      }
      const changedClients = changed.added.concat(changed.updated, changed.removed);
      if (changedClients.length === 0) {
        return;
      }
      this.socket.send(EncodeAwarenessUpdateFrame(awareness, changedClients));
    };
    this.awarenessChangeHandler = changeHandler;
    this.awarenessUpdateHandler = updateHandler;
    awareness.on('change', changeHandler);
    awareness.on('update', updateHandler);
  }

  private detachAwarenessObservers(awareness: awarenessProtocol.Awareness): void {
    if (this.awarenessChangeHandler) {
      awareness.off('change', this.awarenessChangeHandler);
      this.awarenessChangeHandler = null;
    }
    if (this.awarenessUpdateHandler) {
      awareness.off('update', this.awarenessUpdateHandler);
      this.awarenessUpdateHandler = null;
    }
  }

  private rebindAwarenessToDoc(nextDoc: Y.Doc): void {
    const prevAwareness = this.Awareness;
    const prevLocalState = prevAwareness.getLocalState();
    this.detachAwarenessObservers(prevAwareness);
    prevAwareness.destroy();

    const nextAwareness = new awarenessProtocol.Awareness(nextDoc);
    if (prevLocalState) {
      nextAwareness.setLocalState(prevLocalState);
    }
    this.Awareness = nextAwareness;
    this.bindAwarenessObservers(nextAwareness);
  }

  private bindDocObservers(doc: Y.Doc): void {
    const handler = (
      update: Uint8Array,
      origin: string | number | symbol | object | null | undefined,
    ): void => {
      if (doc !== this.Doc) {
        return;
      }
      if (HasStructuredSlideDeck(doc)) SyncContentTextFromSlideCrdt(doc);
      if (origin === 'remote') {
        const hasDiagram = HasDiagramCrdtContent(doc);
        if (hasDiagram || HasYDocStructuredContent(doc)) {
          if (this.trustedRoomKind === null) {
            if (hasDiagram && this.roomKind !== 'diagram') {
              this.roomKind = 'diagram';
              this.initUndoManager(doc);
            } else if (doc.getMap(WORKFLOW_DRAFT_MAP).size > 0 && this.roomKind !== 'workflow') {
              this.roomKind = 'workflow';
              this.initUndoManager(doc);
            }
          }
          this.seededInDoc = true;
          this.hasCompletedInitialSync = true;
          this.setLiveSyncUnavailable(false);
        }
      } else if (origin !== 'init') {
        const sent = this.sendYjsUpdate(update);
        if (!sent) {
          this.hasUnsentLocalEdits = true;
        }
      }
      const contentRead = this.tryReadContentSafe();
      if (contentRead.Ok) {
        if (origin !== 'remote' && origin !== 'init') {
          this.lastValidLocalContent = contentRead.Content;
        }
        this.contentChanged$.next(contentRead.Content);
      }
    };
    this.docUpdateHandler = handler;
    doc.on('update', handler);

    const suggestionsMap = doc.getMap<string>('suggestions');
    const suggestionsObs = (): void => {
      if (!this.destroyed && doc === this.Doc) {
        this.suggestionsChanged$.next();
      }
    };
    this.suggestionsMapRef = suggestionsMap;
    this.suggestionsObserver = suggestionsObs;
    suggestionsMap.observe(suggestionsObs);

    const commentsMap = doc.getMap<string>(DIAGRAM_COMMENTS_SIGNAL_ROOT);
    const commentsObs = (event: Y.YMapEvent<string>): void => {
      if (this.destroyed || doc !== this.Doc) {
        return;
      }
      event.keysChanged.forEach((threadKey) => {
        const revision = commentsMap.get(threadKey) ?? '';
        this.commentsInvalidated$.next({ ThreadKey: threadKey, Revision: revision });
      });
    };
    this.commentsMapRef = commentsMap;
    this.commentsObserver = commentsObs;
    commentsMap.observe(commentsObs);
  }

  private detachDocObservers(doc: Y.Doc): void {
    if (this.docUpdateHandler) {
      doc.off('update', this.docUpdateHandler);
      this.docUpdateHandler = null;
    }
    if (this.suggestionsMapRef && this.suggestionsObserver) {
      this.suggestionsMapRef.unobserve(this.suggestionsObserver);
      this.suggestionsMapRef = null;
      this.suggestionsObserver = null;
    }
    if (this.commentsMapRef && this.commentsObserver) {
      this.commentsMapRef.unobserve(this.commentsObserver);
      this.commentsMapRef = null;
      this.commentsObserver = null;
    }
  }

  private inferInitialLocalRoomKind(seedContent: string): BrowserCollaborationRoomKind {
    if (ParseWorkflowDraftContent(seedContent) !== null) {
      return 'workflow';
    }
    if (IsDiagramJsonPayload(seedContent)) {
      return 'diagram';
    }
    return 'text';
  }

  private resolveUndoScopesForKind(doc: Y.Doc): ConstructorParameters<typeof Y.UndoManager>[0] {
    switch (this.roomKind) {
      case 'diagram':
        return DIAGRAM_CONTENT_ROOT_NAMES.map((rootName) => doc.getMap<unknown>(rootName));
      case 'workflow':
        return [doc.getMap<WorkflowMapValue>(WORKFLOW_DRAFT_MAP)];
      case 'deck':
        return [
          doc.getMap<string>('deckMeta'),
          doc.getMap<string>('slidesById'),
          doc.getArray<string>('slideOrder'),
          doc.getText('content'),
        ];
      case 'workbook':
        return [
          doc.getMap<string>('workbookMeta'),
          doc.getMap<string>('worksheetsById'),
          doc.getArray<string>('sheetOrder'),
          doc.getMap<string>('sheetCellsByCoord'),
          doc.getText('content'),
        ];
      default:
        if (this.trustedRoomKind === 'text') {
          return [doc.getText('content')];
        }
        return [
          doc.getText('content'),
          doc.getMap<string>('slidesById'),
          doc.getArray<string>('slideOrder'),
          doc.getMap<string>('deckMeta'),
          doc.getMap<string>('sheetCellsByCoord'),
          doc.getMap<string>('worksheetsById'),
          doc.getArray<string>('sheetOrder'),
          doc.getMap<string>('workbookMeta'),
        ];
    }
  }

  private initUndoManager(doc: Y.Doc): void {
    this.destroyUndoManager();
    // Explicitly scope undo to content roots for this roomKind; NEVER include
    // `comments`, `suggestions`, `meta`, remote edits, server-repair, or Awareness (§2.4.2).
    const scopes = this.resolveUndoScopesForKind(doc);
    this.undoManager = new Y.UndoManager(scopes, {
      trackedOrigins: new Set<string>(['local']),
      captureTimeout: 500,
    });
    if (this.roomKind === 'diagram') {
      this.disposeDiagramUndoGuard = AttachDiagramUndoRowGuard(doc, this.undoManager);
    }
    this.undoManager.on('stack-item-added', this.undoStateListener);
    this.undoManager.on('stack-item-popped', this.undoStateListener);
    this.undoManager.on('stack-cleared', this.undoStateListener);
    this.syncUndoRedoSubjects();
  }

  private destroyUndoManager(): void {
    if (this.disposeDiagramUndoGuard) {
      this.disposeDiagramUndoGuard();
      this.disposeDiagramUndoGuard = null;
    }
    if (this.undoManager) {
      this.undoManager.off('stack-item-added', this.undoStateListener);
      this.undoManager.off('stack-item-popped', this.undoStateListener);
      this.undoManager.off('stack-cleared', this.undoStateListener);
      this.undoManager.destroy();
      this.undoManager = null;
    }
    if (!this.destroyed) {
      if (this.canUndo$.value) {
        this.canUndo$.next(false);
      }
      if (this.canRedo$.value) {
        this.canRedo$.next(false);
      }
    }
  }

  private syncUndoRedoSubjects(): void {
    if (this.destroyed) {
      return;
    }
    const nextCanUndo = this.undoManager?.canUndo() ?? false;
    const nextCanRedo = this.undoManager?.canRedo() ?? false;
    if (this.canUndo$.value !== nextCanUndo) {
      this.canUndo$.next(nextCanUndo);
    }
    if (this.canRedo$.value !== nextCanRedo) {
      this.canRedo$.next(nextCanRedo);
    }
  }

  private tryReadContentSafe(): { Ok: boolean; Content: string; ErrorMessage?: string } {
    try {
      if ((this.roomKind === 'diagram' || HasDiagramCrdtContent(this.Doc)) && HasDiagramCrdtContent(this.Doc)) {
        const reconstructedDiagram = ReconstructDiagramJsonFromCrdt(this.Doc);
        if (reconstructedDiagram === null) {
          return {
            Ok: false,
            Content: '',
            ErrorMessage: 'Diagram CRDT state could not be reconstructed into a valid document.',
          };
        }
      }
      return { Ok: true, Content: this.GetContent() };
    } catch (err) {
      return {
        Ok: false,
        Content: '',
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private serializeRawDocFallbackForConflict(): string | null {
    try {
      if (this.roomKind === 'diagram' || HasDiagramCrdtContent(this.Doc)) {
        const raw = ReadRawDiagramFromCrdt(this.Doc);
        if (raw.Found && raw.Raw) {
          return JSON.stringify(raw.Raw);
        }
      }
      const fallbackRoots: Record<string, unknown> = {};
      for (const [rootName, shared] of this.Doc.share.entries()) {
        if (shared instanceof Y.Map || shared instanceof Y.Array || shared instanceof Y.Text) {
          fallbackRoots[rootName] = shared.toJSON();
        }
      }
      return Object.keys(fallbackRoots).length > 0 ? JSON.stringify(fallbackRoots) : null;
    } catch {
      return null;
    }
  }

  private captureUnsentLocalDraftForReset(
    baseBeforeReset: string,
  ): { Draft: string; FallbackReason?: string } | null {
    const liveRead = this.tryReadContentSafe();
    const hasUnreconciled =
      this.hasUnsentLocalEdits ||
      (this.awaitingReconnectSync && (!liveRead.Ok || liveRead.Content !== baseBeforeReset));
    if (!hasUnreconciled) {
      return null;
    }
    if (liveRead.Ok) {
      return { Draft: liveRead.Content };
    }
    const reason =
      liveRead.ErrorMessage || 'Local document state could not be reconstructed before room reset.';
    if (this.lastValidLocalContent !== null && this.lastValidLocalContent !== baseBeforeReset) {
      return {
        Draft: this.lastValidLocalContent,
        FallbackReason: `Recovered last valid local draft after reconstruction failed: ${reason}`,
      };
    }
    const rawSnapshot = this.serializeRawDocFallbackForConflict();
    if (rawSnapshot !== null) {
      return {
        Draft: rawSnapshot,
        FallbackReason: `Recovered raw CRDT state after reconstruction failed: ${reason}`,
      };
    }
    if (this.lastValidLocalContent !== null) {
      return {
        Draft: this.lastValidLocalContent,
        FallbackReason: `Recovered last valid local draft after reconstruction failed: ${reason}`,
      };
    }
    return null;
  }

  /**
   * Replaces `YDoc` with a fresh `new Y.Doc()`, applies a server `'room-reset'` payload without
   * destroying `this.Awareness`, preserves any unsent local line edits on top of the reset baseline,
   * rebinds observers, and emits `RemoteContent$` / `ContentChanged$`.
   */
  public ApplyRoomReset(payload: string): void {
    if (this.destroyed) {
      return;
    }
    const baseBeforeReset = this.lastSyncedRemoteContent;
    const unsentLocalDraft = this.captureUnsentLocalDraftForReset(baseBeforeReset);

    // Stage resets before tearing down the active editor. A malformed snapshot must never
    // replace a valid Diagram or Workflow room or silently switch the session back to Y.Text.
    const nextDoc = new Y.Doc();
    let seeded = false;
    if (this.roomKind === 'diagram') {
      const hydratedBinary = this.tryApplyBinaryUpdateToDoc(nextDoc, payload);
      if (hydratedBinary && HasDiagramCrdtContent(nextDoc)) {
        seeded = true;
      } else if (PopulateDiagramCrdt(nextDoc, payload, { Origin: 'remote' })) {
        seeded = true;
      }
      if (!seeded || nextDoc.getText('content').length > 0 || ReconstructDiagramJsonFromCrdt(nextDoc) === null) {
        nextDoc.destroy();
        this.setLiveSyncUnavailable(true, 'Invalid Diagram room reset. Reconnect to resync the diagram.');
        return;
      }
    } else {
      const allowWorkflowRoot = this.trustedRoomKind === null || this.trustedRoomKind === 'workflow';
      const workflow = allowWorkflowRoot ? nextDoc.getMap<WorkflowMapValue>(WORKFLOW_DRAFT_MAP) : null;
      const binaryApplied = this.tryApplyBinaryUpdateToDoc(nextDoc, payload);
      if (binaryApplied && this.trustedRoomKind === null && HasDiagramCrdtContent(nextDoc)) {
        this.roomKind = 'diagram';
        seeded = true;
      } else if (binaryApplied && (HasYDocStructuredContent(nextDoc) || (workflow?.size ?? 0) > 0)) {
        seeded = true;
      } else {
        const hydrateKind =
          this.trustedRoomKind ?? (this.roomKind === 'text' ? undefined : this.roomKind);
        seeded =
          (workflow !== null &&
            WriteWorkflowDraftMap(workflow, payload, () => new Y.Map<WorkflowMapValue>())) ||
          HydrateYDocFromRoomResetPayload(nextDoc, payload, hydrateKind);
      }
      if (this.roomKind === 'workflow' || (workflow?.size ?? 0) > 0) {
        if (
          !workflow ||
          nextDoc.getText('content').length ||
          !ParseWorkflowDraftContent(ReadWorkflowDraftMap(workflow) ?? '')
        ) {
          nextDoc.destroy();
          this.setLiveSyncUnavailable(true, 'Invalid Workflow room reset. Reconnect to resync the draft.');
          return;
        }
        this.roomKind = 'workflow';
      }
    }
    const previousDoc = this.Doc;
    this.destroyUndoManager();
    this.detachDocObservers(previousDoc);

    this.Doc = nextDoc;
    this.seededInDoc = seeded;
    this.overrideSeedContent = null;

    this.hasCompletedInitialSync = true;
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      this.reconnectAttempts = 0;
    }
    this.setLiveSyncUnavailable(false);
    if (this.status === 'readonly' && this.canEdit) {
      this.status = 'local';
    }
    this.hasUnsentLocalEdits = false;
    this.awaitingReconnectSync = false;
    this.lastValidLocalContent = null;
    const resetRead = this.tryReadContentSafe();
    const resetBaseline = resetRead.Ok ? resetRead.Content : '';
    this.lastSyncedRemoteContent = resetBaseline;

    this.bindDocObservers(nextDoc);
    this.initUndoManager(nextDoc);
    this.rebindAwarenessToDoc(nextDoc);
    previousDoc.destroy();

    // Preserve diverged unsent local edits in pendingResetConflictDraft for explicit recovery
    // instead of blindly appending lines at EOF or silently discarding structured JSON drafts.
    if (
      unsentLocalDraft !== null &&
      unsentLocalDraft.Draft !== baseBeforeReset &&
      unsentLocalDraft.Draft !== resetBaseline &&
      (this.canEdit || unsentLocalDraft.FallbackReason !== undefined)
    ) {
      this.pendingResetConflictDraft = {
        ArtifactID: this.ArtifactID,
        BaseBeforeReset: baseBeforeReset,
        LocalDraft: unsentLocalDraft.Draft,
        ResetBaseline: resetBaseline,
        CapturedAt: new Date().toISOString(),
        ...(unsentLocalDraft.FallbackReason ? { RecoveryFallbackReason: unsentLocalDraft.FallbackReason } : {}),
      };
      this.roomResetConflict$.next(this.pendingResetConflictDraft);
    }

    this.statusChanged$.next(this.status);
    if (resetRead.Ok) {
      this.contentChanged$.next(resetBaseline);
    }
    this.suggestionsChanged$.next();
  }

  /**
   * Resets unsent local CRDT items after an out-of-band server commit (`CommitInlineEditOnServer`
   * while the WebSocket is disconnected) so a subsequent reconnect receives the server's state
   * cleanly without duplicating items committed over HTTP.
   */
  public AdoptOutOfBandCommittedContent(committedContent: string): void {
    if (this.destroyed || this.transport !== 'websocket') {
      return;
    }
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      return;
    }
    if (this.roomKind === 'workflow' && !ParseWorkflowDraftContent(committedContent)) {
      throw new Error('Invalid Workflow draft content.');
    }
    if (this.roomKind === 'diagram' && !IsDiagramJsonPayload(committedContent)) {
      throw new Error('Invalid Diagram document content.');
    }
    const previousDoc = this.Doc;
    this.destroyUndoManager();
    this.detachDocObservers(previousDoc);
    const nextDoc = new Y.Doc();
    this.Doc = nextDoc;
    this.seededInDoc = false;
    this.overrideSeedContent = committedContent;
    this.lastSyncedRemoteContent = committedContent;
    this.lastValidLocalContent = null;
    this.hasUnsentLocalEdits = false;
    this.awaitingReconnectSync = false;
    this.hasCompletedInitialSync = false;
    this.bindDocObservers(nextDoc);
    this.initUndoManager(nextDoc);
    this.rebindAwarenessToDoc(nextDoc);
    previousDoc.destroy();
    this.statusChanged$.next(this.status);
  }

  /**
   * Acquires a single-use collaboration ticket (when `GraphQLDataProvider` is configured)
   * and connects to the MJServer `/collaboration/yjs` WebSocket endpoint with automatic
   * exponential-backoff reconnection on transient disconnects.
   */
  public async Connect(wsUrl?: string | null, provider?: IMetadataProvider | null): Promise<void> {
    const is4401Retry = this.retrying4401;
    this.retrying4401 = false;
    if (!is4401Retry) {
      this.hasRetried4401Ticket = false;
    }
    if (this.destroyed || typeof WebSocket === 'undefined') {
      if (this.transport === 'local-only') {
        this.ensureLocalSeedIfUnseeded();
      }
      if (!this.destroyed) {
        this.setStatus(this.canEdit ? 'local' : 'readonly');
      }
      return;
    }

    this.configuredWsUrlOverride = wsUrl ?? null;
    this.configuredProvider = provider ?? null;
    const generation = ++this.connectGeneration;
    this.clearReconnectTimer();

    let targetWsUrl = wsUrl ?? '';
    try {
      if (this.endpointResolver) {
        const resolved = await this.endpointResolver(this.ArtifactID, wsUrl, provider);
        if (this.destroyed || generation !== this.connectGeneration) {
          return;
        }
        if (resolved.Mode === 'revoked') {
          this.canEdit = false;
          this.recoverable = false;
          this.clearReconnectTimer();
          this.closeActiveSocketWithoutReconnect();
          this.setStatus('revoked');
          return;
        }
        if (resolved.Mode === 'local' || !resolved.WsUrl) {
          if (resolved.LiveSyncUnavailable === true) {
            this.setLiveSyncUnavailable(true, resolved.LiveSyncErrorReason ?? '');
            this.recoverable = false;
            this.clearReconnectTimer();
            this.setStatus('readonly');
            return;
          }
          this.recoverable = true;
          this.setLiveSyncUnavailable(false);
          if (resolved.LiveSyncErrorReason) {
            this.liveSyncErrorReason = resolved.LiveSyncErrorReason;
          }
          if (resolved.HasBackend === false && this.transport === 'local-only') {
            this.ensureLocalSeedIfUnseeded();
          }
          this.setStatus(this.canEdit ? 'local' : 'readonly');
          if (
            resolved.HasBackend === true ||
            (resolved.HasBackend !== false && this.transport === 'websocket')
          ) {
            this.scheduleReconnect();
          }
          return;
        }
        if (resolved.RoomKind || resolved.Capabilities) {
          this.ApplyNegotiatedCapabilities(resolved.RoomKind, resolved.Capabilities ?? null);
        }
        if (resolved.CanEdit === false) {
          this.canEdit = false;
        }
        this.recoverable = true;
        this.setLiveSyncUnavailable(false);
        this.transport = 'websocket';
        targetWsUrl = resolved.WsUrl;
      } else if (!targetWsUrl) {
        if (this.transport === 'local-only') {
          this.ensureLocalSeedIfUnseeded();
        }
        this.setStatus(this.canEdit ? 'local' : 'readonly');
        return;
      } else {
        this.recoverable = true;
        this.transport = 'websocket';
      }

      if (this.destroyed || generation !== this.connectGeneration) {
        return;
      }

      this.closeActiveSocketWithoutReconnect();

      this.setStatus('connecting');
      const ws = new WebSocket(targetWsUrl);
      ws.binaryType = 'arraybuffer';
      this.socket = ws;

      ws.onopen = () => {
        if (this.destroyed || this.socket !== ws) {
          ws.close();
          return;
        }
        this.recoverable = true;
        this.awaitingReconnectSync = true;
        this.expectedSyncReplies = 1;
        this.editConfirmationRequested = false;
        this.setLiveSyncUnavailable(false);
        this.clearReconnectTimer();
        this.setStatus(this.canEdit ? 'connected' : 'readonly');

        // Standard Yjs state-vector handshake: send sync-step-1 (stateVector).
        // Server responds with sync-step-2 + its own sync-step-1, and ApplyBinaryFrame
        // replies with client sync-step-2 (missing client updates) without full-doc resends.
        this.sendSyncStep1(ws);
        ws.send(EncodeAwarenessUpdateFrame(this.Awareness, [this.Awareness.clientID]));
      };

      ws.onmessage = (event: MessageEvent) => {
        if (this.destroyed) {
          return;
        }
        if (typeof event.data === 'string') {
          const msg = SafeJSONParse<CollaborationControlFramePayload>(event.data);
          if (msg) {
            this.handleControlPayload(msg);
          }
          return;
        }
        if (event.data instanceof ArrayBuffer) {
          this.ApplyBinaryFrame(new Uint8Array(event.data));
        } else if (ArrayBuffer.isView(event.data)) {
          this.ApplyBinaryFrame(
            new Uint8Array(event.data.buffer, event.data.byteOffset, event.data.byteLength),
          );
        }
      };

      ws.onclose = (event: CloseEvent) => {
        if (this.socket === ws) {
          this.socket = null;
        }
        if (this.destroyed || this.status === 'revoked' || !this.recoverable) {
          return;
        }
        if (event.code === 4403) {
          this.canEdit = false;
          this.recoverable = false;
          this.clearReconnectTimer();
          this.setStatus('revoked');
          return;
        }
        this.recoverable = true;
        if (event.code === 4401) {
          this.clearReconnectTimer();
          if (!this.hasRetried4401Ticket && this.endpointResolver) {
            this.hasRetried4401Ticket = true;
            this.retrying4401 = true;
            this.setStatus('connecting');
            void this.Connect(this.configuredWsUrlOverride, this.configuredProvider);
            return;
          }
          this.setLiveSyncUnavailable(true, 'Collaboration ticket expired. Please refresh to reconnect.');
          this.recoverable = false;
          this.setStatus('readonly');
          return;
        }
        this.awaitingReconnectSync = true;
        this.setStatus(this.canEdit ? 'local' : 'readonly');
        this.scheduleReconnect();
      };

      ws.onerror = () => {
        if (!this.destroyed && this.status === 'connecting') {
          this.setStatus(this.canEdit ? 'local' : 'readonly');
        }
      };
    } catch (err) {
      LogError(err);
      this.recoverable = true;
      this.setStatus(this.canEdit ? 'local' : 'readonly');
      if (this.transport === 'websocket') {
        this.scheduleReconnect();
      }
    }
  }

  /**
   * Resets automatic exponential-backoff exhaustion (`reconnectAttempts = 0`) and immediately
   * attempts a fresh ticket-authenticated WebSocket connection.
   */
  public async Retry(wsUrl?: string | null, provider?: IMetadataProvider | null): Promise<void> {
    if (this.destroyed) {
      return;
    }
    this.clearReconnectTimer();
    this.reconnectAttempts = 0;
    this.recoverable = true;
    const nextWsUrl = wsUrl !== undefined ? wsUrl : this.configuredWsUrlOverride;
    const nextProvider = provider !== undefined ? provider : this.configuredProvider;
    await this.Connect(nextWsUrl, nextProvider);
  }

  /**
   * Alias for {@link Retry} that resets reconnect backoff attempts and reconnects immediately.
   */
  public async Reconnect(wsUrl?: string | null, provider?: IMetadataProvider | null): Promise<void> {
    await this.Retry(wsUrl, provider);
  }

  private tryApplyBinaryUpdateToDoc(targetDoc: Y.Doc, payload: string): boolean {
    const trimmed = (payload ?? '').trim();
    if (!trimmed || trimmed.startsWith('{') || !/^[A-Za-z0-9+/=_-]+$/.test(trimmed)) {
      return false;
    }
    try {
      const normalized = trimmed.replace(/-/g, '+').replace(/_/g, '/');
      let bytes: Uint8Array;
      if (typeof atob === 'function') {
        const bin = atob(normalized);
        bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) {
          bytes[i] = bin.charCodeAt(i);
        }
      } else {
        bytes = new Uint8Array(Buffer.from(normalized, 'base64'));
      }
      if (bytes.byteLength === 0) {
        return false;
      }
      Y.applyUpdate(targetDoc, bytes, 'remote');
      return true;
    } catch {
      return false;
    }
  }

  private writeWorkflow(content: string): boolean {
    if (this.trustedRoomKind !== null && this.trustedRoomKind !== 'workflow') {
      return false;
    }
    const written = WriteWorkflowDraftMap(
      this.Doc.getMap<WorkflowMapValue>(WORKFLOW_DRAFT_MAP), content, () => new Y.Map<WorkflowMapValue>(),
    );
    if (!written && this.roomKind === 'workflow') throw new Error('Invalid Workflow draft content.');
    if (written && this.roomKind !== 'workflow') {
      this.roomKind = 'workflow';
      this.initUndoManager(this.Doc);
    }
    return written;
  }

  private seedDocument(content: string): void {
    const safeContent =
      this.trustedRoomKind !== null && this.trustedRoomKind !== 'workbook'
        ? content
        : SanitizeSpreadsheetContent(content);
    if (this.trustedRoomKind !== null) {
      switch (this.trustedRoomKind) {
        case 'diagram':
          if (!PopulateDiagramCrdt(this.Doc, safeContent)) {
            throw new Error('Invalid Diagram document content.');
          }
          return;
        case 'workflow':
          this.writeWorkflow(safeContent);
          return;
        case 'text':
          this.Doc.getText('content').insert(0, safeContent);
          return;
        case 'deck':
          PopulateSlideDeckCrdt(this.Doc, safeContent);
          this.Doc.getText('content').insert(0, safeContent);
          return;
        case 'workbook':
          this.Doc.getText('content').insert(0, safeContent);
          PopulateSpreadsheetCrdt(this.Doc, safeContent);
          return;
      }
    }
    if (this.roomKind === 'diagram') {
      if (!PopulateDiagramCrdt(this.Doc, safeContent)) {
        throw new Error('Invalid Diagram document content.');
      }
      return;
    }
    if (this.writeWorkflow(safeContent)) return;
    PopulateSlideDeckCrdt(this.Doc, safeContent);
    this.Doc.getText('content').insert(0, safeContent);
    PopulateSpreadsheetCrdt(this.Doc, safeContent);
  }

  /**
   * Commits a validated `DiagramDocument` into the seven keyed `Y.Map` roots in ONE `'local'`
   * Yjs transaction without touching `Y.Text('content')` (§2.4.1–2.4.2). Diffs against
   * `baselineDoc` (or the current materialized document) so concurrent remote edits and
   * materialization-suppressed raw rows (such as retained orphan edges) are preserved (F-3).
   */
  public CommitDiagramDocument(nextDoc: DiagramDocument, baselineDoc?: DiagramDocument | null): boolean {
    if (!this.CanMutateDocument || this.applyingRemote) {
      return false;
    }
    if (this.trustedRoomKind !== null && this.trustedRoomKind !== 'diagram') {
      return false;
    }
    let validatedJson: string;
    try {
      validatedJson = ExportDiagramToJson(ImportDiagramFromJson(ExportDiagramToJson(nextDoc, false)), false);
    } catch {
      return false;
    }
    if (this.roomKind !== 'diagram') {
      this.roomKind = 'diagram';
      this.initUndoManager(this.Doc);
    }
    const effectiveBaseline =
      baselineDoc !== undefined
        ? baselineDoc
        : (ReadDiagramFromCrdt(this.Doc)?.Document ?? null);
    this.seededInDoc = true;
    return PopulateDiagramCrdt(this.Doc, validatedJson, {
      Origin: 'local',
      BaselineDocument: effectiveBaseline,
      PreserveConcurrentAdditions: effectiveBaseline !== null,
    });
  }

  private writeStructuredSetContentForTrustedKind(newMarkdown: string): void {
    switch (this.trustedRoomKind) {
      case 'workflow':
        this.writeWorkflow(newMarkdown);
        return;
      case 'text':
        ApplyMinimalTextDiffToYText(this.Doc.getText('content'), newMarkdown);
        return;
      case 'deck':
        PopulateSlideDeckCrdt(this.Doc, newMarkdown);
        if (HasStructuredSlideDeck(this.Doc)) return;
        ApplyMinimalTextDiffToYText(this.Doc.getText('content'), newMarkdown);
        return;
      case 'workbook':
        ApplyMinimalTextDiffToYText(this.Doc.getText('content'), newMarkdown);
        PopulateSpreadsheetCrdt(this.Doc, newMarkdown);
        return;
    }
  }

  /** Workflow & Diagram fields live in shared maps, so two edits never splice overlapping serialized JSON. */
  public SetContent(newMarkdown: string): void {
    if (!this.CanMutateDocument || this.applyingRemote) {
      return;
    }
    if (this.trustedRoomKind === null || this.trustedRoomKind === 'workbook') {
      newMarkdown = SanitizeSpreadsheetContent(newMarkdown);
    }
    if (this.roomKind === 'diagram') {
      this.seededInDoc = true;
      const currentBaseline = ReadDiagramFromCrdt(this.Doc)?.Document ?? null;
      const applied = PopulateDiagramCrdt(this.Doc, newMarkdown, {
        Origin: 'local',
        BaselineDocument: currentBaseline,
        PreserveConcurrentAdditions: currentBaseline !== null,
      });
      if (!applied) {
        throw new Error('Invalid Diagram document content.');
      }
      return;
    }
    if (this.roomKind !== 'workflow' && this.ContentText.toString() === newMarkdown) {
      return;
    }
    this.seededInDoc = true;

    this.Doc.transact(() => {
      if (this.trustedRoomKind !== null) {
        this.writeStructuredSetContentForTrustedKind(newMarkdown);
        return;
      }
      if (this.writeWorkflow(newMarkdown)) return;
      PopulateSlideDeckCrdt(this.Doc, newMarkdown);
      if (HasStructuredSlideDeck(this.Doc)) return;
      ApplyMinimalTextDiffToYText(this.Doc.getText('content'), newMarkdown);
      PopulateSpreadsheetCrdt(this.Doc, newMarkdown);
    }, 'local');
  }

  /**
   * Repair a single slide and splice its continuations into the live order.
   * Slide numbers are derived from that order on read. Writing even unchanged
   * downstream entries here would compete with peers editing those slides.
   */
  public ApplyScopedSlideRepairTransaction(updatedSlide: SlideSpec, insertedSlides: readonly SlideSpec[]): boolean {
    if (this.destroyed || !this.CanMutateDocument || this.applyingRemote) return false;
    const byId = this.Doc.getMap<string>('slidesById');
    const order = this.Doc.getArray<string>('slideOrder');
    const position = order.toArray().indexOf(updatedSlide.SlideID);
    const ids = insertedSlides.map(slide => slide.SlideID);
    const others = [...byId.keys()].filter(id => id !== updatedSlide.SlideID).map(SlideID => ({ SlideID }));
    if (SlideIdentityErrors([...others, updatedSlide, ...insertedSlides]).length) return false;
    if (position < 0 || !byId.has(updatedSlide.SlideID) ||
        new Set(ids).size !== ids.length || ids.some(id => !id || byId.has(id))) {
      return false;
    }
    this.Doc.transact(() => {
      byId.set(updatedSlide.SlideID, JSON.stringify(updatedSlide));
      for (const slide of insertedSlides) byId.set(slide.SlideID, JSON.stringify(slide));
      if (ids.length) order.insert(position + 1, ids);
    }, 'local');
    return true;
  }

  /**
   * Surgically updates a single slide in `slidesById` (`Y.Map`) and appends its `SlideID` to `slideOrder` (`Y.Array`)
   * if not yet present, enabling conflict-free concurrent multi-slide editing (`Accept #1`).
   */
  public UpdateSlideInDeck(slide: SlideSpec, fullDeckFallback?: SlideDeckSpec): void {
    if (!this.CanMutateDocument || this.applyingRemote) {
      return;
    }
    this.seededInDoc = true;
    UpdateSlideInYDoc(this.Doc, slide, fullDeckFallback);
  }

  /**
   * Reorders the presentation deck via the shared `slideOrder` (`Y.Array<string>`) CRDT
   * without overwriting individual slide contents in `slidesById` (`Accept #1`).
   */
  public ReorderSlidesInDeck(orderedSlideIds: string[], fullDeckFallback?: SlideDeckSpec): void {
    if (!this.CanMutateDocument || this.applyingRemote) {
      return;
    }
    this.seededInDoc = true;
    ReorderSlidesInYDoc(this.Doc, orderedSlideIds, fullDeckFallback);
  }

  /**
   * Deletes a slide by `slideId` from `slidesById` (`Y.Map`) and `slideOrder` (`Y.Array`).
   */
  public DeleteSlideFromDeck(slideId: string, fullDeckFallback?: SlideDeckSpec): void {
    if (!this.CanMutateDocument || this.applyingRemote) {
      return;
    }
    this.seededInDoc = true;
    DeleteSlideFromYDoc(this.Doc, slideId, fullDeckFallback);
  }

  /**
   * Updates deck-level metadata (`Title`, `Subtitle`, `AspectRatio`, `Theme`, `Master`) in `deckMeta` (`Y.Map`)
   * without touching individual slide entries in `slidesById`.
   */
  public UpdateDeckMeta(deck: SlideDeckSpec): void {
    if (!this.CanMutateDocument || this.applyingRemote) {
      return;
    }
    this.seededInDoc = true;
    UpdateDeckMetaInYDoc(this.Doc, deck);
  }

  /**
   * Surgically updates a single spreadsheet cell in `sheetCellsByCoord` (`Y.Map`) keyed by
   * `${sheetId}::${cell.RowID}::${cell.ColumnID}` (`§ 6.2`, `Accept #1`).
   */
  public UpdateSpreadsheetCell(
    sheetId: string,
    cell: SpreadsheetCellSpec,
    fullWorkbookFallback?: WorkbookSpec,
  ): void {
    if (!this.CanMutateDocument || this.applyingRemote) {
      return;
    }
    this.seededInDoc = true;
    const syncText = !this.socket || this.socket.readyState !== WebSocket.OPEN;
    UpdateSpreadsheetCellInYDoc(this.Doc, sheetId, cell, fullWorkbookFallback, syncText);
  }

  /**
   * Deletes a single spreadsheet cell from `sheetCellsByCoord` (`Y.Map`).
   */
  public DeleteSpreadsheetCell(
    sheetId: string,
    rowId: string,
    colId: string,
    fullWorkbookFallback?: WorkbookSpec,
  ): void {
    if (!this.CanMutateDocument || this.applyingRemote) {
      return;
    }
    this.seededInDoc = true;
    const syncText = !this.socket || this.socket.readyState !== WebSocket.OPEN;
    DeleteSpreadsheetCellInYDoc(this.Doc, sheetId, rowId, colId, fullWorkbookFallback, syncText);
  }

  /**
   * Applies a batch of spreadsheet cell updates and deletions inside a single `'local'`
   * Yjs transaction so multi-cell paste or range clear forms one atomic undo/redo step.
   */
  public BatchUpdateSpreadsheetCells(
    sheetId: string,
    updates: ReadonlyArray<SpreadsheetCellSpec>,
    deletes: ReadonlyArray<{ rowId: string; colId: string }> = [],
    fullWorkbookFallback?: WorkbookSpec,
  ): void {
    if (!this.CanMutateDocument || this.applyingRemote) {
      return;
    }
    if (updates.length === 0 && deletes.length === 0) {
      return;
    }
    this.seededInDoc = true;
    const syncText = !this.socket || this.socket.readyState !== WebSocket.OPEN;
    BatchUpdateSpreadsheetCellsInYDoc(this.Doc, sheetId, updates, deletes, fullWorkbookFallback, syncText);
  }

  /**
   * Surgically updates worksheet structural metadata in `worksheetsById` (`Y.Map`).
   */
  public UpdateWorksheetStructure(
    sheet: WorksheetSpec,
    fullWorkbookFallback?: WorkbookSpec,
  ): void {
    if (!this.CanMutateDocument || this.applyingRemote) {
      return;
    }
    this.seededInDoc = true;
    const syncText = !this.socket || this.socket.readyState !== WebSocket.OPEN;
    UpdateWorksheetStructureInYDoc(this.Doc, sheet, fullWorkbookFallback, syncText);
  }

  /**
   * Updates workbook-level metadata in `workbookMeta` (`Y.Map`) and `sheetOrder` (`Y.Array`).
   */
  public UpdateWorkbookMetadata(workbook: WorkbookSpec): void {
    if (!this.CanMutateDocument || this.applyingRemote) {
      return;
    }
    this.seededInDoc = true;
    const syncText = !this.socket || this.socket.readyState !== WebSocket.OPEN;
    UpdateWorkbookMetadataInYDoc(this.Doc, workbook, syncText);
  }

  /**
   * Sends a `save-version` control frame (`MSG_CONTROL = 2`) to the collaboration server
   * to compact the active room into a new immutable `MJ: Artifact Versions` record.
   */
  public RequestSaveVersion(thumbnailDataUrl?: string | null): boolean {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN || !this.canEdit) {
      return false;
    }
    this.socket.send(EncodeControlSaveVersionFrame(thumbnailDataUrl));
    return true;
  }

  /**
   * Broadcasts the user's currently focused block ID to collaborators via Yjs awareness.
   */
  public SetActiveBlock(blockId: string | undefined): void {
    const currentState = this.Awareness.getLocalState() ?? {};
    const userState =
      (currentState['user'] as {
        userId?: string | number;
        name?: string;
        email?: string;
        color?: string;
        activeBlockId?: string;
        canEdit?: boolean;
      } | undefined) ?? {};
    this.Awareness.setLocalStateField('user', {
      ...userState,
      activeBlockId: blockId,
    });
  }

  /**
   * Returns all active collaborators from the Yjs Awareness state map.
   */
  public GetCollaborators(): CollaboratorPresence[] {
    return ExtractCollaboratorsFromAwareness(this.Awareness);
  }

  /**
   * Cleanly cancels any pending reconnect timer, closes the WebSocket, and destroys the Yjs document.
   */
  public Destroy(): void {
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      awarenessProtocol.removeAwarenessStates(this.Awareness, [this.Awareness.clientID], 'local');
    }
    this.destroyed = true;
    this.connectGeneration++;
    this.clearReconnectTimer();
    this.closeActiveSocketWithoutReconnect();
    this.detachAwarenessObservers(this.Awareness);
    this.detachDocObservers(this.Doc);
    this.contentChanged$.complete();
    this.statusChanged$.complete();
    this.collaboratorsChanged$.complete();
    this.versionSaved$.complete();
    this.mergeConflict$.complete();
    this.roomResetConflict$.complete();
    this.suggestionsChanged$.complete();
    this.commentsInvalidated$.complete();
    this.liveSyncUnavailable$.complete();
    this.destroyUndoManager();
    this.canUndo$.complete();
    this.canRedo$.complete();
    this.Awareness.destroy();
    this.Doc.destroy();
    this.onDestroyed?.(this);
  }

  /**
   * Applies an incoming `y-protocols` binary frame (`sync = 0`, `awareness = 1`,
   * `control = 2`, or `permission-status = 3`) from the collaboration server.
   */
  public ApplyBinaryFrame(frame: Uint8Array): void {
    const preRead = this.tryReadContentSafe();
    const hadUnreconciledLocalEdits =
      (this.hasUnsentLocalEdits || this.awaitingReconnectSync) &&
      (!preRead.Ok || this.hasUnreconciledLocalEdits(preRead.Content));
    this.applyingRemote = true;
    let decoded;
    try {
      decoded = DecodeCollaborationBinaryFrame(frame, this.Doc, this.Awareness);
    } finally {
      this.applyingRemote = false;
    }

    if (decoded.Kind === 'sync') {
      if (decoded.ReplyFrame && this.socket?.readyState === WebSocket.OPEN) {
        this.socket.send(decoded.ReplyFrame);
      }
      if (decoded.SyncMessageType === syncProtocol.messageYjsSyncStep2) {
        this.hasCompletedInitialSync = true;
        this.hasRetried4401Ticket = false;
        this.reconnectAttempts = 0;
        this.setLiveSyncUnavailable(false);
        this.overrideSeedContent = null;
        if (
          this.transport === 'local-only' &&
          !this.seededInDoc &&
          this.ContentText.length === 0 &&
          this.initialSeedContent.length > 0 &&
          this.canEdit
        ) {
          this.seededInDoc = true;
          this.Doc.transact(() => {
            this.seedDocument(this.initialSeedContent);
          }, 'local');
        } else if (decoded.DocHasContent || HasDiagramCrdtContent(this.Doc)) {
          this.seededInDoc = true;
        }
        if (!this.awaitEditConfirmation(hadUnreconciledLocalEdits)) {
          const syncedRead = this.tryReadContentSafe();
          if (syncedRead.Ok) {
            this.awaitingReconnectSync = false;
            this.hasUnsentLocalEdits = false;
            this.lastValidLocalContent = null;
            this.lastSyncedRemoteContent = syncedRead.Content;
          }
        }
        this.statusChanged$.next(this.status);
      } else if (decoded.SyncMessageType === syncProtocol.messageYjsUpdate) {
        if (this.hasCompletedInitialSync) {
          this.reconnectAttempts = 0;
        }
        if (decoded.DocHasContent || HasDiagramCrdtContent(this.Doc)) {
          this.seededInDoc = true;
        }
        if (!hadUnreconciledLocalEdits) {
          const updatedRead = this.tryReadContentSafe();
          if (updatedRead.Ok) {
            this.lastSyncedRemoteContent = updatedRead.Content;
          }
        }
      } else {
        if (this.hasCompletedInitialSync) {
          this.reconnectAttempts = 0;
        }
        if (HasYDocStructuredContent(this.Doc)) {
          this.seededInDoc = true;
        }
      }
    } else if (decoded.Kind === 'control') {
      this.handleControlPayload(decoded.Payload);
    }
  }

  private handleControlPayload(parsed: CollaborationControlFramePayload): void {
    if ((parsed.type === 'room-reset' || parsed.action === 'room-reset') && typeof parsed.payload === 'string') {
      this.ApplyRoomReset(parsed.payload);
      return;
    }
    if (parsed.action === 'version-saved' && typeof parsed.versionNumber === 'number') {
      this.versionSaved$.next({
        versionId: parsed.versionId ?? '',
        versionNumber: parsed.versionNumber,
      });
      return;
    }
    if (parsed.action === 'merge-conflict' || parsed.type === 'merge-conflict') {
      this.emitMergeConflictFromPayload(parsed);
      return;
    }
    if (parsed.action === 'readonly-rejected') {
      this.canEdit = false;
      this.setStatus('readonly');
    } else if (
      parsed.action === 'permission-revoked' ||
      parsed.type === 'permission-revoked' ||
      parsed.canRead === false
    ) {
      this.canEdit = false;
      this.recoverable = false;
      this.clearReconnectTimer();
      this.closeActiveSocketWithoutReconnect();
      this.setStatus('revoked');
    } else if (parsed.canEdit === false) {
      this.canEdit = false;
      this.setStatus('readonly');
    } else if (parsed.canEdit === true) {
      this.canEdit = true;
      this.setStatus('connected');
    }
  }

  private emitMergeConflictFromPayload(parsed: CollaborationControlFramePayload): void {
    const conflictEvent = ParseMergeConflictEvent(parsed, this.ArtifactID, this.localUser?.id);
    this.onMergeConflict?.(conflictEvent);
    if (!this.destroyed) {
      this.mergeConflict$.next(conflictEvent);
    }
  }

  private scheduleReconnect(): void {
    if (this.destroyed || this.liveSyncUnavailable || this.status === 'revoked' || !this.recoverable) {
      return;
    }
    this.clearReconnectTimer();
    if (this.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
      this.recoverable = true;
      this.setStatus('error');
      return;
    }
    const baseDelay =
      RECONNECT_BACKOFF_MS[Math.min(this.reconnectAttempts, RECONNECT_BACKOFF_MS.length - 1)];
    const jitter = Math.floor(Math.random() * 250);
    this.reconnectAttempts++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.destroyed && !this.liveSyncUnavailable) {
        void this.Connect(this.configuredWsUrlOverride, this.configuredProvider);
      }
    }, baseDelay + jitter);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private setLiveSyncUnavailable(unavailable: boolean, reason = ''): void {
    this.liveSyncUnavailable = unavailable;
    this.liveSyncErrorReason = unavailable ? reason : '';
    if (!this.destroyed && this.liveSyncUnavailable$.value !== unavailable) {
      this.liveSyncUnavailable$.next(unavailable);
    }
  }

  private closeActiveSocketWithoutReconnect(): void {
    if (!this.socket) {
      return;
    }
    const ws = this.socket;
    this.socket = null;
    ws.onopen = null;
    ws.onmessage = null;
    ws.onclose = null;
    ws.onerror = null;
    try {
      ws.close();
    } catch (err) {
      LogError(err);
    }
  }

  private ensureLocalSeedIfUnseeded(): void {
    if (!this.seededInDoc && this.ContentText.length === 0 && this.initialSeedContent.length > 0) {
      this.seededInDoc = true;
      this.Doc.transact(() => {
        this.seedDocument(this.initialSeedContent);
      }, 'init');
    }
  }

  /** Whether local edits exist that the server is not known to have handled yet. */
  private hasUnreconciledLocalEdits(currentContent: string): boolean {
    return this.hasUnsentLocalEdits || (this.awaitingReconnectSync && currentContent !== this.lastSyncedRemoteContent);
  }

  /** Asks the server for its state; it answers with one syncStep2 after everything sent before. */
  private sendSyncStep1(socket: WebSocket): void {
    socket.send(EncodeYjsSyncStep1Frame(this.Doc));
    this.expectedSyncReplies++;
  }

  /**
   * Handles the arrival of a syncStep2 while local edits may be unhandled. Returns true while the server has not
   * confirmed them. The server handles frames in order, so the reply to a syncStep1 sent after the edits confirms
   * them, and a `room-reset` that rejects them arrives before that reply.
   */
  private awaitEditConfirmation(hadUnreconciledLocalEdits: boolean): boolean {
    this.expectedSyncReplies = Math.max(0, this.expectedSyncReplies - 1);
    if (!hadUnreconciledLocalEdits || !this.canEdit || this.socket?.readyState !== WebSocket.OPEN) {
      return false;
    }
    if (!this.editConfirmationRequested) {
      this.editConfirmationRequested = true;
      this.sendSyncStep1(this.socket);
    }
    return this.expectedSyncReplies > 0;
  }

  private sendYjsUpdate(update: Uint8Array): boolean {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN || !this.canEdit) {
      return false;
    }
    this.socket.send(EncodeYjsUpdateFrame(update));
    return true;
  }

  private setStatus(next: CollaborationConnectionStatus): void {
    this.status = next;
    this.statusChanged$.next(next);
  }
}

/**
 * Service providing real-time Yjs document sessions, block segmentation, TOC outline extraction,
 * `/` slash command registry, Suggest mode diffing, and anchored `DocBlock` comment management.
 */
@Injectable({
  providedIn: 'root',
})
export class DocumentCollaborationService implements OnDestroy {
  private readonly frozenSnapshotVerificationCache = new Map<string, boolean>();
  private readonly inFlightFrozenVerifications = new Map<string, Promise<boolean>>();
  private readonly activeSessions = new Map<string, Set<DocumentCollaborationSession>>();
  private readonly mergeConflicts$ = new Subject<CollaborationMergeConflictEvent>();
  private readonly toastedMergeConflicts = new WeakSet<CollaborationMergeConflictEvent>();
  private notificationSink: CollaborationNotificationSink | null = null;
  private boundWindowTarget: Window | null = null;
  private boundDocumentTarget: Document | null = null;
  private serviceDestroyed = false;

  private readonly handleWindowOnline = (): void => {
    if (this.serviceDestroyed) {
      return;
    }
    for (const [artifactId, sessions] of Array.from(this.activeSessions.entries())) {
      let shouldRetry = false;
      for (const session of Array.from(sessions)) {
        if (
          !session.IsDestroyed &&
          session.Transport === 'websocket' &&
          session.Recoverable &&
          !session.LiveSyncUnavailable &&
          session.Status !== 'revoked' &&
          (session.Status === 'error' ||
            session.HasPendingReconnect ||
            session.Status === 'disconnected')
        ) {
          session.ResetReconnectAttempts();
          shouldRetry = true;
        }
      }
      if (shouldRetry) {
        void this.Retry(artifactId);
      }
    }
  };

  private readonly handleDocumentVisibilityChange = (): void => {
    if (this.serviceDestroyed) {
      return;
    }
    if (typeof document === 'undefined' || document.visibilityState !== 'visible') {
      return;
    }
    for (const [artifactId, sessions] of Array.from(this.activeSessions.entries())) {
      let shouldRetry = false;
      for (const session of Array.from(sessions)) {
        if (
          !session.IsDestroyed &&
          session.Transport === 'websocket' &&
          session.Status === 'error' &&
          session.Recoverable &&
          !session.LiveSyncUnavailable
        ) {
          session.ResetReconnectAttempts();
          shouldRetry = true;
        }
      }
      if (shouldRetry) {
        void this.Retry(artifactId);
      }
    }
  };

  constructor() {
    this.ensureBrowserRecoveryListenersBound();
  }

  public ngOnDestroy(): void {
    this.serviceDestroyed = true;
    this.unbindBrowserRecoveryListeners();
    this.mergeConflicts$.complete();
  }

  /**
   * Registers an explicit notification sink (used by unit tests or custom hosts) when the global
   * `MJNotificationService` singleton is not mounted.
   */
  public SetNotificationSink(sink: CollaborationNotificationSink | null | undefined): void {
    this.notificationSink = sink ?? null;
  }

  /**
   * Stream of `merge-conflict` control events emitted across all active collaboration sessions.
   */
  public get MergeConflicts$(): Observable<CollaborationMergeConflictEvent> {
    return this.mergeConflicts$.asObservable();
  }

  /**
   * Surfaces the non-blocking merge-conflict warning toast at most once per conflict event.
   */
  public NotifyMergeConflictToastOnce(
    event: CollaborationMergeConflictEvent,
    fallbackNotifier?: CollaborationNotificationSink | null,
  ): boolean {
    if (this.toastedMergeConflicts.has(event)) {
      return false;
    }
    const actorId = typeof event.ActorUserID === 'string' ? event.ActorUserID.trim() : '';
    const localId = typeof event.LocalUserID === 'string' ? event.LocalUserID.trim() : '';
    if (
      actorId.length > 0 &&
      localId.length > 0 &&
      localId !== 'local-user' &&
      !UUIDsEqual(actorId, localId)
    ) {
      return false;
    }
    const globalStore = GetGlobalObjectStore();
    const globalCandidate = globalStore
      ? (globalStore['___SINGLETON__MJNotificationService'] as
          | CollaborationNotificationSink
          | undefined)
      : undefined;
    const notifier: CollaborationNotificationSink | undefined =
      this.notificationSink ?? fallbackNotifier ?? globalCandidate ?? undefined;
    if (!notifier || typeof notifier.CreateSimpleNotification !== 'function') {
      return false;
    }
    this.toastedMergeConflicts.add(event);
    notifier.CreateSimpleNotification(MERGE_CONFLICT_WARNING_MESSAGE, 'warning', 5000);
    return true;
  }

  /**
   * Resets reconnect exhaustion and re-attempts WebSocket collaboration for active session(s)
   * bound to `artifactId`.
   */
  public async Retry(
    artifactId: string,
    wsUrl?: string | null,
    provider?: IMetadataProvider | null,
  ): Promise<boolean> {
    if (!artifactId) {
      return false;
    }
    const sessions = this.activeSessions.get(artifactId);
    if (!sessions || sessions.size === 0) {
      return false;
    }
    const liveSessions = Array.from(sessions).filter((s) => !s.IsDestroyed);
    if (liveSessions.length === 0) {
      return false;
    }
    const nonConnected = liveSessions.filter((s) => s.Status !== 'connected');
    const targets = nonConnected.length > 0 ? nonConnected : liveSessions;
    for (const session of targets) {
      await session.Retry(wsUrl, provider);
    }
    return true;
  }
  /**
   * Returns true when either an explicit WebSocket override URL or a `GraphQLDataProvider`
   * capable of minting single-use collaboration tickets is available.
   */
  public HasCollaborationBackend(
    providerOverride?: IMetadataProvider | null,
    baseUrlOverride?: string | null,
  ): boolean {
    if (baseUrlOverride && baseUrlOverride.trim().length > 0) {
      return true;
    }
    const provider = resolveDefaultMetadataProvider(providerOverride);
    return isGraphQLCollaborationProvider(provider);
  }

  /**
   * Creates a new Yjs collaboration session for the given artifact.
   */
  public CreateSession(
    artifactId: string,
    initialContent: string,
    user: {
      id: string;
      name: string;
      email?: string;
      color?: string;
      isAgent?: boolean;
      role?: string;
    },
    canEdit = true,
    deferInitialSeedForRemoteSync = false,
    roomKind?: BrowserCollaborationRoomKind,
  ): DocumentCollaborationSession {
    this.ensureBrowserRecoveryListenersBound();
    const session = new DocumentCollaborationSession(
      artifactId,
      initialContent,
      user,
      canEdit,
      deferInitialSeedForRemoteSync,
      (artId, wsOverride, provOverride) =>
        this.ResolveCollaborationEndpoint(artId, wsOverride, provOverride),
      (conflictEvent) => this.handleSessionMergeConflict(conflictEvent),
      (destroyedSession) => this.unregisterActiveSession(destroyedSession),
      roomKind,
    );
    this.registerActiveSession(session);
    return session;
  }

  private registerActiveSession(session: DocumentCollaborationSession): void {
    const existing = this.activeSessions.get(session.ArtifactID);
    if (existing) {
      existing.add(session);
    } else {
      this.activeSessions.set(session.ArtifactID, new Set([session]));
    }
  }

  private unregisterActiveSession(session: DocumentCollaborationSession): void {
    const existing = this.activeSessions.get(session.ArtifactID);
    if (!existing) {
      return;
    }
    existing.delete(session);
    if (existing.size === 0) {
      this.activeSessions.delete(session.ArtifactID);
    }
  }

  private handleSessionMergeConflict(event: CollaborationMergeConflictEvent): void {
    if (this.serviceDestroyed) {
      return;
    }
    this.NotifyMergeConflictToastOnce(event);
    this.mergeConflicts$.next(event);
  }

  private ensureBrowserRecoveryListenersBound(): void {
    if (this.serviceDestroyed) {
      return;
    }
    if (
      typeof window !== 'undefined' &&
      typeof window.addEventListener === 'function' &&
      typeof window.removeEventListener === 'function' &&
      this.boundWindowTarget !== window
    ) {
      if (this.boundWindowTarget) {
        this.boundWindowTarget.removeEventListener('online', this.handleWindowOnline);
      }
      this.boundWindowTarget = window;
      window.addEventListener('online', this.handleWindowOnline);
    }
    if (
      typeof document !== 'undefined' &&
      typeof document.addEventListener === 'function' &&
      typeof document.removeEventListener === 'function' &&
      this.boundDocumentTarget !== document
    ) {
      if (this.boundDocumentTarget) {
        this.boundDocumentTarget.removeEventListener(
          'visibilitychange',
          this.handleDocumentVisibilityChange,
        );
      }
      this.boundDocumentTarget = document;
      document.addEventListener('visibilitychange', this.handleDocumentVisibilityChange);
    }
  }

  private unbindBrowserRecoveryListeners(): void {
    if (this.boundWindowTarget && typeof this.boundWindowTarget.removeEventListener === 'function') {
      this.boundWindowTarget.removeEventListener('online', this.handleWindowOnline);
    }
    this.boundWindowTarget = null;
    if (
      this.boundDocumentTarget &&
      typeof this.boundDocumentTarget.removeEventListener === 'function'
    ) {
      this.boundDocumentTarget.removeEventListener(
        'visibilitychange',
        this.handleDocumentVisibilityChange,
      );
    }
    this.boundDocumentTarget = null;
  }

  /**
   * Acquires a single-use collaboration ticket via `GraphQLDataProvider.ExecuteGQL` (unless an
   * explicit test `wsUrl` with query parameters is supplied directly) and resolves the
   * authenticated WebSocket URL.
   */
  public async ResolveCollaborationEndpoint(
    artifactId: string,
    baseUrlOverride?: string | null,
    providerOverride?: IMetadataProvider | null,
  ): Promise<ResolvedCollaborationEndpoint> {
    if (!artifactId || !artifactId.trim()) {
      return { Mode: 'local', WsUrl: '', HasBackend: false };
    }

    const trimmedOverride = baseUrlOverride?.trim() || '';
    if (trimmedOverride && trimmedOverride.includes('?')) {
      const directUrl = this.ResolveCollaborationWebSocketUrl(
        artifactId,
        trimmedOverride,
        null,
        null,
        providerOverride,
      );
      return directUrl
        ? { Mode: 'connect', WsUrl: directUrl, HasBackend: true }
        : { Mode: 'local', WsUrl: '', HasBackend: true };
    }

    const provider = resolveDefaultMetadataProvider(providerOverride);
    if (isGraphQLCollaborationProvider(provider)) {
      try {
        const gqlRes = await provider.ExecuteGQL(MINT_COLLABORATION_TICKET_MUTATION, {
          artifactId,
          clientProtocolVersion: COLLAB_BROWSER_PROTOCOL_VERSION,
        });
        const ticketData = gqlRes?.MintArtifactCollaborationTicket;
        if (!ticketData) {
          return {
            Mode: 'local',
            WsUrl: '',
            HasBackend: true,
            LiveSyncUnavailable: false,
            LiveSyncErrorReason: 'Collaboration ticket payload missing.',
          };
        }
        if (ticketData.CanRead === false) {
          return { Mode: 'revoked', WsUrl: '', CanEdit: false, HasBackend: true };
        }
        if (!ticketData.Success || !ticketData.Ticket) {
          const errorMessage = ticketData.ErrorMessage || '';
          const secretUnconfigured = isCollaborationSecretUnconfiguredTicket(ticketData);
          return {
            Mode: 'local',
            WsUrl: '',
            CanEdit:
              secretUnconfigured && typeof ticketData.CanEdit === 'boolean'
                ? ticketData.CanEdit
                : undefined,
            HasBackend: true,
            LiveSyncUnavailable: secretUnconfigured,
            LiveSyncErrorReason:
              errorMessage ||
              (secretUnconfigured
                ? 'Collaboration ticket signing secret is not configured.'
                : 'Temporary collaboration ticket error.'),
          };
        }
        const explicitTicketWsUrl = (ticketData.wsUrl ?? ticketData.WsUrl ?? '').trim();
        const fallbackTicketWsPath = (ticketData.WsPath ?? '/collaboration/yjs').trim() || '/collaboration/yjs';
        const rawTicketWs = explicitTicketWsUrl || fallbackTicketWsPath;
        const wsUrl = this.ResolveCollaborationWebSocketUrl(
          artifactId,
          trimmedOverride || null,
          ticketData.Ticket,
          rawTicketWs,
          providerOverride,
          fallbackTicketWsPath,
        );
        if (!wsUrl) {
          return {
            Mode: 'local',
            WsUrl: '',
            CanEdit: typeof ticketData.CanEdit === 'boolean' ? ticketData.CanEdit : undefined,
            HasBackend: true,
            LiveSyncUnavailable: false,
            LiveSyncErrorReason: 'Unable to resolve collaboration WebSocket URL.',
          };
        }
        let negotiatedRoomKind: BrowserCollaborationRoomKind | undefined;
        const rawRoomKind = typeof ticketData.RoomKind === 'string' ? ticketData.RoomKind.trim().toLowerCase() : '';
        if (
          rawRoomKind === 'text' ||
          rawRoomKind === 'deck' ||
          rawRoomKind === 'workbook' ||
          rawRoomKind === 'workflow' ||
          rawRoomKind === 'diagram'
        ) {
          negotiatedRoomKind = rawRoomKind;
        }
        let negotiatedCapabilities: BrowserCollaborationCapabilities | undefined;
        if (typeof ticketData.CapabilitiesJson === 'string' && ticketData.CapabilitiesJson.trim().length > 0) {
          const parsedCaps = SafeJSONParse<BrowserCollaborationCapabilities>(ticketData.CapabilitiesJson);
          if (parsedCaps && typeof parsedCaps === 'object') {
            negotiatedCapabilities = parsedCaps;
            if (!negotiatedRoomKind && parsedCaps.RoomKind) {
              negotiatedRoomKind = parsedCaps.RoomKind;
            }
          }
        }
        return {
          Mode: 'connect',
          WsUrl: wsUrl,
          CanEdit: typeof ticketData.CanEdit === 'boolean' ? ticketData.CanEdit : undefined,
          RoomKind: negotiatedRoomKind,
          Capabilities: negotiatedCapabilities,
          HasBackend: true,
        };
      } catch (err) {
        LogError(err);
        const reason = err instanceof Error ? err.message : String(err);
        const secretUnconfigured = isCollaborationSecretUnconfiguredMessage(reason);
        return {
          Mode: 'local',
          WsUrl: '',
          HasBackend: true,
          LiveSyncUnavailable: secretUnconfigured,
          LiveSyncErrorReason: reason,
        };
      }
    }

    if (trimmedOverride) {
      const fallbackOverrideUrl = this.ResolveCollaborationWebSocketUrl(
        artifactId,
        trimmedOverride,
        null,
        null,
        providerOverride,
      );
      return fallbackOverrideUrl
        ? { Mode: 'connect', WsUrl: fallbackOverrideUrl, HasBackend: true }
        : { Mode: 'local', WsUrl: '', HasBackend: true };
    }

    return { Mode: 'local', WsUrl: '', HasBackend: false };
  }

  /**
   * Resolves the WebSocket URL for `/collaboration/yjs`:
   * 1. If `wsPath` (`ticketPayload.wsUrl` / `WsUrl`) is a real configured public URL (or matches local dev
   *    when `window.location.hostname` is also loopback), uses that URL directly and appends `artifactId` + `ticket`.
   * 2. Whenever `ticket.WsUrl` is empty/undefined OR points to `localhost`/`127.0.0.1` while `window.location.hostname`
   *    is NOT `localhost`/`127.0.0.1`, derives the WebSocket URL from the active GraphQL endpoint URL
   *    (`GraphQLDataProvider` config URL -> `http(s)` replaced with `ws(s)` + reverse-proxy prefix + collaboration WS path).
   */
  public ResolveCollaborationWebSocketUrl(
    artifactId: string,
    baseUrlOverride?: string | null,
    ticket?: string | null,
    wsPath?: string | null,
    providerOverride?: IMetadataProvider | null,
    fallbackWsSubPath?: string | null,
  ): string {
    const fallbackRelativeBase =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : 'http://localhost';
    const browserHostname =
      typeof window !== 'undefined' && window.location?.hostname
        ? window.location.hostname.trim()
        : '';

    const trimmedOverride = baseUrlOverride?.trim() || '';
    if (trimmedOverride && trimmedOverride.includes('?') && !ticket) {
      try {
        const parsed = new URL(trimmedOverride, fallbackRelativeBase);
        parsed.protocol = parsed.protocol.replace(/^http/i, 'ws');
        if (!parsed.pathname || parsed.pathname === '/') {
          parsed.pathname = wsPath?.trim() || '/collaboration/yjs';
        }
        if (!parsed.searchParams.has('artifactId')) {
          parsed.searchParams.set('artifactId', artifactId);
        }
        return parsed.toString();
      } catch (err) {
        LogError(err);
        return '';
      }
    }

    let rawPathOrUrl = wsPath && wsPath.trim() ? wsPath.trim() : '';
    if (/^(wss?|https?):\/\//i.test(rawPathOrUrl)) {
      try {
        const parsedWs = new URL(rawPathOrUrl);
        const isLoopbackTicketOnRemoteOrigin =
          isLoopbackHostname(parsedWs.hostname) &&
          browserHostname.length > 0 &&
          !isLoopbackHostname(browserHostname);
        if (!isLoopbackTicketOnRemoteOrigin) {
          parsedWs.protocol = parsedWs.protocol.replace(/^http/i, 'ws');
          if (!parsedWs.searchParams.has('artifactId')) {
            parsedWs.searchParams.set('artifactId', artifactId);
          }
          if (ticket && !parsedWs.searchParams.has('ticket')) {
            parsedWs.searchParams.set('ticket', ticket);
          }
          return parsedWs.toString();
        }
        // Ignore loopback ticket.WsUrl on remote browser origins; preserve path and derive from GraphQL URL below
        rawPathOrUrl = (fallbackWsSubPath && fallbackWsSubPath.trim()) || parsedWs.pathname || '/collaboration/yjs';
      } catch (err) {
        LogError(err);
        return '';
      }
    }

    let endpointUrl = trimmedOverride;
    if (!endpointUrl) {
      const provider = resolveDefaultMetadataProvider(providerOverride);
      if (isGraphQLCollaborationProvider(provider) && provider.ConfigData) {
        endpointUrl =
          provider.ConfigData.URL ||
          provider.ConfigData.MJAPIURL ||
          provider.ConfigData.WSURL ||
          '';
      }
    }
    if (!endpointUrl && browserHostname.length > 0 && !isLoopbackHostname(browserHostname)) {
      endpointUrl = fallbackRelativeBase;
    }

    if (!endpointUrl) {
      return '';
    }

    try {
      const parsedEndpoint = new URL(endpointUrl, fallbackRelativeBase);
      const wsOrigin = parsedEndpoint.origin.replace(/^http/i, 'ws');
      // Strip only a trailing /graphql segment while preserving any reverse-proxy prefix (e.g. /api-prefix)
      const basePath = parsedEndpoint.pathname
        .replace(/\/graphql\/?$/i, '')
        .replace(/\/+$/, '');
      const targetSubPath = rawPathOrUrl || '/collaboration/yjs';
      const normalizedSubPath = targetSubPath.startsWith('/') ? targetSubPath : `/${targetSubPath}`;
      const combinedPath =
        basePath &&
        normalizedSubPath !== basePath &&
        !normalizedSubPath.startsWith(`${basePath}/`)
          ? `${basePath}${normalizedSubPath}`
          : normalizedSubPath;
      const query = ticket
        ? `?artifactId=${encodeURIComponent(artifactId)}&ticket=${encodeURIComponent(ticket)}`
        : `?artifactId=${encodeURIComponent(artifactId)}`;
      return `${wsOrigin}${combinedPath}${query}`;
    } catch (err) {
      LogError(err);
      return '';
    }
  }

  /**
   * Resolves effective permissions (`CanRead`, `CanEdit`, `CanDelete`, `CanShare`) for `artifactId`
   * on the server via `ResolveArtifactPermissions` so server-registered delegates (such as
   * `bizapps-collaboration` space items) are evaluated on the server, falling back to
   * `ArtifactPermissionEngine.Instance.ResolvePermissions` when no GraphQL endpoint is available in tests.
   *
   * Distinguishes an explicit server denial (`AccessRevoked: true`, `PermissionVerifyError: false`)
   * from a transient GraphQL/network error (`PermissionVerifyError: true`, `AccessRevoked: false`)
   * while maintaining fail-closed read-only safety in both cases.
   */
  public async ResolvePermissionsFromServer(
    artifactId: string,
    providerOverride?: IMetadataProvider | null,
  ): Promise<VerifiedArtifactPermissions | null> {
    if (!artifactId || !artifactId.trim()) {
      return null;
    }
    const provider = resolveDefaultMetadataProvider(providerOverride);
    if (!provider) {
      return null;
    }

    if (isGraphQLCollaborationProvider(provider)) {
      try {
        const gqlRes = await provider.ExecuteGQL(RESOLVE_ARTIFACT_PERMISSIONS_QUERY, {
          artifactId,
        });
        const serverPerms =
          gqlRes?.ResolveArtifactPermissions ?? gqlRes?.ResolveArtifactUserPermissions;
        if (serverPerms && typeof serverPerms === 'object') {
          const canRead = Boolean(serverPerms.CanRead);
          const rawSource = serverPerms.Source;
          const validSource: ResolvedArtifactPermissions['Source'] =
            rawSource === 'Owner' ||
            rawSource === 'Delegate' ||
            rawSource === 'ArtifactPermission' ||
            rawSource === 'CollectionPermission' ||
            rawSource === 'Denied'
              ? rawSource
              : canRead
                ? 'Delegate'
                : 'Denied';
          return {
            ArtifactID: serverPerms.ArtifactID || artifactId,
            CanRead: canRead,
            CanEdit: Boolean(serverPerms.CanEdit),
            CanDelete: Boolean(serverPerms.CanDelete),
            CanShare: Boolean(serverPerms.CanShare),
            Source: validSource,
            Reason: serverPerms.Reason || '',
            AccessRevoked: !canRead,
            PermissionVerifyError: false,
          };
        }
      } catch (err) {
        LogError(err);
      }
      // Fail closed when a GraphQL collaboration provider is configured and permission verification fails transiently
      return {
        ArtifactID: artifactId,
        CanRead: false,
        CanEdit: false,
        CanDelete: false,
        CanShare: false,
        Source: 'Denied',
        Reason: 'Failed to verify artifact permissions on server.',
        AccessRevoked: false,
        PermissionVerifyError: true,
      };
    }

    const currentUser = provider.CurrentUser;
    if (!currentUser) {
      return null;
    }
    try {
      const localPerms = await ArtifactPermissionEngine.Instance.ResolvePermissions(
        provider,
        artifactId,
        currentUser,
      );
      return {
        ...localPerms,
        AccessRevoked: !localPerms.CanRead,
        PermissionVerifyError: false,
      };
    } catch (err) {
      LogError(err);
      return null;
    }
  }

  /**
   * Alias for {@link FreezeLiveBlockOnServer} used by Document, Slide Deck, and Spreadsheet viewers.
   */
  public async FreezeLiveBlock(
    spec: DocumentBlockSpec,
    acknowledgeSecurityWarning: boolean,
    hostArtifactId?: string | null,
    providerOverride?: IMetadataProvider | null,
  ): Promise<{ Success: boolean; UpdatedSpec?: DocumentBlockSpec; ErrorMessage?: string }> {
    return this.FreezeLiveBlockOnServer(
      spec,
      acknowledgeSecurityWarning,
      hostArtifactId,
      providerOverride,
    );
  }

  /**
   * Freezes a live MJ block strictly via the server `FreezeDocumentLiveBlock` GraphQL mutation so the snapshot
   * receives a server-signed `hmac-sha256:...` `SnapshotContentHash`. Never falls back to client-side signing.
   */
  public async FreezeLiveBlockOnServer(
    spec: DocumentBlockSpec,
    acknowledgeSecurityWarning: boolean,
    hostArtifactId?: string | null,
    providerOverride?: IMetadataProvider | null,
  ): Promise<{ Success: boolean; UpdatedSpec?: DocumentBlockSpec; ErrorMessage?: string }> {
    const provider = resolveDefaultMetadataProvider(providerOverride);
    if (isGraphQLCollaborationProvider(provider)) {
      try {
        const gqlRes = await provider.ExecuteGQL(FREEZE_DOCUMENT_LIVE_BLOCK_MUTATION, {
          specJson: JSON.stringify(spec),
          acknowledgeSecurityWarning,
          hostArtifactId: hostArtifactId ?? '',
        });
        const freezePayload = gqlRes?.FreezeDocumentLiveBlock;
        if (freezePayload) {
          if (!freezePayload.Success) {
            return {
              Success: false,
              ErrorMessage: freezePayload.ErrorMessage || 'Failed to freeze live block on server.',
            };
          }
          const rawJson = freezePayload.UpdatedSpecJSON ?? freezePayload.UpdatedBlockSpecJson;
          const parsedSpec = rawJson ? SafeJSONParse<DocumentBlockSpec>(rawJson) : null;
          if (parsedSpec) {
            this.recordFrozenSnapshotVerification(parsedSpec, true, hostArtifactId);
            return { Success: true, UpdatedSpec: parsedSpec };
          }
        }
        return {
          Success: false,
          ErrorMessage: 'Server did not return a frozen block payload.',
        };
      } catch (err) {
        LogError(err);
        return {
          Success: false,
          ErrorMessage: err instanceof Error ? err.message : 'Failed to freeze live block on server.',
        };
      }
    }

    const user = provider?.CurrentUser;
    if (!provider || !user) {
      return {
        Success: false,
        ErrorMessage: 'Metadata provider or user context unavailable.',
      };
    }
    try {
      const localRes = await DocumentLiveBlockEngine.Instance.FreezeBlock(
        spec,
        user,
        acknowledgeSecurityWarning,
        provider,
        undefined,
        hostArtifactId,
      );
      if (localRes.Success && localRes.UpdatedSpec) {
        this.recordFrozenSnapshotVerification(localRes.UpdatedSpec, true, hostArtifactId);
      }
      return localRes;
    } catch (err) {
      return {
        Success: false,
        ErrorMessage:
          err instanceof Error
            ? err.message
            : 'Server collaboration endpoint is required to freeze live blocks.',
      };
    }
  }

  private computeFrozenVerificationCacheKey(
    block: DocumentBlockSpec & { SourceType?: string; SourceID?: string },
    hostArtifactId?: string | null,
  ): string {
    if (!block.FrozenSnapshot) {
      return '';
    }
    return DocumentLiveBlockEngine.Instance.BuildFrozenSnapshotCacheKey(block, hostArtifactId);
  }

  private getCachedFrozenVerification(key: string): boolean | undefined {
    if (!key || !this.frozenSnapshotVerificationCache.has(key)) {
      return undefined;
    }
    const val = this.frozenSnapshotVerificationCache.get(key);
    if (val !== undefined) {
      // Touch for LRU ordering
      this.frozenSnapshotVerificationCache.delete(key);
      this.frozenSnapshotVerificationCache.set(key, val);
    }
    return val;
  }

  private recordFrozenSnapshotVerificationByKey(key: string, verified: boolean): void {
    if (!key) {
      return;
    }
    if (this.frozenSnapshotVerificationCache.has(key)) {
      this.frozenSnapshotVerificationCache.delete(key);
    } else if (this.frozenSnapshotVerificationCache.size >= FROZEN_VERIFICATION_CACHE_MAX_SIZE) {
      const oldestKey = this.frozenSnapshotVerificationCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.frozenSnapshotVerificationCache.delete(oldestKey);
      }
    }
    this.frozenSnapshotVerificationCache.set(key, verified);
  }

  private recordFrozenSnapshotVerification(
    block: DocumentBlockSpec,
    verified: boolean,
    hostArtifactId?: string | null,
  ): void {
    const normalizedHostId = (hostArtifactId ?? '').trim();
    if (!normalizedHostId) {
      return;
    }
    const key = this.computeFrozenVerificationCacheKey(block, normalizedHostId);
    this.recordFrozenSnapshotVerificationByKey(key, verified);
  }

  /**
   * Returns true ONLY when a frozen block's `FrozenSnapshot` has been verified by the server
   * (`VerifyFrozenSnapshotOnServer` or `FreezeLiveBlockOnServer`, or an explicit server execution result)
   * under an exact host-bound canonical verification key.
   * Never uses client-side secrets, unbound execution keys, signature-only matching, or metadata-only fallbacks.
   */
  public IsFrozenSnapshotVerified(
    block: DocumentBlockSpec | null | undefined,
    cachedExecutionResult?: {
      FrozenMetadata?: { SnapshotVerified?: boolean };
      FrozenSnapshot?: {
        SnapshotVerified?: boolean;
        SnapshotContentHash?: string;
        SnapshotCacheKey?: string;
      };
    } | null,
    hostArtifactId?: string | null,
  ): boolean {
    if (!block || block.Mode !== 'Frozen' || !block.FrozenSnapshot) {
      return false;
    }
    const normalizedHostId = (hostArtifactId ?? '').trim();
    if (!normalizedHostId) {
      return false;
    }
    const snap = block.FrozenSnapshot;
    if (
      snap.SecurityWarningAcknowledged !== true ||
      typeof snap.SnapshotContentHash !== 'string' ||
      snap.SnapshotContentHash.trim().length === 0
    ) {
      return false;
    }
    if (snap.Binding?.ArtifactID && !UUIDsEqual(normalizedHostId, snap.Binding.ArtifactID)) {
      return false;
    }
    const currentKey = this.computeFrozenVerificationCacheKey(block, normalizedHostId);
    if (!currentKey) {
      return false;
    }
    const cachedVerdict = this.getCachedFrozenVerification(currentKey);
    if (cachedVerdict === false) {
      return false;
    }
    const execSnap = cachedExecutionResult?.FrozenSnapshot;
    if (execSnap) {
      if (execSnap.SnapshotVerified === false) {
        return false;
      }
      if (
        execSnap.SnapshotVerified === true &&
        typeof execSnap.SnapshotCacheKey === 'string' &&
        execSnap.SnapshotCacheKey.length > 0 &&
        execSnap.SnapshotCacheKey === currentKey
      ) {
        return true;
      }
    }
    if (cachedExecutionResult?.FrozenMetadata?.SnapshotVerified === false) {
      return false;
    }
    return cachedVerdict === true;
  }

  /**
   * Verifies a frozen snapshot strictly on the server via `VerifyFrozenBlockSnapshot` bound to `hostArtifactId`,
   * returning cached verification results immediately and deduplicating concurrent in-flight GraphQL requests
   * for the same immutable `requestCacheKey` so rapid editor re-parses emit zero redundant network calls (`E3`, `S-b`)
   * and in-flight mutations can never poison the verification cache under the mutated snapshot's key.
   */
  public async VerifyFrozenSnapshotOnServer(
    block: DocumentBlockSpec,
    hostArtifactId: string,
    providerOverride?: IMetadataProvider | null,
    requireFresh = false,
  ): Promise<boolean> {
    if (!block || block.Mode !== 'Frozen' || !block.FrozenSnapshot) {
      return false;
    }
    const normalizedHostId = (hostArtifactId ?? '').trim();
    if (!normalizedHostId) {
      return false;
    }
    const snap = block.FrozenSnapshot;
    const requestCacheKey = this.computeFrozenVerificationCacheKey(block, normalizedHostId);
    if (!requestCacheKey) {
      return false;
    }
    if (
      snap.SecurityWarningAcknowledged !== true ||
      typeof snap.SnapshotContentHash !== 'string' ||
      snap.SnapshotContentHash.trim().length === 0
    ) {
      this.recordFrozenSnapshotVerificationByKey(requestCacheKey, false);
      return false;
    }
    if (snap.Binding?.ArtifactID && !UUIDsEqual(normalizedHostId, snap.Binding.ArtifactID)) {
      this.recordFrozenSnapshotVerificationByKey(requestCacheKey, false);
      return false;
    }
    const cached = requireFresh ? undefined : this.getCachedFrozenVerification(requestCacheKey);
    if (cached !== undefined) {
      return cached;
    }
    const inFlight = requireFresh ? undefined : this.inFlightFrozenVerifications.get(requestCacheKey);
    if (inFlight) {
      return inFlight;
    }

    const requestSpecJson = JSON.stringify(block);
    const provider = resolveDefaultMetadataProvider(providerOverride);
    if (isGraphQLCollaborationProvider(provider)) {
      const runVerification = async (): Promise<boolean> => {
        try {
          const gqlRes = await provider.ExecuteGQL(VERIFY_FROZEN_BLOCK_SNAPSHOT_QUERY, {
            specJson: requestSpecJson,
            hostArtifactId: normalizedHostId,
          });
          const verifyPayload = gqlRes?.VerifyFrozenBlockSnapshot;
          if (verifyPayload && typeof verifyPayload.SnapshotVerified === 'boolean') {
            if (!requireFresh) this.recordFrozenSnapshotVerificationByKey(requestCacheKey, verifyPayload.SnapshotVerified);
            return verifyPayload.SnapshotVerified;
          }
        } catch (err) {
          LogError(err);
          // Do NOT poison verification cache on transient network/GraphQL errors.
          return false;
        } finally {
          if (!requireFresh) this.inFlightFrozenVerifications.delete(requestCacheKey);
        }
        return false;
      };

      const promise = runVerification();
      if (!requireFresh) this.inFlightFrozenVerifications.set(requestCacheKey, promise);
      return promise;
    }
    return !requireFresh && this.IsFrozenSnapshotVerified(block, undefined, normalizedHostId);
  }

  /**
   * Commits an artifact content save through the server collaboration room (`CommitArtifactInlineEdit`)
   * when a GraphQL provider is active so the live Yjs room and working state stay synchronized with the saved version.
   */
  public async CommitInlineEditOnServer(
    artifactId: string,
    content: string,
    saveVersion = true,
    providerOverride?: IMetadataProvider | null,
    thumbnailDataUrl?: string | null,
  ): Promise<{
    HandledByServer: boolean;
    Success: boolean;
    VersionID?: string;
    VersionNumber?: number;
    ErrorMessage?: string;
  }> {
    const provider = resolveDefaultMetadataProvider(providerOverride);
    if (!isGraphQLCollaborationProvider(provider)) {
      return { HandledByServer: false, Success: false };
    }
    try {
      const gqlRes = await provider.ExecuteGQL(COMMIT_ARTIFACT_INLINE_EDIT_MUTATION, {
        artifactId,
        content,
        saveVersion,
        ...(thumbnailDataUrl ? { thumbnailDataUrl } : {}),
      });
      const payload = gqlRes?.CommitArtifactInlineEdit;
      if (!payload) {
        return {
          HandledByServer: true,
          Success: false,
          ErrorMessage: 'Server did not return CommitArtifactInlineEdit response.',
        };
      }
      return {
        HandledByServer: true,
        Success: Boolean(payload.Success),
        VersionID: payload.VersionID ?? undefined,
        VersionNumber: typeof payload.VersionNumber === 'number' ? payload.VersionNumber : undefined,
        ErrorMessage: payload.ErrorMessage ?? undefined,
      };
    } catch (err) {
      LogError(err);
      return {
        HandledByServer: true,
        Success: false,
        ErrorMessage: err instanceof Error ? err.message : 'Failed to commit artifact edit on server.',
      };
    }
  }

  /**
   * Proposes a pending Diagram, Workflow, or document suggestion via the server
   * `ProposeArtifactSuggestion` GraphQL mutation (`§2.6`, F-1), delegating to
   * `ArtifactCollaborationServer.ApplyServerSuggestionProposal` without mutating
   * immutable saved versions from the browser.
   */
  public async ProposeArtifactSuggestion(
    artifactId: string,
    proposal: ProposeArtifactSuggestionRequest,
    options?: ProposeArtifactSuggestionOptions,
  ): Promise<ProposeArtifactSuggestionResult> {
    const provider = resolveDefaultMetadataProvider(options?.ProviderOverride);
    if (!isGraphQLCollaborationProvider(provider)) {
      return {
        HandledByServer: false,
        Success: false,
        ErrorMessage: 'GraphQL provider is required to propose artifact suggestions.',
      };
    }
    try {
      const anchorJson =
        proposal.Anchor && Object.keys(proposal.Anchor).length > 0
          ? JSON.stringify(proposal.Anchor)
          : null;
      const operationsJson =
        proposal.Operations && proposal.Operations.length > 0
          ? JSON.stringify(proposal.Operations)
          : null;
      const gqlRes = await provider.ExecuteGQL(PROPOSE_ARTIFACT_SUGGESTION_MUTATION, {
        artifactId,
        proposedReplacement: proposal.ProposedReplacement,
        suggestionId: proposal.SuggestionID ?? null,
        anchorJson,
        originalSlice: proposal.OriginalSlice ?? null,
        rationale: proposal.Rationale ?? null,
        expectedRevisionHash: proposal.ExpectedRevisionHash ?? null,
        operationsJson,
      });
      const payload = gqlRes?.ProposeArtifactSuggestion;
      if (!payload) {
        const gqlErrorMsg = extractGraphQLErrorMessage(gqlRes);
        return {
          HandledByServer: true,
          Success: false,
          ErrorMessage: gqlErrorMsg || 'Server did not return ProposeArtifactSuggestion response.',
        };
      }
      return {
        HandledByServer: true,
        Success: Boolean(payload.Success),
        SuggestionID: payload.SuggestionID ?? undefined,
        ErrorCode: payload.ErrorCode ?? undefined,
        ErrorMessage: payload.ErrorMessage ?? undefined,
        VersionID: payload.VersionID ?? undefined,
        VersionNumber: typeof payload.VersionNumber === 'number' ? payload.VersionNumber : undefined,
      };
    } catch (err) {
      LogError(err);
      return {
        HandledByServer: true,
        Success: false,
        ErrorMessage:
          err instanceof Error ? err.message : 'Failed to propose artifact suggestion on server.',
      };
    }
  }

  /**
   * Accepts or rejects a pending Diagram, Workflow, or document suggestion via the server
   * `ReviewArtifactSuggestion` GraphQL mutation (`§2.6`, F-3).
   */
  public async ReviewArtifactSuggestion(
    artifactId: string,
    suggestionId: string,
    decision: 'accept' | 'reject',
    options?: ReviewArtifactSuggestionOptions,
  ): Promise<ReviewArtifactSuggestionResult> {
    const provider = resolveDefaultMetadataProvider(options?.ProviderOverride);
    if (!isGraphQLCollaborationProvider(provider)) {
      return {
        HandledByServer: false,
        Success: false,
        ErrorMessage: 'GraphQL provider is required to review artifact suggestions.',
      };
    }
    try {
      const gqlRes = await provider.ExecuteGQL(REVIEW_ARTIFACT_SUGGESTION_MUTATION, {
        artifactId,
        suggestionId,
        decision,
        expectedRevisionHash: options?.ExpectedRevisionHash ?? null,
        proposedContent: options?.ProposedContent ?? null,
        reviewComment: options?.ReviewComment ?? null,
      });
      const payload = gqlRes?.ReviewArtifactSuggestion;
      if (!payload) {
        const gqlErrorMsg =
          gqlRes?.error ||
          (gqlRes?.errors && gqlRes.errors.length > 0 ? gqlRes.errors[0]?.message : undefined);
        return {
          HandledByServer: true,
          Success: false,
          ErrorMessage: gqlErrorMsg || 'Server did not return ReviewArtifactSuggestion response.',
        };
      }
      const status =
        payload.Status === 'Accepted' || payload.Status === 'Rejected' ? payload.Status : undefined;
      return {
        HandledByServer: true,
        Success: Boolean(payload.Success),
        Status: status,
        ErrorCode: payload.ErrorCode ?? undefined,
        ErrorMessage: payload.ErrorMessage ?? undefined,
        VersionSaved: typeof payload.VersionSaved === 'boolean' ? payload.VersionSaved : undefined,
        VersionSaveError: payload.VersionSaveError ?? undefined,
        VersionID: payload.VersionID ?? undefined,
        VersionNumber: typeof payload.VersionNumber === 'number' ? payload.VersionNumber : undefined,
        ReviewedAt: payload.ReviewedAt ?? undefined,
      };
    } catch (err) {
      LogError(err);
      return {
        HandledByServer: true,
        Success: false,
        ErrorMessage: err instanceof Error ? err.message : 'Failed to review artifact suggestion on server.',
      };
    }
  }

  /**
   * Restores a historical artifact version strictly via the server `RestoreArtifactVersion` GraphQL mutation
   * so version restore uses an explicit authenticated server mutation.
   */
  public async RestoreArtifactVersion(
    artifactId: string,
    sourceVersionId: string,
    providerOverride?: IMetadataProvider | null,
  ): Promise<{
    Success: boolean;
    VersionID?: string;
    VersionNumber?: number;
    ErrorMessage?: string;
    Supported: boolean;
  }> {
    const provider = resolveDefaultMetadataProvider(providerOverride);
    if (!isGraphQLCollaborationProvider(provider)) {
      return { Success: false, Supported: false };
    }
    try {
      const gqlRes = await provider.ExecuteGQL(RESTORE_ARTIFACT_VERSION_MUTATION, {
        artifactId,
        sourceVersionId,
      });
      const payload = gqlRes?.RestoreArtifactVersion;
      if (!payload) {
        const gqlErrorMsg =
          gqlRes?.error ||
          (gqlRes?.errors && gqlRes.errors.length > 0 ? gqlRes.errors[0]?.message : undefined);
        if (gqlErrorMsg && isUnsupportedRestoreMutationError(gqlErrorMsg)) {
          return {
            Success: false,
            Supported: false,
            ErrorMessage: gqlErrorMsg,
          };
        }
        return {
          Success: false,
          Supported: true,
          ErrorMessage: gqlErrorMsg || 'Server did not return RestoreArtifactVersion response.',
        };
      }
      return {
        Success: Boolean(payload.Success),
        Supported: true,
        VersionID: payload.VersionID ?? undefined,
        VersionNumber: typeof payload.VersionNumber === 'number' ? payload.VersionNumber : undefined,
        ErrorMessage: payload.ErrorMessage ?? undefined,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (isUnsupportedRestoreMutationError(msg)) {
        return {
          Success: false,
          Supported: false,
          ErrorMessage: msg,
        };
      }
      LogError(err);
      return {
        Success: false,
        Supported: true,
        ErrorMessage: msg || 'Failed to restore artifact version on server.',
      };
    }
  }

  /**
   * Dispatches an `@mention` in an anchored comment thread to the server (`ExecuteAnchoredCommentAgentMention`),
   * enforcing `ArtifactPermissionEngine` (`CanEdit` for `'edit'`, `CanRead` for `'comment'`/`'suggest'`).
   */
  public async ExecuteAnchoredCommentAgentMention(
    artifactId: string,
    agentHandle: string,
    agentMode: 'comment' | 'suggest' | 'edit',
    commentBody: string,
    anchorQuote?: string,
    providerOverride?: IMetadataProvider | null,
    conversationId?: string,
  ): Promise<{
    HandledByServer: boolean;
    Success: boolean;
    ReplyBody?: string;
    UpdatedContent?: string;
    VersionID?: string;
    VersionNumber?: number;
    SuggestionSaved?: boolean;
    SuggestionError?: string;
    ErrorMessage?: string;
  }> {
    const provider = resolveDefaultMetadataProvider(providerOverride);
    if (!isGraphQLCollaborationProvider(provider)) {
      return { HandledByServer: false, Success: false };
    }
    try {
      const gqlRes = await provider.ExecuteGQL(EXECUTE_ANCHORED_COMMENT_AGENT_MENTION_MUTATION, {
        artifactId,
        agentHandle,
        agentMode,
        commentBody,
        anchorQuote: anchorQuote ?? null,
        conversationId: conversationId ?? null,
      });
      const payload = gqlRes?.ExecuteAnchoredCommentAgentMention;
      if (!payload) {
        return {
          HandledByServer: true,
          Success: false,
          ErrorMessage: 'Server did not return ExecuteAnchoredCommentAgentMention response.',
        };
      }
      return {
        HandledByServer: true,
        Success: Boolean(payload.Success),
        ReplyBody: payload.ReplyBody ?? undefined,
        UpdatedContent: payload.UpdatedContent ?? undefined,
        VersionID: payload.VersionID ?? undefined,
        VersionNumber: typeof payload.VersionNumber === 'number' ? payload.VersionNumber : undefined,
        SuggestionSaved: typeof payload.SuggestionSaved === 'boolean' ? payload.SuggestionSaved : undefined,
        SuggestionError: payload.SuggestionError ?? undefined,
        ErrorMessage: payload.ErrorMessage ?? undefined,
      };
    } catch (err) {
      LogError(err);
      return {
        HandledByServer: true,
        Success: false,
        ErrorMessage:
          err instanceof Error ? err.message : 'Failed to execute anchored comment agent mention.',
      };
    }
  }

  /**
   * Alias for {@link ExecuteAnchoredCommentAgentMention} exposing `ReplyMessage` alongside `ReplyBody`.
   */
  public async DispatchAnchoredCommentAgentMention(
    artifactId: string,
    agentHandle: string,
    agentMode: 'comment' | 'suggest' | 'edit',
    commentBody: string,
    anchorQuote?: string,
    providerOverride?: IMetadataProvider | null,
    conversationId?: string,
  ): Promise<{
    HandledByServer: boolean;
    Success: boolean;
    ReplyBody?: string;
    ReplyMessage?: string;
    UpdatedContent?: string;
    VersionID?: string;
    VersionNumber?: number;
    SuggestionSaved?: boolean;
    SuggestionError?: string;
    ErrorMessage?: string;
  }> {
    const res = await this.ExecuteAnchoredCommentAgentMention(
      artifactId,
      agentHandle,
      agentMode,
      commentBody,
      anchorQuote,
      providerOverride,
      conversationId,
    );
    return {
      ...res,
      ReplyMessage: res.ReplyBody,
    };
  }

  /**
   * Fires the unified server-side `InvokeAgentInCommentThread` mutation for any anchored
   * comment thread (Documents, Spreadsheets, Slide Decks, or Entity Records).
   *
   * Security and authorization execute synchronously before returning `Status: 'Started'`;
   * pair with {@link SubscribeCommentAgentCompletion} to track progress and completion over
   * `PushStatusUpdates(SessionID)` and refresh the thread when the single final AI reply saves.
   */
  public async InvokeAgentInCommentThread(
    request: InvokeAgentInCommentThreadRequest,
    provider?: IMetadataProvider | null,
  ): Promise<InvokeAgentInCommentThreadResult> {
    const resolvedProvider = resolveDefaultMetadataProvider(provider);
    if (!isGraphQLCollaborationProvider(resolvedProvider)) {
      return {
        HandledByServer: false,
        Success: false,
        ConversationID: request.ConversationID,
        Status: 'Error',
        ErrorMessage: 'GraphQL provider is unavailable.',
      };
    }
    try {
      const gqlRes = await resolvedProvider.ExecuteGQL(INVOKE_AGENT_IN_COMMENT_THREAD_MUTATION, {
        conversationId: request.ConversationID,
        commentBody: request.CommentBody,
        agentId: request.AgentID ?? null,
        agentHandle: request.AgentHandle ?? null,
        agentMode: request.AgentMode ?? 'suggest',
        linkedEntityName: request.LinkedEntityName ?? null,
        linkedRecordId: request.LinkedRecordID ?? null,
        anchorType: request.AnchorType ?? null,
        anchorKey: request.AnchorKey ?? null,
        quotedText: request.QuotedText ?? null,
        sessionId: request.SessionID ?? null,
      });
      const payload = gqlRes?.InvokeAgentInCommentThread;
      if (!payload) {
        return {
          HandledByServer: true,
          Success: false,
          ConversationID: request.ConversationID,
          Status: 'Error',
          ErrorMessage:
            extractGraphQLErrorMessage(gqlRes) ||
            'Server did not return InvokeAgentInCommentThread response.',
        };
      }
      return {
        HandledByServer: true,
        Success: Boolean(payload.Success),
        SessionID: payload.SessionID ?? undefined,
        ConversationID: payload.ConversationID ?? request.ConversationID,
        AgentID: payload.AgentID ?? undefined,
        AgentName: payload.AgentName ?? undefined,
        Status: payload.Status === 'Started' ? 'Started' : 'Error',
        ErrorMessage: payload.ErrorMessage ?? undefined,
      };
    } catch (err) {
      LogError(err);
      return {
        HandledByServer: true,
        Success: false,
        ConversationID: request.ConversationID,
        Status: 'Error',
        ErrorMessage:
          err instanceof Error ? err.message : 'Failed to invoke agent in comment thread.',
      };
    }
  }

  /**
   * Executes a server-side Living Report refresh (`RefreshLivingArtifact`) for an editable Document,
   * Slide Deck, or Spreadsheet, updating live blocks/tables/formulas and persisting a new version if changed.
   */
  public async RefreshLivingArtifactNow(
    artifactId: string,
    options?: {
      VersionComments?: string;
      ForceSaveIfUnchanged?: boolean;
    },
    providerOverride?: IMetadataProvider | null,
  ): Promise<RefreshLivingArtifactResult> {
    const provider = resolveDefaultMetadataProvider(providerOverride);
    if (!isGraphQLCollaborationProvider(provider)) {
      return {
        HandledByServer: false,
        Success: false,
        Changed: false,
        SavedNewVersion: false,
        HighlightLines: [],
      };
    }
    try {
      const gqlRes = await provider.ExecuteGQL(REFRESH_LIVING_ARTIFACT_MUTATION, {
        artifactId,
        versionComments: options?.VersionComments ?? null,
        forceSaveIfUnchanged: Boolean(options?.ForceSaveIfUnchanged),
      });
      const payload = gqlRes?.RefreshLivingArtifact;
      if (!payload) {
        return {
          HandledByServer: true,
          Success: false,
          Changed: false,
          SavedNewVersion: false,
          HighlightLines: [],
          ErrorMessage:
            extractGraphQLErrorMessage(gqlRes) ||
            'Server did not return RefreshLivingArtifact response.',
        };
      }
      return {
        HandledByServer: true,
        Success: Boolean(payload.Success),
        Changed: Boolean(payload.Changed),
        SavedNewVersion: Boolean(payload.SavedNewVersion),
        ArtifactVersionID: payload.ArtifactVersionID ?? undefined,
        VersionNumber:
          typeof payload.VersionNumber === 'number' ? payload.VersionNumber : undefined,
        DiffSummary: payload.DiffSummary ?? undefined,
        HighlightLines: Array.isArray(payload.HighlightLines) ? payload.HighlightLines : [],
        ErrorMessage: payload.ErrorMessage ?? undefined,
      };
    } catch (err) {
      LogError(err);
      return {
        HandledByServer: true,
        Success: false,
        Changed: false,
        SavedNewVersion: false,
        HighlightLines: [],
        ErrorMessage:
          err instanceof Error ? err.message : 'Failed to refresh Living Report artifact.',
      };
    }
  }

  /**
   * Loads the active or paused `MJ: Scheduled Jobs` Living Report schedule bound to `artifactId`.
   */
  public async GetLivingReportSchedule(
    artifactId: string,
    providerOverride?: IMetadataProvider | null,
  ): Promise<LivingReportScheduleResult> {
    const provider = resolveDefaultMetadataProvider(providerOverride);
    if (!isGraphQLCollaborationProvider(provider)) {
      return { HandledByServer: false, Success: false };
    }
    try {
      const gqlRes = await provider.ExecuteGQL(GET_LIVING_REPORT_SCHEDULE_QUERY, {
        artifactId,
      });
      const payload = gqlRes?.GetArtifactLivingReportSchedule;
      if (!payload) {
        return {
          HandledByServer: true,
          Success: false,
          ErrorMessage:
            extractGraphQLErrorMessage(gqlRes) ||
            'Server did not return GetArtifactLivingReportSchedule response.',
        };
      }
      return {
        HandledByServer: true,
        Success: Boolean(payload.Success),
        Schedule: normalizeLivingReportSchedule(payload.Schedule),
        ErrorMessage: payload.ErrorMessage ?? undefined,
      };
    } catch (err) {
      LogError(err);
      return {
        HandledByServer: true,
        Success: false,
        ErrorMessage:
          err instanceof Error ? err.message : 'Failed to load Living Report schedule.',
      };
    }
  }

  /**
   * Creates or updates a Living Report recurring schedule for `artifactId`.
   */
  public async UpsertLivingReportSchedule(
    input: {
      ArtifactID: string;
      CronExpression: string;
      Timezone?: string;
      Name?: string;
      Enabled?: boolean;
      ForceSaveIfUnchanged?: boolean;
      ScheduleID?: string;
    },
    providerOverride?: IMetadataProvider | null,
  ): Promise<LivingReportScheduleResult> {
    const provider = resolveDefaultMetadataProvider(providerOverride);
    if (!isGraphQLCollaborationProvider(provider)) {
      return { HandledByServer: false, Success: false };
    }
    try {
      const gqlRes = await provider.ExecuteGQL(UPSERT_LIVING_REPORT_SCHEDULE_MUTATION, {
        artifactId: input.ArtifactID,
        cronExpression: input.CronExpression,
        timezone: input.Timezone ?? 'UTC',
        name: input.Name ?? null,
        enabled: input.Enabled ?? true,
        forceSaveIfUnchanged: Boolean(input.ForceSaveIfUnchanged),
        scheduleId: input.ScheduleID ?? null,
      });
      const payload = gqlRes?.UpsertArtifactLivingReportSchedule;
      if (!payload) {
        return {
          HandledByServer: true,
          Success: false,
          ErrorMessage:
            extractGraphQLErrorMessage(gqlRes) ||
            'Server did not return UpsertArtifactLivingReportSchedule response.',
        };
      }
      return {
        HandledByServer: true,
        Success: Boolean(payload.Success),
        Schedule: normalizeLivingReportSchedule(payload.Schedule),
        ErrorMessage: payload.ErrorMessage ?? undefined,
      };
    } catch (err) {
      LogError(err);
      return {
        HandledByServer: true,
        Success: false,
        ErrorMessage:
          err instanceof Error ? err.message : 'Failed to save Living Report schedule.',
      };
    }
  }

  /**
   * Deletes the Living Report schedule `scheduleId` bound to `artifactId`.
   */
  public async DeleteLivingReportSchedule(
    artifactId: string,
    scheduleId: string,
    providerOverride?: IMetadataProvider | null,
  ): Promise<DeleteLivingReportScheduleResult> {
    const provider = resolveDefaultMetadataProvider(providerOverride);
    if (!isGraphQLCollaborationProvider(provider)) {
      return { HandledByServer: false, Success: false, Deleted: false };
    }
    try {
      const gqlRes = await provider.ExecuteGQL(DELETE_LIVING_REPORT_SCHEDULE_MUTATION, {
        artifactId,
        scheduleId,
      });
      const payload = gqlRes?.DeleteArtifactLivingReportSchedule;
      if (!payload) {
        return {
          HandledByServer: true,
          Success: false,
          Deleted: false,
          ErrorMessage:
            extractGraphQLErrorMessage(gqlRes) ||
            'Server did not return DeleteArtifactLivingReportSchedule response.',
        };
      }
      return {
        HandledByServer: true,
        Success: Boolean(payload.Success),
        Deleted: Boolean(payload.Deleted),
        ErrorMessage: payload.ErrorMessage ?? undefined,
      };
    } catch (err) {
      LogError(err);
      return {
        HandledByServer: true,
        Success: false,
        Deleted: false,
        ErrorMessage:
          err instanceof Error ? err.message : 'Failed to delete Living Report schedule.',
      };
    }
  }

  /**
   * Returns `/slash` commands filtered by an optional query string.
   */
  public GetSlashCommands(query = ''): DocumentSlashCommand[] {
    return FilterDocumentSlashCommands(query, ARTIFACT_AI_ASSISTANT_ENABLED);
  }

  /**
   * Segments a Markdown document into discrete blocks and `:::mj-block` directives.
   */
  public ParseDocumentSegments(markdown: string): DocumentRenderSegment[] {
    return CoreParseDocumentSegments(markdown);
  }

  /**
   * Extracts the Table of Contents (headings + embedded MJ blocks) from the Markdown document.
   */
  public ExtractOutline(markdown: string): DocumentOutlineItem[] {
    return ExtractDocumentOutline(markdown);
  }

  /**
   * Computes live word, character, line, and embedded block counts for the document status bar.
   */
  public ComputeWordStats(markdown: string): {
    Words: number;
    Characters: number;
    Lines: number;
    LiveBlocks: number;
    EmbeddedArtifacts: number;
  } {
    return ComputeDocumentWordStats(markdown);
  }

  /**
   * Computes a deterministic line-by-line diff between two document versions.
   */
  public ComputeLineDiff(oldContent: string, newContent: string): DocumentDiffResult {
    return ComputeDocumentLineDiff(oldContent, newContent);
  }

  /**
   * Computes a Word / Google-Docs-style token-level redline diff and granular word/phrase change hunks.
   */
  public ComputeWordLevelDiff(oldContent: string, newContent: string): DocumentWordDiffResult {
    return ComputeDocumentWordDiff(oldContent, newContent);
  }
}
