/**
 * @fileoverview Chief of Staff policy-bounded read-only sub-agent delegation runner,
 * summary-only provenance & spend store, and durable Home Thread delivery.
 *
 * Security & reliability invariants:
 * - Fail-closed usage-state loading: DB errors or truncated usage queries throw rather than
 *   returning zero spend / empty fingerprints.
 * - Spend recorded immediately after sub-agent completion (before Home Thread posting) so a
 *   delivery error never loses spend or deduplication accounting.
 * - Per-user in-process serialization lock prevents concurrent passes from racing on budget/dedup.
 * - Delegated sub-agent runs re-verify the read-only allowlist AND active parent-agent relationship,
 *   strip non-read-only/private-data sub-agents and actions via `subAgentChanges` / `actionChanges`,
 *   propagate `policyCeilingAgentIDs` + `ParentRunTainted: true`, and enforce `maxTreeCost` /
 *   `workflowMaxCostUsd`.
 * - All proposals and completed research briefs sanitize untrusted fields for clean executive
 *   Markdown rendering (zero raw XML/HTML tags) and stamp `OBSERVED_WORK_ACTIVITY_SOURCE_TYPE_ID`
 *   so `ConversationEngine.AssembleContextWindow` enforces `<untrusted_external_data>` framing
 *   strictly at the LLM prompt boundary on future turns.
 *
 * @module @memberjunction/ai-agents
 */

import {
    LogError,
    Metadata,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    MJConversationDetailEntityExtended,
    MJWorkActivityEntity,
    OBSERVED_WORK_ACTIVITY_SOURCE_TYPE_ID,
} from '@memberjunction/core-entities';
import {
    GetGlobalObjectStore,
    NormalizeUUID,
} from '@memberjunction/global';
import { ResolveOrCreateHomeConversation } from '../HomeConversationService';
import {
    DEFAULT_DEDUP_WINDOW_HOURS,
    EvaluateProactiveOpportunity,
    NormalizeProactiveDelegationPolicy,
    type ProactiveDelegationPolicy,
    type ProactiveOpportunityDecision,
    type ProactiveResearchOpportunity,
} from './proactive-delegation-policy';
import type { IProactiveDelegationStateStore } from './proactive-delegation-store';
import {
    DefaultProactiveSubAgentRunner,
    type DelegatedSubAgentRunResult,
    type IProactiveSubAgentRunner,
} from './proactive-sub-agent-runner';
import type { StrategicDivergenceReport } from './strategic-divergence-analyzer';
import {
    SanitizeHttpOrHttpsUrl,
    SanitizeObservedTextForHomeThread,
} from './work-surface-types';


const PROACTIVE_DELEGATION_LOCKS_KEY = '___MJ_PROACTIVE_DELEGATION_LOCKS___';

function getDelegationLockMap(): Map<string, Promise<void>> {
    const store = GetGlobalObjectStore();
    let map = store[PROACTIVE_DELEGATION_LOCKS_KEY] as Map<string, Promise<void>> | undefined;
    if (!map) {
        map = new Map<string, Promise<void>>();
        store[PROACTIVE_DELEGATION_LOCKS_KEY] = map;
    }
    return map;
}

/** Per-process serialization per user so concurrent attention passes cannot double-dispatch or race daily caps/alert dedup. */
export async function WithUserProactiveDelegationLock<T>(
    ownerUserId: string,
    fn: () => Promise<T>
): Promise<T> {
    const locks = getDelegationLockMap();
    const key = NormalizeUUID(ownerUserId);
    const previous = locks.get(key) ?? Promise.resolve();
    let releaseCurrent!: () => void;
    const current = new Promise<void>((resolve) => {
        releaseCurrent = resolve;
    });
    const chained = previous.catch(() => undefined).then(() => current);
    locks.set(key, chained);
    await previous.catch(() => undefined);
    try {
        return await fn();
    } finally {
        releaseCurrent();
        if (locks.get(key) === chained) {
            locks.delete(key);
        }
    }
}

function formatSanitizedBriefSummary(rawSummary: string): {
    bottomLine: string;
    detailBlocks: string[];
} {
    const rawLines = rawSummary.split(/\r?\n/);
    const cleanLines: string[] = [];
    for (const rawLine of rawLines) {
        const trimmed = rawLine.trim();
        if (!trimmed) {
            continue;
        }
        const isBullet = /^([-*•]|\d+[.)])\s+/.test(trimmed);
        const withoutBulletPrefix = isBullet ? trimmed.replace(/^([-*•]|\d+[.)])\s+/, '') : trimmed;
        // Neutralize pipe chars and drop rule/setext-only lines so untrusted summaries cannot
        // spoof block-level Markdown tables, horizontal rules, or setext headings.
        const sanitized = SanitizeObservedTextForHomeThread(withoutBulletPrefix)
            .replace(/\|/g, '/')
            .trim();
        if (!sanitized || /^[-=:/\s]+$/.test(sanitized)) {
            continue;
        }
        cleanLines.push(isBullet ? `- ${sanitized}` : sanitized);
    }

    if (cleanLines.length === 0) {
        return {
            bottomLine: 'Research run completed without a summary.',
            detailBlocks: [],
        };
    }

    // Use the first plain paragraph (or first line) as the executive Bottom Line callout
    const firstPlainIdx = cleanLines.findIndex((l) => !l.startsWith('- '));
    const leadIdx = firstPlainIdx >= 0 ? firstPlainIdx : 0;
    const leadText = cleanLines[leadIdx].replace(/^- /, '');
    const rest = cleanLines.filter((_, idx) => idx !== leadIdx);

    // If the entire summary came back as a single long paragraph, split sentences cleanly for scannability
    // while keeping common abbreviations like "U.S.", "vs.", "e.g.", and "Inc." intact.
    if (rest.length === 0 && leadText.length > 360) {
        const sentences = leadText
            .split(/(?<!\b(?:U\.S|U\.K|Dr|Mr|Mrs|Ms|Inc|Ltd|Corp|vs|e\.g|i\.e|No|Fig)\.)(?<=[.!?])\s+(?=[A-Z0-9$])/)
            .filter((s) => s.trim().length > 0);
        if (sentences.length >= 3) {
            return {
                bottomLine: sentences.slice(0, 2).join(' '),
                detailBlocks: sentences.slice(2).map((s) => `- ${s}`),
            };
        }
    }

    return {
        bottomLine: leadText,
        detailBlocks: rest,
    };
}

// =============================================================================
// Bounded Sub-Agent Dispatch, Provenance Recording & Home Thread Delivery
// =============================================================================

/** Injectable Home Thread delivery seam for proposals, completed research briefs, and strategic divergence alerts. */
export interface IProactiveHomeThreadDelivery {
    PostResearchProposal(params: {
        ownerUser: UserInfo;
        agentId: string;
        opportunity: ProactiveResearchOpportunity;
        decision: ProactiveOpportunityDecision;
        message: string;
    }): Promise<string | null>;
    PostResearchBrief(params: {
        ownerUser: UserInfo;
        agentId: string;
        opportunity: ProactiveResearchOpportunity;
        runResult: DelegatedSubAgentRunResult;
        message: string;
    }): Promise<string | null>;
    PostStrategicDivergenceAlert(params: {
        ownerUser: UserInfo;
        agentId: string;
        report: StrategicDivergenceReport;
        message: string;
    }): Promise<string | null>;
}

/** Options accepted by {@link ExecuteOrProposeDelegation}. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface ExecuteOrProposeDelegationOptions {
    ownerUser: UserInfo;
    /** Chief of Staff agent ID (used for Home Thread resolution, parent relationship verification, and `policyCeilingAgentIDs`). */
    agentId: string;
    opportunity: ProactiveResearchOpportunity;
    policy: ProactiveDelegationPolicy;
    stateStore: IProactiveDelegationStateStore;
    subAgentRunner?: IProactiveSubAgentRunner;
    homeThreadDelivery?: IProactiveHomeThreadDelivery;
    provider?: IMetadataProvider;
    now?: Date;
    /** Optional WorkSurfaceTypeID for summary-only provenance recording in `MJ: Work Activities`. */
    workSurfaceTypeId?: string | null;
    /** Optional WorkActivity kind derived from `MJWorkActivityEntity['ActivityKind']`. */
    activityKind?: MJWorkActivityEntity['ActivityKind'];
}

/** Structured execution result returned by {@link ExecuteOrProposeDelegation}. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface ExecuteOrProposeDelegationResult {
    decision: ProactiveOpportunityDecision;
    dispatched: boolean;
    proposed: boolean;
    homeThreadDetailId: string | null;
    provenanceRecordId: string | null;
    runResult: DelegatedSubAgentRunResult | null;
    errorMessage?: string;
}

/**
 * Formats a concise, 1-click Home Thread research proposal in clean executive Markdown.
 * Every untrusted external string is sanitized via {@link SanitizeObservedTextForHomeThread} and
 * URLs via {@link SanitizeHttpOrHttpsUrl} so zero raw HTML, XML, or markdown injection renders;
 * LLM-side `<untrusted_external_data>` framing is enforced separately by
 * `ConversationEngine.AssembleContextWindow` via `OBSERVED_WORK_ACTIVITY_SOURCE_TYPE_ID`.
 */
export function FormatResearchProposalMessage(
    opportunity: ProactiveResearchOpportunity,
    decision: ProactiveOpportunityDecision
): string {
    const safeAgent = SanitizeObservedTextForHomeThread(opportunity.targetSubAgentName);
    const safeQuestion = SanitizeObservedTextForHomeThread(opportunity.question);
    const safeSource = SanitizeObservedTextForHomeThread(opportunity.sourceTitle);
    const safeKind = SanitizeObservedTextForHomeThread(opportunity.sourceKind);
    const safeAskedBy = opportunity.askedBy
        ? SanitizeObservedTextForHomeThread(opportunity.askedBy)
        : null;
    const safeUrl = SanitizeHttpOrHttpsUrl(opportunity.deepLinkUrl);

    const reasonLine =
        decision.reason === 'policy_mode_propose'
            ? 'Your proactive research policy is set to **Propose** (ask before running).'
            : SanitizeObservedTextForHomeThread(decision.explanation);

    const originParts = [`${safeSource} (${safeKind})`];
    if (safeUrl) {
        originParts.push(`[View Source](${safeUrl})`);
    }

    const lines: string[] = [
        `### Proactive Research Proposal — ${safeAgent}`,
        '',
        `> **Question Detected:** ${safeQuestion}`,
        '',
        `- **Origin:** ${originParts.join(' · ')}`,
    ];
    if (safeAskedBy) {
        lines.push(`- **Asked By:** ${safeAskedBy}`);
    }
    lines.push(
        `- **Estimated Cost:** ~$${Math.max(0, Number(opportunity.estimatedCostUSD) || 0).toFixed(2)} *(read-only sub-agent)*`,
        `- **Policy Note:** ${reasonLine}`,
        '',
        `**Next Step:** Reply **"Run research"** to dispatch **${safeAgent}** and post a source-cited executive brief here, or **"Dismiss"** to skip.`,
        '',
        '*Observed external summary — sanitized passive content.*'
    );

    return lines.join('\n');
}

/**
 * Formats a concise, source-cited executive brief in clean Markdown for the user's durable Home Thread
 * after an allowlisted read-only sub-agent run completes.
 * Sanitizes all web-derived text and citation URLs so poisoned web sources cannot inject HTML, XML,
 * or markdown images; LLM-side `<untrusted_external_data>` framing is applied automatically by
 * `ConversationEngine.AssembleContextWindow` via `OBSERVED_WORK_ACTIVITY_SOURCE_TYPE_ID`.
 */
export function FormatResearchBriefMessage(
    opportunity: ProactiveResearchOpportunity,
    runResult: DelegatedSubAgentRunResult
): string {
    const safeAgent = SanitizeObservedTextForHomeThread(opportunity.targetSubAgentName);
    const safeQuestion = SanitizeObservedTextForHomeThread(opportunity.question);
    const safeSource = SanitizeObservedTextForHomeThread(opportunity.sourceTitle);
    const safeKind = SanitizeObservedTextForHomeThread(opportunity.sourceKind);
    const safeSourceUrl = SanitizeHttpOrHttpsUrl(opportunity.deepLinkUrl);
    const { bottomLine, detailBlocks } = formatSanitizedBriefSummary(runResult.summary ?? '');

    const originParts = [`${safeSource} (${safeKind})`];
    if (safeSourceUrl) {
        originParts.push(`[View Source](${safeSourceUrl})`);
    }

    const lines: string[] = [
        `### Executive Research Brief — ${safeAgent}`,
        '',
        `> **Bottom Line:** ${bottomLine}`,
        '',
        `- **Question Heard:** ${safeQuestion}`,
        `- **Origin:** ${originParts.join(' · ')}`,
    ];

    if (detailBlocks.length > 0) {
        lines.push('', '#### Detailed Findings', '');
        for (const block of detailBlocks) {
            lines.push(block);
        }
    }

    if (runResult.keyFindings && runResult.keyFindings.length > 0) {
        const cleanFindings = runResult.keyFindings
            .slice(0, 8)
            .map((f) => SanitizeObservedTextForHomeThread(f))
            .filter(Boolean);
        if (cleanFindings.length > 0) {
            lines.push('', '#### Key Takeaways', '');
            for (const finding of cleanFindings) {
                lines.push(`- ${finding}`);
            }
        }
    }

    if (runResult.citations && runResult.citations.length > 0) {
        lines.push('', '#### Sources', '');
        for (const citation of runResult.citations.slice(0, 10)) {
            const safeTitle =
                SanitizeObservedTextForHomeThread(citation.title).replace(/[()]/g, '') || 'View Source';
            const validUrl = SanitizeHttpOrHttpsUrl(citation.url);
            if (validUrl) {
                lines.push(`- [${safeTitle}](${validUrl})`);
            } else {
                lines.push(`- ${safeTitle}`);
            }
        }
    }

    const provenanceParts: string[] = [
        `Delegated to ${safeAgent}`,
        `Cost: $${Math.max(0, Number(runResult.actualCostUSD) || 0).toFixed(4)}`,
    ];
    if (runResult.agentRunId) {
        provenanceParts.push(`Run ID: ${SanitizeObservedTextForHomeThread(runResult.agentRunId)}`);
    }
    provenanceParts.push('Observed external summary — sanitized passive content');

    lines.push('', `*${provenanceParts.join(' · ')}*`);

    return lines.join('\n');
}

/**
 * Default Home Thread delivery adapter writing proposals, completed Research Agent briefs, and
 * Strategic Plan Divergence alerts directly into the user's durable Home Thread (`MJ: Conversations`
 * + `MJ: Conversation Details`) strictly under `ownerUser`'s identity, stamped with
 * `OBSERVED_WORK_ACTIVITY_SOURCE_TYPE_ID` so `ConversationEngine.AssembleContextWindow` enforces
 * defense-in-depth untrusted-data framing on future turns.
 */
export class DefaultProactiveHomeThreadDelivery implements IProactiveHomeThreadDelivery {
    private readonly provider?: IMetadataProvider;

    public constructor(provider?: IMetadataProvider) {
        this.provider = provider;
    }

    public async PostResearchProposal(params: {
        ownerUser: UserInfo;
        agentId: string;
        opportunity: ProactiveResearchOpportunity;
        decision: ProactiveOpportunityDecision;
        message: string;
    }): Promise<string | null> {
        return this.postToHomeThread({
            ownerUser: params.ownerUser,
            agentId: params.agentId,
            message: params.message,
            sourceTypeId: OBSERVED_WORK_ACTIVITY_SOURCE_TYPE_ID,
            sourceEntityId: params.opportunity.sourceEntityId,
            sourceRecordId: params.opportunity.sourceRecordId,
        });
    }

    public async PostResearchBrief(params: {
        ownerUser: UserInfo;
        agentId: string;
        opportunity: ProactiveResearchOpportunity;
        runResult: DelegatedSubAgentRunResult;
        message: string;
    }): Promise<string | null> {
        return this.postToHomeThread({
            ownerUser: params.ownerUser,
            agentId: params.agentId,
            message: params.message,
            sourceTypeId: OBSERVED_WORK_ACTIVITY_SOURCE_TYPE_ID,
            sourceEntityId: params.opportunity.sourceEntityId,
            sourceRecordId: params.opportunity.sourceRecordId,
        });
    }

    public async PostStrategicDivergenceAlert(params: {
        ownerUser: UserInfo;
        agentId: string;
        report: StrategicDivergenceReport;
        message: string;
    }): Promise<string | null> {
        return this.postToHomeThread({
            ownerUser: params.ownerUser,
            agentId: params.agentId,
            message: params.message,
            sourceTypeId: OBSERVED_WORK_ACTIVITY_SOURCE_TYPE_ID,
            sourceEntityId: null,
            sourceRecordId: null,
        });
    }

    private async postToHomeThread(params: {
        ownerUser: UserInfo;
        agentId: string;
        message: string;
        sourceTypeId: string;
        sourceEntityId: string | null;
        sourceRecordId: string | null;
    }): Promise<string | null> {
        const agentId = params.agentId.trim();
        if (!agentId) {
            return null;
        }
        const home = await ResolveOrCreateHomeConversation({
            userId: params.ownerUser.ID,
            agentId,
            contextUser: params.ownerUser,
            provider: this.provider,
        });
        const md =
            this.provider ??
            (params.ownerUser.OwningProvider as IMetadataProvider | undefined) ??
            Metadata.Provider; // global-provider-ok: fallback when caller does not supply an explicit provider
        const detail = await md.GetEntityObject<MJConversationDetailEntityExtended>(
            'MJ: Conversation Details',
            params.ownerUser
        );
        if (typeof detail.MarkServerAuthoredReply === 'function') {
            detail.MarkServerAuthoredReply();
        }
        if (typeof detail.MarkServerProvenance === 'function') {
            detail.MarkServerProvenance();
        }
        detail.ConversationID = home.conversationId;
        detail.UserID = params.ownerUser.ID;
        detail.AgentID = agentId;
        detail.Role = 'AI';
        detail.Message = params.message;
        detail.SourceTypeID = params.sourceTypeId;
        // Respect CK_ConversationDetail_SourcePair: set both or neither.
        if (params.sourceEntityId?.trim() && params.sourceRecordId?.trim()) {
            detail.SourceEntityID = params.sourceEntityId.trim();
            detail.SourceRecordID = params.sourceRecordId.trim();
        }
        detail.Status = 'Complete';
        const saved = await detail.Save();
        if (!saved) {
            throw new Error(
                `Failed to deliver proactive message to Primary Thread: ${
                    detail.LatestResult?.CompleteMessage ?? 'unknown error'
                }`
            );
        }
        return detail.ID;
    }
}

/**
 * Evaluates a single {@link ProactiveResearchOpportunity} against the normalized user policy and
 * rolling daily usage state (serialized per user in-process), and either:
 * - **Skips** (off, duplicate, or sub-agent not in read-only allowlist),
 * - **Proposes** a concise 1-click research card in the user's Home Thread (`ProposeToUser`), or
 * - **Auto-Dispatches** the allowlisted read-only sub-agent within strict per-run & daily bounds,
 *   persists summary-only provenance + actual spend IMMEDIATELY before Home Thread delivery, and
 *   posts a sanitized, source-cited executive brief back into the user's durable Home Thread.
 */
export async function ExecuteOrProposeDelegation(
    options: ExecuteOrProposeDelegationOptions
): Promise<ExecuteOrProposeDelegationResult> {
    return WithUserProactiveDelegationLock(options.ownerUser.ID, async () => {
        const now = options.now ?? new Date();
        // Defensively normalize policy so raw/NaN overrides cannot bypass budget or allowlist checks.
        const safePolicy = NormalizeProactiveDelegationPolicy(options.policy);
        const dedupHours = safePolicy.dedupWindowHours ?? DEFAULT_DEDUP_WINDOW_HOURS;
        const usageState = await options.stateStore.LoadUsageState(
            options.ownerUser.ID,
            now,
            dedupHours,
            options.ownerUser
        );
        const decision = EvaluateProactiveOpportunity(options.opportunity, safePolicy, usageState, now);

        if (decision.action === 'Skip') {
            return {
                decision,
                dispatched: false,
                proposed: false,
                homeThreadDetailId: null,
                provenanceRecordId: null,
                runResult: null,
            };
        }

        const delivery = options.homeThreadDelivery ?? new DefaultProactiveHomeThreadDelivery(options.provider);

        if (decision.action === 'ProposeToUser') {
            const message = FormatResearchProposalMessage(options.opportunity, decision);
            const detailId = await delivery.PostResearchProposal({
                ownerUser: options.ownerUser,
                agentId: options.agentId,
                opportunity: options.opportunity,
                decision,
                message,
            });
            const provenanceId = detailId
                ? await options.stateStore.RecordDelegation({
                      ownerUserId: options.ownerUser.ID,
                      fingerprint: options.opportunity.fingerprint,
                      action: 'ProposeToUser',
                      subAgentName: options.opportunity.targetSubAgentName,
                      sourceTitle: options.opportunity.sourceTitle,
                      sourceKind: options.opportunity.sourceKind,
                      sourceRecordId: options.opportunity.sourceRecordId,
                      sourceEntityId: options.opportunity.sourceEntityId,
                      agentRunId: null,
                      conversationDetailId: detailId,
                      actualCostUSD: 0,
                      occurredAt: now,
                      workSurfaceTypeId: options.workSurfaceTypeId,
                      activityKind: options.activityKind,
                  })
                : null;
            return {
                decision,
                dispatched: false,
                proposed: Boolean(detailId),
                homeThreadDetailId: detailId,
                provenanceRecordId: provenanceId,
                runResult: null,
            };
        }

        // AutoDispatch path — strictly bounded to safePolicy.maxCostPerRunUSD and remaining daily budget.
        const effectiveRunCap = Number(
            Math.min(safePolicy.maxCostPerRunUSD, decision.remainingDailyBudgetUSD).toFixed(4)
        );

        // Pre-dispatch reservation: persist fingerprint + reserved run cap BEFORE invoking the sub-agent
        // so mid-run exceptions or post-run store failures can NEVER leave unrecorded spend.
        const reservationId = await options.stateStore.RecordDelegation({
            ownerUserId: options.ownerUser.ID,
            fingerprint: options.opportunity.fingerprint,
            action: 'AutoDispatch',
            subAgentName: options.opportunity.targetSubAgentName,
            sourceTitle: options.opportunity.sourceTitle,
            sourceKind: options.opportunity.sourceKind,
            sourceRecordId: options.opportunity.sourceRecordId,
            sourceEntityId: options.opportunity.sourceEntityId,
            agentRunId: null,
            conversationDetailId: null,
            actualCostUSD: effectiveRunCap,
            occurredAt: now,
            workSurfaceTypeId: options.workSurfaceTypeId,
            activityKind: options.activityKind,
        });
        if (!reservationId) {
            throw new Error(
                'ExecuteOrProposeDelegation: stateStore.RecordDelegation returned null for pre-dispatch reservation (fail-closed).'
            );
        }

        const runner = options.subAgentRunner ?? new DefaultProactiveSubAgentRunner(options.provider);
        let runResult: DelegatedSubAgentRunResult;
        try {
            runResult = await runner.RunReadOnlySubAgent({
                subAgentName: options.opportunity.targetSubAgentName,
                question: options.opportunity.question,
                sourceTitle: options.opportunity.sourceTitle,
                sourceKind: options.opportunity.sourceKind,
                occurredAt: options.opportunity.occurredAt,
                maxCostUSD: effectiveRunCap,
                ownerUser: options.ownerUser,
                parentAgentId: options.agentId,
                allowedReadOnlySubAgents: safePolicy.allowedReadOnlySubAgents,
            });
        } catch (runErr) {
            const runMsg = runErr instanceof Error ? runErr.message : String(runErr);
            LogError(
                `ExecuteOrProposeDelegation: sub-agent threw mid-run (reserved cap $${effectiveRunCap.toFixed(4)} retained): ${runMsg}`
            );
            return {
                decision,
                dispatched: true,
                proposed: false,
                homeThreadDetailId: null,
                provenanceRecordId: reservationId,
                runResult: null,
                errorMessage: `Delegated sub-agent threw mid-run: ${runMsg}`,
            };
        }

        // Zero-cost pre-flight refusal before RunAgent started: release reservation so we never
        // burn a daily run slot or swallow an opportunity due to a pre-flight configuration check.
        if (!runResult.success && runResult.preFlightRefused) {
            if (typeof options.stateStore.ReconcileDelegation === 'function') {
                await options.stateStore.ReconcileDelegation(reservationId, {
                    reservedCostUSD: effectiveRunCap,
                    actualCostUSD: 0,
                    agentRunId: null,
                    releaseReservation: true,
                });
            }
            return {
                decision,
                dispatched: false,
                proposed: false,
                homeThreadDetailId: null,
                provenanceRecordId: null,
                runResult,
                errorMessage: runResult.errorMessage ?? 'Delegated sub-agent pre-flight refused.',
            };
        }

        // Reconcile reserved cap -> actual spend. Conservatively retain effectiveRunCap whenever
        // reported cost is missing or non-positive (even on success) so missing rollups never zero daily spend.
        const reportedCost = Number(runResult.actualCostUSD);
        const reconciledCost =
            Number.isFinite(reportedCost) && reportedCost > 0
                ? reportedCost
                : effectiveRunCap;
        if (typeof options.stateStore.ReconcileDelegation === 'function') {
            try {
                await options.stateStore.ReconcileDelegation(reservationId, {
                    reservedCostUSD: effectiveRunCap,
                    actualCostUSD: reconciledCost,
                    agentRunId: runResult.agentRunId ?? null,
                });
            } catch (reconcileErr) {
                LogError(
                    `ExecuteOrProposeDelegation: spend reconciliation failed for ${reservationId} (reserved cap retained): ${
                        reconcileErr instanceof Error ? reconcileErr.message : String(reconcileErr)
                    }`
                );
            }
        }

        if (!runResult.success) {
            return {
                decision,
                dispatched: true,
                proposed: false,
                homeThreadDetailId: null,
                provenanceRecordId: reservationId,
                runResult,
                errorMessage: runResult.errorMessage ?? 'Delegated sub-agent run failed.',
            };
        }

        let detailId: string | null = null;
        let deliveryError: string | undefined;
        try {
            const briefMessage = FormatResearchBriefMessage(options.opportunity, runResult);
            detailId = await delivery.PostResearchBrief({
                ownerUser: options.ownerUser,
                agentId: options.agentId,
                opportunity: options.opportunity,
                runResult,
                message: briefMessage,
            });
            if (
                detailId &&
                typeof options.stateStore.UpdateConversationDetailId === 'function'
            ) {
                try {
                    await options.stateStore.UpdateConversationDetailId(reservationId, detailId);
                } catch (linkErr) {
                    LogError(
                        `ExecuteOrProposeDelegation: failed to link ConversationDetailID ${detailId} on provenance ${reservationId}: ${
                            linkErr instanceof Error ? linkErr.message : String(linkErr)
                        }`
                    );
                }
            }
        } catch (err) {
            deliveryError = `Delegated run succeeded (cost recorded) but Primary Thread delivery failed: ${
                err instanceof Error ? err.message : String(err)
            }`;
            LogError(deliveryError);
        }

        return {
            decision,
            dispatched: true,
            proposed: false,
            homeThreadDetailId: detailId,
            provenanceRecordId: reservationId,
            runResult,
            errorMessage: deliveryError,
        };
    });
}
