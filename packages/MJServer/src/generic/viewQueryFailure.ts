import { GetOrCreateReadLimits, ReadLimitError, type ReadLimits } from '@memberjunction/generic-database-provider';
import { WellKnownUserSource, type UserInfo, ResolvePublicOperationError, FieldSecurityError, IsClientSafeRefusal, LogError, MarkClientSafeRefusal, type RunViewResult } from '@memberjunction/core';

/** Bound resolver-side authorization and saved-view lookups before starting per-item work. */
export function AssertReadBatchSize(count: number, user?: UserInfo): void {
  if (user && WellKnownUserSource.Instance.IsSystemUser(user)) return;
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
function failedView(message: string): RunViewResult {
  return { Success: false, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, UserViewRunID: '', ErrorMessage: message };
}

export function ViewErrorMessage<T>(error: T): string {
  return ResolvePublicOperationError({ Operation: 'View', Error: error instanceof Error ? error : undefined }).Message;
}

const SERVER_SET_VIEW_PROPERTY_RE = /^View property "[^"\n]+" is set by the server;/;

export function ClientSafeViewResult<T>(result: RunViewResult<T>, entityName?: string): RunViewResult<T> {
  if (!result || result.Success) return result;
  if (IsClientSafeRefusal(result) && !SERVER_SET_VIEW_PROPERTY_RE.test(result.ErrorMessage ?? '')) {
    return MarkClientSafeRefusal(failedView(result.ErrorMessage));
  }
  if (result.ErrorMessage !== VIEW_QUERY_FAILED_MESSAGE) {
    LogError(`RunView failed for entity ${entityName ?? '(unknown)'}: ${result.ErrorMessage}`);
  }
  return failedView(VIEW_QUERY_FAILED_MESSAGE);
}

/** Field denials remain GraphQL errors. Keep other resolved messages marked across batch copies. */
export function ClientSafeViewFailure<T>(error: T, entityName?: string): RunViewResult {
  if (error instanceof Error && error.name === FieldSecurityError.ErrorName) throw error;
  const message = ViewErrorMessage(error);
  if (message !== VIEW_QUERY_FAILED_MESSAGE) return MarkClientSafeRefusal(failedView(message));
  LogError(`RunView threw for entity ${entityName ?? '(unknown)'}: ${error instanceof Error ? error.message : String(error)}`);
  return failedView(message);
}
