import { BaseRemotableOperation, type RemoteOpExecMode } from '@memberjunction/core';

/** Operation key for enterprise administrator Work Surface opt-in / opt-out (R1 / B2). */
export const WORK_SURFACE_ADMIN_SET_OPT_IN_OP_KEY = 'WorkSurface.AdminSetOptIn' as const;
/** Operation key for disconnecting a single Work Surface preference (F10 / R4 / B2). */
export const WORK_SURFACE_DISCONNECT_PREFERENCE_OP_KEY = 'WorkSurface.DisconnectPreference' as const;
/** Operation key for disconnecting a connected external account and linked Work Surfaces (F10 / R4 / B2). */
export const WORK_SURFACE_DISCONNECT_CONNECTED_ACCOUNT_OP_KEY =
    'WorkSurface.DisconnectConnectedAccount' as const;

/** Input for `WorkSurface.AdminSetOptIn` (acting user comes strictly from request `contextUser`). */
export interface WorkSurfaceAdminSetOptInInput {
    TargetUserID: string;
    WorkSurfaceTypeID: string;
    IsEnabled?: boolean;
    UserConnectedAccountID?: string | null;
    DailyCostCapUSD?: number;
    ExclusionsJSON?: string | null;
    SelectedChannelsJSON?: string | null;
    DeleteHomeThreadNotes?: boolean;
}

/** Minimal status output for `WorkSurface.AdminSetOptIn` (never exposes owner exclusions or channels). */
export interface WorkSurfaceAdminSetOptInOutput {
    Success: boolean;
    PreferenceID?: string;
    Created?: boolean;
    AuditLogID?: string;
    RemainingActivities?: number;
    ErrorCode?: string;
    ErrorMessage?: string;
}

/** Input for `WorkSurface.DisconnectPreference` (acting user comes strictly from request `contextUser`). */
export interface WorkSurfaceDisconnectPreferenceInput {
    PreferenceID: string;
    /** Honoring R4: defaults to `false` (keeps Home Thread notes). Only owner or System may pass `true`. */
    DeleteHomeThreadNotes?: boolean;
}

/** Output for `WorkSurface.DisconnectPreference`. */
export interface WorkSurfaceDisconnectPreferenceOutput {
    Success: boolean;
    DeletedActivities: number;
    RemainingActivities: number;
    SubscriptionRemoved: boolean;
    DeletedHomeThreadNotes: number;
    ErrorCode?: string;
    ErrorMessage?: string;
}

/** Input for `WorkSurface.DisconnectConnectedAccount` (acting user comes strictly from request `contextUser`). */
export interface WorkSurfaceDisconnectConnectedAccountInput {
    ConnectedAccountID: string;
    /** Honoring R4: defaults to `false` (keeps Home Thread notes). Only owner or System may pass `true`. */
    DeleteHomeThreadNotes?: boolean;
}

/** Output for `WorkSurface.DisconnectConnectedAccount`. */
export interface WorkSurfaceDisconnectConnectedAccountOutput {
    Success: boolean;
    DisabledPreferences: number;
    DeletedActivities: number;
    RemainingActivities: number;
    SubscriptionsRemoved: number;
    DeletedHomeThreadNotes: number;
    ErrorCode?: string;
    ErrorMessage?: string;
}

/**
 * Typed client/server Remote Operation shell for audited enterprise administrator Work Surface
 * opt-in (`WorkSurface.AdminSetOptIn`). Concrete server execution is registered in
 * `@memberjunction/core-entities-server`.
 */
export class WorkSurfaceAdminSetOptInOperation extends BaseRemotableOperation<
    WorkSurfaceAdminSetOptInInput,
    WorkSurfaceAdminSetOptInOutput
> {
    public override readonly OperationKey: string = WORK_SURFACE_ADMIN_SET_OPT_IN_OP_KEY;
    public override readonly ExecutionMode: RemoteOpExecMode = 'Sync';
    public override readonly RequiredScope = 'worksurface:manage';
}

/**
 * Typed client/server Remote Operation shell for disconnecting a Work Surface preference
 * (`WorkSurface.DisconnectPreference`).
 */
export class WorkSurfaceDisconnectPreferenceOperation extends BaseRemotableOperation<
    WorkSurfaceDisconnectPreferenceInput,
    WorkSurfaceDisconnectPreferenceOutput
> {
    public override readonly OperationKey: string = WORK_SURFACE_DISCONNECT_PREFERENCE_OP_KEY;
    public override readonly ExecutionMode: RemoteOpExecMode = 'Sync';
    public override readonly RequiredScope = 'worksurface:manage';
}

/**
 * Typed client/server Remote Operation shell for disconnecting a connected account and purging
 * its OAuth tokens and linked Work Surface data (`WorkSurface.DisconnectConnectedAccount`).
 */
export class WorkSurfaceDisconnectConnectedAccountOperation extends BaseRemotableOperation<
    WorkSurfaceDisconnectConnectedAccountInput,
    WorkSurfaceDisconnectConnectedAccountOutput
> {
    public override readonly OperationKey: string = WORK_SURFACE_DISCONNECT_CONNECTED_ACCOUNT_OP_KEY;
    public override readonly ExecutionMode: RemoteOpExecMode = 'Sync';
    public override readonly RequiredScope = 'worksurface:manage';
}
