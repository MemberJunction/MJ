/**
 * @fileoverview Reusable cross-database (PostgreSQL + SQL Server) database-role privilege audit
 * verifying zero excess `cdp_Developer`, `cdp_Integration`, `cdp_UI`, and `PUBLIC` privileges
 * across all `SENSITIVE_RLS_ENTITY_NAMES` and adjacent owner-only / system-only tables (P4).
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
]);

/**
 * System-only entities where `cdp_UI` MUST ALSO hold zero database-level `SELECT` / DML /
 * CRUD-routine `EXECUTE` privileges.
 */
const SYSTEM_ONLY_ENTITIES: ReadonlySet<string> = new Set([
    'MJ: Notetaker Recording Shards',
    'MJ: User Connected Account Tokens',
]);

/**
 * Sensitive entities where `CanDelete = false` for `UI`, `Developer`, and `Integration`.
 */
const NO_DELETE_ENTITIES: ReadonlySet<string> = new Set([
    'MJ: AI Prompt Runs',
    'MJ: AI Agent Runs',
    'MJ: AI Agent Run Steps',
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
    roleName: 'Developer' | 'Integration',
    dbPerms: ReadonlyMap<string, RolePermissionFlags>
): RolePermissionFlags {
    if (NO_DEV_OR_INT_ACCESS_ENTITIES.has(entityName)) {
        return { CanRead: false, CanCreate: false, CanUpdate: false, CanDelete: false };
    }
    const key = `${entityName}::${roleName}`;
    const found = dbPerms.get(key);
    if (!found) {
        return { CanRead: false, CanCreate: false, CanUpdate: false, CanDelete: false };
    }
    if (NO_DELETE_ENTITIES.has(entityName)) {
        return { ...found, CanDelete: false };
    }
    return found;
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
           AND r.${q('Name')} IN ('Developer', 'Integration')`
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

    for (const entity of entities) {
        const devPerm = resolveEffectivePerm(entity.Name, 'Developer', dbPerms);
        const intPerm = resolveEffectivePerm(entity.Name, 'Integration', dbPerms);

        // 1. Base table: zero SELECT/INSERT/UPDATE/DELETE for PUBLIC, cdp_Developer, cdp_Integration
        for (const role of ['PUBLIC', 'cdp_Developer', 'cdp_Integration'] as const) {
            const privs = grantsByRoleAndObj.get(`${role}::${entity.BaseTable}`);
            if (privs && privs.size > 0) {
                violations.push(
                    `PG base table ${entity.BaseTable} (${entity.Name}): ${role} holds excess [${Array.from(privs).sort().join(', ')}]`
                );
            }
        }

        // 2. Base view: zero SELECT for PUBLIC, and zero SELECT for cdp_Developer / cdp_Integration when CanRead is false
        const pubViewPrivs = grantsByRoleAndObj.get(`PUBLIC::${entity.BaseView}`);
        if (pubViewPrivs && pubViewPrivs.size > 0) {
            violations.push(
                `PG view ${entity.BaseView} (${entity.Name}): PUBLIC holds excess [${Array.from(pubViewPrivs).sort().join(', ')}]`
            );
        }
        if (!devPerm.CanRead) {
            const devViewPrivs = grantsByRoleAndObj.get(`cdp_Developer::${entity.BaseView}`);
            if (devViewPrivs && devViewPrivs.size > 0) {
                violations.push(
                    `PG view ${entity.BaseView} (${entity.Name}): cdp_Developer holds excess [${Array.from(devViewPrivs).sort().join(', ')}]`
                );
            }
        }
        if (!intPerm.CanRead) {
            const intViewPrivs = grantsByRoleAndObj.get(`cdp_Integration::${entity.BaseView}`);
            if (intViewPrivs && intViewPrivs.size > 0) {
                violations.push(
                    `PG view ${entity.BaseView} (${entity.Name}): cdp_Integration holds excess [${Array.from(intViewPrivs).sort().join(', ')}]`
                );
            }
        }

        // 3. System-only entities: cdp_UI must also have zero privileges on base table and view
        if (SYSTEM_ONLY_ENTITIES.has(entity.Name)) {
            for (const obj of [entity.BaseTable, entity.BaseView]) {
                const uiPrivs = grantsByRoleAndObj.get(`cdp_UI::${obj}`);
                if (uiPrivs && uiPrivs.size > 0) {
                    violations.push(
                        `PG system-only ${obj} (${entity.Name}): cdp_UI holds excess [${Array.from(uiPrivs).sort().join(', ')}]`
                    );
                }
            }
        }
    }

    // 4. CRUD routine EXECUTE privileges
    const routineRows = await ExecDialectSQL<PgRoutineGrantRow>(
        ctx,
        `SELECT p.proname AS "Proname",
                has_function_privilege('cdp_Developer', p.oid, 'EXECUTE') AS "DevExec",
                has_function_privilege('cdp_Integration', p.oid, 'EXECUTE') AS "IntExec",
                has_function_privilege('cdp_UI', p.oid, 'EXECUTE') AS "UiExec",
                (p.proacl IS NULL OR EXISTS (SELECT 1 FROM unnest(p.proacl) acl WHERE acl::text LIKE '=X%')) AS "PublicExec"
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace AND n.nspname = '${EscapeSQLString(schema)}'
         WHERE p.proname IN (${sqlInList(routineNames)})`
    );

    const routineByName = new Map<string, PgRoutineGrantRow>();
    for (const r of routineRows) {
        routineByName.set(r.Proname, r);
    }

    for (const entity of entities) {
        const devPerm = resolveEffectivePerm(entity.Name, 'Developer', dbPerms);
        const intPerm = resolveEffectivePerm(entity.Name, 'Integration', dbPerms);
        const checks: ReadonlyArray<{
            name: string;
            devAllowed: boolean;
            intAllowed: boolean;
            uiDenied: boolean;
        }> = [
            {
                name: `spCreate${entity.BaseTable}`,
                devAllowed: devPerm.CanCreate,
                intAllowed: intPerm.CanCreate,
                uiDenied: SYSTEM_ONLY_ENTITIES.has(entity.Name),
            },
            {
                name: `spUpdate${entity.BaseTable}`,
                devAllowed: devPerm.CanUpdate,
                intAllowed: intPerm.CanUpdate,
                uiDenied: SYSTEM_ONLY_ENTITIES.has(entity.Name),
            },
            {
                name: `spDelete${entity.BaseTable}`,
                devAllowed: devPerm.CanDelete,
                intAllowed: intPerm.CanDelete,
                uiDenied: SYSTEM_ONLY_ENTITIES.has(entity.Name) || NO_DELETE_ENTITIES.has(entity.Name),
            },
        ];

        for (const c of checks) {
            const row = routineByName.get(c.name);
            if (!row) {
                continue;
            }
            if (row.PublicExec) {
                violations.push(`PG routine ${c.name} (${entity.Name}): PUBLIC holds EXECUTE`);
            }
            if (!c.devAllowed && row.DevExec) {
                violations.push(`PG routine ${c.name} (${entity.Name}): cdp_Developer holds excess EXECUTE`);
            }
            if (!c.intAllowed && row.IntExec) {
                violations.push(`PG routine ${c.name} (${entity.Name}): cdp_Integration holds excess EXECUTE`);
            }
            if (c.uiDenied && row.UiExec) {
                violations.push(`PG routine ${c.name} (${entity.Name}): cdp_UI holds excess EXECUTE`);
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
         JOIN sys.objects o ON o.object_id = p.major_id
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

    for (const entity of entities) {
        const devPerm = resolveEffectivePerm(entity.Name, 'Developer', dbPerms);
        const intPerm = resolveEffectivePerm(entity.Name, 'Integration', dbPerms);

        for (const role of ['public', 'cdp_developer', 'cdp_integration'] as const) {
            const tblPrivs = permsByRoleAndObj.get(`${role}::${entity.BaseTable}`);
            if (tblPrivs && tblPrivs.size > 0) {
                violations.push(
                    `SS base table ${entity.BaseTable} (${entity.Name}): ${role} holds excess [${Array.from(tblPrivs).sort().join(', ')}]`
                );
            }
        }
        if (!devPerm.CanRead) {
            const devView = permsByRoleAndObj.get(`cdp_developer::${entity.BaseView}`);
            if (devView && devView.size > 0) {
                violations.push(
                    `SS view ${entity.BaseView} (${entity.Name}): cdp_Developer holds excess [${Array.from(devView).sort().join(', ')}]`
                );
            }
        }
        if (!intPerm.CanRead) {
            const intView = permsByRoleAndObj.get(`cdp_integration::${entity.BaseView}`);
            if (intView && intView.size > 0) {
                violations.push(
                    `SS view ${entity.BaseView} (${entity.Name}): cdp_Integration holds excess [${Array.from(intView).sort().join(', ')}]`
                );
            }
        }
        if (SYSTEM_ONLY_ENTITIES.has(entity.Name)) {
            for (const obj of [entity.BaseTable, entity.BaseView, `spCreate${entity.BaseTable}`, `spUpdate${entity.BaseTable}`, `spDelete${entity.BaseTable}`]) {
                const uiPrivs = permsByRoleAndObj.get(`cdp_ui::${obj}`);
                if (uiPrivs && uiPrivs.size > 0) {
                    violations.push(
                        `SS system-only ${obj} (${entity.Name}): cdp_UI holds excess [${Array.from(uiPrivs).sort().join(', ')}]`
                    );
                }
            }
        }

        const routineChecks: ReadonlyArray<{ name: string; devAllowed: boolean; intAllowed: boolean }> = [
            { name: `spCreate${entity.BaseTable}`, devAllowed: devPerm.CanCreate, intAllowed: intPerm.CanCreate },
            { name: `spUpdate${entity.BaseTable}`, devAllowed: devPerm.CanUpdate, intAllowed: intPerm.CanUpdate },
            { name: `spDelete${entity.BaseTable}`, devAllowed: devPerm.CanDelete, intAllowed: intPerm.CanDelete },
        ];
        for (const rc of routineChecks) {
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
 * entities (P4). Runs deterministically with zero mutations on both PostgreSQL and SQL Server.
 */
export async function CheckSensitiveEntityDatabasePrivileges(ctx: IntegrationCheckContext): Promise<void> {
    const entityNames = collectAuditedEntityNames();
    const { entities, dbPerms } = await loadAuditedEntityMetadata(ctx, entityNames);

    Assert(
        entities.length === entityNames.length,
        `P4 sensitive grant audit: expected ${entityNames.length} entities in metadata, found ${entities.length} (missing: ${entityNames
            .filter((n) => !entities.some((e) => e.Name === n))
            .join(', ')})`
    );

    const violations = IsPostgresProvider(ctx)
        ? await auditPostgresPrivileges(ctx, entities, dbPerms)
        : await auditSqlServerPrivileges(ctx, entities, dbPerms);

    Assert(
        violations.length === 0,
        `P4 sensitive entity grant audit found ${violations.length} excess database privilege(s):\n- ${violations.join('\n- ')}`
    );
}
