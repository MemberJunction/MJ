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
    BuildArtifactVersionConfigurationWithPreview,
    MJArtifactEntity,
    MJArtifactTypeEntity,
    MJArtifactVersionEntity,
    MJCollectionArtifactEntity,
    MJEnvironmentEntityExtended,
    type ArtifactImportDocumentInput,
    type ArtifactImportDocumentOutput,
    type ArtifactTransferFidelityWarning,
} from '@memberjunction/core-entities';
import { BaseSingleton, EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { CreateDiagramArchiveAdapter } from '@memberjunction/artifacts-core';
import {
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
import { ProjectWorkflowDraftToDiagram, type WorkflowDraftWithVisuals } from '@memberjunction/ai-agents';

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
}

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

        const serialized = SerializeDiagramJson(normalizedDoc, false);
        const contentBytes = Buffer.byteLength(serialized, 'utf8');
        const envId = request.EnvironmentID?.trim() || MJEnvironmentEntityExtended.DefaultEnvironmentID;

        let artifact: MJArtifactEntity;
        let createdArtifact = false;
        let versionNumber = 1;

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
            versionNumber = (await this.getLatestVersionNumber(provider, user, existingId)) + 1;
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
            null,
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
            Warnings: imported.Warnings,
            Losses: imported.Losses,
        };
    }

    /** Adapter bridging `ArtifactImportDocumentServerOperation` for Diagram files. */
    public async ImportSingleDiagramArtifact(
        input: ArtifactImportDocumentInput,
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
            const draft = JSON.parse(version.Content) as WorkflowDraftWithVisuals;
            if (draft.Kind !== 'Flow' || draft.SchemaVersion !== 1) {
                throw new RemoteOperationError('INVALID_INPUT', 'Workflow artifact content is not a valid v1 Flow draft.');
            }
            doc = ProjectWorkflowDraftToDiagram(draft);
        } else {
            doc = NormalizeDiagramDocument(ParseDiagramJson(version.Content));
        }

        const stem = (request.FileName?.trim() || artifact.Name || doc.Title || 'diagram').replace(/[^a-zA-Z0-9._-]+/g, '-');
        if (request.Format === 'pdf') {
            const pdf = ExportDiagramToPdf(doc, {
                PageIDs: request.PageIDs && request.PageIDs.length > 0 ? request.PageIDs : undefined,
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

        const archive = CreateDiagramArchiveAdapter();
        const exported = ExportDiagram(doc, {
            Format: request.Format,
            PageID: request.PageIDs?.[0],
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
            Losses: exported.Losses,
        };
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

    private async getLatestVersionNumber(
        provider: IMetadataProvider,
        user: UserInfo,
        artifactId: string,
    ): Promise<number> {
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<{ VersionNumber: number }>(
            {
                EntityName: 'MJ: Artifact Versions',
                ExtraFilter: `ArtifactID='${EscapeSQLString(artifactId)}'`,
                OrderBy: 'VersionNumber DESC',
                Fields: ['VersionNumber'],
                MaxRows: 1,
                ResultType: 'simple',
            },
            user,
        );
        return res.Success && res.Results?.length ? res.Results[0].VersionNumber : 0;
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
