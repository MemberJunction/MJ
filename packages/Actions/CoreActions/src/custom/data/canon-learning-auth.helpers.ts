/**
 * @fileoverview Shared authorization, graph-scope, agent-resolution, and safe error-ref helpers
 * used by both standalone Canon learning actions (`Run Canon Dreaming Cycle`) and the
 * `Agent Learning: Canon Cycle Workflow` step actions so security checks never drift (L3).
 *
 * @module @memberjunction/core-actions
 */

import crypto from 'node:crypto';
import {
    CanonGovernanceError,
    FindProviderActiveGraphByNameOrID,
    IsEngineBoundToProvider,
    LoadProviderActiveCanonGraphs,
    ResolveProviderCanonGraphTypeIDs,
    type CanonLearningCycleStewardNotificationOutcome,
    type CanonLearningCycleStewardReason,
    type CanonLearningCycleWorkflowErrorCode,
} from '@memberjunction/ai-agents';
import type { RunActionParams } from '@memberjunction/actions-base';
import {
    LogError,
    RunView,
    WellKnownUserSource,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    CanonGraphEngine,
    GraphEngine,
    IsCanonGraph,
    PROPOSAL_LEDGER_ENTITY,
    type MJAIAgentEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, IsValidUUID, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { GetGraphActionParam } from './graph-action-params';

export const LEARNING_CYCLES_ENTITY = 'MJ: AI Agent Learning Cycles';
export const AI_AGENTS_ENTITY = 'MJ: AI Agents';
export const AGENT_NOTES_ENTITY = 'MJ: AI Agent Notes';

export function IsOwnerOrSystemAdmin(user: UserInfo): boolean {
    if (user.Type?.trim().toLowerCase() === 'owner') {
        return true;
    }
    return (user.UserRoles ?? []).some((r) => {
        const roleName = (r.Role ?? '').trim().toLowerCase();
        return roleName === 'administrator' || roleName === 'system administrator';
    });
}

export function CheckCrossUserScopeAuthorization(
    targetUserId: string | null,
    fieldName: 'UserID' | 'RequestForUserID',
    user: UserInfo,
): string | null {
    const trimmed = targetUserId?.trim() ?? '';
    if (trimmed.length === 0) {
        return null;
    }
    if (!UUIDsEqual(trimmed, user.ID) && !IsOwnerOrSystemAdmin(user)) {
        return `Caller '${user.Name || user.ID}' cannot specify cross-user ${fieldName} '${trimmed}' without Owner or Administrator privileges.`;
    }
    return null;
}

export function CheckLearningCycleAuthorization(
    user: UserInfo,
    provider: IMetadataProvider,
): string | null {
    if (user.Type?.trim().toLowerCase() === 'owner') {
        return null;
    }
    const cycleEntity = provider.EntityByName?.(LEARNING_CYCLES_ENTITY);
    const proposalEntity = provider.EntityByName?.(PROPOSAL_LEDGER_ENTITY);
    if (!cycleEntity || !proposalEntity) {
        return `Required metadata for '${LEARNING_CYCLES_ENTITY}' or '${PROPOSAL_LEDGER_ENTITY}' is unavailable.`;
    }
    const cyclePerms = cycleEntity.GetUserPermisions(user);
    const proposalPerms = proposalEntity.GetUserPermisions(user);
    // Require Create permission even when DryRun=true because DryRun executes live managed LLM
    // prompts and samples agent runs/notes.
    if (!cyclePerms.CanCreate || !proposalPerms.CanCreate) {
        return `Caller '${user.Name || user.ID}' lacks Create permission on '${LEARNING_CYCLES_ENTITY}' or '${PROPOSAL_LEDGER_ENTITY}'.`;
    }
    return null;
}

export function CheckMemorySyncAuthorization(
    user: UserInfo,
    provider: IMetadataProvider,
): string | null {
    if (user.Type?.trim().toLowerCase() === 'owner') {
        return null;
    }
    const notesEntity = provider.EntityByName?.(AGENT_NOTES_ENTITY);
    if (!notesEntity) {
        return `Required metadata for '${AGENT_NOTES_ENTITY}' is unavailable.`;
    }
    const notesPerms = notesEntity.GetUserPermisions(user);
    if (!notesPerms.CanCreate) {
        return `Caller '${user.Name || user.ID}' lacks Create permission on '${AGENT_NOTES_ENTITY}'.`;
    }
    return null;
}

/**
 * Resolves an `MJ: AI Agents` UUID by ID or exact Name under `user`.
 * Throws on database/RunView failure so callers never misclassify a DB error as `AGENT_NOT_FOUND`.
 */
export async function ResolveTargetAgentId(
    agentIdOrName: string,
    user: UserInfo,
    provider: IMetadataProvider,
    callerLabel = 'CanonLearning',
): Promise<string | null> {
    const trimmed = agentIdOrName.trim();
    const rv = RunView.FromMetadataProvider(provider);
    const filter = IsValidUUID(trimmed)
        ? `[ID] = '${EscapeSQLString(trimmed)}'`
        : `[Name] = '${EscapeSQLString(trimmed)}'`;
    const res = await rv.RunView<Pick<MJAIAgentEntity, 'ID'>>(
        {
            EntityName: AI_AGENTS_ENTITY,
            Fields: ['ID'],
            ExtraFilter: filter,
            MaxRows: 1,
            ResultType: 'simple',
        },
        user,
    );
    if (!res.Success) {
        throw new Error(`${callerLabel}: failed resolving agent '${trimmed}': ${res.ErrorMessage ?? 'unknown error'}`);
    }
    return res.Results?.[0]?.ID ?? null;
}

/**
 * Resolves active target graph IDs authorized under caller's `Use` (`Execute`) permission (A36).
 *
 * When `graphName` is omitted (`null`) and the deployment has ZERO active graphs (fresh/dev install),
 * returns `{ GraphIDs: [], NoActiveGraphsInDeployment: true }` so active scheduled runs cleanly
 * `$0` no-op. When active graphs DO exist and caller lacks `Use` permission on all of them (or when
 * an explicit `graphName` is missing/inactive/unauthorized), fails closed with `{ ErrorMessage }`.
 */
export async function ResolveAuthorizedGraphsForCaller(
    graphName: string | null,
    user: UserInfo,
    provider: IMetadataProvider,
): Promise<
    | { readonly GraphIDs: string[]; readonly NoActiveGraphsInDeployment?: boolean }
    | { readonly ErrorMessage: string }
> {
    if (IsEngineBoundToProvider(GraphEngine.Instance, provider)) {
        await CanonGraphEngine.Instance.EnsureConfigured(user, provider);
    }
    const graphTypeRes = await ResolveProviderCanonGraphTypeIDs(
        provider,
        user,
        'ResolveAuthorizedGraphsForCaller',
    );
    if (graphTypeRes.Ok === false) {
        if (!graphName) {
            // Fresh deployment with zero active graphs remains a clean $0 no-op ONLY if there are
            // genuinely zero active graphs on this provider; otherwise fail closed!
            const anyGraphRes = provider.EntityByName?.('MJ: Graphs')
                ? await RunView.FromMetadataProvider(provider).RunView<{ ID: string }>(
                      {
                          EntityName: 'MJ: Graphs',
                          Fields: ['ID'],
                          ExtraFilter: `Status = 'Active'`,
                          MaxRows: 1,
                          ResultType: 'simple',
                      },
                      user,
                  )
                : null;
            if (anyGraphRes?.Success && (anyGraphRes.Results?.length ?? 0) === 0) {
                return { GraphIDs: [], NoActiveGraphsInDeployment: true };
            }
        }
        return { ErrorMessage: graphTypeRes.ErrorMessage };
    }
    const canonTypeIds = graphTypeRes.CanonTypeIDs;
    if (graphName) {
        const graph = IsEngineBoundToProvider(GraphEngine.Instance, provider)
            ? await GraphEngine.Instance.GetGraphForUser(graphName, user, undefined, provider, 'Execute')
            : await (async () => {
                  const found = await FindProviderActiveGraphByNameOrID(graphName, provider, user);
                  if (!found) {
                      return null;
                  }
                  const canUse = await GraphEngine.Instance.CanUserUseGraph(user, found.ID, provider);
                  return canUse ? found : null;
              })();
        if (!graph) {
            return {
                ErrorMessage: `Graph '${graphName}' was not found, is not active, or caller lacks Use permission.`,
            };
        }
        if (!IsCanonGraph(graph, canonTypeIds)) {
            return {
                ErrorMessage: `Graph '${graphName}' is not a Canon graph and cannot be processed by Canon learning stages.`,
            };
        }
        return { GraphIDs: [graph.ID] };
    }

    const activeGraphsRes = await LoadProviderActiveCanonGraphs(provider, user, canonTypeIds);
    if (activeGraphsRes.Ok === false) {
        return { ErrorMessage: activeGraphsRes.ErrorMessage };
    }
    const activeGraphs = activeGraphsRes.Graphs;
    if (activeGraphs.length === 0) {
        return { GraphIDs: [], NoActiveGraphsInDeployment: true };
    }

    const graphIds: string[] = [];
    for (const g of activeGraphs) {
        if (await GraphEngine.Instance.CanUserUseGraph(user, g.ID, provider)) {
            graphIds.push(g.ID);
        }
    }
    if (graphIds.length === 0) {
        return {
            ErrorMessage: 'No active Canon graphs available with Use permission for caller.',
        };
    }
    return { GraphIDs: graphIds };
}

/**
 * Resolves the deployment's System User strictly via {@link WellKnownUserSource.GetSystemUser}
 * for org-wide maintenance operations (e.g. Step 0 Memory Manager coordination when invoked by an
 * Owner/Administrator). Returns `null` when unavailable rather than silently substituting the
 * caller (Astra R3-M3).
 */
export async function ResolveSystemExecutionUser(
    _callerUser: UserInfo,
    provider: IMetadataProvider,
): Promise<UserInfo | null> {
    try {
        const resolved = await WellKnownUserSource.Instance.GetSystemUser(provider);
        if (resolved?.ID) {
            return resolved;
        }
        LogError('ResolveSystemExecutionUser: WellKnownUserSource.GetSystemUser returned empty system user.');
        return null;
    } catch (err: unknown) {
        const detail = err instanceof Error ? err.message : String(err);
        LogError(`ResolveSystemExecutionUser: failed resolving System User (${detail}).`);
        return null;
    }
}

const STRICT_FINITE_NUMBER_PATTERN = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/;

/** Optional domain constraints validated by {@link ParseStrictOptionalNumber}. */
export interface StrictNumberBounds {
    readonly Min?: number;
    readonly Max?: number;
    readonly Integer?: boolean;
}

/** Result of {@link ParseStrictOptionalNumber}. */
export interface ParsedStrictOptionalNumber {
    readonly Valid: boolean;
    readonly Value?: number;
    readonly ErrorMessage?: string;
}

function validateNumberBounds(name: string, value: number, bounds?: StrictNumberBounds): ParsedStrictOptionalNumber {
    if (bounds?.Integer && !Number.isInteger(value)) {
        return { Valid: false, ErrorMessage: `Parameter '${name}' must be a whole integer.` };
    }
    if (bounds?.Min !== undefined && value < bounds.Min) {
        return { Valid: false, ErrorMessage: `Parameter '${name}' must be >= ${bounds.Min}.` };
    }
    if (bounds?.Max !== undefined && value > bounds.Max) {
        return { Valid: false, ErrorMessage: `Parameter '${name}' must be <= ${bounds.Max}.` };
    }
    return { Valid: true, Value: value };
}

/**
 * Strictly parses and domain-validates an optional numeric action parameter so malformed or
 * out-of-range inputs fail cleanly with `INVALID_CONFIGURATION` instead of silently coercing (Astra M11 / R2-L8).
 */
export function ParseStrictOptionalNumber(
    params: RunActionParams,
    name: string,
    bounds?: StrictNumberBounds,
): ParsedStrictOptionalNumber {
    const raw = GetGraphActionParam(params, name);
    if (raw === undefined || raw === null) {
        return { Valid: true, Value: undefined };
    }
    if (typeof raw === 'number') {
        if (Number.isFinite(raw)) {
            return validateNumberBounds(name, raw, bounds);
        }
        return { Valid: false, ErrorMessage: `Parameter '${name}' must be a finite number.` };
    }
    if (typeof raw === 'string') {
        const trimmed = raw.trim();
        if (trimmed.length === 0) {
            return { Valid: true, Value: undefined };
        }
        if (!STRICT_FINITE_NUMBER_PATTERN.test(trimmed)) {
            return {
                Valid: false,
                ErrorMessage: `Parameter '${name}' must be a valid finite number (received non-numeric value).`,
            };
        }
        const parsed = Number(trimmed);
        if (Number.isFinite(parsed)) {
            return validateNumberBounds(name, parsed, bounds);
        }
        return { Valid: false, ErrorMessage: `Parameter '${name}' must be a finite number.` };
    }
    return {
        Valid: false,
        ErrorMessage: `Parameter '${name}' must be a valid finite number.`,
    };
}

const MAX_STEWARD_CHANNEL_LENGTH = 56; // Bounds allowlisted channel slug (e.g. 'slack:#icf-canon-stewards') persisted in step outputs/telemetry
// Allowlists plain slugs ('telemetry-default') and provider:channel labels ('slack:#icf-canon-stewards')
// while rejecting dots, slashes, query params, URLs, and webhook paths even without a scheme (Opus R3-L5).
const STRICT_STEWARD_CHANNEL_SLUG_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,23}(?::#?[a-zA-Z0-9][a-zA-Z0-9_-]{0,31})?$/;
const URL_REDACTION_PATTERN = /\b(?:https?|wss?):\/\/\S+/gi;
const SECRET_PAIR_REDACTION_PATTERN =
    /\b(?:authorization\s*[:=]\s*(?:bearer|basic|token)\s+[^\s,;]+|(?:bearer|token|secret|api[_-]?key|password|passwd|authorization|webhook)\s*(?:[:=]\s*|\s+)[^\s,;]+)/gi;

const ALLOWLISTED_STEWARD_REASONS: ReadonlySet<CanonLearningCycleStewardReason> = new Set<CanonLearningCycleStewardReason>([
    'NewProposalsGenerated',
    'PendingHumanReview',
    'NonGraphPendingReview',
    'AIReviewBacklog',
    'ExpiredProvisional',
    'AutoPromotionErrors',
    'AttemptCapBacklog',
    'StageErrors',
]);

/**
 * Strictly allowlists channel slugs (rejecting URLs, host/path webhooks even without `https://`,
 * tokens, and special characters — Opus R3-L5 / Astra H8) and constructs the returned `Message`
 * strictly from validated counters, allowlisted reason codes, and the allowlisted channel slug.
 */
export function SanitizeStewardNotificationOutcome(
    raw: CanonLearningCycleStewardNotificationOutcome,
): CanonLearningCycleStewardNotificationOutcome {
    const trimmedChannel = String(raw.Channel ?? '').trim();
    const looksLikeUrlOrSecret =
        trimmedChannel.length === 0 ||
        trimmedChannel.includes('.') ||
        trimmedChannel.includes('/') ||
        trimmedChannel.includes('\\') ||
        trimmedChannel.includes('?') ||
        trimmedChannel.includes('=') ||
        trimmedChannel.includes('@') ||
        URL_REDACTION_PATTERN.test(trimmedChannel) ||
        SECRET_PAIR_REDACTION_PATTERN.test(trimmedChannel);
    // Reset stateful global regexes after test()
    URL_REDACTION_PATTERN.lastIndex = 0;
    SECRET_PAIR_REDACTION_PATTERN.lastIndex = 0;
    const cleanChannel =
        !looksLikeUrlOrSecret && STRICT_STEWARD_CHANNEL_SLUG_PATTERN.test(trimmedChannel)
            ? trimmedChannel.slice(0, MAX_STEWARD_CHANNEL_LENGTH)
            : 'custom';

    const cleanReasons: CanonLearningCycleStewardReason[] = [];
    if (Array.isArray(raw.Reasons)) {
        for (const r of raw.Reasons) {
            if (typeof r === 'string' && ALLOWLISTED_STEWARD_REASONS.has(r as CanonLearningCycleStewardReason)) {
                const typed = r as CanonLearningCycleStewardReason;
                if (!cleanReasons.includes(typed)) {
                    cleanReasons.push(typed);
                }
            }
        }
    }

    const pendingHumanReviewCount = Number.isFinite(Number(raw.PendingHumanReviewCount))
        ? Math.max(0, Math.floor(Number(raw.PendingHumanReviewCount)))
        : 0;
    const expiredProvisionalRaisedCount = Number.isFinite(Number(raw.ExpiredProvisionalRaisedCount))
        ? Math.max(0, Math.floor(Number(raw.ExpiredProvisionalRaisedCount)))
        : 0;
    const errorCount = Number.isFinite(Number(raw.ErrorCount))
        ? Math.max(0, Math.floor(Number(raw.ErrorCount)))
        : 0;
    const notified = Boolean(raw.Notified);
    const deterministicMessage =
        `Steward notification ${notified ? 'delivered' : 'recorded'} via '${cleanChannel}': ` +
        `${pendingHumanReviewCount} pending human review, ` +
        `${expiredProvisionalRaisedCount} expired provisional ratification(s), ` +
        `${errorCount} error(s) [reasons: ${cleanReasons.join(', ') || 'none'}].`;

    return {
        Notified: notified,
        Channel: cleanChannel,
        Reasons: cleanReasons,
        PendingHumanReviewCount: pendingHumanReviewCount,
        ExpiredProvisionalRaisedCount: expiredProvisionalRaisedCount,
        ErrorCount: errorCount,
        Message: deterministicMessage,
    };
}

/**
 * Combines an action-level `AbortSignal` (e.g. `ActionEngineServer` execution timeout) with a
 * workflow-scoped caller `AbortSignal` so BOTH timeout and caller cancellation propagate cleanly.
 */
export function CombineAbortSignals(
    primary?: AbortSignal,
    secondary?: AbortSignal,
): AbortSignal | undefined {
    if (!primary) return secondary;
    if (!secondary || primary === secondary) return primary;
    if (typeof AbortSignal.any === 'function') {
        return AbortSignal.any([primary, secondary]);
    }
    if (primary.aborted) return primary;
    if (secondary.aborted) return secondary;
    const controller = new AbortController();
    const onAbort = (): void => {
        primary.removeEventListener('abort', onAbort);
        secondary.removeEventListener('abort', onAbort);
        controller.abort();
    };
    primary.addEventListener('abort', onAbort, { once: true });
    secondary.addEventListener('abort', onAbort, { once: true });
    return controller.signal;
}

/** Generates a short random correlation ID for server-only diagnostic logs (H1). */
export function CreateSafeErrorCorrelationId(): string {
    return crypto.randomBytes(4).toString('hex').toUpperCase();
}

/**
 * Logs full error detail to server logs under a correlation ID and returns a guaranteed
 * privacy-safe operational message (never forwarding candidate titles, private note excerpts,
 * blind-sample details, or secret webhook URLs into persisted Action logs or Agent runs).
 */
export function LogAndSanitizeStepError(
    err: unknown,
    stageLabel: string,
    genericMessagePrefix: string,
): {
    readonly CorrelationId: string;
    readonly GovernanceCode?: CanonGovernanceError['Code'];
    readonly SafeMessage: string;
} {
    const corrId = CreateSafeErrorCorrelationId();
    const rawMsg = err instanceof Error ? err.message : String(err);
    LogError(`[ref:${corrId}] ${stageLabel} failed: ${rawMsg}`);
    if (err instanceof CanonGovernanceError) {
        return {
            CorrelationId: corrId,
            GovernanceCode: err.Code,
            SafeMessage: `${err.SafeMessage} (ref: ${corrId})`,
        };
    }
    return {
        CorrelationId: corrId,
        SafeMessage: `${genericMessagePrefix} (ref: ${corrId}). Check server logs for details.`,
    };
}

/** Maps a typed {@link CanonGovernanceError['Code']} to a hard-block workflow error code (M2 / Opus R11-M2). */
export function MapGovernanceErrorToWorkflowCode(
    code: CanonGovernanceError['Code'],
): CanonLearningCycleWorkflowErrorCode {
    switch (code) {
        case 'CANCELLED':
            return 'CANCELLED';
        case 'MODEL_SEPARATION_VIOLATION':
            return 'MODEL_SEPARATION_VIOLATION';
        case 'ACCESS_DENIED':
        case 'PROPOSER_SELF_REPLAY':
        case 'OUT_OF_SCOPE':
            return 'ACCESS_DENIED';
        case 'INVALID_CONFIGURATION':
        case 'PROVIDER_MODEL_BINDING_UNSUPPORTED':
            return 'INVALID_CONFIGURATION';
        case 'NOT_FOUND':
        case 'INVALID_PROPOSAL_STATE':
        default:
            return 'WORKFLOW_EXECUTION_FAILED';
    }
}
