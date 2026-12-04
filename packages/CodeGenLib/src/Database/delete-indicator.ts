import {
    DatabaseProviderBase,
    EntityFieldInfo,
    EntityFieldTSType,
    EntityInfo,
    LogStatus,
    UserInfo,
} from '@memberjunction/core';
import type { SQLDialect } from '@memberjunction/sql-dialect';

export interface DeleteIndicatorValidationResult {
    Valid: boolean;
    HasIndicator: boolean;
    Field?: EntityFieldInfo;
    ErrorMessage?: string;
}

export interface ReconcileDeleteIndicatorOptions {
    /** Optional single entity name to reconcile. When omitted, reconciles all Soft entities with an indicator. */
    EntityName?: string;
    /** When `true`, repairs drift in both directions (indicator wins). Defaults to `false` (report-only). */
    Repair?: boolean;
    /** Optional acting user for ExecuteSQL auditing. */
    ContextUser?: UserInfo;
}

export interface ReconcileDeleteIndicatorReport {
    EntityName: string;
    IndicatorFieldName: string;
    /** Rows where the indicator says deleted but `__mj_DeletedAt` is NULL. */
    FlaggedButLiveCount: number;
    /** Rows where the indicator says live but `__mj_DeletedAt` is NOT NULL. */
    LiveButDeletedCount: number;
    /** Whether repair statements were executed. */
    Repaired: boolean;
}

const SUPPORTED_BOOL_SQL_TYPES = new Set(['bit', 'boolean', 'bool']);
const SUPPORTED_NUMERIC_SQL_TYPES = new Set([
    'tinyint',
    'smallint',
    'int',
    'integer',
    'bigint',
    'decimal',
    'numeric',
]);
const SUPPORTED_STRING_SQL_TYPES = new Set([
    'char',
    'nchar',
    'varchar',
    'nvarchar',
    'character',
    'character varying',
    'text',
]);

function normalizeSqlBaseType(rawType: string | null | undefined): string {
    if (!rawType) return '';
    return rawType.trim().toLowerCase().replace(/\(.*\)$/, '').trim();
}

export function IsBooleanIndicatorField(field: EntityFieldInfo): boolean {
    const base = normalizeSqlBaseType(field.Type);
    return SUPPORTED_BOOL_SQL_TYPES.has(base) || field.TSType === EntityFieldTSType.Boolean;
}

export function IsNumericIndicatorField(field: EntityFieldInfo): boolean {
    const base = normalizeSqlBaseType(field.Type);
    return SUPPORTED_NUMERIC_SQL_TYPES.has(base) || field.TSType === EntityFieldTSType.Number;
}

export function IsStringIndicatorField(field: EntityFieldInfo): boolean {
    const base = normalizeSqlBaseType(field.Type);
    return SUPPORTED_STRING_SQL_TYPES.has(base) || (field.TSType === EntityFieldTSType.String && !base);
}

/**
 * Validates an entity's delete-indicator metadata configuration (#6805 V1–V4).
 *
 * Refuses when:
 * - V1: Entity is not `DeleteType = 'Soft'`
 * - V2: Entity has `CascadeDeletes = true`
 * - V3: Field is missing, virtual/computed/auto-increment, inherited from an IS-A parent
 *       (not a physical column on this entity's own base table), or an unsupported SQL type
 * - V4: Field is string or numeric with no `DeleteIndicatorDeletedValue`
 */
export function ValidateDeleteIndicator(entity: EntityInfo): DeleteIndicatorValidationResult {
    const hasAnyIndicatorCol = Boolean(
        entity.DeleteIndicatorFieldID ||
            entity.DeleteIndicatorDeletedValue !== null && entity.DeleteIndicatorDeletedValue !== undefined ||
            entity.DeleteIndicatorLiveValue !== null && entity.DeleteIndicatorLiveValue !== undefined
    );
    if (!hasAnyIndicatorCol) {
        return { Valid: true, HasIndicator: false };
    }

    if (entity.DeleteType !== 'Soft') {
        return {
            Valid: false,
            HasIndicator: true,
            ErrorMessage: `Entity '${entity.Name}': DeleteIndicatorFieldID is only allowed when DeleteType = 'Soft' (current DeleteType = '${entity.DeleteType}').`,
        };
    }

    if (!entity.DeleteIndicatorFieldID) {
        return {
            Valid: false,
            HasIndicator: true,
            ErrorMessage: `Entity '${entity.Name}': DeleteIndicatorDeletedValue / DeleteIndicatorLiveValue cannot be set without DeleteIndicatorFieldID.`,
        };
    }

    if (entity.CascadeDeletes) {
        return {
            Valid: false,
            HasIndicator: true,
            ErrorMessage: `Entity '${entity.Name}': DeleteIndicatorFieldID cannot be used when CascadeDeletes is enabled (trigger-path deletes do not cascade).`,
        };
    }

    const field = entity.DeleteIndicatorField;
    if (!field) {
        return {
            Valid: false,
            HasIndicator: true,
            ErrorMessage: `Entity '${entity.Name}': DeleteIndicatorFieldID '${entity.DeleteIndicatorFieldID}' was not found in entity fields.`,
        };
    }

    if (field.IsVirtual || field.AutoIncrement || field.IsPrimaryKey || field.IsSpecialDateField) {
        return {
            Valid: false,
            HasIndicator: true,
            Field: field,
            ErrorMessage: `Entity '${entity.Name}': Delete indicator field '${field.Name}' must be a physical, non-computed, non-key column on '${entity.BaseTable}'.`,
        };
    }

    // Must be a physical column on this entity's own table, not inherited from an IS-A parent
    if (entity.IsChildType && entity.ParentChain.length > 0) {
        const fieldNameLower = field.Name.trim().toLowerCase();
        const inherited = entity.ParentChain.some(parent =>
            parent.Fields?.some(pf => !pf.IsVirtual && pf.Name.trim().toLowerCase() === fieldNameLower)
        );
        if (inherited) {
            return {
                Valid: false,
                HasIndicator: true,
                Field: field,
                ErrorMessage: `Entity '${entity.Name}': Delete indicator field '${field.Name}' is inherited from an IS-A parent; the indicator must be a physical column on '${entity.BaseTable}'.`,
            };
        }
    }

    const baseType = normalizeSqlBaseType(field.Type);
    const isBool = SUPPORTED_BOOL_SQL_TYPES.has(baseType);
    const isNum = SUPPORTED_NUMERIC_SQL_TYPES.has(baseType);
    const isStr = SUPPORTED_STRING_SQL_TYPES.has(baseType);
    if (!isBool && !isNum && !isStr) {
        return {
            Valid: false,
            HasIndicator: true,
            Field: field,
            ErrorMessage: `Entity '${entity.Name}': Delete indicator field '${field.Name}' has unsupported SQL type '${field.Type}'. Supported types are bit/boolean, integer/numeric, and char/varchar/nvarchar/text.`,
        };
    }

    const deletedVal = entity.DeleteIndicatorDeletedValue;
    if (!isBool && (deletedVal === null || deletedVal === undefined || deletedVal.trim() === '')) {
        return {
            Valid: false,
            HasIndicator: true,
            Field: field,
            ErrorMessage: `Entity '${entity.Name}': DeleteIndicatorDeletedValue is required for non-boolean delete indicator field '${field.Name}' (type '${field.Type}').`,
        };
    }

    if (isNum) {
        if (!Number.isFinite(Number(deletedVal))) {
            return {
                Valid: false,
                HasIndicator: true,
                Field: field,
                ErrorMessage: `Entity '${entity.Name}': DeleteIndicatorDeletedValue '${deletedVal}' is not a valid number for numeric field '${field.Name}'.`,
            };
        }
        if (
            entity.DeleteIndicatorLiveValue !== null &&
            entity.DeleteIndicatorLiveValue !== undefined &&
            !Number.isFinite(Number(entity.DeleteIndicatorLiveValue))
        ) {
            return {
                Valid: false,
                HasIndicator: true,
                Field: field,
                ErrorMessage: `Entity '${entity.Name}': DeleteIndicatorLiveValue '${entity.DeleteIndicatorLiveValue}' is not a valid number for numeric field '${field.Name}'.`,
            };
        }
    }

    return { Valid: true, HasIndicator: true, Field: field };
}

/**
 * Formats the SQL literal for an entity's delete indicator `deleted` or `live` value.
 */
export function FormatDeleteIndicatorLiteral(
    field: EntityFieldInfo,
    rawValue: string | null | undefined,
    kind: 'deleted' | 'live',
    dialect: SQLDialect
): string {
    const isBool = IsBooleanIndicatorField(field);
    const isNum = !isBool && IsNumericIndicatorField(field);

    if (rawValue === null || rawValue === undefined) {
        if (isBool) {
            if (kind === 'deleted') {
                return dialect.BooleanLiteral(true);
            }
            return field.AllowsNull ? dialect.NullLiteral : dialect.BooleanLiteral(false);
        }
        return dialect.NullLiteral;
    }

    if (isBool) {
        const truthy = rawValue.trim().toLowerCase() === 'true' || rawValue.trim() === '1';
        return dialect.BooleanLiteral(truthy);
    }

    if (isNum) {
        return String(Number(rawValue));
    }

    return dialect.QuoteStringLiteral(rawValue);
}

/**
 * Builds the SQL backfill statements (count + idempotent UPDATE) for an entity with a
 * valid delete indicator (#6805 B1–B2). Returns `null` when no indicator is configured.
 */
export function BuildDeleteIndicatorBackfillSQL(
    entity: EntityInfo,
    dialect: SQLDialect
): { countSQL: string; updateSQL: string } | null {
    const validation = ValidateDeleteIndicator(entity);
    if (!validation.HasIndicator) return null;
    if (!validation.Valid || !validation.Field) {
        throw new Error(validation.ErrorMessage);
    }

    const field = validation.Field;
    const deletedLit = FormatDeleteIndicatorLiteral(field, entity.DeleteIndicatorDeletedValue, 'deleted', dialect);
    const tableRef = dialect.QuoteSchema(entity.SchemaName, entity.BaseTable);
    const indCol = dialect.QuoteIdentifier(field.Name);
    const delCol = dialect.QuoteIdentifier(EntityInfo.DeletedAtFieldName);
    const utcNow = dialect.CurrentTimestampUTC();
    const countAlias = dialect.QuoteIdentifier('Count');

    const where = `${indCol} = ${deletedLit} AND ${delCol} IS NULL`;
    return {
        countSQL: `SELECT COUNT(*) AS ${countAlias} FROM ${tableRef} WHERE ${where}`,
        updateSQL: `UPDATE ${tableRef} SET ${delCol} = ${utcNow} WHERE ${where}`,
    };
}

/**
 * Reconciles drift between a delete indicator column and `__mj_DeletedAt` across one or all
 * `Soft` entities with an indicator configured (#6805 R1–R2). The indicator wins in both
 * directions. Runs in report-only mode by default; pass `{ Repair: true }` to repair drift.
 */
export async function ReconcileDeleteIndicator(
    provider: DatabaseProviderBase,
    options: ReconcileDeleteIndicatorOptions = {}
): Promise<ReconcileDeleteIndicatorReport[]> {
    const dialect = provider.Dialect;
    const utcNow = dialect.CurrentTimestampUTC();
    const countAlias = dialect.QuoteIdentifier('Count');
    const delCol = dialect.QuoteIdentifier(EntityInfo.DeletedAtFieldName);

    const targets = provider.Entities.filter(e => {
        if (!e.DeleteIndicatorFieldID) return false;
        if (options.EntityName) {
            return e.Name.trim().toLowerCase() === options.EntityName.trim().toLowerCase();
        }
        return true;
    });

    const reports: ReconcileDeleteIndicatorReport[] = [];
    for (const entity of targets) {
        const validation = ValidateDeleteIndicator(entity);
        if (!validation.Valid || !validation.Field) {
            throw new Error(validation.ErrorMessage);
        }

        const field = validation.Field;
        const tableRef = dialect.QuoteSchema(entity.SchemaName, entity.BaseTable);
        const indCol = dialect.QuoteIdentifier(field.Name);
        const deletedLit = FormatDeleteIndicatorLiteral(field, entity.DeleteIndicatorDeletedValue, 'deleted', dialect);

        const flaggedButLiveWhere = `${indCol} = ${deletedLit} AND ${delCol} IS NULL`;
        const liveButDeletedWhere = `(${indCol} IS NULL OR ${indCol} <> ${deletedLit}) AND ${delCol} IS NOT NULL`;

        const flaggedRows = await provider.ExecuteSQL<Record<string, unknown>>(
            `SELECT COUNT(*) AS ${countAlias} FROM ${tableRef} WHERE ${flaggedButLiveWhere}`,
            undefined,
            undefined,
            options.ContextUser
        );
        const liveRows = await provider.ExecuteSQL<Record<string, unknown>>(
            `SELECT COUNT(*) AS ${countAlias} FROM ${tableRef} WHERE ${liveButDeletedWhere}`,
            undefined,
            undefined,
            options.ContextUser
        );

        const flaggedButLiveCount = Number(flaggedRows?.[0]?.Count ?? flaggedRows?.[0]?.count ?? 0);
        const liveButDeletedCount = Number(liveRows?.[0]?.Count ?? liveRows?.[0]?.count ?? 0);

        if (options.Repair === true) {
            if (flaggedButLiveCount > 0) {
                await provider.ExecuteSQL(
                    `UPDATE ${tableRef} SET ${delCol} = ${utcNow} WHERE ${flaggedButLiveWhere}`,
                    undefined,
                    undefined,
                    options.ContextUser
                );
            }
            if (liveButDeletedCount > 0) {
                await provider.ExecuteSQL(
                    `UPDATE ${tableRef} SET ${delCol} = NULL WHERE ${liveButDeletedWhere}`,
                    undefined,
                    undefined,
                    options.ContextUser
                );
            }
            LogStatus(
                `[ReconcileDeleteIndicator] Repaired '${entity.Name}' (${field.Name}): stamped ${flaggedButLiveCount}, cleared ${liveButDeletedCount}.`
            );
        }

        reports.push({
            EntityName: entity.Name,
            IndicatorFieldName: field.Name,
            FlaggedButLiveCount: flaggedButLiveCount,
            LiveButDeletedCount: liveButDeletedCount,
            Repaired: options.Repair === true,
        });
    }

    return reports;
}
