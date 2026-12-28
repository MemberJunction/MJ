/**
 * @fileoverview Step 0 of `Agent Learning: Canon Cycle Workflow` — idempotent Memory Manager
 * extraction & consolidation coordination (`Agent Learning: Sync Agent Memory`).
 *
 * Bridges `MemoryManagerAgent` into the Canon learning pipeline cleanly without double-running
 * alongside `.memory-manager-job.json` (15-minute cron) and while strictly preserving all
 * canonical-note protection invariants (`IsCanonicalApprovedNote`, `ExcludeCanonicalApprovedNotes`,
 * `Provisional`/`Pending` status routing, and `RetireAgentNoteAsync` inside `MemoryManagerAgent`).
 *
 * @module @memberjunction/core-actions
 */

import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { AIEngine } from '@memberjunction/aiengine';
import type { ExecuteAgentParams, MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';
import {
    AGENT_LEARNING_CYCLE_ACTION_NAMES,
    AgentRunner,
    GetActiveCanonLearningCycleWorkflowScope,
    IsAgentMemoryEligible,
    MatchActiveCanonLearningCycleWorkflowScope,
    UNSEEDED_AGENT_LEARNING_CYCLE_SCOPE_ID,
    type CanonLearningCycleWorkflowErrorCode,
    type CanonLearningCycleWorkflowScopeFrame,
} from '@memberjunction/ai-agents';
import {
    AgentExecutionContext,
    RunView,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import type { MJAIAgentRunEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
    CheckCrossUserScopeAuthorization,
    CheckMemorySyncAuthorization,
    CombineAbortSignals,
    IsOwnerOrSystemAdmin,
    LogAndSanitizeStepError,
    MapGovernanceErrorToWorkflowCode,
    ParseStrictOptionalNumber,
    ResolveSystemExecutionUser,
} from './canon-learning-auth.helpers';
import {
    GetGraphActionBoolean,
    GetGraphActionParam,
    GetGraphActionString,
    SetGraphActionOutput,
} from './graph-action-params';

const MEMORY_MANAGER_AGENT_NAME = 'Memory Manager';
const AGENT_RUNS_ENTITY = 'MJ: AI Agent Runs';
const DEFAULT_MEMORY_SYNC_COOLDOWN_MINUTES = 10; // Prevents overlap with 15-minute .memory-manager-job.json cron
const DEFAULT_MEMORY_SYNC_WAIT_MAX_MS = 30_000; // Bounded wait when external Memory Manager run is already in progress
const MEMORY_SYNC_WAIT_POLL_INTERVAL_MS = 2_000; // Polling interval during bounded wait for external in-flight run
const STALE_RUNNING_CUTOFF_MINUTES = 60; // Ignore abandoned 'Running' records older than 60 minutes
const MILLISECONDS_PER_MINUTE = 60_000; // Converts minutes to milliseconds

/** Result returned by {@link AgentLearningSyncMemoryAction.RunMemoryManagerAgent}. */
export interface MemoryManagerSyncExecutionResult {
    readonly Success: boolean;
    readonly AgentRunID: string | null;
    readonly ErrorMessage?: string;
}

interface CoalescedMemorySyncOutcome {
    readonly Skipped: boolean;
    readonly SkipReason?: string;
    readonly RunResult?: MemoryManagerSyncExecutionResult;
}

interface SharedMemorySyncFlight {
    readonly Promise: Promise<CoalescedMemorySyncOutcome>;
    readonly Controller: AbortController;
    ActiveCallers: number;
}

/**
 * Process-local single-flight coalescing registry keyed by `(database connection string OR
 * provider identity token, normalized Memory Manager AgentID)` so per-request MJAPI providers
 * sharing one database coalesce onto a single Memory Manager run, while isolated mock providers
 * stay separate (Opus R3-M1 / Astra R3-M3). Tracks active callers so aborting ALL callers
 * aborts the shared run cleanly.
 */
const inFlightMemorySyncRegistryByDbKey = new Map<string, SharedMemorySyncFlight>();
const providerFallbackIds = new WeakMap<IMetadataProvider, number>();
let nextProviderFallbackId = 1;

function resolveProviderCoalesceKey(provider: IMetadataProvider, agentId: string): string {
    const connStr = (provider as { InstanceConnectionString?: string | null }).InstanceConnectionString?.trim();
    const dbIdentity =
        connStr && connStr.length > 0
            ? `conn:${connStr}`
            : (() => {
                  let id = providerFallbackIds.get(provider);
                  if (!id) {
                      id = nextProviderFallbackId++;
                      providerFallbackIds.set(provider, id);
                  }
                  return `prov:${id}`;
              })();
    return `${dbIdentity}::${agentId.trim().toLowerCase()}`;
}

type AwaitFlightRaceResult =
    | { readonly Kind: 'Settled'; readonly Outcome: CoalescedMemorySyncOutcome }
    | { readonly Kind: 'Aborted' }
    | { readonly Kind: 'TimedOut' };

/**
 * Races an in-flight shared promise against a caller's own `AbortSignal` and bounded wait.
 * When `allowZeroWaitTimeout` is true and `waitMaxMs <= 0`, returns `TimedOut` immediately
 * (Astra R3-M3). Decrements the flight's active-caller count on abort and aborts the shared
 * `AbortController` when the LAST active caller cancels (Opus R3-M1).
 */
async function awaitInFlightWithCancellationAndTimeout(
    flight: SharedMemorySyncFlight,
    waitMaxMs: number,
    allowZeroWaitTimeout: boolean,
    abortSignal?: AbortSignal,
): Promise<AwaitFlightRaceResult> {
    if (abortSignal?.aborted) {
        return { Kind: 'Aborted' };
    }
    if (allowZeroWaitTimeout && waitMaxMs <= 0) {
        return { Kind: 'TimedOut' };
    }
    flight.ActiveCallers++;
    let released = false;
    const releaseCaller = (wasAbort: boolean): void => {
        if (released) return;
        released = true;
        flight.ActiveCallers = Math.max(0, flight.ActiveCallers - 1);
        if (wasAbort && flight.ActiveCallers === 0 && !flight.Controller.signal.aborted) {
            flight.Controller.abort();
        }
    };
    return new Promise<AwaitFlightRaceResult>((resolve, reject) => {
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const cleanup = (): void => {
            if (timer !== null) {
                clearTimeout(timer);
                timer = null;
            }
            abortSignal?.removeEventListener('abort', onAbort);
        };
        const onAbort = (): void => {
            if (settled) return;
            settled = true;
            cleanup();
            releaseCaller(true);
            resolve({ Kind: 'Aborted' });
        };
        abortSignal?.addEventListener('abort', onAbort, { once: true });
        if (waitMaxMs > 0) {
            timer = setTimeout(() => {
                if (settled) return;
                settled = true;
                cleanup();
                releaseCaller(false);
                resolve({ Kind: 'TimedOut' });
            }, waitMaxMs);
        }
        flight.Promise.then(
            (outcome) => {
                if (settled) return;
                settled = true;
                cleanup();
                releaseCaller(false);
                resolve({ Kind: 'Settled', Outcome: outcome });
            },
            (err: unknown) => {
                if (settled) return;
                settled = true;
                cleanup();
                releaseCaller(false);
                reject(err);
            },
        );
    });
}

function hasExplicitParam(params: RunActionParams, name: string): boolean {
    const raw = GetGraphActionParam(params, name);
    if (raw === undefined || raw === null) {
        return false;
    }
    return typeof raw === 'string' ? raw.trim().length > 0 : true;
}

function resolveMatchingScope(user: UserInfo): CanonLearningCycleWorkflowScopeFrame | null {
    const activeScope = GetActiveCanonLearningCycleWorkflowScope();
    if (!activeScope || !UUIDsEqual(activeScope.UserID, user.ID)) {
        return null;
    }
    if (UUIDsEqual(activeScope.WorkflowAgentID, UNSEEDED_AGENT_LEARNING_CYCLE_SCOPE_ID)) {
        return activeScope;
    }
    const currentAgentId = AgentExecutionContext.Instance.GetCurrent()?.AgentID ?? null;
    return MatchActiveCanonLearningCycleWorkflowScope({
        AgentID: currentAgentId,
        UserID: user.ID,
    });
}

/**
 * Step 0 of `Agent Learning: Canon Cycle Workflow`: coordinates Memory Manager extraction &
 * consolidation ahead of Dreaming with idempotent in-flight/cooldown guards, `$0` fresh-install
 * no-op handling, `DryRun` write-suppression, and canonical-note protection.
 *
 * Subclass and register at priority 2 to customize pre-dreaming memory coordination.
 */
@RegisterClass(BaseAction, AGENT_LEARNING_CYCLE_ACTION_NAMES.SyncAgentMemory)
export class AgentLearningSyncMemoryAction extends BaseAction {
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const user = params.ContextUser;
        const provider = params.Provider ?? user?.OwningProvider;
        if (!user || !provider) {
            return {
                Success: false,
                ResultCode: 'MISSING_CONTEXT',
                Message: `${AGENT_LEARNING_CYCLE_ACTION_NAMES.SyncAgentMemory} requires an authenticated ContextUser with an OwningProvider.`,
            };
        }
        const scope = resolveMatchingScope(user);
        const abortSignal = CombineAbortSignals(params.AbortSignal, scope?.AbortSignal);

        if (abortSignal?.aborted) {
            return this.blockStep0(params, scope, 'CANCELLED', 'Memory synchronization stage cancelled by AbortSignal.');
        }

        const scopedUserId = GetGraphActionString(params, 'UserID') ?? null;
        const requestForUserId = GetGraphActionString(params, 'RequestForUserID') ?? null;
        const userScopeDenial =
            CheckCrossUserScopeAuthorization(scopedUserId, 'UserID', user) ??
            CheckCrossUserScopeAuthorization(requestForUserId, 'RequestForUserID', user);
        if (userScopeDenial) {
            return this.blockStep0(params, scope, 'ACCESS_DENIED', userScopeDenial);
        }

        const effectiveDryRun = scope?.Flags.DryRun === true || GetGraphActionBoolean(params, 'DryRun', false);
        if (effectiveDryRun) {
            return this.skipStep0(
                params,
                scope,
                'Memory synchronization skipped during DryRun (no durable writes permitted).',
            );
        }

        // M6: When invoked inside a workflow scope, caller-disabled RunMemoryConsolidation is an
        // immutable upper bound that a cloned/custom Flow cannot override.
        const runMemoryConsolidation =
            scope !== null && scope.Flags.RunMemoryConsolidation === false
                ? false
                : hasExplicitParam(params, 'RunMemoryConsolidation')
                  ? GetGraphActionBoolean(params, 'RunMemoryConsolidation', true)
                  : scope?.Flags.RunMemoryConsolidation ?? true;
        if (!runMemoryConsolidation) {
            return this.skipStep0(params, scope, 'Memory synchronization skipped (RunMemoryConsolidation = false).');
        }

        const parsedCooldown = ParseStrictOptionalNumber(params, 'MemorySyncCooldownMinutes', { Min: 0 });
        if (!parsedCooldown.Valid) {
            return this.blockStep0(params, scope, 'INVALID_CONFIGURATION', parsedCooldown.ErrorMessage);
        }
        const parsedWaitMaxMs = ParseStrictOptionalNumber(params, 'MemorySyncWaitMaxMs', { Min: 0, Integer: true });
        if (!parsedWaitMaxMs.Valid) {
            return this.blockStep0(params, scope, 'INVALID_CONFIGURATION', parsedWaitMaxMs.ErrorMessage);
        }

        // R2-H2 & Opus LOW-3: Org-wide Memory Manager synchronization spans all users' conversations
        // and runs. Check Owner/Admin BEFORE MJ: AI Agent Notes Create permission so non-admin callers
        // cleanly take the documented $0 skip without hitting an ACCESS_DENIED block.
        if (!IsOwnerOrSystemAdmin(user)) {
            return this.skipStep0(
                params,
                scope,
                'Org-wide Memory Manager synchronization requires Owner or Administrator privileges ($0 skip).',
            );
        }

        const authDenial = CheckMemorySyncAuthorization(user, provider);
        if (authDenial) {
            return this.blockStep0(params, scope, 'ACCESS_DENIED', authDenial);
        }

        try {
            const cooldownMinutes = Math.max(
                0,
                Math.floor(parsedCooldown.Value ?? DEFAULT_MEMORY_SYNC_COOLDOWN_MINUTES),
            );
            const waitMaxMs = Math.max(0, Math.floor(parsedWaitMaxMs.Value ?? DEFAULT_MEMORY_SYNC_WAIT_MAX_MS));
            return await this.coordinateMemoryManager(
                params,
                scope,
                user,
                provider,
                cooldownMinutes,
                waitMaxMs,
                abortSignal,
            );
        } catch (err: unknown) {
            if (abortSignal?.aborted) {
                return this.blockStep0(params, scope, 'CANCELLED', 'Memory synchronization stage cancelled by AbortSignal.');
            }
            const sanitized = LogAndSanitizeStepError(
                err,
                'AgentLearningSyncMemoryAction',
                'Memory synchronization stage encountered a runtime error',
            );
            if (sanitized.GovernanceCode) {
                return this.blockStep0(
                    params,
                    scope,
                    MapGovernanceErrorToWorkflowCode(sanitized.GovernanceCode),
                    sanitized.SafeMessage,
                );
            }
            return this.failRecoverableStep0(params, scope, sanitized.SafeMessage);
        }
    }

    /** Overrideable hook resolving the active `'Memory Manager'` agent and checking memory-enabled agents. */
    protected async ResolveActiveMemoryManager(
        contextUser: UserInfo,
        provider: IMetadataProvider,
        excludeAgentId?: string | null,
    ): Promise<{ readonly Agent: MJAIAgentEntityExtended | null; readonly HasMemoryEnabledAgents: boolean }> {
        if (!AIEngine.Instance.Loaded) {
            await AIEngine.Instance.Config(false, contextUser, provider);
        }
        const agents = (AIEngine.Instance.Agents ?? []) as MJAIAgentEntityExtended[];
        const memoryAgent =
            agents.find(
                (a) =>
                    (a.Name ?? '').trim().toLowerCase() === MEMORY_MANAGER_AGENT_NAME.toLowerCase() &&
                    (a.Status ?? '').trim().toLowerCase() === 'active',
            ) ?? null;
        const hasMemoryEnabledAgents = agents.some((a) =>
            IsAgentMemoryEligible(a, {
                ExcludeAgentIDs: [memoryAgent?.ID, excludeAgentId],
                ExcludeSystemLearningAgents: true,
            }),
        );
        return { Agent: memoryAgent, HasMemoryEnabledAgents: hasMemoryEnabledAgents };
    }

    /**
     * Overrideable idempotency check preventing overlap or duplicate extraction when
     * `.memory-manager-job.json` (15-min cron) is already running or finished within the cooldown
     * window. Runs two targeted queries (fresh `'Running'` ignoring stale >60m rows, and latest
     * `'Completed'` for cooldown) under the System User so RLS never blinds org-wide run detection.
     */
    protected async CheckRecentOrActiveMemoryManagerRun(
        memoryAgentId: string,
        cooldownMinutes: number,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<{ readonly Skip: boolean; readonly InFlightExternal?: boolean; readonly Reason?: string }> {
        const rv = RunView.FromMetadataProvider(provider);
        const escapedId = EscapeSQLString(memoryAgentId);
        const [runningRes, completedRes] = await rv.RunViews<
            Pick<MJAIAgentRunEntity, 'ID' | 'Status' | 'StartedAt' | 'CompletedAt'>
        >(
            [
                {
                    EntityName: AGENT_RUNS_ENTITY,
                    Fields: ['ID', 'Status', 'StartedAt', 'CompletedAt'],
                    ExtraFilter: `[AgentID] = '${escapedId}' AND [Status] = 'Running'`,
                    OrderBy: '[StartedAt] DESC',
                    MaxRows: 5,
                    ResultType: 'simple',
                },
                {
                    EntityName: AGENT_RUNS_ENTITY,
                    Fields: ['ID', 'Status', 'StartedAt', 'CompletedAt'],
                    ExtraFilter: `[AgentID] = '${escapedId}' AND [Status] = 'Completed'`,
                    OrderBy: '[CompletedAt] DESC',
                    MaxRows: 1,
                    ResultType: 'simple',
                },
            ],
            contextUser,
        );
        if (!runningRes?.Success) {
            throw new Error(
                `AgentLearningSyncMemoryAction: failed checking active '${MEMORY_MANAGER_AGENT_NAME}' runs: ${runningRes?.ErrorMessage ?? 'unknown error'}`,
            );
        }
        if (!completedRes?.Success) {
            throw new Error(
                `AgentLearningSyncMemoryAction: failed checking completed '${MEMORY_MANAGER_AGENT_NAME}' runs: ${completedRes?.ErrorMessage ?? 'unknown error'}`,
            );
        }

        const staleCutoffMs = Date.now() - STALE_RUNNING_CUTOFF_MINUTES * MILLISECONDS_PER_MINUTE;
        const activeFreshRun = (runningRes.Results ?? []).find((r) => {
            if ((r.Status ?? '').trim().toLowerCase() !== 'running') {
                return false;
            }
            if (!r.StartedAt) {
                return true;
            }
            const startedMs = new Date(r.StartedAt).getTime();
            return !Number.isFinite(startedMs) || startedMs >= staleCutoffMs;
        });
        if (activeFreshRun) {
            return {
                Skip: true,
                InFlightExternal: true,
                Reason: 'Memory Manager run is already in progress ($0 idempotent skip).',
            };
        }

        if (cooldownMinutes > 0) {
            const cutoffMs = Date.now() - cooldownMinutes * MILLISECONDS_PER_MINUTE;
            const latestCompleted = (completedRes.Results ?? [])[0];
            if (latestCompleted && (latestCompleted.Status ?? '').trim().toLowerCase() === 'completed') {
                const ts = latestCompleted.CompletedAt ?? latestCompleted.StartedAt;
                if (ts) {
                    const ms = new Date(ts).getTime();
                    if (Number.isFinite(ms) && ms >= cutoffMs) {
                        return {
                            Skip: true,
                            Reason: `Memory Manager already completed within the ${cooldownMinutes}-minute cooldown window ($0 idempotent skip).`,
                        };
                    }
                }
            }
        }
        return { Skip: false };
    }

    /**
     * Overrideable bounded wait invoked when an external Memory Manager run (e.g. from the 15-min
     * cron) is currently `'Running'`, allowing freshly extracted notes to settle before Dreaming.
     */
    protected async WaitForInFlightMemoryManagerRun(
        memoryAgentId: string,
        waitMaxMs: number,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        abortSignal?: AbortSignal,
    ): Promise<boolean> {
        if (waitMaxMs <= 0) {
            return false;
        }
        const deadline = Date.now() + waitMaxMs;
        while (Date.now() < deadline) {
            if (abortSignal?.aborted) {
                return false;
            }
            const sleepMs = Math.min(MEMORY_SYNC_WAIT_POLL_INTERVAL_MS, Math.max(1, deadline - Date.now()));
            await new Promise<void>((resolve) => {
                if (abortSignal?.aborted) {
                    resolve();
                    return;
                }
                const onAbort = (): void => {
                    clearTimeout(timer);
                    resolve();
                };
                const timer = setTimeout(() => {
                    abortSignal?.removeEventListener('abort', onAbort);
                    resolve();
                }, sleepMs);
                abortSignal?.addEventListener('abort', onAbort, { once: true });
            });
            if (abortSignal?.aborted) {
                return false;
            }
            const check = await this.CheckRecentOrActiveMemoryManagerRun(memoryAgentId, 0, contextUser, provider);
            if (!check.InFlightExternal) {
                return true;
            }
        }
        return false;
    }

    /**
     * Overrideable hook invoking `MemoryManagerAgent` via `AgentRunner`, preserving all compiled
     * canonical-note protection invariants (`IsCanonicalApprovedNote`, `ExcludeCanonicalApprovedNotes`,
     * `Provisional`/`Pending` routing, and `WithExtractionWriteLock`).
     */
    protected async RunMemoryManagerAgent(
        memoryAgent: MJAIAgentEntityExtended,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        abortSignal?: AbortSignal,
    ): Promise<MemoryManagerSyncExecutionResult> {
        const runner = new AgentRunner(provider);
        const executeParams: ExecuteAgentParams<Record<string, unknown>> = {
            agent: memoryAgent,
            contextUser,
            provider,
            conversationMessages: [
                {
                    role: 'user',
                    content: 'Extract and consolidate recent agent memory notes and examples prior to Canon learning cycle.',
                },
            ],
            disableDataPreloading: true,
            cancellationToken: abortSignal,
        };
        const result = await runner.RunAgent(executeParams);
        return {
            Success: Boolean(result.success),
            AgentRunID: result.agentRun?.ID ?? null,
            ErrorMessage: result.errorMessage,
        };
    }

    private async coordinateMemoryManager(
        params: RunActionParams,
        scope: CanonLearningCycleWorkflowScopeFrame | null,
        user: UserInfo,
        provider: IMetadataProvider,
        cooldownMinutes: number,
        waitMaxMs: number,
        abortSignal?: AbortSignal,
    ): Promise<ActionResultSimple> {
        const systemUser = await ResolveSystemExecutionUser(user, provider);
        if (!systemUser) {
            return this.skipStep0(
                params,
                scope,
                'Memory Manager synchronization skipped: System User principal could not be resolved ($0 no-op).',
            );
        }
        const resolved = await this.ResolveActiveMemoryManager(systemUser, provider, scope?.WorkflowAgentID ?? null);
        if (!resolved.Agent) {
            return this.skipStep0(
                params,
                scope,
                'Memory Manager agent is not active or not seeded ($0 no-op).',
            );
        }
        if (!resolved.HasMemoryEnabledAgents) {
            return this.skipStep0(
                params,
                scope,
                'No active agents have effective InjectNotes or InjectExamples enabled ($0 no-op).',
            );
        }

        // Opus R3-M1 / Astra R3-M3: Database-keyed atomic single-flight coalescing across per-request
        // MJAPI providers, explicit zero-wait handling for joiners, and shared abort when ALL callers cancel.
        const lockKey = resolveProviderCoalesceKey(provider, resolved.Agent.ID);
        const existingInFlight = inFlightMemorySyncRegistryByDbKey.get(lockKey);
        if (existingInFlight) {
            const race = await awaitInFlightWithCancellationAndTimeout(existingInFlight, waitMaxMs, true, abortSignal);
            if (race.Kind === 'Aborted') {
                return this.blockStep0(params, scope, 'CANCELLED', 'Memory synchronization stage cancelled by AbortSignal.');
            }
            if (race.Kind === 'TimedOut') {
                return this.skipStep0(
                    params,
                    scope,
                    'In-flight Memory Manager synchronization still in progress after bounded wait ($0 coalesced skip).',
                );
            }
            const joined = race.Outcome;
            if (joined.Skipped) {
                return this.skipStep0(
                    params,
                    scope,
                    joined.SkipReason ?? 'Joined concurrent Memory Manager synchronization ($0 coalesced skip).',
                );
            }
            if (joined.RunResult && !joined.RunResult.Success) {
                const sanitized = LogAndSanitizeStepError(
                    new Error(joined.RunResult.ErrorMessage ?? 'Joined Memory Manager run returned failure.'),
                    'AgentLearningSyncMemoryAction.JoinedRunMemoryManagerAgent',
                    'Joined Memory Manager synchronization did not complete cleanly',
                );
                return this.failRecoverableStep0(params, scope, sanitized.SafeMessage, joined.RunResult.AgentRunID);
            }
            return this.skipStep0(
                params,
                scope,
                joined.RunResult?.AgentRunID
                    ? `Joined in-flight Memory Manager synchronization (run '${joined.RunResult.AgentRunID}', $0 coalesced skip).`
                    : 'Joined in-flight Memory Manager synchronization ($0 coalesced skip).',
            );
        }

        const sharedController = new AbortController();
        const flightPromise = this.executeSingleFlightMemorySync(
            resolved.Agent,
            cooldownMinutes,
            waitMaxMs,
            systemUser,
            provider,
            sharedController.signal,
        );
        const sharedFlight: SharedMemorySyncFlight = {
            Promise: flightPromise,
            Controller: sharedController,
            ActiveCallers: 0,
        };
        inFlightMemorySyncRegistryByDbKey.set(lockKey, sharedFlight);
        void flightPromise
            .finally(() => {
                if (inFlightMemorySyncRegistryByDbKey.get(lockKey) === sharedFlight) {
                    inFlightMemorySyncRegistryByDbKey.delete(lockKey);
                }
            })
            .catch(() => undefined);

        const initiatorRace = await awaitInFlightWithCancellationAndTimeout(sharedFlight, 0, false, abortSignal);
        if (initiatorRace.Kind === 'Aborted') {
            return this.blockStep0(params, scope, 'CANCELLED', 'Memory synchronization stage cancelled by AbortSignal.');
        }
        const outcome = initiatorRace.Kind === 'Settled' ? initiatorRace.Outcome : { Skipped: true };

        if (abortSignal?.aborted) {
            return this.blockStep0(params, scope, 'CANCELLED', 'Memory synchronization stage cancelled by AbortSignal.');
        }
        if (outcome.Skipped) {
            return this.skipStep0(
                params,
                scope,
                outcome.SkipReason ?? 'Memory Manager recently synced ($0 no-op).',
            );
        }

        const runResult = outcome.RunResult!;
        if (!runResult.Success) {
            const sanitized = LogAndSanitizeStepError(
                new Error(runResult.ErrorMessage ?? 'Memory Manager run returned failure.'),
                'AgentLearningSyncMemoryAction.RunMemoryManagerAgent',
                'Memory Manager synchronization did not complete cleanly',
            );
            return this.failRecoverableStep0(params, scope, sanitized.SafeMessage, runResult.AgentRunID);
        }

        if (scope) {
            scope.State.MemoryExecuted = true;
            scope.State.MemorySkipped = false;
            scope.State.MemoryManagerRunID = runResult.AgentRunID;
        }
        this.writeMemoryOutputs(params, {
            MemoryCompleted: true,
            MemoryBlocked: false,
            MemoryPartialFailure: false,
            MemoryExecuted: true,
            MemorySkipped: false,
            MemoryManagerRunID: runResult.AgentRunID,
        });
        return {
            Success: true,
            ResultCode: 'SUCCESS',
            Message: runResult.AgentRunID
                ? `Memory Manager synchronization completed (run '${runResult.AgentRunID}').`
                : 'Memory Manager synchronization completed.',
        };
    }

    private async executeSingleFlightMemorySync(
        memoryAgent: MJAIAgentEntityExtended,
        cooldownMinutes: number,
        waitMaxMs: number,
        systemUser: UserInfo,
        provider: IMetadataProvider,
        abortSignal?: AbortSignal,
    ): Promise<CoalescedMemorySyncOutcome> {
        const recentCheck = await this.CheckRecentOrActiveMemoryManagerRun(
            memoryAgent.ID,
            cooldownMinutes,
            systemUser,
            provider,
        );
        if (recentCheck.Skip) {
            if (recentCheck.InFlightExternal && waitMaxMs > 0 && !abortSignal?.aborted) {
                const finished = await this.WaitForInFlightMemoryManagerRun(
                    memoryAgent.ID,
                    waitMaxMs,
                    systemUser,
                    provider,
                    abortSignal,
                );
                return {
                    Skipped: true,
                    SkipReason: finished
                        ? 'Waited for in-flight Memory Manager run to complete before Dreaming ($0 idempotent skip).'
                        : 'External Memory Manager run still in progress after bounded wait ($0 idempotent skip).',
                };
            }
            return {
                Skipped: true,
                SkipReason: recentCheck.Reason ?? 'Memory Manager recently synced ($0 no-op).',
            };
        }

        const runResult = await this.RunMemoryManagerAgent(memoryAgent, systemUser, provider, abortSignal);
        return { Skipped: false, RunResult: runResult };
    }

    private skipStep0(
        params: RunActionParams,
        scope: CanonLearningCycleWorkflowScopeFrame | null,
        message: string,
    ): ActionResultSimple {
        if (scope) {
            scope.State.MemoryExecuted = false;
            scope.State.MemorySkipped = true;
            scope.State.MemoryManagerRunID = null;
        }
        this.writeMemoryOutputs(params, {
            MemoryCompleted: true,
            MemoryBlocked: false,
            MemoryPartialFailure: false,
            MemoryExecuted: false,
            MemorySkipped: true,
            MemoryManagerRunID: null,
        });
        return { Success: true, ResultCode: 'SKIPPED', Message: message };
    }

    private blockStep0(
        params: RunActionParams,
        scope: CanonLearningCycleWorkflowScopeFrame | null,
        code: CanonLearningCycleWorkflowErrorCode,
        message: string,
    ): ActionResultSimple {
        this.writeMemoryOutputs(params, {
            MemoryCompleted: false,
            MemoryBlocked: true,
            MemoryPartialFailure: false,
            MemoryExecuted: false,
            MemorySkipped: false,
            MemoryManagerRunID: null,
        });
        if (scope) {
            scope.State.Step0Blocked = true;
            scope.State.Step0ErrorCode = code;
            scope.State.Step0ErrorMessage = message;
        }
        return {
            Success: false,
            ResultCode: code === 'WORKFLOW_EXECUTION_FAILED' ? 'ERROR' : code,
            Message: message,
        };
    }

    private failRecoverableStep0(
        params: RunActionParams,
        scope: CanonLearningCycleWorkflowScopeFrame | null,
        message: string,
        runId: string | null = null,
    ): ActionResultSimple {
        this.writeMemoryOutputs(params, {
            MemoryCompleted: false,
            MemoryBlocked: false,
            MemoryPartialFailure: true,
            MemoryExecuted: false,
            MemorySkipped: false,
            MemoryManagerRunID: runId,
        });
        if (scope) {
            scope.State.MemoryManagerRunID = runId;
            scope.State.Step0ErrorCode = 'PARTIAL_FAILURE';
            scope.State.Step0ErrorMessage = message;
        }
        return { Success: false, ResultCode: 'ERROR', Message: message };
    }

    private writeMemoryOutputs(
        params: RunActionParams,
        outputs: {
            readonly MemoryCompleted: boolean;
            readonly MemoryBlocked: boolean;
            readonly MemoryPartialFailure: boolean;
            readonly MemoryExecuted: boolean;
            readonly MemorySkipped: boolean;
            readonly MemoryManagerRunID: string | null;
        },
    ): void {
        SetGraphActionOutput(params, 'MemoryCompleted', outputs.MemoryCompleted);
        SetGraphActionOutput(params, 'MemoryBlocked', outputs.MemoryBlocked);
        SetGraphActionOutput(params, 'MemoryPartialFailure', outputs.MemoryPartialFailure);
        SetGraphActionOutput(params, 'MemoryExecuted', outputs.MemoryExecuted);
        SetGraphActionOutput(params, 'MemorySkipped', outputs.MemorySkipped);
        SetGraphActionOutput(params, 'MemoryManagerRunID', outputs.MemoryManagerRunID ?? '');
    }
}
