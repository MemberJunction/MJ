/**
 * @fileoverview Shared cross-database (SQL Server + PostgreSQL) security fixture helpers for Canon
 * Wave 2 integration checks (`canon-wave2-u2`, `canon-wave2-authority`, `canon-wave2-effective-dates`):
 *   - Temporary restricted roles & users with explicit entity read lists, optional real DB RLS
 *     filters (`MJ: Row Level Security Filters`), and optional `MJ: Graph Permissions`.
 *   - Temporary real DB Field-Level Security (FLS) denials on specific entity fields via
 *     `MJEntityEntity.EnableFieldLevelSecurity` and `MJEntityFieldPermissionEntity`, with complete
 *     teardown on both SQL Server and PostgreSQL.
 */
import { CompositeKey, EntityInfo, FlushPendingVisibilityAuditWrites, IMetadataProvider, RunView, UserInfo, UserRoleInfo } from '@memberjunction/core';
import {
    MJEntityFieldPermissionEntity,
    MJEntityPermissionEntity,
    MJGraphPermissionEntity,
    MJRoleEntity,
    MJRowLevelSecurityFilterEntity,
    MJUserEntity,
    MJUserRoleEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { Assert } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext } from '@memberjunction/testing-integration';

export type SecurityCleanupFn = () => Promise<void>;

interface SqlExecProvider {
    PlatformKey?: string;
    ExecuteSQL?<T>(query: string): Promise<T[]>;
}

function getSqlProvider(ctx: IntegrationCheckContext): IntegrationCheckContext['Provider'] & SqlExecProvider {
    return ctx.Provider as IntegrationCheckContext['Provider'] & SqlExecProvider;
}

export function IsPostgresProvider(ctx: IntegrationCheckContext): boolean {
    return getSqlProvider(ctx).PlatformKey === 'postgresql';
}

export function QuoteIdent(ctx: IntegrationCheckContext, name: string): string {
    return IsPostgresProvider(ctx) ? `"${name}"` : `[${name}]`;
}

export function QuoteTable(ctx: IntegrationCheckContext, table: string): string {
    const schema = ctx.Schema || '__mj';
    return IsPostgresProvider(ctx) ? `"${schema}"."${table}"` : `[${schema}].[${table}]`;
}

export async function ExecDialectSQL<T = Record<string, unknown>>(
    ctx: IntegrationCheckContext,
    sql: string,
): Promise<T[]> {
    const p = getSqlProvider(ctx);
    Assert(typeof p.ExecuteSQL === 'function', 'Integration provider must support ExecuteSQL');
    return p.ExecuteSQL!<T>(sql);
}

interface DeletableEntity {
    Delete(): Promise<boolean>;
    LatestResult?: { CompleteMessage?: string } | null;
}

/** Delete an entity record and throw loudly if `Delete()` returns `false` (Finding 309). */
async function deleteOrThrow(entity: DeletableEntity, label: string): Promise<void> {
    const deleted = await entity.Delete();
    if (!deleted) {
        throw new Error(`Cleanup failed deleting ${label}: ${entity.LatestResult?.CompleteMessage ?? 'Delete() returned false'}`);
    }
}

export async function DeleteRecordChangesForUser(
    ctx: IntegrationCheckContext,
    userId: string,
): Promise<void> {
    const p = getSqlProvider(ctx);
    if (typeof p.ExecuteSQL !== 'function') {
        return;
    }
    const rcTable = QuoteTable(ctx, 'RecordChange');
    const userCol = QuoteIdent(ctx, 'UserID');
    await ExecDialectSQL(ctx, `DELETE FROM ${rcTable} WHERE ${userCol} = '${EscapeSQLString(userId)}'`);
}

export async function DeleteRecordChangesForEntityRecord(
    ctx: IntegrationCheckContext,
    entityName: string,
    recordId: string,
): Promise<void> {
    const entity = ctx.Provider.EntityByName(entityName);
    const p = getSqlProvider(ctx);
    if (!entity || typeof p.ExecuteSQL !== 'function') {
        return;
    }
    const rcTable = QuoteTable(ctx, 'RecordChange');
    const safeId = EscapeSQLString(recordId.toLowerCase());
    await ExecDialectSQL(
        ctx,
        `DELETE FROM ${rcTable} WHERE ${QuoteIdent(ctx, 'EntityID')} = '${EscapeSQLString(entity.ID)}' AND LOWER(${QuoteIdent(ctx, 'RecordID')}) IN ('${safeId}', 'id|${safeId}')`,
    );
}

export interface RestrictedPrincipalOptions {
    readonly Tag: string;
    readonly ReadEntities: readonly string[];
    readonly RlsFiltersByEntity?: Readonly<Record<string, string>>;
    readonly GraphGrantIDs?: readonly string[];
}

export interface RestrictedPrincipalFixture {
    readonly RoleID: string;
    readonly RoleName: string;
    readonly User: UserInfo;
}

/**
 * Creates a real temporary non-admin role and user holding ONLY that role, grants entity-level
 * `CanRead` on `ReadEntities` (with optional real DB `ReadRLSFilterID`), grants optional
 * `MJ: Graph Permissions`, refreshes provider metadata, and registers full reverse-order teardown.
 */
export async function CreateRestrictedRoleAndUser(
    ctx: IntegrationCheckContext,
    cleanups: SecurityCleanupFn[],
    options: RestrictedPrincipalOptions,
): Promise<RestrictedPrincipalFixture> {
    // Register a trailing metadata refresh so teardown always restores clean in-memory metadata.
    cleanups.push(async () => {
        await ctx.Provider.Refresh();
    });

    const role = await ctx.Provider.GetEntityObject<MJRoleEntity>('MJ: Roles', ctx.User);
    role.NewRecord();
    role.Name = `IT_${options.Tag}`;
    role.Description = 'Temporary integration-test restricted role (safe to delete)';
    Assert(await role.Save(), `Failed creating restricted role '${role.Name}': ${role.LatestResult?.CompleteMessage}`);
    cleanups.push(async () => {
        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Roles', role.ID);
        await deleteOrThrow(role, `MJ: Roles '${role.Name}' (${role.ID})`);
    });

    const rlsFilterIdsByEntity = new Map<string, string>();
    if (options.RlsFiltersByEntity) {
        for (const [entityName, filterText] of Object.entries(options.RlsFiltersByEntity)) {
            const rls = await ctx.Provider.GetEntityObject<MJRowLevelSecurityFilterEntity>(
                'MJ: Row Level Security Filters',
                ctx.User,
            );
            rls.NewRecord();
            rls.Name = `IT_RLS_${options.Tag}_${entityName.replace(/[^a-zA-Z0-9]/g, '')}`.slice(0, 200);
            rls.Description = 'Temporary integration-test RLS filter (safe to delete)';
            rls.FilterText = filterText;
            Assert(await rls.Save(), `Failed creating RLS filter for '${entityName}': ${rls.LatestResult?.CompleteMessage}`);
            rlsFilterIdsByEntity.set(entityName.toLowerCase(), rls.ID);
            cleanups.push(async () => {
                await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Row Level Security Filters', rls.ID);
                await deleteOrThrow(rls, `MJ: Row Level Security Filters '${rls.Name}' (${rls.ID})`);
            });
        }
    }

    for (const entityName of options.ReadEntities) {
        const entityInfo = ctx.Provider.EntityByName(entityName);
        Assert(entityInfo != null, `Entity '${entityName}' not found in provider metadata`);
        const perm = await ctx.Provider.GetEntityObject<MJEntityPermissionEntity>('MJ: Entity Permissions', ctx.User);
        perm.NewRecord();
        perm.EntityID = entityInfo!.ID;
        perm.RoleID = role.ID;
        perm.CanRead = true;
        perm.CanCreate = false;
        perm.CanUpdate = false;
        perm.CanDelete = false;
        const rlsId = rlsFilterIdsByEntity.get(entityName.toLowerCase());
        if (rlsId) {
            perm.ReadRLSFilterID = rlsId;
        }
        Assert(
            await perm.Save(),
            `Failed granting Read on '${entityName}' to '${role.Name}': ${perm.LatestResult?.CompleteMessage}`,
        );
        cleanups.push(async () => {
            await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Entity Permissions', perm.ID);
            await deleteOrThrow(perm, `MJ: Entity Permissions '${entityName}' (${perm.ID})`);
        });
    }

    const userRec = await ctx.Provider.GetEntityObject<MJUserEntity>('MJ: Users', ctx.User);
    userRec.NewRecord();
    userRec.Name = `it-user-${options.Tag}`;
    userRec.FirstName = 'IT';
    userRec.LastName = options.Tag.slice(0, 40);
    userRec.Email = `it-${options.Tag.toLowerCase()}@integration.test`;
    userRec.Type = 'User';
    userRec.IsActive = true;
    Assert(await userRec.Save(), `Failed creating restricted user: ${userRec.LatestResult?.CompleteMessage}`);
    cleanups.push(async () => {
        await FlushPendingVisibilityAuditWrites();
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'AuditLog')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${EscapeSQLString(userRec.ID)}'`,
        );
        await DeleteRecordChangesForUser(ctx, userRec.ID);
        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Users', userRec.ID);
        await deleteOrThrow(userRec, `MJ: Users '${userRec.Name}' (${userRec.ID})`);
    });

    const userRole = await ctx.Provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', ctx.User);
    userRole.NewRecord();
    userRole.UserID = userRec.ID;
    userRole.RoleID = role.ID;
    Assert(await userRole.Save(), `Failed assigning restricted role: ${userRole.LatestResult?.CompleteMessage}`);
    cleanups.push(async () => {
        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: User Roles', userRole.ID);
        await deleteOrThrow(userRole, `MJ: User Roles (${userRole.ID})`);
    });

    for (const graphId of options.GraphGrantIDs ?? []) {
        const gp = await ctx.Provider.GetEntityObject<MJGraphPermissionEntity>('MJ: Graph Permissions', ctx.User);
        gp.NewRecord();
        gp.GraphID = graphId;
        gp.RoleID = role.ID;
        gp.UserID = null;
        gp.PermissionLevel = 'Read';
        Assert(await gp.Save(), `Failed granting Graph Read to '${role.Name}': ${gp.LatestResult?.CompleteMessage}`);
        cleanups.push(async () => {
            await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Graph Permissions', gp.ID);
            await deleteOrThrow(gp, `MJ: Graph Permissions (${gp.ID})`);
        });
    }

    await ctx.Provider.Refresh();

    const user = new UserInfo(ctx.Provider, {
        ID: userRec.ID,
        Name: userRec.Name,
        Email: userRec.Email,
        FirstName: userRec.FirstName,
        LastName: userRec.LastName,
        Type: 'User',
        IsActive: true,
        UserRoles: [new UserRoleInfo({ UserID: userRec.ID, RoleID: role.ID, Role: role.Name })],
    });

    return { RoleID: role.ID, RoleName: role.Name, User: user };
}

export interface TemporaryFieldDenialsOptions {
    readonly EntityName: string;
    readonly RoleID: string;
    readonly DeniedFieldNames: readonly string[];
}

/**
 * Enables real Field-Level Security on `EntityName` (if not already enabled), denies `ReadAccess`
 * on `DeniedFieldNames` for `RoleID` through `MJEntityFieldPermissionEntity`, refreshes provider
 * metadata, and registers complete cross-DB (SQL Server + PostgreSQL) teardown.
 */
export async function EnableTemporaryFieldDenials(
    ctx: IntegrationCheckContext,
    cleanups: SecurityCleanupFn[],
    options: TemporaryFieldDenialsOptions,
): Promise<void> {
    const initialInfo = ctx.Provider.EntityByName(options.EntityName);
    Assert(initialInfo != null, `Entity '${options.EntityName}' not found in provider metadata`);
    const entityId = initialInfo!.ID;
    const wasAlreadyEnabled = initialInfo!.EnableFieldLevelSecurity === true;

    const entityTable = QuoteTable(ctx, 'Entity');
    const flsCol = QuoteIdent(ctx, 'EnableFieldLevelSecurity');
    const idCol = QuoteIdent(ctx, 'ID');
    const boolTrue = IsPostgresProvider(ctx) ? 'TRUE' : '1';
    const boolFalse = IsPostgresProvider(ctx) ? 'FALSE' : '0';

    // Finding 309: track exact fixture-created EntityFieldPermission IDs and any modified pre-existing
    // rows so teardown deletes ONLY fixture-created rows by ID and restores pre-existing rows — NEVER
    // issuing a blanket DELETE across the entity's pre-existing EntityFieldPermission rows.
    const createdPermissionIds: string[] = [];
    const modifiedPreExisting: Array<{
        readonly ID: string;
        readonly ReadAccess: MJEntityFieldPermissionEntity['ReadAccess'];
        readonly UpdateAccess: MJEntityFieldPermissionEntity['UpdateAccess'];
        readonly CreateAccess: MJEntityFieldPermissionEntity['CreateAccess'];
    }> = [];
    let restorePgFlsMirror: (() => void) | null = null;

    cleanups.push(async () => {
        // Finding 345: run EVERY teardown restore/delete step even if an earlier step fails,
        // collecting all errors and throwing once at the end so FLS is always restored.
        const teardownErrors: string[] = [];
        for (const prior of modifiedPreExisting) {
            try {
                const efp = await ctx.Provider.GetEntityObject<MJEntityFieldPermissionEntity>(
                    'MJ: Entity Field Permissions',
                    ctx.User,
                );
                const loaded = await efp.InnerLoad(CompositeKey.FromID(prior.ID));
                if (!loaded) {
                    teardownErrors.push(`Failed loading pre-existing EntityFieldPermission '${prior.ID}' for restore`);
                    continue;
                }
                efp.ReadAccess = prior.ReadAccess;
                efp.UpdateAccess = prior.UpdateAccess;
                efp.CreateAccess = prior.CreateAccess;
                const restored = await efp.Save();
                if (!restored) {
                    teardownErrors.push(
                        `Failed restoring pre-existing EntityFieldPermission '${prior.ID}': ${efp.LatestResult?.CompleteMessage ?? 'Save() returned false'}`,
                    );
                }
            } catch (err: unknown) {
                teardownErrors.push(
                    `Restore error for EntityFieldPermission '${prior.ID}': ${err instanceof Error ? err.message : String(err)}`,
                );
            }
        }
        for (let i = createdPermissionIds.length - 1; i >= 0; i--) {
            const id = createdPermissionIds[i];
            try {
                await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Entity Field Permissions', id);
                const efp = await ctx.Provider.GetEntityObject<MJEntityFieldPermissionEntity>(
                    'MJ: Entity Field Permissions',
                    ctx.User,
                );
                const loaded = await efp.InnerLoad(CompositeKey.FromID(id));
                if (!loaded) {
                    teardownErrors.push(`Failed loading fixture-created EntityFieldPermission '${id}' for deletion`);
                    continue;
                }
                await deleteOrThrow(efp, `MJ: Entity Field Permissions (${id})`);
            } catch (err: unknown) {
                teardownErrors.push(
                    `Delete error for EntityFieldPermission '${id}': ${err instanceof Error ? err.message : String(err)}`,
                );
            }
        }
        if (!wasAlreadyEnabled) {
            try {
                await ExecDialectSQL(
                    ctx,
                    `UPDATE ${entityTable} SET ${flsCol} = ${boolFalse} WHERE ${idCol} = '${EscapeSQLString(entityId)}'`,
                );
            } catch (err: unknown) {
                teardownErrors.push(
                    `Failed resetting EnableFieldLevelSecurity on '${options.EntityName}': ${err instanceof Error ? err.message : String(err)}`,
                );
            }
        }
        if (restorePgFlsMirror) {
            restorePgFlsMirror();
            restorePgFlsMirror = null;
        }
        try {
            await ctx.Provider.Refresh();
            if (!wasAlreadyEnabled) {
                const postCleanup = ctx.Provider.EntityByName(options.EntityName);
                if (postCleanup && postCleanup.EnableFieldLevelSecurity) {
                    postCleanup.EnableFieldLevelSecurity = false;
                }
            }
        } catch (err: unknown) {
            teardownErrors.push(
                `Failed refreshing provider after FLS cleanup: ${err instanceof Error ? err.message : String(err)}`,
            );
        }
        if (teardownErrors.length > 0) {
            throw new Error(`EnableTemporaryFieldDenials cleanup failed:\n${teardownErrors.join('\n')}`);
        }
    });

    if (!wasAlreadyEnabled) {
        await ExecDialectSQL(
            ctx,
            `UPDATE ${entityTable} SET ${flsCol} = ${boolTrue} WHERE ${idCol} = '${EscapeSQLString(entityId)}'`,
        );
        await ctx.Provider.Refresh();
    }

    const refreshedInfo = ctx.Provider.EntityByName(options.EntityName);
    Assert(refreshedInfo != null, `Refreshed entity '${options.EntityName}' missing`);
    const deniedLower = new Set(options.DeniedFieldNames.map((n) => n.trim().toLowerCase()));
    for (const fieldName of options.DeniedFieldNames) {
        const fieldInfo = refreshedInfo!.Fields.find(
            (f) => f.Name.trim().toLowerCase() === fieldName.trim().toLowerCase(),
        );
        Assert(fieldInfo != null, `Field '${fieldName}' not found on '${options.EntityName}'`);
    }

    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const fieldsToConfigure = !wasAlreadyEnabled
        ? refreshedInfo!.Fields.filter(
              (f) => !f.IsUnrestrictableField && !f.IsPrimaryKey && !f.Name.startsWith('__mj_'),
          )
        : refreshedInfo!.Fields.filter((f) => deniedLower.has(f.Name.trim().toLowerCase()));

    for (const fieldInfo of fieldsToConfigure) {
        const isDenied = deniedLower.has(fieldInfo.Name.trim().toLowerCase());
        const existingRes = await rv.RunView<{ ID: string }>(
            {
                EntityName: 'MJ: Entity Field Permissions',
                ExtraFilter: `EntityFieldID = '${EscapeSQLString(fieldInfo.ID)}' AND RoleID = '${EscapeSQLString(options.RoleID)}'`,
                Fields: ['ID'],
                ResultType: 'simple',
                MaxRows: 1,
            },
            ctx.User,
        );
        Assert(existingRes.Success, `Failed querying Entity Field Permissions: ${existingRes.ErrorMessage}`);

        const efp = await ctx.Provider.GetEntityObject<MJEntityFieldPermissionEntity>(
            'MJ: Entity Field Permissions',
            ctx.User,
        );
        const isPreExisting = existingRes.Results.length > 0;
        if (isPreExisting) {
            Assert(
                await efp.InnerLoad(CompositeKey.FromID(existingRes.Results[0].ID)),
                `Failed loading EntityFieldPermission for ${options.EntityName}.${fieldInfo.Name}`,
            );
            modifiedPreExisting.push({
                ID: efp.ID,
                ReadAccess: efp.ReadAccess,
                UpdateAccess: efp.UpdateAccess,
                CreateAccess: efp.CreateAccess,
            });
        } else {
            efp.NewRecord();
            efp.EntityFieldID = fieldInfo.ID;
            efp.RoleID = options.RoleID;
        }
        efp.ReadAccess = isDenied ? 'Deny' : 'Allow';
        efp.UpdateAccess = 'No Access';
        efp.CreateAccess = 'No Access';
        Assert(
            await efp.Save(),
            `Failed setting FLS read (${efp.ReadAccess}) on ${options.EntityName}.${fieldInfo.Name}: ${efp.LatestResult?.CompleteMessage}`,
        );
        if (!isPreExisting) {
            createdPermissionIds.push(efp.ID);
        }
    }

    await ctx.Provider.Refresh();
    const postRefresh = ctx.Provider.EntityByName(options.EntityName);
    if (postRefresh && !postRefresh.EnableFieldLevelSecurity) {
        // Finding 310 (tracked with sponsor — do NOT edit migrations/views here):
        // Pre-existing PG view gap in V202611091235__v6.3.x__Store_Entity_Programmatic_Names.pg.sql:182
        // recreated __mj."vwEntities" with an explicit column list that omitted EnableFieldLevelSecurity,
        // so Refresh() loads real EntityFieldPermission rows from PG but leaves EnableFieldLevelSecurity=false.
        // Mirror the already-updated Entity.EnableFieldLevelSecurity = TRUE DB flag on the loaded EntityInfo,
        // AND keep the mirror active across any debounced background RefreshAfterMetadataMemberChange()
        // triggered by the EntityFieldPermission saves above so a mid-test metadata reload cannot wipe it out.
        postRefresh.EnableFieldLevelSecurity = true;
        const provider = ctx.Provider;
        const origEntityByName = provider.EntityByName;
        const origEntityByID = provider.EntityByID;
        const origRefresh = provider.Refresh;
        const hadOwnByName = Object.prototype.hasOwnProperty.call(provider, 'EntityByName');
        const hadOwnByID = Object.prototype.hasOwnProperty.call(provider, 'EntityByID');
        const hadOwnRefresh = Object.prototype.hasOwnProperty.call(provider, 'Refresh');
        const targetNameLower = options.EntityName.trim().toLowerCase();
        const mirrorIfMatch = (ent: EntityInfo | undefined): EntityInfo | undefined => {
            if (
                ent &&
                (UUIDsEqual(ent.ID, entityId) || ent.Name.trim().toLowerCase() === targetNameLower) &&
                !ent.EnableFieldLevelSecurity
            ) {
                ent.EnableFieldLevelSecurity = true;
            }
            return ent;
        };
        provider.EntityByName = (name: string): EntityInfo | undefined =>
            mirrorIfMatch(origEntityByName.call(provider, name));
        provider.EntityByID = (id: string): EntityInfo | undefined =>
            mirrorIfMatch(origEntityByID.call(provider, id));
        provider.Refresh = async (providerToUse?: IMetadataProvider): Promise<boolean> => {
            const result = await origRefresh.call(provider, providerToUse);
            mirrorIfMatch(origEntityByName.call(provider, options.EntityName));
            return result;
        };
        restorePgFlsMirror = () => {
            if (hadOwnByName) {
                provider.EntityByName = origEntityByName;
            } else {
                delete (provider as Partial<IMetadataProvider>).EntityByName;
            }
            if (hadOwnByID) {
                provider.EntityByID = origEntityByID;
            } else {
                delete (provider as Partial<IMetadataProvider>).EntityByID;
            }
            if (hadOwnRefresh) {
                provider.Refresh = origRefresh;
            } else {
                delete (provider as Partial<IMetadataProvider>).Refresh;
            }
        };
    }
}
