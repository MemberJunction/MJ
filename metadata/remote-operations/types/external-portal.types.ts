/** Input for `UserSettings.GetMine` — reads strictly the authenticated caller's own user settings. */
export interface UserSettingsGetMineInput {
    /** Optional explicit setting keys to fetch (maximum 50 keys). */
    Keys?: string[];
    /** Optional key prefix filter (plain string prefix, maximum 128 characters). */
    KeyPrefix?: string;
}

/** A single caller-owned user setting entry returned by `UserSettings.GetMine`. */
export interface UserSettingsEntry {
    Setting: string;
    Value: string | null;
    UpdatedAt?: string;
}

/** Output for `UserSettings.GetMine`. */
export interface UserSettingsGetMineOutput {
    Settings: UserSettingsEntry[];
}

/** Input for `UserSettings.SetMine` — creates or updates a single setting owned by the caller. */
export interface UserSettingsSetMineInput {
    /** Setting key name (alphanumeric plus `_`, `.`, `:`, `/`, `-`; max 255 chars). */
    Setting: string;
    /** Setting value (max 32 KiB UTF-8, or `null` to clear). */
    Value: string | null;
}

/** Output for `UserSettings.SetMine`. */
export interface UserSettingsSetMineOutput {
    Setting: string;
    Value: string | null;
    Saved: boolean;
}

/** Input for `UserProfile.GetMe` (takes no parameters; identity comes strictly from the session). */
export type UserProfileGetMeInput = Record<string, never>;

/** FLS-safe self-profile projection returned by `UserProfile.GetMe`. */
export interface UserProfileGetMeOutput {
    ID: string;
    Name: string;
    FirstName?: string | null;
    LastName?: string | null;
    Email: string;
    Title?: string | null;
    IsActive: boolean;
    Roles: string[];
}

/** Input for `Portal.BootstrapSession` — lightweight external client bootstrap without full entity metadata. */
export interface PortalBootstrapSessionInput {
    /** Optional application name to scope session metadata. */
    ApplicationName?: string;
}

/** Minimal authenticated user summary included in `Portal.BootstrapSession` when authenticated. */
export interface PortalBootstrapUserSummary {
    ID: string;
    Name: string;
    Email: string;
    Roles: string[];
}

/** Safe, minimal session bootstrap payload returned by `Portal.BootstrapSession` (zero entity schema dump). */
export interface PortalBootstrapSessionOutput {
    Authenticated: boolean;
    Surface: 'External';
    User?: PortalBootstrapUserSummary;
    AvailableOperations: string[];
    ServerTimeUtc: string;
}
