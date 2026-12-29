import { FieldSecurityError, IsClientSafeRefusal, LogError, MarkClientSafeRefusal, type RunViewResult } from '@memberjunction/core';

/** What a client sees when a view query fails. The provider's own message goes to the server log only. */
export const VIEW_QUERY_FAILED_MESSAGE = 'The view query failed. Details are in the server log.';

/**
 * `result` with its message replaced by {@link VIEW_QUERY_FAILED_MESSAGE} when it failed, after
 * logging the original. A successful or missing result, or a client-safe refusal (field-security or
 * read permission, whose message is written for the client), comes back unchanged.
 */
export function ClientSafeViewResult<T extends RunViewResult | undefined | null>(result: T, entityName?: string): T {
  if (!result || result.Success || result.ErrorMessage === VIEW_QUERY_FAILED_MESSAGE || IsClientSafeRefusal(result)) return result;
  LogError(`RunView failed for entity ${entityName ?? '(unknown)'}: ${result.ErrorMessage}`);
  return { ...result, ErrorMessage: VIEW_QUERY_FAILED_MESSAGE };
}

/**
 * A failed result carrying {@link VIEW_QUERY_FAILED_MESSAGE} for an error the provider threw, after
 * logging the error. A field-security refusal is rethrown: its message is written for the client.
 */
export function ClientSafeViewFailure(error: unknown, entityName?: string): RunViewResult {
  if (error instanceof Error && error.name === FieldSecurityError.ErrorName) throw error;
  if (error instanceof Error && IsClientSafeRefusal(error)) {
    return MarkClientSafeRefusal({
      Success: false,
      Results: [],
      RowCount: 0,
      TotalRowCount: 0,
      ExecutionTime: 0,
      UserViewRunID: '',
      ErrorMessage: error.message,
    });
  }
  LogError(`RunView threw for entity ${entityName ?? '(unknown)'}: ${error instanceof Error ? error.message : String(error)}`);
  return { Success: false, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, UserViewRunID: '', ErrorMessage: VIEW_QUERY_FAILED_MESSAGE };
}
