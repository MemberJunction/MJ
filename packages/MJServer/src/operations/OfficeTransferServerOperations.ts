import {
    BaseRemotableOperation,
    type IMetadataProvider,
    RemoteOperationError,
    type RemoteOpServerContext,
    type UserInfo,
} from '@memberjunction/core';
import {
    ARTIFACT_EXPORT_DOCUMENT_KEY,
    ARTIFACT_IMPORT_DOCUMENT_KEY,
    ArtifactExportDocumentOperation,
    ArtifactImportDocumentOperation,
    LIBRARY_EXPORT_COLLECTION_KEY,
    LIBRARY_IMPORT_FOLDER_KEY,
    LibraryExportCollectionOperation,
    LibraryImportFolderOperation,
    type ArtifactExportDocumentInput,
    type ArtifactExportDocumentOutput,
    type ArtifactImportDocumentInput,
    type ArtifactImportDocumentOutput,
    type LibraryExportCollectionInput,
    type LibraryExportCollectionOutput,
    type LibraryImportFolderInput,
    type LibraryImportFolderOutput,
} from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { DiagramTransferEngine } from './diagram-transfer.js';
import { LibraryTransferEngine } from './LibraryTransferEngine.js';
import { OfficeArchiveRoundTripEngine } from './OfficeArchiveRoundTripEngine.js';

function assertNonScopeLimitedPrincipal(user: UserInfo, opKey: string): void {
    if (user.IsMagicLinkAnonymous || user.MagicLinkScope) {
        throw new RemoteOperationError('FORBIDDEN', `Magic Link sessions cannot execute ${opKey}.`);
    }
}

/** Server subclass implementing `Artifact.ImportDocument`. */
@RegisterClass(BaseRemotableOperation, ARTIFACT_IMPORT_DOCUMENT_KEY)
export class ArtifactImportDocumentServerOperation extends ArtifactImportDocumentOperation {
    public override get DisallowMagicLinkScope(): boolean {
        return true;
    }

    protected override async Authorize(input: ArtifactImportDocumentInput, user: UserInfo): Promise<boolean> {
        assertNonScopeLimitedPrincipal(user, ARTIFACT_IMPORT_DOCUMENT_KEY);
        if (!input?.FileName?.trim() || !input?.Base64Bytes?.trim()) {
            throw new RemoteOperationError('INVALID_INPUT', 'FileName and Base64Bytes are required.');
        }
        return true;
    }

    protected override async InternalExecute(
        input: ArtifactImportDocumentInput,
        provider: IMetadataProvider,
        user: UserInfo
    ): Promise<ArtifactImportDocumentOutput> {
        if (DiagramTransferEngine.Instance.CanImportAsDiagram(input.FileName, input.Base64Bytes)) {
            return DiagramTransferEngine.Instance.ImportSingleDiagramArtifact(input, provider, user);
        }
        return OfficeArchiveRoundTripEngine.Instance.ImportSingleArtifact(
            {
                FileName: input.FileName,
                Base64Bytes: input.Base64Bytes,
                MimeType: input.MimeType,
                CollectionID: input.CollectionID,
                ExistingArtifactID: input.ExistingArtifactID,
                Title: input.Title,
                VersionComment: input.VersionComment,
                ImportCommentsAndSuggestions: input.ImportCommentsAndSuggestions,
                PreserveSourceArchive: input.PreserveSourceArchive,
            },
            provider,
            user
        );
    }
}

/** Server subclass implementing `Artifact.ExportDocument`. */
@RegisterClass(BaseRemotableOperation, ARTIFACT_EXPORT_DOCUMENT_KEY)
export class ArtifactExportDocumentServerOperation extends ArtifactExportDocumentOperation {
    public override get DisallowMagicLinkScope(): boolean {
        return true;
    }

    protected override async Authorize(input: ArtifactExportDocumentInput, user: UserInfo): Promise<boolean> {
        assertNonScopeLimitedPrincipal(user, ARTIFACT_EXPORT_DOCUMENT_KEY);
        if (!input?.ArtifactID?.trim()) {
            throw new RemoteOperationError('INVALID_INPUT', 'ArtifactID is required.');
        }
        return true;
    }

    protected override async InternalExecute(
        input: ArtifactExportDocumentInput,
        provider: IMetadataProvider,
        user: UserInfo
    ): Promise<ArtifactExportDocumentOutput> {
        if (await DiagramTransferEngine.Instance.CanExportAsDiagram(input.ArtifactID, provider, user)) {
            return DiagramTransferEngine.Instance.ExportSingleDiagramArtifact(input, provider, user);
        }
        return OfficeArchiveRoundTripEngine.Instance.ExportSingleArtifact(
            {
                ArtifactID: input.ArtifactID,
                VersionNumber: input.VersionNumber,
                TargetFormat: input.TargetFormat,
                ExportMode: input.ExportMode,
                IncludeComments: input.IncludeComments,
                IncludeSuggestions: input.IncludeSuggestions,
                IncludeHiddenSlides: input.IncludeHiddenSlides,
            },
            provider,
            user
        );
    }
}

/** Server subclass implementing `Library.ExportCollection` (`LongRunning` with live progress). */
@RegisterClass(BaseRemotableOperation, LIBRARY_EXPORT_COLLECTION_KEY)
export class LibraryExportCollectionServerOperation extends LibraryExportCollectionOperation {
    public override get DisallowMagicLinkScope(): boolean {
        return true;
    }

    protected override async Authorize(_input: LibraryExportCollectionInput, user: UserInfo): Promise<boolean> {
        assertNonScopeLimitedPrincipal(user, LIBRARY_EXPORT_COLLECTION_KEY);
        return true;
    }

    protected override async InternalExecute(
        input: LibraryExportCollectionInput,
        provider: IMetadataProvider,
        user: UserInfo,
        context?: RemoteOpServerContext
    ): Promise<LibraryExportCollectionOutput> {
        const emitProgress = (processed: number, total: number, message: string): void => {
            context?.emitProgress?.({
                OperationKey: this.OperationKey,
                Processed: processed,
                Total: total,
                Status: 'Running',
                Message: message,
            });
        };
        return DiagramTransferEngine.Instance.ExportLibraryCollectionWithDiagrams(
            input,
            provider,
            user,
            (officeInput, onProg) => LibraryTransferEngine.Instance.ExportLibraryArchive(officeInput, provider, user, onProg),
            emitProgress,
        );
    }
}

/** Server subclass implementing `Library.ImportFolder` (`LongRunning` with live progress). */
@RegisterClass(BaseRemotableOperation, LIBRARY_IMPORT_FOLDER_KEY)
export class LibraryImportFolderServerOperation extends LibraryImportFolderOperation {
    public override get DisallowMagicLinkScope(): boolean {
        return true;
    }

    protected override async Authorize(input: LibraryImportFolderInput, user: UserInfo): Promise<boolean> {
        assertNonScopeLimitedPrincipal(user, LIBRARY_IMPORT_FOLDER_KEY);
        if (!input?.ZipBase64Bytes && (!input?.Files || input.Files.length === 0)) {
            throw new RemoteOperationError('INVALID_INPUT', 'Either ZipBase64Bytes or a non-empty Files array is required.');
        }
        return true;
    }

    protected override async InternalExecute(
        input: LibraryImportFolderInput,
        provider: IMetadataProvider,
        user: UserInfo,
        context?: RemoteOpServerContext
    ): Promise<LibraryImportFolderOutput> {
        const emitProgress = (processed: number, total: number, message: string): void => {
            context?.emitProgress?.({
                OperationKey: this.OperationKey,
                Processed: processed,
                Total: total,
                Status: 'Running',
                Message: message,
            });
        };
        return DiagramTransferEngine.Instance.ImportLibraryFolderWithDiagrams(
            input,
            provider,
            user,
            (officeInput, onProg) => LibraryTransferEngine.Instance.ImportLibraryFolder(officeInput, provider, user, onProg),
            emitProgress,
        );
    }
}

/** Ensures all 4 Office/ODF & Library Transfer server operations stay registered in ClassFactory. */
export function LoadOfficeTransferOperations(): void {
    void ArtifactImportDocumentServerOperation;
    void ArtifactExportDocumentServerOperation;
    void LibraryExportCollectionServerOperation;
    void LibraryImportFolderServerOperation;
}
