import { LogError, type RunViewResult } from '@memberjunction/core';

/** What a client sees when a view query fails. The provider's own message goes to the server log only. */
export const VIEW_QUERY_FAILED_MESSAGE = 'The view query failed. Details are in the server log.';

/**
 * `result` with its message replaced by {@link VIEW_QUERY_FAILED_MESSAGE} when it failed, after
 * logging the original. A successful or missing result comes back unchanged.
 */
export function ClientSafeViewResult<T extends RunViewResult | undefined | null>(result: T, entityName?: string): T {
  if (!result || result.Success) return result;
  LogError(`RunView failed for entity ${entityName ?? '(unknown)'}: ${result.ErrorMessage}`);
  return { ...result, ErrorMessage: VIEW_QUERY_FAILED_MESSAGE };
}
