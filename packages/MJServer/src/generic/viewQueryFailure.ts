import { GetOrCreateReadLimits, ReadLimitError, type ReadLimits } from '@memberjunction/generic-database-provider';
import {
    GetSystemUserLookup,
    IsClientSafeRefusal,
    LogError,
    MarkClientSafeRefusal,
    ResolvePublicOperationError,
    type RunViewResult,
    type UserInfo,
} from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';

function isSystemUser(user: UserInfo | undefined): boolean {
    if (!user?.ID) return false;
    const lookedUp = GetSystemUserLookup()?.();
    return Boolean(lookedUp && !(lookedUp instanceof Promise) && lookedUp.ID && UUIDsEqual(lookedUp.ID, user.ID));
}

/** Bound resolver-side authorization and saved-view lookups before starting per-item work. */
export function AssertReadBatchSize(count: number, user?: UserInfo): void {
    if (isSystemUser(user)) return;
    // Preflight only. The provider charges the items once, before starting the batch.
    try {
        const limits: ReadLimits = GetOrCreateReadLimits();
        limits.AssertBatchSize(count);
    } catch (error) {
        if (!(error instanceof ReadLimitError)) throw error;
        throw MarkClientSafeRefusal(Object.assign(new Error('Resource limit exceeded.'), { Code: error.Code }));
    }
}

/** What a client sees when a view query fails. The provider's own message goes to the server log only. */
export const VIEW_QUERY_FAILED_MESSAGE = 'The view query failed. Details are in the server log.';

/** Results can contain diagnostic properties beyond ErrorMessage. Only serialize the failure contract. */
function failedView<T = unknown>(message: string): RunViewResult<T> {
    return { Success: false, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, UserViewRunID: '', ErrorMessage: message };
}

export function ViewErrorMessage<T>(error: T): string {
    return ResolvePublicOperationError({ Operation: 'View', Error: error instanceof Error ? error : undefined }).Message;
}

const SERVER_SET_VIEW_PROPERTY_RE = /^View property "[^"\n]+" is set by the server;/;

export function ClientSafeViewResult<T extends RunViewResult | undefined | null>(result: T, entityName?: string): T {
    if (!result || result.Success) return result;
    if (IsClientSafeRefusal(result) && !SERVER_SET_VIEW_PROPERTY_RE.test(result.ErrorMessage ?? '')) {
        return MarkClientSafeRefusal(failedView(result.ErrorMessage)) as T;
    }
    if (result.ErrorMessage !== VIEW_QUERY_FAILED_MESSAGE) {
        LogError(`RunView failed for entity ${entityName ?? '(unknown)'}: ${result.ErrorMessage}`);
    }
    return failedView(VIEW_QUERY_FAILED_MESSAGE) as T;
}

/** Keep resolved client-safe messages marked across batch copies. */
export function ClientSafeViewFailure<T>(error: T, entityName?: string): RunViewResult {
    const message = ViewErrorMessage(error);
    if (message !== VIEW_QUERY_FAILED_MESSAGE) return MarkClientSafeRefusal(failedView(message));
    LogError(`RunView threw for entity ${entityName ?? '(unknown)'}: ${error instanceof Error ? error.message : String(error)}`);
    return failedView(message);
}
