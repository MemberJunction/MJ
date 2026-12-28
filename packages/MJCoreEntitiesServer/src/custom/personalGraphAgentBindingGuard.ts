/**
 * @fileoverview Server-side enforcement for User-Scoped Personal Graphs (`ScopeEntityID = 'MJ: Users'`,
 * `ScopeRecordID = user.ID`, `LoadMode = 'OnDemand'`):
 *
 * 1. **Strict User Isolation:** Even Owner/Admin/Developer/Integration roles and `MJ: Graph Permissions`
 *    NEVER grant cross-user access to another user's Personal Graph, Concepts, Edges, or Permissions.
 * 2. **One-Way Outbound-Only Edge Invariant:**
 *    - Allowed: directed edges inside `PersonalGraph(UserA)` pointing outbound to shared business
 *      records, org graphs, or Canon concepts.
 *    - Blocked: inbound edges from shared/org/Canon graphs or `PersonalGraph(UserB)` targeting
 *      private nodes in `PersonalGraph(UserA)`, inbound Shared -> Personal edges inside
 *      `PersonalGraph(UserA)`, undirected cross-boundary edges, and Personal <-> Shared graph moves.
 * 3. **Unbypassable Entity-Layer Agent Binding Guard:**
 *    When executing inside `AgentExecutionContext`, an agent can ONLY read/write `PersonalGraph(UserA)`
 *    if `UserA` has explicitly authorized that agent (via `MJ: AI Agent User Policies` or enabled
 *    `MJ: User Connected Account Bindings` without an explicit deny). Having the `Personal Context Graph`
 *    Skill alone NEVER grants access.
 *
 * Auto-registers all PreRunView/PostRunView hooks, single-record read checkers, and the
 * `GraphEngine` agent binding evaluator on module load (R1-C1).
 *
 * @module @memberjunction/core-entities-server
 */

import {
    AgentExecutionContext,
    AttachServerSecurityPredicate,
    BaseEntity,
    CompositeKey,
    DatabaseProviderBase,
    GetDataHooks,
    Metadata,
    RegisterDataHook,
    RegisterEntitySingleRecordReadChecker,
    RegisterPostRunViewProtectedEntity,
    RunView,
    UserInfo,
    ValidationErrorInfo,
    ValidationErrorType,
    WellKnownUserSource,
    type AgentExecutionContextFrame,
    type IEntityDataProvider,
    type IMetadataProvider,
    type PostRunViewHook,
    type PreRunViewHook,
    type RunViewParams,
} from '@memberjunction/core';
import {
    GetPersonalGraphOwnerUserID,
    GraphEngine,
    IsPersonalGraphOwner,
    ClassifyGraphScope,
    IsPersonalUserGraph,
    IsPrivatePersonalEntityName,
    PERSONAL_GRAPH_SCOPE_ENTITY_NAME,
    RegisterPersonalGraphAgentBindingEvaluator,
    ResolveEndpointEntityName,
    ResolveUsersEntityID,
    type MJAIAgentUserPolicyEntity,
    type MJGraphConceptEntity,
    type MJGraphEdgeEntity,
    type MJGraphEdgeTypeEntity,
    type MJGraphEntity,
    type MJGraphPermissionEntity,
    type MJUserConnectedAccountBindingEntity,
    type PersonalGraphAccessMode,
    type PersonalGraphAgentBindingDecision,
    type PersonalGraphScopeLike,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, GetGlobalObjectStore, UUIDsEqual } from '@memberjunction/global';

const GRAPHS_ENTITY = 'MJ: Graphs';
const GRAPH_EDGES_ENTITY = 'MJ: Graph Edges';
const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const GRAPH_PERMISSIONS_ENTITY = 'MJ: Graph Permissions';
const AI_AGENTS_ENTITY = 'MJ: AI Agents';
const AGENT_USER_POLICIES_ENTITY = 'MJ: AI Agent User Policies';
const USER_CONNECTED_ACCOUNT_BINDINGS_ENTITY = 'MJ: User Connected Account Bindings';

export type PersonalGraphProtectedEntityName =
    | typeof GRAPHS_ENTITY
    | typeof GRAPH_EDGES_ENTITY
    | typeof GRAPH_CONCEPTS_ENTITY
    | typeof GRAPH_PERMISSIONS_ENTITY;

const PROTECTED_ENTITY_NAMES_LOWER: ReadonlyMap<string, PersonalGraphProtectedEntityName> = new Map([
    [GRAPHS_ENTITY.toLowerCase(), GRAPHS_ENTITY],
    [GRAPH_EDGES_ENTITY.toLowerCase(), GRAPH_EDGES_ENTITY],
    [GRAPH_CONCEPTS_ENTITY.toLowerCase(), GRAPH_CONCEPTS_ENTITY],
    [GRAPH_PERMISSIONS_ENTITY.toLowerCase(), GRAPH_PERMISSIONS_ENTITY],
]);

export const PERSONAL_GRAPH_OWNER_ONLY_DENIED_MESSAGE =
    'Personal User-Scoped Graphs are strictly private to their owning user (ScopeRecordID = UserID).';

export const PERSONAL_GRAPH_LOAD_MODE_DENIED_MESSAGE =
    'Personal User-Scoped Graphs must use LoadMode = "OnDemand" and cannot be globally preloaded.';

export const PERSONAL_GRAPH_SCOPE_IMMUTABLE_MESSAGE =
    'ScopeEntityID and ScopeRecordID cannot be reassigned across Personal/Shared boundaries or between users.';

export const PERSONAL_GRAPH_SHARE_DENIED_MESSAGE =
    'Personal User-Scoped Graphs cannot be shared with other users or roles via MJ: Graph Permissions.';

export const PERSONAL_GRAPH_INBOUND_EDGE_DENIED_MESSAGE =
    'One-way outbound-only Personal Graph invariant violated: inbound, undirected cross-boundary, cross-user, or cross-boundary graph-move edges targeting a Personal Graph or private personal record are forbidden.';

export const PERSONAL_GRAPH_SCOPE_UNVERIFIED_DENIED_MESSAGE =
    'Could not authoritatively verify whether the target graph is a Personal User-Scoped Graph; access denied fail-closed.';

const HOOKS_REGISTERED_KEY = '__MJ_PERSONAL_GRAPH_SECURITY_HOOKS_REGISTERED__';
const PRE_RUNVIEW_DECISION_MAP_KEY = '__MJ_PERSONAL_GRAPH_PRE_RUNVIEW_DECISIONS__';

const PERSONAL_GRAPH_POLICY_SETTING_KEYS = [
    'personalGraphAccess',
    'PersonalGraphAccess',
    'personal_graph_access',
    'personalContextGraphAccess',
] as const;

const PERSONAL_GRAPH_READ_SCOPE = 'personal_graph:read';
const PERSONAL_GRAPH_WRITE_SCOPE = 'personal_graph:write';

export type PersonalGraphBindingErrorCode =
    | 'AGENT_PERSONAL_GRAPH_NOT_BOUND'
    | 'AGENT_PERSONAL_GRAPH_WRITE_NOT_BOUND'
    | 'AGENT_PERSONAL_GRAPH_DENIED';

/**
 * Typed error thrown when an AI agent inside `AgentExecutionContext` attempts to access
 * (read or write) a user's Personal Graph without explicit per-user authorization from that user.
 */
export class AgentPersonalGraphBindingError extends Error {
    public static readonly ErrorName = 'AgentPersonalGraphBindingError';
    public readonly ErrorCode: PersonalGraphBindingErrorCode;
    public readonly AgentID: string;
    public readonly AgentName: string | null;
    public readonly EntityName: PersonalGraphProtectedEntityName;
    public readonly UserID: string;

    constructor(params: {
        ErrorCode: PersonalGraphBindingErrorCode;
        AgentID: string;
        AgentName?: string | null;
        EntityName: PersonalGraphProtectedEntityName;
        UserID: string;
        Reason: string;
    }) {
        const label = params.AgentName?.trim()
            ? `Agent '${params.AgentName.trim()}' (${params.AgentID})`
            : `Agent (${params.AgentID})`;
        super(`[${params.ErrorCode}] ${label} cannot access Personal Graph via '${params.EntityName}': ${params.Reason}`);
        this.name = AgentPersonalGraphBindingError.ErrorName;
        this.ErrorCode = params.ErrorCode;
        this.AgentID = params.AgentID;
        this.AgentName = params.AgentName?.trim() || null;
        this.EntityName = params.EntityName;
        this.UserID = params.UserID;
    }
}

/** Minimal scope projection of an `MJ: Graphs` row. */
export interface GraphScopeInfo {
    readonly ID: string;
    readonly ScopeEntityID: string | null;
    readonly ScopeEntity?: string | null;
    readonly ScopeRecordID: string | null;
    readonly LoadMode?: string | null;
}

/**
 * Authoritative tri-state graph scope classification (R1-H1):
 * - `'Personal'`: verified User-scoped Personal Graph (`ScopeEntityID = 'MJ: Users'`).
 * - `'Shared'`: verified non-personal graph.
 * - `'Unknown'`: could not be resolved (query failed, missing row, or unavailable provider).
 */
export type GraphScopeResolution =
    | { readonly Status: 'Personal'; readonly Scope: GraphScopeInfo }
    | { readonly Status: 'Shared'; readonly Scope: GraphScopeInfo }
    | { readonly Status: 'Unknown'; readonly QueryFailed: boolean; readonly Reason: string };

type PolicyAccessState = 'Deny' | 'Unspecified' | 'ReadOnly' | 'ReadWrite';

interface StoredPreRunViewDecision {
    readonly EntityName: PersonalGraphProtectedEntityName;
    readonly Frame: AgentExecutionContextFrame | null;
    readonly User: UserInfo;
    readonly Provider: IMetadataProvider;
    readonly AgentAllowedRead: boolean;
    readonly AgentDenialCode: PersonalGraphBindingErrorCode;
    readonly AgentDenialReason: string | null;
}

function getPreRunViewDecisionMap(): WeakMap<RunViewParams, StoredPreRunViewDecision> {
    const store = GetGlobalObjectStore();
    if (store) {
        const existing = store[PRE_RUNVIEW_DECISION_MAP_KEY];
        if (existing instanceof WeakMap) {
            return existing as WeakMap<RunViewParams, StoredPreRunViewDecision>;
        }
        const created = new WeakMap<RunViewParams, StoredPreRunViewDecision>();
        store[PRE_RUNVIEW_DECISION_MAP_KEY] = created;
        return created;
    }
    return new WeakMap<RunViewParams, StoredPreRunViewDecision>();
}

function isMetadataProvider(
    candidate: IEntityDataProvider | IMetadataProvider | null | undefined,
): candidate is IMetadataProvider {
    return Boolean(
        candidate &&
            typeof candidate === 'object' &&
            ('EntityByName' in candidate || 'Entities' in candidate),
    );
}

function resolveMetadataProvider(
    explicitProvider: IEntityDataProvider | IMetadataProvider | null | undefined,
    user: UserInfo | null | undefined,
): IMetadataProvider | null {
    if (isMetadataProvider(explicitProvider)) {
        return explicitProvider;
    }
    if (isMetadataProvider(user?.OwningProvider)) {
        return user.OwningProvider;
    }
    const globalMd = Metadata.Provider; // global-provider-ok: fallback when hook or entity has no bound provider
    return isMetadataProvider(globalMd) ? globalMd : null;
}

function isSystemUser(user: UserInfo | null | undefined): boolean {
    if (!user) {
        return false;
    }
    const sysId = UserCache.Instance?.GetSystemUser?.()?.ID;
    return Boolean(
        (sysId && UUIDsEqual(user.ID, sysId)) ||
            WellKnownUserSource.Instance.IsSystemUser(user),
    );
}

function resolveInternalLookupUser(fallbackUser: UserInfo | null | undefined): UserInfo | null {
    const sysUser = UserCache.Instance?.GetSystemUser?.();
    if (sysUser) {
        return sysUser;
    }
    return fallbackUser ?? null;
}

function hasRunViewCapability(provider: IMetadataProvider): boolean {
    return (
        ('InternalRunView' in provider &&
            typeof (provider as { InternalRunView?: unknown }).InternalRunView === 'function') ||
        ('RunView' in provider && typeof (provider as { RunView?: unknown }).RunView === 'function')
    );
}

/**
 * Returns `true` when an `'Unknown'` {@link GraphScopeResolution} MUST fail closed before any
 * Owner / Admin / Developer / Integration shortcut (R1-H1):
 * - ALWAYS true when the scope lookup query failed (`QueryFailed === true`).
 * - ALWAYS true on real `Database` providers that have `MJ: Users` in metadata (100% of real DBs).
 */
export function ShouldFailClosedOnUnknownGraphScope(
    _provider: IMetadataProvider | null | undefined,
    resolution: GraphScopeResolution,
): boolean {
    // Require positive 'Shared' or 'Personal' classification for EVERY graph-specific read/write (R2-H14).
    // Missing metadata, missing scope projections, and unavailable RunView capability all fail closed.
    return resolution.Status === 'Unknown';
}

function parsePolicyAccessLevel(
    policy: Pick<MJAIAgentUserPolicyEntity, 'Settings' | 'EntityAccessRules' | 'Status'>,
): PolicyAccessState {
    if (policy.Status !== 'Active') {
        return 'Unspecified';
    }
    const fromSettings = extractPersonalGraphAccessFromSettings(policy.Settings);
    if (fromSettings === 'Deny') {
        // Explicit deny in Settings ALWAYS wins — never falls through to EntityAccessRules (R1-H7).
        return 'Deny';
    }
    const fromRules = extractPersonalGraphAccessFromEntityRules(policy.EntityAccessRules);
    if (fromRules === 'Deny') {
        // Explicit deny in EntityAccessRules ALWAYS wins (R1-H7).
        return 'Deny';
    }
    if (fromSettings === 'ReadWrite' || fromRules === 'ReadWrite') {
        return 'ReadWrite';
    }
    if (fromSettings === 'ReadOnly' || fromRules === 'ReadOnly') {
        return 'ReadOnly';
    }
    return 'Unspecified';
}

function extractPersonalGraphAccessFromSettings(
    rawSettings: string | null | undefined,
): PolicyAccessState {
    if (!rawSettings || !rawSettings.trim()) {
        return 'Unspecified';
    }
    try {
        const parsed: unknown = JSON.parse(rawSettings);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return 'Unspecified';
        }
        const obj = parsed as Record<string, unknown>;
        const nested =
            obj['UserPolicySettings'] &&
            typeof obj['UserPolicySettings'] === 'object' &&
            !Array.isArray(obj['UserPolicySettings'])
                ? (obj['UserPolicySettings'] as Record<string, unknown>)
                : obj;
        let granted: PolicyAccessState = 'Unspecified';
        for (const key of PERSONAL_GRAPH_POLICY_SETTING_KEYS) {
            if (!(key in nested)) {
                continue;
            }
            const val = nested[key];
            if (val === false) {
                return 'Deny';
            }
            if (typeof val === 'string') {
                const norm = val.trim().toLowerCase();
                if (norm === 'deny' || norm === 'none' || norm === 'disabled' || norm === 'false') {
                    return 'Deny';
                }
                if (norm === 'readwrite' || norm === 'write' || norm === 'full') {
                    granted = 'ReadWrite';
                } else if (norm === 'readonly' || norm === 'read') {
                    if (granted === 'Unspecified') {
                        granted = 'ReadOnly';
                    }
                }
            }
        }
        return granted;
    } catch {
        return 'Unspecified';
    }
}

function extractPersonalGraphAccessFromEntityRules(
    rawRules: string | null | undefined,
): PolicyAccessState {
    if (!rawRules || !rawRules.trim()) {
        return 'Unspecified';
    }
    try {
        const parsed: unknown = JSON.parse(rawRules);
        if (!Array.isArray(parsed)) {
            return 'Unspecified';
        }
        let best: PolicyAccessState = 'Unspecified';
        for (const item of parsed) {
            if (!item || typeof item !== 'object') continue;
            const rule = item as Record<string, unknown>;
            const pattern = typeof rule['entityPattern'] === 'string' ? rule['entityPattern'].trim().toLowerCase() : '';
            const isPersonalGraphRule =
                pattern === 'personalgraph' ||
                pattern === 'personal_graph' ||
                pattern === 'mj: personal graph' ||
                pattern === 'mj: graphs' ||
                pattern === 'mj: graph edges' ||
                pattern === 'mj: graph concepts';
            if (!isPersonalGraphRule) {
                continue;
            }
            const effect = typeof rule['effect'] === 'string' ? rule['effect'].trim().toLowerCase() : '';
            const action = typeof rule['action'] === 'string' ? rule['action'].trim().toLowerCase() : '';
            if (
                effect === 'deny' ||
                action === 'deny' ||
                rule['deny'] === true ||
                rule['canRead'] === false
            ) {
                return 'Deny';
            }
            const canRead = rule['canRead'] === true || rule['read'] === true;
            const canWrite =
                rule['canWrite'] === true ||
                rule['canCreate'] === true ||
                rule['canUpdate'] === true ||
                rule['write'] === true;
            if (canWrite) {
                best = 'ReadWrite';
            } else if (canRead && best === 'Unspecified') {
                best = 'ReadOnly';
            }
        }
        return best;
    } catch {
        return 'Unspecified';
    }
}

function parseBindingScopeAccessLevel(
    rows: readonly Pick<MJUserConnectedAccountBindingEntity, 'AllowedScopesJSON' | 'IsEnabled'>[],
): PolicyAccessState {
    let level: PolicyAccessState = 'Unspecified';
    for (const row of rows) {
        if (!row.IsEnabled || !row.AllowedScopesJSON) {
            continue;
        }
        try {
            const parsed: unknown = JSON.parse(row.AllowedScopesJSON);
            if (!Array.isArray(parsed)) continue;
            for (const entry of parsed) {
                if (typeof entry !== 'string') continue;
                const scope = entry.trim().toLowerCase();
                if (scope === PERSONAL_GRAPH_WRITE_SCOPE) {
                    return 'ReadWrite';
                }
                if (scope === PERSONAL_GRAPH_READ_SCOPE) {
                    level = 'ReadOnly';
                }
            }
        } catch {
            continue;
        }
    }
    return level;
}

/**
 * Checks whether `agentId` has explicit per-user authorization from `ownerUser` for `mode`
 * (`'read'` | `'write'`) access to `ownerUser`'s Personal Graph.
 *
 * Strictly fail-closed (R1-H7):
 * - Explicit `'Deny'` in any active `MJ: AI Agent User Policies` row ALWAYS wins and CANNOT
 *   be upgraded by entity rules or `MJ: User Connected Account Bindings`.
 * - Having the `Personal Context Graph` Skill alone NEVER grants access.
 */
export async function CheckAgentPersonalGraphBinding(
    provider: IMetadataProvider,
    ownerUser: UserInfo,
    agentId: string,
    mode: PersonalGraphAccessMode,
): Promise<PersonalGraphAgentBindingDecision> {
    if (!ownerUser?.ID || ownerUser.IsActive === false || !agentId?.trim()) {
        return {
            Allowed: false,
            ErrorCode: mode === 'write' ? 'AGENT_PERSONAL_GRAPH_WRITE_NOT_BOUND' : 'AGENT_PERSONAL_GRAPH_NOT_BOUND',
            Reason: 'An active user and valid agent identity are required for Personal Graph access.',
        };
    }

    const cleanAgentId = agentId.trim();
    const lookupUser = resolveInternalLookupUser(ownerUser) ?? ownerUser;

    return AgentExecutionContext.Instance.RunWithoutAgent(async () => {
        const rv = RunView.FromMetadataProvider(provider);
        let grantedLevel: PolicyAccessState = 'Unspecified';

        // 1. Check MJ: AI Agent User Policies for explicit Personal Graph opt-in or explicit Deny.
        if (provider.EntityByName(AGENT_USER_POLICIES_ENTITY)) {
            const policyRes = await rv.RunView<
                Pick<MJAIAgentUserPolicyEntity, 'ID' | 'Status' | 'Settings' | 'EntityAccessRules'>
            >(
                {
                    EntityName: AGENT_USER_POLICIES_ENTITY,
                    ExtraFilter: `AgentID = '${EscapeSQLString(cleanAgentId)}' AND UserID = '${EscapeSQLString(ownerUser.ID)}' AND Status = 'Active'`,
                    Fields: ['ID', 'Status', 'Settings', 'EntityAccessRules'],
                    ResultType: 'simple',
                },
                lookupUser,
            );
            if (!policyRes.Success) {
                return {
                    Allowed: false,
                    ErrorCode: mode === 'write' ? 'AGENT_PERSONAL_GRAPH_WRITE_NOT_BOUND' : 'AGENT_PERSONAL_GRAPH_NOT_BOUND',
                    Reason: 'Failed to verify agent Personal Graph authorization policy (fail-closed).',
                };
            }
            if (Array.isArray(policyRes.Results)) {
                for (const row of policyRes.Results) {
                    const rowLevel = parsePolicyAccessLevel(row);
                    if (rowLevel === 'Deny') {
                        return {
                            Allowed: false,
                            ErrorCode: 'AGENT_PERSONAL_GRAPH_DENIED',
                            Reason:
                                'User policy explicitly denies this agent access to the user Personal Graph.',
                        };
                    }
                    if (rowLevel === 'ReadWrite') {
                        grantedLevel = 'ReadWrite';
                    } else if (rowLevel === 'ReadOnly' && grantedLevel === 'Unspecified') {
                        grantedLevel = 'ReadOnly';
                    }
                }
            }
        }

        // 2. Check MJ: User Connected Account Bindings for explicit personal_graph:* scopes
        // (only reached when no active policy explicitly denied access).
        if (grantedLevel !== 'ReadWrite' && provider.EntityByName(USER_CONNECTED_ACCOUNT_BINDINGS_ENTITY)) {
            const agentsEntity = provider.EntityByName(AI_AGENTS_ENTITY);
            const targetEntityFilter = agentsEntity?.ID
                ? `TargetEntityID = '${EscapeSQLString(agentsEntity.ID)}' AND `
                : '';
            const bindingRes = await rv.RunView<
                Pick<MJUserConnectedAccountBindingEntity, 'ID' | 'IsEnabled' | 'AllowedScopesJSON'>
            >(
                {
                    EntityName: USER_CONNECTED_ACCOUNT_BINDINGS_ENTITY,
                    ExtraFilter: `${targetEntityFilter}UserID = '${EscapeSQLString(ownerUser.ID)}' AND TargetRecordID = '${EscapeSQLString(cleanAgentId)}' AND IsEnabled = 1`,
                    Fields: ['ID', 'IsEnabled', 'AllowedScopesJSON'],
                    ResultType: 'simple',
                },
                lookupUser,
            );
            if (bindingRes.Success && Array.isArray(bindingRes.Results)) {
                const bindingLevel = parseBindingScopeAccessLevel(bindingRes.Results);
                if (bindingLevel === 'ReadWrite') {
                    grantedLevel = 'ReadWrite';
                } else if (bindingLevel === 'ReadOnly' && grantedLevel === 'Unspecified') {
                    grantedLevel = 'ReadOnly';
                }
            }
        }

        if (grantedLevel === 'ReadWrite') {
            return { Allowed: true };
        }
        if (grantedLevel === 'ReadOnly' && mode === 'read') {
            return { Allowed: true };
        }
        if (grantedLevel === 'ReadOnly' && mode === 'write') {
            return {
                Allowed: false,
                ErrorCode: 'AGENT_PERSONAL_GRAPH_WRITE_NOT_BOUND',
                Reason:
                    'Agent has ReadOnly authorization on this user Personal Graph; explicit write binding is required for mutations.',
            };
        }
        return {
            Allowed: false,
            ErrorCode: mode === 'write' ? 'AGENT_PERSONAL_GRAPH_WRITE_NOT_BOUND' : 'AGENT_PERSONAL_GRAPH_NOT_BOUND',
            Reason:
                'User has not explicitly bound or authorized this agent for Personal Graph access. Holding the Personal Context Graph Skill alone does not grant access.',
        };
    });
}

/**
 * Throws {@link AgentPersonalGraphBindingError} when executing inside an `AgentExecutionContext`
 * whose agent is NOT explicitly authorized by `ownerUser` for `mode` access.
 */
export async function EnforcePersonalGraphAgentBinding(
    provider: IMetadataProvider,
    ownerUser: UserInfo | null | undefined,
    entityName: PersonalGraphProtectedEntityName,
    mode: PersonalGraphAccessMode,
): Promise<void> {
    const frame = AgentExecutionContext.Instance.GetCurrent();
    if (!frame) {
        return;
    }
    if (!ownerUser?.ID) {
        throw new AgentPersonalGraphBindingError({
            ErrorCode: mode === 'write' ? 'AGENT_PERSONAL_GRAPH_WRITE_NOT_BOUND' : 'AGENT_PERSONAL_GRAPH_NOT_BOUND',
            AgentID: frame.AgentID,
            AgentName: frame.AgentName,
            EntityName: entityName,
            UserID: '',
            Reason: 'No active owning user context is available for Personal Graph agent authorization.',
        });
    }
    const decision = await CheckAgentPersonalGraphBinding(provider, ownerUser, frame.AgentID, mode);
    if (!decision.Allowed) {
        throw new AgentPersonalGraphBindingError({
            ErrorCode:
                decision.ErrorCode ??
                (mode === 'write' ? 'AGENT_PERSONAL_GRAPH_WRITE_NOT_BOUND' : 'AGENT_PERSONAL_GRAPH_NOT_BOUND'),
            AgentID: frame.AgentID,
            AgentName: frame.AgentName,
            EntityName: entityName,
            UserID: ownerUser.ID,
            Reason: decision.Reason ?? 'Agent is not explicitly bound to this user Personal Graph.',
        });
    }
}

/**
 * Authoritatively resolves a graph ID into `'Personal'`, `'Shared'`, or `'Unknown'` (R1-H1).
 * Queries `MJ: Graphs` inside `RunWithoutAgent` using SystemUser first on Database providers
 * (bypassing RLS so another user's Personal Graph is reliably identified), falling back to
 * `fallbackUser`.
 */
interface CachedGraphScopeEntry {
    readonly Status: 'Personal' | 'Shared';
    readonly Scope: GraphScopeInfo;
    readonly CachedAtMs: number;
}

const DB_GRAPH_SCOPE_CACHE = new WeakMap<IMetadataProvider, Map<string, CachedGraphScopeEntry>>();
const DB_GRAPH_SCOPE_CACHE_PROVIDERS = new Set<IMetadataProvider>();
const DB_GRAPH_SCOPE_CACHE_TTL_MS = 30_000; // positive-only immutable scope cache TTL (ms), invalidated on MJGraphEntityServer Save/Delete

/**
 * Invalidates cached positive graph-scope classifications (`Personal` / `Shared`).
 * Called on `MJGraphEntityServer.Save`/`Delete` and user revocation events.
 */
export function InvalidatePersonalGraphScopeCache(
    provider?: IMetadataProvider | null,
    graphId?: string | null,
): void {
    const key = graphId?.trim().toLowerCase() ?? null;
    if (provider) {
        const map = DB_GRAPH_SCOPE_CACHE.get(provider);
        if (!map) return;
        if (key) {
            map.delete(key);
        } else {
            map.clear();
        }
        return;
    }
    for (const prov of Array.from(DB_GRAPH_SCOPE_CACHE_PROVIDERS)) {
        const map = DB_GRAPH_SCOPE_CACHE.get(prov);
        if (!map) {
            DB_GRAPH_SCOPE_CACHE_PROVIDERS.delete(prov);
            continue;
        }
        if (key) {
            map.delete(key);
        } else {
            map.clear();
        }
    }
}

export async function ResolveGraphScopeByID(
    provider: IMetadataProvider,
    graphId: string | null | undefined,
    fallbackUser?: UserInfo | null,
): Promise<GraphScopeResolution> {
    const cleanId = graphId?.trim();
    if (!cleanId) {
        return { Status: 'Unknown', QueryFailed: false, Reason: 'Empty GraphID.' };
    }
    if (typeof provider.EntityByName !== 'function' || !provider.EntityByName(GRAPHS_ENTITY)) {
        return { Status: 'Unknown', QueryFailed: false, Reason: 'MJ: Graphs metadata unavailable.' };
    }
    if (!hasRunViewCapability(provider)) {
        return { Status: 'Unknown', QueryFailed: false, Reason: 'Provider does not support RunView.' };
    }
    const cacheKey = cleanId.toLowerCase();
    const useDbCache = provider.ProviderType === 'Database';
    if (useDbCache) {
        const cached = DB_GRAPH_SCOPE_CACHE.get(provider)?.get(cacheKey);
        if (cached && Date.now() - cached.CachedAtMs < DB_GRAPH_SCOPE_CACHE_TTL_MS) {
            return { Status: cached.Status, Scope: cached.Scope };
        }
    }

    const sysUser = resolveInternalLookupUser(null);
    const candidateUsers: UserInfo[] = [];
    // On Database providers, try SystemUser FIRST so strict Personal Graph RLS never hides
    // another user's Personal Graph during cross-user boundary checks.
    if (provider.ProviderType === 'Database' && sysUser) {
        candidateUsers.push(sysUser);
    }
    if (fallbackUser && !candidateUsers.some((u) => UUIDsEqual(u.ID, fallbackUser.ID))) {
        candidateUsers.push(fallbackUser);
    }
    if (sysUser && !candidateUsers.some((u) => UUIDsEqual(u.ID, sysUser.ID))) {
        candidateUsers.push(sysUser);
    }
    if (candidateUsers.length === 0) {
        return { Status: 'Unknown', QueryFailed: false, Reason: 'No lookup user available.' };
    }

    return AgentExecutionContext.Instance.RunWithoutAgent(async () => {
        const rv = RunView.FromMetadataProvider(provider);
        let sawFailure = false;
        let lastError = 'Graph row not found.';
        for (const candidate of candidateUsers) {
            try {
                const res = await rv.RunView<
                    Pick<MJGraphEntity, 'ID' | 'ScopeEntityID' | 'ScopeEntity' | 'ScopeRecordID' | 'LoadMode'>
                >(
                    {
                        EntityName: GRAPHS_ENTITY,
                        ExtraFilter: `ID = '${EscapeSQLString(cleanId)}'`,
                        Fields: ['ID', 'ScopeEntityID', 'ScopeEntity', 'ScopeRecordID', 'LoadMode'],
                        MaxRows: 1,
                        BypassCache: true,
                        ResultType: 'simple',
                    },
                    candidate,
                );
                if (!res?.Success) {
                    sawFailure = true;
                    lastError = res?.ErrorMessage || 'RunView failed loading MJ: Graphs scope.';
                    continue;
                }
                if (Array.isArray(res.Results) && res.Results.length > 0 && res.Results[0]) {
                    const row = res.Results[0];
                    const classified = ClassifyGraphScope(row, provider);
                    if (classified === 'Unknown') {
                        continue;
                    }
                    if (useDbCache) {
                        let map = DB_GRAPH_SCOPE_CACHE.get(provider);
                        if (!map) {
                            map = new Map();
                            DB_GRAPH_SCOPE_CACHE.set(provider, map);
                            DB_GRAPH_SCOPE_CACHE_PROVIDERS.add(provider);
                        }
                        map.set(cacheKey, { Status: classified, Scope: row, CachedAtMs: Date.now() });
                    }
                    return {
                        Status: classified,
                        Scope: row,
                    };
                }
            } catch (err: unknown) {
                sawFailure = true;
                lastError = err instanceof Error ? err.message : String(err);
            }
        }
        return {
            Status: 'Unknown',
            QueryFailed: sawFailure,
            Reason: lastError,
        };
    });
}

/**
 * Convenience wrapper returning {@link GraphScopeInfo} or `null` when unresolved.
 * Prefer {@link ResolveGraphScopeByID} for security decisions that must distinguish unknown scope.
 */
export async function LoadGraphScopeInfoByID(
    provider: IMetadataProvider,
    graphId: string | null | undefined,
    fallbackUser?: UserInfo | null,
): Promise<GraphScopeInfo | null> {
    const resolved = await ResolveGraphScopeByID(provider, graphId, fallbackUser);
    return resolved.Status === 'Unknown' ? null : resolved.Scope;
}

interface ChildGraphLookupResult {
    readonly Found: boolean;
    readonly GraphID: string | null;
    readonly Failed: boolean;
}

/**
 * Resolves the owning `GraphID` of a `MJ: Graph Concepts` or `MJ: Graph Edges` record inside
 * `RunWithoutAgent` strictly to enforce Personal Graph isolation & outbound-only edges (R1-H4).
 */
async function loadGraphIdForGraphChildRecord(
    provider: IMetadataProvider,
    entityName: 'MJ: Graph Concepts' | 'MJ: Graph Edges',
    recordId: string,
    fallbackUser?: UserInfo | null,
): Promise<ChildGraphLookupResult> {
    const cleanId = recordId?.trim();
    const targetEntityInfo = provider.EntityByName(entityName);
    if (!cleanId || !targetEntityInfo || !hasRunViewCapability(provider)) {
        return { Found: false, GraphID: null, Failed: false };
    }
    const lookupUser = resolveInternalLookupUser(fallbackUser);
    if (!lookupUser) {
        return { Found: false, GraphID: null, Failed: false };
    }
    const whereClause = CompositeKey.FromURLSegment(targetEntityInfo, cleanId).ToWhereClause();
    return AgentExecutionContext.Instance.RunWithoutAgent(async () => {
        const rv = RunView.FromMetadataProvider(provider);
        try {
            const res = await rv.RunView<{ GraphID?: string | null }>(
                {
                    EntityName: entityName,
                    ExtraFilter: whereClause,
                    Fields: ['GraphID'],
                    MaxRows: 1,
                    BypassCache: true,
                    ResultType: 'simple',
                },
                lookupUser,
            );
            if (!res.Success) {
                return { Found: false, GraphID: null, Failed: true };
            }
            if (!Array.isArray(res.Results) || res.Results.length === 0) {
                return { Found: false, GraphID: null, Failed: false };
            }
            const graphId = res.Results[0]?.GraphID?.trim() || null;
            return { Found: Boolean(graphId), GraphID: graphId, Failed: false };
        } catch {
            return { Found: false, GraphID: null, Failed: true };
        }
    });
}

/**
 * Resolves the stored (pre-mutation) `ScopeEntityID` and `ScopeRecordID` of a saved `MJ: Graphs`
 * entity while preserving literal `null` `OldValue` (R1-H2).
 */
function safeReadGraphId(entity: { GraphID?: string | null }): string | null {
    try {
        return entity.GraphID?.trim() || null;
    } catch {
        return null;
    }
}

function safeGetFieldByName(
    entity: { GetFieldByName?: (name: string) => { OldValue?: unknown; Value?: unknown; Dirty?: boolean } | undefined },
    name: string,
): { OldValue?: unknown; Value?: unknown; Dirty?: boolean } | undefined {
    if (typeof entity.GetFieldByName !== 'function') {
        return undefined;
    }
    try {
        return entity.GetFieldByName(name);
    } catch {
        return undefined;
    }
}

export function ExtractStoredGraphScope(graph: MJGraphEntity): {
    ScopeEntityID: string | null;
    ScopeRecordID: string | null;
    ScopeEntityChanged: boolean;
    ScopeRecordChanged: boolean;
} {
    const scopeEntityField = safeGetFieldByName(graph, 'ScopeEntityID');
    const scopeRecordField = safeGetFieldByName(graph, 'ScopeRecordID');
    const normalizeFieldStr = (v: unknown): string | null =>
        typeof v === 'string' && v.trim().length > 0 ? v.trim() : null;
    const entityDirty = Boolean(
        graph.IsSaved &&
            (scopeEntityField?.Dirty ||
                (scopeEntityField != null &&
                    'OldValue' in scopeEntityField &&
                    !uuidStringsEqual(normalizeFieldStr(scopeEntityField.OldValue), graph.ScopeEntityID))),
    );
    const recordDirty = Boolean(
        graph.IsSaved &&
            (scopeRecordField?.Dirty ||
                (scopeRecordField != null &&
                    'OldValue' in scopeRecordField &&
                    !uuidStringsEqual(normalizeFieldStr(scopeRecordField.OldValue), graph.ScopeRecordID))),
    );

    const prevScopeEntityId: string | null = entityDirty
        ? typeof scopeEntityField?.OldValue === 'string' && scopeEntityField.OldValue.trim().length > 0
            ? scopeEntityField.OldValue.trim()
            : null
        : (graph.ScopeEntityID ?? null);

    const prevScopeRecordId: string | null = recordDirty
        ? typeof scopeRecordField?.OldValue === 'string' && scopeRecordField.OldValue.trim().length > 0
            ? scopeRecordField.OldValue.trim()
            : null
        : (graph.ScopeRecordID ?? null);

    const scopeEntityChanged = entityDirty && !uuidStringsEqual(prevScopeEntityId, graph.ScopeEntityID);
    const scopeRecordChanged = recordDirty && !uuidStringsEqual(prevScopeRecordId, graph.ScopeRecordID);

    return {
        ScopeEntityID: prevScopeEntityId,
        ScopeRecordID: prevScopeRecordId,
        ScopeEntityChanged: scopeEntityChanged,
        ScopeRecordChanged: scopeRecordChanged,
    };
}

/**
 * Checks whether a single `MJ: Graphs` entity write (`create` / `update` / `delete`) satisfies
 * Personal User-Scoped Graph invariants (R1-H2):
 * - Preserves literal `null` `OldValue` so shared -> personal promotion is detected and refused.
 * - Rejects ANY update crossing the Personal <-> Shared boundary or changing `ScopeRecordID`.
 * - `LoadMode` MUST be `'OnDemand'`.
 * - Caller MUST be `ScopeRecordID` (strictly owner-only — NO Owner/Admin bypass).
 * - Enforces unbypassable agent write binding when inside `AgentExecutionContext`.
 */
export async function ValidatePersonalGraphEntityWriteAsync(
    graph: MJGraphEntity,
    operation: 'create' | 'update' | 'delete',
): Promise<ValidationErrorInfo | null> {
    const provider = resolveMetadataProvider(graph.ProviderToUse, graph.ContextCurrentUser);
    const currentIsPersonal = IsPersonalUserGraph(graph, provider);

    const stored = ExtractStoredGraphScope(graph);
    const wasPersonal =
        graph.IsSaved &&
        IsPersonalUserGraph(
            { ScopeEntityID: stored.ScopeEntityID, ScopeRecordID: stored.ScopeRecordID },
            provider,
        );

    if (!currentIsPersonal && !wasPersonal) {
        return null;
    }

    if (graph.IsSaved && operation === 'update') {
        if (wasPersonal !== currentIsPersonal || stored.ScopeEntityChanged || stored.ScopeRecordChanged) {
            return new ValidationErrorInfo(
                'ScopeRecordID',
                PERSONAL_GRAPH_SCOPE_IMMUTABLE_MESSAGE,
                graph.ScopeRecordID,
                ValidationErrorType.Failure,
            );
        }
    }

    if (operation !== 'delete' && graph.LoadMode !== 'OnDemand') {
        return new ValidationErrorInfo(
            'LoadMode',
            PERSONAL_GRAPH_LOAD_MODE_DENIED_MESSAGE,
            graph.LoadMode,
            ValidationErrorType.Failure,
        );
    }

    const effectiveScope: PersonalGraphScopeLike = wasPersonal
        ? { ScopeEntityID: stored.ScopeEntityID, ScopeRecordID: stored.ScopeRecordID }
        : graph;
    const actor = graph.ContextCurrentUser;
    const frame = AgentExecutionContext.Instance.GetCurrent();

    if (!frame && isSystemUser(actor)) {
        return null;
    }

    if (!IsPersonalGraphOwner(effectiveScope, actor, provider)) {
        return new ValidationErrorInfo(
            'ScopeRecordID',
            PERSONAL_GRAPH_OWNER_ONLY_DENIED_MESSAGE,
            graph.ScopeRecordID,
            ValidationErrorType.Failure,
        );
    }

    if (provider) {
        await EnforcePersonalGraphAgentBinding(provider, actor, GRAPHS_ENTITY, 'write');
    }
    return null;
}

/**
 * Unconditional owner-only + agent write-binding check for `MJ: Graph Concepts` across ALL write
 * paths (`ValidateAsync`, `Save`, `SkipAsyncValidation`, `ReplayOnly`, and `Delete`) (R1-H5).
 * Validates BOTH stored (`OldValue`) and proposed `GraphID`s and refuses cross-boundary moves.
 */
export async function ValidatePersonalGraphConceptWriteAsync(
    concept: MJGraphConceptEntity,
    provider: IEntityDataProvider | IMetadataProvider | null | undefined,
    operation: 'create' | 'update' | 'delete',
): Promise<ValidationErrorInfo | null> {
    const resolvedProvider = resolveMetadataProvider(provider ?? concept.ProviderToUse, concept.ContextCurrentUser);
    if (!resolvedProvider) {
        return null;
    }
    const graphIdField = safeGetFieldByName(concept, 'GraphID');
    const storedGraphId =
        concept.IsSaved && typeof graphIdField?.OldValue === 'string' && graphIdField.OldValue.trim().length > 0
            ? graphIdField.OldValue.trim()
            : null;
    const currentGraphId = safeReadGraphId(concept);

    const idsToCheck: string[] = [];
    if (storedGraphId) idsToCheck.push(storedGraphId);
    if (currentGraphId && (!storedGraphId || !UUIDsEqual(storedGraphId, currentGraphId))) {
        idsToCheck.push(currentGraphId);
    }
    if (idsToCheck.length === 0) {
        return null;
    }

    const actor = concept.ContextCurrentUser;
    const frame = AgentExecutionContext.Instance.GetCurrent();
    const resolvedById = new Map<string, GraphScopeResolution>();
    let anyPersonal = false;

    for (const gid of idsToCheck) {
        const res = await ResolveGraphScopeByID(resolvedProvider, gid, actor);
        resolvedById.set(gid.toLowerCase(), res);
        if (ShouldFailClosedOnUnknownGraphScope(resolvedProvider, res)) {
            return new ValidationErrorInfo(
                'GraphID',
                PERSONAL_GRAPH_SCOPE_UNVERIFIED_DENIED_MESSAGE,
                gid,
                ValidationErrorType.Failure,
            );
        }
        if (res.Status === 'Personal') {
            anyPersonal = true;
        }
    }

    if (!anyPersonal) {
        return null;
    }

    // Refuse moving a concept across a Personal <-> Shared or cross-user boundary.
    if (concept.IsSaved && storedGraphId && currentGraphId && !UUIDsEqual(storedGraphId, currentGraphId)) {
        return new ValidationErrorInfo(
            'GraphID',
            PERSONAL_GRAPH_SCOPE_IMMUTABLE_MESSAGE,
            currentGraphId,
            ValidationErrorType.Failure,
        );
    }

    if (!frame && isSystemUser(actor)) {
        return null;
    }

    for (const gid of idsToCheck) {
        const res = resolvedById.get(gid.toLowerCase());
        if (res?.Status === 'Personal' && !IsPersonalGraphOwner(res.Scope, actor, resolvedProvider)) {
            return new ValidationErrorInfo(
                'GraphID',
                PERSONAL_GRAPH_OWNER_ONLY_DENIED_MESSAGE,
                gid,
                ValidationErrorType.Failure,
            );
        }
    }

    await EnforcePersonalGraphAgentBinding(resolvedProvider, actor, GRAPH_CONCEPTS_ENTITY, 'write');
    return null;
}

/**
 * Refuses sharing a Personal User-Scoped Graph via `MJ: Graph Permissions` with any role or
 * any user other than the Personal Graph's own `ScopeRecordID`, validates BOTH stored (`OldValue`)
 * and proposed `GraphID`s, fails closed on unknown DB scope, and enforces strict owner + agent
 * write binding BEFORE any Owner shortcut (R1-H6).
 */
export async function ValidatePersonalGraphPermissionWriteAsync(
    permission: MJGraphPermissionEntity,
    operation: 'create' | 'update' | 'delete',
): Promise<ValidationErrorInfo | null> {
    const provider = resolveMetadataProvider(permission.ProviderToUse, permission.ContextCurrentUser);
    if (!provider) {
        return null;
    }
    const graphIdField = safeGetFieldByName(permission, 'GraphID');
    const storedGraphId =
        permission.IsSaved && typeof graphIdField?.OldValue === 'string' && graphIdField.OldValue.trim().length > 0
            ? graphIdField.OldValue.trim()
            : null;
    const currentGraphId = safeReadGraphId(permission);

    const idsToCheck: string[] = [];
    if (storedGraphId) idsToCheck.push(storedGraphId);
    if (currentGraphId && (!storedGraphId || !UUIDsEqual(storedGraphId, currentGraphId))) {
        idsToCheck.push(currentGraphId);
    }
    if (idsToCheck.length === 0) {
        return null;
    }

    const actor = permission.ContextCurrentUser;
    const frame = AgentExecutionContext.Instance.GetCurrent();
    const resolutions: Array<{ GraphID: string; Resolution: GraphScopeResolution }> = [];
    let anyPersonal = false;

    for (const gid of idsToCheck) {
        const resolution = await ResolveGraphScopeByID(provider, gid, actor);
        resolutions.push({ GraphID: gid, Resolution: resolution });
        if (ShouldFailClosedOnUnknownGraphScope(provider, resolution)) {
            return new ValidationErrorInfo(
                'GraphID',
                PERSONAL_GRAPH_SCOPE_UNVERIFIED_DENIED_MESSAGE,
                gid,
                ValidationErrorType.Failure,
            );
        }
        if (resolution.Status === 'Personal') {
            anyPersonal = true;
        }
    }

    if (!anyPersonal) {
        return null;
    }

    // Refuse moving a permission row off or onto a Personal Graph.
    if (permission.IsSaved && storedGraphId && currentGraphId && !UUIDsEqual(storedGraphId, currentGraphId)) {
        return new ValidationErrorInfo(
            'GraphID',
            PERSONAL_GRAPH_SHARE_DENIED_MESSAGE,
            currentGraphId,
            ValidationErrorType.Failure,
        );
    }

    for (const { GraphID, Resolution } of resolutions) {
        if (Resolution.Status !== 'Personal') {
            continue;
        }
        const graphScope = Resolution.Scope;
        if (operation !== 'delete') {
            const ownerId = graphScope.ScopeRecordID?.trim() ?? '';
            const hasRole = Boolean(permission.RoleID && permission.RoleID.trim().length > 0);
            const matchesOwner = Boolean(permission.UserID && ownerId && UUIDsEqual(permission.UserID, ownerId));
            if (hasRole || !matchesOwner) {
                return new ValidationErrorInfo(
                    'UserID',
                    PERSONAL_GRAPH_SHARE_DENIED_MESSAGE,
                    permission.UserID ?? permission.RoleID,
                    ValidationErrorType.Failure,
                );
            }
        }
        if (!frame && isSystemUser(actor)) {
            continue;
        }
        if (!IsPersonalGraphOwner(graphScope, actor, provider)) {
            return new ValidationErrorInfo(
                'GraphID',
                PERSONAL_GRAPH_OWNER_ONLY_DENIED_MESSAGE,
                GraphID,
                ValidationErrorType.Failure,
            );
        }
    }

    if (frame || !isSystemUser(actor)) {
        await EnforcePersonalGraphAgentBinding(provider, actor, GRAPH_PERMISSIONS_ENTITY, 'write');
    }
    return null;
}

type ServerEndpointDomain = 'PersonalOwn' | 'PersonalOther' | 'Shared' | 'Unknown';

/**
 * Enforces Strict Personal Graph User Isolation, One-Way Outbound-Only Edge Invariant,
 * Directedness across the boundary, and No Personal<->Shared graph moves on `MJ: Graph Edges`
 * across create, update, skip-validation, and delete paths (R1-H3, R1-H4).
 */
export async function ValidatePersonalGraphEdgeBoundaryAsync(
    edge: MJGraphEdgeEntity,
    provider: IMetadataProvider,
    operation: 'create' | 'update' | 'delete',
    edgeType?: Pick<MJGraphEdgeTypeEntity, 'IsDirected' | 'Name'> | null,
): Promise<ValidationErrorInfo | null> {
    const actor = edge.ContextCurrentUser;
    const frame = AgentExecutionContext.Instance.GetCurrent();

    const graphIdField = safeGetFieldByName(edge, 'GraphID');
    const storedGraphId =
        edge.IsSaved && typeof graphIdField?.OldValue === 'string' && graphIdField.OldValue.trim().length > 0
            ? graphIdField.OldValue.trim()
            : null;
    const currentGraphId = edge.GraphID?.trim() || null;

    if (!currentGraphId && !storedGraphId) {
        return null;
    }

    const currentRes = currentGraphId
        ? await ResolveGraphScopeByID(provider, currentGraphId, actor)
        : null;
    const storedRes =
        storedGraphId && (!currentGraphId || !UUIDsEqual(storedGraphId, currentGraphId))
            ? await ResolveGraphScopeByID(provider, storedGraphId, actor)
            : currentRes;

    if (currentRes && ShouldFailClosedOnUnknownGraphScope(provider, currentRes)) {
        return new ValidationErrorInfo(
            'GraphID',
            PERSONAL_GRAPH_SCOPE_UNVERIFIED_DENIED_MESSAGE,
            currentGraphId,
            ValidationErrorType.Failure,
        );
    }
    if (storedRes && ShouldFailClosedOnUnknownGraphScope(provider, storedRes)) {
        return new ValidationErrorInfo(
            'GraphID',
            PERSONAL_GRAPH_SCOPE_UNVERIFIED_DENIED_MESSAGE,
            storedGraphId,
            ValidationErrorType.Failure,
        );
    }

    const currentIsPersonal = currentRes?.Status === 'Personal';
    const storedIsPersonal = storedRes?.Status === 'Personal';

    // 1. Reject moving an existing edge off or onto a Personal Graph (prevents transferring private
    //    edge descriptions/attributes from PersonalGraph(UserA) into a shared Org graph!) (R1-H3).
    if (
        edge.IsSaved &&
        storedGraphId &&
        currentGraphId &&
        !UUIDsEqual(storedGraphId, currentGraphId) &&
        (currentIsPersonal || storedIsPersonal)
    ) {
        return new ValidationErrorInfo(
            'GraphID',
            PERSONAL_GRAPH_INBOUND_EDGE_DENIED_MESSAGE,
            currentGraphId,
            ValidationErrorType.Failure,
        );
    }

    // 2. Enforce strict owner-only + agent write binding on Personal Graphs.
    const activePersonalScope =
        currentRes?.Status === 'Personal'
            ? currentRes.Scope
            : storedRes?.Status === 'Personal'
              ? storedRes.Scope
              : null;

    if (activePersonalScope) {
        if (frame || !isSystemUser(actor)) {
            if (!IsPersonalGraphOwner(activePersonalScope, actor, provider)) {
                return new ValidationErrorInfo(
                    'GraphID',
                    PERSONAL_GRAPH_OWNER_ONLY_DENIED_MESSAGE,
                    currentGraphId ?? storedGraphId,
                    ValidationErrorType.Failure,
                );
            }
            await EnforcePersonalGraphAgentBinding(provider, actor, GRAPH_EDGES_ENTITY, 'write');
        }
    }

    if (operation === 'delete') {
        return null;
    }

    // 3. Enforce One-Way Outbound-Only Edge Invariant across Source and Target endpoints.
    const owningUserId = activePersonalScope ? GetPersonalGraphOwnerUserID(activePersonalScope, provider) : null;
    const isRejectionUpdate = edge.IsSaved && edge.Status === 'Rejected';

    const [sourceDomain, targetDomain] = await Promise.all([
        classifyServerEdgeEndpoint(
            provider,
            { EntityID: edge.SourceEntityID, EntityName: edge.SourceEntity, RecordID: edge.SourceRecordID },
            currentIsPersonal,
            owningUserId,
            actor,
            isRejectionUpdate,
        ),
        classifyServerEdgeEndpoint(
            provider,
            { EntityID: edge.TargetEntityID, EntityName: edge.TargetEntity, RecordID: edge.TargetRecordID },
            currentIsPersonal,
            owningUserId,
            actor,
            isRejectionUpdate,
        ),
    ]);

    if (sourceDomain === 'PersonalOther') {
        return new ValidationErrorInfo(
            'SourceRecordID',
            PERSONAL_GRAPH_INBOUND_EDGE_DENIED_MESSAGE,
            edge.SourceRecordID,
            ValidationErrorType.Failure,
        );
    }
    if (targetDomain === 'PersonalOther') {
        return new ValidationErrorInfo(
            'TargetRecordID',
            PERSONAL_GRAPH_INBOUND_EDGE_DENIED_MESSAGE,
            edge.TargetRecordID,
            ValidationErrorType.Failure,
        );
    }
    if (sourceDomain === 'Unknown' && !isRejectionUpdate) {
        return new ValidationErrorInfo(
            'SourceRecordID',
            PERSONAL_GRAPH_INBOUND_EDGE_DENIED_MESSAGE,
            edge.SourceRecordID,
            ValidationErrorType.Failure,
        );
    }
    if (targetDomain === 'Unknown' && !isRejectionUpdate) {
        return new ValidationErrorInfo(
            'TargetRecordID',
            PERSONAL_GRAPH_INBOUND_EDGE_DENIED_MESSAGE,
            edge.TargetRecordID,
            ValidationErrorType.Failure,
        );
    }

    if (!currentIsPersonal) {
        // Shared/Org/Canon graph may NEVER reference any Personal node at either end.
        if (sourceDomain === 'PersonalOwn') {
            return new ValidationErrorInfo(
                'SourceRecordID',
                PERSONAL_GRAPH_INBOUND_EDGE_DENIED_MESSAGE,
                edge.SourceRecordID,
                ValidationErrorType.Failure,
            );
        }
        if (targetDomain === 'PersonalOwn') {
            return new ValidationErrorInfo(
                'TargetRecordID',
                PERSONAL_GRAPH_INBOUND_EDGE_DENIED_MESSAGE,
                edge.TargetRecordID,
                ValidationErrorType.Failure,
            );
        }
        return null;
    }

    // Inside PersonalGraph(UserA): enforce directed outbound-only across PersonalOwn -> Shared (R1-H3).
    // Block Shared -> PersonalOwn (inbound edge pointing into UserA's private node from shared world).
    if (sourceDomain === 'Shared' && targetDomain === 'PersonalOwn') {
        return new ValidationErrorInfo(
            'TargetRecordID',
            PERSONAL_GRAPH_INBOUND_EDGE_DENIED_MESSAGE,
            edge.TargetRecordID,
            ValidationErrorType.Failure,
        );
    }
    // Block undirected edges spanning PersonalOwn <-> Shared (undirected = bidirectional = inbound!).
    const resolvedIsDirected =
        edgeType?.IsDirected ??
        GraphEngine.Instance?.EdgeTypes?.find((et) => edge.EdgeTypeID && UUIDsEqual(et.ID, edge.EdgeTypeID))
            ?.IsDirected;
    if (
        resolvedIsDirected === false &&
        ((sourceDomain === 'PersonalOwn' && targetDomain === 'Shared') ||
            (sourceDomain === 'Shared' && targetDomain === 'PersonalOwn'))
    ) {
        return new ValidationErrorInfo(
            'EdgeTypeID',
            PERSONAL_GRAPH_INBOUND_EDGE_DENIED_MESSAGE,
            edge.EdgeTypeID,
            ValidationErrorType.Failure,
        );
    }

    return null;
}

async function classifyServerEdgeEndpoint(
    provider: IMetadataProvider,
    endpoint: { EntityID: string | null; EntityName: string | null; RecordID: string | null },
    owningIsPersonal: boolean,
    owningUserId: string | null,
    actor: UserInfo | null | undefined,
    isRejectionUpdate: boolean,
): Promise<ServerEndpointDomain> {
    const entityName = ResolveEndpointEntityName(endpoint, provider);
    if (!entityName) {
        return 'Shared';
    }
    const lower = entityName.trim().toLowerCase();

    // 1. Private personal entities (Inbox threads/messages/links/accounts/rules, User Settings).
    if (IsPrivatePersonalEntityName(lower)) {
        if (!owningIsPersonal) {
            return 'PersonalOther';
        }
        if (owningUserId && endpoint.RecordID) {
            const ownerStatus = await checkPrivateInboxRecordOwnedByOtherUser(
                provider,
                entityName,
                endpoint.RecordID,
                owningUserId,
                actor,
                isRejectionUpdate,
            );
            if (ownerStatus === 'other') {
                return 'PersonalOther';
            }
            if (ownerStatus === 'unknown') {
                return 'Unknown';
            }
        }
        return 'PersonalOwn';
    }

    // 2. MJ: Users record matching owningUserId inside PersonalGraph(UserA).
    if (lower === PERSONAL_GRAPH_SCOPE_ENTITY_NAME.toLowerCase() && endpoint.RecordID && owningIsPersonal && owningUserId) {
        return UUIDsEqual(endpoint.RecordID, owningUserId) ? 'PersonalOwn' : 'Shared';
    }

    // 3. Endpoint is an MJ: Graphs row.
    if (lower === GRAPHS_ENTITY.toLowerCase() && endpoint.RecordID) {
        const targetRes = await ResolveGraphScopeByID(provider, endpoint.RecordID, actor);
        if (ShouldFailClosedOnUnknownGraphScope(provider, targetRes)) {
            return 'Unknown';
        }
        if (targetRes.Status === 'Personal') {
            if (!owningIsPersonal) {
                return 'PersonalOther';
            }
            const targetOwner = targetRes.Scope.ScopeRecordID?.trim();
            if (!targetOwner || !owningUserId || !UUIDsEqual(targetOwner, owningUserId)) {
                return 'PersonalOther';
            }
            return 'PersonalOwn';
        }
        return 'Shared';
    }

    // 4. Endpoint is an MJ: Graph Concepts or MJ: Graph Edges row.
    if (
        (lower === GRAPH_CONCEPTS_ENTITY.toLowerCase() || lower === GRAPH_EDGES_ENTITY.toLowerCase()) &&
        endpoint.RecordID
    ) {
        const canonicalName =
            lower === GRAPH_CONCEPTS_ENTITY.toLowerCase() ? GRAPH_CONCEPTS_ENTITY : GRAPH_EDGES_ENTITY;
        const childLookup = await loadGraphIdForGraphChildRecord(provider, canonicalName, endpoint.RecordID, actor);
        if (childLookup.Failed) {
            return 'Unknown';
        }
        if (!childLookup.Found || !childLookup.GraphID) {
            if (provider.ProviderType === 'Database' && Boolean(ResolveUsersEntityID(provider)) && !isRejectionUpdate) {
                return 'Unknown';
            }
            return 'Shared';
        }
        const parentRes = await ResolveGraphScopeByID(provider, childLookup.GraphID, actor);
        if (ShouldFailClosedOnUnknownGraphScope(provider, parentRes)) {
            return 'Unknown';
        }
        if (parentRes.Status === 'Personal') {
            if (!owningIsPersonal) {
                return 'PersonalOther';
            }
            const targetOwner = parentRes.Scope.ScopeRecordID?.trim();
            if (!targetOwner || !owningUserId || !UUIDsEqual(targetOwner, owningUserId)) {
                return 'PersonalOther';
            }
            return 'PersonalOwn';
        }
        return 'Shared';
    }

    return 'Shared';
}

async function checkPrivateInboxRecordOwnedByOtherUser(
    provider: IMetadataProvider,
    entityName: string,
    recordId: string,
    expectedOwnerUserId: string,
    actor: UserInfo | null | undefined,
    isRejectionUpdate: boolean,
): Promise<'own' | 'other' | 'unknown'> {
    const entityInfo = provider.EntityByName(entityName);
    if (!entityInfo || !hasRunViewCapability(provider)) {
        return 'own';
    }
    const ownerField =
        entityInfo.Fields.find((f) => f.Name === 'OwnerUserID')?.Name ??
        entityInfo.Fields.find((f) => f.Name === 'ResolvedForUserID')?.Name ??
        entityInfo.Fields.find((f) => f.Name === 'UserID')?.Name;
    if (!ownerField) {
        return 'own';
    }
    const lookupUser = resolveInternalLookupUser(actor);
    if (!lookupUser) {
        return provider.ProviderType === 'Database' ? 'unknown' : 'own';
    }
    const whereClause = CompositeKey.FromURLSegment(entityInfo, recordId.trim()).ToWhereClause();
    const pkFields = (entityInfo.PrimaryKeys ?? []).map((pk) => pk.Name);
    return AgentExecutionContext.Instance.RunWithoutAgent(async () => {
        const rv = RunView.FromMetadataProvider(provider);
        try {
            const res = await rv.RunView<Record<string, unknown>>(
                {
                    EntityName: entityInfo.Name,
                    ExtraFilter: whereClause,
                    Fields: [...pkFields, ownerField],
                    MaxRows: 1,
                    BypassCache: true,
                    ResultType: 'simple',
                },
                lookupUser,
            );
            if (!res.Success) {
                return 'unknown';
            }
            if (!Array.isArray(res.Results) || res.Results.length === 0) {
                if (provider.ProviderType === 'Database' && !isRejectionUpdate) {
                    return 'unknown';
                }
                return 'own';
            }
            const actualOwner = String(res.Results[0]?.[ownerField] ?? '').trim();
            if (!actualOwner) {
                return provider.ProviderType === 'Database' && !isRejectionUpdate ? 'unknown' : 'own';
            }
            if (!UUIDsEqual(actualOwner, expectedOwnerUserId)) {
                return 'other';
            }
            return 'own';
        } catch {
            return 'unknown';
        }
    });
}

/**
 * Direct-load guard called by `MJGraphEntityServer.InnerLoad`, `MJGraphEdgeEntityServer.InnerLoad`,
 * and single-record readers. Fails closed on unknown DB graph scope (R1-H1), returns `false` if a
 * non-owner attempts to load a Personal Graph row, and throws {@link AgentPersonalGraphBindingError}
 * when an unbound/denied AI agent attempts to load a Personal Graph or its child records.
 */
export async function EnforcePersonalGraphDirectLoadAsync(
    entity: BaseEntity,
    entityName: PersonalGraphProtectedEntityName,
): Promise<boolean> {
    const actor = entity.ContextCurrentUser;
    const frame = AgentExecutionContext.Instance.GetCurrent();
    if (!frame && isSystemUser(actor)) {
        return true;
    }
    const provider = resolveMetadataProvider(entity.ProviderToUse, actor);
    if (!provider) {
        return true;
    }

    let graphScope: GraphScopeInfo | null = null;
    if (entityName === GRAPHS_ENTITY) {
        const g = entity as unknown as MJGraphEntity;
        graphScope = {
            ID: g.ID,
            ScopeEntityID: g.ScopeEntityID,
            ScopeEntity: g.ScopeEntity,
            ScopeRecordID: g.ScopeRecordID,
            LoadMode: g.LoadMode,
        };
    } else {
        const graphId = String(entity.Get('GraphID') ?? '').trim();
        if (graphId) {
            const resolution = await ResolveGraphScopeByID(provider, graphId, actor);
            if (ShouldFailClosedOnUnknownGraphScope(provider, resolution)) {
                return false;
            }
            if (resolution.Status === 'Personal') {
                graphScope = resolution.Scope;
            }
        }
    }

    if (!graphScope || !IsPersonalUserGraph(graphScope, provider)) {
        return true;
    }

    if (!IsPersonalGraphOwner(graphScope, actor, provider)) {
        return false;
    }

    await EnforcePersonalGraphAgentBinding(provider, actor, entityName, 'read');
    return true;
}

/**
 * Server-side `PreRunView` hook enforcing Personal Graph strict user isolation and the
 * unbypassable Entity-Layer Agent Binding Guard across `MJ: Graphs`, `MJ: Graph Edges`,
 * `MJ: Graph Concepts`, and `MJ: Graph Permissions` (R1-H6).
 */
export const PersonalGraphPreRunViewHook: PreRunViewHook = async (params, contextUser, provider) => {
    const entityName = matchProtectedEntityName(params.EntityName);
    if (!entityName || !contextUser) {
        return params;
    }
    const frame = AgentExecutionContext.Instance.GetCurrent();
    if (!frame && isSystemUser(contextUser)) {
        return params;
    }
    const resolvedProvider = resolveMetadataProvider(provider, contextUser);
    if (!resolvedProvider) {
        return params;
    }

    let agentAllowedRead = true;
    let agentDenialCode: PersonalGraphBindingErrorCode = 'AGENT_PERSONAL_GRAPH_NOT_BOUND';
    let agentDenialReason: string | null = null;
    if (frame) {
        const decision = await CheckAgentPersonalGraphBinding(resolvedProvider, contextUser, frame.AgentID, 'read');
        agentAllowedRead = decision.Allowed;
        agentDenialCode = decision.ErrorCode ?? 'AGENT_PERSONAL_GRAPH_NOT_BOUND';
        agentDenialReason = decision.Reason ?? null;

        if (!agentAllowedRead && (await doesRunViewExplicitlyTargetPersonalGraph(params, entityName, resolvedProvider, contextUser))) {
            throw new AgentPersonalGraphBindingError({
                ErrorCode: agentDenialCode,
                AgentID: frame.AgentID,
                AgentName: frame.AgentName,
                EntityName: entityName,
                UserID: contextUser.ID,
                Reason: agentDenialReason ?? 'Agent is not explicitly bound to this user Personal Graph.',
            });
        }
    }

    getPreRunViewDecisionMap().set(params, {
        EntityName: entityName,
        Frame: frame,
        User: contextUser,
        Provider: resolvedProvider,
        AgentAllowedRead: agentAllowedRead,
        AgentDenialCode: agentDenialCode,
        AgentDenialReason: agentDenialReason,
    });

    if (resolvedProvider instanceof DatabaseProviderBase) {
        return attachPersonalGraphSqlPredicate(params, entityName, resolvedProvider, contextUser, agentAllowedRead);
    }
    return params;
};

/**
 * Server-side `PostRunView` hook providing defense-in-depth row filtering AND enforcing
 * agent binding denial even on providers without SQL predicate pushdown (unit mocks / custom).
 */
function toGraphScopeResolution(
    extracted: { ID?: string | null; ScopeEntityID?: string | null; ScopeEntity?: string | null; ScopeRecordID?: string | null },
    provider: IMetadataProvider,
): GraphScopeResolution {
    const classified = ClassifyGraphScope(extracted, provider);
    if (classified === 'Unknown') {
        return { Status: 'Unknown', QueryFailed: false, Reason: 'Graph row lacked verifiable scope metadata.' };
    }
    return {
        Status: classified,
        Scope: {
            ID: extracted.ID ?? '',
            ScopeEntityID: extracted.ScopeEntityID ?? null,
            ScopeEntity: extracted.ScopeEntity ?? null,
            ScopeRecordID: extracted.ScopeRecordID ?? null,
        },
    };
}

export const PersonalGraphPostRunViewHook: PostRunViewHook = async (params, results, contextUser, provider) => {
    const entityName = matchProtectedEntityName(params.EntityName);
    if (!entityName || !results?.Success || !Array.isArray(results.Results) || results.Results.length === 0) {
        return results;
    }
    const decision = getPreRunViewDecisionMap().get(params);
    const user = decision?.User ?? contextUser;
    const frame = decision?.Frame ?? AgentExecutionContext.Instance.GetCurrent();
    if (!frame && isSystemUser(user)) {
        return results;
    }
    const resolvedProvider = decision?.Provider ?? resolveMetadataProvider(provider, user);
    if (!resolvedProvider || !user) {
        return { ...results, Results: [], RowCount: 0, TotalRowCount: 0 };
    }

    const agentAllowedRead = decision
        ? decision.AgentAllowedRead
        : frame
          ? (await CheckAgentPersonalGraphBinding(resolvedProvider, user, frame.AgentID, 'read')).Allowed
          : true;

    // If caller projected IDs without GraphID (e.g. ResolveVisibility RLS check projecting Fields: ['ID']),
    // batch-resolve each row's authoritative GraphID so every row is positively classified without failing open (R2-H14).
    const resolvedGraphIdByRowId = new Map<string, string>();
    if (entityName !== GRAPHS_ENTITY && hasRunViewCapability(resolvedProvider) && resolvedProvider.EntityByName(entityName)) {
        const missingRowIds: string[] = [];
        for (const row of results.Results) {
            if (!extractStringField(row, 'GraphID')) {
                const rid = extractStringField(row, 'ID');
                if (rid) missingRowIds.push(rid);
            }
        }
        if (missingRowIds.length > 0) {
            const uniqueMissing = Array.from(new Set(missingRowIds));
            const idIn = uniqueMissing.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
            const sysUser = resolveInternalLookupUser(null);
            const candidates: UserInfo[] = [];
            if (resolvedProvider.ProviderType === 'Database' && sysUser) {
                candidates.push(sysUser);
            }
            if (!candidates.some((u) => UUIDsEqual(u.ID, user.ID))) {
                candidates.push(user);
            }
            await AgentExecutionContext.Instance.RunWithoutAgent(async () => {
                const rv = RunView.FromMetadataProvider(resolvedProvider);
                for (const candidate of candidates) {
                    if (resolvedGraphIdByRowId.size >= uniqueMissing.length) break;
                    try {
                        const pkField = resolvedProvider.EntityByName(entityName)?.FirstPrimaryKey?.Name ?? 'ID'; // first-pk-ok: protected graph entities (MJ: Graph Concepts/Edges/Permissions) are single-PK MJ core entities
                        const lookup = await rv.RunView<Record<string, unknown>>(
                            {
                                EntityName: entityName,
                                ExtraFilter: `${pkField} IN (${idIn})`, // pk-filter-ok: protected graph entities use single primary key
                                Fields: [pkField, 'GraphID'], // pk-filter-ok: protected graph entities use single primary key
                                BypassCache: true,
                                ResultType: 'simple',
                            },
                            candidate,
                        );
                        if (lookup?.Success && Array.isArray(lookup.Results)) {
                            for (const r of lookup.Results) {
                                const rowPk = typeof r[pkField] === 'string' ? (r[pkField] as string).trim() : (typeof r['ID'] === 'string' ? (r['ID'] as string).trim() : '');
                                const rowGraphId = typeof r['GraphID'] === 'string' ? (r['GraphID'] as string).trim() : '';
                                if (rowPk && rowGraphId) {
                                    resolvedGraphIdByRowId.set(rowPk.toLowerCase(), rowGraphId);
                                }
                            }
                        }
                    } catch {
                        // Continue to next candidate; unresolved rows still fail closed below.
                    }
                }
            });
        }
    }

    const scopeCache = new Map<string, GraphScopeResolution>();
    const filtered: unknown[] = [];
    for (const row of results.Results) {
        let resolution: GraphScopeResolution | null = null;
        if (entityName === GRAPHS_ENTITY) {
            const extracted = extractScopeFromRow(row);
            if (extracted) {
                resolution = toGraphScopeResolution(extracted, resolvedProvider);
            } else {
                const rowId = extractStringField(row, 'ID');
                if (rowId) {
                    const key = rowId.toLowerCase();
                    if (!scopeCache.has(key)) {
                        scopeCache.set(key, await ResolveGraphScopeByID(resolvedProvider, rowId, user));
                    }
                    resolution = scopeCache.get(key) ?? null;
                }
            }
        } else {
            const directGraphId = extractStringField(row, 'GraphID');
            const rowId = extractStringField(row, 'ID');
            const graphId = directGraphId ?? (rowId ? resolvedGraphIdByRowId.get(rowId.toLowerCase()) ?? null : null);
            if (graphId) {
                const key = graphId.toLowerCase();
                if (!scopeCache.has(key)) {
                    scopeCache.set(key, await ResolveGraphScopeByID(resolvedProvider, graphId, user));
                }
                resolution = scopeCache.get(key) ?? null;
            }
        }

        if (!resolution || ShouldFailClosedOnUnknownGraphScope(resolvedProvider, resolution)) {
            continue;
        }
        if (resolution.Status !== 'Personal') {
            filtered.push(row);
            continue;
        }
        if (!IsPersonalGraphOwner(resolution.Scope, user, resolvedProvider)) {
            continue;
        }
        if (!agentAllowedRead) {
            continue;
        }
        filtered.push(row);
    }

    if (filtered.length === results.Results.length) {
        return results;
    }
    return {
        ...results,
        Results: filtered,
        RowCount: filtered.length,
    };
};

function attachPersonalGraphSqlPredicate(
    params: RunViewParams,
    entityName: PersonalGraphProtectedEntityName,
    provider: DatabaseProviderBase,
    user: UserInfo,
    allowOwnPersonalGraph: boolean,
): RunViewParams {
    const usersEntityId = ResolveUsersEntityID(provider);
    if (!usersEntityId) {
        return params;
    }
    const escapedUsersEntityId = EscapeSQLString(usersEntityId);
    const escapedUserId = EscapeSQLString(user.ID);

    if (entityName === GRAPHS_ENTITY) {
        const scopeEntityCol = provider.QuoteIdentifier('ScopeEntityID');
        const scopeRecordCol = provider.QuoteIdentifier('ScopeRecordID');
        const predicate = allowOwnPersonalGraph
            ? `(${scopeEntityCol} IS NULL OR ${scopeEntityCol} <> '${escapedUsersEntityId}' OR LOWER(${scopeRecordCol}) = LOWER('${escapedUserId}'))`
            : `(${scopeEntityCol} IS NULL OR ${scopeEntityCol} <> '${escapedUsersEntityId}')`;
        return AttachServerSecurityPredicate(params, predicate);
    }

    const graphEntityInfo = provider.EntityByName(GRAPHS_ENTITY);
    if (!graphEntityInfo) {
        return params;
    }
    const graphTable = `${provider.QuoteIdentifier(graphEntityInfo.SchemaName)}.${provider.QuoteIdentifier(graphEntityInfo.BaseTable)}`;
    const idCol = provider.QuoteIdentifier('ID');
    const graphIdCol = provider.QuoteIdentifier('GraphID');
    const scopeEntityCol = provider.QuoteIdentifier('ScopeEntityID');
    const scopeRecordCol = provider.QuoteIdentifier('ScopeRecordID');
    const personalCheck = allowOwnPersonalGraph
        ? `(pg.${scopeEntityCol} IS NULL OR pg.${scopeEntityCol} <> '${escapedUsersEntityId}' OR LOWER(pg.${scopeRecordCol}) = LOWER('${escapedUserId}'))`
        : `(pg.${scopeEntityCol} IS NULL OR pg.${scopeEntityCol} <> '${escapedUsersEntityId}')`;
    const predicate = `EXISTS (SELECT 1 FROM ${graphTable} pg WHERE pg.${idCol} = ${graphIdCol} AND ${personalCheck})`;
    return AttachServerSecurityPredicate(params, predicate);
}

async function doesRunViewExplicitlyTargetPersonalGraph(
    params: RunViewParams,
    entityName: PersonalGraphProtectedEntityName,
    provider: IMetadataProvider,
    user: UserInfo,
): Promise<boolean> {
    const filter = typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '';
    if (!filter.trim()) {
        return false;
    }
    const usersEntityId = ResolveUsersEntityID(provider);
    if (entityName === GRAPHS_ENTITY && usersEntityId && filter.toLowerCase().includes(usersEntityId.toLowerCase())) {
        return true;
    }
    const uuidMatches = filter.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi);
    if (!uuidMatches || uuidMatches.length === 0) {
        return false;
    }
    const checked = new Set<string>();
    for (const rawUuid of uuidMatches) {
        const key = rawUuid.toLowerCase();
        if (checked.has(key)) continue;
        checked.add(key);
        const res = await ResolveGraphScopeByID(provider, rawUuid, user);
        if (res.Status === 'Personal') {
            return true;
        }
    }
    return false;
}

function matchProtectedEntityName(name: string | null | undefined): PersonalGraphProtectedEntityName | null {
    if (typeof name !== 'string') {
        return null;
    }
    return PROTECTED_ENTITY_NAMES_LOWER.get(name.trim().toLowerCase()) ?? null;
}

function extractStringField(row: unknown, fieldName: string): string | null {
    if (!row || typeof row !== 'object') {
        return null;
    }
    if (row instanceof BaseEntity) {
        const val = row.Get(fieldName);
        return typeof val === 'string' && val.trim().length > 0 ? val.trim() : null;
    }
    const record = row as Record<string, unknown>;
    const val = record[fieldName];
    return typeof val === 'string' && val.trim().length > 0 ? val.trim() : null;
}

function rowHasProjectedField(row: unknown, fieldName: string): boolean {
    if (!row || typeof row !== 'object') return false;
    const obj = row as Record<string, unknown>;
    if (fieldName in obj) return true;
    const lower = fieldName.toLowerCase();
    for (const k of Object.keys(obj)) {
        if (k.toLowerCase() === lower) return true;
    }
    if ('GetFieldByName' in obj && typeof obj.GetFieldByName === 'function') {
        const f = (obj.GetFieldByName as (n: string) => { NotLoaded?: boolean } | null | undefined)(fieldName);
        return Boolean(f && !f.NotLoaded);
    }
    return false;
}

function extractScopeFromRow(row: unknown): PersonalGraphScopeLike | null {
    // Require ScopeEntityID (or ScopeEntity) + ScopeRecordID to actually be projected on the row;
    // otherwise return null so caller authoritatively resolves scope via ResolveGraphScopeByID (R2-H14).
    const hasScopeEntity = rowHasProjectedField(row, 'ScopeEntityID') || rowHasProjectedField(row, 'ScopeEntity');
    const hasScopeRecord = rowHasProjectedField(row, 'ScopeRecordID');
    if (!hasScopeEntity || !hasScopeRecord) {
        return null;
    }
    const id = extractStringField(row, 'ID');
    const scopeEntityId = extractStringField(row, 'ScopeEntityID');
    const scopeEntity = extractStringField(row, 'ScopeEntity');
    const scopeRecordId = extractStringField(row, 'ScopeRecordID');
    return {
        ID: id,
        ScopeEntityID: scopeEntityId,
        ScopeEntity: scopeEntity,
        ScopeRecordID: scopeRecordId,
    };
}

function uuidStringsEqual(a: string | null | undefined, b: string | null | undefined): boolean {
    const cleanA = a?.trim() ?? '';
    const cleanB = b?.trim() ?? '';
    if (!cleanA && !cleanB) return true;
    if (!cleanA || !cleanB) return false;
    return UUIDsEqual(cleanA, cleanB);
}

/**
 * Idempotently registers Personal Graph PreRunView/PostRunView hooks, single-record read checkers
 * (across `MJ: Graphs`, `MJ: Graph Edges`, `MJ: Graph Concepts`, and `MJ: Graph Permissions`),
 * and the `GraphEngine` Personal Graph agent binding evaluator.
 */
export function EnsurePersonalGraphSecurityRegistered(): void {
    RegisterPersonalGraphAgentBindingEvaluator(async (provider, ownerUser, frame, mode) =>
        CheckAgentPersonalGraphBinding(provider, ownerUser, frame.AgentID, mode),
    );

    const store = GetGlobalObjectStore();
    if (store?.[HOOKS_REGISTERED_KEY]) {
        return;
    }
    if (store) {
        store[HOOKS_REGISTERED_KEY] = true;
    }

    const preHooks = GetDataHooks<PreRunViewHook>('PreRunView');
    if (!preHooks.includes(PersonalGraphPreRunViewHook)) {
        RegisterDataHook('PreRunView', PersonalGraphPreRunViewHook);
    }
    const postHooks = GetDataHooks<PostRunViewHook>('PostRunView');
    if (!postHooks.includes(PersonalGraphPostRunViewHook)) {
        RegisterDataHook('PostRunView', PersonalGraphPostRunViewHook);
    }

    const protectedEntities: readonly PersonalGraphProtectedEntityName[] = [
        GRAPHS_ENTITY,
        GRAPH_EDGES_ENTITY,
        GRAPH_CONCEPTS_ENTITY,
        GRAPH_PERMISSIONS_ENTITY,
    ];
    for (const entityName of protectedEntities) {
        RegisterPostRunViewProtectedEntity(entityName);
        RegisterEntitySingleRecordReadChecker(
            entityName,
            async (provider, user, _targetEntity, record): Promise<boolean> => {
                if (!user) {
                    return false;
                }
                const frame = AgentExecutionContext.Instance.GetCurrent();
                if (!frame && isSystemUser(user)) {
                    return true;
                }
                const resolvedProvider = resolveMetadataProvider(provider, user);
                if (!resolvedProvider) {
                    return false;
                }
                let resolution: GraphScopeResolution | null = null;
                if (entityName === GRAPHS_ENTITY) {
                    const extracted = extractScopeFromRow(record);
                    if (extracted) {
                        resolution = toGraphScopeResolution(extracted, resolvedProvider);
                    } else {
                        const rowId = extractStringField(record, 'ID');
                        if (rowId) {
                            resolution = await ResolveGraphScopeByID(resolvedProvider, rowId, user);
                        }
                    }
                } else {
                    const graphId = extractStringField(record, 'GraphID');
                    if (graphId) {
                        resolution = await ResolveGraphScopeByID(resolvedProvider, graphId, user);
                    }
                }
                if (!resolution || ShouldFailClosedOnUnknownGraphScope(resolvedProvider, resolution)) {
                    return false;
                }
                if (resolution.Status !== 'Personal') {
                    return true;
                }
                if (!IsPersonalGraphOwner(resolution.Scope, user, resolvedProvider)) {
                    return false;
                }
                if (frame) {
                    const decision = await CheckAgentPersonalGraphBinding(
                        resolvedProvider,
                        user,
                        frame.AgentID,
                        'read',
                    );
                    return decision.Allowed;
                }
                return true;
            },
        );
    }
}

// Auto-register Personal Graph security hooks and agent binding evaluator on module load
// so production server bootstrap ALWAYS enforces them without manual registration (R1-C1).
EnsurePersonalGraphSecurityRegistered();
