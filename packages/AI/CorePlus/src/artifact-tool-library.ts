/**
 * Base class and contract types for artifact type-specific tool libraries.
 * Each artifact type can register a subclass that provides
 * tools for agents to explore artifacts of that type.
 *
 * Tool libraries are instantiated by the ArtifactToolManager when
 * an agent run includes input artifacts of the corresponding type.
 *
 * `get_full` is provided as a default tool by this base class — it returns
 * the raw artifact content (utf-8 string passthrough, or base64 for Buffer).
 * Subclasses inherit it for free; they can override `getFull()` (and optionally
 * `getFullToolDefinition()`) when "the full content" needs domain-specific
 * transformation (e.g. PDF extracts text instead of returning binary bytes).
 *
 * These types live in ai-core-plus so they can be referenced from
 * both server and client code paths (e.g. future in-browser inference).
 */

import type { IMetadataProvider, UserInfo } from '@memberjunction/core';

/**
 * JSON-compatible recursive value type for artifact tool inputs, schemas, and payloads.
 */
export type ArtifactJsonValue =
    | string
    | number
    | boolean
    | null
    | ArtifactJsonValue[]
    | { [key: string]: ArtifactJsonValue | undefined };

/**
 * Strongly typed dictionary of JSON-compatible arguments or schema fields for artifact tools.
 */
export type ArtifactToolArgs = Record<string, ArtifactJsonValue | undefined>;

/**
 * Optional execution context supplied by host callers (e.g. `ArtifactToolManager` or
 * `GovernedArtifactService`) when invoking an artifact tool library on the server.
 * Enables live data materialization (`RefreshLiveTables`, `EvaluateMjCustomFunctions`,
 * `DocumentLiveBlockEngine`) under strict user permissions without breaking 3-arg subclasses.
 */
export interface ArtifactToolExecutionContext {
    /** Authenticated human user on whose behalf the tool is executing (enforces RLS/FLS/Query perms). */
    contextUser?: UserInfo;
    /** Trusted ID of the acting user populated by host callers (never supplied by untrusted tool input). */
    actorUserId?: string;
    /** Trusted ID of the artifact's owner populated by host callers for owner-only lock operations. */
    ownerUserId?: string;
    /** Trusted edit-permission flag populated by host callers indicating whether the actor may mutate this artifact. */
    isEditor?: boolean;
    /** Request-scoped metadata provider (preferred over falling back to global `Metadata.Provider`). */
    provider?: IMetadataProvider;
    /** Underlying `MJ: Artifacts` UUID (used for `=MJ.IMPORTRANGE` resolution and audit). */
    artifactId?: string;
    /** Active `MJ: AI Agent Runs` UUID when invoked inside an agent run. */
    agentRunId?: string;
    /** Trusted `MJ: AI Agents` UUID of the agent invoking the tool (never supplied by untrusted tool input). */
    agentId?: string;
    /** Display name of the agent invoking the tool. */
    agentName?: string;
    /** Resolves a session-scoped alpha short-ID (e.g. `"D"`) or UUID string to its real `MJ: Artifacts` UUID. */
    resolveArtifactId?: (idOrAlpha: string) => string | undefined;
    /** Resolves a session-scoped alpha short-ID (e.g. `"E"`) or UUID string to its real `MJ: Artifact Versions` UUID. */
    resolveVersionId?: (idOrAlpha: string) => string | undefined;
    /** Optional cancellation signal propagated from the owning agent run or host request. */
    cancellationToken?: AbortSignal;
}

/**
 * Required authorization capability class for an artifact tool definition (§4.1).
 * - `'read'`: Pure read/inspection/export with zero persistent effects (`Mutates: false`).
 * - `'edit'`: Mutates artifact content, locks, or accepts/rejects tracked suggestions (`Mutates: true`).
 * - `'comment'`: Creates or replies to an anchored comment thread (`Mutates: true`).
 * - `'propose'`: Creates a non-destructive Suggest-Mode proposal (`Mutates: true`).
 * - `'resolve-thread'`: Resolves or reopens an anchored comment thread (`Mutates: true`).
 * - `'create-draft'`: Creates or opens a visible draft artifact (`Mutates: true`).
 */
export type ArtifactToolPermission =
    | 'read'
    | 'edit'
    | 'comment'
    | 'propose'
    | 'resolve-thread'
    | 'create-draft';

/** Closed set of valid {@link ArtifactToolPermission} values for runtime validation. */
export const VALID_ARTIFACT_TOOL_PERMISSIONS: ReadonlySet<ArtifactToolPermission> = new Set<ArtifactToolPermission>([
    'read',
    'edit',
    'comment',
    'propose',
    'resolve-thread',
    'create-draft',
]);

export interface ArtifactToolDefinition {
    name: string;
    description: string;
    inputSchema: ArtifactToolArgs;
    /** True when invoking the tool can produce any persistent effect (content edit, draft creation, comment, proposal, or review). */
    Mutates: boolean;
    /** Minimum permission class required to authorize this tool. Must be `'read'` iff `Mutates === false`. */
    Permission: ArtifactToolPermission;
}

export interface ArtifactToolDefinitionValidationResult {
    Valid: boolean;
    ErrorMessage?: string;
}

/**
 * Validates that an {@link ArtifactToolDefinition} carries an explicit boolean `Mutates`
 * flag and a consistent {@link ArtifactToolPermission} discriminator (§4.1).
 * Rejects missing, unknown, or contradictory pairs (no fallback to read for unknown tools).
 */
export function ValidateArtifactToolDefinition(
    def: Partial<ArtifactToolDefinition> | null | undefined
): ArtifactToolDefinitionValidationResult {
    if (!def || typeof def !== 'object') {
        return { Valid: false, ErrorMessage: 'Artifact tool definition must be an object.' };
    }
    const name = typeof def.name === 'string' ? def.name.trim() : '';
    if (!name) {
        return { Valid: false, ErrorMessage: 'Artifact tool definition requires a non-empty name.' };
    }
    if (typeof def.Mutates !== 'boolean') {
        return {
            Valid: false,
            ErrorMessage: `Artifact tool "${name}" is missing required boolean Mutates classification.`,
        };
    }
    if (
        typeof def.Permission !== 'string' ||
        !VALID_ARTIFACT_TOOL_PERMISSIONS.has(def.Permission as ArtifactToolPermission)
    ) {
        return {
            Valid: false,
            ErrorMessage: `Artifact tool "${name}" has missing or invalid Permission "${String(def.Permission)}".`,
        };
    }
    if (def.Permission === 'read' && def.Mutates !== false) {
        return {
            Valid: false,
            ErrorMessage: `Artifact tool "${name}" has contradictory classification: Permission "read" requires Mutates=false.`,
        };
    }
    if (def.Permission !== 'read' && def.Mutates !== true) {
        return {
            Valid: false,
            ErrorMessage: `Artifact tool "${name}" has contradictory classification: Permission "${def.Permission}" requires Mutates=true.`,
        };
    }
    return { Valid: true };
}

/** Throws if any definition in the catalog has a missing or contradictory classification. */
export function AssertValidArtifactToolDefinitions(
    definitions: ReadonlyArray<ArtifactToolDefinition>
): void {
    for (const def of definitions) {
        const result = ValidateArtifactToolDefinition(def);
        if (!result.Valid) {
            throw new Error(result.ErrorMessage ?? 'Invalid artifact tool definition.');
        }
    }
}

export interface ArtifactToolResult {
    success: boolean;
    data: ArtifactJsonValue | object | undefined;
    errorMessage?: string;
}

export abstract class BaseArtifactToolLibrary {
    /**
     * When `true`, stops artifact-type inheritance chain traversal at this library so generic
     * ancestor libraries (such as `JSONToolLibrary` on the `JSON` parent type) are not merged
     * alongside domain-specific semantic tools. Defaults to `false`.
     */
    public get OverridesInheritedToolLibraries(): boolean {
        return false;
    }

    /**
     * Returns the full tool list for this library — the base `get_full` plus
     * whatever subclass-specific tools the subclass declares. Final: subclasses
     * should override `getSubclassToolList()` rather than this method.
     */
    public GetToolList(): ArtifactToolDefinition[] {
        const definitions = [this.getFullToolDefinition(), ...this.getSubclassToolList()];
        AssertValidArtifactToolDefinitions(definitions);
        return definitions;
    }

    /**
     * Dispatches a tool invocation. Handles `get_full` directly; delegates
     * everything else to the subclass. Final: subclasses should override
     * `invokeSubclassTool()` rather than this method.
     */
    public async InvokeTool(
        toolName: string,
        input: ArtifactToolArgs,
        artifactContent: string | Buffer,
        context?: ArtifactToolExecutionContext
    ): Promise<ArtifactToolResult> {
        if (toolName === 'get_full') {
            return this.getFull(artifactContent);
        }
        return this.invokeSubclassTool(toolName, input, artifactContent, context);
    }

    /**
     * Subclass-specific tools (everything other than `get_full`).
     *
     * Default returns an empty list so external consumers (e.g. Skip-Brain)
     * whose subclasses still override the public `GetToolList()` directly
     * continue to compile without changes — their override of `GetToolList()`
     * replaces this whole chain. New subclasses should prefer overriding
     * this method so they pick up the base-class `get_full` for free.
     */
    protected getSubclassToolList(): ArtifactToolDefinition[] {
        return [];
    }

    /**
     * Subclass tool dispatcher — invoked for every tool except `get_full`.
     *
     * Default returns an "unknown tool" error. Same backwards-compat note as
     * `getSubclassToolList()`: external subclasses that override the public
     * `InvokeTool()` directly continue to work unchanged.
     */
    protected async invokeSubclassTool(
        toolName: string,
        _input: ArtifactToolArgs,
        _artifactContent: string | Buffer,
        _context?: ArtifactToolExecutionContext
    ): Promise<ArtifactToolResult> {
        return {
            success: false,
            data: null,
            errorMessage: `Tool "${toolName}" is not defined by this artifact tool library.`,
        };
    }

    /**
     * Returns the `get_full` tool definition. Override only to change the
     * description (e.g. PDF documents that the tool returns extracted text).
     */
    protected getFullToolDefinition(): ArtifactToolDefinition {
        return {
            name: 'get_full',
            description:
                'Returns the full artifact content. Text is returned utf-8 verbatim; binary content is base64-encoded. Use this when partial-access tools (search, slice, etc.) are not sufficient.',
            inputSchema: { type: 'object', properties: {}, required: [] },
            Mutates: false,
            Permission: 'read',
        };
    }

    /**
     * Default `get_full` implementation. Override to transform raw bytes into a
     * domain-meaningful representation (e.g. extracted text from a PDF).
     */
    protected async getFull(artifactContent: string | Buffer): Promise<ArtifactToolResult> {
        if (typeof artifactContent === 'string') {
            return {
                success: true,
                data: {
                    content: artifactContent,
                    encoding: 'utf8',
                    sizeBytes: Buffer.byteLength(artifactContent, 'utf8'),
                },
            };
        }
        return {
            success: true,
            data: {
                content: artifactContent.toString('base64'),
                encoding: 'base64',
                sizeBytes: artifactContent.length,
            },
        };
    }
}

const EMBEDDED_ARTIFACT_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMBEDDED_ARTIFACT_ALPHA_SHORT_ID_RE = /^(?:artifact\s+)?[A-Za-z]{1,2}$/i;

export type ResolveEmbeddedArtifactResult =
    | { ok: true; artifactId: string; errorMessage?: never }
    | { ok: false; artifactId?: never; errorMessage: string };

export type ResolveEmbeddedVersionResult =
    | { ok: true; versionId: string; errorMessage?: never }
    | { ok: false; versionId?: never; errorMessage: string };

interface EmbeddedUuidLookupOutcome {
    resolvedId?: string;
    errorMessage?: string;
}

function resolveEmbeddedUuidReference(
    rawId: string,
    fieldName: 'artifactId' | 'versionId',
    entityLabel: 'MJ: Artifacts' | 'MJ: Artifact Versions',
    resolver?: (idOrAlpha: string) => string | undefined
): EmbeddedUuidLookupOutcome {
    const trimmed = (rawId ?? '').trim();
    if (!trimmed) {
        return { errorMessage: `${fieldName} must be a non-empty string.` };
    }

    if (resolver) {
        const resolved = resolver(trimmed);
        if (resolved && EMBEDDED_ARTIFACT_UUID_RE.test(resolved.trim())) {
            return { resolvedId: resolved.trim() };
        }
        if (EMBEDDED_ARTIFACT_UUID_RE.test(trimmed)) {
            return { resolvedId: trimmed };
        }
        return {
            errorMessage: `Unable to resolve ${fieldName} '${trimmed}' to a valid ${entityLabel} UUID. Pass a full ${entityLabel} UUID or a valid short ID from the current session.`,
        };
    }

    if (EMBEDDED_ARTIFACT_ALPHA_SHORT_ID_RE.test(trimmed)) {
        return {
            errorMessage: `Short ${fieldName} '${trimmed}' could not be resolved to an ${entityLabel} UUID without an active artifact session.`,
        };
    }

    if (EMBEDDED_ARTIFACT_UUID_RE.test(trimmed)) {
        return { resolvedId: trimmed };
    }

    return {
        errorMessage: `Invalid ${fieldName} '${trimmed}': expected a valid ${entityLabel} UUID.`,
    };
}

/**
 * Resolves a session-scoped alpha short-ID (e.g. `"D"`) or full UUID provided to an
 * embed tool into a canonical `MJ: Artifacts` UUID, rejecting unresolvable short IDs
 * before they can be persisted into artifact content.
 */
export function ResolveEmbeddedArtifactId(
    rawId: string,
    context?: ArtifactToolExecutionContext
): ResolveEmbeddedArtifactResult {
    const outcome = resolveEmbeddedUuidReference(rawId, 'artifactId', 'MJ: Artifacts', context?.resolveArtifactId);
    if (!outcome.resolvedId) {
        return { ok: false, errorMessage: outcome.errorMessage ?? 'Unable to resolve artifactId.' };
    }
    return { ok: true, artifactId: outcome.resolvedId };
}

/**
 * Resolves a session-scoped alpha short-ID (e.g. `"E"`) or full UUID provided to an
 * embed tool into a canonical `MJ: Artifact Versions` UUID, rejecting unresolvable short
 * IDs before they can be persisted into artifact content.
 */
export function ResolveEmbeddedVersionId(
    rawId: string,
    context?: ArtifactToolExecutionContext
): ResolveEmbeddedVersionResult {
    const outcome = resolveEmbeddedUuidReference(rawId, 'versionId', 'MJ: Artifact Versions', context?.resolveVersionId);
    if (!outcome.resolvedId) {
        return { ok: false, errorMessage: outcome.errorMessage ?? 'Unable to resolve versionId.' };
    }
    return { ok: true, versionId: outcome.resolvedId };
}
