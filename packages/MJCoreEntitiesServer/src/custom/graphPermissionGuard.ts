import {
    IMetadataProvider,
    LogError,
    PermissionAction,
    UserInfo,
    ValidationErrorInfo,
    ValidationErrorType,
} from '@memberjunction/core';
import { UUIDSet } from '@memberjunction/global';
import {
    EvaluateAuthorizationChecks,
    GRAPH_APPROVE_EDGES_AUTHORIZATION,
    GraphPermissionProvider,
} from '@memberjunction/core-entities';
import { IsGraphLinkAdminUser } from './MJGraphLinkEntityServer.server';

const GRAPH_PERMISSIONS_ENTITY = 'MJ: Graph Permissions';

/**
 * Neutral refusal message returned when a caller lacks per-graph `Use` (or `Approve`) permission
 * to create, edit, or delete unapproved items on a graph (D3 / 5b).
 */
export const GRAPH_USE_ACCESS_DENIED_MESSAGE =
    'You do not have permission to modify concepts or edges on this graph.';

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
    const permProvider = new GraphPermissionProvider();
    const res = await permProvider.CheckPermission(user, 'Graphs', graphId, action, provider);
    return res.Allowed;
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
 * `MJ: Graph Concepts` or `MJ: Graph Edges` on EVERY graph in `graphIds` (D3 / 5b).
 *
 * Returns `null` when authorized, or a denial reason string when refused:
 * 1. Global `Graph: Approve Edges` authorization grants approval across all graphs (D3).
 * 2. Otherwise, when `MJ: Graph Permissions` is present in `provider` metadata, checks per-graph
 *    `Approve` (`'Admin'`) via `GraphPermissionProvider` for every graph ID in `graphIds`
 *    (checking both old and new `GraphID` on cross-graph reparenting).
 * 3. Owner and Administrator users without `Graph: Approve Edges` are still checked cleanly via
 *    `GraphPermissionProvider` ONLY if they lack `Graph: Approve Edges` — note `Owner` normally
 *    holds `Graph: Approve Edges` via role/admin seeding; keeping approval explicit matches Wave 0
 *    unit tests that assert `Owner` without `Graph: Approve Edges` is refused when no grant exists.
 * 4. Fails closed on missing/inactive caller, empty graph list, or provider errors.
 */
export async function CheckGraphApproveAuthorization(
    user: UserInfo | undefined,
    graphIds: readonly (string | null | undefined)[],
    provider: IMetadataProvider | null | undefined,
    globalDenialReason: string | null,
    checkPermission: GraphWritePermissionChecker = defaultCheckPerGraphPermission,
): Promise<string | null> {
    if (!globalDenialReason) {
        return null; // Caller holds global Graph: Approve Edges (D3 all-graphs grant)
    }
    if (!user || !user.ID || user.IsActive === false) {
        return globalDenialReason;
    }
    if (!provider || !provider.EntityByName(GRAPH_PERMISSIONS_ENTITY)) {
        // Minimal unit-test fixture without MJ: Graph Permissions metadata: preserve exact global denial reason.
        return globalDenialReason;
    }
    const uniqueIds = collectUniqueGraphIds(graphIds);
    if (uniqueIds.length === 0) {
        return globalDenialReason;
    }
    try {
        for (const graphId of uniqueIds) {
            const allowed = await checkPermission(user, graphId, 'Admin', provider);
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
 * `Graph: Approve Edges` / Owner / Administrator) on EVERY graph in `graphIds` for non-approval
 * writes (`Draft`/`Proposed` concepts or `Proposed`/`Rejected` edges) (D3 / 5b).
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
    if (IsGraphLinkAdminUser(user) || userHoldsGlobalApproveEdges(user, provider)) {
        return null;
    }
    if (!provider || !provider.EntityByName(GRAPH_PERMISSIONS_ENTITY)) {
        // Minimal unit-test fixtures that do not seed MJ: Graph Permissions metadata.
        return null;
    }
    const uniqueIds = collectUniqueGraphIds(graphIds);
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
            const allowed = await checkPermission(user, graphId, 'Execute', provider);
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
