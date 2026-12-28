/**
 * @fileoverview Shared file storage helper for MemberJunction Video Studio Engine.
 *
 * Supports:
 * - Bounded in-process ephemeral file storage (`inline:<uuid>`) when no persistent
 *   `FileStorageAccount` resolves during a run.
 * - Direct MJ Storage uploads (`StoreFile`) and reads (`ReadStoredFile`, `ReadStoredFileWithType`).
 * - Idempotent file-to-record linking (`LinkStoredFileToEntityRecord`) via
 *   `MJ: File Entity Record Links` to attach primary media and sidecars (posters, captions,
 *   waveform peaks, masks) to `MJ: Artifacts` or `MJ: Artifact Renditions`.
 * - Trusted system-user upload + record-link elevation (`UseTrustedSystemUpload`) strictly
 *   after caller authorization on the owning record and storage account, allowing `UI`-only
 *   users (who lack direct `CanCreate` on `MJ: Files` / `MJ: File Entity Record Links`) to
 *   persist >2 MiB media without hitting inline base64 limits.
 *
 * @module @memberjunction/video-studio
 */

import { randomUUID } from 'node:crypto';
import {
    CompositeKey,
    EntityInfo,
    EntityPermissionType,
    IMetadataProvider,
    IRunViewProvider,
    LogError,
    Metadata,
    RunView,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    ArtifactPermissionEngine,
    MJArtifactRenditionEntity,
    MJFileEntity,
    MJFileEntityRecordLinkEntity,
} from '@memberjunction/core-entities';
import {
    CheckRestrictedFileIdReuseForEntityRecordLink,
    SetFileEntityRecordLinkActingUser,
} from '@memberjunction/core-entities-server/restricted-rendition-guard';
import { EscapeSQLString, IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import {
    FileStorageEngine,
    StorageAccessEvaluator,
    StorageFileLocation,
    UploadFileResult,
} from '@memberjunction/storage';

/**
 * Prefix applied to ephemeral in-process file identifiers minted when no
 * `FileStorageAccount` resolves during a run (Plan §11.2, §14).
 */
export const INLINE_EPHEMERAL_FILE_PREFIX = 'inline:' as const;

const MAX_EPHEMERAL_FILES = 256;

/** Entities that may never be targeted as arbitrary record-link owners. */
const BLOCKED_RECORD_LINK_ENTITY_NAMES = new Set<string>([
    'mj: files',
    'mj: file entity record links',
]);

/**
 * Metadata and content stored in the bounded in-process ephemeral file store.
 */
export interface EphemeralFileEntry {
    /** Raw file content bytes. */
    Bytes: Buffer;
    /** Optional MIME type recorded when the file was stored. */
    ContentType?: string;
    /** Optional file name recorded when the file was stored. */
    FileName?: string;
}

const ephemeralFiles = new Map<string, EphemeralFileEntry>();

/**
 * Returns `true` when `fileId` is a valid in-process ephemeral file identifier (`inline:<uuid>`).
 */
export function IsEphemeralFileID(fileId: unknown): fileId is string {
    if (typeof fileId !== 'string') {
        return false;
    }
    const trimmed = fileId.trim();
    if (!trimmed.startsWith(INLINE_EPHEMERAL_FILE_PREFIX)) {
        return false;
    }
    const uuidPart = trimmed.slice(INLINE_EPHEMERAL_FILE_PREFIX.length);
    return IsValidUUID(uuidPart);
}

/**
 * Stores a file buffer in the bounded in-process ephemeral store when no persistent
 * `FileStorageAccount` resolves, returning an `inline:<uuid>` identifier that can be
 * read by downstream stages (`Render`, `Critic`) within the same process.
 */
export function StoreEphemeralFile(
    content: Buffer,
    contentType?: string,
    fileName?: string,
): string {
    if (ephemeralFiles.size >= MAX_EPHEMERAL_FILES) {
        const oldestKey = ephemeralFiles.keys().next().value;
        if (oldestKey !== undefined) {
            ephemeralFiles.delete(oldestKey);
        }
    }
    const id = `${INLINE_EPHEMERAL_FILE_PREFIX}${randomUUID()}`;
    const trimmedType = typeof contentType === 'string' && contentType.trim().length > 0
        ? contentType.trim()
        : undefined;
    const trimmedName = typeof fileName === 'string' && fileName.trim().length > 0
        ? fileName.trim()
        : undefined;
    ephemeralFiles.set(id, {
        Bytes: Buffer.from(content),
        ...(trimmedType ? { ContentType: trimmedType } : {}),
        ...(trimmedName ? { FileName: trimmedName } : {}),
    });
    return id;
}

/**
 * Returns the optional `ContentType` and `FileName` for an in-process ephemeral file if still in memory.
 */
export function GetEphemeralFileMetadata(
    fileId: string,
): { ContentType?: string; FileName?: string } | undefined {
    const entry = ephemeralFiles.get(fileId.trim());
    if (!entry) {
        return undefined;
    }
    return {
        ...(entry.ContentType ? { ContentType: entry.ContentType } : {}),
        ...(entry.FileName ? { FileName: entry.FileName } : {}),
    };
}

/**
 * Input parameters for {@link LinkStoredFileToEntityRecord}.
 */
export interface LinkStoredFileToEntityRecordInput {
    /** The `MJ: Files` UUID to link. */
    FileID: string;
    /** Canonical owning entity name (e.g., `'MJ: Artifacts'` or `'MJ: Artifact Renditions'`). */
    EntityName: string;
    /** Primary key (or compact URL segment) of the owning record. */
    RecordID: string;
    /** Calling user whose authorization on the owning record is verified prior to linking. */
    ContextUser: UserInfo;
    /** Optional metadata provider override for multi-provider environments. */
    Provider?: IMetadataProvider;
    /**
     * When `true`, performs the `MJ: File Entity Record Links` lookup and insert under the MJ
     * system user strictly after caller authorization succeeds on `(EntityName, RecordID)`.
     * Enables `UI`-only users (who lack direct `CanCreate` on `MJ: File Entity Record Links`)
     * to bind stored media and sidecars to records they are authorized to edit.
     */
    UseTrustedSystemUser?: boolean;
}

/**
 * Input parameters for {@link StoreFile}.
 */
export interface StoreFileInput {
    /** Raw file bytes to upload. */
    Content: Buffer;
    /** Target file name (e.g., `narration-line-1.mp3` or `captions.vtt`). */
    FileName: string;
    /** MIME type of the uploaded content (e.g., `audio/mpeg` or `text/vtt`). */
    MimeType: string;
    /** Optional provenance or human-readable description stored on the `MJ: Files` row. */
    Description?: string;
    /** Server-side user context governing storage access and entity authorization. */
    ContextUser: UserInfo;
    /** Optional `MJ: File Storage Accounts` ID to target; falls back to the engine's default account. */
    StorageAccountID?: string;
    /** Optional metadata provider override for multi-provider environments. */
    Provider?: IMetadataProvider;
    /**
     * Optional owning entity name (e.g., `'MJ: Artifacts'` or `'MJ: Artifact Renditions'`)
     * to link the uploaded `MJ: Files` row to via `MJ: File Entity Record Links`.
     * Required when `UseTrustedSystemUpload` is `true`.
     */
    OwningEntityName?: string;
    /**
     * Primary key (or compact URL segment) of the owning record identified by `OwningEntityName`.
     * Required when `UseTrustedSystemUpload` is `true`.
     */
    OwningRecordID?: string;
    /**
     * When `true`, verifies `ContextUser` authorization on `(OwningEntityName, OwningRecordID)`
     * and storage-account `Write` access, then uploads the file and creates the
     * `MJ: File Entity Record Links` row under the MJ system user. Allows `UI`-only users
     * to store >2 MiB media in MJ Storage without falling back to inline base64.
     */
    UseTrustedSystemUpload?: boolean;
}

function resolveProvider(provider?: IMetadataProvider): IMetadataProvider {
    return provider ?? Metadata.Provider;
}

function resolveOwningEntityAndKey(
    entityName: string,
    recordId: string,
    provider: IMetadataProvider,
): { EntityInfo: EntityInfo; RecordKey: string } {
    const trimmedName = entityName.trim();
    if (!trimmedName) {
        throw new Error('Owning EntityName is required.');
    }
    if (BLOCKED_RECORD_LINK_ENTITY_NAMES.has(trimmedName.toLowerCase())) {
        throw new Error(`Entity '${trimmedName}' cannot be targeted as a file record-link owner.`);
    }
    const entityInfo = provider.EntityByName(trimmedName);
    if (!entityInfo) {
        throw new Error(`Owning entity not found in metadata: '${trimmedName}'.`);
    }
    const trimmedRecordId = recordId.trim();
    if (!trimmedRecordId) {
        throw new Error(`Owning RecordID is required for entity '${entityInfo.Name}'.`);
    }
    const parsedKey = CompositeKey.FromURLSegment(entityInfo, trimmedRecordId);
    if (!parsedKey || parsedKey.KeyValuePairs.length === 0) {
        throw new Error(`Invalid RecordID '${recordId}' for entity '${entityInfo.Name}'.`);
    }
    return {
        EntityInfo: entityInfo,
        RecordKey: parsedKey.ToCompactURLSegment(),
    };
}

async function assertCallerCanEditArtifact(
    artifactId: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<void> {
    if (!IsValidUUID(artifactId)) {
        throw new Error(`Invalid owning Artifact ID: '${artifactId}'.`);
    }
    const perms = await ArtifactPermissionEngine.Instance.ResolvePermissions(
        provider,
        artifactId,
        contextUser,
    );
    if (!perms.CanEdit) {
        throw new Error(`User does not have edit permission on MJ: Artifacts record '${artifactId}'.`);
    }
}

async function tryResolveEditableArtifactFromVersion(
    versionId: string | null | undefined,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<boolean> {
    if (!versionId || !IsValidUUID(versionId)) {
        return false;
    }
    const rv = RunView.FromMetadataProvider(provider);
    const versionRes = await rv.RunView<{ ID: string; ArtifactID: string }>(
        {
            EntityName: 'MJ: Artifact Versions',
            ExtraFilter: `ID = '${EscapeSQLString(versionId)}'`,
            Fields: ['ID', 'ArtifactID'],
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple',
        },
        contextUser,
    );
    const artifactId = versionRes.Success ? versionRes.Results[0]?.ArtifactID : undefined;
    if (!artifactId || !IsValidUUID(artifactId)) {
        return false;
    }
    const perms = await ArtifactPermissionEngine.Instance.ResolvePermissions(
        provider,
        artifactId,
        contextUser,
    );
    return perms.CanEdit;
}

interface RowFilterRewritingProvider {
    RewriteRowFilterForTargetRelation?: (
        clause: string,
        entityInfo: EntityInfo,
        targetRelationName: string,
        targetSchemaName?: string,
        contextUser?: UserInfo,
    ) => string;
}

function isRowFilterRewritingProvider(
    provider: IMetadataProvider,
): provider is IMetadataProvider & Required<RowFilterRewritingProvider> {
    return (
        'RewriteRowFilterForTargetRelation' in provider &&
        typeof (provider as IMetadataProvider & RowFilterRewritingProvider).RewriteRowFilterForTargetRelation ===
            'function'
    );
}

function resolveEffectiveUpdateFilter(
    entityInfo: EntityInfo,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): string {
    const rawClause = entityInfo
        .GetEffectiveRowFilterWhereClause(contextUser, EntityPermissionType.Update, '')
        .trim();
    if (!rawClause || rawClause === '(1=0)') {
        return rawClause;
    }
    if (isRowFilterRewritingProvider(provider) && entityInfo.BaseView) {
        return provider
            .RewriteRowFilterForTargetRelation(
                rawClause,
                entityInfo,
                entityInfo.BaseView,
                entityInfo.SchemaName,
                contextUser,
            )
            .trim();
    }
    return rawClause;
}

async function assertCallerCanLinkRendition(
    renditionId: string,
    entityInfo: EntityInfo,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<void> {
    if (!IsValidUUID(renditionId)) {
        throw new Error(`Invalid owning Artifact Rendition ID: '${renditionId}'.`);
    }
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<
        Pick<MJArtifactRenditionEntity, 'ID' | 'RequestedByUserID' | 'SourceArtifactVersionID' | 'OutputArtifactVersionID'>
    >(
        {
            EntityName: 'MJ: Artifact Renditions',
            ExtraFilter: `ID = '${EscapeSQLString(renditionId)}'`,
            Fields: ['ID', 'RequestedByUserID', 'SourceArtifactVersionID', 'OutputArtifactVersionID'],
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple',
        },
        contextUser,
    );
    if (!res.Success || res.Results.length === 0) {
        throw new Error(`Caller does not have access to MJ: Artifact Renditions record '${renditionId}'.`);
    }
    const rendition = res.Results[0];
    if (UUIDsEqual(rendition.RequestedByUserID, contextUser.ID)) {
        return;
    }
    if (entityInfo.GetUserPermisions(contextUser).CanUpdate) {
        const updateFilter = resolveEffectiveUpdateFilter(entityInfo, contextUser, provider);
        if (!updateFilter) {
            return;
        }
        if (updateFilter !== '(1=0)') {
            const updateCheck = await rv.RunView<{ ID: string }>(
                {
                    EntityName: 'MJ: Artifact Renditions',
                    ExtraFilter: `(ID = '${EscapeSQLString(renditionId)}') AND (${updateFilter})`,
                    Fields: ['ID'],
                    MaxRows: 1,
                    SkipTotalRowCount: true,
                    ResultType: 'simple',
                },
                contextUser,
            );
            if (updateCheck.Success && updateCheck.Results.length > 0) {
                return;
            }
        }
    }
    if (await tryResolveEditableArtifactFromVersion(rendition.SourceArtifactVersionID, contextUser, provider)) {
        return;
    }
    if (
        rendition.OutputArtifactVersionID &&
        !UUIDsEqual(rendition.OutputArtifactVersionID, rendition.SourceArtifactVersionID) &&
        (await tryResolveEditableArtifactFromVersion(rendition.OutputArtifactVersionID, contextUser, provider))
    ) {
        return;
    }
    throw new Error(`Caller is not authorized to attach files to MJ: Artifact Renditions record '${renditionId}'.`);
}

async function assertCallerCanUpdateGenericRecord(
    entityInfo: EntityInfo,
    recordKey: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<void> {
    const entityPerms = entityInfo.GetUserPermisions(contextUser);
    if (!entityPerms.CanRead || !entityPerms.CanUpdate) {
        throw new Error(`Caller lacks read/update permissions on '${entityInfo.Name}'.`);
    }
    const updateFilter = resolveEffectiveUpdateFilter(entityInfo, contextUser, provider);
    if (updateFilter === '(1=0)') {
        throw new Error(`Caller is denied update access to target record '${recordKey}' on '${entityInfo.Name}'.`);
    }
    const key = CompositeKey.FromURLSegment(entityInfo, recordKey);
    const pkWhereClause = key.ToWhereClause();
    const extraFilter = updateFilter ? `(${pkWhereClause}) AND (${updateFilter})` : pkWhereClause;

    const rv = RunView.FromMetadataProvider(provider);
    const checkRes = await rv.RunView<Record<string, unknown>>(
        {
            EntityName: entityInfo.Name,
            ExtraFilter: extraFilter,
            Fields: entityInfo.PrimaryKeys.map((pk) => pk.Name),
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple',
        },
        contextUser,
    );
    if (!checkRes.Success || checkRes.Results.length === 0) {
        throw new Error(`Caller cannot update target record '${recordKey}' on '${entityInfo.Name}'.`);
    }
}

async function assertCallerAuthorizedForOwningRecord(
    entityInfo: EntityInfo,
    recordKey: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<void> {
    if (!contextUser || !contextUser.ID) {
        throw new Error('A valid ContextUser is required to authorize owning record access.');
    }
    const normalizedName = entityInfo.Name.trim().toLowerCase();
    if (normalizedName === 'mj: artifacts') {
        await assertCallerCanEditArtifact(recordKey, contextUser, provider);
        return;
    }
    if (normalizedName === 'mj: artifact renditions') {
        await assertCallerCanLinkRendition(recordKey, entityInfo, contextUser, provider);
        return;
    }

    await assertCallerCanUpdateGenericRecord(entityInfo, recordKey, contextUser, provider);
}

function assertCallerCanCreateFileRecordLink(
    contextUser: UserInfo,
    provider: IMetadataProvider,
): void {
    const linkEntityInfo = provider.EntityByName('MJ: File Entity Record Links');
    if (!linkEntityInfo) {
        throw new Error("Entity 'MJ: File Entity Record Links' not found in metadata.");
    }
    if (!linkEntityInfo.GetUserPermisions(contextUser).CanCreate) {
        throw new Error("Caller does not have create permission on 'MJ: File Entity Record Links'.");
    }
    const createFilter = linkEntityInfo
        .GetEffectiveRowFilterWhereClause(contextUser, EntityPermissionType.Create, '')
        .trim();
    if (createFilter === '(1=0)') {
        throw new Error("Caller is denied create access on 'MJ: File Entity Record Links'.");
    }
}

async function tryDeleteStorageObjectAsUser(
    accountId: string,
    storagePath: string,
    execUser: UserInfo,
): Promise<boolean> {
    try {
        const driver = await FileStorageEngine.Instance.GetDriver(accountId, execUser);
        return await driver.DeleteObject(storagePath);
    } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        LogError(`VideoStudio StoreFile rollback: failed deleting storage object '${storagePath}': ${msg}`);
        return false;
    }
}

async function tryDeleteFileEntityRecord(
    fileId: string,
    execUser: UserInfo,
    provider: IMetadataProvider,
): Promise<boolean> {
    try {
        const fileEntity = await provider.GetEntityObject<MJFileEntity>('MJ: Files', execUser);
        if (!(await fileEntity.Load(fileId))) {
            return false;
        }
        const deleted = await fileEntity.Delete();
        if (!deleted) {
            LogError(
                `VideoStudio StoreFile rollback: failed deleting MJ: Files row '${fileId}': ${
                    fileEntity.LatestResult?.CompleteMessage ?? 'unknown delete error'
                }`,
            );
            return false;
        }
        return true;
    } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        LogError(`VideoStudio StoreFile rollback: error deleting MJ: Files row '${fileId}': ${msg}`);
        return false;
    }
}

async function cleanupUploadedFileAfterLinkFailure(
    uploadResult: UploadFileResult,
    primaryUser: UserInfo,
    provider: IMetadataProvider,
    fallbackStorageAccountId?: string,
): Promise<void> {
    const accountId =
        uploadResult.Account?.ID ??
        fallbackStorageAccountId ??
        FileStorageEngine.Instance.ResolveStorageAccount()?.account.ID;
    const systemUser = await WellKnownUserSource.Instance.GetSystemUser(provider);
    const hasDistinctSystemUser = Boolean(systemUser && !UUIDsEqual(systemUser.ID, primaryUser.ID));

    if (accountId && uploadResult.StoragePath) {
        const deletedObj = await tryDeleteStorageObjectAsUser(accountId, uploadResult.StoragePath, primaryUser);
        if (!deletedObj && hasDistinctSystemUser && systemUser) {
            const deletedObjAsSystem = await tryDeleteStorageObjectAsUser(
                accountId,
                uploadResult.StoragePath,
                systemUser,
            );
            if (!deletedObjAsSystem) {
                LogError(
                    `VideoStudio StoreFile rollback: storage object '${uploadResult.StoragePath}' (FileID='${uploadResult.FileID}') could not be deleted.`,
                );
            }
        }
    }

    const deletedRow = await tryDeleteFileEntityRecord(uploadResult.FileID, primaryUser, provider);
    if (!deletedRow && hasDistinctSystemUser && systemUser) {
        const deletedRowAsSystem = await tryDeleteFileEntityRecord(uploadResult.FileID, systemUser, provider);
        if (!deletedRowAsSystem) {
            LogError(
                `VideoStudio StoreFile rollback: orphaned MJ: Files row '${uploadResult.FileID}' could not be deleted.`,
            );
        }
    }
}

async function findExistingFileEntityRecordLink(
    fileId: string,
    entityId: string,
    recordKey: string,
    execUser: UserInfo,
    provider: IMetadataProvider,
): Promise<string | undefined> {
    const rv = RunView.FromMetadataProvider(provider);
    const existing = await rv.RunView<{ ID: string }>(
        {
            EntityName: 'MJ: File Entity Record Links',
            ExtraFilter:
                `FileID = '${EscapeSQLString(fileId)}' AND ` +
                `EntityID = '${EscapeSQLString(entityId)}' AND ` +
                `RecordID = '${EscapeSQLString(recordKey)}'`,
            Fields: ['ID'],
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple',
        },
        execUser,
    );
    if (!existing.Success) {
        throw new Error(
            `Failed checking existing MJ: File Entity Record Links for file '${fileId}': ${existing.ErrorMessage ?? 'unknown error'}`,
        );
    }
    return existing.Results[0]?.ID;
}

async function assertCallerCanReadFile(
    fileId: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<void> {
    if (!contextUser || !contextUser.ID) {
        throw new Error('A valid ContextUser is required to verify file read access.');
    }
    const rv = RunView.FromMetadataProvider(provider);
    const fileResult = await rv.RunView<StorageFileLocation>(
        {
            EntityName: 'MJ: Files',
            ExtraFilter: `ID = '${EscapeSQLString(fileId)}'`,
            Fields: ['ProviderID', 'ProviderKey', 'Name'],
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple',
        },
        contextUser,
    );
    if (!fileResult.Success || fileResult.Results.length === 0) {
        throw new Error(
            fileResult.ErrorMessage
                ? `Caller cannot read MJ: Files record '${fileId}': ${fileResult.ErrorMessage}`
                : `Caller does not have read access to MJ: Files record '${fileId}'.`,
        );
    }
    const file = fileResult.Results[0];
    const resolved = await FileStorageEngine.Instance.ResolveFileObject(
        file,
        contextUser,
        'Read',
        provider,
    );
    if (!resolved) {
        throw new Error(
            `Caller read access could not be verified for MJ: Files record '${fileId}' (ProviderID '${file.ProviderID}').`,
        );
    }
}

async function linkFileToEntityRecordInternal(
    input: LinkStoredFileToEntityRecordInput,
    skipCallerFileReadCheck: boolean,
): Promise<string> {
    if (!IsValidUUID(input.FileID)) {
        throw new Error(`Invalid FileID for entity record link: '${input.FileID}'.`);
    }
    const provider = resolveProvider(input.Provider);
    const { EntityInfo: entityInfo, RecordKey: recordKey } = resolveOwningEntityAndKey(
        input.EntityName,
        input.RecordID,
        provider,
    );
    await assertCallerAuthorizedForOwningRecord(entityInfo, recordKey, input.ContextUser, provider);
    if (!skipCallerFileReadCheck) {
        await assertCallerCanReadFile(input.FileID, input.ContextUser, provider);
    }

    if (!WellKnownUserSource.Instance.IsSystemUser(input.ContextUser)) {
        const restrictedCheck = await CheckRestrictedFileIdReuseForEntityRecordLink(provider, {
            FileID: input.FileID,
            TargetEntityID: entityInfo.ID,
            TargetEntityName: entityInfo.Name,
            TargetRecordID: recordKey,
            Actor: input.ContextUser,
            ContextLabel: `linked record '${entityInfo.Name}' (${recordKey})`,
        });
        if (!restrictedCheck.Allowed) {
            throw new Error(
                restrictedCheck.Reason ??
                    `Caller is not entitled to link restricted FileID '${input.FileID}' to ${entityInfo.Name} (${recordKey}).`,
            );
        }
    }

    let execUser = input.ContextUser;
    if (input.UseTrustedSystemUser) {
        const systemUser = await WellKnownUserSource.Instance.GetSystemUser(provider);
        if (!systemUser) {
            throw new Error(
                'Trusted system-user record link creation failed: no MJ system user could be resolved.',
            );
        }
        execUser = systemUser;
    }

    const existingId = await findExistingFileEntityRecordLink(
        input.FileID,
        entityInfo.ID,
        recordKey,
        execUser,
        provider,
    );
    if (existingId) {
        return existingId;
    }

    const link = await provider.GetEntityObject<MJFileEntityRecordLinkEntity>(
        'MJ: File Entity Record Links',
        execUser,
    );
    link.NewRecord();
    link.FileID = input.FileID;
    link.EntityID = entityInfo.ID;
    link.RecordID = recordKey;
    if (input.UseTrustedSystemUser) {
        SetFileEntityRecordLinkActingUser(link, input.ContextUser);
    }

    const saved = await link.Save();
    if (!saved) {
        const detail = link.LatestResult?.CompleteMessage ?? 'unknown save error';
        throw new Error(
            `Failed saving MJ: File Entity Record Links (FileID='${input.FileID}', Entity='${entityInfo.Name}', RecordID='${recordKey}'): ${detail}`,
        );
    }
    return link.ID;
}

/**
 * Links an `MJ: Files` record to an owning entity record (such as `MJ: Artifacts` or
 * `MJ: Artifact Renditions`) by creating (or returning an existing) `MJ: File Entity Record Links`
 * row.
 *
 * Always verifies `ContextUser` authorization on BOTH the owning record AND read access to the
 * target `MJ: Files` record (via `MJ: Files` RLS + `FileStorageEngine.ResolveFileObject(..., 'Read')`)
 * AND enforces restricted-rendition `FileID` reuse governance (via
 * `CheckRestrictedFileIdReuseForEntityRecordLink`) before writing or elevating to the MJ system
 * user, failing closed on any unreadable file or unentitled restricted-file exposure. When
 * `UseTrustedSystemUser` is `true`, persists the link under the MJ system user (still passing the
 * original `ContextUser` to `MJFileEntityRecordLinkEntityServer`, and failing closed if no system
 * user is configured) so `UI`-only users can bind readable media and sidecars without holding
 * direct `CanCreate` on `MJ: File Entity Record Links`.
 *
 * @returns The `MJ: File Entity Record Links` record ID.
 */
export async function LinkStoredFileToEntityRecord(
    input: LinkStoredFileToEntityRecordInput,
): Promise<string> {
    return linkFileToEntityRecordInternal(input, false);
}

async function uploadWithTrustedSystemUser(
    input: StoreFileInput,
    provider: IMetadataProvider,
): Promise<string | undefined> {
    if (!input.OwningEntityName || !input.OwningRecordID) {
        LogError(
            `VideoStudio StoreFile refused trusted system upload for "${input.FileName}": OwningEntityName and OwningRecordID are required.`,
        );
        return undefined;
    }

    const { EntityInfo: entityInfo, RecordKey: recordKey } = resolveOwningEntityAndKey(
        input.OwningEntityName,
        input.OwningRecordID,
        provider,
    );
    await assertCallerAuthorizedForOwningRecord(entityInfo, recordKey, input.ContextUser, provider);

    const systemUser = await WellKnownUserSource.Instance.GetSystemUser(provider);
    if (!systemUser) {
        LogError(
            `VideoStudio StoreFile refused trusted system upload for "${input.FileName}": no MJ system user could be resolved.`,
        );
        return undefined;
    }

    await FileStorageEngine.Instance.Config(false, systemUser, provider);
    if (!FileStorageEngine.Instance.HasStorageAccounts) {
        return undefined;
    }

    const resolvedAccount = FileStorageEngine.Instance.ResolveStorageAccount(input.StorageAccountID);
    if (!resolvedAccount) {
        return undefined;
    }

    await StorageAccessEvaluator.Instance.AssertAccountAccess(
        resolvedAccount.account.ID,
        input.ContextUser,
        'Write',
        provider,
    );

    const result = await FileStorageEngine.Instance.UploadFile({
        content: input.Content,
        fileName: input.FileName,
        mimeType: input.MimeType,
        description: input.Description,
        contextUser: systemUser,
        storageAccountId: resolvedAccount.account.ID,
        provider,
    });

    try {
        await linkFileToEntityRecordInternal(
            {
                FileID: result.FileID,
                EntityName: entityInfo.Name,
                RecordID: recordKey,
                ContextUser: input.ContextUser,
                Provider: provider,
                UseTrustedSystemUser: true,
            },
            true,
        );
    } catch (linkError) {
        await cleanupUploadedFileAfterLinkFailure(result, systemUser, provider, resolvedAccount.account.ID);
        throw linkError;
    }

    return result.FileID;
}

/**
 * Uploads a buffer to `FileStorageEngine` and returns the created `MJ: Files` ID.
 *
 * When `UseTrustedSystemUpload` is `true`, authorizes `ContextUser` on `(OwningEntityName, OwningRecordID)`
 * and storage-account `Write` access, then uploads and links the file under the MJ system user so
 * `UI`-only users can store >2 MiB media without hitting inline base64 limits.
 *
 * When `OwningEntityName` and `OwningRecordID` are supplied without `UseTrustedSystemUpload`,
 * verifies owning-record authorization and `CanCreate` on `MJ: File Entity Record Links` before
 * uploading as `ContextUser`, then links the stored file via {@link LinkStoredFileToEntityRecord}.
 *
 * If linking fails after upload succeeds on either path, deletes both the uploaded storage object
 * and the `MJ: Files` row so no orphaned upload is left behind before returning `undefined`.
 *
 * Returns `undefined` when no storage accounts are configured or when upload/authorization fails.
 * Never throws so callers can fall back cleanly or emit structured warnings.
 */
export async function StoreFile(input: StoreFileInput): Promise<string | undefined> {
    try {
        const provider = resolveProvider(input.Provider);
        if (input.UseTrustedSystemUpload) {
            return await uploadWithTrustedSystemUser(input, provider);
        }

        const hasEntity = Boolean(input.OwningEntityName?.trim());
        const hasRecord = Boolean(input.OwningRecordID?.trim());
        if (hasEntity !== hasRecord) {
            LogError(
                `VideoStudio StoreFile refused partial owning-record binding for "${input.FileName}": both OwningEntityName and OwningRecordID must be provided together.`,
            );
            return undefined;
        }
        let validatedOwner: { EntityInfo: EntityInfo; RecordKey: string } | undefined;
        if (hasEntity && hasRecord) {
            validatedOwner = resolveOwningEntityAndKey(
                input.OwningEntityName!,
                input.OwningRecordID!,
                provider,
            );
            await assertCallerAuthorizedForOwningRecord(
                validatedOwner.EntityInfo,
                validatedOwner.RecordKey,
                input.ContextUser,
                provider,
            );
            assertCallerCanCreateFileRecordLink(input.ContextUser, provider);
        }

        await FileStorageEngine.Instance.Config(false, input.ContextUser, input.Provider);
        if (!FileStorageEngine.Instance.HasStorageAccounts) {
            return undefined;
        }
        const result = await FileStorageEngine.Instance.UploadFile({
            content: input.Content,
            fileName: input.FileName,
            mimeType: input.MimeType,
            description: input.Description,
            contextUser: input.ContextUser,
            storageAccountId: input.StorageAccountID,
            provider: input.Provider,
        });

        if (validatedOwner) {
            try {
                await linkFileToEntityRecordInternal(
                    {
                        FileID: result.FileID,
                        EntityName: validatedOwner.EntityInfo.Name,
                        RecordID: validatedOwner.RecordKey,
                        ContextUser: input.ContextUser,
                        Provider: provider,
                        UseTrustedSystemUser: false,
                    },
                    true,
                );
            } catch (linkError) {
                await cleanupUploadedFileAfterLinkFailure(
                    result,
                    input.ContextUser,
                    provider,
                    input.StorageAccountID,
                );
                throw linkError;
            }
        }
        return result.FileID;
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        LogError(`VideoStudio StoreFile failed for "${input.FileName}": ${message}`);
        return undefined;
    }
}

/**
 * Result returned by {@link ReadStoredFileWithType}.
 */
export interface StoredFileWithType {
    /** Raw file content bytes. */
    Bytes: Buffer;
    /** Non-empty MIME type from `MJ: Files.ContentType`, when present on the record. */
    ContentType?: string;
}

type StoredFileLocationRow = StorageFileLocation & {
    ContentType?: string | null;
};

/**
 * Loads an `MJ: Files` row (including `ContentType`) as `contextUser` and reads its bytes
 * through `FileStorageEngine.ResolveFileObject(..., 'Read')` and `Driver.GetObject`, or reads
 * from the in-process ephemeral store when `fileId` has the `inline:` prefix.
 *
 * Throws when `fileId` is not a valid UUID (or `inline:<uuid>`), when the `MJ: Files` row is
 * missing or denied, when no storage account resolves for the provider, or when storage access
 * is refused.
 *
 * @param fileId - The `MJ: Files` record ID or `inline:<uuid>` ephemeral ID to read.
 * @param contextUser - The caller whose entity and storage permissions govern the read.
 * @param provider - Optional metadata provider override.
 * @returns The file content `Buffer` and optional `ContentType` from `MJ: Files.ContentType`.
 */
export async function ReadStoredFileWithType(
    fileId: string,
    contextUser: UserInfo,
    provider?: IMetadataProvider,
): Promise<StoredFileWithType> {
    if (IsEphemeralFileID(fileId)) {
        const ephemeral = ephemeralFiles.get(fileId.trim());
        if (!ephemeral) {
            throw new Error(`Ephemeral inline file not found in memory: ${fileId}`);
        }
        return {
            Bytes: Buffer.from(ephemeral.Bytes),
            ...(ephemeral.ContentType ? { ContentType: ephemeral.ContentType } : {}),
        };
    }
    if (!IsValidUUID(fileId)) {
        throw new Error(`Invalid file ID: ${fileId}`);
    }
    const rv = new RunView(provider as unknown as IRunViewProvider);
    const fileResult = await rv.RunView<StoredFileLocationRow>(
        {
            EntityName: 'MJ: Files',
            ExtraFilter: `ID = '${EscapeSQLString(fileId)}'`,
            Fields: ['ProviderID', 'ProviderKey', 'Name', 'ContentType'],
            ResultType: 'simple',
        },
        contextUser,
    );

    if (!fileResult.Success || fileResult.Results.length === 0) {
        throw new Error(
            fileResult.ErrorMessage
                ? `File not found or denied in MJ: Files (${fileId}): ${fileResult.ErrorMessage}`
                : `File not found in MJ: Files: ${fileId}`,
        );
    }

    const file = fileResult.Results[0];
    const resolved = await FileStorageEngine.Instance.ResolveFileObject(
        file,
        contextUser,
        'Read',
        provider,
    );
    if (!resolved) {
        throw new Error(`No FileStorageAccount found for ProviderID ${file.ProviderID}`);
    }

    const content = await resolved.Driver.GetObject({ fullPath: resolved.ObjectKey });
    const bytes = Buffer.isBuffer(content) ? content : Buffer.from(content);
    const contentType =
        typeof file.ContentType === 'string' && file.ContentType.trim().length > 0
            ? file.ContentType.trim()
            : undefined;
    return {
        Bytes: bytes,
        ...(contentType ? { ContentType: contentType } : {}),
    };
}

/**
 * Loads an `MJ: Files` row as `contextUser` and reads its bytes through
 * `FileStorageEngine.ResolveFileObject(..., 'Read')` and `Driver.GetObject`.
 *
 * Throws when `fileId` is not a valid UUID, when the `MJ: Files` row is missing or denied,
 * when no storage account resolves for the provider, or when storage access is refused.
 *
 * @param fileId - The `MJ: Files` record ID to read.
 * @param contextUser - The caller whose entity and storage permissions govern the read.
 * @param provider - Optional metadata provider override.
 * @returns The file content as a `Buffer`.
 */
export async function ReadStoredFile(
    fileId: string,
    contextUser: UserInfo,
    provider?: IMetadataProvider,
): Promise<Buffer> {
    const stored = await ReadStoredFileWithType(fileId, contextUser, provider);
    return stored.Bytes;
}
