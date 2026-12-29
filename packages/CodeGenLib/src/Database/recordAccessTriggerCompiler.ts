/**
 * Declarative Dual-DB Trigger Compiler & Drift Reconciler for `MaintainClosure`
 * Hierarchy Metadata and `EntityAccessPolicy` Projections (Plan §§4.4, 6.1, 7 Slice 3).
 *
 * Compiles:
 * 1. Cycle-safe, deadlock-free hierarchy closure triggers (`trg<Table>_<Col>_HierarchyClosure`)
 *    honoring `ClosureInheritanceColumn`, structured `ClosureInheritanceCondition` (cutting off
 *    the entire subtree whenever an intermediate node becomes private/non-inheriting), and
 *    maintaining `Entity.HasContainmentClosure` for `'Containment'` hierarchies.
 * 2. Consolidated per-`SourceEntityID` Tier-1 grant projection triggers
 *    (`trg<Table>_ProjectEntityAccessPolicy`) maintaining `__mj.RecordAccessGrant` for
 *    `Owner`, `Company`, `Organization`, and `TeamJoin` policies with deterministic
 *    coalescing (`MAX`/`BOOL_OR`) and `-- @mj-rls-policy-hash:` warm-twice idempotency.
 *
 * Fail-closed backfill discipline: this compiler NEVER auto-flips `Entity.RecordAccessModel`
 * from `'Catalog'` or `'LegacyRowFilter'` to `'RecordGrant'`.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { EntityFieldInfo, EntityInfo } from '@memberjunction/core';
import {
    BuildFieldRecordUuidAndKeyExpr,
    BuildSourceRecordKeyExprSql,
    CompileConditionRulesSql,
    CompileEffectiveParentSql,
    CompileSafePrincipalUuidExprSql,
    CompileVisibilityTierSql,
    DetectCrossEntityParentInheritCycles,
    RECORD_ACCESS_KEY_MAX_LENGTH,
    RECORD_ACCESS_SOURCE_KEY_MAX_LENGTH,
    RECORD_ACCESS_TRIGGER_POLICY_KINDS,
    ValidateEntityAccessPolicyMetadata,
    ValidateEntityFieldHierarchyConfig,
    ValidateSqlIdentifierOrThrow,
    type EntityAccessPolicyInput,
    type ValidatedEntityAccessPolicy,
    type ValidatedHierarchyClosureConfig,
} from '@memberjunction/core-entities-server';
import { IsValidUUID, NormalizeUUID, ordinalCompare, UUIDsEqual } from '@memberjunction/global';
import { GetDialect, type DatabasePlatform } from '@memberjunction/sql-dialect';
import { MjCoreSchema } from '../Config/config';
import type { CodeGenConnection } from './codeGenDatabaseProvider';

/** Trigger compiler format salt bumped whenever emitted trigger SQL structure changes. */
const TRIGGER_COMPILER_FORMAT_VERSION = '1.0.3';

/** Fallback precision for decimal/numeric columns when field metadata omits Precision. */
const DEFAULT_TABLE_VAR_DECIMAL_PRECISION = 38;
/** Fallback scale for decimal/numeric columns when field metadata omits Precision/Scale. */
const DEFAULT_TABLE_VAR_DECIMAL_SCALE = 10;
/** Maximum string length eligible for a SQL Server table-variable PRIMARY KEY constraint. */
const MAX_TABLE_VAR_PK_STRING_LENGTH = 128;

/** Marker prefix embedded inside generated `EntityAccessPolicy` trigger objects for warm-twice drift checks. */
export const RLS_POLICY_TRIGGER_HASH_PREFIX = '@mj-rls-policy-hash:';

/** Marker prefix embedded inside generated `MaintainClosure` trigger objects for warm-twice drift checks. */
export const RLS_CLOSURE_TRIGGER_HASH_PREFIX = '@mj-rls-closure-hash:';

/** SQL Server allows up to 128-character object identifiers. */
const MAX_SQLSERVER_IDENTIFIER_LENGTH = 128;

/** PostgreSQL NAMEDATALEN is 64 (63 usable chars); reserve 5 chars for `_func` / `_ins` / `_upd` / `_del` suffixes. */
const MAX_POSTGRES_TRIGGER_BASE_LENGTH = 58;

/** Minimum PG function parameter signature reserve to verify role/type safety. */
const SLICE2_LEGACY_CLOSURE_TRIGGER_PREFIX = 'trg';

export interface CompiledTriggerArtifact {
    readonly ArtifactKind: 'HierarchyClosure' | 'EntityAccessPolicy';
    readonly Key: string;
    readonly EntityID: string;
    readonly EntityName: string;
    readonly SchemaName: string;
    readonly BaseTable: string;
    readonly TriggerName: string;
    readonly RuleHash: string;
    readonly DDL: string;
    readonly HasContainmentClosureSync?: boolean;
}

export interface CompiledDeclarativeRecordAccessPlan {
    readonly Platform: DatabasePlatform;
    readonly ClosureTriggers: readonly CompiledTriggerArtifact[];
    readonly PolicyTriggers: readonly CompiledTriggerArtifact[];
    readonly ContainmentEntityIDs: readonly string[];
    readonly UnbackfilledRecordGrantCandidateEntities: readonly string[];
    readonly ValidationErrors: readonly string[];
}

export interface DeclarativeTriggerApplyResult {
    readonly Success: boolean;
    readonly TriggersApplied: readonly string[];
    readonly TriggersSkippedUnchanged: readonly string[];
    readonly TriggersDropped: readonly string[];
    readonly ContainmentEntitiesSynced: readonly string[];
    readonly FilesWritten: readonly string[];
    readonly Warnings: readonly string[];
    readonly Errors: readonly string[];
}

export interface ExistingDeclarativeTriggerInfo {
    readonly SchemaName: string;
    readonly TableName: string;
    readonly BaseName: string;
    readonly Kind: 'HierarchyClosure' | 'EntityAccessPolicy';
    readonly FuncSchemaName?: string;
    readonly FuncName?: string;
    readonly FuncArgs?: string;
    readonly TriggerNames?: readonly string[];
}

export interface LiveTriggerCatalogState {
    /** Lowercased trigger base name (`schema.triggername`) -> extracted `@mj-rls-*-hash:` or null. */
    readonly HashesByKey: ReadonlyMap<string, string | null>;
    /** Existing MJ-marked declarative trigger keys (`schema.triggername`) eligible for orphan drop cleanup. */
    readonly ExistingDeclarativeKeys: ReadonlyMap<string, ExistingDeclarativeTriggerInfo>;
}

function sanitizeSqlIdentPart(raw: string): string {
    return raw.replace(/[^A-Za-z0-9_]/g, '_');
}

function fnv1aHex8(input: string): string {
    let hash = 0x811c9dc5;
    for (let i = 0; i < input.length; i++) {
        hash ^= input.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(16).padStart(8, '0');
}

function buildAffixedTriggerName(prefix: string, middle: string, suffix: string, maxLen: number): string {
    const full = `${prefix}${middle}${suffix}`;
    if (full.length <= maxLen) {
        return full;
    }
    const middleBudget = Math.max(8, maxLen - prefix.length - suffix.length - 9);
    const boundedMiddle = `${middle.slice(0, middleBudget)}_${fnv1aHex8(full)}`;
    return `${prefix}${boundedMiddle}${suffix}`;
}

/** Deterministic trigger base name per Plan §6.1(1): `trg<Table>_<Col>_HierarchyClosure`. */
export function BuildClosureTriggerName(baseTable: string, parentColumn: string, platform: DatabasePlatform): string {
    const middle = `${sanitizeSqlIdentPart(baseTable)}_${sanitizeSqlIdentPart(parentColumn)}`;
    const limit = platform === 'postgresql' ? MAX_POSTGRES_TRIGGER_BASE_LENGTH : MAX_SQLSERVER_IDENTIFIER_LENGTH;
    return buildAffixedTriggerName('trg', middle, '_HierarchyClosure', limit);
}

/** Deterministic consolidated trigger base name per Plan §6.1(2): `trg<SourceTable>_ProjectEntityAccessPolicy`. */
export function BuildPolicyProjectionTriggerName(baseTable: string, platform: DatabasePlatform): string {
    const middle = sanitizeSqlIdentPart(baseTable);
    const limit = platform === 'postgresql' ? MAX_POSTGRES_TRIGGER_BASE_LENGTH : MAX_SQLSERVER_IDENTIFIER_LENGTH;
    return buildAffixedTriggerName('trg', middle, '_ProjectEntityAccessPolicy', limit);
}

function qi(platform: DatabasePlatform, name: string): string {
    return GetDialect(platform).Writer.QuoteIdentifier(name);
}

function qSchema(platform: DatabasePlatform, schemaName: string, objectName: string): string {
    return GetDialect(platform).Writer.QuoteSchema(schemaName, objectName);
}

function escSqlString(val: string): string {
    return val.replace(/'/g, "''");
}

function computeRuleHash(prefix: string, canonicalPayload: unknown): string {
    const json = JSON.stringify({
        version: TRIGGER_COMPILER_FORMAT_VERSION,
        prefix,
        canonicalPayload,
    });
    return createHash('sha256').update(json, 'utf8').digest('hex');
}

/** Extracts `@mj-rls-policy-hash:` or `@mj-rls-closure-hash:` from DB SQL module or PG comment/body text. */
export function ExtractDeclarativeTriggerHash(source: string | null | undefined): string | null {
    if (!source) {
        return null;
    }
    const m = /@mj-rls-(?:policy|closure)-hash:\s*([a-f0-9]{64})/i.exec(source);
    return m ? m[1].toLowerCase() : null;
}

/** Compiles one `MaintainClosure` hierarchy field into SQL Server or PostgreSQL trigger DDL. */
export function CompileHierarchyClosureTriggerDDL(
    config: ValidatedHierarchyClosureConfig,
    platform: DatabasePlatform,
    options?: { readonly CoreSchema?: string; readonly BypassRoleName?: string }
): CompiledTriggerArtifact {
    if (!IsValidUUID(config.Entity.ID)) {
        throw new Error(`CompileHierarchyClosureTriggerDDL: invalid Entity.ID '${String(config.Entity.ID)}'.`);
    }
    const coreSchema = ValidateSqlIdentifierOrThrow(
        options?.CoreSchema?.trim() || MjCoreSchema() || '__mj',
        'CompileHierarchyClosureTriggerDDL.CoreSchema'
    );
    const bypassRole = ValidateSqlIdentifierOrThrow(
        options?.BypassRoleName?.trim() || 'mj_rls_bypass',
        'CompileHierarchyClosureTriggerDDL.BypassRoleName'
    );
    ValidateSqlIdentifierOrThrow(config.Entity.SchemaName, 'Entity.SchemaName');
    ValidateSqlIdentifierOrThrow(config.Entity.BaseTable, 'Entity.BaseTable');
    ValidateSqlIdentifierOrThrow(config.PrimaryKeyField.Name, 'PrimaryKeyField.Name');
    ValidateSqlIdentifierOrThrow(config.ParentField.Name, 'ParentField.Name');
    const triggerName = BuildClosureTriggerName(config.Entity.BaseTable, config.ParentField.Name, platform);
    const legacyTriggerName = `${SLICE2_LEGACY_CLOSURE_TRIGGER_PREFIX}${sanitizeSqlIdentPart(config.Entity.BaseTable)}_MaintainHierarchyClosure`;

    const ruleHash = computeRuleHash(RLS_CLOSURE_TRIGGER_HASH_PREFIX, {
        platform,
        coreSchema,
        bypassRole,
        entityId: config.Entity.ID.toUpperCase(),
        schemaName: config.Entity.SchemaName,
        baseTable: config.Entity.BaseTable,
        pkField: config.PrimaryKeyField.Name,
        parentField: config.ParentField.Name,
        scope: config.Scope,
        maxDepth: config.MaxClosureDepth,
        inheritanceColumn: config.InheritanceColumnField?.Name ?? null,
        inheritanceCondition: config.InheritanceCondition,
    });

    const ddl =
        platform === 'postgresql'
            ? compilePostgreSQLHierarchyClosureDDL(config, coreSchema, bypassRole, triggerName, legacyTriggerName, ruleHash)
            : compileSQLServerHierarchyClosureDDL(config, coreSchema, triggerName, legacyTriggerName, ruleHash);

    return {
        ArtifactKind: 'HierarchyClosure',
        Key: `${config.Entity.SchemaName.toLowerCase()}.${triggerName.toLowerCase()}`,
        EntityID: config.Entity.ID,
        EntityName: config.Entity.Name,
        SchemaName: config.Entity.SchemaName,
        BaseTable: config.Entity.BaseTable,
        TriggerName: triggerName,
        RuleHash: ruleHash,
        DDL: ddl,
        HasContainmentClosureSync: config.Scope === 'Containment',
    };
}

function sqlTableVariableColumnType(field: EntityFieldInfo): string {
    const rawBase = (field.Type ?? '').trim();
    const baseLower = rawBase.toLowerCase();
    if (!rawBase || baseLower === 'text' || baseLower === 'ntext') {
        return 'NVARCHAR(MAX)';
    }
    if (baseLower === 'char' || baseLower === 'nchar') {
        const len = baseLower === 'nchar' ? Math.floor((field.Length ?? 0) / 2) : (field.Length ?? 0);
        return len > 0 ? `${rawBase.toUpperCase()}(${len})` : 'NVARCHAR(MAX)';
    }
    if (baseLower === 'decimal' || baseLower === 'numeric') {
        const hasPrecision = (field.Precision ?? 0) > 0;
        const precision = hasPrecision ? field.Precision : DEFAULT_TABLE_VAR_DECIMAL_PRECISION;
        const scale = hasPrecision ? Math.max(0, field.Scale ?? 0) : DEFAULT_TABLE_VAR_DECIMAL_SCALE;
        return `${rawBase.toUpperCase()}(${precision}, ${scale})`;
    }
    if (baseLower === 'float') {
        return (field.Precision ?? 0) > 0 ? `FLOAT(${field.Precision})` : 'FLOAT';
    }
    const charLen = field.Length === -1 ? -1 : field.MaxLength > 0 ? field.MaxLength : undefined;
    return GetDialect('sqlserver').MapDataTypeToString(
        rawBase,
        charLen,
        field.Precision > 0 ? field.Precision : undefined,
        field.Precision > 0 ? field.Scale : undefined
    );
}

function isTableVarPrimaryKeyEligible(field: EntityFieldInfo): boolean {
    const baseLower = (field.Type ?? '').trim().toLowerCase();
    if (
        baseLower === 'uniqueidentifier' ||
        baseLower === 'int' ||
        baseLower === 'bigint' ||
        baseLower === 'smallint' ||
        baseLower === 'tinyint' ||
        baseLower === 'date' ||
        baseLower === 'datetime' ||
        baseLower === 'datetime2' ||
        baseLower === 'datetimeoffset'
    ) {
        return true;
    }
    if (baseLower === 'varchar' || baseLower === 'nvarchar' || baseLower === 'char' || baseLower === 'nchar') {
        const charLen = field.MaxLength > 0 ? field.MaxLength : field.Length;
        return charLen > 0 && charLen <= MAX_TABLE_VAR_PK_STRING_LENGTH;
    }
    return false;
}

function buildSqlServerRowCaptureTableDecl(
    varName: string,
    fields: readonly EntityFieldInfo[],
    pkFields: readonly EntityFieldInfo[]
): string {
    const p = 'sqlserver' as const;
    const pkNameSet = new Set(pkFields.map((f) => f.Name.toLowerCase()));
    const colDefs = fields.map((f) => {
        const nullability = pkNameSet.has(f.Name.toLowerCase()) ? 'NOT NULL' : 'NULL';
        return `${qi(p, f.Name)} ${sqlTableVariableColumnType(f)} ${nullability}`;
    });
    if (pkFields.length > 0 && pkFields.every(isTableVarPrimaryKeyEligible)) {
        const pkList = pkFields.map((f) => qi(p, f.Name)).join(', ');
        colDefs.push(`PRIMARY KEY (${pkList})`);
    }
    return `DECLARE ${varName} TABLE (${colDefs.join(', ')});`;
}

function compileSQLServerHierarchyClosureDDL(
    config: ValidatedHierarchyClosureConfig,
    coreSchema: string,
    triggerName: string,
    legacyTriggerName: string,
    ruleHash: string
): string {
    const p = 'sqlserver' as const;
    const entityIdUpper = config.Entity.ID.toUpperCase();
    const tblRef = qSchema(p, config.Entity.SchemaName, config.Entity.BaseTable);
    const trigRef = qSchema(p, config.Entity.SchemaName, triggerName);
    const legacyRef = qSchema(p, config.Entity.SchemaName, legacyTriggerName);
    const rhcRef = qSchema(p, coreSchema, 'RecordHierarchyClosure');
    const pkCol = qi(p, config.PrimaryKeyField.Name);
    const parentCol = qi(p, config.ParentField.Name);
    const effInserted = CompileEffectiveParentSql(config, p, 'i');
    const effDeleted = CompileEffectiveParentSql(config, p, 'd');
    const lockRes = escSqlString(`MJ_RHC:${entityIdUpper}:${config.Scope}`);
    const label = escSqlString(`${config.Entity.Name} (${config.ParentField.Name})`);
    const scopeLit = escSqlString(config.Scope);
    const updateColsCheck = config.TrackedColumns.map((c) => `UPDATE(${qi(p, c)})`).join(' OR ');

    // Capture inserted and deleted once into typed table variables so SQL Server avoids
    // multi-scan virtual-table cardinality blowups across closure update/delete phases.
    const captureFieldMap = new Map<string, EntityFieldInfo>();
    const addCaptureField = (f: EntityFieldInfo | null | undefined): void => {
        if (f && !captureFieldMap.has(f.Name.toLowerCase())) {
            captureFieldMap.set(f.Name.toLowerCase(), f);
        }
    };
    addCaptureField(config.PrimaryKeyField);
    addCaptureField(config.ParentField);
    addCaptureField(config.InheritanceColumnField);
    for (const colName of config.TrackedColumns) {
        const match = (config.Entity.Fields ?? []).find(
            (f) => !f.IsVirtual && f.Name.trim().toLowerCase() === colName.trim().toLowerCase()
        );
        addCaptureField(match);
    }
    const captureFields = [...captureFieldMap.values()];
    const captureColList = captureFields.map((f) => qi(p, f.Name)).join(', ');
    const insDecl = buildSqlServerRowCaptureTableDecl('@Ins', captureFields, [config.PrimaryKeyField]);
    const delDecl = buildSqlServerRowCaptureTableDecl('@Del', captureFields, [config.PrimaryKeyField]);

    const hasConditionalInheritance = Boolean(config.InheritanceColumnField || config.InheritanceCondition);
    const physicalCycleGuardLines: string[] = hasConditionalInheritance
        ? [
              ``,
              `    IF @InsCount > 0 AND (@DelCount = 0 OR UPDATE(${parentCol}))`,
              `    BEGIN`,
              `        DECLARE @HasPhysicalCycle BIT = 0;`,
              `        ;WITH _phys_anc AS (`,
              `            SELECT`,
              `                i.${pkCol} AS StartID,`,
              `                i.${parentCol} AS AncID,`,
              `                CONVERT(NVARCHAR(MAX), LOWER(CONVERT(NVARCHAR(36), i.${pkCol}))) AS VisitedPath`,
              `            FROM @Ins AS i`,
              `            WHERE i.${parentCol} IS NOT NULL`,
              `              AND (`,
              `                  NOT EXISTS (SELECT 1 FROM @Del AS d WHERE d.${pkCol} = i.${pkCol})`,
              `                  OR EXISTS (`,
              `                      SELECT 1 FROM @Del AS d`,
              `                      WHERE d.${pkCol} = i.${pkCol}`,
              `                        AND (d.${parentCol} <> i.${parentCol} OR d.${parentCol} IS NULL)`,
              `                  )`,
              `              )`,
              `            UNION ALL`,
              `            SELECT`,
              `                p.StartID,`,
              `                t.${parentCol} AS AncID,`,
              `                p.VisitedPath + N',' + LOWER(CONVERT(NVARCHAR(36), p.AncID))`,
              `            FROM _phys_anc AS p`,
              `            INNER JOIN ${tblRef} AS t ON t.${pkCol} = p.AncID`,
              `            WHERE t.${parentCol} IS NOT NULL`,
              `              AND p.AncID <> p.StartID`,
              `              AND CHARINDEX(LOWER(CONVERT(NVARCHAR(36), p.AncID)), p.VisitedPath) = 0`,
              `        )`,
              `        SELECT @HasPhysicalCycle = CASE WHEN EXISTS (SELECT 1 FROM _phys_anc WHERE AncID = StartID) THEN 1 ELSE 0 END`,
              `        OPTION (MAXRECURSION 0);`,
              `        IF @HasPhysicalCycle = 1`,
              `            THROW 50001, N'Hierarchy cycle detected in ${label}: target parent is within subtree.', 1;`,
              `    END;`,
          ]
        : [];

    const batches: string[] = [
        `GRANT SELECT ON ${tblRef} TO [mj_rls_trigger_exec];`,
        `DROP TRIGGER IF EXISTS ${legacyRef};`,
        [
            `SET ANSI_NULLS ON;`,
            `GO`,
            `SET QUOTED_IDENTIFIER ON;`,
            `GO`,
            `CREATE OR ALTER TRIGGER ${trigRef}`,
            `ON ${tblRef}`,
            `WITH EXECUTE AS N'mj_rls_trigger_exec'`,
            `AFTER INSERT, UPDATE, DELETE`,
            `AS`,
            `-- ${RLS_CLOSURE_TRIGGER_HASH_PREFIX} ${ruleHash}`,
            `BEGIN`,
            `    SET NOCOUNT ON;`,
            ``,
            `    ${insDecl}`,
            `    ${delDecl}`,
            ``,
            `    INSERT INTO @Ins (${captureColList})`,
            `    SELECT ${captureColList}`,
            `    FROM inserted;`,
            `    DECLARE @InsCount INT = @@ROWCOUNT;`,
            ``,
            `    INSERT INTO @Del (${captureColList})`,
            `    SELECT ${captureColList}`,
            `    FROM deleted;`,
            `    DECLARE @DelCount INT = @@ROWCOUNT;`,
            ``,
            `    IF @InsCount = 0 AND @DelCount = 0`,
            `        RETURN;`,
            ``,
            `    IF @InsCount > 0 AND EXISTS (SELECT 1 FROM @Ins AS i WHERE i.${pkCol} = i.${parentCol})`,
            `        THROW 50001, N'Hierarchy cycle detected in ${label}: a record cannot be its own ancestor.', 1;`,
            ``,
            `    DECLARE @IsUpdate BIT = CASE WHEN @InsCount > 0 AND @DelCount > 0 THEN 1 ELSE 0 END;`,
            ``,
            `    IF @IsUpdate = 1`,
            `    BEGIN`,
            `        IF NOT (${updateColsCheck})`,
            `            RETURN;`,
            `    END;`,
            ``,
            `    DECLARE @LockRes INT;`,
            `    EXEC @LockRes = sp_getapplock`,
            `        @Resource = N'${lockRes}',`,
            `        @LockMode = 'Exclusive',`,
            `        @LockOwner = 'Transaction',`,
            `        @LockTimeout = 30000;`,
            `    IF @LockRes < 0`,
            `        THROW 50002, N'Failed to acquire hierarchy closure lock for ${label}.', 1;`,
            ...physicalCycleGuardLines,
            ``,
            `    IF @IsUpdate = 1`,
            `    BEGIN`,
            `        IF NOT EXISTS (`,
            `            SELECT 1`,
            `            FROM @Ins AS i`,
            `            INNER JOIN @Del AS d ON i.${pkCol} = d.${pkCol}`,
            `            CROSS APPLY (SELECT (${effInserted}) AS NewEff, (${effDeleted}) AS OldEff) AS eff`,
            `            WHERE eff.NewEff <> eff.OldEff`,
            `               OR (eff.NewEff IS NULL AND eff.OldEff IS NOT NULL)`,
            `               OR (eff.NewEff IS NOT NULL AND eff.OldEff IS NULL)`,
            `        )`,
            `            RETURN;`,
            `    END;`,
            ``,
            `    DECLARE @DeletedIds TABLE (ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY);`,
            `    DECLARE @InsertedIds TABLE (ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY, NewParentID UNIQUEIDENTIFIER NULL);`,
            `    DECLARE @MovedIds TABLE (ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY, NewParentID UNIQUEIDENTIFIER NULL);`,
            `    DECLARE @Reattach TABLE (ChildID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY, NewParentID UNIQUEIDENTIFIER NOT NULL);`,
            ``,
            `    IF @DelCount > 0`,
            `    BEGIN`,
            `        INSERT INTO @DeletedIds (ID)`,
            `        SELECT d.${pkCol}`,
            `        FROM @Del AS d`,
            `        WHERE @InsCount = 0 OR NOT EXISTS (SELECT 1 FROM @Ins AS i WHERE i.${pkCol} = d.${pkCol});`,
            `    END;`,
            ``,
            `    IF @InsCount > 0`,
            `    BEGIN`,
            `        INSERT INTO @InsertedIds (ID, NewParentID)`,
            `        SELECT i.${pkCol}, ${effInserted}`,
            `        FROM @Ins AS i`,
            `        WHERE @DelCount = 0 OR NOT EXISTS (SELECT 1 FROM @Del AS d WHERE d.${pkCol} = i.${pkCol});`,
            `    END;`,
            ``,
            `    IF @IsUpdate = 1`,
            `    BEGIN`,
            `        INSERT INTO @MovedIds (ID, NewParentID)`,
            `        SELECT i.${pkCol}, eff.NewEff`,
            `        FROM @Ins AS i`,
            `        INNER JOIN @Del AS d ON i.${pkCol} = d.${pkCol}`,
            `        CROSS APPLY (SELECT (${effInserted}) AS NewEff, (${effDeleted}) AS OldEff) AS eff`,
            `        WHERE eff.NewEff <> eff.OldEff`,
            `           OR (eff.NewEff IS NULL AND eff.OldEff IS NOT NULL)`,
            `           OR (eff.NewEff IS NOT NULL AND eff.OldEff IS NULL);`,
            `    END;`,
            ``,
            `    INSERT INTO @Reattach (ChildID, NewParentID)`,
            `    SELECT [ID], [NewParentID] FROM @InsertedIds WHERE [NewParentID] IS NOT NULL`,
            `    UNION ALL`,
            `    SELECT [ID], [NewParentID] FROM @MovedIds WHERE [NewParentID] IS NOT NULL;`,
            ``,
            `    IF EXISTS (SELECT 1 FROM @Reattach WHERE ChildID = NewParentID)`,
            `        THROW 50001, N'Hierarchy cycle detected in ${label}: a record cannot be its own ancestor.', 1;`,
            ``,
            `    IF EXISTS (SELECT 1 FROM @DeletedIds)`,
            `    BEGIN`,
            `        DELETE rhc`,
            `        FROM ${rhcRef} AS rhc`,
            `        WHERE rhc.[EntityID] = '${entityIdUpper}'`,
            `          AND rhc.[InheritanceScope] = N'${scopeLit}'`,
            `          AND (`,
            `              EXISTS (SELECT 1 FROM @DeletedIds AS del WHERE del.ID = rhc.[AncestorUUID])`,
            `              OR EXISTS (SELECT 1 FROM @DeletedIds AS del WHERE del.ID = rhc.[DescendantUUID])`,
            `          );`,
            `    END;`,
            ``,
            `    IF EXISTS (SELECT 1 FROM @MovedIds)`,
            `    BEGIN`,
            `        DELETE rhc`,
            `        FROM ${rhcRef} AS rhc`,
            `        WHERE rhc.[EntityID] = '${entityIdUpper}'`,
            `          AND rhc.[InheritanceScope] = N'${scopeLit}'`,
            `          AND rhc.[Depth] > 0`,
            `          AND EXISTS (`,
            `              SELECT 1`,
            `              FROM @MovedIds AS m`,
            `              INNER JOIN ${rhcRef} AS up`,
            `                  ON up.[EntityID] = '${entityIdUpper}'`,
            `                 AND up.[InheritanceScope] = N'${scopeLit}'`,
            `                 AND up.[DescendantUUID] = m.ID`,
            `                 AND up.[AncestorUUID] = rhc.[AncestorUUID]`,
            `                 AND up.[Depth] > 0`,
            `              INNER JOIN ${rhcRef} AS dn`,
            `                  ON dn.[EntityID] = '${entityIdUpper}'`,
            `                 AND dn.[InheritanceScope] = N'${scopeLit}'`,
            `                 AND dn.[AncestorUUID] = m.ID`,
            `                 AND dn.[DescendantUUID] = rhc.[DescendantUUID]`,
            `          );`,
            `    END;`,
            ``,
            `    IF EXISTS (SELECT 1 FROM @InsertedIds)`,
            `    BEGIN`,
            `        INSERT INTO ${rhcRef}`,
            `            ([EntityID], [AncestorUUID], [DescendantUUID], [AncestorKey], [DescendantKey], [Depth], [InheritanceScope])`,
            `        SELECT`,
            `            '${entityIdUpper}',`,
            `            ins.ID,`,
            `            ins.ID,`,
            `            LOWER(CONVERT(NVARCHAR(36), ins.ID)),`,
            `            LOWER(CONVERT(NVARCHAR(36), ins.ID)),`,
            `            0,`,
            `            N'${scopeLit}'`,
            `        FROM @InsertedIds AS ins`,
            `        WHERE NOT EXISTS (`,
            `            SELECT 1 FROM ${rhcRef} AS ex`,
            `            WHERE ex.[EntityID] = '${entityIdUpper}'`,
            `              AND ex.[InheritanceScope] = N'${scopeLit}'`,
            `              AND ex.[AncestorKey] = LOWER(CONVERT(NVARCHAR(36), ins.ID))`,
            `              AND ex.[DescendantKey] = LOWER(CONVERT(NVARCHAR(36), ins.ID))`,
            `        );`,
            `    END;`,
            ``,
            `    DECLARE @Wave TABLE (ChildID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY, NewParentID UNIQUEIDENTIFIER NOT NULL);`,
            ``,
            `    WHILE EXISTS (SELECT 1 FROM @Reattach)`,
            `    BEGIN`,
            `        DELETE FROM @Wave;`,
            ``,
            `        INSERT INTO @Wave (ChildID, NewParentID)`,
            `        SELECT r.ChildID, r.NewParentID`,
            `        FROM @Reattach AS r`,
            `        WHERE NOT EXISTS (`,
            `            SELECT 1 FROM @Reattach AS r2 WHERE r2.ChildID = r.NewParentID`,
            `        );`,
            ``,
            `        IF NOT EXISTS (SELECT 1 FROM @Wave)`,
            `            THROW 50001, N'Hierarchy cycle detected in ${label}: cyclic parent chain.', 1;`,
            ``,
            `        IF EXISTS (`,
            `            SELECT 1`,
            `            FROM @Wave AS w`,
            `            INNER JOIN ${rhcRef} AS ex`,
            `                ON ex.[EntityID] = '${entityIdUpper}'`,
            `               AND ex.[InheritanceScope] = N'${scopeLit}'`,
            `               AND ex.[AncestorUUID] = w.ChildID`,
            `               AND ex.[DescendantUUID] = w.NewParentID`,
            `        )`,
            `            THROW 50001, N'Hierarchy cycle detected in ${label}: target parent is within subtree.', 1;`,
            ``,
            `        IF EXISTS (`,
            `            SELECT 1`,
            `            FROM @Wave AS w`,
            `            INNER JOIN ${rhcRef} AS anc`,
            `                ON anc.[EntityID] = '${entityIdUpper}'`,
            `               AND anc.[InheritanceScope] = N'${scopeLit}'`,
            `               AND anc.[DescendantUUID] = w.NewParentID`,
            `            INNER JOIN ${rhcRef} AS dsc`,
            `                ON dsc.[EntityID] = '${entityIdUpper}'`,
            `               AND dsc.[InheritanceScope] = N'${scopeLit}'`,
            `               AND dsc.[AncestorUUID] = w.ChildID`,
            `            WHERE anc.[Depth] + 1 + dsc.[Depth] > ${config.MaxClosureDepth}`,
            `        )`,
            `            THROW 50001, N'Hierarchy maximum depth (${config.MaxClosureDepth}) exceeded in ${label}.', 1;`,
            ``,
            `        INSERT INTO ${rhcRef}`,
            `            ([EntityID], [AncestorUUID], [DescendantUUID], [AncestorKey], [DescendantKey], [Depth], [InheritanceScope])`,
            `        SELECT`,
            `            '${entityIdUpper}',`,
            `            anc.[AncestorUUID],`,
            `            dsc.[DescendantUUID],`,
            `            anc.[AncestorKey],`,
            `            dsc.[DescendantKey],`,
            `            MIN(anc.[Depth] + 1 + dsc.[Depth]),`,
            `            N'${scopeLit}'`,
            `        FROM @Wave AS w`,
            `        INNER JOIN ${rhcRef} AS anc`,
            `            ON anc.[EntityID] = '${entityIdUpper}'`,
            `           AND anc.[InheritanceScope] = N'${scopeLit}'`,
            `           AND anc.[DescendantUUID] = w.NewParentID`,
            `        INNER JOIN ${rhcRef} AS dsc`,
            `            ON dsc.[EntityID] = '${entityIdUpper}'`,
            `           AND dsc.[InheritanceScope] = N'${scopeLit}'`,
            `           AND dsc.[AncestorUUID] = w.ChildID`,
            `        WHERE NOT EXISTS (`,
            `            SELECT 1 FROM ${rhcRef} AS ex`,
            `            WHERE ex.[EntityID] = '${entityIdUpper}'`,
            `              AND ex.[InheritanceScope] = N'${scopeLit}'`,
            `              AND ex.[AncestorKey] = anc.[AncestorKey]`,
            `              AND ex.[DescendantKey] = dsc.[DescendantKey]`,
            `        )`,
            `        GROUP BY anc.[AncestorUUID], dsc.[DescendantUUID], anc.[AncestorKey], dsc.[DescendantKey];`,
            ``,
            `        DELETE r`,
            `        FROM @Reattach AS r`,
            `        INNER JOIN @Wave AS w ON w.ChildID = r.ChildID;`,
            `    END;`,
            `END;`,
        ].join('\n'),
    ];

    return batches.join('\nGO\n');
}

function compilePostgreSQLHierarchyClosureDDL(
    config: ValidatedHierarchyClosureConfig,
    coreSchema: string,
    bypassRoleRaw: string,
    triggerBaseName: string,
    legacyTriggerName: string,
    ruleHash: string
): string {
    const p = 'postgresql' as const;
    const entityIdUpper = config.Entity.ID.toUpperCase();
    const schemaQ = qi(p, config.Entity.SchemaName);
    const tblRef = qSchema(p, config.Entity.SchemaName, config.Entity.BaseTable);
    const coreSchemaQ = qi(p, coreSchema);
    const fnName = `${triggerBaseName}_func`;
    const fnRef = qSchema(p, config.Entity.SchemaName, fnName);
    const applyFnRef = qSchema(p, coreSchema, 'fn_mj_rls_apply_hierarchy_closure_delta');
    const pkCol = qi(p, config.PrimaryKeyField.Name);
    const parentCol = qi(p, config.ParentField.Name);
    const effNew = CompileEffectiveParentSql(config, p, 'n');
    const effOld = CompileEffectiveParentSql(config, p, 'o');
    const label = escSqlString(`${config.Entity.Name} (${config.ParentField.Name})`);
    const scopeLit = escSqlString(config.Scope);
    const bypassEsc = escSqlString(bypassRoleRaw);
    const commentText = escSqlString(`${RLS_CLOSURE_TRIGGER_HASH_PREFIX} ${ruleHash}`);
    const hasConditionalInheritance = Boolean(config.InheritanceColumnField || config.InheritanceCondition);
    const buildPgPhysicalCycleLines = (isUpdate: boolean): string[] => {
        if (!hasConditionalInheritance) {
            return [];
        }
        const lockAcquisition = isUpdate
            ? [
                  `        IF EXISTS (SELECT 1 FROM new_tbl AS n INNER JOIN old_tbl AS o ON o.${pkCol} = n.${pkCol} WHERE o.${parentCol} IS DISTINCT FROM n.${parentCol}) THEN`,
                  `            PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('MJ_RHC'), pg_catalog.hashtext(('${entityIdUpper}'::uuid)::text || ':' || '${scopeLit}'));`,
                  `        END IF;`,
              ]
            : [
                  `        PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('MJ_RHC'), pg_catalog.hashtext(('${entityIdUpper}'::uuid)::text || ':' || '${scopeLit}'));`,
              ];
        const extraLines = isUpdate
            ? [`                  AND EXISTS (SELECT 1 FROM old_tbl AS o WHERE o.${pkCol} = n.${pkCol} AND o.${parentCol} IS DISTINCT FROM n.${parentCol})`]
            : [];
        return [
            ...lockAcquisition,
            `        IF EXISTS (`,
            `            WITH RECURSIVE phys_anc AS (`,
            `                SELECT n.${pkCol} AS start_id, n.${parentCol} AS anc_id, ARRAY[n.${pkCol}] AS path`,
            `                FROM new_tbl AS n`,
            `                WHERE n.${parentCol} IS NOT NULL`,
            ...extraLines,
            `                UNION ALL`,
            `                SELECT p.start_id, t.${parentCol}, p.path || p.anc_id`,
            `                FROM phys_anc AS p`,
            `                INNER JOIN ${tblRef} AS t ON t.${pkCol} = p.anc_id`,
            `                WHERE t.${parentCol} IS NOT NULL`,
            `                  AND p.anc_id <> p.start_id`,
            `                  AND NOT (p.anc_id = ANY(p.path))`,
            `            )`,
            `            SELECT 1 FROM phys_anc WHERE anc_id = start_id`,
            `        ) THEN`,
            `            RAISE EXCEPTION 'Hierarchy cycle detected in ${label}: target parent is within subtree.'`,
            `                USING ERRCODE = 'check_violation';`,
            `        END IF;`,
        ];
    };
    const pgInsertCycleLines = buildPgPhysicalCycleLines(false);
    const pgUpdateCycleLines = buildPgPhysicalCycleLines(true);

    const stmts: string[] = [
        [
            `CREATE OR REPLACE FUNCTION ${fnRef}()`,
            `RETURNS TRIGGER`,
            `LANGUAGE plpgsql`,
            `SECURITY DEFINER`,
            `SET search_path = pg_catalog, ${coreSchemaQ}, ${schemaQ}, pg_temp`,
            `AS $fn$`,
            `-- ${RLS_CLOSURE_TRIGGER_HASH_PREFIX} ${ruleHash}`,
            `DECLARE`,
            `    v_deleted_ids UUID[] := ARRAY[]::uuid[];`,
            `    v_inserted_ids UUID[] := ARRAY[]::uuid[];`,
            `    v_inserted_parents UUID[] := ARRAY[]::uuid[];`,
            `    v_moved_ids UUID[] := ARRAY[]::uuid[];`,
            `    v_moved_parents UUID[] := ARRAY[]::uuid[];`,
            `BEGIN`,
            `    IF TG_OP IN ('INSERT', 'UPDATE') THEN`,
            `        IF EXISTS (SELECT 1 FROM new_tbl AS n WHERE n.${pkCol} = n.${parentCol}) THEN`,
            `            RAISE EXCEPTION 'Hierarchy cycle detected in ${label}: a record cannot be its own ancestor.'`,
            `                USING ERRCODE = 'check_violation';`,
            `        END IF;`,
            `    END IF;`,
            ``,
            `    IF TG_OP = 'DELETE' THEN`,
            `        SELECT COALESCE(array_agg(o.${pkCol}), ARRAY[]::uuid[])`,
            `        INTO v_deleted_ids`,
            `        FROM old_tbl AS o;`,
            `    ELSIF TG_OP = 'INSERT' THEN`,
            ...pgInsertCycleLines,
            `        SELECT`,
            `            COALESCE(array_agg(n.${pkCol}), ARRAY[]::uuid[]),`,
            `            COALESCE(array_agg(${effNew}), ARRAY[]::uuid[])`,
            `        INTO v_inserted_ids, v_inserted_parents`,
            `        FROM new_tbl AS n;`,
            `    ELSIF TG_OP = 'UPDATE' THEN`,
            ...pgUpdateCycleLines,
            `        IF NOT EXISTS (`,
            `            SELECT 1`,
            `            FROM new_tbl AS n`,
            `            INNER JOIN old_tbl AS o ON o.${pkCol} = n.${pkCol}`,
            `            WHERE (${effNew}) IS DISTINCT FROM (${effOld})`,
            `        ) THEN`,
            `            RETURN NULL;`,
            `        END IF;`,
            ``,
            `        SELECT COALESCE(array_agg(o.${pkCol}), ARRAY[]::uuid[])`,
            `        INTO v_deleted_ids`,
            `        FROM old_tbl AS o`,
            `        WHERE NOT EXISTS (SELECT 1 FROM new_tbl AS n WHERE n.${pkCol} = o.${pkCol});`,
            ``,
            `        SELECT`,
            `            COALESCE(array_agg(n.${pkCol}), ARRAY[]::uuid[]),`,
            `            COALESCE(array_agg(${effNew}), ARRAY[]::uuid[])`,
            `        INTO v_inserted_ids, v_inserted_parents`,
            `        FROM new_tbl AS n`,
            `        WHERE NOT EXISTS (SELECT 1 FROM old_tbl AS o WHERE o.${pkCol} = n.${pkCol});`,
            ``,
            `        SELECT`,
            `            COALESCE(array_agg(n.${pkCol}), ARRAY[]::uuid[]),`,
            `            COALESCE(array_agg(${effNew}), ARRAY[]::uuid[])`,
            `        INTO v_moved_ids, v_moved_parents`,
            `        FROM new_tbl AS n`,
            `        INNER JOIN old_tbl AS o ON o.${pkCol} = n.${pkCol}`,
            `        WHERE (${effNew}) IS DISTINCT FROM (${effOld});`,
            `    END IF;`,
            ``,
            `    IF COALESCE(array_length(v_deleted_ids, 1), 0) = 0`,
            `       AND COALESCE(array_length(v_inserted_ids, 1), 0) = 0`,
            `       AND COALESCE(array_length(v_moved_ids, 1), 0) = 0 THEN`,
            `        RETURN NULL;`,
            `    END IF;`,
            ``,
            `    PERFORM ${applyFnRef}(`,
            `        '${entityIdUpper}'::uuid,`,
            `        '${scopeLit}',`,
            `        ${config.MaxClosureDepth},`,
            `        '${label}',`,
            `        v_deleted_ids,`,
            `        v_inserted_ids,`,
            `        v_inserted_parents,`,
            `        v_moved_ids,`,
            `        v_moved_parents`,
            `    );`,
            ``,
            `    RETURN NULL;`,
            `END;`,
            `$fn$;`,
        ].join('\n'),
        `COMMENT ON FUNCTION ${fnRef}() IS '${commentText}';`,
        `REVOKE ALL ON FUNCTION ${fnRef}() FROM PUBLIC;`,
        `DROP TRIGGER IF EXISTS ${qi(p, legacyTriggerName)} ON ${tblRef};`,
        `DROP TRIGGER IF EXISTS ${qi(p, `${legacyTriggerName}_ins`)} ON ${tblRef};`,
        `DROP TRIGGER IF EXISTS ${qi(p, `${legacyTriggerName}_upd`)} ON ${tblRef};`,
        `DROP TRIGGER IF EXISTS ${qi(p, `${legacyTriggerName}_del`)} ON ${tblRef};`,
        `DROP TRIGGER IF EXISTS ${qi(p, `${triggerBaseName}_ins`)} ON ${tblRef};`,
        `DROP TRIGGER IF EXISTS ${qi(p, `${triggerBaseName}_upd`)} ON ${tblRef};`,
        `DROP TRIGGER IF EXISTS ${qi(p, `${triggerBaseName}_del`)} ON ${tblRef};`,
        [
            `CREATE TRIGGER ${qi(p, `${triggerBaseName}_ins`)}`,
            `AFTER INSERT ON ${tblRef}`,
            `REFERENCING NEW TABLE AS new_tbl`,
            `FOR EACH STATEMENT`,
            `EXECUTE FUNCTION ${fnRef}();`,
        ].join('\n'),
        [
            `CREATE TRIGGER ${qi(p, `${triggerBaseName}_upd`)}`,
            `AFTER UPDATE ON ${tblRef}`,
            `REFERENCING OLD TABLE AS old_tbl NEW TABLE AS new_tbl`,
            `FOR EACH STATEMENT`,
            `EXECUTE FUNCTION ${fnRef}();`,
        ].join('\n'),
        [
            `CREATE TRIGGER ${qi(p, `${triggerBaseName}_del`)}`,
            `AFTER DELETE ON ${tblRef}`,
            `REFERENCING OLD TABLE AS old_tbl`,
            `FOR EACH STATEMENT`,
            `EXECUTE FUNCTION ${fnRef}();`,
        ].join('\n'),
        [
            `DO $mj_rls_priv$`,
            `DECLARE`,
            `    v_had_create BOOLEAN;`,
            `BEGIN`,
            `    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = '${bypassEsc}') THEN`,
            `        GRANT USAGE ON SCHEMA ${schemaQ} TO ${qi(p, bypassRoleRaw)};`,
            `        GRANT SELECT ON ${tblRef} TO ${qi(p, bypassRoleRaw)};`,
            `        IF pg_has_role(current_user, '${bypassEsc}', 'MEMBER') THEN`,
            `            SELECT pg_catalog.has_schema_privilege(r.oid, pg_catalog.to_regnamespace('${escSqlString(schemaQ)}'), 'CREATE')`,
            `            INTO v_had_create`,
            `            FROM pg_catalog.pg_roles r`,
            `            WHERE r.rolname = '${bypassEsc}';`,
            `            IF NOT COALESCE(v_had_create, FALSE) THEN`,
            `                GRANT CREATE ON SCHEMA ${schemaQ} TO ${qi(p, bypassRoleRaw)};`,
            `            END IF;`,
            `            ALTER FUNCTION ${fnRef}() OWNER TO ${qi(p, bypassRoleRaw)};`,
            `            IF NOT COALESCE(v_had_create, FALSE) THEN`,
            `                REVOKE CREATE ON SCHEMA ${schemaQ} FROM ${qi(p, bypassRoleRaw)};`,
            `            END IF;`,
            `        END IF;`,
            `    END IF;`,
            `END $mj_rls_priv$;`,
        ].join('\n'),
    ];

    return stmts.join('\n\n');
}

/**
 * Compiles one consolidated idempotent trigger per `SourceEntityID` handling all active
 * Tier-1 `EntityAccessPolicy` rules (`Owner`, `Company`, `Organization`, `TeamJoin`)
 * sourcing from `sourceEntity`.
 */
export function CompileEntityAccessPolicyTriggerDDL(
    policies: readonly ValidatedEntityAccessPolicy[],
    platform: DatabasePlatform,
    options?: { readonly CoreSchema?: string; readonly BypassRoleName?: string }
): CompiledTriggerArtifact {
    if (policies.length === 0) {
        throw new Error('CompileEntityAccessPolicyTriggerDDL requires at least one validated Tier-1 policy.');
    }
    const coreSchema = ValidateSqlIdentifierOrThrow(
        options?.CoreSchema?.trim() || MjCoreSchema() || '__mj',
        'CompileEntityAccessPolicyTriggerDDL.CoreSchema'
    );
    const bypassRole = ValidateSqlIdentifierOrThrow(
        options?.BypassRoleName?.trim() || 'mj_rls_bypass',
        'CompileEntityAccessPolicyTriggerDDL.BypassRoleName'
    );
    const sourceEntity = policies[0].SourceEntity;
    if (!IsValidUUID(sourceEntity.ID)) {
        throw new Error(`CompileEntityAccessPolicyTriggerDDL: invalid SourceEntity.ID '${String(sourceEntity.ID)}'.`);
    }
    ValidateSqlIdentifierOrThrow(sourceEntity.SchemaName, 'SourceEntity.SchemaName');
    ValidateSqlIdentifierOrThrow(sourceEntity.BaseTable, 'SourceEntity.BaseTable');
    const triggerName = BuildPolicyProjectionTriggerName(sourceEntity.BaseTable, platform);

    const sortedPolicies = [...policies].sort((a, b) => {
        if (!IsValidUUID(a.TargetEntity.ID) || !IsValidUUID(b.TargetEntity.ID)) {
            throw new Error('CompileEntityAccessPolicyTriggerDDL: TargetEntity.ID must be a valid UUID.');
        }
        const seqDiff = (a.Policy.Sequence ?? 0) - (b.Policy.Sequence ?? 0);
        if (seqDiff !== 0) return seqDiff;
        return ordinalCompare(a.Policy.Name ?? a.Policy.ID ?? '', b.Policy.Name ?? b.Policy.ID ?? '');
    });

    const ruleHash = computeRuleHash(RLS_POLICY_TRIGGER_HASH_PREFIX, {
        platform,
        coreSchema,
        bypassRole,
        sourceEntityId: sourceEntity.ID.toUpperCase(),
        sourceSchema: sourceEntity.SchemaName,
        sourceTable: sourceEntity.BaseTable,
        policies: sortedPolicies.map((vp) => ({
            entityId: vp.TargetEntity.ID.toUpperCase(),
            policyKind: vp.Policy.PolicyKind,
            sourceKind: vp.SourceKind,
            targetField: vp.TargetRecordFieldInfo.Name,
            principalType: vp.Policy.PrincipalSourceType,
            principalIdField: vp.PrincipalIDFieldInfo?.Name ?? null,
            visibilityField: vp.VisibilityFieldInfo?.Name ?? null,
            visibilityTierMap: vp.VisibilityTierMap,
            defaultTier: vp.Policy.DefaultMaxVisibilityTier,
            inheritUpHierarchy: Boolean(vp.Policy.InheritUpHierarchy),
            propagatesToLinked: Boolean(vp.Policy.PropagatesToLinked),
            canRead: Boolean(vp.Policy.CanRead),
            canUpdate: Boolean(vp.Policy.CanUpdate),
            canDelete: Boolean(vp.Policy.CanDelete),
            canShare: Boolean(vp.Policy.CanShare),
            conditionRules: vp.ConditionRules,
        })),
    });

    const ddl =
        platform === 'postgresql'
            ? compilePostgreSQLEntityAccessPolicyDDL(sortedPolicies, coreSchema, bypassRole, triggerName, ruleHash)
            : compileSQLServerEntityAccessPolicyDDL(sortedPolicies, coreSchema, triggerName, ruleHash);

    return {
        ArtifactKind: 'EntityAccessPolicy',
        Key: `${sourceEntity.SchemaName.toLowerCase()}.${triggerName.toLowerCase()}`,
        EntityID: sourceEntity.ID,
        EntityName: sourceEntity.Name,
        SchemaName: sourceEntity.SchemaName,
        BaseTable: sourceEntity.BaseTable,
        TriggerName: triggerName,
        RuleHash: ruleHash,
        DDL: ddl,
    };
}

function collectTrackedSourceColumns(
    sourceEntity: EntityInfo,
    policies: readonly ValidatedEntityAccessPolicy[]
): string[] {
    const cols = new Map<string, string>();
    const add = (col: string): void => {
        if (!cols.has(col.toLowerCase())) {
            cols.set(col.toLowerCase(), col);
        }
    };
    for (const pk of (sourceEntity.PrimaryKeys ?? []).filter((f) => !f.IsVirtual)) {
        add(pk.Name);
    }
    for (const vp of policies) {
        add(vp.TargetRecordFieldInfo.Name);
        if (vp.PrincipalIDFieldInfo) add(vp.PrincipalIDFieldInfo.Name);
        if (vp.VisibilityFieldInfo) add(vp.VisibilityFieldInfo.Name);
        for (const r of vp.ConditionRules) {
            add(r.Field);
        }
    }
    return [...cols.values()].sort(ordinalCompare);
}

function compileSQLServerEntityAccessPolicyDDL(
    policies: readonly ValidatedEntityAccessPolicy[],
    coreSchema: string,
    triggerName: string,
    ruleHash: string
): string {
    const p = 'sqlserver' as const;
    const sourceEntity = policies[0].SourceEntity;
    const sourceEntityIdUpper = sourceEntity.ID.toUpperCase();
    const tblRef = qSchema(p, sourceEntity.SchemaName, sourceEntity.BaseTable);
    const trigRef = qSchema(p, sourceEntity.SchemaName, triggerName);
    const ragRef = qSchema(p, coreSchema, 'RecordAccessGrant');
    const sourceKeyInsertExpr = BuildSourceRecordKeyExprSql(p, coreSchema, sourceEntity, 'i');
    const sourceKeyDeltaExpr = BuildSourceRecordKeyExprSql(p, coreSchema, sourceEntity, 'src');
    const trackedCols = collectTrackedSourceColumns(sourceEntity, policies);
    const updateCheckExpr = trackedCols.map((c) => `UPDATE(${qi(p, c)})`).join(' OR ');
    const distinctSourceKinds = [...new Set(policies.map((vp) => vp.SourceKind))].sort();
    const sourceKindsInClause = distinctSourceKinds.map((sk) => `N'${escSqlString(sk)}'`).join(', ');

    const pkFields = (sourceEntity.PrimaryKeys ?? []).filter((f) => !f.IsVirtual);
    if (pkFields.length === 0) {
        throw new Error(`Entity '${sourceEntity.Name}' requires physical primary key column(s) for projection triggers.`);
    }
    const pkDeltaSelect = pkFields.map((f) => qi(p, f.Name)).join(', ');

    const trackedFields = trackedCols
        .map((c) =>
            (sourceEntity.Fields ?? []).find(
                (f) => !f.IsVirtual && f.Name.trim().toLowerCase() === c.trim().toLowerCase()
            )
        )
        .filter((f): f is EntityFieldInfo => Boolean(f));
    const insCaptureColList = trackedFields.map((f) => qi(p, f.Name)).join(', ');
    const insDecl = buildSqlServerRowCaptureTableDecl('@Ins', trackedFields, pkFields);
    const delDecl = buildSqlServerRowCaptureTableDecl('@Del', pkFields, pkFields);

    const selectBranches = policies.map((vp) => {
        const pol = vp.Policy;
        const { uuidExpr, keyExpr } = BuildFieldRecordUuidAndKeyExpr(
            p,
            coreSchema,
            vp.TargetRecordFieldInfo,
            `i.${qi(p, vp.TargetRecordFieldInfo.Name)}`
        );
        const principalType = pol.PrincipalSourceType!;
        const isPublic = principalType === 'Public';
        const pIdExpr = isPublic
            ? 'CAST(NULL AS UNIQUEIDENTIFIER)'
            : vp.PrincipalIDFieldInfo
              ? CompileSafePrincipalUuidExprSql(p, vp.PrincipalIDFieldInfo, `i.${qi(p, vp.PrincipalIDFieldInfo.Name)}`)
              : 'CAST(NULL AS UNIQUEIDENTIFIER)';
        const tierExpr = CompileVisibilityTierSql(
            vp.VisibilityFieldInfo,
            vp.VisibilityTierMap,
            pol.DefaultMaxVisibilityTier,
            p,
            'i'
        );
        const condSql = CompileConditionRulesSql(vp.ConditionRules, sourceEntity, p, 'i');
        const whereList = [
            `i.${qi(p, vp.TargetRecordFieldInfo.Name)} IS NOT NULL`,
            `DATALENGTH(${keyExpr}) > 0`,
        ];
        if (!isPublic && vp.PrincipalIDFieldInfo) {
            whereList.push(`${pIdExpr} IS NOT NULL`);
        }
        if (condSql) {
            whereList.push(`(${condSql})`);
        }
        return [
            `SELECT`,
            `    CAST('${vp.TargetEntity.ID.toUpperCase()}' AS UNIQUEIDENTIFIER) AS [EntityID],`,
            `    ${uuidExpr} AS [RecordUUID],`,
            `    ${keyExpr} AS [RecordKey],`,
            `    CAST(N'${escSqlString(principalType)}' AS NVARCHAR(50)) AS [PrincipalType],`,
            `    ${pIdExpr} AS [PrincipalID],`,
            `    CAST(${pol.CanRead ? 1 : 0} AS BIT) AS [CanRead],`,
            `    CAST(${pol.CanUpdate ? 1 : 0} AS BIT) AS [CanUpdate],`,
            `    CAST(${pol.CanDelete ? 1 : 0} AS BIT) AS [CanDelete],`,
            `    CAST(${pol.CanShare ? 1 : 0} AS BIT) AS [CanShare],`,
            `    ${tierExpr} AS [MaxVisibilityTier],`,
            `    CAST(${pol.InheritUpHierarchy ? 1 : 0} AS BIT) AS [InheritUpHierarchy],`,
            `    CAST(${pol.PropagatesToLinked ? 1 : 0} AS BIT) AS [PropagatesToLinked],`,
            `    CAST(N'${escSqlString(vp.SourceKind)}' AS NVARCHAR(30)) AS [SourceKind],`,
            `    CAST('${sourceEntityIdUpper}' AS UNIQUEIDENTIFIER) AS [SourceEntityID],`,
            `    ${sourceKeyInsertExpr} AS [SourceRecordKey],`,
            `    CAST(NULL AS DATETIMEOFFSET(7)) AS [ExpiresAt]`,
            `FROM @Ins AS i`,
            `WHERE ${whereList.join('\n  AND ')}`,
        ].join('\n            ');
    });

    const batches: string[] = [
        `GRANT SELECT ON ${tblRef} TO [mj_rls_trigger_exec];`,
        [
            `SET ANSI_NULLS ON;`,
            `GO`,
            `SET QUOTED_IDENTIFIER ON;`,
            `GO`,
            `CREATE OR ALTER TRIGGER ${trigRef}`,
            `ON ${tblRef}`,
            `WITH EXECUTE AS N'mj_rls_trigger_exec'`,
            `AFTER INSERT, UPDATE, DELETE`,
            `AS`,
            `-- ${RLS_POLICY_TRIGGER_HASH_PREFIX} ${ruleHash}`,
            `BEGIN`,
            `    SET NOCOUNT ON;`,
            ``,
            `    ${insDecl}`,
            `    ${delDecl}`,
            ``,
            `    INSERT INTO @Ins (${insCaptureColList})`,
            `    SELECT ${insCaptureColList}`,
            `    FROM inserted;`,
            `    DECLARE @InsCount INT = @@ROWCOUNT;`,
            ``,
            `    INSERT INTO @Del (${pkDeltaSelect})`,
            `    SELECT ${pkDeltaSelect}`,
            `    FROM deleted;`,
            `    DECLARE @DelCount INT = @@ROWCOUNT;`,
            ``,
            `    IF @InsCount = 0 AND @DelCount = 0`,
            `        RETURN;`,
            ``,
            `    IF @InsCount > 0 AND @DelCount > 0`,
            `    BEGIN`,
            `        IF NOT (${updateCheckExpr})`,
            `            RETURN;`,
            `    END;`,
            ``,
            `    DECLARE @AffectedKeys TABLE (SourceKey NVARCHAR(${RECORD_ACCESS_SOURCE_KEY_MAX_LENGTH}) NOT NULL PRIMARY KEY);`,
            ``,
            `    IF @InsCount > 0 AND @DelCount > 0`,
            `    BEGIN`,
            `        INSERT INTO @AffectedKeys (SourceKey)`,
            `        SELECT DISTINCT ${sourceKeyDeltaExpr}`,
            `        FROM (`,
            `            SELECT ${pkDeltaSelect} FROM @Del`,
            `            UNION ALL`,
            `            SELECT ${pkDeltaSelect} FROM @Ins`,
            `        ) AS src;`,
            `    END`,
            `    ELSE IF @DelCount > 0`,
            `    BEGIN`,
            `        INSERT INTO @AffectedKeys (SourceKey)`,
            `        SELECT DISTINCT ${sourceKeyDeltaExpr}`,
            `        FROM @Del AS src;`,
            `    END`,
            `    ELSE`,
            `    BEGIN`,
            `        INSERT INTO @AffectedKeys (SourceKey)`,
            `        SELECT DISTINCT ${sourceKeyDeltaExpr}`,
            `        FROM @Ins AS src;`,
            `    END;`,
            ``,
            `    DELETE rag`,
            `    FROM ${ragRef} AS rag`,
            `    INNER JOIN @AffectedKeys AS ak`,
            `        ON rag.[SourceRecordKey] = ak.SourceKey`,
            `    WHERE rag.[SourceEntityID] = '${sourceEntityIdUpper}'`,
            `      AND rag.[SourceKind] IN (${sourceKindsInClause});`,
            ``,
            `    IF @InsCount > 0`,
            `    BEGIN`,
            `        INSERT INTO ${ragRef}`,
            `            ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],`,
            `             [CanRead], [CanUpdate], [CanDelete], [CanShare],`,
            `             [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],`,
            `             [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])`,
            `        SELECT`,
            `            u.[EntityID],`,
            `            u.[RecordUUID],`,
            `            u.[RecordKey],`,
            `            u.[PrincipalType],`,
            `            u.[PrincipalID],`,
            `            CAST(MAX(CAST(u.[CanRead] AS TINYINT)) AS BIT),`,
            `            CAST(MAX(CAST(u.[CanUpdate] AS TINYINT)) AS BIT),`,
            `            CAST(MAX(CAST(u.[CanDelete] AS TINYINT)) AS BIT),`,
            `            CAST(MAX(CAST(u.[CanShare] AS TINYINT)) AS BIT),`,
            `            CAST(MAX(u.[MaxVisibilityTier]) AS TINYINT),`,
            `            CAST(MAX(CAST(u.[InheritUpHierarchy] AS TINYINT)) AS BIT),`,
            `            CAST(MAX(CAST(u.[PropagatesToLinked] AS TINYINT)) AS BIT),`,
            `            u.[SourceKind],`,
            `            u.[SourceEntityID],`,
            `            u.[SourceRecordKey],`,
            `            MAX(u.[ExpiresAt])`,
            `        FROM (`,
            `            ${selectBranches.join('\n            UNION ALL\n            ')}`,
            `        ) AS u`,
            `        GROUP BY u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID], u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey];`,
            `    END;`,
            `END;`,
        ].join('\n'),
    ];

    return batches.join('\nGO\n');
}

function compilePostgreSQLEntityAccessPolicyDDL(
    policies: readonly ValidatedEntityAccessPolicy[],
    coreSchema: string,
    bypassRoleRaw: string,
    triggerBaseName: string,
    ruleHash: string
): string {
    const p = 'postgresql' as const;
    const sourceEntity = policies[0].SourceEntity;
    const sourceEntityIdUpper = sourceEntity.ID.toUpperCase();
    const schemaQ = qi(p, sourceEntity.SchemaName);
    const coreSchemaQ = qi(p, coreSchema);
    const tblRef = qSchema(p, sourceEntity.SchemaName, sourceEntity.BaseTable);
    const ragRef = qSchema(p, coreSchema, 'RecordAccessGrant');
    const fnName = `${triggerBaseName}_func`;
    const fnRef = qSchema(p, sourceEntity.SchemaName, fnName);
    const bypassEsc = escSqlString(bypassRoleRaw);
    const commentText = escSqlString(`${RLS_POLICY_TRIGGER_HASH_PREFIX} ${ruleHash}`);

    const pkFields = (sourceEntity.PrimaryKeys ?? []).filter((f) => !f.IsVirtual);
    if (pkFields.length === 0) {
        throw new Error(`Entity '${sourceEntity.Name}' requires physical primary key column(s) for projection triggers.`);
    }
    const pkJoinExpr = pkFields.map((f) => `n.${qi(p, f.Name)} = o.${qi(p, f.Name)}`).join(' AND ');
    const trackedCols = collectTrackedSourceColumns(sourceEntity, policies);
    const trackedDiffExpr = trackedCols
        .map((c) => `n.${qi(p, c)} IS DISTINCT FROM o.${qi(p, c)}`)
        .join(' OR ');

    const sourceKeyInsertExpr = BuildSourceRecordKeyExprSql(p, coreSchema, sourceEntity, 'i');
    const sourceKeyOldExpr = BuildSourceRecordKeyExprSql(p, coreSchema, sourceEntity, 'o');
    const sourceKeyNewExpr = BuildSourceRecordKeyExprSql(p, coreSchema, sourceEntity, 'n');
    const distinctSourceKinds = [...new Set(policies.map((vp) => vp.SourceKind))].sort();
    const sourceKindsInClause = distinctSourceKinds.map((sk) => `'${escSqlString(sk)}'`).join(', ');

    const selectBranches = policies.map((vp) => {
        const pol = vp.Policy;
        const { uuidExpr, keyExpr } = BuildFieldRecordUuidAndKeyExpr(
            p,
            coreSchema,
            vp.TargetRecordFieldInfo,
            `i.${qi(p, vp.TargetRecordFieldInfo.Name)}`
        );
        const principalType = pol.PrincipalSourceType!;
        const isPublic = principalType === 'Public';
        const pIdExpr = isPublic
            ? 'NULL::uuid'
            : vp.PrincipalIDFieldInfo
              ? CompileSafePrincipalUuidExprSql(p, vp.PrincipalIDFieldInfo, `i.${qi(p, vp.PrincipalIDFieldInfo.Name)}`)
              : 'NULL::uuid';
        const tierExpr = CompileVisibilityTierSql(
            vp.VisibilityFieldInfo,
            vp.VisibilityTierMap,
            pol.DefaultMaxVisibilityTier,
            p,
            'i'
        );
        const condSql = CompileConditionRulesSql(vp.ConditionRules, sourceEntity, p, 'i');
        const whereList = [
            `i.${qi(p, vp.TargetRecordFieldInfo.Name)} IS NOT NULL`,
            `char_length(${keyExpr}) > 0`,
        ];
        if (!isPublic && vp.PrincipalIDFieldInfo) {
            whereList.push(`${pIdExpr} IS NOT NULL`);
        }
        if (condSql) {
            whereList.push(`(${condSql})`);
        }
        return [
            `SELECT`,
            `    '${vp.TargetEntity.ID.toUpperCase()}'::uuid AS "EntityID",`,
            `    ${uuidExpr} AS "RecordUUID",`,
            `    ${keyExpr}::varchar(${RECORD_ACCESS_KEY_MAX_LENGTH}) AS "RecordKey",`,
            `    '${escSqlString(principalType)}'::varchar(50) AS "PrincipalType",`,
            `    ${pIdExpr} AS "PrincipalID",`,
            `    ${pol.CanRead ? 'TRUE' : 'FALSE'} AS "CanRead",`,
            `    ${pol.CanUpdate ? 'TRUE' : 'FALSE'} AS "CanUpdate",`,
            `    ${pol.CanDelete ? 'TRUE' : 'FALSE'} AS "CanDelete",`,
            `    ${pol.CanShare ? 'TRUE' : 'FALSE'} AS "CanShare",`,
            `    ${tierExpr} AS "MaxVisibilityTier",`,
            `    ${pol.InheritUpHierarchy ? 'TRUE' : 'FALSE'} AS "InheritUpHierarchy",`,
            `    ${pol.PropagatesToLinked ? 'TRUE' : 'FALSE'} AS "PropagatesToLinked",`,
            `    '${escSqlString(vp.SourceKind)}'::varchar(30) AS "SourceKind",`,
            `    '${sourceEntityIdUpper}'::uuid AS "SourceEntityID",`,
            `    ${sourceKeyInsertExpr}::varchar(${RECORD_ACCESS_SOURCE_KEY_MAX_LENGTH}) AS "SourceRecordKey",`,
            `    NULL::timestamptz AS "ExpiresAt"`,
            `FROM new_tbl AS i`,
            `WHERE ${whereList.join('\n  AND ')}`,
        ].join('\n        ');
    });

    const stmts: string[] = [
        [
            `CREATE OR REPLACE FUNCTION ${fnRef}()`,
            `RETURNS TRIGGER`,
            `LANGUAGE plpgsql`,
            `SECURITY DEFINER`,
            `SET search_path = pg_catalog, ${coreSchemaQ}, ${schemaQ}, pg_temp`,
            `AS $fn$`,
            `-- ${RLS_POLICY_TRIGGER_HASH_PREFIX} ${ruleHash}`,
            `BEGIN`,
            `    IF TG_OP = 'DELETE' THEN`,
            `        DELETE FROM ${ragRef} AS rag`,
            `        WHERE rag."SourceEntityID" = '${sourceEntityIdUpper}'::uuid`,
            `          AND rag."SourceKind" IN (${sourceKindsInClause})`,
            `          AND rag."SourceRecordKey" IN (SELECT DISTINCT ${sourceKeyOldExpr} FROM old_tbl AS o);`,
            `        RETURN NULL;`,
            `    END IF;`,
            ``,
            `    IF TG_OP = 'UPDATE' THEN`,
            `        IF NOT EXISTS (`,
            `            SELECT 1 FROM new_tbl AS n INNER JOIN old_tbl AS o ON ${pkJoinExpr} WHERE ${trackedDiffExpr}`,
            `        ) THEN`,
            `            RETURN NULL;`,
            `        END IF;`,
            `        DELETE FROM ${ragRef} AS rag`,
            `        WHERE rag."SourceEntityID" = '${sourceEntityIdUpper}'::uuid`,
            `          AND rag."SourceKind" IN (${sourceKindsInClause})`,
            `          AND rag."SourceRecordKey" IN (`,
            `              SELECT ${sourceKeyOldExpr} FROM old_tbl AS o`,
            `              UNION`,
            `              SELECT ${sourceKeyNewExpr} FROM new_tbl AS n`,
            `          );`,
            `    ELSE`,
            `        DELETE FROM ${ragRef} AS rag`,
            `        WHERE rag."SourceEntityID" = '${sourceEntityIdUpper}'::uuid`,
            `          AND rag."SourceKind" IN (${sourceKindsInClause})`,
            `          AND rag."SourceRecordKey" IN (SELECT DISTINCT ${sourceKeyNewExpr} FROM new_tbl AS n);`,
            `    END IF;`,
            ``,
            `    INSERT INTO ${ragRef}`,
            `        ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",`,
            `         "CanRead", "CanUpdate", "CanDelete", "CanShare",`,
            `         "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",`,
            `         "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")`,
            `    SELECT`,
            `        u."EntityID",`,
            `        u."RecordUUID",`,
            `        u."RecordKey",`,
            `        u."PrincipalType",`,
            `        u."PrincipalID",`,
            `        BOOL_OR(u."CanRead"),`,
            `        BOOL_OR(u."CanUpdate"),`,
            `        BOOL_OR(u."CanDelete"),`,
            `        BOOL_OR(u."CanShare"),`,
            `        CAST(MAX(u."MaxVisibilityTier") AS SMALLINT),`,
            `        BOOL_OR(u."InheritUpHierarchy"),`,
            `        BOOL_OR(u."PropagatesToLinked"),`,
            `        u."SourceKind",`,
            `        u."SourceEntityID",`,
            `        u."SourceRecordKey",`,
            `        MAX(u."ExpiresAt")`,
            `    FROM (`,
            `        ${selectBranches.join('\n        UNION ALL\n        ')}`,
            `    ) AS u`,
            `    GROUP BY u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID", u."SourceKind", u."SourceEntityID", u."SourceRecordKey";`,
            ``,
            `    RETURN NULL;`,
            `END;`,
            `$fn$;`,
        ].join('\n'),
        `COMMENT ON FUNCTION ${fnRef}() IS '${commentText}';`,
        `REVOKE ALL ON FUNCTION ${fnRef}() FROM PUBLIC;`,
        `DROP TRIGGER IF EXISTS ${qi(p, `${triggerBaseName}_ins`)} ON ${tblRef};`,
        `DROP TRIGGER IF EXISTS ${qi(p, `${triggerBaseName}_upd`)} ON ${tblRef};`,
        `DROP TRIGGER IF EXISTS ${qi(p, `${triggerBaseName}_del`)} ON ${tblRef};`,
        [
            `CREATE TRIGGER ${qi(p, `${triggerBaseName}_ins`)}`,
            `AFTER INSERT ON ${tblRef}`,
            `REFERENCING NEW TABLE AS new_tbl`,
            `FOR EACH STATEMENT`,
            `EXECUTE FUNCTION ${fnRef}();`,
        ].join('\n'),
        [
            `CREATE TRIGGER ${qi(p, `${triggerBaseName}_upd`)}`,
            `AFTER UPDATE ON ${tblRef}`,
            `REFERENCING OLD TABLE AS old_tbl NEW TABLE AS new_tbl`,
            `FOR EACH STATEMENT`,
            `EXECUTE FUNCTION ${fnRef}();`,
        ].join('\n'),
        [
            `CREATE TRIGGER ${qi(p, `${triggerBaseName}_del`)}`,
            `AFTER DELETE ON ${tblRef}`,
            `REFERENCING OLD TABLE AS old_tbl`,
            `FOR EACH STATEMENT`,
            `EXECUTE FUNCTION ${fnRef}();`,
        ].join('\n'),
        [
            `DO $mj_rls_priv$`,
            `DECLARE`,
            `    v_had_create BOOLEAN;`,
            `BEGIN`,
            `    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = '${bypassEsc}') THEN`,
            `        GRANT USAGE ON SCHEMA ${schemaQ} TO ${qi(p, bypassRoleRaw)};`,
            `        GRANT SELECT ON ${tblRef} TO ${qi(p, bypassRoleRaw)};`,
            `        IF pg_has_role(current_user, '${bypassEsc}', 'MEMBER') THEN`,
            `            SELECT pg_catalog.has_schema_privilege(r.oid, pg_catalog.to_regnamespace('${escSqlString(schemaQ)}'), 'CREATE')`,
            `            INTO v_had_create`,
            `            FROM pg_catalog.pg_roles r`,
            `            WHERE r.rolname = '${bypassEsc}';`,
            `            IF NOT COALESCE(v_had_create, FALSE) THEN`,
            `                GRANT CREATE ON SCHEMA ${schemaQ} TO ${qi(p, bypassRoleRaw)};`,
            `            END IF;`,
            `            ALTER FUNCTION ${fnRef}() OWNER TO ${qi(p, bypassRoleRaw)};`,
            `            IF NOT COALESCE(v_had_create, FALSE) THEN`,
            `                REVOKE CREATE ON SCHEMA ${schemaQ} FROM ${qi(p, bypassRoleRaw)};`,
            `            END IF;`,
            `        END IF;`,
            `    END IF;`,
            `END $mj_rls_priv$;`,
        ].join('\n'),
    ];

    return stmts.join('\n\n');
}

/**
 * Pure compilation pass over metadata `Entities` (`MaintainClosure` fields) and `EntityAccessPolicy`
 * entries. Validates everything fail-closed before returning compiled DDL triggers.
 */
export function CompileDeclarativeRecordAccessPlan(options: {
    readonly Entities: readonly EntityInfo[];
    readonly AccessPolicies: readonly EntityAccessPolicyInput[];
    readonly Platform: DatabasePlatform;
    readonly CoreSchema?: string;
    readonly BypassRoleName?: string;
}): CompiledDeclarativeRecordAccessPlan {
    const coreSchema = options.CoreSchema?.trim() || MjCoreSchema() || '__mj';
    const bypassRole = options.BypassRoleName?.trim() || 'mj_rls_bypass';
    const validationErrors: string[] = [];
    const closureTriggers: CompiledTriggerArtifact[] = [];
    const containmentIds = new Set<string>();

    // 1. Validate & compile MaintainClosure hierarchy triggers (reject duplicate (EntityID, Scope))
    const seenHierarchyKeys = new Set<string>();
    for (const entity of options.Entities) {
        if (entity.VirtualEntity) {
            continue;
        }
        for (const field of entity.Fields ?? []) {
            if (field.ConfigurationObject?.Hierarchy?.MaintainClosure !== true) {
                continue;
            }
            const hRes = ValidateEntityFieldHierarchyConfig(entity, field);
            if (!hRes.Valid || !hRes.Resolved) {
                validationErrors.push(...hRes.Errors);
                continue;
            }
            const hierKey = `${NormalizeUUID(entity.ID)}|${hRes.Resolved.Scope}`;
            if (seenHierarchyKeys.has(hierKey)) {
                validationErrors.push(
                    `Duplicate MaintainClosure configuration on entity '${entity.Name}' for InheritanceScope '${hRes.Resolved.Scope}'.`
                );
                continue;
            }
            seenHierarchyKeys.add(hierKey);
            const artifact = CompileHierarchyClosureTriggerDDL(hRes.Resolved, options.Platform, {
                CoreSchema: coreSchema,
                BypassRoleName: bypassRole,
            });
            closureTriggers.push(artifact);
            if (hRes.Resolved.Scope === 'Containment' && entity.ID) {
                containmentIds.add(entity.ID.toUpperCase());
            }
        }
    }

    // 2. Validate ALL active EntityAccessPolicy entries (all kinds) and group Tier-1 projection policies by SourceEntityID
    const policyGroupsBySource = new Map<string, ValidatedEntityAccessPolicy[]>();
    const activeTargetEntityIds = new Set<string>();
    const allValidatedPolicies: ValidatedEntityAccessPolicy[] = [];

    for (const raw of options.AccessPolicies) {
        if (raw.IsActive === false) {
            continue;
        }
        const pRes = ValidateEntityAccessPolicyMetadata(raw, options.Entities);
        if (!pRes.Valid || !pRes.Resolved) {
            validationErrors.push(...pRes.Errors.map((e) => e.Message));
            continue;
        }
        const vp = pRes.Resolved;
        allValidatedPolicies.push(vp);
        if (vp.TargetEntity.ID) {
            activeTargetEntityIds.add(NormalizeUUID(vp.TargetEntity.ID));
        }
        if (vp.IsSameEntityContainment && vp.TargetEntity.ID) {
            containmentIds.add(vp.TargetEntity.ID.toUpperCase());
        }
        if (RECORD_ACCESS_TRIGGER_POLICY_KINDS.has(vp.Policy.PolicyKind)) {
            const srcKey = NormalizeUUID(vp.SourceEntity.ID);
            let list = policyGroupsBySource.get(srcKey);
            if (!list) {
                list = [];
                policyGroupsBySource.set(srcKey, list);
            }
            list.push(vp);
        }
    }

    validationErrors.push(...DetectCrossEntityParentInheritCycles(allValidatedPolicies));

    const policyTriggers: CompiledTriggerArtifact[] = [];
    const sortedSourceKeys = [...policyGroupsBySource.keys()].sort(ordinalCompare);
    for (const srcKey of sortedSourceKeys) {
        const group = policyGroupsBySource.get(srcKey)!;
        policyTriggers.push(
            CompileEntityAccessPolicyTriggerDDL(group, options.Platform, {
                CoreSchema: coreSchema,
                BypassRoleName: bypassRole,
            })
        );
    }

    // Track entities with active policies whose RecordAccessModel has not yet been backfilled + explicitly flipped to 'RecordGrant'.
    const unbackfilled: string[] = [];
    for (const entity of options.Entities) {
        if (entity.ID && activeTargetEntityIds.has(NormalizeUUID(entity.ID)) && entity.RecordAccessModel !== 'RecordGrant') {
            unbackfilled.push(entity.Name);
        }
    }
    unbackfilled.sort(ordinalCompare);

    closureTriggers.sort((a, b) => ordinalCompare(a.Key, b.Key));
    policyTriggers.sort((a, b) => ordinalCompare(a.Key, b.Key));

    return {
        Platform: options.Platform,
        ClosureTriggers: closureTriggers,
        PolicyTriggers: policyTriggers,
        ContainmentEntityIDs: [...containmentIds].sort(),
        UnbackfilledRecordGrantCandidateEntities: unbackfilled,
        ValidationErrors: validationErrors,
    };
}

/** Loads active & live declarative trigger hashes from SQL Server or PostgreSQL for warm-twice idempotency. */
export async function LoadLiveDeclarativeTriggerState(
    conn: CodeGenConnection,
    platform: DatabasePlatform
): Promise<LiveTriggerCatalogState> {
    const hashes = new Map<string, string | null>();
    const existing = new Map<string, ExistingDeclarativeTriggerInfo>();

    if (platform === 'sqlserver') {
        const res = await conn.query(
            `SELECT ` +
                `s.name AS schema_name, ` +
                `tb.name AS table_name, ` +
                `tr.name AS trigger_name, ` +
                `m.definition AS trigger_definition ` +
                `FROM sys.triggers tr ` +
                `INNER JOIN sys.tables tb ON tb.object_id = tr.parent_id ` +
                `INNER JOIN sys.schemas s ON s.schema_id = tb.schema_id ` +
                `INNER JOIN sys.sql_modules m ON m.object_id = tr.object_id ` +
                `WHERE tr.name LIKE N'trg%\\_HierarchyClosure' ESCAPE N'\\' ` +
                `   OR tr.name LIKE N'trg%\\_ProjectEntityAccessPolicy' ESCAPE N'\\'`
        );
        for (const row of (res.recordset ?? []) as Array<{
            schema_name: string;
            table_name: string;
            trigger_name: string;
            trigger_definition?: string | null;
        }>) {
            const key = `${row.schema_name.toLowerCase()}.${row.trigger_name.toLowerCase()}`;
            const hash = ExtractDeclarativeTriggerHash(row.trigger_definition);
            hashes.set(key, hash);
            // Require MJ's embedded hash marker before treating any trigger as an MJ-owned orphan to drop.
            if (hash !== null) {
                existing.set(key, {
                    SchemaName: row.schema_name,
                    TableName: row.table_name,
                    BaseName: row.trigger_name,
                    Kind: row.trigger_name.endsWith('_ProjectEntityAccessPolicy') ? 'EntityAccessPolicy' : 'HierarchyClosure',
                });
            }
        }
    } else {
        const res = await conn.query(
            `SELECT DISTINCT ` +
                `n.nspname AS schema_name, ` +
                `c.relname AS table_name, ` +
                `fn_n.nspname AS func_schema_name, ` +
                `p.proname AS func_name, ` +
                `pg_catalog.pg_get_function_identity_arguments(p.oid) AS func_args, ` +
                `t.tgname AS trigger_name, ` +
                `regexp_replace(p.proname, '_func$', '') AS base_name, ` +
                `COALESCE(d.description, p.prosrc) AS trigger_marker ` +
                `FROM pg_catalog.pg_trigger t ` +
                `INNER JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid ` +
                `INNER JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace ` +
                `INNER JOIN pg_catalog.pg_proc p ON p.oid = t.tgfoid ` +
                `INNER JOIN pg_catalog.pg_namespace fn_n ON fn_n.oid = p.pronamespace ` +
                `LEFT JOIN pg_catalog.pg_description d ON d.objoid = p.oid AND d.classoid = 'pg_catalog.pg_proc'::regclass ` +
                `WHERE NOT t.tgisinternal ` +
                `  AND (p.proname ~ '^trg.+_hierarchyclosure_func$' OR p.proname ~ '^trg.+_HierarchyClosure_func$' ` +
                `       OR p.proname ~ '^trg.+_projectentityaccesspolicy_func$' OR p.proname ~ '^trg.+_ProjectEntityAccessPolicy_func$')`
        );
        for (const row of (res.recordset ?? []) as Array<{
            schema_name: string;
            table_name: string;
            func_schema_name?: string;
            func_name?: string;
            func_args?: string | null;
            trigger_name?: string;
            base_name: string;
            trigger_marker?: string | null;
        }>) {
            const funcSchema = row.func_schema_name ?? row.schema_name;
            const key = `${funcSchema.toLowerCase()}.${row.base_name.toLowerCase()}`;
            const hash = ExtractDeclarativeTriggerHash(row.trigger_marker);
            hashes.set(key, hash);
            if (hash !== null) {
                const prev = existing.get(key);
                const trigNames = new Set(prev?.TriggerNames ?? []);
                if (row.trigger_name) {
                    trigNames.add(row.trigger_name);
                }
                existing.set(key, {
                    SchemaName: row.schema_name,
                    TableName: row.table_name,
                    BaseName: row.base_name,
                    Kind: /projectentityaccesspolicy/i.test(row.base_name) ? 'EntityAccessPolicy' : 'HierarchyClosure',
                    FuncSchemaName: funcSchema,
                    FuncName: row.func_name ?? `${row.base_name}_func`,
                    FuncArgs: row.func_args ?? '',
                    TriggerNames: [...trigNames].sort(ordinalCompare),
                });
            }
        }
    }

    return {
        HashesByKey: hashes,
        ExistingDeclarativeKeys: existing,
    };
}

/**
 * Reconciles declarative `MaintainClosure` triggers, `EntityAccessPolicy` projection triggers,
 * orphaned declarative triggers, and `Entity.HasContainmentClosure` flags in the live database.
 */
export async function ReconcileDeclarativeRecordAccess(options: {
    readonly Entities: readonly EntityInfo[];
    readonly AccessPolicies: readonly EntityAccessPolicyInput[];
    readonly Platform: DatabasePlatform;
    readonly Conn?: CodeGenConnection | null;
    readonly SqlOutputDir?: string | null;
    readonly CoreSchema?: string;
    readonly BypassRoleName?: string;
}): Promise<DeclarativeTriggerApplyResult> {
    const coreSchema = options.CoreSchema?.trim() || MjCoreSchema() || '__mj';
    const plan = CompileDeclarativeRecordAccessPlan({
        Entities: options.Entities,
        AccessPolicies: options.AccessPolicies,
        Platform: options.Platform,
        CoreSchema: coreSchema,
        BypassRoleName: options.BypassRoleName,
    });

    if (plan.ValidationErrors.length > 0) {
        return {
            Success: false,
            TriggersApplied: [],
            TriggersSkippedUnchanged: [],
            TriggersDropped: [],
            ContainmentEntitiesSynced: [],
            FilesWritten: [],
            Warnings: [],
            Errors: plan.ValidationErrors,
        };
    }

    const warnings: string[] = [];
    if (plan.UnbackfilledRecordGrantCandidateEntities.length > 0) {
        warnings.push(
            `Entities have active EntityAccessPolicy rules but remain in Catalog/LegacyRowFilter (${plan.UnbackfilledRecordGrantCandidateEntities.join(', ')}). ` +
                `CodeGen does not auto-flip RecordAccessModel; run \`mj rls reconcile --rebuild-grants --commit-model\` after verifying grant parity.`
        );
    }

    const allArtifacts = [...plan.ClosureTriggers, ...plan.PolicyTriggers];
    const desiredKeys = new Set(allArtifacts.map((a) => a.Key));
    const triggersApplied: string[] = [];
    const triggersSkippedUnchanged: string[] = [];
    const triggersDropped: string[] = [];
    const containmentSynced: string[] = [];
    const filesWritten: string[] = [];
    const errors: string[] = [];

    let liveState: LiveTriggerCatalogState | null = null;
    if (options.Conn) {
        liveState = await LoadLiveDeclarativeTriggerState(options.Conn, options.Platform);
    }

    const failedClosureEntityIds = new Set<string>();
    for (const artifact of allArtifacts) {
        const liveHash = liveState?.HashesByKey.get(artifact.Key) ?? null;
        if (options.Conn) {
            if (liveHash === artifact.RuleHash) {
                triggersSkippedUnchanged.push(artifact.TriggerName);
            } else {
                const applied = await executeBatchAtomically(options.Conn, artifact.DDL, options.Platform);
                if (!applied.Applied) {
                    errors.push(
                        `Failed applying ${artifact.ArtifactKind} trigger '${artifact.TriggerName}' on '${artifact.EntityName}': ${applied.ErrorMessage ?? 'unknown error'}`
                    );
                    if (artifact.ArtifactKind === 'HierarchyClosure' && IsValidUUID(artifact.EntityID)) {
                        failedClosureEntityIds.add(NormalizeUUID(artifact.EntityID));
                    }
                    continue;
                }
                triggersApplied.push(artifact.TriggerName);
            }
        }

        if (options.SqlOutputDir) {
            const prefix = artifact.ArtifactKind === 'HierarchyClosure' ? '_rls_closure' : '_rls_policy_triggers';
            const schemaDir = path.join(options.SqlOutputDir, artifact.SchemaName);
            fs.mkdirSync(schemaDir, { recursive: true });
            const outPath = path.join(schemaDir, `${prefix}.${artifact.TriggerName}.sql`);
            let existingContent: string | null = null;
            try {
                existingContent = fs.readFileSync(outPath, 'utf8');
            } catch (err: unknown) {
                if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
                    throw err;
                }
            }
            if (existingContent !== artifact.DDL) {
                fs.writeFileSync(outPath, artifact.DDL, 'utf8');
                filesWritten.push(outPath);
            }
        }
    }

    // Drop any obsolete declarative triggers that were removed from metadata
    if (options.Conn && liveState) {
        for (const [key, info] of liveState.ExistingDeclarativeKeys.entries()) {
            if (desiredKeys.has(key)) {
                continue;
            }
            const dropSql = buildDropDeclarativeTriggerSql(info, options.Platform);
            const dropped = await executeBatchAtomically(options.Conn, dropSql, options.Platform);
            if (!dropped.Applied) {
                errors.push(
                    `Failed dropping obsolete declarative trigger '${info.BaseName}' on '${info.SchemaName}.${info.TableName}': ${dropped.ErrorMessage ?? 'unknown error'}`
                );
            } else {
                triggersDropped.push(info.BaseName);
            }
        }

        // Sync Entity.HasContainmentClosure cleanly without touching RecordAccessModel (skip entities whose closure trigger failed)
        const containmentSet = new Set(plan.ContainmentEntityIDs);
        for (const entity of options.Entities) {
            if (!entity.ID || entity.VirtualEntity) {
                continue;
            }
            const shouldHaveContainment = containmentSet.has(entity.ID.toUpperCase());
            if (shouldHaveContainment && failedClosureEntityIds.has(NormalizeUUID(entity.ID))) {
                continue;
            }
            if (Boolean(entity.HasContainmentClosure) === shouldHaveContainment) {
                continue;
            }
            const flagLit = options.Platform === 'postgresql'
                ? (shouldHaveContainment ? 'TRUE' : 'FALSE')
                : (shouldHaveContainment ? '1' : '0');
            const entityTbl = qSchema(options.Platform, coreSchema, 'Entity');
            const idCast = options.Platform === 'postgresql' ? `'${entity.ID}'::uuid` : `'${entity.ID}'`;
            try {
                await options.Conn.query(
                    `UPDATE ${entityTbl} SET ${qi(options.Platform, 'HasContainmentClosure')} = ${flagLit} WHERE ${qi(options.Platform, 'ID')} = ${idCast}`
                );
                entity.HasContainmentClosure = shouldHaveContainment;
                containmentSynced.push(entity.Name);
            } catch (err) {
                errors.push(
                    `Failed updating HasContainmentClosure for '${entity.Name}': ${err instanceof Error ? err.message : String(err)}`
                );
            }
        }
    }

    return {
        Success: errors.length === 0,
        TriggersApplied: triggersApplied,
        TriggersSkippedUnchanged: triggersSkippedUnchanged,
        TriggersDropped: triggersDropped,
        ContainmentEntitiesSynced: containmentSynced,
        FilesWritten: filesWritten,
        Warnings: warnings,
        Errors: errors,
    };
}

function buildDropDeclarativeTriggerSql(
    info: ExistingDeclarativeTriggerInfo,
    platform: DatabasePlatform
): string {
    if (platform === 'sqlserver') {
        return `DROP TRIGGER IF EXISTS ${qSchema(platform, info.SchemaName, info.BaseName)};`;
    }
    const tblRef = qSchema(platform, info.SchemaName, info.TableName);
    const funcSchema = info.FuncSchemaName ?? info.SchemaName;
    const funcName = info.FuncName ?? `${info.BaseName}_func`;
    const funcArgs = info.FuncArgs ?? '';
    if (funcArgs.trim().length > 0) {
        throw new Error(`Unexpected non-empty PostgreSQL trigger function arguments '${funcArgs}' on '${funcSchema}.${funcName}'.`);
    }
    const fnRef = qSchema(platform, funcSchema, funcName);
    const triggerNames =
        info.TriggerNames && info.TriggerNames.length > 0
            ? info.TriggerNames
            : [`${info.BaseName}_ins`, `${info.BaseName}_upd`, `${info.BaseName}_del`];
    return [
        ...triggerNames.map((tgName) => `DROP TRIGGER IF EXISTS ${qi(platform, tgName)} ON ${tblRef};`),
        `DROP FUNCTION IF EXISTS ${fnRef}();`,
    ].join('\n');
}

async function executeBatchAtomically(
    conn: CodeGenConnection,
    ddl: string,
    platform: DatabasePlatform
): Promise<{ Applied: boolean; ErrorMessage?: string }> {
    const batches = platform === 'sqlserver'
        ? ddl.split(/^\s*GO\s*$/gim).map((b) => b.trim()).filter((b) => b.length > 0)
        : [ddl];

    if (typeof conn.beginTransaction === 'function') {
        const tx = await conn.beginTransaction();
        try {
            for (const batch of batches) {
                await tx.query(batch);
            }
            await tx.commit();
            return { Applied: true };
        } catch (err) {
            const errorMessage = err instanceof Error ? err.message : String(err);
            try {
                await tx.rollback();
            } catch {
                // ignore rollback failure
            }
            return { Applied: false, ErrorMessage: errorMessage };
        }
    }

    try {
        for (const batch of batches) {
            await conn.query(batch);
        }
        return { Applied: true };
    } catch (err) {
        return { Applied: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
    }
}
