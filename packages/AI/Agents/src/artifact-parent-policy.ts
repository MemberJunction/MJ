/**
 * Pure opt-in child→immediate-parent tool inheritance policy, immutable dispatch table
 * builder, and Workflow→Diagram safe visual projection adapter (§4.3).
 *
 * Enforces:
 * - Explicit child opt-in naming permitted tools from the IMMEDIATE parent only (zero implicit grandparent propagation).
 * - Absent policy = zero inherited tools.
 * - Leaf definitions win on name collision.
 * - Revision hashing belongs exclusively to the leaf (no ancestor hash fallback).
 * - Missing protected leaves and metadata ParentID cycles fail closed.
 *
 * Prepared in PR1-M04 while keeping the existing `GovernedArtifactService` chain inactive
 * for new types until the atomic metadata + switch commit.
 */

import { NormalizeUUID } from '@memberjunction/global';
import type { ArtifactToolArgs, ArtifactToolExecutionContext, ArtifactToolResult } from '@memberjunction/ai-core-plus';
import {
    DIAGRAM_SCHEMA_VERSION,
    ExportDiagramToJson,
    type DiagramDocument,
    type DiagramEdge,
    type DiagramNode,
} from '@memberjunction/diagram-core';
import type { WorkflowDraftDocument } from '@memberjunction/workflow-studio-core';
import {
    ValidateArtifactToolCatalog,
    type ClassifiedArtifactToolDefinition,
} from './artifact-tool-policy';

/** Pure content adapter invoked when a child delegates an opt-in read/export tool to its immediate parent. */
export interface ArtifactLeafParentAdapter {
    /** Transforms raw child content into the immediate parent's safe representation (e.g. Workflow → Diagram JSON). */
    AdaptContentForParent(childContent: string | Buffer): { Success: true; ParentContent: string; ChildRevision?: string } | { Success: false; ErrorMessage: string };
    /** Maps parent tool result back to child revision semantics when needed. */
    AdaptResultForChild?(result: ArtifactToolResult, childRevision?: string): ArtifactToolResult;
}

/** Explicit opt-in policy declaring which tools a child leaf exposes from its immediate parent (§4.3). */
export interface ArtifactParentToolPolicy {
    /** Canonical child artifact type name. */
    ChildTypeName: string;
    /** Expected immediate parent artifact type name. */
    ImmediateParentTypeName: string;
    /** Explicit allowlist of tool names permitted from the immediate parent (empty = none). */
    AllowedParentTools: readonly string[];
    /** Optional representation adapter required when child and parent wire formats differ (e.g. Workflow → Diagram). */
    RequiresAdapter?: boolean;
    /** Whether the child may still inherit these parent reads even when it declares no leaf library class. */
    AllowWithoutLeafLibrary?: boolean;
}

/** Authoritative opt-in child→immediate-parent tool exposure table (§4.3). */
export const ARTIFACT_PARENT_TOOL_POLICIES: Readonly<Record<string, Readonly<ArtifactParentToolPolicy>>> = Object.freeze({
    'marketing content': Object.freeze({
        ChildTypeName: 'Marketing Content',
        ImmediateParentTypeName: 'JSON',
        AllowedParentTools: Object.freeze(['get_full', 'json_path', 'json_keys', 'json_search', 'json_iterate']),
        AllowWithoutLeafLibrary: true,
    }),
    'research content': Object.freeze({
        ChildTypeName: 'Research Content',
        ImmediateParentTypeName: 'JSON',
        AllowedParentTools: Object.freeze(['get_full', 'json_path', 'json_keys', 'json_search', 'json_iterate']),
        AllowWithoutLeafLibrary: true,
    }),
    'search result set': Object.freeze({
        ChildTypeName: 'Search Result Set',
        ImmediateParentTypeName: 'Data Snapshot',
        AllowedParentTools: Object.freeze([
            'get_tables',
            'get_schema',
            'get_rows',
            'search_rows',
            'aggregate',
            'group_aggregate',
            'compute',
            'filter',
        ]),
    }),
    diagram: Object.freeze({
        ChildTypeName: 'Diagram',
        ImmediateParentTypeName: 'JSON',
        // Diagram owns its own get_full and inherits only JSON's four json_* inspection tools.
        AllowedParentTools: Object.freeze(['json_path', 'json_keys', 'json_search', 'json_iterate']),
    }),
    workflow: Object.freeze({
        ChildTypeName: 'Workflow',
        ImmediateParentTypeName: 'Diagram',
        // Workflow inherits ONLY safe visual projection read/export tools from Diagram — never get_full, JSON inspection, or writes.
        AllowedParentTools: Object.freeze([
            'get_diagram_summary',
            'list_elements',
            'get_element',
            'validate_diagram',
            'export_diagram',
        ]),
        RequiresAdapter: true,
    }),
});

/** Protected leaf types whose own tool library must exist before any dispatch table can be built (§4.3). */
const PROTECTED_LEAF_TYPES: ReadonlySet<string> = new Set<string>(['diagram', 'workflow']);

/** Structural artifact type metadata node used by the pure dispatch table builder. */
export interface ArtifactTypeDispatchNode {
    ID: string;
    Name: string;
    ParentID?: string | null;
    ToolLibraryClass?: string | null;
}

/** Minimal library interface accepted by the pure dispatch table builder. */
export interface ClassifiedArtifactToolLibraryLike {
    GetToolList(): readonly ClassifiedArtifactToolDefinition[];
    InvokeTool(
        toolName: string,
        input: ArtifactToolArgs,
        artifactContent: string | Buffer,
        context?: ArtifactToolExecutionContext,
    ): Promise<ArtifactToolResult>;
    ComputeRevisionHash?(content: string): string;
}

/** Single bound entry inside an immutable artifact tool dispatch table. */
export interface BoundArtifactToolEntry {
    ToolName: string;
    Source: 'leaf' | 'immediate-parent';
    SourceTypeName: string;
    Definition: ClassifiedArtifactToolDefinition;
    Library: ClassifiedArtifactToolLibraryLike;
    Adapter?: ArtifactLeafParentAdapter;
}

/** Result of building an immutable per-leaf dispatch table (§4.3). */
export interface ImmutableArtifactDispatchTableResult {
    Valid: boolean;
    LeafTypeName: string;
    Entries: ReadonlyMap<string, BoundArtifactToolEntry>;
    /** Leaf-only revision hash function (never falls back to an ancestor library's hash, §4.3). */
    ComputeLeafRevisionHash: ((content: string) => string | undefined) | null;
    Errors: readonly string[];
}

function normalizeName(name: string | null | undefined): string {
    return (name ?? '').trim().toLowerCase();
}

/** Looks up the explicit opt-in immediate-parent policy for `childTypeName` (or `null` when absent). */
export function GetArtifactParentToolPolicy(childTypeName: string | null | undefined): Readonly<ArtifactParentToolPolicy> | null {
    const key = normalizeName(childTypeName);
    return key ? (ARTIFACT_PARENT_TOOL_POLICIES[key] ?? null) : null;
}

/** Default visual dimensions when projecting a Workflow step without explicit overlay bounds. */
const DEFAULT_WORKFLOW_STEP_WIDTH = 220; // Standard node width for projected Flow steps.
const DEFAULT_WORKFLOW_STEP_HEIGHT = 88; // Standard node height for projected Flow steps.
const DEFAULT_WORKFLOW_STEP_GAP_Y = 140; // Vertical spacing fallback for unpositioned Flow steps.

/**
 * Pure Workflow → Diagram safe visual projection adapter used when Workflow delegates
 * opt-in read/export tools (`get_diagram_summary`, `list_elements`, `get_element`,
 * `validate_diagram`, `export_diagram`) to its immediate Diagram parent (§4.3).
 *
 * Emits ONLY approved step display names, safe geometry, and generic branch ordinals —
 * omitting prompts, conditions, descriptions, mappings, payloads, triggers, and executable configuration.
 */
export function CreateWorkflowToDiagramLeafAdapter(): ArtifactLeafParentAdapter {
    return {
        AdaptContentForParent(childContent: string | Buffer) {
            const raw = Buffer.isBuffer(childContent) ? childContent.toString('utf8') : childContent;
            let parsed: WorkflowDraftDocument;
            try {
                parsed = JSON.parse(raw) as WorkflowDraftDocument;
            } catch {
                return { Success: false, ErrorMessage: 'Workflow content is not valid JSON.' };
            }
            if (!parsed || typeof parsed !== 'object' || parsed.Kind !== 'Flow' || !parsed.StepsByID || typeof parsed.StepsByID !== 'object') {
                return { Success: false, ErrorMessage: 'Workflow content is not a valid Flow draft.' };
            }
            try {
                const stepIds = Object.keys(parsed.StepsByID).sort();
                const nodes: DiagramNode[] = stepIds.map((stepId, idx) => {
                    const step = parsed.StepsByID[stepId];
                    const x = typeof step.PositionX === 'number' && Number.isFinite(step.PositionX) ? step.PositionX : 120;
                    const y = typeof step.PositionY === 'number' && Number.isFinite(step.PositionY)
                        ? step.PositionY
                        : 80 + idx * DEFAULT_WORKFLOW_STEP_GAP_Y;
                    const width = typeof step.Width === 'number' && Number.isFinite(step.Width) && step.Width > 0
                        ? step.Width
                        : DEFAULT_WORKFLOW_STEP_WIDTH;
                    const height = typeof step.Height === 'number' && Number.isFinite(step.Height) && step.Height > 0
                        ? step.Height
                        : DEFAULT_WORKFLOW_STEP_HEIGHT;
                    const kind: DiagramNode['Kind'] = step.StartingStep
                        ? 'start-end'
                        : step.StepType === 'Decision'
                          ? 'decision'
                          : step.StepType === 'Sub-Agent' || step.StepType === 'ForEach' || step.StepType === 'While'
                            ? 'subprocess'
                            : 'process';
                    return {
                        ID: stepId,
                        Kind: kind,
                        Label: step.Name || stepId,
                        Position: { X: x, Y: y },
                        Size: { Width: width, Height: height },
                        Ports: [
                            { ID: `${stepId}:in`, Direction: 'input', Side: 'top' },
                            { ID: `${stepId}:out`, Direction: 'output', Side: 'bottom' },
                        ],
                        PageID: 'flow',
                        LayerID: 'flow-base',
                    };
                });

                const validStepSet = new Set(stepIds);
                const pathIds = Object.keys(parsed.PathsByID ?? {}).sort();
                const edges: DiagramEdge[] = [];
                let branchOrdinal = 1;
                for (const pathId of pathIds) {
                    const path = parsed.PathsByID[pathId];
                    if (!path || !validStepSet.has(path.OriginStepID) || !validStepSet.has(path.DestinationStepID)) {
                        continue;
                    }
                    edges.push({
                        ID: pathId,
                        SourceNodeID: path.OriginStepID,
                        SourcePortID: `${path.OriginStepID}:out`,
                        TargetNodeID: path.DestinationStepID,
                        TargetPortID: `${path.DestinationStepID}:in`,
                        // Generic branch ordinal only — never emit raw path conditions or descriptions (§2.7.2, §4.3).
                        Label: `Branch ${branchOrdinal++}`,
                        PageID: 'flow',
                        LayerID: 'flow-base',
                    });
                }

                const safeDoc: DiagramDocument = {
                    SchemaVersion: DIAGRAM_SCHEMA_VERSION,
                    ID: parsed.Base?.AgentID || 'workflow-flow',
                    Title: parsed.Agent?.Name || 'Workflow',
                    Direction: 'vertical',
                    DefaultRouting: 'orthogonal',
                    Pages: [{ ID: 'flow', Name: 'Flow', Order: 0 }],
                    Layers: [{ ID: 'flow-base', PageID: 'flow', Name: 'Flow', Order: 0, Visible: true, Locked: false }],
                    Groups: [],
                    Nodes: nodes,
                    Edges: edges,
                };
                const childRevision = typeof parsed.Revision === 'number' ? String(parsed.Revision) : undefined;
                return {
                    Success: true,
                    ParentContent: ExportDiagramToJson(safeDoc, false),
                    ChildRevision: childRevision,
                };
            } catch (err) {
                return {
                    Success: false,
                    ErrorMessage: err instanceof Error ? err.message : 'Failed to project Workflow draft to safe Diagram view.',
                };
            }
        },
        AdaptResultForChild(result: ArtifactToolResult, childRevision?: string): ArtifactToolResult {
            if (!result.success || !childRevision || !result.data || typeof result.data !== 'object' || Array.isArray(result.data)) {
                return result;
            }
            const record = result.data as Record<string, unknown>;
            if ('revisionHash' in record || 'Revision' in record) {
                return {
                    ...result,
                    data: {
                        ...record,
                        revisionHash: childRevision,
                        workflowRevision: childRevision,
                    },
                };
            }
            return result;
        },
    };
}

/**
 * Builds one immutable dispatch table keyed by trusted leaf type and tool name (§4.3).
 *
 * - Validates metadata chain for cycles and missing immediate parents.
 * - Rejects missing protected leaf libraries.
 * - Exposes ONLY tools explicitly listed in `ARTIFACT_PARENT_TOOL_POLICIES` for the IMMEDIATE parent.
 * - Blocks all inherited mutating tools (inherited parent tools must have `Mutates === false`).
 * - Leaf definitions always win on tool name collision.
 * - Revision hashing belongs to the leaf alone (`ComputeLeafRevisionHash` never falls back to parent).
 */
export function BuildImmutableArtifactDispatchTable(params: {
    LeafTypeID: string;
    Catalog: readonly ArtifactTypeDispatchNode[];
    ResolveLibraryByClass: (className: string) => ClassifiedArtifactToolLibraryLike | null;
    ResolveParentAdapter?: (childTypeName: string, parentTypeName: string) => ArtifactLeafParentAdapter | null;
}): ImmutableArtifactDispatchTableResult {
    const errors: string[] = [];
    const byId = new Map<string, ArtifactTypeDispatchNode>();
    for (const node of params.Catalog) {
        const key = NormalizeUUID(node.ID);
        if (key) byId.set(key, node);
    }

    const leafKey = NormalizeUUID(params.LeafTypeID);
    const leaf = leafKey ? byId.get(leafKey) : undefined;
    if (!leaf) {
        return {
            Valid: false,
            LeafTypeName: '',
            Entries: new Map(),
            ComputeLeafRevisionHash: null,
            Errors: [`Trusted leaf artifact type "${params.LeafTypeID}" not found in catalog.`],
        };
    }

    // Verify ParentID chain is acyclic and complete.
    const visited = new Set<string>();
    let cursor: ArtifactTypeDispatchNode | undefined = leaf;
    while (cursor) {
        const key = NormalizeUUID(cursor.ID);
        if (visited.has(key)) {
            errors.push(`Metadata ParentID cycle detected involving "${cursor.Name}".`);
            break;
        }
        visited.add(key);
        const parentKey = NormalizeUUID(cursor.ParentID);
        if (!parentKey) break;
        const parent = byId.get(parentKey);
        if (!parent) {
            errors.push(`Missing parent artifact type "${cursor.ParentID}" referenced by "${cursor.Name}".`);
            break;
        }
        cursor = parent;
    }

    const leafNorm = normalizeName(leaf.Name);
    const isProtected = PROTECTED_LEAF_TYPES.has(leafNorm);
    const policy = GetArtifactParentToolPolicy(leaf.Name);

    const leafClassName = leaf.ToolLibraryClass?.trim() || null;
    const leafLibrary = leafClassName ? params.ResolveLibraryByClass(leafClassName) : null;

    if (isProtected && !leafLibrary) {
        errors.push(`Protected leaf "${leaf.Name}" is missing its registered ToolLibraryClass "${leafClassName ?? '(none)'}".`);
    } else if (leafClassName && !leafLibrary) {
        errors.push(`Configured ToolLibraryClass "${leafClassName}" for "${leaf.Name}" could not be resolved.`);
    }

    const entries = new Map<string, BoundArtifactToolEntry>();

    // 1. Register leaf tools first (leaf definitions always win).
    if (leafLibrary) {
        const leafTools = leafLibrary.GetToolList();
        const catalogCheck = ValidateArtifactToolCatalog(leafTools);
        if (!catalogCheck.Valid) {
            for (const issue of catalogCheck.Issues) {
                errors.push(`Leaf "${leaf.Name}" tool error: ${issue.Message}`);
            }
        } else {
            for (const tool of leafTools) {
                entries.set(tool.name, {
                    ToolName: tool.name,
                    Source: 'leaf',
                    SourceTypeName: leaf.Name,
                    Definition: tool,
                    Library: leafLibrary,
                });
            }
        }
    }

    // 2. Register opt-in tools from the IMMEDIATE parent only (zero grandparent propagation).
    const immediateParentKey = NormalizeUUID(leaf.ParentID);
    const immediateParent = immediateParentKey ? byId.get(immediateParentKey) : undefined;
    if (policy && immediateParent && normalizeName(immediateParent.Name) === normalizeName(policy.ImmediateParentTypeName)) {
        const parentClassName = immediateParent.ToolLibraryClass?.trim() || null;
        const parentLibrary = parentClassName ? params.ResolveLibraryByClass(parentClassName) : null;

        if (parentLibrary) {
            const parentTools = parentLibrary.GetToolList();
            const parentCheck = ValidateArtifactToolCatalog(parentTools);
            if (!parentCheck.Valid) {
                for (const issue of parentCheck.Issues) {
                    errors.push(`Immediate parent "${immediateParent.Name}" tool error: ${issue.Message}`);
                }
            } else {
                const adapter = policy.RequiresAdapter
                    ? (params.ResolveParentAdapter?.(leaf.Name, immediateParent.Name) ?? null)
                    : undefined;
                if (policy.RequiresAdapter && !adapter) {
                    errors.push(`Child "${leaf.Name}" requires an explicit representation adapter for immediate parent "${immediateParent.Name}".`);
                } else {
                    const allowedSet = new Set(policy.AllowedParentTools);
                    for (const tool of parentTools) {
                        if (!allowedSet.has(tool.name)) continue;
                        if (entries.has(tool.name)) continue; // Leaf wins on name collision.
                        if (tool.Mutates) {
                            errors.push(`Refused to inherit mutating parent tool "${tool.name}" from "${immediateParent.Name}" into "${leaf.Name}".`);
                            continue;
                        }
                        entries.set(tool.name, {
                            ToolName: tool.name,
                            Source: 'immediate-parent',
                            SourceTypeName: immediateParent.Name,
                            Definition: tool,
                            Library: parentLibrary,
                            ...(adapter ? { Adapter: adapter } : {}),
                        });
                    }
                }
            }
        } else if (policy.AllowWithoutLeafLibrary && !leafLibrary) {
            errors.push(`Immediate parent "${immediateParent.Name}" library "${parentClassName ?? '(none)'}" is unavailable for "${leaf.Name}".`);
        }
    }

    const computeLeafHash =
        leafLibrary && typeof leafLibrary.ComputeRevisionHash === 'function'
            ? (content: string) => leafLibrary.ComputeRevisionHash!(content)
            : null;

    if (errors.length > 0) {
        return {
            Valid: false,
            LeafTypeName: leaf.Name,
            Entries: new Map(),
            ComputeLeafRevisionHash: null,
            Errors: errors,
        };
    }

    return {
        Valid: true,
        LeafTypeName: leaf.Name,
        Entries: entries,
        ComputeLeafRevisionHash: computeLeafHash,
        Errors: [],
    };
}

/**
 * Dispatches a tool call against a validated immutable dispatch table, applying any leaf→parent
 * representation adapter automatically and failing closed for unlisted tools (§4.3).
 */
export async function DispatchArtifactToolFromTable(
    table: ImmutableArtifactDispatchTableResult,
    toolName: string,
    input: ArtifactToolArgs,
    artifactContent: string | Buffer,
    context?: ArtifactToolExecutionContext,
): Promise<ArtifactToolResult> {
    if (!table.Valid) {
        return {
            success: false,
            data: undefined,
            errorMessage: `Dispatch table for "${table.LeafTypeName}" is invalid: ${table.Errors.join(' ')}`,
        };
    }
    const entry = table.Entries.get(toolName);
    if (!entry) {
        return {
            success: false,
            data: undefined,
            errorMessage: `Tool "${toolName}" is not permitted for leaf type "${table.LeafTypeName}".`,
        };
    }
    if (entry.Source === 'immediate-parent' && entry.Adapter) {
        const adapted = entry.Adapter.AdaptContentForParent(artifactContent);
        if (adapted.Success === false) {
            return { success: false, data: undefined, errorMessage: adapted.ErrorMessage };
        }
        const rawResult = await entry.Library.InvokeTool(toolName, input, adapted.ParentContent, context);
        return entry.Adapter.AdaptResultForChild ? entry.Adapter.AdaptResultForChild(rawResult, adapted.ChildRevision) : rawResult;
    }
    return entry.Library.InvokeTool(toolName, input, artifactContent, context);
}
