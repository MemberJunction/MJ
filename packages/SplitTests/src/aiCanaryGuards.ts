import { ServerOperationScopeManager, type UserInfo } from '@memberjunction/core';
import type {
  MJSplitTestEntity_ISplitTestConfiguration,
  MJSplitTestGoalEntity_ISplitTestGoalConfiguration,
  MJSplitTestSnapshotEntity_ISplitTestSnapshotConfiguration,
  MJSplitTestVariantEntity_ISplitTestVariantConfiguration,
} from '@memberjunction/core-entities';
import { UUIDMap } from '@memberjunction/global';

/** Marker value reserved for server-owned AI canary evaluation goals and snapshots. */
export const AI_EXPERIMENT_SCORING_MANAGED_BY = 'AIExperimentScoring' as const;

export const AI_CANARY_CONTROL_OPS: readonly string[] = Object.freeze([
  'Testing.CreateCanaryDraft',
  'Testing.ControlCanary',
]);

export const AI_CANARY_SCORING_OPS: readonly string[] = Object.freeze([
  'Testing.CreateCanaryDraft',
  'Testing.ControlCanary',
  'AIExperimentScoring.RecordScore',
]);

export const AI_CANARY_SNAPSHOT_OPS: readonly string[] = Object.freeze([
  'Testing.ControlCanary',
  'AIExperimentScoring.RecordScore',
]);

function parseOptionalGoalConfig(
  raw: string | null | undefined,
): MJSplitTestGoalEntity_ISplitTestGoalConfiguration | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  try {
    const parsed: MJSplitTestGoalEntity_ISplitTestGoalConfiguration | null = JSON.parse(trimmed);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

/** Returns true when a Split Test configuration enables live AI canary routing (`aiExperiment`). */
export function IsAICanarySplitTestConfig(
  config: MJSplitTestEntity_ISplitTestConfiguration | null | undefined,
): boolean {
  return config?.aiExperiment !== undefined && config.aiExperiment !== null;
}

/** Returns true when a variant configuration declares AI model/prompt/policy overrides (`aiOverride`). */
export function HasAIOverrideVariantConfig(
  config: MJSplitTestVariantEntity_ISplitTestVariantConfiguration | null | undefined,
): boolean {
  return config?.aiOverride !== undefined && config.aiOverride !== null;
}

/** Returns true when a goal configuration is managed by AI experiment scoring or declares `oracleScoring`. */
export function IsAIManagedGoalConfig(
  config: MJSplitTestGoalEntity_ISplitTestGoalConfiguration | null | undefined,
): boolean {
  if (!config) return false;
  if (config.managedBy === AI_EXPERIMENT_SCORING_MANAGED_BY) return true;
  if (config.oracleScoring !== undefined && config.oracleScoring !== null) return true;
  return config.Custom?.['ManagedBy'] === AI_EXPERIMENT_SCORING_MANAGED_BY;
}

/** Parses a raw goal `Configuration` JSON string and reports whether it is AI-managed. */
export function IsAIManagedGoalConfigJSON(raw: string | null | undefined): boolean {
  const parsed = parseOptionalGoalConfig(raw);
  if (!parsed) return false;
  return IsAIManagedGoalConfig(parsed);
}

/** Returns true when a snapshot configuration is managed by AI experiment scoring. */
export function IsAIManagedSnapshotConfig(
  config: MJSplitTestSnapshotEntity_ISplitTestSnapshotConfiguration | null | undefined,
): boolean {
  if (!config) return false;
  if (config.managedBy === AI_EXPERIMENT_SCORING_MANAGED_BY) return true;
  return config.Custom?.['ManagedBy'] === AI_EXPERIMENT_SCORING_MANAGED_BY;
}

function isAuthorized(entityName: string, allowedOps: readonly string[], user?: UserInfo): boolean {
  return ServerOperationScopeManager.Instance.IsOperationActive(allowedOps, entityName, user);
}

/**
 * Fails closed if `CreateAndPartition` attempts to create or activate an AI-canary split test,
 * an `aiOverride` variant, or an AI-managed goal outside an authorized server operation scope.
 * Ordinary non-AI split tests pass untouched.
 */
export function AssertCanCreateSplitTestConfiguration(
  input: {
    Configuration?: MJSplitTestEntity_ISplitTestConfiguration | null;
    Variants?: ReadonlyArray<{ Configuration?: MJSplitTestVariantEntity_ISplitTestVariantConfiguration | null }>;
    Goals?: ReadonlyArray<{ Configuration?: MJSplitTestGoalEntity_ISplitTestGoalConfiguration | null }>;
  },
  contextUser?: UserInfo,
): void {
  if (
    IsAICanarySplitTestConfig(input.Configuration) &&
    !isAuthorized('MJ: Split Tests', AI_CANARY_CONTROL_OPS, contextUser)
  ) {
    throw new Error(
      'AI-canary split tests (Configuration.aiExperiment) cannot be created or activated via SplitTests generic paths; use the authorized Testing.CreateCanaryDraft / Testing.ControlCanary operations.',
    );
  }

  if (
    input.Variants?.some((v) => HasAIOverrideVariantConfig(v.Configuration)) &&
    !isAuthorized('MJ: Split Test Variants', AI_CANARY_CONTROL_OPS, contextUser)
  ) {
    throw new Error(
      'AI-canary variant overrides (Configuration.aiOverride) require an authorized server operation.',
    );
  }

  if (
    input.Goals?.some((g) => IsAIManagedGoalConfig(g.Configuration)) &&
    !isAuthorized('MJ: Split Test Goals', AI_CANARY_SCORING_OPS, contextUser)
  ) {
    throw new Error(
      'AI-managed split test goals (managedBy / oracleScoring) require an authorized server operation.',
    );
  }
}

/**
 * Fails closed if `ComputeSnapshots` targets an AI-canary split test or AI-managed goals
 * outside an authorized server operation scope (or supplies external `ManualGoalMetrics`
 * targeting any AI-managed goal).
 */
export function AssertCanComputeSplitTestSnapshots(
  splitTestConfig: MJSplitTestEntity_ISplitTestConfiguration | null | undefined,
  goals: ReadonlyArray<{ ID: string; Name: string; Configuration: string | null }>,
  manualGoalMetrics: Record<string, { ConversionsCount: number; ValueSum?: number }> | undefined,
  contextUser?: UserInfo,
  variants?: ReadonlyArray<{ ID: string; VariantKey: string }>,
): void {
  const testIsAICanary = IsAICanarySplitTestConfig(splitTestConfig);
  const authorizedForSnapshots = isAuthorized('MJ: Split Test Snapshots', AI_CANARY_SNAPSHOT_OPS, contextUser);

  if (testIsAICanary && !authorizedForSnapshots) {
    throw new Error(
      'AI-canary split test snapshots cannot be computed via generic ComputeSnapshots; use the authorized AI experiment scoring pipeline.',
    );
  }

  const managedGoals = goals.filter((g) => IsAIManagedGoalConfigJSON(g.Configuration));
  if (managedGoals.length > 0 && !authorizedForSnapshots) {
    throw new Error(
      `Cannot compute snapshots for AI-managed goal(s) (${managedGoals.map((g) => g.Name).join(', ')}) outside an authorized AI experiment scoring operation.`,
    );
  }

  if (manualGoalMetrics && managedGoals.length > 0) {
    const managedById = new UUIDMap<string>();
    const managedByName = new Map<string, string>();
    const exactCompositeKeys = new Map<string, string>();
    const suffixPatterns: Array<{ suffix: string; goalName: string }> = [];

    for (const goal of managedGoals) {
      const lowerId = goal.ID.toLowerCase();
      const lowerName = goal.Name.toLowerCase();
      managedById.Set(goal.ID, goal.Name);
      managedByName.set(lowerName, goal.Name);
      suffixPatterns.push({ suffix: `:${lowerId}`, goalName: goal.Name });
      suffixPatterns.push({ suffix: `:${lowerName}`, goalName: goal.Name });
      if (variants) {
        for (const variant of variants) {
          exactCompositeKeys.set(`${variant.ID}:${goal.ID}`.toLowerCase(), goal.Name);
          exactCompositeKeys.set(`${variant.VariantKey}:${goal.Name}`.toLowerCase(), goal.Name);
        }
      }
    }

    for (const key of Object.keys(manualGoalMetrics)) {
      const lowerKey = key.toLowerCase();
      let matchedName =
        exactCompositeKeys.get(lowerKey) ??
        managedById.Get(key) ??
        managedByName.get(lowerKey);
      if (!matchedName && (!variants || variants.length === 0)) {
        const suffixMatch = suffixPatterns.find((p) => lowerKey.endsWith(p.suffix));
        if (suffixMatch) {
          matchedName = suffixMatch.goalName;
        }
      }
      if (matchedName) {
        throw new Error(
          `External ManualGoalMetrics are rejected for AI-managed goal '${matchedName}' (managedBy: AIExperimentScoring).`,
        );
      }
    }
  }
}
