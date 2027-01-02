/**
 * @fileoverview SendGrid Inbound Parse -> Agent Inbox (`SendGridInboxChannelProvider.IngestInboundEmail`) bridge.
 *
 * Enforces strict per-owner isolation (reloading the target `MJ: Inbox Accounts` entity under `ownerUser`
 * with zero system-user fallback), fail-closed Tier-0 sanitization and trust rating, quarantine wake
 * suppression, canonical RFC 5322 `Message-ID` duplicate idempotency, and durable wake-dispatch tracking
 * so WorkQueue retries after post-ingest wake failures still deliver the wake without duplicating messages.
 *
 * @module @memberjunction/server/services/SendGridAgentInboxBridge
 */
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { LogError, RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type {
    MJInboxAccountEntity,
    MJInboxChannelTypeEntity,
    MJInboxMessageEntity,
} from '@memberjunction/core-entities';
import type { InboundCommsMessage } from '@memberjunction/communication-engine';
import {
    BaseInboxChannelProvider,
    ComputeCanonicalSendGridProviderMessageId,
    CreatePrincipalContext,
    EscapeInboxLikePattern,
    ResolveInboxHmacSecret,
    RunInInboxServerWriteScope,
    SendGridInboxChannelProvider,
    type InboxChannelProviderContext,
    type InboxMessageTrustState,
    type InboxSanitizerStatus,
    type SendGridInboundIngestOptions,
    type SendGridInboundIngestResult,
} from '@memberjunction/inbox-server';
import { UserCache } from '@memberjunction/sqlserver-dataprovider';

/** Injectable dependencies for testing {@link BridgeInboundSendGridEmailToAgentInbox}. */
export interface SendGridAgentInboxBridgeOptions {
    ChannelProvider?: Pick<SendGridInboxChannelProvider, 'IngestInboundEmail' | 'Capabilities'>;
    HmacSecret?: string;
    ResolveOwnerUser?: (ownerUserId: string) => UserInfo | undefined;
    TrustRatingDecisionPrompt?: SendGridInboundIngestOptions['TrustRatingDecisionPrompt'];
    ShouldSkipTrustRating?: SendGridInboundIngestOptions['ShouldSkipTrustRating'];
    TrustRatingDecisionExecutor?: SendGridInboundIngestOptions['TrustRatingDecisionExecutor'];
}

/** Structured outcome returned by {@link BridgeInboundSendGridEmailToAgentInbox}. */
export interface SendGridAgentInboxBridgeResult {
    readonly Matched: boolean;
    readonly Duplicate: boolean;
    /** True when a previously persisted message has ALREADY completed agent wake dispatch. */
    readonly AlreadyWoken: boolean;
    /** True when the wake in-flight claim was written atomically during message insert (H-1). */
    readonly WakeClaimedAtInsert?: boolean;
    readonly Quarantined: boolean;
    readonly Blocked: boolean;
    readonly MessageID: string | null;
    readonly TrustState: InboxMessageTrustState | null;
    readonly SanitizerStatus?: InboxSanitizerStatus;
    readonly SanitizedPlainText?: string;
    readonly SanitizedSubject?: string;
    readonly HasQuotedOrForwardedText?: boolean;
    readonly HasExternalParticipants?: boolean;
    readonly OwnerUser?: UserInfo;
    readonly ReasonCode?: string;
    readonly Message?: string;
    readonly IngestResult?: SendGridInboundIngestResult;
}

const WAKE_IN_FLIGHT_CLAIM_TTL_MS = 60_000; // prevents concurrent redeliveries from double-waking while allowing crash recovery

const TRUST_STATE_SEVERITY: Readonly<Record<InboxMessageTrustState, number>> = {
    Trusted: 0,
    Untrusted: 1,
    Quarantined: 2,
};

const SANITIZER_STATUS_SEVERITY: Readonly<Record<InboxSanitizerStatus, number>> = {
    Clean: 0,
    Sanitized: 1,
    Flagged: 2,
    Held: 3,
};

function pickMoreRestrictiveTrustState(
    columnValue: InboxMessageTrustState | null | undefined,
    metadataValue: InboxMessageTrustState | null | undefined,
): InboxMessageTrustState | null {
    if (columnValue && metadataValue) {
        return TRUST_STATE_SEVERITY[metadataValue] >= TRUST_STATE_SEVERITY[columnValue]
            ? metadataValue
            : columnValue;
    }
    return columnValue ?? metadataValue ?? null;
}

function pickMoreRestrictiveSanitizerStatus(
    columnValue: InboxSanitizerStatus | null | undefined,
    metadataValue: InboxSanitizerStatus | null | undefined,
): InboxSanitizerStatus | null {
    if (columnValue && metadataValue) {
        return SANITIZER_STATUS_SEVERITY[metadataValue] >= SANITIZER_STATUS_SEVERITY[columnValue]
            ? metadataValue
            : columnValue;
    }
    return columnValue ?? metadataValue ?? null;
}

interface ParsedExistingInboxMessageMetadata {
    InternetMessageId: string | null;
    AgentWakeDispatchedAt: string | null;
    AgentWakeClaimedAt: string | null;
    SanitizedPlainText: string | null;
    SanitizedSubject: string | null;
    SanitizerStatus: InboxSanitizerStatus | null;
    TrustState: InboxMessageTrustState | null;
    HasQuotedOrForwardedText: boolean;
}

interface ExistingAgentInboxMessageMatch {
    ID: string;
    TrustState: InboxMessageTrustState | null;
    SanitizerStatus: InboxSanitizerStatus | null;
    Metadata: ParsedExistingInboxMessageMetadata;
}

function extractNormalizedEmailAddress(raw: string | null | undefined): string {
    const trimmed = (raw ?? '').trim();
    if (!trimmed) return '';
    const angleMatch = /<([^<>]+)>/.exec(trimmed);
    return (angleMatch ? angleMatch[1] : trimmed).trim().toLowerCase();
}

function parseExistingInboxMessageMetadata(metadataJson: string | null | undefined): ParsedExistingInboxMessageMetadata {
    const empty: ParsedExistingInboxMessageMetadata = {
        InternetMessageId: null,
        AgentWakeDispatchedAt: null,
        AgentWakeClaimedAt: null,
        SanitizedPlainText: null,
        SanitizedSubject: null,
        SanitizerStatus: null,
        TrustState: null,
        HasQuotedOrForwardedText: false,
    };
    if (!metadataJson || !metadataJson.trim()) return empty;
    try {
        const parsed: unknown = JSON.parse(metadataJson);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return empty;
        const obj = parsed as Record<string, unknown>;
        const rawStatus = obj['sanitizerStatus'];
        const sanitizerStatus: InboxSanitizerStatus | null =
            rawStatus === 'Clean' || rawStatus === 'Sanitized' || rawStatus === 'Flagged' || rawStatus === 'Held'
                ? rawStatus
                : null;
        const rawTrust = obj['trustState'];
        const trustState: InboxMessageTrustState | null =
            rawTrust === 'Trusted' || rawTrust === 'Untrusted' || rawTrust === 'Quarantined'
                ? rawTrust
                : null;
        return {
            InternetMessageId:
                typeof obj['internetMessageId'] === 'string' && obj['internetMessageId'].trim()
                    ? obj['internetMessageId'].trim().toLowerCase()
                    : null,
            AgentWakeDispatchedAt:
                typeof obj['agentWakeDispatchedAt'] === 'string' && obj['agentWakeDispatchedAt'].trim()
                    ? obj['agentWakeDispatchedAt'].trim()
                    : null,
            AgentWakeClaimedAt:
                typeof obj['agentWakeClaimedAt'] === 'string' && obj['agentWakeClaimedAt'].trim()
                    ? obj['agentWakeClaimedAt'].trim()
                    : null,
            SanitizedPlainText: typeof obj['sanitizedPlainText'] === 'string' ? obj['sanitizedPlainText'] : null,
            SanitizedSubject: typeof obj['sanitizedSubject'] === 'string' ? obj['sanitizedSubject'] : null,
            SanitizerStatus: sanitizerStatus,
            TrustState: trustState,
            HasQuotedOrForwardedText: obj['hasQuotedOrForwardedText'] === true,
        };
    } catch {
        return empty;
    }
}

function isWakeClaimActive(claimedAtIso: string | null): boolean {
    if (!claimedAtIso) return false;
    const ms = Date.parse(claimedAtIso);
    return Number.isFinite(ms) && Date.now() - ms < WAKE_IN_FLIGHT_CLAIM_TTL_MS;
}

async function resolveSendGridAgentInboxAccountDescriptor(
    provider: IMetadataProvider,
    recipientEmail: string,
    systemUser: UserInfo,
): Promise<{
    Status: 'not_found' | 'ambiguous' | 'found';
    ChannelType?: MJInboxChannelTypeEntity;
    AccountID?: string;
    OwnerUserID?: string | null;
    AgentID?: string;
    AgentOwnerUserID?: string | null;
}> {
    const rv = RunView.FromMetadataProvider(provider);
    // Security (M2): Route inbound agent mail by resolving MJ: AI Agents via EmailAddress FIRST
    // so an attacker cannot squat an agent's email address on a client-created InboxAccount row.
    const agentRes = await rv.RunView<{
        ID: string;
        OwnerUserID: string | null;
        EmailAddress: string | null;
        Status: string | null;
    }>(
        {
            EntityName: 'MJ: AI Agents',
            Fields: ['ID', 'OwnerUserID', 'EmailAddress', 'Status'],
            // P2-11: Filter Status='Active' in SQL BEFORE MaxRows: 2 so 2 inactive agents
            // sharing an address can never crowd out and hide an active agent.
            ExtraFilter: `LOWER(EmailAddress)='${EscapeSQLString(recipientEmail)}' AND Status='Active'`,
            MaxRows: 2,
            ResultType: 'simple',
        },
        systemUser,
    );
    if (!agentRes.Success) {
        throw new Error(
            `Failed to query MJ: AI Agents for '${recipientEmail}': ${agentRes.ErrorMessage || 'RunView failed'}`,
        );
    }
    const matchedAgents = (agentRes.Results ?? []).filter(
        (a) =>
            Boolean(a.ID) &&
            (a.EmailAddress ?? '').trim().toLowerCase() === recipientEmail &&
            (!a.Status || a.Status === 'Active'),
    );
    if (matchedAgents.length === 0) {
        return { Status: 'not_found' };
    }
    if (matchedAgents.length > 1) {
        return { Status: 'ambiguous' };
    }
    const agent = matchedAgents[0];

    const chTypeRes = await rv.RunView<MJInboxChannelTypeEntity>(
        {
            EntityName: 'MJ: Inbox Channel Types',
            ExtraFilter: `DriverClass='SendGridMail' AND IsActive=1`,
            MaxRows: 1,
            ResultType: 'entity_object',
        },
        systemUser,
    );
    if (!chTypeRes.Success) {
        throw new Error(
            `Failed to query MJ: Inbox Channel Types for SendGridMail: ${chTypeRes.ErrorMessage || 'RunView failed'}`,
        );
    }
    const channelType = chTypeRes.Results?.[0];
    if (!channelType) {
        return { Status: 'not_found' };
    }

    const acctRes = await rv.RunView<{
        ID: string;
        OwnerUserID: string | null;
        AgentID: string | null;
        AddressOrHandle: string | null;
    }>(
        {
            EntityName: 'MJ: Inbox Accounts',
            Fields: ['ID', 'OwnerUserID', 'AgentID', 'AddressOrHandle'],
            ExtraFilter:
                `ChannelTypeID='${EscapeSQLString(channelType.ID)}' AND IsActive=1` +
                ` AND AgentID='${EscapeSQLString(agent.ID)}' AND LOWER(AddressOrHandle)='${EscapeSQLString(recipientEmail)}'`,
            MaxRows: 2,
            ResultType: 'simple',
        },
        systemUser,
    );
    if (!acctRes.Success) {
        throw new Error(
            `Failed to query MJ: Inbox Accounts for '${recipientEmail}': ${acctRes.ErrorMessage || 'RunView failed'}`,
        );
    }
    // Enforce exact AgentID and agent owner parity in code as defense in depth against squatting.
    const validAccounts = (acctRes.Results ?? []).filter(
        (acct) =>
            Boolean(acct.ID) &&
            Boolean(acct.AgentID && UUIDsEqual(acct.AgentID, agent.ID)) &&
            (acct.AddressOrHandle ?? '').trim().toLowerCase() === recipientEmail &&
            (!agent.OwnerUserID || Boolean(acct.OwnerUserID && UUIDsEqual(acct.OwnerUserID, agent.OwnerUserID))),
    );
    if (validAccounts.length === 0) {
        return { Status: 'not_found' };
    }
    if (validAccounts.length > 1) {
        return { Status: 'ambiguous' };
    }
    return {
        Status: 'found',
        ChannelType: channelType,
        AccountID: validAccounts[0].ID,
        OwnerUserID: validAccounts[0].OwnerUserID,
        AgentID: agent.ID,
        AgentOwnerUserID: agent.OwnerUserID ?? null,
    };
}

async function loadAgentInboxAccountAsOwner(
    provider: IMetadataProvider,
    accountId: string,
    ownerUser: UserInfo,
): Promise<MJInboxAccountEntity | null> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJInboxAccountEntity>(
        {
            EntityName: 'MJ: Inbox Accounts',
            ExtraFilter: `ID='${EscapeSQLString(accountId)}' AND IsActive=1`,
            MaxRows: 1,
            ResultType: 'entity_object',
        },
        ownerUser,
    );
    if (!res.Success) {
        throw new Error(
            `Failed to reload Agent Inbox account '${accountId}' as owner '${ownerUser.ID}': ${res.ErrorMessage || 'RunView failed'}`,
        );
    }
    return res.Results?.[0] ?? null;
}

async function findExistingAgentInboxMessageDuplicate(
    provider: IMetadataProvider,
    accountId: string,
    message: InboundCommsMessage,
    ownerUser: UserInfo,
): Promise<ExistingAgentInboxMessageMatch | null> {
    const rv = RunView.FromMetadataProvider(provider);
    const canonicalId = ComputeCanonicalSendGridProviderMessageId(message);
    const providerIds = new Set<string>([canonicalId]);
    if (message.ProviderMessageID?.trim()) providerIds.add(message.ProviderMessageID.trim());
    const internetMsgId = message.InternetMessageID?.trim() || '';
    if (internetMsgId) providerIds.add(internetMsgId);

    const inClause = [...providerIds].map((id) => `'${EscapeSQLString(id)}'`).join(',');
    const exactRes = await rv.RunView<{
        ID: string;
        ProviderMessageID: string;
        TrustState?: InboxMessageTrustState | null;
        SanitizerStatus?: InboxSanitizerStatus | null;
        MetadataJSON?: string | null;
    }>(
        {
            EntityName: 'MJ: Inbox Messages',
            Fields: ['ID', 'ProviderMessageID', 'TrustState', 'SanitizerStatus', 'MetadataJSON'],
            ExtraFilter: `AccountID='${EscapeSQLString(accountId)}' AND ProviderMessageID IN (${inClause})`,
            MaxRows: 1,
            ResultType: 'simple',
        },
        ownerUser,
    );
    if (!exactRes.Success) {
        throw new Error(
            `Failed duplicate ProviderMessageID check for Agent Inbox account '${accountId}': ${exactRes.ErrorMessage || 'RunView failed'}`,
        );
    }
    const exactHit = exactRes.Results?.[0];
    if (exactHit) {
        const meta = parseExistingInboxMessageMetadata(exactHit.MetadataJSON);
        return {
            ID: exactHit.ID,
            TrustState: pickMoreRestrictiveTrustState(exactHit.TrustState, meta.TrustState),
            SanitizerStatus: pickMoreRestrictiveSanitizerStatus(exactHit.SanitizerStatus, meta.SanitizerStatus),
            Metadata: meta,
        };
    }

    // Legacy fallback only when a pre-existing row was stored under a non-canonical ProviderMessageID.
    if (internetMsgId) {
        const escapedLiteral = EscapeSQLString(EscapeInboxLikePattern(JSON.stringify(internetMsgId)));
        const metaRes = await rv.RunView<{
            ID: string;
            MetadataJSON?: string | null;
            TrustState?: InboxMessageTrustState | null;
            SanitizerStatus?: InboxSanitizerStatus | null;
        }>(
            {
                EntityName: 'MJ: Inbox Messages',
                Fields: ['ID', 'MetadataJSON', 'TrustState', 'SanitizerStatus'],
                ExtraFilter:
                    `AccountID='${EscapeSQLString(accountId)}' AND ` +
                    `MetadataJSON LIKE '%${escapedLiteral}%' ESCAPE '\\'`,
                MaxRows: 10,
                ResultType: 'simple',
            },
            ownerUser,
        );
        if (!metaRes.Success) {
            throw new Error(
                `Failed duplicate InternetMessageID check for Agent Inbox account '${accountId}': ${metaRes.ErrorMessage || 'RunView failed'}`,
            );
        }
        const needleLower = internetMsgId.toLowerCase();
        for (const row of metaRes.Results ?? []) {
            const meta = parseExistingInboxMessageMetadata(row.MetadataJSON);
            if (meta.InternetMessageId === needleLower) {
                return {
                    ID: row.ID,
                    TrustState: pickMoreRestrictiveTrustState(row.TrustState, meta.TrustState),
                    SanitizerStatus: pickMoreRestrictiveSanitizerStatus(row.SanitizerStatus, meta.SanitizerStatus),
                    Metadata: meta,
                };
            }
        }
    }

    return null;
}

async function updateAgentInboxWakeMetadata(
    provider: IMetadataProvider,
    ownerUser: UserInfo,
    messageId: string,
    mutate: (metaObj: Record<string, unknown>) => void,
    actionLabel: string,
    throwOnFailure: boolean,
): Promise<void> {
    try {
        await RunInInboxServerWriteScope(ownerUser.ID, ['MJ: Inbox Messages'], async () => {
            const rv = RunView.FromMetadataProvider(provider);
            const res = await rv.RunView<MJInboxMessageEntity>(
                {
                    EntityName: 'MJ: Inbox Messages',
                    ExtraFilter: `ID='${EscapeSQLString(messageId)}'`,
                    MaxRows: 1,
                    ResultType: 'entity_object',
                },
                ownerUser,
            );
            const msg = res.Success ? res.Results?.[0] : undefined;
            if (!msg) {
                if (throwOnFailure) {
                    throw new Error(
                        `Agent Inbox message '${messageId}' could not be loaded to ${actionLabel}.`,
                    );
                }
                return;
            }
            let metaObj: Record<string, unknown> = {};
            if (msg.MetadataJSON?.trim()) {
                try {
                    const parsed: unknown = JSON.parse(msg.MetadataJSON);
                    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                        metaObj = { ...(parsed as Record<string, unknown>) };
                    }
                } catch {
                    metaObj = {};
                }
            }
            mutate(metaObj);
            msg.MetadataJSON = JSON.stringify(metaObj);
            const saved = await msg.Save();
            if (!saved) {
                const errDetail = msg.LatestResult?.CompleteMessage ?? 'unknown error';
                LogError(
                    `[SendGridAgentInboxBridge] Failed to ${actionLabel} on inbox message '${messageId}': ${errDetail}`,
                );
                if (throwOnFailure) {
                    throw new Error(`Failed to ${actionLabel} on inbox message '${messageId}': ${errDetail}`);
                }
            }
        });
    } catch (err) {
        LogError(
            `[SendGridAgentInboxBridge] Error during ${actionLabel} on inbox message '${messageId}': ${
                err instanceof Error ? err.message : String(err)
            }`,
        );
        if (throwOnFailure) {
            throw err;
        }
    }
}

/** Records a short-lived in-flight wake claim before retrying `AgentWakeTriggerService` (fails closed on save error, M-1/L-1). */
export async function ClaimAgentInboxMessageWakeInFlight(
    provider: IMetadataProvider,
    ownerUser: UserInfo,
    messageId: string,
): Promise<void> {
    await updateAgentInboxWakeMetadata(
        provider,
        ownerUser,
        messageId,
        (meta) => {
            meta['agentWakeClaimedAt'] = new Date().toISOString();
        },
        'stamp agentWakeClaimedAt',
        true,
    );
}

/** Clears the in-flight wake claim when `AgentWakeTriggerService` throws so a WorkQueue retry resumes immediately. */
export async function ReleaseAgentInboxMessageWakeClaim(
    provider: IMetadataProvider,
    ownerUser: UserInfo,
    messageId: string,
): Promise<void> {
    await updateAgentInboxWakeMetadata(
        provider,
        ownerUser,
        messageId,
        (meta) => {
            delete meta['agentWakeClaimedAt'];
        },
        'clear agentWakeClaimedAt',
        false,
    );
}

/**
 * Stamps `agentWakeDispatchedAt` into `MJ: Inbox Messages.MetadataJSON` after a successful
 * `AgentWakeTriggerService.RouteInboundCommsMessageWake` call so WorkQueue retries that failed
 * AFTER inbox ingestion still deliver the wake once, while genuine duplicate webhooks do not.
 */
export async function MarkAgentInboxMessageWakeDispatched(
    provider: IMetadataProvider,
    ownerUser: UserInfo,
    messageId: string,
): Promise<void> {
    await updateAgentInboxWakeMetadata(
        provider,
        ownerUser,
        messageId,
        (meta) => {
            delete meta['agentWakeClaimedAt'];
            meta['agentWakeDispatchedAt'] = new Date().toISOString();
        },
        'stamp agentWakeDispatchedAt',
        false,
    );
}

function buildSendGridInboundIngestOptions(
    message: InboundCommsMessage,
    ownerUser: UserInfo,
    account: MJInboxAccountEntity,
    options?: SendGridAgentInboxBridgeOptions,
): SendGridInboundIngestOptions {
    const senderAuthVerified = message.SenderAuthVerified === true;
    const ownerEmailLower = extractNormalizedEmailAddress(ownerUser.Email);
    const accountEmailLower = extractNormalizedEmailAddress(account.AddressOrHandle || message.To);
    const normalizedFrom = extractNormalizedEmailAddress(message.From);

    const isOwnerSender =
        senderAuthVerified &&
        ownerEmailLower.length > 0 &&
        normalizedFrom.length > 0 &&
        normalizedFrom === ownerEmailLower;

    const allRecipients = [
        ...(message.ToRecipients ?? []),
        ...(message.CCRecipients ?? []),
        ...(message.DeliveryRecipients ?? []),
    ]
        .map((addr) => extractNormalizedEmailAddress(addr))
        .filter((addr) => addr.length > 0);

    const hasExternalParticipants = allRecipients.some(
        (addr) => addr !== accountEmailLower && (!ownerEmailLower || addr !== ownerEmailLower),
    );

    return {
        SenderAuthVerified: senderAuthVerified,
        IsOwnerSender: isOwnerSender,
        HasExternalParticipants: hasExternalParticipants,
        TrustRatingDecisionPrompt: options?.TrustRatingDecisionPrompt,
        ShouldSkipTrustRating: options?.ShouldSkipTrustRating,
        TrustRatingDecisionExecutor: options?.TrustRatingDecisionExecutor,
        // Persist the wake claim atomically with the unique-key INSERT so concurrent deliveries
        // arriving during async trust rating cannot double-wake (H-1).
        InitialWakeClaimedAt: new Date().toISOString(),
    };
}

function buildBlockedBridgeResult(reasonCode: string, message: string): SendGridAgentInboxBridgeResult {
    return {
        Matched: true,
        Duplicate: false,
        AlreadyWoken: false,
        Quarantined: false,
        Blocked: true,
        MessageID: null,
        TrustState: null,
        ReasonCode: reasonCode,
        Message: message,
    };
}

/**
 * Bridges an inbound SendGrid email webhook message into the matching Agent-owned `SendGridMail`
 * Unified Inbox account via {@link SendGridInboxChannelProvider.IngestInboundEmail}.
 */
export async function BridgeInboundSendGridEmailToAgentInbox(
    message: InboundCommsMessage,
    provider: IMetadataProvider | undefined,
    systemUser: UserInfo,
    options?: SendGridAgentInboxBridgeOptions,
): Promise<SendGridAgentInboxBridgeResult> {
    const unmatched: SendGridAgentInboxBridgeResult = {
        Matched: false,
        Duplicate: false,
        AlreadyWoken: false,
        Quarantined: false,
        Blocked: false,
        MessageID: null,
        TrustState: null,
    };
    const providerKeyLower = (message.ProviderKey ?? '').trim().toLowerCase();
    const recipientEmail = extractNormalizedEmailAddress(message.To);
    if (message.Channel !== 'Email' || !providerKeyLower.startsWith('sendgrid') || !provider || !recipientEmail) {
        return unmatched;
    }

    const lookup = await resolveSendGridAgentInboxAccountDescriptor(provider, recipientEmail, systemUser);
    if (lookup.Status === 'not_found') return unmatched;
    if (lookup.Status === 'ambiguous' || !lookup.AccountID || !lookup.ChannelType) {
        LogError(`[SendGridAgentInboxBridge] Ambiguous active SendGridMail Agent Inbox accounts matched '${recipientEmail}'; failing closed.`);
        return buildBlockedBridgeResult(
            'AGENT_INBOX_AMBIGUOUS_ACCOUNT',
            `Multiple active SendGridMail Agent Inbox accounts matched '${recipientEmail}'; refused fail-closed.`,
        );
    }

    const ownerUserId = lookup.OwnerUserID?.trim() ?? '';
    if (lookup.AgentOwnerUserID && (!ownerUserId || !UUIDsEqual(ownerUserId, lookup.AgentOwnerUserID))) {
        LogError(
            `[SendGridAgentInboxBridge] Agent Inbox account '${lookup.AccountID}' owner '${ownerUserId || '(empty)'}' does not match agent owner '${lookup.AgentOwnerUserID}'; failing closed.`,
        );
        return buildBlockedBridgeResult(
            'AGENT_INBOX_OWNER_MISMATCH',
            `Agent Inbox account '${lookup.AccountID}' owner does not match the owning AI agent.`,
        );
    }
    const ownerUser = ownerUserId
        ? (options?.ResolveOwnerUser ? options.ResolveOwnerUser(ownerUserId) : UserCache.Instance.UserByID(ownerUserId))
        : undefined;
    if (!ownerUser || ownerUser.IsActive === false) {
        LogError(
            `[SendGridAgentInboxBridge] Agent Inbox account '${lookup.AccountID}' has missing or inactive owner '${ownerUserId || '(empty)'}'; failing closed without system-user fallback.`,
        );
        return buildBlockedBridgeResult(
            'AGENT_INBOX_OWNER_UNAVAILABLE',
            `Owner user for Agent Inbox account '${lookup.AccountID}' is missing or inactive.`,
        );
    }

    const account = await loadAgentInboxAccountAsOwner(provider, lookup.AccountID, ownerUser);
    if (
        !account ||
        !account.AgentID ||
        !lookup.AgentID ||
        !UUIDsEqual(account.AgentID, lookup.AgentID) ||
        !account.OwnerUserID ||
        !UUIDsEqual(account.OwnerUserID, ownerUser.ID)
    ) {
        LogError(
            `[SendGridAgentInboxBridge] Owner '${ownerUser.ID}' could not verify Agent Inbox account '${lookup.AccountID}' binding to agent '${lookup.AgentID ?? '(unknown)'}'; failing closed.`,
        );
        return buildBlockedBridgeResult(
            'AGENT_INBOX_OWNER_UNAVAILABLE',
            `Owner user '${ownerUser.ID}' is not authorized to access Agent Inbox account '${lookup.AccountID}'.`,
        );
    }

    const ingestOptions = buildSendGridInboundIngestOptions(message, ownerUser, account, options);
    const existing = await findExistingAgentInboxMessageDuplicate(provider, account.ID, message, ownerUser);
    if (existing) {
        const isQuarantined = existing.TrustState === 'Quarantined' || existing.SanitizerStatus === 'Held';
        const alreadyWoken =
            isQuarantined ||
            Boolean(existing.Metadata.AgentWakeDispatchedAt) ||
            isWakeClaimActive(existing.Metadata.AgentWakeClaimedAt);
        return {
            Matched: true,
            Duplicate: true,
            AlreadyWoken: alreadyWoken,
            Quarantined: isQuarantined,
            Blocked: false,
            MessageID: existing.ID,
            TrustState: existing.TrustState ?? 'Untrusted',
            SanitizerStatus: existing.SanitizerStatus ?? undefined,
            SanitizedPlainText: existing.Metadata.SanitizedPlainText ?? '',
            SanitizedSubject: existing.Metadata.SanitizedSubject ?? '',
            HasQuotedOrForwardedText: existing.Metadata.HasQuotedOrForwardedText,
            HasExternalParticipants: ingestOptions.HasExternalParticipants,
            OwnerUser: ownerUser,
            ReasonCode: isQuarantined
                ? 'INBOX_MESSAGE_QUARANTINED'
                : alreadyWoken
                  ? 'DUPLICATE_INBOX_MESSAGE'
                  : 'RETRY_PENDING_AGENT_WAKE',
            Message: isQuarantined
                ? `Duplicate delivery of quarantined inbound SendGrid email '${existing.ID}'; wake suppressed.`
                : alreadyWoken
                  ? `Duplicate inbound SendGrid email '${message.ProviderMessageID}' already persisted and woken in Agent Inbox.`
                  : `Inbound SendGrid email '${existing.ID}' was previously persisted before wake completed; resuming wake without duplicate persistence.`,
        };
    }

    const hmacSecret = options?.HmacSecret ?? ResolveInboxHmacSecret();
    const channelProvider = options?.ChannelProvider ?? new SendGridInboxChannelProvider();
    const providerCtx: InboxChannelProviderContext = {
        Provider: provider,
        Principal: CreatePrincipalContext(ownerUser),
        ChannelType: lookup.ChannelType,
        Account: account,
        HmacSecret: hmacSecret,
        ...(channelProvider instanceof BaseInboxChannelProvider ? { ChannelDriver: channelProvider } : {}),
    };
    const ingestResult = await channelProvider.IngestInboundEmail(providerCtx, message, ingestOptions);

    if (ingestResult.SyncResult.ErrorMessage) {
        throw new Error(
            `SendGrid Agent Inbox ingestion failed for account '${account.ID}': ${ingestResult.SyncResult.ErrorMessage}`,
        );
    }
    if (ingestResult.Duplicate) {
        const concurrentExisting = await findExistingAgentInboxMessageDuplicate(provider, account.ID, message, ownerUser);
        if (!concurrentExisting) {
            throw new Error(
                `SendGrid Agent Inbox ingestion reported duplicate/no-op for account '${account.ID}', but no persisted message was found; failing closed for retry.`,
            );
        }
        // Only the winning delivery that inserted the row dispatches the wake (prevents concurrent double-wake, M-1).
        return {
            Matched: true,
            Duplicate: true,
            AlreadyWoken: true,
            Quarantined:
                concurrentExisting.TrustState === 'Quarantined' ||
                ingestResult.TrustState === 'Quarantined',
            Blocked: false,
            MessageID: concurrentExisting.ID,
            TrustState: concurrentExisting.TrustState ?? ingestResult.TrustState,
            SanitizerStatus: ingestResult.SanitizerResult.SanitizerStatus,
            SanitizedPlainText: ingestResult.SanitizerResult.SanitizedPlainText,
            SanitizedSubject: ingestResult.SanitizerResult.SanitizedSubject,
            HasQuotedOrForwardedText: ingestResult.SanitizerResult.HasQuotedOrForwardedText,
            HasExternalParticipants: ingestOptions.HasExternalParticipants,
            OwnerUser: ownerUser,
            ReasonCode: 'DUPLICATE_INBOX_MESSAGE',
            Message: `Duplicate inbound SendGrid email '${message.ProviderMessageID}' deduplicated during concurrent persistence.`,
            IngestResult: ingestResult,
        };
    }

    const isQuarantined = ingestResult.TrustState === 'Quarantined';
    return {
        Matched: true,
        Duplicate: false,
        AlreadyWoken: isQuarantined,
        WakeClaimedAtInsert: !isQuarantined && Boolean(ingestResult.MessageID),
        Quarantined: isQuarantined,
        Blocked: false,
        MessageID: ingestResult.MessageID,
        TrustState: ingestResult.TrustState,
        SanitizerStatus: ingestResult.SanitizerResult.SanitizerStatus,
        SanitizedPlainText: ingestResult.SanitizerResult.SanitizedPlainText,
        SanitizedSubject: ingestResult.SanitizerResult.SanitizedSubject,
        HasQuotedOrForwardedText: ingestResult.SanitizerResult.HasQuotedOrForwardedText,
        HasExternalParticipants: ingestOptions.HasExternalParticipants,
        OwnerUser: ownerUser,
        ...(isQuarantined
            ? {
                  ReasonCode: 'INBOX_MESSAGE_QUARANTINED',
                  Message: `Inbound SendGrid email persisted in Agent Inbox quarantine (SanitizerStatus=${ingestResult.SanitizerResult.SanitizerStatus}); agent wake suppressed.`,
              }
            : {}),
        IngestResult: ingestResult,
    };
}
