/**
 * @fileoverview Governed `DiagramToolLibrary` registered via `@RegisterClass(BaseArtifactToolLibrary, 'DiagramToolLibrary')`
 * for native MJ Diagrams (`application/vnd.mj.diagram+json`, §4.2, PR1-S32).
 */
import { RegisterClass } from '@memberjunction/global';
import {
    BaseArtifactToolLibrary,
    type ArtifactToolArgs,
    type ArtifactToolDefinition,
    type ArtifactToolExecutionContext,
    type ArtifactToolResult,
} from '@memberjunction/ai-core-plus';
import {
    ComputeDiagramDocumentRevisionHash,
    DIAGRAM_READ_TOOL_NAMES,
    ExecuteDiagramReadTool,
    GetDiagramReadToolDefinitions,
    ParseDiagramDocumentContent,
    SerializeNormalizedDiagramDocument,
} from './diagram-read-tools';
import {
    DIAGRAM_EDIT_TOOL_NAMES,
    ExecuteDiagramEditTool,
    GetDiagramEditToolDefinitions,
} from './diagram-edit-tools';
import {
    ExecuteDiagramBatchTool,
    GetDiagramBatchToolDefinition,
} from './diagram-batch';
import {
    DIAGRAM_TRANSFER_TOOL_NAMES,
    ExecuteDiagramExportTool,
    ExecuteDiagramImportTool,
    GetDiagramTransferToolDefinitions,
} from './diagram-transfer-tools';
import {
    DIAGRAM_REVIEW_TOOL_NAMES,
    ExecuteDiagramReviewTool,
    GetDiagramReviewToolDefinitions,
} from './diagram-review-tools';

@RegisterClass(BaseArtifactToolLibrary, 'DiagramToolLibrary')
export class DiagramToolLibrary extends BaseArtifactToolLibrary {
    /** Computes the canonical leaf revision hash for a Diagram document (§4.2, §4.3). */
    public ComputeRevisionHash(content: string): string {
        return ComputeDiagramDocumentRevisionHash(content);
    }

    protected override getFullToolDefinition(): ArtifactToolDefinition {
        return {
            name: 'get_full',
            description:
                'Returns the validated, reference-only canonical JSON of this diagram along with encoding, sizeBytes, and revisionHash.',
            inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
            Mutates: false,
            Permission: 'read',
        };
    }

    protected override async getFull(artifactContent: string | Buffer): Promise<ArtifactToolResult> {
        try {
            const doc = ParseDiagramDocumentContent(artifactContent);
            const serialized = SerializeNormalizedDiagramDocument(doc);
            const revisionHash = ComputeDiagramDocumentRevisionHash(doc);
            return {
                success: true,
                data: {
                    content: serialized,
                    encoding: 'utf8',
                    sizeBytes: Buffer.byteLength(serialized, 'utf8'),
                    revisionHash,
                },
            };
        } catch (error) {
            return {
                success: false,
                data: null,
                errorMessage: error instanceof Error ? error.message : 'Invalid diagram document content.',
            };
        }
    }

    protected override getSubclassToolList(): ArtifactToolDefinition[] {
        return [
            ...GetDiagramReadToolDefinitions(),
            ...GetDiagramEditToolDefinitions(),
            GetDiagramBatchToolDefinition(),
            ...GetDiagramTransferToolDefinitions(),
            ...GetDiagramReviewToolDefinitions(),
        ];
    }

    protected override async invokeSubclassTool(
        toolName: string,
        input: ArtifactToolArgs,
        artifactContent: string | Buffer,
        context?: ArtifactToolExecutionContext
    ): Promise<ArtifactToolResult> {
        try {
            const doc = ParseDiagramDocumentContent(artifactContent);

            if (DIAGRAM_READ_TOOL_NAMES.has(toolName)) {
                return ExecuteDiagramReadTool(toolName, input, doc, context);
            }

            if (DIAGRAM_TRANSFER_TOOL_NAMES.has(toolName)) {
                if (toolName === 'export_diagram') {
                    return ExecuteDiagramExportTool(input, doc, context);
                }
                if (context?.isEditor === false) {
                    return {
                        success: false,
                        data: null,
                        errorMessage: 'Permission denied: editor access is required for import_diagram.',
                    };
                }
                return ExecuteDiagramImportTool(input, doc, context);
            }

            if (DIAGRAM_REVIEW_TOOL_NAMES.has(toolName)) {
                return ExecuteDiagramReviewTool(toolName, input, doc, context);
            }

            if (toolName === 'batch') {
                if (context?.isEditor === false) {
                    return {
                        success: false,
                        data: null,
                        errorMessage: 'Permission denied: editor access is required for batch diagram edits.',
                    };
                }
                return ExecuteDiagramBatchTool(input, doc, context);
            }

            if (DIAGRAM_EDIT_TOOL_NAMES.has(toolName)) {
                if (context?.isEditor === false) {
                    return {
                        success: false,
                        data: null,
                        errorMessage: `Permission denied: editor access is required for "${toolName}".`,
                    };
                }
                return ExecuteDiagramEditTool(toolName, input, doc, context);
            }

            return {
                success: false,
                data: null,
                errorMessage: `Tool "${toolName}" is not defined by DiagramToolLibrary.`,
            };
        } catch (error) {
            return {
                success: false,
                data: null,
                errorMessage: error instanceof Error ? error.message : `Diagram tool "${toolName}" failed.`,
            };
        }
    }
}
