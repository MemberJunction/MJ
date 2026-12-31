import { AsyncLocalStorage } from 'node:async_hooks';
import {
    BaseEntity, LimitsConfigResolver, MarkClientSafeRefusal, ResolvePublicOperationError, SetUnboundedServerReadRunner,
    type ReadLimitPolicy, type RunQueryParams, type RunQueryResult, type RunViewParams,
    type RunViewResult, type UserInfo,
} from '@memberjunction/core';
import { IsSystemUser } from './systemUser.js';

export class ReadLimitError extends Error {
    public readonly Code = 'RESOURCE_LIMIT_EXCEEDED';

    public constructor() {
        super('Read limit exceeded. Request a smaller page or batch.');
    }
}

const requestBudget = new AsyncLocalStorage<ReadLimits>();
const unboundedServerRead = new AsyncLocalStorage<true>();
const internalQueryFailureMessages = new WeakMap<RunQueryResult, string>();

// Core's RunWithUnboundedServerRead opens this scope; only in-process server code can call it.
SetUnboundedServerReadRunner(work => unboundedServerRead.run(true, work));

function isUnboundedServerRead(): boolean {
    return unboundedServerRead.getStore() === true;
}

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
        if (!this.enforced || isUnboundedServerRead()) return;
        this.AssertBatchSize(count);
        this.batchItems += count;
    }

    public constructor(
        public readonly Policy: ReadLimitPolicy = LimitsConfigResolver.Instance.ReadPolicy,
        private readonly enforced = true,
    ) {}

    public AssertBatchSize(size: number): void {
        if (!this.enforced) return;
        if (!Number.isSafeInteger(size) || size < 0 || this.batchItems + size > this.Policy.MaxBatchItems) throw new ReadLimitError();
    }

    /** Only the explicitly supplied system principal, internal server reads outside a client budget, or trusted unbounded-read scopes may lift the external row ceiling. */
    public ViewRows(params: RunViewParams, user?: UserInfo, entityMax?: number): number {
        if (!this.enforced || IsSystemUser(user) || isUnboundedServerRead()) {
            if (params.IgnoreMaxRows === true) return Infinity;
            if (params.MaxRows != null && params.MaxRows > 0) {
                if (!Number.isSafeInteger(params.MaxRows)) throw new ReadLimitError();
                return params.MaxRows;
            }
            if (entityMax && entityMax > 0) return entityMax;
            if (params.AfterKey) {
                return ReadLimits.defaultKeysetPageRows;
            }
            return Infinity;
        }
        if (params.MaxRows != null && (params.MaxRows > 0 || Number.isNaN(params.MaxRows))) {
            return this.requestedRows(params.MaxRows, this.Policy.MaxViewRows);
        }
        if (params.IgnoreMaxRows === true) return this.Policy.MaxViewRows;
        return entityMax && entityMax > 0
            ? Math.min(entityMax, this.Policy.MaxViewRows)
            : (params.AfterKey ? Math.min(ReadLimits.defaultKeysetPageRows, this.Policy.MaxViewRows) : this.Policy.MaxViewRows);
    }

    public QueryRows(requested?: number, user?: UserInfo): number {
        if (!this.enforced || IsSystemUser(user) || isUnboundedServerRead()) return this.requestedRows(requested, Infinity);
        return this.requestedRows(requested, this.Policy.MaxQueryRows);
    }

    private requestedRows(requested: number | undefined, ceiling: number): number {
        if (requested == null || requested <= 0) return ceiling;
        if (!Number.isSafeInteger(requested) || requested > ceiling) throw new ReadLimitError();
        return requested;
    }

    /** Read one extra row only when the caller expects a complete set. */
    public static FetchRows(max: number, requested?: number): number {
        return requested && requested > 0 ? max : max + 1;
    }

    public AssertRows(count: number, max: number): void {
        if (!this.enforced) return;
        if (count > max) throw new ReadLimitError();
    }

    /** Count JSON in UTF-8, row by row, so a large batch never needs a second full-size buffer. */
    public Charge<T>(rows: readonly T[], max: number, metadata?: object): void {
        if (!this.enforced || max === Infinity || isUnboundedServerRead()) return;
        this.AssertRows(rows.length, max);
        // JSON arrays have two brackets and a comma between consecutive items.
        let bytes = 2 + Math.max(0, rows.length - 1);
        if (metadata) bytes += Buffer.byteLength(JSON.stringify(metadata));
        for (const row of rows) {
            // Entity objects carry references to their provider. Only the caller's field values are serialized.
            const value = row instanceof BaseEntity ? row.GetAll() : row;
            bytes += Buffer.byteLength(JSON.stringify(value) ?? 'null');
            if (bytes > this.Policy.MaxResultBytes || bytes + this.batchBytes > this.Policy.MaxBatchBytes) throw new ReadLimitError();
        }
        if (bytes > this.Policy.MaxResultBytes || bytes + this.batchBytes > this.Policy.MaxBatchBytes) throw new ReadLimitError();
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
