/// <reference lib="webworker" />
/**
 * Dedicated ES module Web Worker for MJ Diagram layout and orthogonal routing jobs (§5.2).
 *
 * Receives only sanitized geometry, IDs, ports, locked flags, and measured labels via
 * structured clone — zero MJ providers, secrets, live card data, or DOM globals.
 */
import {
    ExecuteDiagramLayoutJob,
    ValidateDiagramLayoutJobRequest,
    type DiagramLayoutWorkerMessage,
    type DiagramLayoutWorkerResponse,
} from '@memberjunction/diagram-core/layout-job';

const cancelledJobIds = new Set<string>();

addEventListener('message', (event: MessageEvent<DiagramLayoutWorkerMessage>) => {
    const message = event.data;
    if (!message || typeof message !== 'object') {
        return;
    }

    if (message.Type === 'cancel') {
        if (typeof message.JobID === 'string' && message.JobID.length > 0) {
            cancelledJobIds.add(message.JobID);
        }
        return;
    }

    if (message.Type === 'run') {
        const rawRequest = message.Request;
        const jobId = rawRequest?.JobID ?? 'unknown';
        const revision = typeof rawRequest?.Revision === 'number' ? rawRequest.Revision : 0;

        if (cancelledJobIds.has(jobId)) {
            cancelledJobIds.delete(jobId);
            const cancelledResponse: DiagramLayoutWorkerResponse = {
                Type: 'error',
                Error: {
                    JobID: jobId,
                    Revision: revision,
                    Code: 'CANCELLED',
                    Message: `Layout job "${jobId}" was canceled before execution.`,
                },
            };
            postMessage(cancelledResponse);
            return;
        }

        try {
            const validated = ValidateDiagramLayoutJobRequest(rawRequest);
            const result = ExecuteDiagramLayoutJob(validated, 'worker');
            if (cancelledJobIds.has(validated.JobID)) {
                cancelledJobIds.delete(validated.JobID);
                const cancelledResponse: DiagramLayoutWorkerResponse = {
                    Type: 'error',
                    Error: {
                        JobID: validated.JobID,
                        Revision: validated.Revision,
                        Code: 'CANCELLED',
                        Message: `Layout job "${validated.JobID}" was canceled during execution.`,
                    },
                };
                postMessage(cancelledResponse);
                return;
            }
            const response: DiagramLayoutWorkerResponse = { Type: 'result', Result: result };
            postMessage(response);
        } catch (err) {
            const isValidation = err instanceof Error && err.name === 'DiagramModelError';
            const errorResponse: DiagramLayoutWorkerResponse = {
                Type: 'error',
                Error: {
                    JobID: jobId,
                    Revision: revision,
                    Code: isValidation ? 'INVALID_INPUT' : 'EXECUTION_FAILED',
                    Message: err instanceof Error ? err.message : String(err),
                },
            };
            postMessage(errorResponse);
        }
    }
});
