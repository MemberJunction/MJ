/**
 * Canonical Dual-Dialect Record Access Predicate & Polymorphic Attachment Template Compiler
 * (Plan §§5.3, 6.1, 7 Slice 3).
 *
 * Single source of truth generating synchronized SQL Server + PostgreSQL `Native / Native`
 * predicates for:
 * 1. Upstream polymorphic anchor entities (`GeneratePolymorphicAttachmentFilter`) with
 *    deterministic `-- @mj-rls-template-hash:` drift detection (`--check-rls-templates`).
 * 2. Downstream domain records (`CompileRecordGrantAccessPredicate`), including direct
 *    `RecordAccessGrant` + `vwUserEffectivePrincipals` seeks, broadcast `Everyone`/`Public`
 *    guards (`{{IsAnonymous}} <> '1'`), same-entity `Containment` (`RecordHierarchyClosure`),
 *    and cross-entity `ParentInherit` FK joins.
 */
import { createHash } from 'node:crypto';
import { EntityInfo, SHARED_ANONYMOUS_USER_ID } from '@memberjunction/core';
import {
    CompileConditionRulesSql,
    FormatValidatedSqlAliasPrefix,
    RECORD_ACCESS_KEY_MAX_LENGTH,
    ScreenRoleRowFilterText,
    ValidateEntityAccessPolicyMetadata,
    ValidateEntityFieldHierarchyConfig,
    ValidateSqlAliasOrThrow,
    ValidateSqlIdentifierOrThrow,
    type EntityAccessPolicyInput,
    type ValidatedEntityAccessPolicy,
} from '@memberjunction/core-entities-server';
import { IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import { GetDialect, type DatabasePlatform } from '@memberjunction/sql-dialect';
import {
    FindForbiddenFunctionCalls,
    FindForbiddenRLSObjectReferences,
    RLS_PLATFORM_PROFILES,
    RLS_STAMPED_TOKEN_MAP,
    SqlDocument,
} from '@memberjunction/sql-parser';
import { MjCoreSchema } from '../Config/config';
import type { CodeGenConnection } from './codeGenDatabaseProvider';

/** Hash marker prefix embedded in template metadata & DDL comments (`-- @mj-rls-template-hash: <sha256>`). */
export const RLS_TEMPLATE_HASH_MARKER_PREFIX = '@mj-rls-template-hash:';

const CORE_ANONYMOUS_USER_ID_UPPER = SHARED_ANONYMOUS_USER_ID.toUpperCase();
const PLACEHOLDER_UUID = '00000000-0000-0000-0000-000000000000';

/** Inner table aliases emitted by {@link buildPolymorphicLinkPropagationBranch}; outer self-anchored tables must never collide. */
const RESERVED_POLYMORPHIC_INNER_ALIASES: ReadonlySet<string> = new Set([
    'te',
    'rag',
    'uep',
    'rag_b',
    'rhc_p',
    'ep',
    'ur',
    'epd',
    'urd',
    'al',
    'al_scoped',
    'te_scoped',
    'eu',
]);

const INTEGER_DB_TYPES: ReadonlySet<string> = new Set(['tinyint', 'smallint', 'int', 'integer', 'bigint', 'int2', 'int4', 'int8']);

/** Optional inline `LegacyRowFilter` target branch for Option (b) Slice 4 anchor cutover. */
export interface LegacyRowFilterInlineTarget {
    readonly EntityID: string;
    readonly SchemaName: string;
    readonly BaseTable: string;
    readonly PrimaryKeyColumn: string;
    readonly SqlServerReadFilterSQL: string;
    readonly PostgresReadFilterSQL: string;
}

/** Declarative specification driving {@link GeneratePolymorphicAttachmentFilter}. */
export interface PolymorphicAttachmentFilterSpec {
    readonly AnchorEntityID: string;
    readonly AnchorEntityName?: string;
    readonly AnchorPrimaryKeyColumn?: string;
    readonly DirectOwnerField?: string | null;
    readonly DirectNonAnchoredGuardColumn?: string | null;
    readonly VisibilityField?: string | null;
    readonly InternalVisibilityValues?: readonly string[];
    readonly LinkTableSchema: string;
    readonly LinkTableName: string;
    readonly LinkFKColumn?: string | null;
    readonly IsSelfAnchoredLink?: boolean;
    readonly SelfAnchorConditionColumn?: string | null;
    readonly TargetEntityIDColumn: string;
    readonly TargetRecordIDColumn: string;
    readonly TargetRecordUUIDColumn: string;
    readonly UseContainmentOnAnchor?: boolean;
    readonly CoreSchema?: string;
    readonly FilterID?: string;
    readonly FilterName?: string;
    readonly FilterDescription?: string;
    readonly LegacyRowFilterTargets?: readonly LegacyRowFilterInlineTarget[];
}

export interface GeneratedPolymorphicAttachmentFilter {
    readonly Spec: PolymorphicAttachmentFilterSpec;
    readonly SqlServerFilterText: string;
    readonly PostgresFilterText: string;
    readonly TemplateHash: string;
    readonly TemplateHashMarker: string;
    readonly PlatformVariantsJSON: string;
}

export interface PolymorphicTemplateVerificationResult {
    readonly Matches: boolean;
    readonly ExpectedHash: string;
    readonly ActualHash: string | null;
    readonly Reasons: readonly string[];
}

export type RecordGrantAccessOperation = 'Read' | 'Create' | 'Update' | 'Delete';

export interface CompileRecordGrantAccessOptions {
    readonly Entity: EntityInfo;
    readonly Policies: readonly EntityAccessPolicyInput[];
    readonly AllEntities: readonly EntityInfo[];
    readonly Operation?: RecordGrantAccessOperation;
    readonly CoreSchema?: string;
    /** Optional table alias prefix when embedded inside an outer subquery (`c` -> `[c].[Col]`). */
    readonly TableAlias?: string | null;
}

export interface CompiledRecordGrantAccessPredicate {
    readonly EntityName: string;
    readonly Operation: RecordGrantAccessOperation;
    readonly SqlServerFilterText: string;
    readonly PostgresFilterText: string;
    readonly HasContainmentClosure: boolean;
    readonly ParentInheritPolicyCount: number;
}

function qIdent(platform: DatabasePlatform, name: string): string {
    return GetDialect(platform).Writer.QuoteIdentifier(name);
}

function qCol(platform: DatabasePlatform, alias: string | null, colName: string, forceQuoteAlias = false): string {
    const col = qIdent(platform, colName);
    if (!alias) {
        return col;
    }
    const validAlias = ValidateSqlAliasOrThrow(alias, 'qCol.alias')!;
    const qual =
        forceQuoteAlias || platform !== 'postgresql'
            ? qIdent(platform, validAlias)
            : FormatValidatedSqlAliasPrefix(validAlias, platform, 'qCol.alias')!;
    return `${qual}.${col}`;
}

function qTbl(platform: DatabasePlatform, schemaName: string, tableName: string, alias?: string): string {
    const ref = GetDialect(platform).Writer.QuoteSchema(schemaName, tableName);
    if (!alias) {
        return ref;
    }
    const validAlias = ValidateSqlAliasOrThrow(alias, 'qTbl.alias');
    return platform === 'postgresql' ? `${ref} AS ${validAlias}` : `${ref} AS [${validAlias}]`;
}

/**
 * Generates an inline, `SQLParser`-`Native`-compatible SQL expression normalizing string/arbitrary
 * record keys to match `CanonicalizeRecordKeyAndUUID` (trimming canonical whitespace, stripping
 * `'ID|<uuid>'`, lowercasing, and SHA-256 hashing `> 350`-byte keys).
 */
function buildCanonicalRecordKeySql(platform: DatabasePlatform, rawExpr: string): string {
    if (platform === 'postgresql') {
        const textExpr = `(${rawExpr})::text`;
        const trimmed = `btrim(${textExpr}, E' \\t\\r\\n\\f\\v\\u00a0')`;
        const norm = `lower(${trimmed})`;
        return (
            `(CASE ` +
            `WHEN ${trimmed} ~* '^ID\\|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' ` +
            `THEN lower(substring(${trimmed} FROM 4 FOR 36)) ` +
            `WHEN octet_length(convert_to(${norm}, 'UTF8')) <= ${RECORD_ACCESS_KEY_MAX_LENGTH} ` +
            `THEN ${norm} ` +
            `ELSE 'sha256:' || encode(sha256(convert_to(${norm}, 'UTF8')), 'hex') ` +
            `END)`
        );
    }

    const textExpr = `CONVERT(NVARCHAR(MAX), ${rawExpr})`;
    const trimmed = `TRIM(N' ' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM ${textExpr})`;
    const norm = `LOWER(${trimmed})`;
    return (
        `(CASE ` +
        `WHEN LEN(${trimmed}) = 39 AND UPPER(LEFT(${trimmed}, 3)) = N'ID|' AND TRY_CONVERT(UNIQUEIDENTIFIER, SUBSTRING(${trimmed}, 4, 36)) IS NOT NULL ` +
        `THEN LOWER(CONVERT(NVARCHAR(36), TRY_CONVERT(UNIQUEIDENTIFIER, SUBSTRING(${trimmed}, 4, 36)))) ` +
        `WHEN DATALENGTH(${norm}) <= ${RECORD_ACCESS_KEY_MAX_LENGTH} ` +
        `THEN CONVERT(NVARCHAR(${RECORD_ACCESS_KEY_MAX_LENGTH}), ${norm}) ` +
        `WHEN LEN(${norm}) > ${RECORD_ACCESS_KEY_MAX_LENGTH} AND PATINDEX(N'%[' + NCHAR(128) + N'-' + NCHAR(65535) + N']%', ${norm} COLLATE Latin1_General_100_BIN2) = 0 ` +
        `THEN CONVERT(NVARCHAR(${RECORD_ACCESS_KEY_MAX_LENGTH}), N'sha256:' + LOWER(CONVERT(NVARCHAR(64), HASHBYTES('SHA2_256', CONVERT(VARCHAR(MAX), ${norm})), 2))) ` +
        `ELSE CONVERT(NVARCHAR(${RECORD_ACCESS_KEY_MAX_LENGTH}), ${norm}) ` +
        `END)`
    );
}

/** Validates a `LegacyRowFilterTargets` entry's raw platform predicate fail-closed against injection and non-read-only SQL. */
function validateLegacyRowFilterTargetSql(
    target: LegacyRowFilterInlineTarget,
    index: number,
    platform: DatabasePlatform
): string[] {
    const errors: string[] = [];
    const label = `LegacyRowFilterTargets[${index}] (${target.SchemaName}.${target.BaseTable}) [${platform}]`;
    const rawSql = platform === 'postgresql' ? target.PostgresReadFilterSQL : target.SqlServerReadFilterSQL;
    if (typeof rawSql !== 'string' || rawSql.trim().length === 0) {
        return [`${label}: read filter SQL must be non-empty.`];
    }

    errors.push(...ScreenRoleRowFilterText(rawSql).map((e) => `${label}: ${e}`));

    // Reject bare or literal-embedded {{Token}} patterns and unregistered tokens
    let i = 0;
    let substituted = '';
    while (i < rawSql.length) {
        if (rawSql[i] === "'") {
            const quotedToken = /^'\{\{([A-Za-z0-9_]+)\}\}'/.exec(rawSql.slice(i));
            if (quotedToken && rawSql[i + quotedToken[0].length] !== "'") {
                const tok = quotedToken[1];
                if (!(tok in RLS_STAMPED_TOKEN_MAP)) {
                    errors.push(`${label}: token '{{${tok}}}' is not supported in native RLS expressions.`);
                }
                substituted += `'${PLACEHOLDER_UUID}'`;
                i += quotedToken[0].length;
                continue;
            }
            let end = i + 1;
            while (end < rawSql.length) {
                if (rawSql[end] === "'" && rawSql[end + 1] === "'") {
                    end += 2;
                } else if (rawSql[end] === "'") {
                    end++;
                    break;
                } else {
                    end++;
                }
            }
            const lit = rawSql.slice(i, end);
            if (/\{\{[A-Za-z0-9_]+\}\}/.test(lit)) {
                errors.push(`${label}: embedded token inside larger string literal is forbidden.`);
            }
            substituted += lit;
            i = end;
            continue;
        }
        if (rawSql[i] === '{' && rawSql[i + 1] === '{') {
            errors.push(`${label}: unquoted bare {{Token}} is forbidden; wrap tokens as '{{Token}}'.`);
        }
        substituted += rawSql[i];
        i++;
    }

    const parserDialect = RLS_PLATFORM_PROFILES[platform].Dialect;
    const forbiddenFns = FindForbiddenFunctionCalls(substituted, parserDialect);
    if (forbiddenFns.length > 0) {
        errors.push(`${label}: forbidden function(s) detected: ${forbiddenFns.join(', ')}.`);
    }
    const forbiddenObjs = FindForbiddenRLSObjectReferences(substituted, parserDialect);
    if (forbiddenObjs.length > 0) {
        errors.push(`${label}: forbidden RLS object reference(s) detected: ${forbiddenObjs.join(', ')}.`);
    }

    const synthetic = `SELECT 1 FROM ${qTbl(platform, target.SchemaName, target.BaseTable, `lt_${index}`)} WHERE (${substituted})`;
    const doc = SqlDocument.Parse(synthetic, parserDialect);
    if (!doc.IsComplete) {
        errors.push(`${label}: failed SQL parsing cleanly.`);
    } else {
        if (doc.HasStackedStatements().Value) {
            errors.push(`${label}: stacked SQL statements are forbidden.`);
        }
        const ro = doc.IsReadOnly().Value;
        if (!ro.IsReadOnly) {
            errors.push(`${label}: filter SQL must be strictly read-only (${ro.Reason ?? 'write detected'}).`);
        }
    }

    return errors;
}

/** Validates every identifier, UUID, reserved-alias rule, and raw filter SQL inside {@link PolymorphicAttachmentFilterSpec}. */
function validatePolymorphicAttachmentSpec(spec: PolymorphicAttachmentFilterSpec): void {
    if (!IsValidUUID(spec.AnchorEntityID)) {
        throw new Error(`GeneratePolymorphicAttachmentFilter: invalid AnchorEntityID '${String(spec.AnchorEntityID)}'.`);
    }
    ValidateSqlIdentifierOrThrow(spec.CoreSchema?.trim() || '__mj', 'PolymorphicAttachmentFilterSpec.CoreSchema');
    ValidateSqlIdentifierOrThrow(
        spec.AnchorPrimaryKeyColumn?.trim() || 'ID',
        'PolymorphicAttachmentFilterSpec.AnchorPrimaryKeyColumn'
    );
    ValidateSqlIdentifierOrThrow(spec.LinkTableSchema, 'PolymorphicAttachmentFilterSpec.LinkTableSchema');
    const linkTableName = ValidateSqlIdentifierOrThrow(spec.LinkTableName, 'PolymorphicAttachmentFilterSpec.LinkTableName');
    ValidateSqlIdentifierOrThrow(spec.TargetEntityIDColumn, 'PolymorphicAttachmentFilterSpec.TargetEntityIDColumn');
    ValidateSqlIdentifierOrThrow(spec.TargetRecordIDColumn, 'PolymorphicAttachmentFilterSpec.TargetRecordIDColumn');
    ValidateSqlIdentifierOrThrow(spec.TargetRecordUUIDColumn, 'PolymorphicAttachmentFilterSpec.TargetRecordUUIDColumn');

    if (spec.DirectOwnerField && spec.DirectOwnerField.trim().length > 0) {
        ValidateSqlIdentifierOrThrow(spec.DirectOwnerField, 'PolymorphicAttachmentFilterSpec.DirectOwnerField');
    }
    if (spec.DirectNonAnchoredGuardColumn && spec.DirectNonAnchoredGuardColumn.trim().length > 0) {
        ValidateSqlIdentifierOrThrow(
            spec.DirectNonAnchoredGuardColumn,
            'PolymorphicAttachmentFilterSpec.DirectNonAnchoredGuardColumn'
        );
    }
    if (spec.VisibilityField && spec.VisibilityField.trim().length > 0) {
        ValidateSqlIdentifierOrThrow(spec.VisibilityField, 'PolymorphicAttachmentFilterSpec.VisibilityField');
    }
    if (spec.SelfAnchorConditionColumn && spec.SelfAnchorConditionColumn.trim().length > 0) {
        ValidateSqlIdentifierOrThrow(
            spec.SelfAnchorConditionColumn,
            'PolymorphicAttachmentFilterSpec.SelfAnchorConditionColumn'
        );
    }
    if (spec.IsSelfAnchoredLink) {
        const lowerTbl = linkTableName.toLowerCase();
        if (RESERVED_POLYMORPHIC_INNER_ALIASES.has(lowerTbl) || /^lt_\d+$/i.test(lowerTbl)) {
            throw new Error(
                `GeneratePolymorphicAttachmentFilter: self-anchored LinkTableName '${linkTableName}' collides with an internal predicate alias.`
            );
        }
    } else if (spec.LinkFKColumn && spec.LinkFKColumn.trim().length > 0) {
        ValidateSqlIdentifierOrThrow(spec.LinkFKColumn, 'PolymorphicAttachmentFilterSpec.LinkFKColumn');
    }

    const legacyTargets = spec.LegacyRowFilterTargets ?? [];
    for (let idx = 0; idx < legacyTargets.length; idx++) {
        const t = legacyTargets[idx];
        if (!IsValidUUID(t.EntityID)) {
            throw new Error(`GeneratePolymorphicAttachmentFilter: LegacyRowFilterTargets[${idx}].EntityID '${String(t.EntityID)}' is not a valid UUID.`);
        }
        ValidateSqlIdentifierOrThrow(t.SchemaName, `LegacyRowFilterTargets[${idx}].SchemaName`);
        ValidateSqlIdentifierOrThrow(t.BaseTable, `LegacyRowFilterTargets[${idx}].BaseTable`);
        ValidateSqlIdentifierOrThrow(t.PrimaryKeyColumn, `LegacyRowFilterTargets[${idx}].PrimaryKeyColumn`);
        const sqlErrs = [
            ...validateLegacyRowFilterTargetSql(t, idx, 'sqlserver'),
            ...validateLegacyRowFilterTargetSql(t, idx, 'postgresql'),
        ];
        if (sqlErrs.length > 0) {
            throw new Error(`GeneratePolymorphicAttachmentFilter: ${sqlErrs.join('; ')}`);
        }
    }
}

function strLit(platform: DatabasePlatform, val: string): string {
    const escaped = val.replace(/'/g, "''");
    return platform === 'postgresql' ? `'${escaped}'` : `N'${escaped}'`;
}

function boolTrue(platform: DatabasePlatform): string {
    return platform === 'postgresql' ? 'TRUE' : '1';
}

function boolFalse(platform: DatabasePlatform): string {
    return platform === 'postgresql' ? 'FALSE' : '0';
}

function nowFn(platform: DatabasePlatform): string {
    return platform === 'postgresql' ? 'NOW()' : 'GETUTCDATE()';
}

function capabilityColumn(op: RecordGrantAccessOperation): 'CanRead' | 'CanUpdate' | 'CanDelete' {
    switch (op) {
        case 'Read':
            return 'CanRead';
        case 'Create':
        case 'Update':
            return 'CanUpdate';
        case 'Delete':
            return 'CanDelete';
    }
}

function buildBroadcastCondition(
    platform: DatabasePlatform,
    coreSchema: string,
    ragAlias: string
): string {
    const rb = (c: string): string => qCol(platform, ragAlias, c);
    const eu = (c: string): string => qCol(platform, 'eu', c);
    return (
        `(\n` +
        `    ${rb('PrincipalType')} = ${strLit(platform, 'Public')}\n` +
        `    OR (\n` +
        `        ${rb('PrincipalType')} = ${strLit(platform, 'Everyone')}\n` +
        `        AND EXISTS (\n` +
        `            SELECT 1\n` +
        `            FROM ${qTbl(platform, coreSchema, 'User', 'eu')}\n` +
        `            WHERE ${eu('ID')} = '{{UserID}}'\n` +
        `              AND ${eu('ID')} <> '${CORE_ANONYMOUS_USER_ID_UPPER}'\n` +
        `              AND '{{IsAnonymous}}' <> '1'\n` +
        `        )\n` +
        `    )\n` +
        `)`
    );
}

function indentLines(text: string, spaces: number): string {
    const pad = ' '.repeat(spaces);
    return text
        .split('\n')
        .map((line) => (line.length > 0 ? `${pad}${line}` : line))
        .join('\n');
}

/** Formats `-- @mj-rls-template-hash: <hash>` for SQL DDL scripts and verification logs. */
export function FormatRLSTemplateHashComment(hash: string): string {
    return `-- ${RLS_TEMPLATE_HASH_MARKER_PREFIX} ${hash}`;
}

/** Extracts `@mj-rls-template-hash:` from either SQL comment lines or `PlatformVariants` JSON. */
export function ExtractRLSTemplateHash(source: string | null | undefined): string | null {
    if (!source || source.trim().length === 0) {
        return null;
    }
    const commentMatch = /@mj-rls-template-hash:\s*([a-f0-9]{64})/i.exec(source);
    if (commentMatch) {
        return commentMatch[1].toLowerCase();
    }
    try {
        const parsed = JSON.parse(source) as {
            _meta?: { templateHash?: unknown; templateMarker?: unknown };
        };
        if (typeof parsed?._meta?.templateHash === 'string' && /^[a-f0-9]{64}$/i.test(parsed._meta.templateHash)) {
            return parsed._meta.templateHash.toLowerCase();
        }
        if (typeof parsed?._meta?.templateMarker === 'string') {
            const m = /@mj-rls-template-hash:\s*([a-f0-9]{64})/i.exec(parsed._meta.templateMarker);
            if (m) {
                return m[1].toLowerCase();
            }
        }
    } catch {
        // Non-JSON raw SQL without matching marker
    }
    return null;
}

function normalizePolymorphicAttachmentSpec(spec: PolymorphicAttachmentFilterSpec): PolymorphicAttachmentFilterSpec {
    return {
        AnchorEntityID: spec.AnchorEntityID.toUpperCase(),
        AnchorPrimaryKeyColumn: spec.AnchorPrimaryKeyColumn ?? 'ID',
        DirectOwnerField: spec.DirectOwnerField ?? null,
        DirectNonAnchoredGuardColumn: spec.DirectNonAnchoredGuardColumn ?? null,
        VisibilityField: spec.VisibilityField ?? null,
        InternalVisibilityValues: spec.InternalVisibilityValues ? [...spec.InternalVisibilityValues] : [],
        LinkTableSchema: spec.LinkTableSchema,
        LinkTableName: spec.LinkTableName,
        LinkFKColumn: spec.IsSelfAnchoredLink ? null : (spec.LinkFKColumn ?? null),
        IsSelfAnchoredLink: Boolean(spec.IsSelfAnchoredLink),
        SelfAnchorConditionColumn: spec.SelfAnchorConditionColumn ?? null,
        TargetEntityIDColumn: spec.TargetEntityIDColumn,
        TargetRecordIDColumn: spec.TargetRecordIDColumn,
        TargetRecordUUIDColumn: spec.TargetRecordUUIDColumn,
        UseContainmentOnAnchor: Boolean(spec.UseContainmentOnAnchor),
        CoreSchema: spec.CoreSchema ?? '__mj',
        LegacyRowFilterTargets: (spec.LegacyRowFilterTargets ?? []).map((t) => ({
            ...t,
            EntityID: t.EntityID.toUpperCase(),
        })),
    };
}

/** Computes a deterministic SHA-256 hash over normalized spec + both dialect SQL predicates. */
export function ComputePolymorphicAttachmentFilterHash(
    spec: PolymorphicAttachmentFilterSpec,
    sqlServerText: string,
    postgresText: string
): string {
    const canonicalSpec = normalizePolymorphicAttachmentSpec(spec);
    const payload = JSON.stringify({
        canonicalSpec,
        sqlServerText,
        postgresText,
    });
    return createHash('sha256').update(payload, 'utf8').digest('hex');
}

function buildPolymorphicPredicateForPlatform(
    spec: PolymorphicAttachmentFilterSpec,
    platform: DatabasePlatform
): string {
    const coreSchema = spec.CoreSchema?.trim() || '__mj';
    const pkColName = spec.AnchorPrimaryKeyColumn?.trim() || 'ID';
    const pkExpr = qCol(platform, null, pkColName);
    const rag = (c: string): string => qCol(platform, 'rag', c);
    const uep = (c: string): string => qCol(platform, 'uep', c);
    const ragB = (c: string): string => qCol(platform, 'rag_b', c);
    const rhcP = (c: string): string => qCol(platform, 'rhc_p', c);

    const anchorEntityIdLit = `'${spec.AnchorEntityID.toUpperCase()}'`;
    const branches: string[] = [];

    if (spec.DirectOwnerField && spec.DirectOwnerField.trim().length > 0) {
        const ownerCol = qCol(platform, null, spec.DirectOwnerField.trim());
        const ownerCheck = `(${ownerCol} = '{{UserID}}' AND ${ownerCol} <> '${CORE_ANONYMOUS_USER_ID_UPPER}' AND '{{IsAnonymous}}' <> '1')`;
        if (spec.DirectNonAnchoredGuardColumn && spec.DirectNonAnchoredGuardColumn.trim().length > 0) {
            const guardCol = qCol(platform, null, spec.DirectNonAnchoredGuardColumn.trim());
            branches.push(`(${guardCol} IS NULL AND ${ownerCheck})`);
        } else {
            branches.push(ownerCheck);
        }
    }

    // Direct anchor RecordAccessGrant principal seek (`IN (SELECT ...)` prevents inner `rag.ID` shadowing outer `ID`)
    branches.push(
        `${pkExpr} IN (\n` +
            `    SELECT ${rag('RecordUUID')}\n` +
            `    FROM ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag')}\n` +
            `    INNER JOIN ${qTbl(platform, coreSchema, 'vwUserEffectivePrincipals', 'uep')}\n` +
            `        ON ${uep('PrincipalType')} = ${rag('PrincipalType')}\n` +
            `       AND ${uep('PrincipalID')} = ${rag('PrincipalID')}\n` +
            `    WHERE ${rag('EntityID')} = ${anchorEntityIdLit}\n` +
            `      AND ${rag('RecordUUID')} IS NOT NULL\n` +
            `      AND ${uep('UserID')} = '{{UserID}}'\n` +
            `      AND ${rag('CanRead')} = ${boolTrue(platform)}\n` +
            `      AND ${uep('MaxVisibilityTier')} <= ${rag('MaxVisibilityTier')}\n` +
            `      AND (${rag('InheritUpHierarchy')} = ${boolTrue(platform)} OR ${uep('ViaHierarchy')} = ${boolFalse(platform)})\n` +
            `      AND (${rag('ExpiresAt')} IS NULL OR ${rag('ExpiresAt')} > ${nowFn(platform)})\n` +
            `)`
    );

    if (spec.UseContainmentOnAnchor) {
        branches.push(
            `${pkExpr} IN (\n` +
                `    SELECT ${rhcP('DescendantUUID')}\n` +
                `    FROM ${qTbl(platform, coreSchema, 'RecordHierarchyClosure', 'rhc_p')}\n` +
                `    INNER JOIN ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag')}\n` +
                `        ON ${rag('EntityID')} = ${rhcP('EntityID')}\n` +
                `       AND ${rag('RecordUUID')} = ${rhcP('AncestorUUID')}\n` +
                `    INNER JOIN ${qTbl(platform, coreSchema, 'vwUserEffectivePrincipals', 'uep')}\n` +
                `        ON ${uep('PrincipalType')} = ${rag('PrincipalType')}\n` +
                `       AND ${uep('PrincipalID')} = ${rag('PrincipalID')}\n` +
                `    WHERE ${rhcP('EntityID')} = ${anchorEntityIdLit}\n` +
                `      AND ${rhcP('InheritanceScope')} = ${strLit(platform, 'Containment')}\n` +
                `      AND ${rhcP('Depth')} > 0\n` +
                `      AND ${rag('CanRead')} = ${boolTrue(platform)}\n` +
                `      AND ${uep('UserID')} = '{{UserID}}'\n` +
                `      AND ${uep('MaxVisibilityTier')} <= ${rag('MaxVisibilityTier')}\n` +
                `      AND (${rag('InheritUpHierarchy')} = ${boolTrue(platform)} OR ${uep('ViaHierarchy')} = ${boolFalse(platform)})\n` +
                `      AND (${rag('ExpiresAt')} IS NULL OR ${rag('ExpiresAt')} > ${nowFn(platform)})\n` +
                `)`
        );
    }

    // Sibling broadcast EXISTS (Everyone / Public) — kept separate from vwUserEffectivePrincipals for B-tree seek efficiency
    branches.push(
        `${pkExpr} IN (\n` +
            `    SELECT ${ragB('RecordUUID')}\n` +
            `    FROM ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag_b')}\n` +
            `    WHERE ${ragB('EntityID')} = ${anchorEntityIdLit}\n` +
            `      AND ${ragB('RecordUUID')} IS NOT NULL\n` +
            `      AND ${ragB('CanRead')} = ${boolTrue(platform)}\n` +
            `      AND (${ragB('ExpiresAt')} IS NULL OR ${ragB('ExpiresAt')} > ${nowFn(platform)})\n` +
            `      AND ${indentLines(buildBroadcastCondition(platform, coreSchema, 'rag_b'), 6).trimStart()}\n` +
            `)`
    );

    const linkBranch = buildPolymorphicLinkPropagationBranch(spec, platform, coreSchema, pkExpr);
    branches.push(linkBranch);

    return `(\n${branches.map((b) => indentLines(b, 4)).join('\n    OR ')}\n)`;
}

function buildPolymorphicLinkPropagationBranch(
    spec: PolymorphicAttachmentFilterSpec,
    platform: DatabasePlatform,
    coreSchema: string,
    pkExpr: string
): string {
    const isSelfAnchored = Boolean(spec.IsSelfAnchoredLink);
    const linkAlias = isSelfAnchored ? spec.LinkTableName.trim() : 'al';
    const te = (c: string): string => qCol(platform, 'te', c);
    // Qualify self-anchored target columns with LinkTableName so columns named RecordUUID / RecordKey / EntityID
    // can never shadow inner RecordAccessGrant / RecordHierarchyClosure / LegacyRowFilter columns.
    const lnk = (c: string): string => qCol(platform, linkAlias, c, isSelfAnchored);
    const rag = (c: string): string => qCol(platform, 'rag', c);
    const uep = (c: string): string => qCol(platform, 'uep', c);
    const ragB = (c: string): string => qCol(platform, 'rag_b', c);
    const rhcP = (c: string): string => qCol(platform, 'rhc_p', c);
    const ep = (c: string): string => qCol(platform, 'ep', c);
    const ur = (c: string): string => qCol(platform, 'ur', c);
    const epd = (c: string): string => qCol(platform, 'epd', c);
    const urd = (c: string): string => qCol(platform, 'urd', c);

    const targetEntityCol = lnk(spec.TargetEntityIDColumn);
    const targetUuidCol = lnk(spec.TargetRecordUUIDColumn);
    const targetRecordIdCol = lnk(spec.TargetRecordIDColumn);
    // For self-anchored tables (`IsSelfAnchoredLink`), use `te.ID` inside `targetsUnion` so columns
    // named `EntityID` on an anchor table cannot collide with inner `rag.EntityID` / `ep.EntityID`.
    const resolvedTargetEntityExpr = isSelfAnchored ? te('ID') : targetEntityCol;
    const normalizedTargetKeyExpr = buildCanonicalRecordKeySql(platform, targetRecordIdCol);

    const uuidOrKeyMatch = (grantAlias: string): string => {
        const ga = (c: string): string => qCol(platform, grantAlias, c);
        return (
            `(\n` +
            `    (${targetUuidCol} IS NOT NULL AND ${ga('RecordUUID')} = ${targetUuidCol})\n` +
            `    OR (${targetUuidCol} IS NULL AND ${ga('RecordKey')} = ${normalizedTargetKeyExpr})\n` +
            `)`
        );
    };

    const recordGrantBranch =
        `(\n` +
        `    ${te('RecordAccessModel')} = ${strLit(platform, 'RecordGrant')}\n` +
        `    AND (\n` +
        `        EXISTS (\n` +
        `            SELECT 1\n` +
        `            FROM ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag')}\n` +
        `            INNER JOIN ${qTbl(platform, coreSchema, 'vwUserEffectivePrincipals', 'uep')}\n` +
        `                ON ${uep('PrincipalType')} = ${rag('PrincipalType')}\n` +
        `               AND ${uep('PrincipalID')} = ${rag('PrincipalID')}\n` +
        `            WHERE ${rag('EntityID')} = ${resolvedTargetEntityExpr}\n` +
        `              AND ${indentLines(uuidOrKeyMatch('rag'), 14).trimStart()}\n` +
        `              AND ${rag('PropagatesToLinked')} = ${boolTrue(platform)}\n` +
        `              AND ${rag('CanRead')} = ${boolTrue(platform)}\n` +
        `              AND ${uep('UserID')} = '{{UserID}}'\n` +
        `              AND ${uep('MaxVisibilityTier')} <= ${rag('MaxVisibilityTier')}\n` +
        `              AND (${rag('InheritUpHierarchy')} = ${boolTrue(platform)} OR ${uep('ViaHierarchy')} = ${boolFalse(platform)})\n` +
        `              AND (${rag('ExpiresAt')} IS NULL OR ${rag('ExpiresAt')} > ${nowFn(platform)})\n` +
        `        )\n` +
        `        OR (\n` +
        `            ${te('HasContainmentClosure')} = ${boolTrue(platform)}\n` +
        `            AND ${targetUuidCol} IS NOT NULL\n` +
        `            AND EXISTS (\n` +
        `                SELECT 1\n` +
        `                FROM ${qTbl(platform, coreSchema, 'RecordHierarchyClosure', 'rhc_p')}\n` +
        `                INNER JOIN ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag')}\n` +
        `                    ON ${rag('EntityID')} = ${rhcP('EntityID')}\n` +
        `                   AND ${rag('RecordUUID')} = ${rhcP('AncestorUUID')}\n` +
        `                INNER JOIN ${qTbl(platform, coreSchema, 'vwUserEffectivePrincipals', 'uep')}\n` +
        `                    ON ${uep('PrincipalType')} = ${rag('PrincipalType')}\n` +
        `                   AND ${uep('PrincipalID')} = ${rag('PrincipalID')}\n` +
        `                WHERE ${rhcP('EntityID')} = ${resolvedTargetEntityExpr}\n` +
        `                  AND ${rhcP('InheritanceScope')} = ${strLit(platform, 'Containment')}\n` +
        `                  AND ${rhcP('DescendantUUID')} = ${targetUuidCol}\n` +
        `                  AND ${rhcP('Depth')} > 0\n` +
        `                  AND ${rag('PropagatesToLinked')} = ${boolTrue(platform)}\n` +
        `                  AND ${rag('CanRead')} = ${boolTrue(platform)}\n` +
        `                  AND ${uep('UserID')} = '{{UserID}}'\n` +
        `                  AND ${uep('MaxVisibilityTier')} <= ${rag('MaxVisibilityTier')}\n` +
        `                  AND (${rag('InheritUpHierarchy')} = ${boolTrue(platform)} OR ${uep('ViaHierarchy')} = ${boolFalse(platform)})\n` +
        `                  AND (${rag('ExpiresAt')} IS NULL OR ${rag('ExpiresAt')} > ${nowFn(platform)})\n` +
        `            )\n` +
        `        )\n` +
        `        OR (\n` +
        `            ${te('HasContainmentClosure')} = ${boolTrue(platform)}\n` +
        `            AND ${targetUuidCol} IS NOT NULL\n` +
        `            AND EXISTS (\n` +
        `                SELECT 1\n` +
        `                FROM ${qTbl(platform, coreSchema, 'RecordHierarchyClosure', 'rhc_p')}\n` +
        `                INNER JOIN ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag_b')}\n` +
        `                    ON ${ragB('EntityID')} = ${rhcP('EntityID')}\n` +
        `                   AND ${ragB('RecordUUID')} = ${rhcP('AncestorUUID')}\n` +
        `                WHERE ${rhcP('EntityID')} = ${resolvedTargetEntityExpr}\n` +
        `                  AND ${rhcP('InheritanceScope')} = ${strLit(platform, 'Containment')}\n` +
        `                  AND ${rhcP('DescendantUUID')} = ${targetUuidCol}\n` +
        `                  AND ${rhcP('Depth')} > 0\n` +
        `                  AND ${ragB('PropagatesToLinked')} = ${boolTrue(platform)}\n` +
        `                  AND ${ragB('CanRead')} = ${boolTrue(platform)}\n` +
        `                  AND (${ragB('ExpiresAt')} IS NULL OR ${ragB('ExpiresAt')} > ${nowFn(platform)})\n` +
        `                  AND ${indentLines(buildBroadcastCondition(platform, coreSchema, 'rag_b'), 18).trimStart()}\n` +
        `            )\n` +
        `        )\n` +
        `        OR EXISTS (\n` +
        `            SELECT 1\n` +
        `            FROM ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag_b')}\n` +
        `            WHERE ${ragB('EntityID')} = ${resolvedTargetEntityExpr}\n` +
        `              AND ${indentLines(uuidOrKeyMatch('rag_b'), 14).trimStart()}\n` +
        `              AND ${ragB('PropagatesToLinked')} = ${boolTrue(platform)}\n` +
        `              AND ${ragB('CanRead')} = ${boolTrue(platform)}\n` +
        `              AND (${ragB('ExpiresAt')} IS NULL OR ${ragB('ExpiresAt')} > ${nowFn(platform)})\n` +
        `              AND ${indentLines(buildBroadcastCondition(platform, coreSchema, 'rag_b'), 14).trimStart()}\n` +
        `        )\n` +
        `    )\n` +
        `)`;

    const multiLinkSiblingGuard = !isSelfAnchored && spec.LinkFKColumn
        ? `    AND NOT EXISTS (\n` +
          `        SELECT 1\n` +
          `        FROM ${qTbl(platform, spec.LinkTableSchema, spec.LinkTableName, 'al_scoped')}\n` +
          `        INNER JOIN ${qTbl(platform, coreSchema, 'Entity', 'te_scoped')}\n` +
          `            ON ${qCol(platform, 'te_scoped', 'ID')} = ${qCol(platform, 'al_scoped', spec.TargetEntityIDColumn)}\n` +
          `        WHERE ${qCol(platform, 'al_scoped', spec.LinkFKColumn)} = ${qCol(platform, 'al', spec.LinkFKColumn)}\n` +
          `          AND ${qCol(platform, 'te_scoped', 'RecordAccessModel')} <> ${strLit(platform, 'Catalog')}\n` +
          `    )\n`
        : '';

    const catalogBranch =
        `(\n` +
        `    ${te('RecordAccessModel')} = ${strLit(platform, 'Catalog')}\n` +
        multiLinkSiblingGuard +
        `    AND EXISTS (\n` +
        `        SELECT 1\n` +
        `        FROM ${qTbl(platform, coreSchema, 'EntityPermission', 'ep')}\n` +
        `        INNER JOIN ${qTbl(platform, coreSchema, 'UserRole', 'ur')}\n` +
        `            ON ${ur('RoleID')} = ${ep('RoleID')}\n` +
        `        WHERE ${ep('EntityID')} = ${resolvedTargetEntityExpr}\n` +
        `          AND ${ur('UserID')} = '{{UserID}}'\n` +
        `          AND ${ep('CanRead')} = ${boolTrue(platform)}\n` +
        `          AND (${ep('Type')} IS NULL OR ${ep('Type')} <> ${strLit(platform, 'Deny')})\n` +
        `    )\n` +
        `    AND NOT EXISTS (\n` +
        `        SELECT 1\n` +
        `        FROM ${qTbl(platform, coreSchema, 'EntityPermission', 'epd')}\n` +
        `        INNER JOIN ${qTbl(platform, coreSchema, 'UserRole', 'urd')}\n` +
        `            ON ${urd('RoleID')} = ${epd('RoleID')}\n` +
        `        WHERE ${epd('EntityID')} = ${resolvedTargetEntityExpr}\n` +
        `          AND ${urd('UserID')} = '{{UserID}}'\n` +
        `          AND ${epd('CanRead')} = ${boolTrue(platform)}\n` +
        `          AND ${epd('Type')} = ${strLit(platform, 'Deny')}\n` +
        `    )\n` +
        `)`;

    const targetBranches: string[] = [recordGrantBranch, catalogBranch];

    for (let idx = 0; idx < (spec.LegacyRowFilterTargets ?? []).length; idx++) {
        const legacyTarget = spec.LegacyRowFilterTargets![idx];
        const alias = `lt_${idx}`;
        const filterSql = platform === 'postgresql'
            ? legacyTarget.PostgresReadFilterSQL
            : legacyTarget.SqlServerReadFilterSQL;
        targetBranches.push(
            `(\n` +
                `    ${te('RecordAccessModel')} = ${strLit(platform, 'LegacyRowFilter')}\n` +
                `    AND ${te('ID')} = '${legacyTarget.EntityID.toUpperCase()}'\n` +
                `    AND ${targetUuidCol} IS NOT NULL\n` +
                `    AND EXISTS (\n` +
                `        SELECT 1\n` +
                `        FROM ${qTbl(platform, legacyTarget.SchemaName, legacyTarget.BaseTable, alias)}\n` +
                `        WHERE ${qCol(platform, alias, legacyTarget.PrimaryKeyColumn)} = ${targetUuidCol}\n` +
                `          AND (${filterSql})\n` +
                `    )\n` +
                `)`
        );
    }

    const targetsUnion = `(\n${targetBranches.map((b) => indentLines(b, 4)).join('\n    OR ')}\n)`;

    let coreLinkExists: string;
    if (isSelfAnchored) {
        const selfAnchorCond = spec.SelfAnchorConditionColumn?.trim()
            ? `${qCol(platform, null, spec.SelfAnchorConditionColumn.trim())} IS NOT NULL\n    AND `
            : '';
        coreLinkExists =
            `(\n` +
            `    ${selfAnchorCond}${targetEntityCol} IS NOT NULL\n` +
            `    AND EXISTS (\n` +
            `        SELECT 1\n` +
            `        FROM ${qTbl(platform, coreSchema, 'Entity', 'te')}\n` +
            `        WHERE ${te('ID')} = ${targetEntityCol}\n` +
            `          AND ${indentLines(targetsUnion, 10).trimStart()}\n` +
            `    )\n` +
            `)`;
    } else {
        if (!spec.LinkFKColumn || spec.LinkFKColumn.trim().length === 0) {
            throw new Error(
                `GeneratePolymorphicAttachmentFilter: LinkFKColumn is required when IsSelfAnchoredLink is false ('${spec.LinkTableName}').`
            );
        }
        const linkFkCol = qCol(platform, 'al', spec.LinkFKColumn.trim());
        coreLinkExists =
            `${pkExpr} IN (\n` +
            `    SELECT ${linkFkCol}\n` +
            `    FROM ${qTbl(platform, spec.LinkTableSchema, spec.LinkTableName, 'al')}\n` +
            `    INNER JOIN ${qTbl(platform, coreSchema, 'Entity', 'te')}\n` +
            `        ON ${te('ID')} = ${targetEntityCol}\n` +
            `    WHERE ${linkFkCol} IS NOT NULL\n` +
            `      AND ${targetEntityCol} IS NOT NULL\n` +
            `      AND ${indentLines(targetsUnion, 6).trimStart()}\n` +
            `)`;
    }

    if (spec.VisibilityField && spec.VisibilityField.trim().length > 0 && spec.InternalVisibilityValues && spec.InternalVisibilityValues.length > 0) {
        const visCol = qCol(platform, null, spec.VisibilityField.trim());
        const visPred =
            spec.InternalVisibilityValues.length === 1
                ? `${visCol} = ${strLit(platform, spec.InternalVisibilityValues[0])}`
                : `${visCol} IN (${spec.InternalVisibilityValues.map((v) => strLit(platform, v)).join(', ')})`;
        return `(\n    ${visPred}\n    AND ${indentLines(coreLinkExists, 4).trimStart()}\n)`;
    }

    return coreLinkExists;
}

/**
 * Generates synchronized, comment-free SQL Server & PostgreSQL `Native / Native` predicates
 * for a polymorphic attachment anchor entity (`Conversation`, `Comment`, `Activity`, `File`,
 * `RecordArtifact`, `Transcript`, `NotetakerSession`, `FieldSuggestion`), paired with a
 * deterministic `-- @mj-rls-template-hash:` marker for drift checking.
 */
export function GeneratePolymorphicAttachmentFilter(
    spec: PolymorphicAttachmentFilterSpec
): GeneratedPolymorphicAttachmentFilter {
    validatePolymorphicAttachmentSpec(spec);
    const canonicalSpec = normalizePolymorphicAttachmentSpec(spec);
    const sqlServerText = buildPolymorphicPredicateForPlatform(spec, 'sqlserver');
    const postgresText = buildPolymorphicPredicateForPlatform(spec, 'postgresql');
    const templateHash = ComputePolymorphicAttachmentFilterHash(spec, sqlServerText, postgresText);
    const templateHashMarker = FormatRLSTemplateHashComment(templateHash);
    const platformVariantsJSON = JSON.stringify({
        FilterText: { postgresql: postgresText },
        _meta: {
            translatedBy: 'generator',
            sourceDialect: 'sqlserver',
            verified: true,
            templateHash,
            templateMarker: templateHashMarker,
            templateSpec: canonicalSpec,
        },
    });

    return {
        Spec: spec,
        SqlServerFilterText: sqlServerText,
        PostgresFilterText: postgresText,
        TemplateHash: templateHash,
        TemplateHashMarker: templateHashMarker,
        PlatformVariantsJSON: platformVariantsJSON,
    };
}

export interface RLSTemplateFilterRecord {
    readonly ID?: string | null;
    readonly Name?: string | null;
    readonly FilterText?: string | null;
    readonly PlatformVariants?: string | null;
}

export interface RLSTemplateDriftDetail {
    readonly FilterID: string | null;
    readonly FilterName: string;
    readonly ExpectedHash: string | null;
    readonly ActualHash: string | null;
    readonly Reasons: readonly string[];
}

export interface RLSTemplateCheckReport {
    readonly Healthy: boolean;
    readonly CheckedCount: number;
    readonly PassedCount: number;
    readonly Drifted: readonly RLSTemplateDriftDetail[];
}

function extractEmbeddedTemplateSpec(platformVariants: string | null | undefined): PolymorphicAttachmentFilterSpec | null {
    if (!platformVariants) {
        return null;
    }
    try {
        const parsed = JSON.parse(platformVariants) as {
            _meta?: { templateSpec?: unknown };
        };
        const raw = parsed?._meta?.templateSpec;
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            return null;
        }
        const obj = raw as Record<string, unknown>;
        if (
            typeof obj.AnchorEntityID !== 'string' ||
            typeof obj.LinkTableSchema !== 'string' ||
            typeof obj.LinkTableName !== 'string' ||
            typeof obj.TargetEntityIDColumn !== 'string' ||
            typeof obj.TargetRecordIDColumn !== 'string' ||
            typeof obj.TargetRecordUUIDColumn !== 'string'
        ) {
            return null;
        }
        const parsedSpec: PolymorphicAttachmentFilterSpec = {
            AnchorEntityID: obj.AnchorEntityID,
            AnchorPrimaryKeyColumn: typeof obj.AnchorPrimaryKeyColumn === 'string' ? obj.AnchorPrimaryKeyColumn : undefined,
            DirectOwnerField: typeof obj.DirectOwnerField === 'string' ? obj.DirectOwnerField : null,
            DirectNonAnchoredGuardColumn:
                typeof obj.DirectNonAnchoredGuardColumn === 'string' ? obj.DirectNonAnchoredGuardColumn : null,
            VisibilityField: typeof obj.VisibilityField === 'string' ? obj.VisibilityField : null,
            InternalVisibilityValues: Array.isArray(obj.InternalVisibilityValues)
                ? obj.InternalVisibilityValues.filter((v): v is string => typeof v === 'string')
                : undefined,
            LinkTableSchema: obj.LinkTableSchema,
            LinkTableName: obj.LinkTableName,
            LinkFKColumn: typeof obj.LinkFKColumn === 'string' ? obj.LinkFKColumn : null,
            IsSelfAnchoredLink: Boolean(obj.IsSelfAnchoredLink),
            SelfAnchorConditionColumn: typeof obj.SelfAnchorConditionColumn === 'string' ? obj.SelfAnchorConditionColumn : null,
            TargetEntityIDColumn: obj.TargetEntityIDColumn,
            TargetRecordIDColumn: obj.TargetRecordIDColumn,
            TargetRecordUUIDColumn: obj.TargetRecordUUIDColumn,
            UseContainmentOnAnchor: Boolean(obj.UseContainmentOnAnchor),
            CoreSchema: typeof obj.CoreSchema === 'string' ? obj.CoreSchema : undefined,
            LegacyRowFilterTargets: Array.isArray(obj.LegacyRowFilterTargets)
                ? obj.LegacyRowFilterTargets
                      .filter(
                          (item): item is Record<string, unknown> =>
                              Boolean(item) && typeof item === 'object' && !Array.isArray(item)
                      )
                      .filter(
                          (item) =>
                              typeof item.EntityID === 'string' &&
                              typeof item.SchemaName === 'string' &&
                              typeof item.BaseTable === 'string' &&
                              typeof item.PrimaryKeyColumn === 'string' &&
                              typeof item.SqlServerReadFilterSQL === 'string' &&
                              typeof item.PostgresReadFilterSQL === 'string'
                      )
                      .map((item) => ({
                          EntityID: item.EntityID as string,
                          SchemaName: item.SchemaName as string,
                          BaseTable: item.BaseTable as string,
                          PrimaryKeyColumn: item.PrimaryKeyColumn as string,
                          SqlServerReadFilterSQL: item.SqlServerReadFilterSQL as string,
                          PostgresReadFilterSQL: item.PostgresReadFilterSQL as string,
                      }))
                : undefined,
        };
        validatePolymorphicAttachmentSpec(parsedSpec);
        return parsedSpec;
    } catch {
        return null;
    }
}

/**
 * Verifies every `MJ: Row Level Security Filters` record generated from a canonical polymorphic
 * template (`-- @mj-rls-template-hash:` or registered `canonicalSpecs`) across SQL Server, PostgreSQL,
 * and SHA-256 hash integrity (`mj rls reconcile --check-rls-templates`).
 */
export function CheckPolymorphicAttachmentTemplates(
    filters: readonly RLSTemplateFilterRecord[],
    canonicalSpecsByKey?: ReadonlyMap<string, PolymorphicAttachmentFilterSpec>
): RLSTemplateCheckReport {
    const drifted: RLSTemplateDriftDetail[] = [];
    let checkedCount = 0;
    let passedCount = 0;

    for (const f of filters) {
        const idNorm = f.ID ? f.ID.trim().toLowerCase() : null;
        const nameNorm = f.Name ? f.Name.trim().toLowerCase() : '';
        const registeredSpec =
            (idNorm ? canonicalSpecsByKey?.get(idNorm) : undefined) ??
            (nameNorm ? canonicalSpecsByKey?.get(nameNorm) : undefined) ??
            null;
        const hashFromVariant = ExtractRLSTemplateHash(f.PlatformVariants);
        const hashFromFilter = ExtractRLSTemplateHash(f.FilterText);
        const hasTemplateMarker = Boolean(hashFromVariant || hashFromFilter);

        if (!registeredSpec && !hasTemplateMarker) {
            continue;
        }

        checkedCount++;
        const spec = registeredSpec ?? extractEmbeddedTemplateSpec(f.PlatformVariants);
        if (!spec) {
            drifted.push({
                FilterID: f.ID ?? null,
                FilterName: f.Name ?? f.ID ?? 'Unknown RLS Filter',
                ExpectedHash: null,
                ActualHash: hashFromVariant ?? hashFromFilter,
                Reasons: ['Filter carries @mj-rls-template-hash marker without a valid _meta.templateSpec or registered canonical spec.'],
            });
            continue;
        }

        const verify = VerifyPolymorphicAttachmentTemplate(spec, f);
        if (verify.Matches) {
            passedCount++;
        } else {
            drifted.push({
                FilterID: f.ID ?? null,
                FilterName: f.Name ?? f.ID ?? 'Unknown RLS Filter',
                ExpectedHash: verify.ExpectedHash,
                ActualHash: verify.ActualHash,
                Reasons: verify.Reasons,
            });
        }
    }

    return {
        Healthy: drifted.length === 0,
        CheckedCount: checkedCount,
        PassedCount: passedCount,
        Drifted: drifted,
    };
}

/**
 * Loads `RowLevelSecurityFilter` records from a live `CodeGenConnection` (or falls back to
 * `Provider.RowLevelSecurityFilters`) and runs {@link CheckPolymorphicAttachmentTemplates}.
 */
export async function CheckLivePolymorphicAttachmentTemplates(options: {
    readonly Platform: DatabasePlatform;
    readonly Conn?: CodeGenConnection | null;
    readonly Provider?: { readonly RowLevelSecurityFilters?: readonly RLSTemplateFilterRecord[] } | null;
    readonly CoreSchema?: string;
    readonly CanonicalSpecsByKey?: ReadonlyMap<string, PolymorphicAttachmentFilterSpec>;
}): Promise<RLSTemplateCheckReport> {
    let filterRecords: RLSTemplateFilterRecord[] = [];
    if (options.Conn && typeof options.Conn.query === 'function') {
        const coreSchema = options.CoreSchema?.trim() || MjCoreSchema() || '__mj';
        const dialect = GetDialect(options.Platform);
        const q = (c: string): string => dialect.Writer.QuoteIdentifier(c);
        const tbl = dialect.Writer.QuoteSchema(coreSchema, 'RowLevelSecurityFilter');
        const res = await options.Conn.query(
            `SELECT ${q('ID')}, ${q('Name')}, ${q('FilterText')}, ${q('PlatformVariants')} FROM ${tbl} ORDER BY ${q('Name')}`
        );
        const rows = (res.recordset ?? []) as Array<Record<string, unknown>>;
        filterRecords = rows.map((r) => ({
            ID: typeof r.ID === 'string' ? r.ID : null,
            Name: typeof r.Name === 'string' ? r.Name : null,
            FilterText: typeof r.FilterText === 'string' ? r.FilterText : null,
            PlatformVariants: typeof r.PlatformVariants === 'string' ? r.PlatformVariants : null,
        }));
    } else if (options.Provider?.RowLevelSecurityFilters) {
        filterRecords = [...options.Provider.RowLevelSecurityFilters];
    }

    return CheckPolymorphicAttachmentTemplates(filterRecords, options.CanonicalSpecsByKey);
}

/**
 * Verifies that an existing `MJ: Row Level Security Filters` record matches its canonical
 * {@link GeneratePolymorphicAttachmentFilter} output bit-for-bit across SQL Server, PostgreSQL,
 * and embedded template hash.
 */
export function VerifyPolymorphicAttachmentTemplate(
    spec: PolymorphicAttachmentFilterSpec,
    existing: { readonly FilterText?: string | null; readonly PlatformVariants?: string | null }
): PolymorphicTemplateVerificationResult {
    const expected = GeneratePolymorphicAttachmentFilter(spec);
    const reasons: string[] = [];
    const actualHash = ExtractRLSTemplateHash(existing.PlatformVariants);

    if ((existing.FilterText ?? '').trim() !== expected.SqlServerFilterText.trim()) {
        reasons.push('SQL Server FilterText differs from canonical GeneratePolymorphicAttachmentFilter output.');
    }

    let actualPgText: string | null = null;
    if (existing.PlatformVariants) {
        try {
            const parsed = JSON.parse(existing.PlatformVariants) as {
                FilterText?: { postgresql?: unknown };
            };
            if (typeof parsed?.FilterText?.postgresql === 'string') {
                actualPgText = parsed.FilterText.postgresql;
            }
        } catch {
            reasons.push('PlatformVariants JSON is malformed.');
        }
    }

    if ((actualPgText ?? '').trim() !== expected.PostgresFilterText.trim()) {
        reasons.push('PostgreSQL PlatformVariants.FilterText.postgresql differs from canonical GeneratePolymorphicAttachmentFilter output.');
    }

    if (actualHash !== expected.TemplateHash) {
        reasons.push(
            `Template hash mismatch: expected '${expected.TemplateHash}', found '${actualHash ?? 'missing'}'.`
        );
    }

    return {
        Matches: reasons.length === 0,
        ExpectedHash: expected.TemplateHash,
        ActualHash: actualHash,
        Reasons: reasons,
    };
}

/**
 * Compiles query-time `RecordAccessGrant` predicates for downstream domain records (`Deal`,
 * `Task`, `Collection`, `DealPaymentSchedule`), handling direct grants, broadcast `Everyone`/
 * `Public` grants (`{{IsAnonymous}} <> '1'`), same-entity `Containment` (`RecordHierarchyClosure`),
 * and cross-entity `ParentInherit` FK joins.
 */
export function CompileRecordGrantAccessPredicate(
    options: CompileRecordGrantAccessOptions
): CompiledRecordGrantAccessPredicate {
    const operation: RecordGrantAccessOperation = options.Operation ?? 'Read';
    const coreSchema = ValidateSqlIdentifierOrThrow(
        options.CoreSchema?.trim() || MjCoreSchema() || '__mj',
        'CompileRecordGrantAccessPredicate.CoreSchema'
    );
    const validatedTableAlias = ValidateSqlAliasOrThrow(
        options.TableAlias,
        'CompileRecordGrantAccessPredicate.TableAlias'
    );
    if (!IsValidUUID(options.Entity.ID)) {
        throw new Error(
            `CompileRecordGrantAccessPredicate('${options.Entity.Name}'): invalid Entity.ID '${String(options.Entity.ID)}'.`
        );
    }
    const validatedPolicies: ValidatedEntityAccessPolicy[] = [];

    for (const raw of options.Policies) {
        if (raw.IsActive === false || !UUIDsEqual(raw.EntityID, options.Entity.ID)) {
            continue;
        }
        const check = ValidateEntityAccessPolicyMetadata(raw, options.AllEntities);
        if (!check.Valid || !check.Resolved) {
            throw new Error(
                `CompileRecordGrantAccessPredicate('${options.Entity.Name}'): invalid EntityAccessPolicy '${raw.Name ?? raw.ID ?? ''}': ${check.Errors.map((e) => e.Message).join('; ')}`
            );
        }
        validatedPolicies.push(check.Resolved);
    }

    const hasSameEntityContainment =
        Boolean(options.Entity.HasContainmentClosure) ||
        validatedPolicies.some((vp) => vp.IsSameEntityContainment) ||
        (options.Entity.Fields ?? []).some((f) => {
            if (f.ConfigurationObject?.Hierarchy?.MaintainClosure !== true) {
                return false;
            }
            const hCheck = ValidateEntityFieldHierarchyConfig(options.Entity, f);
            return hCheck.Valid && hCheck.Resolved?.Scope === 'Containment';
        });

    const parentInheritPolicies = validatedPolicies.filter(
        (vp) => vp.Policy.PolicyKind === 'ParentInherit' && !vp.IsSameEntityContainment
    );

    const compileForPlatform = (platform: DatabasePlatform): string => {
        const capCol = capabilityColumn(operation);
        const alias = validatedTableAlias;
        const pkFields = (options.Entity.PrimaryKeys ?? []).filter((f) => !f.IsVirtual);
        if (pkFields.length !== 1) {
            throw new Error(
                `CompileRecordGrantAccessPredicate('${options.Entity.Name}'): requires single physical primary key column (found ${pkFields.length}).`
            );
        }
        const [pkField] = pkFields;
        const pkTypeLower = (pkField.Type ?? '').trim().toLowerCase();
        const pkIsUuid = pkTypeLower === 'uniqueidentifier' || pkTypeLower === 'uuid';
        const pkIsInt = INTEGER_DB_TYPES.has(pkTypeLower);
        const pkExpr = qCol(platform, alias, pkField.Name);
        const keyExpr = pkIsInt
            ? platform === 'postgresql'
                ? `lower((${pkExpr})::text)`
                : `LOWER(CONVERT(NVARCHAR(${RECORD_ACCESS_KEY_MAX_LENGTH}), ${pkExpr}))`
            : buildCanonicalRecordKeySql(platform, pkExpr);
        const entityIdLit = `'${options.Entity.ID.toUpperCase()}'`;

        const rag = (c: string): string => qCol(platform, 'rag', c);
        const uep = (c: string): string => qCol(platform, 'uep', c);
        const ragB = (c: string): string => qCol(platform, 'rag_b', c);
        const rhcP = (c: string): string => qCol(platform, 'rhc_p', c);
        const grantMatchCol = pkIsUuid ? 'RecordUUID' : 'RecordKey';
        const targetOuterExpr = pkIsUuid ? pkExpr : keyExpr;

        const branches: string[] = [];

        // 1. Direct RecordAccessGrant principal seek (`IN (SELECT ...)` keeps outer PK / FK unambiguous)
        branches.push(
            `${targetOuterExpr} IN (\n` +
                `    SELECT ${rag(grantMatchCol)}\n` +
                `    FROM ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag')}\n` +
                `    INNER JOIN ${qTbl(platform, coreSchema, 'vwUserEffectivePrincipals', 'uep')}\n` +
                `        ON ${uep('PrincipalType')} = ${rag('PrincipalType')}\n` +
                `       AND ${uep('PrincipalID')} = ${rag('PrincipalID')}\n` +
                `    WHERE ${rag('EntityID')} = ${entityIdLit}\n` +
                `      AND ${rag(grantMatchCol)} IS NOT NULL\n` +
                `      AND ${uep('UserID')} = '{{UserID}}'\n` +
                `      AND ${rag(capCol)} = ${boolTrue(platform)}\n` +
                `      AND ${uep('MaxVisibilityTier')} <= ${rag('MaxVisibilityTier')}\n` +
                `      AND (${rag('InheritUpHierarchy')} = ${boolTrue(platform)} OR ${uep('ViaHierarchy')} = ${boolFalse(platform)})\n` +
                `      AND (${rag('ExpiresAt')} IS NULL OR ${rag('ExpiresAt')} > ${nowFn(platform)})\n` +
                `)`
        );

        // 2. Sibling broadcast lookup (`Public` / `Everyone`)
        branches.push(
            `${targetOuterExpr} IN (\n` +
                `    SELECT ${ragB(grantMatchCol)}\n` +
                `    FROM ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag_b')}\n` +
                `    WHERE ${ragB('EntityID')} = ${entityIdLit}\n` +
                `      AND ${ragB(grantMatchCol)} IS NOT NULL\n` +
                `      AND ${ragB(capCol)} = ${boolTrue(platform)}\n` +
                `      AND (${ragB('ExpiresAt')} IS NULL OR ${ragB('ExpiresAt')} > ${nowFn(platform)})\n` +
                `      AND ${indentLines(buildBroadcastCondition(platform, coreSchema, 'rag_b'), 6).trimStart()}\n` +
                `)`
        );

        // 3. Same-entity Containment inheritance via RecordHierarchyClosure (honors subtree-cut ClosureInheritanceCondition!)
        if (hasSameEntityContainment && pkIsUuid) {
            branches.push(
                `${pkExpr} IN (\n` +
                    `    SELECT ${rhcP('DescendantUUID')}\n` +
                    `    FROM ${qTbl(platform, coreSchema, 'RecordHierarchyClosure', 'rhc_p')}\n` +
                    `    INNER JOIN ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag')}\n` +
                    `        ON ${rag('EntityID')} = ${rhcP('EntityID')}\n` +
                    `       AND ${rag('RecordUUID')} = ${rhcP('AncestorUUID')}\n` +
                    `    INNER JOIN ${qTbl(platform, coreSchema, 'vwUserEffectivePrincipals', 'uep')}\n` +
                    `        ON ${uep('PrincipalType')} = ${rag('PrincipalType')}\n` +
                    `       AND ${uep('PrincipalID')} = ${rag('PrincipalID')}\n` +
                    `    WHERE ${rhcP('EntityID')} = ${entityIdLit}\n` +
                    `      AND ${rhcP('InheritanceScope')} = ${strLit(platform, 'Containment')}\n` +
                    `      AND ${rhcP('Depth')} > 0\n` +
                    `      AND ${rag(capCol)} = ${boolTrue(platform)}\n` +
                    `      AND ${uep('UserID')} = '{{UserID}}'\n` +
                    `      AND ${uep('MaxVisibilityTier')} <= ${rag('MaxVisibilityTier')}\n` +
                    `      AND (${rag('InheritUpHierarchy')} = ${boolTrue(platform)} OR ${uep('ViaHierarchy')} = ${boolFalse(platform)})\n` +
                    `      AND (${rag('ExpiresAt')} IS NULL OR ${rag('ExpiresAt')} > ${nowFn(platform)})\n` +
                    `)`
            );
            branches.push(
                `${pkExpr} IN (\n` +
                    `    SELECT ${rhcP('DescendantUUID')}\n` +
                    `    FROM ${qTbl(platform, coreSchema, 'RecordHierarchyClosure', 'rhc_p')}\n` +
                    `    INNER JOIN ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag_b')}\n` +
                    `        ON ${ragB('EntityID')} = ${rhcP('EntityID')}\n` +
                    `       AND ${ragB('RecordUUID')} = ${rhcP('AncestorUUID')}\n` +
                    `    WHERE ${rhcP('EntityID')} = ${entityIdLit}\n` +
                    `      AND ${rhcP('InheritanceScope')} = ${strLit(platform, 'Containment')}\n` +
                    `      AND ${rhcP('Depth')} > 0\n` +
                    `      AND ${ragB(capCol)} = ${boolTrue(platform)}\n` +
                    `      AND (${ragB('ExpiresAt')} IS NULL OR ${ragB('ExpiresAt')} > ${nowFn(platform)})\n` +
                    `      AND ${indentLines(buildBroadcastCondition(platform, coreSchema, 'rag_b'), 6).trimStart()}\n` +
                    `)`
            );
        }

        // 4. Cross-entity ParentInherit FK policies (e.g., DealPaymentSchedule.DealID -> Deal)
        for (const vp of parentInheritPolicies) {
            const p = vp.Policy;
            const opAllowed =
                operation === 'Read'
                    ? Boolean(p.CanRead)
                    : operation === 'Update' || operation === 'Create'
                      ? Boolean(p.CanUpdate)
                      : Boolean(p.CanDelete);
            if (!opAllowed || !vp.ParentEntityFieldInfo || !vp.ParentTargetEntity) {
                continue;
            }

            const parentFkExpr = qCol(platform, alias, vp.ParentEntityFieldInfo.Name);
            const parentEntityLit = `'${vp.ParentTargetEntity.ID.toUpperCase()}'`;
            const childCondSql = CompileConditionRulesSql(vp.ConditionRules, options.Entity, platform, alias);
            const wrapWithChildGuards = (innerPredicate: string): string => {
                const guards = [`${parentFkExpr} IS NOT NULL`];
                if (childCondSql) {
                    guards.push(`(${childCondSql})`);
                }
                guards.push(innerPredicate);
                return `(\n${guards.map((g) => indentLines(g, 4)).join('\n    AND ')}\n)`;
            };

            branches.push(
                wrapWithChildGuards(
                    `${parentFkExpr} IN (\n` +
                        `    SELECT ${rag('RecordUUID')}\n` +
                        `    FROM ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag')}\n` +
                        `    INNER JOIN ${qTbl(platform, coreSchema, 'vwUserEffectivePrincipals', 'uep')}\n` +
                        `        ON ${uep('PrincipalType')} = ${rag('PrincipalType')}\n` +
                        `       AND ${uep('PrincipalID')} = ${rag('PrincipalID')}\n` +
                        `    WHERE ${rag('EntityID')} = ${parentEntityLit}\n` +
                        `      AND ${rag('RecordUUID')} IS NOT NULL\n` +
                        `      AND ${uep('UserID')} = '{{UserID}}'\n` +
                        `      AND ${rag(capCol)} = ${boolTrue(platform)}\n` +
                        `      AND ${uep('MaxVisibilityTier')} <= ${rag('MaxVisibilityTier')}\n` +
                        `      AND (${rag('InheritUpHierarchy')} = ${boolTrue(platform)} OR ${uep('ViaHierarchy')} = ${boolFalse(platform)})\n` +
                        `      AND (${rag('ExpiresAt')} IS NULL OR ${rag('ExpiresAt')} > ${nowFn(platform)})\n` +
                        `)`
                )
            );

            branches.push(
                wrapWithChildGuards(
                    `${parentFkExpr} IN (\n` +
                        `    SELECT ${ragB('RecordUUID')}\n` +
                        `    FROM ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag_b')}\n` +
                        `    WHERE ${ragB('EntityID')} = ${parentEntityLit}\n` +
                        `      AND ${ragB('RecordUUID')} IS NOT NULL\n` +
                        `      AND ${ragB(capCol)} = ${boolTrue(platform)}\n` +
                        `      AND (${ragB('ExpiresAt')} IS NULL OR ${ragB('ExpiresAt')} > ${nowFn(platform)})\n` +
                        `      AND ${indentLines(buildBroadcastCondition(platform, coreSchema, 'rag_b'), 6).trimStart()}\n` +
                        `)`
                )
            );

            if (vp.ParentTargetEntity.HasContainmentClosure) {
                branches.push(
                    wrapWithChildGuards(
                        `${parentFkExpr} IN (\n` +
                            `    SELECT ${rhcP('DescendantUUID')}\n` +
                            `    FROM ${qTbl(platform, coreSchema, 'RecordHierarchyClosure', 'rhc_p')}\n` +
                            `    INNER JOIN ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag')}\n` +
                            `        ON ${rag('EntityID')} = ${rhcP('EntityID')}\n` +
                            `       AND ${rag('RecordUUID')} = ${rhcP('AncestorUUID')}\n` +
                            `    INNER JOIN ${qTbl(platform, coreSchema, 'vwUserEffectivePrincipals', 'uep')}\n` +
                            `        ON ${uep('PrincipalType')} = ${rag('PrincipalType')}\n` +
                            `       AND ${uep('PrincipalID')} = ${rag('PrincipalID')}\n` +
                            `    WHERE ${rhcP('EntityID')} = ${parentEntityLit}\n` +
                            `      AND ${rhcP('InheritanceScope')} = ${strLit(platform, 'Containment')}\n` +
                            `      AND ${rhcP('Depth')} > 0\n` +
                            `      AND ${rag(capCol)} = ${boolTrue(platform)}\n` +
                            `      AND ${uep('UserID')} = '{{UserID}}'\n` +
                            `      AND ${uep('MaxVisibilityTier')} <= ${rag('MaxVisibilityTier')}\n` +
                            `      AND (${rag('InheritUpHierarchy')} = ${boolTrue(platform)} OR ${uep('ViaHierarchy')} = ${boolFalse(platform)})\n` +
                            `      AND (${rag('ExpiresAt')} IS NULL OR ${rag('ExpiresAt')} > ${nowFn(platform)})\n` +
                            `)`
                    )
                );
                branches.push(
                    wrapWithChildGuards(
                        `${parentFkExpr} IN (\n` +
                            `    SELECT ${rhcP('DescendantUUID')}\n` +
                            `    FROM ${qTbl(platform, coreSchema, 'RecordHierarchyClosure', 'rhc_p')}\n` +
                            `    INNER JOIN ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag_b')}\n` +
                            `        ON ${ragB('EntityID')} = ${rhcP('EntityID')}\n` +
                            `       AND ${ragB('RecordUUID')} = ${rhcP('AncestorUUID')}\n` +
                            `    WHERE ${rhcP('EntityID')} = ${parentEntityLit}\n` +
                            `      AND ${rhcP('InheritanceScope')} = ${strLit(platform, 'Containment')}\n` +
                            `      AND ${rhcP('Depth')} > 0\n` +
                            `      AND ${ragB(capCol)} = ${boolTrue(platform)}\n` +
                            `      AND (${ragB('ExpiresAt')} IS NULL OR ${ragB('ExpiresAt')} > ${nowFn(platform)})\n` +
                            `      AND ${indentLines(buildBroadcastCondition(platform, coreSchema, 'rag_b'), 6).trimStart()}\n` +
                            `)`
                    )
                );
            }
        }

        return `(\n${branches.map((b) => indentLines(b, 4)).join('\n    OR ')}\n)`;
    };

    return {
        EntityName: options.Entity.Name,
        Operation: operation,
        SqlServerFilterText: compileForPlatform('sqlserver'),
        PostgresFilterText: compileForPlatform('postgresql'),
        HasContainmentClosure: hasSameEntityContainment,
        ParentInheritPolicyCount: parentInheritPolicies.length,
    };
}
