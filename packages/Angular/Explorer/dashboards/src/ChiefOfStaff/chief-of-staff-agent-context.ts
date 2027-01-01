/**
 * Pure, unit-testable helpers for the Chief of Staff application's pages (Overview,
 * Approvals & Wakes, Governance): their agent context, client tools and policy drafts.
 *
 * Core only: everything here reads core entities (`MJ: AI Agent User Policies`,
 * `MJ: User Routines`, `MJ: AI Agent Requests`). Business data such as priorities, tasks and
 * to-dos comes from Open Apps that add their own nav items to the Chief of Staff application
 * through `NavItem.*` application settings; core never names an Open App's entities.
 *
 * 🚨 SAFETY BOUNDARY 🚨
 * The Chief of Staff pages expose ONLY navigation / search /
 * refresh / detail-view tools to the co-agent. DELIBERATELY NOT exposed as client tools
 * (mutations stay human-driven in the UI):
 * - Approving or rejecting `MJ: AI Agent Requests`
 * - Modifying or saving `MJ: AI Agent User Policies` governance toggles / thresholds
 * - Triggering "Wake Now" or pausing/resuming `MJ: User Routines`
 *
 * Published context exposes only aggregate counts, the current page and search, governance
 * mode summaries, and bounded display names (capped at 25) — never raw request payloads,
 * custom instructions overrides, or private message content.
 */

import type {
    MJAIAgentEntity,
    MJAIAgentUserPolicyEntity,
    MJUserRoutineEntity,
    MJAIAgentRequestEntity,
} from '@memberjunction/core-entities';
import {
    ResolveEffectiveAgentUserPolicySettings,
    type AgentUserPolicySettingsSchema,
    type AgentUserPolicySettingValue,
    type AgentUserPolicyStandardFieldKey,
} from '@memberjunction/ai-core-plus';
import { EscapeSQLString, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    AGENT_CONTEXT_NAME_LIST_CAP,
    BoundNameList,
    ValidateEnumParam,
    ValidateStringParam,
    type AgentToolResult,
} from '../shared/agent-tool-validation';

/**
 * The default agent the pages open on, identified by its metadata name. An agent picker in the
 * page toolbar lets the user switch between top-level always-on agents (e.g., Chief of Staff,
 * Software Factory) so the same Overview, Approvals & Wakes, and Governance pages serve every
 * governed agent.
 */
export const CHIEF_OF_STAFF_AGENT_NAME = 'Chief of Staff';

/** Canonical user setting key (`MJ: User Settings`) storing the user's preferred default chat agent ID. */
export const DEFAULT_CHAT_AGENT_SETTING_KEY = 'Conversations.DefaultAgentID';

/** Legacy user setting key read as a fallback if {@link DEFAULT_CHAT_AGENT_SETTING_KEY} is unset. */
export const LEGACY_DEFAULT_CHAT_AGENT_SETTING_KEY = 'chat.defaultAgentId';

/** User setting key (`MJ: User Settings`) storing My Agents roster filter and dashboard layout preferences. */
export const MY_AGENTS_PREFERENCES_SETTING_KEY = 'myAgents.dashboardPreferences';

export type AgentWorkspaceSubTab = 'activity' | 'persona' | 'governance' | 'rules-simulator' | 'connected-accounts' | 'sharing';
export type OverviewStripDensity = 'cards' | 'compact';
export type OverviewCollapsiblePanel = 'approvals' | 'wakes' | 'channels';

export interface MyAgentsDashboardPreferences {
    /** Whether the "My Agents" section in the left rail is expanded (default: true). */
    myAgentsExpanded: boolean;
    /** Whether the "Shared" section in the left rail is expanded (default: false). */
    sharedExpanded: boolean;
    /** Whether System, Demo, and Restricted catalog agents are shown in "Shared" (default: false). */
    showSystemAndDemo: boolean;
    /** Last active sub-tab in the Agents detail workspace (default: 'activity'). */
    activeAgentSubTab: AgentWorkspaceSubTab;
    /** Last selected agent ID in the Agents workspace when no `?agent=` query param overrides it. */
    selectedAgentId: string | null;
    /** Overview "My Agents" top strip layout density ('cards' | 'compact'). */
    overviewStripDensity: OverviewStripDensity;
    /** Overview panels collapsed by the user. */
    overviewCollapsedPanels: OverviewCollapsiblePanel[];
}

export const DEFAULT_MY_AGENTS_PREFERENCES: Readonly<MyAgentsDashboardPreferences> = {
    myAgentsExpanded: true,
    sharedExpanded: false,
    showSystemAndDemo: false,
    activeAgentSubTab: 'activity',
    selectedAgentId: null,
    overviewStripDensity: 'cards',
    overviewCollapsedPanels: [],
};

const VALID_SUB_TABS: ReadonlySet<AgentWorkspaceSubTab> = new Set([
    'activity',
    'persona',
    'governance',
    'rules-simulator',
    'connected-accounts',
    'sharing',
]);
const VALID_OVERVIEW_PANELS: ReadonlySet<OverviewCollapsiblePanel> = new Set([
    'approvals',
    'wakes',
    'channels',
]);

/**
 * Parses a `MJ: User Settings` JSON string into strongly-typed {@link MyAgentsDashboardPreferences},
 * falling back cleanly per field to {@link DEFAULT_MY_AGENTS_PREFERENCES}.
 */
export function ParseMyAgentsDashboardPreferences(
    raw: string | null | undefined,
): MyAgentsDashboardPreferences {
    const base: MyAgentsDashboardPreferences = {
        ...DEFAULT_MY_AGENTS_PREFERENCES,
        overviewCollapsedPanels: [],
    };
    const trimmed = raw?.trim() ?? '';
    if (!trimmed) {
        return base;
    }
    try {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>;
        if (!parsed || typeof parsed !== 'object') {
            return base;
        }
        if (typeof parsed['myAgentsExpanded'] === 'boolean') {
            base.myAgentsExpanded = parsed['myAgentsExpanded'];
        }
        if (typeof parsed['sharedExpanded'] === 'boolean') {
            base.sharedExpanded = parsed['sharedExpanded'];
        }
        if (typeof parsed['showSystemAndDemo'] === 'boolean') {
            base.showSystemAndDemo = parsed['showSystemAndDemo'];
        }
        const rawTab = parsed['activeAgentSubTab'];
        if (typeof rawTab === 'string' && VALID_SUB_TABS.has(rawTab as AgentWorkspaceSubTab)) {
            base.activeAgentSubTab = rawTab as AgentWorkspaceSubTab;
        }
        if (typeof parsed['selectedAgentId'] === 'string' && parsed['selectedAgentId'].trim().length > 0) {
            base.selectedAgentId = parsed['selectedAgentId'].trim();
        } else if (parsed['selectedAgentId'] === null) {
            base.selectedAgentId = null;
        }
        if (parsed['overviewStripDensity'] === 'cards' || parsed['overviewStripDensity'] === 'compact') {
            base.overviewStripDensity = parsed['overviewStripDensity'];
        }
        if (Array.isArray(parsed['overviewCollapsedPanels'])) {
            base.overviewCollapsedPanels = parsed['overviewCollapsedPanels'].filter(
                (p): p is OverviewCollapsiblePanel =>
                    typeof p === 'string' && VALID_OVERVIEW_PANELS.has(p as OverviewCollapsiblePanel),
            );
        }
        return base;
    } catch {
        return base;
    }
}

export function SerializeMyAgentsDashboardPreferences(
    prefs: MyAgentsDashboardPreferences,
): string {
    return JSON.stringify(prefs);
}

export interface SelectableGovernanceAgent {
    ID: string;
    Name: string;
    Description?: string | null;
    BaseAgentID?: string | null;
    BaseAgentName?: string | null;
    OwnerUserID?: string | null;
    InstantiationMode?: MJAIAgentEntity['InstantiationMode'] | null;
    InvocationMode?: MJAIAgentEntity['InvocationMode'] | null;
    Category?: string | null;
    IsRestricted?: boolean;
    IsSystemOrDemo?: boolean;
    IsDerivedInstance?: boolean;
    IsOwnedByCurrentUser?: boolean;
    IsPrimaryInstance?: boolean;
    IconClass?: string | null;
    LogoURL?: string | null;
}

export interface GovernanceAgentCandidate {
    ID: string;
    Name: string | null;
    Description?: string | null;
    ParentID?: string | null;
    BaseAgentID?: string | null;
    OwnerUserID?: string | null;
    InstantiationMode?: MJAIAgentEntity['InstantiationMode'] | string | null;
    InvocationMode?: MJAIAgentEntity['InvocationMode'] | string | null;
    Category?: string | null;
    Type?: string | null;
    IsRestricted?: boolean | null;
    IsPrimaryInstance?: boolean | null;
    IconClass?: string | null;
    LogoURL?: string | null;
    Status?: string | null;
}

/**
 * Classifies non-derived shared catalog agents that are system plumbing, voice co-agents, or demos
 * so the Shared roster stays focused on user-facing specialists by default while remaining viewable
 * via the user's "Show System & Demo" filter preference.
 */
export function IsSystemOrDemoCatalogAgent(candidate: GovernanceAgentCandidate): boolean {
    if (candidate.BaseAgentID) {
        return false;
    }
    if (candidate.IsRestricted === true) {
        return true;
    }
    const category = candidate.Category?.trim().toLowerCase() ?? '';
    if (category === 'system' || category === 'demo' || category === 'internal') {
        return true;
    }
    const agentType = candidate.Type?.trim().toLowerCase() ?? '';
    if (agentType === 'realtime') {
        return true;
    }
    const name = candidate.Name?.trim().toLowerCase() ?? '';
    if (name.startsWith('demo ')) {
        return true;
    }
    return false;
}

export interface PartitionedAgentRoster {
    MyAgents: SelectableGovernanceAgent[];
    SharedAgents: SelectableGovernanceAgent[];
}

/**
 * Normalizes a Font Awesome icon class string (e.g. `fa-robot` -> `fa-solid fa-robot`),
 * falling back to `fallback` when empty.
 */
export function NormalizeAgentIconClass(
    icon: string | null | undefined,
    fallback: string = 'fa-solid fa-robot',
): string {
    const trimmed = icon?.trim() ?? '';
    if (!trimmed) {
        return fallback;
    }
    if (/\bfa-(solid|regular|brands|light|thin|duotone)\b|\bfa[srbltd]\b/.test(trimmed)) {
        return trimmed;
    }
    return `fa-solid ${trimmed}`;
}

/**
 * Partitions selectable agents into:
 * - `MyAgents`: active derived instances owned by the current user (Primary first, then A–Z)
 * - `SharedAgents`: runnable shared/catalog agents (shared derived instances + root platform agents)
 */
export function PartitionAgentRoster(
    agents: readonly SelectableGovernanceAgent[],
): PartitionedAgentRoster {
    const myAgents: SelectableGovernanceAgent[] = [];
    const sharedAgents: SelectableGovernanceAgent[] = [];
    for (const agent of agents) {
        const isTemplate = agent.InstantiationMode === 'Required' || agent.InstantiationMode === 'Optional';
        if (agent.IsDerivedInstance && agent.IsOwnedByCurrentUser && !isTemplate) {
            myAgents.push(agent);
        } else {
            sharedAgents.push(agent);
        }
    }
    return { MyAgents: myAgents, SharedAgents: sharedAgents };
}

/**
 * Resolves the ancestor chain for a candidate by walking `BaseAgentID` up to depth 5
 * (returned ordered `[root, ..., directParent, candidate]`).
 */
function resolveAncestorChain(
    candidate: GovernanceAgentCandidate,
    byId: ReadonlyMap<string, GovernanceAgentCandidate>,
): GovernanceAgentCandidate[] {
    const chainFromLeaf: GovernanceAgentCandidate[] = [candidate];
    let cur = candidate;
    const visited = new Set<string>([candidate.ID.trim().toLowerCase()]);
    for (let depth = 0; depth < 5 && cur.BaseAgentID; depth++) {
        const nextKey = cur.BaseAgentID.trim().toLowerCase();
        if (visited.has(nextKey)) {
            break;
        }
        visited.add(nextKey);
        const parent = byId.get(nextKey);
        if (!parent) {
            break;
        }
        chainFromLeaf.push(parent);
        cur = parent;
    }
    return chainFromLeaf.reverse();
}

/**
 * Resolves the root ancestor agent ID for a candidate by walking `BaseAgentID` up to depth 5.
 */
function resolveRootBaseAgent(
    candidate: GovernanceAgentCandidate,
    byId: ReadonlyMap<string, GovernanceAgentCandidate>,
): GovernanceAgentCandidate {
    const chain = resolveAncestorChain(candidate, byId);
    return chain[0] ?? candidate;
}

/**
 * Builds the sorted list of agents available in the Chief of Staff app's agent picker:
 * - Active derived personal instances (e.g., *Pepper*, *Cato* under Chief of Staff or an L2 org
 *   template), ordered primary Chief of Staff instance first, then other Chief of Staff instances
 *   alphabetically.
 * - Active top-level (`ParentID == null`) agents — omitting uninstantiated `InstantiationMode === 'Required'`
 *   templates (at any tier, L1 or L2) once the user has at least one active personal derived instance
 *   under that template, or when superseded by a more specific descendant template (unless explicitly
 *   referenced in `extraReferencedIds`).
 * - Any agent explicitly referenced in `extraReferencedIds` (e.g., existing policies/routines/requests).
 */
export function SelectableAgentsForGovernance(
    agents: readonly GovernanceAgentCandidate[],
    extraReferencedIds?: ReadonlySet<string>,
    currentUserId?: string | null,
): SelectableGovernanceAgent[] {
    const byId = new Map<string, GovernanceAgentCandidate>();
    for (const a of agents) {
        if (a.ID) {
            byId.set(a.ID.trim().toLowerCase(), a);
        }
    }

    // Track EVERY ancestor template ID covered by an active personal derived instance visible to this user
    // AND every ancestor template superseded by a more specific active descendant template (e.g., L2 supersedes L1).
    const ancestorsWithActiveDerived = new Set<string>();
    const supersededTemplateIds = new Set<string>();
    for (const a of agents) {
        if (!a.ID || !a.BaseAgentID) {
            continue;
        }
        const isActive = a.Status == null || a.Status === 'Active';
        if (!isActive) {
            continue;
        }
        const isTemplate = a.InstantiationMode === 'Required' || a.InstantiationMode === 'Optional';
        const chain = resolveAncestorChain(a, byId);
        if (isTemplate) {
            for (const ancestor of chain) {
                if (!UUIDsEqual(ancestor.ID, a.ID)) {
                    supersededTemplateIds.add(ancestor.ID.trim().toLowerCase());
                }
            }
            continue;
        }
        const ownerMatches =
            !currentUserId || !a.OwnerUserID || UUIDsEqual(a.OwnerUserID, currentUserId);
        if (ownerMatches) {
            for (const ancestor of chain) {
                if (!UUIDsEqual(ancestor.ID, a.ID)) {
                    ancestorsWithActiveDerived.add(ancestor.ID.trim().toLowerCase());
                }
            }
            // Also record direct BaseAgentID even when the parent is outside `agents`
            ancestorsWithActiveDerived.add(a.BaseAgentID.trim().toLowerCase());
        }
    }

    const seen = new Set<string>();
    const out: Array<SelectableGovernanceAgent & { _sortGroup: number }> = [];
    const extraRefSet = extraReferencedIds ? new UUIDSet(extraReferencedIds) : null;

    for (const a of agents) {
        const name = a.Name?.trim() ?? '';
        if (!a.ID || !name) {
            continue;
        }
        const key = a.ID.trim().toLowerCase();
        if (seen.has(key)) {
            continue;
        }

        const isActive = a.Status == null || a.Status === 'Active';
        const isReferenced = extraRefSet ? extraRefSet.Has(a.ID) : false;
        const isDerived = Boolean(a.BaseAgentID);
        const isTemplate = a.InstantiationMode === 'Required' || a.InstantiationMode === 'Optional';
        const isPersonalDerived = isDerived && !isTemplate;
        const root = resolveRootBaseAgent(a, byId);
        const rootIsCos =
            (root.Name?.trim().toLowerCase() ?? '') === CHIEF_OF_STAFF_AGENT_NAME.toLowerCase();
        const isCosTemplate =
            (!isDerived && name.toLowerCase() === CHIEF_OF_STAFF_AGENT_NAME.toLowerCase()) ||
            (isTemplate && rootIsCos);

        // Unconditionally exclude Sub-Agent delegates from standalone top-level roster unless explicitly referenced
        if (!isDerived && a.InvocationMode === 'Sub-Agent' && !isReferenced) {
            continue;
        }

        // Suppress a Required template (L1 or L2) once covered by a personal derived instance
        // or superseded by a more specific descendant template (unless explicitly referenced)
        const suppressRequiredTemplate =
            a.InstantiationMode === 'Required' &&
            (ancestorsWithActiveDerived.has(key) || supersededTemplateIds.has(key)) &&
            !isReferenced;
        if (suppressRequiredTemplate) {
            continue;
        }

        const isTopLevelActive = a.ParentID == null && isActive;
        const include = isCosTemplate || isTopLevelActive || isReferenced;
        if (!include) {
            continue;
        }

        let sortGroup: number;
        if (isPersonalDerived && rootIsCos && a.IsPrimaryInstance) {
            sortGroup = 0; // User's primary Chief of Staff instance (e.g., Pepper)
        } else if (isPersonalDerived && rootIsCos) {
            sortGroup = 1; // Other Chief of Staff instances (e.g., Cato)
        } else if (isCosTemplate) {
            sortGroup = 2; // Chief of Staff template (L2 org template or L1 root, before onboarding)
        } else if (isPersonalDerived) {
            sortGroup = 3; // Other personal derived instances (e.g., FDA Clinical Scout)
        } else {
            sortGroup = 4; // General top-level agents & shared templates (e.g., Software Factory)
        }

        seen.add(key);
        const directBase = a.BaseAgentID ? byId.get(a.BaseAgentID.trim().toLowerCase()) : undefined;
        const isOwned = Boolean(
            isDerived && currentUserId && a.OwnerUserID && UUIDsEqual(a.OwnerUserID, currentUserId),
        );
        const mode =
            a.InstantiationMode === 'Required' ||
            a.InstantiationMode === 'Optional' ||
            a.InstantiationMode === 'None'
                ? a.InstantiationMode
                : null;
        const invocationMode =
            a.InvocationMode === 'Any' ||
            a.InvocationMode === 'Sub-Agent' ||
            a.InvocationMode === 'Top-Level'
                ? a.InvocationMode
                : null;
        const isSystemOrDemo = !isDerived && IsSystemOrDemoCatalogAgent(a);
        out.push({
            ID: a.ID,
            Name: name,
            ...(a.Description ? { Description: a.Description } : {}),
            ...(isDerived ? { BaseAgentID: a.BaseAgentID, IsDerivedInstance: true } : {}),
            ...(directBase?.Name ? { BaseAgentName: directBase.Name } : {}),
            ...(a.OwnerUserID ? { OwnerUserID: a.OwnerUserID } : {}),
            ...(isOwned ? { IsOwnedByCurrentUser: true } : {}),
            ...(mode ? { InstantiationMode: mode } : {}),
            ...(invocationMode ? { InvocationMode: invocationMode } : {}),
            ...(a.Category ? { Category: a.Category } : {}),
            ...(a.IsRestricted ? { IsRestricted: true } : {}),
            ...(isSystemOrDemo ? { IsSystemOrDemo: true } : {}),
            ...(a.IsPrimaryInstance ? { IsPrimaryInstance: true } : {}),
            ...(a.IconClass ? { IconClass: a.IconClass } : {}),
            ...(a.LogoURL ? { LogoURL: a.LogoURL } : {}),
            _sortGroup: sortGroup,
        });
    }

    return out
        .sort((a, b) => {
            if (a._sortGroup !== b._sortGroup) {
                return a._sortGroup - b._sortGroup;
            }
            return a.Name.localeCompare(b.Name);
        })
        .map(({ _sortGroup: _ignored, ...agent }) => agent);
}

/**
 * Resolves an agent from the picker list by exact ID, exact name (case-insensitive), or
 * unambiguous partial name (case-insensitive). Returns `null` when empty or unmatched.
 */
export function ResolveSelectableAgent(
    agents: readonly SelectableGovernanceAgent[],
    rawQuery: string | null | undefined,
): SelectableGovernanceAgent | null {
    const query = rawQuery?.trim() ?? '';
    if (!query) {
        return null;
    }
    const byId = agents.find((a) => UUIDsEqual(a.ID, query));
    if (byId) {
        return byId;
    }
    const lower = query.toLowerCase();
    const byExactName = agents.find((a) => a.Name.toLowerCase() === lower);
    if (byExactName) {
        return byExactName;
    }
    const partial = agents.filter((a) => a.Name.toLowerCase().includes(lower));
    return partial.length === 1 ? partial[0] : null;
}

/** Primary name of the My Agents application (formerly "Chief of Staff"). */
export const MY_AGENTS_APP_NAME = 'My Agents';

/** Legacy application name retained as fallback when looking up the app in older metadata snapshots. */
export const LEGACY_CHIEF_OF_STAFF_APP_NAME = 'Chief of Staff';

/** Alias pointing to the current application name (`My Agents`). */
export const CHIEF_OF_STAFF_APP_NAME = MY_AGENTS_APP_NAME;

/** The My Agents application's pages; each maps to a nav item (with `approvals-wakes` kept for deep-link compat). */
export type ChiefOfStaffPage = 'overview' | 'approvals-wakes' | 'agent-channels' | 'governance';
export const CHIEF_OF_STAFF_PAGES: readonly ChiefOfStaffPage[] = [
    'overview',
    'approvals-wakes',
    'agent-channels',
    'governance',
] as const;

/** Each page's nav item label; must match the application's `DefaultNavItems`. */
export const CHIEF_OF_STAFF_PAGE_LABELS: Readonly<Record<ChiefOfStaffPage, string>> = {
    overview: 'Overview',
    'approvals-wakes': 'Approvals & Wakes',
    'agent-channels': 'Agent Channels',
    governance: 'Agents',
};

/** Each page's Font Awesome icon; matches the application's `DefaultNavItems`. */
export const CHIEF_OF_STAFF_PAGE_ICONS: Readonly<Record<ChiefOfStaffPage, string>> = {
    overview: 'fa-solid fa-compass',
    'approvals-wakes': 'fa-solid fa-bell-concierge',
    'agent-channels': 'fa-solid fa-comments',
    governance: 'fa-solid fa-robot',
};

/** Character threshold above which `InstructionsOverride` bloat triggers a governance warning. */
export const INSTRUCTIONS_OVERRIDE_WARNING_THRESHOLD = 4000;

export interface InstructionsOverrideSizeReport {
    Length: number;
    Threshold: number;
    ExceedsThreshold: boolean;
    PercentOfThreshold: number;
}

/**
 * Evaluates the character size of `MJAIAgentUserPolicyEntity.InstructionsOverride` against
 * {@link INSTRUCTIONS_OVERRIDE_WARNING_THRESHOLD} so users and admins can spot prompt bloat.
 */
export function EvaluateInstructionsOverrideSize(
    instructions: string | null | undefined,
    threshold: number = INSTRUCTIONS_OVERRIDE_WARNING_THRESHOLD,
): InstructionsOverrideSizeReport {
    const length = instructions ? instructions.length : 0;
    const safeThreshold = threshold > 0 ? threshold : INSTRUCTIONS_OVERRIDE_WARNING_THRESHOLD;
    return {
        Length: length,
        Threshold: safeThreshold,
        ExceedsThreshold: length > safeThreshold,
        PercentOfThreshold: Math.round((length / safeThreshold) * 100),
    };
}

export type PolicyStatusValue = MJAIAgentUserPolicyEntity['Status'];
export type PolicyCoordinationModeValue = MJAIAgentUserPolicyEntity['CoordinationMode'];
export type PolicyDataAccessModeValue = MJAIAgentUserPolicyEntity['DefaultDataAccessMode'];
export type PolicyEmailChannelModeValue = MJAIAgentUserPolicyEntity['EmailChannelMode'];
export type PolicyCalendarChannelModeValue = MJAIAgentUserPolicyEntity['CalendarChannelMode'];
export type PolicyPhoneChannelModeValue = MJAIAgentUserPolicyEntity['PhoneChannelMode'];
export type PolicyMessagingChannelModeValue = MJAIAgentUserPolicyEntity['MessagingChannelMode'];
export type RoutineStatusValue = MJUserRoutineEntity['Status'];
export type RequestStatusValue = MJAIAgentRequestEntity['Status'];

export interface RoutineSummaryItem {
    ID: string;
    Name: string;
    Status: RoutineStatusValue;
    ScheduleMode: MJUserRoutineEntity['ScheduleMode'];
    CronExpression: string | null;
    NextRunAt: Date | string | null;
    LastRunAt: Date | string | null;
    LastRunStatus: MJUserRoutineEntity['LastRunStatus'];
}

/** The status label the pages show for a routine: the entity's Status, or 'Fired' for a spent one-shot. */
export type RoutineDisplayStatusValue = RoutineSummaryItem['Status'] | 'Fired';

/**
 * True for a one-shot routine that has run and has no next time: the dispatcher disables a one-shot
 * once it fires, so "Disabled" here means "done", not "broken". A one-shot still waiting for its
 * time is not spent, whatever it has run before (a manual run keeps the schedule); a one-shot that
 * was disabled before ever running is just disabled; a recurring routine is never spent.
 */
export function IsSpentOneShotRoutine(routine: Pick<RoutineSummaryItem, 'ScheduleMode' | 'NextRunAt' | 'LastRunAt' | 'Status'>): boolean {
    return routine.ScheduleMode === 'OneShot'
        && routine.Status === 'Disabled'
        && routine.NextRunAt == null
        && routine.LastRunAt != null;
}

/** 'Fired' for a spent one-shot, otherwise the routine's own Status. */
export function RoutineDisplayStatus(routine: Pick<RoutineSummaryItem, 'ScheduleMode' | 'NextRunAt' | 'LastRunAt' | 'Status'>): RoutineDisplayStatusValue {
    return IsSpentOneShotRoutine(routine) ? 'Fired' : routine.Status;
}

/**
 * Display order for the wake schedule: routines with a next wake first, soonest first; then the
 * unscheduled (paused, or disabled before ever running); spent one-shots last, most recent first.
 * Returns a new array.
 */
export function SortRoutinesForDisplay<T extends Pick<RoutineSummaryItem, 'ScheduleMode' | 'NextRunAt' | 'LastRunAt' | 'Status'>>(routines: readonly T[]): T[] {
    const rank = (r: T): number => (IsSpentOneShotRoutine(r) ? 2 : r.NextRunAt != null ? 0 : 1);
    const time = (value: Date | string | null): number => {
        const parsed = ParseOptionalDate(value);
        return parsed ? parsed.getTime() : Number.POSITIVE_INFINITY;
    };
    return [...routines].sort((a, b) => {
        const ra = rank(a);
        const rb = rank(b);
        if (ra !== rb) return ra - rb;
        if (ra === 0) return time(a.NextRunAt) - time(b.NextRunAt);
        if (ra === 2) return time(b.LastRunAt) - time(a.LastRunAt);
        return 0;
    });
}

/**
 * An outbound email waiting for approval, as the email action records it in the request's
 * `Comments` (JSON with Operation / From / To / CCRecipients / Subject / Body).
 */
export interface EmailApprovalDraft {
    Operation: 'Send' | 'Reply' | 'Forward';
    From: string | null;
    To: string;
    CC: string[];
    Subject: string;
    Body: string;
}

/**
 * Reads the email draft out of an approval request's Comments. Returns null when the comments are
 * empty, not JSON, or not an email (a call brief, say), so callers can show the draft only when
 * there is one. An older payload without `Operation` counts as a `Send` when To and Subject exist.
 */
export function ParseEmailApprovalPayload(comments: string | null | undefined): EmailApprovalDraft | null {
    const text = comments?.trim();
    if (!text || !text.startsWith('{')) {
        return null;
    }
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch {
        return null;
    }
    if (!raw || typeof raw !== 'object') {
        return null;
    }
    const record = raw as Record<string, unknown>;
    const to = stringField(record, 'To');
    const subject = stringField(record, 'Subject');
    const body = stringField(record, 'Body');
    if (to == null || subject == null || body == null) {
        return null;
    }
    const operation = stringField(record, 'Operation');
    const op: EmailApprovalDraft['Operation'] = operation === 'Reply' || operation === 'Forward' ? operation : 'Send';
    const cc = Array.isArray(record['CCRecipients'])
        ? (record['CCRecipients'] as unknown[]).filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
        : [];
    return { Operation: op, From: stringField(record, 'From'), To: to, CC: cc, Subject: subject, Body: body };
}

/** The draft as plain text for a mail client: headers, a blank line, then the body. */
export function FormatEmailDraftForClipboard(draft: EmailApprovalDraft): string {
    const lines = [`To: ${draft.To}`];
    if (draft.CC.length > 0) {
        lines.push(`CC: ${draft.CC.join(', ')}`);
    }
    lines.push(`Subject: ${draft.Subject}`, '', draft.Body);
    return lines.join('\n');
}

function stringField(record: Record<string, unknown>, key: string): string | null {
    const value = record[key];
    return typeof value === 'string' ? value : null;
}

export interface RequestSummaryItem {
    ID: string;
    Request: string;
    Status: RequestStatusValue;
    Priority: number;
    RequestedAt: Date | string;
    ExpiresAt: Date | string | null;
    RequestType?: MJAIAgentRequestEntity['RequestType'];
    RequestTypeID?: MJAIAgentRequestEntity['RequestTypeID'];
}

export interface PolicyGovernanceSummary {
    HasPolicyRecord: boolean;
    DisplayName: string;
    Status: PolicyStatusValue;
    OnboardingStatus: MJAIAgentUserPolicyEntity['OnboardingStatus'];
    CoordinationMode: PolicyCoordinationModeValue;
    DefaultDataAccessMode: PolicyDataAccessModeValue;
    EmailChannelMode: PolicyEmailChannelModeValue;
    CalendarChannelMode: PolicyCalendarChannelModeValue;
    PhoneChannelMode: PolicyPhoneChannelModeValue;
    MessagingChannelMode: PolicyMessagingChannelModeValue;
    AllowInterAgentCoordination: boolean;
    RequireApprovalForExternalComms: boolean;
    RequireApprovalForFinancials: boolean;
    RequireApprovalForDestructiveActions: boolean;
    AutoApproveAmountThreshold: number | null;
}

/** The Governance page's editable copy of the user's policy. */
export interface GovernancePolicyDraft {
    DisplayNameOverride: string;
    Status: PolicyStatusValue;
    OnboardingStatus: MJAIAgentUserPolicyEntity['OnboardingStatus'];
    CoordinationMode: PolicyCoordinationModeValue;
    DefaultDataAccessMode: PolicyDataAccessModeValue;
    EmailChannelMode: PolicyEmailChannelModeValue;
    CalendarChannelMode: PolicyCalendarChannelModeValue;
    PhoneChannelMode: PolicyPhoneChannelModeValue;
    MessagingChannelMode: PolicyMessagingChannelModeValue;
    AllowInterAgentCoordination: boolean;
    RequireApprovalForExternalComms: boolean;
    RequireApprovalForFinancials: boolean;
    RequireApprovalForDestructiveActions: boolean;
    AutoApproveAmountThreshold: number | null;
    InstructionsOverride: string;
    ProjectScopeMode: MJAIAgentUserPolicyEntity['ProjectScopeMode'];
    ProjectScopeProjectIDs: string[];
    UserPolicySettings: Record<string, AgentUserPolicySettingValue>;
}

/** The draft shown before the user has a policy record, incorporating base-agent schema defaults when declared. */
export function CreateDefaultPolicyDraft(
    agentName: string = CHIEF_OF_STAFF_AGENT_NAME,
    agentSchema?: AgentUserPolicySettingsSchema | null,
): GovernancePolicyDraft {
    const sd = agentSchema?.standardDefaults;
    return {
        DisplayNameOverride: agentName,
        Status: sd?.Status ?? 'Active',
        OnboardingStatus: sd?.OnboardingStatus ?? 'Completed',
        CoordinationMode: sd?.CoordinationMode ?? 'Coordinator',
        DefaultDataAccessMode: sd?.DefaultDataAccessMode ?? 'UserCeiling',
        EmailChannelMode: sd?.EmailChannelMode ?? 'DraftOnly',
        CalendarChannelMode: sd?.CalendarChannelMode ?? 'ProposeWithApproval',
        PhoneChannelMode: sd?.PhoneChannelMode ?? 'Disabled',
        MessagingChannelMode: sd?.MessagingChannelMode ?? 'Enabled',
        AllowInterAgentCoordination: sd?.AllowInterAgentCoordination ?? true,
        RequireApprovalForExternalComms: sd?.RequireApprovalForExternalComms ?? true,
        RequireApprovalForFinancials: sd?.RequireApprovalForFinancials ?? true,
        RequireApprovalForDestructiveActions: sd?.RequireApprovalForDestructiveActions ?? true,
        AutoApproveAmountThreshold:
            sd && Object.prototype.hasOwnProperty.call(sd, 'AutoApproveAmountThreshold')
                ? (sd.AutoApproveAmountThreshold ?? null)
                : 0,
        InstructionsOverride: '',
        ProjectScopeMode: 'All',
        ProjectScopeProjectIDs: [],
        UserPolicySettings: ResolveEffectiveAgentUserPolicySettings(agentSchema, null, { Strict: true }),
    };
}

/** A draft copied from the user's policy record, or the default draft when there is none. */
export function BuildPolicyDraftFromEntity(
    entity: MJAIAgentUserPolicyEntity | null,
    agentName: string = CHIEF_OF_STAFF_AGENT_NAME,
    agentSchema?: AgentUserPolicySettingsSchema | null,
): GovernancePolicyDraft {
    if (!entity) {
        return CreateDefaultPolicyDraft(agentName, agentSchema);
    }
    return {
        DisplayNameOverride: entity.DisplayNameOverride ?? '',
        Status: entity.Status,
        OnboardingStatus: entity.OnboardingStatus,
        CoordinationMode: entity.CoordinationMode,
        DefaultDataAccessMode: entity.DefaultDataAccessMode,
        EmailChannelMode: entity.EmailChannelMode,
        CalendarChannelMode: entity.CalendarChannelMode,
        PhoneChannelMode: entity.PhoneChannelMode,
        MessagingChannelMode: entity.MessagingChannelMode,
        AllowInterAgentCoordination: entity.AllowInterAgentCoordination,
        RequireApprovalForExternalComms: entity.RequireApprovalForExternalComms,
        RequireApprovalForFinancials: entity.RequireApprovalForFinancials,
        RequireApprovalForDestructiveActions: entity.RequireApprovalForDestructiveActions,
        AutoApproveAmountThreshold: entity.AutoApproveAmountThreshold,
        InstructionsOverride: entity.InstructionsOverride ?? '',
        ProjectScopeMode: entity.ProjectScopeMode ?? 'All',
        ProjectScopeProjectIDs: [],
        UserPolicySettings: ResolveEffectiveAgentUserPolicySettings(
            agentSchema,
            entity.Settings ?? entity.SettingsObject ?? null,
            { Strict: Boolean(agentSchema && agentSchema.settings.length > 0) },
        ),
    };
}

/** Returns `true` when `field` should be visible in Governance UI (respects `schema.hiddenStandardFields`). */
export function IsStandardPolicyFieldVisible(
    schema: AgentUserPolicySettingsSchema | null | undefined,
    field: AgentUserPolicyStandardFieldKey,
): boolean {
    const hidden = schema?.hiddenStandardFields;
    if (!hidden || hidden.length === 0) {
        return true;
    }
    return !hidden.includes(field);
}

/** Returns `true` when at least one communication channel field is visible for `schema`. */
export function HasVisibleChannelPolicyFields(
    schema: AgentUserPolicySettingsSchema | null | undefined,
): boolean {
    return (
        IsStandardPolicyFieldVisible(schema, 'EmailChannelMode') ||
        IsStandardPolicyFieldVisible(schema, 'CalendarChannelMode') ||
        IsStandardPolicyFieldVisible(schema, 'PhoneChannelMode') ||
        IsStandardPolicyFieldVisible(schema, 'MessagingChannelMode')
    );
}

/** Returns `true` when at least one approval guardrail or standing instruction field is visible for `schema`. */
export function HasVisibleGuardrailPolicyFields(
    schema: AgentUserPolicySettingsSchema | null | undefined,
): boolean {
    return (
        IsStandardPolicyFieldVisible(schema, 'RequireApprovalForExternalComms') ||
        IsStandardPolicyFieldVisible(schema, 'RequireApprovalForFinancials') ||
        IsStandardPolicyFieldVisible(schema, 'RequireApprovalForDestructiveActions') ||
        IsStandardPolicyFieldVisible(schema, 'AllowInterAgentCoordination') ||
        IsStandardPolicyFieldVisible(schema, 'AutoApproveAmountThreshold') ||
        IsStandardPolicyFieldVisible(schema, 'InstructionsOverride')
    );
}

/** The display name for any selected agent: the draft's override, 'My Chief of Staff' for Chief of Staff, or the agent's name. */
export function AgentDisplayName(
    draft: Pick<GovernancePolicyDraft, 'DisplayNameOverride'>,
    agentName: string = CHIEF_OF_STAFF_AGENT_NAME,
): string {
    const override = draft.DisplayNameOverride.trim();
    if (override.length > 0) {
        return override;
    }
    return agentName.trim().toLowerCase() === CHIEF_OF_STAFF_AGENT_NAME.toLowerCase()
        ? 'My Chief of Staff'
        : agentName.trim() || 'My Chief of Staff';
}

/** The display name: the draft's override, or 'My Chief of Staff'. */
export function ChiefOfStaffDisplayName(draft: Pick<GovernancePolicyDraft, 'DisplayNameOverride'>): string {
    return AgentDisplayName(draft, CHIEF_OF_STAFF_AGENT_NAME);
}

/** The governance summary published in the agent context. */
export function BuildGovernanceSummary(
    draft: GovernancePolicyDraft,
    hasPolicyRecord: boolean,
    agentName: string = CHIEF_OF_STAFF_AGENT_NAME,
): PolicyGovernanceSummary {
    return {
        HasPolicyRecord: hasPolicyRecord,
        DisplayName: AgentDisplayName(draft, agentName),
        Status: draft.Status,
        OnboardingStatus: draft.OnboardingStatus,
        CoordinationMode: draft.CoordinationMode,
        DefaultDataAccessMode: draft.DefaultDataAccessMode,
        EmailChannelMode: draft.EmailChannelMode,
        CalendarChannelMode: draft.CalendarChannelMode,
        PhoneChannelMode: draft.PhoneChannelMode,
        MessagingChannelMode: draft.MessagingChannelMode,
        AllowInterAgentCoordination: draft.AllowInterAgentCoordination,
        RequireApprovalForExternalComms: draft.RequireApprovalForExternalComms,
        RequireApprovalForFinancials: draft.RequireApprovalForFinancials,
        RequireApprovalForDestructiveActions: draft.RequireApprovalForDestructiveActions,
        AutoApproveAmountThreshold: draft.AutoApproveAmountThreshold,
    };
}

export interface ChiefOfStaffMetrics {
    PendingApprovalCount: number;
    HighPriorityPendingCount: number;
    ActiveWakeRoutineCount: number;
    NextScheduledWakeAt: Date | null;
}

export interface ChiefOfStaffAgentContextInput {
    Page: ChiefOfStaffPage;
    SearchText: string;
    SelectedAgentID?: string | null;
    SelectedAgentName?: string;
    AvailableAgentNames?: readonly string[];
    Metrics: ChiefOfStaffMetrics;
    Governance: PolicyGovernanceSummary;
    Routines: readonly RoutineSummaryItem[];
    PendingRequests: readonly RequestSummaryItem[];
}

export type AgentContextScalar = string | number | boolean | null;
export type AgentContextRecord = Record<
    string,
    AgentContextScalar | string[] | Record<string, AgentContextScalar>
>;

/**
 * Returns `true` when an `MJ: AI Agent Requests` row represents an actionable approval or
 * review request for the Chief of Staff's Pending Approvals queue, and `false` when it
 * is a conversational `Information` turn created by `BaseAgent` when ending a chat turn.
 */
export function IsApprovalRequest(req: {
    RequestType?: MJAIAgentRequestEntity['RequestType'] | undefined;
    RequestTypeID?: MJAIAgentRequestEntity['RequestTypeID'] | undefined;
}): boolean {
    // The RequestType virtual field carries the type name; classify on it alone.
    const typeName = req.RequestType?.trim().toLowerCase() ?? '';
    return typeName !== 'information';
}

export function ParseOptionalDate(val: Date | string | null | undefined): Date | null {
    if (!val) {
        return null;
    }
    if (val instanceof Date) {
        return isNaN(val.getTime()) ? null : val;
    }
    const parsed = new Date(val);
    return isNaN(parsed.getTime()) ? null : parsed;
}

/** ExtraFilters for the pages' three core-entity queries. Every clause is bound to the current user: the pages never show another user's Chief of Staff data. */
export interface ChiefOfStaffScopeFilters {
    Policy: string;
    Routines: string;
    Requests: string;
}

export function BuildChiefOfStaffScopeFilters(
    currentUserId: string,
    selectedAgentId: string | null,
): ChiefOfStaffScopeFilters {
    const user = EscapeSQLString(currentUserId);
    const trimmedAgent = selectedAgentId?.trim() ?? '';
    if (!trimmedAgent) {
        return {
            Policy: `UserID = '${user}'`,
            Routines: `UserID = '${user}'`,
            Requests: `RequestForUserID = '${user}' AND (RequestType IS NULL OR RequestType <> 'Information')`,
        };
    }
    const agent = EscapeSQLString(trimmedAgent);
    return {
        Policy: `AgentID = '${agent}' AND UserID = '${user}'`,
        Routines: `UserID = '${user}' AND TargetID = '${agent}'`,
        Requests: `AgentID = '${agent}' AND RequestForUserID = '${user}' AND (RequestType IS NULL OR RequestType <> 'Information')`,
    };
}


/** The core counts: pending approvals and active wakes. */
export function CalculateChiefOfStaffMetrics(
    routines: readonly RoutineSummaryItem[],
    requests: readonly RequestSummaryItem[],
): ChiefOfStaffMetrics {
    const pendingRequests = requests.filter(
        (r) => r.Status === 'Requested' && IsApprovalRequest(r),
    );
    const highPriorityPending = pendingRequests.filter((r) => r.Priority >= 51);

    const activeWakeRoutines = routines.filter((r) => r.Status === 'Active');
    let nextScheduledWakeAt: Date | null = null;
    for (const routine of activeWakeRoutines) {
        const nextRun = ParseOptionalDate(routine.NextRunAt);
        if (nextRun && (!nextScheduledWakeAt || nextRun.getTime() < nextScheduledWakeAt.getTime())) {
            nextScheduledWakeAt = nextRun;
        }
    }

    return {
        PendingApprovalCount: pendingRequests.length,
        HighPriorityPendingCount: highPriorityPending.length,
        ActiveWakeRoutineCount: activeWakeRoutines.length,
        NextScheduledWakeAt: nextScheduledWakeAt,
    };
}

export function BuildChiefOfStaffAgentContext(
    input: ChiefOfStaffAgentContextInput,
): AgentContextRecord {
    const routineNames = input.Routines.map((r) => `${r.Name} (${r.Status})`).filter((n) => !!n);
    const boundedRoutineNames = BoundNameList(routineNames, AGENT_CONTEXT_NAME_LIST_CAP);
    const boundedAgentNames = BoundNameList(
        [...(input.AvailableAgentNames ?? [])],
        AGENT_CONTEXT_NAME_LIST_CAP,
    );

    return {
        Surface: 'ChiefOfStaff',
        Page: input.Page,
        SearchText: input.SearchText,
        SelectedAgentID: input.SelectedAgentID ?? null,
        SelectedAgentName: input.SelectedAgentName ?? CHIEF_OF_STAFF_AGENT_NAME,
        AvailableAgentNames: boundedAgentNames,
        PendingApprovalCount: input.Metrics.PendingApprovalCount,
        HighPriorityPendingCount: input.Metrics.HighPriorityPendingCount,
        ActiveWakeRoutineCount: input.Metrics.ActiveWakeRoutineCount,
        NextScheduledWakeAt: input.Metrics.NextScheduledWakeAt
            ? input.Metrics.NextScheduledWakeAt.toISOString()
            : null,
        GovernanceSummary: {
            DisplayName: input.Governance.DisplayName,
            Status: input.Governance.Status,
            OnboardingStatus: input.Governance.OnboardingStatus,
            CoordinationMode: input.Governance.CoordinationMode,
            DefaultDataAccessMode: input.Governance.DefaultDataAccessMode,
            EmailChannelMode: input.Governance.EmailChannelMode,
            CalendarChannelMode: input.Governance.CalendarChannelMode,
            PhoneChannelMode: input.Governance.PhoneChannelMode,
            MessagingChannelMode: input.Governance.MessagingChannelMode,
            AllowInterAgentCoordination: input.Governance.AllowInterAgentCoordination,
            RequireApprovalForExternalComms: input.Governance.RequireApprovalForExternalComms,
            RequireApprovalForFinancials: input.Governance.RequireApprovalForFinancials,
            RequireApprovalForDestructiveActions:
                input.Governance.RequireApprovalForDestructiveActions,
            AutoApproveAmountThreshold: input.Governance.AutoApproveAmountThreshold,
        },
        VisibleWakeRoutineNames: boundedRoutineNames,
    };
}

/** Validates a page parameter against the Chief of Staff application's own pages. */
export function ValidateChiefOfStaffPageParam(
    raw: string | number | boolean | null | undefined,
): { ok: true; value: ChiefOfStaffPage } | { ok: false; result: AgentToolResult } {
    return ValidateEnumParam(raw, CHIEF_OF_STAFF_PAGES, 'page');
}

export function ValidateSearchQueryParam(
    raw: string | number | boolean | null | undefined,
): { ok: true; value: string } | { ok: false; result: AgentToolResult } {
    return ValidateStringParam(raw, 'query');
}
