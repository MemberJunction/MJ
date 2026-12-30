/**
 * @fileoverview Shared governed-artifact dispatch, library resolution, Diagram initial-content
 * creation, and pre/post tool authorization helpers extracted to keep `GovernedArtifactService`
 * and `ArtifactToolManager` below the file-line-limit ratchet (§4.1–4.3).
 */
import { randomUUID } from 'node:crypto';
import { EscapeSQLString, IndexByUUID, IsValidUUID, MJGlobal, NormalizeUUID } from '@memberjunction/global';
import { LogError, RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { ActionOutputTrustLevel } from '@memberjunction/actions-base';
import {
    ArtifactMetadataEngine,
    type MJArtifactTypeEntity,
    type MJConversationDetailEntity,
    type MJConversationEntity,
} from '@memberjunction/core-entities';
import {
    DeleteStoredArtifactSuggestions,
    GetStoredArtifactSuggestions,
    SetStoredArtifactSuggestions,
    type ArtifactSuggestionRecord,
} from './artifact-comment-suggestion-helper';
import {
    BaseArtifactToolLibrary,
    ValidateJsonAgainstSchemaSubset,
    type ArtifactToolArgs,
    type ArtifactToolDefinition,
    type ArtifactToolExecutionContext,
    type JsonSchemaSubset,
} from '@memberjunction/ai-core-plus';
import {
    DIAGRAM_SCHEMA_VERSION,
    NormalizeDiagramDocument,
    ParseDiagramJson,
    SerializeDiagramJson,
} from '@memberjunction/diagram-core';
import {
    AuthorizeArtifactToolInvocation,
    FailClosedArtifactToolLibrary,
    FilteredArtifactToolLibrary,
    PARENT_TOOL_INHERITANCE_POLICY,
    PROTECTED_LEAF_ARTIFACT_TYPES,
    ResolveValidatedToolDefinition,
    type GovernedToolLibraryWithHash,
} from './artifact-inheritance-policy';
import { CSVToolLibrary } from './CSVToolLibrary';
import { DataSnapshotToolLibrary } from './DataSnapshotToolLibrary';
import { DiagramToolLibrary } from './DiagramToolLibrary';
import { DocumentToolLibrary } from './DocumentToolLibrary';
import { DocxToolLibrary } from './DocxToolLibrary';
import { JSONToolLibrary } from './JSONToolLibrary';
import { MediaToolLibrary } from './MediaToolLibrary';
import {
    ResolveMediaArtifactToolLibraryFallback,
    ResolveMediaCanonicalArtifactTypeName,
} from './media-tool-helpers';
import { PDFToolLibrary } from './PDFToolLibrary';
import { SearchResultSetToolLibrary } from './SearchResultSetToolLibrary';
import { SlideDeckToolLibrary } from './SlideDeckToolLibrary';
import { SpreadsheetToolLibrary } from './SpreadsheetToolLibrary';
import { TextToolLibrary } from './TextToolLibrary';
import { WhiteboardToolLibrary } from './WhiteboardToolLibrary';
import { WorkflowToolLibrary } from './WorkflowToolLibrary';

export const DIAGRAM_MIME_TYPE = 'application/vnd.mj.diagram+json';

/** Resolves whether a tool mutates persistent artifact state using typed tool definitions (§4.1). */
export function IsMutatingArtifactToolByDefinition(
    toolName: string,
    resolvedLibrary?: BaseArtifactToolLibrary,
): boolean {
    const trimmed = (toolName ?? '').trim();
    if (!trimmed) return true;
    if (trimmed === 'reload_artifact') return false;
    if (resolvedLibrary) {
        const resolved = ResolveValidatedToolDefinition(resolvedLibrary, trimmed);
        return resolved.Definition ? resolved.Definition.Mutates : true;
    }
    const libraries: BaseArtifactToolLibrary[] = [
        new DocumentToolLibrary(),
        new SpreadsheetToolLibrary(),
        new SlideDeckToolLibrary(),
        new DiagramToolLibrary(),
        new WorkflowToolLibrary(),
        new MediaToolLibrary(),
        new WhiteboardToolLibrary(),
        new JSONToolLibrary(),
        new DataSnapshotToolLibrary(),
        new SearchResultSetToolLibrary(),
        new CSVToolLibrary(),
        new TextToolLibrary(),
        new PDFToolLibrary(),
        new DocxToolLibrary(),
    ];
    let seenRead = false;
    for (const lib of libraries) {
        const resolved = ResolveValidatedToolDefinition(lib, trimmed);
        if (!resolved.Definition) continue;
        if (resolved.Definition.Mutates) return true;
        seenRead = true;
    }
    return !seenRead;
}

/** Resolves the leaf artifact tool library for a type name or class key. */
export function ResolveLeafArtifactToolLibrary(
    typeName: string,
    toolLibraryClass?: string,
): GovernedToolLibraryWithHash {
    if (toolLibraryClass) {
        const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseArtifactToolLibrary>(
            BaseArtifactToolLibrary,
            toolLibraryClass,
        );
        if (instance) return instance;
    }
    const mediaFallback = ResolveMediaArtifactToolLibraryFallback(typeName, () => new MediaToolLibrary());
    if (mediaFallback) return mediaFallback;
    const lower = (typeName ?? '').toLowerCase();
    if (lower.includes('search')) return new SearchResultSetToolLibrary();
    if (lower.includes('csv')) return new CSVToolLibrary();
    if (lower.includes('pdf')) {
        return MJGlobal.Instance.ClassFactory.CreateInstance<BaseArtifactToolLibrary>(BaseArtifactToolLibrary, 'PDFToolLibrary') ?? new PDFToolLibrary();
    }
    if (lower.includes('word') || lower.includes('docx')) {
        return MJGlobal.Instance.ClassFactory.CreateInstance<BaseArtifactToolLibrary>(BaseArtifactToolLibrary, 'DocxToolLibrary') ?? new DocxToolLibrary();
    }
    if (lower.includes('excel') || lower.includes('xlsx') || lower.includes('spreadsheet') || lower.includes('sheet')) {
        return MJGlobal.Instance.ClassFactory.CreateInstance<BaseArtifactToolLibrary>(BaseArtifactToolLibrary, 'SpreadsheetToolLibrary') ?? new SpreadsheetToolLibrary();
    }
    if (lower.includes('presentation') || lower.includes('slide') || lower.includes('deck')) {
        return MJGlobal.Instance.ClassFactory.CreateInstance<BaseArtifactToolLibrary>(BaseArtifactToolLibrary, 'SlideDeckToolLibrary') ?? new SlideDeckToolLibrary();
    }
    if (lower === 'diagram' || lower.includes('diagram')) {
        return MJGlobal.Instance.ClassFactory.CreateInstance<BaseArtifactToolLibrary>(BaseArtifactToolLibrary, 'DiagramToolLibrary') ?? new DiagramToolLibrary();
    }
    if (lower === 'workflow' || lower.includes('workflow')) {
        return MJGlobal.Instance.ClassFactory.CreateInstance<BaseArtifactToolLibrary>(BaseArtifactToolLibrary, 'WorkflowToolLibrary') ?? new WorkflowToolLibrary();
    }
    if (lower.includes('whiteboard')) {
        return MJGlobal.Instance.ClassFactory.CreateInstance<BaseArtifactToolLibrary>(BaseArtifactToolLibrary, 'WhiteboardToolLibrary') ?? new WhiteboardToolLibrary();
    }
    if (lower.includes('markdown')) {
        return MJGlobal.Instance.ClassFactory.CreateInstance<BaseArtifactToolLibrary>(BaseArtifactToolLibrary, 'DocumentToolLibrary') ?? new DocumentToolLibrary();
    }
    if (lower.includes('json')) return new JSONToolLibrary();
    if (lower.includes('data') || lower.includes('snapshot')) return new DataSnapshotToolLibrary();
    if (lower.includes('document')) {
        return MJGlobal.Instance.ClassFactory.CreateInstance<BaseArtifactToolLibrary>(BaseArtifactToolLibrary, 'DocumentToolLibrary') ?? new DocumentToolLibrary();
    }
    return new TextToolLibrary();
}

/**
 * Resolves an immutable opt-in filtered tool library for a trusted leaf artifact type (§4.3).
 * Enforces immediate-parent opt-in policy only, leaf-only revision hashing, cycle detection,
 * and fail-closed behavior for missing protected leaves (`Diagram`, `Workflow`).
 */
export function ResolveGovernedArtifactLibrary(
    rawTypeName: string,
    normalizedName: string,
    toolLibraryClass?: string,
    resolveLeafFallback: (name: string, className?: string) => BaseArtifactToolLibrary = ResolveLeafArtifactToolLibrary,
): GovernedToolLibraryWithHash {
    const leafLower = normalizedName.toLowerCase();
    const isProtectedLeaf = PROTECTED_LEAF_ARTIFACT_TYPES.has(leafLower);
    const engine = ArtifactMetadataEngine.Instance;
    const allTypes = engine.ArtifactTypes ?? [];

    const instantiateClass = (className: string): BaseArtifactToolLibrary | null => {
        const hasReg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseArtifactToolLibrary, className);
        return hasReg
            ? MJGlobal.Instance.ClassFactory.CreateInstance<BaseArtifactToolLibrary>(BaseArtifactToolLibrary, className)
            : null;
    };

    if (allTypes.length > 0) {
        const typesById = IndexByUUID(allTypes);
        const leafEntity = engine.FindArtifactType(normalizedName) ?? engine.FindArtifactType(rawTypeName);
        if (leafEntity) {
            const visited = new Set<string>();
            let cursor: MJArtifactTypeEntity | undefined = leafEntity;
            while (cursor) {
                const normId = NormalizeUUID(cursor.ID);
                if (visited.has(normId)) {
                    return new FailClosedArtifactToolLibrary(
                        normalizedName,
                        'Artifact type metadata contains a parent inheritance cycle.',
                    );
                }
                visited.add(normId);
                cursor = cursor.ParentID ? typesById.Get(cursor.ParentID) : undefined;
            }

            const effectiveLeafClass = (leafEntity.ToolLibraryClass ?? toolLibraryClass ?? '').trim() || undefined;
            let leafLib: GovernedToolLibraryWithHash | null = null;
            if (effectiveLeafClass) {
                const created = instantiateClass(effectiveLeafClass);
                if (created) {
                    leafLib = created;
                } else if (isProtectedLeaf) {
                    return new FailClosedArtifactToolLibrary(
                        normalizedName,
                        `Protected leaf tool library "${effectiveLeafClass}" is not registered.`,
                    );
                } else {
                    leafLib = resolveLeafFallback(normalizedName, effectiveLeafClass);
                }
            } else if (isProtectedLeaf) {
                return new FailClosedArtifactToolLibrary(
                    normalizedName,
                    `Protected leaf artifact type "${normalizedName}" has no ToolLibraryClass configured.`,
                );
            } else if (!PARENT_TOOL_INHERITANCE_POLICY[leafLower]) {
                leafLib = resolveLeafFallback(normalizedName);
            }

            const immediateParent = leafEntity.ParentID ? typesById.Get(leafEntity.ParentID) : undefined;
            let parentLib: BaseArtifactToolLibrary | null = null;
            if (immediateParent) {
                const parentClass = (immediateParent.ToolLibraryClass ?? '').trim() || undefined;
                parentLib = parentClass
                    ? (instantiateClass(parentClass) ?? resolveLeafFallback(immediateParent.Name, parentClass))
                    : resolveLeafFallback(immediateParent.Name);
            }
            return new FilteredArtifactToolLibrary({
                LeafTypeName: leafEntity.Name,
                LeafLibrary: leafLib,
                ParentTypeName: immediateParent?.Name,
                ParentLibrary: parentLib,
            });
        }
    }

    let leafLib: GovernedToolLibraryWithHash | null = null;
    if (toolLibraryClass) {
        const created = instantiateClass(toolLibraryClass);
        if (created) {
            leafLib = created;
        } else if (isProtectedLeaf) {
            return new FailClosedArtifactToolLibrary(
                normalizedName,
                `Protected leaf tool library "${toolLibraryClass}" is not registered.`,
            );
        } else {
            leafLib = resolveLeafFallback(normalizedName, toolLibraryClass);
        }
    } else if (leafLower !== 'marketing content' && leafLower !== 'research content') {
        leafLib = resolveLeafFallback(normalizedName);
    }

    const policy = PARENT_TOOL_INHERITANCE_POLICY[leafLower];
    const parentLib = policy ? resolveLeafFallback(policy.ExpectedParentTypeName) : null;
    return new FilteredArtifactToolLibrary({
        LeafTypeName: normalizedName,
        LeafLibrary: leafLib,
        ParentTypeName: policy?.ExpectedParentTypeName,
        ParentLibrary: parentLib,
    });
}

/** Builds normalized canonical Diagram JSON for newly created Diagram artifacts (§4.3). */
export function BuildInitialDiagramArtifactContent(
    title: string,
    providedContent?: string | ArtifactToolArgs,
): { content: string; mimeType: string } {
    if (typeof providedContent === 'string' && providedContent.trim()) {
        const parsed = NormalizeDiagramDocument(ParseDiagramJson(providedContent));
        return { content: SerializeDiagramJson(parsed, false), mimeType: DIAGRAM_MIME_TYPE };
    }
    if (providedContent && typeof providedContent === 'object') {
        const parsed = NormalizeDiagramDocument(ParseDiagramJson(JSON.stringify(providedContent)));
        return { content: SerializeDiagramJson(parsed, false), mimeType: DIAGRAM_MIME_TYPE };
    }
    const emptyDiagram = NormalizeDiagramDocument({
        SchemaVersion: DIAGRAM_SCHEMA_VERSION,
        ID: randomUUID(),
        Title: title,
        Direction: 'vertical',
        DefaultRouting: 'orthogonal',
        Pages: [{ ID: 'page-1', Name: 'Page 1', Order: 0 }],
        Layers: [{ ID: 'layer-1', PageID: 'page-1', Name: 'Layer 1', Order: 0, Visible: true, Locked: false }],
        Nodes: [],
        Edges: [],
        Groups: [],
        Annotations: [],
    });
    return { content: SerializeDiagramJson(emptyDiagram, false), mimeType: DIAGRAM_MIME_TYPE };
}

/** Pre-validates tool definition, input schema, and authorization for a single governed invocation (§4.1, §4.3). */
export function PrevalidateGovernedToolInvocation(params: {
    Library: BaseArtifactToolLibrary;
    ToolName: string;
    LeafTypeName: string;
    Permissions?: { CanRead: boolean; CanEdit: boolean };
    Context?: ArtifactToolExecutionContext;
    Mode: 'inspect' | 'mutate' | 'session';
    Input?: ArtifactToolArgs;
}): { Allowed: boolean; Definition?: ArtifactToolDefinition; ErrorMessage?: string } {
    const resolvedDef = ResolveValidatedToolDefinition(params.Library, params.ToolName);
    if (!resolvedDef.Definition) {
        return {
            Allowed: false,
            ErrorMessage:
                resolvedDef.ErrorMessage ??
                `Tool '${params.ToolName}' is not permitted on artifact type '${params.LeafTypeName}'.`,
        };
    }
    const auth = AuthorizeArtifactToolInvocation({
        Definition: resolvedDef.Definition,
        LeafTypeName: params.LeafTypeName,
        Permissions: params.Permissions,
        Context: params.Context,
        Mode: params.Mode,
    });
    if (!auth.Allowed) {
        return { Allowed: false, ErrorMessage: auth.ErrorMessage };
    }
    if (params.Input !== undefined && resolvedDef.Definition.inputSchema) {
        const schemaErrors = ValidateJsonAgainstSchemaSubset(
            params.Input,
            resolvedDef.Definition.inputSchema as JsonSchemaSubset,
            '$',
        );
        if (schemaErrors.length > 0) {
            return {
                Allowed: false,
                ErrorMessage: `Invalid parameters for tool '${params.ToolName}': ${schemaErrors.join('; ')}`,
            };
        }
    }
    return { Allowed: true, Definition: resolvedDef.Definition };
}

/** Validates post-execution persistent mutations returned by a tool call (§4.1). */
export function ValidatePostExecutionToolMutation(params: {
    ToolName: string;
    Definition?: ArtifactToolDefinition;
    HasContentMutation: boolean;
    HasConfigPatchMutation: boolean;
    Permissions?: { CanRead: boolean; CanEdit: boolean };
}): string | null {
    if (params.HasContentMutation && params.Permissions && !params.Permissions.CanEdit) {
        return 'Permission denied: user does not have edit access to this artifact';
    }
    if (params.Definition && !params.Definition.Mutates) {
        return `Read-only tool '${params.ToolName}' attempted to return a persistent mutation and was blocked.`;
    }
    if (params.HasConfigPatchMutation && params.Permissions && !params.Permissions.CanEdit) {
        return 'Permission denied: user does not have edit access to modify artifact configuration';
    }
    return null;
}

/** Resolves the authoritative AgentID for a Workflow run when omitted from the action route (§4.3). */
export async function ResolveTrustedWorkflowAgentId(params: {
    Provider: IMetadataProvider;
    ContextUser: UserInfo;
    ArtifactTypeName: string;
    ExplicitAgentId?: string;
    AgentRunId?: string;
}): Promise<string | undefined> {
    const trimmedExplicit = params.ExplicitAgentId?.trim();
    if (trimmedExplicit) return trimmedExplicit;
    if (params.ArtifactTypeName.trim().toLowerCase() !== 'workflow') return undefined;
    const trimmedRunId = params.AgentRunId?.trim();
    if (!trimmedRunId || !IsValidUUID(trimmedRunId)) return undefined;
    try {
        const rv = RunView.FromMetadataProvider(params.Provider);
        const res = await rv.RunView<{ ID: string; AgentID?: string | null }>(
            {
                EntityName: 'MJ: AI Agent Runs',
                ExtraFilter: `ID='${EscapeSQLString(trimmedRunId)}'`,
                Fields: ['ID', 'AgentID'],
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
            },
            params.ContextUser,
        );
        const row = res.Success ? res.Results?.[0] : undefined;
        return typeof row?.AgentID === 'string' && row.AgentID.trim() ? row.AgentID.trim() : undefined;
    } catch {
        return undefined;
    }
}

/** Checks per-step returned content/configuration mutations against tool permission and edit rights. */
export function ValidateGovernedStepMutationOutput(params: {
    ToolName: string;
    Definition?: ArtifactToolDefinition;
    RawData: ArtifactToolArgs;
    Permissions?: { CanRead: boolean; CanEdit: boolean };
}): string | null {
    const hasContentMutation = typeof params.RawData.updatedContent === 'string';
    const hasConfigMutation =
        params.RawData.configurationPatch !== null &&
        typeof params.RawData.configurationPatch === 'object' &&
        !Array.isArray(params.RawData.configurationPatch);
    if (!hasContentMutation && !hasConfigMutation) return null;
    if (hasContentMutation && params.Permissions && !params.Permissions.CanEdit) {
        return 'Permission denied: user lacks Edit access to modify artifact content.';
    }
    return ValidatePostExecutionToolMutation({
        ToolName: params.ToolName,
        Definition: params.Definition,
        HasContentMutation: hasContentMutation,
        HasConfigPatchMutation: hasConfigMutation,
        Permissions: params.Permissions,
    });
}

/** Validates aggregated content/configuration changes before persisting a governed mutation batch. */
export function ValidateFinalGovernedMutationPermissions(params: {
    ArtifactId: string;
    HasContentChange: boolean;
    HasConfigurationPatch: boolean;
    CanEdit: boolean;
    Definitions: readonly ArtifactToolDefinition[];
}): string | null {
    if (params.HasContentChange && !params.CanEdit) {
        return `Permission denied: user lacks Edit access to modify content of artifact '${params.ArtifactId}'.`;
    }
    if (params.HasConfigurationPatch && !params.CanEdit) {
        return `Permission denied: user lacks Edit access to update configuration of artifact '${params.ArtifactId}'.`;
    }
    return null;
}

/** Point-in-time snapshot of an artifact's in-process suggestion cache used for persistence rollback. */
export interface ArtifactSuggestionStoreSnapshot {
    Key: string;
    Suggestions: ArtifactSuggestionRecord[];
}

/** Captures the current in-process suggestion store entry for `artifactId` so failed persistence can roll it back. */
export function SnapshotStoredArtifactSuggestionsForArtifact(
    artifactId: string | undefined,
): ArtifactSuggestionStoreSnapshot | null {
    const trimmed = artifactId?.trim();
    if (!trimmed) return null;
    const key = `artifact:${NormalizeUUID(trimmed)}`;
    return { Key: key, Suggestions: GetStoredArtifactSuggestions(key) };
}

/** Restores or deletes the in-process suggestion store entry captured before a failed persistence attempt. */
export function RestoreStoredArtifactSuggestions(snapshot: ArtifactSuggestionStoreSnapshot | null): void {
    if (!snapshot) return;
    if (snapshot.Suggestions.length === 0) {
        DeleteStoredArtifactSuggestions(snapshot.Key);
        return;
    }
    SetStoredArtifactSuggestions(snapshot.Key, snapshot.Suggestions);
}

/** Deletes newly created anchored comment threads/replies when a multi-step governed mutation rolls back. */
export async function RollbackAppliedCommentOps(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    appliedComments: ReadonlyArray<{ kind: 'thread' | 'reply'; threadId?: string; commentId?: string }>,
): Promise<void> {
    for (let i = appliedComments.length - 1; i >= 0; i--) {
        const entry = appliedComments[i];
        try {
            if (entry.commentId && IsValidUUID(entry.commentId)) {
                const detail = await provider.GetEntityObject<MJConversationDetailEntity>(
                    'MJ: Conversation Details',
                    contextUser,
                );
                if (detail && (await detail.Load(entry.commentId))) {
                    await detail.Delete();
                }
            }
            if (entry.kind === 'thread' && entry.threadId && IsValidUUID(entry.threadId)) {
                const conv = await provider.GetEntityObject<MJConversationEntity>(
                    'MJ: Conversations',
                    contextUser,
                );
                if (conv && (await conv.Load(entry.threadId))) {
                    await conv.Delete();
                }
            }
        } catch (rollbackErr) {
            LogError(
                `GovernedArtifactService: comment rollback error: ${
                    rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)
                }`,
            );
        }
    }
}

/**
 * Maps user/agent aliases (`'spreadsheet'`, `'sheets'`, `'document'`, `'markdown'`, `'slides'`,
 * `'presentation'`, `'diagram'`, `'workflow'`, media types, etc.) onto canonical `MJ: Artifact Types` names.
 */
export function NormalizeCanonicalArtifactTypeName(rawType: string | undefined): string {
    const cleaned = (rawType ?? '').trim();
    const lower = cleaned.toLowerCase();
    if (
        lower === 'spreadsheet' ||
        lower === 'sheet' ||
        lower === 'sheets' ||
        lower === 'excel' ||
        lower === 'xlsx' ||
        lower === 'excel spreadsheet'
    ) {
        return 'Excel Spreadsheet';
    }
    if (
        lower === 'document' ||
        lower === 'doc' ||
        lower === 'docs' ||
        lower === 'markdown' ||
        lower === 'md' ||
        lower === 'markdown document'
    ) {
        return 'Markdown Document';
    }
    const mediaCanonical = ResolveMediaCanonicalArtifactTypeName(lower);
    if (mediaCanonical) return mediaCanonical;
    if (
        lower === 'presentation' ||
        lower === 'slides' ||
        lower === 'slide' ||
        lower === 'deck' ||
        lower === 'slide deck'
    ) {
        return 'Presentation';
    }
    if (
        lower === 'diagram' ||
        lower === 'diagrams' ||
        lower === 'mj diagram' ||
        lower === 'mj diagrams' ||
        lower === 'flowchart'
    ) {
        return 'Diagram';
    }
    if (lower === 'workflow' || lower === 'workflows') {
        return 'Workflow';
    }
    return cleaned || 'Markdown Document';
}

interface TrustTaggedArtifactLike {
    trustLevel?: ActionOutputTrustLevel;
    sourceName?: string;
    name?: string;
}

interface ResolvedArtifactTrust {
    trustLevel?: ActionOutputTrustLevel;
    sourceName?: string;
}

/** Resolves highest-severity trust boundary across source artifacts so cross-artifact tools preserve taint. */
export function MergeArtifactEntriesTrust(entries: Iterable<TrustTaggedArtifactLike>): ResolvedArtifactTrust {
    let highest: ActionOutputTrustLevel | undefined;
    let sourceName: string | undefined;
    for (const entry of entries) {
        if (entry.trustLevel === 'Untrusted') {
            return {
                trustLevel: 'Untrusted',
                ...(entry.sourceName
                    ? { sourceName: entry.sourceName }
                    : entry.name
                      ? { sourceName: `artifact:${entry.name}` }
                      : {}),
            };
        }
        if (entry.trustLevel === 'SemiTrusted' && highest == null) {
            highest = 'SemiTrusted';
            sourceName = entry.sourceName ?? (entry.name ? `artifact:${entry.name}` : undefined);
        }
    }
    if (!highest) {
        return {};
    }
    return {
        trustLevel: highest,
        ...(sourceName ? { sourceName } : {}),
    };
}

/** Combines source-artifact trust with active run taint for newly created artifacts. */
export function ResolveArtifactCreationTrust(
    sourceEntries: Iterable<TrustTaggedArtifactLike> | undefined,
    runTaint: { TrustLevel: ActionOutputTrustLevel; SourceName?: string } | undefined,
): ResolvedArtifactTrust {
    const fromEntries = sourceEntries ? MergeArtifactEntriesTrust(sourceEntries) : {};
    if (!runTaint || fromEntries.trustLevel === 'Untrusted') {
        return fromEntries;
    }
    if (runTaint.TrustLevel === 'Untrusted') {
        return { trustLevel: 'Untrusted', sourceName: runTaint.SourceName };
    }
    return fromEntries.trustLevel === 'SemiTrusted'
        ? fromEntries
        : { trustLevel: 'SemiTrusted', sourceName: runTaint.SourceName };
}
