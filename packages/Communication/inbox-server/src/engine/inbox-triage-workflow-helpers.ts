import { EscapeSQLString, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { ActionEngineBase, type MJActionEntityExtended } from '@memberjunction/actions-base';
import { ActionEngineServer, RunAsActionRoot } from '@memberjunction/actions';
import {
  EnsureProviderScopedActionCatalog,
  GetProviderScopedActions,
  IsEngineBoundToProvider,
} from '@memberjunction/ai-agents';
import {
  DEFAULT_INBOX_USER_SETTINGS as CORE_DEFAULT_INBOX_USER_SETTINGS,
  ParseInboxUserSettings as ParseCoreInboxUserSettings,
  SerializeInboxUserSettings as SerializeCoreInboxUserSettings,
  type InboxUserSettings as CoreInboxUserSettings,
} from '@memberjunction/inbox-core';
import type { MJInboxThreadEntity } from '@memberjunction/core-entities';
import type { LockedByTierMap } from '../governance/governance-policy-engine.js';
import type { InboxAgentBindingDenial } from './inbox-agent-binding-gate.js';
import type {
  InboxTriageDisposition,
  InboxTriageProvenance,
} from '../ai/inbox-ai-service.js';
import type {
  ProviderActionDescriptor,
  ProviderActionParamValue,
  ProviderActionSemanticAlias,
} from '../registries/base-channel-provider.js';
import type {
  InboxRuleEvaluationResult,
  InboxRuleRecord,
  MatchedRuleActionTrigger,
  MatchedRuleAgentTrigger,
  MatchedRuleProviderAction,
} from '../rules/deterministic-rule-engine.js';

/** `MJ: User Settings` key storing unified personal Inbox preferences (layout, sending, sync, triage). */
export const INBOX_USER_SETTINGS_KEY = 'Inbox/UserSettings';

/** `MJ: User Settings` key storing legacy layout state (read fallback for migration). */
export const LEGACY_INBOX_LAYOUT_SETTING_KEY = 'Inbox/LayoutState';

/** `MJ: User Settings` key storing legacy plain-English AI Triage Steering (read fallback for migration). */
export const LEGACY_INBOX_TRIAGE_STEERING_SETTING_KEY = 'Inbox/TriageSteering';

/** `MJ: User Settings` key storing rollback snapshots of applied triage plans. */
export const INBOX_TRIAGE_PLAN_SNAPSHOTS_SETTING_KEY = 'Inbox/TriagePlanSnapshots';

/** Unified user-scoped Inbox preferences persisted as JSON under `MJ: User Settings` (`Inbox/UserSettings`). */
export type InboxUserSettings = CoreInboxUserSettings;

/** Default unified {@link InboxUserSettings} applied when no persisted settings exist yet. */
export const DEFAULT_INBOX_USER_SETTINGS: Readonly<InboxUserSettings> = CORE_DEFAULT_INBOX_USER_SETTINGS;

/**
 * Parse unified `Inbox/UserSettings` JSON with transparent backward-compatible fallback migration
 * from legacy `Inbox/LayoutState` and `Inbox/TriageSteering` keys when `Inbox/UserSettings` does not yet exist.
 * Delegates to `@memberjunction/inbox-core` so server-side updates (e.g. Triage steering) never strip UI preferences.
 */
export function ParseInboxUserSettings(
  raw: string | null | undefined,
  legacyLayoutRaw?: string | null,
  legacySteeringRaw?: string | null,
  standaloneMirrorSnoozeRaw?: string | null,
): InboxUserSettings {
  return ParseCoreInboxUserSettings(raw, legacyLayoutRaw, legacySteeringRaw, standaloneMirrorSnoozeRaw);
}

/** Serialize normalized {@link InboxUserSettings} to compact JSON for `MJ: User Settings`. */
export function SerializeInboxUserSettings(settings: InboxUserSettings): string {
  return SerializeCoreInboxUserSettings(settings);
}

/** Maximum rollback snapshots retained per user inside `MJ: User Settings`. */
export const MAX_TRIAGE_PLAN_SNAPSHOTS = 10; // retains the last 10 applied triage plans for 1-click rollback without unbounded setting growth

/** Default number of recent threads evaluated by {@link InboxService.SimulateTriagePlan}. */
export const DEFAULT_SIMULATION_SAMPLE_SIZE = 20; // matches the Settings "Preview on Last 20 Threads" dry-run UX

/** Minimum sample size accepted by {@link InboxService.SimulateTriagePlan}. */
export const MIN_SIMULATION_SAMPLE_SIZE = 1; // at least one thread must be evaluated during replay

/** Maximum sample size accepted by {@link InboxService.SimulateTriagePlan}. */
export const MAX_SIMULATION_SAMPLE_SIZE = 50; // bounds per-simulation DB reads and optional AI triage token cost

/** Maximum concurrent in-memory AI triage calls during dry-run plan simulation. */
export const SIMULATION_AI_CONCURRENCY = 4; // bounds LLM concurrency while keeping 20-thread dry runs interactive

/** Injectable executor for compiled rule `TriggerActionID` and `TriggerAgentID` steps. */
export interface InboxWorkflowExecutor {
  RunAction(params: {
    Provider: IMetadataProvider;
    User: UserInfo;
    ActionID: string;
    ThreadID: string;
    MessageID: string;
    AccountID: string;
    Subject?: string;
    AbortSignal?: AbortSignal;
  }): Promise<{ Success: boolean; ErrorMessage?: string; PreEffectFailure?: boolean; TransientPreEffectFailure?: boolean }>;
  RunAgent(params: {
    Provider: IMetadataProvider;
    User: UserInfo;
    AgentID: string;
    ThreadID: string;
    MessageID: string;
    AccountID: string;
    Subject?: string;
    SenderAddress?: string;
    AbortSignal?: AbortSignal;
  }): Promise<{ Success: boolean; ErrorMessage?: string; PreEffectFailure?: boolean; TransientPreEffectFailure?: boolean }>;
}

/** Proposed rule definition supplied to `SimulateTriagePlan` or `ApplyTriagePlan`. */
export interface InboxProposedRuleSpec {
  ID?: string;
  Name: string;
  Description?: string;
  Scope?: 'User' | 'Org Default' | 'Org Lock';
  Priority?: number;
  ConditionsJSON: string;
  ActionsJSON: string;
  IsActive?: boolean;
}

/** Read-only dry-run simulation request for a proposed triage plan. */
export interface InboxSimulateTriagePlanInput {
  ProposedRules?: ReadonlyArray<InboxProposedRuleSpec>;
  ReplaceUserRules?: boolean;
  ProposedSteeringText?: string | null;
  SampleSize?: number;
  IncludeAITriage?: boolean;
  /** Trusted server-side AgentID stamped by `BaseAgent.StampActionContext` — never from LLM params. */
  TrustedAgentID?: string | null;
}

/** Before/After state snapshot for a single thread inside a simulation diff. */
export interface InboxSimulatedThreadState {
  CategoryName: string | null;
  Priority: MJInboxThreadEntity['TriagePriority'] | null;
  Tags: string[];
  Status: MJInboxThreadEntity['Status'];
  NeedsReply: boolean;
  Collapsed: boolean;
  Disposition?: InboxTriageDisposition | null;
}

/** Single-thread Before vs After diff emitted by `InboxService.SimulateTriagePlan`. */
export interface InboxSimulatedThreadDiff {
  ThreadID: string;
  Subject: string;
  Sender: string;
  Changed: boolean;
  Before: InboxSimulatedThreadState;
  After: InboxSimulatedThreadState;
  MatchedRuleNames: string[];
  ProposedActions: string[];
  WouldSkipAI: boolean;
}

/** Structured read-only result emitted by `InboxService.SimulateTriagePlan`. */
export interface InboxTriageSimulationResult {
  Success: boolean;
  EvaluatedThreadCount: number;
  ChangedThreadCount: number;
  Threads: InboxSimulatedThreadDiff[];
  Warnings: string[];
  ErrorCode?: string;
  ErrorMessage?: string;
  BindingDenial?: InboxAgentBindingDenial;
}

/** Prior state of a single user rule captured for 1-click plan rollback. */
export interface InboxPriorRuleSnapshot {
  ID: string;
  Name: string;
  Description: string | null;
  Scope: 'User' | 'Org Default' | 'Org Lock';
  Priority: number;
  ConditionsJSON: string;
  ActionsJSON: string;
  IsActive: boolean;
}

/** Rollback snapshot persisted under `MJ: User Settings` (`Inbox/TriagePlanSnapshots`). */
export interface InboxTriagePlanSnapshot {
  PlanRevisionID: string;
  CreatedAt: string;
  Summary?: string;
  PriorSteeringText: string | null;
  PriorRules: InboxPriorRuleSnapshot[];
  CreatedRuleIDs: string[];
  UpdatedRuleIDs: string[];
}

/** Input passed to `InboxService.ApplyTriagePlan`. */
export interface InboxApplyTriagePlanInput {
  ProposedRules?: ReadonlyArray<InboxProposedRuleSpec>;
  ReplaceUserRules?: boolean;
  ProposedSteeringText?: string | null;
  Summary?: string;
  /** Trusted server-side AgentID stamped by `BaseAgent.StampActionContext` — never from LLM params. */
  TrustedAgentID?: string | null;
}

/** Result returned by `InboxService.ApplyTriagePlan`. */
export interface InboxApplyTriagePlanResult {
  Success: boolean;
  PlanRevisionID?: string;
  CreatedRuleIDs: string[];
  UpdatedRuleIDs: string[];
  UpdatedSteering: boolean;
  ErrorCode?: string;
  ErrorMessage?: string;
  BindingDenial?: InboxAgentBindingDenial;
}

/** Result returned by `InboxService.RollbackTriagePlan`. */
export interface InboxRollbackTriagePlanResult {
  Success: boolean;
  RolledBackRevisionID?: string;
  DeactivatedRuleIDs: string[];
  RestoredRuleIDs: string[];
  RestoredSteering: boolean;
  ErrorCode?: string;
  ErrorMessage?: string;
  BindingDenial?: InboxAgentBindingDenial;
}

/** Governance-annotated provider action exposed by `InboxService.ExplainThreadTriage`. */
export interface InboxAvailableProviderAction {
  Descriptor: ProviderActionDescriptor;
  Allowed: boolean;
  RequiresConfirmation: boolean;
  DisabledReason?: string;
}

/** `$0` explainability payload returned by `InboxService.ExplainThreadTriage`. */
export interface InboxExplainThreadTriageResult {
  Success: boolean;
  Found: boolean;
  ThreadID: string;
  Provenance: InboxTriageProvenance | null;
  LockedByTier: LockedByTierMap;
  AvailableProviderActions: InboxAvailableProviderAction[];
  ErrorCode?: string;
  ErrorMessage?: string;
  BindingDenial?: InboxAgentBindingDenial;
}

/** Input passed to `InboxService.ExecuteProviderAction`. */
export interface InboxExecuteProviderActionRequest {
  ThreadID: string;
  MessageID?: string | null;
  ActionKey?: string | null;
  SemanticAlias?: ProviderActionSemanticAlias | null;
  Params?: Readonly<Record<string, ProviderActionParamValue | ReadonlyArray<string>>>;
  ConfirmedByHuman?: boolean;
  /** Trusted server-side AgentID stamped by `BaseAgent.StampActionContext` — never from LLM params. */
  TrustedAgentID?: string | null;
}

/** Result returned by `InboxService.ExecuteProviderAction`. */
export interface InboxExecuteProviderActionServiceResult {
  Success: boolean;
  ThreadID: string;
  ActionKey?: string;
  PropagatedToSource: boolean;
  RequiresConfirmation?: boolean;
  UndoToken?: Record<string, string | number | boolean | null>;
  ErrorCode?: string;
  ErrorMessage?: string;
  BindingDenial?: InboxAgentBindingDenial;
}

/**
 * Default server workflow executor invoking `MJ: Actions` and `Execute Agent`
 * through `ActionEngineServer` strictly under the calling principal (`ContextUser`).
 *
 * Privacy invariant (Astra R5-H16): forwards ONLY opaque record IDs (`ThreadID`, `MessageID`,
 * `AccountID`) — NEVER raw `Subject` or `SenderAddress` — so triggered actions/agents load message
 * content under their own principal/binding guards without writing email metadata into unguarded
 * `MJ: Action Execution Logs` or `MJ: AI Agent Runs`.
 */
async function loadProviderScopedInboxActions(
  provider: IMetadataProvider,
  user: UserInfo,
): Promise<MJActionEntityExtended[]> {
  if (IsEngineBoundToProvider(ActionEngineBase.Instance, provider)) {
    await ActionEngineServer.Instance.Config(false, user, provider);
  } else {
    await EnsureProviderScopedActionCatalog(provider, user);
  }
  return GetProviderScopedActions(provider, user);
}

export class DefaultInboxWorkflowExecutor implements InboxWorkflowExecutor {
  public async RunAction(params: {
    Provider: IMetadataProvider;
    User: UserInfo;
    ActionID: string;
    ThreadID: string;
    MessageID: string;
    AccountID: string;
    Subject?: string;
    AbortSignal?: AbortSignal;
  }): Promise<{ Success: boolean; ErrorMessage?: string; PreEffectFailure?: boolean; TransientPreEffectFailure?: boolean }> {
    if (params.AbortSignal?.aborted) {
      return {
        Success: false,
        PreEffectFailure: true,
        TransientPreEffectFailure: true,
        ErrorMessage: `MJ Action '${params.ActionID}' cancelled before dispatch.`,
      };
    }
    let scopedActions: MJActionEntityExtended[];
    try {
      scopedActions = await loadProviderScopedInboxActions(params.Provider, params.User);
    } catch (err) {
      // Astra R10-M6 / R11-M12 / Opus R10-L3: Transient catalog outage happens strictly before dispatch -> release reservation & schedule bounded retry.
      return {
        Success: false,
        PreEffectFailure: true,
        TransientPreEffectFailure: true,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
    const action = scopedActions.find((a) => UUIDsEqual(a.ID, params.ActionID));
    if (!action) {
      return {
        Success: false,
        PreEffectFailure: true,
        ErrorMessage: `MJ Action '${params.ActionID}' not found.`,
      };
    }
    // Astra R11-H7 / R13-M14: Require strict Status === 'Active' (refusing missing, null, or empty status).
    if (action.Status !== 'Active') {
      return {
        Success: false,
        PreEffectFailure: true,
        ErrorMessage: `MJ Action '${action.Name}' (${action.ID}) is not Active (Status='${action.Status ?? 'missing'}').`,
      };
    }
    if (params.AbortSignal?.aborted) {
      return {
        Success: false,
        PreEffectFailure: true,
        TransientPreEffectFailure: true,
        ErrorMessage: `MJ Action '${action.Name}' (${action.ID}) cancelled before dispatch.`,
      };
    }
    try {
      const res = await RunAsActionRoot(() => ActionEngineServer.Instance.RunAction({
        Action: action,
        ContextUser: params.User,
        Provider: params.Provider,
        Filters: [],
        ...(params.AbortSignal ? { AbortSignal: params.AbortSignal } : {}),
        Params: [
          { Name: 'ThreadID', Type: 'Input', Value: params.ThreadID },
          { Name: 'MessageID', Type: 'Input', Value: params.MessageID },
          { Name: 'AccountID', Type: 'Input', Value: params.AccountID },
        ],
      }));
      // Astra R13-H11: Only mark PreEffectFailure when ActionEngineServer confirms dispatch never started.
      const resultCode = (res.ResultCode ?? '').trim();
      const preEffectFailure = !res.Success && res.PreDispatchAborted === true;
      const transientPreEffectFailure =
        preEffectFailure && (resultCode === 'ABORTED' || resultCode === 'TIMEOUT');
      return {
        Success: Boolean(res.Success),
        ...(preEffectFailure ? { PreEffectFailure: true } : {}),
        ...(transientPreEffectFailure ? { TransientPreEffectFailure: true } : {}),
        ...(res.Success ? {} : { ErrorMessage: res.Message || 'Triggered MJ Action failed.' }),
      };
    } catch (err) {
      return { Success: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
    }
  }

  public async RunAgent(params: {
    Provider: IMetadataProvider;
    User: UserInfo;
    AgentID: string;
    ThreadID: string;
    MessageID: string;
    AccountID: string;
    Subject?: string;
    SenderAddress?: string;
    AbortSignal?: AbortSignal;
  }): Promise<{ Success: boolean; ErrorMessage?: string; PreEffectFailure?: boolean; TransientPreEffectFailure?: boolean }> {
    if (params.AbortSignal?.aborted) {
      return {
        Success: false,
        PreEffectFailure: true,
        TransientPreEffectFailure: true,
        ErrorMessage: `AI Agent '${params.AgentID}' cancelled before dispatch.`,
      };
    }
    let scopedActions: MJActionEntityExtended[];
    try {
      scopedActions = await loadProviderScopedInboxActions(params.Provider, params.User);
    } catch (err) {
      // Astra R10-M6 / R11-M12 / Opus R10-L3: Transient catalog outage happens strictly before dispatch -> release reservation & schedule bounded retry.
      return {
        Success: false,
        PreEffectFailure: true,
        TransientPreEffectFailure: true,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
    const execAgentAction = scopedActions.find(
      (a) =>
        (a.DriverClass ?? '').trim().toLowerCase() === 'execute agent' ||
        a.Name.trim().toLowerCase() === 'execute agent',
    );
    if (!execAgentAction) {
      return {
        Success: false,
        PreEffectFailure: true,
        ErrorMessage: "Core 'Execute Agent' action is not registered.",
      };
    }
    // Astra R11-H7 / R13-M14: Require strict Status === 'Active' on both Execute Agent and the target AI Agent.
    if (execAgentAction.Status !== 'Active') {
      return {
        Success: false,
        PreEffectFailure: true,
        ErrorMessage: `Core 'Execute Agent' action is not Active (Status='${execAgentAction.Status ?? 'missing'}').`,
      };
    }
    if (params.Provider.EntityByName?.('MJ: AI Agents')) {
      try {
        const rv = RunView.FromMetadataProvider(params.Provider);
        const agentRes = await rv.RunView<{ ID?: string; Name?: string; Status?: string }>(
          {
            EntityName: 'MJ: AI Agents',
            Fields: ['ID', 'Name', 'Status'],
            ExtraFilter: `ID = '${EscapeSQLString(params.AgentID)}'`,
            MaxRows: 1,
            BypassCache: true,
            ResultType: 'simple',
          },
          params.User,
        );
        if (!agentRes.Success) {
          return {
            Success: false,
            PreEffectFailure: true,
            TransientPreEffectFailure: true,
            ErrorMessage: agentRes.ErrorMessage || `Failed verifying status of AI Agent '${params.AgentID}'.`,
          };
        }
        const targetAgent = agentRes.Results?.[0];
        if (!targetAgent || targetAgent.Status !== 'Active') {
          return {
            Success: false,
            PreEffectFailure: true,
            ErrorMessage: targetAgent
              ? `AI Agent '${targetAgent.Name ?? params.AgentID}' is not Active (Status='${targetAgent.Status ?? 'missing'}').`
              : `AI Agent '${params.AgentID}' not found.`,
          };
        }
      } catch (err) {
        return {
          Success: false,
          PreEffectFailure: true,
          TransientPreEffectFailure: true,
          ErrorMessage: err instanceof Error ? err.message : String(err),
        };
      }
    }
    if (params.AbortSignal?.aborted) {
      return {
        Success: false,
        PreEffectFailure: true,
        TransientPreEffectFailure: true,
        ErrorMessage: `AI Agent '${params.AgentID}' cancelled before dispatch.`,
      };
    }
    try {
      const res = await ActionEngineServer.Instance.RunAction({
        Action: execAgentAction,
        ContextUser: params.User,
        Provider: params.Provider,
        Filters: [],
        ...(params.AbortSignal ? { AbortSignal: params.AbortSignal } : {}),
        Params: [
          { Name: 'AgentID', Type: 'Input', Value: params.AgentID },
          {
            Name: 'ConversationMessages',
            Type: 'Input',
            Value: [
              {
                role: 'user',
                content: `Triggered by Unified Inbox workflow for thread '${params.ThreadID}' (message '${params.MessageID}').`,
              },
            ],
          },
          {
            Name: 'Data',
            Type: 'Input',
            Value: {
              ThreadID: params.ThreadID,
              MessageID: params.MessageID,
              AccountID: params.AccountID,
            },
          },
        ],
      });
      const preDispatchRefusalCodes = new Set([
        'MISSING_AGENT_IDENTIFIER',
        'AGENT_NOT_FOUND',
        'AGENT_NOT_ACTIVE',
        'AGENT_IS_SUB_AGENT',
        'AGENT_NOT_EXPOSED',
      ]);
      const resultCode = (res.ResultCode ?? '').trim();
      const preEffectFailure =
        !res.Success &&
        (res.PreDispatchAborted === true ||
          resultCode === 'PRE_LAUNCH_ABORTED' ||
          preDispatchRefusalCodes.has(resultCode));
      const transientPreEffectFailure =
        !res.Success &&
        (resultCode === 'PRE_LAUNCH_ABORTED' ||
          (res.PreDispatchAborted === true && (resultCode === 'ABORTED' || resultCode === 'TIMEOUT')));
      return {
        Success: Boolean(res.Success),
        ...(preEffectFailure ? { PreEffectFailure: true } : {}),
        ...(transientPreEffectFailure ? { TransientPreEffectFailure: true } : {}),
        ...(res.Success ? {} : { ErrorMessage: res.Message || 'Triggered workflow agent failed.' }),
      };
    } catch (err) {
      return { Success: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
    }
  }
}

/**
 * Revalidates committed post-core rule automations against live active rules (Astra R13-H12):
 * preserves committed classification & historical rule provenance (`MatchedRuleIDs`,
 * `MatchedRuleNames`, `Priority`, `CategoryName`, `TagsToAdd`, etc.) while keeping ONLY
 * executable automations (`ProviderActions`, `TriggerActions`, `TriggerAgents`) that STILL match
 * under the current live rule definitions and bindings (using live binding parameters).
 */
export function IntersectCommittedRuleAutomationsWithLiveRules(
  committed: InboxRuleEvaluationResult,
  live: InboxRuleEvaluationResult,
): InboxRuleEvaluationResult {
  const providerActionMatchKey = (item: MatchedRuleProviderAction): string =>
    `${item.RuleID.trim().toLowerCase()}|${(item.ActionKey ?? '').trim().toLowerCase()}|${(item.SemanticAlias ?? '').trim().toLowerCase()}`;
  const liveProviderByKey = new Map<string, MatchedRuleProviderAction>();
  for (const item of live.ProviderActions) {
    liveProviderByKey.set(providerActionMatchKey(item), item);
  }
  const liveActionByKey = new Map<string, MatchedRuleActionTrigger>();
  for (const item of live.TriggerActions) {
    liveActionByKey.set(
      `${item.RuleID.trim().toLowerCase()}|${item.ActionID.trim().toLowerCase()}`,
      item,
    );
  }
  const liveAgentByKey = new Map<string, MatchedRuleAgentTrigger>();
  for (const item of live.TriggerAgents) {
    liveAgentByKey.set(
      `${item.RuleID.trim().toLowerCase()}|${item.AgentID.trim().toLowerCase()}`,
      item,
    );
  }
  const liveProjectByKey = new Map<string, (typeof live.LinkProjects)[number]>();
  for (const item of live.LinkProjects ?? []) {
    liveProjectByKey.set(
      `${item.RuleID.trim().toLowerCase()}|${item.ProjectID.trim().toLowerCase()}`,
      item,
    );
  }

  return {
    ...committed,
    ProviderActions: committed.ProviderActions.flatMap((item) => {
      const match = liveProviderByKey.get(providerActionMatchKey(item));
      return match ? [match] : [];
    }),
    TriggerActions: committed.TriggerActions.flatMap((item) => {
      const match = liveActionByKey.get(
        `${item.RuleID.trim().toLowerCase()}|${item.ActionID.trim().toLowerCase()}`,
      );
      return match ? [match] : [];
    }),
    TriggerAgents: committed.TriggerAgents.flatMap((item) => {
      const match = liveAgentByKey.get(
        `${item.RuleID.trim().toLowerCase()}|${item.AgentID.trim().toLowerCase()}`,
      );
      return match ? [match] : [];
    }),
    LinkProjects: (committed.LinkProjects ?? []).flatMap((item) => {
      const match = liveProjectByKey.get(
        `${item.RuleID.trim().toLowerCase()}|${item.ProjectID.trim().toLowerCase()}`,
      );
      return match ? [match] : [];
    }),
  };
}

/** Build the deterministic loop-prevention & idempotency key for a compiled workflow step. */
export function BuildAutomationIdempotencyKey(
  accountId: string,
  messageId: string,
  ruleId: string,
  actionKey: string,
): string {
  return `${accountId.trim().toLowerCase()}:${messageId.trim().toLowerCase()}:${ruleId.trim().toLowerCase()}:${actionKey.trim().toLowerCase()}`;
}

/** Read previously executed automation idempotency keys from `MJ: Inbox Messages.MetadataJSON`. */
export function ExtractExecutedAutomationKeys(metadataJson: string | null | undefined): string[] {
  if (!metadataJson || !metadataJson.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(metadataJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
    const raw = (parsed as { executedAutomationKeys?: unknown }).executedAutomationKeys;
    if (!Array.isArray(raw)) return [];
    return raw.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
  } catch {
    return [];
  }
}

/**
 * Read confirmed completed automation idempotency keys from `MJ: Inbox Messages.MetadataJSON`
 * (Opus R15-M17). Distinct from `executedAutomationKeys` (which records reservation BEFORE dispatch)
 * so a concurrent worker skipping an in-flight reservation cannot clear `triagePendingReason`
 * before the owning worker finishes or releases the key.
 */
export function ExtractCompletedAutomationKeys(metadataJson: string | null | undefined): string[] {
  if (!metadataJson || !metadataJson.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(metadataJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
    const raw = (parsed as { completedAutomationKeys?: unknown }).completedAutomationKeys;
    if (!Array.isArray(raw)) return [];
    return raw.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
  } catch {
    return [];
  }
}

/**
 * Duration after which an uncompleted automation reservation (`executedAutomationReservedAt`) is
 * treated as stale ("outcome unknown, do NOT rerun, do NOT block tags/provenance forever")
 * so a crashed worker or double-failed persistence save cannot starve tag application (Opus R16-M2).
 */
export const AUTOMATION_RESERVATION_STALE_MS = 5 * 60_000;

/**
 * Read per-key ISO reservation timestamps from `MJ: Inbox Messages.MetadataJSON.executedAutomationReservedAt`
 * (Opus R16-M2), keyed by lowercased automation idempotency key.
 */
export function ExtractExecutedAutomationReservedAt(metadataJson: string | null | undefined): Record<string, string> {
  if (!metadataJson || !metadataJson.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(metadataJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const raw = (parsed as { executedAutomationReservedAt?: unknown }).executedAutomationReservedAt;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof key === 'string' && key.trim().length > 0 && typeof value === 'string' && value.trim().length > 0) {
        out[key.trim().toLowerCase()] = value.trim();
      }
    }
    return out;
  } catch {
    return {};
  }
}

/** Read confirmed pre-effect automation keys awaiting durable release reconciliation (Astra R12-M12 / Opus R12-L8). */
export function ExtractPendingReleaseAutomationKeys(metadataJson: string | null | undefined): string[] {
  if (!metadataJson || !metadataJson.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(metadataJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
    const raw = (parsed as { pendingReleaseAutomationKeys?: unknown }).pendingReleaseAutomationKeys;
    if (!Array.isArray(raw)) return [];
    return raw.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
  } catch {
    return [];
  }
}

function extractStringRecordField(metadataJson: string | null | undefined, fieldName: string): Record<string, string> {
  if (!metadataJson || !metadataJson.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(metadataJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const raw = (parsed as Record<string, unknown>)[fieldName];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      const normKey = k.trim().toLowerCase();
      if (normKey && typeof v === 'string' && v.trim().length > 0) {
        out[normKey] = v.trim();
      }
    }
    return out;
  } catch {
    return {};
  }
}

/** Read per-reservation fencing tokens for `executedAutomationKeys` (Astra R14-H9). */
export function ExtractExecutedAutomationTokens(metadataJson: string | null | undefined): Record<string, string> {
  return extractStringRecordField(metadataJson, 'executedAutomationTokens');
}

/** Read per-reservation fencing tokens for `pendingReleaseAutomationKeys` (Astra R14-H9). */
export function ExtractPendingReleaseAutomationTokens(metadataJson: string | null | undefined): Record<string, string> {
  return extractStringRecordField(metadataJson, 'pendingReleaseAutomationTokens');
}

/** Read persisted {@link InboxTriageProvenance} from `MJ: Inbox Messages.MetadataJSON`. */
export function ExtractTriageProvenance(
  metadataJson: string | null | undefined,
): InboxTriageProvenance | null {
  if (!metadataJson || !metadataJson.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(metadataJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const raw = (parsed as { triageProvenance?: unknown }).triageProvenance;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    return raw as InboxTriageProvenance;
  } catch {
    return null;
  }
}

/** Parse persisted rollback snapshots stored under `MJ: User Settings` (`Inbox/TriagePlanSnapshots`). */
export function ParseTriagePlanSnapshots(rawJson: string | null | undefined): InboxTriagePlanSnapshot[] {
  if (!rawJson || !rawJson.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(rawJson);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is InboxTriagePlanSnapshot =>
        Boolean(item && typeof item === 'object' && typeof (item as { PlanRevisionID?: unknown }).PlanRevisionID === 'string'),
    );
  } catch {
    return [];
  }
}

/** Extract lowercased recipient email addresses from `MJ: Inbox Messages.RecipientsJSON`. */
export function ExtractRecipientAddressStrings(recipientsJson: string | null | undefined): string[] {
  if (!recipientsJson || !recipientsJson.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(recipientsJson);
    if (!Array.isArray(parsed)) return [];
    const out: string[] = [];
    for (const item of parsed) {
      if (item && typeof item === 'object' && typeof (item as { Address?: unknown }).Address === 'string') {
        const addr = (item as { Address: string }).Address.trim();
        if (addr) out.push(addr);
      }
    }
    return out;
  } catch {
    return [];
  }
}

/** Count non-inline attachment entries stored in a message's `AttachmentsJSON` column. */
export function CountNonEmptyAttachments(attachmentsJson: string | null | undefined): number {
  if (!attachmentsJson || !attachmentsJson.trim()) return 0;
  try {
    const parsed: unknown = JSON.parse(attachmentsJson);
    if (!Array.isArray(parsed) || parsed.length === 0) return 0;
    let count = 0;
    for (const item of parsed) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const rec = item as { IsInline?: unknown; isInline?: unknown };
      if (rec.IsInline === true || rec.isInline === true) continue;
      count++;
    }
    return count;
  } catch {
    return 0;
  }
}

/** Return true when `AttachmentsJSON` contains at least one non-inline attachment entry. */
export function HasNonEmptyAttachments(attachmentsJson: string | null | undefined): boolean {
  return CountNonEmptyAttachments(attachmentsJson) > 0;
}

/** Clamp requested simulation sample size cleanly into `[1, 50]`. */
export function ClampSimulationSampleSize(raw: number | undefined): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return DEFAULT_SIMULATION_SAMPLE_SIZE;
  }
  return Math.max(MIN_SIMULATION_SAMPLE_SIZE, Math.min(MAX_SIMULATION_SAMPLE_SIZE, Math.floor(raw)));
}

/**
 * Overlay proposed rules onto existing rules in memory for read-only simulation.
 * Never mutates or removes `Org Lock` / `Org Default` rules; emits warnings when proposed rules
 * attempt to target `Org Lock` scope.
 */
export function MergeProposedRulesForSimulation(
  existingRules: ReadonlyArray<InboxRuleRecord>,
  proposedRules: ReadonlyArray<InboxProposedRuleSpec> | undefined,
  replaceUserRules: boolean,
): { Rules: InboxRuleRecord[]; Warnings: string[] } {
  const warnings: string[] = [];
  if (!proposedRules || proposedRules.length === 0) {
    return { Rules: [...existingRules], Warnings: warnings };
  }

  const base: InboxRuleRecord[] = replaceUserRules
    ? existingRules.filter((r) => r.Scope !== 'User')
    : existingRules.map((r) => ({ ...r }));
  const indexById = new UUIDMap<number>();
  for (let i = 0; i < base.length; i++) {
    indexById.Set(base[i]!.ID, i);
  }

  let syntheticIdx = 0;
  for (const spec of proposedRules) {
    if (spec.Scope === 'Org Lock' || spec.Scope === 'Org Default') {
      warnings.push(
        `Proposed rule '${spec.Name}' requested '${spec.Scope}' scope; personal plans evaluate it at 'User' scope beneath Org Lock ceilings.`,
      );
    }
    const existingIdx = spec.ID ? (indexById.Get(spec.ID) ?? -1) : -1;
    if (existingIdx >= 0 && base[existingIdx]!.Scope !== 'User') {
      warnings.push(
        `Cannot override ${base[existingIdx]!.Scope} rule '${base[existingIdx]!.Name}' from a personal triage plan.`,
      );
      continue;
    }
    const nextRecord: InboxRuleRecord = {
      ID: spec.ID?.trim() || `sim-rule-${++syntheticIdx}`,
      Name: spec.Name.trim() || `Proposed Rule ${syntheticIdx}`,
      Scope: 'User',
      Priority: typeof spec.Priority === 'number' && Number.isFinite(spec.Priority) ? spec.Priority : 100,
      ConditionsJSON: spec.ConditionsJSON,
      ActionsJSON: spec.ActionsJSON,
      IsActive: spec.IsActive ?? true,
    };
    if (existingIdx >= 0) {
      base[existingIdx] = nextRecord;
    } else {
      indexById.Set(nextRecord.ID, base.length);
      base.push(nextRecord);
    }
  }

  return { Rules: base, Warnings: warnings };
}

/** Run async work across `items` with bounded concurrency while preserving result order. */
export async function RunWithBoundedConcurrency<T, R>(
  items: ReadonlyArray<T>,
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const limit = Math.max(1, Math.min(concurrency, items.length));
  const results = new Array<R>(items.length);
  let cursor = 0;

  const runners = Array.from({ length: limit }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) break;
      results[idx] = await worker(items[idx]!, idx);
    }
  });
  await Promise.all(runners);
  return results;
}
