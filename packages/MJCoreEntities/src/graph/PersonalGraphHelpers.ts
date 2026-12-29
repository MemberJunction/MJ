/**
 * @fileoverview Browser-safe Personal User-Scoped Graph invariants & pluggable agent binding guard hook.
 *
 * A Personal Graph is any `MJ: Graphs` record scoped to `ScopeEntityID = <MJ: Users EntityID>`
 * with `ScopeRecordID = <owning UserID>` and `LoadMode = 'OnDemand'`.
 *
 * Security invariants enforced across SQL RLS, server entity subclasses, and GraphEngine:
 * 1. Strict user isolation: ONLY the owning user (`ScopeRecordID === user.ID`) may read or write
 *    a Personal Graph or its edges/concepts — never Owner, Admin, or GraphPermission sharing.
 * 2. One-way outbound-only edge invariant: directed edges in `PersonalGraph(UserA)` may point
 *    outbound to shared business records, org graphs, or Canon concepts, while shared/org graphs,
 *    undirected cross-boundary edges, inbound Shared -> Personal edges, and `PersonalGraph(UserB)`
 *    may NEVER target private nodes belonging to `PersonalGraph(UserA)`.
 * 3. Unbypassable Entity-Layer Agent Binding Guard: when `AgentExecutionContext` is active,
 *    even the owning user's active agent cannot read or write `PersonalGraph(UserA)` unless User A
 *    has explicitly authorized that agent. Having the `Personal Context Graph` Skill alone never
 *    grants access.
 *
 * @module @memberjunction/core-entities
 */

import {
    AgentExecutionContext,
    type AgentExecutionContextFrame,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import { GetGlobalObjectStore, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import type { MJGraphEntity } from '../generated/entity_subclasses';

/** Canonical MJ core entity name for users (the `ScopeEntity` of Personal Graphs). */
export const PERSONAL_GRAPH_SCOPE_ENTITY_NAME = 'MJ: Users';

/** Canonical `MJ: Graph Types` name seeded for Personal User-Scoped Graphs. */
export const PERSONAL_GRAPH_TYPE_NAME = 'Personal';

/** Default deterministic name prefix for a user's Personal Context Graph. */
export const PERSONAL_GRAPH_NAME_PREFIX = 'Personal Graph';

/**
 * Built-in inherently user-private entities whose records may NEVER be targeted by edges in
 * shared/org graphs or another user's Personal Graph (one-way outbound-only boundary).
 */
export const BUILTIN_PERSONAL_PRIVATE_ENTITY_NAMES: ReadonlySet<string> = new Set([
    'mj: inbox threads',
    'mj: inbox messages',
    'mj: inbox entity links',
    'mj: inbox accounts',
    'mj: inbox rules',
    'mj: user settings',
]);

const GLOBAL_PERSONAL_PRIVATE_ENTITIES_KEY = '__MJ_PERSONAL_PRIVATE_ENTITY_NAMES__';
const GLOBAL_PRIVATE_ENTITY_DISCOVERY_HOOK_KEY = '__MJ_PERSONAL_PRIVATE_ENTITY_DISCOVERY_HOOK__';

/** Module-local fallback when `GetGlobalObjectStore()` is unavailable (prevents discarded registrations). */
const FALLBACK_PERSONAL_PRIVATE_ENTITIES = new Set<string>(BUILTIN_PERSONAL_PRIVATE_ENTITY_NAMES);
let fallbackDiscoveryHook: (() => void) | null = null;

function getMutablePersonalPrivateEntitySet(): Set<string> {
    const store = GetGlobalObjectStore();
    if (store) {
        const existing = store[GLOBAL_PERSONAL_PRIVATE_ENTITIES_KEY];
        if (existing instanceof Set) {
            return existing as Set<string>;
        }
        const created = new Set<string>(BUILTIN_PERSONAL_PRIVATE_ENTITY_NAMES);
        store[GLOBAL_PERSONAL_PRIVATE_ENTITIES_KEY] = created;
        return created;
    }
    return FALLBACK_PERSONAL_PRIVATE_ENTITIES;
}

/**
 * Registers a synchronous discovery callback invoked before reading the private-entity set so
 * `@RegisterClass(BaseGraphContributor, ...)` contributors register their `PrivateEntityNames`
 * before the first boundary check without introducing circular module imports.
 */
export function RegisterPersonalPrivateEntityDiscoveryHook(hook: (() => void) | null): void {
    const store = GetGlobalObjectStore();
    if (store) {
        if (hook) {
            store[GLOBAL_PRIVATE_ENTITY_DISCOVERY_HOOK_KEY] = hook;
        } else {
            delete store[GLOBAL_PRIVATE_ENTITY_DISCOVERY_HOOK_KEY];
        }
        return;
    }
    fallbackDiscoveryHook = hook;
}

function runPersonalPrivateEntityDiscoveryHook(): void {
    const store = GetGlobalObjectStore();
    const hook = store ? store[GLOBAL_PRIVATE_ENTITY_DISCOVERY_HOOK_KEY] : fallbackDiscoveryHook;
    if (typeof hook === 'function') {
        (hook as () => void)();
    }
}

/**
 * Live set of inherently user-private entity names (lowercased) protected by the one-way
 * outbound-only Personal Graph boundary. Extensible via {@link RegisterPersonalPrivateEntity}.
 */
export const PERSONAL_PRIVATE_ENTITY_NAMES: ReadonlySet<string> = getMutablePersonalPrivateEntitySet();

/**
 * Registers an entity name as inherently user-private so MJ's generalized Graph Engine enforces
 * the one-way outbound-only boundary (never targeted by shared/org graphs or another user's
 * user-scoped graph). Case-insensitive and idempotent.
 */
export function RegisterPersonalPrivateEntity(entityName: string): void {
    const normalized = entityName?.trim().toLowerCase();
    if (!normalized) {
        return;
    }
    getMutablePersonalPrivateEntitySet().add(normalized);
}

/**
 * Registers multiple entity names as inherently user-private in one call.
 */
export function RegisterPersonalPrivateEntities(entityNames: readonly string[]): void {
    for (const name of entityNames) {
        RegisterPersonalPrivateEntity(name);
    }
}

/**
 * Removes a dynamically registered private entity name. Built-in core private entities
 * ({@link BUILTIN_PERSONAL_PRIVATE_ENTITY_NAMES}) cannot be unregistered.
 */
export function UnregisterPersonalPrivateEntity(entityName: string): boolean {
    const normalized = entityName?.trim().toLowerCase();
    if (!normalized || BUILTIN_PERSONAL_PRIVATE_ENTITY_NAMES.has(normalized)) {
        return false;
    }
    return getMutablePersonalPrivateEntitySet().delete(normalized);
}

/** Returns a live read-only snapshot of all registered user-private entity names (lowercased). */
export function GetPersonalPrivateEntityNames(): ReadonlySet<string> {
    runPersonalPrivateEntityDiscoveryHook();
    return getMutablePersonalPrivateEntitySet();
}

/** Access level requested against a Personal Graph. */
export type PersonalGraphAccessMode = 'read' | 'write';

/** Decision returned by the server-registered Personal Graph agent binding evaluator. */
export interface PersonalGraphAgentBindingDecision {
    readonly Allowed: boolean;
    readonly ErrorCode?:
        | 'AGENT_PERSONAL_GRAPH_NOT_BOUND'
        | 'AGENT_PERSONAL_GRAPH_WRITE_NOT_BOUND'
        | 'AGENT_PERSONAL_GRAPH_DENIED';
    readonly Reason?: string;
}

/**
 * Server-registered callback that evaluates whether an AI agent inside `AgentExecutionContext`
 * has been explicitly authorized by `ownerUser` for `mode` access to `ownerUser`'s Personal Graph.
 */
export type PersonalGraphAgentBindingEvaluator = (
    provider: IMetadataProvider,
    ownerUser: UserInfo,
    frame: AgentExecutionContextFrame,
    mode: PersonalGraphAccessMode,
) => Promise<PersonalGraphAgentBindingDecision>;

const GLOBAL_AGENT_BINDING_EVALUATOR_KEY = '__MJ_PERSONAL_GRAPH_AGENT_BINDING_EVALUATOR__';

/**
 * Minimal structural projection of a graph row used to detect Personal User-Scoped Graphs.
 */
export interface PersonalGraphScopeLike {
    readonly ID?: string | null;
    readonly ScopeEntityID?: string | null;
    readonly ScopeEntity?: string | null;
    readonly ScopeRecordID?: string | null;
}

/**
 * Minimal endpoint reference used for boundary checks.
 */
export interface PersonalGraphEndpointLike {
    readonly EntityID?: string | null;
    readonly EntityName?: string | null;
    readonly RecordID?: string | null;
}

/** Options controlling cross-boundary evaluation in {@link IsCrossPersonalGraphBoundaryEdge}. */
export interface CrossPersonalGraphBoundaryOptions {
    /** Map from `MJ: Graph Concepts.ID` -> `GraphID`. */
    readonly ConceptGraphIds?: UUIDMap<string>;
    /** Map from `MJ: Graph Edges.ID` -> `GraphID`. */
    readonly EdgeGraphIds?: UUIDMap<string>;
    /** Whether the edge type is directed (`false` refuses undirected cross-boundary edges). */
    readonly IsDirected?: boolean;
    /** When true, unresolved Graph/Concept/Edge endpoints fail closed. */
    readonly FailClosedOnUnknownEndpoint?: boolean;
}

/** Resolve the `MJ: Users` entity ID from metadata, or `null` when unavailable. */
export function ResolveUsersEntityID(provider: IMetadataProvider | null | undefined): string | null {
    const usersEntity = provider?.EntityByName(PERSONAL_GRAPH_SCOPE_ENTITY_NAME);
    return usersEntity?.ID ?? null;
}

/**
 * Returns `true` when `graph` is scoped to `MJ: Users` (`ScopeEntityID = <MJ: Users ID>`
 * or `ScopeEntity = 'MJ: Users'`).
 */
/**
 * Positively classifies a graph row as `Personal`, `Shared`, or `Unknown` (R2-H14).
 * Never treats missing scope projections (e.g. an ID-only row without `ScopeEntityID` or
 * `ScopeEntity`) as `Shared` — returns `Unknown` so callers fail closed.
 */
export function ClassifyGraphScope(
    graph: PersonalGraphScopeLike | null | undefined,
    provider?: IMetadataProvider | null,
): 'Personal' | 'Shared' | 'Unknown' {
    if (!graph || typeof graph !== 'object') {
        return 'Unknown';
    }
    const hasScopeEntityId = 'ScopeEntityID' in graph && graph.ScopeEntityID !== undefined;
    const hasScopeEntity = 'ScopeEntity' in graph && graph.ScopeEntity !== undefined;
    if (!hasScopeEntityId && !hasScopeEntity) {
        return 'Unknown';
    }
    const scopeId = typeof graph.ScopeEntityID === 'string' ? graph.ScopeEntityID.trim() : '';
    const scopeName = typeof graph.ScopeEntity === 'string' ? graph.ScopeEntity.trim() : '';
    if (scopeId) {
        const usersEntityId = ResolveUsersEntityID(provider);
        if (usersEntityId) {
            return UUIDsEqual(scopeId, usersEntityId) ? 'Personal' : 'Shared';
        }
        const matchedScopeEntity = provider?.Entities?.find((e) => UUIDsEqual(e.ID, scopeId));
        if (matchedScopeEntity?.Name) {
            return matchedScopeEntity.Name.trim().toLowerCase() === PERSONAL_GRAPH_SCOPE_ENTITY_NAME.toLowerCase()
                ? 'Personal'
                : 'Shared';
        }
        if (scopeName) {
            return scopeName.toLowerCase() === PERSONAL_GRAPH_SCOPE_ENTITY_NAME.toLowerCase() ? 'Personal' : 'Shared';
        }
        return 'Unknown';
    }
    if (scopeName) {
        return scopeName.toLowerCase() === PERSONAL_GRAPH_SCOPE_ENTITY_NAME.toLowerCase() ? 'Personal' : 'Shared';
    }
    // ScopeEntityID (and/or ScopeEntity) was explicitly projected and is null/empty -> positively Shared.
    return 'Shared';
}

export function IsPersonalUserGraph(
    graph: PersonalGraphScopeLike | null | undefined,
    provider?: IMetadataProvider | null,
): boolean {
    if (!graph) {
        return false;
    }
    // Prefer authoritative ScopeEntityID when provider metadata is available so a stale joined
    // ScopeEntity string cannot misclassify a modified ScopeEntityID.
    if (graph.ScopeEntityID && graph.ScopeEntityID.trim()) {
        const usersEntityId = ResolveUsersEntityID(provider);
        if (usersEntityId) {
            return UUIDsEqual(graph.ScopeEntityID, usersEntityId);
        }
    }
    const scopeEntityName = graph.ScopeEntity?.trim().toLowerCase();
    return scopeEntityName === PERSONAL_GRAPH_SCOPE_ENTITY_NAME.toLowerCase();
}

/**
 * Returns the owning user ID (`ScopeRecordID`) for a Personal User-Scoped Graph, or `null`
 * if `graph` is not a Personal Graph or lacks a non-empty `ScopeRecordID`.
 */
export function GetPersonalGraphOwnerUserID(
    graph: PersonalGraphScopeLike | null | undefined,
    provider?: IMetadataProvider | null,
): string | null {
    if (!IsPersonalUserGraph(graph, provider)) {
        return null;
    }
    const owner = graph?.ScopeRecordID?.trim();
    return owner && owner.length > 0 ? owner : null;
}

/**
 * Strict owner check for Personal User-Scoped Graphs.
 * Returns `true` ONLY when `user` is active AND `user.ID` matches `graph.ScopeRecordID`
 * (case-insensitive UUID match). Owner/Admin roles NEVER bypass this check.
 */
export function IsPersonalGraphOwner(
    graph: PersonalGraphScopeLike | null | undefined,
    user: UserInfo | null | undefined,
    provider?: IMetadataProvider | null,
): boolean {
    if (!user || !user.ID || user.IsActive === false) {
        return false;
    }
    const ownerId = GetPersonalGraphOwnerUserID(graph, provider);
    if (!ownerId) {
        return false;
    }
    return UUIDsEqual(user.ID, ownerId);
}

/** Returns `true` when `entityName` is a built-in or dynamically registered inherently user-private entity. */
export function IsPrivatePersonalEntityName(entityName: string | null | undefined): boolean {
    if (!entityName) {
        return false;
    }
    runPersonalPrivateEntityDiscoveryHook();
    return getMutablePersonalPrivateEntitySet().has(entityName.trim().toLowerCase());
}

/**
 * Resolve an endpoint's canonical entity name from metadata.
 * ALWAYS prefers `endpoint.EntityID` lookup over `endpoint.EntityName` so stale joined view
 * labels cannot disguise a modified `SourceEntityID` / `TargetEntityID` (R1-H4).
 */
export function ResolveEndpointEntityName(
    endpoint: PersonalGraphEndpointLike | null | undefined,
    provider?: IMetadataProvider | null,
): string | null {
    if (!endpoint) {
        return null;
    }
    if (endpoint.EntityID && endpoint.EntityID.trim() && provider?.Entities) {
        const match = provider.Entities.find((e) => UUIDsEqual(e.ID, endpoint.EntityID!));
        if (match?.Name) {
            return match.Name;
        }
    }
    const direct = endpoint.EntityName?.trim();
    if (direct) {
        return direct;
    }
    return null;
}

/**
 * Registers the server-side Personal Graph agent binding evaluator on the process-global
 * MJ store so `@memberjunction/core-entities` (`GraphEngine`, `InboxEntityLinkEdgeProvider`)
 * can enforce the exact same unbypassable Entity-Layer Binding Guard without importing
 * server-only packages into browser bundles.
 */
export function RegisterPersonalGraphAgentBindingEvaluator(
    evaluator: PersonalGraphAgentBindingEvaluator | null,
): void {
    const store = GetGlobalObjectStore();
    if (!store) {
        return;
    }
    if (evaluator) {
        store[GLOBAL_AGENT_BINDING_EVALUATOR_KEY] = evaluator;
    } else {
        delete store[GLOBAL_AGENT_BINDING_EVALUATOR_KEY];
    }
}

/** Returns the registered Personal Graph agent binding evaluator, or `null` in browser/unregistered mode. */
export function GetPersonalGraphAgentBindingEvaluator(): PersonalGraphAgentBindingEvaluator | null {
    const store = GetGlobalObjectStore();
    if (!store) {
        return null;
    }
    const candidate = store[GLOBAL_AGENT_BINDING_EVALUATOR_KEY];
    return typeof candidate === 'function' ? (candidate as PersonalGraphAgentBindingEvaluator) : null;
}

/**
 * Evaluates whether the current execution context is permitted to access `ownerUser`'s Personal
 * Graph for `mode` (`'read'` | `'write'`).
 *
 * - Outside `AgentExecutionContext` (direct human request): always allowed.
 * - Inside `AgentExecutionContext`: delegates to the server-registered evaluator. Fails closed
 *   when no evaluator is registered on a server database provider (an agent NEVER gets implicit
 *   access to a user's Personal Graph simply by holding a Skill or running as the user).
 */
export async function EvaluatePersonalGraphAgentBinding(
    provider: IMetadataProvider | null | undefined,
    ownerUser: UserInfo | null | undefined,
    mode: PersonalGraphAccessMode,
): Promise<PersonalGraphAgentBindingDecision> {
    const frame = AgentExecutionContext.Instance.GetCurrent();
    if (!frame) {
        return { Allowed: true };
    }
    if (!provider || !ownerUser || !ownerUser.ID || ownerUser.IsActive === false) {
        return {
            Allowed: false,
            ErrorCode: mode === 'write' ? 'AGENT_PERSONAL_GRAPH_WRITE_NOT_BOUND' : 'AGENT_PERSONAL_GRAPH_NOT_BOUND',
            Reason: 'Personal Graph access inside an AI agent requires an active owning user and provider.',
        };
    }
    const evaluator = GetPersonalGraphAgentBindingEvaluator();
    if (!evaluator) {
        return {
            Allowed: false,
            ErrorCode: mode === 'write' ? 'AGENT_PERSONAL_GRAPH_WRITE_NOT_BOUND' : 'AGENT_PERSONAL_GRAPH_NOT_BOUND',
            Reason:
                'No server Personal Graph agent binding evaluator is registered; Personal Graph access is denied fail-closed inside AgentExecutionContext.',
        };
    }
    return evaluator(provider, ownerUser, frame, mode);
}

type EndpointDomain = 'PersonalOwn' | 'PersonalOther' | 'Shared' | 'Unknown';

/**
 * Determines whether an edge violates the One-Way Outbound-Only Personal Graph boundary:
 * - Edges inside a Shared / Org / Canon graph may NEVER reference a Personal Graph, a Concept or
 *   Edge inside a Personal Graph, or a private personal entity (Inbox / User Settings).
 * - Edges inside `PersonalGraph(UserA)` may NEVER reference `PersonalGraph(UserB)` (or Concepts/
 *   Edges inside `PersonalGraph(UserB)`), may NEVER point inbound from a Shared node into a
 *   Personal/Private node, and may NEVER use an undirected edge across the Personal/Shared boundary.
 */
export function IsCrossPersonalGraphBoundaryEdge(
    owningGraph: PersonalGraphScopeLike | null | undefined,
    source: PersonalGraphEndpointLike,
    target: PersonalGraphEndpointLike,
    provider: IMetadataProvider | null | undefined,
    allGraphs: readonly Pick<MJGraphEntity, 'ID' | 'ScopeEntityID' | 'ScopeEntity' | 'ScopeRecordID'>[],
    conceptGraphIdsOrOptions?: UUIDMap<string> | CrossPersonalGraphBoundaryOptions,
): boolean {
    const opts: CrossPersonalGraphBoundaryOptions =
        conceptGraphIdsOrOptions instanceof UUIDMap
            ? { ConceptGraphIds: conceptGraphIdsOrOptions }
            : (conceptGraphIdsOrOptions ?? {});
    const conceptGraphIds = opts.ConceptGraphIds;
    const edgeGraphIds = opts.EdgeGraphIds;
    const isDirected = opts.IsDirected;
    const failClosedOnUnknown = opts.FailClosedOnUnknownEndpoint === true;

    const owningIsPersonal = IsPersonalUserGraph(owningGraph, provider);
    const activeOwnerId = GetPersonalGraphOwnerUserID(owningGraph, provider);

    const graphById = new UUIDMap<Pick<MJGraphEntity, 'ID' | 'ScopeEntityID' | 'ScopeEntity' | 'ScopeRecordID'>>();
    for (const g of allGraphs) {
        if (g.ID) {
            graphById.Set(g.ID, g);
        }
    }

    const classifyGraphRef = (graphId: string): EndpointDomain => {
        const targetGraph = graphById.Get(graphId);
        if (!targetGraph) {
            return 'Unknown';
        }
        if (!IsPersonalUserGraph(targetGraph, provider)) {
            return 'Shared';
        }
        if (!owningIsPersonal) {
            return 'PersonalOther';
        }
        const targetOwner = GetPersonalGraphOwnerUserID(targetGraph, provider);
        if (!targetOwner || !activeOwnerId || !UUIDsEqual(targetOwner, activeOwnerId)) {
            return 'PersonalOther';
        }
        return 'PersonalOwn';
    };

    const classifyEndpoint = (ep: PersonalGraphEndpointLike): EndpointDomain => {
        const entityName = ResolveEndpointEntityName(ep, provider);
        if (!entityName) {
            return 'Shared';
        }
        const lower = entityName.trim().toLowerCase();
        if (IsPrivatePersonalEntityName(lower)) {
            return owningIsPersonal ? 'PersonalOwn' : 'PersonalOther';
        }
        if (lower === 'mj: users' && ep.RecordID && owningIsPersonal && activeOwnerId) {
            return UUIDsEqual(ep.RecordID, activeOwnerId) ? 'PersonalOwn' : 'Shared';
        }
        if (lower === 'mj: graphs' && ep.RecordID) {
            return classifyGraphRef(ep.RecordID);
        }
        if (lower === 'mj: graph concepts' && ep.RecordID) {
            const parentGraphId = conceptGraphIds?.Get(ep.RecordID);
            if (!parentGraphId) {
                return 'Unknown';
            }
            return classifyGraphRef(parentGraphId);
        }
        if (lower === 'mj: graph edges' && ep.RecordID) {
            const parentGraphId = edgeGraphIds?.Get(ep.RecordID);
            if (!parentGraphId) {
                return 'Unknown';
            }
            return classifyGraphRef(parentGraphId);
        }
        return 'Shared';
    };

    const sourceDomain = classifyEndpoint(source);
    const targetDomain = classifyEndpoint(target);

    if (sourceDomain === 'PersonalOther' || targetDomain === 'PersonalOther') {
        return true;
    }
    if (failClosedOnUnknown && (sourceDomain === 'Unknown' || targetDomain === 'Unknown')) {
        return true;
    }
    if (!owningIsPersonal) {
        return sourceDomain === 'PersonalOwn' || targetDomain === 'PersonalOwn';
    }
    // Inside PersonalGraph(UserA): enforce directed outbound-only invariant across the boundary.
    // Forbidden: Shared -> PersonalOwn (inbound into UserA's private node from shared world).
    if (sourceDomain === 'Shared' && targetDomain === 'PersonalOwn') {
        return true;
    }
    // Forbidden: Undirected edge spanning PersonalOwn <-> Shared (inherently bidirectional/inbound).
    if (
        isDirected === false &&
        ((sourceDomain === 'PersonalOwn' && targetDomain === 'Shared') ||
            (sourceDomain === 'Shared' && targetDomain === 'PersonalOwn'))
    ) {
        return true;
    }
    return false;
}

/** Legacy semantic dismissals carry only SourceOrigin. All other Inbox feedback defaults to one thread. */
export function IsInboxGlobalDismissal(attributes: string | null): boolean {
    if (!attributes) return false;
    try {
        const scope: { SourceOrigin?: string; DismissalScope?: string } | null = JSON.parse(attributes);
        return scope?.SourceOrigin === 'SemanticSpan' || scope?.DismissalScope === 'InboxGlobal';
    } catch {
        return false;
    }
}

/** Caller restricts to rejected Inbox-thread edges in this reader's own graph. */
export function InboxRejectionApplies(edge: { SourceRecordID: string; Attributes: string | null }, sourceThreadId: string): boolean {
    return UUIDsEqual(edge.SourceRecordID, sourceThreadId) || IsInboxGlobalDismissal(edge.Attributes);
}
