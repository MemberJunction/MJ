/**
 * @fileoverview Server-side secure Diagram import/export transfer engine (`§3.1–3.3`, `§5.1`, PR1-S39).
 *
 * Enforces bounded payload limits, magic-byte & extension sniffing, non-guest/non-magic-link
 * authorization, rollback on partial persistence failures, safe Workflow-to-Diagram projection
 * on export, and explicit `PNG_BROWSER_ONLY` refusal for server-side PNG export.
 */
import {
    type IMetadataProvider,
    RemoteOperationError,
    RunView,
    type UserInfo,
} from '@memberjunction/core';
import {
    ArtifactMetadataEngine,
    ArtifactPermissionEngine,
    Base64ToBytesIsomorphic,
    BuildArtifactVersionConfigurationWithPreview,
    BuildSafeZipArchive,
    BytesToBase64Isomorphic,
    EncodeUtf8,
    ExtractSafeZipArchive,
    MJArtifactEntity,
    MJArtifactTypeEntity,
    MJArtifactVersionEntity,
    MJCollectionArtifactEntity,
    MJCollectionEntity,
    MJEnvironmentEntityExtended,
    NormalizeSafeArchivePath,
    SanitizeArchiveSegmentName,
    type ArtifactExportDocumentInput,
    type ArtifactExportDocumentOutput,
    type ArtifactImportDocumentInput,
    type ArtifactImportDocumentOutput,
    type ArtifactTransferFidelityWarning,
    type LibraryExportCollectionInput,
    type LibraryExportCollectionOutput,
    type LibraryExportItemSummary,
    type LibraryImportFileEntry,
    type LibraryImportFileResult,
    type LibraryImportFolderInput,
    type LibraryImportFolderOutput,
    type OfficeZipEntry,
} from '@memberjunction/core-entities';
import { BaseSingleton, EscapeSQLString, GroupByUUID, IsValidUUID, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { CreateDiagramArchiveAdapter } from '@memberjunction/artifacts-core';
import {
    DiagramIdsEqual,
    DiagramIdSet,
    NormalizeDiagramDocument,
    ParseDiagramJson,
    SerializeDiagramJson,
    type DiagramDocument,
} from '@memberjunction/diagram-core';
import {
    DEFAULT_DIAGRAM_FORMAT_LIMITS,
    DetectDiagramFormat,
    ExportDiagram,
    ExportDiagramToPdf,
    ImportDiagram,
    type DiagramFormatDiagnostic,
    type DiagramFormatId,
    type DiagramMermaidDialect,
} from '@memberjunction/diagram-core/formats';
import type { WorkflowDraftDocument } from '@memberjunction/workflow-studio-core';
import {
    FilterDiagramDocumentPages,
    ProjectWorkflowDraftToDiagram,
} from '@memberjunction/ai-agents';

/** Maximum raw import payload size accepted by server transfer (50 MiB, matching §3.1 ZIP limit). */
export const MAX_SERVER_DIAGRAM_IMPORT_BYTES = DEFAULT_DIAGRAM_FORMAT_LIMITS.ZipMaxCompressedBytes; // 50 MiB DoS ceiling (§3.1)

/** Maximum Base64 string length corresponding to `MAX_SERVER_DIAGRAM_IMPORT_BYTES` (4/3 + padding). */
export const MAX_SERVER_DIAGRAM_IMPORT_BASE64_CHARS = Math.ceil((MAX_SERVER_DIAGRAM_IMPORT_BYTES * 4) / 3) + 64; // Base64 ceiling derived from 50 MiB raw payload limit

const DIAGRAM_ONLY_EXTENSIONS: ReadonlySet<string> = new Set([
    'vsdx',
    'drawio',
    'lucid',
    'mmd',
    'mermaid',
    'svg',
]);

const DIAGRAM_MIME_TYPE = 'application/vnd.mj.diagram+json';

export type ServerDiagramExportFormat = DiagramFormatId | 'pdf' | 'png';

export interface DiagramServerImportRequest {
    FileName: string;
    Base64Bytes: string;
    Format?: DiagramFormatId | null;
    CollectionID?: string | null;
    ExistingArtifactID?: string | null;
    Title?: string | null;
    VersionComment?: string | null;
    EnvironmentID?: string | null;
    /** When `true`, confirms replacing an existing Diagram when the format adapter reports fidelity losses (§3.2). */
    AcceptLosses?: boolean | null;
}

/** Additive input shape accepting optional `AcceptLosses` on `Artifact.ImportDocument` calls for Diagrams. */
export type DiagramAwareImportDocumentInput = ArtifactImportDocumentInput & {
    AcceptLosses?: boolean | null;
};

/** Additive input shape accepting optional `AcceptLosses` on `Library.ImportFolder` calls for Diagrams. */
export type DiagramAwareLibraryImportFolderInput = LibraryImportFolderInput & {
    AcceptLosses?: boolean | null;
};

export interface DiagramServerImportResult {
    ArtifactID: string;
    ArtifactVersionID: string;
    VersionNumber: number;
    Name: string;
    ArtifactTypeName: 'Diagram';
    DetectedFormat: DiagramFormatId;
    PageCount: number;
    Warnings: DiagramFormatDiagnostic[];
    Losses: DiagramFormatDiagnostic[];
}

export interface DiagramServerExportRequest {
    ArtifactID: string;
    VersionNumber?: number | null;
    Format: ServerDiagramExportFormat;
    PageIDs?: string[];
    MermaidDialect?: DiagramMermaidDialect;
    FileName?: string;
    Strict?: boolean;
}

export interface DiagramServerExportResult {
    ArtifactID: string;
    VersionNumber: number;
    FileName: string;
    MimeType: string;
    Format: Exclude<ServerDiagramExportFormat, 'png'>;
    Base64Bytes: string;
    SizeBytes: number;
    Warnings: DiagramFormatDiagnostic[];
    Losses: DiagramFormatDiagnostic[];
}

function extractExtension(fileName: string): string {
    const clean = (fileName ?? '').trim();
    const dot = clean.lastIndexOf('.');
    return dot >= 0 ? clean.slice(dot + 1).toLowerCase() : '';
}

function stripExtension(fileName: string): string {
    const clean = (fileName ?? '').trim();
    const dot = clean.lastIndexOf('.');
    return dot > 0 ? clean.slice(0, dot) : clean;
}

function assertAuthenticatedNonGuestPrincipal(user: UserInfo, opName: string): void {
    if (!user?.ID || user.IsMagicLinkAnonymous || user.MagicLinkScope) {
        throw new RemoteOperationError('FORBIDDEN', `Guest or scope-limited sessions cannot execute ${opName}.`);
    }
}

function decodeBoundedBase64(base64Bytes: string): Uint8Array {
    const trimmed = (base64Bytes ?? '').trim();
    if (!trimmed) {
        throw new RemoteOperationError('INVALID_INPUT', 'Base64Bytes payload must be non-empty.');
    }
    if (trimmed.length > MAX_SERVER_DIAGRAM_IMPORT_BASE64_CHARS) {
        throw new RemoteOperationError(
            'INVALID_INPUT',
            `Diagram import payload exceeds maximum allowed size (${MAX_SERVER_DIAGRAM_IMPORT_BYTES} bytes).`,
        );
    }
    const bytes = new Uint8Array(Buffer.from(trimmed, 'base64'));
    if (bytes.byteLength === 0) {
        throw new RemoteOperationError('INVALID_INPUT', 'Decoded diagram import payload is empty.');
    }
    if (bytes.byteLength > MAX_SERVER_DIAGRAM_IMPORT_BYTES) {
        throw new RemoteOperationError(
            'INVALID_INPUT',
            `Decoded diagram payload (${bytes.byteLength} bytes) exceeds limit (${MAX_SERVER_DIAGRAM_IMPORT_BYTES} bytes).`,
        );
    }
    return bytes;
}

function readOptionalStringProp(record: Record<string, unknown>, keys: readonly string[]): string | undefined {
    for (const key of keys) {
        const val = record[key];
        if (typeof val === 'string' && val.trim().length > 0) {
            return val.trim();
        }
    }
    return undefined;
}

/**
 * Checks pending suggestions preserved in `priorConfiguration` against the newly imported
 * `DiagramDocument`, returning a diagnostic warning for every suggestion whose anchored
 * target element or page no longer exists (§3.2, PR1-M05 F-4).
 */
function collectOrphanedSuggestionWarnings(
    priorConfiguration: string | null,
    nextDoc: DiagramDocument,
): DiagramFormatDiagnostic[] {
    if (!priorConfiguration || !priorConfiguration.trim()) {
        return [];
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(priorConfiguration);
    } catch {
        return [];
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return [];
    }
    const suggestions = (parsed as Record<string, unknown>).suggestions;
    if (!Array.isArray(suggestions) || suggestions.length === 0) {
        return [];
    }

    const pageIds = new DiagramIdSet((nextDoc.Pages ?? []).map((p) => p.ID));
    const layerIds = new DiagramIdSet((nextDoc.Layers ?? []).map((l) => l.ID));
    const nodeIds = new DiagramIdSet(nextDoc.Nodes.map((n) => n.ID));
    const edgeIds = new DiagramIdSet(nextDoc.Edges.map((e) => e.ID));
    const groupIds = new DiagramIdSet(nextDoc.Groups.map((g) => g.ID));
    const annotationIds = new DiagramIdSet((nextDoc.Annotations ?? []).map((a) => a.ID));
    const allElementIds = new DiagramIdSet([
        ...(nextDoc.Pages ?? []).map((p) => p.ID),
        ...(nextDoc.Layers ?? []).map((l) => l.ID),
        ...nextDoc.Nodes.map((n) => n.ID),
        ...nextDoc.Edges.map((e) => e.ID),
        ...nextDoc.Groups.map((g) => g.ID),
        ...(nextDoc.Annotations ?? []).map((a) => a.ID),
    ]);

    const warnings: DiagramFormatDiagnostic[] = [];
    for (const rawItem of suggestions) {
        if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
            continue;
        }
        const rec = rawItem as Record<string, unknown>;
        const status = typeof rec.Status === 'string' ? rec.Status.trim().toLowerCase() : 'pending';
        if (status === 'accepted' || status === 'rejected') {
            continue;
        }
        const suggestionId = readOptionalStringProp(rec, ['SuggestionID', 'suggestionId']) ?? 'unknown';
        const rawAnchor = rec.Anchor ?? rec.anchor;
        if (!rawAnchor || typeof rawAnchor !== 'object' || Array.isArray(rawAnchor)) {
            continue;
        }
        const anchor = rawAnchor as Record<string, unknown>;
        const pageId = readOptionalStringProp(anchor, ['pageId', 'PageId', 'PageID']);
        const elementKind = readOptionalStringProp(anchor, ['elementKind', 'ElementKind', 'kind', 'Kind'])?.toLowerCase();
        const elementId = readOptionalStringProp(anchor, ['elementId', 'ElementId', 'ElementID', 'regionId', 'RegionId', 'RegionID']);

        if (elementId) {
            const exists =
                elementKind === 'node'
                    ? nodeIds.Has(elementId)
                    : elementKind === 'edge'
                      ? edgeIds.Has(elementId)
                      : elementKind === 'group'
                        ? groupIds.Has(elementId)
                        : elementKind === 'annotation'
                          ? annotationIds.Has(elementId)
                          : elementKind === 'page'
                            ? pageIds.Has(elementId)
                            : elementKind === 'layer'
                              ? layerIds.Has(elementId)
                              : allElementIds.Has(elementId);
            if (!exists) {
                warnings.push({
                    Code: 'SUGGESTION_TARGET_MISSING',
                    Message: `Pending suggestion '${suggestionId}' targets ${elementKind || 'element'} '${elementId}' which no longer exists after import.`,
                    ...(pageId ? { PageID: pageId } : {}),
                    ElementID: elementId,
                });
                continue;
            }
        }
        if (pageId && !pageIds.Has(pageId)) {
            warnings.push({
                Code: 'SUGGESTION_TARGET_MISSING',
                Message: `Pending suggestion '${suggestionId}' targets page '${pageId}' which no longer exists after import.`,
                PageID: pageId,
                ...(elementId ? { ElementID: elementId } : {}),
            });
        }
    }
    return warnings;
}

function mapDiagnosticsToTransferWarnings(
    warnings: readonly DiagramFormatDiagnostic[],
    losses: readonly DiagramFormatDiagnostic[],
): ArtifactTransferFidelityWarning[] {
    const out: ArtifactTransferFidelityWarning[] = [];
    for (const w of warnings) {
        out.push({ Severity: 'info', Code: w.Code, Count: 1, Message: w.Message });
    }
    for (const l of losses) {
        out.push({ Severity: 'warning', Code: l.Code, Count: 1, Message: l.Message });
    }
    return out;
}

/**
 * Server singleton orchestrating secure Diagram import and export transfers (§3, §5.1, PR1-S39).
 */
export class DiagramTransferEngine extends BaseSingleton<DiagramTransferEngine> {
    public constructor() {
        super();
    }

    public static get Instance(): DiagramTransferEngine {
        return super.getInstance<DiagramTransferEngine>();
    }

    /**
     * Sniffs whether a filename/payload pair should be routed to the Diagram import codecs
     * instead of Office OpenXML/ODF codecs. Never throws on Office formats; throws on forbidden
     * `.png`/`.pdf` diagram import attempts or oversized payloads.
     */
    public SniffDiagramFormat(fileName: string, bytes: Uint8Array): DiagramFormatId | null {
        const ext = extractExtension(fileName);
        if (bytes.byteLength > MAX_SERVER_DIAGRAM_IMPORT_BYTES) {
            throw new RemoteOperationError(
                'INVALID_INPUT',
                `Diagram import payload (${bytes.byteLength} bytes) exceeds limit (${MAX_SERVER_DIAGRAM_IMPORT_BYTES} bytes).`,
            );
        }

        // Standard Office/text/tabular extensions belong to OfficeArchiveRoundTripEngine unless explicitly diagram
        if (['docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'md', 'markdown', 'csv', 'txt', 'sql'].includes(ext)) {
            return null;
        }

        const archive = CreateDiagramArchiveAdapter();
        if (DIAGRAM_ONLY_EXTENSIONS.has(ext)) {
            return DetectDiagramFormat(bytes, fileName, archive);
        }

        if (ext === 'xml' || ext === 'json') {
            try {
                const detected = DetectDiagramFormat(bytes, fileName, archive);
                if (detected === 'drawio' || detected === 'lucid') {
                    return detected;
                }
                if (detected === 'json') {
                    const text = archive.DecodeUtf8(bytes);
                    const parsed = JSON.parse(text) as Record<string, unknown>;
                    if (
                        typeof parsed === 'object' &&
                        parsed !== null &&
                        Array.isArray(parsed.Nodes) &&
                        Array.isArray(parsed.Edges)
                    ) {
                        return 'json';
                    }
                }
            } catch {
                return null;
            }
        }

        return null;
    }

    /** Lightweight predicate used by `ArtifactImportDocumentServerOperation` to route Diagram files. */
    public CanImportAsDiagram(fileName: string, base64Bytes: string): boolean {
        const ext = extractExtension(fileName);
        if (DIAGRAM_ONLY_EXTENSIONS.has(ext)) return true;
        if (ext !== 'xml' && ext !== 'json') return false;
        try {
            const bytes = decodeBoundedBase64(base64Bytes);
            return this.SniffDiagramFormat(fileName, bytes) !== null;
        } catch {
            return false;
        }
    }

    /**
     * Imports a diagram file securely and persists an `MJ: Artifacts` + `MJ: Artifact Versions`
     * row (with atomic cleanup rollback if version or collection link creation fails).
     */
    public async ImportDiagramPayload(
        request: DiagramServerImportRequest,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<DiagramServerImportResult> {
        assertAuthenticatedNonGuestPrincipal(user, 'Diagram.ImportPayload');
        const bytes = decodeBoundedBase64(request.Base64Bytes);
        const archive = CreateDiagramArchiveAdapter();

        let imported;
        try {
            imported = ImportDiagram(bytes, {
                Format: request.Format ?? undefined,
                FileName: request.FileName,
                Archive: archive,
            });
        } catch (err) {
            throw new RemoteOperationError(
                'INVALID_INPUT',
                `Failed to parse diagram "${request.FileName}": ${err instanceof Error ? err.message : String(err)}`,
            );
        }

        const diagramType = await this.resolveDiagramArtifactType(provider, user);
        const normalizedDoc = NormalizeDiagramDocument(imported.Document);
        const title =
            request.Title?.trim() ||
            normalizedDoc.Title?.trim() ||
            stripExtension(request.FileName) ||
            'Untitled Diagram';
        normalizedDoc.Title = title;

        let serialized = SerializeDiagramJson(normalizedDoc, false);
        let contentBytes = Buffer.byteLength(serialized, 'utf8');
        const envId = request.EnvironmentID?.trim() || MJEnvironmentEntityExtended.DefaultEnvironmentID;

        let artifact: MJArtifactEntity;
        let createdArtifact = false;
        let versionNumber = 1;
        let priorConfiguration: string | null = null;

        if (request.ExistingArtifactID?.trim()) {
            const existingId = request.ExistingArtifactID.trim();
            const perms = await ArtifactPermissionEngine.Instance.ResolvePermissions(provider, existingId, user);
            if (!perms.CanEdit) {
                throw new RemoteOperationError('FORBIDDEN', `Edit permission required to update artifact '${existingId}'.`);
            }
            artifact = await provider.GetEntityObject<MJArtifactEntity>('MJ: Artifacts', user);
            const loaded = await artifact.Load(existingId);
            if (!loaded) {
                throw new RemoteOperationError('NOT_FOUND', `Artifact '${existingId}' was not found.`);
            }
            if (!UUIDsEqual(artifact.TypeID, diagramType.ID)) {
                const targetType = await this.findArtifactTypeById(provider, user, artifact.TypeID);
                const targetTypeName = targetType?.Name ?? artifact.Type ?? artifact.TypeID;
                throw new RemoteOperationError(
                    'INVALID_INPUT',
                    `Cannot import a Diagram into existing artifact '${existingId}' of type '${targetTypeName}'. Diagram import can only update existing Diagram artifacts.`,
                );
            }
            if (imported.Losses.length > 0 && request.AcceptLosses !== true) {
                const lossPreview = imported.Losses.slice(0, 3)
                    .map((loss) => `${loss.Code}: ${loss.Message}`)
                    .join('; ');
                throw new RemoteOperationError(
                    'INVALID_INPUT',
                    `LOSSY_IMPORT_CONFIRMATION_REQUIRED: Importing "${request.FileName}" into existing diagram '${existingId}' reports ${imported.Losses.length} fidelity loss(es) (${lossPreview}). Set AcceptLosses=true to confirm replacement.`,
                );
            }
            const latestVersion = await this.getLatestVersionState(provider, user, existingId);
            if (latestVersion.Content?.trim()) {
                try {
                    const existingDoc = ParseDiagramJson(latestVersion.Content);
                    const lockedIds: string[] = [
                        ...(existingDoc.Layers ?? []).filter((l) => l.Locked).map((l) => l.ID),
                        ...existingDoc.Nodes.filter((n) => n.Locked).map((n) => n.ID),
                        ...existingDoc.Groups.filter((g) => g.Locked).map((g) => g.ID),
                        ...(existingDoc.Annotations ?? []).filter((a) => a.Locked).map((a) => a.ID),
                    ];
                    if (lockedIds.length > 0) {
                        throw new RemoteOperationError(
                            'INVALID_INPUT',
                            `LOCKED_ELEMENTS_PRESENT: Cannot replace diagram '${existingId}' because it contains locked elements (${lockedIds.join(', ')}). Unlock them before replacing.`,
                        );
                    }
                    if (existingDoc.ID) {
                        normalizedDoc.ID = existingDoc.ID;
                        serialized = SerializeDiagramJson(normalizedDoc, false);
                        contentBytes = Buffer.byteLength(serialized, 'utf8');
                    }
                } catch (err) {
                    if (err instanceof RemoteOperationError) throw err;
                }
            }
            versionNumber = latestVersion.VersionNumber + 1;
            priorConfiguration = latestVersion.Configuration;
        } else {
            artifact = await provider.GetEntityObject<MJArtifactEntity>('MJ: Artifacts', user);
            artifact.Name = title;
            artifact.Description = `Imported from ${request.FileName} (${imported.Format})`;
            artifact.TypeID = diagramType.ID;
            artifact.EnvironmentID = envId;
            artifact.UserID = user.ID;
            const saved = await artifact.Save();
            if (!saved) {
                throw new RemoteOperationError(
                    'INTERNAL_ERROR',
                    artifact.LatestResult?.CompleteMessage || 'Failed to save Diagram artifact.',
                );
            }
            createdArtifact = true;
        }

        const orphanedSuggestionWarnings = collectOrphanedSuggestionWarnings(priorConfiguration, normalizedDoc);
        const allWarnings: DiagramFormatDiagnostic[] = [...imported.Warnings, ...orphanedSuggestionWarnings];

        const version = await provider.GetEntityObject<MJArtifactVersionEntity>('MJ: Artifact Versions', user);
        version.ArtifactID = artifact.ID;
        version.VersionNumber = versionNumber;
        version.Name = title;
        version.Description = request.VersionComment?.trim() || `Imported from ${request.FileName}`;
        version.UserID = user.ID;
        version.ContentMode = 'Text';
        version.Content = serialized;
        version.FileID = null;
        version.MimeType = DIAGRAM_MIME_TYPE;
        version.FileName = `${stripExtension(request.FileName) || 'diagram'}.json`;
        version.ContentSizeBytes = contentBytes;

        const configWithPreview = BuildArtifactVersionConfigurationWithPreview(
            priorConfiguration,
            serialized,
            diagramType.DriverClass ?? 'DiagramArtifactViewerPlugin',
            title,
            {
                ArtifactType: diagramType,
                AllArtifactTypes: ArtifactMetadataEngine.Instance.ArtifactTypes ?? [diagramType],
            },
        );
        if (configWithPreview) {
            version.Configuration = configWithPreview;
        } else if (priorConfiguration) {
            version.Configuration = priorConfiguration;
        }

        const versionSaved = await version.Save();
        if (!versionSaved) {
            if (createdArtifact) {
                await artifact.Delete();
            }
            throw new RemoteOperationError(
                'INTERNAL_ERROR',
                version.LatestResult?.CompleteMessage || 'Failed to save Diagram artifact version.',
            );
        }

        if (request.CollectionID?.trim()) {
            const link = await provider.GetEntityObject<MJCollectionArtifactEntity>('MJ: Collection Artifacts', user);
            link.CollectionID = request.CollectionID.trim();
            link.ArtifactVersionID = version.ID;
            const linkSaved = await link.Save();
            if (!linkSaved) {
                // Roll back partial persistence cleanly so no orphaned artifact/version remains
                await version.Delete();
                if (createdArtifact) {
                    await artifact.Delete();
                }
                throw new RemoteOperationError(
                    'INTERNAL_ERROR',
                    link.LatestResult?.CompleteMessage || 'Failed to link imported Diagram into target collection.',
                );
            }
        }

        return {
            ArtifactID: artifact.ID,
            ArtifactVersionID: version.ID,
            VersionNumber: versionNumber,
            Name: title,
            ArtifactTypeName: 'Diagram',
            DetectedFormat: imported.Format,
            PageCount: (normalizedDoc.Pages ?? []).length || 1,
            Warnings: allWarnings,
            Losses: imported.Losses,
        };
    }

    /** Adapter bridging `ArtifactImportDocumentServerOperation` for Diagram files. */
    public async ImportSingleDiagramArtifact(
        input: DiagramAwareImportDocumentInput,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<ArtifactImportDocumentOutput> {
        const result = await this.ImportDiagramPayload(
            {
                FileName: input.FileName,
                Base64Bytes: input.Base64Bytes,
                CollectionID: input.CollectionID,
                ExistingArtifactID: input.ExistingArtifactID,
                Title: input.Title,
                VersionComment: input.VersionComment,
                AcceptLosses: input.AcceptLosses,
            },
            provider,
            user,
        );
        const transferWarnings = mapDiagnosticsToTransferWarnings(result.Warnings, result.Losses);
        return {
            ArtifactID: result.ArtifactID,
            ArtifactVersionID: result.ArtifactVersionID,
            VersionNumber: result.VersionNumber,
            Name: result.Name,
            ArtifactTypeName: 'Diagram',
            // ArtifactImportDocumentOutput's static union predates Diagram formats; record canonical format in SummaryText.
            DetectedFormat: 'md',
            SourceArchivePreserved: false,
            ImportedCommentsCount: 0,
            ImportedSuggestionsCount: 0,
            FidelityReport: {
                Format: 'md',
                FileName: input.FileName,
                UsedLosslessPatch: false,
                PreservedPassThroughParts: [],
                HeadingsCount: 0,
                TablesCount: 0,
                ItemCount: result.PageCount,
                TrackedChangesCount: 0,
                CommentsCount: 0,
                RestoredMjBlocksCount: 0,
                Warnings: transferWarnings,
                SummaryText: `Imported ${result.DetectedFormat.toUpperCase()} diagram (${result.PageCount} page(s), ${result.Warnings.length} warning(s), ${result.Losses.length} loss(es)).`,
            },
        };
    }

    /**
     * Exports a Diagram (or safely projected Workflow copy) to a supported server format.
     * Refuses `png` with `PNG_BROWSER_ONLY` (§3.3, §4.2).
     */
    public async ExportDiagramPayload(
        request: DiagramServerExportRequest,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<DiagramServerExportResult> {
        assertAuthenticatedNonGuestPrincipal(user, 'Diagram.ExportPayload');

        if (request.Format === 'png') {
            throw new RemoteOperationError(
                'INVALID_INPUT',
                'PNG_BROWSER_ONLY: PNG export is browser-only. Open the diagram in MJ Diagrams Studio to export PNG.',
            );
        }

        const perms = await ArtifactPermissionEngine.Instance.ResolvePermissions(provider, request.ArtifactID, user);
        if (!perms.CanRead) {
            throw new RemoteOperationError('FORBIDDEN', `Read permission required to export artifact '${request.ArtifactID}'.`);
        }

        const artifact = await provider.GetEntityObject<MJArtifactEntity>('MJ: Artifacts', user);
        if (!(await artifact.Load(request.ArtifactID))) {
            throw new RemoteOperationError('NOT_FOUND', `Artifact '${request.ArtifactID}' was not found.`);
        }

        const version = await this.loadTargetVersion(provider, user, request.ArtifactID, request.VersionNumber);
        if (!version || !version.Content) {
            throw new RemoteOperationError('NOT_FOUND', `No readable version content found for artifact '${request.ArtifactID}'.`);
        }

        const typeEntity = await this.findArtifactTypeById(provider, user, artifact.TypeID);
        const typeLower = (typeEntity?.Name ?? '').trim().toLowerCase();
        let doc: DiagramDocument;
        if (typeLower === 'workflow') {
            const draft = JSON.parse(version.Content) as WorkflowDraftDocument;
            if (draft.Kind !== 'Flow' || draft.SchemaVersion !== 1) {
                throw new RemoteOperationError('INVALID_INPUT', 'Workflow artifact content is not a valid v1 Flow draft.');
            }
            doc = ProjectWorkflowDraftToDiagram(draft);
        } else {
            doc = NormalizeDiagramDocument(ParseDiagramJson(version.Content));
        }

        const stem = (request.FileName?.trim() || artifact.Name || doc.Title || 'diagram').replace(/[^a-zA-Z0-9._-]+/g, '-');
        const requestedPageIds =
            Array.isArray(request.PageIDs)
                ? request.PageIDs.filter((p): p is string => typeof p === 'string' && p.trim().length > 0).map((p) => p.trim())
                : undefined;

        if (request.Format === 'pdf') {
            if (requestedPageIds && requestedPageIds.length > 0) {
                try {
                    FilterDiagramDocumentPages(doc, requestedPageIds);
                } catch (err) {
                    throw new RemoteOperationError(
                        'INVALID_INPUT',
                        err instanceof Error ? err.message : 'Invalid PageIDs for PDF export.',
                    );
                }
            }
            const pdf = ExportDiagramToPdf(doc, {
                PageIDs: requestedPageIds && requestedPageIds.length > 0 ? requestedPageIds : undefined,
                Title: artifact.Name || doc.Title,
            });
            return {
                ArtifactID: artifact.ID,
                VersionNumber: version.VersionNumber,
                FileName: `${stem}.pdf`,
                MimeType: 'application/pdf',
                Format: 'pdf',
                Base64Bytes: Buffer.from(pdf.Bytes).toString('base64'),
                SizeBytes: pdf.Bytes.byteLength,
                Warnings: pdf.Warnings.map((w) => ({ Code: w.Code, Message: w.Message, PageID: w.PageID })),
                Losses: [],
            };
        }

        let targetDoc = doc;
        let subsetLosses: DiagramFormatDiagnostic[] = [];
        let singlePageId: string | undefined;

        if (requestedPageIds && requestedPageIds.length > 0) {
            const isMultiPage =
                request.Format === 'vsdx' ||
                request.Format === 'drawio' ||
                request.Format === 'lucid' ||
                request.Format === 'json';
            if (isMultiPage) {
                try {
                    const filtered = FilterDiagramDocumentPages(doc, requestedPageIds);
                    targetDoc = filtered.Document;
                    subsetLosses = filtered.Losses;
                } catch (err) {
                    throw new RemoteOperationError(
                        'INVALID_INPUT',
                        err instanceof Error ? err.message : 'Invalid PageIDs for multi-page diagram export.',
                    );
                }
            } else {
                const allPages = doc.Pages ?? [];
                const seen = new DiagramIdSet();
                const resolved: string[] = [];
                for (const pid of requestedPageIds) {
                    const match = allPages.find((p) => DiagramIdsEqual(p.ID, pid));
                    if (!match) {
                        throw new RemoteOperationError('INVALID_INPUT', `Requested page "${pid}" was not found in diagram.`);
                    }
                    if (!seen.Has(match.ID)) {
                        seen.Add(match.ID);
                        resolved.push(match.ID);
                    }
                }
                if (resolved.length > 1) {
                    throw new RemoteOperationError(
                        'INVALID_INPUT',
                        `Format "${request.Format}" supports only a single page; received ${resolved.length} pageIds (${resolved.join(', ')}). Request one pageId or use a multi-page format (pdf, vsdx, drawio, lucid, json).`,
                    );
                }
                singlePageId = resolved[0];
            }
        }

        const archive = CreateDiagramArchiveAdapter();
        const exported = ExportDiagram(targetDoc, {
            Format: request.Format,
            PageID: singlePageId,
            MermaidDialect: request.MermaidDialect,
            FileName: stem,
            Strict: request.Strict === true,
            Archive: archive,
        });

        return {
            ArtifactID: artifact.ID,
            VersionNumber: version.VersionNumber,
            FileName: exported.FileName,
            MimeType: exported.MimeType,
            Format: exported.Format,
            Base64Bytes: Buffer.from(exported.Bytes).toString('base64'),
            SizeBytes: exported.Bytes.byteLength,
            Warnings: exported.Warnings,
            Losses: [...subsetLosses, ...exported.Losses],
        };
    }

    /** Returns true when `artifactId` belongs to a `Diagram` artifact (for server export routing). */
    public async CanExportAsDiagram(
        artifactId: string,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<boolean> {
        const trimmed = (artifactId ?? '').trim();
        if (!trimmed) return false;
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<{ ID: string; TypeID: string; Type?: string | null }>(
            {
                EntityName: 'MJ: Artifacts',
                ExtraFilter: `ID='${EscapeSQLString(trimmed)}'`,
                Fields: ['ID', 'TypeID', 'Type'],
                MaxRows: 1,
                ResultType: 'simple',
            },
            user,
        );
        const row = res.Success ? res.Results?.[0] : undefined;
        if (!row) return false;
        if ((row.Type ?? '').trim().toLowerCase() === 'diagram') return true;
        const typeEntity = await this.findArtifactTypeById(provider, user, row.TypeID);
        return (typeEntity?.Name ?? '').trim().toLowerCase() === 'diagram';
    }

    /** Adapter bridging `ArtifactExportDocumentServerOperation` for Diagram artifacts (§3, §5.1). */
    public async ExportSingleDiagramArtifact(
        input: ArtifactExportDocumentInput,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<ArtifactExportDocumentOutput> {
        const requestedFormat = this.resolveServerExportFormat(input.TargetFormat);
        const result = await this.ExportDiagramPayload(
            {
                ArtifactID: input.ArtifactID,
                VersionNumber: input.VersionNumber,
                Format: requestedFormat,
            },
            provider,
            user,
        );
        const warnings = mapDiagnosticsToTransferWarnings(result.Warnings, result.Losses);
        return {
            ArtifactID: result.ArtifactID,
            VersionNumber: result.VersionNumber,
            FileName: result.FileName,
            MimeType: result.MimeType,
            // ArtifactExportDocumentOutput's generated Format union predates Diagram formats; canonical format is carried by FileName, MimeType, and SummaryText.
            Format: 'md',
            Base64Bytes: result.Base64Bytes,
            SizeBytes: result.SizeBytes,
            UsedLosslessPatch: false,
            FidelityReport: {
                Format: 'md',
                FileName: result.FileName,
                UsedLosslessPatch: false,
                PreservedPassThroughParts: [],
                HeadingsCount: 0,
                TablesCount: 0,
                ItemCount: 1,
                TrackedChangesCount: 0,
                CommentsCount: 0,
                RestoredMjBlocksCount: 0,
                Warnings: warnings,
                SummaryText: `Exported ${result.Format.toUpperCase()} diagram (${result.SizeBytes} bytes, ${result.Warnings.length} warning(s), ${result.Losses.length} loss(es)).`,
            },
        };
    }

    /**
     * Routes mixed Library folder / ZIP imports so Diagram files go through `DiagramTransferEngine`
     * while Office/ODF/Markdown/CSV files go through `LibraryTransferEngine`.
     */
    public async ImportLibraryFolderWithDiagrams(
        input: DiagramAwareLibraryImportFolderInput,
        provider: IMetadataProvider,
        user: UserInfo,
        delegateOfficeImport: (
            officeInput: LibraryImportFolderInput,
            onProgress?: (processed: number, total: number, message: string) => void,
        ) => Promise<LibraryImportFolderOutput>,
        onProgress?: (processed: number, total: number, message: string) => void,
    ): Promise<LibraryImportFolderOutput> {
        const incoming = this.extractIncomingLibraryFiles(input);
        const diagramFiles: LibraryImportFileEntry[] = [];
        const officeFiles: LibraryImportFileEntry[] = [];
        for (const file of incoming) {
            if (file.FileName !== '.mj-library-manifest.json' && !file.FileName.startsWith('.') && this.CanImportAsDiagram(file.FileName, file.Base64Bytes)) {
                diagramFiles.push(file);
            } else {
                officeFiles.push(file);
            }
        }
        if (diagramFiles.length === 0) {
            return delegateOfficeImport(input, onProgress);
        }

        const total = incoming.length;
        let processed = 0;
        const folderCache = new Map<string, string>();
        let collectionsCreated = 0;
        let collectionsReused = 0;
        let importedCount = 0;
        let updatedVersionCount = 0;
        let skippedCount = 0;
        let failedCount = 0;
        const results: LibraryImportFileResult[] = [];

        if (officeFiles.length > 0) {
            const officeOut = await delegateOfficeImport(
                { ...input, ZipBase64Bytes: null, Files: officeFiles },
                (_p, _t, msg) => {
                    processed++;
                    onProgress?.(processed, total, msg);
                },
            );
            importedCount += officeOut.ImportedCount;
            updatedVersionCount += officeOut.UpdatedVersionCount;
            skippedCount += officeOut.SkippedCount;
            failedCount += officeOut.FailedCount;
            collectionsCreated += officeOut.CollectionsCreated;
            collectionsReused += officeOut.CollectionsReused;
            results.push(...officeOut.Results);
        }

        const sortedDiagrams = [...diagramFiles].sort((a, b) => a.RelativePath.localeCompare(b.RelativePath));
        for (const file of sortedDiagrams) {
            try {
                const safeRel = NormalizeSafeArchivePath(file.RelativePath);
                const segments = safeRel.split('/');
                const folderSegments = segments.slice(0, -1);
                const leafFileName = segments[segments.length - 1];
                let destCollectionId = input.TargetCollectionID ?? null;
                if (folderSegments.length > 0) {
                    const ensured = await this.ensureNestedDiagramCollections(folderSegments, destCollectionId, folderCache, provider, user);
                    destCollectionId = ensured.CollectionID;
                    collectionsCreated += ensured.Created;
                    collectionsReused += ensured.Reused;
                }

                const baseTitle = stripExtension(leafFileName) || leafFileName;
                const conflict = await this.findExistingArtifactByName(baseTitle, destCollectionId, provider, user);
                let existingArtifactId: string | null = null;
                let finalTitle = baseTitle;
                let status: 'Imported' | 'UpdatedVersion' | 'Renamed' = 'Imported';

                if (conflict) {
                    if (input.ConflictPolicy === 'Skip') {
                        skippedCount++;
                        results.push({
                            RelativePath: safeRel,
                            FileName: leafFileName,
                            Status: 'Skipped',
                            ArtifactID: conflict.ID,
                            CollectionID: destCollectionId,
                            ImportedCommentsCount: 0,
                            ImportedSuggestionsCount: 0,
                            PreservedPartsCount: 0,
                            Message: `Skipped duplicate '${baseTitle}' (ConflictPolicy=Skip).`,
                        });
                        processed++;
                        onProgress?.(processed, total, `Skipped ${safeRel} (${processed}/${total})`);
                        continue;
                    }
                    if (input.ConflictPolicy === 'NewVersion') {
                        existingArtifactId = conflict.ID;
                        status = 'UpdatedVersion';
                    } else {
                        finalTitle = `${baseTitle} (${Date.now().toString().slice(-4)})`;
                        status = 'Renamed';
                    }
                }

                const imported = await this.ImportSingleDiagramArtifact(
                    {
                        FileName: leafFileName,
                        Base64Bytes: file.Base64Bytes,
                        MimeType: file.MimeType,
                        CollectionID: destCollectionId,
                        ExistingArtifactID: existingArtifactId,
                        Title: finalTitle,
                        AcceptLosses: input.AcceptLosses,
                    },
                    provider,
                    user,
                );
                if (status === 'UpdatedVersion') updatedVersionCount++;
                else importedCount++;

                results.push({
                    RelativePath: safeRel,
                    FileName: leafFileName,
                    Status: status,
                    ArtifactID: imported.ArtifactID,
                    ArtifactVersionID: imported.ArtifactVersionID,
                    CollectionID: destCollectionId,
                    DetectedFormat: imported.DetectedFormat,
                    ImportedCommentsCount: 0,
                    ImportedSuggestionsCount: 0,
                    PreservedPartsCount: 0,
                    Message: imported.FidelityReport.SummaryText,
                });
            } catch (err) {
                failedCount++;
                results.push({
                    RelativePath: file.RelativePath,
                    FileName: file.FileName,
                    Status: 'Failed',
                    ImportedCommentsCount: 0,
                    ImportedSuggestionsCount: 0,
                    PreservedPartsCount: 0,
                    Message: err instanceof Error ? err.message : String(err),
                });
            }
            processed++;
            onProgress?.(processed, total, `Processed diagram ${file.FileName} (${processed}/${total})`);
        }

        results.sort((a, b) => a.RelativePath.localeCompare(b.RelativePath));
        return {
            TotalFiles: total,
            ImportedCount: importedCount,
            UpdatedVersionCount: updatedVersionCount,
            SkippedCount: skippedCount,
            FailedCount: failedCount,
            CollectionsCreated: collectionsCreated,
            CollectionsReused: collectionsReused,
            Results: results,
            FidelitySummary: `Processed ${total} file(s): ${importedCount} imported, ${updatedVersionCount} updated, ${skippedCount} skipped, ${failedCount} failed; ${collectionsCreated} folder(s) created.`,
        };
    }

    /**
     * Routes mixed Library collection exports so Diagram artifacts are exported through
     * `DiagramTransferEngine` while Office/ODF/Markdown/CSV artifacts use `LibraryTransferEngine`.
     */
    public async ExportLibraryCollectionWithDiagrams(
        input: LibraryExportCollectionInput,
        provider: IMetadataProvider,
        user: UserInfo,
        delegateOfficeExport: (
            officeInput: LibraryExportCollectionInput,
            onProgress?: (processed: number, total: number, message: string) => void,
        ) => Promise<LibraryExportCollectionOutput>,
        onProgress?: (processed: number, total: number, message: string) => void,
    ): Promise<LibraryExportCollectionOutput> {
        const targets = await this.collectExportTargetsForBulk(input, provider, user);
        const diagramTargets = targets.filter((t) => t.ArtifactType.trim().toLowerCase() === 'diagram');
        if (diagramTargets.length === 0) {
            return delegateOfficeExport(input, onProgress);
        }

        const nonDiagramTargets = targets.filter((t) => t.ArtifactType.trim().toLowerCase() !== 'diagram');
        const nonDiagramById = new UUIDMap<(typeof targets)[number]>();
        for (const t of nonDiagramTargets) nonDiagramById.Set(t.ArtifactID, t);

        const zipEntries: OfficeZipEntry[] = [];
        const usedPaths = new Set<string>();
        const items: LibraryExportItemSummary[] = [];
        const warnings: string[] = [];
        const includedCollectionIds = new UUIDSet();
        let losslessCount = 0;
        let skippedUnauthorized = 0;
        let failedCount = 0;
        let processed = 0;
        const total = targets.length;

        if (nonDiagramTargets.length > 0) {
            const officeOut = await delegateOfficeExport(
                {
                    ...input,
                    CollectionID: null,
                    ArtifactIDs: nonDiagramTargets.map((t) => t.ArtifactID),
                    IncludeManifest: false,
                },
                (_p, _t, msg) => {
                    processed++;
                    onProgress?.(processed, total, msg);
                },
            );
            losslessCount += officeOut.LosslessPatchedCount;
            skippedUnauthorized += officeOut.SkippedUnauthorizedCount;
            failedCount += officeOut.FailedCount;
            warnings.push(...officeOut.Warnings);

            const extracted = ExtractSafeZipArchive(Base64ToBytesIsomorphic(officeOut.ZipBase64Bytes));
            for (const officeItem of officeOut.Items) {
                const rawBytes = extracted.get(officeItem.ArchivePath);
                if (!rawBytes) continue;
                const targetMeta = nonDiagramById.Get(officeItem.ArtifactID);
                const folderPath = (targetMeta?.FolderSegments ?? []).map((s) => SanitizeArchiveSegmentName(s)).join('/');
                const rawPath = folderPath ? `${folderPath}/${officeItem.ArchivePath}` : officeItem.ArchivePath;
                const archivePath = this.deduplicateArchivePath(NormalizeSafeArchivePath(rawPath), usedPaths);
                if (targetMeta?.CollectionID) includedCollectionIds.Add(targetMeta.CollectionID);
                zipEntries.push({ Name: archivePath, Data: rawBytes });
                items.push({ ...officeItem, ArchivePath: archivePath });
            }
        }

        for (const target of diagramTargets) {
            const perms = await ArtifactPermissionEngine.Instance.ResolvePermissions(provider, target.ArtifactID, user);
            if (!perms.CanRead) {
                skippedUnauthorized++;
                warnings.push(`Skipped unauthorized artifact '${target.ArtifactID}'.`);
                processed++;
                onProgress?.(processed, total, `Skipped unauthorized item (${processed}/${total})`);
                continue;
            }
            try {
                const exported = await this.ExportDiagramPayload(
                    { ArtifactID: target.ArtifactID, Format: 'drawio' },
                    provider,
                    user,
                );
                const folderPath = target.FolderSegments.map((s) => SanitizeArchiveSegmentName(s)).join('/');
                const rawPath = folderPath ? `${folderPath}/${exported.FileName}` : exported.FileName;
                const archivePath = this.deduplicateArchivePath(NormalizeSafeArchivePath(rawPath), usedPaths);
                if (target.CollectionID) includedCollectionIds.Add(target.CollectionID);
                zipEntries.push({
                    Name: archivePath,
                    Data: Base64ToBytesIsomorphic(exported.Base64Bytes),
                });
                items.push({
                    ArtifactID: exported.ArtifactID,
                    Name: target.Name,
                    ArchivePath: archivePath,
                    Format: 'md',
                    VersionNumber: exported.VersionNumber,
                    UsedLosslessPatch: false,
                    SizeBytes: exported.SizeBytes,
                    CommentsCount: 0,
                    TrackedChangesCount: 0,
                });
            } catch (err) {
                failedCount++;
                warnings.push(`Failed to export diagram '${target.Name}': ${err instanceof Error ? err.message : String(err)}`);
            }
            processed++;
            onProgress?.(processed, total, `Exported diagram ${target.Name} (${processed}/${total})`);
        }

        if (input.IncludeManifest !== false) {
            const manifest = {
                Version: '1.0',
                ExportedAt: new Date().toISOString(),
                ExportedByUserID: user.ID,
                ExportMode: input.ExportMode ?? 'clean',
                CollectionID: input.CollectionID ?? null,
                ItemCount: items.length,
                Items: items,
            };
            zipEntries.unshift({
                Name: '.mj-library-manifest.json',
                Data: EncodeUtf8(JSON.stringify(manifest, null, 2)),
            });
        }

        const zipBytes = BuildSafeZipArchive(zipEntries);
        return {
            FileName: 'MJ-Library-Export.zip',
            MimeType: 'application/zip',
            ZipBase64Bytes: BytesToBase64Isomorphic(zipBytes),
            SizeBytes: zipBytes.byteLength,
            ExportedCount: items.length,
            LosslessPatchedCount: losslessCount,
            SkippedUnauthorizedCount: skippedUnauthorized,
            FailedCount: failedCount,
            CollectionsIncludedCount: includedCollectionIds.Size,
            Items: items,
            Warnings: warnings,
        };
    }

    private resolveServerExportFormat(rawTargetFormat: string | null | undefined): ServerDiagramExportFormat {
        const lower = (rawTargetFormat ?? '').trim().toLowerCase();
        if (lower === 'png') return 'png';
        if (lower === 'vsdx' || lower === 'drawio' || lower === 'lucid' || lower === 'mermaid' || lower === 'svg' || lower === 'pdf' || lower === 'json') {
            return lower;
        }
        if (lower === 'mmd') return 'mermaid';
        return 'drawio';
    }

    private extractIncomingLibraryFiles(input: LibraryImportFolderInput): LibraryImportFileEntry[] {
        if (input.ZipBase64Bytes) {
            const zipBytes = Base64ToBytesIsomorphic(input.ZipBase64Bytes);
            const entries = ExtractSafeZipArchive(zipBytes);
            const out: LibraryImportFileEntry[] = [];
            for (const [path, data] of entries.entries()) {
                const fileName = path.split('/').pop() ?? path;
                out.push({ RelativePath: path, FileName: fileName, Base64Bytes: BytesToBase64Isomorphic(data) });
            }
            return out;
        }
        return (input.Files ?? []).map((f) => ({
            RelativePath: f.RelativePath || f.FileName,
            FileName: f.FileName,
            Base64Bytes: f.Base64Bytes,
            MimeType: f.MimeType,
        }));
    }

    private async ensureNestedDiagramCollections(
        folderSegments: string[],
        rootParentId: string | null,
        cache: Map<string, string>,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<{ CollectionID: string; Created: number; Reused: number }> {
        let parentId = rootParentId;
        let pathKey = parentId ? `root:${parentId}` : 'root';
        let created = 0;
        let reused = 0;
        const rv = RunView.FromMetadataProvider(provider);

        for (const rawSeg of folderSegments) {
            const segName = SanitizeArchiveSegmentName(rawSeg);
            pathKey = `${pathKey}/${segName.toLowerCase()}`;
            const cached = cache.get(pathKey);
            if (cached) {
                parentId = cached;
                continue;
            }
            const parentFilter = parentId ? `ParentID = '${EscapeSQLString(parentId)}'` : 'ParentID IS NULL';
            const existing = await rv.RunView<{ ID: string }>(
                {
                    EntityName: 'MJ: Collections',
                    ExtraFilter: `${parentFilter} AND Name = '${EscapeSQLString(segName)}'`,
                    Fields: ['ID'],
                    MaxRows: 1,
                    ResultType: 'simple',
                },
                user,
            );
            if (existing.Success && existing.Results?.length > 0) {
                cache.set(pathKey, existing.Results[0].ID);
                parentId = existing.Results[0].ID;
                reused++;
                continue;
            }
            const col = await provider.GetEntityObject<MJCollectionEntity>('MJ: Collections', user);
            col.NewRecord();
            col.EnvironmentID = MJEnvironmentEntityExtended.DefaultEnvironmentID;
            col.Name = segName;
            col.ParentID = parentId;
            col.OwnerID = user.ID;
            if (!(await col.Save())) {
                throw new Error(`Failed to create collection '${segName}': ${col.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            }
            cache.set(pathKey, col.ID);
            parentId = col.ID;
            created++;
        }
        return { CollectionID: parentId!, Created: created, Reused: reused };
    }

    private async findExistingArtifactByName(
        name: string,
        collectionId: string | null,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<{ ID: string } | null> {
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<{ ID: string }>(
            {
                EntityName: 'MJ: Artifacts',
                ExtraFilter: `Name = '${EscapeSQLString(name)}'`,
                Fields: ['ID'],
                MaxRows: 10,
                ResultType: 'simple',
            },
            user,
        );
        if (!res.Success || !res.Results?.length) return null;
        if (!collectionId) return res.Results[0];
        const linkRes = await rv.RunView<{ ArtifactVersionID: string }>(
            {
                EntityName: 'MJ: Collection Artifacts',
                ExtraFilter: `CollectionID = '${EscapeSQLString(collectionId)}'`,
                Fields: ['ArtifactVersionID'],
                ResultType: 'simple',
            },
            user,
        );
        if (!linkRes.Success || !linkRes.Results?.length) return null;
        const verIds = linkRes.Results.map((l) => `'${EscapeSQLString(l.ArtifactVersionID)}'`).join(',');
        const verRes = await rv.RunView<{ ArtifactID: string }>(
            {
                EntityName: 'MJ: Artifact Versions',
                ExtraFilter: `ID IN (${verIds})`,
                Fields: ['ArtifactID'],
                ResultType: 'simple',
            },
            user,
        );
        const inCol = new UUIDSet((verRes.Results ?? []).map((v) => v.ArtifactID));
        return res.Results.find((a) => inCol.Has(a.ID)) ?? null;
    }

    private async collectExportTargetsForBulk(
        input: LibraryExportCollectionInput,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<Array<{ ArtifactID: string; Name: string; ArtifactType: string; CollectionID: string | null; FolderSegments: string[] }>> {
        const rv = RunView.FromMetadataProvider(provider);
        if (input.ArtifactIDs && input.ArtifactIDs.length > 0) {
            const validIds = input.ArtifactIDs.filter((id) => IsValidUUID(id));
            if (validIds.length === 0) return [];
            const res = await rv.RunView<{ ID: string; Name: string; Type: string }>(
                {
                    EntityName: 'MJ: Artifacts',
                    ExtraFilter: `ID IN (${validIds.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
                    Fields: ['ID', 'Name', 'Type'],
                    ResultType: 'simple',
                },
                user,
            );
            return (res.Results ?? []).map((a) => ({
                ArtifactID: a.ID,
                Name: a.Name,
                ArtifactType: a.Type ?? '',
                CollectionID: null,
                FolderSegments: [],
            }));
        }

        const colRes = await rv.RunView<{ ID: string; Name: string; ParentID: string | null }>(
            { EntityName: 'MJ: Collections', Fields: ['ID', 'Name', 'ParentID'], ResultType: 'simple' },
            user,
        );
        const collections = colRes.Success ? colRes.Results ?? [] : [];
        const folderPathByColId = this.buildBulkCollectionPaths(collections, input.CollectionID ?? null, input.IncludeSubcollections !== false);
        if (input.CollectionID && folderPathByColId.Size === 0) return [];

        const colFilter =
            input.CollectionID && folderPathByColId.Size > 0
                ? `CollectionID IN (${Array.from(folderPathByColId.Keys()).map((id) => `'${EscapeSQLString(id)}'`).join(',')})`
                : undefined;
        const linksRes = await rv.RunView<{ CollectionID: string; ArtifactVersionID: string }>(
            { EntityName: 'MJ: Collection Artifacts', ExtraFilter: colFilter, Fields: ['CollectionID', 'ArtifactVersionID'], ResultType: 'simple' },
            user,
        );
        const seen = new UUIDSet();
        const targets: Array<{ ArtifactID: string; Name: string; ArtifactType: string; CollectionID: string | null; FolderSegments: string[] }> = [];

        if (linksRes.Success && linksRes.Results?.length > 0) {
            const verIds = Array.from(new UUIDSet(linksRes.Results.map((l) => l.ArtifactVersionID)));
            const verRes = await rv.RunView<{ ID: string; ArtifactID: string }>(
                {
                    EntityName: 'MJ: Artifact Versions',
                    ExtraFilter: `ID IN (${verIds.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
                    Fields: ['ID', 'ArtifactID'],
                    ResultType: 'simple',
                },
                user,
            );
            const artIdByVerId = new UUIDMap<string>();
            for (const v of verRes.Results ?? []) artIdByVerId.Set(v.ID, v.ArtifactID);
            const artIds = Array.from(new UUIDSet(Array.from(artIdByVerId.Values())));
            if (artIds.length > 0) {
                const artRes = await rv.RunView<{ ID: string; Name: string; Type: string }>(
                    {
                        EntityName: 'MJ: Artifacts',
                        ExtraFilter: `ID IN (${artIds.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
                        Fields: ['ID', 'Name', 'Type'],
                        ResultType: 'simple',
                    },
                    user,
                );
                const artById = new UUIDMap<{ ID: string; Name: string; Type: string }>();
                for (const a of artRes.Results ?? []) artById.Set(a.ID, a);
                for (const link of linksRes.Results) {
                    const artId = artIdByVerId.Get(link.ArtifactVersionID);
                    if (!artId || seen.Has(artId)) continue;
                    const art = artById.Get(artId);
                    if (!art) continue;
                    seen.Add(artId);
                    targets.push({
                        ArtifactID: art.ID,
                        Name: art.Name,
                        ArtifactType: art.Type ?? '',
                        CollectionID: link.CollectionID,
                        FolderSegments: folderPathByColId.Get(link.CollectionID) ?? [],
                    });
                }
            }
        }

        if (!input.CollectionID) {
            const allArts = await rv.RunView<{ ID: string; Name: string; Type: string }>(
                { EntityName: 'MJ: Artifacts', Fields: ['ID', 'Name', 'Type'], ResultType: 'simple' },
                user,
            );
            for (const art of allArts.Results ?? []) {
                if (seen.Has(art.ID)) continue;
                seen.Add(art.ID);
                targets.push({ ArtifactID: art.ID, Name: art.Name, ArtifactType: art.Type ?? '', CollectionID: null, FolderSegments: [] });
            }
        }
        return targets;
    }

    private buildBulkCollectionPaths(
        collections: ReadonlyArray<{ ID: string; Name: string; ParentID: string | null }>,
        rootId: string | null,
        includeSubs: boolean,
    ): UUIDMap<string[]> {
        const byId = new UUIDMap<{ ID: string; Name: string; ParentID: string | null }>();
        for (const c of collections) byId.Set(c.ID, c);
        const result = new UUIDMap<string[]>();
        if (rootId) {
            const root = byId.Get(rootId);
            if (!root) return result;
            result.Set(root.ID, []);
            if (!includeSubs) return result;
            const childrenByParent = GroupByUUID(collections, (c) => c.ParentID);
            const queue: Array<{ id: string; segs: string[] }> = [{ id: root.ID, segs: [] }];
            while (queue.length > 0) {
                const cur = queue.shift()!;
                const children = childrenByParent.Get(cur.id) ?? [];
                for (const c of children) {
                    if (!result.Has(c.ID)) {
                        const segs = [...cur.segs, c.Name];
                        result.Set(c.ID, segs);
                        queue.push({ id: c.ID, segs });
                    }
                }
            }
            return result;
        }
        for (const c of collections) {
            const segs: string[] = [];
            const visited = new UUIDSet();
            let cur: { ID: string; Name: string; ParentID: string | null } | undefined = c;
            while (cur && !visited.Has(cur.ID)) {
                visited.Add(cur.ID);
                segs.unshift(cur.Name);
                cur = cur.ParentID ? byId.Get(cur.ParentID) : undefined;
            }
            result.Set(c.ID, segs);
        }
        return result;
    }

    private deduplicateArchivePath(candidate: string, used: Set<string>): string {
        let key = candidate.toLowerCase();
        if (!used.has(key)) {
            used.add(key);
            return candidate;
        }
        const dot = candidate.lastIndexOf('.');
        const stem = dot > 0 ? candidate.slice(0, dot) : candidate;
        const ext = dot > 0 ? candidate.slice(dot) : '';
        let suffix = 2;
        while (used.has(`${stem} (${suffix})${ext}`.toLowerCase())) {
            suffix++;
        }
        const unique = `${stem} (${suffix})${ext}`;
        used.add(unique.toLowerCase());
        return unique;
    }

    private async resolveDiagramArtifactType(
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<MJArtifactTypeEntity> {
        try {
            await ArtifactMetadataEngine.Instance.Config(false, user, provider);
            const cached = ArtifactMetadataEngine.Instance.FindArtifactType('Diagram');
            if (cached) return cached;
        } catch {
            // Fall through to RunView lookup
        }
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<MJArtifactTypeEntity>(
            {
                EntityName: 'MJ: Artifact Types',
                ExtraFilter: `Name='${EscapeSQLString('Diagram')}' AND IsEnabled=1`,
                MaxRows: 1,
                ResultType: 'entity_object',
            },
            user,
        );
        if (res.Success && res.Results && res.Results.length > 0) {
            return res.Results[0];
        }
        throw new RemoteOperationError('INTERNAL_ERROR', 'Enabled "Diagram" artifact type is not configured.');
    }

    private async findArtifactTypeById(
        provider: IMetadataProvider,
        user: UserInfo,
        typeId: string,
    ): Promise<MJArtifactTypeEntity | null> {
        try {
            await ArtifactMetadataEngine.Instance.Config(false, user, provider);
            const cached = (ArtifactMetadataEngine.Instance.ArtifactTypes ?? []).find((t) => UUIDsEqual(t.ID, typeId));
            if (cached) return cached;
        } catch {
            // Fall back to RunView
        }
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<MJArtifactTypeEntity>(
            {
                EntityName: 'MJ: Artifact Types',
                ExtraFilter: `ID='${EscapeSQLString(typeId)}'`,
                MaxRows: 1,
                ResultType: 'entity_object',
            },
            user,
        );
        return res.Success && res.Results?.length ? res.Results[0] : null;
    }

    private async getLatestVersionState(
        provider: IMetadataProvider,
        user: UserInfo,
        artifactId: string,
    ): Promise<{ VersionNumber: number; Configuration: string | null; Content: string | null }> {
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<{ VersionNumber: number; Configuration?: string | null; Content?: string | null }>(
            {
                EntityName: 'MJ: Artifact Versions',
                ExtraFilter: `ArtifactID='${EscapeSQLString(artifactId)}'`,
                OrderBy: 'VersionNumber DESC',
                Fields: ['VersionNumber', 'Configuration', 'Content'],
                MaxRows: 1,
                ResultType: 'simple',
            },
            user,
        );
        const row = res.Success && res.Results?.length ? res.Results[0] : undefined;
        return {
            VersionNumber: row?.VersionNumber ?? 0,
            Configuration: typeof row?.Configuration === 'string' && row.Configuration.length > 0 ? row.Configuration : null,
            Content: typeof row?.Content === 'string' && row.Content.length > 0 ? row.Content : null,
        };
    }

    private async loadTargetVersion(
        provider: IMetadataProvider,
        user: UserInfo,
        artifactId: string,
        versionNumber?: number | null,
    ): Promise<MJArtifactVersionEntity | null> {
        const rv = RunView.FromMetadataProvider(provider);
        const filter =
            typeof versionNumber === 'number' && Number.isInteger(versionNumber)
                ? `ArtifactID='${EscapeSQLString(artifactId)}' AND VersionNumber=${versionNumber}`
                : `ArtifactID='${EscapeSQLString(artifactId)}'`;
        const res = await rv.RunView<MJArtifactVersionEntity>(
            {
                EntityName: 'MJ: Artifact Versions',
                ExtraFilter: filter,
                OrderBy: 'VersionNumber DESC',
                MaxRows: 1,
                ResultType: 'entity_object',
            },
            user,
        );
        return res.Success && res.Results?.length ? res.Results[0] : null;
    }
}
