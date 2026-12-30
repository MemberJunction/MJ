/**
 * @fileoverview Opt-in immediate-parent artifact tool inheritance policy, immutable
 * dispatch table, and shared authorization gate (§4.1, §4.3, PR1-S38).
 *
 * Rules:
 * - Every tool definition must carry explicit boolean `Mutates` and consistent `Permission`.
 * - A child type inherits ONLY the tools explicitly listed for its immediate parent type.
 * - Zero implicit grandparent propagation; absent policy means zero inherited tools.
 * - Leaf definitions always win over parent definitions.
 * - Protected leaf types (`Diagram`, `Workflow`) fail closed when their leaf library cannot load.
 * - Revision hashing belongs to the leaf alone — no ancestor hash fallback.
 * - Workflow inherits only `get_diagram_summary`, `list_elements`, `get_element`,
 *   `validate_diagram`, and `export_diagram` through `ProjectWorkflowDraftToDiagram`,
 *   mapping `revisionHash` back to the Workflow's own revision hash.
 */
import {
    BaseArtifactToolLibrary,
    ValidateArtifactToolDefinition,
    type ArtifactToolArgs,
    type ArtifactToolDefinition,
    type ArtifactToolExecutionContext,
    type ArtifactToolResult,
} from '@memberjunction/ai-core-plus';
import { SerializeDiagramJson } from '@memberjunction/diagram-core';
import type { WorkflowDraftDocument } from '@memberjunction/workflow-studio-core';
import {
    CheckWorkflowAgentManagerAuthority,
    ProjectWorkflowDraftToDiagram,
} from './workflow-visual-tools';

/** Extended library interface exposing leaf-owned canonical revision hashing. */
export interface GovernedToolLibraryWithHash extends BaseArtifactToolLibrary {
    ComputeRevisionHash?(content: string): string;
    GetToolDefinition?(toolName: string): ArtifactToolDefinition | undefined;
}

/** Explicit opt-in policy for a child artifact type's immediate parent tool exposure (§4.3). */
export interface ParentToolInheritanceRule {
    /** Expected canonical name of the immediate parent artifact type. */
    ExpectedParentTypeName: string;
    /** Exact tool names exposed from the immediate parent library. */
    AllowedParentTools: ReadonlySet<string>;
    /**
     * When true, the child type uses an incompatible domain representation and requires
     * a projection adapter before invoking any inherited parent tool.
     */
    RequiresProjectionAdapter?: boolean;
}

/** Protected leaf types that must never silently fall back to an ancestor library (§2.2, §4.3). */
export const PROTECTED_LEAF_ARTIFACT_TYPES: ReadonlySet<string> = new Set([
    'diagram',
    'workflow',
]);

/**
 * Authoritative opt-in parent inheritance table (§4.3).
 * Keys are lowercased canonical leaf artifact type names.
 */
export const PARENT_TOOL_INHERITANCE_POLICY: Readonly<Record<string, ParentToolInheritanceRule>> = Object.freeze({
    'marketing content': {
        ExpectedParentTypeName: 'JSON',
        AllowedParentTools: new Set(['get_full', 'json_path', 'json_keys', 'json_search', 'json_iterate']),
    },
    'research content': {
        ExpectedParentTypeName: 'JSON',
        AllowedParentTools: new Set(['get_full', 'json_path', 'json_keys', 'json_search', 'json_iterate']),
    },
    'search result set': {
        ExpectedParentTypeName: 'Data Snapshot',
        AllowedParentTools: new Set([
            'get_tables',
            'get_schema',
            'get_rows',
            'search_rows',
            'aggregate',
            'group_aggregate',
            'compute',
            'filter',
        ]),
    },
    diagram: {
        ExpectedParentTypeName: 'JSON',
        AllowedParentTools: new Set(['json_path', 'json_keys', 'json_search', 'json_iterate']),
    },
    workflow: {
        ExpectedParentTypeName: 'Diagram',
        AllowedParentTools: new Set([
            'get_diagram_summary',
            'list_elements',
            'get_element',
            'validate_diagram',
            'export_diagram',
        ]),
        RequiresProjectionAdapter: true,
    },
});

interface DispatchSlot {
    Definition: ArtifactToolDefinition;
    Target: 'leaf' | 'parent';
}

/**
 * Immutable dispatch library combining a leaf library with explicitly allowlisted
 * immediate-parent tools (§4.3). Never mutates after construction, validates every tool
 * definition, enforces leaf precedence, and delegates revision hashing exclusively to the leaf.
 */
export class FilteredArtifactToolLibrary extends BaseArtifactToolLibrary {
    private readonly dispatchTable: ReadonlyMap<string, DispatchSlot>;
    private readonly orderedTools: readonly ArtifactToolDefinition[];
    private readonly leafTypeName: string;
    private readonly leafLibrary: GovernedToolLibraryWithHash | null;
    private readonly parentLibrary: BaseArtifactToolLibrary | null;
    private readonly requiresWorkflowProjection: boolean;

    public constructor(params: {
        LeafTypeName: string;
        LeafLibrary: GovernedToolLibraryWithHash | null;
        ParentTypeName?: string;
        ParentLibrary?: BaseArtifactToolLibrary | null;
    }) {
        super();
        this.leafTypeName = params.LeafTypeName.trim();
        this.leafLibrary = params.LeafLibrary;
        this.parentLibrary = params.ParentLibrary ?? null;

        const leafKey = this.leafTypeName.toLowerCase();
        const rule = PARENT_TOOL_INHERITANCE_POLICY[leafKey];
        this.requiresWorkflowProjection = Boolean(
            leafKey === 'workflow' && rule?.RequiresProjectionAdapter
        );

        const table = new Map<string, DispatchSlot>();
        const ordered: ArtifactToolDefinition[] = [];

        if (this.leafLibrary) {
            for (const def of this.leafLibrary.GetToolList()) {
                const check = ValidateArtifactToolDefinition(def);
                if (!check.Valid) {
                    throw new Error(check.ErrorMessage ?? `Invalid tool definition on "${this.leafTypeName}".`);
                }
                if (!table.has(def.name)) {
                    table.set(def.name, { Definition: def, Target: 'leaf' });
                    ordered.push(def);
                }
            }
        }

        if (
            rule &&
            this.parentLibrary &&
            params.ParentTypeName &&
            params.ParentTypeName.trim().toLowerCase() === rule.ExpectedParentTypeName.toLowerCase()
        ) {
            for (const def of this.parentLibrary.GetToolList()) {
                if (!rule.AllowedParentTools.has(def.name)) continue;
                if (table.has(def.name)) continue; // Leaf always wins
                const check = ValidateArtifactToolDefinition(def);
                if (!check.Valid) {
                    throw new Error(check.ErrorMessage ?? `Invalid inherited tool definition "${def.name}".`);
                }
                table.set(def.name, { Definition: def, Target: 'parent' });
                ordered.push(def);
            }
        }

        this.dispatchTable = table;
        this.orderedTools = Object.freeze(ordered);
    }

    public override GetToolList(): ArtifactToolDefinition[] {
        return [...this.orderedTools];
    }

    /** Returns the winning validated definition for `toolName`, or `undefined` if not exposed. */
    public GetToolDefinition(toolName: string): ArtifactToolDefinition | undefined {
        const direct = this.dispatchTable.get(toolName)?.Definition;
        if (direct) return direct;
        const leafGetter = (this.leafLibrary as GovernedToolLibraryWithHash | null)?.GetToolDefinition;
        if (typeof leafGetter === 'function') {
            return leafGetter.call(this.leafLibrary, toolName);
        }
        return undefined;
    }

    /** Leaf-only revision hash — never falls back to parent/ancestor hashing (§4.3). */
    public ComputeRevisionHash(content: string): string {
        if (this.leafLibrary && typeof this.leafLibrary.ComputeRevisionHash === 'function') {
            return this.leafLibrary.ComputeRevisionHash(content);
        }
        return '';
    }

    public override async InvokeTool(
        toolName: string,
        input: ArtifactToolArgs,
        artifactContent: string | Buffer,
        context?: ArtifactToolExecutionContext
    ): Promise<ArtifactToolResult> {
        let slot = this.dispatchTable.get(toolName);
        if (!slot && this.leafLibrary) {
            const leafGetter = this.leafLibrary.GetToolDefinition;
            const aliasedDef = typeof leafGetter === 'function' ? leafGetter.call(this.leafLibrary, toolName) : undefined;
            if (aliasedDef) {
                slot = { Definition: aliasedDef, Target: 'leaf' };
            }
        }
        if (!slot) {
            return {
                success: false,
                data: null,
                errorMessage: `Tool "${toolName}" is not permitted or not defined for artifact type "${this.leafTypeName}".`,
            };
        }

        const validation = ValidateArtifactToolDefinition(slot.Definition);
        if (!validation.Valid) {
            return {
                success: false,
                data: null,
                errorMessage: validation.ErrorMessage ?? `Tool "${toolName}" has an invalid classification.`,
            };
        }

        if (slot.Target === 'leaf') {
            if (!this.leafLibrary) {
                return {
                    success: false,
                    data: null,
                    errorMessage: `Leaf tool library unavailable for "${this.leafTypeName}".`,
                };
            }
            return this.leafLibrary.InvokeTool(toolName, input, artifactContent, context);
        }

        if (!this.parentLibrary) {
            return {
                success: false,
                data: null,
                errorMessage: `Parent tool library unavailable for "${toolName}".`,
            };
        }

        if (this.requiresWorkflowProjection) {
            return this.invokeProjectedWorkflowParentTool(toolName, input, artifactContent, context);
        }

        return this.parentLibrary.InvokeTool(toolName, input, artifactContent, context);
    }

    private async invokeProjectedWorkflowParentTool(
        toolName: string,
        input: ArtifactToolArgs,
        artifactContent: string | Buffer,
        context?: ArtifactToolExecutionContext
    ): Promise<ArtifactToolResult> {
        if (!this.parentLibrary) {
            return { success: false, data: null, errorMessage: 'Diagram parent library unavailable for Workflow projection.' };
        }
        const rawStr = typeof artifactContent === 'string' ? artifactContent : artifactContent.toString('utf-8');
        let draft: WorkflowDraftDocument;
        try {
            draft = JSON.parse(rawStr) as WorkflowDraftDocument;
        } catch {
            return { success: false, data: null, errorMessage: 'Workflow artifact content is not valid JSON.' };
        }
        if (draft.Kind !== 'Flow' || draft.SchemaVersion !== 1) {
            return { success: false, data: null, errorMessage: 'Expected a valid v1 Flow workflow draft.' };
        }

        const projected = ProjectWorkflowDraftToDiagram(draft);
        const projectedJson = SerializeDiagramJson(projected, false);
        const res = await this.parentLibrary.InvokeTool(toolName, input, projectedJson, context);
        if (!res.success) {
            return res;
        }

        // Map revisionHash back to the Workflow leaf's own canonical revision hash (§4.3).
        const workflowRevHash = this.ComputeRevisionHash(rawStr);
        if (res.data && typeof res.data === 'object' && !Array.isArray(res.data)) {
            const dataCopy: ArtifactToolArgs = { ...(res.data as ArtifactToolArgs) };
            if ('revisionHash' in dataCopy) {
                dataCopy.revisionHash = workflowRevHash;
            }
            dataCopy.workflowRevision = draft.Revision;
            return { success: true, data: dataCopy };
        }
        return res;
    }

    protected override getSubclassToolList(): ArtifactToolDefinition[] {
        return [];
    }

    protected override async invokeSubclassTool(): Promise<ArtifactToolResult> {
        return {
            success: false,
            data: null,
            errorMessage: 'FilteredArtifactToolLibrary dispatches via InvokeTool.',
        };
    }
}

/**
 * Closed-fail library returned when a protected leaf type (`Diagram`, `Workflow`)
 * is missing its leaf class or has a cyclic/invalid metadata chain (§2.2, §4.3).
 */
export class FailClosedArtifactToolLibrary extends BaseArtifactToolLibrary {
    public constructor(
        private readonly typeName: string,
        private readonly reason: string
    ) {
        super();
    }

    public override GetToolList(): ArtifactToolDefinition[] {
        return [];
    }

    public override async InvokeTool(toolName: string): Promise<ArtifactToolResult> {
        return {
            success: false,
            data: null,
            errorMessage: `Artifact type "${this.typeName}" cannot execute "${toolName}": ${this.reason}`,
        };
    }
}

/** Looks up and validates the winning `ArtifactToolDefinition` on any `BaseArtifactToolLibrary`. */
export function ResolveValidatedToolDefinition(
    library: BaseArtifactToolLibrary,
    toolName: string
): { Definition?: ArtifactToolDefinition; ErrorMessage?: string } {
    const trimmed = toolName.trim();
    if (!trimmed) {
        return { ErrorMessage: 'Tool name must be non-empty.' };
    }
    const fastGetter = (library as GovernedToolLibraryWithHash).GetToolDefinition;
    let found: ArtifactToolDefinition | undefined;
    if (typeof fastGetter === 'function') {
        found = fastGetter.call(library, trimmed);
    } else {
        try {
            found = library.GetToolList().find((def) => def.name === trimmed);
        } catch (err) {
            return { ErrorMessage: err instanceof Error ? err.message : 'Failed to read library tool catalog.' };
        }
    }
    if (!found) {
        return { ErrorMessage: `Tool "${trimmed}" is not defined or not permitted for this artifact.` };
    }
    const check = ValidateArtifactToolDefinition(found);
    if (!check.Valid) {
        return { ErrorMessage: check.ErrorMessage ?? `Tool "${trimmed}" has an invalid classification.` };
    }
    return { Definition: found };
}

/** Result of the unified pre-execution authorization check (§4.1, §4.3). */
export interface ArtifactToolAuthDecision {
    Allowed: boolean;
    ErrorMessage?: string;
}

/**
 * Unified pre-execution authorization gate enforced across GAS Inspect/Mutate,
 * ATM tool calls, initial operations, and secondary routes (§4.1, §4.3).
 */
export function AuthorizeArtifactToolInvocation(params: {
    Definition: ArtifactToolDefinition;
    LeafTypeName: string;
    Permissions?: { CanRead: boolean; CanEdit: boolean };
    Context?: ArtifactToolExecutionContext;
    Mode: 'inspect' | 'mutate' | 'session';
}): ArtifactToolAuthDecision {
    const { Definition, LeafTypeName, Permissions, Context, Mode } = params;
    const valid = ValidateArtifactToolDefinition(Definition);
    if (!valid.Valid) {
        return { Allowed: false, ErrorMessage: valid.ErrorMessage };
    }

    if (Mode === 'inspect' && Definition.Mutates) {
        return {
            Allowed: false,
            ErrorMessage: `InspectGovernedArtifact refuses mutating tool '${Definition.name}' (Permission='${Definition.Permission}'). Use MutateGovernedArtifact instead.`,
        };
    }

    const leafLower = LeafTypeName.trim().toLowerCase();

    if (Permissions) {
        switch (Definition.Permission) {
            case 'read':
                if (!Permissions.CanRead) {
                    return { Allowed: false, ErrorMessage: 'Permission denied: user does not have read access to this artifact' };
                }
                break;
            case 'edit':
                if (!Permissions.CanEdit) {
                    return { Allowed: false, ErrorMessage: 'Permission denied: user does not have edit access to this artifact' };
                }
                break;
            case 'comment':
            case 'resolve-thread':
                if (!Permissions.CanRead) {
                    return { Allowed: false, ErrorMessage: 'Permission denied: user does not have read access to comment on this artifact.' };
                }
                break;
            case 'propose':
                // Version-saving artifact tool routes persist via MJ: Artifact Versions (which requires CanEdit);
                // comment-only reviewers must use the separate server proposal operation (§4.1).
                if (!Permissions.CanEdit) {
                    return {
                        Allowed: false,
                        ErrorMessage:
                            leafLower === 'workflow'
                                ? 'Permission denied: workflow proposals require edit access.'
                                : 'Permission denied: user does not have edit access to propose suggestions on this artifact.',
                    };
                }
                break;
            case 'create-draft':
                break;
        }
    }

    // Workflow mutating tools (except comments/thread resolution) strictly require Agent Manager (§4.1, §4.3).
    if (
        leafLower === 'workflow' &&
        Definition.Mutates &&
        Definition.Permission !== 'comment' &&
        Definition.Permission !== 'resolve-thread'
    ) {
        const auth = CheckWorkflowAgentManagerAuthority(Context, Definition.Permission !== 'create-draft');
        if (!auth.Allowed) {
            return { Allowed: false, ErrorMessage: auth.ErrorMessage };
        }
    }

    return { Allowed: true };
}
