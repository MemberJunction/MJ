import {
    type IMetadataProvider,
    RunView,
    type UserInfo,
} from '@memberjunction/core';
import {
    ArtifactPermissionEngine,
    Base64ToBytesIsomorphic,
    BuildSafeZipArchive,
    BytesToBase64Isomorphic,
    EncodeUtf8,
    ExtractSafeZipArchive,
    MJCollectionEntity,
    NormalizeSafeArchivePath,
    SanitizeArchiveSegmentName,
    type OfficeExportMode,
    type OfficeFileFormat,
    type OfficeZipEntry,
} from '@memberjunction/core-entities';
import { BaseSingleton, EscapeSQLString, IsValidUUID, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { OfficeArchiveRoundTripEngine } from './OfficeArchiveRoundTripEngine.js';

const DEFAULT_ENVIRONMENT_ID = 'F51358F3-9447-4176-B313-BF8025FD8D09';
const MANIFEST_FILE_NAME = '.mj-library-manifest.json';

/** Progress callback emitted after each processed artifact/file during bulk Library transfer. */
export type LibraryTransferProgressFn = (processed: number, total: number, message: string) => void;

/** Request payload for exporting a Library/Collection tree into a single ZIP archive. */
export interface LibraryExportRequest {
    CollectionID?: string | null;
    IncludeSubcollections?: boolean | null;
    ArtifactIDs?: string[] | null;
    TargetFormats?: {
        Doc?: 'docx' | 'odt' | 'md' | null;
        Sheet?: 'xlsx' | 'ods' | 'csv' | null;
        Slide?: 'pptx' | 'odp' | null;
    } | null;
    ExportMode?: OfficeExportMode | null;
    IncludeManifest?: boolean | null;
}

/** Result payload for bulk Library/Collection ZIP export. */
export interface LibraryExportResult {
    FileName: string;
    MimeType: string;
    ZipBase64Bytes: string;
    SizeBytes: number;
    ExportedCount: number;
    LosslessPatchedCount: number;
    SkippedUnauthorizedCount: number;
    FailedCount: number;
    CollectionsIncludedCount: number;
    Items: Array<{
        ArtifactID: string;
        Name: string;
        ArchivePath: string;
        Format: OfficeFileFormat;
        VersionNumber: number;
        UsedLosslessPatch: boolean;
        SizeBytes: number;
        CommentsCount: number;
        TrackedChangesCount: number;
    }>;
    Warnings: string[];
}

/** Request payload for importing a nested folder or ZIP archive into MJ Collections. */
export interface LibraryImportRequest {
    TargetCollectionID?: string | null;
    Files?: Array<{
        RelativePath: string;
        FileName: string;
        Base64Bytes: string;
        MimeType?: string | null;
    }> | null;
    ZipBase64Bytes?: string | null;
    ConflictPolicy: 'Skip' | 'NewVersion' | 'Rename';
    ImportCommentsAndSuggestions?: boolean | null;
    PreserveSourceArchive?: boolean | null;
}

/** Result payload for bulk folder/ZIP import. */
export interface LibraryImportResult {
    TotalFiles: number;
    ImportedCount: number;
    UpdatedVersionCount: number;
    SkippedCount: number;
    FailedCount: number;
    CollectionsCreated: number;
    CollectionsReused: number;
    Results: Array<{
        RelativePath: string;
        FileName: string;
        Status: 'Imported' | 'UpdatedVersion' | 'Renamed' | 'Skipped' | 'Failed';
        ArtifactID?: string | null;
        ArtifactVersionID?: string | null;
        CollectionID?: string | null;
        DetectedFormat?: OfficeFileFormat | null;
        ImportedCommentsCount: number;
        ImportedSuggestionsCount: number;
        PreservedPartsCount: number;
        Message?: string | null;
    }>;
    FidelitySummary: string;
}

interface CollectionRow {
    ID: string;
    Name: string;
    ParentID: string | null;
}

/**
 * Bulk Library & Collection folder transfer engine orchestrating recursive cycle-safe
 * `MJ: Collections` traversal, per-artifact `ArtifactPermissionEngine` enforcement,
 * duplicate-safe ZIP pathing, `.mj-library-manifest.json` generation, and conflict-aware
 * recursive folder import (`Skip` | `NewVersion` | `Rename`).
 */
export class LibraryTransferEngine extends BaseSingleton<LibraryTransferEngine> {
    public constructor() {
        super();
    }

    public static get Instance(): LibraryTransferEngine {
        return LibraryTransferEngine.getInstance<LibraryTransferEngine>();
    }

    public async ExportLibraryArchive(
        request: LibraryExportRequest,
        provider: IMetadataProvider,
        user: UserInfo,
        onProgress?: LibraryTransferProgressFn
    ): Promise<LibraryExportResult> {
        const rv = RunView.FromMetadataProvider(provider);
        const includeSubs = request.IncludeSubcollections !== false;
        const warnings: string[] = [];

        const collectionRows = await this.loadAllReadableCollections(rv, user);
        const collectionsById = new UUIDMap<CollectionRow>();
        for (const c of collectionRows) collectionsById.Set(c.ID, c);

        const targetArtifacts = await this.collectArtifactsForExport(request, collectionRows, includeSubs, rv, user);
        const total = targetArtifacts.length;
        const zipEntries: OfficeZipEntry[] = [];
        const usedPaths = new Set<string>();
        const items: LibraryExportResult['Items'] = [];
        const includedCollectionIds = new UUIDSet();

        let losslessCount = 0;
        let skippedUnauthorized = 0;
        let failedCount = 0;

        for (let i = 0; i < targetArtifacts.length; i++) {
            const target = targetArtifacts[i];
            const perms = await ArtifactPermissionEngine.Instance.ResolvePermissions(provider, target.ArtifactID, user);
            if (!perms.CanRead) {
                skippedUnauthorized++;
                warnings.push(`Skipped unauthorized artifact '${target.ArtifactID}'.`);
                onProgress?.(i + 1, total, `Skipped unauthorized item (${i + 1}/${total})`);
                continue;
            }
            try {
                const desiredFormat = this.pickFormatForType(target.ArtifactType, request.TargetFormats ?? null);
                const exported = await OfficeArchiveRoundTripEngine.Instance.ExportSingleArtifact(
                    {
                        ArtifactID: target.ArtifactID,
                        TargetFormat: desiredFormat,
                        ExportMode: request.ExportMode ?? 'clean',
                    },
                    provider,
                    user
                );
                const folderPath = target.FolderSegments.map((s) => SanitizeArchiveSegmentName(s)).join('/');
                const rawPath = folderPath ? `${folderPath}/${exported.FileName}` : exported.FileName;
                const archivePath = this.deduplicatePath(NormalizeSafeArchivePath(rawPath), usedPaths);
                if (target.CollectionID) {
                    includedCollectionIds.Add(target.CollectionID);
                }

                zipEntries.push({
                    Name: archivePath,
                    Data: Base64ToBytesIsomorphic(exported.Base64Bytes),
                });
                if (exported.UsedLosslessPatch) losslessCount++;
                items.push({
                    ArtifactID: exported.ArtifactID,
                    Name: target.Name,
                    ArchivePath: archivePath,
                    Format: exported.Format,
                    VersionNumber: exported.VersionNumber,
                    UsedLosslessPatch: exported.UsedLosslessPatch,
                    SizeBytes: exported.SizeBytes,
                    CommentsCount: exported.FidelityReport.CommentsCount,
                    TrackedChangesCount: exported.FidelityReport.TrackedChangesCount,
                });
                onProgress?.(i + 1, total, `Exported ${archivePath} (${i + 1}/${total})`);
            } catch (err) {
                failedCount++;
                warnings.push(`Failed to export '${target.Name}': ${err instanceof Error ? err.message : String(err)}`);
                onProgress?.(i + 1, total, `Failed ${target.Name} (${i + 1}/${total})`);
            }
        }

        if (request.IncludeManifest !== false) {
            const manifest = {
                Version: '1.0',
                ExportedAt: new Date().toISOString(),
                ExportedByUserID: user.ID,
                ExportMode: request.ExportMode ?? 'clean',
                CollectionID: request.CollectionID ?? null,
                ItemCount: items.length,
                Items: items,
            };
            zipEntries.unshift({
                Name: MANIFEST_FILE_NAME,
                Data: EncodeUtf8(JSON.stringify(manifest, null, 2)),
            });
        }

        const rootName = request.CollectionID && collectionsById.Has(request.CollectionID)
            ? SanitizeArchiveSegmentName(collectionsById.Get(request.CollectionID)!.Name)
            : 'MJ-Library-Export';
        const zipBytes = BuildSafeZipArchive(zipEntries);

        return {
            FileName: `${rootName}.zip`,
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

    public async ImportLibraryFolder(
        request: LibraryImportRequest,
        provider: IMetadataProvider,
        user: UserInfo,
        onProgress?: LibraryTransferProgressFn
    ): Promise<LibraryImportResult> {
        const incomingFiles = this.collectIncomingFiles(request);
        const total = incomingFiles.length;
        const folderCache = new Map<string, string>();
        let collectionsCreated = 0;
        let collectionsReused = 0;
        let importedCount = 0;
        let updatedVersionCount = 0;
        let skippedCount = 0;
        let failedCount = 0;
        let totalComments = 0;
        let totalSuggestions = 0;
        const results: LibraryImportResult['Results'] = [];

        const sortedFiles = [...incomingFiles].sort((a, b) => a.RelativePath.localeCompare(b.RelativePath));

        for (let i = 0; i < sortedFiles.length; i++) {
            const file = sortedFiles[i];
            if (file.FileName === MANIFEST_FILE_NAME || file.FileName.startsWith('.')) {
                skippedCount++;
                results.push({
                    RelativePath: file.RelativePath,
                    FileName: file.FileName,
                    Status: 'Skipped',
                    ImportedCommentsCount: 0,
                    ImportedSuggestionsCount: 0,
                    PreservedPartsCount: 0,
                    Message: 'Metadata/hidden file skipped.',
                });
                continue;
            }

            try {
                const safeRel = NormalizeSafeArchivePath(file.RelativePath);
                const segments = safeRel.split('/');
                const folderSegments = segments.slice(0, -1);
                const leafFileName = segments[segments.length - 1];

                let destCollectionId = request.TargetCollectionID ?? null;
                if (folderSegments.length > 0) {
                    const ensured = await this.ensureNestedCollections(
                        folderSegments,
                        destCollectionId,
                        folderCache,
                        provider,
                        user
                    );
                    destCollectionId = ensured.CollectionID;
                    collectionsCreated += ensured.Created;
                    collectionsReused += ensured.Reused;
                }

                const baseTitle = leafFileName.replace(/\.[^.]+$/, '');
                const conflict = await this.findExistingArtifactByName(baseTitle, destCollectionId, provider, user);
                let existingArtifactId: string | null = null;
                let finalTitle = baseTitle;
                let outcomeStatus: 'Imported' | 'UpdatedVersion' | 'Renamed' = 'Imported';

                if (conflict) {
                    if (request.ConflictPolicy === 'Skip') {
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
                        onProgress?.(i + 1, total, `Skipped ${safeRel} (${i + 1}/${total})`);
                        continue;
                    }
                    if (request.ConflictPolicy === 'NewVersion') {
                        existingArtifactId = conflict.ID;
                        outcomeStatus = 'UpdatedVersion';
                    } else {
                        finalTitle = `${baseTitle} (${Date.now().toString().slice(-4)})`;
                        outcomeStatus = 'Renamed';
                    }
                }

                const imported = await OfficeArchiveRoundTripEngine.Instance.ImportSingleArtifact(
                    {
                        FileName: leafFileName,
                        Base64Bytes: file.Base64Bytes,
                        MimeType: file.MimeType,
                        CollectionID: destCollectionId,
                        ExistingArtifactID: existingArtifactId,
                        Title: finalTitle,
                        ImportCommentsAndSuggestions: request.ImportCommentsAndSuggestions !== false,
                        PreserveSourceArchive: request.PreserveSourceArchive !== false,
                    },
                    provider,
                    user
                );

                if (outcomeStatus === 'UpdatedVersion') {
                    updatedVersionCount++;
                } else {
                    importedCount++;
                }
                totalComments += imported.ImportedCommentsCount;
                totalSuggestions += imported.ImportedSuggestionsCount;

                results.push({
                    RelativePath: safeRel,
                    FileName: leafFileName,
                    Status: outcomeStatus,
                    ArtifactID: imported.ArtifactID,
                    ArtifactVersionID: imported.ArtifactVersionID,
                    CollectionID: destCollectionId,
                    DetectedFormat: imported.DetectedFormat,
                    ImportedCommentsCount: imported.ImportedCommentsCount,
                    ImportedSuggestionsCount: imported.ImportedSuggestionsCount,
                    PreservedPartsCount: imported.FidelityReport.PreservedPassThroughParts.length,
                    Message: imported.FidelityReport.SummaryText,
                });
                onProgress?.(i + 1, total, `Imported ${safeRel} (${i + 1}/${total})`);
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
                onProgress?.(i + 1, total, `Failed ${file.FileName} (${i + 1}/${total})`);
            }
        }

        return {
            TotalFiles: total,
            ImportedCount: importedCount,
            UpdatedVersionCount: updatedVersionCount,
            SkippedCount: skippedCount,
            FailedCount: failedCount,
            CollectionsCreated: collectionsCreated,
            CollectionsReused: collectionsReused,
            Results: results,
            FidelitySummary: `Processed ${total} file(s): ${importedCount} imported, ${updatedVersionCount} updated, ${skippedCount} skipped, ${failedCount} failed; ${collectionsCreated} folder(s) created, ${totalComments} comments and ${totalSuggestions} tracked changes restored.`,
        };
    }

    private collectIncomingFiles(request: LibraryImportRequest): Array<{
        RelativePath: string;
        FileName: string;
        Base64Bytes: string;
        MimeType?: string | null;
    }> {
        if (request.ZipBase64Bytes) {
            const zipBytes = Base64ToBytesIsomorphic(request.ZipBase64Bytes);
            const entries = ExtractSafeZipArchive(zipBytes);
            const out: Array<{ RelativePath: string; FileName: string; Base64Bytes: string }> = [];
            for (const [path, data] of entries.entries()) {
                const fileName = path.split('/').pop() ?? path;
                out.push({ RelativePath: path, FileName: fileName, Base64Bytes: BytesToBase64Isomorphic(data) });
            }
            return out;
        }
        return (request.Files ?? []).map((f) => ({
            RelativePath: f.RelativePath || f.FileName,
            FileName: f.FileName,
            Base64Bytes: f.Base64Bytes,
            MimeType: f.MimeType,
        }));
    }

    private async ensureNestedCollections(
        folderSegments: string[],
        rootParentId: string | null,
        cache: Map<string, string>,
        provider: IMetadataProvider,
        user: UserInfo
    ): Promise<{ CollectionID: string; Created: number; Reused: number }> {
        let parentId = rootParentId;
        let pathKey = parentId ? `root:${parentId}` : 'root';
        let created = 0;
        let reused = 0;

        for (const rawSeg of folderSegments) {
            const segName = SanitizeArchiveSegmentName(rawSeg);
            pathKey = `${pathKey}/${segName.toLowerCase()}`;
            const cached = cache.get(pathKey);
            if (cached) {
                parentId = cached;
                continue;
            }
            const existing = await this.findCollectionByName(segName, parentId, provider, user);
            if (existing) {
                cache.set(pathKey, existing.ID);
                parentId = existing.ID;
                reused++;
                continue;
            }
            const col = await provider.GetEntityObject<MJCollectionEntity>('MJ: Collections', user);
            col.NewRecord();
            col.EnvironmentID = DEFAULT_ENVIRONMENT_ID;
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

    private async findCollectionByName(
        name: string,
        parentId: string | null,
        provider: IMetadataProvider,
        user: UserInfo
    ): Promise<{ ID: string } | null> {
        const rv = RunView.FromMetadataProvider(provider);
        const parentFilter = parentId ? `ParentID = '${EscapeSQLString(parentId)}'` : 'ParentID IS NULL';
        const res = await rv.RunView<{ ID: string }>({
            EntityName: 'MJ: Collections',
            ExtraFilter: `${parentFilter} AND Name = '${EscapeSQLString(name)}'`,
            Fields: ['ID'],
            MaxRows: 1,
            ResultType: 'simple',
        }, user);
        return res.Success && res.Results.length > 0 ? res.Results[0] : null;
    }

    private async findExistingArtifactByName(
        name: string,
        collectionId: string | null,
        provider: IMetadataProvider,
        user: UserInfo
    ): Promise<{ ID: string } | null> {
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<{ ID: string }>({
            EntityName: 'MJ: Artifacts',
            ExtraFilter: `Name = '${EscapeSQLString(name)}'`,
            Fields: ['ID'],
            MaxRows: 10,
            ResultType: 'simple',
        }, user);
        if (!res.Success || res.Results.length === 0) return null;
        if (!collectionId) return res.Results[0];
        const linkRes = await rv.RunView<{ ArtifactVersionID: string }>({
            EntityName: 'MJ: Collection Artifacts',
            ExtraFilter: `CollectionID = '${EscapeSQLString(collectionId)}'`,
            Fields: ['ArtifactVersionID'],
            ResultType: 'simple',
        }, user);
        if (!linkRes.Success || linkRes.Results.length === 0) return null;
        const verIds = linkRes.Results.map((l) => `'${EscapeSQLString(l.ArtifactVersionID)}'`).join(',');
        const verRes = await rv.RunView<{ ArtifactID: string }>({
            EntityName: 'MJ: Artifact Versions',
            ExtraFilter: `ID IN (${verIds})`,
            Fields: ['ArtifactID'],
            ResultType: 'simple',
        }, user);
        const inCol = new UUIDSet(verRes.Results.map((v) => v.ArtifactID));
        return res.Results.find((a) => inCol.Has(a.ID)) ?? null;
    }

    private async loadAllReadableCollections(rv: RunView, user: UserInfo): Promise<CollectionRow[]> {
        const res = await rv.RunView<CollectionRow>({
            EntityName: 'MJ: Collections',
            Fields: ['ID', 'Name', 'ParentID'],
            ResultType: 'simple',
        }, user);
        return res.Success ? res.Results : [];
    }

    private async collectArtifactsForExport(
        request: LibraryExportRequest,
        collections: CollectionRow[],
        includeSubs: boolean,
        rv: RunView,
        user: UserInfo
    ): Promise<Array<{ ArtifactID: string; Name: string; ArtifactType: string; CollectionID: string | null; FolderSegments: string[] }>> {
        if (request.ArtifactIDs && request.ArtifactIDs.length > 0) {
            const validIds = request.ArtifactIDs.filter((id) => IsValidUUID(id));
            if (validIds.length === 0) return [];
            const idList = validIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
            const res = await rv.RunView<{ ID: string; Name: string; Type: string }>({
                EntityName: 'MJ: Artifacts',
                ExtraFilter: `ID IN (${idList})`,
                Fields: ['ID', 'Name', 'Type'],
                ResultType: 'simple',
            }, user);
            return (res.Results ?? []).map((a) => ({
                ArtifactID: a.ID,
                Name: a.Name,
                ArtifactType: a.Type,
                CollectionID: null,
                FolderSegments: [],
            }));
        }

        const folderPathByColId = this.buildCollectionPaths(collections, request.CollectionID ?? null, includeSubs);
        if (request.CollectionID && folderPathByColId.Size === 0) {
            return [];
        }

        const colFilter =
            request.CollectionID && folderPathByColId.Size > 0
                ? `CollectionID IN (${Array.from(folderPathByColId.Keys())
                      .map((id) => `'${EscapeSQLString(id)}'`)
                      .join(',')})`
                : undefined;

        const linksRes = await rv.RunView<{ CollectionID: string; ArtifactVersionID: string }>({
            EntityName: 'MJ: Collection Artifacts',
            ExtraFilter: colFilter,
            Fields: ['CollectionID', 'ArtifactVersionID'],
            ResultType: 'simple',
        }, user);

        const seenArtifacts = new UUIDSet();
        const targets: Array<{ ArtifactID: string; Name: string; ArtifactType: string; CollectionID: string | null; FolderSegments: string[] }> = [];

        if (linksRes.Success && linksRes.Results.length > 0) {
            const verIds = Array.from(new UUIDSet(linksRes.Results.map((l) => l.ArtifactVersionID)));
            const verRes = await rv.RunView<{ ID: string; ArtifactID: string }>({
                EntityName: 'MJ: Artifact Versions',
                ExtraFilter: `ID IN (${verIds.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
                Fields: ['ID', 'ArtifactID'],
                ResultType: 'simple',
            }, user);
            const artIdByVerId = new UUIDMap<string>();
            for (const v of verRes.Results ?? []) artIdByVerId.Set(v.ID, v.ArtifactID);

            const artIds = Array.from(new UUIDSet(Array.from(artIdByVerId.Values())));
            if (artIds.length > 0) {
                const artRes = await rv.RunView<{ ID: string; Name: string; Type: string }>({
                    EntityName: 'MJ: Artifacts',
                    ExtraFilter: `ID IN (${artIds.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
                    Fields: ['ID', 'Name', 'Type'],
                    ResultType: 'simple',
                }, user);
                const artById = new UUIDMap<{ ID: string; Name: string; Type: string }>();
                for (const a of artRes.Results ?? []) artById.Set(a.ID, a);

                for (const link of linksRes.Results) {
                    const artId = artIdByVerId.Get(link.ArtifactVersionID);
                    if (!artId || seenArtifacts.Has(artId)) continue;
                    const art = artById.Get(artId);
                    if (!art) continue;
                    seenArtifacts.Add(artId);
                    targets.push({
                        ArtifactID: art.ID,
                        Name: art.Name,
                        ArtifactType: art.Type,
                        CollectionID: link.CollectionID,
                        FolderSegments: folderPathByColId.Get(link.CollectionID) ?? [],
                    });
                }
            }
        }

        // If exporting entire library (no CollectionID), also include uncollected artifacts at archive root
        if (!request.CollectionID) {
            const allArts = await rv.RunView<{ ID: string; Name: string; Type: string }>({
                EntityName: 'MJ: Artifacts',
                Fields: ['ID', 'Name', 'Type'],
                ResultType: 'simple',
            }, user);
            for (const art of allArts.Results ?? []) {
                if (seenArtifacts.Has(art.ID)) continue;
                seenArtifacts.Add(art.ID);
                targets.push({
                    ArtifactID: art.ID,
                    Name: art.Name,
                    ArtifactType: art.Type,
                    CollectionID: null,
                    FolderSegments: [],
                });
            }
        }

        return targets;
    }

    private buildCollectionPaths(
        collections: CollectionRow[],
        rootCollectionId: string | null,
        includeSubs: boolean
    ): UUIDMap<string[]> {
        const byId = new UUIDMap<CollectionRow>();
        for (const c of collections) byId.Set(c.ID, c);
        const result = new UUIDMap<string[]>();

        const computeAncestry = (col: CollectionRow): string[] | null => {
            const segments: string[] = [];
            const visited = new UUIDSet();
            let curr: CollectionRow | undefined = col;
            while (curr) {
                if (visited.Has(curr.ID)) return null; // cycle guard
                visited.Add(curr.ID);
                segments.unshift(curr.Name);
                if (rootCollectionId && UUIDsEqual(curr.ID, rootCollectionId)) {
                    return segments;
                }
                curr = curr.ParentID ? byId.Get(curr.ParentID) : undefined;
            }
            return rootCollectionId ? null : segments;
        };

        for (const c of collections) {
            const path = computeAncestry(c);
            if (!path) continue;
            if (!includeSubs && rootCollectionId && path.length > 1) continue;
            result.Set(c.ID, path);
        }
        return result;
    }

    private pickFormatForType(
        typeName: string,
        targetFormats: LibraryExportRequest['TargetFormats']
    ): OfficeFileFormat | null {
        if (!targetFormats) return null;
        if (typeName === 'Excel Spreadsheet') return targetFormats.Sheet ?? null;
        if (typeName === 'Presentation') return targetFormats.Slide ?? null;
        return targetFormats.Doc ?? null;
    }

    private deduplicatePath(candidate: string, used: Set<string>): string {
        const lower = candidate.toLowerCase();
        if (!used.has(lower)) {
            used.add(lower);
            return candidate;
        }
        const dotIdx = candidate.lastIndexOf('.');
        const stem = dotIdx > 0 ? candidate.slice(0, dotIdx) : candidate;
        const ext = dotIdx > 0 ? candidate.slice(dotIdx) : '';
        let n = 2;
        while (used.has(`${stem} (${n})${ext}`.toLowerCase())) {
            n++;
        }
        const unique = `${stem} (${n})${ext}`;
        used.add(unique.toLowerCase());
        return unique;
    }
}
