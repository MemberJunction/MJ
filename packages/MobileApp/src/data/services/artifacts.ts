/**
 * Artifact read service. Loads a conversation artifact + its latest version
 * content, and classifies the content so the UI can pick a renderer.
 *
 * Artifact payloads live on MJ: Conversation Artifact Versions.Content. The
 * artifact's ArtifactType (display name) hints at the kind, but we also sniff
 * the content (JSON vs text) so rendering is robust.
 */

import { Metadata, RunView, type UserInfo } from '@memberjunction/core';
import {
    ConversationEngine,
    type MJArtifactEntity,
    type MJArtifactVersionEntity,
    type MJConversationArtifactEntity,
    type MJConversationArtifactVersionEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDMap, UUIDSet } from '@memberjunction/global';
import type { ComponentSpec } from '@memberjunction/react-runtime';
import { ParseChartSpec, type ChartSpec } from '@/components/charts/chart-spec';
import { ToInteractiveSpec } from '@/data/services/interactive-components';
import {
    ArtifactAgentInScope,
    ArtifactLinkQueries,
    BuildArtifactLinks,
    IsArtifactVersionVisible,
    IsArtifactVisible,
    type ArtifactLinks,
} from '@/data/services/artifact-scope';

/** The renderer the UI should use for an artifact's content, chosen by {@link classify}. */
export type ArtifactRenderKind =
    | 'json-table'
    | 'json'
    | 'markdown'
    | 'code'
    | 'html'
    | 'chart'
    | 'interactive'
    | 'text'
    | 'desktop-fallback';

/** A fully-loaded artifact: metadata, latest-version content, and any parsed payload the chosen renderer needs. */
export type LoadedArtifact = {
    id: string;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
    name: string;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
    description: string | null;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
    TypeName: string;
    Version: number;
    VersionCount: number;
    /** Raw version content. */
    content: string;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
    /**
     * The version's MIME type, when the record carries one.
     *
     * Always null for `MJ: Conversation Artifact Versions`, which has no such column — the type
     * name is its only classifier. Kept on the shape because a registered renderer matches on
     * EITHER, and the newer `MJ: Artifact Versions` model does record a MIME type.
     */
    ContentType: string | null;
    /** How the UI should render `content`. */
    kind: ArtifactRenderKind;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
    /** When kind is json-table, parsed rows. */
    Rows?: Record<string, unknown>[];
    /** When kind is json (object), parsed object. */
    Json?: unknown;
    /** When kind is chart, the normalized chart spec. */
    chart?: ChartSpec;  // case-violation-ok-legacy-back-compat: optional, and the old name is also read off a value the checker cannot type; renaming it stays assignable and silently yields undefined
    /** When kind is interactive, the parsed react-runtime component spec. */
    Spec?: ComponentSpec;
    /** When kind is code, a best-effort source language hint for highlighting. */
    Language?: string;
    /** Storage mode from `MJ: Artifact Versions.ContentMode` (`'File'` vs `'Text'`). */
    ContentMode?: MJArtifactVersionEntity['ContentMode'] | null;
    /** Original filename when `ContentMode === 'File'`. */
    FileName?: string | null;
    /** Stored file ID (`MJ: Files.ID`) when `ContentMode === 'File'`. */
    FileID?: string | null;
    /** Stored file size in bytes when `ContentMode === 'File'`. */
    ContentSizeBytes?: number | null;
    /** Human-readable explanation rendered by `DesktopFallback` when content cannot be shown inline. */
    FallbackReason?: string;
};

/** Classified content: the render kind plus any parsed payload the UI needs. */
type Classification = {
    kind: ArtifactRenderKind;
    rows?: Record<string, unknown>[];
    json?: unknown;
    chart?: ChartSpec;
    spec?: ComponentSpec;
    language?: string;
};

/** True when the trimmed content looks like an HTML document/fragment. */
function looksLikeHtml(trimmed: string): boolean {
    if (!trimmed.startsWith('<') || trimmed.startsWith('<?xml')) return false;
    // Require at least one recognizable HTML block/inline tag.
    return /<(!doctype html|html|body|div|p|h[1-6]|ul|ol|table|section|article|span|a|strong|em|br|hr)\b/i.test(trimmed);
}

/** Derive a source-language hint from an artifact type name (for code blocks). */
function languageFromTypeName(typeName: string): string | undefined {
    const t = typeName.toLowerCase();
    if (t.includes('typescript')) return 'typescript';
    if (t.includes('javascript')) return 'javascript';
    if (t.includes('python')) return 'python';
    if (t.includes('sql')) return 'sql';
    if (t.includes('yaml')) return 'yaml';
    if (t.includes('css')) return 'css';
    return undefined;
}

/**
 * Classify raw artifact content into a render kind + any parsed payload.
 * Order: chart/json (structured JSON) → HTML → code → markdown → text.
 */
function classify(typeName: string, content: string): Classification {
    const trimmed = content.trim();
    const t = typeName.toLowerCase();

    // Structured JSON first (charts, record tables, generic objects).
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        try {
            const parsed: unknown = JSON.parse(trimmed);
            const chart = ParseChartSpec(parsed);
            if (chart) return { kind: 'chart', chart, json: parsed };
            // Interactive react-runtime component specs carry both a `name` and a
            // `code` body — charts (chartType/data) and plain data JSON never do,
            // so this branch can't reclassify them.
            const spec = ToInteractiveSpec(parsed, typeName);
            if (spec) return { kind: 'interactive', spec };
            if (Array.isArray(parsed) && parsed.length > 0 && typeof parsed[0] === 'object' && parsed[0] !== null) {
                return { kind: 'json-table', rows: parsed as Record<string, unknown>[] };
            }
            return { kind: 'json', json: parsed };
        } catch {
            // not valid JSON, fall through
        }
    }

    if (t.includes('html') || looksLikeHtml(trimmed)) return { kind: 'html' };
    if (t.includes('chart')) return { kind: 'chart' };
    if (t.includes('code') || t.includes('sql') || t.includes('script')) {
        return { kind: 'code', language: languageFromTypeName(typeName) };
    }
    if (t.includes('markdown') || t.includes('report') || t.includes('document') || /[#*`]/.test(trimmed)) return { kind: 'markdown' };
    return { kind: 'text' };
}

/** Which backing MJ entity stores an artifact row (`MJ: Artifacts` vs legacy `MJ: Conversation Artifacts`). */
export type ArtifactSource = 'artifact' | 'conversation-artifact';

/**
 * Load an artifact and its latest version content, classified for rendering.
 *
 * When `sourceHint === 'artifact'`, loads directly from `MJ: Artifacts` + `MJ: Artifact Versions`
 * without probing deprecated `MJ: Conversation Artifacts`. Otherwise tries `MJ: Conversation Artifacts`
 * first and falls back to `MJ: Artifacts` when absent.
 *
 * @param artifactId  The artifact record id.
 * @param contextUser Optional acting user (server-side scoping); defaults to `Metadata.CurrentUser`.
 * @param sourceHint  Optional entity source hint from the calling list screen.
 * @returns A {@link LoadedArtifact}, or `null` if the artifact can't be loaded.
 * @throws When the message links of a conversation artifact cannot be read.
 */
export async function LoadArtifact(
    artifactId: string,
    contextUser?: UserInfo,
    sourceHint?: ArtifactSource,
): Promise<LoadedArtifact | null> {
    const md = new Metadata();  // global-provider-ok: single-provider mobile client (one MJAPI connection via useMJ()); no per-provider threading
    const currentUser = contextUser ?? md.CurrentUser;

    if (sourceHint === 'artifact') {
        return loadStandaloneArtifact(md, artifactId, currentUser);
    }

    const artifact = await md.GetEntityObject<MJConversationArtifactEntity>('MJ: Conversation Artifacts', currentUser);
    const loaded = await artifact.Load(artifactId);
    if (loaded) {
        const versions = await loadVisibleVersions(artifact, currentUser);
        const latest = versions[0];
        const content = latest?.Content ?? '';
        const { kind, rows, json, chart, spec, language } = classify(artifact.ArtifactType ?? '', content);

        return {
            id: artifact.ID,
            name: artifact.Name,
            description: artifact.Description,
            TypeName: artifact.ArtifactType ?? 'Artifact',
            // Always null for this entity: `MJ: Conversation Artifact Versions` has no content-type
            // column — the type name is the only classifier it carries. Kept on the shape because a
            // registered renderer matches on EITHER, and the newer `MJ: Artifact Versions` model does
            // record a MIME type.
            ContentType: null,
            Version: latest?.Version ?? 1,
            VersionCount: versions.length,
            content,
            kind,
            Rows: rows,
            Json: json,
            chart,
            Spec: spec,
            Language: language,
        };
    }

    return loadStandaloneArtifact(md, artifactId, currentUser);
}

/**
 * Fallback loader for modern workspace artifacts stored in `MJ: Artifacts` + `MJ: Artifact Versions`
 * (the entity powering top-level workspace artifact lists in MJ v5+).
 */
async function loadStandaloneArtifact(
    md: Metadata,
    artifactId: string,
    currentUser: UserInfo,
): Promise<LoadedArtifact | null> {
    const standalone = await md.GetEntityObject<MJArtifactEntity>('MJ: Artifacts', currentUser);
    const loaded = await standalone.Load(artifactId);
    if (!loaded) return null;

    const versionsResult = await new RunView().RunView<MJArtifactVersionEntity>(
        {
            EntityName: 'MJ: Artifact Versions',
            ExtraFilter: `ArtifactID='${EscapeSQLString(standalone.ID)}'`,
            OrderBy: 'VersionNumber DESC',
            MaxRows: 50,
            ResultType: 'entity_object',
        },
        currentUser,
    );
    if (!versionsResult.Success) {
        throw new Error(
            versionsResult.ErrorMessage ||
                `Could not load versions for artifact "${standalone.Name || artifactId}".`,
        );
    }
    const versions: MJArtifactVersionEntity[] = versionsResult.Results ?? [];
    const latest = versions[0];
    const typeName = standalone.Type ?? 'Artifact';
    const rawContent = latest?.Content ?? '';
    const isFileBacked = latest?.ContentMode === 'File';
    const hasInlineContent = rawContent.trim().length > 0;

    if (isFileBacked || !hasInlineContent) {
        const fallbackReason = buildStandaloneFallbackReason(latest, isFileBacked);
        return {
            id: standalone.ID,
            name: latest?.Name || standalone.Name,
            description: latest?.Description ?? standalone.Description,
            TypeName: typeName,
            ContentType: latest?.MimeType ?? null,
            Version: latest?.VersionNumber ?? 1,
            VersionCount: versions.length,
            content: '',
            kind: 'desktop-fallback',
            ContentMode: latest?.ContentMode ?? null,
            FileName: latest?.FileName ?? null,
            FileID: latest?.FileID ?? null,
            ContentSizeBytes: latest?.ContentSizeBytes ?? null,
            FallbackReason: fallbackReason,
        };
    }

    const { kind, rows, json, chart, spec, language } = classify(typeName, rawContent);

    return {
        id: standalone.ID,
        name: latest?.Name || standalone.Name,
        description: latest?.Description ?? standalone.Description,
        TypeName: typeName,
        ContentType: latest?.MimeType ?? null,
        Version: latest?.VersionNumber ?? 1,
        VersionCount: versions.length,
        content: rawContent,
        kind,
        Rows: rows,
        Json: json,
        chart,
        Spec: spec,
        Language: language,
        ContentMode: latest?.ContentMode ?? 'Text',
        FileName: latest?.FileName ?? null,
        FileID: latest?.FileID ?? null,
        ContentSizeBytes: latest?.ContentSizeBytes ?? null,
    };
}

function buildStandaloneFallbackReason(
    latest: MJArtifactVersionEntity | undefined,
    isFileBacked: boolean,
): string {
    if (isFileBacked) {
        const fileName = latest?.FileName?.trim();
        const mimeType = latest?.MimeType?.trim();
        if (fileName && mimeType) {
            return `File-backed artifact (${fileName}, ${mimeType}) cannot be previewed inline on mobile. Open it on desktop to view or download.`;
        }
        if (fileName) {
            return `File-backed artifact (${fileName}) cannot be previewed inline on mobile. Open it on desktop to view or download.`;
        }
        if (mimeType) {
            return `File-backed artifact (${mimeType}) cannot be previewed inline on mobile. Open it on desktop to view or download.`;
        }
        return 'This file-backed artifact cannot be previewed inline on mobile. Open it on desktop to view or download.';
    }
    return 'This artifact version has no inline text content to display on mobile. Open it on desktop to inspect.';
}

/**
 * The artifact's versions visible in Main of the conversation it belongs to, newest first: the
 * versions a Main message links to, plus those no message links to.
 *
 * @throws When the message links cannot be read.
 */
async function loadVisibleVersions(
    artifact: MJConversationArtifactEntity,
    user: UserInfo,
): Promise<MJConversationArtifactVersionEntity[]> {
    const scope = ConversationEngine.TrunkScope(artifact.ConversationID);
    const [versionsResult, inScopeLinks, anyPathLinks] = await new RunView().RunViews(
        [
            {
                EntityName: 'MJ: Conversation Artifact Versions',
                ExtraFilter: `ConversationArtifactID='${EscapeSQLString(artifact.ID)}'`,
                OrderBy: 'Version DESC',
                MaxRows: 50,
                ResultType: 'entity_object',
            },
            ...ArtifactLinkQueries(scope),
        ],
        user,
    );
    const links = BuildArtifactLinks(inScopeLinks, anyPathLinks);
    const versions: MJConversationArtifactVersionEntity[] = versionsResult.Success ? (versionsResult.Results ?? []) : [];
    return versions.filter((v) => IsArtifactVersionVisible(links, v.ID));
}

// ---------------------------------------------------------------------------
// Conversation artifact dock
// ---------------------------------------------------------------------------

/** Coarse artifact category used by the dock's filter chips. */
export type ArtifactTypeCategory = 'table' | 'chart' | 'document';

/** Lightweight artifact summary for the conversation artifact dock. */
export type ArtifactSummary = {
    id: string;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
    name: string;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
    description: string | null;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
    TypeName: string;
    /** Bucket for the Tables / Charts / Documents filter chips. */
    Category: ArtifactTypeCategory;
    /** Short preview snippet (from description, else the content head). */
    Preview: string;
    /** Attributed agent id (the agent whose message produced the version), if known. */
    AgentId: string | null;
    /** Attributed agent display name, if known. */
    AgentName: string | null;
};

/** Bucket an artifact into a dock category using its type + latest content. */
function categorize(typeName: string, content: string): ArtifactTypeCategory {
    const kind = classify(typeName, content).kind;
    if (kind === 'chart') return 'chart';
    if (kind === 'json-table') return 'table';
    const t = typeName.toLowerCase();
    if (t.includes('chart') || t.includes('graph')) return 'chart';
    if (t.includes('table') || t.includes('grid') || t.includes('data')) return 'table';
    return 'document';
}

/** Build a one-line preview from a description or the head of the content. */
function previewOf(description: string | null, content: string): string {
    const source = (description && description.trim()) || content.trim();
    const firstLine = source.split('\n').map((l) => l.trim()).find((l) => l.length > 0) ?? '';
    return firstLine.length > 120 ? `${firstLine.slice(0, 119)}…` : firstLine;
}

/** SQL-quote and escape a list of ids for an `IN (...)` clause. */
function quotedIdList(ids: string[]): string {
    return ids.map((id) => `'${EscapeSQLString(id)}'`).join(',');
}

/**
 * Load the artifacts of a conversation visible in Main as dock summaries — including a coarse
 * category, a preview snippet, and best-effort agent attribution.
 *
 * An artifact is visible when a Main message links to it (`ConversationDetail.ArtifactID`), or when
 * no message links to it. Attribution comes from the first Main message that links the artifact and
 * has an agent; the preview/category come from the newest version visible in Main.
 *
 * @param conversationId The conversation whose artifacts to load.
 * @param contextUser    Optional acting user (server-side scoping).
 * @throws When the message links cannot be read.
 */
export async function LoadConversationArtifacts(conversationId: string, contextUser?: UserInfo): Promise<ArtifactSummary[]> {
    const md = new Metadata();  // global-provider-ok: single-provider mobile client (one MJAPI connection via useMJ()); no per-provider threading
    const currentUser = contextUser ?? md.CurrentUser;
    const rv = new RunView();

    const scope = ConversationEngine.TrunkScope(conversationId);
    const [artifactsResult, inScopeLinks, anyPathLinks] = await rv.RunViews(
        [
            {
                // Every artifact row of the conversation; the message links decide which are visible.
                EntityName: 'MJ: Conversation Artifacts',
                ExtraFilter: `ConversationID='${EscapeSQLString(conversationId)}'`,
                OrderBy: '__mj_UpdatedAt DESC',
                MaxRows: 200,
                ResultType: 'entity_object',
            },
            ...ArtifactLinkQueries(scope),
        ],
        currentUser,
    );
    const links = BuildArtifactLinks(inScopeLinks, anyPathLinks);
    const rows: MJConversationArtifactEntity[] = artifactsResult.Success ? (artifactsResult.Results ?? []) : [];
    const artifacts = rows.filter((a) => IsArtifactVisible(links, a.ID));
    if (artifacts.length === 0) return [];

    const contentByArtifact = await loadLatestContent(rv, artifacts.map((a) => a.ID), links, currentUser);
    const agentNameById = await loadAgentNames(rv, currentUser);

    return artifacts.map((artifact) => {
        const content = contentByArtifact.get(artifact.ID) ?? '';
        const agentId = ArtifactAgentInScope(links, artifact.ID);
        const typeName = artifact.ArtifactType ?? 'Artifact';
        return {
            id: artifact.ID,
            name: artifact.Name,
            description: artifact.Description,
            TypeName: typeName,
            Category: categorize(typeName, content),
            Preview: previewOf(artifact.Description, content),
            AgentId: agentId,
            AgentName: agentId ? (agentNameById.get(agentId) ?? null) : null,
        } satisfies ArtifactSummary;
    });
}

/** Load the content of each artifact's newest version visible in scope. */
async function loadLatestContent(
    rv: RunView,
    artifactIds: string[],
    links: ArtifactLinks,
    user: UserInfo | undefined,
): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (artifactIds.length === 0) return out;
    const result = await rv.RunView<MJConversationArtifactVersionEntity>(
        {
            EntityName: 'MJ: Conversation Artifact Versions',
            ExtraFilter: `ConversationArtifactID IN (${quotedIdList(artifactIds)})`,
            OrderBy: 'Version DESC',
            Fields: ['ID', 'ConversationArtifactID', 'Content', 'Version'],
            MaxRows: 500,
            ResultType: 'simple',
        },
        user,
    );
    if (!result.Success) return out;
    for (const row of result.Results ?? []) {
        // Rows are Version DESC, so the first visible one per artifact is the newest in scope.
        if (!IsArtifactVersionVisible(links, row.ID)) continue;
        if (!out.has(row.ConversationArtifactID)) out.set(row.ConversationArtifactID, row.Content ?? '');
    }
    return out;
}

/** Map agent id → display name. */
async function loadAgentNames(rv: RunView, user: UserInfo | undefined): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const result = await rv.RunView<{ ID: string; Name: string }>(
        { EntityName: 'MJ: AI Agents', Fields: ['ID', 'Name'], MaxRows: 500, ResultType: 'simple' },
        user,
    );
    if (result.Success) {
        for (const row of result.Results ?? []) out.set(row.ID, row.Name);
    }
    return out;
}

/** Narrow row projection for the top-level `/artifacts` tab list. */
export interface RecentArtifactRow {
    readonly ID: string;
    readonly Name: string;
    readonly Description: string | null;
    readonly ArtifactType: string | null;
    readonly Source?: ArtifactSource;
    readonly __mj_UpdatedAt?: Date | string | null;
}

interface StandaloneArtifactRow {
    readonly ID: string;
    readonly Name: string;
    readonly Description: string | null;
    readonly Type: string | null;
    readonly __mj_UpdatedAt?: Date | string | null;
}

const DEFAULT_RECENT_ARTIFACTS_MAX_ROWS = 50; // Bounds compact mobile artifacts tab list fetch size
const MIN_ACCESSIBLE_CONVERSATIONS_FETCH_ROWS = 200; // Bounds recent user conversation ID fetch for Conversation Artifacts scoping
const CONVERSATION_RESOURCE_TYPE_ID = '81D4BC3D-9FEB-EF11-B01A-286B35C04427';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface ArtifactGrantRow {
    readonly ArtifactID: string;
    readonly CanRead: boolean;
}

interface CollectionGrantRow {
    readonly CollectionID: string;
}

interface CollectionArtifactRow {
    readonly ArtifactVersionID: string;
}

interface ArtifactVersionIdRow {
    readonly ArtifactID: string;
}

interface ConversationIdRow {
    readonly ID: string;
}

interface ConversationArtifactGrantRow {
    readonly ConversationArtifactID: string;
}

interface ConversationResourceGrantRow {
    readonly ResourceRecordID: string | null;
    readonly StartSharingAt?: Date | string | null;
    readonly EndSharingAt?: Date | string | null;
}

interface UserArtifactScopeFilters {
    readonly StandaloneFilter: string;
    readonly ConversationArtifactsFilter: string | null;
}

function updatedAtMillis(value: Date | string | null | undefined): number {
    if (!value) return 0;
    const ms = value instanceof Date ? value.getTime() : Date.parse(String(value));
    return Number.isFinite(ms) ? ms : 0;
}

function extractGuidFromResourceRecordId(raw: string | null | undefined): string | null {
    const trimmed = raw?.trim() ?? '';
    if (!trimmed) return null;
    const candidate = trimmed.toUpperCase().startsWith('ID|') ? trimmed.slice(3).trim() : trimmed;
    return UUID_PATTERN.test(candidate) ? candidate : null;
}

function isResourceShareActive(row: ConversationResourceGrantRow, nowMs: number): boolean {
    if (row.StartSharingAt) {
        const startMs = updatedAtMillis(row.StartSharingAt);
        if (startMs > 0 && startMs > nowMs) return false;
    }
    if (row.EndSharingAt) {
        const endMs = updatedAtMillis(row.EndSharingAt);
        if (endMs > 0 && endMs <= nowMs) return false;
    }
    return true;
}

function resolveReadableSharedArtifactIds(
    grants: readonly ArtifactGrantRow[],
    collectionArtifactIds: readonly string[],
): string[] {
    const explicitRead = new UUIDMap<{ id: string; canRead: boolean }>();
    for (const grant of grants) {
        if (!grant.ArtifactID) continue;
        const prev = explicitRead.Get(grant.ArtifactID);
        explicitRead.Set(grant.ArtifactID, {
            id: grant.ArtifactID,
            canRead: (prev?.canRead ?? false) || Boolean(grant.CanRead),
        });
    }

    const readable = new UUIDMap<string>();
    for (const { id, canRead } of explicitRead.Values()) {
        if (canRead) {
            readable.Set(id, id);
        }
    }
    for (const id of collectionArtifactIds) {
        if (!id) continue;
        if (!explicitRead.Has(id) && !readable.Has(id)) {
            readable.Set(id, id);
        }
    }
    return [...readable.Values()];
}

async function loadArtifactIdsInCollections(
    rv: RunView,
    collectionIds: readonly string[],
    currentUser: UserInfo | undefined,
): Promise<string[]> {
    const uniqueCollections = [...new UUIDSet(collectionIds.filter(Boolean))];
    if (uniqueCollections.length === 0) return [];

    const versionResult = await rv.RunView<CollectionArtifactRow>(
        {
            EntityName: 'MJ: Collection Artifacts',
            ExtraFilter: `CollectionID IN (${quotedIdList(uniqueCollections)})`,
            Fields: ['ArtifactVersionID'],
            ResultType: 'simple',
        },
        currentUser,
    );
    const versionIds = versionResult.Success
        ? [...new UUIDSet((versionResult.Results ?? []).map((r) => r.ArtifactVersionID).filter(Boolean))]
        : [];
    if (versionIds.length === 0) return [];

    const artifactResult = await rv.RunView<ArtifactVersionIdRow>(
        {
            EntityName: 'MJ: Artifact Versions',
            ExtraFilter: `ID IN (${quotedIdList(versionIds)})`,
            Fields: ['ArtifactID'],
            ResultType: 'simple',
        },
        currentUser,
    );
    return artifactResult.Success
        ? (artifactResult.Results ?? []).map((r) => r.ArtifactID).filter(Boolean)
        : [];
}

function buildResourcePermissionFilter(escapedUserId: string, currentUser: UserInfo | undefined): string {
    const roleIds = (currentUser?.UserRoles ?? [])
        .map((r) => r.RoleID?.trim() ?? '')
        .filter((id) => id.length > 0);
    const principalClause =
        roleIds.length > 0
            ? `((Type='User' AND UserID='${escapedUserId}') OR (Type='Role' AND RoleID IN (${quotedIdList(roleIds)})))`
            : `(Type='User' AND UserID='${escapedUserId}')`;
    return `ResourceTypeID='${CONVERSATION_RESOURCE_TYPE_ID}' AND Status='Approved' AND ${principalClause}`;
}

async function resolveUserArtifactScopeFilters(
    rv: RunView,
    userId: string,
    maxRows: number,
    currentUser: UserInfo | undefined,
): Promise<UserArtifactScopeFilters> {
    const escapedUserId = EscapeSQLString(userId);
    const [grantResult, collectionResult, ownConvResult, sharedConvResult, convArtifactGrantResult] =
        await rv.RunViews(
            [
                {
                    EntityName: 'MJ: Artifact Permissions',
                    ExtraFilter: `UserID='${escapedUserId}'`,
                    Fields: ['ArtifactID', 'CanRead'],
                    ResultType: 'simple',
                },
                {
                    EntityName: 'MJ: Collection Permissions',
                    ExtraFilter: `UserID='${escapedUserId}' AND CanRead=1`,
                    Fields: ['CollectionID'],
                    ResultType: 'simple',
                },
                {
                    EntityName: 'MJ: Conversations',
                    ExtraFilter: `UserID='${escapedUserId}'`,
                    Fields: ['ID'],
                    OrderBy: '__mj_UpdatedAt DESC',
                    MaxRows: Math.max(maxRows, MIN_ACCESSIBLE_CONVERSATIONS_FETCH_ROWS),
                    ResultType: 'simple',
                },
                {
                    EntityName: 'MJ: Resource Permissions',
                    ExtraFilter: buildResourcePermissionFilter(escapedUserId, currentUser),
                    Fields: ['ResourceRecordID', 'StartSharingAt', 'EndSharingAt'],
                    ResultType: 'simple',
                },
                {
                    EntityName: 'MJ: Conversation Artifact Permissions',
                    ExtraFilter: `UserID='${escapedUserId}'`,
                    Fields: ['ConversationArtifactID'],
                    ResultType: 'simple',
                },
            ],
            currentUser,
        );

    let readableStandaloneClause = `(UserID='${escapedUserId}')`;
    if (grantResult.Success) {
        const grants = (grantResult.Results ?? []) as ArtifactGrantRow[];
        const collectionIds = collectionResult.Success
            ? ((collectionResult.Results ?? []) as CollectionGrantRow[]).map((r) => r.CollectionID)
            : [];
        const collectionArtifactIds = await loadArtifactIdsInCollections(rv, collectionIds, currentUser);
        const readableIds = resolveReadableSharedArtifactIds(grants, collectionArtifactIds);
        if (readableIds.length > 0) {
            readableStandaloneClause = `(UserID='${escapedUserId}' OR ID IN (${quotedIdList(readableIds)}))`;
        }
    }

    const nowMs = Date.now();
    const accessibleConvIds = new UUIDSet();
    if (ownConvResult.Success) {
        for (const row of (ownConvResult.Results ?? []) as ConversationIdRow[]) {
            if (row.ID) accessibleConvIds.Add(row.ID);
        }
    }
    if (sharedConvResult.Success) {
        for (const row of (sharedConvResult.Results ?? []) as ConversationResourceGrantRow[]) {
            if (!isResourceShareActive(row, nowMs)) continue;
            const guid = extractGuidFromResourceRecordId(row.ResourceRecordID);
            if (guid) accessibleConvIds.Add(guid);
        }
    }

    const directConvArtifactIds = new UUIDSet();
    if (convArtifactGrantResult.Success) {
        for (const row of (convArtifactGrantResult.Results ?? []) as ConversationArtifactGrantRow[]) {
            if (row.ConversationArtifactID) directConvArtifactIds.Add(row.ConversationArtifactID);
        }
    }

    const convClauses: string[] = [];
    const convIds = [...accessibleConvIds];
    if (convIds.length > 0) {
        convClauses.push(`ConversationID IN (${quotedIdList(convIds)})`);
    }
    const grantedConvArtifactIds = [...directConvArtifactIds];
    if (grantedConvArtifactIds.length > 0) {
        convClauses.push(`ID IN (${quotedIdList(grantedConvArtifactIds)})`);
    }

    return {
        StandaloneFilter: `${readableStandaloneClause} AND (Visibility IS NULL OR Visibility='Always')`,
        ConversationArtifactsFilter: convClauses.length > 0 ? convClauses.join(' OR ') : null,
    };
}

/**
 * Loads recent artifacts accessible to the current user for the top-level `/artifacts` tab
 * surface (`capabilities.tabs: ['artifacts']`), combining modern `MJ: Artifacts`
 * (owned or explicitly/collection-shared with `Visibility IS NULL OR Visibility='Always'`)
 * with legacy `MJ: Conversation Artifacts` scoped to the user's accessible conversations
 * and direct conversation-artifact grants.
 */
export async function LoadRecentArtifacts(
    maxRows: number = DEFAULT_RECENT_ARTIFACTS_MAX_ROWS,
    contextUser?: UserInfo,
): Promise<RecentArtifactRow[]> {
    const md = new Metadata(); // global-provider-ok: single-provider mobile client (one MJAPI connection via useMJ())
    const currentUser = contextUser ?? md.CurrentUser;
    const userId = currentUser?.ID?.trim() ?? '';
    if (!userId) {
        return [];
    }

    const rv = new RunView();
    const { StandaloneFilter, ConversationArtifactsFilter } = await resolveUserArtifactScopeFilters(
        rv,
        userId,
        maxRows,
        currentUser,
    );

    const queries = [
        {
            EntityName: 'MJ: Artifacts',
            Fields: ['ID', 'Name', 'Description', 'Type', '__mj_UpdatedAt'],
            ExtraFilter: StandaloneFilter,
            OrderBy: '__mj_UpdatedAt DESC',
            MaxRows: maxRows,
            ResultType: 'simple' as const,
        },
        ...(ConversationArtifactsFilter
            ? [
                  {
                      EntityName: 'MJ: Conversation Artifacts',
                      Fields: ['ID', 'Name', 'Description', 'ArtifactType', '__mj_UpdatedAt'],
                      ExtraFilter: ConversationArtifactsFilter,
                      OrderBy: '__mj_UpdatedAt DESC',
                      MaxRows: maxRows,
                      ResultType: 'simple' as const,
                  },
              ]
            : []),
    ];

    const results = await rv.RunViews(queries, currentUser);
    const standaloneResult = results[0];
    const conversationResult = results[1];
    if (!standaloneResult.Success && (!conversationResult || !conversationResult.Success)) {
        throw new Error(
            standaloneResult.ErrorMessage ||
                conversationResult?.ErrorMessage ||
                'Could not load artifacts.',
        );
    }

    const merged: RecentArtifactRow[] = [];
    const seenIds = new UUIDSet();
    const standaloneRows = (standaloneResult.Success ? (standaloneResult.Results ?? []) : []) as StandaloneArtifactRow[];
    for (const row of standaloneRows) {
        if (seenIds.Has(row.ID)) continue;
        seenIds.Add(row.ID);
        merged.push({
            ID: row.ID,
            Name: row.Name,
            Description: row.Description ?? null,
            ArtifactType: row.Type ?? null,
            Source: 'artifact',
            __mj_UpdatedAt: row.__mj_UpdatedAt ?? null,
        });
    }
    const conversationRows = (conversationResult?.Success ? (conversationResult.Results ?? []) : []) as RecentArtifactRow[];
    for (const row of conversationRows) {
        if (seenIds.Has(row.ID)) continue;
        seenIds.Add(row.ID);
        merged.push({
            ID: row.ID,
            Name: row.Name,
            Description: row.Description ?? null,
            ArtifactType: row.ArtifactType ?? null,
            Source: 'conversation-artifact',
            __mj_UpdatedAt: row.__mj_UpdatedAt ?? null,
        });
    }

    merged.sort((a, b) => updatedAtMillis(b.__mj_UpdatedAt) - updatedAtMillis(a.__mj_UpdatedAt));
    return merged.slice(0, maxRows);
}
