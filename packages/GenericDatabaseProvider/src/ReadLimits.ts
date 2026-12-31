import { AsyncLocalStorage } from 'node:async_hooks';
import {
    BaseEntity, LimitsConfigResolver, MarkClientSafeRefusal, ResolvePublicOperationError, ServerOperationScopeManager,
    type ReadLimitPolicy, type RunQueryParams, type RunQueryResult, type RunViewParams,
    type RunViewResult, type UserInfo,
} from '@memberjunction/core';
import { IsSystemUser } from './systemUser.js';

export type ReadLimitKind = 'view_rows' | 'query_rows' | 'result_bytes' | 'batch_items' | 'batch_bytes';

function formatBytesLimit(bytes: number | undefined): string {
    if (!bytes || !Number.isFinite(bytes)) return 'configured';
    const mib = 1024 * 1024;
    if (bytes >= mib && bytes % mib === 0) {
        return `${bytes / mib} MiB`;
    }
    return `${bytes.toLocaleString('en-US')} bytes`;
}

function buildReadLimitMessage(kind: ReadLimitKind, limit?: number): string {
    // A limit of 0 means "no limit", so it is never printed as the number that was exceeded.
    const formatted = limit != null && Number.isFinite(limit) && limit > 0 ? limit.toLocaleString('en-US') : 'configured';
    switch (kind) {
        case 'view_rows':
            return `Read limit exceeded: view result exceeded the ${formatted}-row limit (MaxViewRows). Request a smaller page.`;
        case 'query_rows':
            return `Read limit exceeded: query result exceeded the ${formatted}-row limit (MaxQueryRows). Request a smaller page.`;
        case 'result_bytes':
            return `Read limit exceeded: response exceeded the ${formatBytesLimit(limit)} single-result byte limit (MaxResultBytes). Request fewer columns or a smaller page.`;
        case 'batch_items':
            return `Read limit exceeded: batch exceeded the ${formatted}-item limit (MaxBatchItems). Split the request into smaller batches.`;
        case 'batch_bytes':
            return `Read limit exceeded: batch exceeded the ${formatBytesLimit(limit)} aggregate byte limit (MaxBatchBytes). Request fewer columns or split the batch.`;
    }
}

export class ReadLimitError extends Error {
    public readonly Code = 'RESOURCE_LIMIT_EXCEEDED';
    public readonly Kind: ReadLimitKind;
    public readonly Limit?: number;

    public constructor(kind: ReadLimitKind = 'view_rows', limit?: number) {
        super(buildReadLimitMessage(kind, limit));
        this.name = 'ReadLimitError';
        this.Kind = kind;
        this.Limit = limit;
        MarkClientSafeRefusal(this);
    }
}

const requestBudget = new AsyncLocalStorage<ReadLimits>();
const internalQueryFailureMessages = new WeakMap<RunQueryResult, string>();

/**
 * Returns the original provider error message captured for a failed {@link RunQueryResult}
 * inside this server process. Kept off the enumerable result object so transport serialization
 * never exposes raw SQL or database diagnostics to clients, while in-process server callers
 * (such as ad-hoc query actions) can still classify timeouts, permission errors, and SQL typos.
 */
export function GetInternalQueryFailureMessage(result: RunQueryResult | null | undefined): string | undefined {
    return result ? internalQueryFailureMessages.get(result) : undefined;
}

export function RunWithReadLimitsBudget<T>(work: () => T, policy?: ReadLimitPolicy | ReadLimits): T {
    return requestBudget.run(policy instanceof ReadLimits ? policy : new ReadLimits(policy), work);
}

/**
 * Returns the active client-request read budget when inside {@link RunWithReadLimitsBudget},
 * or {@link ReadLimits.Unbounded} for internal server reads outside a client read root.
 */
export function GetOrCreateReadLimits(): ReadLimits {
    const budget = requestBudget.getStore();
    return budget?.IsActive ? budget : ReadLimits.Unbounded;
}

/**
 * Returns the active client-request read budget when inside {@link RunWithReadLimitsBudget},
 * or a fresh enforced {@link ReadLimits} for standalone client-boundary guards (such as
 * ad-hoc SQL execution and resolver batch preflight checks).
 */
export function GetEnforcedReadLimits(): ReadLimits {
    const budget = requestBudget.getStore();
    return budget?.IsActive ? budget : new ReadLimits();
}

/** One budget per request. The provider also checks the final shape on cache hits and hook replacements. */
export class ReadLimits {
    // Preserve the historical seek-page size when neither the entity nor the caller sets a page size.
    private static readonly defaultKeysetPageRows = 1_000;
    /** Shared unenforced instance used for internal server reads outside a client read boundary. */
    public static readonly Unbounded = new ReadLimits(undefined, false);
    private batchBytes = 0;
    private batchItems = 0;
    private active = true;

    public get IsActive(): boolean {
        return this.active;
    }

    public get IsEnforced(): boolean {
        return this.enforced;
    }

    /** Detached callbacks may retain the async context long after the response. */
    public Close(): void {
        this.active = false;
    }

    public ChargeBatchItems(count: number): void {
        if (!this.enforced || ServerOperationScopeManager.Instance.IsUnboundedServerRead()) return;
        this.AssertBatchSize(count);
        this.batchItems += count;
    }

    public constructor(
        public readonly Policy: ReadLimitPolicy = LimitsConfigResolver.Instance.ReadPolicy,
        private readonly enforced = true,
    ) {}

    /**
     * The ceiling a configured read limit stands for: `0` turns the limit off (`Infinity`), any
     * other value is the limit itself.
     */
    public static EffectiveLimit(configured: number): number {
        return configured === 0 ? Infinity : configured;
    }

    private effectiveLimit(configured: number): number {
        return ReadLimits.EffectiveLimit(configured);
    }

    public AssertBatchSize(size: number): void {
        if (!this.enforced) return;
        const ceiling = this.effectiveLimit(this.Policy.MaxBatchItems);
        if (!Number.isSafeInteger(size) || size < 0 || this.batchItems + size > ceiling) {
            throw new ReadLimitError('batch_items', this.Policy.MaxBatchItems);
        }
    }

    /** Only the explicitly supplied system principal, internal server reads outside a client budget, or trusted unbounded-read scopes may lift the external row ceiling. */
    public ViewRows(params: RunViewParams, user?: UserInfo, entityMax?: number): number {
        if (!this.enforced || IsSystemUser(user) || ServerOperationScopeManager.Instance.IsUnboundedServerRead()) {
            if (params.IgnoreMaxRows === true) return Infinity;
            if (params.MaxRows != null && params.MaxRows > 0) {
                if (!Number.isSafeInteger(params.MaxRows)) throw new ReadLimitError('view_rows', this.Policy.MaxViewRows);
                return params.MaxRows;
            }
            if (entityMax && entityMax > 0) return entityMax;
            if (params.AfterKey) {
                return ReadLimits.defaultKeysetPageRows;
            }
            return Infinity;
        }
        const ceiling = this.effectiveLimit(this.Policy.MaxViewRows);
        if (params.MaxRows != null && (params.MaxRows > 0 || Number.isNaN(params.MaxRows))) {
            return this.requestedRows(params.MaxRows, ceiling, 'view_rows', this.Policy.MaxViewRows);
        }
        if (params.IgnoreMaxRows === true) return ceiling;
        return entityMax && entityMax > 0
            ? Math.min(entityMax, ceiling)
            : (params.AfterKey ? Math.min(ReadLimits.defaultKeysetPageRows, ceiling) : ceiling);
    }

    /**
     * Resolves the row ceiling for a query execution.
     * Saved queries (`isSavedQuery === true`) use `MaxViewRows` (100,000 default);
     * ad-hoc SQL queries (`isSavedQuery === false`) use `MaxQueryRows` (10,000 default).
     */
    public QueryRows(requested?: number, user?: UserInfo, isSavedQuery = false): number {
        const kind: ReadLimitKind = isSavedQuery ? 'view_rows' : 'query_rows';
        const configured = isSavedQuery ? this.Policy.MaxViewRows : this.Policy.MaxQueryRows;
        if (!this.enforced || IsSystemUser(user) || ServerOperationScopeManager.Instance.IsUnboundedServerRead()) {
            return this.requestedRows(requested, Infinity, kind, configured);
        }
        const ceiling = this.effectiveLimit(configured);
        return this.requestedRows(requested, ceiling, kind, configured);
    }

    private requestedRows(
        requested: number | undefined,
        ceiling: number,
        kind: ReadLimitKind,
        configuredLimit: number,
    ): number {
        if (requested == null || requested <= 0) return ceiling;
        if (!Number.isSafeInteger(requested) || requested > ceiling) {
            throw new ReadLimitError(kind, configuredLimit);
        }
        return requested;
    }

    /** Read one extra row only when the caller expects a complete set. */
    public static FetchRows(max: number, requested?: number): number {
        return requested && requested > 0 ? max : max + 1;
    }

    public AssertRows(count: number, max: number, kind: ReadLimitKind = 'view_rows'): void {
        if (!this.enforced) return;
        if (count > max) {
            const configured = kind === 'query_rows' ? this.Policy.MaxQueryRows : this.Policy.MaxViewRows;
            throw new ReadLimitError(kind, Number.isFinite(max) ? max : configured);
        }
    }

    /** Count JSON in UTF-8, row by row, so a large batch never needs a second full-size buffer. */
    public Charge<T>(rows: readonly T[], max: number, metadata?: object, rowKind: ReadLimitKind = 'view_rows'): void {
        if (!this.enforced || ServerOperationScopeManager.Instance.IsUnboundedServerRead()) return;
        this.AssertRows(rows.length, max, rowKind);
        const maxResultBytes = this.effectiveLimit(this.Policy.MaxResultBytes);
        const maxBatchBytes = this.effectiveLimit(this.Policy.MaxBatchBytes);
        if (maxResultBytes === Infinity && maxBatchBytes === Infinity) {
            return;
        }
        // JSON arrays have two brackets and a comma between consecutive items.
        let bytes = 2 + Math.max(0, rows.length - 1);
        if (metadata) bytes += Buffer.byteLength(JSON.stringify(metadata));
        for (const row of rows) {
            // Entity objects carry references to their provider. Only the caller's field values are serialized.
            const value = row instanceof BaseEntity ? row.GetAll() : row;
            bytes += Buffer.byteLength(JSON.stringify(value) ?? 'null');
            if (bytes > maxResultBytes) {
                throw new ReadLimitError('result_bytes', this.Policy.MaxResultBytes);
            }
            if (bytes + this.batchBytes > maxBatchBytes) {
                throw new ReadLimitError('batch_bytes', this.Policy.MaxBatchBytes);
            }
        }
        if (bytes > maxResultBytes) {
            throw new ReadLimitError('result_bytes', this.Policy.MaxResultBytes);
        }
        if (bytes + this.batchBytes > maxBatchBytes) {
            throw new ReadLimitError('batch_bytes', this.Policy.MaxBatchBytes);
        }
        this.batchBytes += bytes;
    }

    public static ViewFailure<T>(error: Error): RunViewResult<T> {
        const failure = ResolvePublicOperationError({ Operation: 'View', Error: error });
        const result: RunViewResult<T> = {
            Success: false, Results: [], RowCount: 0, TotalRowCount: 0, UserViewRunID: '',
            ExecutionTime: 0, ErrorMessage: failure.Message,
        };
        return failure.Code === 'VIEW_EXECUTION_FAILED' ? result : MarkClientSafeRefusal(result);
    }

    public static QueryFailure(params: RunQueryParams, error?: Error): RunQueryResult {
        const failure = ResolvePublicOperationError({ Operation: 'Query', Error: error });
        const result: RunQueryResult = {
            Success: false, Results: [], RowCount: 0, TotalRowCount: 0,
            QueryID: params.QueryID ?? '', QueryName: params.QueryName ?? '',
            ExecutionTime: 0, ErrorMessage: failure.Message,
        };
        if (error?.message) {
            internalQueryFailureMessages.set(result, error.message);
        }
        return failure.Code === 'QUERY_EXECUTION_FAILED' ? result : MarkClientSafeRefusal(result);
    }
}
