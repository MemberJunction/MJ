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
import { ANONYMOUS_USER_ID, EntityInfo } from '@memberjunction/core';
import {
    CompileConditionRulesSql,
    RECORD_ACCESS_KEY_MAX_LENGTH,
    ValidateEntityAccessPolicyMetadata,
    ValidateEntityFieldHierarchyConfig,
    type EntityAccessPolicyInput,
    type ValidatedEntityAccessPolicy,
} from '@memberjunction/core-entities-server';
import { UUIDsEqual } from '@memberjunction/global';
import { GetDialect, type DatabasePlatform } from '@memberjunction/sql-dialect';
import { MjCoreSchema } from '../Config/config';

/** Hash marker prefix embedded in template metadata & DDL comments (`-- @mj-rls-template-hash: <sha256>`). */
export const RLS_TEMPLATE_HASH_MARKER_PREFIX = '@mj-rls-template-hash:';

const CORE_ANONYMOUS_USER_ID_UPPER = ANONYMOUS_USER_ID.toUpperCase();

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

function qCol(platform: DatabasePlatform, alias: string | null, colName: string): string {
    const col = qIdent(platform, colName);
    if (!alias) {
        return col;
    }
    return platform === 'postgresql' ? `${alias}.${col}` : `[${alias}].${col}`;
}

function qTbl(platform: DatabasePlatform, schemaName: string, tableName: string, alias?: string): string {
    const ref = GetDialect(platform).Writer.QuoteSchema(schemaName, tableName);
    if (!alias) {
        return ref;
    }
    return platform === 'postgresql' ? `${ref} AS ${alias}` : `${ref} AS [${alias}]`;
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

/** Computes a deterministic SHA-256 hash over normalized spec + both dialect SQL predicates. */
export function ComputePolymorphicAttachmentFilterHash(
    spec: PolymorphicAttachmentFilterSpec,
    sqlServerText: string,
    postgresText: string
): string {
    const canonicalSpec = {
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
        const ownerCheck = `${qCol(platform, null, spec.DirectOwnerField.trim())} = '{{UserID}}'`;
        if (spec.DirectNonAnchoredGuardColumn && spec.DirectNonAnchoredGuardColumn.trim().length > 0) {
            const guardCol = qCol(platform, null, spec.DirectNonAnchoredGuardColumn.trim());
            branches.push(`(${guardCol} IS NULL AND ${ownerCheck})`);
        } else {
            branches.push(ownerCheck);
        }
    }

    // Direct anchor RecordAccessGrant principal seek
    branches.push(
        `EXISTS (\n` +
            `    SELECT 1\n` +
            `    FROM ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag')}\n` +
            `    INNER JOIN ${qTbl(platform, coreSchema, 'vwUserEffectivePrincipals', 'uep')}\n` +
            `        ON ${uep('PrincipalType')} = ${rag('PrincipalType')}\n` +
            `       AND ${uep('PrincipalID')} = ${rag('PrincipalID')}\n` +
            `    WHERE ${rag('EntityID')} = ${anchorEntityIdLit}\n` +
            `      AND ${rag('RecordUUID')} = ${pkExpr}\n` +
            `      AND ${uep('UserID')} = '{{UserID}}'\n` +
            `      AND ${rag('CanRead')} = ${boolTrue(platform)}\n` +
            `      AND ${uep('MaxVisibilityTier')} <= ${rag('MaxVisibilityTier')}\n` +
            `      AND (${rag('InheritUpHierarchy')} = ${boolTrue(platform)} OR ${uep('ViaHierarchy')} = ${boolFalse(platform)})\n` +
            `      AND (${rag('ExpiresAt')} IS NULL OR ${rag('ExpiresAt')} > ${nowFn(platform)})\n` +
            `)`
    );

    if (spec.UseContainmentOnAnchor) {
        branches.push(
            `EXISTS (\n` +
                `    SELECT 1\n` +
                `    FROM ${qTbl(platform, coreSchema, 'RecordHierarchyClosure', 'rhc_p')}\n` +
                `    INNER JOIN ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag')}\n` +
                `        ON ${rag('EntityID')} = ${rhcP('EntityID')}\n` +
                `       AND ${rag('RecordUUID')} = ${rhcP('AncestorUUID')}\n` +
                `    INNER JOIN ${qTbl(platform, coreSchema, 'vwUserEffectivePrincipals', 'uep')}\n` +
                `        ON ${uep('PrincipalType')} = ${rag('PrincipalType')}\n` +
                `       AND ${uep('PrincipalID')} = ${rag('PrincipalID')}\n` +
                `    WHERE ${rhcP('EntityID')} = ${anchorEntityIdLit}\n` +
                `      AND ${rhcP('InheritanceScope')} = ${strLit(platform, 'Containment')}\n` +
                `      AND ${rhcP('DescendantUUID')} = ${pkExpr}\n` +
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
        `EXISTS (\n` +
            `    SELECT 1\n` +
            `    FROM ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag_b')}\n` +
            `    WHERE ${ragB('EntityID')} = ${anchorEntityIdLit}\n` +
            `      AND ${ragB('RecordUUID')} = ${pkExpr}\n` +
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
    const linkAlias = isSelfAnchored ? null : 'al';
    const te = (c: string): string => qCol(platform, 'te', c);
    const lnk = (c: string): string => qCol(platform, linkAlias, c);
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

    const uuidOrKeyMatch = (grantAlias: string): string => {
        const ga = (c: string): string => qCol(platform, grantAlias, c);
        return (
            `(\n` +
            `    (${targetUuidCol} IS NOT NULL AND ${ga('RecordUUID')} = ${targetUuidCol})\n` +
            `    OR (${targetUuidCol} IS NULL AND ${ga('RecordKey')} = LOWER(${targetRecordIdCol}))\n` +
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
        `            WHERE ${rag('EntityID')} = ${targetEntityCol}\n` +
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
        `                WHERE ${rhcP('EntityID')} = ${targetEntityCol}\n` +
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
        `        OR EXISTS (\n` +
        `            SELECT 1\n` +
        `            FROM ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag_b')}\n` +
        `            WHERE ${ragB('EntityID')} = ${targetEntityCol}\n` +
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
          `        WHERE ${qCol(platform, 'al_scoped', spec.LinkFKColumn)} = ${pkExpr}\n` +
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
        `        WHERE ${ep('EntityID')} = ${targetEntityCol}\n` +
        `          AND ${ur('UserID')} = '{{UserID}}'\n` +
        `          AND ${ep('CanRead')} = ${boolTrue(platform)}\n` +
        `          AND (${ep('Type')} IS NULL OR ${ep('Type')} <> ${strLit(platform, 'Deny')})\n` +
        `    )\n` +
        `    AND NOT EXISTS (\n` +
        `        SELECT 1\n` +
        `        FROM ${qTbl(platform, coreSchema, 'EntityPermission', 'epd')}\n` +
        `        INNER JOIN ${qTbl(platform, coreSchema, 'UserRole', 'urd')}\n` +
        `            ON ${urd('RoleID')} = ${epd('RoleID')}\n` +
        `        WHERE ${epd('EntityID')} = ${targetEntityCol}\n` +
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
        coreLinkExists =
            `EXISTS (\n` +
            `    SELECT 1\n` +
            `    FROM ${qTbl(platform, spec.LinkTableSchema, spec.LinkTableName, 'al')}\n` +
            `    INNER JOIN ${qTbl(platform, coreSchema, 'Entity', 'te')}\n` +
            `        ON ${te('ID')} = ${targetEntityCol}\n` +
            `    WHERE ${qCol(platform, 'al', spec.LinkFKColumn.trim())} = ${pkExpr}\n` +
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
    const coreSchema = options.CoreSchema?.trim() || MjCoreSchema() || '__mj';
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
        const alias = options.TableAlias ?? null;
        const pkFields = (options.Entity.PrimaryKeys ?? []).filter((f) => !f.IsVirtual);
        if (pkFields.length !== 1) {
            throw new Error(
                `CompileRecordGrantAccessPredicate('${options.Entity.Name}'): requires single physical primary key column (found ${pkFields.length}).`
            );
        }
        const [pkField] = pkFields;
        const pkTypeLower = (pkField.Type ?? '').trim().toLowerCase();
        const pkIsUuid = pkTypeLower === 'uniqueidentifier' || pkTypeLower === 'uuid';
        const pkExpr = qCol(platform, alias, pkField.Name);
        const keyExpr = platform === 'postgresql'
            ? `lower((${pkExpr})::text)`
            : `LOWER(CONVERT(NVARCHAR(${RECORD_ACCESS_KEY_MAX_LENGTH}), ${pkExpr}))`;
        const entityIdLit = `'${options.Entity.ID.toUpperCase()}'`;

        const rag = (c: string): string => qCol(platform, 'rag', c);
        const uep = (c: string): string => qCol(platform, 'uep', c);
        const ragB = (c: string): string => qCol(platform, 'rag_b', c);
        const rhcP = (c: string): string => qCol(platform, 'rhc_p', c);
        const targetMatch = (gAlias: string): string =>
            pkIsUuid
                ? `${qCol(platform, gAlias, 'RecordUUID')} = ${pkExpr}`
                : `${qCol(platform, gAlias, 'RecordKey')} = ${keyExpr}`;

        const branches: string[] = [];

        // 1. Direct RecordAccessGrant principal seek
        branches.push(
            `EXISTS (\n` +
                `    SELECT 1\n` +
                `    FROM ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag')}\n` +
                `    INNER JOIN ${qTbl(platform, coreSchema, 'vwUserEffectivePrincipals', 'uep')}\n` +
                `        ON ${uep('PrincipalType')} = ${rag('PrincipalType')}\n` +
                `       AND ${uep('PrincipalID')} = ${rag('PrincipalID')}\n` +
                `    WHERE ${rag('EntityID')} = ${entityIdLit}\n` +
                `      AND ${targetMatch('rag')}\n` +
                `      AND ${uep('UserID')} = '{{UserID}}'\n` +
                `      AND ${rag(capCol)} = ${boolTrue(platform)}\n` +
                `      AND ${uep('MaxVisibilityTier')} <= ${rag('MaxVisibilityTier')}\n` +
                `      AND (${rag('InheritUpHierarchy')} = ${boolTrue(platform)} OR ${uep('ViaHierarchy')} = ${boolFalse(platform)})\n` +
                `      AND (${rag('ExpiresAt')} IS NULL OR ${rag('ExpiresAt')} > ${nowFn(platform)})\n` +
                `)`
        );

        // 2. Sibling broadcast EXISTS (`Public` / `Everyone`)
        branches.push(
            `EXISTS (\n` +
                `    SELECT 1\n` +
                `    FROM ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag_b')}\n` +
                `    WHERE ${ragB('EntityID')} = ${entityIdLit}\n` +
                `      AND ${targetMatch('rag_b')}\n` +
                `      AND ${ragB(capCol)} = ${boolTrue(platform)}\n` +
                `      AND (${ragB('ExpiresAt')} IS NULL OR ${ragB('ExpiresAt')} > ${nowFn(platform)})\n` +
                `      AND ${indentLines(buildBroadcastCondition(platform, coreSchema, 'rag_b'), 6).trimStart()}\n` +
                `)`
        );

        // 3. Same-entity Containment inheritance via RecordHierarchyClosure (honors subtree-cut ClosureInheritanceCondition!)
        if (hasSameEntityContainment && pkIsUuid) {
            branches.push(
                `EXISTS (\n` +
                    `    SELECT 1\n` +
                    `    FROM ${qTbl(platform, coreSchema, 'RecordHierarchyClosure', 'rhc_p')}\n` +
                    `    INNER JOIN ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag')}\n` +
                    `        ON ${rag('EntityID')} = ${rhcP('EntityID')}\n` +
                    `       AND ${rag('RecordUUID')} = ${rhcP('AncestorUUID')}\n` +
                    `    INNER JOIN ${qTbl(platform, coreSchema, 'vwUserEffectivePrincipals', 'uep')}\n` +
                    `        ON ${uep('PrincipalType')} = ${rag('PrincipalType')}\n` +
                    `       AND ${uep('PrincipalID')} = ${rag('PrincipalID')}\n` +
                    `    WHERE ${rhcP('EntityID')} = ${entityIdLit}\n` +
                    `      AND ${rhcP('InheritanceScope')} = ${strLit(platform, 'Containment')}\n` +
                    `      AND ${rhcP('DescendantUUID')} = ${pkExpr}\n` +
                    `      AND ${rhcP('Depth')} > 0\n` +
                    `      AND ${rag(capCol)} = ${boolTrue(platform)}\n` +
                    `      AND ${uep('UserID')} = '{{UserID}}'\n` +
                    `      AND ${uep('MaxVisibilityTier')} <= ${rag('MaxVisibilityTier')}\n` +
                    `      AND (${rag('InheritUpHierarchy')} = ${boolTrue(platform)} OR ${uep('ViaHierarchy')} = ${boolFalse(platform)})\n` +
                    `      AND (${rag('ExpiresAt')} IS NULL OR ${rag('ExpiresAt')} > ${nowFn(platform)})\n` +
                    `)`
            );
            branches.push(
                `EXISTS (\n` +
                    `    SELECT 1\n` +
                    `    FROM ${qTbl(platform, coreSchema, 'RecordHierarchyClosure', 'rhc_p')}\n` +
                    `    INNER JOIN ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag_b')}\n` +
                    `        ON ${ragB('EntityID')} = ${rhcP('EntityID')}\n` +
                    `       AND ${ragB('RecordUUID')} = ${rhcP('AncestorUUID')}\n` +
                    `    WHERE ${rhcP('EntityID')} = ${entityIdLit}\n` +
                    `      AND ${rhcP('InheritanceScope')} = ${strLit(platform, 'Containment')}\n` +
                    `      AND ${rhcP('DescendantUUID')} = ${pkExpr}\n` +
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
            const wrapWithChildGuards = (innerExists: string): string => {
                const guards = [`${parentFkExpr} IS NOT NULL`];
                if (childCondSql) {
                    guards.push(`(${childCondSql})`);
                }
                guards.push(innerExists);
                return `(\n${guards.map((g) => indentLines(g, 4)).join('\n    AND ')}\n)`;
            };

            branches.push(
                wrapWithChildGuards(
                    `EXISTS (\n` +
                        `    SELECT 1\n` +
                        `    FROM ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag')}\n` +
                        `    INNER JOIN ${qTbl(platform, coreSchema, 'vwUserEffectivePrincipals', 'uep')}\n` +
                        `        ON ${uep('PrincipalType')} = ${rag('PrincipalType')}\n` +
                        `       AND ${uep('PrincipalID')} = ${rag('PrincipalID')}\n` +
                        `    WHERE ${rag('EntityID')} = ${parentEntityLit}\n` +
                        `      AND ${rag('RecordUUID')} = ${parentFkExpr}\n` +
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
                    `EXISTS (\n` +
                        `    SELECT 1\n` +
                        `    FROM ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag_b')}\n` +
                        `    WHERE ${ragB('EntityID')} = ${parentEntityLit}\n` +
                        `      AND ${ragB('RecordUUID')} = ${parentFkExpr}\n` +
                        `      AND ${ragB(capCol)} = ${boolTrue(platform)}\n` +
                        `      AND (${ragB('ExpiresAt')} IS NULL OR ${ragB('ExpiresAt')} > ${nowFn(platform)})\n` +
                        `      AND ${indentLines(buildBroadcastCondition(platform, coreSchema, 'rag_b'), 6).trimStart()}\n` +
                        `)`
                )
            );

            if (vp.ParentTargetEntity.HasContainmentClosure) {
                branches.push(
                    wrapWithChildGuards(
                        `EXISTS (\n` +
                            `    SELECT 1\n` +
                            `    FROM ${qTbl(platform, coreSchema, 'RecordHierarchyClosure', 'rhc_p')}\n` +
                            `    INNER JOIN ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag')}\n` +
                            `        ON ${rag('EntityID')} = ${rhcP('EntityID')}\n` +
                            `       AND ${rag('RecordUUID')} = ${rhcP('AncestorUUID')}\n` +
                            `    INNER JOIN ${qTbl(platform, coreSchema, 'vwUserEffectivePrincipals', 'uep')}\n` +
                            `        ON ${uep('PrincipalType')} = ${rag('PrincipalType')}\n` +
                            `       AND ${uep('PrincipalID')} = ${rag('PrincipalID')}\n` +
                            `    WHERE ${rhcP('EntityID')} = ${parentEntityLit}\n` +
                            `      AND ${rhcP('InheritanceScope')} = ${strLit(platform, 'Containment')}\n` +
                            `      AND ${rhcP('DescendantUUID')} = ${parentFkExpr}\n` +
                            `      AND ${rhcP('Depth')} > 0\n` +
                            `      AND ${rag(capCol)} = ${boolTrue(platform)}\n` +
                            `      AND ${uep('UserID')} = '{{UserID}}'\n` +
                            `      AND ${uep('MaxVisibilityTier')} <= ${rag('MaxVisibilityTier')}\n` +
                            `      AND (${rag('InheritUpHierarchy')} = ${boolTrue(platform)} OR ${uep('ViaHierarchy')} = ${boolFalse(platform)})\n` +
                            `      AND (${rag('ExpiresAt')} IS NULL OR ${rag('ExpiresAt')} > ${nowFn(platform)})\n` +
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
