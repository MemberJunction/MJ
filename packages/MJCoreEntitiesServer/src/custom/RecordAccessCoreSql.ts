/**
 * Dialect-neutral SQL builders and parameter collectors for Tier-1 Core grant and
 * hierarchy-closure verification/rebuilding in {@link RecordAccessEngine}.
 *
 * All queries parameterize runtime values via {@link NamedQueryParameter} and
 * {@link SQLDialect.Binding.ParameterPlaceholder} so identifiers and literals remain
 * safe across both SQL Server and PostgreSQL.
 */
import { EntityFieldInfo, EntityInfo } from '@memberjunction/core';
import { IsValidUUID } from '@memberjunction/global';
import { NamedQueryParameter } from '@memberjunction/generic-database-provider';
import type { MJRecordAccessGrantEntity, MJRecordHierarchyClosureEntity } from '@memberjunction/core-entities';
import { GetDialect, type DatabasePlatform, type SQLDialect } from '@memberjunction/sql-dialect';
import {
    CompileClosureInheritancePredicateSql,
    CompileConditionRulesSql,
    CompileVisibilityTierSql,
    FormatValidatedSqlAliasPrefix,
    ValidateSqlIdentifierOrThrow,
    type ValidatedEntityAccessPolicy,
    type ValidatedHierarchyClosureConfig,
} from './recordAccessPolicyValidation';

/** Canonical Entity.ID for `MJ: Employees` (`__mj.Employee`). */
export const CORE_ENTITY_ID_EMPLOYEES = 'D5238F34-2837-EF11-86D4-6045BDEE16E6';
/** Canonical Entity.ID for `MJ: Collections` (`__mj.Collection`). */
export const CORE_ENTITY_ID_COLLECTIONS = 'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E';
/** Canonical Entity.ID for `MJ: Collection Permissions` (`__mj.CollectionPermission`). */
export const CORE_ENTITY_ID_COLLECTION_PERMISSIONS = '55E5A944-6ECD-491D-A4E9-99E1453FEBDB';
/** Canonical Entity.ID for `MJ: Artifacts` (`__mj.Artifact`). */
export const CORE_ENTITY_ID_ARTIFACTS = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD';
/** Canonical Entity.ID for `MJ: Artifact Permissions` (`__mj.ArtifactPermission`). */
export const CORE_ENTITY_ID_ARTIFACT_PERMISSIONS = '19846E1A-FD8E-405F-A0FA-42A7AA44758D';
/** Canonical Entity.ID for `MJ: Access Control Rules` (`__mj.AccessControlRule`). */
export const CORE_ENTITY_ID_ACCESS_CONTROL_RULES = 'F6B17CA4-F2D6-47E7-9F97-7B3D1C183826';
/** Canonical Entity.ID for `MJ: Resource Permissions` (`__mj.ResourcePermission`). */
export const CORE_ENTITY_ID_RESOURCE_PERMISSIONS = '201852E1-4587-EF11-8473-6045BDF077EE';

/** Maximum character length of `RecordAccessGrant.RecordKey` and `RecordHierarchyClosure.*Key`. */
export const RECORD_ACCESS_KEY_MAX_LENGTH = 350;
/** Maximum character length of `RecordAccessGrant.SourceRecordKey`. */
export const RECORD_ACCESS_SOURCE_KEY_MAX_LENGTH = 250;
/** Maximum hierarchy closure depth permitted by `CK_RecordHierarchyClosure_Depth`. */
export const RECORD_HIERARCHY_MAX_CLOSURE_DEPTH = 32;
/** Recursion bound one step beyond {@link RECORD_HIERARCHY_MAX_CLOSURE_DEPTH} to catch overflow before DB constraints fail. */
const CLOSURE_OVERFLOW_STOP_DEPTH = 33;

/** Numeric visibility tier constants matching `MaxVisibilityTier` CHECK (0..3). */
const TIER_PRIVATE = 0;
const TIER_INTERNAL = 1;
const TIER_PUBLIC = 3;

export type CoreGrantSourceId =
    | 'AccessControlRule'
    | 'ResourcePermission'
    | 'ArtifactPermission'
    | 'CollectionPermission'
    | 'CollectionOwner';

export interface CoreGrantSourceSpec {
    readonly SourceId: CoreGrantSourceId;
    readonly DisplayName: string;
    readonly SourceEntityID: string;
    readonly SourceKind: MJRecordAccessGrantEntity['SourceKind'];
    readonly FixedTargetEntityID: string | null;
    readonly FixedTargetEntityName: string | null;
}

export interface CoreHierarchyClosureSpec {
    readonly SourceName: string;
    readonly EntityID: string;
    readonly EntityName: string;
    readonly TableName: string;
    readonly ParentColumn: string;
    readonly InheritanceScope: MJRecordHierarchyClosureEntity['InheritanceScope'];
}

/** Extended declarative hierarchy closure spec supporting custom schema, PK column, max depth, and subtree-cut conditions. */
export interface DeclarativeHierarchyClosureSpec extends CoreHierarchyClosureSpec {
    readonly SchemaName?: string;
    readonly PrimaryKeyColumn?: string;
    readonly MaxClosureDepth?: number;
    readonly EffectiveParentConditionSql?: string | null;
}

/** Declarative or Core grant-source spec parameterized by canonical expected-grants `SELECT` SQL. */
export interface DeclarativeGrantSourceSpec {
    readonly DisplayName: string;
    readonly SourceKind: MJRecordAccessGrantEntity['SourceKind'];
    readonly SourceEntityID: string;
    readonly FixedTargetEntityID: string | null;
    readonly FixedTargetEntityName: string | null;
    readonly ExpectedSelectSql: string;
}

export const CORE_GRANT_SOURCE_SPECS: readonly CoreGrantSourceSpec[] = Object.freeze([
    {
        SourceId: 'AccessControlRule',
        DisplayName: 'MJ: Access Control Rules -> RecordAccessGrant',
        SourceEntityID: CORE_ENTITY_ID_ACCESS_CONTROL_RULES,
        SourceKind: 'AccessControlRule',
        FixedTargetEntityID: null,
        FixedTargetEntityName: null,
    },
    {
        SourceId: 'ResourcePermission',
        DisplayName: 'MJ: Resource Permissions -> RecordAccessGrant',
        SourceEntityID: CORE_ENTITY_ID_RESOURCE_PERMISSIONS,
        SourceKind: 'ResourcePermission',
        FixedTargetEntityID: null,
        FixedTargetEntityName: null,
    },
    {
        SourceId: 'ArtifactPermission',
        DisplayName: 'MJ: Artifact Permissions -> RecordAccessGrant',
        SourceEntityID: CORE_ENTITY_ID_ARTIFACT_PERMISSIONS,
        SourceKind: 'ArtifactPermission',
        FixedTargetEntityID: CORE_ENTITY_ID_ARTIFACTS,
        FixedTargetEntityName: 'MJ: Artifacts',
    },
    {
        SourceId: 'CollectionPermission',
        DisplayName: 'MJ: Collection Permissions -> RecordAccessGrant',
        SourceEntityID: CORE_ENTITY_ID_COLLECTION_PERMISSIONS,
        SourceKind: 'CollectionPermission',
        FixedTargetEntityID: CORE_ENTITY_ID_COLLECTIONS,
        FixedTargetEntityName: 'MJ: Collections',
    },
    {
        SourceId: 'CollectionOwner',
        DisplayName: 'MJ: Collections (OwnerID) -> RecordAccessGrant',
        SourceEntityID: CORE_ENTITY_ID_COLLECTIONS,
        SourceKind: 'Owner',
        FixedTargetEntityID: CORE_ENTITY_ID_COLLECTIONS,
        FixedTargetEntityName: 'MJ: Collections',
    },
]);

export const CORE_HIERARCHY_CLOSURE_SPECS: readonly CoreHierarchyClosureSpec[] = Object.freeze([
    {
        SourceName: 'MJ: Employees (SupervisorID) -> RecordHierarchyClosure [Reporting]',
        EntityID: CORE_ENTITY_ID_EMPLOYEES,
        EntityName: 'MJ: Employees',
        TableName: 'Employee',
        ParentColumn: 'SupervisorID',
        InheritanceScope: 'Reporting',
    },
    {
        SourceName: 'MJ: Collections (ParentID) -> RecordHierarchyClosure [Containment]',
        EntityID: CORE_ENTITY_ID_COLLECTIONS,
        EntityName: 'MJ: Collections',
        TableName: 'Collection',
        ParentColumn: 'ParentID',
        InheritanceScope: 'Containment',
    },
]);

/** Core containers eligible to flip to `RecordAccessModel = 'RecordGrant'` in Slice 2 after backfill parity. */
export const CORE_RECORD_GRANT_CONTAINER_ENTITY_NAMES: readonly string[] = Object.freeze(['MJ: Collections']);

/** Collects dialect-compatible {@link NamedQueryParameter} entries alongside placeholders (`@p0` / `$1`). */
export class SqlParameterCollector {
    public readonly Parameters: NamedQueryParameter[] = [];
    private readonly dialect: SQLDialect;

    constructor(platform: DatabasePlatform) {
        this.dialect = GetDialect(platform);
    }

    public Bind(value: string | number | boolean | Date): string {
        const placeholder = this.dialect.Binding.ParameterPlaceholder(this.Parameters.length);
        const name = placeholder.startsWith('@') ? placeholder.slice(1) : placeholder;
        const coerced = typeof value === 'boolean' ? this.dialect.Binding.BooleanParameterValue(value) : value;
        this.Parameters.push(new NamedQueryParameter(name, coerced));
        return placeholder;
    }

    public BindNullable(value: string | number | boolean | Date | null | undefined): string {
        if (value === null || value === undefined) {
            return 'NULL';
        }
        return this.Bind(value);
    }
}

export interface GrantDriftSqlStatement {
    readonly Sql: string;
    readonly Parameters: NamedQueryParameter[];
}

function isPg(platform: 'sqlserver' | 'postgresql'): boolean {
    return platform === 'postgresql';
}

function qSchema(dialect: SQLDialect, coreSchema: string, objectName: string): string {
    return dialect.Writer.QuoteSchema(coreSchema, objectName);
}

function qi(dialect: SQLDialect, name: string): string {
    return dialect.Writer.QuoteIdentifier(name);
}

function lowerUuidExpr(platform: 'sqlserver' | 'postgresql', expr: string): string {
    return isPg(platform) ? `(${expr})::text` : `LOWER(CONVERT(NVARCHAR(36), ${expr}))`;
}

function boolLiteral(platform: 'sqlserver' | 'postgresql', val: boolean): string {
    return isPg(platform) ? (val ? 'TRUE' : 'FALSE') : val ? '1' : '0';
}

function pgUuidExpr(platform: 'sqlserver' | 'postgresql', expr: string): string {
    return isPg(platform) ? `${expr}::uuid` : expr;
}

function pgVarcharExpr(platform: 'sqlserver' | 'postgresql', expr: string, maxLen: number): string {
    return isPg(platform) ? `${expr}::varchar(${maxLen})` : expr;
}

function utcNowExpr(platform: 'sqlserver' | 'postgresql'): string {
    return isPg(platform) ? 'NOW()' : 'GETUTCDATE()';
}

/**
 * Generates SQL converting a string key (`<uuid>` or `'ID|<uuid>'` or arbitrary composite/long key)
 * into matching `(RecordUUID, RecordKey)` expressions aligned with `CanonicalizeRecordKeyAndUUID`.
 */
function buildRecordUuidAndKeyExpr(
    platform: 'sqlserver' | 'postgresql',
    coreSchema: string,
    rawExpr: string
): { uuidExpr: string; keyExpr: string } {
    if (isPg(platform)) {
        const trimmed = `btrim(${rawExpr}, E' \\t\\r\\n\\f\\v\\u00a0')`;
        const uuidExpr =
            `CASE WHEN ${trimmed} ~* '^ID\\|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' ` +
            `THEN substring(${trimmed} FROM 4 FOR 36)::uuid ` +
            `WHEN ${trimmed} ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' ` +
            `THEN ${trimmed}::uuid ELSE NULL::uuid END`;
        const norm = `lower(${trimmed})`;
        const keyExpr =
            `CASE WHEN (${uuidExpr}) IS NOT NULL THEN (${uuidExpr})::text ` +
            `WHEN octet_length(convert_to(${norm}, 'UTF8')) <= ${RECORD_ACCESS_KEY_MAX_LENGTH} THEN ${norm} ` +
            `ELSE 'sha256:' || encode(sha256(convert_to(${norm}, 'UTF8')), 'hex') END`;
        return { uuidExpr, keyExpr };
    }

    const dialect = GetDialect(platform);
    const fnHash = qSchema(dialect, coreSchema, 'fn_mj_rls_utf8_sha256');
    const fnByteLen = qSchema(dialect, coreSchema, 'fn_mj_rls_utf8_byte_length');
    const trimmed = `TRIM(N' ' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM ${rawExpr})`;
    const uuidExpr =
        `CASE WHEN LEN(${trimmed}) = 39 AND UPPER(LEFT(${trimmed}, 3)) = N'ID|' ` +
        `THEN TRY_CONVERT(UNIQUEIDENTIFIER, SUBSTRING(${trimmed}, 4, 36)) ` +
        `WHEN LEN(${trimmed}) = 36 THEN TRY_CONVERT(UNIQUEIDENTIFIER, ${trimmed}) ` +
        `ELSE NULL END`;
    const norm = `LOWER(${trimmed})`;
    const keyExpr =
        `CASE WHEN (${uuidExpr}) IS NOT NULL THEN LOWER(CONVERT(NVARCHAR(36), ${uuidExpr})) ` +
        `WHEN ${fnByteLen}(${norm}) <= ${RECORD_ACCESS_KEY_MAX_LENGTH} THEN ${norm} ` +
        `ELSE N'sha256:' + ${fnHash}(${norm}) END`;
    return { uuidExpr, keyExpr };
}

/** Builds the canonical expected-grants `SELECT` projection for one Tier-1 Core source. */
export function BuildExpectedCoreGrantSelectSql(
    platform: 'sqlserver' | 'postgresql',
    coreSchema: string,
    spec: CoreGrantSourceSpec,
    targetEntityIdPlaceholder: string | null
): string {
    const dialect = GetDialect(platform);
    const q = (col: string): string => qi(dialect, col);
    const tbl = (name: string): string => qSchema(dialect, coreSchema, name);
    const bTrue = boolLiteral(platform, true);
    const bFalse = boolLiteral(platform, false);
    const nullDate = isPg(platform) ? 'NULL::timestamptz' : 'CAST(NULL AS DATETIMEOFFSET(7))';
    const nullUuid = isPg(platform) ? 'NULL::uuid' : 'CAST(NULL AS UNIQUEIDENTIFIER)';

    switch (spec.SourceId) {
        case 'AccessControlRule': {
            const { uuidExpr, keyExpr } = buildRecordUuidAndKeyExpr(platform, coreSchema, `acr.${q('RecordID')}`);
            const trimmedRec = isPg(platform)
                ? `char_length(btrim(acr.${q('RecordID')}, E' \\t\\r\\n\\f\\v\\u00a0')) > 0`
                : `DATALENGTH(TRIM(N' ' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM acr.${q('RecordID')})) > 0`;
            const tierExpr =
                `CASE WHEN acr.${q('GranteeType')} IN ('Everyone', 'Public') THEN ${TIER_PUBLIC} ` +
                `WHEN acr.${q('GranteeType')} = 'Role' THEN ${TIER_INTERNAL} ` +
                `ELSE ${TIER_PRIVATE} END`;
            const principalIdExpr = `CASE WHEN acr.${q('GranteeType')} IN ('Everyone', 'Public') THEN ${nullUuid} ELSE acr.${q('GranteeID')} END`;
            const targetFilter = targetEntityIdPlaceholder ? ` AND acr.${q('EntityID')} = ${pgUuidExpr(platform, targetEntityIdPlaceholder)}` : '';
            const castBitOrBool = (col: string): string =>
                isPg(platform) ? `acr.${q(col)}` : `CAST(acr.${q(col)} AS BIT)`;
            const tierTyped = isPg(platform) ? `CAST(${tierExpr} AS SMALLINT)` : `CAST(${tierExpr} AS TINYINT)`;
            const pTypeTyped = isPg(platform) ? `CAST(acr.${q('GranteeType')} AS VARCHAR(50))` : `CAST(acr.${q('GranteeType')} AS NVARCHAR(50))`;
            const sKindLit = isPg(platform) ? `'AccessControlRule'::varchar(30)` : `CAST(N'AccessControlRule' AS NVARCHAR(30))`;
            const srcEntLit = isPg(platform) ? `'${CORE_ENTITY_ID_ACCESS_CONTROL_RULES}'::uuid` : `CAST('${CORE_ENTITY_ID_ACCESS_CONTROL_RULES}' AS UNIQUEIDENTIFIER)`;
            return (
                `SELECT acr.${q('EntityID')} AS ${q('EntityID')}, ` +
                `${uuidExpr} AS ${q('RecordUUID')}, ` +
                `${keyExpr} AS ${q('RecordKey')}, ` +
                `${pTypeTyped} AS ${q('PrincipalType')}, ` +
                `${principalIdExpr} AS ${q('PrincipalID')}, ` +
                `${castBitOrBool('CanRead')} AS ${q('CanRead')}, ` +
                `${castBitOrBool('CanUpdate')} AS ${q('CanUpdate')}, ` +
                `${castBitOrBool('CanDelete')} AS ${q('CanDelete')}, ` +
                `${castBitOrBool('CanShare')} AS ${q('CanShare')}, ` +
                `${tierTyped} AS ${q('MaxVisibilityTier')}, ` +
                `${bFalse} AS ${q('InheritUpHierarchy')}, ` +
                `${bTrue} AS ${q('PropagatesToLinked')}, ` +
                `${sKindLit} AS ${q('SourceKind')}, ` +
                `${srcEntLit} AS ${q('SourceEntityID')}, ` +
                `${lowerUuidExpr(platform, `acr.${q('ID')}`)} AS ${q('SourceRecordKey')}, ` +
                `acr.${q('ExpiresAt')} AS ${q('ExpiresAt')} ` +
                `FROM ${tbl('AccessControlRule')} AS acr ` +
                `WHERE (acr.${q('CanRead')} = ${bTrue} OR acr.${q('CanUpdate')} = ${bTrue} OR acr.${q('CanDelete')} = ${bTrue} OR acr.${q('CanShare')} = ${bTrue}) ` +
                `AND acr.${q('RecordID')} IS NOT NULL AND ${trimmedRec} ` +
                `AND (acr.${q('GranteeType')} IN ('Everyone', 'Public') OR acr.${q('GranteeID')} IS NOT NULL)` +
                targetFilter
            );
        }
        case 'ResourcePermission': {
            const { uuidExpr, keyExpr } = buildRecordUuidAndKeyExpr(platform, coreSchema, `rp.${q('ResourceRecordID')}`);
            const trimmedRec = isPg(platform)
                ? `char_length(btrim(rp.${q('ResourceRecordID')}, E' \\t\\r\\n\\f\\v\\u00a0')) > 0`
                : `DATALENGTH(TRIM(N' ' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM rp.${q('ResourceRecordID')})) > 0`;
            const targetFilter = targetEntityIdPlaceholder ? ` AND rt.${q('EntityID')} = ${pgUuidExpr(platform, targetEntityIdPlaceholder)}` : '';
            const canUpdateExpr = isPg(platform)
                ? `(rp.${q('PermissionLevel')} IN ('Edit', 'Owner'))`
                : `CAST(CASE WHEN rp.${q('PermissionLevel')} IN (N'Edit', N'Owner') THEN 1 ELSE 0 END AS BIT)`;
            const canDelShareExpr = isPg(platform)
                ? `(rp.${q('PermissionLevel')} = 'Owner')`
                : `CAST(CASE WHEN rp.${q('PermissionLevel')} = N'Owner' THEN 1 ELSE 0 END AS BIT)`;
            const tierRaw = `CASE WHEN rp.${q('Type')} = 'User' THEN ${TIER_PRIVATE} ELSE ${TIER_INTERNAL} END`;
            const tierTyped = isPg(platform) ? `CAST(${tierRaw} AS SMALLINT)` : `CAST(${tierRaw} AS TINYINT)`;
            const pTypeTyped = isPg(platform) ? `CAST(rp.${q('Type')} AS VARCHAR(50))` : `CAST(rp.${q('Type')} AS NVARCHAR(50))`;
            const pIdExpr = `CASE WHEN rp.${q('Type')} = 'User' THEN rp.${q('UserID')} ELSE rp.${q('RoleID')} END`;
            const sKindLit = isPg(platform) ? `'ResourcePermission'::varchar(30)` : `CAST(N'ResourcePermission' AS NVARCHAR(30))`;
            const srcEntLit = isPg(platform) ? `'${CORE_ENTITY_ID_RESOURCE_PERMISSIONS}'::uuid` : `CAST('${CORE_ENTITY_ID_RESOURCE_PERMISSIONS}' AS UNIQUEIDENTIFIER)`;
            return (
                `SELECT rt.${q('EntityID')} AS ${q('EntityID')}, ` +
                `${uuidExpr} AS ${q('RecordUUID')}, ` +
                `${keyExpr} AS ${q('RecordKey')}, ` +
                `${pTypeTyped} AS ${q('PrincipalType')}, ` +
                `${pIdExpr} AS ${q('PrincipalID')}, ` +
                `${bTrue} AS ${q('CanRead')}, ` +
                `${canUpdateExpr} AS ${q('CanUpdate')}, ` +
                `${canDelShareExpr} AS ${q('CanDelete')}, ` +
                `${canDelShareExpr} AS ${q('CanShare')}, ` +
                `${tierTyped} AS ${q('MaxVisibilityTier')}, ` +
                `${bFalse} AS ${q('InheritUpHierarchy')}, ` +
                `${bTrue} AS ${q('PropagatesToLinked')}, ` +
                `${sKindLit} AS ${q('SourceKind')}, ` +
                `${srcEntLit} AS ${q('SourceEntityID')}, ` +
                `${lowerUuidExpr(platform, `rp.${q('ID')}`)} AS ${q('SourceRecordKey')}, ` +
                `rp.${q('EndSharingAt')} AS ${q('ExpiresAt')} ` +
                `FROM ${tbl('ResourcePermission')} AS rp ` +
                `INNER JOIN ${tbl('ResourceType')} AS rt ON rt.${q('ID')} = rp.${q('ResourceTypeID')} ` +
                `WHERE rp.${q('Status')} = 'Approved' ` +
                `AND rt.${q('EntityID')} IS NOT NULL ` +
                `AND rp.${q('PermissionLevel')} IN ('View', 'Edit', 'Owner') ` +
                `AND rp.${q('ResourceRecordID')} IS NOT NULL AND ${trimmedRec} ` +
                `AND ((rp.${q('Type')} = 'User' AND rp.${q('UserID')} IS NOT NULL) OR (rp.${q('Type')} = 'Role' AND rp.${q('RoleID')} IS NOT NULL)) ` +
                `AND (rp.${q('StartSharingAt')} IS NULL OR rp.${q('StartSharingAt')} <= ${utcNowExpr(platform)})` +
                targetFilter
            );
        }
        case 'ArtifactPermission': {
            const targetEntLit = isPg(platform) ? `'${CORE_ENTITY_ID_ARTIFACTS}'::uuid` : `CAST('${CORE_ENTITY_ID_ARTIFACTS}' AS UNIQUEIDENTIFIER)`;
            const srcEntLit = isPg(platform) ? `'${CORE_ENTITY_ID_ARTIFACT_PERMISSIONS}'::uuid` : `CAST('${CORE_ENTITY_ID_ARTIFACT_PERMISSIONS}' AS UNIQUEIDENTIFIER)`;
            const pTypeLit = isPg(platform) ? `'User'::varchar(50)` : `CAST(N'User' AS NVARCHAR(50))`;
            const sKindLit = isPg(platform) ? `'ArtifactPermission'::varchar(30)` : `CAST(N'ArtifactPermission' AS NVARCHAR(30))`;
            const tierLit = isPg(platform) ? `CAST(${TIER_PRIVATE} AS SMALLINT)` : `CAST(${TIER_PRIVATE} AS TINYINT)`;
            return (
                `SELECT ${targetEntLit} AS ${q('EntityID')}, ` +
                `ap.${q('ArtifactID')} AS ${q('RecordUUID')}, ` +
                `${lowerUuidExpr(platform, `ap.${q('ArtifactID')}`)} AS ${q('RecordKey')}, ` +
                `${pTypeLit} AS ${q('PrincipalType')}, ` +
                `ap.${q('UserID')} AS ${q('PrincipalID')}, ` +
                `ap.${q('CanRead')} AS ${q('CanRead')}, ` +
                `ap.${q('CanEdit')} AS ${q('CanUpdate')}, ` +
                `ap.${q('CanDelete')} AS ${q('CanDelete')}, ` +
                `ap.${q('CanShare')} AS ${q('CanShare')}, ` +
                `${tierLit} AS ${q('MaxVisibilityTier')}, ` +
                `${bFalse} AS ${q('InheritUpHierarchy')}, ` +
                `${bTrue} AS ${q('PropagatesToLinked')}, ` +
                `${sKindLit} AS ${q('SourceKind')}, ` +
                `${srcEntLit} AS ${q('SourceEntityID')}, ` +
                `${lowerUuidExpr(platform, `ap.${q('ID')}`)} AS ${q('SourceRecordKey')}, ` +
                `${nullDate} AS ${q('ExpiresAt')} ` +
                `FROM ${tbl('ArtifactPermission')} AS ap ` +
                `WHERE (ap.${q('CanRead')} = ${bTrue} OR ap.${q('CanEdit')} = ${bTrue} OR ap.${q('CanDelete')} = ${bTrue} OR ap.${q('CanShare')} = ${bTrue})`
            );
        }
        case 'CollectionPermission': {
            const targetEntLit = isPg(platform) ? `'${CORE_ENTITY_ID_COLLECTIONS}'::uuid` : `CAST('${CORE_ENTITY_ID_COLLECTIONS}' AS UNIQUEIDENTIFIER)`;
            const srcEntLit = isPg(platform) ? `'${CORE_ENTITY_ID_COLLECTION_PERMISSIONS}'::uuid` : `CAST('${CORE_ENTITY_ID_COLLECTION_PERMISSIONS}' AS UNIQUEIDENTIFIER)`;
            const pTypeLit = isPg(platform) ? `'User'::varchar(50)` : `CAST(N'User' AS NVARCHAR(50))`;
            const sKindLit = isPg(platform) ? `'CollectionPermission'::varchar(30)` : `CAST(N'CollectionPermission' AS NVARCHAR(30))`;
            const tierLit = isPg(platform) ? `CAST(${TIER_PRIVATE} AS SMALLINT)` : `CAST(${TIER_PRIVATE} AS TINYINT)`;
            return (
                `SELECT ${targetEntLit} AS ${q('EntityID')}, ` +
                `cp.${q('CollectionID')} AS ${q('RecordUUID')}, ` +
                `${lowerUuidExpr(platform, `cp.${q('CollectionID')}`)} AS ${q('RecordKey')}, ` +
                `${pTypeLit} AS ${q('PrincipalType')}, ` +
                `cp.${q('UserID')} AS ${q('PrincipalID')}, ` +
                `cp.${q('CanRead')} AS ${q('CanRead')}, ` +
                `cp.${q('CanEdit')} AS ${q('CanUpdate')}, ` +
                `cp.${q('CanDelete')} AS ${q('CanDelete')}, ` +
                `cp.${q('CanShare')} AS ${q('CanShare')}, ` +
                `${tierLit} AS ${q('MaxVisibilityTier')}, ` +
                `${bFalse} AS ${q('InheritUpHierarchy')}, ` +
                `${bTrue} AS ${q('PropagatesToLinked')}, ` +
                `${sKindLit} AS ${q('SourceKind')}, ` +
                `${srcEntLit} AS ${q('SourceEntityID')}, ` +
                `${lowerUuidExpr(platform, `cp.${q('ID')}`)} AS ${q('SourceRecordKey')}, ` +
                `${nullDate} AS ${q('ExpiresAt')} ` +
                `FROM ${tbl('CollectionPermission')} AS cp ` +
                `WHERE (cp.${q('CanRead')} = ${bTrue} OR cp.${q('CanEdit')} = ${bTrue} OR cp.${q('CanDelete')} = ${bTrue} OR cp.${q('CanShare')} = ${bTrue})`
            );
        }
        case 'CollectionOwner': {
            const targetEntLit = isPg(platform) ? `'${CORE_ENTITY_ID_COLLECTIONS}'::uuid` : `CAST('${CORE_ENTITY_ID_COLLECTIONS}' AS UNIQUEIDENTIFIER)`;
            const pTypeLit = isPg(platform) ? `'User'::varchar(50)` : `CAST(N'User' AS NVARCHAR(50))`;
            const sKindLit = isPg(platform) ? `'Owner'::varchar(30)` : `CAST(N'Owner' AS NVARCHAR(30))`;
            const tierLit = isPg(platform) ? `CAST(${TIER_PRIVATE} AS SMALLINT)` : `CAST(${TIER_PRIVATE} AS TINYINT)`;
            return (
                `SELECT ${targetEntLit} AS ${q('EntityID')}, ` +
                `c.${q('ID')} AS ${q('RecordUUID')}, ` +
                `${lowerUuidExpr(platform, `c.${q('ID')}`)} AS ${q('RecordKey')}, ` +
                `${pTypeLit} AS ${q('PrincipalType')}, ` +
                `c.${q('OwnerID')} AS ${q('PrincipalID')}, ` +
                `${bTrue} AS ${q('CanRead')}, ` +
                `${bTrue} AS ${q('CanUpdate')}, ` +
                `${bTrue} AS ${q('CanDelete')}, ` +
                `${bTrue} AS ${q('CanShare')}, ` +
                `${tierLit} AS ${q('MaxVisibilityTier')}, ` +
                `${bFalse} AS ${q('InheritUpHierarchy')}, ` +
                `${bTrue} AS ${q('PropagatesToLinked')}, ` +
                `${sKindLit} AS ${q('SourceKind')}, ` +
                `${targetEntLit} AS ${q('SourceEntityID')}, ` +
                `${lowerUuidExpr(platform, `c.${q('ID')}`)} AS ${q('SourceRecordKey')}, ` +
                `${nullDate} AS ${q('ExpiresAt')} ` +
                `FROM ${tbl('Collection')} AS c ` +
                `WHERE c.${q('OwnerID')} IS NOT NULL`
            );
        }
    }
}

function buildGrantProvenanceJoinPredicates(
    dialect: SQLDialect,
    platform: 'sqlserver' | 'postgresql',
    aAlias: string,
    eAlias: string
): string {
    const q = (col: string): string => qi(dialect, col);
    const recordKeyEq = isPg(platform)
        ? `${aAlias}.${q('RecordKey')} = ${eAlias}.${q('RecordKey')}`
        : `(${aAlias}.${q('RecordKey')} = ${eAlias}.${q('RecordKey')} AND CAST(${aAlias}.${q('RecordKey')} AS VARBINARY(700)) = CAST(${eAlias}.${q('RecordKey')} AS VARBINARY(700)))`;
    return (
        `${aAlias}.${q('EntityID')} = ${eAlias}.${q('EntityID')} ` +
        `AND ${recordKeyEq} ` +
        `AND ${aAlias}.${q('PrincipalType')} = ${eAlias}.${q('PrincipalType')} ` +
        `AND (${aAlias}.${q('PrincipalID')} = ${eAlias}.${q('PrincipalID')} OR (${aAlias}.${q('PrincipalID')} IS NULL AND ${eAlias}.${q('PrincipalID')} IS NULL)) ` +
        `AND ${aAlias}.${q('SourceKind')} = ${eAlias}.${q('SourceKind')} ` +
        `AND ${aAlias}.${q('SourceEntityID')} = ${eAlias}.${q('SourceEntityID')} ` +
        `AND ${aAlias}.${q('SourceRecordKey')} = ${eAlias}.${q('SourceRecordKey')}`
    );
}

function buildGrantValueDiffPredicate(dialect: SQLDialect, aAlias: string, eAlias: string): string {
    const q = (col: string): string => qi(dialect, col);
    return (
        `((${aAlias}.${q('RecordUUID')} <> ${eAlias}.${q('RecordUUID')} OR (${aAlias}.${q('RecordUUID')} IS NULL AND ${eAlias}.${q('RecordUUID')} IS NOT NULL) OR (${aAlias}.${q('RecordUUID')} IS NOT NULL AND ${eAlias}.${q('RecordUUID')} IS NULL)) ` +
        `OR ${aAlias}.${q('CanRead')} <> ${eAlias}.${q('CanRead')} ` +
        `OR ${aAlias}.${q('CanUpdate')} <> ${eAlias}.${q('CanUpdate')} ` +
        `OR ${aAlias}.${q('CanDelete')} <> ${eAlias}.${q('CanDelete')} ` +
        `OR ${aAlias}.${q('CanShare')} <> ${eAlias}.${q('CanShare')} ` +
        `OR ${aAlias}.${q('MaxVisibilityTier')} <> ${eAlias}.${q('MaxVisibilityTier')} ` +
        `OR ${aAlias}.${q('InheritUpHierarchy')} <> ${eAlias}.${q('InheritUpHierarchy')} ` +
        `OR ${aAlias}.${q('PropagatesToLinked')} <> ${eAlias}.${q('PropagatesToLinked')} ` +
        `OR (${aAlias}.${q('ExpiresAt')} <> ${eAlias}.${q('ExpiresAt')} OR (${aAlias}.${q('ExpiresAt')} IS NULL AND ${eAlias}.${q('ExpiresAt')} IS NOT NULL) OR (${aAlias}.${q('ExpiresAt')} IS NOT NULL AND ${eAlias}.${q('ExpiresAt')} IS NULL)))`
    );
}

function buildGrantChecksumSelectExpr(
    dialect: SQLDialect,
    platform: 'sqlserver' | 'postgresql',
    fromAlias: string
): string {
    const q = (col: string): string => qi(dialect, col);
    if (isPg(platform)) {
        const concatExpr =
            `concat_ws('|', ` +
            `lower("EntityID"::text), ` +
            `COALESCE("RecordUUID"::text, ''), ` +
            `"RecordKey", ` +
            `"PrincipalType", ` +
            `COALESCE("PrincipalID"::text, ''), ` +
            `"CanRead"::text, ` +
            `"CanUpdate"::text, ` +
            `"CanDelete"::text, ` +
            `"CanShare"::text, ` +
            `"MaxVisibilityTier"::text, ` +
            `"InheritUpHierarchy"::text, ` +
            `"PropagatesToLinked"::text, ` +
            `"SourceKind", ` +
            `"SourceEntityID"::text, ` +
            `"SourceRecordKey", ` +
            `COALESCE(to_char("ExpiresAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'), ''))`;
        return `(SELECT COALESCE(BIT_XOR(('x' || substr(md5(${concatExpr}), 1, 16))::bit(64)::bigint), 0)::text FROM ${fromAlias})`;
    }
    return (
        `(SELECT CAST(ISNULL(CHECKSUM_AGG(CHECKSUM(` +
        `${q('EntityID')}, ${q('RecordUUID')}, CAST(${q('RecordKey')} AS VARBINARY(700)), ${q('PrincipalType')}, ${q('PrincipalID')}, ` +
        `${q('CanRead')}, ${q('CanUpdate')}, ${q('CanDelete')}, ${q('CanShare')}, ${q('MaxVisibilityTier')}, ` +
        `${q('InheritUpHierarchy')}, ${q('PropagatesToLinked')}, ${q('SourceKind')}, ${q('SourceEntityID')}, ${q('SourceRecordKey')}, ${q('ExpiresAt')}` +
        `)), 0) AS NVARCHAR(32)) FROM ${fromAlias})`
    );
}

function canonicalTrimSql(platform: 'sqlserver' | 'postgresql', expr: string): string {
    return isPg(platform)
        ? `btrim(${expr}, E' \\t\\r\\n\\f\\v\\u00a0')`
        : `TRIM(N' ' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM ${expr})`;
}

/** Formats a `RecordUUID` and canonical `RecordKey` expression for an arbitrary physical source column. */
export function BuildFieldRecordUuidAndKeyExpr(
    platform: 'sqlserver' | 'postgresql',
    coreSchema: string,
    field: EntityFieldInfo,
    rawExpr: string
): { uuidExpr: string; keyExpr: string } {
    const typeLower = (field.Type ?? '').trim().toLowerCase();
    if (typeLower === 'uniqueidentifier' || typeLower === 'uuid') {
        const uuidExpr = rawExpr;
        const keyExpr = lowerUuidExpr(platform, rawExpr);
        return { uuidExpr, keyExpr };
    }
    const textExpr = isPg(platform) ? `(${rawExpr})::text` : `CONVERT(NVARCHAR(MAX), ${rawExpr})`;
    return buildRecordUuidAndKeyExpr(platform, coreSchema, textExpr);
}

/**
 * Emits a crash-safe SQL expression coercing `PrincipalIDField` into a UUID across both dialects:
 * guards non-UUID PostgreSQL text columns with a regex check before `::uuid` (preventing SQLSTATE `22P02`)
 * and mirrors SQL Server `TRY_CONVERT(UNIQUEIDENTIFIER, ...)`.
 */
export function CompileSafePrincipalUuidExprSql(
    platform: 'sqlserver' | 'postgresql',
    field: EntityFieldInfo,
    colExpr: string
): string {
    const typeLower = (field.Type ?? '').trim().toLowerCase();
    const isNativeUuid = typeLower === 'uniqueidentifier' || typeLower === 'uuid';
    if (isPg(platform)) {
        if (isNativeUuid) {
            return `(${colExpr})::uuid`;
        }
        const trimmedPg = `btrim((${colExpr})::text, E' \\t\\r\\n\\f\\v\\u00a0')`;
        return (
            `(CASE WHEN ${trimmedPg} ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' ` +
            `THEN ${trimmedPg}::uuid ELSE NULL::uuid END)`
        );
    }
    if (isNativeUuid) {
        return `TRY_CONVERT(UNIQUEIDENTIFIER, ${colExpr})`;
    }
    const trimmedSs = canonicalTrimSql(platform, `CONVERT(NVARCHAR(MAX), ${colExpr})`);
    return `TRY_CONVERT(UNIQUEIDENTIFIER, ${trimmedSs})`;
}

/** Builds a bounded (`<= 250` UTF-8 bytes) canonical `SourceRecordKey` SQL expression from an entity's primary key(s). */
export function BuildSourceRecordKeyExprSql(
    platform: 'sqlserver' | 'postgresql',
    coreSchema: string,
    sourceEntity: EntityInfo,
    rowAlias: string
): string {
    const safeAlias = FormatValidatedSqlAliasPrefix(rowAlias, platform, 'BuildSourceRecordKeyExprSql.rowAlias');
    if (!safeAlias) {
        throw new Error('BuildSourceRecordKeyExprSql requires a non-empty rowAlias.');
    }
    const dialect = GetDialect(platform);
    const q = (c: string): string => qi(dialect, ValidateSqlIdentifierOrThrow(c, 'PrimaryKeyColumn'));
    const pkFields = (sourceEntity.PrimaryKeys ?? []).filter((f) => !f.IsVirtual);
    if (pkFields.length === 0) {
        throw new Error(`Entity '${sourceEntity.Name}' has no physical primary key columns for SourceRecordKey projection.`);
    }
    if (pkFields.length === 1) {
        const [pk] = pkFields;
        const pkType = (pk.Type ?? '').trim().toLowerCase();
        const colRef = `${safeAlias}.${q(pk.Name)}`;
        if (pkType === 'uniqueidentifier' || pkType === 'uuid') {
            return lowerUuidExpr(platform, colRef);
        }
        const trimmed = isPg(platform)
            ? `lower(${canonicalTrimSql(platform, `(${colRef})::text`)})`
            : `LOWER(${canonicalTrimSql(platform, `CONVERT(NVARCHAR(MAX), ${colRef})`)})`;
        if (isPg(platform)) {
            return (
                `CASE WHEN octet_length(convert_to(${trimmed}, 'UTF8')) <= ${RECORD_ACCESS_SOURCE_KEY_MAX_LENGTH} THEN ${trimmed} ` +
                `ELSE 'sha256:' || encode(sha256(convert_to(${trimmed}, 'UTF8')), 'hex') END`
            );
        }
        const fnHash = qSchema(dialect, coreSchema, 'fn_mj_rls_utf8_sha256');
        const fnByteLen = qSchema(dialect, coreSchema, 'fn_mj_rls_utf8_byte_length');
        return (
            `CASE WHEN ${fnByteLen}(${trimmed}) <= ${RECORD_ACCESS_SOURCE_KEY_MAX_LENGTH} THEN ${trimmed} ` +
            `ELSE N'sha256:' + ${fnHash}(${trimmed}) END`
        );
    }

    // Deterministic, collision-free composite key canonicalization (`percent-escaped key=val||key2=val2`) sorted by PK column name.
    const escapeCompositeDelimiter = (valExpr: string): string =>
        isPg(platform)
            ? `replace(replace(replace(${valExpr}, '%', '%25'), '|', '%7C'), '=', '%3D')`
            : `REPLACE(REPLACE(REPLACE(${valExpr}, N'%', N'%25'), N'|', N'%7C'), N'=', N'%3D')`;

    const sortedPks = [...pkFields].sort((a, b) => a.Name.localeCompare(b.Name));
    const parts = sortedPks.map((pk) => {
        const colRef = `${safeAlias}.${q(pk.Name)}`;
        const keyPrefix = pk.Name.toLowerCase()
            .replace(/%/g, '%25')
            .replace(/\|/g, '%7C')
            .replace(/=/g, '%3D')
            .replace(/'/g, "''");
        const valExpr = isPg(platform)
            ? escapeCompositeDelimiter(`COALESCE(lower((${colRef})::text), '')`)
            : escapeCompositeDelimiter(`ISNULL(LOWER(CONVERT(NVARCHAR(MAX), ${colRef})), N'')`);
        return isPg(platform) ? `'${keyPrefix}=' || ${valExpr}` : `N'${keyPrefix}=' + ${valExpr}`;
    });
    const combined = isPg(platform) ? `concat_ws('||', ${parts.join(', ')})` : parts.join(` + N'||' + `);
    if (isPg(platform)) {
        return (
            `CASE WHEN octet_length(convert_to(${combined}, 'UTF8')) <= ${RECORD_ACCESS_SOURCE_KEY_MAX_LENGTH} THEN ${combined} ` +
            `ELSE 'sha256:' || encode(sha256(convert_to(${combined}, 'UTF8')), 'hex') END`
        );
    }
    const fnHash = qSchema(dialect, coreSchema, 'fn_mj_rls_utf8_sha256');
    const fnByteLen = qSchema(dialect, coreSchema, 'fn_mj_rls_utf8_byte_length');
    return (
        `CASE WHEN ${fnByteLen}(${combined}) <= ${RECORD_ACCESS_SOURCE_KEY_MAX_LENGTH} THEN ${combined} ` +
        `ELSE N'sha256:' + ${fnHash}(${combined}) END`
    );
}

/**
 * Compiles one or more active Tier-1 `EntityAccessPolicy` rows sharing `(SourceEntityID, SourceKind)`
 * into a unified deduplicated `SELECT` matching database triggers bit-for-bit.
 */
export function BuildDeclarativePoliciesExpectedGrantSelectSql(
    platform: 'sqlserver' | 'postgresql',
    coreSchema: string,
    policies: readonly ValidatedEntityAccessPolicy[]
): string {
    if (policies.length === 0) {
        throw new Error('BuildDeclarativePoliciesExpectedGrantSelectSql requires at least one validated policy.');
    }
    const dialect = GetDialect(platform);
    const q = (col: string): string => qi(dialect, col);
    const nullDate = isPg(platform) ? 'NULL::timestamptz' : 'CAST(NULL AS DATETIMEOFFSET(7))';
    const nullUuid = isPg(platform) ? 'NULL::uuid' : 'CAST(NULL AS UNIQUEIDENTIFIER)';
    const first = policies[0];
    if (!IsValidUUID(first.SourceEntity.ID)) {
        throw new Error(`Invalid SourceEntity.ID '${String(first.SourceEntity.ID)}' for entity '${first.SourceEntity.Name}'.`);
    }
    const srcTableSql = qSchema(
        dialect,
        ValidateSqlIdentifierOrThrow(first.SourceEntity.SchemaName, 'SourceEntity.SchemaName'),
        ValidateSqlIdentifierOrThrow(first.SourceEntity.BaseTable, 'SourceEntity.BaseTable')
    );
    const sourceKeyExpr = BuildSourceRecordKeyExprSql(platform, coreSchema, first.SourceEntity, 'src');

    const branches = policies.map((vp) => {
        const p = vp.Policy;
        if (!IsValidUUID(vp.TargetEntity.ID)) {
            throw new Error(`Invalid TargetEntity.ID '${String(vp.TargetEntity.ID)}' for entity '${vp.TargetEntity.Name}'.`);
        }
        if (!IsValidUUID(vp.SourceEntity.ID)) {
            throw new Error(`Invalid SourceEntity.ID '${String(vp.SourceEntity.ID)}' for entity '${vp.SourceEntity.Name}'.`);
        }
        const targetEntLit = isPg(platform)
            ? `'${vp.TargetEntity.ID}'::uuid`
            : `CAST('${vp.TargetEntity.ID}' AS UNIQUEIDENTIFIER)`;
        const srcEntLit = isPg(platform)
            ? `'${vp.SourceEntity.ID}'::uuid`
            : `CAST('${vp.SourceEntity.ID}' AS UNIQUEIDENTIFIER)`;
        const { uuidExpr, keyExpr } = BuildFieldRecordUuidAndKeyExpr(
            platform,
            coreSchema,
            vp.TargetRecordFieldInfo,
            `src.${q(vp.TargetRecordFieldInfo.Name)}`
        );

        const principalTypeRaw = p.PrincipalSourceType!;
        const pTypeLit = isPg(platform)
            ? `'${principalTypeRaw.replace(/'/g, "''")}'::varchar(50)`
            : `CAST(N'${principalTypeRaw.replace(/'/g, "''")}' AS NVARCHAR(50))`;
        const isPublicBroadcast = principalTypeRaw === 'Public';
        const pIdExpr = isPublicBroadcast
            ? nullUuid
            : vp.PrincipalIDFieldInfo
              ? CompileSafePrincipalUuidExprSql(platform, vp.PrincipalIDFieldInfo, `src.${q(vp.PrincipalIDFieldInfo.Name)}`)
              : nullUuid;

        const tierExpr = CompileVisibilityTierSql(
            vp.VisibilityFieldInfo,
            vp.VisibilityTierMap,
            p.DefaultMaxVisibilityTier,
            platform,
            'src'
        );
        const sKindRaw = vp.SourceKind.replace(/'/g, "''");
        const sKindLit = isPg(platform) ? `'${sKindRaw}'::varchar(30)` : `CAST(N'${sKindRaw}' AS NVARCHAR(30))`;

        const whereClauses: string[] = [
            `src.${q(vp.TargetRecordFieldInfo.Name)} IS NOT NULL`,
            isPg(platform) ? `char_length(${keyExpr}) > 0` : `DATALENGTH(${keyExpr}) > 0`,
        ];
        if (!isPublicBroadcast && vp.PrincipalIDFieldInfo) {
            whereClauses.push(`${pIdExpr} IS NOT NULL`);
        }
        const condSql = CompileConditionRulesSql(vp.ConditionRules, vp.SourceEntity, platform, 'src');
        if (condSql) {
            whereClauses.push(`(${condSql})`);
        }

        const typedRecordKeyExpr = isPg(platform)
            ? `${keyExpr}::varchar(${RECORD_ACCESS_KEY_MAX_LENGTH})`
            : `CAST(${keyExpr} AS NVARCHAR(${RECORD_ACCESS_KEY_MAX_LENGTH}))`;
        const typedSourceKeyExpr = isPg(platform)
            ? `${sourceKeyExpr}::varchar(${RECORD_ACCESS_SOURCE_KEY_MAX_LENGTH})`
            : `CAST(${sourceKeyExpr} AS NVARCHAR(${RECORD_ACCESS_SOURCE_KEY_MAX_LENGTH}))`;

        return (
            `SELECT ${targetEntLit} AS ${q('EntityID')}, ` +
            `${uuidExpr} AS ${q('RecordUUID')}, ` +
            `${typedRecordKeyExpr} AS ${q('RecordKey')}, ` +
            `${pTypeLit} AS ${q('PrincipalType')}, ` +
            `${pIdExpr} AS ${q('PrincipalID')}, ` +
            `${boolLiteral(platform, Boolean(p.CanRead))} AS ${q('CanRead')}, ` +
            `${boolLiteral(platform, Boolean(p.CanUpdate))} AS ${q('CanUpdate')}, ` +
            `${boolLiteral(platform, Boolean(p.CanDelete))} AS ${q('CanDelete')}, ` +
            `${boolLiteral(platform, Boolean(p.CanShare))} AS ${q('CanShare')}, ` +
            `${tierExpr} AS ${q('MaxVisibilityTier')}, ` +
            `${boolLiteral(platform, Boolean(p.InheritUpHierarchy))} AS ${q('InheritUpHierarchy')}, ` +
            `${boolLiteral(platform, Boolean(p.PropagatesToLinked))} AS ${q('PropagatesToLinked')}, ` +
            `${sKindLit} AS ${q('SourceKind')}, ` +
            `${srcEntLit} AS ${q('SourceEntityID')}, ` +
            `${typedSourceKeyExpr} AS ${q('SourceRecordKey')}, ` +
            `${nullDate} AS ${q('ExpiresAt')} ` +
            `FROM ${srcTableSql} AS src ` +
            `WHERE ${whereClauses.join(' AND ')}`
        );
    });

    if (branches.length === 1) {
        return branches[0];
    }

    const aggBit = (colName: string): string =>
        isPg(platform) ? `BOOL_OR(u.${q(colName)})` : `CAST(MAX(CAST(u.${q(colName)} AS TINYINT)) AS BIT)`;
    const aggTier = isPg(platform)
        ? `CAST(MAX(u.${q('MaxVisibilityTier')}) AS SMALLINT)`
        : `CAST(MAX(u.${q('MaxVisibilityTier')}) AS TINYINT)`;

    return (
        `SELECT ` +
        `u.${q('EntityID')} AS ${q('EntityID')}, ` +
        `u.${q('RecordUUID')} AS ${q('RecordUUID')}, ` +
        `u.${q('RecordKey')} AS ${q('RecordKey')}, ` +
        `u.${q('PrincipalType')} AS ${q('PrincipalType')}, ` +
        `u.${q('PrincipalID')} AS ${q('PrincipalID')}, ` +
        `${aggBit('CanRead')} AS ${q('CanRead')}, ` +
        `${aggBit('CanUpdate')} AS ${q('CanUpdate')}, ` +
        `${aggBit('CanDelete')} AS ${q('CanDelete')}, ` +
        `${aggBit('CanShare')} AS ${q('CanShare')}, ` +
        `${aggTier} AS ${q('MaxVisibilityTier')}, ` +
        `${aggBit('InheritUpHierarchy')} AS ${q('InheritUpHierarchy')}, ` +
        `${aggBit('PropagatesToLinked')} AS ${q('PropagatesToLinked')}, ` +
        `u.${q('SourceKind')} AS ${q('SourceKind')}, ` +
        `u.${q('SourceEntityID')} AS ${q('SourceEntityID')}, ` +
        `u.${q('SourceRecordKey')} AS ${q('SourceRecordKey')}, ` +
        `MAX(u.${q('ExpiresAt')}) AS ${q('ExpiresAt')} ` +
        `FROM (${branches.join(' UNION ALL ')}) AS u ` +
        `GROUP BY u.${q('EntityID')}, u.${q('RecordUUID')}, u.${q('RecordKey')}, u.${q('PrincipalType')}, u.${q('PrincipalID')}, ` +
        `u.${q('SourceKind')}, u.${q('SourceEntityID')}, u.${q('SourceRecordKey')}`
    );
}

/** Converts a validated {@link ValidatedHierarchyClosureConfig} to {@link DeclarativeHierarchyClosureSpec}. */
export function BuildDeclarativeHierarchySpec(
    config: ValidatedHierarchyClosureConfig,
    platform: 'sqlserver' | 'postgresql'
): DeclarativeHierarchyClosureSpec {
    if (!IsValidUUID(config.Entity.ID)) {
        throw new Error(`Invalid Entity.ID '${String(config.Entity.ID)}' for hierarchy entity '${config.Entity.Name}'.`);
    }
    return {
        SourceName: `${config.Entity.Name} (${config.ParentField.Name}) -> RecordHierarchyClosure [${config.Scope}]`,
        EntityID: config.Entity.ID,
        EntityName: config.Entity.Name,
        SchemaName: ValidateSqlIdentifierOrThrow(config.Entity.SchemaName, 'Entity.SchemaName'),
        TableName: ValidateSqlIdentifierOrThrow(config.Entity.BaseTable, 'Entity.BaseTable'),
        PrimaryKeyColumn: ValidateSqlIdentifierOrThrow(config.PrimaryKeyField.Name, 'PrimaryKeyField.Name'),
        ParentColumn: ValidateSqlIdentifierOrThrow(config.ParentField.Name, 'ParentField.Name'),
        InheritanceScope: config.Scope,
        MaxClosureDepth: config.MaxClosureDepth,
        EffectiveParentConditionSql: CompileClosureInheritancePredicateSql(config, platform, 'c'),
    };
}

/** Builds a read-only drift comparison query (expected vs actual + counts + checksum) for a Core grant source. */
export function BuildCoreGrantDriftCheckQuery(
    platform: 'sqlserver' | 'postgresql',
    coreSchema: string,
    spec: CoreGrantSourceSpec,
    targetEntityIdFilter: string | null
): GrantDriftSqlStatement {
    const collector = new SqlParameterCollector(platform);
    const effectiveTargetFilter = spec.FixedTargetEntityID ? null : targetEntityIdFilter;
    const targetParamRaw = effectiveTargetFilter ? collector.Bind(effectiveTargetFilter) : null;
    const expectedSql = BuildExpectedCoreGrantSelectSql(platform, coreSchema, spec, targetParamRaw);
    return buildGrantDriftQueryWithCollector(
        platform,
        coreSchema,
        spec.SourceEntityID,
        spec.SourceKind,
        expectedSql,
        effectiveTargetFilter,
        targetParamRaw,
        collector
    );
}

/** Builds a read-only drift comparison query from an arbitrary validated {@link DeclarativeGrantSourceSpec}. */
export function BuildDeclarativeGrantDriftCheckQuery(
    platform: 'sqlserver' | 'postgresql',
    coreSchema: string,
    spec: DeclarativeGrantSourceSpec,
    targetEntityIdFilter: string | null
): GrantDriftSqlStatement {
    const collector = new SqlParameterCollector(platform);
    const effectiveTargetFilter = targetEntityIdFilter ?? spec.FixedTargetEntityID;
    const targetParamRaw = effectiveTargetFilter ? collector.Bind(effectiveTargetFilter) : null;
    const wrappedExpected = targetParamRaw
        ? `SELECT * FROM (${spec.ExpectedSelectSql}) AS decl WHERE decl.${qi(GetDialect(platform), 'EntityID')} = ${pgUuidExpr(platform, targetParamRaw)}`
        : spec.ExpectedSelectSql;
    return buildGrantDriftQueryWithCollector(
        platform,
        coreSchema,
        spec.SourceEntityID,
        spec.SourceKind,
        wrappedExpected,
        effectiveTargetFilter,
        targetParamRaw,
        collector
    );
}

function buildGrantDriftQueryWithCollector(
    platform: 'sqlserver' | 'postgresql',
    coreSchema: string,
    sourceEntityID: string,
    sourceKind: MJRecordAccessGrantEntity['SourceKind'],
    expectedSql: string,
    effectiveTargetFilter: string | null,
    targetParamRaw: string | null,
    collector: SqlParameterCollector
): GrantDriftSqlStatement {
    const dialect = GetDialect(platform);
    const q = (col: string): string => qi(dialect, col);
    const targetParam = targetParamRaw ? pgUuidExpr(platform, targetParamRaw) : null;
    const ragTbl = qSchema(dialect, coreSchema, 'RecordAccessGrant');
    const srcEntityParam = pgUuidExpr(platform, collector.Bind(sourceEntityID));
    const srcKindParam = pgVarcharExpr(platform, collector.Bind(sourceKind), 30);
    const actualTargetFilter = effectiveTargetFilter && targetParam ? ` AND ${q('EntityID')} = ${targetParam}` : '';
    const actualSql =
        `SELECT ${q('EntityID')}, ${q('RecordUUID')}, ${q('RecordKey')}, ${q('PrincipalType')}, ${q('PrincipalID')}, ` +
        `${q('CanRead')}, ${q('CanUpdate')}, ${q('CanDelete')}, ${q('CanShare')}, ${q('MaxVisibilityTier')}, ` +
        `${q('InheritUpHierarchy')}, ${q('PropagatesToLinked')}, ${q('SourceKind')}, ${q('SourceEntityID')}, ${q('SourceRecordKey')}, ${q('ExpiresAt')} ` +
        `FROM ${ragTbl} WHERE ${q('SourceEntityID')} = ${srcEntityParam} AND ${q('SourceKind')} = ${srcKindParam}${actualTargetFilter}`;
    const joinCond = buildGrantProvenanceJoinPredicates(dialect, platform, 'a', 'e');
    const diffPred = buildGrantValueDiffPredicate(dialect, 'a', 'e');

    const sql =
        `WITH expected AS (${expectedSql}), actual AS (${actualSql}) ` +
        `SELECT ` +
        `(SELECT COUNT(*) FROM expected) AS ${q('ExpectedCount')}, ` +
        `(SELECT COUNT(*) FROM actual) AS ${q('ActualCount')}, ` +
        `(SELECT COUNT(*) FROM expected e WHERE NOT EXISTS (SELECT 1 FROM actual a WHERE ${joinCond})) AS ${q('MissingCount')}, ` +
        `(SELECT COUNT(*) FROM actual a WHERE NOT EXISTS (SELECT 1 FROM expected e WHERE ${joinCond})) AS ${q('OrphanedCount')}, ` +
        `(SELECT COUNT(*) FROM actual a INNER JOIN expected e ON ${joinCond} WHERE ${diffPred}) AS ${q('StaleCount')}, ` +
        `${buildGrantChecksumSelectExpr(dialect, platform, 'expected')} AS ${q('ExpectedChecksum')}, ` +
        `${buildGrantChecksumSelectExpr(dialect, platform, 'actual')} AS ${q('ActualChecksum')}`;
    return { Sql: sql, Parameters: collector.Parameters };
}

/** Builds the three transactional reconciliation statements (`DELETE` orphans, `UPDATE` stale, `INSERT` missing) for a Core grant source. */
export function BuildCoreGrantReconcileStatements(
    platform: 'sqlserver' | 'postgresql',
    coreSchema: string,
    spec: CoreGrantSourceSpec,
    targetEntityIdFilter: string | null
): { DeleteOrphans: GrantDriftSqlStatement; UpdateStale: GrantDriftSqlStatement; InsertMissing: GrantDriftSqlStatement } {
    const effectiveTargetFilter = spec.FixedTargetEntityID ? null : targetEntityIdFilter;
    return buildGrantReconcileStatementsGeneric(
        platform,
        coreSchema,
        spec.SourceEntityID,
        spec.SourceKind,
        effectiveTargetFilter,
        (targetParamRaw) => BuildExpectedCoreGrantSelectSql(platform, coreSchema, spec, targetParamRaw)
    );
}

/** Builds transactional reconciliation statements (`DELETE` orphans, `UPDATE` stale, `INSERT` missing) for a declarative grant source. */
export function BuildDeclarativeGrantReconcileStatements(
    platform: 'sqlserver' | 'postgresql',
    coreSchema: string,
    spec: DeclarativeGrantSourceSpec,
    targetEntityIdFilter: string | null
): { DeleteOrphans: GrantDriftSqlStatement; UpdateStale: GrantDriftSqlStatement; InsertMissing: GrantDriftSqlStatement } {
    const dialect = GetDialect(platform);
    const effectiveTargetFilter = targetEntityIdFilter ?? spec.FixedTargetEntityID;
    return buildGrantReconcileStatementsGeneric(
        platform,
        coreSchema,
        spec.SourceEntityID,
        spec.SourceKind,
        effectiveTargetFilter,
        (targetParamRaw) =>
            targetParamRaw
                ? `SELECT * FROM (${spec.ExpectedSelectSql}) AS decl WHERE decl.${qi(dialect, 'EntityID')} = ${pgUuidExpr(platform, targetParamRaw)}`
                : spec.ExpectedSelectSql
    );
}

function buildGrantReconcileStatementsGeneric(
    platform: 'sqlserver' | 'postgresql',
    coreSchema: string,
    sourceEntityID: string,
    sourceKind: MJRecordAccessGrantEntity['SourceKind'],
    effectiveTargetFilter: string | null,
    expectedSqlBuilder: (targetParamRaw: string | null) => string
): { DeleteOrphans: GrantDriftSqlStatement; UpdateStale: GrantDriftSqlStatement; InsertMissing: GrantDriftSqlStatement } {
    const dialect = GetDialect(platform);
    const q = (col: string): string => qi(dialect, col);
    const ragTbl = qSchema(dialect, coreSchema, 'RecordAccessGrant');
    const joinCond = buildGrantProvenanceJoinPredicates(dialect, platform, 'a', 'e');
    const diffPred = buildGrantValueDiffPredicate(dialect, 'a', 'e');

    const makeDeleteOrphans = (): GrantDriftSqlStatement => {
        const collector = new SqlParameterCollector(platform);
        const targetParamRaw = effectiveTargetFilter ? collector.Bind(effectiveTargetFilter) : null;
        const targetParam = targetParamRaw ? pgUuidExpr(platform, targetParamRaw) : null;
        const expectedSql = expectedSqlBuilder(targetParamRaw);
        const srcEntityParam = pgUuidExpr(platform, collector.Bind(sourceEntityID));
        const srcKindParam = pgVarcharExpr(platform, collector.Bind(sourceKind), 30);
        const actualFilter = targetParam ? ` AND a.${q('EntityID')} = ${targetParam}` : '';
        const sql = isPg(platform)
            ? `WITH expected AS (${expectedSql}) ` +
              `DELETE FROM ${ragTbl} AS a ` +
              `WHERE a.${q('SourceEntityID')} = ${srcEntityParam} AND a.${q('SourceKind')} = ${srcKindParam}${actualFilter} ` +
              `AND NOT EXISTS (SELECT 1 FROM expected AS e WHERE ${joinCond}) RETURNING a.${q('ID')}`
            : `WITH expected AS (${expectedSql}) ` +
              `DELETE a OUTPUT deleted.${q('ID')} FROM ${ragTbl} AS a ` +
              `WHERE a.${q('SourceEntityID')} = ${srcEntityParam} AND a.${q('SourceKind')} = ${srcKindParam}${actualFilter} ` +
              `AND NOT EXISTS (SELECT 1 FROM expected AS e WHERE ${joinCond})`;
        return { Sql: sql, Parameters: collector.Parameters };
    };

    const makeUpdateStale = (): GrantDriftSqlStatement => {
        const collector = new SqlParameterCollector(platform);
        const targetParamRaw = effectiveTargetFilter ? collector.Bind(effectiveTargetFilter) : null;
        const targetParam = targetParamRaw ? pgUuidExpr(platform, targetParamRaw) : null;
        const expectedSql = expectedSqlBuilder(targetParamRaw);
        const srcEntityParam = pgUuidExpr(platform, collector.Bind(sourceEntityID));
        const srcKindParam = pgVarcharExpr(platform, collector.Bind(sourceKind), 30);
        const actualFilter = targetParam ? ` AND a.${q('EntityID')} = ${targetParam}` : '';
        const setBody =
            `${q('RecordUUID')} = e.${q('RecordUUID')}, ` +
            `${q('CanRead')} = e.${q('CanRead')}, ` +
            `${q('CanUpdate')} = e.${q('CanUpdate')}, ` +
            `${q('CanDelete')} = e.${q('CanDelete')}, ` +
            `${q('CanShare')} = e.${q('CanShare')}, ` +
            `${q('MaxVisibilityTier')} = e.${q('MaxVisibilityTier')}, ` +
            `${q('InheritUpHierarchy')} = e.${q('InheritUpHierarchy')}, ` +
            `${q('PropagatesToLinked')} = e.${q('PropagatesToLinked')}, ` +
            `${q('ExpiresAt')} = e.${q('ExpiresAt')}`;
        const sql = isPg(platform)
            ? `WITH expected AS (${expectedSql}) ` +
              `UPDATE ${ragTbl} AS a SET ${setBody} ` +
              `FROM expected AS e ` +
              `WHERE a.${q('SourceEntityID')} = ${srcEntityParam} AND a.${q('SourceKind')} = ${srcKindParam}${actualFilter} ` +
              `AND ${joinCond} AND ${diffPred} RETURNING a.${q('ID')}`
            : `WITH expected AS (${expectedSql}) ` +
              `UPDATE a SET ${setBody} OUTPUT inserted.${q('ID')} ` +
              `FROM ${ragTbl} AS a INNER JOIN expected AS e ON ${joinCond} ` +
              `WHERE a.${q('SourceEntityID')} = ${srcEntityParam} AND a.${q('SourceKind')} = ${srcKindParam}${actualFilter} ` +
              `AND ${diffPred}`;
        return { Sql: sql, Parameters: collector.Parameters };
    };

    const makeInsertMissing = (): GrantDriftSqlStatement => {
        const collector = new SqlParameterCollector(platform);
        const targetParamRaw = effectiveTargetFilter ? collector.Bind(effectiveTargetFilter) : null;
        const targetParam = targetParamRaw ? pgUuidExpr(platform, targetParamRaw) : null;
        const expectedSql = expectedSqlBuilder(targetParamRaw);
        const srcEntityParam = pgUuidExpr(platform, collector.Bind(sourceEntityID));
        const srcKindParam = pgVarcharExpr(platform, collector.Bind(sourceKind), 30);
        const actualFilter = targetParam ? ` AND a.${q('EntityID')} = ${targetParam}` : '';
        const cols =
            `${q('EntityID')}, ${q('RecordUUID')}, ${q('RecordKey')}, ${q('PrincipalType')}, ${q('PrincipalID')}, ` +
            `${q('CanRead')}, ${q('CanUpdate')}, ${q('CanDelete')}, ${q('CanShare')}, ${q('MaxVisibilityTier')}, ` +
            `${q('InheritUpHierarchy')}, ${q('PropagatesToLinked')}, ${q('SourceKind')}, ${q('SourceEntityID')}, ${q('SourceRecordKey')}, ${q('ExpiresAt')}`;
        const selectCols =
            `e.${q('EntityID')}, e.${q('RecordUUID')}, e.${q('RecordKey')}, e.${q('PrincipalType')}, e.${q('PrincipalID')}, ` +
            `e.${q('CanRead')}, e.${q('CanUpdate')}, e.${q('CanDelete')}, e.${q('CanShare')}, e.${q('MaxVisibilityTier')}, ` +
            `e.${q('InheritUpHierarchy')}, e.${q('PropagatesToLinked')}, e.${q('SourceKind')}, e.${q('SourceEntityID')}, e.${q('SourceRecordKey')}, e.${q('ExpiresAt')}`;
        const notExistsClause =
            `WHERE NOT EXISTS (SELECT 1 FROM ${ragTbl} AS a WHERE a.${q('SourceEntityID')} = ${srcEntityParam} AND a.${q('SourceKind')} = ${srcKindParam}${actualFilter} AND ${joinCond})`;
        const sql = isPg(platform)
            ? `WITH expected AS (${expectedSql}) INSERT INTO ${ragTbl} (${cols}) SELECT ${selectCols} FROM expected AS e ${notExistsClause} RETURNING ${q('ID')}`
            : `WITH expected AS (${expectedSql}) INSERT INTO ${ragTbl} (${cols}) OUTPUT inserted.${q('ID')} SELECT ${selectCols} FROM expected AS e ${notExistsClause}`;
        return { Sql: sql, Parameters: collector.Parameters };
    };

    return {
        DeleteOrphans: makeDeleteOrphans(),
        UpdateStale: makeUpdateStale(),
        InsertMissing: makeInsertMissing(),
    };
}

/** Builds the recursive CTE deriving expected closure edges or unfiltered physical cycles/depth violations. */
function buildExpectedClosureWalkCte(
    platform: 'sqlserver' | 'postgresql',
    coreSchema: string,
    spec: DeclarativeHierarchyClosureSpec,
    options?: {
        readonly cteName?: string;
        readonly includeInheritanceCondition?: boolean;
        readonly omitWithKeyword?: boolean;
    }
): string {
    const dialect = GetDialect(platform);
    const q = (col: string): string => qi(dialect, col);
    const schemaName = ValidateSqlIdentifierOrThrow(spec.SchemaName?.trim() || coreSchema, 'HierarchySpec.SchemaName');
    const tableName = ValidateSqlIdentifierOrThrow(spec.TableName, 'HierarchySpec.TableName');
    const pkCol = ValidateSqlIdentifierOrThrow(spec.PrimaryKeyColumn?.trim() || 'ID', 'HierarchySpec.PrimaryKeyColumn');
    const parentCol = ValidateSqlIdentifierOrThrow(spec.ParentColumn, 'HierarchySpec.ParentColumn');
    const cteName = options?.cteName ?? 'closure_walk';
    const includeCondition = options?.includeInheritanceCondition ?? true;
    const maxDepth = spec.MaxClosureDepth ?? RECORD_HIERARCHY_MAX_CLOSURE_DEPTH;
    const overflowDepth = maxDepth + 1;
    const tbl = qSchema(dialect, schemaName, tableName);
    const recWord = options?.omitWithKeyword ? '' : isPg(platform) ? 'WITH RECURSIVE ' : 'WITH ';
    const keyExpr = (col: string): string => lowerUuidExpr(platform, col);
    const condJoinSuffix =
        includeCondition && spec.EffectiveParentConditionSql ? ` AND (${spec.EffectiveParentConditionSql})` : '';
    return (
        `${recWord}${cteName} AS (` +
        `SELECT t.${q(pkCol)} AS ${q('AncestorUUID')}, t.${q(pkCol)} AS ${q('DescendantUUID')}, ` +
        `${keyExpr(`t.${q(pkCol)}`)} AS ${q('AncestorKey')}, ${keyExpr(`t.${q(pkCol)}`)} AS ${q('DescendantKey')}, ` +
        `0 AS ${q('Depth')}, ` +
        `CASE WHEN t.${q(parentCol)} = t.${q(pkCol)} THEN 1 ELSE 0 END AS ${q('IsCycle')} ` +
        `FROM ${tbl} AS t ` +
        `UNION ALL ` +
        `SELECT w.${q('AncestorUUID')}, c.${q(pkCol)} AS ${q('DescendantUUID')}, ` +
        `w.${q('AncestorKey')}, ${keyExpr(`c.${q(pkCol)}`)} AS ${q('DescendantKey')}, ` +
        `w.${q('Depth')} + 1 AS ${q('Depth')}, ` +
        `CASE WHEN c.${q(pkCol)} = w.${q('AncestorUUID')} THEN 1 ELSE 0 END AS ${q('IsCycle')} ` +
        `FROM ${cteName} AS w ` +
        `INNER JOIN ${tbl} AS c ON c.${q(parentCol)} = w.${q('DescendantUUID')}${condJoinSuffix} ` +
        `WHERE w.${q('Depth')} < ${overflowDepth} AND w.${q('IsCycle')} = 0` +
        `)`
    );
}

/** Builds a read-only drift comparison query for a Core or declarative hierarchy closure. */
export function BuildCoreHierarchyDriftCheckQuery(
    platform: 'sqlserver' | 'postgresql',
    coreSchema: string,
    spec: DeclarativeHierarchyClosureSpec
): GrantDriftSqlStatement {
    if (!IsValidUUID(spec.EntityID)) {
        throw new Error(`Invalid EntityID '${String(spec.EntityID)}' in BuildCoreHierarchyDriftCheckQuery.`);
    }
    const dialect = GetDialect(platform);
    const q = (col: string): string => qi(dialect, col);
    const rhcTbl = qSchema(dialect, coreSchema, 'RecordHierarchyClosure');
    const collector = new SqlParameterCollector(platform);
    const entityParam = pgUuidExpr(platform, collector.Bind(spec.EntityID));
    const scopeParam = pgVarcharExpr(platform, collector.Bind(spec.InheritanceScope), 30);
    const hasCondition = Boolean(spec.EffectiveParentConditionSql);
    const cteClause = hasCondition
        ? `${buildExpectedClosureWalkCte(platform, coreSchema, spec, {
              cteName: 'phys_closure_walk',
              includeInheritanceCondition: false,
          })}, ${buildExpectedClosureWalkCte(platform, coreSchema, spec, {
              cteName: 'closure_walk',
              includeInheritanceCondition: true,
              omitWithKeyword: true,
          })}`
        : buildExpectedClosureWalkCte(platform, coreSchema, spec);
    const violationCteName = hasCondition ? 'phys_closure_walk' : 'closure_walk';
    const maxDepth = spec.MaxClosureDepth ?? RECORD_HIERARCHY_MAX_CLOSURE_DEPTH;
    const actualSql =
        `SELECT ${q('AncestorUUID')}, ${q('DescendantUUID')}, ${q('AncestorKey')}, ${q('DescendantKey')}, ${q('Depth')} ` +
        `FROM ${rhcTbl} WHERE ${q('EntityID')} = ${entityParam} AND ${q('InheritanceScope')} = ${scopeParam}`;
    const edgeEq = `a.${q('AncestorKey')} = e.${q('AncestorKey')} AND a.${q('DescendantKey')} = e.${q('DescendantKey')}`;
    const diffPred = `a.${q('Depth')} <> e.${q('Depth')}`;

    const expectedChecksum = isPg(platform)
        ? `(SELECT COALESCE(BIT_XOR(('x' || substr(md5(concat_ws('|', "AncestorKey", "DescendantKey", "Depth"::text)), 1, 16))::bit(64)::bigint), 0)::text FROM expected)`
        : `(SELECT CAST(ISNULL(CHECKSUM_AGG(CHECKSUM(${q('AncestorKey')}, ${q('DescendantKey')}, ${q('Depth')})), 0) AS NVARCHAR(32)) FROM expected)`;
    const actualChecksum = isPg(platform)
        ? `(SELECT COALESCE(BIT_XOR(('x' || substr(md5(concat_ws('|', "AncestorKey", "DescendantKey", "Depth"::text)), 1, 16))::bit(64)::bigint), 0)::text FROM actual)`
        : `(SELECT CAST(ISNULL(CHECKSUM_AGG(CHECKSUM(${q('AncestorKey')}, ${q('DescendantKey')}, ${q('Depth')})), 0) AS NVARCHAR(32)) FROM actual)`;

    const sql =
        `${cteClause}, ` +
        `expected AS (SELECT ${q('AncestorUUID')}, ${q('DescendantUUID')}, ${q('AncestorKey')}, ${q('DescendantKey')}, ${q('Depth')} FROM closure_walk WHERE ${q('IsCycle')} = 0 AND ${q('Depth')} <= ${maxDepth}), ` +
        `actual AS (${actualSql}) ` +
        `SELECT ` +
        `(SELECT COUNT(*) FROM ${violationCteName} WHERE ${q('IsCycle')} = 1 OR ${q('Depth')} > ${maxDepth}) AS ${q('ViolationCount')}, ` +
        `(SELECT COUNT(*) FROM expected) AS ${q('ExpectedCount')}, ` +
        `(SELECT COUNT(*) FROM actual) AS ${q('ActualCount')}, ` +
        `(SELECT COUNT(*) FROM expected e WHERE NOT EXISTS (SELECT 1 FROM actual a WHERE ${edgeEq})) AS ${q('MissingCount')}, ` +
        `(SELECT COUNT(*) FROM actual a WHERE NOT EXISTS (SELECT 1 FROM expected e WHERE ${edgeEq})) AS ${q('OrphanedCount')}, ` +
        `(SELECT COUNT(*) FROM actual a INNER JOIN expected e ON ${edgeEq} WHERE ${diffPred}) AS ${q('StaleCount')}, ` +
        `${expectedChecksum} AS ${q('ExpectedChecksum')}, ` +
        `${actualChecksum} AS ${q('ActualChecksum')}`;
    return { Sql: sql, Parameters: collector.Parameters };
}

/** Builds transactional statements validating and repairing Core or declarative hierarchy closure rows under an advisory lock. */
export function BuildCoreHierarchyReconcileStatements(
    platform: 'sqlserver' | 'postgresql',
    coreSchema: string,
    spec: DeclarativeHierarchyClosureSpec
): {
    AcquireSourceTableLock: GrantDriftSqlStatement;
    AcquireLock: GrantDriftSqlStatement;
    CheckViolations: GrantDriftSqlStatement;
    DeleteOrphansAndStale: GrantDriftSqlStatement;
    InsertMissing: GrantDriftSqlStatement;
} {
    if (!IsValidUUID(spec.EntityID)) {
        throw new Error(`Invalid EntityID '${String(spec.EntityID)}' in BuildCoreHierarchyReconcileStatements.`);
    }
    const dialect = GetDialect(platform);
    const q = (col: string): string => qi(dialect, col);
    const schemaName = ValidateSqlIdentifierOrThrow(spec.SchemaName?.trim() || coreSchema, 'HierarchySpec.SchemaName');
    const tableName = ValidateSqlIdentifierOrThrow(spec.TableName, 'HierarchySpec.TableName');
    const sourceTbl = qSchema(dialect, schemaName, tableName);
    const rhcTbl = qSchema(dialect, coreSchema, 'RecordHierarchyClosure');
    const physicalWalkCte = buildExpectedClosureWalkCte(platform, coreSchema, spec, {
        includeInheritanceCondition: false,
    });
    const walkCte = buildExpectedClosureWalkCte(platform, coreSchema, spec, {
        includeInheritanceCondition: true,
    });
    const maxDepth = spec.MaxClosureDepth ?? RECORD_HIERARCHY_MAX_CLOSURE_DEPTH;

    // Lock SourceTable before acquiring MJ_RHC advisory/applock to match trigger lock acquisition order (SourceTable -> MJ_RHC)
    // and prevent AB/BA deadlocks or TOCTOU mutations between CheckViolations and closure writes.
    // Keep PostgreSQL keywords lowercase so AutoQuotePostgreSQLIdentifiers preserves them bare without quoting LOCK/SHARE/MODE.
    const acquireSourceTableLock = (): GrantDriftSqlStatement => {
        const sql = isPg(platform)
            ? `lock table ${sourceTbl} in share mode`
            : `SELECT TOP 0 NULL FROM ${sourceTbl} WITH (TABLOCK, HOLDLOCK)`;
        return { Sql: sql, Parameters: [] };
    };

    const checkViolations = (): GrantDriftSqlStatement => {
        const sql =
            `${physicalWalkCte} SELECT COUNT(*) AS ${q('ViolationCount')} FROM closure_walk ` +
            `WHERE ${q('IsCycle')} = 1 OR ${q('Depth')} > ${maxDepth}`;
        return { Sql: sql, Parameters: [] };
    };

    const acquireLock = (): GrantDriftSqlStatement => {
        const collector = new SqlParameterCollector(platform);
        const resourceKey = `MJ_RHC:${spec.EntityID}:${spec.InheritanceScope}`;
        if (isPg(platform)) {
            const k1 = collector.Bind('MJ_RHC');
            const k2 = collector.Bind(`${spec.EntityID.toLowerCase()}:${spec.InheritanceScope}`);
            return {
                Sql: `SELECT pg_advisory_xact_lock(hashtext(${k1}::text), hashtext(${k2}::text))`,
                Parameters: collector.Parameters,
            };
        }
        const lockKey = collector.Bind(resourceKey);
        return {
            Sql: `EXEC sp_getapplock @Resource = ${lockKey}, @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 30000`,
            Parameters: collector.Parameters,
        };
    };

    const deleteOrphansAndStale = (): GrantDriftSqlStatement => {
        const collector = new SqlParameterCollector(platform);
        const entityParam = pgUuidExpr(platform, collector.Bind(spec.EntityID));
        const scopeParam = pgVarcharExpr(platform, collector.Bind(spec.InheritanceScope), 30);
        const validMatch =
            `e.${q('AncestorKey')} = a.${q('AncestorKey')} AND e.${q('DescendantKey')} = a.${q('DescendantKey')} AND e.${q('Depth')} = a.${q('Depth')}`;
        const sql = isPg(platform)
            ? `${walkCte} DELETE FROM ${rhcTbl} AS a ` +
              `WHERE a.${q('EntityID')} = ${entityParam} AND a.${q('InheritanceScope')} = ${scopeParam} ` +
              `AND NOT EXISTS (SELECT 1 FROM closure_walk AS e WHERE e.${q('IsCycle')} = 0 AND e.${q('Depth')} <= ${maxDepth} AND ${validMatch}) ` +
              `RETURNING a.${q('ID')}`
            : `${walkCte} DELETE a OUTPUT deleted.${q('ID')} FROM ${rhcTbl} AS a ` +
              `WHERE a.${q('EntityID')} = ${entityParam} AND a.${q('InheritanceScope')} = ${scopeParam} ` +
              `AND NOT EXISTS (SELECT 1 FROM closure_walk AS e WHERE e.${q('IsCycle')} = 0 AND e.${q('Depth')} <= ${maxDepth} AND ${validMatch})`;
        return { Sql: sql, Parameters: collector.Parameters };
    };

    const insertMissing = (): GrantDriftSqlStatement => {
        const collector = new SqlParameterCollector(platform);
        const entityParam = pgUuidExpr(platform, collector.Bind(spec.EntityID));
        const scopeParam = pgVarcharExpr(platform, collector.Bind(spec.InheritanceScope), 30);
        const cols =
            `${q('EntityID')}, ${q('AncestorUUID')}, ${q('DescendantUUID')}, ${q('AncestorKey')}, ${q('DescendantKey')}, ${q('Depth')}, ${q('InheritanceScope')}`;
        const notExists =
            `NOT EXISTS (SELECT 1 FROM ${rhcTbl} AS a WHERE a.${q('EntityID')} = ${entityParam} AND a.${q('InheritanceScope')} = ${scopeParam} AND a.${q('AncestorKey')} = e.${q('AncestorKey')} AND a.${q('DescendantKey')} = e.${q('DescendantKey')})`;
        const selectVals =
            `${entityParam}, e.${q('AncestorUUID')}, e.${q('DescendantUUID')}, e.${q('AncestorKey')}, e.${q('DescendantKey')}, e.${q('Depth')}, ${scopeParam}`;
        const sql = isPg(platform)
            ? `${walkCte} INSERT INTO ${rhcTbl} (${cols}) SELECT ${selectVals} FROM closure_walk AS e WHERE e.${q('IsCycle')} = 0 AND e.${q('Depth')} <= ${maxDepth} AND ${notExists} RETURNING ${q('ID')}`
            : `${walkCte} INSERT INTO ${rhcTbl} (${cols}) OUTPUT inserted.${q('ID')} SELECT ${selectVals} FROM closure_walk AS e WHERE e.${q('IsCycle')} = 0 AND e.${q('Depth')} <= ${maxDepth} AND ${notExists}`;
        return { Sql: sql, Parameters: collector.Parameters };
    };

    return {
        AcquireSourceTableLock: acquireSourceTableLock(),
        AcquireLock: acquireLock(),
        CheckViolations: checkViolations(),
        DeleteOrphansAndStale: deleteOrphansAndStale(),
        InsertMissing: insertMissing(),
    };
}
