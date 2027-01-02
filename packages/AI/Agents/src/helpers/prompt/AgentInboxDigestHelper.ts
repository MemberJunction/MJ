/**
 * @fileoverview Owner-Only Agent Inbox Prompt Digest loader & suppression gate.
 *
 * Injects a bounded `<agent_inbox_digest>` system context message on owner-initiated,
 * owner-only runs for agents that own an active `MJ: Inbox Accounts` row (`AgentID = agent.ID`).
 *
 * Security invariants:
 * - Unconditionally strips any checkpoint-restored `<agent_inbox_digest>` system messages before
 *   re-evaluating eligibility so stale digests NEVER survive into tainted, `CleanContext`,
 *   external-audience, or opted-out resumed runs.
 * - Requires a present, matching `Agent.OwnerUserID === ContextUser.ID` (fails closed when missing).
 * - Executes narrowly-scoped non-prose trust-verification and facts-only queries inside
 *   `AgentExecutionContext.Instance.RunWithoutAgent` (under `ContextUser` RLS) so the active
 *   agent entity guard never hides `Untrusted`/`Quarantined` messages from eligibility verification.
 * - Verifies complete trust eligibility across ALL candidate threads AND pending-approval threads;
 *   fails closed (omitting prose & redacting approval subjects) on any lookup error.
 * - Uses `ResultType: 'count_only'` for authoritative untrusted/held totals.
 *
 * @module @memberjunction/ai-agents
 */

import {
    BuildAgentInboxPromptDigest,
    MAX_AGENT_INBOX_DIGEST_APPROVALS,
    MAX_AGENT_INBOX_DIGEST_THREADS,
    MAX_AGENT_INBOX_DIGEST_UNTRUSTED_ITEMS,
    type AgentInboxDigestApprovalItem,
    type AgentInboxDigestThreadItem,
    type AgentInboxDigestUntrustedFactItem,
    type ExecuteAgentParams,
} from '@memberjunction/ai-core-plus';
import { ChatMessage } from '@memberjunction/ai';
import { AgentExecutionContext, Metadata, RunView, type IMetadataProvider } from '@memberjunction/core';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import type { AgentRunContext } from '../AgentRunContext';
import { IsElevatedOrAnonymousGuestRun } from '../ElevatedGuestPrincipal';
import { IsCleanContextEnvelope } from '../AgentCapabilityEnvelopeHelper';
import { IsUntrustedExternalSenderRun } from '../actions/AgentActionPolicyHelper';

const DIGEST_LOOKBACK_DAYS = 14; // Two-week rolling window for recent owner inbox digest context
const MS_PER_DAY = 86_400_000; // Milliseconds in one UTC day
const TRUSTED_THREAD_FETCH_MULTIPLIER = 2; // Over-fetch factor so excluded untrusted threads leave enough trusted rows

interface DigestAccountRow {
    ID: string;
    AddressOrHandle?: string | null;
}

interface DigestThreadRow {
    ID: string;
    AccountID: string;
    Subject?: string | null;
    LastMessageAt?: Date | string | null;
    TriagePriority?: string | null;
    TriageCategory?: string | null;
    TriageSummary?: string | null;
    IsExternalAudience?: boolean | null;
    IsRead?: boolean | null;
}

interface DigestApprovalRow {
    ID: string;
    ThreadID: string;
    AccountID: string;
    Subject?: string | null;
    __mj_CreatedAt?: Date | string | null;
}

interface DigestTrustCheckRow {
    ID: string;
    ThreadID: string;
    SenderAddress?: string | null;
    TrustState?: string | null;
    SanitizerStatus?: string | null;
    ReceivedAt?: Date | string | null;
}

interface DigestUntrustedFactRow {
    ID: string;
    ThreadID: string;
    AccountID: string;
    SenderAddress?: string | null;
    ReceivedAt?: Date | string | null;
    TrustState?: string | null;
    SanitizerStatus?: string | null;
}

function toIsoStringOrNull(val: Date | string | null | undefined): string | null {
    if (!val) return null;
    if (val instanceof Date) return Number.isFinite(val.getTime()) ? val.toISOString() : null;
    const trimmed = String(val).trim();
    return trimmed.length > 0 ? trimmed : null;
}

/**
 * Removes any previously injected `<agent_inbox_digest ...>...</agent_inbox_digest>` system
 * messages in place so checkpoint-restored digests can NEVER survive into restricted or resumed runs.
 */
export function StripPriorAgentInboxDigestMessages(messages: ChatMessage[] | null | undefined): number {
    if (!Array.isArray(messages) || messages.length === 0) return 0;
    let removed = 0;
    for (let i = messages.length - 1; i >= 0; i--) {
        const msg = messages[i];
        if (msg && msg.role === 'system' && typeof msg.content === 'string') {
            const trimmed = msg.content.trim();
            if (trimmed.startsWith('<agent_inbox_digest') && trimmed.endsWith('</agent_inbox_digest>')) {
                messages.splice(i, 1);
                removed++;
            }
        }
    }
    return removed;
}

/**
 * Deterministic suppression gate: returns `true` ONLY when the run is strictly
 * owner-initiated (with verified matching `Agent.OwnerUserID`), owner-only, untainted,
 * and not running in `CleanContext`.
 */
export function ShouldInjectAgentInboxDigest(
    ctx: AgentRunContext,
    params: ExecuteAgentParams
): boolean {
    if (params.disableInboxDigest === true) return false;
    if (!params.contextUser?.ID || !params.agent?.ID) return false;
    if (IsElevatedOrAnonymousGuestRun(params)) return false;
    if (IsCleanContextEnvelope(ctx, params)) return false;
    if (ctx.Hooks?.RunAudienceAddsReader?.(params)) return false;
    if (IsUntrustedExternalSenderRun(params)) return false;

    const env = ctx.ActiveCapabilityEnvelope ?? params.CapabilityEnvelope ?? null;
    if (env?.IsRunTainted === true) return false;
    if (ctx.IsRunTainted === true) return false;

    // Fail closed when agent ownership cannot be established or does not match contextUser.
    const ownerUserId = (params.agent as { OwnerUserID?: string | null }).OwnerUserID ?? null;
    if (!ownerUserId || !UUIDsEqual(ownerUserId, params.contextUser.ID)) {
        return false;
    }
    return true;
}

/**
 * Strips stale checkpoint-restored digests, checks owner-only eligibility, loads a verified
 * bounded snapshot of the agent's dedicated inbox, and pushes a fresh `<agent_inbox_digest>`
 * system message into `stagedMessages`.
 */
export async function InjectAgentInboxPromptDigest(
    ctx: AgentRunContext,
    params: ExecuteAgentParams,
    stagedMessages: ChatMessage[]
): Promise<{ Injected: boolean; IncludedThreadCount: number; UntrustedTotalCount: number }> {
    // M2: Unconditionally scrub any checkpoint-restored digest messages BEFORE eligibility checks.
    StripPriorAgentInboxDigestMessages(params.conversationMessages);

    if (!ShouldInjectAgentInboxDigest(ctx, params)) {
        return { Injected: false, IncludedThreadCount: 0, UntrustedTotalCount: 0 };
    }

    const provider: IMetadataProvider | null | undefined =
        params.provider ?? ctx.ActiveProvider ?? Metadata.Provider;
    const user = params.contextUser!;
    if (!provider) {
        return { Injected: false, IncludedThreadCount: 0, UntrustedTotalCount: 0 };
    }

    try {
        const rv = RunView.FromMetadataProvider(provider);
        const safeAgentId = EscapeSQLString(params.agent.ID);
        const safeUserId = EscapeSQLString(user.ID);

        // Prose/metadata queries run under the normal active AgentExecutionContext (preserving entity guards!).
        const acctRes = await rv.RunView<DigestAccountRow>(
            {
                EntityName: 'MJ: Inbox Accounts',
                Fields: ['ID', 'AddressOrHandle'],
                ExtraFilter: `AgentID = '${safeAgentId}' AND OwnerUserID = '${safeUserId}' AND IsActive = 1`,
                ResultType: 'simple',
            },
            user
        );
        if (!acctRes.Success || !acctRes.Results || acctRes.Results.length === 0) {
            return { Injected: false, IncludedThreadCount: 0, UntrustedTotalCount: 0 };
        }

        const accountIds = acctRes.Results.map((a) => a.ID).filter(Boolean);
        const accountIdList = accountIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        const primaryAddress =
            acctRes.Results.find((a) => (a.AddressOrHandle ?? '').includes('@'))?.AddressOrHandle ??
            acctRes.Results[0]?.AddressOrHandle ??
            null;
        const sinceIso = new Date(Date.now() - DIGEST_LOOKBACK_DAYS * MS_PER_DAY).toISOString();
        const safeSinceIso = EscapeSQLString(sinceIso);

        const untrustedBaseFilter =
            `AccountID IN (${accountIdList}) AND OwnerUserID = '${safeUserId}' ` +
            `AND (TrustState IN ('Untrusted', 'Quarantined') OR SanitizerStatus = 'Held') ` +
            `AND ReceivedAt >= '${safeSinceIso}'`;
        const heldBaseFilter =
            `AccountID IN (${accountIdList}) AND OwnerUserID = '${safeUserId}' ` +
            `AND (TrustState = 'Quarantined' OR SanitizerStatus = 'Held') ` +
            `AND ReceivedAt >= '${safeSinceIso}'`;

        // Prose queries run under normal AgentExecutionContext; ONLY facts-only / count_only untrusted queries use RunWithoutAgent!
        const [threadsRes, approvalsRes, factsBundle] = await Promise.all([
            rv.RunView<DigestThreadRow>(
                {
                    EntityName: 'MJ: Inbox Threads',
                    Fields: [
                        'ID',
                        'AccountID',
                        'Subject',
                        'LastMessageAt',
                        'TriagePriority',
                        'TriageCategory',
                        'TriageSummary',
                        'IsExternalAudience',
                        'IsRead',
                    ],
                    ExtraFilter:
                        `AccountID IN (${accountIdList}) AND OwnerUserID = '${safeUserId}' ` +
                        `AND DeletionState = 'Active' AND Status NOT IN ('Trash', 'Archived') ` +
                        `AND LastMessageAt >= '${safeSinceIso}'`,
                    OrderBy: 'LastMessageAt DESC',
                    MaxRows: MAX_AGENT_INBOX_DIGEST_THREADS * TRUSTED_THREAD_FETCH_MULTIPLIER,
                    ResultType: 'simple',
                },
                user
            ),
            rv.RunView<DigestApprovalRow>(
                {
                    EntityName: 'MJ: Inbox Messages',
                    Fields: ['ID', 'ThreadID', 'AccountID', 'Subject', '__mj_CreatedAt'],
                    ExtraFilter:
                        `AccountID IN (${accountIdList}) AND OwnerUserID = '${safeUserId}' ` +
                        `AND OutboxState = 'Pending Approval'`,
                    OrderBy: '__mj_CreatedAt DESC',
                    MaxRows: MAX_AGENT_INBOX_DIGEST_APPROVALS,
                    ResultType: 'simple',
                },
                user
            ),
            AgentExecutionContext.Instance.RunWithoutAgent(() =>
                Promise.all([
                    // Strictly non-prose SQL projection — NEVER select Subject, SenderName, or BodyPlainText!
                    rv.RunView<DigestUntrustedFactRow>(
                        {
                            EntityName: 'MJ: Inbox Messages',
                            Fields: ['ID', 'ThreadID', 'AccountID', 'SenderAddress', 'ReceivedAt', 'TrustState', 'SanitizerStatus'],
                            ExtraFilter: untrustedBaseFilter,
                            OrderBy: 'ReceivedAt DESC',
                            MaxRows: MAX_AGENT_INBOX_DIGEST_UNTRUSTED_ITEMS,
                            ResultType: 'simple',
                        },
                        user
                    ),
                    rv.RunView<DigestUntrustedFactRow>(
                        {
                            EntityName: 'MJ: Inbox Messages',
                            ExtraFilter: untrustedBaseFilter,
                            ResultType: 'count_only',
                        },
                        user
                    ),
                    rv.RunView<DigestUntrustedFactRow>(
                        {
                            EntityName: 'MJ: Inbox Messages',
                            ExtraFilter: heldBaseFilter,
                            ResultType: 'count_only',
                        },
                        user
                    ),
                ])
            ),
        ]);

        const [untrustedSampleRes, untrustedCountRes, heldCountRes] = factsBundle;
        const rawThreads = threadsRes.Success ? (threadsRes.Results ?? []) : [];
        const rawApprovals = approvalsRes.Success ? (approvalsRes.Results ?? []) : [];
        const untrustedRows = untrustedSampleRes.Success ? (untrustedSampleRes.Results ?? []) : [];

        // H1 + H2: Narrowly-scoped non-prose trust verification across ALL candidate & approval thread IDs
        const allThreadIdSet = new Map<string, string>();
        for (const t of rawThreads) allThreadIdSet.set(t.ID.toLowerCase(), t.ID);
        for (const a of rawApprovals) allThreadIdSet.set(a.ThreadID.toLowerCase(), a.ThreadID);

        const blockedThreadKeys = new Set<string>(untrustedRows.map((u) => u.ThreadID.toLowerCase()));
        const positivelyVerifiedThreadKeys = new Set<string>();
        const latestSenderByThread = new Map<string, string | null>();
        const externalThreadKeys = new Set<string>(
            rawThreads.filter((t) => Boolean(t.IsExternalAudience)).map((t) => t.ID.toLowerCase())
        );
        const knownAudienceThreadKeys = new Set<string>(rawThreads.map((t) => t.ID.toLowerCase()));
        let trustVerificationOk = true;

        if (allThreadIdSet.size > 0) {
            const allIds = Array.from(allThreadIdSet.values());
            const allIdList = allIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
            const rawThreadKeys = new Set(rawThreads.map((t) => t.ID.toLowerCase()));
            const missingApprovalThreadIds = rawApprovals
                .map((a) => a.ThreadID)
                .filter((tid) => !rawThreadKeys.has(tid.toLowerCase()));

            const [nonProseTrustBundle, approvalThreadMetaRes] = await Promise.all([
                AgentExecutionContext.Instance.RunWithoutAgent(() =>
                    Promise.all([
                        // IgnoreMaxRows: true + completeness check guarantees no silent 1,000-row truncation!
                        rv.RunView<{ ID: string; ThreadID: string }>(
                            {
                                EntityName: 'MJ: Inbox Messages',
                                Fields: ['ID', 'ThreadID'],
                                ExtraFilter:
                                    `ThreadID IN (${allIdList}) AND OwnerUserID = '${safeUserId}' ` +
                                    `AND (TrustState IN ('Untrusted', 'Quarantined') OR SanitizerStatus = 'Held')`,
                                IgnoreMaxRows: true,
                                ResultType: 'simple',
                            },
                            user
                        ),
                        rv.RunView<DigestTrustCheckRow>(
                            {
                                EntityName: 'MJ: Inbox Messages',
                                Fields: ['ID', 'ThreadID', 'SenderAddress', 'TrustState', 'SanitizerStatus', 'ReceivedAt'],
                                ExtraFilter:
                                    `ThreadID IN (${allIdList}) AND OwnerUserID = '${safeUserId}' AND IsDraft = 0 ` +
                                    `AND (TrustState IS NULL OR TrustState = 'Trusted') ` +
                                    `AND (SanitizerStatus IS NULL OR SanitizerStatus <> 'Held')`,
                                OrderBy: 'ReceivedAt DESC',
                                IgnoreMaxRows: true,
                                ResultType: 'simple',
                            },
                            user
                        ),
                    ])
                ),
                missingApprovalThreadIds.length > 0
                    ? rv.RunView<{ ID: string; IsExternalAudience?: boolean | null }>(
                          {
                              EntityName: 'MJ: Inbox Threads',
                              Fields: ['ID', 'IsExternalAudience'],
                              ExtraFilter: `ID IN (${missingApprovalThreadIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ')}) AND OwnerUserID = '${safeUserId}'`,
                              ResultType: 'simple',
                          },
                          user
                      )
                    : Promise.resolve({ Success: true, Results: [] as Array<{ ID: string; IsExternalAudience?: boolean | null }> }),
            ]);

            const [prohibitedCheckRes, trustedMsgRes] = nonProseTrustBundle;
            const prohibitedTruncated =
                typeof prohibitedCheckRes.TotalRowCount === 'number' &&
                prohibitedCheckRes.TotalRowCount > (prohibitedCheckRes.Results?.length ?? 0);
            const trustedTruncated =
                typeof trustedMsgRes.TotalRowCount === 'number' &&
                trustedMsgRes.TotalRowCount > (trustedMsgRes.Results?.length ?? 0);

            if (!prohibitedCheckRes.Success || !trustedMsgRes.Success || prohibitedTruncated || trustedTruncated) {
                trustVerificationOk = false;
            } else {
                for (const row of prohibitedCheckRes.Results ?? []) {
                    blockedThreadKeys.add(row.ThreadID.toLowerCase());
                }
                for (const row of trustedMsgRes.Results ?? []) {
                    const key = row.ThreadID.toLowerCase();
                    positivelyVerifiedThreadKeys.add(key);
                    if (!latestSenderByThread.has(key)) {
                        latestSenderByThread.set(key, row.SenderAddress ?? null);
                    }
                }
                if (approvalThreadMetaRes.Success && approvalThreadMetaRes.Results) {
                    for (const meta of approvalThreadMetaRes.Results) {
                        const key = meta.ID.toLowerCase();
                        knownAudienceThreadKeys.add(key);
                        if (meta.IsExternalAudience) {
                            externalThreadKeys.add(key);
                        }
                    }
                }
            }
        }

        const trustedItems: AgentInboxDigestThreadItem[] = trustVerificationOk
            ? rawThreads
                  .filter((t) => {
                      const key = t.ID.toLowerCase();
                      return !blockedThreadKeys.has(key) && positivelyVerifiedThreadKeys.has(key);
                  })
                  .slice(0, MAX_AGENT_INBOX_DIGEST_THREADS)
                  .map((t) => ({
                      ThreadID: t.ID,
                      AccountID: t.AccountID,
                      Subject: t.Subject ?? null,
                      LatestSenderAddress: latestSenderByThread.get(t.ID.toLowerCase()) ?? null,
                      LastMessageAtISO: toIsoStringOrNull(t.LastMessageAt),
                      TriagePriority: t.TriagePriority ?? null,
                      TriageCategory: t.TriageCategory ?? null,
                      TriageSummary: t.TriageSummary ?? null,
                      HasExternalParticipants: Boolean(t.IsExternalAudience),
                      IsUnread: t.IsRead === false,
                  }))
            : [];

        // H2: Approvals require positive verification just like TrustedThreads; unknown audience defaults to external!
        const approvalItems: AgentInboxDigestApprovalItem[] = rawApprovals
            .slice(0, MAX_AGENT_INBOX_DIGEST_APPROVALS)
            .map((a) => {
                const key = a.ThreadID.toLowerCase();
                const isProhibited =
                    !trustVerificationOk || blockedThreadKeys.has(key) || !positivelyVerifiedThreadKeys.has(key);
                const isExternal = externalThreadKeys.has(key) || !knownAudienceThreadKeys.has(key);
                return {
                    MessageID: a.ID,
                    ThreadID: a.ThreadID,
                    AccountID: a.AccountID,
                    Subject: isProhibited ? null : (a.Subject ?? null),
                    CreatedAtISO: toIsoStringOrNull(a.__mj_CreatedAt),
                    HasExternalParticipants: isExternal,
                    IsUntrustedOrHeld: isProhibited,
                };
            });

        const untrustedItems: AgentInboxDigestUntrustedFactItem[] = untrustedRows.map((u) => ({
            MessageID: u.ID,
            ThreadID: u.ThreadID,
            AccountID: u.AccountID,
            SenderAddress: u.SenderAddress ?? null,
            ReceivedAtISO: toIsoStringOrNull(u.ReceivedAt),
            TrustState: u.TrustState === 'Quarantined' ? 'Quarantined' : 'Untrusted',
            SanitizerStatus:
                u.SanitizerStatus === 'Held' ||
                u.SanitizerStatus === 'Flagged' ||
                u.SanitizerStatus === 'Sanitized'
                    ? u.SanitizerStatus
                    : 'Clean',
        }));

        const authoritativeUntrustedTotal = untrustedCountRes.Success
            ? Math.max(untrustedCountRes.TotalRowCount ?? 0, untrustedItems.length)
            : untrustedItems.length;
        const authoritativeHeldTotal = heldCountRes.Success
            ? Math.max(
                  heldCountRes.TotalRowCount ?? 0,
                  untrustedItems.filter((u) => u.TrustState === 'Quarantined' || u.SanitizerStatus === 'Held').length
              )
            : untrustedItems.filter((u) => u.TrustState === 'Quarantined' || u.SanitizerStatus === 'Held').length;

        const digest = BuildAgentInboxPromptDigest({
            AgentName: params.agent.Name || 'Agent',
            AgentEmailAddress: primaryAddress,
            TrustedThreads: trustedItems,
            PendingApprovals: approvalItems,
            UntrustedFacts: untrustedItems,
            TotalUntrustedCount: authoritativeUntrustedTotal,
            TotalHeldCount: authoritativeHeldTotal,
        });

        if (digest.HasContent && digest.SystemMessageText) {
            stagedMessages.push({
                role: 'system',
                content: digest.SystemMessageText,
            });
            return {
                Injected: true,
                IncludedThreadCount: digest.IncludedThreadCount,
                UntrustedTotalCount: digest.UntrustedTotalCount,
            };
        }
        return { Injected: false, IncludedThreadCount: 0, UntrustedTotalCount: 0 };
    } catch (err) {
        ctx.Hooks?.LogError?.(err instanceof Error ? err : new Error(String(err)), {
            category: 'AgentInboxDigest',
        });
        return { Injected: false, IncludedThreadCount: 0, UntrustedTotalCount: 0 };
    }
}
