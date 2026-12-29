/**
 * Permanent Tier 1 structural performance regression guards for PostgreSQL RLS DDL generation.
 *
 * Mirrors the SQL Server structural guards by compiling the real committed production RLS filter
 * metadata (`metadata/row-level-security-filters/*.json` + `metadata/entity-permissions/*.json`)
 * through `PostgreSQLRLSEnforcementDriver` with zero database dependencies. Enforces:
 * 1. Zero MSTVF / `vwUserEffectivePrincipals` references (must read materialized `UserEffectivePrincipal`).
 * 2. All 14 hot sensitive entities enforce natively (`ENABLE` + `FORCE ROW LEVEL SECURITY`) with
 *    SPI-cached `LANGUAGE plpgsql STABLE SECURITY DEFINER` helpers on ACL-substrate entities.
 * 3. Imperative PL/pgSQL `IF`-ladder short-circuit ordering: bypass check before helper call,
 *    user-present guard first, exempt roles `RETURN TRUE` before filtered role branches, and cheap
 *    scalar owner checks `RETURN TRUE` before cold `RecordAccessGrant` / subquery `IF` blocks.
 * 4. Required RLS index selectivity ratchet (`TargetLogID` before `StepType`, high-selectivity
 *    FK/UUID columns before low-selectivity flags/discriminators).
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { EntityInfo, EntityPermissionInfo, RowLevelSecurityFilterInfo } from '@memberjunction/core';
import {
    BuildRLSFilterCatalogFromMetadata,
    CompileRLSEntityEnforcementRules,
    GenerateEntityRLSEnforcementPlan,
    type RLSEntityDDLPlan,
    type RLSEntityEnforcementRules,
} from '@memberjunction/generic-database-provider';
import { PostgreSQLRLSEnforcementDriver, RLS_HELPER_FUNCTION_COST } from '../rlsEnforcementDriver.js';

const HOT_SENSITIVE_ENTITY_NAMES: readonly string[] = [
    'MJ: Conversations',
    'MJ: Conversation Details',
    'MJ: Conversation Detail Artifacts',
    'MJ: Conversation Detail Ratings',
    'MJ: Files',
    'MJ: Artifacts',
    'MJ: Artifact Versions',
    'MJ: Record Artifacts',
    'MJ: AI Agent Runs',
    'MJ: AI Agent Run Steps',
    'MJ: AI Prompt Runs',
    'MJ: Comments',
    'MJ: Field Suggestions',
    'MJ: Collections',
];

/** Hot entities whose Read filter has BOTH a cheap scalar owner fast path AND cold RecordAccessGrant subqueries. */
const OWNER_FAST_PATH_BEFORE_GRANT_ENTITIES: readonly string[] = [
    'MJ: Conversations',
    'MJ: Artifacts',
    'MJ: Comments',
    'MJ: Field Suggestions',
];

const WELL_KNOWN_ROLE_IDS: Readonly<Record<string, string>> = {
    UI: 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E',
    Developer: 'DEAFCCEC-6A37-EF11-86D4-000D3A4E707E',
    Integration: 'DFAFCCEC-6A37-EF11-86D4-000D3A4E707E',
    System: 'D372EE5D-E56D-472C-B2E7-3D26B81548C1',
    'Widget Guest': '4B790B85-FEBA-4AA2-ACE4-E4A70EB9C292',
    'Feedback Reviewer': '7F1C4E92-5A8B-4D31-9C24-E6A8F1D203B1',
    'Support & Compliance': '9B3E6D14-2F7C-4A85-B1D9-4C7E2A915F02',
};

const HIGH_SELECTIVITY_KEY_COLUMNS = new Set<string>([
    'targetlogid',
    'conversationid',
    'conversationdetailid',
    'agentrunid',
    'artifactid',
    'artifactversionid',
    'entityid',
    'recorduuid',
    'fileid',
    'userid',
    'owneruserid',
    'collectionid',
    'linkedentityid',
    'linkedrecorduuid',
    'delegateentityid',
    'delegaterecorduuid',
]);

const LOW_SELECTIVITY_FLAG_COLUMNS = new Set<string>([
    'canread',
    'canupdate',
    'candelete',
    'canshare',
    'canview',
    'canrun',
    'canedit',
    'caninstantiate',
    'isactive',
    'isarchived',
    'ispinned',
    'isresolved',
    'inherituphierarchy',
    'propagatestolinked',
    'viahierarchy',
    'maxvisibilitytier',
    '__mj_deletedat',
    'expiresat',
    'depth',
]);

const LOW_SELECTIVITY_DISCRIMINATOR_COLUMNS = new Set<string>([
    'steptype',
    'status',
    'type',
    'direction',
    'principaltype',
    'anchortype',
    'permissionlevel',
]);

interface SnapshotEntityRecord {
    readonly ID: string;
    readonly Name: string;
    readonly SchemaName?: string;
    readonly BaseTable: string;
    readonly BaseView?: string;
    readonly Fields: ReadonlyArray<readonly [string, string, number, number, number]>;
}

interface RawMetadataRecord {
    readonly primaryKey?: { readonly ID?: string };
    readonly fields?: Record<string, unknown>;
}

interface CompiledPGEntityBundle {
    readonly Entity: EntityInfo;
    readonly Rules: RLSEntityEnforcementRules;
    readonly Plan: RLSEntityDDLPlan;
}

function findRepoRoot(): string {
    let dir = process.cwd();
    for (let i = 0; i < 12; i++) {
        if (
            fs.existsSync(path.join(dir, 'metadata/row-level-security-filters/core-rls-snapshot.mjs')) &&
            fs.existsSync(path.join(dir, 'metadata/entity-permissions'))
        ) {
            return dir;
        }
        const parent = path.dirname(dir);
        if (parent === dir) {
            break;
        }
        dir = parent;
    }
    throw new Error(`Could not locate MJ repo root from ${process.cwd()}`);
}

function readJsonRecords(filePath: string): RawMetadataRecord[] {
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    return (Array.isArray(parsed) ? parsed : [parsed]) as RawMetadataRecord[];
}

function buildFieldStub(name: string, type: string, isPk = false, isVirt = false, isComp = false): Record<string, unknown> {
    return {
        Name: name,
        Type: type,
        IsPrimaryKey: isPk,
        IsVirtual: isVirt,
        IsComputed: isComp,
    };
}

function supplementEntityFields(tableName: string, fields: Array<Record<string, unknown>>): void {
    const addIfMissing = (name: string, type: string): void => {
        if (!fields.some(f => String(f['Name']).toLowerCase() === name.toLowerCase())) {
            fields.push(buildFieldStub(name, type));
        }
    };
    if (tableName === 'Conversation') addIfMissing('LinkedRecordUUID', 'uniqueidentifier');
    if (tableName === 'Artifact') addIfMissing('DelegateRecordUUID', 'uniqueidentifier');
    if (tableName === 'RecordArtifact') addIfMissing('RecordUUID', 'uniqueidentifier');
    if (tableName === 'FileEntityRecordLink') addIfMissing('RecordUUID', 'uniqueidentifier');
    if (tableName === 'CollectionArtifact') addIfMissing('ArtifactID', 'uniqueidentifier');
}

function ensureCatalogEntity(
    entities: EntityInfo[],
    id: string,
    name: string,
    baseTable: string,
    cols: ReadonlyArray<readonly [string, string]>
): void {
    if (entities.some(e => e.BaseTable.toLowerCase() === baseTable.toLowerCase())) {
        return;
    }
    const entity = new EntityInfo({
        ID: id,
        Name: name,
        SchemaName: '__mj',
        BaseTable: baseTable,
        BaseView: `vw${baseTable}s`,
    });
    Object.defineProperty(entity, 'Fields', {
        value: cols.map(([colName, colType]) => buildFieldStub(colName, colType, colName === 'ID')),
        configurable: true,
    });
    entities.push(entity);
}

function buildProductionEntityCatalog(snapshot: readonly SnapshotEntityRecord[]): EntityInfo[] {
    const entities = snapshot.map(rec => {
        const parentId =
            rec.BaseTable === 'Comment'
                ? '13248F34-2837-EF11-86D4-6045BDEE16E6'
                : rec.BaseTable === 'FieldSuggestion'
                  ? 'B46E1990-487D-45D6-B91E-A77D58ED0229'
                  : null;
        const entity = new EntityInfo({
            ID: rec.ID,
            Name: rec.Name,
            SchemaName: rec.SchemaName ?? '__mj',
            BaseTable: rec.BaseTable,
            BaseView: rec.BaseView ?? `vw${rec.BaseTable}s`,
            ParentID: parentId,
        });
        const fields = rec.Fields.map(([colName, colType, isPk, isVirt, isComp]) =>
            buildFieldStub(colName, colType, Boolean(isPk), Boolean(isVirt), Boolean(isComp))
        );
        supplementEntityFields(rec.BaseTable, fields);
        Object.defineProperty(entity, 'Fields', { value: fields, configurable: true });
        return entity;
    });

    ensureCatalogEntity(entities, '00000000-0000-4000-8000-000000000001', 'MJ: Entities', 'Entity', [
        ['ID', 'uniqueidentifier'],
        ['Name', 'nvarchar'],
        ['RecordAccessModel', 'nvarchar'],
    ]);
    ensureCatalogEntity(entities, '00000000-0000-4000-8000-000000000002', 'MJ: Entity Permissions', 'EntityPermission', [
        ['ID', 'uniqueidentifier'],
        ['EntityID', 'uniqueidentifier'],
        ['RoleID', 'uniqueidentifier'],
        ['CanRead', 'bit'],
        ['CanCreate', 'bit'],
        ['CanUpdate', 'bit'],
        ['CanDelete', 'bit'],
        ['ReadRLSFilterID', 'uniqueidentifier'],
        ['CreateRLSFilterID', 'uniqueidentifier'],
        ['UpdateRLSFilterID', 'uniqueidentifier'],
        ['DeleteRLSFilterID', 'uniqueidentifier'],
    ]);
    ensureCatalogEntity(entities, '00000000-0000-4000-8000-000000000003', 'MJ: Record Access Grants', 'RecordAccessGrant', [
        ['ID', 'uniqueidentifier'],
        ['EntityID', 'uniqueidentifier'],
        ['RecordUUID', 'uniqueidentifier'],
        ['RecordKey', 'nvarchar'],
        ['PrincipalType', 'nvarchar'],
        ['PrincipalID', 'uniqueidentifier'],
        ['CanRead', 'bit'],
        ['CanUpdate', 'bit'],
        ['CanDelete', 'bit'],
        ['CanShare', 'bit'],
        ['InheritUpHierarchy', 'bit'],
        ['MaxVisibilityTier', 'int'],
        ['ExpiresAt', 'datetimeoffset'],
        ['SourceKind', 'nvarchar'],
        ['PropagatesToLinked', 'bit'],
    ]);
    ensureCatalogEntity(entities, '00000000-0000-4000-8000-000000000004', 'MJ: Record Hierarchy Closures', 'RecordHierarchyClosure', [
        ['ID', 'uniqueidentifier'],
        ['EntityID', 'uniqueidentifier'],
        ['AncestorUUID', 'uniqueidentifier'],
        ['DescendantUUID', 'uniqueidentifier'],
        ['InheritanceScope', 'nvarchar'],
        ['Depth', 'int'],
    ]);
    ensureCatalogEntity(entities, '00000000-0000-4000-8000-000000000005', 'MJ: User Effective Principals', 'UserEffectivePrincipal', [
        ['UserID', 'uniqueidentifier'],
        ['PrincipalType', 'nvarchar'],
        ['PrincipalID', 'uniqueidentifier'],
        ['MaxVisibilityTier', 'int'],
        ['ViaHierarchy', 'bit'],
        ['ExpiresAt', 'datetimeoffset'],
    ]);
    ensureCatalogEntity(entities, '00000000-0000-4000-8000-000000000006', 'MJ: Roles', 'Role', [
        ['ID', 'uniqueidentifier'],
        ['Name', 'nvarchar'],
    ]);
    ensureCatalogEntity(entities, '00000000-0000-4000-8000-000000000007', 'MJ: Users', 'User', [
        ['ID', 'uniqueidentifier'],
        ['Type', 'nvarchar'],
        ['IsActive', 'bit'],
        ['Email', 'nvarchar'],
    ]);
    ensureCatalogEntity(entities, '00000000-0000-4000-8000-000000000008', 'MJ: User Roles', 'UserRole', [
        ['ID', 'uniqueidentifier'],
        ['UserID', 'uniqueidentifier'],
        ['RoleID', 'uniqueidentifier'],
    ]);
    ensureCatalogEntity(entities, '00000000-0000-4000-8000-000000000009', 'MJ: ML Model Scoring Bindings', 'MLModelScoringBinding', [
        ['ID', 'uniqueidentifier'],
        ['MLModelID', 'uniqueidentifier'],
        ['RecordProcessID', 'uniqueidentifier'],
        ['EntityID', 'uniqueidentifier'],
    ]);
    ensureCatalogEntity(entities, '00000000-0000-4000-8000-00000000000a', 'MJ: ML Scoring Runs', 'MLScoringRun', [
        ['ID', 'uniqueidentifier'],
        ['MLModelID', 'uniqueidentifier'],
        ['MLModelScoringBindingID', 'uniqueidentifier'],
    ]);
    ensureCatalogEntity(entities, 'D2A67D87-F495-43E3-A91B-5A46E5553C31', 'MJ: Meetings', 'Meeting', [
        ['ID', 'uniqueidentifier'],
        ['HostUserID', 'uniqueidentifier'],
    ]);
    ensureCatalogEntity(entities, 'DB511323-5673-45F9-A47F-5A4604FB19B0', 'MJ: Meeting Participants', 'MeetingParticipant', [
        ['ID', 'uniqueidentifier'],
        ['MeetingID', 'uniqueidentifier'],
        ['UserID', 'uniqueidentifier'],
        ['BannedAt', 'datetimeoffset'],
    ]);
    ensureCatalogEntity(entities, '32B37498-8C27-4240-A557-C046AF0F91C1', 'MJ: Meeting Recording Segments', 'MeetingRecordingSegment', [
        ['ID', 'uniqueidentifier'],
        ['MeetingID', 'uniqueidentifier'],
        ['FileID', 'uniqueidentifier'],
    ]);

    const entityById = new Map<string, EntityInfo>(entities.map(e => [e.ID, e]));
    for (const entity of entities) {
        if (entity.ParentID && entityById.has(entity.ParentID)) {
            Object.defineProperty(entity, 'ParentEntityInfo', {
                value: entityById.get(entity.ParentID),
                configurable: true,
            });
        }
    }
    return entities;
}

function loadFiltersFromMetadata(repoRoot: string): {
    readonly FilterById: Map<string, RowLevelSecurityFilterInfo>;
    readonly FilterByName: Map<string, RowLevelSecurityFilterInfo>;
} {
    const dir = path.join(repoRoot, 'metadata/row-level-security-filters');
    const filterById = new Map<string, RowLevelSecurityFilterInfo>();
    const filterByName = new Map<string, RowLevelSecurityFilterInfo>();

    for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.json') && f !== '.mj-sync.json')) {
        for (const rec of readJsonRecords(path.join(dir, file))) {
            const id = rec.primaryKey?.ID;
            const name = typeof rec.fields?.['Name'] === 'string' ? rec.fields['Name'] : '';
            if (!id || !name) {
                continue;
            }
            const info = new RowLevelSecurityFilterInfo({
                ID: id,
                Name: name,
                Description: typeof rec.fields?.['Description'] === 'string' ? rec.fields['Description'] : null,
                FilterText: typeof rec.fields?.['FilterText'] === 'string' ? rec.fields['FilterText'] : '',
                PlatformVariants: typeof rec.fields?.['PlatformVariants'] === 'string' ? rec.fields['PlatformVariants'] : null,
            });
            filterById.set(id, info);
            filterByName.set(name, info);
        }
    }
    return { FilterById: filterById, FilterByName: filterByName };
}

function resolveLookupValue(raw: unknown, lookupMap: ReadonlyMap<string, string>): string | null {
    if (typeof raw !== 'string' || raw.trim().length === 0) {
        return null;
    }
    if (raw.startsWith('@lookup:')) {
        const eqIdx = raw.indexOf('=');
        return eqIdx >= 0 ? (lookupMap.get(raw.slice(eqIdx + 1)) ?? null) : null;
    }
    return raw;
}

function loadPermissionsByEntity(
    repoRoot: string,
    entities: readonly EntityInfo[],
    filterByName: ReadonlyMap<string, RowLevelSecurityFilterInfo>
): Map<string, EntityPermissionInfo[]> {
    const entityByName = new Map<string, EntityInfo>(entities.map(e => [e.Name, e]));
    const filterIdByName = new Map<string, string>([...filterByName.entries()].map(([k, v]) => [k, v.ID]));
    const roleIdByName = new Map<string, string>(Object.entries(WELL_KNOWN_ROLE_IDS));
    const permsByEntity = new Map<string, EntityPermissionInfo[]>();
    const permDir = path.join(repoRoot, 'metadata/entity-permissions');

    for (const file of fs.readdirSync(permDir).filter(f => f.endsWith('.json') && f !== '.mj-sync.json')) {
        for (const rec of readJsonRecords(path.join(permDir, file))) {
            const fields = rec.fields;
            const rawEntityRef = typeof fields?.['EntityID'] === 'string' ? fields['EntityID'] : '';
            if (!rawEntityRef.startsWith('@lookup:MJ: Entities.Name=')) {
                continue;
            }
            const entityName = rawEntityRef.slice('@lookup:MJ: Entities.Name='.length);
            const entity = entityByName.get(entityName);
            if (!entity) {
                continue;
            }
            const rawRoleRef = typeof fields?.['RoleID'] === 'string' ? fields['RoleID'] : '';
            const roleId = resolveLookupValue(rawRoleRef, roleIdByName) ?? rawRoleRef;
            if (!roleId) {
                continue;
            }
            const roleLabel = rawRoleRef.startsWith('@lookup:MJ: Roles.Name=')
                ? rawRoleRef.slice('@lookup:MJ: Roles.Name='.length)
                : roleId;
            const perm = new EntityPermissionInfo({
                EntityID: entity.ID,
                RoleID: roleId,
                Role: roleLabel,
                CanRead: Boolean(fields?.['CanRead']),
                CanCreate: Boolean(fields?.['CanCreate']),
                CanUpdate: Boolean(fields?.['CanUpdate']),
                CanDelete: Boolean(fields?.['CanDelete']),
                ReadRLSFilterID: resolveLookupValue(fields?.['ReadRLSFilterID'], filterIdByName),
                CreateRLSFilterID: resolveLookupValue(fields?.['CreateRLSFilterID'], filterIdByName),
                UpdateRLSFilterID: resolveLookupValue(fields?.['UpdateRLSFilterID'], filterIdByName),
                DeleteRLSFilterID: resolveLookupValue(fields?.['DeleteRLSFilterID'], filterIdByName),
            });
            const existing = permsByEntity.get(entityName) ?? [];
            existing.push(perm);
            permsByEntity.set(entityName, existing);
        }
    }
    return permsByEntity;
}

async function loadAndCompilePGFixture(): Promise<readonly CompiledPGEntityBundle[]> {
    const repoRoot = findRepoRoot();
    const snapshotUrl = pathToFileURL(path.join(repoRoot, 'metadata/row-level-security-filters/core-rls-snapshot.mjs')).href;
    const snapshotMod = (await import(snapshotUrl)) as { readonly CORE_ENTITY_SNAPSHOT: readonly SnapshotEntityRecord[] };
    const entities = buildProductionEntityCatalog(snapshotMod.CORE_ENTITY_SNAPSHOT);
    const { FilterById, FilterByName } = loadFiltersFromMetadata(repoRoot);
    const permsByEntity = loadPermissionsByEntity(repoRoot, entities, FilterByName);
    const catalog = BuildRLSFilterCatalogFromMetadata(entities);
    const driver = new PostgreSQLRLSEnforcementDriver();

    const compiled: CompiledPGEntityBundle[] = [];
    for (const entityName of HOT_SENSITIVE_ENTITY_NAMES) {
        const entity = entities.find(e => e.Name === entityName);
        if (!entity) {
            throw new Error(`Hot sensitive entity '${entityName}' not found in production snapshot catalog.`);
        }
        const perms = permsByEntity.get(entityName) ?? [];
        const rules = CompileRLSEntityEnforcementRules(entity, perms, FilterById, catalog, 'postgresql', entities);
        const plan = GenerateEntityRLSEnforcementPlan(
            driver,
            entity,
            perms,
            FilterById,
            catalog,
            { Mode: 'sensitive' },
            { AllEntities: entities }
        );
        compiled.push({ Entity: entity, Rules: rules, Plan: plan });
    }
    return compiled;
}

function extractPGHelperFunctions(ddl: string): Array<{ readonly Name: string; readonly Body: string }> {
    const out: Array<{ readonly Name: string; readonly Body: string }> = [];
    const fnRegex = /CREATE OR REPLACE FUNCTION "__mj"\."(fn_rls_[^"]+)"[\s\S]*?AS \$mj_rls_fn\$([\s\S]*?)\$mj_rls_fn\$;/g;
    let match: RegExpExecArray | null;
    while ((match = fnRegex.exec(ddl)) !== null) {
        out.push({ Name: match[1], Body: match[2] });
    }
    return out;
}

describe('PostgreSQL RLS structural performance regression guards (production metadata)', () => {
    let compiled: readonly CompiledPGEntityBundle[];

    beforeAll(async () => {
        compiled = await loadAndCompilePGFixture();
    });

    it('zero MSTVF / vwUserEffectivePrincipals regression: all 14 hot entities use materialized UserEffectivePrincipal and stay Native', () => {
        const failures: string[] = [];

        for (const item of compiled) {
            const table = item.Entity.BaseTable;
            if (item.Plan.EffectiveLayer !== 'Native') {
                failures.push(`${table}: expected Native layer on PostgreSQL, got ${item.Plan.EffectiveLayer}`);
            }
            if (/fn_mj_rls_user_effective_principals|vwUserEffectivePrincipals/i.test(item.Plan.EnforcementDDL)) {
                failures.push(`${table}: PostgreSQL RLS DDL must read UserEffectivePrincipal, not MSTVF or vwUserEffectivePrincipals`);
            }
            if (!item.Plan.EnforcementDDL.includes(`ALTER TABLE "__mj"."${table}" ENABLE ROW LEVEL SECURITY;`)) {
                failures.push(`${table}: missing ENABLE ROW LEVEL SECURITY`);
            }
            if (!item.Plan.EnforcementDDL.includes(`ALTER TABLE "__mj"."${table}" FORCE ROW LEVEL SECURITY;`)) {
                failures.push(`${table}: missing FORCE ROW LEVEL SECURITY`);
            }
        }

        expect(failures, `PostgreSQL Native/UEP structural violations:\n  ${failures.join('\n  ')}`).toEqual([]);
    });

    it('PL/pgSQL IF-ladder short-circuit protection: bypass check precedes helper calls, exempt roles RETURN TRUE before filtered roles, and scalar owner fast path precedes cold RecordAccessGrant branches', () => {
        let totalHelpersChecked = 0;
        const failures: string[] = [];

        for (const item of compiled) {
            const ddl = item.Plan.EnforcementDDL;
            const helpers = extractPGHelperFunctions(ddl);

            for (const helper of helpers) {
                totalHelpersChecked++;

                // Helper function declaration must be LANGUAGE plpgsql STABLE SECURITY DEFINER
                const declIdx = ddl.indexOf(`CREATE OR REPLACE FUNCTION "__mj"."${helper.Name}"`);
                const bodyMarkerIdx = ddl.indexOf('AS $mj_rls_fn$', declIdx);
                const header = ddl.slice(declIdx, bodyMarkerIdx);
                if (!header.includes('LANGUAGE plpgsql') || !header.includes('STABLE') || !header.includes('SECURITY DEFINER')) {
                    failures.push(`${helper.Name}: helper must be LANGUAGE plpgsql STABLE SECURITY DEFINER`);
                }
                // Helper must declare its real planner cost, or the planner calls it on every row
                // of a sequential scan instead of using an index (vwConversations by-ID regression).
                if (!header.includes(`COST ${RLS_HELPER_FUNCTION_COST}`)) {
                    failures.push(`${helper.Name}: helper must declare COST ${RLS_HELPER_FUNCTION_COST}`);
                }

                // Policy invoking this helper MUST check bypass role BEFORE calling the helper
                const policyStartIdx = ddl.indexOf('CREATE POLICY', bodyMarkerIdx);
                const helperCallIdx = policyStartIdx !== -1
                    ? ddl.indexOf(`"__mj"."${helper.Name}"(`, policyStartIdx)
                    : -1;
                if (policyStartIdx !== -1 && helperCallIdx !== -1) {
                    const policyPrefix = ddl.slice(policyStartIdx, helperCallIdx);
                    if (!policyPrefix.includes(`pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')`)) {
                        failures.push(`${helper.Name}: CREATE POLICY must check bypass role before calling helper`);
                    }
                }

                // User-present fast-fail guard MUST come before role checks
                const userGuardIdx = helper.Body.indexOf(`IF NULLIF(current_setting('mj.user_id', true), '') IS NULL THEN`);
                if (userGuardIdx === -1) {
                    failures.push(`${helper.Name}: missing leading user_id presence guard`);
                }

                // Exempt role RETURN TRUE MUST precede any filtered role IF branch
                const exemptIdx = helper.Body.indexOf('(exempt — no filter)');
                const firstFilteredRoleIdx = helper.Body.indexOf('| Filter:');
                if (exemptIdx !== -1 && firstFilteredRoleIdx !== -1) {
                    if (exemptIdx > firstFilteredRoleIdx) {
                        failures.push(`${helper.Name}: exempt role short-circuit RETURN TRUE must precede filtered role branches`);
                    }
                    const exemptSection = helper.Body.slice(exemptIdx, firstFilteredRoleIdx);
                    if (!exemptSection.includes('RETURN TRUE;')) {
                        failures.push(`${helper.Name}: exempt role branch must RETURN TRUE immediately`);
                    }
                }
            }

            // On entities with scalar owner fast path + cold RecordAccessGrant subqueries, verify owner fast-path RETURN TRUE precedes RecordAccessGrant
            if (OWNER_FAST_PATH_BEFORE_GRANT_ENTITIES.includes(item.Entity.Name)) {
                const readHelper = helpers.find(h => h.Name.endsWith('_select_check'));
                if (!readHelper) {
                    failures.push(`${item.Entity.BaseTable}: expected *_select_check PL/pgSQL helper`);
                    continue;
                }
                const firstReturnTrueAfterFilter = readHelper.Body.indexOf('RETURN TRUE;', readHelper.Body.indexOf('| Filter:'));
                const firstGrantIdx = readHelper.Body.indexOf('RecordAccessGrant');
                if (firstGrantIdx !== -1 && (firstReturnTrueAfterFilter === -1 || firstReturnTrueAfterFilter > firstGrantIdx)) {
                    failures.push(
                        `${readHelper.Name}: scalar owner fast-path IF ... RETURN TRUE must execute BEFORE evaluating cold RecordAccessGrant subqueries`
                    );
                }
            }
        }

        expect(totalHelpersChecked).toBeGreaterThan(15);
        expect(failures, `PostgreSQL PL/pgSQL short-circuit violations:\n  ${failures.join('\n  ')}`).toEqual([]);
    });

    it('required RLS index selectivity ratchet (PostgreSQL): TargetLogID precedes StepType on AIAgentRunStep and high-selectivity keys precede low-selectivity flags/discriminators', () => {
        const promptRunBundle = compiled.find(c => c.Entity.Name === 'MJ: AI Prompt Runs');
        expect(promptRunBundle).toBeDefined();

        const classifierStepIdx = promptRunBundle!.Rules.Operations.Read.FilteredRoles
            .flatMap(clause => clause.Classification.RequiredIndexes)
            .find(idx => idx.TableName.toLowerCase() === 'aiagentrunstep');
        expect(classifierStepIdx).toBeDefined();
        expect(classifierStepIdx!.Columns[0].toLowerCase()).toBe('targetlogid');

        const mergedStepIdx = promptRunBundle!.Rules.RequiredIndexes.find(
            idx => idx.TableName.toLowerCase() === 'aiagentrunstep'
        );
        expect(mergedStepIdx).toBeDefined();
        const targetLogPos = mergedStepIdx!.Columns.findIndex(c => c.toLowerCase() === 'targetlogid');
        const stepTypePos = mergedStepIdx!.Columns.findIndex(c => c.toLowerCase() === 'steptype');
        expect(targetLogPos).toBeGreaterThanOrEqual(0);
        expect(stepTypePos).toBeGreaterThanOrEqual(0);
        expect(targetLogPos).toBeLessThan(stepTypePos);

        const selectivityViolations: string[] = [];
        for (const item of compiled) {
            for (const idx of item.Rules.RequiredIndexes) {
                const colsLower = idx.Columns.map(c => c.toLowerCase());
                let lastHighKeyPos = -1;
                for (let i = 0; i < colsLower.length; i++) {
                    if (HIGH_SELECTIVITY_KEY_COLUMNS.has(colsLower[i])) {
                        lastHighKeyPos = i;
                    }
                }
                if (lastHighKeyPos === -1) {
                    continue;
                }
                for (let i = 0; i < lastHighKeyPos; i++) {
                    const col = colsLower[i];
                    if (LOW_SELECTIVITY_FLAG_COLUMNS.has(col) || LOW_SELECTIVITY_DISCRIMINATOR_COLUMNS.has(col)) {
                        selectivityViolations.push(
                            `${item.Entity.BaseTable} -> ${idx.TableName}: low-selectivity '${idx.Columns[i]}' precedes high-selectivity key in [${idx.Columns.join(', ')}]`
                        );
                    }
                }
            }
        }

        expect(
            selectivityViolations,
            `PostgreSQL RequiredIndexes selectivity violations:\n  ${selectivityViolations.join('\n  ')}`
        ).toEqual([]);
    });
});
