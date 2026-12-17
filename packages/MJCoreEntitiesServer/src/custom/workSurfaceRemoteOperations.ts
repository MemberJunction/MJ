import {
    BaseRemotableOperation,
    type IMetadataProvider,
    type UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    WORK_SURFACE_ADMIN_SET_OPT_IN_OP_KEY,
    WORK_SURFACE_DISCONNECT_CONNECTED_ACCOUNT_OP_KEY,
    WORK_SURFACE_DISCONNECT_PREFERENCE_OP_KEY,
    WorkSurfaceAdminSetOptInOperation,
    type WorkSurfaceAdminSetOptInInput,
    type WorkSurfaceAdminSetOptInOutput,
    WorkSurfaceDisconnectConnectedAccountOperation,
    type WorkSurfaceDisconnectConnectedAccountInput,
    type WorkSurfaceDisconnectConnectedAccountOutput,
    WorkSurfaceDisconnectPreferenceOperation,
    type WorkSurfaceDisconnectPreferenceInput,
    type WorkSurfaceDisconnectPreferenceOutput,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
    AdminSetWorkSurfaceOptInForUser,
    DisconnectConnectedAccountForUser,
    DisconnectWorkSurfacePreferenceForUser,
} from './workSurfaceOperations';

function isSystemOrOwner(user: UserInfo | null | undefined): boolean {
    if (!user?.ID?.trim()) {
        return false;
    }
    if (WellKnownUserSource.Instance.IsSystemUser(user)) {
        return true;
    }
    const sys = UserCache.Instance.GetSystemUser();
    if (sys && UUIDsEqual(user.ID, sys.ID)) {
        return true;
    }
    return (user.Type ?? '').trim().toLowerCase() === 'owner';
}

/**
 * Server Remote Operation for audited enterprise administrator Work Surface opt-in
 * (`WorkSurface.AdminSetOptIn`, R1 / B2). Always takes the acting user strictly from the
 * authenticated request `contextUser` — never trusts any client-supplied actor ID.
 */
@RegisterClass(BaseRemotableOperation, WORK_SURFACE_ADMIN_SET_OPT_IN_OP_KEY)
export class WorkSurfaceAdminSetOptInServerOperation extends WorkSurfaceAdminSetOptInOperation {
    protected override async Authorize(
        _input: WorkSurfaceAdminSetOptInInput,
        user: UserInfo
    ): Promise<boolean> {
        return isSystemOrOwner(user);
    }

    protected override async InternalExecute(
        input: WorkSurfaceAdminSetOptInInput,
        provider: IMetadataProvider,
        user: UserInfo
    ): Promise<WorkSurfaceAdminSetOptInOutput> {
        return AdminSetWorkSurfaceOptInForUser(provider, user, input);
    }
}

/**
 * Server Remote Operation for disconnecting a single Work Surface preference
 * (`WorkSurface.DisconnectPreference`, F10 / R4 / B2). Takes the acting user strictly from the
 * authenticated request `contextUser` and executes preference disable + activity/subscription
 * cleanup atomically on the server.
 */
@RegisterClass(BaseRemotableOperation, WORK_SURFACE_DISCONNECT_PREFERENCE_OP_KEY)
export class WorkSurfaceDisconnectPreferenceServerOperation extends WorkSurfaceDisconnectPreferenceOperation {
    protected override async Authorize(
        _input: WorkSurfaceDisconnectPreferenceInput,
        user: UserInfo
    ): Promise<boolean> {
        return Boolean(user?.ID?.trim());
    }

    protected override async InternalExecute(
        input: WorkSurfaceDisconnectPreferenceInput,
        provider: IMetadataProvider,
        user: UserInfo
    ): Promise<WorkSurfaceDisconnectPreferenceOutput> {
        return DisconnectWorkSurfacePreferenceForUser(provider, user, input);
    }
}

/**
 * Server Remote Operation for disconnecting a connected external account and purging its OAuth
 * tokens and linked Work Surface state (`WorkSurface.DisconnectConnectedAccount`, F10 / R4 / B2).
 * Takes the acting user strictly from the authenticated request `contextUser`.
 */
@RegisterClass(BaseRemotableOperation, WORK_SURFACE_DISCONNECT_CONNECTED_ACCOUNT_OP_KEY)
export class WorkSurfaceDisconnectConnectedAccountServerOperation extends WorkSurfaceDisconnectConnectedAccountOperation {
    protected override async Authorize(
        _input: WorkSurfaceDisconnectConnectedAccountInput,
        user: UserInfo
    ): Promise<boolean> {
        return Boolean(user?.ID?.trim());
    }

    protected override async InternalExecute(
        input: WorkSurfaceDisconnectConnectedAccountInput,
        provider: IMetadataProvider,
        user: UserInfo
    ): Promise<WorkSurfaceDisconnectConnectedAccountOutput> {
        return DisconnectConnectedAccountForUser(provider, user, input);
    }
}

/** Tree-shaking anchor retaining `@RegisterClass(BaseRemotableOperation, ...)` registrations. */
export function LoadWorkSurfaceRemoteOperations(): void {
    // Intentionally empty
}
