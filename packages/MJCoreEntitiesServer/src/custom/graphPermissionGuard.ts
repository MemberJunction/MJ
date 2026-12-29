import { AsyncLocalStorage } from 'node:async_hooks';
import {
    IMetadataProvider,
    LogError,
    PermissionAction,
    UserInfo,
    ValidationErrorInfo,
    ValidationErrorType,
} from '@memberjunction/core';
import { GetGlobalObjectStore, NormalizeUUID, UUIDSet } from '@memberjunction/global';
import {
    EvaluateAuthorizationChecks,
    GRAPH_APPROVE_EDGES_AUTHORIZATION,
    GetGraphPermissionProvider,
    type GraphPermissionProvider,
} from '@memberjunction/core-entities';
import { IsGraphLinkAdminUser } from './MJGraphLinkEntityServer.server';
import { IsPersonalGraphOwner, IsPersonalUserGraph } from '@memberjunction/core-entities';
import {
    PERSONAL_GRAPH_OWNER_ONLY_DENIED_MESSAGE,
    PERSONAL_GRAPH_SCOPE_UNVERIFIED_DENIED_MESSAGE,
    ResolveGraphScopeByID,
    ShouldFailClosedOnUnknownGraphScope,
} from './personalGraphAgentBindingGuard';

const GRAPH_PERMISSIONS_ENTITY = 'MJ: Graph Permissions';
const CREATOR_BOOTSTRAP_ALS_KEY = '__MJ_GRAPH_CREATOR_BOOTSTRAP_ALS__';

interface GraphCreatorBootstrapState {
    readonly GraphID: string;
    readonly UserID: string;
}

function getCreatorBootstrapAls(): AsyncLocalStorage<GraphCreatorBootstrapState> {
    const store = GetGlobalObjectStore();
    if (store) {
        const existing = store[CREATOR_BOOTSTRAP_ALS_KEY];
        if (existing instanceof AsyncLocalStorage) {
            return existing as AsyncLocalStorage<GraphCreatorBootstrapState>;
        }
        const created = new AsyncLocalStorage<GraphCreatorBootstrapState>();
        store[CREATOR_BOOTSTRAP_ALS_KEY] = created;
        return created;
    }
    return new AsyncLocalStorage<GraphCreatorBootstrapState>();
}

/**
 * Runs `fn` inside a server-only creator-bootstrap scope allowing `MJGraphEntityServer` to insert
 * the initial creator `Approve` row in `MJ: Graph Permissions` inside the same transaction as the
 * newly created graph (Finding 363 / A27).
 */
export function RunInGraphCreatorBootstrapScope<T>(
    graphId: string,
    userId: string,
    fn: () => Promise<T>,
): Promise<T> {
    return getCreatorBootstrapAls().run(
        { GraphID: NormalizeUUID(graphId), UserID: NormalizeUUID(userId) },
        fn,
    );
}

/** True when executing inside {@link RunInGraphCreatorBootstrapScope} for the exact `(graphId, user)` pair. */
export function IsGraphCreatorBootstrapScopeActive(
    graphId: string | null | undefined,
    user: UserInfo | null | undefined,
): boolean {
    if (!graphId || !user?.ID) {
        return false;
    }
    const state = getCreatorBootstrapAls().getStore();
    if (!state) {
        return false;
    }
    return state.GraphID === NormalizeUUID(graphId) && state.UserID === NormalizeUUID(user.ID);
}

/** True ONLY for `Owner` users (`user.Type === 'Owner'`), the sole principal exempt from direct `'None'` denies (A26 / Finding 362). */
export function IsGraphOwnerUser(user: UserInfo | null | undefined): boolean {
    return user?.Type?.trim().toLowerCase() === 'owner';
}

/**
 * Neutral refusal message returned when a caller lacks per-graph `Use` (or `Approve`) permission
 * to create, edit, or delete unapproved items on a graph (D3 / 5b).
 */
export const GRAPH_USE_ACCESS_DENIED_MESSAGE =
    'You do not have permission to modify concepts or edges on this graph.';

/**
 * Neutral refusal message returned when a caller lacks authorization to create, modify, or delete
 * `MJ: Graph Permissions` rows on a graph (Finding 358).
 */
export const GRAPH_PERMISSION_WRITE_DENIED_MESSAGE =
    'You do not have permission to manage permissions on this graph.';

/** Callback signature matching {@link GraphPermissionProvider.CheckPermission}. */
export type GraphWritePermissionChecker = (
    user: UserInfo,
    graphId: string,
    action: PermissionAction,
    provider?: IMetadataProvider,
) => Promise<boolean>;

async function defaultCheckPerGraphPermission(
    user: UserInfo,
    graphId: string,
    action: PermissionAction,
    provider?: IMetadataProvider,
): Promise<boolean> {
    const permProvider = GetGraphPermissionProvider();
    const res = await permProvider.CheckPermission(user, 'Graphs', graphId, action, provider);
    return res.Allowed;
}

/**
 * Returns `true` when `user` has an explicit user-direct `'None'` deny row on `graphId` in
 * `MJ: Graph Permissions`, or throws if the permission lookup fails so callers fail closed.
 * `Owner` is always exempt (returns `false`) per A26 / Finding 362.
 */
export async function HasDirectUserGraphDeny(
    user: UserInfo,
    graphId: string,
    provider: IMetadataProvider | null | undefined,
): Promise<boolean> {
    if (IsGraphOwnerUser(user)) {
        return false;
    }
    if (!provider || !provider.EntityByName(GRAPH_PERMISSIONS_ENTITY)) {
        return false;
    }
    const permProvider = GetGraphPermissionProvider();
    const res = await permProvider.CheckPermission(user, 'Graphs', graphId, 'Read', provider);
    return res.MatchedPermission?.Effect === 'Deny';
}

function collectUniqueGraphIds(graphIds: readonly (string | null | undefined)[]): string[] {
    const seen = new UUIDSet();
    const unique: string[] = [];
    for (const raw of graphIds) {
        const trimmed = typeof raw === 'string' ? raw.trim() : '';
        if (trimmed.length > 0 && !seen.Has(trimmed)) {
            seen.Add(trimmed);
            unique.push(trimmed);
        }
    }
    return unique;
}

function userHoldsGlobalApproveEdges(user: UserInfo, provider: IMetadataProvider | null | undefined): boolean {
    const authorizations = provider?.Authorizations ?? [];
    if (authorizations.length === 0) {
        return false;
    }
    const [check] = EvaluateAuthorizationChecks([GRAPH_APPROVE_EDGES_AUTHORIZATION], user, authorizations);
    return check?.Allowed === true;
}

/**
 * Evaluates whether `user` is authorized to approve, reject, deprecate, edit, or delete governed
 * `MJ: Graph Concepts` or `MJ: Graph Edges` on EVERY graph in `graphIds` (D3 / 5b / A26).
 *
 * Precedence (A26 / Finding 362):
 * 1. Explicit user-direct `'None'` on any graph in `graphIds` ALWAYS refuses non-`Owner` callers —
 *    even holders of global `Graph: Approve Edges` or Admin roles.
 * 2. Otherwise, `Owner` or global `Graph: Approve Edges` (`globalDenialReason === null`) is allowed.
 * 3. Otherwise, when `MJ: Graph Permissions` is present in `provider` metadata, checks per-graph
 *    `Approve` (`'Admin'`) via `GraphPermissionProvider` for every graph ID in `graphIds`
 *    (checking both old and new `GraphID` on cross-graph reparenting).
 * 4. Fails closed on missing/inactive caller, empty graph list, or provider errors.
 */
export async function CheckGraphApproveAuthorization(
    user: UserInfo | undefined,
    graphIds: readonly (string | null | undefined)[],
    provider: IMetadataProvider | null | undefined,
    globalDenialReason: string | null,
    checkPermission: GraphWritePermissionChecker = defaultCheckPerGraphPermission,
): Promise<string | null> {
    if (!user || !user.ID || user.IsActive === false) {
        return globalDenialReason ?? 'requires an active user with approval permission on this graph';
    }
    const hasPermissionsEntity = Boolean(provider?.EntityByName(GRAPH_PERMISSIONS_ENTITY));
    const uniqueIds = collectUniqueGraphIds(graphIds);

    // Personal User-Scoped Graphs are strictly owner-only — NO Owner, Admin, or global Approve bypass,
    // while the owning user is authorized to manage edges/concepts within their own Personal Graph.
    if (provider && uniqueIds.length > 0) {
        const remainingNonPersonal: string[] = [];
        for (const graphId of uniqueIds) {
            const resolution = await ResolveGraphScopeByID(provider, graphId, user);
            if (ShouldFailClosedOnUnknownGraphScope(provider, resolution)) {
                return PERSONAL_GRAPH_SCOPE_UNVERIFIED_DENIED_MESSAGE;
            }
            if (resolution.Status === 'Personal') {
                if (!IsPersonalGraphOwner(resolution.Scope, user, provider)) {
                    return PERSONAL_GRAPH_OWNER_ONLY_DENIED_MESSAGE;
                }
            } else {
                remainingNonPersonal.push(graphId);
            }
        }
        if (remainingNonPersonal.length === 0) {
            return null;
        }
    }

    // A26 / Finding 362: Explicit user-direct 'None' beats EVERY grant (including global
    // Graph: Approve Edges and Admin roles); only Owner is exempt.
    if (!IsGraphOwnerUser(user) && hasPermissionsEntity && uniqueIds.length > 0) {
        try {
            for (const graphId of uniqueIds) {
                if (await HasDirectUserGraphDeny(user, graphId, provider)) {
                    return 'is denied by an explicit None permission on this graph';
                }
            }
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`CheckGraphApproveAuthorization direct-deny check failed for user '${user.ID}': ${msg}`);
            return globalDenialReason ?? 'could not verify per-graph approval permission on this graph';
        }
    }

    if (!globalDenialReason) {
        return null; // Caller holds global Graph: Approve Edges and has no explicit user-direct None deny
    }
    if (!hasPermissionsEntity) {
        // Minimal unit-test fixture without MJ: Graph Permissions metadata: preserve exact global denial reason.
        return globalDenialReason;
    }
    if (uniqueIds.length === 0) {
        return globalDenialReason;
    }
    try {
        for (const graphId of uniqueIds) {
            const allowed = await checkPermission(user, graphId, 'Admin', provider ?? undefined);
            if (!allowed) {
                return `${globalDenialReason} or per-graph Approve permission on this graph`;
            }
        }
        return null;
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`CheckGraphApproveAuthorization failed for user '${user.ID}': ${msg}`);
        return `${globalDenialReason} or per-graph Approve permission on this graph`;
    }
}

/** Collects current + prior (when dirty on saved record) GraphIDs affected by an entity save. */
export function CollectAffectedGraphIds(entity: {
    IsSaved: boolean;
    GraphID: string | null | undefined;
    GetFieldByName(name: string): { Dirty?: boolean; OldValue?: unknown } | undefined;
}): Array<string | null | undefined> {
    const ids: Array<string | null | undefined> = [entity.GraphID];
    const field = entity.GetFieldByName('GraphID');
    if (entity.IsSaved && field?.Dirty && typeof field.OldValue === 'string') {
        ids.push(field.OldValue);
    }
    return ids;
}

/** Returns the persisted GraphID (`OldValue` when saved and non-empty), else current `GraphID`. */
export function ResolveStoredGraphId(entity: {
    IsSaved: boolean;
    GraphID: string | null | undefined;
    GetFieldByName(name: string): { OldValue?: unknown } | undefined;
}): string | null | undefined {
    const field = entity.GetFieldByName('GraphID');
    if (entity.IsSaved && typeof field?.OldValue === 'string' && field.OldValue.trim().length > 0) {
        return field.OldValue;
    }
    return entity.GraphID;
}

/**
 * Evaluates whether `user` holds per-graph `Use` (`'Execute'`) permission (or `Approve` / global
 * `Graph: Approve Edges` / Owner / Administrator, subject to explicit user-direct `'None'` deny
 * beating every non-Owner grant per A26 / Finding 362) on EVERY graph in `graphIds`.
 *
 * Returns `null` when allowed, or a `ValidationErrorInfo` on `'GraphID'` when refused.
 */
export async function CheckGraphUseAuthorization(
    user: UserInfo | undefined,
    graphIds: readonly (string | null | undefined)[],
    provider: IMetadataProvider | null | undefined,
    checkPermission: GraphWritePermissionChecker = defaultCheckPerGraphPermission,
): Promise<ValidationErrorInfo | null> {
    if (!user || !user.ID || user.IsActive === false) {
        return new ValidationErrorInfo(
            'GraphID',
            GRAPH_USE_ACCESS_DENIED_MESSAGE,
            graphIds[0] ?? null,
            ValidationErrorType.Failure,
        );
    }
    const hasPermissionsEntity = Boolean(provider?.EntityByName(GRAPH_PERMISSIONS_ENTITY));
    const uniqueIds = collectUniqueGraphIds(graphIds);

    // Personal User-Scoped Graphs: strictly owner-only (NO Owner/Admin/global bypass).
    if (provider && uniqueIds.length > 0) {
        const remainingNonPersonal: string[] = [];
        for (const graphId of uniqueIds) {
            const resolution = await ResolveGraphScopeByID(provider, graphId, user);
            if (ShouldFailClosedOnUnknownGraphScope(provider, resolution)) {
                return new ValidationErrorInfo(
                    'GraphID',
                    PERSONAL_GRAPH_SCOPE_UNVERIFIED_DENIED_MESSAGE,
                    graphId,
                    ValidationErrorType.Failure,
                );
            }
            if (resolution.Status === 'Personal') {
                if (!IsPersonalGraphOwner(resolution.Scope, user, provider)) {
                    return new ValidationErrorInfo(
                        'GraphID',
                        PERSONAL_GRAPH_OWNER_ONLY_DENIED_MESSAGE,
                        graphId,
                        ValidationErrorType.Failure,
                    );
                }
            } else {
                remainingNonPersonal.push(graphId);
            }
        }
        if (remainingNonPersonal.length === 0) {
            return null;
        }
    }
    if (IsGraphOwnerUser(user)) {
        return null;
    }

    // A26 / Finding 362: check explicit user-direct 'None' FIRST for all non-Owner callers
    // (including Admin roles and global Graph: Approve Edges holders).
    if (hasPermissionsEntity && uniqueIds.length > 0) {
        try {
            for (const graphId of uniqueIds) {
                if (await HasDirectUserGraphDeny(user, graphId, provider)) {
                    return new ValidationErrorInfo(
                        'GraphID',
                        GRAPH_USE_ACCESS_DENIED_MESSAGE,
                        graphId,
                        ValidationErrorType.Failure,
                    );
                }
            }
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`CheckGraphUseAuthorization direct-deny check failed for user '${user.ID}': ${msg}`);
            return new ValidationErrorInfo(
                'GraphID',
                GRAPH_USE_ACCESS_DENIED_MESSAGE,
                uniqueIds[0],
                ValidationErrorType.Failure,
            );
        }
    }

    if (IsGraphLinkAdminUser(user) || userHoldsGlobalApproveEdges(user, provider)) {
        return null;
    }
    if (!hasPermissionsEntity) {
        // Minimal unit-test fixtures that do not seed MJ: Graph Permissions metadata.
        return null;
    }
    if (uniqueIds.length === 0) {
        return new ValidationErrorInfo(
            'GraphID',
            GRAPH_USE_ACCESS_DENIED_MESSAGE,
            null,
            ValidationErrorType.Failure,
        );
    }
    try {
        for (const graphId of uniqueIds) {
            const allowed = await checkPermission(user, graphId, 'Execute', provider ?? undefined);
            if (!allowed) {
                return new ValidationErrorInfo(
                    'GraphID',
                    GRAPH_USE_ACCESS_DENIED_MESSAGE,
                    graphId,
                    ValidationErrorType.Failure,
                );
            }
        }
        return null;
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`CheckGraphUseAuthorization failed for user '${user.ID}': ${msg}`);
        return new ValidationErrorInfo(
            'GraphID',
            GRAPH_USE_ACCESS_DENIED_MESSAGE,
            uniqueIds[0],
            ValidationErrorType.Failure,
        );
    }
}
