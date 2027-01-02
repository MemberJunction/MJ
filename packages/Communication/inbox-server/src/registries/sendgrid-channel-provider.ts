/**
 * @fileoverview First-party SendGrid Mail Unified Inbox channel provider (`DriverClass = 'SendGridMail'`).
 *
 * Connects SendGrid Inbound Parse webhooks and SendGrid outbound API delivery directly onto
 * MJ's Unified Inbox (`BaseInboxChannelProvider` + `PersistNormalizedSyncItems`) so agent-owned
 * mailboxes inherit RFC 5322 thread branching, deduplication, MJ File Storage attachment refs,
 * 3-tier governance, Pending Approval / Undo Outbox, and Unified Inbox L0-L5 UI without a
 * parallel mail stack.
 *
 * @module @memberjunction/inbox-server
 */

import * as crypto from 'node:crypto';
import { SanitizeAllowedOutboundNotificationHeaders } from '../feed/notification-email-dedup.js';
import { LogError, RunView } from '@memberjunction/core';
import { EscapeSQLString, RegisterClass } from '@memberjunction/global';
import { MJInboxMessageEntity } from '@memberjunction/core-entities';
import { CredentialEngine } from '@memberjunction/credentials';
import { IsSharedInboxAccountScope } from '@memberjunction/scheduling-engine';
import {
    CommunicationEngine,
    ComputeAgentOriginHeaderValue,
    type InboundCommsMessage,
} from '@memberjunction/communication-engine';
import {
    Message,
    type ProviderCredentialsBase,
} from '@memberjunction/communication-types';
import {
    AudienceAwareChannelProviderBase,
    BaseInboxChannelProvider,
    InboxChannelError,
    PersistNormalizedSyncItems,
    type InboxChannelCapabilities,
    type InboxChannelProviderContext,
    type InboxChannelSyncResult,
    type InboxDispatchInput,
    type InboxDispatchReceipt,
    type NormalizedSyncItem,
} from './base-channel-provider.js';
import {
    SanitizeInboundInboxMessageTier0,
    type InboxSanitizerStatus,
    type InboxTier0SanitizeResult,
} from '../security/inbox-tier0-sanitizer.js';
import { RunInInboxServerWriteScope } from '../entities/inbox-server-scope.js';
import { ResolveInboxHmacSecret } from '../engine/inbox-service.js';
import type { MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import type { InboxDecisionExecutor } from '../ai/inbox-decision-service.js';
import {
    MergeTrustRatingIntoRuleEvaluationJSON,
    RateUntrustedInboxMessageFactsOnly,
    type UntrustedTrustRatingFact,
} from '../ai/inbox-untrusted-trust-rater.js';

/** Trust classification for an inbound agent-inbox message. */
export type InboxMessageTrustState = 'Trusted' | 'Untrusted' | 'Quarantined';

/** Options supplied when ingesting a verified SendGrid inbound webhook message into an agent inbox. */
export interface SendGridInboundIngestOptions {
    /** Whether inbound email passed SPF+DKIM+DMARC sender authentication. */
    SenderAuthVerified: boolean;
    /** Whether the authenticated sender is the mailbox owner. */
    IsOwnerSender: boolean;
    /** Whether any external (non-owner, non-agent) participant appears in To/CC. */
    HasExternalParticipants?: boolean;
    /** Explicit trust state override (only allowed to tighten trust, never widen unauthenticated mail). */
    TrustStateOverride?: InboxMessageTrustState;
    /** Optional rule evaluation provenance JSON to persist alongside the message. */
    RuleEvaluationJSON?: string | null;
    /** Optional decision prompt used to rate Untrusted/Quarantined messages with tool-less AIDecisionRunner. */
    TrustRatingDecisionPrompt?: MJAIPromptEntityExtended | null;
    /** Optional spend-cap gate callback that skips trust rating at $0 cost when limits are reached. */
    ShouldSkipTrustRating?: () => Promise<boolean> | boolean;
    /** Optional injectable decision executor for deterministic testing. */
    TrustRatingDecisionExecutor?: InboxDecisionExecutor;
    /**
     * Optional ISO timestamp written into `MetadataJSON.agentWakeClaimedAt` atomically at row
     * insert time so concurrent duplicate deliveries arriving during async trust rating cannot
     * see an unclaimed row and trigger a second wake (H-1).
     */
    InitialWakeClaimedAt?: string | null;
}

/** Result returned by `SendGridInboxChannelProvider.IngestInboundEmail`. */
export interface SendGridInboundIngestResult {
    SyncResult: InboxChannelSyncResult;
    MessageID: string | null;
    Duplicate: boolean;
    TrustState: InboxMessageTrustState;
    SanitizerResult: InboxTier0SanitizeResult;
    TrustRatingFact?: UntrustedTrustRatingFact;
}

function generateRfc5322MessageId(fromAddress: string): string {
    const atIdx = fromAddress.indexOf('@');
    const domain = atIdx >= 0 ? fromAddress.slice(atIdx + 1).replace(/[^a-z0-9.-]/gi, '') : 'memberjunction.local';
    const token = crypto.randomBytes(12).toString('hex');
    return `<mj-${token}@${domain || 'memberjunction.local'}>`;
}

function computeThreadOriginHash(threadId: string): string {
    return crypto.createHash('sha256').update(threadId, 'utf8').digest('hex').slice(0, 16);
}

/**
 * Computes a canonical deterministic `ProviderMessageID` for an inbound SendGrid email so
 * concurrent or retried deliveries carrying the same RFC 5322 `Message-ID` map to the exact same
 * key protected by `UQ_InboxMessage_Account_ProviderMessage(AccountID, ProviderMessageID)`.
 */
export function ComputeCanonicalSendGridProviderMessageId(
    message: Pick<InboundCommsMessage, 'ProviderMessageID' | 'InternetMessageID' | 'To'>
): string {
    const internetId = message.InternetMessageID?.trim().toLowerCase() ?? '';
    const recipient = (message.To ?? '').trim().toLowerCase();
    if (internetId) {
        return recipient ? `${internetId}::rcpt:${recipient}` : internetId;
    }
    return message.ProviderMessageID.trim();
}

function isUniqueConstraintErrorMessage(errMsg: string | undefined): boolean {
    if (!errMsg) return false;
    return (
        /UQ_InboxMessage_Account_ProviderMessage/i.test(errMsg) ||
        /Violation of UNIQUE KEY constraint/i.test(errMsg) ||
        /Cannot insert duplicate key/i.test(errMsg) ||
        /duplicate key value violates unique constraint/i.test(errMsg) ||
        /\b(?:error|code|sqlstate)\s*[:=#]?\s*(?:2627|2601|23505)\b/i.test(errMsg)
    );
}

/**
 * Computes the server-enforced `TrustState` for an inbound agent-inbox email.
 * Fail-closed invariant: unauthenticated mail (`SenderAuthVerified !== true`), mail with
 * `SanitizerStatus === 'Held'`, or mail involving non-owner senders / external participants /
 * quoted external content NEVER defaults to `'Trusted'`.
 */
export function ComputeInboundMessageTrustState(
    sanitizerStatus: InboxSanitizerStatus,
    hasQuotedOrForwardedText: boolean,
    options: SendGridInboundIngestOptions
): InboxMessageTrustState {
    if (sanitizerStatus === 'Held') {
        return 'Quarantined';
    }
    if (!options.SenderAuthVerified) {
        return options.TrustStateOverride === 'Quarantined' ? 'Quarantined' : 'Untrusted';
    }
    if (
        options.IsOwnerSender &&
        !options.HasExternalParticipants &&
        !hasQuotedOrForwardedText &&
        options.TrustStateOverride !== 'Untrusted' &&
        options.TrustStateOverride !== 'Quarantined'
    ) {
        return 'Trusted';
    }
    if (options.TrustStateOverride === 'Quarantined') {
        return 'Quarantined';
    }
    return 'Untrusted';
}

/**
 * First-party SendGrid Mail Unified Inbox channel provider (`DriverClass = 'SendGridMail'`).
 */
@RegisterClass(BaseInboxChannelProvider, 'SendGridMail')
export class SendGridInboxChannelProvider extends AudienceAwareChannelProviderBase {
    public readonly DriverClass = 'SendGridMail';
    public readonly Capabilities: InboxChannelCapabilities = {
        Shape: 'Mail',
        ConversationModel: 'email-threaded',
        SupportedReplyModes: ['reply', 'reply-all', 'forward'],
        SupportsRecipientEditing: true,
        SupportsSubjectEditing: true,
        SupportsQuoteReply: true,
        SupportsRichHtml: true,
        SupportsThreads: true,
        ReadState: { Granularity: 'Message', Bidirectional: false },
        SupportsDraftSync: false,
        SupportsAttachments: true,
        SupportsOutboundAttachments: true,
        MaxAttachmentSizeBytes: 25 * 1024 * 1024,
        SupportsNewConversation: true,
        SupportsCalendar: false,
        SupportsSharedMailbox: true,
        EditableMessages: false,
        PushTransport: 'Webhook',
        CachePolicy: 'NoCache',
        MaxCacheDays: 0,
        DeletionSemantics: 'NativeSoftDelete',
        ExternalAudienceAware: true,
        SupportsProviderSearch: false,
        SupportsReactions: false,
        SupportsSourceTags: false,
        SupportsSourceCorrelationMetadata: false,
        SupportsSnoozeFolderMirror: false,
        SupportsArchive: true,
        SupportsDelete: false,
        SupportsTrash: false,
        SupportsRestoreFromTrash: false,
        SupportsEmptyTrash: false,
    };

    /**
     * SendGrid Mail is strictly webhook push-driven (Inbound Parse). Pull sync is a clean no-op.
     */
    public async SyncAccount(
        _ctx: InboxChannelProviderContext,
        _forceFullSync: boolean
    ): Promise<InboxChannelSyncResult> {
        return {
            SyncedThreads: 0,
            SyncedMessages: 0,
            NewMessageIDs: [],
        };
    }

    /**
     * Runs Tier-0 deterministic sanitization, computes server-enforced `TrustState`, and persists
     * an inbound SendGrid email into the Unified Inbox via `PersistNormalizedSyncItems` (inheriting
     * RFC 5322 thread branching, dedupe, and opaque File Storage attachment refs).
     */
    public async IngestInboundEmail(
        ctx: InboxChannelProviderContext,
        message: InboundCommsMessage,
        options: SendGridInboundIngestOptions
    ): Promise<SendGridInboundIngestResult> {
        const sanitizerResult = SanitizeInboundInboxMessageTier0({
            Subject: message.Subject,
            BodyPlainText: message.Body,
            BodyHTML: message.HTMLBody ?? null,
        });

        const trustState = ComputeInboundMessageTrustState(
            sanitizerResult.SanitizerStatus,
            sanitizerResult.HasQuotedOrForwardedText,
            options
        );

        const toRecipients = (message.ToRecipients && message.ToRecipients.length > 0
            ? message.ToRecipients
            : message.To
              ? [message.To]
              : []
        ).map((addr) => ({ Name: null, Address: addr, Role: 'To' as const, IsExternal: true }));

        const ccRecipients = (message.CCRecipients ?? []).map((addr) => ({
            Name: null,
            Address: addr,
            Role: 'CC' as const,
            IsExternal: true,
        }));

        const receivedAtIso = message.ReceivedAtISO || new Date().toISOString();
        const receivedMs = Date.parse(receivedAtIso);
        const providerThreadId =
            message.ThreadKey?.trim() ||
            message.InternetMessageID?.trim() ||
            message.ProviderMessageID;

        const attachments = (message.Attachments ?? []).map((att, idx) => ({
            ID: att.FileID ?? `att-${idx + 1}`,
            FileName: att.FileName || `attachment-${idx + 1}`,
            ContentType: att.ContentType,
            SizeBytes: att.SizeBytes ?? 0,
            ScanStatus: (att.Blocked === true ? 'Blocked' : 'Not Scanned') as 'Blocked' | 'Not Scanned',
        }));

        const canonicalProviderMsgId = ComputeCanonicalSendGridProviderMessageId(message);
        const syncItem: NormalizedSyncItem = {
            ProviderThreadID: providerThreadId,
            ProviderMessageID: canonicalProviderMsgId,
            InternetMessageID: message.InternetMessageID ?? null,
            InReplyTo: message.InReplyTo ?? null,
            References: message.References ? [...message.References] : undefined,
            SourceChannelKind: 'Email',
            Direction: 'Inbound',
            AuthoredBy: 'External Sender',
            SenderName: null,
            SenderAddress: message.From || null,
            Recipients: [...toRecipients, ...ccRecipients],
            Subject: message.Subject ?? null,
            BodyPlainText: message.Body ?? null,
            BodyHTML: message.HTMLBody ?? null,
            Attachments: attachments,
            SentAt: new Date(Number.isFinite(receivedMs) ? receivedMs : Date.now()),
            ReceivedAt: new Date(Number.isFinite(receivedMs) ? receivedMs : Date.now()),
            IsRead: false,
            HasExplicitReadState: true,
            IsArchived: false,
            OutboundVerified: false,
            // Stamp TrustState/SanitizerStatus atomically at insert time (zero brief default-'Trusted' window, H-1).
            TrustState: trustState,
            SanitizerStatus: sanitizerResult.SanitizerStatus,
            SanitizerSummaryJSON: JSON.stringify(sanitizerResult.Summary),
            RuleEvaluationJSON: options.RuleEvaluationJSON ?? null,
            CursorTimestampMs: Number.isFinite(receivedMs) ? receivedMs : Date.now(),
            ExtraMetadata: {
                inboundCommsProviderKey: message.ProviderKey,
                originalProviderMessageID: message.ProviderMessageID,
                senderAuthVerified: options.SenderAuthVerified,
                senderAuthDetail: message.SenderAuthDetail ?? null,
                loopSuppressed: message.LoopSuppressed === true,
                loopSuppressionReason: message.LoopSuppressionReason ?? null,
                hasQuotedOrForwardedText: sanitizerResult.HasQuotedOrForwardedText,
                sanitizerStatus: sanitizerResult.SanitizerStatus,
                trustState,
                sanitizedPlainText: sanitizerResult.SanitizedPlainText,
                sanitizedSubject: sanitizerResult.SanitizedSubject,
                ...(options.InitialWakeClaimedAt ? { agentWakeClaimedAt: options.InitialWakeClaimedAt } : {}),
                ...(message.CommunicationLogID ? { communicationLogID: message.CommunicationLogID } : {}),
            },
        };

        const syncResult = await PersistNormalizedSyncItems(
            ctx,
            [syncItem],
            'SendGridInboxChannelProvider.IngestInboundEmail'
        );

        const hitConcurrentUniqueConstraint =
            syncResult.SyncedMessages === 0 &&
            syncResult.NewMessageIDs.length === 0 &&
            isUniqueConstraintErrorMessage(syncResult.ErrorMessage);

        const isDuplicate =
            hitConcurrentUniqueConstraint ||
            (!syncResult.ErrorMessage &&
                syncResult.SyncedMessages === 0 &&
                syncResult.NewMessageIDs.length === 0);

        const normalizedSyncResult: InboxChannelSyncResult = hitConcurrentUniqueConstraint
            ? {
                  SyncedThreads: syncResult.SyncedThreads,
                  SyncedMessages: syncResult.SyncedMessages,
                  NextCursorJSON: syncResult.NextCursorJSON,
                  NewMessageIDs: syncResult.NewMessageIDs,
              }
            : syncResult;

        let trustRatingFact: UntrustedTrustRatingFact | undefined;
        let effectiveRuleEvaluationJson = options.RuleEvaluationJSON ?? null;
        if (!isDuplicate && (trustState === 'Untrusted' || trustState === 'Quarantined')) {
            try {
                trustRatingFact = await RateUntrustedInboxMessageFactsOnly({
                    SenderAddress: message.From,
                    Subject: message.Subject,
                    BodyPlainText: message.Body,
                    SenderAuthVerified: options.SenderAuthVerified,
                    SanitizerStatus: sanitizerResult.SanitizerStatus,
                    DecisionPrompt: options.TrustRatingDecisionPrompt,
                    ContextUser: ctx.Principal.ContextUser,
                    Provider: ctx.Provider,
                    ShouldSkipRating: options.ShouldSkipTrustRating,
                    DecisionExecutor: options.TrustRatingDecisionExecutor,
                });
                effectiveRuleEvaluationJson = MergeTrustRatingIntoRuleEvaluationJSON(
                    effectiveRuleEvaluationJson,
                    trustRatingFact,
                );
            } catch (err) {
                LogError(
                    `[SendGridInboxChannelProvider] Untrusted trust rating failed; continuing metadata stamp safely: ${err instanceof Error ? err.message : String(err)}`
                );
            }
        }

        const messageId = syncResult.NewMessageIDs[0] ?? null;
        if (messageId && effectiveRuleEvaluationJson !== (options.RuleEvaluationJSON ?? null)) {
            await this.stampMessageTrustAndSanitizerMetadata(
                ctx,
                messageId,
                trustState,
                sanitizerResult,
                effectiveRuleEvaluationJson
            );
        }

        return {
            SyncResult: normalizedSyncResult,
            MessageID: messageId,
            Duplicate: isDuplicate,
            TrustState: trustState,
            SanitizerResult: sanitizerResult,
            TrustRatingFact: trustRatingFact,
        };
    }

    /**
     * Dispatches an outbound email from an Agent-owned SendGrid Inbox account with RFC 5322
     * threading headers, RFC 3834 loop-defense headers, and HMAC-signed `X-MJ-Agent-Origin`.
     * Fails closed if the account lacks a valid decrypted SendGrid `CredentialID` (zero env fallback).
     */
    public async DispatchMessage(
        ctx: InboxChannelProviderContext,
        input: InboxDispatchInput
    ): Promise<InboxDispatchReceipt> {
        const fromAddress = ctx.Account.AddressOrHandle?.trim() ?? '';
        if (!fromAddress) {
            throw new InboxChannelError(
                `SendGrid Inbox account '${ctx.Account.ID}' has no AddressOrHandle configured.`,
                'Disconnected',
                'Definite'
            );
        }

        const toList = (input.Recipients ?? [])
            .filter((r) => (r.Role ?? 'To') === 'To' && r.Address?.trim())
            .map((r) => r.Address.trim());
        const ccList = (input.Recipients ?? [])
            .filter((r) => r.Role === 'CC' && r.Address?.trim())
            .map((r) => r.Address.trim());
        const bccList = (input.Recipients ?? [])
            .filter((r) => r.Role === 'BCC' && r.Address?.trim())
            .map((r) => r.Address.trim());

        if (toList.length === 0) {
            throw new InboxChannelError(
                'SendGrid outbound dispatch requires at least one To recipient.',
                'Healthy',
                'Definite'
            );
        }

        const credentials = await this.resolveSendGridCredentials(ctx);

        const commEngine = CommunicationEngine.Instance;
        if (!commEngine.Loaded) {
            await commEngine.Config(false, ctx.Principal.ContextUser, ctx.Provider);
        }

        const generatedMsgId = generateRfc5322MessageId(fromAddress);
        const headers: Record<string, string> = {
            'Message-ID': generatedMsgId,
            'Auto-Submitted': 'auto-replied',
            'X-Auto-Response-Suppress': 'All',
        };

        const safeExtraHeaders = SanitizeAllowedOutboundNotificationHeaders(input.ExtraHeaders);
        if (safeExtraHeaders) {
            for (const [name, val] of Object.entries(safeExtraHeaders)) {
                headers[name] = val;
            }
        }

        if (input.ReplyToProviderMessageID?.trim()) {
            headers['In-Reply-To'] = input.ReplyToProviderMessageID.trim();
            headers['References'] = input.ReplyToProviderMessageID.trim();
        }

        const agentId = (ctx.Account as { AgentID?: string | null }).AgentID?.trim() || null;
        if (agentId) {
            const threadSeed = input.ThreadProviderID?.trim() || generatedMsgId;
            headers['X-MJ-Agent-Origin'] = ComputeAgentOriginHeaderValue(
                agentId,
                computeThreadOriginHash(threadSeed),
                ResolveInboxHmacSecret()
            );
        }

        const outboundMsg = new Message();
        outboundMsg.From = fromAddress;
        outboundMsg.FromName = ctx.Account.DisplayLabel || fromAddress;
        outboundMsg.To = toList[0];
        if (toList.length > 1) {
            outboundMsg.CCRecipients = [...toList.slice(1), ...ccList];
        } else if (ccList.length > 0) {
            outboundMsg.CCRecipients = ccList;
        }
        if (bccList.length > 0) {
            outboundMsg.BCCRecipients = bccList;
        }
        outboundMsg.Subject = input.Subject ?? '';
        outboundMsg.Body = input.BodyPlainText ?? '';
        if (input.BodyHTML) {
            outboundMsg.HTMLBody = input.BodyHTML;
        }
        if (input.Attachments && input.Attachments.length > 0) {
            const maxTotalBytes = 25 * 1024 * 1024;
            let totalBytes = 0;
            outboundMsg.Attachments = input.Attachments.map((att) => {
                const compactBase64 = (att.ContentBase64 ?? '').replace(/\s+/g, '');
                if (!att.FileName?.trim() || !att.ContentType?.trim() || !compactBase64) {
                    throw new InboxChannelError(
                        `SendGrid outbound attachment '${att.FileName || att.ID || 'unnamed'}' is missing required FileName, ContentType, or ContentBase64 data.`,
                        'Healthy',
                        'Definite'
                    );
                }
                if (compactBase64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(compactBase64)) {
                    throw new InboxChannelError(
                        `SendGrid outbound attachment '${att.FileName}' has malformed Base64 payload data.`,
                        'Healthy',
                        'Definite'
                    );
                }
                const decodedBytes = Buffer.from(compactBase64, 'base64').byteLength;
                if (decodedBytes <= 0) {
                    throw new InboxChannelError(
                        `SendGrid outbound attachment '${att.FileName}' decoded to zero bytes.`,
                        'Healthy',
                        'Definite'
                    );
                }
                totalBytes += decodedBytes;
                if (totalBytes > maxTotalBytes) {
                    throw new InboxChannelError(
                        `SendGrid outbound attachments exceed the 25 MB total message limit (${totalBytes} bytes).`,
                        'Healthy',
                        'Definite'
                    );
                }
                return {
                    ID: att.ID,
                    FileName: att.FileName,
                    ContentType: att.ContentType,
                    ContentBase64: compactBase64,
                    SizeBytes: decodedBytes,
                };
            });
        }
        outboundMsg.Headers = headers;

        const sendResult = await commEngine.SendSingleMessage(
            'SendGrid',
            'Email',
            outboundMsg,
            undefined,
            false,
            credentials,
            ctx.Principal.ContextUser
        );

        if (!sendResult.Success) {
            throw new InboxChannelError(
                `SendGrid outbound delivery failed: ${sendResult.Error ?? 'unknown error'}`,
                'Disconnected',
                'Unknown'
            );
        }

        return {
            ProviderMessageID: generatedMsgId,
            ProviderThreadID: input.ThreadProviderID?.trim() || generatedMsgId,
            InternetMessageID: generatedMsgId,
            SentAt: new Date().toISOString(),
        };
    }

    private async resolveSendGridCredentials(
        ctx: InboxChannelProviderContext
    ): Promise<ProviderCredentialsBase & Record<string, unknown>> {
        // Security (F-34 / M3 / P1-5): Enforce the org-credential scope gate BEFORE resolving
        // CredentialID so Personal non-agent mailboxes (AgentID == null) can NEVER hijack org
        // SendGrid keys, while server-provisioned personal derived-agent mailboxes (AgentID != null)
        // and Org Shared accounts continue to send via org SendGrid.
        const canUseOrgCredential =
            IsSharedInboxAccountScope(ctx.Account.AccountScope) ||
            Boolean(ctx.Account.AgentID);
        if (!canUseOrgCredential) {
            throw new InboxChannelError(
                `Personal Inbox account '${ctx.Account.DisplayLabel || ctx.Account.ID}' may not use an organization CredentialID; connect a personal OAuth account instead.`,
                'Reauth Required',
                'Definite'
            );
        }

        const credentialId = ctx.Account.CredentialID?.trim() ?? '';
        if (!credentialId) {
            throw new InboxChannelError(
                `SendGrid Inbox account '${ctx.Account.ID}' has no CredentialID configured; refusing ambient environment fallback.`,
                'Reauth Required',
                'Definite'
            );
        }

        await CredentialEngine.Instance.Config(false, ctx.Principal.ContextUser, ctx.Provider);
        const decrypted = await CredentialEngine.Instance.GetCredential('', {
            credentialId,
            contextUser: ctx.Principal.ContextUser,
            subsystem: 'SendGridInboxChannelProvider.DispatchMessage',
        });
        const values = (decrypted?.values ?? null) as Record<string, unknown> | null;
        const apiKey =
            (typeof values?.['apiKey'] === 'string' && values['apiKey'].trim()) ||
            (typeof values?.['APIKey'] === 'string' && values['APIKey'].trim()) ||
            '';
        if (!apiKey) {
            throw new InboxChannelError(
                `SendGrid Credential '${credentialId}' is missing required 'apiKey' value.`,
                'Reauth Required',
                'Definite'
            );
        }

        return {
            ...values,
            apiKey,
            disableEnvironmentFallback: true,
        };
    }

    private async stampMessageTrustAndSanitizerMetadata(
        ctx: InboxChannelProviderContext,
        messageId: string,
        trustState: InboxMessageTrustState,
        sanitizerResult: InboxTier0SanitizeResult,
        ruleEvaluationJson: string | null
    ): Promise<void> {
        try {
            await RunInInboxServerWriteScope(ctx.Principal.ContextUser.ID, ['MJ: Inbox Messages'], async () => {
                const rv = RunView.FromMetadataProvider(ctx.Provider);
                const res = await rv.RunView<MJInboxMessageEntity>(
                    {
                        EntityName: 'MJ: Inbox Messages',
                        ExtraFilter: `ID='${EscapeSQLString(messageId)}'`,
                        MaxRows: 1,
                        ResultType: 'entity_object',
                    },
                    ctx.Principal.ContextUser
                );
                const msg = res.Success ? res.Results?.[0] : undefined;
                if (!msg) return;
                msg.TrustState = trustState;
                msg.SanitizerStatus = sanitizerResult.SanitizerStatus;
                msg.SanitizerSummaryJSON = JSON.stringify(sanitizerResult.Summary);
                if (ruleEvaluationJson !== null) {
                    msg.RuleEvaluationJSON = ruleEvaluationJson;
                }
                const saved = await msg.Save();
                if (!saved) {
                    LogError(
                        `[SendGridInboxChannelProvider] Failed stamping TrustState/SanitizerStatus on message '${messageId}': ${
                            msg.LatestResult?.CompleteMessage ?? 'unknown'
                        }`
                    );
                }
            });
        } catch (err) {
            LogError(
                `[SendGridInboxChannelProvider] Error stamping TrustState/SanitizerStatus on message '${messageId}': ${
                    err instanceof Error ? err.message : String(err)
                }`
            );
        }
    }
}
