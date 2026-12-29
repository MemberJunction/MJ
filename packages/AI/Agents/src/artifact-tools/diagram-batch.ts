/**
 * @fileoverview Atomic multi-operation `batch` tool for `DiagramToolLibrary` (§4.2, PR1-S31).
 *
 * Enforces GAS's 100-operation ceiling, forbids nested batches/comments/proposals/import/export,
 * resolves temporary IDs in order, stages all operations against a private candidate, and commits
 * atomically or returns the exact failed index with unchanged revision hash.
 */
import type {
    ArtifactJsonValue,
    ArtifactToolArgs,
    ArtifactToolDefinition,
    ArtifactToolExecutionContext,
    ArtifactToolResult,
} from '@memberjunction/ai-core-plus';
import {
    CommitDiagramOperationCandidate,
    ComputeDiagramOperationCandidate,
    ComputeDiagramRevision,
    DEFAULT_MAX_OPERATIONS_PER_BATCH,
    SerializeDiagramJson,
    type DiagramDocument,
    type DiagramOperation,
} from '@memberjunction/diagram-core';
import {
    BuildDiagramOperationFromToolInput,
    DIAGRAM_EDIT_TOOL_NAMES,
} from './diagram-edit-tools';

/** Returns the closed `batch` tool definition (§4.2). */
export function GetDiagramBatchToolDefinition(): ArtifactToolDefinition {
    return {
        name: 'batch',
        description:
            'Executes an ordered array of native diagram edit operations atomically (up to 100 operations). Resolves temporary IDs in order and rolls back completely if any operation fails.',
        inputSchema: {
            type: 'object',
            properties: {
                expectedRevisionHash: {
                    type: 'string',
                    minLength: 1,
                    description: 'Required revisionHash checked before staging and again before committing.',
                },
                operations: {
                    type: 'array',
                    minItems: 1,
                    maxItems: DEFAULT_MAX_OPERATIONS_PER_BATCH,
                    items: {
                        type: 'object',
                        properties: {
                            tool: {
                                type: 'string',
                                enum: [...DIAGRAM_EDIT_TOOL_NAMES],
                                description: 'Native diagram mutator tool name (no nested batch, comments, proposals, import, or export).',
                            },
                            input: {
                                type: 'object',
                                description: 'Tool arguments excluding expectedRevisionHash.',
                            },
                        },
                        required: ['tool', 'input'],
                        additionalProperties: false,
                    },
                },
            },
            required: ['expectedRevisionHash', 'operations'],
            additionalProperties: false,
        },
        Mutates: true,
        Permission: 'edit',
    };
}

function isObjectRecord(val: ArtifactJsonValue | undefined): val is ArtifactToolArgs {
    return typeof val === 'object' && val !== null && !Array.isArray(val);
}

/**
 * Executes an atomic `batch` of native diagram operations against a staged candidate (§4.2).
 */
export async function ExecuteDiagramBatchTool(
    input: ArtifactToolArgs,
    doc: DiagramDocument,
    context?: ArtifactToolExecutionContext
): Promise<ArtifactToolResult> {
    const baseRevisionHash = ComputeDiagramRevision(doc);
    const expectedRevisionHash =
        typeof input.expectedRevisionHash === 'string' && input.expectedRevisionHash.trim()
            ? input.expectedRevisionHash.trim()
            : '';
    if (!expectedRevisionHash) {
        return {
            success: false,
            data: { failedIndex: -1, revisionHash: baseRevisionHash, code: 'missing-revision' },
            errorMessage: 'batch requires expectedRevisionHash.',
        };
    }

    const rawOps = input.operations;
    if (!Array.isArray(rawOps) || rawOps.length === 0) {
        return {
            success: false,
            data: { failedIndex: -1, revisionHash: baseRevisionHash, code: 'invalid-operation' },
            errorMessage: 'batch requires a non-empty operations array.',
        };
    }

    if (rawOps.length > DEFAULT_MAX_OPERATIONS_PER_BATCH) {
        return {
            success: false,
            data: { failedIndex: DEFAULT_MAX_OPERATIONS_PER_BATCH, revisionHash: baseRevisionHash, code: 'batch-limit-exceeded' },
            errorMessage: `batch exceeds the maximum allowed ${DEFAULT_MAX_OPERATIONS_PER_BATCH} operations (received ${rawOps.length}).`,
        };
    }

    const translatedOps: DiagramOperation[] = [];
    for (let i = 0; i < rawOps.length; i++) {
        const entry = rawOps[i];
        if (!isObjectRecord(entry)) {
            return {
                success: false,
                data: { failedIndex: i, revisionHash: baseRevisionHash, code: 'invalid-operation' },
                errorMessage: `Batch operation at index ${i} must be an object with tool and input.`,
            };
        }
        const toolName = typeof entry.tool === 'string' ? entry.tool.trim() : '';
        if (!toolName || !DIAGRAM_EDIT_TOOL_NAMES.has(toolName)) {
            return {
                success: false,
                data: { failedIndex: i, revisionHash: baseRevisionHash, code: 'invalid-operation' },
                errorMessage: `Tool "${toolName}" is not permitted inside diagram batch (index ${i}).`,
            };
        }
        if (!isObjectRecord(entry.input)) {
            return {
                success: false,
                data: { failedIndex: i, revisionHash: baseRevisionHash, code: 'invalid-operation' },
                errorMessage: `Batch operation "${toolName}" at index ${i} requires an input object.`,
            };
        }
        try {
            const op = await BuildDiagramOperationFromToolInput(toolName, entry.input, context);
            translatedOps.push(op);
        } catch (err) {
            return {
                success: false,
                data: { failedIndex: i, revisionHash: baseRevisionHash, code: 'invalid-operation' },
                errorMessage: `Batch operation "${toolName}" failed at index ${i}: ${err instanceof Error ? err.message : String(err)}`,
            };
        }
    }

    const candidate = ComputeDiagramOperationCandidate(doc, translatedOps, {
        ExpectedRevision: expectedRevisionHash,
        CanEdit: context?.isEditor ?? true,
        MaxOperations: DEFAULT_MAX_OPERATIONS_PER_BATCH,
    });
    if (candidate.Success === false) {
        return {
            success: false,
            data: {
                failedIndex: candidate.FailedIndex,
                revisionHash: candidate.Revision,
                code: candidate.Code,
                ...(candidate.ChangedIDs ? { changedIds: candidate.ChangedIDs } : {}),
            },
            errorMessage: candidate.Message,
        };
    }

    const committed = CommitDiagramOperationCandidate(doc, candidate, { BaseDocument: doc });
    if (committed.Success === false) {
        return {
            success: false,
            data: {
                failedIndex: committed.FailedIndex,
                revisionHash: committed.Revision,
                code: committed.Code,
            },
            errorMessage: committed.Message,
        };
    }

    return {
        success: true,
        data: {
            updatedContent: SerializeDiagramJson(committed.Document, false),
            revisionHash: committed.Revision,
            changedIds: committed.ChangedIDs,
            removedIds: committed.RemovedIDs,
            allocatedIds: committed.AllocatedIDs,
            warnings: committed.Warnings,
            operationsExecuted: committed.OperationsExecuted,
        },
    };
}
