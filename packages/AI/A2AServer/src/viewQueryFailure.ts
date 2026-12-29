import { FieldSecurityError, IsClientSafeRefusal, LogError, type RunViewResult } from '@memberjunction/core';

/** What an A2A client sees when a view query fails. The provider's own message goes to the server log only. */
export const VIEW_QUERY_FAILED_MESSAGE = 'The view query failed. Details are in the server log.';

/**
 * Awaits a view run for an A2A client. A failed result, or an error the provider throws, comes back
 * as a failed result carrying {@link VIEW_QUERY_FAILED_MESSAGE}, and the original is logged. A
 * field-security refusal, thrown or returned, and a returned read-permission refusal keep their
 * message: it is written for the client.
 */
export async function RunViewForClient<T>(run: Promise<RunViewResult<T>>, entityName: string): Promise<RunViewResult<T>> {
    try {
        const result = await run;
        if (result.Success || IsClientSafeRefusal(result)) return result;
        LogError(`[A2A] RunView failed for entity ${entityName}: ${result.ErrorMessage}`);
        return { ...result, ErrorMessage: VIEW_QUERY_FAILED_MESSAGE };
    } catch (error) {
        if (error instanceof Error && error.name === FieldSecurityError.ErrorName) throw error;
        LogError(`[A2A] RunView threw for entity ${entityName}: ${error instanceof Error ? error.message : String(error)}`);
        return { Success: false, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, UserViewRunID: '', ErrorMessage: VIEW_QUERY_FAILED_MESSAGE };
    }
}
