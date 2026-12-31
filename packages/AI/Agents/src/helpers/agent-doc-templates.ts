/**
 * @fileoverview Shared metadata-backed template resolution helper for reusable agent tool
 * documentation and runtime system-note templates stored under `metadata/templates/`.
 *
 * Uses {@link TemplateEngineServer} (already a direct dependency of `@memberjunction/ai-agents`)
 * and fails open to `null` when metadata is absent (e.g. DB-less unit tests or un-synced
 * deployments) so callers deterministically fall back to their identical built-in copy.
 *
 * @module @memberjunction/ai-agents
 */

import type { UserInfo } from '@memberjunction/core';
import type { MJTemplateContentEntity, MJTemplateEntityExtended } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { TemplateEngineServer } from '@memberjunction/templates';

/** Shape of a single artifact tool entry passed to the Artifact Workspace docs template. */
export interface ArtifactToolDocEntry {
    /** Domain tool name (e.g. `write_cells`). */
    Name: string;
    /** Comma-separated parameter names (excluding `artifactId`). */
    Params: string;
    /** Tool description shown to the agent. */
    Description: string;
}

/** Shape of a single artifact-type section passed to the Artifact Workspace docs template. */
export interface ArtifactTypeDocSection {
    /** Artifact type name (e.g. `Excel Spreadsheet`). */
    TypeName: string;
    /** Tools registered for this artifact type. */
    Tools: ArtifactToolDocEntry[];
}

/** Minimal tool descriptor extracted from a `BaseArtifactToolLibrary`. */
interface ArtifactToolDescriptor {
    name: string;
    description: string;
    inputSchema: { properties?: unknown };
}

/**
 * Collects unique artifact-type tool documentation entries formatted for the
 * `Agent Tool Docs - Artifact Workspace` metadata template.
 */
export function CollectArtifactTypeDocEntries(
    artifacts: Iterable<{ typeName: string; library: { GetToolList(): ArtifactToolDescriptor[] } }>
): ArtifactTypeDocSection[] {
    const typeLibraries = new Map<string, { GetToolList(): ArtifactToolDescriptor[] }>();
    for (const entry of artifacts) {
        if (!typeLibraries.has(entry.typeName)) {
            typeLibraries.set(entry.typeName, entry.library);
        }
    }
    const result: ArtifactTypeDocSection[] = [];
    for (const [typeName, library] of typeLibraries) {
        const tools = library.GetToolList();
        if (tools.length === 0) continue;
        result.push({
            TypeName: typeName,
            Tools: tools.map((tool) => {
                const schemaProps = tool.inputSchema.properties;
                const propObj = schemaProps !== null && typeof schemaProps === 'object' && !Array.isArray(schemaProps)
                    ? (schemaProps as Record<string, unknown>)
                    : {};
                return {
                    Name: tool.name,
                    Params: Object.keys(propObj).join(', '),
                    Description: tool.description,
                };
            }),
        });
    }
    return result;
}

/**
 * Renders the built-in fallback Artifact Workspace tool documentation markdown synchronously.
 */
export function FormatArtifactWorkspaceToolDocs(
    artifacts: Iterable<{ typeName: string; library: { GetToolList(): ArtifactToolDescriptor[] } }>
): string {
    const sections: string[] = [];
    for (const entry of CollectArtifactTypeDocEntries(artifacts)) {
        sections.push(`## ${entry.TypeName} Artifact Tools`);
        for (const tool of entry.Tools) {
            sections.push(`- **${tool.Name}**(artifactId${tool.Params ? ', ' + tool.Params : ''}) — ${tool.Description}`);
        }
        sections.push(
            `- **reload_artifact**(artifactId) — Reloads the latest persisted version of the artifact from the database to recover after a concurrent modification conflict.`,
        );
        sections.push('');
    }
    sections.push('## Workspace & Cross-Artifact Tools');
    sections.push(
        '- **create_artifact**(title, artifactType, description?, content?, sheetNames?, initialOperations?, collectionId?) — Creates and persists a new governed artifact (`"Excel Spreadsheet"`, `"Markdown Document"`, or `"Presentation"`), optionally applying an array of initial `{ tool, input }` domain operations atomically before saving v1 (or registers it in this session with its alpha ID `A`, `B`, ... so you can call domain tools like `upsert_live_table`, `write_cells`, `insert_block_after`, `add_slide`), and streams live edits to connected viewers.',
    );
    sections.push(
        '- **open_artifact**(artifactId) — Opens an existing governed artifact by UUID (checking Read permission and hydrating from any active live collaboration room), registers it in this session, and returns its alpha ID plus available domain tools.',
    );
    sections.push(
        '- **list_workspace_artifacts**(collectionId?, typeFilter?, search?) — Lists readable artifacts in the current workspace (and optionally inside a Collection) along with summaries and Spreadsheet ChartID/range references.',
    );
    sections.push(
        '- **create_synthesized_artifact**(title, targetKind, goal?, sourceArtifactIds?, content?, description?, collectionId?, linkChartsAndRanges?) — Creates and persists a new synthesized governed artifact (`targetKind`: `"presentation"` | `"document"` | `"spreadsheet"`) from multiple source artifacts while enforcing permissions and stripping unauthorized references.',
    );
    sections.push(
        '- **refresh_and_snapshot_artifact**(targetArtifactId, mode?, versionComment?, skipIfUnchanged?, forceRefreshFrozen?) — Refreshes live blocks and `=MJ.*` formulas under Edit permissions (`mode`: `"live_refresh"`; block freezing is disabled for agents and requires a direct human action in the UI), reconciles live collaboration state, preserves `.xlsx` File-mode binaries, and persists a new version when changed.',
    );
    sections.push('');
    return sections.join('\n');
}

/**
 * Renders artifact workspace tool documentation from `Agent Tool Docs - Artifact Workspace`
 * when loaded in {@link TemplateEngineServer}, returning `null` so the caller can fall back.
 */
export async function RenderArtifactWorkspaceToolDocs(
    artifacts: Iterable<{ typeName: string; library: { GetToolList(): ArtifactToolDescriptor[] } }>,
    contextUser?: UserInfo
): Promise<string | null> {
    const artifactTypes = CollectArtifactTypeDocEntries(artifacts).map((section) => ({
        typeName: section.TypeName,
        tools: section.Tools.map((t) => ({
            name: t.Name,
            params: t.Params,
            description: t.Description,
        })),
    }));
    return RenderAgentDocTemplate(
        ARTIFACT_TOOL_DOCS_TEMPLATE_NAME,
        { artifactTypes },
        { contextUser, autoescape: false }
    );
}

/** Seeded `MJ: Templates` name for server-side Agent Pipeline tool documentation. */
export const PIPELINE_TOOL_DOCS_TEMPLATE_NAME = 'Agent Tool Docs - Pipelines';

/** Seeded `MJ: Templates` name for Conversation History tool documentation. */
export const CONVERSATION_TOOL_DOCS_TEMPLATE_NAME = 'Agent Tool Docs - Conversation History';

/** Seeded `MJ: Templates` name for Artifact Workspace tool documentation. */
export const ARTIFACT_TOOL_DOCS_TEMPLATE_NAME = 'Agent Tool Docs - Artifact Workspace';

/** Seeded `MJ: Templates` name for inline Memory tool documentation. */
export const MEMORY_TOOL_DOCS_TEMPLATE_NAME = 'Agent Tool Docs - Memory Tools';

/** Seeded `MJ: Templates` name for the dropped skill-activation system note. */
export const SKILL_ACTIVATION_REFUSED_TEMPLATE_NAME = 'Agent Skills - Activation Refused Note';

function selectActiveContent(
    template: MJTemplateEntityExtended,
    contentTypeName?: string
): MJTemplateContentEntity | undefined {
    if (contentTypeName) {
        const wanted = contentTypeName.trim().toLowerCase();
        const typeRow = TemplateEngineServer.Instance.TemplateContentTypes.find(
            (t) => t.Name?.trim().toLowerCase() === wanted
        );
        const matches = template.Content.filter((c) => {
            if (c.IsActive === false || !c.TemplateText || c.TemplateText.trim().length === 0) {
                return false;
            }
            if (c.Type && c.Type.trim().toLowerCase() === wanted) {
                return true;
            }
            return typeRow ? UUIDsEqual(c.TypeID, typeRow.ID) : false;
        });
        if (matches.length > 0) {
            return [...matches].sort((a, b) => a.Priority - b.Priority)[0];
        }
    }
    const highest = template.GetHighestPriorityContent();
    if (highest && highest.IsActive !== false && highest.TemplateText && highest.TemplateText.trim().length > 0) {
        return highest;
    }
    return undefined;
}

/**
 * Renders an active `MJ: Templates` record from {@link TemplateEngineServer}'s in-memory cache.
 * Returns `null` (never throws) when the template is missing, inactive, empty, or fails to render,
 * letting callers fall back to their identical built-in wording.
 */
export async function RenderAgentDocTemplate(
    templateName: string,
    data: Record<string, unknown>,
    options?: {
        contextUser?: UserInfo;
        autoescape?: boolean;
        contentTypeName?: string;
    }
): Promise<string | null> {
    try {
        const engine = TemplateEngineServer.Instance;
        const template = engine.FindTemplate(templateName);
        if (!template || template.IsActive === false) {
            return null;
        }
        const content = selectActiveContent(template, options?.contentTypeName);
        if (!content) {
            return null;
        }
        const result = await engine.RenderTemplate(
            template,
            content,
            data,
            true,
            true,
            {
                autoescape: options?.autoescape ?? false,
                ContextUser: options?.contextUser,
            }
        );
        return result.Success && result.Output !== null && result.Output !== undefined
            ? result.Output
            : null;
    } catch {
        return null;
    }
}
