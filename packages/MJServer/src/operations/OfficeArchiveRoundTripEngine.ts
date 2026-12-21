import { createHash } from 'node:crypto';
import {
    type IMetadataProvider,
    LogError,
    RunView,
    type UserInfo,
} from '@memberjunction/core';
import {
    ArtifactPermissionEngine,
    Base64ToBytesIsomorphic,
    BytesToBase64Isomorphic,
    DetectOfficeFileFormat,
    DocxOpenXmlAdapter,
    EncodeUtf8,
    DecodeUtf8,
    GetArtifactTypeNameForFormat,
    GetOfficeFormatMimeType,
    MJArtifactEntity,
    MJArtifactVersionEntity,
    MJCollectionArtifactEntity,
    MJConversationDetailEntity,
    MJConversationEntity,
    MJFileEntity,
    OdfOpenDocumentAdapter,
    SLIDE_DECK_THEME_PRESETS,
    SlideDeckEngine,
    SpreadsheetEngine,
    type MJArtifactVersionEntity_ISourceArchiveMetadata,
    type OfficeAnchoredCommentItem,
    type OfficeExportMode,
    type OfficeFileFormat,
    type OfficeFidelityReport,
    type OfficeTrackedChangeItem,
    type SlideDeckSpec,
    type WorkbookSpec,
} from '@memberjunction/core-entities';
import { BaseSingleton, EscapeSQLString, IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import { FileStorageEngine } from '@memberjunction/storage';
import { WriteArtifactComplianceAudit } from './ArtifactComplianceAuditHelper.js';
import { LoadArtifactFileStorageBytes } from '../resolvers/ArtifactFileResolver.js';

const MAX_INLINE_SOURCE_ARCHIVE_BYTES = 10 * 1024 * 1024; // 10 MiB ceiling for inline base64 fallback when no MJStorage account is configured
const DEFAULT_ENVIRONMENT_ID = 'F51358F3-9447-4176-B313-BF8025FD8D09';

/** Input for single-artifact Office/ODF/text import. */
export interface SingleArtifactImportRequest {
    FileName: string;
    Base64Bytes: string;
    MimeType?: string | null;
    CollectionID?: string | null;
    ExistingArtifactID?: string | null;
    Title?: string | null;
    VersionComment?: string | null;
    ImportCommentsAndSuggestions?: boolean;
    PreserveSourceArchive?: boolean;
}

/** Result of single-artifact Office/ODF/text import. */
export interface SingleArtifactImportResult {
    ArtifactID: string;
    ArtifactVersionID: string;
    VersionNumber: number;
    Name: string;
    ArtifactTypeName: string;
    DetectedFormat: OfficeFileFormat;
    SourceArchivePreserved: boolean;
    ImportedCommentsCount: number;
    ImportedSuggestionsCount: number;
    FidelityReport: OfficeFidelityReport;
}

/** Input for single-artifact Office/ODF/text export. */
export interface SingleArtifactExportRequest {
    ArtifactID: string;
    VersionNumber?: number | null;
    TargetFormat?: OfficeFileFormat | null;
    ExportMode?: OfficeExportMode | null;
    IncludeComments?: boolean | null;
    IncludeSuggestions?: boolean | null;
    IncludeHiddenSlides?: boolean | null;
}

/** Result of single-artifact Office/ODF/text export. */
export interface SingleArtifactExportResult {
    ArtifactID: string;
    VersionNumber: number;
    FileName: string;
    MimeType: string;
    Format: OfficeFileFormat;
    Base64Bytes: string;
    SizeBytes: number;
    UsedLosslessPatch: boolean;
    FidelityReport: OfficeFidelityReport;
}

interface StoredSuggestionShape {
    SuggestionID?: string;
    Author?: string;
    CreatedAt?: string;
    DeletedText?: string;
    InsertedText?: string;
    OriginalText?: string;
    ProposedText?: string;
    AnchorKey?: string;
    Rationale?: string;
    Status?: string;
}

/**
 * Unified server orchestration engine powering lossless Office OpenXML (`.docx`, `.xlsx`, `.pptx`)
 * and OpenDocument (`.odt`, `.ods`, `.odp`) single-artifact import & export.
 *
 * - Preserves original source archive bytes alongside `MJ: Artifact Versions` via `MJStorage`
 *   (`MJ: Files`) when a default account is configured, falling back gracefully to bounded
 *   `Configuration.sourceArchive.InlineBase64` (`<= 10 MiB`).
 * - Runs lossless `Patch*Bytes` whenever a matching source archive exists, otherwise native `Export*Bytes`.
 * - Enforces `ArtifactPermissionEngine`, persists imported native comments & tracked changes,
 *   and logs compliance audit events via `WriteArtifactComplianceAudit`.
 */
export class OfficeArchiveRoundTripEngine extends BaseSingleton<OfficeArchiveRoundTripEngine> {
    public constructor() {
        super();
    }

    public static get Instance(): OfficeArchiveRoundTripEngine {
        return OfficeArchiveRoundTripEngine.getInstance<OfficeArchiveRoundTripEngine>();
    }

    public async ImportSingleArtifact(
        request: SingleArtifactImportRequest,
        provider: IMetadataProvider,
        user: UserInfo
    ): Promise<SingleArtifactImportResult> {
        const bytes = Base64ToBytesIsomorphic(request.Base64Bytes);
        const format = DetectOfficeFileFormat(bytes, request.FileName);
        if (!format) {
            throw new Error(`Unsupported file format for '${request.FileName}'. Supported: .docx, .xlsx, .pptx, .odt, .ods, .odp, .md, .csv.`);
        }

        const artifactTypeName = GetArtifactTypeNameForFormat(format);
        const parsed = this.parseIncomingFile(bytes, format, request.FileName);
        const importComments = request.ImportCommentsAndSuggestions !== false;
        const preserveArchive = request.PreserveSourceArchive !== false && this.isBinaryOfficeOrOdf(format);

        const artifact = await this.resolveOrCreateArtifact(request, artifactTypeName, provider, user);
        const nextVersionNumber = await this.computeNextVersionNumber(artifact.ID, provider, user);

        let sourceArchiveMeta: MJArtifactVersionEntity_ISourceArchiveMetadata | undefined;
        if (preserveArchive) {
            sourceArchiveMeta = await this.persistSourceArchive(bytes, format, request.FileName, parsed, provider, user);
        }

        const version = await provider.GetEntityObject<MJArtifactVersionEntity>('MJ: Artifact Versions', user);
        version.NewRecord();
        version.ArtifactID = artifact.ID;
        version.VersionNumber = nextVersionNumber;
        version.ContentMode = 'Text';
        version.Content = parsed.ContentString;
        version.Name = artifact.Name;
        version.Comments = request.VersionComment ?? `Imported from ${request.FileName} (${format.toUpperCase()})`;
        version.UserID = user.ID;

        const config: Record<string, unknown> = {};
        if (sourceArchiveMeta) {
            config.sourceArchive = sourceArchiveMeta;
        }
        if (importComments && parsed.TrackedChanges.length > 0) {
            config.suggestions = parsed.TrackedChanges.map((tc, idx) => ({
                SuggestionID: tc.SuggestionID ?? `imp-${Date.now()}-${idx + 1}`,
                Author: tc.Author,
                CreatedAt: tc.Date,
                DeletedText: tc.DeletedText,
                InsertedText: tc.InsertedText,
                OriginalText: tc.OriginalText ?? '',
                ProposedText: tc.ProposedText ?? '',
                AnchorKey: tc.AnchorKey ?? '',
                Rationale: tc.Rationale ?? `Imported native tracked change from ${request.FileName}`,
                Status: 'Pending',
            }));
        }
        if (Object.keys(config).length > 0) {
            version.Configuration = JSON.stringify(config);
        }

        const savedVersion = await version.Save();
        if (!savedVersion) {
            throw new Error(`Failed to save artifact version: ${version.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }

        if (request.CollectionID && IsValidUUID(request.CollectionID)) {
            await this.ensureCollectionArtifactLink(request.CollectionID, version.ID, provider, user);
        }

        let importedCommentsCount = 0;
        if (importComments && parsed.Comments.length > 0) {
            importedCommentsCount = await this.persistImportedComments(
                artifact.ID,
                artifactTypeName,
                parsed.Comments,
                provider,
                user
            );
        }

        return {
            ArtifactID: artifact.ID,
            ArtifactVersionID: version.ID,
            VersionNumber: nextVersionNumber,
            Name: artifact.Name,
            ArtifactTypeName: artifactTypeName,
            DetectedFormat: format,
            SourceArchivePreserved: Boolean(sourceArchiveMeta),
            ImportedCommentsCount: importedCommentsCount,
            ImportedSuggestionsCount: importComments ? parsed.TrackedChanges.length : 0,
            FidelityReport: parsed.Report,
        };
    }

    public async ExportSingleArtifact(
        request: SingleArtifactExportRequest,
        provider: IMetadataProvider,
        user: UserInfo
    ): Promise<SingleArtifactExportResult> {
        const perms = await ArtifactPermissionEngine.Instance.ResolvePermissions(provider, request.ArtifactID, user);
        if (!perms.CanRead) {
            throw new Error(`You do not have permission to export artifact '${request.ArtifactID}'.`);
        }

        const artifact = await provider.GetEntityObject<MJArtifactEntity>('MJ: Artifacts', user);
        if (!(await artifact.Load(request.ArtifactID))) {
            throw new Error(`Artifact '${request.ArtifactID}' not found.`);
        }

        const version = await this.loadArtifactVersion(request.ArtifactID, request.VersionNumber, provider, user);
        const typeName = artifact.Type ?? 'Markdown Document';
        const configObj = this.parseConfigSafe(version.Configuration);
        const sourceArchive = configObj.sourceArchive as MJArtifactVersionEntity_ISourceArchiveMetadata | undefined;

        const targetFormat = this.resolveTargetFormat(typeName, request.TargetFormat ?? null, sourceArchive?.Format ?? null);
        const exportMode: OfficeExportMode = request.ExportMode ?? 'clean';
        const includeComments = request.IncludeComments ?? exportMode === 'markup';
        const includeSuggestions = request.IncludeSuggestions ?? exportMode === 'markup';

        const comments = includeComments
            ? await this.loadAnchoredCommentsForArtifact(artifact.ID, provider, user)
            : [];
        const suggestions = includeSuggestions ? this.extractPendingSuggestions(configObj) : [];

        const originalBytes =
            sourceArchive && sourceArchive.Format === targetFormat
                ? await this.loadSourceArchiveBytes(sourceArchive, provider, user)
                : null;

        const fileStem = this.sanitizeFileStem(artifact.Name || 'artifact');
        const outputFileName = `${fileStem}.${targetFormat}`;

        const output = this.generateExportBytes({
            TypeName: typeName,
            TargetFormat: targetFormat,
            FileName: outputFileName,
            Title: artifact.Name || fileStem,
            Author: user.Name || 'MemberJunction',
            Content: version.Content ?? '',
            ExportMode: exportMode,
            OriginalBytes: originalBytes,
            Comments: comments,
            Suggestions: suggestions,
            IncludeHiddenSlides: Boolean(request.IncludeHiddenSlides),
            ContextUser: user,
            Provider: provider,
            HostArtifactID: artifact.ID,
        });

        await WriteArtifactComplianceAudit(provider, user, {
            AuditLogTypeName: 'Artifact Exported',
            ArtifactID: artifact.ID,
            ArtifactVersionID: version.ID,
            Summary: `Exported '${artifact.Name}' v${version.VersionNumber} as .${targetFormat} (${output.Report.UsedLosslessPatch ? 'lossless patch' : 'fresh export'}, mode=${exportMode}).`,
            Details: {
                format: targetFormat,
                exportMode,
                usedLosslessPatch: output.Report.UsedLosslessPatch,
                sizeBytes: output.Bytes.byteLength,
                commentsCount: comments.length,
                suggestionsCount: suggestions.length,
            },
        });

        return {
            ArtifactID: artifact.ID,
            VersionNumber: version.VersionNumber,
            FileName: outputFileName,
            MimeType: GetOfficeFormatMimeType(targetFormat),
            Format: targetFormat,
            Base64Bytes: BytesToBase64Isomorphic(output.Bytes),
            SizeBytes: output.Bytes.byteLength,
            UsedLosslessPatch: output.Report.UsedLosslessPatch,
            FidelityReport: output.Report,
        };
    }

    private parseIncomingFile(
        bytes: Uint8Array,
        format: OfficeFileFormat,
        fileName: string
    ): {
        ContentString: string;
        Comments: OfficeAnchoredCommentItem[];
        TrackedChanges: OfficeTrackedChangeItem[];
        Report: OfficeFidelityReport;
        ParagraphNodeMap?: MJArtifactVersionEntity_ISourceArchiveMetadata['ParagraphNodeMap'];
    } {
        switch (format) {
            case 'docx': {
                const res = DocxOpenXmlAdapter.Instance.ImportFromDocxBytes(bytes, { FileName: fileName });
                return {
                    ContentString: res.Markdown,
                    Comments: res.Comments,
                    TrackedChanges: res.TrackedChanges,
                    Report: res.Report,
                    ParagraphNodeMap: res.ParagraphNodeMap,
                };
            }
            case 'odt': {
                const res = OdfOpenDocumentAdapter.Instance.ImportFromOdtBytes(bytes, { FileName: fileName });
                return {
                    ContentString: res.Markdown,
                    Comments: res.Comments,
                    TrackedChanges: res.TrackedChanges,
                    Report: res.Report,
                    ParagraphNodeMap: res.ParagraphNodeMap,
                };
            }
            case 'xlsx': {
                const wb = SpreadsheetEngine.Instance.ImportFromXlsxBytes(bytes, undefined, { SkipEvaluate: true });
                const comments = SpreadsheetEngine.Instance.ParseXlsxComments(bytes);
                return {
                    ContentString: JSON.stringify(wb),
                    Comments: comments,
                    TrackedChanges: [],
                    Report: {
                        Format: 'xlsx',
                        FileName: fileName,
                        UsedLosslessPatch: false,
                        PreservedPassThroughParts: [],
                        HeadingsCount: 0,
                        TablesCount: wb.Worksheets.length,
                        ItemCount: wb.Worksheets.length,
                        TrackedChangesCount: 0,
                        CommentsCount: comments.length,
                        RestoredMjBlocksCount: 0,
                        RestoredDesignPresetID: null,
                        Warnings: [],
                        SummaryText: `Imported ${fileName} (${wb.Worksheets.length} sheet(s), ${comments.length} comment(s)).`,
                    },
                };
            }
            case 'ods': {
                const res = OdfOpenDocumentAdapter.Instance.ImportFromOdsBytes(bytes, { FileName: fileName });
                return {
                    ContentString: JSON.stringify(res.Workbook),
                    Comments: res.Comments,
                    TrackedChanges: [],
                    Report: res.Report,
                };
            }
            case 'pptx': {
                const deck = SlideDeckEngine.Instance.ImportDeckFromPptxBytes(bytes, this.sanitizeFileStem(fileName));
                const comments = SlideDeckEngine.Instance.ImportDeckCommentsFromPptxBytes(bytes);
                return {
                    ContentString: JSON.stringify(deck),
                    Comments: comments,
                    TrackedChanges: [],
                    Report: {
                        Format: 'pptx',
                        FileName: fileName,
                        UsedLosslessPatch: false,
                        PreservedPassThroughParts: [],
                        HeadingsCount: deck.Slides.length,
                        TablesCount: 0,
                        ItemCount: deck.Slides.length,
                        TrackedChangesCount: 0,
                        CommentsCount: comments.length,
                        RestoredMjBlocksCount: 0,
                        RestoredDesignPresetID: null,
                        Warnings: [],
                        SummaryText: `Imported ${fileName} (${deck.Slides.length} slide(s), ${comments.length} comment(s)).`,
                    },
                };
            }
            case 'odp': {
                const res = OdfOpenDocumentAdapter.Instance.ImportFromOdpBytes(bytes, { FileName: fileName });
                return {
                    ContentString: JSON.stringify(res.Deck),
                    Comments: res.Comments,
                    TrackedChanges: [],
                    Report: res.Report,
                };
            }
            case 'csv': {
                const csvText = DecodeUtf8(bytes);
                const wb = this.csvToWorkbook(csvText, this.sanitizeFileStem(fileName));
                return {
                    ContentString: JSON.stringify(wb),
                    Comments: [],
                    TrackedChanges: [],
                    Report: {
                        Format: 'csv',
                        FileName: fileName,
                        UsedLosslessPatch: false,
                        PreservedPassThroughParts: [],
                        HeadingsCount: 0,
                        TablesCount: 1,
                        ItemCount: 1,
                        TrackedChangesCount: 0,
                        CommentsCount: 0,
                        RestoredMjBlocksCount: 0,
                        RestoredDesignPresetID: null,
                        Warnings: [],
                        SummaryText: `Imported CSV ${fileName}.`,
                    },
                };
            }
            case 'md':
            default: {
                const md = DecodeUtf8(bytes);
                return {
                    ContentString: md,
                    Comments: [],
                    TrackedChanges: [],
                    Report: {
                        Format: 'md',
                        FileName: fileName,
                        UsedLosslessPatch: false,
                        PreservedPassThroughParts: [],
                        HeadingsCount: (md.match(/^#{1,6}\s+/gm) ?? []).length,
                        TablesCount: 0,
                        ItemCount: md.split(/\n{2,}/).filter((s) => s.trim()).length,
                        TrackedChangesCount: 0,
                        CommentsCount: 0,
                        RestoredMjBlocksCount: 0,
                        RestoredDesignPresetID: null,
                        Warnings: [],
                        SummaryText: `Imported Markdown ${fileName}.`,
                    },
                };
            }
        }
    }

    private generateExportBytes(params: {
        TypeName: string;
        TargetFormat: OfficeFileFormat;
        FileName: string;
        Title: string;
        Author: string;
        Content: string;
        ExportMode: OfficeExportMode;
        OriginalBytes: Uint8Array | null;
        Comments: OfficeAnchoredCommentItem[];
        Suggestions: OfficeTrackedChangeItem[];
        IncludeHiddenSlides: boolean;
        ContextUser: UserInfo;
        Provider: IMetadataProvider;
        HostArtifactID: string;
    }): { Bytes: Uint8Array; Report: OfficeFidelityReport } {
        const { TargetFormat, FileName, ExportMode, OriginalBytes, Comments, Suggestions, Title, Author } = params;

        if (TargetFormat === 'md') {
            const bytes = EncodeUtf8(params.Content);
            return {
                Bytes: bytes,
                Report: {
                    Format: 'md',
                    FileName,
                    UsedLosslessPatch: false,
                    PreservedPassThroughParts: [],
                    HeadingsCount: (params.Content.match(/^#{1,6}\s+/gm) ?? []).length,
                    TablesCount: 0,
                    ItemCount: 1,
                    TrackedChangesCount: 0,
                    CommentsCount: 0,
                    RestoredMjBlocksCount: 0,
                    RestoredDesignPresetID: null,
                    Warnings: [],
                    SummaryText: `Exported ${FileName} as Markdown.`,
                },
            };
        }

        if (TargetFormat === 'docx') {
            return OriginalBytes
                ? DocxOpenXmlAdapter.Instance.PatchDocxBytes(OriginalBytes, params.Content, {
                      FileName,
                      Title,
                      Author,
                      ExportMode,
                      Comments,
                      Suggestions,
                  })
                : DocxOpenXmlAdapter.Instance.ExportToDocxBytes(params.Content, {
                      FileName,
                      Title,
                      Author,
                      ExportMode,
                      Comments,
                      Suggestions,
                  });
        }

        if (TargetFormat === 'odt') {
            return OriginalBytes
                ? OdfOpenDocumentAdapter.Instance.PatchOdtBytes(OriginalBytes, params.Content, {
                      FileName,
                      Title,
                      Author,
                      ExportMode,
                      Comments,
                      Suggestions,
                  })
                : OdfOpenDocumentAdapter.Instance.ExportToOdtBytes(params.Content, {
                      FileName,
                      Title,
                      Author,
                      ExportMode,
                      Comments,
                      Suggestions,
                  });
        }

        if (TargetFormat === 'xlsx' || TargetFormat === 'ods' || TargetFormat === 'csv') {
            const wb = this.parseWorkbookJson(params.Content, Title);
            if (TargetFormat === 'csv') {
                const csv = this.workbookToCsv(wb);
                return {
                    Bytes: EncodeUtf8(csv),
                    Report: {
                        Format: 'csv',
                        FileName,
                        UsedLosslessPatch: false,
                        PreservedPassThroughParts: [],
                        HeadingsCount: 0,
                        TablesCount: 1,
                        ItemCount: 1,
                        TrackedChangesCount: 0,
                        CommentsCount: 0,
                        RestoredMjBlocksCount: 0,
                        RestoredDesignPresetID: null,
                        Warnings: [],
                        SummaryText: `Exported ${FileName} as CSV.`,
                    },
                };
            }
            if (TargetFormat === 'ods') {
                return OriginalBytes
                    ? OdfOpenDocumentAdapter.Instance.PatchOdsBytes(OriginalBytes, wb, {
                          FileName,
                          Title,
                          Author,
                          ExportMode,
                          Comments,
                      })
                    : OdfOpenDocumentAdapter.Instance.ExportToOdsBytes(wb, {
                          FileName,
                          Title,
                          Author,
                          ExportMode,
                          Comments,
                      });
            }
            const xlsxOptions = {
                SkipEvaluate: true,
                ContextUser: params.ContextUser,
                Provider: params.Provider,
                HostArtifactID: params.HostArtifactID,
                ExportMode,
                IncludeComments: ExportMode === 'markup' || Comments.length > 0,
                AnchoredComments: Comments,
                PendingSuggestions: Suggestions,
            };
            const bytes = OriginalBytes
                ? SpreadsheetEngine.Instance.PatchXlsxBytes(OriginalBytes, wb, xlsxOptions)
                : SpreadsheetEngine.Instance.ExportToXlsxBytes(wb, true, xlsxOptions);
            return {
                Bytes: bytes,
                Report: {
                    Format: 'xlsx',
                    FileName,
                    UsedLosslessPatch: Boolean(OriginalBytes),
                    PreservedPassThroughParts: [],
                    HeadingsCount: 0,
                    TablesCount: wb.Worksheets.length,
                    ItemCount: wb.Worksheets.length,
                    TrackedChangesCount: 0,
                    CommentsCount: ExportMode === 'markup' ? Comments.length : 0,
                    RestoredMjBlocksCount: 0,
                    RestoredDesignPresetID: null,
                    Warnings: [],
                    SummaryText: `${OriginalBytes ? 'Losslessly patched' : 'Exported'} ${FileName} (${wb.Worksheets.length} sheet(s)).`,
                },
            };
        }

        // Presentation (.pptx / .odp)
        const deck = this.parseDeckJson(params.Content, Title);
        if (TargetFormat === 'odp') {
            return OriginalBytes
                ? OdfOpenDocumentAdapter.Instance.PatchOdpBytes(OriginalBytes, deck, {
                      FileName,
                      Title,
                      Author,
                      ExportMode,
                      Comments,
                  })
                : OdfOpenDocumentAdapter.Instance.ExportToOdpBytes(deck, {
                      FileName,
                      Title,
                      Author,
                      ExportMode,
                      Comments,
                  });
        }
        if (OriginalBytes) {
            return SlideDeckEngine.Instance.PatchDeckPptxBytes(OriginalBytes, deck, {
                FileName,
                ExportMode,
                IncludeHiddenSlides: params.IncludeHiddenSlides,
                Comments,
                Author,
            });
        }
        const pptxBytes = SlideDeckEngine.Instance.ExportDeckToPptxBytes(deck, {
            IncludeHiddenSlides: params.IncludeHiddenSlides,
            ContextUser: params.ContextUser,
            Provider: params.Provider,
            HostArtifactID: params.HostArtifactID,
        });
        return {
            Bytes: pptxBytes,
            Report: {
                Format: 'pptx',
                FileName,
                UsedLosslessPatch: false,
                PreservedPassThroughParts: [],
                HeadingsCount: deck.Slides.length,
                TablesCount: 0,
                ItemCount: deck.Slides.length,
                TrackedChangesCount: 0,
                CommentsCount: 0,
                RestoredMjBlocksCount: 0,
                RestoredDesignPresetID: null,
                Warnings: [],
                SummaryText: `Exported ${FileName} (${deck.Slides.length} slide(s)).`,
            },
        };
    }

    private async persistSourceArchive(
        bytes: Uint8Array,
        format: OfficeFileFormat,
        fileName: string,
        parsed: {
            Report: OfficeFidelityReport;
            ParagraphNodeMap?: MJArtifactVersionEntity_ISourceArchiveMetadata['ParagraphNodeMap'];
        },
        provider: IMetadataProvider,
        user: UserInfo
    ): Promise<MJArtifactVersionEntity_ISourceArchiveMetadata | undefined> {
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        const mimeType = GetOfficeFormatMimeType(format);
        const baseMeta: MJArtifactVersionEntity_ISourceArchiveMetadata = {
            Format: format,
            OriginalFileName: fileName,
            MimeType: mimeType,
            SizeBytes: bytes.byteLength,
            Sha256: sha256,
            PreservedParts: parsed.Report.PreservedPassThroughParts.slice(0, 200),
            ParagraphNodeMap: parsed.ParagraphNodeMap,
            ImportedAt: new Date().toISOString(),
        };

        // Prefer MJStorage when available; otherwise fall back cleanly to bounded inline base64
        const storedFileId = await this.tryStoreInDefaultFileStorage(bytes, fileName, mimeType, provider, user);
        if (storedFileId) {
            return { ...baseMeta, FileID: storedFileId };
        }
        if (bytes.byteLength <= MAX_INLINE_SOURCE_ARCHIVE_BYTES) {
            return { ...baseMeta, InlineBase64: BytesToBase64Isomorphic(bytes) };
        }
        LogError(
            `Source archive '${fileName}' (${bytes.byteLength} bytes) exceeds inline fallback limit and no MJStorage account is configured.`
        );
        return undefined;
    }

    private async tryStoreInDefaultFileStorage(
        bytes: Uint8Array,
        fileName: string,
        mimeType: string,
        provider: IMetadataProvider,
        user: UserInfo
    ): Promise<string | null> {
        try {
            const rv = RunView.FromMetadataProvider(provider);
            const accRes = await rv.RunView<{ ID: string; StorageProviderID: string }>({
                EntityName: 'MJ: File Storage Accounts',
                ExtraFilter: 'IsActive = 1',
                MaxRows: 1,
                Fields: ['ID', 'StorageProviderID'],
                ResultType: 'simple',
            }, user);
            if (!accRes.Success || accRes.Results.length === 0) {
                return null;
            }
            const account = accRes.Results[0];
            const driver = await FileStorageEngine.Instance.GetDriver(account.ID, user);
            if (!driver) {
                return null;
            }
            const objectKey = `artifact-source-archives/${Date.now()}-${this.sanitizeFileStem(fileName)}`;
            const uploaded = await driver.PutObject(objectKey, Buffer.from(bytes), mimeType);
            if (!uploaded) {
                return null;
            }
            const fileEntity = await provider.GetEntityObject<MJFileEntity>('MJ: Files', user);
            fileEntity.NewRecord();
            fileEntity.Name = fileName;
            fileEntity.ContentType = mimeType;
            fileEntity.ProviderID = account.StorageProviderID;
            fileEntity.ProviderKey = objectKey;
            fileEntity.Status = 'Uploaded';
            if (!(await fileEntity.Save())) {
                return null;
            }
            return fileEntity.ID;
        } catch {
            return null;
        }
    }

    private async loadSourceArchiveBytes(
        meta: MJArtifactVersionEntity_ISourceArchiveMetadata,
        provider: IMetadataProvider,
        user: UserInfo
    ): Promise<Uint8Array | null> {
        if (meta.FileID && IsValidUUID(meta.FileID)) {
            try {
                const raw = await LoadArtifactFileStorageBytes(meta.FileID, user, provider);
                if (raw instanceof Uint8Array) return raw;
                if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
            } catch (err) {
                LogError(`Failed to load preserved source archive from MJStorage (${meta.FileID}): ${String(err)}`);
            }
        }
        if (meta.InlineBase64) {
            return Base64ToBytesIsomorphic(meta.InlineBase64);
        }
        return null;
    }

    private async resolveOrCreateArtifact(
        request: SingleArtifactImportRequest,
        artifactTypeName: 'Markdown Document' | 'Excel Spreadsheet' | 'Presentation',
        provider: IMetadataProvider,
        user: UserInfo
    ): Promise<MJArtifactEntity> {
        if (request.ExistingArtifactID && IsValidUUID(request.ExistingArtifactID)) {
            const perms = await ArtifactPermissionEngine.Instance.ResolvePermissions(
                provider,
                request.ExistingArtifactID,
                user
            );
            if (!perms.CanEdit) {
                throw new Error(`Edit permission required to add a version to artifact '${request.ExistingArtifactID}'.`);
            }
            const existing = await provider.GetEntityObject<MJArtifactEntity>('MJ: Artifacts', user);
            if (!(await existing.Load(request.ExistingArtifactID))) {
                throw new Error(`Existing artifact '${request.ExistingArtifactID}' not found.`);
            }
            return existing;
        }

        const typeId = await this.lookupArtifactTypeId(artifactTypeName, provider, user);
        const artifact = await provider.GetEntityObject<MJArtifactEntity>('MJ: Artifacts', user);
        artifact.NewRecord();
        artifact.EnvironmentID = DEFAULT_ENVIRONMENT_ID;
        artifact.Name = (request.Title?.trim() || this.sanitizeFileStem(request.FileName)).slice(0, 255);
        artifact.TypeID = typeId;
        artifact.UserID = user.ID;
        if (!(await artifact.Save())) {
            throw new Error(`Failed to create artifact: ${artifact.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }
        return artifact;
    }

    private async lookupArtifactTypeId(
        typeName: string,
        provider: IMetadataProvider,
        user: UserInfo
    ): Promise<string> {
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<{ ID: string }>({
            EntityName: 'MJ: Artifact Types',
            ExtraFilter: `Name = '${EscapeSQLString(typeName)}'`,
            Fields: ['ID'],
            MaxRows: 1,
            ResultType: 'simple',
        }, user);
        if (!res.Success || res.Results.length === 0) {
            throw new Error(`Artifact Type '${typeName}' not found in metadata.`);
        }
        return res.Results[0].ID;
    }

    private async computeNextVersionNumber(
        artifactId: string,
        provider: IMetadataProvider,
        user: UserInfo
    ): Promise<number> {
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<{ VersionNumber: number }>({
            EntityName: 'MJ: Artifact Versions',
            ExtraFilter: `ArtifactID = '${EscapeSQLString(artifactId)}'`,
            OrderBy: 'VersionNumber DESC',
            MaxRows: 1,
            Fields: ['VersionNumber'],
            ResultType: 'simple',
        }, user);
        if (!res.Success || res.Results.length === 0) {
            return 1;
        }
        return (res.Results[0].VersionNumber ?? 0) + 1;
    }

    private async ensureCollectionArtifactLink(
        collectionId: string,
        artifactVersionId: string,
        provider: IMetadataProvider,
        user: UserInfo
    ): Promise<void> {
        const link = await provider.GetEntityObject<MJCollectionArtifactEntity>('MJ: Collection Artifacts', user);
        link.NewRecord();
        link.CollectionID = collectionId;
        link.ArtifactVersionID = artifactVersionId;
        await link.Save();
    }

    private async persistImportedComments(
        artifactId: string,
        artifactTypeName: string,
        comments: readonly OfficeAnchoredCommentItem[],
        provider: IMetadataProvider,
        user: UserInfo
    ): Promise<number> {
        const anchorType =
            artifactTypeName === 'Excel Spreadsheet'
                ? 'SheetRange'
                : artifactTypeName === 'Presentation'
                  ? 'SlideRegion'
                  : 'DocBlock';
        const rv = RunView.FromMetadataProvider(provider);
        const typeRes = await rv.RunView<{ ID: string }>({
            EntityName: 'MJ: Conversation Types',
            ExtraFilter: `Name = 'Comment'`,
            Fields: ['ID'],
            MaxRows: 1,
            ResultType: 'simple',
        }, user);
        const commentTypeId = typeRes.Success && typeRes.Results.length > 0 ? typeRes.Results[0].ID : null;

        let created = 0;
        for (const comment of comments) {
            if (!comment.BodyText.trim()) continue;
            const conv = await provider.GetEntityObject<MJConversationEntity>('MJ: Conversations', user);
            conv.NewRecord();
            conv.EnvironmentID = DEFAULT_ENVIRONMENT_ID;
            conv.UserID = user.ID;
            conv.Name = comment.BodyText.slice(0, 80);
            if (commentTypeId) {
                conv.TypeID = commentTypeId;
            }
            conv.AnchorType = anchorType;
            conv.AnchorKey = comment.AnchorKey ?? comment.CommentID;
            conv.IsResolved = Boolean(comment.IsResolved);
            conv.AnchorMetadata = JSON.stringify({
                artifactId,
                quotedText: comment.QuotedText ?? '',
                importedAuthor: comment.Author,
                status: comment.IsResolved ? 'Resolved' : 'Open',
            });
            if (!(await conv.Save())) continue;

            const detail = await provider.GetEntityObject<MJConversationDetailEntity>('MJ: Conversation Details', user);
            detail.NewRecord();
            detail.ConversationID = conv.ID;
            detail.Message = comment.BodyText;
            detail.Role = 'User';
            if (await detail.Save()) {
                created++;
            }
            for (const reply of comment.Replies ?? []) {
                const replyRow = await provider.GetEntityObject<MJConversationDetailEntity>('MJ: Conversation Details', user);
                replyRow.NewRecord();
                replyRow.ConversationID = conv.ID;
                replyRow.Message = `${reply.Author}: ${reply.BodyText}`;
                replyRow.Role = 'User';
                await replyRow.Save();
            }
        }
        return created;
    }

    private async loadAnchoredCommentsForArtifact(
        artifactId: string,
        provider: IMetadataProvider,
        user: UserInfo
    ): Promise<OfficeAnchoredCommentItem[]> {
        const rv = RunView.FromMetadataProvider(provider);
        const convRes = await rv.RunView<{
            ID: string;
            AnchorKey: string | null;
            AnchorMetadata: string | null;
            IsResolved: boolean;
            __mj_CreatedAt: Date;
        }>({
            EntityName: 'MJ: Conversations',
            ExtraFilter: `AnchorMetadata LIKE '%${EscapeSQLString(artifactId)}%'`,
            Fields: ['ID', 'AnchorKey', 'AnchorMetadata', 'IsResolved', '__mj_CreatedAt'],
            ResultType: 'simple',
        }, user);
        if (!convRes.Success || convRes.Results.length === 0) {
            return [];
        }
        const results: OfficeAnchoredCommentItem[] = [];
        for (const conv of convRes.Results) {
            const meta = this.parseConfigSafe(conv.AnchorMetadata);
            if (typeof meta.artifactId === 'string' && !UUIDsEqual(meta.artifactId, artifactId)) {
                continue;
            }
            const msgRes = await rv.RunView<{ Message: string; __mj_CreatedAt: Date; User: string | null }>({
                EntityName: 'MJ: Conversation Details',
                ExtraFilter: `ConversationID = '${EscapeSQLString(conv.ID)}'`,
                OrderBy: '__mj_CreatedAt ASC',
                Fields: ['Message', '__mj_CreatedAt', 'User'],
                ResultType: 'simple',
            }, user);
            if (!msgRes.Success || msgRes.Results.length === 0) continue;
            const first = msgRes.Results[0];
            results.push({
                CommentID: conv.ID,
                Author: first.User || (typeof meta.importedAuthor === 'string' ? meta.importedAuthor : 'Reviewer'),
                Date: first.__mj_CreatedAt ? new Date(first.__mj_CreatedAt).toISOString() : new Date().toISOString(),
                BodyText: first.Message,
                AnchorKey: conv.AnchorKey ?? undefined,
                QuotedText: typeof meta.quotedText === 'string' ? meta.quotedText : undefined,
                IsResolved: conv.IsResolved,
                Replies: msgRes.Results.slice(1).map((r) => ({
                    Author: r.User || 'Reviewer',
                    Date: r.__mj_CreatedAt ? new Date(r.__mj_CreatedAt).toISOString() : new Date().toISOString(),
                    BodyText: r.Message,
                })),
            });
        }
        return results;
    }

    private extractPendingSuggestions(configObj: Record<string, unknown>): OfficeTrackedChangeItem[] {
        const raw = configObj.suggestions;
        if (!Array.isArray(raw)) return [];
        const items: OfficeTrackedChangeItem[] = [];
        for (const entry of raw as StoredSuggestionShape[]) {
            if (!entry || typeof entry !== 'object') continue;
            if (entry.Status && entry.Status !== 'Pending') continue;
            items.push({
                SuggestionID: entry.SuggestionID,
                Author: entry.Author || 'MemberJunction',
                Date: entry.CreatedAt || new Date().toISOString(),
                DeletedText: entry.DeletedText ?? '',
                InsertedText: entry.InsertedText ?? '',
                OriginalText: entry.OriginalText,
                ProposedText: entry.ProposedText,
                AnchorKey: entry.AnchorKey,
                Rationale: entry.Rationale,
            });
        }
        return items;
    }

    private async loadArtifactVersion(
        artifactId: string,
        versionNumber: number | null | undefined,
        provider: IMetadataProvider,
        user: UserInfo
    ): Promise<MJArtifactVersionEntity> {
        const rv = RunView.FromMetadataProvider(provider);
        const filter =
            versionNumber && versionNumber > 0
                ? `ArtifactID = '${EscapeSQLString(artifactId)}' AND VersionNumber = ${Math.floor(versionNumber)}`
                : `ArtifactID = '${EscapeSQLString(artifactId)}'`;
        const res = await rv.RunView<MJArtifactVersionEntity>({
            EntityName: 'MJ: Artifact Versions',
            ExtraFilter: filter,
            OrderBy: 'VersionNumber DESC',
            MaxRows: 1,
            ResultType: 'entity_object',
        }, user);
        if (!res.Success || res.Results.length === 0) {
            throw new Error(`No artifact version found for artifact '${artifactId}'.`);
        }
        return res.Results[0];
    }

    private resolveTargetFormat(
        typeName: string,
        requested: OfficeFileFormat | null,
        preserved: OfficeFileFormat | null
    ): OfficeFileFormat {
        if (requested) return requested;
        if (preserved) return preserved;
        if (typeName === 'Excel Spreadsheet') return 'xlsx';
        if (typeName === 'Presentation') return 'pptx';
        return 'docx';
    }

    private parseWorkbookJson(content: string, title: string): WorkbookSpec {
        try {
            const parsed = JSON.parse(content) as WorkbookSpec;
            if (parsed && Array.isArray(parsed.Worksheets)) {
                return parsed;
            }
        } catch {
            // fallback empty workbook
        }
        const now = new Date().toISOString();
        return {
            WorkbookID: `wb-${Date.now()}`,
            Title: title,
            ActiveSheetID: 'sheet-1',
            Worksheets: [{
                SheetID: 'sheet-1', Name: 'Sheet 1',
                Rows: [{ RowID: 'r1', Index: 1 }],
                Columns: [{ ColumnID: 'c1', Index: 1, Letter: 'A' }],
                Cells: {},
                FrozenRows: 0, FrozenColumns: 0, FilterSpecs: [], ValidationRules: [], ConditionalFormats: [],
                LiveTables: [], Charts: [], EmbeddedArtifacts: [],
            }],
            NamedRanges: [],
            CreatedAt: now,
            UpdatedAt: now,
        };
    }

    private parseDeckJson(content: string, title: string): SlideDeckSpec {
        try {
            const parsed = JSON.parse(content) as SlideDeckSpec;
            if (parsed && Array.isArray(parsed.Slides)) {
                return parsed;
            }
        } catch {
            // fallback empty deck
        }
        return {
            SchemaVersion: '1.0',
            DeckID: `deck-${Date.now()}`,
            Title: title,
            AspectRatio: '16:9',
            Theme: { ...SLIDE_DECK_THEME_PRESETS[0] },
            Master: { ShowSlideNumbers: true, ShowDate: false },
            Slides: [{ SlideID: 'slide-1', SlideNumber: 1, Layout: 'Title', Title: title, SpeakerNotes: '', Regions: [] }],
            UpdatedAt: new Date().toISOString(),
        };
    }

    private csvToWorkbook(csv: string, title: string): WorkbookSpec {
        const lines = csv.replace(/\r\n/g, '\n').split('\n').filter((l) => l.length > 0);
        const cells: WorkbookSpec['Worksheets'][0]['Cells'] = {};
        let maxCol = 1;
        lines.forEach((line, rIdx) => {
            const values = line.split(',');
            if (values.length > maxCol) maxCol = values.length;
            values.forEach((val, cIdx) => {
                const colLetter = String.fromCharCode(65 + (cIdx % 26));
                const addr = `${colLetter}${rIdx + 1}`;
                const trimmed = val.trim();
                const num = Number(trimmed);
                cells[addr] = {
                    Address: addr,
                    RowID: `r${rIdx + 1}`,
                    ColumnID: `c${cIdx + 1}`,
                    RawValue: trimmed !== '' && Number.isFinite(num) ? num : trimmed,
                };
            });
        });
        const now = new Date().toISOString();
        return {
            WorkbookID: `wb-${Date.now()}`,
            Title: title,
            ActiveSheetID: 'sheet-1',
            Worksheets: [
                {
                    SheetID: 'sheet-1',
                    Name: 'Sheet 1',
                    Rows: Array.from({ length: Math.max(1, lines.length) }, (_, i) => ({ RowID: `r${i + 1}`, Index: i + 1 })),
                    Columns: Array.from({ length: maxCol }, (_, i) => ({
                        ColumnID: `c${i + 1}`,
                        Index: i + 1,
                        Letter: String.fromCharCode(65 + (i % 26)),
                    })),
                    Cells: cells,
                    FrozenRows: 0, FrozenColumns: 0, FilterSpecs: [], ValidationRules: [], ConditionalFormats: [],
                    LiveTables: [], Charts: [], EmbeddedArtifacts: [],
                },
            ],
            NamedRanges: [],
            CreatedAt: now,
            UpdatedAt: now,
        };
    }

    private workbookToCsv(wb: WorkbookSpec): string {
        const ws = wb.Worksheets[0];
        if (!ws) return '';
        const coords = Object.values(ws.Cells).map((c) => c.Address);
        let maxRow = 1;
        let maxCol = 1;
        const parsed = new Map<string, string>();
        for (const cell of Object.values(ws.Cells)) {
            const m = /^([A-Za-z]+)(\d+)$/.exec(cell.Address);
            if (!m) continue;
            const r = Number.parseInt(m[2], 10);
            let c = 0;
            for (const ch of m[1].toUpperCase()) c = c * 26 + (ch.charCodeAt(0) - 64);
            if (r > maxRow) maxRow = r;
            if (c > maxCol) maxCol = c;
            parsed.set(`${r}:${c}`, String(cell.RawValue ?? ''));
        }
        void coords;
        const rows: string[] = [];
        for (let r = 1; r <= maxRow; r++) {
            const cols: string[] = [];
            for (let c = 1; c <= maxCol; c++) {
                const v = parsed.get(`${r}:${c}`) ?? '';
                cols.push(v.includes(',') || v.includes('"') ? `"${v.replace(/"/g, '""')}"` : v);
            }
            rows.push(cols.join(','));
        }
        return rows.join('\n');
    }

    private isBinaryOfficeOrOdf(format: OfficeFileFormat): boolean {
        return format === 'docx' || format === 'xlsx' || format === 'pptx' || format === 'odt' || format === 'ods' || format === 'odp';
    }

    private sanitizeFileStem(name: string): string {
        return name
            .replace(/\.[^.]+$/, '')
            .replace(/[<>:"/\\|?*]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim() || 'artifact';
    }

    private parseConfigSafe(raw: string | null | undefined): Record<string, unknown> {
        if (!raw) return {};
        try {
            const parsed = JSON.parse(raw) as unknown;
            return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
        } catch {
            return {};
        }
    }
}
