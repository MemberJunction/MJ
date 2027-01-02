import { FilterByUUIDs, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { CompositeKey, RunView } from '@memberjunction/core';
import { domainToASCII } from 'node:url';

/** Environment variable specifying organization-owned internal email domains (comma/semicolon/whitespace separated). */
export const INBOX_INTERNAL_DOMAINS_ENV = 'INBOX_INTERNAL_DOMAINS';

/** `MJ: Application Settings.Name` storing organization-owned internal email domains (comma-separated or JSON array). */
export const INBOX_INTERNAL_DOMAINS_SETTING_NAME = 'Inbox.InternalDomains';

/** Microsoft Personal Account (MSA / Outlook.com / Live.com) tenant ID — must never be treated as an enterprise tenant. */
export const MICROSOFT_PERSONAL_ACCOUNT_TENANT_ID = '9188040d-6c67-4c5b-b112-36a304b66dad';

/**
 * Consumer and public ISP email domains that MUST NEVER be inferred as internal organization
 * domains or accepted into Organization `InternalDomains` configuration.
 */
export const CONSUMER_EMAIL_DOMAINS: ReadonlySet<string> = new Set([
  'gmail.com',
  'googlemail.com',
  'outlook.com',
  'outlook.co.uk',
  'hotmail.com',
  'hotmail.co.uk',
  'live.com',
  'live.co.uk',
  'msn.com',
  'yahoo.com',
  'yahoo.co.uk',
  'ymail.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'aol.com',
  'proton.me',
  'protonmail.com',
  'pm.me',
  'fastmail.com',
  'zoho.com',
  'gmx.com',
  'gmx.de',
  'web.de',
  'mail.com',
  'hey.com',
  'tuta.io',
  'tutanota.com',
  'comcast.net',
  'verizon.net',
  'att.net',
  'sbcglobal.net',
  'cox.net',
  'qq.com',
  '163.com',
]);

/** Common multi-part public suffixes that must never be registered alone as an internal domain. */
const COMMON_MULTI_PART_PUBLIC_SUFFIXES: ReadonlySet<string> = new Set([
  'co.uk',
  'org.uk',
  'ac.uk',
  'gov.uk',
  'com.au',
  'net.au',
  'org.au',
  'co.nz',
  'co.jp',
  'co.in',
  'com.br',
  'com.mx',
  'com.sg',
  'com.hk',
  'co.za',
  'onmicrosoft.com',
]);

const DOMAIN_LABEL_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** Linear-time trim of leading `@` and trailing `.` characters (avoids polynomial regex backtracking). */
function trimLeadingAtAndTrailingDots(raw: string): string {
  let start = 0;
  let end = raw.length;
  while (start < end && raw.charCodeAt(start) <= 32) start++;
  while (end > start && raw.charCodeAt(end - 1) <= 32) end--;
  while (start < end && raw.charCodeAt(start) === 64 /* '@' */) start++;
  while (end > start && raw.charCodeAt(end - 1) === 46 /* '.' */) end--;
  return raw.slice(start, end);
}

/** Result of normalizing and validating a candidate list of internal email domains. */
export interface NormalizedInternalDomainsResult {
  Valid: string[];
  Rejected: Array<{ Raw: string; Reason: string }>;
}

/**
 * Normalize and validate organization `InternalDomains` entries:
 * - Lowercases, strips leading `@`, converts Unicode labels via IDNA/Punycode (`domainToASCII`)
 * - Allows exact domains (`northstar.example`) and explicit subdomain wildcards (`*.northstar.example`)
 * - Rejects bare `*`, single-label TLDs (`com`), common public suffixes (`co.uk`, `onmicrosoft.com`),
 *   malformed hostname labels, and known consumer/ISP domains (`gmail.com`, `outlook.com`, `comcast.net`, etc.).
 */
export function NormalizeAndValidateInternalDomains(
  rawList: ReadonlyArray<string>,
): NormalizedInternalDomainsResult {
  const seen = new Set<string>();
  const valid: string[] = [];
  const rejected: Array<{ Raw: string; Reason: string }> = [];

  for (const raw of rawList) {
    if (typeof raw !== 'string') {
      continue;
    }
    const trimmed = trimLeadingAtAndTrailingDots(raw);
    if (!trimmed) {
      continue;
    }
    const isWildcard = trimmed.startsWith('*.');
    const hostPortion = isWildcard ? trimmed.slice(2) : trimmed;
    if (!hostPortion || hostPortion.includes('*') || /\s|[/\\:@]/.test(hostPortion)) {
      rejected.push({ Raw: raw, Reason: 'Invalid domain syntax (use domain.tld or *.domain.tld).' });
      continue;
    }
    const ascii = domainToASCII(hostPortion).toLowerCase();
    if (!ascii) {
      rejected.push({ Raw: raw, Reason: 'Domain failed IDNA/ASCII normalization.' });
      continue;
    }
    const labels = ascii.split('.');
    if (labels.length < 2 || labels.some((label) => !DOMAIN_LABEL_REGEX.test(label))) {
      rejected.push({ Raw: raw, Reason: 'Domain must contain at least two valid DNS labels.' });
      continue;
    }
    if (COMMON_MULTI_PART_PUBLIC_SUFFIXES.has(ascii)) {
      rejected.push({ Raw: raw, Reason: `Public suffix '${ascii}' cannot be marked as an internal domain.` });
      continue;
    }
    if (CONSUMER_EMAIL_DOMAINS.has(ascii)) {
      rejected.push({ Raw: raw, Reason: `Consumer/ISP domain '${ascii}' cannot be marked as an internal domain.` });
      continue;
    }
    const normalized = isWildcard ? `*.${ascii}` : ascii;
    if (!seen.has(normalized)) {
      seen.add(normalized);
      valid.push(normalized);
    }
  }
  return { Valid: valid, Rejected: rejected };
}

/**
 * Parse a string value from `INBOX_INTERNAL_DOMAINS` env or `MJ: Application Settings` (`Inbox.InternalDomains`).
 * Accepts either a JSON array of strings (`["northstar.example","memberjunction.com"]`) or a
 * comma/semicolon/whitespace-separated list (`northstar.example, memberjunction.com`).
 */
export function ParseInternalDomainsSettingValue(raw: string | null | undefined): string[] {
  if (!raw || !raw.trim()) {
    return [];
  }
  const trimmed = raw.trim();
  if (trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
      }
    } catch {
      // Fall through to delimiter split
    }
  }
  return trimmed
    .split(/[\s,;]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/**
 * Check whether an email domain matches any entry in `internalDomains` (supporting exact
 * domains like `northstar.example` and explicit subdomain wildcards like `*.northstar.example`).
 */
export function IsDomainInInternalSet(
  domain: string | null | undefined,
  internalDomains: ReadonlyArray<string>,
): boolean {
  const clean = trimLeadingAtAndTrailingDots(domain ?? '').toLowerCase();
  if (!clean || internalDomains.length === 0) {
    return false;
  }
  const asciiDomain = domainToASCII(clean).toLowerCase() || clean;
  for (const entry of internalDomains) {
    const cleanEntry = trimLeadingAtAndTrailingDots(entry).toLowerCase();
    if (!cleanEntry) continue;
    if (cleanEntry.startsWith('*.')) {
      const base = cleanEntry.slice(2);
      if (base && asciiDomain.endsWith(`.${base}`) && asciiDomain.length > base.length + 1) {
        return true;
      }
    } else if (asciiDomain === cleanEntry) {
      return true;
    }
  }
  return false;
}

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
  /** Whether human outbound sends to external recipients require explicit confirmation (ConfigJSON.RequireExternalSendConfirm, default false). */
  RequireExternalSendConfirm: boolean;
  MaxAutoSendsPerHour: number;
  UndoWindowSeconds: number;
  ReadDwellMs: number;
  BusyChatCollapseThreshold: number;
  BodyRetentionDays: number | null;
  AllowedChannelTypeIDsJSON?: string | null;
  EnableAITriage: boolean;
  DefaultTriagePromptID?: string | null;
  DefaultDraftPromptID?: string | null;
  DefaultEntityLinkPromptID?: string | null;
  ConfigJSON?: string | null;
  IsActive: boolean;
}

/** Operating mode for Tier 2 Fast Smart Decision Triage (`Active` default, `Shadow` observe-only, `Off` bypass). */
export type InboxFastDecisionMode = 'Active' | 'Shadow' | 'Off';

/**
 * Structured configuration stored inside `MJ: Inbox Governance Policies.ConfigJSON`.
 * All fields are optional for 100% backward compatibility with existing policy rows.
 */
export interface InboxPolicyConfig {
  /** Whether human outbound sends to external recipients require explicit confirmation. */
  RequireExternalSendConfirm?: boolean;
  /** Alias accepted for {@link RequireExternalSendConfirm}. */
  RequireExternalConfirmation?: boolean;
  /** Organization-owned internal email domains (lowercased, without leading `@`). */
  InternalDomains?: string[];
  /** Non-monotonic UX fields explicitly set by a `ScopeLevel = 'User'` policy row. */
  ExplicitOverrides?: ExplicitUserGovernanceField[];
  /**
   * Monotonic AND ceiling gating autonomous Archive / Snooze / Collapse dispositions from AI triage.
   * Defaults to `false` at the Organization ceiling unless explicitly opted in.
   */
  AllowAutoDisposition?: boolean;
  /**
   * Monotonic AND ceiling gating user-approved compiled workflow actions (`ProviderActions`,
   * `TriggerActionID`, `TriggerAgentID`). Defaults to `true`.
   */
  AllowAutoWorkflows?: boolean;
  /**
   * Monotonic AND ceiling gating second-pass Smart-Model Final Override triage calls.
   * Defaults to `true`.
   */
  AllowSmartModelOverride?: boolean;
  /**
   * Monotonic AND ceiling gating local source-provider mutations (move folder, flag, categories, reactions).
   * Defaults to `true`.
   */
  AllowProviderWriteback?: boolean;
  /**
   * Monotonic set intersection allowlist of provider action keys (`null` = all non-broadcast actions allowed).
   */
  AllowedProviderActionKeys?: string[] | null;
  /**
   * Monotonic UUID set intersection allowlist of `MJ: AI Agents` IDs permitted in compiled workflows
   * (`null` = any agent the principal may execute).
   */
  AllowedWorkflowAgentIDs?: string[] | null;
  /**
   * Monotonic operating mode for Tier 2 Fast Smart Decision Triage (`Active` default -> `Shadow` -> `Off`).
   * Upper tiers may tighten (`Active -> Shadow -> Off`); lower tiers may never weaken an upper tier.
   */
  FastDecisionMode?: InboxFastDecisionMode;
}

/**
 * Risk classification of a declarative channel-provider action.
 * Mirrors `ProviderActionRiskLevel` in `base-channel-provider.ts` without introducing a circular import.
 */
export type GovernanceProviderActionRiskLevel = 'ReadOnly' | 'LocalMutation' | 'ExternalBroadcast';

/**
 * Decision emitted by {@link EvaluateProviderActionGovernance} before executing a declared provider action.
 */
export interface ProviderActionGovernanceDecision {
  Allowed: boolean;
  RequiresConfirmation: boolean;
  Reasons: string[];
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
  /** Whether human outbound sends to external recipients require explicit confirmation (ConfigJSON.RequireExternalSendConfirm, default false). */
  RequireExternalSendConfirm: boolean;
  /** Whether AI triage may automatically apply Archive / Snooze / Collapse dispositions (default false at org ceiling). */
  AllowAutoDisposition: boolean;
  /** Whether compiled deterministic rules may trigger workflows/actions/agents (default true). */
  AllowAutoWorkflows: boolean;
  /** Whether second-pass Smart-Model Final Override triage is permitted (default true). */
  AllowSmartModelOverride: boolean;
  /** Whether local write-back provider actions (move, flag, categories, react) are permitted (default true). */
  AllowProviderWriteback: boolean;
  /** Monotonic allowlist of provider action keys (`null` = all non-broadcast actions allowed). */
  AllowedProviderActionKeys: string[] | null;
  /** Monotonic UUID allowlist of `MJ: AI Agents` IDs permitted in compiled workflows (`null` = any permitted agent). */
  AllowedWorkflowAgentIDs: string[] | null;
  /** Monotonic Tier 2 Fast Decision operating mode (`Active` default, `Shadow` observe-only, `Off` bypass). */
  FastDecisionMode?: InboxFastDecisionMode;
  MaxAutoSendsPerHour: number;
  UndoWindowSeconds: number;
  ReadDwellMs: number;
  BusyChatCollapseThreshold: number;
  /** `null` means unlimited/permanent body retention (e.g. dedicated Agent-owned accounts). */
  BodyRetentionDays: number | null;
  /** `null` means unrestricted across all active channel types. */
  AllowedChannelTypeIDs: string[] | null;
  EnableAITriage: boolean;
  DefaultTriagePromptID: string | null;
  DefaultDraftPromptID: string | null;
  DefaultEntityLinkPromptID: string | null;
  InternalDomains: string[];
  /**
   * True when any lower governance tier (`Department`, `Role`, or `User`) explicitly declared
   * `ConfigJSON.InternalDomains` to narrow (including to `[]`) the Organization baseline.
   * When true, account-domain inference MUST NOT re-widen `InternalDomains`.
   */
  InternalDomainsLockedByLowerTier?: boolean;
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
 * Error thrown when a principal has a linked record whose entity carries a department
 * field, but reading that record fails (for example due to RLS or missing read permission).
 * Callers must fail closed rather than dropping Department-tier governance ceilings.
 */
export class InboxDepartmentResolutionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InboxDepartmentResolutionError';
  }
}

/**
 * Principal attributes used when matching Department / Role / User policies.
 */
export interface GovernancePrincipal {
  UserID: string;
  RoleIDs?: ReadonlyArray<string>;
  DepartmentKey?: string | null;
  /**
   * Set when the principal's linked department record could not be read.
   * When true, ALL active Department-tier policies are included monotonically
   * so Department ceilings fail closed instead of being skipped.
   */
  DepartmentLookupFailed?: boolean;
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

/** Fallback default undo window in seconds when no policy rows exist (0 = send immediately). */
const DEFAULT_UNDO_WINDOW_SECONDS = 0; // immediate send by default; users or admins may configure an undo delay

/** Fallback default read dwell duration in milliseconds when no policy rows exist. */
export const DEFAULT_INBOX_READ_DWELL_MS = 1500; // prevents accidental mark-read while skimming threads

/** Fallback default busy-chat collapse threshold when no policy rows exist. */
export const DEFAULT_INBOX_BUSY_CHAT_THRESHOLD = 5; // folds noisy unmentioned rooms above 5 msgs/hr

/** Fallback default encrypted body cache retention window in days. */
const DEFAULT_BODY_RETENTION_DAYS = 90; // balanced default retention ceiling

/**
 * Non-monotonic, `NOT NULL` UX preference fields on `MJ: Inbox Governance Policies`
 * whose `ScopeLevel = 'User'` column values only override upper tiers when explicitly
 * recorded in `ConfigJSON.ExplicitOverrides`.
 */
export type ExplicitUserGovernanceField = 'ReadDwellMs' | 'BusyChatCollapseThreshold';

const EXPLICIT_USER_GOVERNANCE_FIELD_ORDER: ReadonlyArray<ExplicitUserGovernanceField> = [
  'ReadDwellMs',
  'BusyChatCollapseThreshold',
];

const EXPLICIT_USER_GOVERNANCE_FIELDS: ReadonlySet<string> = new Set<string>(
  EXPLICIT_USER_GOVERNANCE_FIELD_ORDER,
);

const EXPLICIT_OVERRIDES_CONFIG_KEY = 'ExplicitOverrides';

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
    RequireExternalSendConfirm: false,
    AllowAutoDisposition: false,
    AllowAutoWorkflows: true,
    AllowSmartModelOverride: true,
    AllowProviderWriteback: true,
    AllowedProviderActionKeys: null,
    AllowedWorkflowAgentIDs: null,
    FastDecisionMode: 'Active',
    MaxAutoSendsPerHour: 0,
    UndoWindowSeconds: DEFAULT_UNDO_WINDOW_SECONDS,
    ReadDwellMs: DEFAULT_INBOX_READ_DWELL_MS,
    BusyChatCollapseThreshold: DEFAULT_INBOX_BUSY_CHAT_THRESHOLD,
    BodyRetentionDays: DEFAULT_BODY_RETENTION_DAYS,
    AllowedChannelTypeIDs: null,
    EnableAITriage: false,
    DefaultTriagePromptID: null,
    DefaultDraftPromptID: null,
    DefaultEntityLinkPromptID: null,
    InternalDomains: [],
    InternalDomainsLockedByLowerTier: false,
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
          if (principal.DepartmentLookupFailed) {
            return true;
          }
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
 * - Non-monotonic UX preferences (`ReadDwellMs`, `BusyChatCollapseThreshold`): upper tiers
 *   (`Organization`, `Department`, `Role`) apply in tier order; `User` rows apply ONLY the
 *   fields explicitly recorded in `ConfigJSON.ExplicitOverrides` so untouched fields inherit
 *   upper-tier updates instead of freezing.
 */
export function ResolveEffectiveInboxPolicy(
  principal: GovernancePrincipal,
  policies: ReadonlyArray<InboxGovernancePolicyRecord>,
  options?: { BaselineInternalDomains?: ReadonlyArray<string> },
): ResolvedInboxPolicyResult {
  const applicable = SelectApplicablePolicies(principal, policies);
  const orgPolicies = applicable.filter((p) => p.ScopeLevel === 'Organization');
  const nonOrgPolicies = applicable.filter((p) => p.ScopeLevel !== 'Organization');
  const baselineDomains = options?.BaselineInternalDomains
    ? NormalizeAndValidateInternalDomains(options.BaselineInternalDomains).Valid
    : [];

  if (applicable.length === 0) {
    const fallback = buildFailClosedBaseline();
    fallback.InternalDomains = baselineDomains;
    return {
      EffectivePolicy: fallback,
      LockedByTier: {},
      AppliedPolicyIDs: [],
    };
  }

  // Without an active Organization policy row, ALWAYS start from the fail-closed
  // baseline so lower-tier (Department / Role / User) rows can ONLY tighten —
  // never weaken — external auto-send, approval, undo window, or internal domains.
  let effective: EffectiveInboxPolicy;
  const lockedByTier: LockedByTierMap = {};
  let remaining: InboxGovernancePolicyRecord[];

  // Build Organization baseline InternalDomains deterministically as the union of
  // deploy-time/app-setting BaselineInternalDomains and all active Organization policy rows.
  const orgDomainUnion = new Set<string>(baselineDomains);
  for (const orgPolicy of orgPolicies) {
    for (const d of extractInternalDomains(orgPolicy.ConfigJSON)) {
      orgDomainUnion.add(d);
    }
  }

  if (orgPolicies.length > 0) {
    const firstOrg = orgPolicies[0];
    const firstOrgCfg = ParseInboxPolicyConfig(firstOrg.ConfigJSON);
    effective = {
      AllowExternalAutoSend: firstOrg.AllowExternalAutoSend,
      AllowInternalAutoSend: firstOrg.AllowInternalAutoSend,
      AllowAgentDrafting: firstOrg.AllowAgentDrafting,
      RequireApprovalForExternal: firstOrg.RequireApprovalForExternal,
      RequireExternalSendConfirm: extractRequireExternalSendConfirm(firstOrg.ConfigJSON),
      AllowAutoDisposition: firstOrgCfg.AllowAutoDisposition === true,
      AllowAutoWorkflows: firstOrgCfg.AllowAutoWorkflows ?? true,
      AllowSmartModelOverride: firstOrgCfg.AllowSmartModelOverride ?? true,
      AllowProviderWriteback: firstOrgCfg.AllowProviderWriteback ?? true,
      AllowedProviderActionKeys: firstOrgCfg.AllowedProviderActionKeys ?? null,
      AllowedWorkflowAgentIDs: firstOrgCfg.AllowedWorkflowAgentIDs ?? null,
      FastDecisionMode: firstOrgCfg.FastDecisionMode ?? 'Active',
      MaxAutoSendsPerHour: firstOrg.MaxAutoSendsPerHour,
      UndoWindowSeconds: firstOrg.UndoWindowSeconds,
      ReadDwellMs: firstOrg.ReadDwellMs,
      BusyChatCollapseThreshold: firstOrg.BusyChatCollapseThreshold,
      BodyRetentionDays: firstOrg.BodyRetentionDays,
      AllowedChannelTypeIDs: parseStringList(firstOrg.AllowedChannelTypeIDsJSON),
      EnableAITriage: firstOrg.EnableAITriage,
      DefaultTriagePromptID: firstOrg.DefaultTriagePromptID ?? null,
      DefaultDraftPromptID: firstOrg.DefaultDraftPromptID ?? null,
      DefaultEntityLinkPromptID: firstOrg.DefaultEntityLinkPromptID ?? null,
      InternalDomains: Array.from(orgDomainUnion),
      InternalDomainsLockedByLowerTier: false,
    };
    recordInitialLocks(firstOrg, effective, lockedByTier);
    remaining = [...orgPolicies.slice(1), ...nonOrgPolicies];
  } else {
    effective = buildFailClosedBaseline();
    effective.InternalDomains = Array.from(orgDomainUnion);
    lockedByTier.AllowExternalAutoSend = 'Organization';
    lockedByTier.AllowInternalAutoSend = 'Organization';
    lockedByTier.RequireApprovalForExternal = 'Organization';
    lockedByTier.AllowAutoDisposition = 'Organization';
    lockedByTier.MaxAutoSendsPerHour = 'Organization';
    lockedByTier.UndoWindowSeconds = 'Organization';
    lockedByTier.BodyRetentionDays = 'Organization';
    lockedByTier.EnableAITriage = 'Organization';
    remaining = nonOrgPolicies;
  }

  for (const policy of remaining) {
    applyNextPolicyMonotonically(policy, effective, lockedByTier);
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
  if (!effective.AllowAutoDisposition) locked.AllowAutoDisposition = policy.ScopeLevel;
  if (!effective.AllowAutoWorkflows) locked.AllowAutoWorkflows = policy.ScopeLevel;
  if (!effective.AllowSmartModelOverride) locked.AllowSmartModelOverride = policy.ScopeLevel;
  if (!effective.AllowProviderWriteback) locked.AllowProviderWriteback = policy.ScopeLevel;
  if (effective.AllowedProviderActionKeys !== null) locked.AllowedProviderActionKeys = policy.ScopeLevel;
  if (effective.AllowedWorkflowAgentIDs !== null) locked.AllowedWorkflowAgentIDs = policy.ScopeLevel;
  if (effective.FastDecisionMode && effective.FastDecisionMode !== 'Active') {
    locked.FastDecisionMode = policy.ScopeLevel;
  }
  if (effective.RequireApprovalForExternal) locked.RequireApprovalForExternal = policy.ScopeLevel;
  if (effective.RequireExternalSendConfirm) locked.RequireExternalSendConfirm = policy.ScopeLevel;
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

  // Logical AND for ConfigJSON triage/workflow safety ceilings
  const cfg = ParseInboxPolicyConfig(policy.ConfigJSON);
  applyConfigBooleanCeiling(policy.ScopeLevel, 'AllowAutoDisposition', cfg.AllowAutoDisposition, effective, locked, isUpperTier);
  applyConfigBooleanCeiling(policy.ScopeLevel, 'AllowAutoWorkflows', cfg.AllowAutoWorkflows, effective, locked, isUpperTier);
  applyConfigBooleanCeiling(policy.ScopeLevel, 'AllowSmartModelOverride', cfg.AllowSmartModelOverride, effective, locked, isUpperTier);
  applyConfigBooleanCeiling(policy.ScopeLevel, 'AllowProviderWriteback', cfg.AllowProviderWriteback, effective, locked, isUpperTier);

  // Monotonic tightening for Tier 2 FastDecisionMode: Active (0) < Shadow (1) < Off (2)
  if (cfg.FastDecisionMode) {
    const modeRank: Record<InboxFastDecisionMode, number> = { Active: 0, Shadow: 1, Off: 2 };
    const currentMode: InboxFastDecisionMode = effective.FastDecisionMode ?? 'Active';
    if (modeRank[cfg.FastDecisionMode] > modeRank[currentMode]) {
      effective.FastDecisionMode = cfg.FastDecisionMode;
      if (isUpperTier && !locked.FastDecisionMode) {
        locked.FastDecisionMode = policy.ScopeLevel;
      }
    }
  }

  // Set intersection for AllowedProviderActionKeys (case-insensitive)
  if (cfg.AllowedProviderActionKeys !== undefined && cfg.AllowedProviderActionKeys !== null) {
    effective.AllowedProviderActionKeys =
      effective.AllowedProviderActionKeys === null
        ? [...cfg.AllowedProviderActionKeys]
        : intersectCaseInsensitiveKeys(effective.AllowedProviderActionKeys, cfg.AllowedProviderActionKeys);
    if (isUpperTier && !locked.AllowedProviderActionKeys) {
      locked.AllowedProviderActionKeys = policy.ScopeLevel;
    }
  }

  // UUID set intersection for AllowedWorkflowAgentIDs
  if (cfg.AllowedWorkflowAgentIDs !== undefined && cfg.AllowedWorkflowAgentIDs !== null) {
    effective.AllowedWorkflowAgentIDs =
      effective.AllowedWorkflowAgentIDs === null
        ? [...cfg.AllowedWorkflowAgentIDs]
        : FilterByUUIDs(effective.AllowedWorkflowAgentIDs, cfg.AllowedWorkflowAgentIDs, (id) => id);
    if (isUpperTier && !locked.AllowedWorkflowAgentIDs) {
      locked.AllowedWorkflowAgentIDs = policy.ScopeLevel;
    }
  }

  // Logical OR for safety requirements (lower tier can require approval/confirmation, NEVER disable it)
  if (!effective.RequireApprovalForExternal && policy.RequireApprovalForExternal) {
    effective.RequireApprovalForExternal = true;
    if (isUpperTier) locked.RequireApprovalForExternal = policy.ScopeLevel;
  }
  if (!effective.RequireExternalSendConfirm && extractRequireExternalSendConfirm(policy.ConfigJSON)) {
    effective.RequireExternalSendConfirm = true;
    if (isUpperTier) locked.RequireExternalSendConfirm = policy.ScopeLevel;
  }

  // MIN for numeric ceilings
  if (policy.MaxAutoSendsPerHour < effective.MaxAutoSendsPerHour) {
    effective.MaxAutoSendsPerHour = policy.MaxAutoSendsPerHour;
    if (isUpperTier) locked.MaxAutoSendsPerHour = policy.ScopeLevel;
  }
  if (
    policy.BodyRetentionDays !== null &&
    (effective.BodyRetentionDays === null || policy.BodyRetentionDays < effective.BodyRetentionDays)
  ) {
    effective.BodyRetentionDays = policy.BodyRetentionDays;
    if (isUpperTier) locked.BodyRetentionDays = policy.ScopeLevel;
  }

  // MAX for safety floor (Undo grace window)
  if (policy.UndoWindowSeconds > effective.UndoWindowSeconds) {
    effective.UndoWindowSeconds = policy.UndoWindowSeconds;
    if (isUpperTier) locked.UndoWindowSeconds = policy.ScopeLevel;
  }

  // User-tunable UX preferences (non-security):
  // Upper tiers (Organization / Department / Role) apply in tier order.
  // Because ReadDwellMs and BusyChatCollapseThreshold are NOT NULL columns without a
  // monotonic identity value, User rows only override fields explicitly marked in ConfigJSON.
  if (isUpperTier) {
    effective.ReadDwellMs = policy.ReadDwellMs;
    effective.BusyChatCollapseThreshold = policy.BusyChatCollapseThreshold;
  } else {
    const explicitOverrides = ExtractExplicitUserGovernanceOverrides(policy.ConfigJSON);
    if (explicitOverrides.has('ReadDwellMs')) {
      effective.ReadDwellMs = policy.ReadDwellMs;
    }
    if (explicitOverrides.has('BusyChatCollapseThreshold')) {
      effective.BusyChatCollapseThreshold = policy.BusyChatCollapseThreshold;
    }
  }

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

  // InternalDomains baseline is the Organization union (built before the loop); lower tiers
  // may ONLY narrow (intersect), NEVER expand the internal domain list, and explicitly declaring
  // InternalDomains on a lower tier locks out account-domain inference so narrowing to [] sticks.
  const hasExplicitInternalDomains = hasInternalDomainsField(policy.ConfigJSON);
  if (hasExplicitInternalDomains && policy.ScopeLevel !== 'Organization') {
    const tierDomains = extractInternalDomains(policy.ConfigJSON);
    effective.InternalDomains = effective.InternalDomains.filter((d) => tierDomains.includes(d));
    effective.InternalDomainsLockedByLowerTier = true;
    if (isUpperTier && !locked.InternalDomains) {
      locked.InternalDomains = policy.ScopeLevel;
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

type ConfigBooleanCeilingKey =
  | 'AllowAutoDisposition'
  | 'AllowAutoWorkflows'
  | 'AllowSmartModelOverride'
  | 'AllowProviderWriteback';

function applyConfigBooleanCeiling(
  scope: GovernanceScopeLevel,
  key: ConfigBooleanCeilingKey,
  tierValue: boolean | undefined,
  effective: EffectiveInboxPolicy,
  locked: LockedByTierMap,
  isUpperTier: boolean,
): void {
  if (effective[key] && tierValue === false) {
    effective[key] = false;
    if (isUpperTier && !locked[key]) {
      locked[key] = scope;
    }
  }
}

function intersectCaseInsensitiveKeys(
  current: ReadonlyArray<string>,
  incoming: ReadonlyArray<string>,
): string[] {
  const incomingLower = new Set(incoming.map((k) => k.trim().toLowerCase()).filter(Boolean));
  return current.filter((k) => incomingLower.has(k.trim().toLowerCase()));
}

function parseOptionalStringAllowlist(
  obj: Record<string, unknown>,
  key: string,
): string[] | null | undefined {
  if (!(key in obj)) {
    return undefined;
  }
  const raw = obj[key];
  if (raw === null || raw === undefined) {
    return null;
  }
  if (!Array.isArray(raw)) {
    // Malformed non-array allowlist MUST fail closed (deny all).
    return [];
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const cleaned = item.trim();
    if (!cleaned) continue;
    const lower = cleaned.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(cleaned);
  }
  return out;
}

/**
 * Parse the optional structured {@link InboxPolicyConfig} stored in `MJ: Inbox Governance Policies.ConfigJSON`.
 * Unknown or absent fields remain `undefined`; malformed allowlists fail closed to `[]`.
 */
export function ParseInboxPolicyConfig(configJson: string | null | undefined): InboxPolicyConfig {
  const obj = parseConfigObject(configJson);
  if (!obj) {
    return {};
  }
  const out: InboxPolicyConfig = {};
  if (typeof obj['RequireExternalSendConfirm'] === 'boolean') {
    out.RequireExternalSendConfirm = obj['RequireExternalSendConfirm'];
  }
  if (typeof obj['RequireExternalConfirmation'] === 'boolean') {
    out.RequireExternalConfirmation = obj['RequireExternalConfirmation'];
  }
  if (typeof obj['AllowAutoDisposition'] === 'boolean') {
    out.AllowAutoDisposition = obj['AllowAutoDisposition'];
  }
  if (typeof obj['AllowAutoWorkflows'] === 'boolean') {
    out.AllowAutoWorkflows = obj['AllowAutoWorkflows'];
  }
  if (typeof obj['AllowSmartModelOverride'] === 'boolean') {
    out.AllowSmartModelOverride = obj['AllowSmartModelOverride'];
  }
  if (typeof obj['AllowProviderWriteback'] === 'boolean') {
    out.AllowProviderWriteback = obj['AllowProviderWriteback'];
  }
  const allowedActions = parseOptionalStringAllowlist(obj, 'AllowedProviderActionKeys');
  if (allowedActions !== undefined) {
    out.AllowedProviderActionKeys = allowedActions;
  }
  const allowedAgents = parseOptionalStringAllowlist(obj, 'AllowedWorkflowAgentIDs');
  if (allowedAgents !== undefined) {
    out.AllowedWorkflowAgentIDs = allowedAgents;
  }
  if (typeof obj['FastDecisionMode'] === 'string') {
    const normalizedMode = obj['FastDecisionMode'].trim().toLowerCase();
    if (normalizedMode === 'active') out.FastDecisionMode = 'Active';
    else if (normalizedMode === 'shadow') out.FastDecisionMode = 'Shadow';
    else if (normalizedMode === 'off') out.FastDecisionMode = 'Off';
  }
  return out;
}

/**
 * Evaluate whether executing a declared channel-provider action is permitted under the
 * resolved monotonic governance policy.
 *
 * Fail-closed invariants:
 * - Any `ExternalBroadcast` action ALWAYS requires explicit human confirmation (`RequiresConfirmation: true`)
 *   and is NEVER allowed to execute autonomously or bypass {@link EvaluateSendGovernance}.
 * - `LocalMutation` actions require `AllowProviderWriteback === true`.
 * - Non-null `AllowedProviderActionKeys` restricts execution strictly to listed `ActionKey` values.
 * - Autonomous workflow execution additionally requires `AllowAutoWorkflows === true`.
 */
export function EvaluateProviderActionGovernance(
  resolved: ResolvedInboxPolicyResult,
  action: {
    ActionKey: string;
    RiskLevel: GovernanceProviderActionRiskLevel;
  },
  options: {
    IsAutonomous: boolean;
    ConfirmedByHuman?: boolean;
  },
): ProviderActionGovernanceDecision {
  const policy = resolved.EffectivePolicy;
  const reasons: string[] = [];
  const isExternalBroadcast = action.RiskLevel === 'ExternalBroadcast';
  let requiresConfirmation = isExternalBroadcast;

  if (options.IsAutonomous && !policy.AllowAutoWorkflows) {
    reasons.push('Automated workflows are disabled by effective governance policy.');
  }

  if (action.RiskLevel === 'LocalMutation' && !policy.AllowProviderWriteback) {
    reasons.push('Provider write-back actions are disabled by effective governance policy.');
  }

  if (policy.AllowedProviderActionKeys !== null) {
    const keyLower = action.ActionKey.trim().toLowerCase();
    const permitted = policy.AllowedProviderActionKeys.some(
      (allowed) => allowed.trim().toLowerCase() === keyLower,
    );
    if (!permitted) {
      reasons.push(
        `Provider action '${action.ActionKey}' is not permitted by the active AllowedProviderActionKeys ceiling.`,
      );
    }
  }

  if (isExternalBroadcast) {
    requiresConfirmation = true;
    if (options.IsAutonomous) {
      reasons.push(
        `ExternalBroadcast provider action '${action.ActionKey}' cannot run autonomously and must go through human confirmation / send governance.`,
      );
    } else if (!options.ConfirmedByHuman) {
      reasons.push(
        `ExternalBroadcast provider action '${action.ActionKey}' requires explicit human confirmation.`,
      );
    }
  }

  return {
    Allowed: reasons.length === 0,
    RequiresConfirmation: requiresConfirmation,
    Reasons: reasons,
  };
}

/**
 * Check whether an `MJ: AI Agents` ID is permitted to be triggered by a compiled workflow
 * under the resolved monotonic governance policy.
 */
export function IsWorkflowAgentAllowed(
  resolved: ResolvedInboxPolicyResult,
  agentId: string,
): { Allowed: boolean; Reason?: string } {
  const policy = resolved.EffectivePolicy;
  if (!policy.AllowAutoWorkflows) {
    return { Allowed: false, Reason: 'Automated workflows are disabled by effective governance policy.' };
  }
  if (!agentId || !agentId.trim()) {
    return { Allowed: false, Reason: 'Workflow agent ID is required.' };
  }
  if (policy.AllowedWorkflowAgentIDs === null) {
    return { Allowed: true };
  }
  const matched = policy.AllowedWorkflowAgentIDs.some((id) => UUIDsEqual(id, agentId));
  return matched
    ? { Allowed: true }
    : {
        Allowed: false,
        Reason: `Agent '${agentId}' is not permitted by the active AllowedWorkflowAgentIDs ceiling.`,
      };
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
    // Malformed non-array allowlist MUST fail closed (deny all channels).
    return [];
  } catch {
    // Unparsable allowlist JSON MUST fail closed (deny all channels).
    return [];
  }
}

/**
 * Return whether `configJson` is a JSON object that explicitly contains the
 * `ExplicitOverrides` array property.
 */
export function HasExplicitUserGovernanceOverridesKey(configJson: string | null | undefined): boolean {
  const parsed = parseConfigObject(configJson);
  return Boolean(parsed && Array.isArray(parsed[EXPLICIT_OVERRIDES_CONFIG_KEY]));
}

/**
 * Extract the set of non-monotonic UX preference fields (`ReadDwellMs`,
 * `BusyChatCollapseThreshold`) explicitly set by a `ScopeLevel = 'User'` row.
 */
export function ExtractExplicitUserGovernanceOverrides(
  configJson: string | null | undefined,
): Set<ExplicitUserGovernanceField> {
  const result = new Set<ExplicitUserGovernanceField>();
  const parsed = parseConfigObject(configJson);
  if (!parsed) {
    return result;
  }
  const raw = parsed[EXPLICIT_OVERRIDES_CONFIG_KEY];
  if (!Array.isArray(raw)) {
    return result;
  }
  for (const item of raw) {
    if (typeof item === 'string' && EXPLICIT_USER_GOVERNANCE_FIELDS.has(item)) {
      result.add(item as ExplicitUserGovernanceField);
    }
  }
  return result;
}

/**
 * Merge newly submitted explicit `User`-tier UX preference fields into `configJson`
 * while preserving all existing JSON properties and any prior valid `ExplicitOverrides`.
 */
export function MergeExplicitUserGovernanceOverrides(
  configJson: string | null | undefined,
  addedFields: ReadonlyArray<ExplicitUserGovernanceField>,
): string | null {
  if (addedFields.length === 0) {
    return configJson ?? null;
  }
  const baseObj = parseConfigObject(configJson) ?? {};
  const merged = ExtractExplicitUserGovernanceOverrides(configJson);
  for (const field of addedFields) {
    if (EXPLICIT_USER_GOVERNANCE_FIELDS.has(field)) {
      merged.add(field);
    }
  }
  const ordered = EXPLICIT_USER_GOVERNANCE_FIELD_ORDER.filter((field) => merged.has(field));
  return JSON.stringify({
    ...baseObj,
    [EXPLICIT_OVERRIDES_CONFIG_KEY]: ordered,
  });
}

function parseConfigObject(configJson: string | null | undefined): Record<string, unknown> | null {
  if (!configJson || !configJson.trim()) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(configJson);
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

function extractRequireExternalSendConfirm(configJson: string | null | undefined): boolean {
  const parsed = parseConfigObject(configJson);
  if (!parsed) {
    return false;
  }
  return parsed['RequireExternalSendConfirm'] === true || parsed['RequireExternalConfirmation'] === true;
}

function hasInternalDomainsField(configJson: string | null | undefined): boolean {
  if (!configJson || !configJson.trim()) {
    return false;
  }
  try {
    const parsed: unknown = JSON.parse(configJson);
    return Boolean(
      parsed &&
        typeof parsed === 'object' &&
        'InternalDomains' in parsed &&
        Array.isArray((parsed as { InternalDomains?: unknown }).InternalDomains),
    );
  } catch {
    return false;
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
        const rawStrings = list.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
        return NormalizeAndValidateInternalDomains(rawStrings).Valid;
      }
    }
    return [];
  } catch {
    return [];
  }
}

/**
 * Load organization-baseline internal domains from deploy-time `INBOX_INTERNAL_DOMAINS` env var
 * and `MJ: Application Settings` (`Inbox.InternalDomains`), returning validated normalized domains
 * alongside any rejected entries for admin preflight diagnostics.
 */
export async function LoadOrgBaselineInternalDomains(
  provider: IMetadataProvider,
  user: UserInfo,
): Promise<NormalizedInternalDomainsResult & { Sources: { EnvCount: number; AppSettingCount: number } }> {
  const envRaw = ParseInternalDomainsSettingValue(process.env[INBOX_INTERNAL_DOMAINS_ENV]);
  const appSettingRaw: string[] = [];

  if (provider.EntityByName('MJ: Application Settings')) {
    try {
      const rv = RunView.FromMetadataProvider(provider);
      const res = await rv.RunView<{ Value?: string | null; ApplicationID?: string | null }>(
        {
          EntityName: 'MJ: Application Settings',
          // Security (M4): Restrict to global ApplicationID IS NULL rows so an admin of an
          // unrelated application cannot widen Unified Inbox's Organization InternalDomains baseline.
          ExtraFilter: `Name = '${INBOX_INTERNAL_DOMAINS_SETTING_NAME}' AND ApplicationID IS NULL`,
          Fields: ['Value', 'ApplicationID'],
          MaxRows: 5,
          ResultType: 'simple',
        },
        user,
      );
      if (res.Success && Array.isArray(res.Results) && res.Results.length > 0) {
        for (const row of res.Results) {
          if (row.ApplicationID == null) {
            appSettingRaw.push(...ParseInternalDomainsSettingValue(row.Value));
          }
        }
      }
    } catch {
      // Non-fatal fallback: governance policy rows still supply InternalDomains
    }
  }

  const normalized = NormalizeAndValidateInternalDomains([...envRaw, ...appSettingRaw]);
  return {
    ...normalized,
    Sources: {
      EnvCount: envRaw.length,
      AppSettingCount: appSettingRaw.length,
    },
  };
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
 * Resolve a principal's authoritative department key server-side from their linked
 * record (e.g. an Employee record linked via `MJ: Users.LinkedEntityID` / `LinkedEntityRecordID`)
 * when available. Never trusts client-supplied department keys for enforcement.
 *
 * Fails closed by throwing {@link InboxDepartmentResolutionError} when the user has a linked
 * record whose entity has a department field (or is missing from metadata) and the read fails
 * or returns no rows. Users with no linked record or no department field return `null`.
 */
export async function ResolvePrincipalDepartmentKey(
  provider: IMetadataProvider,
  user: UserInfo,
): Promise<string | null> {
  const linkedEntityId = (user as { LinkedEntityID?: string | null }).LinkedEntityID;
  const linkedRecordId = (user as { LinkedEntityRecordID?: string | null }).LinkedEntityRecordID;
  if (!linkedEntityId || !linkedRecordId) {
    return null;
  }
  const entityInfo = provider.Entities.find((e) => UUIDsEqual(e.ID, linkedEntityId));
  if (!entityInfo) {
    throw new InboxDepartmentResolutionError(
      `Cannot resolve department for user '${user.ID}': linked entity '${linkedEntityId}' is not accessible in metadata.`,
    );
  }
  const deptField = entityInfo.Fields.find((f) => {
    const lower = f.Name.toLowerCase();
    return lower === 'departmentkey' || lower === 'department' || lower === 'departmentname' || lower === 'departmentid';
  });
  if (!deptField) {
    return null;
  }

  const rv = RunView.FromMetadataProvider(provider);
  const key = CompositeKey.FromURLSegment(entityInfo, linkedRecordId);
  const res = await rv.RunView<Record<string, unknown>>(
    {
      EntityName: entityInfo.Name,
      Fields: [deptField.Name],
      ExtraFilter: key.ToWhereClause(),
      MaxRows: 1,
      ResultType: 'simple',
    },
    user,
  );
  if (!res.Success || res.Results.length === 0) {
    throw new InboxDepartmentResolutionError(
      `Cannot resolve department for user '${user.ID}' from '${entityInfo.Name}': ${res.Success ? 'linked record not found or hidden by RLS' : res.ErrorMessage ?? 'read failed'}.`,
    );
  }
  const raw = res.Results[0][deptField.Name];
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : null;
}

/**
 * Load active `MJ: Inbox Governance Policies` rows under `user` and resolve the
 * monotonic effective policy. Always resolves the principal's department server-side
 * so client-supplied keys can never skip Department-tier ceilings.
 *
 * When a user's linked department record cannot be read (e.g. RLS or missing permission),
 * fails closed by applying the strictest intersection of ALL active Department-tier policies.
 */
export async function LoadAndResolveEffectiveInboxPolicy(
  provider: IMetadataProvider,
  user: UserInfo,
  trustedServerDepartmentKey?: string | null,
): Promise<ResolvedInboxPolicyResult> {
  const rv = RunView.FromMetadataProvider(provider);
  const [result, baselineDomains] = await Promise.all([
    rv.RunView<InboxGovernancePolicyRecord>(
      {
        EntityName: 'MJ: Inbox Governance Policies',
        ExtraFilter: 'IsActive = 1',
        ResultType: 'simple',
      },
      user,
    ),
    LoadOrgBaselineInternalDomains(provider, user),
  ]);
  if (!result.Success) {
    throw new Error(`Failed to load Inbox governance policies: ${result.ErrorMessage}`);
  }

  let resolvedDepartmentKey: string | null = null;
  let departmentLookupFailed = false;
  if (trustedServerDepartmentKey !== undefined) {
    resolvedDepartmentKey = trustedServerDepartmentKey;
  } else {
    try {
      resolvedDepartmentKey = await ResolvePrincipalDepartmentKey(provider, user);
    } catch (err) {
      if (err instanceof InboxDepartmentResolutionError) {
        departmentLookupFailed = true;
      } else {
        throw err;
      }
    }
  }
  const roleIds = user.UserRoles?.map((r) => r.RoleID) ?? [];
  return ResolveEffectiveInboxPolicy(
    {
      UserID: user.ID,
      RoleIDs: roleIds,
      DepartmentKey: resolvedDepartmentKey,
      DepartmentLookupFailed: departmentLookupFailed,
    },
    result.Results,
    { BaselineInternalDomains: baselineDomains.Valid },
  );
}

/**
 * Load and resolve only `Organization`-tier `MJ: Inbox Governance Policies` rows.
 * Used during `Org Shared` ingestion so a syncing grantee's personal `User`/`Role`/`Department`
 * overrides never mutate shared-thread AI triage state.
 */
export async function LoadAndResolveOrgInboxPolicy(
  provider: IMetadataProvider,
  user: UserInfo,
): Promise<ResolvedInboxPolicyResult> {
  const rv = RunView.FromMetadataProvider(provider);
  const [result, baselineDomains] = await Promise.all([
    rv.RunView<InboxGovernancePolicyRecord>(
      {
        EntityName: 'MJ: Inbox Governance Policies',
        ExtraFilter: `IsActive = 1 AND ScopeLevel = 'Organization'`,
        ResultType: 'simple',
      },
      user,
    ),
    LoadOrgBaselineInternalDomains(provider, user),
  ]);
  if (!result.Success) {
    throw new Error(`Failed to load Organization Inbox governance policies: ${result.ErrorMessage}`);
  }
  const orgOnly = result.Results.filter((p) => p.ScopeLevel === 'Organization');
  return ResolveEffectiveInboxPolicy(
    {
      UserID: user.ID,
      RoleIDs: [],
      DepartmentKey: null,
      DepartmentLookupFailed: false,
    },
    orgOnly,
    { BaselineInternalDomains: baselineDomains.Valid },
  );
}


/**
 * Resolves the effective body retention window (in days) for a specific Inbox account.
 * Dedicated Agent-owned accounts (`account.AgentID != null`) default to permanent retention
 * (`null` = unlimited, never clamped down to 90 days) unless an explicit numeric override is
 * stored in `account.SyncPolicyJSON.agentBodyRetentionDays`.
 */
export function ResolveAccountEffectiveBodyRetentionDays(
  effectivePolicy: Pick<EffectiveInboxPolicy, 'BodyRetentionDays'>,
  account: { AgentID?: string | null; SyncPolicyJSON?: string | null } | null | undefined,
): number | null {
  if (account?.AgentID?.trim()) {
    if (account.SyncPolicyJSON) {
      try {
        const parsed = JSON.parse(account.SyncPolicyJSON) as { agentBodyRetentionDays?: number | null };
        if (typeof parsed.agentBodyRetentionDays === 'number' && parsed.agentBodyRetentionDays >= 0) {
          return parsed.agentBodyRetentionDays;
        }
      } catch {
        // Ignore malformed SyncPolicyJSON and keep permanent retention
      }
    }
    return null;
  }
  return effectivePolicy.BodyRetentionDays;
}

/**
 * Evaluates whether an `MJ: Inbox Messages` record's body has exceeded its effective retention window.
 * Explicitly returns `false` (never expires) when `ResolveAccountEffectiveBodyRetentionDays` resolves
 * to `null` (unlimited/permanent retention — default for Agent-owned mailboxes).
 */
export function IsMessageBodyExpiredByRetention(
  messageReceivedAt: Date | string | null | undefined,
  effectivePolicy: Pick<EffectiveInboxPolicy, 'BodyRetentionDays'>,
  account: { AgentID?: string | null; SyncPolicyJSON?: string | null } | null | undefined,
  now: Date = new Date(),
): boolean {
  const effectiveDays = ResolveAccountEffectiveBodyRetentionDays(effectivePolicy, account);
  if (effectiveDays === null) {
    return false;
  }
  if (!messageReceivedAt) {
    return false;
  }
  const receivedMs =
    messageReceivedAt instanceof Date ? messageReceivedAt.getTime() : Date.parse(messageReceivedAt);
  if (!Number.isFinite(receivedMs)) {
    return false;
  }
  const ageMs = now.getTime() - receivedMs;
  return ageMs > effectiveDays * 24 * 60 * 60 * 1000;
}

/** Runtime safety signals evaluated before auto-enabling Tier-2 AI triage on an Agent-owned account. */
export interface AgentAccountAITriageGateOptions {
  /** Explicit upper-tier governance locks from `ResolveEffectiveInboxPolicy`; if `EnableAITriage` is locked off, never override. */
  readonly LockedByTier?: LockedByTierMap;
  /** True when the target message is Quarantined or Held by the Tier-0 sanitizer (always $0 skip). */
  readonly IsQuarantinedOrHeld?: boolean;
  /** True when the agent, its user policy, or owner user account is paused/inactive (always $0 skip). */
  readonly IsAgentOrOrgPaused?: boolean;
  /** True when a durable per-sender, per-agent, or org daily spend cap has tripped (always $0 skip). */
  readonly SpendCapTripped?: boolean;
}

/**
 * Resolves whether Tier-2 AI triage is enabled for a specific Inbox account.
 *
 * - Personal and Org Shared accounts (`account.AgentID == null`) obey `effectivePolicy.EnableAITriage`
 *   verbatim (default `false`).
 * - Dedicated Agent-owned accounts (`account.AgentID != null`) automatically enable Tier-2 AI triage
 *   UNLESS:
 *   1. An explicit upper-tier governance policy locked `EnableAITriage = false` (`LockedByTier.EnableAITriage`),
 *   2. `effectivePolicy.FastDecisionMode === 'Off'` (explicit org-level kill switch),
 *   3. `account.SyncPolicyJSON` is malformed (fail closed) or sets `agentEnableAITriage === false`,
 *   4. The message is Quarantined or Held by the Tier-0 sanitizer,
 *   5. The agent / policy / owner is paused or inactive, OR
 *   6. A durable daily spend ceiling has tripped.
 */
export function ResolveAccountEffectiveAITriageEnabled(
  effectivePolicy: { EnableAITriage: boolean; FastDecisionMode?: InboxFastDecisionMode },
  account: { AgentID?: string | null; SyncPolicyJSON?: string | null } | null | undefined,
  options?: AgentAccountAITriageGateOptions,
): boolean {
  if (!account?.AgentID?.trim()) {
    return effectivePolicy.EnableAITriage;
  }
  if (!effectivePolicy.EnableAITriage && options?.LockedByTier?.EnableAITriage) {
    return false;
  }
  if (effectivePolicy.FastDecisionMode === 'Off') {
    return false;
  }
  if (options?.IsQuarantinedOrHeld || options?.IsAgentOrOrgPaused || options?.SpendCapTripped) {
    return false;
  }
  if (account.SyncPolicyJSON && account.SyncPolicyJSON.trim().length > 0) {
    try {
      const parsed = JSON.parse(account.SyncPolicyJSON) as Record<string, unknown>;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return false;
      }
      const flag = parsed['agentEnableAITriage'];
      if (flag !== undefined && flag !== null && typeof flag !== 'boolean') {
        return false;
      }
      if (flag === false) {
        return false;
      }
    } catch {
      // Fail closed on malformed SyncPolicyJSON so corrupt config never auto-enables AI spend.
      return false;
    }
  }
  return true;
}
