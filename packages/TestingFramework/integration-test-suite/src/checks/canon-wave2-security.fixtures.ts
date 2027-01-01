/**
 * @fileoverview Shared cross-database (SQL Server + PostgreSQL) security fixture helpers for Canon
 * Wave 2 integration checks (`canon-wave2-u2`, `canon-wave2-authority`, `canon-wave2-effective-dates`):
 *   - Temporary restricted roles & users with explicit entity read lists, optional real DB RLS
 *     filters (`MJ: Row Level Security Filters`), and optional `MJ: Graph Permissions`.
 *   - Temporary real DB Field-Level Security (FLS) denials on specific entity fields via
 *     `MJEntityEntity.EnableFieldLevelSecurity` and `MJEntityFieldPermissionEntity`, with complete
 *     teardown on both SQL Server and PostgreSQL.
 */
import { randomUUID } from 'node:crypto';
import { CompositeKey, FlushPendingVisibilityAuditWrites, RunView, UserInfo, UserRoleInfo } from '@memberjunction/core';
import {
    MJEntityFieldPermissionEntity,
    MJEntityPermissionEntity,
    MJGraphPermissionEntity,
    MJRoleEntity,
    MJRowLevelSecurityFilterEntity,
    MJUserEntity,
    MJUserRoleEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, IndexByUUID } from '@memberjunction/global';
import { Assert } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext } from '@memberjunction/testing-integration';

export type SecurityCleanupFn = () => Promise<void>;

interface SqlExecProvider {
    PlatformKey?: string;
    ExecuteSQL?<T>(
        query: string,
        parameters?: unknown,
        options?: { description?: string; ignoreLogging?: boolean; isMutation?: boolean },
        contextUser?: UserInfo,
    ): Promise<T[]>;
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
    return p.ExecuteSQL!<T>(sql, undefined, { description: 'integration-test:ExecDialectSQL' }, ctx.User);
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

export interface TemporaryEntityPermissionGrant {
    readonly EntityName: string;
    readonly CanRead: boolean;
    readonly CanCreate?: boolean;
    readonly CanUpdate?: boolean;
    readonly CanDelete?: boolean;
    readonly ReadRLSFilterID?: string;
    readonly CreateRLSFilterID?: string;
    readonly UpdateRLSFilterID?: string;
    readonly DeleteRLSFilterID?: string;
}

export interface GrantTemporaryEntityPermissionsOptions {
    readonly RoleName?: string;
    /**
     * When true (default), grants carrying any RLS filter ID fall back to the ORM path so
     * GenericDatabaseProvider records RLS drift metadata. Checks whose entities are only bound
     * to app-layer RLS filters and immediately followed by `ctx.Provider.Refresh()` can set
     * `false` to batch all non-FLS grants in a single SQL statement.
     */
    readonly UseOrmForRlsFiltered?: boolean;
}

/**
 * Grants temporary `MJ: Entity Permissions` rows to `roleId` and registers reverse-order teardown.
 * Uses the ORM path whenever an entity has FLS enabled (so `MJEntityPermissionEntityServer`
 * reconciles `EntityFieldPermission` rows) or, when `UseOrmForRlsFiltered` is true, when an RLS
 * filter is attached. All other grants are batch-inserted in one cross-DB SQL `INSERT` and removed
 * in teardown with one exact-ID `DELETE`, avoiding dozens of overlapping full `MJ_Metadata` reloads
 * on contended PostgreSQL CI runners.
 */
export async function GrantTemporaryEntityPermissions(
    ctx: IntegrationCheckContext,
    cleanups: SecurityCleanupFn[],
    roleId: string,
    grants: readonly TemporaryEntityPermissionGrant[],
    options: GrantTemporaryEntityPermissionsOptions = {},
): Promise<void> {
    const roleLabel = options.RoleName ?? roleId;
    const useOrmForRls = options.UseOrmForRlsFiltered ?? true;
    const batchedPerms: Array<{
        readonly ID: string;
        readonly EntityID: string;
        readonly CanCreate: boolean;
        readonly CanRead: boolean;
        readonly CanUpdate: boolean;
        readonly CanDelete: boolean;
        readonly ReadRLSFilterID: string | null;
        readonly CreateRLSFilterID: string | null;
        readonly UpdateRLSFilterID: string | null;
        readonly DeleteRLSFilterID: string | null;
    }> = [];

    for (const grant of grants) {
        const entityInfo = ctx.Provider.EntityByName(grant.EntityName);
        Assert(entityInfo != null, `Entity '${grant.EntityName}' not found in provider metadata`);
        const hasRls =
            Boolean(grant.ReadRLSFilterID) ||
            Boolean(grant.CreateRLSFilterID) ||
            Boolean(grant.UpdateRLSFilterID) ||
            Boolean(grant.DeleteRLSFilterID);

        if (entityInfo!.EnableFieldLevelSecurity || (useOrmForRls && hasRls)) {
            const perm = await ctx.Provider.GetEntityObject<MJEntityPermissionEntity>('MJ: Entity Permissions', ctx.User);
            perm.NewRecord();
            perm.EntityID = entityInfo!.ID;
            perm.RoleID = roleId;
            perm.CanRead = grant.CanRead;
            perm.CanCreate = grant.CanCreate ?? false;
            perm.CanUpdate = grant.CanUpdate ?? false;
            perm.CanDelete = grant.CanDelete ?? false;
            if (grant.ReadRLSFilterID) {
                perm.ReadRLSFilterID = grant.ReadRLSFilterID;
            }
            if (grant.CreateRLSFilterID) {
                perm.CreateRLSFilterID = grant.CreateRLSFilterID;
            }
            if (grant.UpdateRLSFilterID) {
                perm.UpdateRLSFilterID = grant.UpdateRLSFilterID;
            }
            if (grant.DeleteRLSFilterID) {
                perm.DeleteRLSFilterID = grant.DeleteRLSFilterID;
            }
            Assert(
                await perm.Save(),
                `Failed granting permissions on '${grant.EntityName}' to '${roleLabel}': ${perm.LatestResult?.CompleteMessage}`,
            );
            cleanups.push(async () => {
                await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Entity Permissions', perm.ID);
                await deleteOrThrow(perm, `MJ: Entity Permissions '${grant.EntityName}' (${perm.ID})`);
            });
        } else {
            batchedPerms.push({
                ID: randomUUID().toUpperCase(),
                EntityID: entityInfo!.ID,
                CanCreate: grant.CanCreate ?? false,
                CanRead: grant.CanRead,
                CanUpdate: grant.CanUpdate ?? false,
                CanDelete: grant.CanDelete ?? false,
                ReadRLSFilterID: grant.ReadRLSFilterID ?? null,
                CreateRLSFilterID: grant.CreateRLSFilterID ?? null,
                UpdateRLSFilterID: grant.UpdateRLSFilterID ?? null,
                DeleteRLSFilterID: grant.DeleteRLSFilterID ?? null,
            });
        }
    }

    if (batchedPerms.length === 0) {
        return;
    }

    const epTable = QuoteTable(ctx, 'EntityPermission');
    const idCol = QuoteIdent(ctx, 'ID');
    const entityIdCol = QuoteIdent(ctx, 'EntityID');
    const roleIdCol = QuoteIdent(ctx, 'RoleID');
    const canCreateCol = QuoteIdent(ctx, 'CanCreate');
    const canReadCol = QuoteIdent(ctx, 'CanRead');
    const canUpdateCol = QuoteIdent(ctx, 'CanUpdate');
    const canDeleteCol = QuoteIdent(ctx, 'CanDelete');
    const readRlsCol = QuoteIdent(ctx, 'ReadRLSFilterID');
    const createRlsCol = QuoteIdent(ctx, 'CreateRLSFilterID');
    const updateRlsCol = QuoteIdent(ctx, 'UpdateRLSFilterID');
    const deleteRlsCol = QuoteIdent(ctx, 'DeleteRLSFilterID');
    const typeCol = QuoteIdent(ctx, 'Type');
    const boolSql = (v: boolean): string => (IsPostgresProvider(ctx) ? (v ? 'TRUE' : 'FALSE') : v ? '1' : '0');
    const nullableUuidSql = (v: string | null): string => (v ? `'${EscapeSQLString(v)}'` : 'NULL');
    const safeRoleId = EscapeSQLString(roleId);

    const valuesSql = batchedPerms
        .map(
            (p) =>
                `('${EscapeSQLString(p.ID)}', '${EscapeSQLString(p.EntityID)}', '${safeRoleId}', ` +
                `${boolSql(p.CanCreate)}, ${boolSql(p.CanRead)}, ${boolSql(p.CanUpdate)}, ${boolSql(p.CanDelete)}, ` +
                `${nullableUuidSql(p.ReadRLSFilterID)}, ${nullableUuidSql(p.CreateRLSFilterID)}, ` +
                `${nullableUuidSql(p.UpdateRLSFilterID)}, ${nullableUuidSql(p.DeleteRLSFilterID)}, 'Allow')`,
        )
        .join(',\n');

    await ExecDialectSQL(
        ctx,
        `INSERT INTO ${epTable} (${idCol}, ${entityIdCol}, ${roleIdCol}, ${canCreateCol}, ${canReadCol}, ${canUpdateCol}, ${canDeleteCol}, ${readRlsCol}, ${createRlsCol}, ${updateRlsCol}, ${deleteRlsCol}, ${typeCol}) VALUES\n${valuesSql}`,
    );
    const idList = batchedPerms.map((p) => `'${EscapeSQLString(p.ID)}'`).join(', ');
    cleanups.push(async () => {
        await ExecDialectSQL(ctx, `DELETE FROM ${epTable} WHERE ${idCol} IN (${idList})`);
    });
}

export interface RestrictedPrincipalOptions {
    readonly Tag: string;
    readonly ReadEntities: readonly string[];
    readonly RlsFiltersByEntity?: Readonly<Record<string, string>>;
    readonly GraphGrantIDs?: readonly string[];
    /**
     * Entities in `ReadEntities` that have field security enabled. The role gets an `Allow` read
     * rule on every restrictable field of each, because on such an entity a role without a field
     * rule reads no fields at all.
     */
    readonly FieldReadEntities?: readonly string[];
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

    await GrantTemporaryEntityPermissions(
        ctx,
        cleanups,
        role.ID,
        options.ReadEntities.map((entityName) => ({
            EntityName: entityName,
            CanRead: true,
            ReadRLSFilterID: rlsFilterIdsByEntity.get(entityName.toLowerCase()),
        })),
        { RoleName: role.Name, UseOrmForRlsFiltered: true },
    );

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
    for (const entityName of options.FieldReadEntities ?? []) {
        await GrantTemporaryFieldReads(ctx, cleanups, entityName, role.ID);
    }
    if ((options.FieldReadEntities ?? []).length > 0) {
        await ctx.Provider.Refresh();
    }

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

/**
 * Gives a temporary role an `Allow` read rule on every restrictable field of an entity that
 * already has field security enabled, updating a rule the role already holds. Registers a cleanup
 * that deletes every field rule the role holds on that entity; it runs before the role's entity
 * permission and the role itself are removed, so no rule is left pointing at a deleted role.
 */
export async function GrantTemporaryFieldReads(
    ctx: IntegrationCheckContext,
    cleanups: SecurityCleanupFn[],
    entityName: string,
    roleId: string,
): Promise<void> {
    const entity = ctx.Provider.EntityByName(entityName);
    Assert(entity != null, `Entity '${entityName}' not found in provider metadata`);
    Assert(entity!.EnableFieldLevelSecurity === true, `'${entityName}' does not have field security enabled`);

    const efpTable = QuoteTable(ctx, 'EntityFieldPermission');
    const fieldTable = QuoteTable(ctx, 'EntityField');
    const safeRoleId = EscapeSQLString(roleId);
    const roleRulesOnEntity =
        `${QuoteIdent(ctx, 'RoleID')} = '${safeRoleId}' AND ${QuoteIdent(ctx, 'EntityFieldID')} IN ` +
        `(SELECT ${QuoteIdent(ctx, 'ID')} FROM ${fieldTable} WHERE ${QuoteIdent(ctx, 'EntityID')} = '${EscapeSQLString(entity!.ID)}')`;
    cleanups.push(async () => {
        await ExecDialectSQL(ctx, `DELETE FROM ${efpTable} WHERE ${roleRulesOnEntity}`);
    });

    const existingRows = await ExecDialectSQL<{ ID: string; EntityFieldID: string }>(
        ctx,
        `SELECT ${QuoteIdent(ctx, 'ID')}, ${QuoteIdent(ctx, 'EntityFieldID')} FROM ${efpTable} WHERE ${roleRulesOnEntity}`,
    );
    const existingByField = IndexByUUID(existingRows, (row) => row.EntityFieldID);
    const restrictable = entity!.Fields.filter((f) => !f.IsUnrestrictableField && !f.IsOnUnrestrictableEntity);
    for (const field of restrictable) {
        const rule = await ctx.Provider.GetEntityObject<MJEntityFieldPermissionEntity>('MJ: Entity Field Permissions', ctx.User);
        const current = existingByField.Get(field.ID);
        if (current) {
            Assert(await rule.InnerLoad(CompositeKey.FromID(current.ID)), `Failed loading the field rule on ${entityName}.${field.Name}`);
        } else {
            rule.NewRecord();
            rule.EntityFieldID = field.ID;
            rule.RoleID = roleId;
            rule.UpdateAccess = 'No Access';
            rule.CreateAccess = 'No Access';
        }
        rule.ReadAccess = 'Allow';
        Assert(await rule.Save(), `Failed allowing read on ${entityName}.${field.Name}: ${rule.LatestResult?.CompleteMessage}`);
    }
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
        try {
            await ctx.Provider.Refresh();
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
    Assert(
        postRefresh != null && postRefresh.EnableFieldLevelSecurity === true,
        `Expected EntityInfo.EnableFieldLevelSecurity === true for '${options.EntityName}' after provider.Refresh()`,
    );
}
