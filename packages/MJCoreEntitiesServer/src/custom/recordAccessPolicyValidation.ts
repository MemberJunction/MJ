/**
 * Shared fail-closed metadata validator and deterministic SQL compiler for
 * declarative `MJ: Entity Access Policies` (`__mj.EntityAccessPolicy`) and
 * `IEntityFieldHierarchyConfig` closure inheritance rules.
 *
 * Used by BOTH save-time enforcement (`MJEntityAccessPolicyEntityServer`) and
 * CodeGen/reconcile compilation (`@memberjunction/codegen-lib`, `RecordAccessEngine`),
 * eliminating drift or duplicate validation logic.
 *
 * Security boundary: `__mj.EntityAccessPolicy` intentionally holds ZERO free-form SQL
 * columns. Every `Field` and column reference resolves strictly against physical
 * non-virtual `EntityField` metadata, every operator is whitelisted, and every scalar
 * value is emitted as a typed SQL literal.
 */
import {
    EntityFieldInfo,
    EntityInfo,
    RLS_PROTECTED_BOOTSTRAP_ENTITIES,
    type EntityAccessPolicyConditionRule,
    type IEntityFieldHierarchyConfig,
} from '@memberjunction/core';
import type {
    MJEntityAccessPolicyEntity,
    MJRecordAccessGrantEntity,
    MJRecordHierarchyClosureEntity,
} from '@memberjunction/core-entities';
import { IsRLSHelperViewSourceEntity } from '@memberjunction/generic-database-provider';
import { IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import { GetDialect, type DatabasePlatform } from '@memberjunction/sql-dialect';

/** Must match `CK_RecordHierarchyClosure_Depth` (`Depth BETWEEN 0 AND 32`). */
export const MAX_RECORD_ACCESS_CLOSURE_DEPTH = 32;
/** Recursion bound one step past {@link MAX_RECORD_ACCESS_CLOSURE_DEPTH} to fail on depth overflow before CHECK constraints. */
export const CLOSURE_WALK_OVERFLOW_STOP_DEPTH = 33;

/** Numeric visibility tier literal mapping matching `CK_RecordAccessGrant_MaxVisibilityTier` (`0..3`). */
export type RecordAccessVisibilityTier = MJRecordAccessGrantEntity['MaxVisibilityTier'];

/** Tier-1 policy kinds compiled into projection database triggers (`Owner`, `Company`, `Organization`, `TeamJoin`). */
export const RECORD_ACCESS_TRIGGER_POLICY_KINDS: ReadonlySet<MJEntityAccessPolicyEntity['PolicyKind']> = new Set([
    'Owner',
    'Company',
    'Organization',
    'TeamJoin',
]);

const VALID_CONDITION_OPS: ReadonlySet<string> = new Set(['=', '<>', 'IN', 'NOT IN', 'IS NULL', 'IS NOT NULL']);
const VALID_RULE_KEYS: ReadonlySet<string> = new Set(['Field', 'Op', 'Values']);
const VALID_CLOSURE_SCOPES: ReadonlySet<string> = new Set(['Default', 'Membership', 'Reporting', 'Containment']);
const VALID_VISIBILITY_TIERS: ReadonlySet<number> = new Set([0, 1, 2, 3]);
const VALID_SQL_ALIAS_REGEX = /^[A-Za-z_][A-Za-z0-9_]*$/;
const LOWER_SQL_ALIAS_REGEX = /^[a-z_][a-z0-9_]*$/;
const MAX_SQL_IDENTIFIER_LENGTH = 128; // Matches SQL Server max sysname length and bounds PG identifiers safely

const VALID_PRINCIPAL_SOURCE_TYPES: ReadonlySet<NonNullable<MJEntityAccessPolicyEntity['PrincipalSourceType']>> =
    new Set([
        'Committee',
        'Company',
        'Employee',
        'Forum',
        'OrgSeat',
        'Organization',
        'Person',
        'Public',
        'Queue',
        'Role',
        'Space',
        'User',
    ]);

const BOOLEAN_DB_TYPES: ReadonlySet<string> = new Set(['bit', 'boolean', 'bool']);
const NUMERIC_DB_TYPES: ReadonlySet<string> = new Set([
    'tinyint',
    'smallint',
    'int',
    'integer',
    'bigint',
    'decimal',
    'numeric',
    'money',
    'smallmoney',
    'float',
    'real',
    'int2',
    'int4',
    'int8',
    'float4',
    'float8',
    'double precision',
]);
const UUID_DB_TYPES: ReadonlySet<string> = new Set(['uniqueidentifier', 'uuid']);
const STRING_DB_TYPES: ReadonlySet<string> = new Set([
    'nvarchar',
    'varchar',
    'nchar',
    'char',
    'text',
    'character',
    'character varying',
    'bpchar',
]);

/** Validates a programmatic SQL table/row alias strictly (`^[A-Za-z_][A-Za-z0-9_]*$`). */
export function ValidateSqlAliasOrThrow(alias: string | null | undefined, label = 'tableAlias'): string | null {
    if (alias === null || alias === undefined) {
        return null;
    }
    const trimmed = alias.trim();
    if (!VALID_SQL_ALIAS_REGEX.test(trimmed)) {
        throw new Error(
            `${label} '${alias}' is invalid; aliases must match /^[A-Za-z_][A-Za-z0-9_]*$/ without quotes, whitespace, or punctuation.`
        );
    }
    return trimmed;
}

/** Validates a schema/table/column identifier string has no SQL comments, terminators, or control characters. */
export function ValidateSqlIdentifierOrThrow(ident: string | null | undefined, label: string): string {
    const trimmed = typeof ident === 'string' ? ident.trim() : '';
    if (
        trimmed.length === 0 ||
        trimmed.length > MAX_SQL_IDENTIFIER_LENGTH ||
        /[\r\n\0;'"`[\]\\]/.test(trimmed) ||
        trimmed.includes('--') ||
        trimmed.includes('/*') ||
        trimmed.includes('*/')
    ) {
        throw new Error(`${label} '${String(ident ?? '')}' is not a safe SQL identifier.`);
    }
    return trimmed;
}

/** Formats a validated SQL alias cleanly (`src` when lowercase; quoted `"Deal"` / `[Deal]` if mixed-case). */
export function FormatValidatedSqlAliasPrefix(
    alias: string | null | undefined,
    platform: DatabasePlatform,
    label = 'tableAlias'
): string | null {
    const valid = ValidateSqlAliasOrThrow(alias, label);
    if (!valid) {
        return null;
    }
    if (LOWER_SQL_ALIAS_REGEX.test(valid)) {
        return valid;
    }
    return GetDialect(platform).Writer.QuoteIdentifier(valid);
}

export interface PolicyFieldValidationError {
    readonly FieldName: string;
    readonly Message: string;
}

/** Structural input matching `MJEntityAccessPolicyEntity` fields (works for both `BaseEntity` instances and metadata/DB DTOs). */
export interface EntityAccessPolicyInput {
    readonly ID?: string | null;
    readonly EntityID: string;
    readonly Name?: string | null;
    readonly Description?: string | null;
    readonly PolicyKind: MJEntityAccessPolicyEntity['PolicyKind'];
    readonly SourceEntityID?: string | null;
    readonly TargetRecordField: string;
    readonly PrincipalSourceType?: MJEntityAccessPolicyEntity['PrincipalSourceType'];
    readonly PrincipalIDField?: string | null;
    readonly VisibilityField?: string | null;
    readonly VisibilityTierMapJSON?: string | null;
    readonly DefaultMaxVisibilityTier: MJEntityAccessPolicyEntity['DefaultMaxVisibilityTier'];
    readonly InheritUpHierarchy: boolean;
    readonly PropagatesToLinked: boolean;
    readonly CanRead: boolean;
    readonly CanUpdate: boolean;
    readonly CanDelete: boolean;
    readonly CanShare: boolean;
    readonly ParentEntityField?: string | null;
    readonly ConditionRulesJSON?: string | null;
    readonly IsActive?: boolean;
    readonly Sequence?: number;
}

export interface ValidatedEntityAccessPolicy {
    readonly Policy: EntityAccessPolicyInput;
    readonly TargetEntity: EntityInfo;
    readonly SourceEntity: EntityInfo;
    readonly TargetRecordFieldInfo: EntityFieldInfo;
    readonly PrincipalIDFieldInfo: EntityFieldInfo | null;
    readonly VisibilityFieldInfo: EntityFieldInfo | null;
    readonly VisibilityTierMap: Readonly<Record<string, RecordAccessVisibilityTier>> | null;
    readonly ParentEntityFieldInfo: EntityFieldInfo | null;
    readonly ParentTargetEntity: EntityInfo | null;
    readonly IsSameEntityContainment: boolean;
    readonly ConditionRules: readonly EntityAccessPolicyConditionRule[];
    readonly SourceKind: MJRecordAccessGrantEntity['SourceKind'];
}

export interface PolicyValidationOutcome {
    readonly Valid: boolean;
    readonly Errors: readonly PolicyFieldValidationError[];
    readonly Resolved: ValidatedEntityAccessPolicy | null;
}

export interface ValidatedHierarchyClosureConfig {
    readonly Entity: EntityInfo;
    readonly PrimaryKeyField: EntityFieldInfo;
    readonly ParentField: EntityFieldInfo;
    readonly Scope: MJRecordHierarchyClosureEntity['InheritanceScope'];
    readonly MaxClosureDepth: number;
    readonly InheritanceColumnField: EntityFieldInfo | null;
    readonly InheritanceCondition: EntityAccessPolicyConditionRule | null;
    readonly TrackedColumns: readonly string[];
}

export interface HierarchyValidationOutcome {
    readonly Valid: boolean;
    readonly Errors: readonly string[];
    readonly Resolved: ValidatedHierarchyClosureConfig | null;
}

/** Maps an `EntityAccessPolicy.PolicyKind` into its materialized `RecordAccessGrant.SourceKind`. */
export function MapPolicyKindToSourceKind(
    policyKind: MJEntityAccessPolicyEntity['PolicyKind']
): MJRecordAccessGrantEntity['SourceKind'] {
    switch (policyKind) {
        case 'Owner':
            return 'Owner';
        case 'TeamJoin':
            return 'Team';
        case 'Company':
            return 'Company';
        case 'Organization':
            return 'Organization';
        case 'ParentInherit':
            return 'ParentInherit';
        case 'CustomProjector':
            return 'Projector';
        default: {
            const exhaustive: never = policyKind;
            throw new Error(`Unsupported PolicyKind '${String(exhaustive)}'.`);
        }
    }
}

/** Resolves a column name strictly against physical non-virtual `EntityField` metadata on `entity`. */
export function ResolvePhysicalEntityField(entity: EntityInfo, fieldName: string | null | undefined): EntityFieldInfo | null {
    const trimmed = typeof fieldName === 'string' ? fieldName.trim() : '';
    if (trimmed.length === 0) {
        return null;
    }
    return (
        (entity.Fields ?? []).find(
            (f) => !f.IsVirtual && f.Name.trim().toLowerCase() === trimmed.toLowerCase()
        ) ?? null
    );
}

/** Returns lowercase physical DB type name for an entity field. */
function normalizedFieldType(field: EntityFieldInfo): string {
    return (field.Type ?? '').trim().toLowerCase();
}

function isBooleanField(field: EntityFieldInfo): boolean {
    return BOOLEAN_DB_TYPES.has(normalizedFieldType(field));
}

function isNumericField(field: EntityFieldInfo): boolean {
    return NUMERIC_DB_TYPES.has(normalizedFieldType(field));
}

function isUuidField(field: EntityFieldInfo): boolean {
    return UUID_DB_TYPES.has(normalizedFieldType(field));
}

function isUuidOrStringField(field: EntityFieldInfo): boolean {
    const t = normalizedFieldType(field);
    return UUID_DB_TYPES.has(t) || STRING_DB_TYPES.has(t);
}

function parseScalarForColumnCompatibility(
    value: unknown,
    field: EntityFieldInfo,
    contextLabel: string
): { valid: boolean; reason?: string } {
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
        return { valid: false, reason: `${contextLabel}: rule Values entries must be scalar string, number, or boolean literals.` };
    }
    if (typeof value === 'number' && !Number.isFinite(value)) {
        return { valid: false, reason: `${contextLabel}: numeric literal must be finite.` };
    }
    if (isBooleanField(field)) {
        if (typeof value !== 'boolean' && value !== 0 && value !== 1) {
            return {
                valid: false,
                reason: `${contextLabel}: boolean column '${field.Name}' requires true/false or 0/1 literals.`,
            };
        }
        return { valid: true };
    }
    if (isNumericField(field)) {
        if (typeof value !== 'number') {
            return {
                valid: false,
                reason: `${contextLabel}: numeric column '${field.Name}' requires numeric literals.`,
            };
        }
        return { valid: true };
    }
    if (isUuidField(field)) {
        if (typeof value !== 'string' || !IsValidUUID(value)) {
            return {
                valid: false,
                reason: `${contextLabel}: UUID column '${field.Name}' requires valid UUID string literals.`,
            };
        }
        return { valid: true };
    }
    if (typeof value !== 'string') {
        // String / text / datetime columns accept string literals cleanly; reject raw booleans/numbers on text columns to avoid implicit conversion issues.
        return {
            valid: false,
            reason: `${contextLabel}: column '${field.Name}' requires string literal Values.`,
        };
    }
    return { valid: true };
}

/** Validates one structured condition rule against physical non-virtual fields of `entity`. */
export function ValidateConditionRule(
    rawRule: unknown,
    entity: EntityInfo,
    contextLabel: string
): { valid: boolean; errors: string[]; rule?: EntityAccessPolicyConditionRule; resolvedField?: EntityFieldInfo } {
    const errors: string[] = [];
    if (!rawRule || typeof rawRule !== 'object' || Array.isArray(rawRule)) {
        return { valid: false, errors: [`${contextLabel}: condition rule must be a plain JSON object.`] };
    }
    const obj = rawRule as Record<string, unknown>;
    for (const key of Object.keys(obj)) {
        if (!VALID_RULE_KEYS.has(key)) {
            errors.push(`${contextLabel}: unsupported condition rule property '${key}'. Only Field, Op, Values are allowed.`);
        }
    }

    const fieldName = typeof obj.Field === 'string' ? obj.Field.trim() : '';
    if (fieldName.length === 0) {
        errors.push(`${contextLabel}: condition rule requires a non-empty 'Field' name.`);
    }

    const op = typeof obj.Op === 'string' ? obj.Op.trim() : '';
    if (!VALID_CONDITION_OPS.has(op)) {
        errors.push(
            `${contextLabel}: invalid operator '${String(obj.Op)}'. Allowed operators: =, <>, IN, NOT IN, IS NULL, IS NOT NULL.`
        );
    }

    const resolvedField = fieldName ? ResolvePhysicalEntityField(entity, fieldName) : null;
    if (fieldName && !resolvedField) {
        errors.push(
            `${contextLabel}: Field '${fieldName}' does not resolve to a physical non-virtual column on entity '${entity.Name}'.`
        );
    }

    const typedOp = op as EntityAccessPolicyConditionRule['Op'];
    const rawValues = obj.Values;
    let validatedValues: Array<string | number | boolean> | undefined;

    if (typedOp === 'IS NULL' || typedOp === 'IS NOT NULL') {
        if (rawValues !== undefined && rawValues !== null && (!Array.isArray(rawValues) || rawValues.length > 0)) {
            errors.push(`${contextLabel}: operator '${typedOp}' must not specify non-empty Values.`);
        }
    } else if (VALID_CONDITION_OPS.has(typedOp)) {
        if (!Array.isArray(rawValues) || rawValues.length === 0) {
            errors.push(`${contextLabel}: operator '${typedOp}' requires a non-empty scalar Values array.`);
        } else if ((typedOp === '=' || typedOp === '<>') && rawValues.length !== 1) {
            errors.push(`${contextLabel}: operator '${typedOp}' requires exactly 1 value in Values.`);
        } else {
            validatedValues = [];
            for (const entry of rawValues) {
                if (resolvedField) {
                    const compat = parseScalarForColumnCompatibility(entry, resolvedField, contextLabel);
                    if (!compat.valid) {
                        errors.push(compat.reason ?? `${contextLabel}: incompatible condition value.`);
                        continue;
                    }
                } else if (
                    (typeof entry !== 'string' && typeof entry !== 'number' && typeof entry !== 'boolean') ||
                    (typeof entry === 'number' && !Number.isFinite(entry))
                ) {
                    errors.push(`${contextLabel}: rule Values entries must be finite scalar literals.`);
                    continue;
                }
                validatedValues.push(entry as string | number | boolean);
            }
        }
    }

    if (errors.length > 0 || !resolvedField) {
        return { valid: false, errors };
    }

    const cleanRule: EntityAccessPolicyConditionRule = {
        Field: resolvedField.Name,
        Op: typedOp,
        ...(validatedValues !== undefined ? { Values: validatedValues } : {}),
    };
    return { valid: true, errors: [], rule: cleanRule, resolvedField };
}

/** Validates a JSON array of condition rules against physical non-virtual fields of `entity`. */
export function ValidateConditionRulesJSON(
    rawJson: string | null | undefined,
    entity: EntityInfo,
    contextLabel: string
): { valid: boolean; errors: string[]; rules: readonly EntityAccessPolicyConditionRule[] } {
    if (rawJson === null || rawJson === undefined || rawJson.trim().length === 0) {
        return { valid: true, errors: [], rules: [] };
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(rawJson);
    } catch (err) {
        return {
            valid: false,
            errors: [`${contextLabel}: malformed ConditionRulesJSON (${err instanceof Error ? err.message : String(err)}).`],
            rules: [],
        };
    }
    if (!Array.isArray(parsed)) {
        return {
            valid: false,
            errors: [`${contextLabel}: ConditionRulesJSON must be a JSON array of condition rule objects.`],
            rules: [],
        };
    }

    const errors: string[] = [];
    const rules: EntityAccessPolicyConditionRule[] = [];
    for (let i = 0; i < parsed.length; i++) {
        const res = ValidateConditionRule(parsed[i], entity, `${contextLabel}[${i}]`);
        if (!res.valid || !res.rule) {
            errors.push(...res.errors);
        } else {
            rules.push(res.rule);
        }
    }
    return { valid: errors.length === 0, errors, rules };
}

/** Formats one verified scalar literal safely for `platform`. */
export function FormatSqlLiteralForField(
    value: string | number | boolean,
    field: EntityFieldInfo,
    platform: DatabasePlatform
): string {
    const isPg = platform === 'postgresql';
    if (isBooleanField(field)) {
        const truthy = value === true || value === 1;
        return isPg ? (truthy ? 'TRUE' : 'FALSE') : truthy ? '1' : '0';
    }
    if (isNumericField(field)) {
        if (typeof value !== 'number' || !Number.isFinite(value)) {
            throw new Error(`Expected finite number literal for column '${field.Name}'.`);
        }
        return String(value);
    }
    const str = String(value);
    const escaped = str.replace(/'/g, "''");
    return isPg ? `'${escaped}'` : `N'${escaped}'`;
}

/** Deterministically compiles a single validated {@link EntityAccessPolicyConditionRule} into SQL. */
export function CompileConditionRuleSql(
    rule: EntityAccessPolicyConditionRule,
    entity: EntityInfo,
    platform: DatabasePlatform,
    tableAlias: string | null = null
): string {
    const safeAlias = FormatValidatedSqlAliasPrefix(tableAlias, platform, 'CompileConditionRuleSql.tableAlias');
    const check = ValidateConditionRule(rule, entity, `ConditionRule(${entity.Name})`);
    if (!check.valid || !check.rule || !check.resolvedField) {
        throw new Error(check.errors.join('; '));
    }
    const dialect = GetDialect(platform);
    const qCol = dialect.Writer.QuoteIdentifier(check.resolvedField.Name);
    const colExpr = safeAlias ? `${safeAlias}.${qCol}` : qCol;

    switch (check.rule.Op) {
        case 'IS NULL':
            return `${colExpr} IS NULL`;
        case 'IS NOT NULL':
            return `${colExpr} IS NOT NULL`;
        case '=':
        case '<>': {
            const lit = FormatSqlLiteralForField(check.rule.Values![0], check.resolvedField, platform);
            return `${colExpr} ${check.rule.Op} ${lit}`;
        }
        case 'IN':
        case 'NOT IN': {
            const list = check.rule.Values!.map((v) =>
                FormatSqlLiteralForField(v, check.resolvedField!, platform)
            ).join(', ');
            return `${colExpr} ${check.rule.Op} (${list})`;
        }
        default: {
            const exhaustive: never = check.rule.Op;
            throw new Error(`Unsupported condition operator '${String(exhaustive)}'.`);
        }
    }
}

/** Deterministically compiles all condition rules (`AND`-joined) into SQL, returning `null` if empty. */
export function CompileConditionRulesSql(
    rules: readonly EntityAccessPolicyConditionRule[],
    entity: EntityInfo,
    platform: DatabasePlatform,
    tableAlias: string | null = null
): string | null {
    if (rules.length === 0) {
        return null;
    }
    return rules.map((r) => CompileConditionRuleSql(r, entity, platform, tableAlias)).join(' AND ');
}

/** Validates `VisibilityField` + `VisibilityTierMapJSON` against physical non-virtual columns of `sourceEntity`. */
export function ValidateVisibilityTierMapJSON(
    rawJson: string | null | undefined,
    visibilityFieldName: string | null | undefined,
    defaultTier: number,
    sourceEntity: EntityInfo,
    contextLabel: string
): {
    valid: boolean;
    errors: PolicyFieldValidationError[];
    visibilityFieldInfo: EntityFieldInfo | null;
    tierMap: Readonly<Record<string, RecordAccessVisibilityTier>> | null;
} {
    const errors: PolicyFieldValidationError[] = [];
    if (!Number.isInteger(defaultTier) || !VALID_VISIBILITY_TIERS.has(defaultTier)) {
        errors.push({
            FieldName: 'DefaultMaxVisibilityTier',
            Message: `${contextLabel}: DefaultMaxVisibilityTier must be an integer 0, 1, 2, or 3.`,
        });
    }

    const visColTrimmed = typeof visibilityFieldName === 'string' ? visibilityFieldName.trim() : '';
    const rawMapTrimmed = typeof rawJson === 'string' ? rawJson.trim() : '';

    let visFieldInfo: EntityFieldInfo | null = null;
    if (visColTrimmed.length > 0) {
        visFieldInfo = ResolvePhysicalEntityField(sourceEntity, visColTrimmed);
        if (!visFieldInfo) {
            errors.push({
                FieldName: 'VisibilityField',
                Message: `${contextLabel}: VisibilityField '${visColTrimmed}' does not resolve to a physical non-virtual column on entity '${sourceEntity.Name}'.`,
            });
        }
        if (rawMapTrimmed.length === 0) {
            errors.push({
                FieldName: 'VisibilityTierMapJSON',
                Message: `${contextLabel}: VisibilityTierMapJSON is required when VisibilityField ('${visColTrimmed}') is specified.`,
            });
        }
    } else if (rawMapTrimmed.length > 0) {
        errors.push({
            FieldName: 'VisibilityField',
            Message: `${contextLabel}: VisibilityField is required when VisibilityTierMapJSON is specified.`,
        });
    }

    if (rawMapTrimmed.length === 0) {
        return {
            valid: errors.length === 0,
            errors,
            visibilityFieldInfo: visFieldInfo,
            tierMap: null,
        };
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(rawMapTrimmed);
    } catch (err) {
        errors.push({
            FieldName: 'VisibilityTierMapJSON',
            Message: `${contextLabel}: malformed VisibilityTierMapJSON (${err instanceof Error ? err.message : String(err)}).`,
        });
        return { valid: false, errors, visibilityFieldInfo: visFieldInfo, tierMap: null };
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        errors.push({
            FieldName: 'VisibilityTierMapJSON',
            Message: `${contextLabel}: VisibilityTierMapJSON must be a flat JSON object mapping scalar string keys to integer tiers 0..3.`,
        });
        return { valid: false, errors, visibilityFieldInfo: visFieldInfo, tierMap: null };
    }

    const entries = Object.entries(parsed as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
    if (entries.length === 0) {
        errors.push({
            FieldName: 'VisibilityTierMapJSON',
            Message: `${contextLabel}: VisibilityTierMapJSON cannot be an empty object when VisibilityField is set.`,
        });
        return { valid: false, errors, visibilityFieldInfo: visFieldInfo, tierMap: null };
    }

    const cleanMap: Record<string, RecordAccessVisibilityTier> = {};
    for (const [k, v] of entries) {
        if (k.trim().length === 0) {
            errors.push({
                FieldName: 'VisibilityTierMapJSON',
                Message: `${contextLabel}: VisibilityTierMapJSON contains an empty key.`,
            });
            continue;
        }
        if (typeof v !== 'number' || !Number.isInteger(v) || !VALID_VISIBILITY_TIERS.has(v)) {
            errors.push({
                FieldName: 'VisibilityTierMapJSON',
                Message: `${contextLabel}: VisibilityTierMapJSON['${k}'] must be an integer 0, 1, 2, or 3 (received '${String(v)}').`,
            });
            continue;
        }
        if (visFieldInfo) {
            if (isBooleanField(visFieldInfo) && !['true', 'false', '1', '0'].includes(k.trim().toLowerCase())) {
                errors.push({
                    FieldName: 'VisibilityTierMapJSON',
                    Message: `${contextLabel}: VisibilityTierMapJSON key '${k}' is invalid for boolean VisibilityField '${visFieldInfo.Name}'.`,
                });
                continue;
            }
            if (isNumericField(visFieldInfo) && !Number.isFinite(Number(k))) {
                errors.push({
                    FieldName: 'VisibilityTierMapJSON',
                    Message: `${contextLabel}: VisibilityTierMapJSON key '${k}' is invalid for numeric VisibilityField '${visFieldInfo.Name}'.`,
                });
                continue;
            }
        }
        cleanMap[k] = v as RecordAccessVisibilityTier;
    }

    return {
        valid: errors.length === 0,
        errors,
        visibilityFieldInfo: visFieldInfo,
        tierMap: errors.length === 0 ? cleanMap : null,
    };
}

/** Deterministically compiles a `MaxVisibilityTier` SQL expression (`CASE ... END` or literal default). */
export function CompileVisibilityTierSql(
    visibilityFieldInfo: EntityFieldInfo | null,
    tierMap: Readonly<Record<string, RecordAccessVisibilityTier>> | null,
    defaultTier: RecordAccessVisibilityTier,
    platform: DatabasePlatform,
    tableAlias: string | null = null
): string {
    const safeAlias = FormatValidatedSqlAliasPrefix(tableAlias, platform, 'CompileVisibilityTierSql.tableAlias');
    const isPg = platform === 'postgresql';
    if (!visibilityFieldInfo || !tierMap) {
        return isPg ? `CAST(${defaultTier} AS SMALLINT)` : `CAST(${defaultTier} AS TINYINT)`;
    }
    const dialect = GetDialect(platform);
    const qCol = dialect.Writer.QuoteIdentifier(visibilityFieldInfo.Name);
    const colExpr = safeAlias ? `${safeAlias}.${qCol}` : qCol;
    const whenClauses = Object.entries(tierMap)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, tier]) => {
            let typedKey: string | number | boolean = key;
            if (isBooleanField(visibilityFieldInfo)) {
                const lower = key.trim().toLowerCase();
                typedKey = lower === 'true' || lower === '1';
            } else if (isNumericField(visibilityFieldInfo)) {
                typedKey = Number(key);
            }
            const lit = FormatSqlLiteralForField(typedKey, visibilityFieldInfo, platform);
            return `WHEN ${lit} THEN ${tier}`;
        })
        .join(' ');
    const caseExpr = `CASE ${colExpr} ${whenClauses} ELSE ${defaultTier} END`;
    return isPg ? `CAST(${caseExpr} AS SMALLINT)` : `CAST(${caseExpr} AS TINYINT)`;
}

/** Validates `MJEntityAccessPolicyEntity` metadata end-to-end against `allEntities` (both save-time and compile-time). */
export function ValidateEntityAccessPolicyMetadata(
    policy: EntityAccessPolicyInput,
    allEntities: readonly EntityInfo[]
): PolicyValidationOutcome {
    const errors: PolicyFieldValidationError[] = [];
    const label = policy.Name?.trim() || 'EntityAccessPolicy';

    const findEntity = (id: string | null | undefined): EntityInfo | null => {
        if (!id || !IsValidUUID(id)) {
            return null;
        }
        return allEntities.find((e) => e.ID && UUIDsEqual(e.ID, id)) ?? null;
    };

    const targetEntity = findEntity(policy.EntityID);
    if (!targetEntity) {
        errors.push({
            FieldName: 'EntityID',
            Message: `${label}: EntityID '${policy.EntityID}' does not resolve to a known entity in metadata.`,
        });
        return { Valid: false, Errors: errors, Resolved: null };
    }

    if (targetEntity.VirtualEntity) {
        errors.push({
            FieldName: 'EntityID',
            Message: `${label}: Entity '${targetEntity.Name}' is a VirtualEntity and cannot host RecordAccessGrant triggers or policies.`,
        });
    }

    if (IsRLSHelperViewSourceEntity(targetEntity.Name) || RLS_PROTECTED_BOOTSTRAP_ENTITIES.has(targetEntity.Name)) {
        errors.push({
            FieldName: 'EntityID',
            Message: `${label}: Entity '${targetEntity.Name}' is a protected infrastructure/bootstrap entity and cannot carry EntityAccessPolicy rules.`,
        });
    }

    if (
        policy.PolicyKind === 'TeamJoin' &&
        (!policy.SourceEntityID || !IsValidUUID(policy.SourceEntityID))
    ) {
        errors.push({
            FieldName: 'SourceEntityID',
            Message: `${label}: PolicyKind 'TeamJoin' requires a valid SourceEntityID.`,
        });
    }

    const sourceEntity =
        policy.SourceEntityID && IsValidUUID(policy.SourceEntityID)
            ? findEntity(policy.SourceEntityID)
            : targetEntity;

    if (!sourceEntity) {
        errors.push({
            FieldName: 'SourceEntityID',
            Message: `${label}: SourceEntityID '${String(policy.SourceEntityID)}' does not resolve to a known entity in metadata.`,
        });
        return { Valid: false, Errors: errors, Resolved: null };
    }

    if (sourceEntity.VirtualEntity) {
        errors.push({
            FieldName: 'SourceEntityID',
            Message: `${label}: SourceEntity '${sourceEntity.Name}' is a VirtualEntity and cannot host projection triggers.`,
        });
    }

    if (IsRLSHelperViewSourceEntity(sourceEntity.Name) || RLS_PROTECTED_BOOTSTRAP_ENTITIES.has(sourceEntity.Name)) {
        errors.push({
            FieldName: 'SourceEntityID',
            Message: `${label}: SourceEntity '${sourceEntity.Name}' is a protected infrastructure/bootstrap entity and cannot source EntityAccessPolicy rules.`,
        });
    }

    const targetRecordFieldName = (policy.TargetRecordField ?? '').trim();
    const targetFieldLookupEntity = RECORD_ACCESS_TRIGGER_POLICY_KINDS.has(policy.PolicyKind)
        ? sourceEntity
        : targetEntity;

    const targetRecordFieldInfo = ResolvePhysicalEntityField(targetFieldLookupEntity, targetRecordFieldName);
    if (!targetRecordFieldInfo) {
        errors.push({
            FieldName: 'TargetRecordField',
            Message: `${label}: TargetRecordField '${targetRecordFieldName}' does not resolve to a physical non-virtual column on entity '${targetFieldLookupEntity.Name}'.`,
        });
    }

    const hasAnyGrantFlag =
        Boolean(policy.CanRead) || Boolean(policy.CanUpdate) || Boolean(policy.CanDelete) || Boolean(policy.CanShare);
    if (!hasAnyGrantFlag) {
        errors.push({
            FieldName: 'CanRead',
            Message: `${label}: at least one capability flag (CanRead, CanUpdate, CanDelete, CanShare) must be enabled.`,
        });
    }

    let principalIDFieldInfo: EntityFieldInfo | null = null;
    let visibilityFieldInfo: EntityFieldInfo | null = null;
    let visibilityTierMap: Readonly<Record<string, RecordAccessVisibilityTier>> | null = null;
    let parentEntityFieldInfo: EntityFieldInfo | null = null;
    let parentTargetEntity: EntityInfo | null = null;
    let isSameEntityContainment = false;

    const conditionEntity = policy.PolicyKind === 'ParentInherit' ? targetEntity : sourceEntity;
    const condResult = ValidateConditionRulesJSON(policy.ConditionRulesJSON, conditionEntity, label);
    if (!condResult.valid) {
        for (const msg of condResult.errors) {
            errors.push({ FieldName: 'ConditionRulesJSON', Message: msg });
        }
    }

    switch (policy.PolicyKind) {
        case 'Owner':
        case 'Company':
        case 'Organization':
        case 'TeamJoin': {
            if (
                policy.PolicyKind !== 'TeamJoin' &&
                policy.SourceEntityID &&
                IsValidUUID(policy.SourceEntityID) &&
                !UUIDsEqual(policy.SourceEntityID, targetEntity.ID)
            ) {
                errors.push({
                    FieldName: 'SourceEntityID',
                    Message: `${label}: PolicyKind '${policy.PolicyKind}' must source from its own entity '${targetEntity.Name}' (or omit SourceEntityID); use 'TeamJoin' for cross-entity source tables.`,
                });
            }

            if (!policy.PrincipalSourceType || !VALID_PRINCIPAL_SOURCE_TYPES.has(policy.PrincipalSourceType)) {
                errors.push({
                    FieldName: 'PrincipalSourceType',
                    Message: `${label}: PolicyKind '${policy.PolicyKind}' requires a valid PrincipalSourceType.`,
                });
            } else if (policy.PrincipalSourceType === 'Public') {
                if (policy.PrincipalIDField && policy.PrincipalIDField.trim().length > 0) {
                    errors.push({
                        FieldName: 'PrincipalIDField',
                        Message: `${label}: PrincipalSourceType 'Public' must leave PrincipalIDField empty (broadcast grants have PrincipalID IS NULL).`,
                    });
                }
            } else {
                const pIdFieldName = (policy.PrincipalIDField ?? '').trim();
                if (pIdFieldName.length === 0) {
                    errors.push({
                        FieldName: 'PrincipalIDField',
                        Message: `${label}: PrincipalIDField is required for PrincipalSourceType '${policy.PrincipalSourceType}'.`,
                    });
                } else {
                    principalIDFieldInfo = ResolvePhysicalEntityField(sourceEntity, pIdFieldName);
                    if (!principalIDFieldInfo) {
                        errors.push({
                            FieldName: 'PrincipalIDField',
                            Message: `${label}: PrincipalIDField '${pIdFieldName}' does not resolve to a physical non-virtual column on entity '${sourceEntity.Name}'.`,
                        });
                    } else if (!isUuidOrStringField(principalIDFieldInfo)) {
                        errors.push({
                            FieldName: 'PrincipalIDField',
                            Message: `${label}: PrincipalIDField '${principalIDFieldInfo.Name}' has type '${principalIDFieldInfo.Type}', which must be UUID or character string.`,
                        });
                    }
                }
            }

            if (policy.ParentEntityField && policy.ParentEntityField.trim().length > 0) {
                errors.push({
                    FieldName: 'ParentEntityField',
                    Message: `${label}: ParentEntityField applies only to PolicyKind 'ParentInherit'.`,
                });
            }

            const visResult = ValidateVisibilityTierMapJSON(
                policy.VisibilityTierMapJSON,
                policy.VisibilityField,
                policy.DefaultMaxVisibilityTier,
                sourceEntity,
                label
            );
            errors.push(...visResult.errors);
            visibilityFieldInfo = visResult.visibilityFieldInfo;
            visibilityTierMap = visResult.tierMap;
            break;
        }
        case 'ParentInherit': {
            if (policy.PrincipalIDField && policy.PrincipalIDField.trim().length > 0) {
                errors.push({
                    FieldName: 'PrincipalIDField',
                    Message: `${label}: PolicyKind 'ParentInherit' resolves principals from the parent record and must not specify PrincipalIDField.`,
                });
            }
            if (
                (policy.VisibilityField && policy.VisibilityField.trim().length > 0) ||
                (policy.VisibilityTierMapJSON && policy.VisibilityTierMapJSON.trim().length > 0)
            ) {
                errors.push({
                    FieldName: 'VisibilityField',
                    Message: `${label}: PolicyKind 'ParentInherit' inherits visibility tier semantics from the parent grant and must not specify VisibilityField or VisibilityTierMapJSON.`,
                });
            }

            const parentFieldName = (policy.ParentEntityField ?? '').trim();
            if (parentFieldName.length === 0) {
                errors.push({
                    FieldName: 'ParentEntityField',
                    Message: `${label}: PolicyKind 'ParentInherit' requires ParentEntityField.`,
                });
                break;
            }
            parentEntityFieldInfo = ResolvePhysicalEntityField(targetEntity, parentFieldName);
            if (!parentEntityFieldInfo) {
                errors.push({
                    FieldName: 'ParentEntityField',
                    Message: `${label}: ParentEntityField '${parentFieldName}' does not resolve to a physical non-virtual column on entity '${targetEntity.Name}'.`,
                });
                break;
            }
            if (!isUuidField(parentEntityFieldInfo)) {
                errors.push({
                    FieldName: 'ParentEntityField',
                    Message: `${label}: ParentEntityField '${parentEntityFieldInfo.Name}' must have UUID type (found '${parentEntityFieldInfo.Type}').`,
                });
            }

            if (parentEntityFieldInfo.RelatedEntityID) {
                parentTargetEntity = findEntity(parentEntityFieldInfo.RelatedEntityID);
                if (!parentTargetEntity) {
                    errors.push({
                        FieldName: 'ParentEntityField',
                        Message: `${label}: ParentEntityField '${parentEntityFieldInfo.Name}' references unknown RelatedEntityID '${parentEntityFieldInfo.RelatedEntityID}'.`,
                    });
                    break;
                }
                if (policy.SourceEntityID && !UUIDsEqual(policy.SourceEntityID, parentTargetEntity.ID)) {
                    errors.push({
                        FieldName: 'SourceEntityID',
                        Message: `${label}: SourceEntityID mismatches ParentEntityField '${parentEntityFieldInfo.Name}' RelatedEntity ('${parentTargetEntity.Name}').`,
                    });
                }
            } else if (policy.SourceEntityID) {
                parentTargetEntity = sourceEntity;
            } else {
                errors.push({
                    FieldName: 'ParentEntityField',
                    Message: `${label}: ParentEntityField '${parentEntityFieldInfo.Name}' must carry RelatedEntityID or pair with SourceEntityID.`,
                });
                break;
            }

            const parentPkFields = (parentTargetEntity.PrimaryKeys ?? []).filter((f) => !f.IsVirtual);
            if (parentPkFields.length !== 1 || !isUuidField(parentPkFields[0])) {
                errors.push({
                    FieldName: 'ParentEntityField',
                    Message: `${label}: ParentInherit target entity '${parentTargetEntity.Name}' must have a single UUID physical primary key column.`,
                });
            }

            isSameEntityContainment = UUIDsEqual(parentTargetEntity.ID, targetEntity.ID);
            if (isSameEntityContainment) {
                const hierCheck = ValidateEntityFieldHierarchyConfig(targetEntity, parentEntityFieldInfo);
                if (!hierCheck.Valid || !hierCheck.Resolved) {
                    errors.push({
                        FieldName: 'ParentEntityField',
                        Message: `${label}: same-entity ParentInherit on '${targetEntity.Name}.${parentEntityFieldInfo.Name}' requires a valid Hierarchy config (${hierCheck.Errors.join('; ')}).`,
                    });
                } else if (hierCheck.Resolved.Scope !== 'Containment') {
                    errors.push({
                        FieldName: 'ParentEntityField',
                        Message: `${label}: same-entity ParentInherit on '${targetEntity.Name}.${parentEntityFieldInfo.Name}' requires ClosureInheritanceScope = 'Containment' (found '${hierCheck.Resolved.Scope}').`,
                    });
                }
            }
            break;
        }
        case 'CustomProjector': {
            if (policy.VisibilityField || policy.VisibilityTierMapJSON) {
                const visResult = ValidateVisibilityTierMapJSON(
                    policy.VisibilityTierMapJSON,
                    policy.VisibilityField,
                    policy.DefaultMaxVisibilityTier,
                    sourceEntity,
                    label
                );
                errors.push(...visResult.errors);
                visibilityFieldInfo = visResult.visibilityFieldInfo;
                visibilityTierMap = visResult.tierMap;
            } else if (!Number.isInteger(policy.DefaultMaxVisibilityTier) || !VALID_VISIBILITY_TIERS.has(policy.DefaultMaxVisibilityTier)) {
                errors.push({
                    FieldName: 'DefaultMaxVisibilityTier',
                    Message: `${label}: DefaultMaxVisibilityTier must be an integer 0, 1, 2, or 3.`,
                });
            }
            break;
        }
        default: {
            const exhaustive: never = policy.PolicyKind;
            errors.push({
                FieldName: 'PolicyKind',
                Message: `${label}: invalid PolicyKind '${String(exhaustive)}'.`,
            });
        }
    }

    if (errors.length > 0 || !targetRecordFieldInfo) {
        return { Valid: false, Errors: errors, Resolved: null };
    }

    return {
        Valid: true,
        Errors: [],
        Resolved: {
            Policy: policy,
            TargetEntity: targetEntity,
            SourceEntity: sourceEntity,
            TargetRecordFieldInfo: targetRecordFieldInfo,
            PrincipalIDFieldInfo: principalIDFieldInfo,
            VisibilityFieldInfo: visibilityFieldInfo,
            VisibilityTierMap: visibilityTierMap,
            ParentEntityFieldInfo: parentEntityFieldInfo,
            ParentTargetEntity: parentTargetEntity,
            IsSameEntityContainment: isSameEntityContainment,
            ConditionRules: condResult.rules,
            SourceKind: MapPolicyKindToSourceKind(policy.PolicyKind),
        },
    };
}

/** Validates an entity field's `Configuration.Hierarchy` block for closure trigger compilation and backfill. */
export function ValidateEntityFieldHierarchyConfig(
    entity: EntityInfo,
    parentField: EntityFieldInfo,
    explicitConfig?: IEntityFieldHierarchyConfig | null
): HierarchyValidationOutcome {
    const errors: string[] = [];
    const hierConfig = explicitConfig ?? parentField.ConfigurationObject?.Hierarchy ?? null;
    const label = `${entity.Name}.${parentField.Name}`;

    if (entity.VirtualEntity) {
        errors.push(`${label}: VirtualEntity cannot maintain hierarchy closure triggers.`);
    }
    if (parentField.IsVirtual) {
        errors.push(`${label}: MaintainClosure parent column must be physical (!IsVirtual).`);
    }
    if (!hierConfig?.MaintainClosure) {
        errors.push(`${label}: Configuration.Hierarchy.MaintainClosure must be true.`);
    }

    const pkFields = (entity.PrimaryKeys ?? []).filter((f) => !f.IsVirtual);
    if (pkFields.length !== 1) {
        errors.push(`${label}: MaintainClosure requires a single physical primary key column (found ${pkFields.length}).`);
    }
    const [pkField] = pkFields;
    if (pkField && !isUuidField(pkField)) {
        errors.push(`${label}: MaintainClosure requires a UUID primary key column (found '${pkField.Name}: ${pkField.Type}').`);
    }
    if (pkField && parentField.Name.trim().toLowerCase() === pkField.Name.trim().toLowerCase()) {
        errors.push(`${label}: parent column '${parentField.Name}' cannot be the primary key column '${pkField.Name}' itself.`);
    }
    if (!isUuidField(parentField)) {
        errors.push(`${label}: parent column '${parentField.Name}' must have UUID type (found '${parentField.Type}').`);
    }
    if (parentField.RelatedEntityID && parentField.RelatedEntityID.trim().length > 0) {
        if (!IsValidUUID(parentField.RelatedEntityID) || !UUIDsEqual(parentField.RelatedEntityID, entity.ID)) {
            errors.push(
                `${label}: MaintainClosure self-referential parent column RelatedEntityID ('${parentField.RelatedEntityID}') must match entity '${entity.Name}' (${entity.ID}).`
            );
        }
    }

    const scopeRaw = hierConfig?.ClosureInheritanceScope ?? 'Default';
    if (!VALID_CLOSURE_SCOPES.has(scopeRaw)) {
        errors.push(`${label}: invalid ClosureInheritanceScope '${scopeRaw}'. Allowed: Default, Membership, Reporting, Containment.`);
    }

    const maxClosureDepth = hierConfig?.MaxClosureDepth ?? MAX_RECORD_ACCESS_CLOSURE_DEPTH;
    if (!Number.isInteger(maxClosureDepth) || maxClosureDepth < 1 || maxClosureDepth > MAX_RECORD_ACCESS_CLOSURE_DEPTH) {
        errors.push(
            `${label}: MaxClosureDepth must be an integer between 1 and ${MAX_RECORD_ACCESS_CLOSURE_DEPTH} (received ${String(maxClosureDepth)}).`
        );
    }

    const trackedColumns = new Set<string>([parentField.Name]);

    let inheritanceColField: EntityFieldInfo | null = null;
    if (hierConfig?.ClosureInheritanceColumn !== undefined && hierConfig.ClosureInheritanceColumn !== null) {
        const colName = hierConfig.ClosureInheritanceColumn.trim();
        if (colName.length === 0) {
            errors.push(`${label}: ClosureInheritanceColumn cannot be empty when specified.`);
        } else {
            inheritanceColField = ResolvePhysicalEntityField(entity, colName);
            if (!inheritanceColField) {
                errors.push(
                    `${label}: ClosureInheritanceColumn '${colName}' does not resolve to a physical non-virtual column on '${entity.Name}'.`
                );
            } else if (!isBooleanField(inheritanceColField)) {
                errors.push(
                    `${label}: ClosureInheritanceColumn '${inheritanceColField.Name}' must be a boolean/BIT column (found '${inheritanceColField.Type}').`
                );
            } else {
                trackedColumns.add(inheritanceColField.Name);
            }
        }
    }

    let inheritanceCondition: EntityAccessPolicyConditionRule | null = null;
    if (hierConfig?.ClosureInheritanceCondition !== undefined && hierConfig.ClosureInheritanceCondition !== null) {
        const condCheck = ValidateConditionRule(
            hierConfig.ClosureInheritanceCondition,
            entity,
            `${label}.ClosureInheritanceCondition`
        );
        if (!condCheck.valid || !condCheck.rule || !condCheck.resolvedField) {
            errors.push(...condCheck.errors);
        } else {
            inheritanceCondition = condCheck.rule;
            trackedColumns.add(condCheck.resolvedField.Name);
        }
    }

    if (errors.length > 0 || !pkField) {
        return { Valid: false, Errors: errors, Resolved: null };
    }

    return {
        Valid: true,
        Errors: [],
        Resolved: {
            Entity: entity,
            PrimaryKeyField: pkField,
            ParentField: parentField,
            Scope: scopeRaw as MJRecordHierarchyClosureEntity['InheritanceScope'],
            MaxClosureDepth: maxClosureDepth,
            InheritanceColumnField: inheritanceColField,
            InheritanceCondition: inheritanceCondition,
            TrackedColumns: [...trackedColumns],
        },
    };
}

/**
 * Compiles the boolean inheritance gate predicate (`TRUE` when a row participates in ancestor
 * edges beyond its `Depth = 0` self-row; `NULL` when no inheritance condition is configured).
 */
export function CompileClosureInheritancePredicateSql(
    config: Pick<ValidatedHierarchyClosureConfig, 'Entity' | 'InheritanceColumnField' | 'InheritanceCondition'>,
    platform: DatabasePlatform,
    rowAlias: string | null = null
): string | null {
    const safeAlias = FormatValidatedSqlAliasPrefix(rowAlias, platform, 'CompileClosureInheritancePredicateSql.rowAlias');
    const clauses: string[] = [];
    const dialect = GetDialect(platform);
    const isPg = platform === 'postgresql';

    if (config.InheritanceColumnField) {
        const qCol = dialect.Writer.QuoteIdentifier(config.InheritanceColumnField.Name);
        const colRef = safeAlias ? `${safeAlias}.${qCol}` : qCol;
        clauses.push(isPg ? `${colRef} IS TRUE` : `${colRef} = 1`);
    }

    if (config.InheritanceCondition) {
        clauses.push(CompileConditionRuleSql(config.InheritanceCondition, config.Entity, platform, safeAlias ? rowAlias : null));
    }

    if (clauses.length === 0) {
        return null;
    }
    return clauses.length === 1 ? clauses[0] : clauses.map((c) => `(${c})`).join(' AND ');
}

/**
 * Compiles `EffectiveParent(row)` for trigger delta & recursive backfill:
 * returns `row.<ParentCol>` only when `row.<ParentCol> IS NOT NULL` AND inheritance conditions hold,
 * otherwise `NULL`. Toggling a node's `Visibility` / `InheritsMembership` changes `EffectiveParent`
 * and triggers an atomic subtree cut or re-attachment of all descendants.
 */
export function CompileEffectiveParentSql(
    config: Pick<ValidatedHierarchyClosureConfig, 'Entity' | 'ParentField' | 'InheritanceColumnField' | 'InheritanceCondition'>,
    platform: DatabasePlatform,
    rowAlias: string
): string {
    const safeAlias = FormatValidatedSqlAliasPrefix(rowAlias, platform, 'CompileEffectiveParentSql.rowAlias');
    if (!safeAlias) {
        throw new Error('CompileEffectiveParentSql requires a non-empty rowAlias.');
    }
    const dialect = GetDialect(platform);
    const parentExpr = `${safeAlias}.${dialect.Writer.QuoteIdentifier(config.ParentField.Name)}`;
    const condExpr = CompileClosureInheritancePredicateSql(config, platform, rowAlias);
    if (!condExpr) {
        return parentExpr;
    }
    const nullUuid = platform === 'postgresql' ? 'NULL::uuid' : 'CAST(NULL AS UNIQUEIDENTIFIER)';
    return `CASE WHEN ${parentExpr} IS NOT NULL AND (${condExpr}) THEN ${parentExpr} ELSE ${nullUuid} END`;
}

/**
 * Detects cyclic cross-entity `ParentInherit` graphs (e.g. `Entity A -> Entity B -> Entity A`).
 * Self-referential `Containment` policies (`Entity A -> Entity A`) are allowed and ignored here.
 */
export function DetectCrossEntityParentInheritCycles(
    validatedPolicies: readonly ValidatedEntityAccessPolicy[]
): string[] {
    const adj = new Map<string, Set<string>>();
    const nameById = new Map<string, string>();

    for (const vp of validatedPolicies) {
        if (vp.Policy.IsActive === false || vp.Policy.PolicyKind !== 'ParentInherit' || vp.IsSameEntityContainment) {
            continue;
        }
        if (!vp.ParentTargetEntity?.ID || !vp.TargetEntity.ID) {
            continue;
        }
        const fromId = vp.TargetEntity.ID.trim().toLowerCase();
        const toId = vp.ParentTargetEntity.ID.trim().toLowerCase();
        nameById.set(fromId, vp.TargetEntity.Name);
        nameById.set(toId, vp.ParentTargetEntity.Name);
        let edges = adj.get(fromId);
        if (!edges) {
            edges = new Set<string>();
            adj.set(fromId, edges);
        }
        edges.add(toId);
    }

    const color = new Map<string, 'gray' | 'black'>();
    const stack: string[] = [];
    const errors: string[] = [];
    const reportedCycles = new Set<string>();

    const dfs = (node: string): void => {
        color.set(node, 'gray');
        stack.push(node);
        const neighbors = [...(adj.get(node) ?? [])].sort();
        for (const nxt of neighbors) {
            const nxtColor = color.get(nxt);
            if (nxtColor === 'gray') {
                const startIdx = stack.indexOf(nxt);
                const cycleIds = [...stack.slice(startIdx), nxt];
                const cycleKey = cycleIds.slice(0, -1).sort().join('|');
                if (!reportedCycles.has(cycleKey)) {
                    reportedCycles.add(cycleKey);
                    const cycleNames = cycleIds.map((id) => nameById.get(id) ?? id).join(' -> ');
                    errors.push(`Cyclic cross-entity ParentInherit dependency detected: ${cycleNames}.`);
                }
            } else if (!nxtColor && adj.has(nxt)) {
                dfs(nxt);
            }
        }
        stack.pop();
        color.set(node, 'black');
    };

    for (const node of [...adj.keys()].sort()) {
        if (!color.has(node)) {
            dfs(node);
        }
    }

    return errors;
}
