/**
 * Pure L0 3-Tier Monotonic Governance Settings resolver (`Organization` -> `Department` -> `Role` -> `User`).
 * Computes effective values, lock badges (`LockedByTier`), and validates user override bounds.
 */

import type {
  InboxEffectiveGovernanceState,
  InboxGovernancePolicyModel,
  InboxGovernanceScopeLevel,
  InboxGovernanceTierRow,
  InboxLockedByTierMap,
} from '../types/inbox-models.js';

/** Default undo window in seconds when no policy rows exist (0 = send immediately). */
export const DEFAULT_GOVERNANCE_UNDO_SECONDS = 0; // immediate send by default; users or admins may configure an undo delay

/** Default read dwell in milliseconds before marking a thread read. */
export const DEFAULT_GOVERNANCE_READ_DWELL_MS = 1500; // prevents accidental mark-read while skimming

/** Default busy-chat collapse threshold in messages/hour. */
export const DEFAULT_GOVERNANCE_BUSY_CHAT_THRESHOLD = 5; // collapses high-velocity unmentioned rooms

/** Default body retention window in days. */
export const DEFAULT_GOVERNANCE_RETENTION_DAYS = 90; // balanced default retention ceiling

const SCOPE_RANK: Readonly<Record<InboxGovernanceScopeLevel, number>> = {
  Organization: 1,
  Department: 2,
  Role: 3,
  User: 4,
};

/** Return the fail-closed baseline governance policy. */
export function CreateFailClosedGovernancePolicy(): InboxGovernancePolicyModel {
  return {
    AllowExternalAutoSend: false,
    AllowInternalAutoSend: false,
    AllowAgentDrafting: true,
    RequireApprovalForExternal: true,
    RequireExternalSendConfirm: false,
    MaxAutoSendsPerHour: 0,
    UndoWindowSeconds: DEFAULT_GOVERNANCE_UNDO_SECONDS,
    ReadDwellMs: DEFAULT_GOVERNANCE_READ_DWELL_MS,
    BusyChatCollapseThreshold: DEFAULT_GOVERNANCE_BUSY_CHAT_THRESHOLD,
    BodyRetentionDays: DEFAULT_GOVERNANCE_RETENTION_DAYS,
    EnableAITriage: false,
    DefaultTriagePromptID: null,
    DefaultDraftPromptID: null,
    DefaultEntityLinkPromptID: null,
    InternalDomains: [],
    AllowAutoDisposition: false,
    AllowAutoWorkflows: true,
    AllowSmartModelOverride: true,
    AllowProviderWriteback: true,
    AllowedProviderActionKeys: null,
    AllowedWorkflowAgentIDs: null,
  };
}

/**
 * Resolve effective governance policy monotonically across `Organization -> Department -> Role -> User`.
 * Lower tiers can only tighten (never loosen) upper-tier security controls.
 */
export function ResolveMonotonicGovernancePolicy(
  tiers: ReadonlyArray<InboxGovernanceTierRow>,
): InboxEffectiveGovernanceState {
  const active = tiers
    .filter((t) => t.IsActive)
    .slice()
    .sort((a, b) => {
      const rankDiff = SCOPE_RANK[a.ScopeLevel] - SCOPE_RANK[b.ScopeLevel];
      return rankDiff !== 0 ? rankDiff : a.Priority - b.Priority;
    });

  if (active.length === 0) {
    return {
      EffectivePolicy: CreateFailClosedGovernancePolicy(),
      LockedByTier: {
        AllowExternalAutoSend: 'Organization',
        RequireApprovalForExternal: 'Organization',
        MaxAutoSendsPerHour: 'Organization',
      },
      AppliedPolicyIDs: [],
    };
  }

  const effective: InboxGovernancePolicyModel = {
    ...CreateFailClosedGovernancePolicy(),
    AllowExternalAutoSend: true,
    AllowInternalAutoSend: true,
    AllowAgentDrafting: true,
    RequireApprovalForExternal: false,
    RequireExternalSendConfirm: false,
    MaxAutoSendsPerHour: Number.MAX_SAFE_INTEGER,
    UndoWindowSeconds: 0,
    EnableAITriage: true,
  };
  const lockedByTier: InboxLockedByTierMap = {};
  const appliedIDs: string[] = [];

  for (const row of active) {
    appliedIDs.push(row.ID);
    applyTierRow(effective, lockedByTier, row.ScopeLevel, row.Policy);
  }

  if (effective.MaxAutoSendsPerHour === Number.MAX_SAFE_INTEGER) {
    effective.MaxAutoSendsPerHour = 0;
  }
  if (effective.UndoWindowSeconds === 0) {
    effective.UndoWindowSeconds = DEFAULT_GOVERNANCE_UNDO_SECONDS;
  }

  return {
    EffectivePolicy: effective,
    LockedByTier: lockedByTier,
    AppliedPolicyIDs: appliedIDs,
  };
}

function applyTierRow(
  effective: InboxGovernancePolicyModel,
  lockedByTier: InboxLockedByTierMap,
  scope: InboxGovernanceScopeLevel,
  patch: Partial<InboxGovernancePolicyModel>,
): void {
  // Boolean capabilities that tighten toward `false`
  if (patch.AllowExternalAutoSend === false) {
    effective.AllowExternalAutoSend = false;
    if (!lockedByTier.AllowExternalAutoSend && scope !== 'User') {
      lockedByTier.AllowExternalAutoSend = scope;
    }
  }
  if (patch.AllowInternalAutoSend === false) {
    effective.AllowInternalAutoSend = false;
    if (!lockedByTier.AllowInternalAutoSend && scope !== 'User') {
      lockedByTier.AllowInternalAutoSend = scope;
    }
  }
  if (patch.AllowAgentDrafting === false) {
    effective.AllowAgentDrafting = false;
    if (!lockedByTier.AllowAgentDrafting && scope !== 'User') {
      lockedByTier.AllowAgentDrafting = scope;
    }
  }
  if (patch.EnableAITriage === false) {
    effective.EnableAITriage = false;
    if (!lockedByTier.EnableAITriage && scope !== 'User') {
      lockedByTier.EnableAITriage = scope;
    }
  }
  if (patch.AllowAutoDisposition === false) {
    effective.AllowAutoDisposition = false;
    if (!lockedByTier.AllowAutoDisposition && scope !== 'User') {
      lockedByTier.AllowAutoDisposition = scope;
    }
  }
  if (patch.AllowAutoWorkflows === false) {
    effective.AllowAutoWorkflows = false;
    if (!lockedByTier.AllowAutoWorkflows && scope !== 'User') {
      lockedByTier.AllowAutoWorkflows = scope;
    }
  }
  if (patch.AllowSmartModelOverride === false) {
    effective.AllowSmartModelOverride = false;
    if (!lockedByTier.AllowSmartModelOverride && scope !== 'User') {
      lockedByTier.AllowSmartModelOverride = scope;
    }
  }
  if (patch.AllowProviderWriteback === false) {
    effective.AllowProviderWriteback = false;
    if (!lockedByTier.AllowProviderWriteback && scope !== 'User') {
      lockedByTier.AllowProviderWriteback = scope;
    }
  }

  // Boolean guardrails that tighten toward `true`
  if (patch.RequireApprovalForExternal === true) {
    effective.RequireApprovalForExternal = true;
    if (!lockedByTier.RequireApprovalForExternal && scope !== 'User') {
      lockedByTier.RequireApprovalForExternal = scope;
    }
  }
  if (patch.RequireExternalSendConfirm === true) {
    effective.RequireExternalSendConfirm = true;
    if (!lockedByTier.RequireExternalSendConfirm && scope !== 'User') {
      lockedByTier.RequireExternalSendConfirm = scope;
    }
  }

  // Numeric ceilings (monotonic MIN)
  if (typeof patch.MaxAutoSendsPerHour === 'number') {
    const clamped = Math.max(0, Math.floor(patch.MaxAutoSendsPerHour));
    if (clamped < effective.MaxAutoSendsPerHour) {
      effective.MaxAutoSendsPerHour = clamped;
      if (scope !== 'User') {
        lockedByTier.MaxAutoSendsPerHour = scope;
      }
    }
  }
  if (typeof patch.BodyRetentionDays === 'number') {
    const clamped = Math.max(1, Math.floor(patch.BodyRetentionDays));
    if (clamped < effective.BodyRetentionDays) {
      effective.BodyRetentionDays = clamped;
      if (scope !== 'User') {
        lockedByTier.BodyRetentionDays = scope;
      }
    }
  }

  // Numeric floors (monotonic MAX)
  if (typeof patch.UndoWindowSeconds === 'number') {
    const clamped = Math.max(0, Math.floor(patch.UndoWindowSeconds));
    if (clamped > effective.UndoWindowSeconds) {
      effective.UndoWindowSeconds = clamped;
      if (scope !== 'User') {
        lockedByTier.UndoWindowSeconds = scope;
      }
    }
  }

  if (typeof patch.ReadDwellMs === 'number') {
    effective.ReadDwellMs = Math.max(0, Math.floor(patch.ReadDwellMs));
  }
  if (typeof patch.BusyChatCollapseThreshold === 'number') {
    effective.BusyChatCollapseThreshold = Math.max(1, Math.floor(patch.BusyChatCollapseThreshold));
  }
  if (patch.DefaultTriagePromptID !== undefined) {
    effective.DefaultTriagePromptID = patch.DefaultTriagePromptID;
  }
  if (patch.DefaultDraftPromptID !== undefined) {
    effective.DefaultDraftPromptID = patch.DefaultDraftPromptID;
  }
  if (patch.DefaultEntityLinkPromptID !== undefined) {
    effective.DefaultEntityLinkPromptID = patch.DefaultEntityLinkPromptID;
  }
  if (Array.isArray(patch.InternalDomains) && patch.InternalDomains.length > 0) {
    effective.InternalDomains = [...patch.InternalDomains];
  }
}

/** Check whether a governance field is locked by an upper tier above `User`. */
export function IsGovernanceFieldLocked(
  state: InboxEffectiveGovernanceState,
  field: keyof InboxGovernancePolicyModel,
): boolean {
  const tier = state.LockedByTier[field];
  return tier !== undefined && tier !== 'User';
}

/**
 * Sanitize a proposed user-tier settings edit before submission.
 *
 * Boolean fields locked to their terminal values by an upper tier (`Organization`,
 * `Department`, `Role`) are omitted. Numeric fields (`MaxAutoSendsPerHour`,
 * `UndoWindowSeconds`) are normalized to non-negative integers without clamping against
 * `state.EffectivePolicy`: `EffectivePolicy` already incorporates the user's own saved
 * row, so clamping against it creates a one-way ratchet that prevents users from raising
 * their own cap or lowering their own undo window within upper-tier limits. Upper-tier
 * monotonic bounds are enforced authoritatively by `ResolveMonotonicGovernancePolicy` and
 * the server resolver.
 */
export function ClampUserGovernancePatch(
  state: InboxEffectiveGovernanceState,
  proposed: Partial<InboxGovernancePolicyModel>,
): Partial<InboxGovernancePolicyModel> {
  const result: Partial<InboxGovernancePolicyModel> = {};

  if (proposed.AllowExternalAutoSend !== undefined && !IsGovernanceFieldLocked(state, 'AllowExternalAutoSend')) {
    result.AllowExternalAutoSend = proposed.AllowExternalAutoSend;
  }
  if (proposed.AllowInternalAutoSend !== undefined && !IsGovernanceFieldLocked(state, 'AllowInternalAutoSend')) {
    result.AllowInternalAutoSend = proposed.AllowInternalAutoSend;
  }
  if (proposed.AllowAgentDrafting !== undefined && !IsGovernanceFieldLocked(state, 'AllowAgentDrafting')) {
    result.AllowAgentDrafting = proposed.AllowAgentDrafting;
  }
  if (proposed.RequireApprovalForExternal !== undefined && !IsGovernanceFieldLocked(state, 'RequireApprovalForExternal')) {
    result.RequireApprovalForExternal = proposed.RequireApprovalForExternal;
  }
  if (proposed.EnableAITriage !== undefined && !IsGovernanceFieldLocked(state, 'EnableAITriage')) {
    result.EnableAITriage = proposed.EnableAITriage;
  }
  if (typeof proposed.MaxAutoSendsPerHour === 'number' && Number.isFinite(proposed.MaxAutoSendsPerHour)) {
    result.MaxAutoSendsPerHour = Math.max(0, Math.floor(proposed.MaxAutoSendsPerHour));
  }
  if (typeof proposed.UndoWindowSeconds === 'number' && Number.isFinite(proposed.UndoWindowSeconds)) {
    result.UndoWindowSeconds = Math.max(0, Math.floor(proposed.UndoWindowSeconds));
  }
  if (typeof proposed.ReadDwellMs === 'number' && Number.isFinite(proposed.ReadDwellMs)) {
    result.ReadDwellMs = Math.max(0, Math.floor(proposed.ReadDwellMs));
  }
  if (typeof proposed.BusyChatCollapseThreshold === 'number' && Number.isFinite(proposed.BusyChatCollapseThreshold)) {
    result.BusyChatCollapseThreshold = Math.max(1, Math.floor(proposed.BusyChatCollapseThreshold));
  }
  if (proposed.DefaultTriagePromptID !== undefined) {
    result.DefaultTriagePromptID = proposed.DefaultTriagePromptID;
  }
  if (proposed.DefaultDraftPromptID !== undefined) {
    result.DefaultDraftPromptID = proposed.DefaultDraftPromptID;
  }

  return result;
}
