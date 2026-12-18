import type { IMetadataProvider } from '@memberjunction/core';
import {
    CommunicationsGetLogAggregatesOperation,
    type CommsGetLogAggregatesInput,
    type CommsGetLogAggregatesOutput,
} from '@memberjunction/core-entities';

/**
 * Small helpers shared by the Communication dashboard surfaces
 * (Monitor, Logs & Threads, Providers & Ingress, Bulk Runs).
 */

/** Outcome of {@link LoadCommsLogAggregates}: the output on success, otherwise a user-presentable reason. */
export interface CommsLogAggregatesLoad {
    /** The aggregate payload, or null when the operation was refused or failed. */
    Output: CommsGetLogAggregatesOutput | null;
    /** Empty on success; otherwise why the aggregates are unavailable. */
    ErrorMessage: string;
}

/**
 * Runs the typed `Communications.GetLogAggregates` remote operation against the given provider.
 * Never throws: an authorization refusal (the operation is limited to communications
 * administrators), a logical failure, or a transport error all come back as a null `Output` plus
 * a message, so a caller can still render the data it loaded itself.
 */
export async function LoadCommsLogAggregates(
    provider: IMetadataProvider,
    input: CommsGetLogAggregatesInput,
): Promise<CommsLogAggregatesLoad> {
    const fallback = 'Delivery statistics are unavailable.';
    try {
        const result = await new CommunicationsGetLogAggregatesOperation().Execute(input, { provider });
        if (result.Success && result.Output?.Success) {
            return { Output: result.Output, ErrorMessage: '' };
        }
        return { Output: null, ErrorMessage: result.ErrorMessage || result.Output?.ErrorMessage || fallback };
    } catch (error) {
        return { Output: null, ErrorMessage: error instanceof Error ? error.message : fallback };
    }
}

/** CSS modifier class for a Communication Log / Communication Run `Status` value. */
export type CommunicationStatusClass = 'complete' | 'failed' | 'pending' | 'in-progress' | '';

/**
 * Maps a log or run `Status` to the CSS modifier class the status badges and timeline dots use.
 *
 * @param status - The `Status` value (`Complete`, `Failed`, `Pending`, `In-Progress`); case-insensitive.
 * @param unknownClass - Class returned for a value that is none of the four (default: no class).
 */
export function GetCommunicationStatusClass(
    status: string | null | undefined,
    unknownClass: CommunicationStatusClass = '',
): CommunicationStatusClass {
    switch ((status ?? '').toLowerCase()) {
        case 'complete':
            return 'complete';
        case 'failed':
            return 'failed';
        case 'pending':
            return 'pending';
        case 'in-progress':
            return 'in-progress';
        default:
            return unknownClass;
    }
}

/**
 * Writes text to the system clipboard.
 *
 * @returns `true` when the text was written; `false` when the Clipboard API is unavailable
 * (insecure context, older browser, server render) or the browser refused the write.
 */
export async function CopyTextToClipboard(text: string): Promise<boolean> {
    if (typeof navigator === 'undefined' || !navigator.clipboard) {
        return false;
    }
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        return false;
    }
}

/**
 * Escapes a user-typed search term for use inside a SQL `LIKE '%…%' ESCAPE '\'` pattern:
 * the LIKE wildcards (`%`, `_`, `[`) and the escape character itself are backslash-escaped so they
 * match literally. Quote doubling is NOT done here — pass the result through `EscapeSQLString`.
 */
export function EscapeLikeSearchTerm(term: string): string {
    return term.replace(/[\\%_[]/g, (ch) => `\\${ch}`);
}
