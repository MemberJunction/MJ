/**
 * @fileoverview Server implementations of the 4 thin core external portal Remote Operations:
 *  - `UserSettings.GetMine`     — caller's own `MJ: User Settings` (FLS-safe, self-only)
 *  - `UserSettings.SetMine`     — upsert strictly caller's own `MJ: User Settings` row
 *  - `UserProfile.GetMe`        — FLS-safe self-only profile projection for the caller
 *  - `Portal.BootstrapSession`  — minimal external session + available external operations bootstrap
 *
 * These operations let external portals authenticate, bootstrap minimal session metadata, read
 * caller profile, and persist caller settings over `/graphql/ops` or `/api/v1/ops/:opName`
 * without ever exposing generic `RunView`, `BaseEntity`, or the full entity metadata catalog.
 *
 * @module @memberjunction/core-entities-server
 */
import {
    BaseRemotableOperation,
    GetProviderIsolationKey,
    IMetadataProvider,
    LogError,
    ProjectEntityValueRowsForUser,
    ProjectEntityValuesForUser,
    PublicRemoteOperationError,
    REMOTE_OP_RESULT_CODES,
    RemoteOperationError,
    RemoteOpPrincipalClass,
    RemoteOpServerContext,
    ResolveRemoteOpPrincipalClass,
    RunView,
    UserInfo,
} from '@memberjunction/core';
import {
    MJUserSettingEntity,
    PortalBootstrapSessionInput,
    PortalBootstrapSessionOperation,
    PortalBootstrapSessionOutput,
    RemoteOperationEngineBase,
    UserProfileGetMeInput,
    UserProfileGetMeOperation,
    UserProfileGetMeOutput,
    UserSettingsEntry,
    UserSettingsGetMineInput,
    UserSettingsGetMineOperation,
    UserSettingsGetMineOutput,
    UserSettingsSetMineInput,
    UserSettingsSetMineOperation,
    UserSettingsSetMineOutput,
} from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass, UUIDsEqual } from '@memberjunction/global';

const MAX_USER_SETTINGS_KEYS = 50; // ResourceGuard: bounds IN-clause and lookup fan-out per call
const MAX_USER_SETTINGS_ROWS = 200; // ResourceGuard: bounds response size for single UserSettings.GetMine call
const MAX_USER_SETTING_PREFIX_LENGTH = 128; // ProtocolLimit: safe prefix match cap for UserSettings.GetMine
const MAX_USER_SETTING_VALUE_BYTES = 32_768; // ResourceGuard: 32 KiB per-setting storage limit for external clients
const VALID_USER_SETTING_KEY_PATTERN = /^[A-Za-z0-9_.:/-]{1,255}$/;

/** Serializes concurrent in-process upserts for the same `(provider, user, setting)` key (complementing DB uniqueness). */
const IN_FLIGHT_USER_SETTING_UPSERTS = new Map<string, Promise<void>>();

async function runSerializedUserSettingUpsert<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = IN_FLIGHT_USER_SETTING_UPSERTS.get(key) ?? Promise.resolve();
    let releaseTail!: () => void;
    const current = new Promise<void>((resolve) => {
        releaseTail = resolve;
    });
    const chainedTail = previous.then(() => current);
    IN_FLIGHT_USER_SETTING_UPSERTS.set(key, chainedTail);
    await previous;
    try {
        return await work();
    } finally {
        releaseTail();
        if (IN_FLIGHT_USER_SETTING_UPSERTS.get(key) === chainedTail) {
            IN_FLIGHT_USER_SETTING_UPSERTS.delete(key);
        }
    }
}

function isAuthenticatedNamedUser(user: UserInfo | null | undefined): user is UserInfo {
    return Boolean(
        user &&
            typeof user.ID === 'string' &&
            user.ID.trim().length > 0 &&
            !user.IsMagicLinkAnonymous &&
            user.AuthMethod !== 'PublicAnonymous',
    );
}

/** Escapes LIKE wildcard characters using explicit `ESCAPE '!'` so SQL Server and PostgreSQL behave identically. */
function escapeLikePattern(value: string): string {
    return EscapeSQLString(
        value
            .replace(/!/g, '!!')
            .replace(/%/g, '!%')
            .replace(/_/g, '!_')
            .replace(/\[/g, '!['),
    );
}

function getUserRoleNames(user: UserInfo): string[] {
    return (user.UserRoles ?? [])
        .map((r) => r.Role)
        .filter((name): name is string => typeof name === 'string' && name.trim().length > 0);
}

/**
 * `UserSettings.GetMine` — returns the authenticated caller's own `MJ: User Settings` entries.
 */
@RegisterClass(BaseRemotableOperation, 'UserSettings.GetMine')
export class UserSettingsGetMineServerOperation extends UserSettingsGetMineOperation {
    public override readonly AllowScopeLimitedPrincipals = true;

    protected override async Authorize(
        _input: UserSettingsGetMineInput,
        user: UserInfo,
    ): Promise<boolean> {
        return isAuthenticatedNamedUser(user);
    }

    protected override async InternalExecute(
        input: UserSettingsGetMineInput,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<UserSettingsGetMineOutput> {
        if (!isAuthenticatedNamedUser(user)) {
            throw new PublicRemoteOperationError('UNAUTHENTICATED', 'Authentication is required.');
        }

        const filters: string[] = [`UserID = '${EscapeSQLString(user.ID)}'`];

        if (Array.isArray(input?.Keys) && input.Keys.length > 0) {
            if (input.Keys.length > MAX_USER_SETTINGS_KEYS) {
                throw new PublicRemoteOperationError(
                    'INVALID_INPUT',
                    `Keys cannot contain more than ${MAX_USER_SETTINGS_KEYS} entries.`,
                );
            }
            const cleanKeys: string[] = [];
            for (const rawKey of input.Keys) {
                if (typeof rawKey !== 'string' || !VALID_USER_SETTING_KEY_PATTERN.test(rawKey.trim())) {
                    throw new PublicRemoteOperationError('INVALID_INPUT', 'Each setting key must be a valid setting identifier.');
                }
                cleanKeys.push(`'${EscapeSQLString(rawKey.trim())}'`);
            }
            filters.push(`Setting IN (${cleanKeys.join(', ')})`);
        }

        if (typeof input?.KeyPrefix === 'string' && input.KeyPrefix.trim().length > 0) {
            const prefix = input.KeyPrefix.trim();
            if (prefix.length > MAX_USER_SETTING_PREFIX_LENGTH || !VALID_USER_SETTING_KEY_PATTERN.test(prefix)) {
                throw new PublicRemoteOperationError(
                    'INVALID_INPUT',
                    `KeyPrefix must be a valid setting prefix of at most ${MAX_USER_SETTING_PREFIX_LENGTH} characters.`,
                );
            }
            filters.push(`Setting LIKE '${escapeLikePattern(prefix)}%' ESCAPE '!'`);
        }

        const rv = RunView.FromMetadataProvider(provider);
        const result = await rv.RunView<Record<string, unknown>>(
            {
                EntityName: 'MJ: User Settings',
                ExtraFilter: filters.join(' AND '),
                Fields: ['Setting', 'Value', '__mj_UpdatedAt'],
                OrderBy: 'Setting ASC',
                MaxRows: MAX_USER_SETTINGS_ROWS,
                SkipTotalRowCount: true,
                ResultType: 'simple',
            },
            user,
        );

        if (!result.Success) {
            throw new RemoteOperationError('QUERY_FAILED', result.ErrorMessage || 'Failed to read user settings.');
        }

        const entityInfo = provider.EntityByName('MJ: User Settings');
        const rawRows = result.Results ?? [];
        const projectedRows = entityInfo
            ? (ProjectEntityValueRowsForUser(provider, entityInfo, rawRows, user) ?? [])
            : rawRows;

        const settings: UserSettingsEntry[] = projectedRows
            .filter((row) => typeof row['Setting'] === 'string')
            .map((row) => {
                const updatedAt = row['__mj_UpdatedAt'];
                return {
                    Setting: String(row['Setting']),
                    Value: typeof row['Value'] === 'string' ? row['Value'] : null,
                    UpdatedAt:
                        updatedAt instanceof Date
                            ? updatedAt.toISOString()
                            : typeof updatedAt === 'string'
                              ? updatedAt
                              : undefined,
                };
            });

        return { Settings: settings };
    }
}

/**
 * `UserSettings.SetMine` — creates or updates a single `MJ: User Settings` row strictly for the caller.
 */
@RegisterClass(BaseRemotableOperation, 'UserSettings.SetMine')
export class UserSettingsSetMineServerOperation extends UserSettingsSetMineOperation {
    public override readonly AllowScopeLimitedPrincipals = true;

    protected override async Authorize(
        _input: UserSettingsSetMineInput,
        user: UserInfo,
    ): Promise<boolean> {
        return isAuthenticatedNamedUser(user);
    }

    protected override async InternalExecute(
        input: UserSettingsSetMineInput,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<UserSettingsSetMineOutput> {
        if (!isAuthenticatedNamedUser(user)) {
            throw new PublicRemoteOperationError('UNAUTHENTICATED', 'Authentication is required.');
        }

        const setting = typeof input?.Setting === 'string' ? input.Setting.trim() : '';
        if (!VALID_USER_SETTING_KEY_PATTERN.test(setting)) {
            throw new PublicRemoteOperationError(
                'INVALID_INPUT',
                'Setting must be 1-255 characters containing only letters, digits, _, ., :, /, or -.',
            );
        }
        if (input?.Value !== null && typeof input?.Value !== 'string') {
            throw new PublicRemoteOperationError('INVALID_INPUT', 'Value must be a string or null.');
        }
        if (typeof input.Value === 'string' && Buffer.byteLength(input.Value, 'utf8') > MAX_USER_SETTING_VALUE_BYTES) {
            throw new PublicRemoteOperationError(
                'INPUT_TOO_LARGE',
                `Setting value exceeds maximum allowed size of ${MAX_USER_SETTING_VALUE_BYTES} bytes.`,
            );
        }

        const queueKey = `${GetProviderIsolationKey(provider)}:${user.ID.toLowerCase()}:${setting}`;
        return runSerializedUserSettingUpsert(queueKey, async () => {
            const rv = RunView.FromMetadataProvider(provider);
            const lookupSetting = async (): Promise<MJUserSettingEntity | null> => {
                const lookupResult = await rv.RunView<MJUserSettingEntity>(
                    {
                        EntityName: 'MJ: User Settings',
                        ExtraFilter: `UserID = '${EscapeSQLString(user.ID)}' AND Setting = '${EscapeSQLString(setting)}'`,
                        MaxRows: 1,
                        SkipTotalRowCount: true,
                        ResultType: 'entity_object',
                    },
                    user,
                );
                if (!lookupResult.Success) {
                    throw new RemoteOperationError(
                        'QUERY_FAILED',
                        lookupResult.ErrorMessage || 'Failed to look up user setting.',
                    );
                }
                return lookupResult.Results && lookupResult.Results.length > 0 ? lookupResult.Results[0] : null;
            };

            const existing = await lookupSetting();
            let entity: MJUserSettingEntity;
            const creatingNew = !existing;
            if (existing) {
                entity = existing;
            } else {
                entity = await provider.GetEntityObject<MJUserSettingEntity>('MJ: User Settings', user);
                entity.NewRecord();
                entity.UserID = user.ID;
                entity.Setting = setting;
            }
            // Preserve null directly on the nullable Value column so clearing a setting round-trips cleanly.
            entity.Value = input.Value;

            let saved = await entity.Save();
            if (!saved && creatingNew) {
                // Handle cross-process concurrent first-time insert race (guarded by UQ_UserSetting_UserID_Setting):
                // re-query and update the winning row once.
                const racedRow = await lookupSetting();
                if (racedRow) {
                    racedRow.Value = input.Value;
                    entity = racedRow;
                    saved = await racedRow.Save();
                }
            }
            if (!saved) {
                throw new RemoteOperationError(
                    'SAVE_FAILED',
                    entity.LatestResult?.CompleteMessage || 'Failed to save user setting.',
                );
            }

            return {
                Setting: entity.Setting,
                Value: entity.Value ?? null,
                Saved: true,
            };
        });
    }
}

/**
 * `UserProfile.GetMe` — returns an FLS-safe self-only profile projection for the authenticated caller.
 */
@RegisterClass(BaseRemotableOperation, 'UserProfile.GetMe')
export class UserProfileGetMeServerOperation extends UserProfileGetMeOperation {
    public override readonly AllowScopeLimitedPrincipals = true;

    protected override async Authorize(
        _input: UserProfileGetMeInput,
        user: UserInfo,
    ): Promise<boolean> {
        return isAuthenticatedNamedUser(user);
    }

    protected override async InternalExecute(
        _input: UserProfileGetMeInput,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<UserProfileGetMeOutput> {
        if (!isAuthenticatedNamedUser(user)) {
            throw new PublicRemoteOperationError('UNAUTHENTICATED', 'Authentication is required.');
        }

        const rv = RunView.FromMetadataProvider(provider);
        const result = await rv.RunView<Record<string, unknown>>(
            {
                EntityName: 'MJ: Users',
                ExtraFilter: `ID = '${EscapeSQLString(user.ID)}'`,
                Fields: ['ID', 'Name', 'FirstName', 'LastName', 'Email', 'Title', 'IsActive'],
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
            },
            user,
        );

        if (!result.Success) {
            LogError(`UserProfile.GetMe failed to query MJ: Users for user '${user.ID}': ${result.ErrorMessage ?? 'Unknown error'}`);
            throw new PublicRemoteOperationError(
                REMOTE_OP_RESULT_CODES.SERVICE_UNAVAILABLE,
                'Unable to load user profile at this time.',
            );
        }
        if (!result.Results || result.Results.length === 0) {
            throw new PublicRemoteOperationError(
                REMOTE_OP_RESULT_CODES.NOT_FOUND,
                'User profile was not found.',
            );
        }

        const usersEntity = provider.EntityByName('MJ: Users');
        const raw = result.Results[0];
        const projected = usersEntity
            ? ProjectEntityValuesForUser(provider, usersEntity, raw, user)
            : raw;
        if (!projected) {
            throw new PublicRemoteOperationError(
                REMOTE_OP_RESULT_CODES.FORBIDDEN,
                'Not authorized to view user profile.',
            );
        }

        const roles = getUserRoleNames(user);
        return {
            ID: typeof projected['ID'] === 'string' ? projected['ID'] : user.ID,
            Name: typeof projected['Name'] === 'string' ? projected['Name'] : '',
            FirstName: typeof projected['FirstName'] === 'string' ? projected['FirstName'] : null,
            LastName: typeof projected['LastName'] === 'string' ? projected['LastName'] : null,
            Email: typeof projected['Email'] === 'string' ? projected['Email'] : '',
            Title: typeof projected['Title'] === 'string' ? projected['Title'] : null,
            IsActive: typeof projected['IsActive'] === 'boolean' ? projected['IsActive'] : user.IsActive !== false,
            Roles: roles,
        };
    }
}

/**
 * `Portal.BootstrapSession` — returns minimal external portal session status and the catalog of
 * external operations available to the caller's session without exposing entity schemas.
 */
@RegisterClass(BaseRemotableOperation, 'Portal.BootstrapSession')
export class PortalBootstrapSessionServerOperation extends PortalBootstrapSessionOperation {
    public override readonly AllowScopeLimitedPrincipals = true;

    protected override async Authorize(
        _input: PortalBootstrapSessionInput,
        _user: UserInfo,
        _context?: RemoteOpServerContext,
    ): Promise<boolean> {
        // Explicitly PublicAnonymous: safe for both unauthenticated and authenticated callers.
        return true;
    }

    protected override async InternalExecute(
        input: PortalBootstrapSessionInput,
        provider: IMetadataProvider,
        user: UserInfo,
        context?: RemoteOpServerContext,
    ): Promise<PortalBootstrapSessionOutput> {
        const authenticated = isAuthenticatedNamedUser(user);
        // Anonymous callers (including anonymous Magic Link sessions where Authenticated === false)
        // must only discover PublicAnonymous operations, matching runtime Authorize() enforcement.
        const principalClass: RemoteOpPrincipalClass = authenticated
            ? (context?.AuthMethod ?? ResolveRemoteOpPrincipalClass(undefined, user))
            : 'PublicAnonymous';
        const appNameFilter =
            typeof input?.ApplicationName === 'string' && input.ApplicationName.trim().length > 0
                ? input.ApplicationName.trim().toLowerCase()
                : null;

        let targetAppId: string | null = null;
        if (appNameFilter && Array.isArray(provider.Applications)) {
            const matchedApp = provider.Applications.find(
                (a) => typeof a.Name === 'string' && a.Name.trim().toLowerCase() === appNameFilter,
            );
            targetAppId = matchedApp?.ID ?? null;
        }

        const catalog = RemoteOperationEngineBase.ForProvider(provider);
        await catalog.Config(false, authenticated ? user : undefined);

        const available: string[] = [];
        for (const snapshot of catalog.ListExternalOperations(principalClass)) {
            if (appNameFilter && snapshot.ApplicationID) {
                if (!targetAppId || !UUIDsEqual(snapshot.ApplicationID, targetAppId)) {
                    continue;
                }
            }
            available.push(snapshot.OperationKey);
        }

        return {
            Authenticated: authenticated,
            Surface: 'External',
            ...(authenticated
                ? {
                      User: {
                          ID: user.ID,
                          Name: user.Name ?? '',
                          Email: user.Email ?? '',
                          Roles: getUserRoleNames(user),
                      },
                  }
                : {}),
            AvailableOperations: available,
            ServerTimeUtc: new Date().toISOString(),
        };
    }
}

/** Tree-shaking anchor — referenced from `@memberjunction/core-entities-server` index so registrations survive bundling. */
export function LoadExternalPortalRemoteOperations(): void {
    void UserSettingsGetMineServerOperation;
    void UserSettingsSetMineServerOperation;
    void UserProfileGetMeServerOperation;
    void PortalBootstrapSessionServerOperation;
}
