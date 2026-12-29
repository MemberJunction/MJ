/**
 * @fileoverview Cross-invocation cursor rotation, acquisition-clock fenced durable review leases,
 * and authoritative scope-wide pending backlog counting for {@link RunCanonProposalReviewBatch}
 * (Astra R4-M7, R4-M8, R5-H9, R5-M3 / Opus R5-M4, R5-M5, R5-L3).
 *
 * @module @memberjunction/ai-agents
 */

import crypto from 'node:crypto';
import {
    CompositeKey,
    LogError,
    LogWarning,
    RunView,
    ServerOperationScopeManager,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION,
    LockAndReadProposalRowInTx,
    PROPOSAL_LEDGER_ENTITY,
    RunWithInMemoryProposalLock,
    type MJAIAgentLearningCycleProposalEntity,
} from '@memberjunction/core-entities';
import { RunInEntityTransaction } from '@memberjunction/core';
import { EscapeSQLString } from '@memberjunction/global';

type TransactableMetadataProvider = Parameters<typeof RunInEntityTransaction>[0];

/** Keyset cursor pointing to a `(CreatedAtIso, ID)` boundary in `MJ: AI Agent Learning Cycle Proposals`. */
export interface CanonReviewKeysetCursor {
    readonly CreatedAtIso: string;
    readonly ID: string;
    /** Row IDs sharing the exact same millisecond floor as `CreatedAtIso` (Astra R6-M5 / Opus R6-L7). */
    readonly SameMsIDs?: readonly string[];
}

export const PROPOSAL_REVIEW_CLAIM_PREFIX = '__claim:';
const PROPOSAL_REVIEW_CLAIM_TTL_MS = 10 * 60_000; // 10-minute stale claim expiry preventing stuck proposals after crashes (Astra R4-M8)

const reviewCursorRotationByScope = new Map<string, CanonReviewKeysetCursor>();
const inProcessProposalReviewClaims = new Map<string, { readonly Token: string; readonly ExpiresAtMs: number }>();
const reviewHelperProviderIds = new WeakMap<IMetadataProvider, number>();
let nextReviewHelperProviderId = 1;

function toTransactableProvider(provider: IMetadataProvider | undefined): TransactableMetadataProvider | null {
    if (!provider) return null;
    const candidate = provider as unknown as Partial<TransactableMetadataProvider>;
    if (
        candidate.SupportsEntityTransactions === true &&
        typeof candidate.BeginEntityTransaction === 'function'
    ) {
        return candidate as TransactableMetadataProvider;
    }
    return null;
}

function resolveReviewProviderDbKey(provider: IMetadataProvider): string {
    const connStr = (provider as { InstanceConnectionString?: string | null }).InstanceConnectionString?.trim();
    if (connStr && connStr.length > 0) {
        return `conn:${connStr}`;
    }
    let id = reviewHelperProviderIds.get(provider);
    if (!id) {
        id = nextReviewHelperProviderId++;
        reviewHelperProviderIds.set(provider, id);
    }
    return `prov:${id}`;
}

function buildReviewCursorScopeKey(provider: IMetadataProvider, graphIds: readonly string[]): string {
    const sorted = [...graphIds].map((g) => g.trim().toLowerCase()).sort().join(',');
    return `${resolveReviewProviderDbKey(provider)}::${sorted}`;
}

/** Reads any saved cross-invocation rotation cursor for `(provider, graphIds)` (Astra R4-M7). */
export function ReadCanonReviewRotationCursor(
    provider: IMetadataProvider,
    graphIds: readonly string[],
): CanonReviewKeysetCursor | null {
    return reviewCursorRotationByScope.get(buildReviewCursorScopeKey(provider, graphIds)) ?? null;
}

/** Updates or clears the cross-invocation rotation cursor for `(provider, graphIds)` (Astra R4-M7). */
export function SaveCanonReviewRotationCursor(
    provider: IMetadataProvider,
    graphIds: readonly string[],
    cursor: CanonReviewKeysetCursor | null,
): void {
    const key = buildReviewCursorScopeKey(provider, graphIds);
    if (cursor) {
        reviewCursorRotationByScope.set(key, cursor);
    } else {
        reviewCursorRotationByScope.delete(key);
    }
}

function parseProposalReviewClaimMarker(
    aiReviewLastError: string | null | undefined,
): { readonly Token: string; readonly ExpiresAtMs: number } | null {
    const raw = (aiReviewLastError ?? '').trim();
    if (!raw.startsWith(PROPOSAL_REVIEW_CLAIM_PREFIX)) {
        return null;
    }
    const rest = raw.slice(PROPOSAL_REVIEW_CLAIM_PREFIX.length);
    const lastColon = rest.lastIndexOf(':');
    if (lastColon <= 0 || lastColon >= rest.length - 1) {
        return null;
    }
    const expiresIso = rest.slice(0, lastColon);
    const token = rest.slice(lastColon + 1);
    const expiresMs = Date.parse(expiresIso);
    if (!Number.isFinite(expiresMs)) {
        return null;
    }
    return { Token: token, ExpiresAtMs: expiresMs };
}

/** Parses an active (unexpired) durable claim marker from `AIReviewLastError`, or `null`. */
export function ParseActiveProposalReviewClaim(
    raw: string | null | undefined,
    nowMs: number,
): { readonly Token: string; readonly ExpiresAtMs: number } | null {
    const parsed = parseProposalReviewClaimMarker(raw);
    if (!parsed || parsed.ExpiresAtMs <= nowMs) {
        return null;
    }
    return parsed;
}

/**
 * Verifies lease-token ownership on a freshly loaded proposal row under the row lock before stamping
 * a review verdict or recording a failed attempt (Astra R5-H9, R6-H6 / Opus R5-M5, R7-M2).
 * REQUIRES `AIReviewState === 'Retrying'` AND a persisted `__claim:` marker whose token strictly
 * equals `expectedClaimToken` — rejecting cleared/null markers, plain errors, non-Retrying states,
 * and foreign worker tokens, while allowing a slow worker's own still-uncontested token under the
 * atomic row lock so an >10-minute review is not discarded and infinitely re-billed.
 */
export function AssertProposalReviewClaimTokenMatches(
    proposalId: string,
    storedAIReviewState: string | null | undefined,
    storedAIReviewLastError: string | null | undefined,
    expectedClaimToken: string | undefined,
    _nowMs: number,
): void {
    if (!expectedClaimToken) {
        return;
    }
    const persisted =
        storedAIReviewState === 'Retrying'
            ? parseProposalReviewClaimMarker(storedAIReviewLastError)
            : null;
    if (!persisted) {
        throw new Error(
            `Proposal '${proposalId}' AI review lease is missing or released (stored state '${storedAIReviewState ?? 'null'}'); refusing stale review stamp (Astra R6-H6).`,
        );
    }
    if (persisted.Token !== expectedClaimToken) {
        throw new Error(
            `Proposal '${proposalId}' AI review lease token mismatch: another worker holds the review claim (Astra R5-H9 / R6-H6).`,
        );
    }
}

/** Returns `true` when `proposal` holds an unexpired durable or in-process review claim (Astra R4-M8). */
export function IsProposalActivelyClaimedForReview(
    proposal: Pick<MJAIAgentLearningCycleProposalEntity, 'ID' | 'AIReviewState' | 'AIReviewLastError'>,
    provider: IMetadataProvider,
    nowMs: number,
): boolean {
    const memKey = `${resolveReviewProviderDbKey(provider)}::${proposal.ID.trim().toLowerCase()}`;
    const memClaim = inProcessProposalReviewClaims.get(memKey);
    if (memClaim && memClaim.ExpiresAtMs > nowMs) {
        return true;
    }
    if (proposal.AIReviewState === 'Retrying' && ParseActiveProposalReviewClaim(proposal.AIReviewLastError, nowMs)) {
        return true;
    }
    return false;
}

/** Handle returned by {@link AcquireCanonProposalReviewClaim}. */
export interface CanonProposalReviewClaimHandle {
    readonly Acquired: boolean;
    readonly SkipReason?: string;
    readonly MemKey: string;
    readonly Token: string;
    readonly DurableClaimWritten: boolean;
}

/**
 * Acquires a short-lived process-local (and, on SQL-transactional providers, durable DB) claim on
 * a proposal using an acquisition-time clock, rechecking stored status, attempt cap, and active
 * claims under the row lock (Astra R4-M8, R5-H9 / Opus R5-M4).
 */
export async function AcquireCanonProposalReviewClaim(
    proposalId: string,
    acquireAt: Date,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    maxReviewAttempts?: number,
): Promise<CanonProposalReviewClaimHandle> {
    const nowMs = acquireAt.getTime();
    const expiresAtMs = nowMs + PROPOSAL_REVIEW_CLAIM_TTL_MS;
    const token = crypto.randomBytes(8).toString('hex');
    const memKey = `${resolveReviewProviderDbKey(provider)}::${proposalId.trim().toLowerCase()}`;

    const existingMem = inProcessProposalReviewClaims.get(memKey);
    if (existingMem && existingMem.ExpiresAtMs > nowMs) {
        return {
            Acquired: false,
            SkipReason: `Proposal '${proposalId}' is already being AI-reviewed by a concurrent worker in this process (Astra R4-M8).`,
            MemKey: memKey,
            Token: token,
            DurableClaimWritten: false,
        };
    }
    inProcessProposalReviewClaims.set(memKey, { Token: token, ExpiresAtMs: expiresAtMs });

    const txProvider = toTransactableProvider(provider);
    const hasSql = typeof (provider as { ExecuteSQL?: unknown }).ExecuteSQL === 'function';
    const hasEntityFactory = typeof provider.GetEntityObject === 'function';
    // Astra R15-M16: Refuse paid AI review on SQL providers lacking entity transactions BEFORE
    // acquiring a process-local claim or spending tokens (prevents duplicate cross-worker spend
    // and unpersisted review-cap exhaustion).
    if (hasSql && (!txProvider || !hasEntityFactory)) {
        inProcessProposalReviewClaims.delete(memKey);
        throw new Error(
            `AcquireCanonProposalReviewClaim: SQL provider for proposal '${proposalId}' does not support entity transactions (SupportsEntityTransactions + BeginEntityTransaction + GetEntityObject); refusing AI review fail-closed (Astra R15-M16).`,
        );
    }
    if (!txProvider || !hasSql || !hasEntityFactory) {
        return { Acquired: true, MemKey: memKey, Token: token, DurableClaimWritten: false };
    }

    const claimValue = `${PROPOSAL_REVIEW_CLAIM_PREFIX}${new Date(expiresAtMs).toISOString()}:${token}`;
    let acquiredDurable = false;
    let skipReason: string | undefined;
    try {
        await RunWithInMemoryProposalLock(
            proposalId,
            provider,
            `Proposal '${proposalId}' is locked while acquiring AI review claim.`,
            () =>
                RunInEntityTransaction(txProvider, async () => {
                    const locked = await LockAndReadProposalRowInTx(proposalId, contextUser, provider, 'AI review claim');
                    if (locked.Status !== 'Awaiting Approval' || locked.AIReviewedAt != null) {
                        skipReason = `Proposal '${proposalId}' is no longer pending AI review (Status='${locked.Status}').`;
                        return;
                    }
                    const lockedAttempts = Math.max(0, Math.floor(Number(locked.AIReviewAttemptCount ?? 0)));
                    if (typeof maxReviewAttempts === 'number' && lockedAttempts >= maxReviewAttempts) {
                        skipReason = `Proposal '${proposalId}' already reached max review attempts (${lockedAttempts}/${maxReviewAttempts}).`;
                        return;
                    }
                    const fresh = await provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
                        PROPOSAL_LEDGER_ENTITY,
                        contextUser,
                    );
                    if (!(await fresh.InnerLoad(CompositeKey.FromID(proposalId)))) { // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
                        skipReason = `Proposal '${proposalId}' could not be loaded while acquiring AI review claim.`;
                        return;
                    }
                    if (fresh.AIReviewState === 'Failed') {
                        skipReason = `Proposal '${proposalId}' is already marked AIReviewState='Failed'.`;
                        return;
                    }
                    if (
                        fresh.AIReviewState === 'Retrying' &&
                        ParseActiveProposalReviewClaim(fresh.AIReviewLastError, nowMs)
                    ) {
                        skipReason = `Proposal '${proposalId}' already has an active cross-process AI review claim (Astra R4-M8).`;
                        return;
                    }
                    fresh.AIReviewState = 'Retrying';
                    fresh.AIReviewLastError = claimValue;
                    const saved = await ServerOperationScopeManager.Instance.RunWithAuthority(
                        {
                            operationKey: GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION,
                            source: 'ServerEngine',
                            allowedEntities: [PROPOSAL_LEDGER_ENTITY],
                            userId: contextUser.ID,
                            targetRecordId: fresh.ID,
                        },
                        () => fresh.Save(),
                    );
                    if (!saved) {
                        throw new Error(fresh.LatestResult?.CompleteMessage ?? 'proposal.Save() returned false');
                    }
                    acquiredDurable = true;
                }),
        );
    } catch (err: unknown) {
        inProcessProposalReviewClaims.delete(memKey);
        throw err;
    }

    if (!acquiredDurable) {
        inProcessProposalReviewClaims.delete(memKey);
        return {
            Acquired: false,
            SkipReason: skipReason ?? `Proposal '${proposalId}' could not be claimed for AI review.`,
            MemKey: memKey,
            Token: token,
            DurableClaimWritten: false,
        };
    }
    return { Acquired: true, MemKey: memKey, Token: token, DurableClaimWritten: true };
}

/**
 * Releases a review claim held by the current worker under row lock + token fencing, verifying the
 * save result when clearing the durable marker (Astra R5-H9).
 */
export async function ReleaseCanonProposalReviewClaim(
    handle: CanonProposalReviewClaimHandle,
    proposalId: string,
    clearDurableMarker: boolean,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<void> {
    const existing = inProcessProposalReviewClaims.get(handle.MemKey);
    if (existing?.Token === handle.Token) {
        inProcessProposalReviewClaims.delete(handle.MemKey);
    }
    if (!clearDurableMarker || !handle.DurableClaimWritten) {
        return;
    }
    const txProvider = toTransactableProvider(provider);
    if (!txProvider || typeof provider.GetEntityObject !== 'function') {
        return;
    }
    try {
        await RunWithInMemoryProposalLock(
            proposalId,
            provider,
            `Proposal '${proposalId}' is locked while releasing AI review claim.`,
            () =>
                RunInEntityTransaction(txProvider, async () => {
                    if (typeof (provider as { ExecuteSQL?: unknown }).ExecuteSQL === 'function') {
                        await LockAndReadProposalRowInTx(proposalId, contextUser, provider, 'AI review claim release');
                    }
                    const fresh = await provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
                        PROPOSAL_LEDGER_ENTITY,
                        contextUser,
                    );
                    if (!(await fresh.InnerLoad(CompositeKey.FromID(proposalId)))) { // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
                        return;
                    }
                    const currentErr = (fresh.AIReviewLastError ?? '').trim();
                    if (
                        fresh.AIReviewedAt == null &&
                        fresh.AIReviewState === 'Retrying' &&
                        currentErr.startsWith(PROPOSAL_REVIEW_CLAIM_PREFIX) &&
                        currentErr.endsWith(`:${handle.Token}`)
                    ) {
                        fresh.AIReviewState = 'Pending';
                        fresh.AIReviewLastError = null;
                        const saved = await ServerOperationScopeManager.Instance.RunWithAuthority(
                            {
                                operationKey: GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION,
                                source: 'ServerEngine',
                                allowedEntities: [PROPOSAL_LEDGER_ENTITY],
                                userId: contextUser.ID,
                                targetRecordId: fresh.ID,
                            },
                            () => fresh.Save(),
                        );
                        if (!saved) {
                            LogError(
                                `ReleaseCanonProposalReviewClaim: failed saving released claim on '${proposalId}': ${fresh.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                            );
                        }
                    }
                }),
        );
    } catch (releaseErr: unknown) {
        const detail = releaseErr instanceof Error ? releaseErr.message : String(releaseErr);
        LogWarning(`ReleaseCanonProposalReviewClaim: non-fatal error clearing claim on '${proposalId}': ${detail}`);
    }
}

/**
 * Counts authoritative outstanding reviewable proposals across the ENTIRE authorized graph scope
 * (independent of cursor rotation, skipped head rows, or actively claimed proposals — Astra R5-M3).
 * Returns `null` if the count query fails or is unsupported on a minimal mock provider.
 */
export async function CountAuthoritativePendingReviewProposals(
    graphIds: readonly string[],
    graphsEntityId: string | null,
    maxReviewAttempts: number,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<number | null> {
    if (graphIds.length === 0 || !graphsEntityId) {
        return null;
    }
    try {
        const graphListSql = graphIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        // Astra R7-M9: Share the exact eligibility predicate used by loadPendingProposalsForReview
        // (including AIReviewAttemptCount < maxReviewAttempts) so capped rows aren't double-counted.
        const filter =
            `[Status] = 'Awaiting Approval' AND [AIReviewedAt] IS NULL` +
            ` AND ([AIReviewState] IS NULL OR [AIReviewState] IN ('Pending', 'Retrying'))` +
            ` AND [AIReviewAttemptCount] < ${maxReviewAttempts}` +
            ` AND [PrimaryScopeEntityID] = '${EscapeSQLString(graphsEntityId)}'` +
            ` AND [PrimaryScopeRecordID] IN (${graphListSql})`;
        const res = await RunView.FromMetadataProvider(provider).RunView<{ ID: string }>(
            {
                EntityName: PROPOSAL_LEDGER_ENTITY,
                ExtraFilter: filter,
                ResultType: 'count_only',
            },
            contextUser,
        );
        if (res.Success && typeof res.TotalRowCount === 'number' && Number.isFinite(res.TotalRowCount) && res.TotalRowCount >= 0) {
            return res.TotalRowCount;
        }
        return null;
    } catch {
        return null;
    }
}

/** Diagnostic count of non-graph and attempt-cap-failed unreviewed proposals (Finding 789). */
export async function CountExcludedUnreviewedProposals(
    graphIds: readonly string[],
    graphsEntityId: string | null,
    maxReviewAttempts: number,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{ readonly NonGraphScopeCount: number; readonly FailedReviewCount: number }> {
    const rv = RunView.FromMetadataProvider(provider);
    const scopeClause = graphsEntityId ? `[PrimaryScopeEntityID] = '${EscapeSQLString(graphsEntityId)}' AND ` : '';
    const graphList = graphIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
    const nonGraphFilter = graphsEntityId
        ? `[Status] = 'Awaiting Approval' AND [AIReviewedAt] IS NULL AND ([PrimaryScopeEntityID] IS NULL OR [PrimaryScopeEntityID] <> '${EscapeSQLString(graphsEntityId)}')`
        : `[Status] = 'Awaiting Approval' AND [AIReviewedAt] IS NULL AND [PrimaryScopeRecordID] IS NULL`;
    const failedFilter =
        `${scopeClause}[PrimaryScopeRecordID] IN (${graphList}) ` +
        `AND [Status] = 'Awaiting Approval' AND [AIReviewedAt] IS NULL ` +
        `AND ([AIReviewState] = 'Failed' OR [AIReviewAttemptCount] >= ${maxReviewAttempts})`;

    const [nonGraphRes, failedRes] = await ServerOperationScopeManager.Instance.RunWithAuthority(
        {
            operationKey: GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION,
            source: 'ServerEngine',
            allowedEntities: [PROPOSAL_LEDGER_ENTITY],
            userId: contextUser.ID,
        },
        () =>
            rv.RunViews(
                [
                    { EntityName: PROPOSAL_LEDGER_ENTITY, ExtraFilter: nonGraphFilter, ResultType: 'count_only', BypassCache: true },
                    { EntityName: PROPOSAL_LEDGER_ENTITY, ExtraFilter: failedFilter, ResultType: 'count_only', BypassCache: true },
                ],
                contextUser,
            ),
    );
    if (!nonGraphRes?.Success) {
        throw new Error(`RunCanonProposalReviewBatch failed counting non-graph unreviewed proposals: ${nonGraphRes?.ErrorMessage ?? 'unknown error'}`);
    }
    if (!failedRes?.Success) {
        throw new Error(`RunCanonProposalReviewBatch failed counting failed-review proposals: ${failedRes?.ErrorMessage ?? 'unknown error'}`);
    }
    return {
        NonGraphScopeCount: nonGraphRes.TotalRowCount ?? 0,
        FailedReviewCount: failedRes.TotalRowCount ?? 0,
    };
}
