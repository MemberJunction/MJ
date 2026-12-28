/**
 * @fileoverview Server-side `AsyncLocalStorage` workflow execution scope for the
 * Agent Learning Canon Cycle Flow workflow.
 *
 * Guarantees two core invariants:
 * 1. **Zero blind-sample / content leakage (Decision A50):** Full dreaming candidate claims,
 *    batch review items, autonomy suggestions, and replay details stay strictly inside this
 *    in-memory per-run scope frame and are never serialized into `MJ: AI Agent Runs`,
 *    `MJ: AI Agent Run Steps`, or `MJ: Action Execution Logs`.
 * 2. **In-process run binding:** `DefaultCanonLearningCycleWorkflowRunner` binds a frozen
 *    `AsyncLocalStorage` frame to `(UserID, WorkflowAgentID, Flags)` so user/LLM/GraphQL inputs
 *    cannot serialize or tamper with per-run state, and custom Flows cannot bypass `DryRun`,
 *    Decision A64 defaults, or prior-stage hard blocks by omitting mappings.
 *    (Server-internal helper exported across workspace packages for CoreActions coordination.)
 *
 * @module @memberjunction/ai-agents
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import type { IMetadataProvider } from '@memberjunction/core';
import { GetGlobalObjectStore, UUIDsEqual } from '@memberjunction/global';
import type {
    CanonLearningCycleTriggerSource,
    CanonLearningCycleWorkflowRuntimeState,
    NormalizedCanonLearningCycleFlags,
} from './CanonLearningCycleWorkflowTypes';

/** Canonical registered action names for the Agent Learning Canon Cycle workflow. */
export const AGENT_LEARNING_CYCLE_ACTION_NAMES = {
    SyncAgentMemory: 'Agent Learning: Sync Agent Memory',
    RunDreamingStage: 'Agent Learning: Run Dreaming Stage',
    VerifyAndReviewProposals: 'Agent Learning: Verify and Review Proposals',
    ProcessProvisionalExpiry: 'Agent Learning: Process Provisional Expiry',
    FinalizeLearningCycle: 'Agent Learning: Finalize Learning Cycle',
    NotifyStewardQueue: 'Agent Learning: Notify Steward Queue',
    RunAgentLearningCycle: 'Run Agent Learning Cycle',
} as const;

/** Sentinel workflow agent ID used when running registered steps in unseeded fallback mode. */
export const UNSEEDED_AGENT_LEARNING_CYCLE_SCOPE_ID = '00000000-0000-0000-0000-00000000C202';

/** Frozen caller-authorized target parameters captured at workflow entry so custom Flows cannot escalate mutation targets (Astra M6). */
export interface CanonLearningCycleAuthorizedTargets {
    readonly AgentID: string | null;
    readonly AgentName: string | null;
    readonly CompanyID: string | null;
    readonly UserID: string | null;
    readonly RequestForUserID: string | null;
    readonly GraphName: string | null;
    readonly ProposalID: string | null;
    readonly ResetProposalID: string | null;
}

/** Per-run in-process scope frame bound to a single authorized `(UserID, WorkflowAgentID, Flags)` run. */
export interface CanonLearningCycleWorkflowScopeFrame {
    readonly UserID: string;
    readonly WorkflowAgentID: string;
    readonly TriggerSource: CanonLearningCycleTriggerSource;
    readonly Flags: NormalizedCanonLearningCycleFlags;
    /** Immutable caller/host USD cap initialized BEFORE entering the Flow (undefined only for uncapped on-demand runs). */
    readonly CallerBudgetCapUSD?: number;
    /** Immutable caller-supplied mutation/scope targets preventing custom Flows from retargeting resets or scopes. */
    readonly AuthorizedTargets: CanonLearningCycleAuthorizedTargets;
    readonly Provider: IMetadataProvider;
    readonly AbortSignal?: AbortSignal;
    readonly State: CanonLearningCycleWorkflowRuntimeState;
}

const LEARNING_CYCLE_WORKFLOW_SCOPE_ALS_KEY = '__MJ_CANON_LEARNING_CYCLE_WORKFLOW_SCOPE_ALS__';

function getLearningCycleWorkflowScopeStorage(): AsyncLocalStorage<CanonLearningCycleWorkflowScopeFrame> {
    const store = GetGlobalObjectStore();
    if (store) {
        const existing = store[LEARNING_CYCLE_WORKFLOW_SCOPE_ALS_KEY];
        if (existing instanceof AsyncLocalStorage) {
            return existing as AsyncLocalStorage<CanonLearningCycleWorkflowScopeFrame>;
        }
        const created = new AsyncLocalStorage<CanonLearningCycleWorkflowScopeFrame>();
        store[LEARNING_CYCLE_WORKFLOW_SCOPE_ALS_KEY] = created;
        return created;
    }
    return new AsyncLocalStorage<CanonLearningCycleWorkflowScopeFrame>();
}

/**
 * Execute `work` inside a frozen per-run {@link CanonLearningCycleWorkflowScopeFrame}.
 */
export function RunInCanonLearningCycleWorkflowScope<T>(
    frame: CanonLearningCycleWorkflowScopeFrame,
    work: () => T,
): T {
    const frozen: CanonLearningCycleWorkflowScopeFrame = Object.freeze({ ...frame });
    return getLearningCycleWorkflowScopeStorage().run(frozen, work);
}

/** Returns the active {@link CanonLearningCycleWorkflowScopeFrame}, or `null` when outside a workflow run. */
export function GetActiveCanonLearningCycleWorkflowScope(): CanonLearningCycleWorkflowScopeFrame | null {
    return getLearningCycleWorkflowScopeStorage().getStore() ?? null;
}

/**
 * Returns the active {@link CanonLearningCycleWorkflowScopeFrame} ONLY when the executing
 * `(AgentID, UserID)` matches the active workflow run.
 */
export function MatchActiveCanonLearningCycleWorkflowScope(params: {
    readonly AgentID?: string | null;
    readonly UserID?: string | null;
}): CanonLearningCycleWorkflowScopeFrame | null {
    const scope = GetActiveCanonLearningCycleWorkflowScope();
    if (!scope) {
        return null;
    }
    if (!params.UserID || !UUIDsEqual(scope.UserID, params.UserID)) {
        return null;
    }
    if (!params.AgentID || !UUIDsEqual(scope.WorkflowAgentID, params.AgentID)) {
        return null;
    }
    return scope;
}
