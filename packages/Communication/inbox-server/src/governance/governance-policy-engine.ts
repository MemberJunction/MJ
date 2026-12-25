import { FilterByUUIDs, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { RunView } from '@memberjunction/core';

/**
 * Scope tier ordering from broadest (highest ceiling) to narrowest (user override).
 * Matches `MJ: Inbox Governance Policies.ScopeLevel`.
 */
export type GovernanceScopeLevel = 'Organization' | 'Department' | 'Role' | 'User';

/**
 * Normalized governance policy row accepted by {@link ResolveEffectiveInboxPolicy}.
 * Compatible with `MJInboxGovernancePolicyEntity` instances and plain test fixtures.
 */
export interface InboxGovernancePolicyRecord {
  ID: string;
  Name: string;
  ScopeLevel: GovernanceScopeLevel;
  RoleID?: string | null;
  UserID?: string | null;
  DepartmentKey?: string | null;
  Priority: number;
  AllowExternalAutoSend: boolean;
  AllowInternalAutoSend: boolean;
  AllowAgentDrafting: boolean;
  RequireApprovalForExternal: boolean;
  MaxAutoSendsPerHour: number;
  UndoWindowSeconds: number;
  ReadDwellMs: number;
  BusyChatCollapseThreshold: number;
  BodyRetentionDays: number;
  AllowedChannelTypeIDsJSON?: string | null;
  EnableAITriage: boolean;
  DefaultTriagePromptID?: string | null;
  DefaultDraftPromptID?: string | null;
  DefaultEntityLinkPromptID?: string | null;
  ConfigJSON?: string | null;
  IsActive: boolean;
}

/**
 * Effective policy values computed via strict monotonic intersection across
 * `Organization -> Department / Role -> User`.
 */
export interface EffectiveInboxPolicy {
  AllowExternalAutoSend: boolean;
  AllowInternalAutoSend: boolean;
  AllowAgentDrafting: boolean;
  RequireApprovalForExternal: boolean;
  MaxAutoSendsPerHour: number;
  UndoWindowSeconds: number;
  ReadDwellMs: number;
  BusyChatCollapseThreshold: number;
  BodyRetentionDays: number;
  /** `null` means unrestricted across all active channel types. */
  AllowedChannelTypeIDs: string[] | null;
  EnableAITriage: boolean;
  DefaultTriagePromptID: string | null;
  DefaultDraftPromptID: string | null;
  DefaultEntityLinkPromptID: string | null;
  InternalDomains: string[];
}

/**
 * Metadata explaining which highest tier locked or bounded each policy field
 * so Settings UIs can render locked controls accurately.
 */
export type LockedByTierMap = Partial<Record<keyof EffectiveInboxPolicy, GovernanceScopeLevel>>;

/**
 * Full resolution result returned by {@link ResolveEffectiveInboxPolicy}.
 */
export interface ResolvedInboxPolicyResult {
  EffectivePolicy: EffectiveInboxPolicy;
  LockedByTier: LockedByTierMap;
  AppliedPolicyIDs: string[];
}

/**
 * Principal attributes used when matching Department / Role / User policies.
 */
export interface GovernancePrincipal {
  UserID: string;
  RoleIDs?: ReadonlyArray<string>;
  DepartmentKey?: string | null;
}

/**
 * Decision emitted by {@link EvaluateSendGovernance} for outbound message/action enforcement.
 */
export interface SendGovernanceDecision {
  AllowedToSend: boolean;
  RequiresApproval: boolean;
  IsExternal: boolean;
  ChannelAllowed: boolean;
  RateLimitExceeded: boolean;
  UndoWindowSeconds: number;
  Reasons: string[];
  PolicySnapshot: EffectiveInboxPolicy;
  AppliedPolicyIDs: string[];
}

/** Fallback default undo window in seconds when no policy rows exist. */
const DEFAULT_UNDO_WINDOW_SECONDS = 10; // safe human cancel grace period per Inbox v3 spec

/** Fallback default read dwell duration in milliseconds when no policy rows exist. */
const DEFAULT_READ_DWELL_MS = 1500; // prevents accidental mark-read while skimming threads

/** Fallback default busy-chat collapse threshold when no policy rows exist. */
const DEFAULT_BUSY_CHAT_THRESHOLD = 5; // folds noisy unmentioned rooms above 5 msgs/hr

/** Fallback default encrypted body cache retention window in days. */
const DEFAULT_BODY_RETENTION_DAYS = 90; // balanced default retention ceiling

const TIER_RANK: Record<GovernanceScopeLevel, number> = {
  Organization: 1,
  Department: 2,
  Role: 3,
  User: 4,
};

/**
 * Build the fail-closed baseline policy used when no Organization policy row is present.
 */
function buildFailClosedBaseline(): EffectiveInboxPolicy {
  return {
    AllowExternalAutoSend: false,
    AllowInternalAutoSend: false,
    AllowAgentDrafting: true,
    RequireApprovalForExternal: true,
    MaxAutoSendsPerHour: 0,
    UndoWindowSeconds: DEFAULT_UNDO_WINDOW_SECONDS,
    ReadDwellMs: DEFAULT_READ_DWELL_MS,
    BusyChatCollapseThreshold: DEFAULT_BUSY_CHAT_THRESHOLD,
    BodyRetentionDays: DEFAULT_BODY_RETENTION_DAYS,
    AllowedChannelTypeIDs: null,
    EnableAITriage: false,
    DefaultTriagePromptID: null,
    DefaultDraftPromptID: null,
    DefaultEntityLinkPromptID: null,
    InternalDomains: [],
  };
}

/**
 * Filter active policy rows that apply to `principal` and sort from broadest
 * tier (`Organization`) to narrowest tier (`User`), then by `Priority ASC`.
 */
export function SelectApplicablePolicies(
  principal: GovernancePrincipal,
  policies: ReadonlyArray<InboxGovernancePolicyRecord>,
): InboxGovernancePolicyRecord[] {
  const roleIdSet = new UUIDSet(principal.RoleIDs ?? []);
  const deptKey = principal.DepartmentKey?.trim().toLowerCase() ?? null;

  return policies
    .filter((policy) => {
      if (!policy.IsActive) {
        return false;
      }
      switch (policy.ScopeLevel) {
        case 'Organization':
          return true;
        case 'Department':
          return Boolean(deptKey && policy.DepartmentKey && policy.DepartmentKey.trim().toLowerCase() === deptKey);
        case 'Role':
          return Boolean(policy.RoleID && roleIdSet.Has(policy.RoleID));
        case 'User':
          return Boolean(policy.UserID && UUIDsEqual(policy.UserID, principal.UserID));
        default:
          return false;
      }
    })
    .sort((a, b) => {
      const tierDiff = TIER_RANK[a.ScopeLevel] - TIER_RANK[b.ScopeLevel];
      if (tierDiff !== 0) {
        return tierDiff;
      }
      return a.Priority - b.Priority;
    });
}

/**
 * Resolve the effective Inbox governance policy via strict monotonic intersection:
 * - Boolean capabilities (`AllowExternalAutoSend`, `AllowInternalAutoSend`,
 *   `AllowAgentDrafting`, `EnableAITriage`): **logical AND** across tiers.
 * - Safety requirement (`RequireApprovalForExternal`): **logical OR** across tiers.
 * - Numeric ceilings (`MaxAutoSendsPerHour`, `BodyRetentionDays`): **MIN** across tiers.
 * - Safety floor (`UndoWindowSeconds`): **MAX** across tiers.
 * - Channel allowlist (`AllowedChannelTypeIDsJSON`): **set intersection** across non-null tiers.
 * - Prompt overrides: narrowest non-null tier wins (`User > Role > Department > Organization`).
 */
export function ResolveEffectiveInboxPolicy(
  principal: GovernancePrincipal,
  policies: ReadonlyArray<InboxGovernancePolicyRecord>,
): ResolvedInboxPolicyResult {
  const applicable = SelectApplicablePolicies(principal, policies);
  if (applicable.length === 0) {
    return {
      EffectivePolicy: buildFailClosedBaseline(),
      LockedByTier: {},
      AppliedPolicyIDs: [],
    };
  }

  const first = applicable[0];
  const effective: EffectiveInboxPolicy = {
    AllowExternalAutoSend: first.AllowExternalAutoSend,
    AllowInternalAutoSend: first.AllowInternalAutoSend,
    AllowAgentDrafting: first.AllowAgentDrafting,
    RequireApprovalForExternal: first.RequireApprovalForExternal,
    MaxAutoSendsPerHour: first.MaxAutoSendsPerHour,
    UndoWindowSeconds: first.UndoWindowSeconds,
    ReadDwellMs: first.ReadDwellMs,
    BusyChatCollapseThreshold: first.BusyChatCollapseThreshold,
    BodyRetentionDays: first.BodyRetentionDays,
    AllowedChannelTypeIDs: parseStringList(first.AllowedChannelTypeIDsJSON),
    EnableAITriage: first.EnableAITriage,
    DefaultTriagePromptID: first.DefaultTriagePromptID ?? null,
    DefaultDraftPromptID: first.DefaultDraftPromptID ?? null,
    DefaultEntityLinkPromptID: first.DefaultEntityLinkPromptID ?? null,
    InternalDomains: extractInternalDomains(first.ConfigJSON),
  };

  const lockedByTier: LockedByTierMap = {};
  recordInitialLocks(first, effective, lockedByTier);

  for (let i = 1; i < applicable.length; i++) {
    applyNextPolicyMonotonically(applicable[i], effective, lockedByTier);
  }

  return {
    EffectivePolicy: effective,
    LockedByTier: lockedByTier,
    AppliedPolicyIDs: applicable.map((p) => p.ID),
  };
}

function recordInitialLocks(
  policy: InboxGovernancePolicyRecord,
  effective: EffectiveInboxPolicy,
  locked: LockedByTierMap,
): void {
  if (policy.ScopeLevel === 'User') {
    return;
  }
  if (!effective.AllowExternalAutoSend) locked.AllowExternalAutoSend = policy.ScopeLevel;
  if (!effective.AllowInternalAutoSend) locked.AllowInternalAutoSend = policy.ScopeLevel;
  if (!effective.AllowAgentDrafting) locked.AllowAgentDrafting = policy.ScopeLevel;
  if (!effective.EnableAITriage) locked.EnableAITriage = policy.ScopeLevel;
  if (effective.RequireApprovalForExternal) locked.RequireApprovalForExternal = policy.ScopeLevel;
  if (effective.AllowedChannelTypeIDs !== null) locked.AllowedChannelTypeIDs = policy.ScopeLevel;
  locked.MaxAutoSendsPerHour = policy.ScopeLevel;
  locked.UndoWindowSeconds = policy.ScopeLevel;
  locked.BodyRetentionDays = policy.ScopeLevel;
}

function applyNextPolicyMonotonically(
  policy: InboxGovernancePolicyRecord,
  effective: EffectiveInboxPolicy,
  locked: LockedByTierMap,
): void {
  const isUpperTier = policy.ScopeLevel !== 'User';

  // Logical AND for capabilities (lower tier can tighten true -> false, NEVER weaken false -> true)
  applyBooleanCapability(policy, 'AllowExternalAutoSend', effective, locked, isUpperTier);
  applyBooleanCapability(policy, 'AllowInternalAutoSend', effective, locked, isUpperTier);
  applyBooleanCapability(policy, 'AllowAgentDrafting', effective, locked, isUpperTier);
  applyBooleanCapability(policy, 'EnableAITriage', effective, locked, isUpperTier);

  // Logical OR for safety requirements (lower tier can require approval, NEVER disable it)
  if (!effective.RequireApprovalForExternal && policy.RequireApprovalForExternal) {
    effective.RequireApprovalForExternal = true;
    if (isUpperTier) locked.RequireApprovalForExternal = policy.ScopeLevel;
  }

  // MIN for numeric ceilings
  if (policy.MaxAutoSendsPerHour < effective.MaxAutoSendsPerHour) {
    effective.MaxAutoSendsPerHour = policy.MaxAutoSendsPerHour;
    if (isUpperTier) locked.MaxAutoSendsPerHour = policy.ScopeLevel;
  }
  if (policy.BodyRetentionDays < effective.BodyRetentionDays) {
    effective.BodyRetentionDays = policy.BodyRetentionDays;
    if (isUpperTier) locked.BodyRetentionDays = policy.ScopeLevel;
  }

  // MAX for safety floor (Undo grace window)
  if (policy.UndoWindowSeconds > effective.UndoWindowSeconds) {
    effective.UndoWindowSeconds = policy.UndoWindowSeconds;
    if (isUpperTier) locked.UndoWindowSeconds = policy.ScopeLevel;
  }

  // User-tunable UX preferences (non-security)
  effective.ReadDwellMs = policy.ReadDwellMs;
  effective.BusyChatCollapseThreshold = policy.BusyChatCollapseThreshold;

  // Set intersection for AllowedChannelTypeIDs
  const tierChannels = parseStringList(policy.AllowedChannelTypeIDsJSON);
  if (tierChannels !== null) {
    effective.AllowedChannelTypeIDs =
      effective.AllowedChannelTypeIDs === null
        ? tierChannels
        : FilterByUUIDs(effective.AllowedChannelTypeIDs, tierChannels, (id) => id);
    if (isUpperTier && !locked.AllowedChannelTypeIDs) {
      locked.AllowedChannelTypeIDs = policy.ScopeLevel;
    }
  }

  // Narrowest non-null prompt overrides win
  if (policy.DefaultTriagePromptID) effective.DefaultTriagePromptID = policy.DefaultTriagePromptID;
  if (policy.DefaultDraftPromptID) effective.DefaultDraftPromptID = policy.DefaultDraftPromptID;
  if (policy.DefaultEntityLinkPromptID) effective.DefaultEntityLinkPromptID = policy.DefaultEntityLinkPromptID;

  // Merge internal domain allowlists
  const domains = extractInternalDomains(policy.ConfigJSON);
  for (const domain of domains) {
    if (!effective.InternalDomains.includes(domain)) {
      effective.InternalDomains.push(domain);
    }
  }
}

function applyBooleanCapability(
  policy: InboxGovernancePolicyRecord,
  key: 'AllowExternalAutoSend' | 'AllowInternalAutoSend' | 'AllowAgentDrafting' | 'EnableAITriage',
  effective: EffectiveInboxPolicy,
  locked: LockedByTierMap,
  isUpperTier: boolean,
): void {
  if (effective[key] && !policy[key]) {
    effective[key] = false;
    if (isUpperTier && !locked[key]) {
      locked[key] = policy.ScopeLevel;
    }
  }
}

function parseStringList(raw: string | null | undefined): string[] | null {
  if (!raw || !raw.trim()) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
    }
    return null;
  } catch {
    return null;
  }
}

function extractInternalDomains(configJson: string | null | undefined): string[] {
  if (!configJson || !configJson.trim()) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(configJson);
    if (parsed && typeof parsed === 'object' && 'InternalDomains' in parsed) {
      const list = (parsed as { InternalDomains?: unknown }).InternalDomains;
      if (Array.isArray(list)) {
        return list
          .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
          .map((d) => d.trim().toLowerCase());
      }
    }
    return [];
  } catch {
    return [];
  }
}

/**
 * Evaluate whether an agent-initiated send is permitted under the resolved policy.
 */
export function EvaluateSendGovernance(
  resolved: ResolvedInboxPolicyResult,
  channelTypeId: string,
  hasExternalRecipient: boolean,
  recentAutoSendsLastHour: number,
  isAgentInitiated: boolean,
): SendGovernanceDecision {
  const policy = resolved.EffectivePolicy;
  const reasons: string[] = [];

  const channelAllowed =
    policy.AllowedChannelTypeIDs === null ||
    policy.AllowedChannelTypeIDs.some((id) => UUIDsEqual(id, channelTypeId));
  if (!channelAllowed) {
    reasons.push(`Channel type '${channelTypeId}' is not permitted by active governance policy.`);
  }

  let requiresApproval = false;
  let rateLimitExceeded = false;

  if (isAgentInitiated) {
    if (hasExternalRecipient && !policy.AllowExternalAutoSend) {
      requiresApproval = true;
      reasons.push('External autonomous send is disabled by effective governance policy.');
    }
    if (hasExternalRecipient && policy.RequireApprovalForExternal) {
      requiresApproval = true;
      reasons.push('Effective governance policy requires explicit human approval for external sends.');
    }
    if (!hasExternalRecipient && !policy.AllowInternalAutoSend) {
      requiresApproval = true;
      reasons.push('Internal autonomous send is disabled by effective governance policy.');
    }
    if (policy.MaxAutoSendsPerHour <= 0 || recentAutoSendsLastHour >= policy.MaxAutoSendsPerHour) {
      rateLimitExceeded = true;
      requiresApproval = true;
      reasons.push(`Hourly auto-send cap reached (${recentAutoSendsLastHour}/${policy.MaxAutoSendsPerHour}).`);
    }
  }

  const allowedToSend = channelAllowed && !requiresApproval && !rateLimitExceeded;
  return {
    AllowedToSend: allowedToSend,
    RequiresApproval: requiresApproval || !channelAllowed,
    IsExternal: hasExternalRecipient,
    ChannelAllowed: channelAllowed,
    RateLimitExceeded: rateLimitExceeded,
    UndoWindowSeconds: policy.UndoWindowSeconds,
    Reasons: reasons,
    PolicySnapshot: policy,
    AppliedPolicyIDs: resolved.AppliedPolicyIDs,
  };
}

/**
 * Load active `MJ: Inbox Governance Policies` rows under `user` and resolve the
 * monotonic effective policy.
 */
export async function LoadAndResolveEffectiveInboxPolicy(
  provider: IMetadataProvider,
  user: UserInfo,
  departmentKey?: string | null,
): Promise<ResolvedInboxPolicyResult> {
  const rv = RunView.FromMetadataProvider(provider);
  const result = await rv.RunView<InboxGovernancePolicyRecord>(
    {
      EntityName: 'MJ: Inbox Governance Policies',
      ExtraFilter: 'IsActive = 1',
      ResultType: 'simple',
    },
    user,
  );
  if (!result.Success) {
    throw new Error(`Failed to load Inbox governance policies: ${result.ErrorMessage}`);
  }

  const roleIds = user.UserRoles?.map((r) => r.RoleID) ?? [];
  return ResolveEffectiveInboxPolicy(
    {
      UserID: user.ID,
      RoleIDs: roleIds,
      DepartmentKey: departmentKey ?? null,
    },
    result.Results,
  );
}
