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
import { EscapeSQLString, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type { ComponentSpec } from '@memberjunction/react-runtime';
import { ParseChartSpec, type ChartSpec } from '@/components/charts/chart-spec';
import { ExtractHumanReadablePreview } from '@/artifacts/parsers/artifact-preview';
import {
    LooksLikeMermaidDiagram,
    ParseDiagramArtifact,
    ParseMermaidText,
    type ParsedDiagramModel,
} from '@/artifacts/parsers/diagram-parser';
import {
    ParseRichDocumentArtifact,
    type ParsedRichDocument,
} from '@/artifacts/parsers/rich-document-parser';
import {
    ParseSlideDeckArtifact,
    type ParsedSlideDeck,
} from '@/artifacts/parsers/slide-deck-parser';
import { IsDataArtifact } from '@/artifacts/renderers/data-artifact-match';
import {
    ParseCsvToWorkbook,
    ParseWorkbookArtifact,
    type ParsedWorkbook,
} from '@/artifacts/parsers/spreadsheet-parser';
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
    | 'user-view'
    | 'rich-doc'
    | 'spreadsheet'
    | 'slide-deck'
    | 'diagram'
    | 'data'
    | 'json-table'
    | 'json'
    | 'markdown'
    | 'code'
    | 'html'
    | 'svg'
    | 'chart'
    | 'interactive'
    | 'text'
    | 'desktop-fallback';

/** Live User View reference carried by a `User View` or `Data` (`source: 'view'`) artifact. */
export interface UserViewArtifactRef {
    readonly ViewID?: string;
    readonly EntityName?: string;
    readonly ExtraFilter?: string;
    readonly ViewType?: string;
    readonly Title?: string;
}

/** One persisted version entry on a loaded artifact, enabling instant version switching. */
export interface ArtifactVersionItem {
    readonly ID: string;
    readonly VersionNumber: number;
    readonly Name: string | null;
    readonly Description: string | null;
    readonly Content: string;
    /** False when only version metadata was loaded; content is fetched on demand on switch. */
    readonly ContentLoaded?: boolean;
    readonly MimeType: string | null;
    readonly ContentMode: MJArtifactVersionEntity['ContentMode'] | null;
    readonly FileName: string | null;
    readonly FileID: string | null;
    readonly ContentSizeBytes: number | null;
    readonly CreatedAt: Date | null;
}

/** Lightweight message-linked artifact summary rendered as an inline card under a chat turn. */
export interface ConversationMessageArtifactRef {
    readonly ArtifactID: string;
    readonly ArtifactVersionID: string | null;
    readonly Name: string;
    readonly TypeName: string;
    readonly VersionNumber: number;
    readonly Source: ArtifactSource;
    readonly Description: string | null;
    readonly MimeType: string | null;
    readonly ContentMode: MJArtifactVersionEntity['ContentMode'] | null;
}

/** A fully-loaded artifact: metadata, active-version content, version history, and any parsed payload the chosen renderer needs. */
export type LoadedArtifact = {
    id: string;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
    name: string;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
    description: string | null;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
    TypeName: string;
    Version: number;
    VersionCount: number;
    /** Active version record ID, when known. */
    VersionID?: string | null;
    /** Backing entity source (`'artifact'` vs legacy `'conversation-artifact'`). */
    Source?: ArtifactSource;
    /** All loaded versions ordered newest-first for the version switcher. */
    Versions?: readonly ArtifactVersionItem[];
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
    /** When kind is user-view, the live view reference (ViewID / EntityName / ExtraFilter / ViewType). */
    UserViewRef?: UserViewArtifactRef;
    /** When kind is rich-doc, the parsed ProseMirror/EditorJS/report/media document. */
    RichDoc?: ParsedRichDocument;
    /** When kind is spreadsheet, the parsed workbook or CSV grid. */
    Workbook?: ParsedWorkbook;
    /** When kind is slide-deck, the parsed presentation slides. */
    SlideDeck?: ParsedSlideDeck;
    /** When kind is diagram, the parsed visual diagram / workflow / whiteboard / Mermaid model. */
    Diagram?: ParsedDiagramModel;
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
    userViewRef?: UserViewArtifactRef;
    richDoc?: ParsedRichDocument;
    workbook?: ParsedWorkbook;
    slideDeck?: ParsedSlideDeck;
    diagram?: ParsedDiagramModel;
    rows?: Record<string, unknown>[];
    json?: unknown;
    chart?: ChartSpec;
    spec?: ComponentSpec;
    language?: string;
};

/** True when the trimmed content looks like an SVG document/element. */
function looksLikeSvg(trimmed: string): boolean {
    return /^<svg\b[\s\S]*<\/svg>\s*$/i.test(trimmed);
}

/**
 * Extracts a live {@link UserViewArtifactRef} from parsed artifact JSON when the payload
 * represents a `User View` artifact (matching Explorer's `DataArtifactViewerComponent` contract:
 * `userViewId` / `viewId` / `ViewID` or `source === 'view'` with an entity name).
 */
export function ExtractUserViewArtifactRef(typeName: string, parsed: unknown): UserViewArtifactRef | null {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return null;
    }
    const obj = parsed as Record<string, unknown>;
    const readStr = (...keys: string[]): string | undefined => {
        for (const k of keys) {
            const v = obj[k];
            if (typeof v === 'string' && v.trim().length > 0) {
                return v.trim();
            }
        }
        return undefined;
    };

    const viewId = readStr('userViewId', 'viewId', 'ViewID', 'UserViewID');
    const source = readStr('source', 'Source')?.toLowerCase();
    const entityName = readStr('userViewEntityName', 'entityName', 'EntityName');
    // ExtraFilter is forwarded to MJAPI RunView where the server-side SQL filter validator/sanitizer enforces safety.
    const extraFilter = readStr('userViewExtraFilter', 'extraFilter', 'ExtraFilter', 'whereClause', 'WhereClause');
    const viewType = readStr('userViewType', 'viewType', 'ViewType', 'defaultMode');
    const title = readStr('title', 'Title', 'name', 'Name');
    const isUserViewType = typeName.trim().toLowerCase().includes('user view');

    if (viewId) {
        return { ViewID: viewId, EntityName: entityName, ExtraFilter: extraFilter, ViewType: viewType, Title: title };
    }
    if ((source === 'view' || isUserViewType) && entityName) {
        return { EntityName: entityName, ExtraFilter: extraFilter, ViewType: viewType, Title: title };
    }
    return null;
}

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

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** True when a parsed JSON object matches a Query Builder / Data Snapshot / Search Result Set payload. */
function isStructuredDataPayload(
    parsed: unknown,
    typeName: string,
    contentType?: string | null,
): boolean {
    if (!isPlainObject(parsed)) return false;
    const obj = parsed;
    if (Array.isArray(obj.tables) && obj.tables.some(isPlainObject)) return true;
    if (Array.isArray(obj.rows) && (Array.isArray(obj.columns) || obj.rows.some(isPlainObject))) return true;
    if (Array.isArray(obj.Results) && (typeof obj.Query === 'string' || obj.Results.some(isPlainObject))) return true;
    if (isPlainObject(obj.metadata) && typeof obj.metadata.sql === 'string' && obj.metadata.sql.trim().length > 0) {
        return true;
    }

    // Only treat a bare queryId reference as a live Data artifact when the declared artifact type/MIME
    // indicates a Data/Query/Report artifact OR companion query-snapshot metadata is present.
    // Prevents arbitrary JSON configs like `{"queryId":"123","enabled":true}` from firing live queries.
    const hasQueryId =
        (typeof obj.queryId === 'string' && obj.queryId.trim().length > 0) ||
        (typeof obj.QueryID === 'string' && obj.QueryID.trim().length > 0) ||
        (typeof obj.savedQueryId === 'string' && obj.savedQueryId.trim().length > 0) ||
        (typeof obj.SavedQueryID === 'string' && obj.SavedQueryID.trim().length > 0);
    if (hasQueryId) {
        const lowerType = typeName.trim().toLowerCase();
        const isDeclaredDataType =
            IsDataArtifact(typeName, contentType ?? null) ||
            lowerType.includes('query') ||
            lowerType.includes('report');
        const hasQuerySnapshotMeta =
            typeof obj.savedQueryName === 'string' ||
            typeof obj.interpretation === 'string' ||
            typeof obj.plan === 'string' ||
            Array.isArray(obj.columns) ||
            Array.isArray(obj.rows) ||
            Array.isArray(obj.tables);
        return isDeclaredDataType || hasQuerySnapshotMeta;
    }
    return false;
}

/**
 * Classify raw artifact content into a render kind + any parsed payload.
 * Order:
 * - Structured JSON: user-view → spreadsheet → slide-deck → diagram → rich-doc → chart →
 *   interactive → data → json-table → json (rendered via structured JsonInspectorView)
 * - Non-JSON: CSV spreadsheet → SVG → HTML → Mermaid diagram → chart → code → markdown → text.
 */
export function ClassifyArtifactContent(
    typeName: string,
    content: string,
    contentType?: string | null,
): Classification {
    const trimmed = content.trim();
    const t = typeName.toLowerCase();
    const c = (contentType ?? '').trim().toLowerCase();

    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        let parsed: unknown;
        let isValidJson = false;
        try {
            parsed = JSON.parse(trimmed);
            isValidJson = true;
        } catch {
            // not valid JSON, fall through to non-JSON classification
        }
        if (isValidJson) {
            try {
                const userViewRef = ExtractUserViewArtifactRef(typeName, parsed);
                if (userViewRef) return { kind: 'user-view', userViewRef, json: parsed };

                const workbook = ParseWorkbookArtifact(parsed);
                if (workbook) return { kind: 'spreadsheet', workbook, json: parsed };

                const slideDeck = ParseSlideDeckArtifact(parsed);
                if (slideDeck) return { kind: 'slide-deck', slideDeck, json: parsed };

                const diagram = ParseDiagramArtifact(parsed, typeName);
                if (diagram) return { kind: 'diagram', diagram, json: parsed };

                const richDoc = ParseRichDocumentArtifact(parsed, typeName);
                if (richDoc) return { kind: 'rich-doc', richDoc, json: parsed };

                // Structured data payloads (Query Builder / Data Snapshot / Search Result Set) with
                // inline rows/tables/queryId MUST stay on `data` even when they also carry `chartSpec`
                // so DataArtifactView renders Chart + Cards + Table + SQL together.
                if (isStructuredDataPayload(parsed, typeName, contentType)) {
                    return { kind: 'data', json: parsed };
                }

                const chart = ParseChartSpec(parsed);
                if (chart) return { kind: 'chart', chart, json: parsed };

                // Interactive react-runtime component specs carry both a `name` and a
                // `code` body — charts (chartType/data) and plain data JSON never do,
                // so this branch can't reclassify them.
                const spec = ToInteractiveSpec(parsed, typeName);
                if (spec) return { kind: 'interactive', spec };

                if (Array.isArray(parsed) && parsed.length > 0 && parsed.every(isPlainObject)) {
                    return { kind: 'json-table', rows: parsed };
                }
            } catch {
                // Defensive: a domain parser error on valid JSON must NEVER fall through to raw plain text.
            }
            return { kind: 'json', json: parsed };
        }
    }

    if (t === 'csv' || c === 'text/csv') {
        const csvWorkbook = ParseCsvToWorkbook(trimmed, typeName || 'CSV');
        if (csvWorkbook) return { kind: 'spreadsheet', workbook: csvWorkbook };
    }

    if (t.includes('svg') || looksLikeSvg(trimmed)) return { kind: 'svg' };
    if (t.includes('html') || looksLikeHtml(trimmed)) return { kind: 'html' };

    if (LooksLikeMermaidDiagram(trimmed)) {
        const mermaidDiagram = ParseMermaidText(trimmed, typeName || 'Diagram');
        if (mermaidDiagram) return { kind: 'diagram', diagram: mermaidDiagram };
    }

    if (t.includes('chart')) return { kind: 'chart' };
    if (t.includes('code') || t.includes('sql') || t.includes('script')) {
        return { kind: 'code', language: languageFromTypeName(typeName) };
    }
    if (t.includes('markdown') || t.includes('report') || t.includes('document') || /[#*`]/.test(trimmed)) return { kind: 'markdown' };
    return { kind: 'text' };
}

function classify(typeName: string, content: string, contentType?: string | null): Classification {
    return ClassifyArtifactContent(typeName, content, contentType);
}

/**
 * Projects a different version from `artifact.Versions` into an active {@link LoadedArtifact}
 * snapshot, re-running classification so the mobile artifact viewer can switch versions
 * instantaneously without re-querying MJAPI.
 */
export function SelectArtifactVersion(artifact: LoadedArtifact, versionNumber: number): LoadedArtifact {
    const version = artifact.Versions?.find((v) => v.VersionNumber === versionNumber);
    if (!version) {
        return artifact;
    }
    const isFileBacked = version.ContentMode === 'File';
    const rawContent = version.Content ?? '';
    const hasInlineContent = rawContent.trim().length > 0;

    if (artifact.Source === 'artifact' && (isFileBacked || !hasInlineContent)) {
        const fallbackReason = buildStandaloneFallbackReason(
            {
                FileName: version.FileName,
                MimeType: version.MimeType,
            },
            isFileBacked,
        );
        return {
            ...artifact,
            name: version.Name || artifact.name,
            description: version.Description ?? artifact.description,
            ContentType: version.MimeType,
            Version: version.VersionNumber,
            VersionID: version.ID,
            content: '',
            kind: 'desktop-fallback',
            UserViewRef: undefined,
            RichDoc: undefined,
            Workbook: undefined,
            SlideDeck: undefined,
            Diagram: undefined,
            Rows: undefined,
            Json: undefined,
            chart: undefined,
            Spec: undefined,
            Language: undefined,
            ContentMode: version.ContentMode,
            FileName: version.FileName,
            FileID: version.FileID,
            ContentSizeBytes: version.ContentSizeBytes,
            FallbackReason: fallbackReason,
        };
    }

    const classified = classify(artifact.TypeName, rawContent, version.MimeType);
    return {
        ...artifact,
        name: version.Name || artifact.name,
        description: version.Description ?? artifact.description,
        ContentType: version.MimeType,
        Version: version.VersionNumber,
        VersionID: version.ID,
        content: rawContent,
        kind: classified.kind,
        UserViewRef: classified.userViewRef,
        RichDoc: classified.richDoc,
        Workbook: classified.workbook,
        SlideDeck: classified.slideDeck,
        Diagram: classified.diagram,
        Rows: classified.rows,
        Json: classified.json,
        chart: classified.chart,
        Spec: classified.spec,
        Language: classified.language,
        ContentMode: version.ContentMode ?? 'Text',
        FileName: version.FileName,
        FileID: version.FileID,
        ContentSizeBytes: version.ContentSizeBytes,
        FallbackReason: undefined,
    };
}

/** Which backing MJ entity stores an artifact row (`MJ: Artifacts` vs legacy `MJ: Conversation Artifacts`). */
export type ArtifactSource = 'artifact' | 'conversation-artifact';

/**
 * Thrown when an explicitly requested artifact version record does not exist or is no longer
 * accessible, distinguishing missing/deleted versions from transient backend errors such as
 * `"Service unavailable"`.
 */
export class ArtifactVersionUnavailableError extends Error {
    public readonly VersionID: string;
    public readonly ArtifactLabel?: string;

    constructor(versionId: string, artifactLabel?: string) {
        const message = artifactLabel
            ? `Requested artifact version "${versionId}" is unavailable for artifact "${artifactLabel}".`
            : `Artifact version "${versionId}" is unavailable.`;
        super(message);
        this.name = 'ArtifactVersionUnavailableError';
        this.VersionID = versionId;
        this.ArtifactLabel = artifactLabel;
        Object.setPrototypeOf(this, new.target.prototype);
    }
}

/** Type guard identifying {@link ArtifactVersionUnavailableError} instances. */
export function IsArtifactVersionUnavailableError(err: unknown): err is ArtifactVersionUnavailableError {
    return err instanceof ArtifactVersionUnavailableError;
}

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
    versionId?: string | null,
): Promise<LoadedArtifact | null> {
    const md = new Metadata();  // global-provider-ok: single-provider mobile client (one MJAPI connection via useMJ()); no per-provider threading
    const currentUser = contextUser ?? md.CurrentUser;

    if (sourceHint === 'artifact') {
        return loadStandaloneArtifact(md, artifactId, currentUser, versionId);
    }

    const artifact = await md.GetEntityObject<MJConversationArtifactEntity>('MJ: Conversation Artifacts', currentUser);
    let loaded = artifactId.trim() ? await artifact.Load(artifactId) : false;
    if (!loaded && versionId?.trim()) {
        // Support Project Record Links targeting legacy `MJ: Conversation Artifact Versions` directly.
        const legacyParentRes = await new RunView().RunView<{ ConversationArtifactID?: string | null }>(
            {
                EntityName: 'MJ: Conversation Artifact Versions',
                ExtraFilter: `ID='${EscapeSQLString(versionId.trim())}'`,
                Fields: ['ConversationArtifactID'],
                MaxRows: 1,
                ResultType: 'simple',
            },
            currentUser,
        );
        const legacyParentId = legacyParentRes.Success
            ? legacyParentRes.Results?.[0]?.ConversationArtifactID?.trim()
            : undefined;
        if (legacyParentId) {
            loaded = await artifact.Load(legacyParentId);
        }
    }
    if (loaded) {
        const versions = await loadVisibleVersions(artifact, currentUser);
        const versionItems: ArtifactVersionItem[] = versions.map((v, idx) => ({
            ID: v.ID,
            // Assign distinct descending fallback numbers when legacy rows carry null Version.
            VersionNumber: v.Version ?? Math.max(1, versions.length - idx),
            Name: null,
            Description: null,
            Content: v.Content ?? '',
            ContentLoaded: true,
            MimeType: null,
            ContentMode: 'Text',
            FileName: null,
            FileID: null,
            ContentSizeBytes: null,
            CreatedAt: v.__mj_CreatedAt ? new Date(v.__mj_CreatedAt) : null,
        }));
        const requestedVersionId = versionId?.trim() || null;
        let active: ArtifactVersionItem | undefined;
        if (requestedVersionId) {
            active = versionItems.find((v) => UUIDsEqual(v.ID, requestedVersionId));
            if (!active) {
                throw new ArtifactVersionUnavailableError(requestedVersionId, artifact.Name || artifactId);
            }
        } else {
            active = versionItems[0];
        }
        const content = active?.Content ?? '';
        const { kind, userViewRef, richDoc, workbook, slideDeck, diagram, rows, json, chart, spec, language } =
            classify(artifact.ArtifactType ?? '', content);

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
            Version: active?.VersionNumber ?? 1,
            VersionCount: versionItems.length,
            VersionID: active?.ID ?? null,
            Source: 'conversation-artifact',
            Versions: versionItems,
            content,
            kind,
            UserViewRef: userViewRef,
            RichDoc: richDoc,
            Workbook: workbook,
            SlideDeck: slideDeck,
            Diagram: diagram,
            Rows: rows,
            Json: json,
            chart,
            Spec: spec,
            Language: language,
        };
    }

    return loadStandaloneArtifact(md, artifactId, currentUser, versionId);
}

interface StandaloneVersionMetaRow {
    readonly ID: string;
    readonly VersionNumber: number | null;
    readonly Name?: string | null;
    readonly Description?: string | null;
    readonly Content?: string | null;
    readonly MimeType?: string | null;
    readonly ContentMode?: MJArtifactVersionEntity['ContentMode'] | null;
    readonly FileName?: string | null;
    readonly FileID?: string | null;
    readonly ContentSizeBytes?: number | null;
    readonly __mj_CreatedAt?: Date | string | null;
}

/**
 * Loads the raw text `Content` of a single artifact version on demand when the user
 * switches to a version whose metadata was loaded without the `Content` LOB column.
 */
export async function LoadArtifactVersionContent(
    versionId: string,
    source: ArtifactSource = 'artifact',
    contextUser?: UserInfo,
): Promise<string> {
    const trimmed = versionId.trim();
    if (!trimmed) return '';
    const md = new Metadata(); // global-provider-ok: single-provider mobile client
    const currentUser = contextUser ?? md.CurrentUser;
    const rv = new RunView();
    const escapedId = EscapeSQLString(trimmed);
    const res =
        source === 'conversation-artifact'
            ? await rv.RunView<{ ID: string; Content?: string | null }>(
                  {
                      EntityName: 'MJ: Conversation Artifact Versions',
                      ExtraFilter: `ID='${escapedId}'`,
                      Fields: ['ID', 'Content'],
                      MaxRows: 1,
                      ResultType: 'simple',
                  },
                  currentUser,
              )
            : await rv.RunView<{ ID: string; Content?: string | null }>(
                  {
                      EntityName: 'MJ: Artifact Versions',
                      ExtraFilter: `ID='${escapedId}'`,
                      Fields: ['ID', 'Content'],
                      MaxRows: 1,
                      ResultType: 'simple',
                  },
                  currentUser,
              );
    if (!res.Success) {
        throw new Error(res.ErrorMessage || `Could not load content for artifact version "${trimmed}".`);
    }
    const row = res.Results?.[0];
    if (!row) {
        throw new ArtifactVersionUnavailableError(trimmed);
    }
    return row.Content ?? '';
}

/**
 * Fallback loader for modern workspace artifacts stored in `MJ: Artifacts` + `MJ: Artifact Versions`
 * (the entity powering top-level workspace artifact lists and modern conversation artifacts in MJ v5+).
 *
 * Fetches version metadata without the `Content` LOB column first (avoiding multi-megabyte payloads
 * on versioned artifacts) and fetches `Content` only for the active selected version.
 */
async function loadStandaloneArtifact(
    md: Metadata,
    artifactId: string,
    currentUser: UserInfo,
    versionId?: string | null,
): Promise<LoadedArtifact | null> {
    let resolvedArtifactId = artifactId.trim();
    const standalone = await md.GetEntityObject<MJArtifactEntity>('MJ: Artifacts', currentUser);
    let loaded = resolvedArtifactId ? await standalone.Load(resolvedArtifactId) : false;
    if (!loaded && versionId?.trim()) {
        // Support Project Record Links targeting `MJ: Artifact Versions` directly by resolving parent ArtifactID.
        const parentRes = await new RunView().RunView<{ ArtifactID?: string | null }>(
            {
                EntityName: 'MJ: Artifact Versions',
                ExtraFilter: `ID='${EscapeSQLString(versionId.trim())}'`,
                Fields: ['ArtifactID'],
                MaxRows: 1,
                ResultType: 'simple',
            },
            currentUser,
        );
        const parentId = parentRes.Success ? parentRes.Results?.[0]?.ArtifactID?.trim() : undefined;
        if (parentId) {
            resolvedArtifactId = parentId;
            loaded = await standalone.Load(resolvedArtifactId);
        }
    }
    if (!loaded) return null;
    // Match message-card visibility: internal System Only artifacts are not exposed on mobile.
    if (standalone.Visibility === 'System Only') return null;

    const versionsResult = await new RunView().RunView<StandaloneVersionMetaRow>(
        {
            EntityName: 'MJ: Artifact Versions',
            ExtraFilter: `ArtifactID='${EscapeSQLString(standalone.ID)}'`,
            OrderBy: 'VersionNumber DESC',
            Fields: [
                'ID',
                'VersionNumber',
                'Name',
                'Description',
                'MimeType',
                'ContentMode',
                'FileName',
                'FileID',
                'ContentSizeBytes',
                '__mj_CreatedAt',
            ],
            ResultType: 'simple',
        },
        currentUser,
    );
    if (!versionsResult.Success) {
        throw new Error(
            versionsResult.ErrorMessage ||
                `Could not load versions for artifact "${standalone.Name || artifactId}".`,
        );
    }
    const versions: StandaloneVersionMetaRow[] = versionsResult.Results ?? [];
    const versionItems: ArtifactVersionItem[] = versions.map((v, idx) => {
        const hasInlineField = Object.prototype.hasOwnProperty.call(v, 'Content');
        return {
            ID: v.ID,
            VersionNumber: v.VersionNumber ?? Math.max(1, versions.length - idx),
            Name: v.Name ?? null,
            Description: v.Description ?? null,
            Content: typeof v.Content === 'string' ? v.Content : '',
            ContentLoaded: hasInlineField || v.ContentMode === 'File',
            MimeType: v.MimeType ?? null,
            ContentMode: v.ContentMode ?? null,
            FileName: v.FileName ?? null,
            FileID: v.FileID ?? null,
            ContentSizeBytes: v.ContentSizeBytes ?? null,
            CreatedAt: v.__mj_CreatedAt ? new Date(v.__mj_CreatedAt) : null,
        };
    });

    const requestedVersionId = versionId?.trim() || null;
    let resolvedIdx = 0;
    if (requestedVersionId) {
        const activeIdx = versionItems.findIndex((v) => UUIDsEqual(v.ID, requestedVersionId));
        if (activeIdx < 0) {
            throw new ArtifactVersionUnavailableError(requestedVersionId, standalone.Name || artifactId);
        }
        resolvedIdx = activeIdx;
    }
    let active = versionItems[resolvedIdx];

    if (active && active.ContentMode !== 'File' && !active.ContentLoaded) {
        let loadedContent: string;
        try {
            loadedContent = await LoadArtifactVersionContent(active.ID, 'artifact', currentUser);
        } catch (err) {
            if (requestedVersionId && IsArtifactVersionUnavailableError(err)) {
                throw new ArtifactVersionUnavailableError(requestedVersionId, standalone.Name || artifactId);
            }
            throw err;
        }
        active = { ...active, Content: loadedContent, ContentLoaded: true };
        versionItems[resolvedIdx] = active;
    }

    const typeName = standalone.Type ?? 'Artifact';
    const rawContent = active?.Content ?? '';
    const isFileBacked = active?.ContentMode === 'File';
    const hasInlineContent = rawContent.trim().length > 0;

    if (isFileBacked || !hasInlineContent) {
        const fallbackReason = buildStandaloneFallbackReason(
            active
                ? {
                      FileName: active.FileName,
                      MimeType: active.MimeType,
                  }
                : undefined,
            isFileBacked,
        );
        return {
            id: standalone.ID,
            name: active?.Name || standalone.Name,
            description: active?.Description ?? standalone.Description,
            TypeName: typeName,
            ContentType: active?.MimeType ?? null,
            Version: active?.VersionNumber ?? 1,
            VersionCount: versionItems.length,
            VersionID: active?.ID ?? null,
            Source: 'artifact',
            Versions: versionItems,
            content: '',
            kind: 'desktop-fallback',
            ContentMode: active?.ContentMode ?? null,
            FileName: active?.FileName ?? null,
            FileID: active?.FileID ?? null,
            ContentSizeBytes: active?.ContentSizeBytes ?? null,
            FallbackReason: fallbackReason,
        };
    }

    const { kind, userViewRef, richDoc, workbook, slideDeck, diagram, rows, json, chart, spec, language } =
        classify(typeName, rawContent, active?.MimeType);

    return {
        id: standalone.ID,
        name: active?.Name || standalone.Name,
        description: active?.Description ?? standalone.Description,
        TypeName: typeName,
        ContentType: active?.MimeType ?? null,
        Version: active?.VersionNumber ?? 1,
        VersionCount: versionItems.length,
        VersionID: active?.ID ?? null,
        Source: 'artifact',
        Versions: versionItems,
        content: rawContent,
        kind,
        UserViewRef: userViewRef,
        RichDoc: richDoc,
        Workbook: workbook,
        SlideDeck: slideDeck,
        Diagram: diagram,
        Rows: rows,
        Json: json,
        chart,
        Spec: spec,
        Language: language,
        ContentMode: active?.ContentMode ?? 'Text',
        FileName: active?.FileName ?? null,
        FileID: active?.FileID ?? null,
        ContentSizeBytes: active?.ContentSizeBytes ?? null,
    };
}

function buildStandaloneFallbackReason(
    latest: Pick<ArtifactVersionItem, 'FileName' | 'MimeType'> | undefined,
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
    /** Backing entity source so tapping the dock row opens the exact entity without probing. */
    Source?: ArtifactSource;
    /** Latest linked version number, when known. */
    VersionNumber?: number;
    /** Latest linked version ID, when known. */
    VersionID?: string | null;
};

interface DetailArtifactJunctionRow {
    readonly ID: string;
    readonly ConversationDetailID: string;
    readonly ArtifactVersionID: string;
    readonly Direction: 'Input' | 'Output';
    readonly __mj_CreatedAt?: Date | string | null;
}

interface ModernArtifactVersionMetaRow {
    readonly ID: string;
    readonly ArtifactID: string;
    readonly VersionNumber: number;
    readonly Name: string | null;
    readonly Description: string | null;
    readonly MimeType: string | null;
    readonly ContentMode: MJArtifactVersionEntity['ContentMode'] | null;
    readonly __mj_CreatedAt?: Date | string | null;
}

interface ModernArtifactMetaRow {
    readonly ID: string;
    readonly Name: string;
    readonly Type: string | null;
    readonly Description: string | null;
    readonly Visibility: MJArtifactEntity['Visibility'] | null;
}

/** Maximum IDs per SQL `IN (...)` batch to avoid query-parser limits on large threads. */
const SQL_IN_CHUNK_SIZE = 200; // Keeps batched IN(...) filters safely under SQL Server & PostgreSQL clause limits

function chunkIds(ids: readonly string[], size: number = SQL_IN_CHUNK_SIZE): string[][] {
    const chunks: string[][] = [];
    for (let i = 0; i < ids.length; i += size) {
        chunks.push(ids.slice(i, i + size));
    }
    return chunks;
}

/**
 * Loads modern `MJ: Conversation Detail Artifacts` → `MJ: Artifact Versions` → `MJ: Artifacts`
 * links for a batch of conversation message IDs using batched `RunView` queries (chunked by
 * {@link SQL_IN_CHUNK_SIZE}, never N+1), mirroring MJ Explorer's `ConversationEngine.buildWindowArtifactMap`.
 *
 * Excludes the heavy `Content` LOB column when building inline message cards and omits
 * `Visibility === 'System Only'` internal artifacts. Tolerant of query failures so a
 * permission-restricted artifact table never prevents the chat thread from loading.
 */
export async function LoadConversationDetailArtifactsMap(
    detailIds: readonly string[],
    contextUser?: UserInfo,
): Promise<UUIDMap<ConversationMessageArtifactRef[]>> {
    const byDetailId = new UUIDMap<ConversationMessageArtifactRef[]>();
    const uniqueDetailIds = [...new UUIDSet(detailIds.map((id) => id?.trim() ?? '').filter(Boolean))];
    if (uniqueDetailIds.length === 0) {
        return byDetailId;
    }

    const md = new Metadata(); // global-provider-ok: single-provider mobile client
    const currentUser = contextUser ?? md.CurrentUser;
    const rv = new RunView();

    try {
        const junctions: DetailArtifactJunctionRow[] = [];
        for (const chunk of chunkIds(uniqueDetailIds)) {
            const junctionResult = await rv.RunView<DetailArtifactJunctionRow>(
                {
                    EntityName: 'MJ: Conversation Detail Artifacts',
                    ExtraFilter: `ConversationDetailID IN (${quotedIdList(chunk)}) AND Direction='Output'`,
                    OrderBy: '__mj_CreatedAt ASC',
                    Fields: ['ID', 'ConversationDetailID', 'ArtifactVersionID', 'Direction', '__mj_CreatedAt'],
                    ResultType: 'simple',
                },
                currentUser,
            );
            if (junctionResult.Success && junctionResult.Results?.length) {
                junctions.push(...junctionResult.Results);
            }
        }
        if (junctions.length === 0) {
            return byDetailId;
        }

        const versionIds = [...new UUIDSet(junctions.map((j) => j.ArtifactVersionID).filter(Boolean))];
        if (versionIds.length === 0) {
            return byDetailId;
        }

        const versionById = new UUIDMap<ModernArtifactVersionMetaRow>();
        const artifactIdSet = new UUIDSet();
        for (const chunk of chunkIds(versionIds)) {
            const versionResult = await rv.RunView<ModernArtifactVersionMetaRow>(
                {
                    EntityName: 'MJ: Artifact Versions',
                    ExtraFilter: `ID IN (${quotedIdList(chunk)})`,
                    Fields: ['ID', 'ArtifactID', 'VersionNumber', 'Name', 'Description', 'MimeType', 'ContentMode', '__mj_CreatedAt'],
                    ResultType: 'simple',
                },
                currentUser,
            );
            if (versionResult.Success && versionResult.Results?.length) {
                for (const v of versionResult.Results) {
                    if (!v?.ID) continue;
                    versionById.Set(v.ID, v);
                    if (v.ArtifactID) artifactIdSet.Add(v.ArtifactID);
                }
            }
        }

        const artifactIds = [...artifactIdSet];
        if (artifactIds.length === 0) {
            return byDetailId;
        }

        const artifactById = new UUIDMap<ModernArtifactMetaRow>();
        for (const chunk of chunkIds(artifactIds)) {
            const artifactResult = await rv.RunView<ModernArtifactMetaRow>(
                {
                    EntityName: 'MJ: Artifacts',
                    ExtraFilter: `ID IN (${quotedIdList(chunk)})`,
                    Fields: ['ID', 'Name', 'Type', 'Description', 'Visibility'],
                    ResultType: 'simple',
                },
                currentUser,
            );
            if (artifactResult.Success && artifactResult.Results?.length) {
                for (const a of artifactResult.Results) {
                    if (!a?.ID) continue;
                    if (a.Visibility === 'System Only') continue;
                    artifactById.Set(a.ID, a);
                }
            }
        }

        const seenPerDetail = new UUIDMap<UUIDSet>();
        for (const junction of junctions) {
            const version = versionById.Get(junction.ArtifactVersionID);
            const artifact = version ? artifactById.Get(version.ArtifactID) : undefined;
            if (!version || !artifact) {
                continue;
            }
            let detailSeen = seenPerDetail.Get(junction.ConversationDetailID);
            if (!detailSeen) {
                detailSeen = new UUIDSet();
                seenPerDetail.Set(junction.ConversationDetailID, detailSeen);
            }
            // Deduplicate identical artifact-version pairs on the same message.
            if (detailSeen.Has(version.ID)) {
                continue;
            }
            detailSeen.Add(version.ID);

            const ref: ConversationMessageArtifactRef = {
                ArtifactID: artifact.ID,
                ArtifactVersionID: version.ID,
                Name: version.Name?.trim() || artifact.Name?.trim() || 'Artifact',
                TypeName: artifact.Type?.trim() || 'Artifact',
                VersionNumber: version.VersionNumber ?? 1,
                Source: 'artifact',
                Description: version.Description ?? artifact.Description ?? null,
                MimeType: version.MimeType ?? null,
                ContentMode: version.ContentMode ?? null,
            };
            const list = byDetailId.Get(junction.ConversationDetailID) ?? [];
            list.push(ref);
            byDetailId.Set(junction.ConversationDetailID, list);
        }
    } catch (err) {
        console.warn('Modern conversation detail artifacts could not be read:', err);
    }

    return byDetailId;
}

/** Bucket an artifact into a dock category using its type + latest content. */
function categorize(typeName: string, content: string): ArtifactTypeCategory {
    const kind = classify(typeName, content).kind;
    if (kind === 'chart') return 'chart';
    if (kind === 'json-table' || kind === 'user-view' || kind === 'spreadsheet' || kind === 'data') return 'table';
    const t = typeName.toLowerCase();
    if (t.includes('chart') || t.includes('graph')) return 'chart';
    if (t.includes('table') || t.includes('grid') || t.includes('data') || t.includes('view') || t.includes('sheet') || t.includes('csv')) return 'table';
    return 'document';
}

/** Build a clean, human-readable one-line preview (never raw JSON). */
function previewOf(description: string | null, content: string, typeName: string = ''): string {
    return ExtractHumanReadablePreview(description, content, typeName);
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
    const [artifactsResult, inScopeLinks, anyPathLinks, mainDetailsResult] = await rv.RunViews(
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
            {
                EntityName: 'MJ: Conversation Details',
                ExtraFilter: ConversationEngine.LiveRowsFilter(ConversationEngine.ScopeFilter(scope)),
                OrderBy: 'Sequence ASC',
                Fields: ['ID', 'AgentID'],
                MaxRows: 500,
                ResultType: 'simple',
            },
        ],
        currentUser,
    );
    const links = BuildArtifactLinks(inScopeLinks, anyPathLinks);
    const rows: MJConversationArtifactEntity[] = artifactsResult.Success ? (artifactsResult.Results ?? []) : [];
    const legacyArtifacts = rows.filter((a) => IsArtifactVisible(links, a.ID));

    const mainDetails = (mainDetailsResult?.Success
        ? ((mainDetailsResult.Results ?? []) as Array<{ ID?: string; AgentID?: string | null }>)
        : []
    ).filter((d): d is { ID: string; AgentID?: string | null } => typeof d?.ID === 'string' && d.ID.length > 0);

    const detailAgentById = new UUIDMap<string | null>();
    for (const d of mainDetails) {
        detailAgentById.Set(d.ID, d.AgentID ?? null);
    }

    const modernByDetail = await LoadConversationDetailArtifactsMap(
        mainDetails.map((d) => d.ID),
        currentUser,
    );

    const modernList: Array<{ Ref: ConversationMessageArtifactRef; AgentId: string | null }> = [];
    const seenIds = new UUIDSet();
    for (const d of mainDetails) {
        const refs = modernByDetail.Get(d.ID) ?? [];
        for (const ref of refs) {
            if (seenIds.Has(ref.ArtifactID)) continue;
            seenIds.Add(ref.ArtifactID);
            modernList.push({ Ref: ref, AgentId: detailAgentById.Get(d.ID) ?? null });
        }
    }

    if (legacyArtifacts.length === 0 && modernList.length === 0) return [];

    const [contentByArtifact, agentNameById] = await Promise.all([
        legacyArtifacts.length > 0
            ? loadLatestContent(rv, legacyArtifacts.map((a) => a.ID), links, currentUser)
            : Promise.resolve(new Map<string, string>()),
        loadAgentNames(rv, currentUser),
    ]);

    const modernSummaries: ArtifactSummary[] = modernList.map(({ Ref, AgentId }) => ({
        id: Ref.ArtifactID,
        name: Ref.Name,
        description: Ref.Description,
        TypeName: Ref.TypeName,
        Category: categorize(Ref.TypeName, ''),
        Preview: previewOf(Ref.Description, '', Ref.TypeName),
        AgentId: AgentId,
        AgentName: AgentId ? (agentNameById.get(AgentId) ?? null) : null,
        Source: 'artifact',
        VersionNumber: Ref.VersionNumber,
        VersionID: Ref.ArtifactVersionID,
    }));

    const legacySummaries: ArtifactSummary[] = [];
    for (const artifact of legacyArtifacts) {
        if (seenIds.Has(artifact.ID)) continue;
        seenIds.Add(artifact.ID);
        const content = contentByArtifact.get(artifact.ID) ?? '';
        const agentId = ArtifactAgentInScope(links, artifact.ID);
        const typeName = artifact.ArtifactType ?? 'Artifact';
        legacySummaries.push({
            id: artifact.ID,
            name: artifact.Name,
            description: artifact.Description,
            TypeName: typeName,
            Category: categorize(typeName, content),
            Preview: previewOf(artifact.Description, content, typeName),
            AgentId: agentId,
            AgentName: agentId ? (agentNameById.get(agentId) ?? null) : null,
            Source: 'conversation-artifact',
        });
    }

    return [...modernSummaries, ...legacySummaries];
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
    if (!versionResult.Success) {
        throw new Error(
            versionResult.ErrorMessage || 'Could not load shared collection artifacts.',
        );
    }
    const versionIds = [
        ...new UUIDSet((versionResult.Results ?? []).map((r) => r.ArtifactVersionID).filter(Boolean)),
    ];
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
    if (!artifactResult.Success) {
        throw new Error(
            artifactResult.ErrorMessage || 'Could not resolve artifact versions for shared collections.',
        );
    }
    return (artifactResult.Results ?? []).map((r) => r.ArtifactID).filter(Boolean);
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
    if (!standaloneResult.Success) {
        throw new Error(
            standaloneResult.ErrorMessage ||
                conversationResult?.ErrorMessage ||
                'Could not load artifacts.',
        );
    }
    if (
        conversationResult &&
        !conversationResult.Success &&
        (standaloneResult.Results?.length ?? 0) === 0
    ) {
        throw new Error(
            conversationResult.ErrorMessage || 'Could not load conversation artifacts.',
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
