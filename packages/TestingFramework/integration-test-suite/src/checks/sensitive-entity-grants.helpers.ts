/**
 * @fileoverview Reusable cross-database (PostgreSQL + SQL Server) database-role privilege audit
 * verifying zero excess `cdp_Developer`, `cdp_Integration`, `cdp_UI`, and `PUBLIC` privileges
 * across all `SENSITIVE_RLS_ENTITY_NAMES` and adjacent owner-only / system-only tables.
 */
import { SENSITIVE_RLS_ENTITY_NAMES } from '@memberjunction/generic-database-provider';
import { EscapeSQLString } from '@memberjunction/global';
import { Assert } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext } from '@memberjunction/testing-integration';
import { ExecDialectSQL, IsPostgresProvider } from './canon-wave2-security.fixtures';

/**
 * Additional owner-only / system-only entities audited alongside {@link SENSITIVE_RLS_ENTITY_NAMES}.
 */
export const SENSITIVE_GRANT_AUDIT_EXTRA_ENTITIES: ReadonlySet<string> = new Set([
    'MJ: Conversation Skills',
    'MJ: Communication Subscriptions',
    'MJ: AI Agent User Policies',
    'MJ: AI Agent User Policy Communication Channels',
    'MJ: AI Agent Suggestions',
]);

/**
 * Entities where `Developer` and `Integration` MUST hold zero database-level `SELECT` / DML /
 * CRUD-routine `EXECUTE` privileges (strictly owner-scoped or system-only in metadata).
 */
const NO_DEV_OR_INT_ACCESS_ENTITIES: ReadonlySet<string> = new Set([
    'MJ: Conversations',
    'MJ: Conversation Details',
    'MJ: Conversation Detail Attachments',
    'MJ: Conversation Detail Artifacts',
    'MJ: Conversation Detail Ratings',
    'MJ: Conversation Artifacts',
    'MJ: Conversation Branches',
    'MJ: Conversation Skills',
    'MJ: Comments',
    'MJ: Field Suggestions',
    'MJ: Transcripts',
    'MJ: Transcription Runs',
    'MJ: Transcript Segments',
    'MJ: Notetaker Templates',
    'MJ: Notetaker Sessions',
    'MJ: Notetaker Session Participants',
    'MJ: Notetaker Recording Shards',
    'MJ: Notetaker Notes',
    'MJ: User Connected Accounts',
    'MJ: User Connected Account Tokens',
    'MJ: User Connected Account Bindings',
    'MJ: User Work Surface Preferences',
    'MJ: Work Activities',
    'MJ: Communication Subscriptions',
    'MJ: AI Agent User Policies',
    'MJ: AI Agent User Policy Communication Channels',
    'MJ: AI Agent Suggestions',
]);

/**
 * System-only entities where `cdp_UI` MUST ALSO hold zero database-level `SELECT` / DML /
 * CRUD-routine `EXECUTE` privileges.
 */
const SYSTEM_ONLY_ENTITIES: ReadonlySet<string> = new Set([
    'MJ: Notetaker Recording Shards',
    'MJ: User Connected Account Tokens',
    'MJ: Communication Subscriptions',
    'MJ: Calendar Availability Accounts',
    'MJ: Calendar Availability Projections',
    'MJ: AI Agent Channel Rate Ledgers',
]);

/**
 * Sensitive entities where `CanDelete = false` for `UI`, `Developer`, and `Integration`.
 */
const NO_DELETE_ENTITIES: ReadonlySet<string> = new Set([
    'MJ: AI Prompt Runs',
    'MJ: AI Agent Runs',
    'MJ: AI Agent Run Steps',
]);

/**
 * Audited entities where `UI` has `CanRead = false` (and zero C/U/D) in authoritative metadata,
 * while `Developer` / `Integration` may still hold scoped/operational access.
 */
const NO_UI_READ_ENTITIES: ReadonlySet<string> = new Set([
    'MJ: Credentials',
    'MJ: Diagnostic Bundles',
    'MJ: Diagnostic Sessions',
    'MJ: Magic Link Invites',
    'MJ: O Auth Authorization States',
    'MJ: O Auth Client Registrations',
    'MJ: O Auth Tokens',
]);

/**
 * Audited entities where `UI` has `CanDelete = false` in authoritative entity metadata.
 */
const NO_UI_DELETE_ENTITIES: ReadonlySet<string> = new Set([
    'MJ: Conversation Detail Ratings',
    'MJ: Conversation Skills',
    'MJ: Comments',
    'MJ: Field Suggestions',
    'MJ: Transcription Runs',
    'MJ: Transcript Segments',
    'MJ: AI Agent User Policies',
    'MJ: AI Agent Suggestions',
    'MJ: AI Prompt Runs',
    'MJ: AI Agent Runs',
    'MJ: AI Agent Run Steps',
    'MJ: Agent Channels',
    'MJ: Agent Channel Participants',
    'MJ: Action Execution Logs',
    'MJ: AI Agent Requests',
    'MJ: AI Agent Session Bridge Participants',
    'MJ: AI Agent Session Channels',
    'MJ: AI Agent Sessions',
    'MJ: API Keys',
    'MJ: Artifact Renditions',
    'MJ: Artifact Versions',
    'MJ: Artifact Version Attributes',
    'MJ: Audit Logs',
    'MJ: Communication Logs',
    'MJ: Communication Runs',
    'MJ: Conversation Compaction Runs',
    'MJ: File Entity Record Links',
    'MJ: Files',
    'MJ: Identity Claims',
    'MJ: MCP Tool Execution Logs',
    'MJ: Record Artifacts',
    'MJ: Search Execution Logs',
    'MJ: User Notifications',
    'MJ: User Record Logs',
    'MJ: User View Run Details',
    'MJ: User View Runs',
]);

/**
 * Audited entities where `UI` has `CanCreate = false` in authoritative entity metadata.
 */
const NO_UI_CREATE_ENTITIES: ReadonlySet<string> = new Set([
    'MJ: Transcript Segments',
    'MJ: Work Activities',
    'MJ: Action Execution Logs',
    'MJ: AI Agent Session Bridge Participants',
    'MJ: API Keys',
    'MJ: Artifact Renditions',
    'MJ: Communication Logs',
    'MJ: Communication Runs',
    'MJ: Conversation Compaction Runs',
    'MJ: File Entity Record Links',
    'MJ: Files',
    'MJ: Identity Claims',
    'MJ: MCP Tool Execution Logs',
    'MJ: Record Artifacts',
    'MJ: User Routine Runs',
    'MJ: User View Run Details',
]);

/**
 * Audited entities where `UI` has `CanUpdate = false` in authoritative entity metadata.
 */
const NO_UI_UPDATE_ENTITIES: ReadonlySet<string> = new Set([
    'MJ: Action Execution Logs',
    'MJ: AI Agent Session Bridge Participants',
    'MJ: API Keys',
    'MJ: Artifact Renditions',
    'MJ: Audit Logs',
    'MJ: Communication Logs',
    'MJ: Communication Runs',
    'MJ: Conversation Compaction Runs',
    'MJ: File Entity Record Links',
    'MJ: Files',
    'MJ: Identity Claims',
    'MJ: MCP Tool Execution Logs',
    'MJ: Record Artifacts',
    'MJ: Search Execution Logs',
    'MJ: User Routine Runs',
    'MJ: User View Run Details',
    'MJ: User View Runs',
]);

interface AuditedEntityMeta {
    readonly Name: string;
    readonly BaseTable: string;
    readonly BaseView: string;
}

interface RolePermissionFlags {
    readonly CanRead: boolean;
    readonly CanCreate: boolean;
    readonly CanUpdate: boolean;
    readonly CanDelete: boolean;
}

interface PgTableGrantRow {
    readonly Grantee: string;
    readonly TableName: string;
    readonly PrivilegeType: string;
}

interface PgRoutineGrantRow {
    readonly Proname: string;
    readonly Signature: string;
    readonly DevExec: boolean;
    readonly IntExec: boolean;
    readonly UiExec: boolean;
    readonly PublicExec: boolean;
}

interface EntityPermRow {
    readonly EntityName: string;
    readonly RoleName: string;
    readonly CanRead: boolean | number;
    readonly CanCreate: boolean | number;
    readonly CanUpdate: boolean | number;
    readonly CanDelete: boolean | number;
}

interface SqlServerPermRow {
    readonly PrincipalName: string;
    readonly ObjectName: string;
    readonly PermissionName: string;
}

const ZERO_PERMS: RolePermissionFlags = {
    CanRead: false,
    CanCreate: false,
    CanUpdate: false,
    CanDelete: false,
};

function collectAuditedEntityNames(): string[] {
    const names = new Set<string>(SENSITIVE_RLS_ENTITY_NAMES);
    for (const extra of SENSITIVE_GRANT_AUDIT_EXTRA_ENTITIES) {
        names.add(extra);
    }
    return Array.from(names).sort();
}

function toBool(v: boolean | number | null | undefined): boolean {
    return v === true || v === 1;
}

function sqlInList(values: readonly string[]): string {
    return values.map((v) => `'${EscapeSQLString(v)}'`).join(', ');
}

function resolveEffectivePerm(
    entityName: string,
    roleName: 'UI' | 'Developer' | 'Integration',
    dbPerms: ReadonlyMap<string, RolePermissionFlags>
): RolePermissionFlags {
    if (SYSTEM_ONLY_ENTITIES.has(entityName)) {
        return ZERO_PERMS;
    }
    if (roleName === 'UI') {
        if (NO_UI_READ_ENTITIES.has(entityName)) {
            return ZERO_PERMS;
        }
        // Authoritative UI flags match metadata/entity-permissions/ (migrations seed UI=R---
        // before mj sync push, so deriving UI from the authoritative sets ensures WS4 works
        // identically on both freshly-migrated and post-sync databases).
        return {
            CanRead: true,
            CanCreate: !NO_UI_CREATE_ENTITIES.has(entityName),
            CanUpdate: !NO_UI_UPDATE_ENTITIES.has(entityName),
            CanDelete: !NO_UI_DELETE_ENTITIES.has(entityName),
        };
    }
    if (NO_DEV_OR_INT_ACCESS_ENTITIES.has(entityName)) {
        return ZERO_PERMS;
    }
    const found = dbPerms.get(`${entityName}::${roleName}`);
    if (!found) {
        return ZERO_PERMS;
    }
    return NO_DELETE_ENTITIES.has(entityName) ? { ...found, CanDelete: false } : found;
}

function allowedTablePrivileges(perm: RolePermissionFlags): Set<string> {
    const allowed = new Set<string>();
    if (perm.CanRead) allowed.add('SELECT');
    if (perm.CanCreate) allowed.add('INSERT');
    if (perm.CanUpdate) allowed.add('UPDATE');
    if (perm.CanDelete) allowed.add('DELETE');
    return allowed;
}

function findExcessPrivileges(
    held: ReadonlySet<string> | undefined,
    allowed: ReadonlySet<string>
): string[] {
    if (!held || held.size === 0) {
        return [];
    }
    const excess: string[] = [];
    for (const priv of held) {
        if (!allowed.has(priv)) {
            excess.push(priv);
        }
    }
    return excess.sort();
}

async function loadAuditedEntityMetadata(
    ctx: IntegrationCheckContext,
    entityNames: readonly string[]
): Promise<{
    entities: AuditedEntityMeta[];
    dbPerms: Map<string, RolePermissionFlags>;
}> {
    const schema = ctx.Schema || '__mj';
    const isPg = IsPostgresProvider(ctx);
    const tblEntity = isPg ? `"${schema}"."Entity"` : `[${schema}].[Entity]`;
    const tblEp = isPg ? `"${schema}"."EntityPermission"` : `[${schema}].[EntityPermission]`;
    const tblRole = isPg ? `"${schema}"."Role"` : `[${schema}].[Role]`;
    const q = (col: string): string => (isPg ? `"${col}"` : `[${col}]`);

    const entities = await ExecDialectSQL<AuditedEntityMeta>(
        ctx,
        `SELECT ${q('Name')} AS ${q('Name')}, ${q('BaseTable')} AS ${q('BaseTable')}, ${q('BaseView')} AS ${q('BaseView')}
         FROM ${tblEntity}
         WHERE ${q('Name')} IN (${sqlInList(entityNames)})
         ORDER BY ${q('Name')}`
    );

    const permRows = await ExecDialectSQL<EntityPermRow>(
        ctx,
        `SELECT e.${q('Name')} AS ${q('EntityName')},
                r.${q('Name')} AS ${q('RoleName')},
                ep.${q('CanRead')} AS ${q('CanRead')},
                ep.${q('CanCreate')} AS ${q('CanCreate')},
                ep.${q('CanUpdate')} AS ${q('CanUpdate')},
                ep.${q('CanDelete')} AS ${q('CanDelete')}
         FROM ${tblEntity} e
         JOIN ${tblEp} ep ON ep.${q('EntityID')} = e.${q('ID')} AND ep.${q('Type')} = 'Allow'
         JOIN ${tblRole} r ON r.${q('ID')} = ep.${q('RoleID')}
         WHERE e.${q('Name')} IN (${sqlInList(entityNames)})
           AND r.${q('Name')} IN ('UI', 'Developer', 'Integration')`
    );

    const dbPerms = new Map<string, RolePermissionFlags>();
    for (const row of permRows) {
        dbPerms.set(`${row.EntityName}::${row.RoleName}`, {
            CanRead: toBool(row.CanRead),
            CanCreate: toBool(row.CanCreate),
            CanUpdate: toBool(row.CanUpdate),
            CanDelete: toBool(row.CanDelete),
        });
    }
    return { entities, dbPerms };
}

async function auditPostgresPrivileges(
    ctx: IntegrationCheckContext,
    entities: readonly AuditedEntityMeta[],
    dbPerms: ReadonlyMap<string, RolePermissionFlags>
): Promise<string[]> {
    const schema = ctx.Schema || '__mj';
    const violations: string[] = [];
    const objectNames = entities.flatMap((e) => [e.BaseTable, e.BaseView]);
    const routineNames = entities.flatMap((e) => [
        `spCreate${e.BaseTable}`,
        `spUpdate${e.BaseTable}`,
        `spDelete${e.BaseTable}`,
    ]);

    const grantRows = await ExecDialectSQL<PgTableGrantRow>(
        ctx,
        `SELECT grantee AS "Grantee", table_name AS "TableName", privilege_type AS "PrivilegeType"
         FROM information_schema.role_table_grants
         WHERE table_schema = '${EscapeSQLString(schema)}'
           AND table_name IN (${sqlInList(objectNames)})
           AND grantee IN ('cdp_Developer', 'cdp_Integration', 'cdp_UI', 'PUBLIC')`
    );

    const grantsByRoleAndObj = new Map<string, Set<string>>();
    for (const row of grantRows) {
        const key = `${row.Grantee}::${row.TableName}`;
        let set = grantsByRoleAndObj.get(key);
        if (!set) {
            set = new Set<string>();
            grantsByRoleAndObj.set(key, set);
        }
        set.add(row.PrivilegeType.toUpperCase());
    }

    const emptyAllowed = new Set<string>();
    const selectOnlyAllowed = new Set<string>(['SELECT']);

    for (const entity of entities) {
        const uiPerm = resolveEffectivePerm(entity.Name, 'UI', dbPerms);
        const devPerm = resolveEffectivePerm(entity.Name, 'Developer', dbPerms);
        const intPerm = resolveEffectivePerm(entity.Name, 'Integration', dbPerms);

        // 1. Base table: zero privileges for PUBLIC; for cdp_UI, cdp_Developer, and
        // cdp_Integration, base-table privileges must align strictly to EntityPermission
        // (PostgreSQL SECURITY INVOKER views and CRUD functions rely on matching base-table
        // privileges for roles that hold EntityPermission grants).
        const pubTableExcess = findExcessPrivileges(grantsByRoleAndObj.get(`PUBLIC::${entity.BaseTable}`), emptyAllowed);
        if (pubTableExcess.length > 0) {
            violations.push(
                `PG base table ${entity.BaseTable} (${entity.Name}): PUBLIC holds excess [${pubTableExcess.join(', ')}]`
            );
        }

        const roleTableChecks: ReadonlyArray<{ role: 'cdp_UI' | 'cdp_Developer' | 'cdp_Integration'; perm: RolePermissionFlags }> = [
            { role: 'cdp_UI', perm: uiPerm },
            { role: 'cdp_Developer', perm: devPerm },
            { role: 'cdp_Integration', perm: intPerm },
        ];
        for (const { role, perm } of roleTableChecks) {
            const excess = findExcessPrivileges(
                grantsByRoleAndObj.get(`${role}::${entity.BaseTable}`),
                allowedTablePrivileges(perm)
            );
            if (excess.length > 0) {
                violations.push(
                    `PG base table ${entity.BaseTable} (${entity.Name}): ${role} holds excess [${excess.join(', ')}]`
                );
            }
        }

        // 2. Base view: zero privileges for PUBLIC; SELECT only where CanRead is true for cdp_UI /
        // cdp_Developer / cdp_Integration (never write DML on views).
        const pubViewExcess = findExcessPrivileges(grantsByRoleAndObj.get(`PUBLIC::${entity.BaseView}`), emptyAllowed);
        if (pubViewExcess.length > 0) {
            violations.push(
                `PG view ${entity.BaseView} (${entity.Name}): PUBLIC holds excess [${pubViewExcess.join(', ')}]`
            );
        }
        for (const { role, perm } of roleTableChecks) {
            const excess = findExcessPrivileges(
                grantsByRoleAndObj.get(`${role}::${entity.BaseView}`),
                perm.CanRead ? selectOnlyAllowed : emptyAllowed
            );
            if (excess.length > 0) {
                violations.push(
                    `PG view ${entity.BaseView} (${entity.Name}): ${role} holds excess [${excess.join(', ')}]`
                );
            }
        }
    }

    // 3. CRUD routine EXECUTE privileges (group all signatures per proname so overloads are audited)
    const routineRows = await ExecDialectSQL<PgRoutineGrantRow>(
        ctx,
        `SELECT p.proname AS "Proname",
                p.oid::regprocedure::text AS "Signature",
                has_function_privilege('cdp_Developer', p.oid, 'EXECUTE') AS "DevExec",
                has_function_privilege('cdp_Integration', p.oid, 'EXECUTE') AS "IntExec",
                has_function_privilege('cdp_UI', p.oid, 'EXECUTE') AS "UiExec",
                (p.proacl IS NULL OR EXISTS (SELECT 1 FROM unnest(p.proacl) acl WHERE acl::text LIKE '=X%')) AS "PublicExec"
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace AND n.nspname = '${EscapeSQLString(schema)}'
         WHERE p.proname IN (${sqlInList(routineNames)})`
    );

    const routinesByName = new Map<string, PgRoutineGrantRow[]>();
    for (const r of routineRows) {
        let list = routinesByName.get(r.Proname);
        if (!list) {
            list = [];
            routinesByName.set(r.Proname, list);
        }
        list.push(r);
    }

    for (const entity of entities) {
        const uiPerm = resolveEffectivePerm(entity.Name, 'UI', dbPerms);
        const devPerm = resolveEffectivePerm(entity.Name, 'Developer', dbPerms);
        const intPerm = resolveEffectivePerm(entity.Name, 'Integration', dbPerms);
        const checks: ReadonlyArray<{
            name: string;
            uiAllowed: boolean;
            devAllowed: boolean;
            intAllowed: boolean;
        }> = [
            {
                name: `spCreate${entity.BaseTable}`,
                uiAllowed: uiPerm.CanCreate,
                devAllowed: devPerm.CanCreate,
                intAllowed: intPerm.CanCreate,
            },
            {
                name: `spUpdate${entity.BaseTable}`,
                uiAllowed: uiPerm.CanUpdate,
                devAllowed: devPerm.CanUpdate,
                intAllowed: intPerm.CanUpdate,
            },
            {
                name: `spDelete${entity.BaseTable}`,
                uiAllowed: uiPerm.CanDelete,
                devAllowed: devPerm.CanDelete,
                intAllowed: intPerm.CanDelete,
            },
        ];

        for (const c of checks) {
            const rows = routinesByName.get(c.name);
            if (!rows || rows.length === 0) {
                continue;
            }
            for (const row of rows) {
                if (row.PublicExec) {
                    violations.push(`PG routine ${row.Signature} (${entity.Name}): PUBLIC holds EXECUTE`);
                }
                if (!c.devAllowed && row.DevExec) {
                    violations.push(`PG routine ${row.Signature} (${entity.Name}): cdp_Developer holds excess EXECUTE`);
                }
                if (!c.intAllowed && row.IntExec) {
                    violations.push(`PG routine ${row.Signature} (${entity.Name}): cdp_Integration holds excess EXECUTE`);
                }
                if (!c.uiAllowed && row.UiExec) {
                    violations.push(`PG routine ${row.Signature} (${entity.Name}): cdp_UI holds excess EXECUTE`);
                }
            }
        }
    }

    return violations;
}

async function auditSqlServerPrivileges(
    ctx: IntegrationCheckContext,
    entities: readonly AuditedEntityMeta[],
    dbPerms: ReadonlyMap<string, RolePermissionFlags>
): Promise<string[]> {
    const schema = ctx.Schema || '__mj';
    const violations: string[] = [];
    const allObjects = entities.flatMap((e) => [
        e.BaseTable,
        e.BaseView,
        `spCreate${e.BaseTable}`,
        `spUpdate${e.BaseTable}`,
        `spDelete${e.BaseTable}`,
    ]);

    const permRows = await ExecDialectSQL<SqlServerPermRow>(
        ctx,
        `SELECT dp.name AS [PrincipalName],
                o.name AS [ObjectName],
                p.permission_name AS [PermissionName]
         FROM sys.database_permissions p
         JOIN sys.objects o ON o.object_id = p.major_id AND p.class = 1
         JOIN sys.schemas s ON s.schema_id = o.schema_id
         JOIN sys.database_principals dp ON dp.principal_id = p.grantee_principal_id
         WHERE s.name = '${EscapeSQLString(schema)}'
           AND p.state IN ('G', 'W')
           AND dp.name IN ('cdp_Developer', 'cdp_Integration', 'cdp_UI', 'public')
           AND o.name IN (${sqlInList(allObjects)})`
    );

    const permsByRoleAndObj = new Map<string, Set<string>>();
    for (const row of permRows) {
        const key = `${row.PrincipalName.toLowerCase()}::${row.ObjectName}`;
        let set = permsByRoleAndObj.get(key);
        if (!set) {
            set = new Set<string>();
            permsByRoleAndObj.set(key, set);
        }
        set.add(row.PermissionName.toUpperCase());
    }

    const emptyAllowed = new Set<string>();
    const selectOnlyAllowed = new Set<string>(['SELECT']);

    for (const entity of entities) {
        const uiPerm = resolveEffectivePerm(entity.Name, 'UI', dbPerms);
        const devPerm = resolveEffectivePerm(entity.Name, 'Developer', dbPerms);
        const intPerm = resolveEffectivePerm(entity.Name, 'Integration', dbPerms);

        // SQL Server views and sprocs use ownership chaining, so PUBLIC / cdp_Developer /
        // cdp_Integration must never hold direct base-table privileges beyond metadata (and zero
        // for PUBLIC); check exact alignment against EntityPermission.
        const pubTblExcess = findExcessPrivileges(permsByRoleAndObj.get(`public::${entity.BaseTable}`), emptyAllowed);
        if (pubTblExcess.length > 0) {
            violations.push(
                `SS base table ${entity.BaseTable} (${entity.Name}): public holds excess [${pubTblExcess.join(', ')}]`
            );
        }
        const ssRoleChecks: ReadonlyArray<{ key: 'cdp_ui' | 'cdp_developer' | 'cdp_integration'; label: string; perm: RolePermissionFlags }> = [
            { key: 'cdp_ui', label: 'cdp_UI', perm: uiPerm },
            { key: 'cdp_developer', label: 'cdp_Developer', perm: devPerm },
            { key: 'cdp_integration', label: 'cdp_Integration', perm: intPerm },
        ];
        for (const { key, label, perm } of ssRoleChecks) {
            const tblExcess = findExcessPrivileges(
                permsByRoleAndObj.get(`${key}::${entity.BaseTable}`),
                allowedTablePrivileges(perm)
            );
            if (tblExcess.length > 0) {
                violations.push(
                    `SS base table ${entity.BaseTable} (${entity.Name}): ${label} holds excess [${tblExcess.join(', ')}]`
                );
            }
            const viewExcess = findExcessPrivileges(
                permsByRoleAndObj.get(`${key}::${entity.BaseView}`),
                perm.CanRead ? selectOnlyAllowed : emptyAllowed
            );
            if (viewExcess.length > 0) {
                violations.push(
                    `SS view ${entity.BaseView} (${entity.Name}): ${label} holds excess [${viewExcess.join(', ')}]`
                );
            }
        }
        const pubViewExcess = findExcessPrivileges(permsByRoleAndObj.get(`public::${entity.BaseView}`), emptyAllowed);
        if (pubViewExcess.length > 0) {
            violations.push(
                `SS view ${entity.BaseView} (${entity.Name}): public holds excess [${pubViewExcess.join(', ')}]`
            );
        }

        const routineChecks: ReadonlyArray<{
            name: string;
            uiAllowed: boolean;
            devAllowed: boolean;
            intAllowed: boolean;
        }> = [
            { name: `spCreate${entity.BaseTable}`, uiAllowed: uiPerm.CanCreate, devAllowed: devPerm.CanCreate, intAllowed: intPerm.CanCreate },
            { name: `spUpdate${entity.BaseTable}`, uiAllowed: uiPerm.CanUpdate, devAllowed: devPerm.CanUpdate, intAllowed: intPerm.CanUpdate },
            { name: `spDelete${entity.BaseTable}`, uiAllowed: uiPerm.CanDelete, devAllowed: devPerm.CanDelete, intAllowed: intPerm.CanDelete },
        ];
        for (const rc of routineChecks) {
            if (permsByRoleAndObj.get(`public::${rc.name}`)?.has('EXECUTE')) {
                violations.push(`SS routine ${rc.name} (${entity.Name}): public holds EXECUTE`);
            }
            if (!rc.uiAllowed && permsByRoleAndObj.get(`cdp_ui::${rc.name}`)?.has('EXECUTE')) {
                violations.push(`SS routine ${rc.name} (${entity.Name}): cdp_UI holds excess EXECUTE`);
            }
            if (!rc.devAllowed && permsByRoleAndObj.get(`cdp_developer::${rc.name}`)?.has('EXECUTE')) {
                violations.push(`SS routine ${rc.name} (${entity.Name}): cdp_Developer holds excess EXECUTE`);
            }
            if (!rc.intAllowed && permsByRoleAndObj.get(`cdp_integration::${rc.name}`)?.has('EXECUTE')) {
                violations.push(`SS routine ${rc.name} (${entity.Name}): cdp_Integration holds excess EXECUTE`);
            }
        }
    }

    return violations;
}

/**
 * Verifies zero excess `cdp_Developer`, `cdp_Integration`, `cdp_UI`, and `PUBLIC` database
 * privileges across every entity in {@link SENSITIVE_RLS_ENTITY_NAMES} plus adjacent owner-only
 * and system-only entities. Runs deterministically with zero mutations on both PostgreSQL and SQL Server.
 */
export async function CheckSensitiveEntityDatabasePrivileges(ctx: IntegrationCheckContext): Promise<void> {
    const entityNames = collectAuditedEntityNames();
    const { entities, dbPerms } = await loadAuditedEntityMetadata(ctx, entityNames);

    Assert(
        entities.length === entityNames.length,
        `Sensitive grant audit: expected ${entityNames.length} entities in metadata, found ${entities.length} (missing: ${entityNames
            .filter((n) => !entities.some((e) => e.Name === n))
            .join(', ')})`
    );

    const violations = IsPostgresProvider(ctx)
        ? await auditPostgresPrivileges(ctx, entities, dbPerms)
        : await auditSqlServerPrivileges(ctx, entities, dbPerms);

    Assert(
        violations.length === 0,
        `Sensitive entity grant audit found ${violations.length} excess database privilege(s):\n- ${violations.join('\n- ')}`
    );
}
