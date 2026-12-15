/**
 * Permanent Tier 1 structural performance regression guards for SQL Server RLS DDL generation.
 *
 * Compiles the real committed production RLS filter metadata (`metadata/row-level-security-filters/*.json`
 * + `metadata/entity-permissions/*.json`) through `SQLServerRLSEnforcementDriver` with zero database
 * dependencies and enforces hard structural ceilings so MSTVF bloat, 40–104 `SELECT` inline TVF
 * explosions, unguarded cold subqueries, and low-selectivity index column ordering can never regress.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { EntityInfo, EntityPermissionInfo, RowLevelSecurityFilterInfo } from '@memberjunction/core';
import {
    BuildRLSFilterCatalogFromMetadata,
    CompileRLSEntityEnforcementRules,
    CountSQLSelectKeywords,
    GenerateEntityRLSEnforcementPlan,
    type RLSEntityDDLPlan,
    type RLSEntityEnforcementRules,
} from '@memberjunction/generic-database-provider';
import { SQLServerDialect } from '@memberjunction/sql-dialect';
import { SQLServerRLSEnforcementDriver } from '../rlsEnforcementDriver.js';

/** Hard ceiling on inline `SELECT` keyword count inside any compiled `fn_rls_<table>_<op>` TVF (real max is 5; catches 40–104 SELECT inlining bombs). */
const MAX_INLINE_TVF_SELECT_COUNT = 12;

/** Hard ceiling on character length of any compiled `fn_rls_<table>_<op>` inline TVF (real max is ~7.4 KB; catches 54–248 KB inline bloat). */
const MAX_INLINE_TVF_CHAR_LENGTH = 12_000;

/** Hard ceiling on `SELECT` keyword count inside any single extracted `fn_rls_h_*` compile-barrier UDF (real max is 60 on RecordArtifact; prevents helper optimizer bombs). */
const MAX_BARRIER_HELPER_SELECT_COUNT = 75;

/** Hard ceiling on character length of any single extracted `fn_rls_h_*` compile-barrier UDF (real max is ~26.2 KB). */
const MAX_BARRIER_HELPER_CHAR_LENGTH = 35_000;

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

interface CompiledEntityBundle {
    readonly Entity: EntityInfo;
    readonly Rules: RLSEntityEnforcementRules;
    readonly Plan: RLSEntityDDLPlan;
    readonly DropDDL: string;
}

interface LoadedProductionFixture {
    readonly RawFilterRecords: ReadonlyArray<{ readonly File: string; readonly Name: string; readonly FilterText: string; readonly PlatformVariants: string }>;
    readonly Entities: readonly EntityInfo[];
    readonly Compiled: readonly CompiledEntityBundle[];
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

function toTSQLFullType(baseType: string, colName?: string): string {
    const lower = baseType.toLowerCase();
    if (lower === 'uniqueidentifier') return 'UNIQUEIDENTIFIER';
    if (lower === 'nvarchar') {
        const colLower = (colName ?? '').toLowerCase();
        if (LOW_SELECTIVITY_DISCRIMINATOR_COLUMNS.has(colLower) || colLower.endsWith('name') || colLower.endsWith('key')) {
            return 'NVARCHAR(100)';
        }
        return 'NVARCHAR(MAX)';
    }
    if (lower === 'varchar') return 'VARCHAR(MAX)';
    if (lower === 'nchar') return 'NCHAR(50)';
    return baseType.toUpperCase();
}

function buildFieldStub(name: string, type: string, isPk = false, isVirt = false, isComp = false): Record<string, unknown> {
    const sqlFullType = toTSQLFullType(type, name);
    return {
        Name: name,
        Type: type,
        SQLFullType: sqlFullType,
        Length: sqlFullType === 'NVARCHAR(100)' ? 100 : type.toLowerCase() === 'uniqueidentifier' ? 16 : -1,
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
    readonly RawRecords: Array<{ readonly File: string; readonly Name: string; readonly FilterText: string; readonly PlatformVariants: string }>;
    readonly FilterById: Map<string, RowLevelSecurityFilterInfo>;
    readonly FilterByName: Map<string, RowLevelSecurityFilterInfo>;
} {
    const dir = path.join(repoRoot, 'metadata/row-level-security-filters');
    const rawRecords: Array<{ readonly File: string; readonly Name: string; readonly FilterText: string; readonly PlatformVariants: string }> = [];
    const filterById = new Map<string, RowLevelSecurityFilterInfo>();
    const filterByName = new Map<string, RowLevelSecurityFilterInfo>();

    for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.json') && f !== '.mj-sync.json')) {
        for (const rec of readJsonRecords(path.join(dir, file))) {
            const id = rec.primaryKey?.ID;
            const name = typeof rec.fields?.['Name'] === 'string' ? rec.fields['Name'] : '';
            if (!id || !name) {
                continue;
            }
            const filterText = typeof rec.fields?.['FilterText'] === 'string' ? rec.fields['FilterText'] : '';
            const platformVariants = typeof rec.fields?.['PlatformVariants'] === 'string' ? rec.fields['PlatformVariants'] : '';
            rawRecords.push({ File: file, Name: name, FilterText: filterText, PlatformVariants: platformVariants });
            const info = new RowLevelSecurityFilterInfo({
                ID: id,
                Name: name,
                Description: typeof rec.fields?.['Description'] === 'string' ? rec.fields['Description'] : null,
                FilterText: filterText,
                PlatformVariants: platformVariants || null,
            });
            filterById.set(id, info);
            filterByName.set(name, info);
        }
    }
    return { RawRecords: rawRecords, FilterById: filterById, FilterByName: filterByName };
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

async function loadAndCompileProductionFixture(): Promise<LoadedProductionFixture> {
    const repoRoot = findRepoRoot();
    const snapshotUrl = pathToFileURL(path.join(repoRoot, 'metadata/row-level-security-filters/core-rls-snapshot.mjs')).href;
    const snapshotMod = (await import(snapshotUrl)) as { readonly CORE_ENTITY_SNAPSHOT: readonly SnapshotEntityRecord[] };
    const entities = buildProductionEntityCatalog(snapshotMod.CORE_ENTITY_SNAPSHOT);
    const { RawRecords, FilterById, FilterByName } = loadFiltersFromMetadata(repoRoot);
    const permsByEntity = loadPermissionsByEntity(repoRoot, entities, FilterByName);
    const catalog = BuildRLSFilterCatalogFromMetadata(entities);
    const driver = new SQLServerRLSEnforcementDriver();

    const compiled: CompiledEntityBundle[] = [];
    for (const entityName of HOT_SENSITIVE_ENTITY_NAMES) {
        const entity = entities.find(e => e.Name === entityName);
        if (!entity) {
            throw new Error(`Hot sensitive entity '${entityName}' not found in production snapshot catalog.`);
        }
        const perms = permsByEntity.get(entityName) ?? [];
        const rules = CompileRLSEntityEnforcementRules(entity, perms, FilterById, catalog, 'sqlserver', entities);
        const plan = GenerateEntityRLSEnforcementPlan(
            driver,
            entity,
            perms,
            FilterById,
            catalog,
            { Mode: 'sensitive' },
            { AllEntities: entities }
        );
        const dropDDL = driver.GenerateDropEnforcement(entity, rules);
        compiled.push({ Entity: entity, Rules: rules, Plan: plan, DropDDL: dropDDL });
    }

    return { RawFilterRecords: RawRecords, Entities: entities, Compiled: compiled };
}

function splitTSQLBatches(ddl: string): string[] {
    return ddl
        .split('\nGO\n')
        .map(b => b.trim())
        .filter(b => b.length > 0);
}

describe('SQL Server RLS structural performance regression guards (production metadata)', () => {
    const ssDialect = new SQLServerDialect();
    let fixture: LoadedProductionFixture;

    beforeAll(async () => {
        fixture = await loadAndCompileProductionFixture();
    });

    it('zero MSTVF regression: no committed RLS filter or compiled SQL Server predicate/helper references fn_mj_rls_user_effective_principals or vwUserEffectivePrincipals', () => {
        const rawViolations: string[] = [];
        for (const rec of fixture.RawFilterRecords) {
            const combined = `${rec.FilterText}\n${rec.PlatformVariants}`;
            if (/fn_mj_rls_user_effective_principals|vwUserEffectivePrincipals/i.test(combined)) {
                rawViolations.push(`${rec.File}:${rec.Name}`);
            }
        }
        expect(
            rawViolations,
            `Committed RLS filters MUST read materialized UserEffectivePrincipal, never vwUserEffectivePrincipals or MSTVF: ${rawViolations.join(', ')}`
        ).toEqual([]);

        const compiledViolations: string[] = [];
        for (const item of fixture.Compiled) {
            if (/fn_mj_rls_user_effective_principals/i.test(item.Plan.EnforcementDDL)) {
                compiledViolations.push(item.Entity.BaseTable);
            }
        }
        expect(
            compiledViolations,
            `Compiled SQL Server RLS predicates/helpers must NEVER reference MSTVF fn_mj_rls_user_effective_principals: ${compiledViolations.join(', ')}`
        ).toEqual([]);
    });

    it('inline TVF complexity and size ratchet: all 14 hot entities stay Native with inline TVFs <= 12 SELECTs and <= 12,000 chars', () => {
        const failures: string[] = [];

        for (const item of fixture.Compiled) {
            const table = item.Entity.BaseTable;
            if (item.Plan.EffectiveLayer !== 'Native') {
                failures.push(`${table}: expected Native layer, got ${item.Plan.EffectiveLayer}`);
                continue;
            }

            const batches = splitTSQLBatches(item.Plan.EnforcementDDL);
            const inlineTVFs = batches.filter(b => /^CREATE OR ALTER FUNCTION \[__mj\]\.\[fn_rls_(?!h_)/i.test(b));
            if (inlineTVFs.length === 0) {
                failures.push(`${table}: expected at least 1 compiled fn_rls_${table}_* inline TVF`);
                continue;
            }

            for (const tvf of inlineTVFs) {
                const fnMatch = /^CREATE OR ALTER FUNCTION \[__mj\]\.\[([^\]]+)\]/i.exec(tvf);
                const fnName = fnMatch?.[1] ?? table;
                const selectCount = CountSQLSelectKeywords(tvf, ssDialect);
                if (selectCount > MAX_INLINE_TVF_SELECT_COUNT) {
                    failures.push(`${fnName}: inline SELECT count ${selectCount} > ${MAX_INLINE_TVF_SELECT_COUNT}`);
                }
                if (tvf.length > MAX_INLINE_TVF_CHAR_LENGTH) {
                    failures.push(`${fnName}: inline TVF length ${tvf.length} chars > ${MAX_INLINE_TVF_CHAR_LENGTH}`);
                }
            }
        }

        expect(failures, `Inline TVF structural ceiling violations:\n  ${failures.join('\n  ')}`).toEqual([]);
    });

    it('barrier helper UDF invariant: every fn_rls_h_* carries SCHEMABINDING + WHILE @__mj_nb = 1 non-inlineable guard and stays below per-helper SELECT/size ceilings', () => {
        let totalHelpersChecked = 0;
        const failures: string[] = [];

        for (const item of fixture.Compiled) {
            const batches = splitTSQLBatches(item.Plan.EnforcementDDL);
            const helpers = batches.filter(b => /^CREATE OR ALTER FUNCTION \[__mj\]\.\[fn_rls_h_/i.test(b));

            for (const helper of helpers) {
                totalHelpersChecked++;
                const fnMatch = /^CREATE OR ALTER FUNCTION \[__mj\]\.\[([^\]]+)\]/i.exec(helper);
                const fnName = fnMatch?.[1] ?? item.Entity.BaseTable;

                if (!/\bRETURNS BIT\b/i.test(helper)) {
                    failures.push(`${fnName}: missing RETURNS BIT`);
                }
                if (!/\bWITH SCHEMABINDING\b/i.test(helper)) {
                    failures.push(`${fnName}: missing WITH SCHEMABINDING`);
                }
                if (!helper.includes('DECLARE @__mj_nb TINYINT = 0;') || !helper.includes('WHILE @__mj_nb = 1 SET @__mj_nb = 0;')) {
                    failures.push(`${fnName}: missing non-inlineable WHILE @__mj_nb = 1 guard`);
                }
                const selectCount = CountSQLSelectKeywords(helper, ssDialect);
                if (selectCount > MAX_BARRIER_HELPER_SELECT_COUNT) {
                    failures.push(`${fnName}: helper SELECT count ${selectCount} > ${MAX_BARRIER_HELPER_SELECT_COUNT}`);
                }
                if (helper.length > MAX_BARRIER_HELPER_CHAR_LENGTH) {
                    failures.push(`${fnName}: helper length ${helper.length} chars > ${MAX_BARRIER_HELPER_CHAR_LENGTH}`);
                }
            }
        }

        expect(totalHelpersChecked).toBeGreaterThan(20);
        expect(failures, `Barrier helper UDF structural violations:\n  ${failures.join('\n  ')}`).toEqual([]);
    });

    it('barrier helper drop ordering: dynamic drop sorts LEN(o.name) ASC (parent before child) and executes AFTER TVF drops and BEFORE helper creates', () => {
        const failures: string[] = [];

        for (const item of fixture.Compiled) {
            const table = item.Entity.BaseTable;
            const ddl = item.Plan.EnforcementDDL;

            if (!ddl.includes('WITHIN GROUP (ORDER BY LEN(o.name) ASC, o.name ASC)')) {
                failures.push(`${table}: GenerateNativeEnforcement missing LEN(o.name) ASC helper drop ordering`);
            }
            if (!item.DropDDL.includes('WITHIN GROUP (ORDER BY LEN(o.name) ASC, o.name ASC)')) {
                failures.push(`${table}: GenerateDropEnforcement missing LEN(o.name) ASC helper drop ordering`);
            }

            const lastTvfDropIdx = ddl.lastIndexOf(`DROP FUNCTION IF EXISTS [__mj].[fn_rls_${table}_`);
            const helperDropIdx = ddl.indexOf('DECLARE @__mj_drop_rls_h_sql');
            const firstHelperCreateIdx = ddl.indexOf(`CREATE OR ALTER FUNCTION [__mj].[fn_rls_h_${table}_`);

            if (lastTvfDropIdx === -1 || helperDropIdx === -1 || helperDropIdx < lastTvfDropIdx) {
                failures.push(`${table}: dynamic helper drop must run AFTER all fn_rls_${table}_* TVF drops`);
            }
            if (firstHelperCreateIdx !== -1 && helperDropIdx > firstHelperCreateIdx) {
                failures.push(`${table}: dynamic helper drop must run BEFORE creating fn_rls_h_${table}_* helpers`);
            }
        }

        expect(failures, `Barrier helper drop ordering violations:\n  ${failures.join('\n  ')}`).toEqual([]);
    });

    it('short-circuit & bypass/exempt protection: bypass and exempt checks guard cold helper/subquery execution via CASE WHEN or startup guard', () => {
        const failures: string[] = [];

        for (const item of fixture.Compiled) {
            const batches = splitTSQLBatches(item.Plan.EnforcementDDL);
            const inlineTVFs = batches.filter(b => /^CREATE OR ALTER FUNCTION \[__mj\]\.\[fn_rls_(?!h_)/i.test(b));

            for (const tvf of inlineTVFs) {
                const fnMatch = /^CREATE OR ALTER FUNCTION \[__mj\]\.\[([^\]]+)\]/i.exec(tvf);
                const fnName = fnMatch?.[1] ?? item.Entity.BaseTable;

                if (!tvf.includes("IS_MEMBER(N'mj_rls_bypass') = 1")) {
                    failures.push(`${fnName}: missing bypass role allow branch IS_MEMBER(N'mj_rls_bypass') = 1`);
                }

                const hasHelperCall = /\[__mj\]\.\[fn_rls_h_/i.test(tvf);
                const whereIdx = tvf.indexOf('\n    WHERE\n');
                const whereBody = whereIdx >= 0 ? tvf.slice(whereIdx) : tvf;
                const hasSubquery = CountSQLSelectKeywords(whereBody, ssDialect) > 0;
                if (hasHelperCall || hasSubquery) {
                    if (!tvf.includes("IS_MEMBER(N'mj_rls_bypass') = 0")) {
                        failures.push(`${fnName}: cold subquery/helper lacks bypass startup guard IS_MEMBER(N'mj_rls_bypass') = 0`);
                    }
                }
                if (hasHelperCall) {
                    const guardedHelperPattern = /CASE[\s\S]*?WHEN \([\s\S]*?IS_MEMBER\(N'mj_rls_bypass'\) = 0[\s\S]*?\) THEN \[__mj\]\.\[fn_rls_h_[^\]]+\]\([^)]*\)[\s\S]*?ELSE CAST\(0 AS BIT\)\s+END = 1/i;
                    if (!guardedHelperPattern.test(tvf)) {
                        failures.push(`${fnName}: barrier helper call must be gated inside CASE WHEN (<startup guard>) THEN fn_rls_h_* ELSE CAST(0 AS BIT) END = 1`);
                    }
                }
            }
        }

        expect(failures, `Bypass/exempt short-circuit guard violations:\n  ${failures.join('\n  ')}`).toEqual([]);
    });

    it('required RLS index selectivity ratchet: TargetLogID precedes StepType on AIAgentRunStep and high-selectivity FK/UUID keys precede low-selectivity flags/discriminators', () => {
        const promptRunBundle = fixture.Compiled.find(c => c.Entity.Name === 'MJ: AI Prompt Runs');
        expect(promptRunBundle).toBeDefined();

        // Check both classifier output AND merged entity-level RequiredIndexes (catches alphabetical re-sorting regressions!)
        const classifierStepIdx = promptRunBundle!.Rules.Operations.Read.FilteredRoles
            .flatMap(clause => clause.Classification.RequiredIndexes)
            .find(idx => idx.TableName.toLowerCase() === 'aiagentrunstep');
        expect(classifierStepIdx, 'Expected AIAgentRunStep required index from UI: Own AI Prompt Runs classification').toBeDefined();
        expect(
            classifierStepIdx!.Columns[0].toLowerCase(),
            `Classifier AIAgentRunStep RequiredIndexes must put TargetLogID first, got [${classifierStepIdx!.Columns.join(', ')}]`
        ).toBe('targetlogid');

        const mergedStepIdx = promptRunBundle!.Rules.RequiredIndexes.find(
            idx => idx.TableName.toLowerCase() === 'aiagentrunstep'
        );
        expect(mergedStepIdx, 'Expected AIAgentRunStep in merged Rules.RequiredIndexes').toBeDefined();
        const targetLogPos = mergedStepIdx!.Columns.findIndex(c => c.toLowerCase() === 'targetlogid');
        const stepTypePos = mergedStepIdx!.Columns.findIndex(c => c.toLowerCase() === 'steptype');
        expect(targetLogPos).toBeGreaterThanOrEqual(0);
        expect(stepTypePos).toBeGreaterThanOrEqual(0);
        expect(
            targetLogPos,
            `Merged AIAgentRunStep RequiredIndexes must place TargetLogID before StepType, got [${mergedStepIdx!.Columns.join(', ')}]`
        ).toBeLessThan(stepTypePos);

        // Sweep all 14 hot entities: no low-selectivity flag or discriminator may precede a high-selectivity key
        const selectivityViolations: string[] = [];
        for (const item of fixture.Compiled) {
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
            `RequiredIndexes selectivity ratchet violations:\n  ${selectivityViolations.join('\n  ')}`
        ).toEqual([]);
    });
});
