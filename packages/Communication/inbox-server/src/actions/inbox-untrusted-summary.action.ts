/**
 * @fileoverview Facts-Only Untrusted Inbox Summary Action (`Get Untrusted Inbox Summary`).
 *
 * Allows an agent to report high-level facts about held/untrusted messages sitting in its OWN
 * `AgentID`-owned mailbox WITHOUT exposing a single word of attacker-controlled prose.
 *
 * Hard "Facts, Not Words" invariant:
 * - Output contains ONLY: message count, counts by TrustState / SanitizerStatus, cleaned
 *   shortened sender email addresses (never display names!), received ISO timestamps, and
 *   optional fixed-choice trust rating tokens.
 * - Output NEVER includes Subject, SenderName, BodyPlainText, BodyHTML, Snippet, or Attachment names.
 *
 * @module @memberjunction/inbox-server
 */

import { BaseAction } from '@memberjunction/actions';
import type { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import {
    AgentExecutionContext,
    Metadata,
    RunView,
    WellKnownUserSource,
    type IMetadataProvider,
} from '@memberjunction/core';
import { EscapeSQLString, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
    ParseUntrustedTrustRatingFromRuleEvaluation,
    type UntrustedMessageTrustRating,
    type UntrustedTrustRatingReasonCode,
} from '../ai/inbox-untrusted-trust-rater.js';

const DEFAULT_SUMMARY_LIMIT = 25; // Default cap on itemized untrusted fact rows returned per call
const MAX_SUMMARY_LIMIT = 100; // Hard upper bound on itemized untrusted fact rows per call
const MAX_SENDER_ADDRESS_CHARS = 80; // Truncates overlong sender local-parts to prevent prompt-stuffing via email local-part

/** Single facts-only untrusted message entry — ZERO subject, display name, body, or attachment prose. */
export interface UntrustedInboxMessageFact {
    MessageID: string;
    ThreadID: string;
    SenderAddress: string;
    ReceivedAtISO: string | null;
    TrustState: 'Untrusted' | 'Quarantined';
    SanitizerStatus: 'Clean' | 'Sanitized' | 'Flagged' | 'Held';
    TrustRating: UntrustedMessageTrustRating;
    RatingReasonCode: UntrustedTrustRatingReasonCode | null;
}

/** Facts-only summary returned by `BuildUntrustedInboxFactsSummary`. */
export interface UntrustedInboxFactsSummary {
    AgentID: string;
    AccountID: string;
    TotalUntrustedCount: number;
    UntrustedCount: number;
    QuarantinedCount: number;
    HeldBySanitizerCount: number;
    FlaggedBySanitizerCount: number;
    Items: UntrustedInboxMessageFact[];
}

/**
 * Strips everything except a strict RFC-like `local@domain` email address and truncates to
 * `MAX_SENDER_ADDRESS_CHARS` so attacker display names or comment tokens can NEVER enter facts.
 */
export function CleanShortenedSenderAddress(raw: string | null | undefined): string {
    const trimmed = (raw ?? '').trim().toLowerCase();
    if (!trimmed) return 'unknown';
    const angleMatch = trimmed.match(/<([^<>\s]+@[^<>\s]+)>/);
    const candidate = (angleMatch ? angleMatch[1] : trimmed).replace(/[^a-z0-9._%+-@]/g, '');
    const atIdx = candidate.indexOf('@');
    if (atIdx <= 0 || atIdx === candidate.length - 1) {
        return 'unknown';
    }
    if (candidate.length <= MAX_SENDER_ADDRESS_CHARS) {
        return candidate;
    }
    const domain = candidate.slice(atIdx);
    const maxLocal = Math.max(4, MAX_SENDER_ADDRESS_CHARS - domain.length - 1);
    return `${candidate.slice(0, maxLocal)}…${domain}`;
}

/**
 * Pure projection helper guaranteeing ONLY facts-only fields survive into the returned summary.
 */
export function BuildUntrustedInboxFactsSummary(
    agentId: string,
    accountId: string,
    rows: ReadonlyArray<{
        ID: string;
        ThreadID: string;
        SenderAddress?: string | null;
        ReceivedAt?: Date | string | null;
        TrustState?: string | null;
        SanitizerStatus?: string | null;
        RuleEvaluationJSON?: string | null;
    }>,
    limit: number = DEFAULT_SUMMARY_LIMIT
): UntrustedInboxFactsSummary {
    const boundedLimit = Math.min(Math.max(1, Math.floor(limit)), MAX_SUMMARY_LIMIT);
    let untrustedCount = 0;
    let quarantinedCount = 0;
    let heldCount = 0;
    let flaggedCount = 0;
    const items: UntrustedInboxMessageFact[] = [];

    for (const row of rows) {
        const trustState: 'Untrusted' | 'Quarantined' =
            row.TrustState === 'Quarantined' ? 'Quarantined' : 'Untrusted';
        const sanitizerStatus: 'Clean' | 'Sanitized' | 'Flagged' | 'Held' =
            row.SanitizerStatus === 'Held' ||
            row.SanitizerStatus === 'Flagged' ||
            row.SanitizerStatus === 'Sanitized'
                ? row.SanitizerStatus
                : 'Clean';

        if (trustState === 'Quarantined') quarantinedCount++;
        else untrustedCount++;
        if (sanitizerStatus === 'Held') heldCount++;
        if (sanitizerStatus === 'Flagged') flaggedCount++;

        if (items.length < boundedLimit) {
            const receivedIso =
                row.ReceivedAt instanceof Date
                    ? row.ReceivedAt.toISOString()
                    : typeof row.ReceivedAt === 'string' && row.ReceivedAt.trim().length > 0
                      ? row.ReceivedAt.trim()
                      : null;
            const parsedRating = ParseUntrustedTrustRatingFromRuleEvaluation(row.RuleEvaluationJSON);
            items.push({
                MessageID: row.ID,
                ThreadID: row.ThreadID,
                SenderAddress: CleanShortenedSenderAddress(row.SenderAddress),
                ReceivedAtISO: receivedIso,
                TrustState: trustState,
                SanitizerStatus: sanitizerStatus,
                TrustRating: parsedRating.TrustRating,
                RatingReasonCode: parsedRating.RatingReasonCode,
            });
        }
    }

    return {
        AgentID: agentId,
        AccountID: accountId,
        TotalUntrustedCount: untrustedCount + quarantinedCount,
        UntrustedCount: untrustedCount,
        QuarantinedCount: quarantinedCount,
        HeldBySanitizerCount: heldCount,
        FlaggedBySanitizerCount: flaggedCount,
        Items: items,
    };
}

@RegisterClass(BaseAction, 'Get Untrusted Inbox Summary')
export class GetUntrustedInboxSummaryAction extends BaseAction {
    public static override readonly AuthorizesCaller = true;

    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const contextUser = params.ContextUser;
        if (!contextUser?.ID) {
            return {
                Success: false,
                ResultCode: 'MISSING_CONTEXT_USER',
                Message: 'Get Untrusted Inbox Summary requires an authenticated ContextUser.',
            };
        }

        const frame = AgentExecutionContext.Instance.GetCurrent();
        const agentIdParam = params.Params?.find((p) => p.Name.toLowerCase() === 'agentid')?.Value;
        const targetAgentId = frame?.AgentID ?? (typeof agentIdParam === 'string' ? agentIdParam.trim() : '');
        if (!targetAgentId) {
            return {
                Success: false,
                ResultCode: 'MISSING_AGENT_ID',
                Message: 'Get Untrusted Inbox Summary requires an active agent context or AgentID.',
            };
        }
        // When invoked inside an agent run, never allow querying a different agent's inbox!
        if (frame?.AgentID && typeof agentIdParam === 'string' && agentIdParam.trim() && !UUIDsEqual(frame.AgentID, agentIdParam.trim())) {
            return {
                Success: false,
                ResultCode: 'AGENT_SCOPE_VIOLATION',
                Message: 'An agent may only request an untrusted summary for its own dedicated inbox.',
            };
        }

        const limitParam = params.Params?.find((p) => p.Name.toLowerCase() === 'limit')?.Value;
        const parsedLimit = Number(limitParam);
        const limit = Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : DEFAULT_SUMMARY_LIMIT;

        const provider: IMetadataProvider = params.Provider ?? Metadata.Provider;
        const systemUser = await WellKnownUserSource.Instance.GetSystemUserOr(provider, contextUser);
        const rv = RunView.FromMetadataProvider(provider);

        // Locate the active InboxAccount owned strictly by (targetAgentId, contextUser.ID)
        const acctRes = await rv.RunView<{ ID: string; AgentID?: string | null; OwnerUserID?: string | null }>(
            {
                EntityName: 'MJ: Inbox Accounts',
                ExtraFilter: `AgentID='${EscapeSQLString(targetAgentId)}' AND OwnerUserID='${EscapeSQLString(contextUser.ID)}' AND IsActive=1`,
                Fields: ['ID', 'AgentID', 'OwnerUserID'],
                MaxRows: 1,
                ResultType: 'simple',
            },
            systemUser
        );
        if (!acctRes.Success || !acctRes.Results || acctRes.Results.length === 0) {
            return {
                Success: true,
                ResultCode: 'NO_AGENT_INBOX',
                Message: 'No active dedicated Inbox account exists for this agent.',
            };
        }
        const account = acctRes.Results[0];

        // Query ONLY non-prose metadata columns (NEVER select Subject, SenderName, BodyPlainText, BodyHTML, or AttachmentsJSON!)
        const msgRes = await rv.RunView<{
            ID: string;
            ThreadID: string;
            SenderAddress?: string | null;
            ReceivedAt?: Date | string | null;
            TrustState?: string | null;
            SanitizerStatus?: string | null;
        }>(
            {
                EntityName: 'MJ: Inbox Messages',
                ExtraFilter: `AccountID='${EscapeSQLString(account.ID)}' AND OwnerUserID='${EscapeSQLString(contextUser.ID)}' AND TrustState IN ('Untrusted', 'Quarantined')`,
                OrderBy: 'ReceivedAt DESC',
                Fields: ['ID', 'ThreadID', 'SenderAddress', 'ReceivedAt', 'TrustState', 'SanitizerStatus', 'RuleEvaluationJSON'],
                MaxRows: MAX_SUMMARY_LIMIT,
                ResultType: 'simple',
            },
            systemUser
        );
        if (!msgRes.Success) {
            return {
                Success: false,
                ResultCode: 'QUERY_FAILED',
                Message: `Failed loading untrusted inbox summary: ${msgRes.ErrorMessage ?? 'unknown'}`,
            };
        }

        const summary = BuildUntrustedInboxFactsSummary(
            targetAgentId,
            account.ID,
            msgRes.Results ?? [],
            limit
        );

        const existingOut = params.Params?.find((p) => p.Name === 'SummaryJSON');
        if (existingOut) {
            existingOut.Value = JSON.stringify(summary);
        } else {
            params.Params?.push({ Name: 'SummaryJSON', Type: 'Output', Value: JSON.stringify(summary) });
        }

        return {
            Success: true,
            ResultCode: 'SUCCESS',
            Message: JSON.stringify(summary),
        };
    }
}
