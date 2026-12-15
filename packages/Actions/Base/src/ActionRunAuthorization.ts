import { AuthorizationInfo, AuthorizationRoleInfo, AuthorizationRoleType, IMetadataProvider, RunView, UserInfo } from '@memberjunction/core';
import type { MJActionEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, IsValidUUID, MJGlobal, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';

/** Authorizations keyed by their normalized ID. */
type AuthorizationsByID = Map<string, AuthorizationInfo>;

/** The outcome of {@link EvaluateActionRunAuthorization}. */
export interface ActionRunAuthorization {
    /** True when the user may run the action. */
    Allowed: boolean;
    /** Why the run is allowed or refused. */
    Reason: string;
}

/** One provider's authorization tree and the role grants on it. */
export type AuthorizationMetadata = Pick<IMetadataProvider, 'Authorizations' | 'AuthorizationRoles'>;

/**
 * True when the user is an Owner, MJ's superuser type. The column is nchar, so the stored value is
 * padded.
 */
export function IsOwner(user: UserInfo): boolean {
    return user.Type?.trim().toLowerCase() === 'owner';
}

/**
 * Decides whether a user may run an action through a public entry point such as the `RunAction`
 * mutation. It fails closed:
 *
 * - An Owner may run any action.
 * - An action with `MJ: Action Authorizations` rows runs for a user who holds at least one of the
 *   linked authorizations. A linked authorization counts only when it is active and none of the
 *   user's roles is denied it; the user may then hold it directly or through an ancestor.
 * - An action with no such rows runs for any user when its class authorizes its caller itself
 *   (`BaseAction.AuthorizesCaller`), so the action's own check decides. Otherwise it runs for
 *   Owners only.
 *
 * The authorizations, their parents and their role grants are read only from `metadata`, never
 * from the global provider. Pass the provider the `MJ: Action Authorizations` rows were read from.
 *
 * Refuse scope-limited sessions before calling this; see `IsScopeLimitedPrincipal`.
 *
 * @param user the caller
 * @param actionAuthorizationIDs the AuthorizationID of each `MJ: Action Authorizations` row for the action
 * @param metadata the provider whose authorizations and role grants decide
 * @param actionAuthorizesCaller true when the action's class authorizes its caller itself
 * @returns whether the run is allowed, and why
 */
export function EvaluateActionRunAuthorization(
    user: UserInfo,
    actionAuthorizationIDs: readonly string[],
    metadata: AuthorizationMetadata,
    actionAuthorizesCaller: boolean
): ActionRunAuthorization {
    if (IsOwner(user)) {
        return { Allowed: true, Reason: 'The user is an Owner.' };
    }
    if (actionAuthorizationIDs.length === 0) {
        return actionAuthorizesCaller
            ? { Allowed: true, Reason: 'The action authorizes its caller itself.' }
            : { Allowed: false, Reason: 'No Action Authorization grants this action to any role, and the action does not authorize its caller itself; only an Owner may run it.' };
    }
    const authorizationsByID: AuthorizationsByID = new Map(metadata.Authorizations.map((auth) => [NormalizeUUID(auth.ID), auth]));
    const userGrants = grantsToUserRoles(user, metadata.AuthorizationRoles);
    const granted = actionAuthorizationIDs
        .map((id) => authorizationsByID.get(NormalizeUUID(id)))
        .filter((auth): auth is AuthorizationInfo => auth !== undefined)
        .find((auth) => holdsLinkedAuthorization(auth, authorizationsByID, userGrants));
    return granted
        ? { Allowed: true, Reason: `The user holds the "${granted.Name}" authorization.` }
        : { Allowed: false, Reason: 'None of your roles holds an authorization this action requires.' };
}

/** The role grants that name one of the user's roles. */
function grantsToUserRoles(user: UserInfo, grants: readonly AuthorizationRoleInfo[]): AuthorizationRoleInfo[] {
    const userRoleIDs = new Set((user.UserRoles ?? []).map((userRole) => NormalizeUUID(userRole.RoleID)));
    return grants.filter((grant) => userRoleIDs.has(NormalizeUUID(grant.RoleID)));
}

/**
 * True when the user holds a linked authorization: it is active, none of the user's roles is denied
 * it, and the user holds it directly or through an ancestor. The first two are checked on the linked
 * authorization itself, because the ancestor walk would otherwise grant it through the parent.
 */
function holdsLinkedAuthorization(auth: AuthorizationInfo, authorizationsByID: AuthorizationsByID, userGrants: readonly AuthorizationRoleInfo[]): boolean {
    if (!auth.IsActive || grantTypes(auth, userGrants).includes(AuthorizationRoleType.Deny)) {
        return false;
    }
    return holdsDirectlyOrThroughAncestor(auth, authorizationsByID, userGrants);
}

/**
 * True when the user holds the authorization or one of its ancestors, following `ParentID` within
 * `authorizationsByID`. This is the walk `AuthorizationEvaluator.UserCanExecuteWithAncestors` does,
 * with the role grants taken from the same provider as the authorizations.
 */
function holdsDirectlyOrThroughAncestor(auth: AuthorizationInfo, authorizationsByID: AuthorizationsByID, userGrants: readonly AuthorizationRoleInfo[]): boolean {
    const visited = new Set<string>();
    let node: AuthorizationInfo | undefined = auth;
    while (node && !visited.has(NormalizeUUID(node.ID))) {
        if (holdsDirectly(node, userGrants)) {
            return true;
        }
        visited.add(NormalizeUUID(node.ID));
        node = node.ParentID ? authorizationsByID.get(NormalizeUUID(node.ParentID)) : undefined;
    }
    return false;
}

/** True when the authorization is active and the user's roles have an Allow and no Deny on it. */
function holdsDirectly(auth: AuthorizationInfo, userGrants: readonly AuthorizationRoleInfo[]): boolean {
    const types = grantTypes(auth, userGrants);
    return auth.IsActive && types.includes(AuthorizationRoleType.Allow) && !types.includes(AuthorizationRoleType.Deny);
}

/** Allow or Deny, for each of the user's role grants on the authorization. */
function grantTypes(auth: AuthorizationInfo, userGrants: readonly AuthorizationRoleInfo[]): AuthorizationRoleType[] {
    return userGrants.filter((grant) => UUIDsEqual(grant.AuthorizationID, auth.ID)).map((grant) => grant.AuthorizationType());
}
/** The fields of an action that decide whether its class authorizes its caller. */
export type ActionClassIdentity = Pick<MJActionEntity, 'Name' | 'Type' | 'DriverClass'>;

/** Stands for `BaseAction` when the caller cannot import it: the ClassFactory keys registrations by class name. */
const BASE_ACTION_BY_NAME = { name: 'BaseAction' };

/**
 * True when the class that runs the action declares `static AuthorizesCaller = true` on itself. A
 * subclass does not inherit the marker. A `Runtime` action never qualifies: its code is not a class.
 *
 * @param action the action
 * @param baseActionClass the `BaseAction` class; by default it is found by name
 */
export function ActionClassAuthorizesCaller(action: ActionClassIdentity, baseActionClass: unknown = BASE_ACTION_BY_NAME): boolean {
    if (action.Type === 'Runtime') {
        return false;
    }
    const registration = MJGlobal.Instance.ClassFactory.GetRegistration(baseActionClass, action.DriverClass || action.Name);
    const actionClass = registration?.SubClass;
    return typeof actionClass === 'function' && Object.getOwnPropertyDescriptor(actionClass, 'AuthorizesCaller')?.value === true;
}

/** An action the user may not run, and why. */
export interface ActionRunRefusal {
    ActionID: string;
    Reason: string;
}

type ActionRow = ActionClassIdentity & { ID: string };
type ActionAuthorizationRow = { ActionID: string; AuthorizationID: string };

/**
 * Checks that the user may run each action, with {@link EvaluateActionRunAuthorization}. The
 * actions and their `MJ: Action Authorizations` rows are read through `provider` as `readUser`, and
 * the authorizations and role grants come from the same provider. It fails closed: an ID that is not
 * a UUID, an action that is not found, or a failed read refuses.
 *
 * @param readUser the user the rows are read as: a server user when the caller has one, else `user`
 * @returns the first refusal, or null when the user may run every action
 */
export async function CheckActionRunAuthorization(
    actionIDs: readonly string[],
    user: UserInfo,
    provider: IMetadataProvider,
    readUser: UserInfo = user
): Promise<ActionRunRefusal | null> {
    if (IsOwner(user) || actionIDs.length === 0) {
        return null;
    }
    const notUUID = actionIDs.find((id) => !IsValidUUID(id));
    if (notUUID !== undefined) {
        return { ActionID: notUUID, Reason: 'The action ID is not a valid UUID.' };
    }
    const loaded = await loadActionsAndAuthorizations(actionIDs, readUser, provider);
    if (!loaded) {
        return { ActionID: actionIDs[0], Reason: 'The action authorizations could not be read.' };
    }
    return firstRefusal(actionIDs, loaded.Actions, loaded.Grants, user, provider);
}

/** The decision for each action, in order; the first refusal or null. */
function firstRefusal(
    actionIDs: readonly string[],
    actions: Map<string, ActionRow>,
    grants: Map<string, ActionAuthorizationRow[]>,
    user: UserInfo,
    metadata: AuthorizationMetadata
): ActionRunRefusal | null {
    for (const actionID of actionIDs) {
        const action = actions.get(NormalizeUUID(actionID));
        if (!action) {
            return { ActionID: actionID, Reason: 'The action was not found.' };
        }
        const authorizationIDs = (grants.get(NormalizeUUID(actionID)) ?? []).map((row) => row.AuthorizationID);
        const decision = EvaluateActionRunAuthorization(user, authorizationIDs, metadata, ActionClassAuthorizesCaller(action));
        if (!decision.Allowed) {
            return { ActionID: actionID, Reason: decision.Reason };
        }
    }
    return null;
}

/** Reads the actions and their `MJ: Action Authorizations` rows in one batch, or null when a read fails. */
async function loadActionsAndAuthorizations(
    actionIDs: readonly string[],
    readUser: UserInfo,
    provider: IMetadataProvider
): Promise<{ Actions: Map<string, ActionRow>; Grants: Map<string, ActionAuthorizationRow[]> } | null> {
    const idList = actionIDs.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
    const [actions, authorizations] = await RunView.FromMetadataProvider(provider).RunViews(
        [
            { EntityName: 'MJ: Actions', ExtraFilter: `ID IN (${idList})`, Fields: ['ID', 'Name', 'Type', 'DriverClass'], ResultType: 'simple' },
            { EntityName: 'MJ: Action Authorizations', ExtraFilter: `ActionID IN (${idList})`, Fields: ['ActionID', 'AuthorizationID'], ResultType: 'simple' },
        ],
        readUser
    );
    if (!actions?.Success || !authorizations?.Success) {
        return null;
    }
    return {
        Actions: new Map(((actions.Results ?? []) as ActionRow[]).map((row) => [NormalizeUUID(row.ID), row])),
        Grants: groupByActionID((authorizations.Results ?? []) as ActionAuthorizationRow[]),
    };
}

/** The authorization rows keyed by their normalized action ID. */
function groupByActionID(rows: readonly ActionAuthorizationRow[]): Map<string, ActionAuthorizationRow[]> {
    const byAction = new Map<string, ActionAuthorizationRow[]>();
    for (const row of rows) {
        const key = NormalizeUUID(row.ActionID);
        byAction.set(key, [...(byAction.get(key) ?? []), row]);
    }
    return byAction;
}
