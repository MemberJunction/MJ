import {
    BaseEntity,
    CompositeKey,
    EntityFieldInfo,
    EntityInfo,
    EntityTransactionScope,
    IMetadataProvider,
    LogError,
    RunInEntityTransaction,
    RunView,
    RunViewParams,
    UserInfo,
} from '@memberjunction/core';
import { EscapeSQLString } from '@memberjunction/global';
import type { SyncTransactionRunner } from './apollo-sync.types.js';

const SAFE_SQL_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SAFE_NUMERIC_STRING = /^-?\d+(?:\.\d+)?$/;

/** Resolves an entity's metadata or throws a clear error when missing. */
export function RequireEntityInfo(md: IMetadataProvider, entityName: string): EntityInfo {
    const info = md.EntityByName(entityName);
    if (!info) {
        throw new Error(`Entity '${entityName}' was not found`);
    }
    return info;
}

/**
 * Validates that `fieldName` exists on `entityName` in provider metadata and uses a safe identifier
 * spelling for SQL bracket quoting across SQL Server and PostgreSQL.
 */
export function ValidateMappedField(
    md: IMetadataProvider,
    entityName: string,
    fieldName: string,
): EntityFieldInfo {
    const info = RequireEntityInfo(md, entityName);
    const field = info.Fields.find((f) => f.Name.toLowerCase() === fieldName.toLowerCase());
    if (!field) {
        throw new Error(`Field '${fieldName}' was not found on entity '${entityName}'`);
    }
    if (!SAFE_SQL_IDENTIFIER.test(field.Name)) {
        throw new Error(
            `Field '${field.Name}' on entity '${entityName}' is not a valid SQL identifier for dynamic filter predicates`,
        );
    }
    return field;
}

/** Formats a typed SQL literal validated against the column's metadata. */
function formatValidatedLiteral(field: EntityFieldInfo, value: unknown): string {
    if (field.NeedsQuotes) {
        return `'${EscapeSQLString(String(value))}'`;
    }
    if (typeof value === 'boolean') {
        return value ? '1' : '0';
    }
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) {
            throw new Error(`Invalid non-finite numeric value for field '${field.Name}'`);
        }
        return String(value);
    }
    if (typeof value === 'string' && SAFE_NUMERIC_STRING.test(value.trim())) {
        return value.trim();
    }
    throw new Error(`Invalid unquoted value '${String(value)}' for non-string field '${field.Name}'`);
}

/**
 * Builds `[field] <op> <literal>` validating the column against entity metadata and safely quoting
 * or validating numeric/boolean literals per column type.
 */
export function BuildFieldPredicate(
    md: IMetadataProvider,
    entityName: string,
    fieldName: string,
    value: unknown,
    op: '=' | '<>' = '=',
): string {
    const field = ValidateMappedField(md, entityName, fieldName);
    return `[${field.Name}] ${op} ${formatValidatedLiteral(field, value)}`;
}

/** Builds `[field] IN (...)` for single-column key lookups with metadata validation and typed literals. */
export function BuildInPredicate(
    md: IMetadataProvider,
    entityName: string,
    fieldName: string,
    values: ReadonlyArray<string | number>,
): string {
    if (values.length === 0) {
        throw new Error(`BuildInPredicate requires at least one value for '${entityName}.${fieldName}'`);
    }
    const field = ValidateMappedField(md, entityName, fieldName);
    const literals = values.map((v) => formatValidatedLiteral(field, v));
    return `[${field.Name}] IN (${literals.join(', ')})`;
}

/** Builds `LTRIM(RTRIM([field])) IN (...)` for whitespace-tolerant batch string identifier lookups. */
export function BuildTrimmedInPredicate(
    md: IMetadataProvider,
    entityName: string,
    fieldName: string,
    values: ReadonlyArray<string>,
): string {
    if (values.length === 0) {
        throw new Error(`BuildTrimmedInPredicate requires at least one value for '${entityName}.${fieldName}'`);
    }
    const field = ValidateMappedField(md, entityName, fieldName);
    const literals = values.map((v) => `'${EscapeSQLString(v.trim())}'`);
    return `LTRIM(RTRIM([${field.Name}])) IN (${literals.join(', ')})`;
}

/**
 * Executes an uncapped `RunView` for identity/decision reads and fails closed if the query fails
 * or returns a truncated subset (`TotalRowCount > Results.length`).
 */
export async function RunCompleteView<T extends Record<string, unknown> = Record<string, unknown>>(
    md: IMetadataProvider,
    params: RunViewParams,
    user: UserInfo,
): Promise<T[]> {
    const rv = RunView.FromMetadataProvider(md);
    const result = await rv.RunView<T>(
        {
            ...params,
            IgnoreMaxRows: true,
            ResultType: 'simple',
        },
        user,
    );
    if (!result.Success) {
        throw new Error(`Error querying '${params.EntityName}': ${result.ErrorMessage}`);
    }
    if (typeof result.TotalRowCount === 'number' && result.TotalRowCount > result.Results.length) {
        throw new Error(
            `Truncated query on '${params.EntityName}': received ${result.Results.length} of ${result.TotalRowCount} rows; refusing to make an identity decision from incomplete data`,
        );
    }
    return result.Results;
}

/**
 * Batches multiple independent uncapped read queries into one `RunViews` call (when supported by
 * the provider's `RunView`), falling back to `Promise.all` of {@link RunCompleteView} otherwise.
 */
export async function RunCompleteViews(
    md: IMetadataProvider,
    queries: RunViewParams[],
    user: UserInfo,
): Promise<Record<string, unknown>[][]> {
    if (queries.length === 0) return [];
    const rv = RunView.FromMetadataProvider(md) as RunView & {
        RunViews?: (params: RunViewParams[], contextUser?: UserInfo) => Promise<Array<{ Success: boolean; ErrorMessage?: string; Results: Record<string, unknown>[]; TotalRowCount?: number }>>;
    };
    const normalized = queries.map((q) => ({ ...q, IgnoreMaxRows: true, ResultType: 'simple' as const }));

    if (typeof rv.RunViews === 'function') {
        const results = await rv.RunViews(normalized, user);
        return results.map((res, idx) => {
            const entityName = normalized[idx].EntityName;
            if (!res.Success) {
                throw new Error(`Error querying '${entityName}': ${res.ErrorMessage ?? 'unknown error'}`);
            }
            if (typeof res.TotalRowCount === 'number' && res.TotalRowCount > res.Results.length) {
                throw new Error(
                    `Truncated query on '${entityName}': received ${res.Results.length} of ${res.TotalRowCount} rows; refusing to make an identity decision from incomplete data`,
                );
            }
            return res.Results;
        });
    }

    return Promise.all(normalized.map((q) => RunCompleteView(md, q, user)));
}

/** Extracts the single-column primary key name from entity metadata, throwing on composite PKs. */
export function SinglePrimaryKeyName(info: EntityInfo, context: string): string {
    if (info.PrimaryKeys.length !== 1) {
        throw new Error(`${context}: entity '${info.Name}' has a composite primary key, which a single foreign key column cannot reference`);
    }
    return info.FirstPrimaryKey.Name; // first-pk-ok: single-column PK verified above for FK reference
}

/** Truncates a string to the column's declared length when positive; returns value unchanged otherwise. */
export function TruncateToColumnLength(entity: EntityInfo, fieldName: string, value: string): string {
    const length = entity.Fields.find((f) => f.Name.toLowerCase() === fieldName.toLowerCase())?.Length ?? 0;
    return length > 0 && value.length > length ? value.slice(0, length) : value;
}

/** Parses an ISO / date-like string or Date into a Date, returning null if invalid. */
export function ParseOptionalDate(value: unknown): Date | null {
    if (value instanceof Date) {
        return Number.isNaN(value.getTime()) ? null : value;
    }
    if (typeof value === 'string' && value.trim().length > 0) {
        const parsed = new Date(value);
        return Number.isNaN(parsed.getTime()) ? null : parsed;
    }
    return null;
}

/** Extracts a non-empty trimmed string or null. */
export function NonEmptyString(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

/** Sets an entity field when the mapping specifies a field name and value is defined. */
export function SetFieldIfMapped(entity: BaseEntity, fieldName: string | undefined, value: unknown): void {
    if (fieldName && value !== undefined) {
        entity.Set(fieldName, value);
    }
}

/** Saves an entity and logs its complete error message on failure. */
export async function SaveEntityOrLog(entity: BaseEntity, description: string): Promise<boolean> {
    const saved = await entity.Save();
    if (!saved) {
        LogError(`Error saving ${description}: ${entity.LatestResult?.CompleteMessage ?? 'no details'}`);
    }
    return saved;
}

/** Loads an existing single-PK entity record by its key value. */
export async function LoadEntityBySingleKey(
    md: IMetadataProvider,
    entityName: string,
    keyValue: string | number,
    user: Parameters<IMetadataProvider['GetEntityObject']>[2],
): Promise<BaseEntity> {
    const info = RequireEntityInfo(md, entityName);
    const pkName = SinglePrimaryKeyName(info, `LoadEntityBySingleKey(${entityName})`);
    const key = CompositeKey.FromEntityRecord(info, { [pkName]: keyValue });
    return md.GetEntityObject<BaseEntity>(entityName, key, user);
}

interface TransactionCapableProvider {
    SupportsEntityTransactions?: boolean;
    BeginEntityTransaction?(): Promise<EntityTransactionScope>;
}

/**
 * Default transaction runner delegating to MJ Core's {@link RunInEntityTransaction}.
 *
 * Strictly requires transactional provider support by default (`requireTransaction = true`) so
 * multi-write employer moves fail loudly BEFORE mutating any record on non-transactional providers.
 */
export function DefaultTransactionRunner(
    md: IMetadataProvider,
    requireTransaction = true,
): SyncTransactionRunner {
    const provider: TransactionCapableProvider = md as TransactionCapableProvider;
    return <T>(work: () => Promise<T>): Promise<T> => {
        if (requireTransaction) {
            const canTransact =
                provider?.SupportsEntityTransactions === true &&
                typeof provider.BeginEntityTransaction === 'function';
            if (!canTransact) {
                throw new Error(
                    'ApolloPersonSyncEngine requires a transactional metadata provider (SupportsEntityTransactions + BeginEntityTransaction) to guarantee atomic writes',
                );
            }
        }
        return RunInEntityTransaction(provider, work);
    };
}
