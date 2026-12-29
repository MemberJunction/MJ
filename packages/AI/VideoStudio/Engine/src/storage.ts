/**
 * @fileoverview Shared file storage helper for MemberJunction Video Studio Engine.
 *
 * Security & persistence invariants:
 * - Authorizes the calling `ContextUser` BEFORE any upload or link creation (fail-closed):
 *   1. Caller must hold BOTH `'Write'` and `'Read'` access on the target storage account
 *      (`StorageAccessEvaluator`), because the Video Studio pipeline reads back its own assets
 *      during staging, rendering, critic review, and playback.
 *   2. Rejects ambiguous multi-account provider configurations where the target storage account
 *      differs from the provider's primary resolved account (`GetAccountsByProviderID(providerID)[0]`),
 *      preventing uploads that playback/ResolveFileObject would read from the wrong account.
 *   3. When `ArtifactID` is specified, caller must hold `CanEdit` on that `MJ: Artifacts` record
 *      (`ArtifactPermissionEngine`).
 *   4. Otherwise, caller must hold `CanCreate` on `MJ: Artifacts`.
 *   5. When `AgentRunID` is specified, awaits any queued child-run INSERT via
 *      `ActiveAgentRunTreeRegistry` / `AgentRunPersistenceCoordinator.WaitForRunInsert`, then
 *      verifies the run exists, is readable, and belongs to `ContextUser` (unless caller is system user).
 * - Executes `FileStorageEngine.UploadFile` and `MJ: File Entity Record Links` creation under
 *   the MJ system user strictly after caller authorization succeeds so `UI`-role users (who
 *   intentionally have `CanCreate: false` on `MJ: Files` and `MJ: File Entity Record Links`)
 *   can store >2 MiB rendered videos, posters, captions, and audio stems cleanly.
 * - Compensates newly created links, `MJ: Files` row, and uploaded storage object on post-upload
 *   link failure before re-throwing.
 * - Returns `undefined` ONLY when an authoritative check confirms zero file storage accounts are
 *   configured (and no explicit `StorageAccountID` was requested); never swallows errors.
 *
 * @module @memberjunction/video-studio
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { ActiveAgentRunTreeRegistry } from '@memberjunction/ai-agents';
import {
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
    MJFileEntity,
    MJFileEntityRecordLinkEntity,
    SetFileEntityRecordLinkActingUser,
} from '@memberjunction/core-entities';
import {
    EscapeSQLString,
    IndexByUUID,
    IsValidUUID,
    MJGlobal,
    NormalizeUUID,
    UUIDSet,
    UUIDsEqual,
} from '@memberjunction/global';
import {
    FileStorageEngine,
    StorageAccessEvaluator,
    StorageFileLocation,
} from '@memberjunction/storage';

/**
 * Prefix applied to ephemeral in-process file identifiers minted when no
 * `FileStorageAccount` resolves during a run (Plan §11.2, §14).
 */
export const INLINE_EPHEMERAL_FILE_PREFIX = 'inline:' as const;

/** In-process FIFO cap for ephemeral fallback files when no persistent storage account is configured. */
const MAX_EPHEMERAL_FILES = 256; // bounded fallback buffer for unconfigured local dev environments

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
 * Input parameters for {@link StoreFile}.
 */
export interface StoreFileInput {
    /** When true, caller will link the file to MJ: Artifact Renditions / MJ: Artifacts immediately after rendition approval (H5/M4). */
    DeferArtifactLink?: boolean;
    /** Raw file bytes to upload. */
    Content: Buffer;
    /** Target file name (e.g., `narration-line-1.mp3` or `captions.vtt`). */
    FileName: string;
    /** MIME type of the uploaded content (e.g., `audio/mpeg` or `text/vtt`). */
    MimeType: string;
    /** Optional provenance or human-readable description stored on the `MJ: Files` row. */
    Description?: string;
    /** Server-side calling user context authorized prior to governed upload. */
    ContextUser: UserInfo;
    /** Optional `MJ: File Storage Accounts` ID to target; falls back to the engine's default account. */
    StorageAccountID?: string;
    /** Optional project `MJ: Artifacts` ID to authorize (`CanEdit`) and link via `MJ: File Entity Record Links`. */
    ArtifactID?: string;
    /** Optional originating `MJ: AI Agent Runs` ID to authorize (owned by caller) and link for mid-run reads. */
    AgentRunID?: string;
    /** Optional metadata provider override for multi-provider environments. */
    Provider?: IMetadataProvider;
}

/**
 * Parameters for {@link LinkFileToEntityRecord}.
 */
export interface LinkFileToEntityRecordInput {
    /** Original non-system caller on whose behalf a trusted system link save is performed. */
    ActingUser?: UserInfo;
    FileID: string;
    EntityName: string;
    RecordID: string;
    ContextUser: UserInfo;
    Provider?: IMetadataProvider;
}

/**
 * Parameters for {@link SyncArtifactFileLinks}.
 */
export interface SyncArtifactFileLinksInput {
    ArtifactID: string;
    FileIDs: ReadonlyArray<string>;
    PreviousFileIDs?: ReadonlyArray<string>;
    ContextUser: UserInfo;
    Provider?: IMetadataProvider;
}

/**
 * Outcome returned by {@link SyncArtifactFileLinks}.
 */
export interface SyncArtifactFileLinksResult {
    LinkedFileIDs: string[];
    RemovedFileIDs: string[];
}

/**
 * Authorizes `input.ContextUser`, uploads a buffer to `FileStorageEngine` via the governed server
 * system user (so `UI`-role callers can persist >2 MiB files without direct `MJ: Files` `CanCreate`),
 * and writes `MJ: File Entity Record Links` rows when `ArtifactID` and/or `AgentRunID` are supplied.
 *
 * Returns `undefined` ONLY when an authoritative check confirms zero storage accounts are configured
 * (and no explicit `StorageAccountID` was requested). Compensates newly created objects on post-upload
 * link failure and throws actionable errors on authorization, storage, or linking failures.
 */
export async function StoreFile(input: StoreFileInput): Promise<string | undefined> {
    try {
        if (!input.ContextUser?.ID) {
            throw new Error('Authentication required to store Video Studio files.');
        }

        const md = input.Provider ?? Metadata.Provider; // global-provider-ok: caller-supplied provider preferred; global is documented fallback
        const systemUser = await resolveSystemUserSafe(md);
        const configUser = systemUser ?? input.ContextUser;

        await FileStorageEngine.Instance.Config(false, configUser, md);
        const accountId = await resolveTargetStorageAccountId(input.StorageAccountID, systemUser, md);
        if (!accountId) {
            return undefined;
        }

        // Fail-closed caller authorization BEFORE any storage write or system-context mutation.
        await authorizeCallerForUpload(input, accountId, systemUser, md);

        const uploadActor = resolveGovernedUploadActor(input, systemUser, md);
        const result = await FileStorageEngine.Instance.UploadFile({
            content: input.Content,
            fileName: input.FileName,
            mimeType: input.MimeType,
            description: input.Description,
            contextUser: uploadActor,
            storageAccountId: accountId,
            provider: md,
        });

        const createdLinks: MJFileEntityRecordLinkEntity[] = [];
        try {
            await linkUploadedFileToTargets(result.FileID, input, uploadActor, md, createdLinks);
        } catch (linkError) {
            await compensateFailedPostUploadLinks(
                result.FileID,
                result.StoragePath,
                accountId,
                createdLinks,
                uploadActor,
                md,
            );
            throw linkError;
        }

        return result.FileID;
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        LogError(`VideoStudio StoreFile failed for "${input.FileName}": ${message}`);
        throw error instanceof Error ? error : new Error(message);
    }
}

async function resolveSystemUserSafe(provider: IMetadataProvider): Promise<UserInfo | null> {
    const source = WellKnownUserSource?.Instance;
    if (!source || typeof source.GetSystemUser !== 'function') {
        return null;
    }
    return await source.GetSystemUser(provider);
}

function isCallerSystemUser(caller: UserInfo, systemUser: UserInfo | null): boolean {
    if (WellKnownUserSource?.Instance?.IsSystemUser?.(caller)) {
        return true;
    }
    return Boolean(systemUser && UUIDsEqual(systemUser.ID, caller.ID));
}

async function resolveTargetStorageAccountId(
    requestedAccountId: string | undefined,
    systemUser: UserInfo | null,
    provider: IMetadataProvider,
): Promise<string | undefined> {
    const engine = FileStorageEngine.Instance;
    const requested = requestedAccountId?.trim() || undefined;
    let resolved = typeof engine.ResolveStorageAccount === 'function'
        ? engine.ResolveStorageAccount(requested)
        : null;

    if (!resolved && typeof engine.RefreshAfterMiss === 'function') {
        await engine.RefreshAfterMiss(provider);
        resolved = typeof engine.ResolveStorageAccount === 'function'
            ? engine.ResolveStorageAccount(requested)
            : null;
    }

    if (resolved?.account?.ID) {
        // Reject inactive storage providers (M2): FileStorageEngine.ResolveStorageAccount falls
        // back to the first account when every provider is inactive; never treat an inactive
        // provider as a valid upload target.
        if (resolved.provider && resolved.provider.IsActive === false) {
            throw new Error(
                `Storage provider "${resolved.provider.Name || resolved.provider.ID}" for account "${resolved.account.ID}" is inactive.`,
            );
        }

        // Guard against ambiguous multi-account provider configuration (H5): MJ: Files records
        // ProviderID + ProviderKey, and playback/ResolveFileObject resolves the first account for
        // that ProviderID. Reject non-primary accounts sharing a provider rather than stranding reads.
        const accountsForProvider =
            Array.isArray(engine.Accounts) && resolved.provider?.ID
                ? engine.Accounts.filter((acct) => UUIDsEqual(acct.ProviderID, resolved.provider.ID))
                : null;
        if (
            Array.isArray(accountsForProvider) &&
            accountsForProvider.length > 1 &&
            accountsForProvider[0]?.ID &&
            !UUIDsEqual(accountsForProvider[0].ID, resolved.account.ID)
        ) {
            throw new Error(
                `Ambiguous storage account "${resolved.account.ID}": provider "${resolved.provider.ID}" has multiple storage accounts and playback resolves to primary account "${accountsForProvider[0].ID}". Configure a dedicated provider or target the primary account.`,
            );
        }
        return resolved.account.ID;
    }
    if (requested) {
        throw new Error(
            `Storage account "${requested}" was not found for Video Studio file upload.`,
        );
    }

    // Reserve `undefined` strictly for a verified zero-account installation (M2).
    const cachedAccounts = Array.isArray(engine.Accounts) ? engine.Accounts : [];
    if (cachedAccounts.length > 0) {
        throw new Error(
            'File storage accounts exist, but no active file storage provider resolved for Video Studio upload.',
        );
    }
    if (!systemUser) {
        throw new Error(
            'Video Studio file storage configuration could not be authoritatively verified because the MJ system user is not configured.',
        );
    }
    if (!engine.HasStorageAccounts) {
        return undefined;
    }
    throw new Error('No active file storage account resolved for Video Studio file upload.');
}

async function authorizeCallerForUpload(
    input: Pick<StoreFileInput, 'ContextUser' | 'ArtifactID' | 'AgentRunID'>,
    accountId: string,
    systemUser: UserInfo | null,
    provider: IMetadataProvider,
): Promise<void> {
    const canWriteAccount = await StorageAccessEvaluator.Instance.UserCanAccessAccount(
        accountId,
        input.ContextUser,
        'Write',
        provider,
    );
    if (!canWriteAccount) {
        throw new Error(
            `Access denied: user does not have write access to storage account "${accountId}".`,
        );
    }

    // Producer reads back uploaded assets during staging, Render, Critic, and playback (H5).
    const canReadAccount = await StorageAccessEvaluator.Instance.UserCanAccessAccount(
        accountId,
        input.ContextUser,
        'Read',
        provider,
    );
    if (!canReadAccount) {
        throw new Error(
            `Access denied: user does not have read access to storage account "${accountId}".`,
        );
    }

    const artifactId = input.ArtifactID?.trim();
    if (artifactId) {
        if (!IsValidUUID(artifactId)) {
            throw new Error(`Invalid target ArtifactID for Video Studio upload: "${artifactId}".`);
        }
        const perms = await ArtifactPermissionEngine.Instance.ResolvePermissions(
            provider,
            artifactId,
            input.ContextUser,
        );
        if (!perms.CanEdit) {
            throw new Error(
                `Access denied: user does not hold Edit permission on artifact "${artifactId}".`,
            );
        }
    } else {
        const artifactsEntity = provider?.EntityByName?.('MJ: Artifacts');
        if (!artifactsEntity || !artifactsEntity.GetUserPermisions(input.ContextUser).CanCreate) {
            throw new Error(
                'Access denied: user does not have permission to create Video Production artifacts.',
            );
        }
    }

    const agentRunId = input.AgentRunID?.trim();
    if (agentRunId) {
        if (!IsValidUUID(agentRunId)) {
            throw new Error(`Invalid AgentRunID for Video Studio upload: "${agentRunId}".`);
        }
        // Await queued child-run INSERT before checking DB ownership (M1).
        const coordinator = ActiveAgentRunTreeRegistry?.Instance?.Find?.(agentRunId);
        if (coordinator) {
            await coordinator.WaitForRunInsert(agentRunId);
        }

        const rv = RunView.FromMetadataProvider(provider);
        const runCheck = await rv.RunView<{ ID: string; UserID?: string | null }>(
            {
                EntityName: 'MJ: AI Agent Runs',
                ExtraFilter: `ID = '${EscapeSQLString(agentRunId)}'`,
                Fields: ['ID', 'UserID'],
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
            },
            input.ContextUser,
        );
        const runRow = runCheck.Success && Array.isArray(runCheck.Results) ? runCheck.Results[0] : null;
        if (!runRow) {
            throw new Error(
                `Access denied: agent run "${agentRunId}" was not found or is not accessible to the caller.`,
            );
        }
        if (
            !isCallerSystemUser(input.ContextUser, systemUser) &&
            (!runRow.UserID || !UUIDsEqual(runRow.UserID, input.ContextUser.ID))
        ) {
            throw new Error(
                `Access denied: caller does not own agent run "${agentRunId}".`,
            );
        }
    }
}

/**
 * Returns `true` when a `StoreFile` error message represents a terminal storage authorization
 * or configuration denial where subsequent uploads in the same run will also fail (R9-M8, R10-M6).
 */
export function IsTerminalStorageError(message: string): boolean {
    return /access denied|permission denied|unauthorized|not authorized|storage provider .* is inactive|ambiguous storage account|storage account .* was not found|no active file storage|could not be authoritatively verified|system user is not configured|shares storage provider .* with another account|governed system storage uploads require/i.test(
        message,
    );
}

/**
 * Result of {@link VerifyDurableStorageAvailable}.
 */
export interface DurableStorageAvailabilityResult {
    Available: boolean;
    AccountID?: string;
    Reason?: string;
}

/**
 * Pre-flight check verifying that an active, unambiguous, caller-accessible MJ File Storage
 * account AND full upload authorization context (account Read/Write, Artifact Edit/Create, and
 * AgentRun ownership) are available before paid generation or narration synthesis begins
 * (R10-M8, R11-M7, R12-M9).
 */
export async function VerifyDurableStorageAvailable(input: {
    StorageAccountID?: string;
    ContextUser: UserInfo;
    Provider?: IMetadataProvider;
    ArtifactID?: string;
    AgentRunID?: string;
}): Promise<DurableStorageAvailabilityResult> {
    const md = input.Provider ?? Metadata.Provider; // global-provider-ok: caller-supplied provider preferred; global is documented fallback
    const systemUser = await resolveSystemUserSafe(md);
    const configUser = systemUser ?? input.ContextUser;
    try {
        await FileStorageEngine.Instance.Config(false, configUser, md);
        const accountId = await resolveTargetStorageAccountId(
            input.StorageAccountID,
            systemUser,
            md,
        );
        if (!accountId) {
            return {
                Available: false,
                Reason: 'No active MJ File Storage account is configured. Configure an active File Storage Account before running narrated Video Studio productions.',
            };
        }
        await authorizeCallerForUpload(
            {
                ContextUser: input.ContextUser,
                ArtifactID: input.ArtifactID,
                AgentRunID: input.AgentRunID,
            },
            accountId,
            systemUser,
            md,
        );
        return { Available: true, AccountID: accountId };
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return {
            Available: false,
            Reason: message,
        };
    }
}

function resolveGovernedUploadActor(
    input: StoreFileInput,
    systemUser: UserInfo | null,
    provider: IMetadataProvider,
): UserInfo {
    const filesEntity = provider?.EntityByName?.('MJ: Files');
    const linksEntity = provider?.EntityByName?.('MJ: File Entity Record Links');
    const callerCanCreateFiles = filesEntity
        ? filesEntity.GetUserPermisions(input.ContextUser).CanCreate
        : false;
    const needsLink = Boolean(input.ArtifactID?.trim() || input.AgentRunID?.trim() || input.DeferArtifactLink);
    const callerCanCreateLinks = linksEntity
        ? linksEntity.GetUserPermisions(input.ContextUser).CanCreate
        : false;

    // R9-M7: A standalone upload (no ArtifactID and no AgentRunID) by a non-system caller MUST
    // NOT be written under systemUser without an association, or the caller fails MJ: Files RLS
    // when reading it back. Upload directly as caller when permitted; otherwise fail closed.
    if (!needsLink && !isCallerSystemUser(input.ContextUser, systemUser)) {
        if (callerCanCreateFiles) {
            return input.ContextUser;
        }
        throw new Error(
            'Access denied: governed system storage uploads require an ArtifactID or AgentRunID so the caller retains read access to the uploaded file.',
        );
    }

    if (systemUser) {
        return systemUser;
    }

    if (callerCanCreateFiles && (!needsLink || callerCanCreateLinks)) {
        return input.ContextUser;
    }
    throw new Error(
        'Video Studio file upload is unavailable: system user is not configured for governed storage persistence.',
    );
}

async function linkUploadedFileToTargets(
    fileId: string,
    input: StoreFileInput,
    uploadActor: UserInfo,
    provider: IMetadataProvider,
    createdLinks: MJFileEntityRecordLinkEntity[],
): Promise<void> {
    const artifactId = input.ArtifactID?.trim();
    if (artifactId) {
        const created = await createEntityRecordLinkInternal({
            FileID: fileId,
            EntityName: 'MJ: Artifacts',
            RecordID: artifactId,
            ContextUser: uploadActor,
            Provider: provider,
        });
        if (created) {
            createdLinks.push(created);
        }
    }
    const agentRunId = input.AgentRunID?.trim();
    if (agentRunId) {
        const created = await createEntityRecordLinkInternal({
            FileID: fileId,
            EntityName: 'MJ: AI Agent Runs',
            RecordID: agentRunId,
            ContextUser: uploadActor,
            Provider: provider,
        });
        if (created) {
            createdLinks.push(created);
        }
    }
}

async function compensateFailedPostUploadLinks(
    fileId: string,
    storagePath: string | undefined,
    accountId: string,
    createdLinks: ReadonlyArray<MJFileEntityRecordLinkEntity>,
    uploadActor: UserInfo,
    provider: IMetadataProvider,
): Promise<void> {
    for (const link of createdLinks) {
        try {
            const deletedLink = await link.Delete();
            if (!deletedLink) {
                LogError(
                    `VideoStudio StoreFile compensation: link Delete() returned false for file "${fileId}": ${
                        link.LatestResult?.CompleteMessage ?? 'unknown error'
                    }`,
                );
            }
        } catch (err) {
            LogError(
                `VideoStudio StoreFile compensation failed deleting link for file "${fileId}": ${
                    err instanceof Error ? err.message : String(err)
                }`,
            );
        }
    }

    let fileRowDeleted = false;
    try {
        const fileEntity = await provider.GetEntityObject<MJFileEntity>('MJ: Files', uploadActor);
        if (typeof fileEntity?.Load !== 'function') {
            LogError(
                `VideoStudio StoreFile compensation: MJ: Files entity object unavailable for "${fileId}"; preserving storage object.`,
            );
        } else {
            const loaded = await fileEntity.Load(fileId);
            if (!loaded) {
                LogError(
                    `VideoStudio StoreFile compensation: failed loading MJ: Files row "${fileId}"; preserving storage object.`,
                );
            } else {
                const deletedFile = await fileEntity.Delete();
                if (!deletedFile) {
                    LogError(
                        `VideoStudio StoreFile compensation: MJ: Files Delete() returned false for "${fileId}": ${
                            fileEntity.LatestResult?.CompleteMessage ?? 'unknown error'
                        }; preserving storage object.`,
                    );
                } else {
                    fileRowDeleted = true;
                }
            }
        }
    } catch (err) {
        LogError(
            `VideoStudio StoreFile compensation failed deleting MJ: Files row "${fileId}": ${
                err instanceof Error ? err.message : String(err)
            }`,
        );
    }

    // Only delete the backing storage object when the MJ: Files row was confirmed deleted (M3).
    if (fileRowDeleted && storagePath && typeof FileStorageEngine.Instance.GetDriver === 'function') {
        try {
            const driver = await FileStorageEngine.Instance.GetDriver(accountId, uploadActor);
            if (driver && typeof driver.DeleteObject === 'function') {
                const deletedObj = await driver.DeleteObject(storagePath);
                if (deletedObj === false) {
                    LogError(
                        `VideoStudio StoreFile compensation: DeleteObject returned false for "${storagePath}".`,
                    );
                }
            }
        } catch (err) {
            LogError(
                `VideoStudio StoreFile compensation failed deleting storage object "${storagePath}": ${
                    err instanceof Error ? err.message : String(err)
                }`,
            );
        }
    }
}

/**
 * Idempotently creates an `MJ: File Entity Record Links` row associating `FileID` with
 * `(EntityName, RecordID)` using `input.ContextUser` directly (no privilege escalation — callers
 * must pass an authorized server/system actor after validating caller permissions). Resolves
 * concurrent unique-constraint insert races idempotently and throws on genuine persistence failures.
 */
export async function LinkFileToEntityRecord(
    input: LinkFileToEntityRecordInput,
): Promise<boolean> {
    const created = await createEntityRecordLinkInternal(input);
    return created !== null;
}

async function createEntityRecordLinkInternal(
    input: LinkFileToEntityRecordInput,
): Promise<MJFileEntityRecordLinkEntity | null> {
    if (!IsValidUUID(input.FileID)) {
        throw new Error(`Invalid FileID for entity record link: "${input.FileID}".`);
    }
    const trimmedRecordId = input.RecordID?.trim() ?? '';
    if (!trimmedRecordId) {
        throw new Error(`RecordID is required to link file "${input.FileID}" to "${input.EntityName}".`);
    }

    const md = input.Provider ?? Metadata.Provider; // global-provider-ok: caller-supplied provider preferred; global is documented fallback
    const targetEntity = md.EntityByName(input.EntityName);
    if (!targetEntity?.ID) {
        throw new Error(
            `Entity "${input.EntityName}" was not found in metadata; cannot link file "${input.FileID}".`,
        );
    }

    const normalizedRecordId = IsValidUUID(trimmedRecordId)
        ? NormalizeUUID(trimmedRecordId)
        : trimmedRecordId;
    const recordFilter = IsValidUUID(trimmedRecordId)
        ? `RecordUUID = '${EscapeSQLString(normalizedRecordId)}'`
        : `RecordID = '${EscapeSQLString(trimmedRecordId)}'`;
    const linkFilter = `FileID = '${EscapeSQLString(input.FileID)}' AND EntityID = '${EscapeSQLString(targetEntity.ID)}' AND ${recordFilter}`;
    const rv = RunView.FromMetadataProvider(md);
    const existing = await rv.RunView<{ ID: string }>(
        {
            EntityName: 'MJ: File Entity Record Links',
            ExtraFilter: linkFilter,
            Fields: ['ID'],
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple',
        },
        input.ContextUser,
    );
    if (!existing.Success) {
        throw new Error(
            `Failed checking existing MJ: File Entity Record Links for file "${input.FileID}": ${
                existing.ErrorMessage ?? 'RunView failed'
            }`,
        );
    }
    if (Array.isArray(existing.Results) && existing.Results.length > 0) {
        return null;
    }

    const link = await md.GetEntityObject<MJFileEntityRecordLinkEntity>(
        'MJ: File Entity Record Links',
        input.ContextUser,
    );
    link.NewRecord();
    link.FileID = input.FileID;
    link.EntityID = targetEntity.ID;
    link.RecordID = trimmedRecordId;
    const effectiveActor = input.ActingUser ?? input.ContextUser;
    if (effectiveActor) {
        SetFileEntityRecordLinkActingUser(link, effectiveActor);
    }

    let saved = false;
    let saveError = '';
    try {
        saved = await link.Save();
        if (!saved) {
            saveError = link.LatestResult?.CompleteMessage ?? 'Save() returned false';
        }
    } catch (err) {
        saveError = err instanceof Error ? err.message : String(err);
    }

    if (saved) {
        return link;
    }

    // Handle concurrent unique-constraint race idempotently (H2).
    const recheck = await rv.RunView<{ ID: string }>(
        {
            EntityName: 'MJ: File Entity Record Links',
            ExtraFilter: linkFilter,
            Fields: ['ID'],
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple',
        },
        input.ContextUser,
    );
    if (recheck.Success && Array.isArray(recheck.Results) && recheck.Results.length > 0) {
        return null;
    }

    throw new Error(
        `Failed to create MJ: File Entity Record Links row for file "${input.FileID}" -> ${input.EntityName} (${trimmedRecordId}): ${saveError}`,
    );
}

/**
 * Authorizes `input.ContextUser` (`CanEdit` on `ArtifactID` + caller readability of newly linked
 * `MJ: Files` rows, unless the caller is already the system user) and reconciles
 * `MJ: File Entity Record Links` rows for a project `MJ: Artifacts` record using the governed
 * system actor:
 * - Creates missing links for valid UUID entries in `FileIDs` (idempotent).
 * - Deletes stale links for IDs present in `PreviousFileIDs` ONLY when no remaining
 *   `MJ: Artifact Versions` row (`Content` JSON or `FileID` column) still references them,
 *   leaving unrelated attachments untouched.
 */
interface SharedArtifactLockLease {
    active: boolean;
}

interface SharedArtifactLinkLockState {
    mutexes: Map<string, Promise<void>>;
    heldLocks: AsyncLocalStorage<Map<string, SharedArtifactLockLease>>;
}

const SHARED_ARTIFACT_LOCK_STORE_KEY = '__MJ_VIDEO_PRODUCTION_ARTIFACT_LINK_LOCK_STATE__';

/**
 * Resolves the process-wide shared per-artifact lock registry stored on `MJGlobal` so Engine
 * `SyncArtifactFileLinks` serializes directly with server-side `WithVideoProductionArtifactLock`
 * using revocable leases and strict lexicographical lock-order deadlock prevention (R12-M10).
 */
function getSharedArtifactLinkLockState(): SharedArtifactLinkLockState {
    const store = MJGlobal.Instance.GetGlobalObjectStore();
    let state = store[SHARED_ARTIFACT_LOCK_STORE_KEY] as SharedArtifactLinkLockState | undefined;
    if (!state) {
        state = {
            mutexes: new Map<string, Promise<void>>(),
            heldLocks: new AsyncLocalStorage<Map<string, SharedArtifactLockLease>>(),
        };
        store[SHARED_ARTIFACT_LOCK_STORE_KEY] = state;
    }
    return state;
}

async function withSyncArtifactLinkMutex<T>(artifactId: string, fn: () => Promise<T>): Promise<T> {
    const lockState = getSharedArtifactLinkLockState();
    const key = NormalizeUUID(artifactId);
    const held = lockState.heldLocks.getStore();
    if (held) {
        const existingLease = held.get(key);
        if (existingLease?.active) {
            return await fn();
        }
        let maxActiveHeldKey: string | null = null;
        for (const [heldKey, lease] of held.entries()) {
            if (lease.active && (maxActiveHeldKey === null || heldKey > maxActiveHeldKey)) {
                maxActiveHeldKey = heldKey;
            }
        }
        if (maxActiveHeldKey !== null && key < maxActiveHeldKey) {
            throw new Error(
                `VideoStudio SyncArtifactFileLinks: deadlock prevention rejected out-of-order acquisition of artifact lock "${key}" while holding higher-ordered lock "${maxActiveHeldKey}".`,
            );
        }
    }
    const previous = lockState.mutexes.get(key) ?? Promise.resolve();
    let releaseGate!: () => void;
    const gate = new Promise<void>((resolve) => {
        releaseGate = resolve;
    });
    const tail = previous.then(() => gate);
    lockState.mutexes.set(key, tail);
    await previous;
    const nextHeld = new Map<string, SharedArtifactLockLease>();
    if (held) {
        for (const [heldKey, lease] of held.entries()) {
            if (lease.active) {
                nextHeld.set(heldKey, lease);
            }
        }
    }
    const lease: SharedArtifactLockLease = { active: true };
    nextHeld.set(key, lease);
    try {
        return await lockState.heldLocks.run(nextHeld, fn);
    } finally {
        lease.active = false;
        releaseGate();
        if (lockState.mutexes.get(key) === tail) {
            lockState.mutexes.delete(key);
        }
    }
}

export async function SyncArtifactFileLinks(
    input: SyncArtifactFileLinksInput,
): Promise<SyncArtifactFileLinksResult> {
    if (!input.ContextUser?.ID) {
        throw new Error('Authentication required to synchronize artifact file links.');
    }
    if (!IsValidUUID(input.ArtifactID)) {
        throw new Error(`Invalid ArtifactID for SyncArtifactFileLinks: "${input.ArtifactID}".`);
    }
    return withSyncArtifactLinkMutex(input.ArtifactID, () => syncArtifactFileLinksLocked(input));
}

async function syncArtifactFileLinksLocked(
    input: SyncArtifactFileLinksInput,
): Promise<SyncArtifactFileLinksResult> {

    const md = input.Provider ?? Metadata.Provider; // global-provider-ok: caller-supplied provider preferred; global is documented fallback
    const artifactsEntity = md.EntityByName('MJ: Artifacts');
    if (!artifactsEntity?.ID) {
        throw new Error("Entity 'MJ: Artifacts' was not found in metadata.");
    }

    const systemUser = await resolveSystemUserSafe(md);
    const isSystemCaller = isCallerSystemUser(input.ContextUser, systemUser);

    if (!isSystemCaller) {
        const perms = await ArtifactPermissionEngine.Instance.ResolvePermissions(
            md,
            input.ArtifactID,
            input.ContextUser,
        );
        if (!perms.CanEdit) {
            throw new Error(
                `Access denied: user does not hold Edit permission on artifact "${input.ArtifactID}".`,
            );
        }
    }

    const linkActor = resolveGovernedLinkActor(input.ContextUser, systemUser, md);
    const desiredIds = dedupeValidFileIds(input.FileIDs);
    const previousIds = dedupeValidFileIds(input.PreviousFileIDs ?? []);

    const rv = RunView.FromMetadataProvider(md);
    const existingRes = await rv.RunView<MJFileEntityRecordLinkEntity>(
        {
            EntityName: 'MJ: File Entity Record Links',
            ExtraFilter: `EntityID = '${EscapeSQLString(artifactsEntity.ID)}' AND RecordUUID = '${EscapeSQLString(NormalizeUUID(input.ArtifactID))}'`,
            IgnoreMaxRows: true,
            ResultType: 'entity_object',
        },
        linkActor,
    );
    if (!existingRes.Success) {
        throw new Error(
            `Failed loading MJ: File Entity Record Links for artifact "${input.ArtifactID}": ${
                existingRes.ErrorMessage ?? 'RunView failed'
            }`,
        );
    }

    const existingByFileId = IndexByUUID(existingRes.Results ?? [], (row) => row.FileID);
    const missingIds = desiredIds.filter((fileId) => !existingByFileId.Has(fileId));
    if (missingIds.length > 0 && !isSystemCaller) {
        const readableIds = await loadCallerReadableFileIds(missingIds, input.ContextUser, md);
        for (const fileId of missingIds) {
            if (!readableIds.Has(fileId)) {
                throw new Error(
                    `Access denied: caller cannot read MJ: Files record "${fileId}" to link to artifact "${input.ArtifactID}".`,
                );
            }
        }
    }

    const linkedFileIds: string[] = [];
    const createdLinks: MJFileEntityRecordLinkEntity[] = [];
    const removedFileIds: string[] = [];
    try {
        for (const fileId of missingIds) {
            const created = await createEntityRecordLinkInternal({
                FileID: fileId,
                EntityName: 'MJ: Artifacts',
                RecordID: input.ArtifactID,
                ContextUser: linkActor,
                ActingUser: input.ContextUser,
                Provider: md,
            });
            if (created) {
                createdLinks.push(created);
                linkedFileIds.push(fileId);
            }
        }

        const desiredSet = new UUIDSet(desiredIds);
        const candidateRemovals = previousIds.filter(
            (prevId) => !desiredSet.Has(prevId) && existingByFileId.Has(prevId),
        );
        if (candidateRemovals.length > 0) {
            // Check all retained artifact versions (`Content` + `FileID`) AND persisted managed-link
            // provenance (`Configuration.managedVideoFileIds`) before deleting any link (H3).
            const { Retained: retained, Managed: managed } = await loadRetainedAndManagedArtifactFileIds(
                input.ArtifactID,
                desiredIds,
                linkActor,
                md,
            );
            for (const prevId of candidateRemovals) {
                if (!managed.Has(prevId) || retained.Has(prevId)) {
                    continue;
                }
                const staleLink = existingByFileId.Get(prevId);
                if (!staleLink) {
                    continue;
                }
                if (!(await staleLink.Delete())) {
                    throw new Error(
                        `Failed to delete stale file link "${prevId}" on artifact "${input.ArtifactID}": ${
                            staleLink.LatestResult?.CompleteMessage ?? 'Delete() returned false'
                        }`,
                    );
                }
                removedFileIds.push(prevId);
            }
        }
    } catch (error) {
        // R10-M9 + R11-M9 + R12-M10: Compensate newly created links if a later insert, lookup, or
        // delete fails, while verifying live retained artifact versions FIRST. Fail CLOSED when
        // retention verification fails so compensation never deletes a link actively relied on by
        // a persisted version.
        let retainedOnFailure: UUIDSet | null = null;
        if (createdLinks.length > 0) {
            try {
                const live = await loadRetainedAndManagedArtifactFileIds(
                    input.ArtifactID,
                    [],
                    linkActor,
                    md,
                );
                retainedOnFailure = live.Retained;
            } catch (verifyErr) {
                LogError(
                    `VideoStudio SyncArtifactFileLinks compensation skipped deleting newly created link(s) on artifact "${input.ArtifactID}" because live retention could not be verified: ${
                        verifyErr instanceof Error ? verifyErr.message : String(verifyErr)
                    }`,
                );
            }
        }
        if (retainedOnFailure !== null) {
            for (let idx = createdLinks.length - 1; idx >= 0; idx--) {
                const link = createdLinks[idx];
                if (link.FileID && retainedOnFailure.Has(link.FileID)) {
                    continue;
                }
                try {
                    const deleted = await link.Delete();
                    if (!deleted) {
                        LogError(
                            `VideoStudio SyncArtifactFileLinks compensation: Delete() returned false on artifact "${input.ArtifactID}": ${
                                link.LatestResult?.CompleteMessage ?? 'unknown error'
                            }`,
                        );
                    }
                } catch (compErr) {
                    LogError(
                        `VideoStudio SyncArtifactFileLinks compensation failed deleting link on artifact "${input.ArtifactID}": ${
                            compErr instanceof Error ? compErr.message : String(compErr)
                        }`,
                    );
                }
            }
        }
        throw error;
    }

    return {
        LinkedFileIDs: linkedFileIds,
        RemovedFileIDs: removedFileIds,
    };
}

async function loadRetainedAndManagedArtifactFileIds(
    artifactId: string,
    desiredIds: ReadonlyArray<string>,
    linkActor: UserInfo,
    provider: IMetadataProvider,
): Promise<{ Retained: UUIDSet; Managed: UUIDSet }> {
    const retained = new UUIDSet(desiredIds);
    const managed = new UUIDSet();
    const rv = RunView.FromMetadataProvider(provider);
    const verRes = await rv.RunView<{
        Content?: string | null;
        FileID?: string | null;
        Configuration?: string | null;
    }>(
        {
            EntityName: 'MJ: Artifact Versions',
            ExtraFilter: `ArtifactID = '${EscapeSQLString(artifactId)}'`,
            Fields: ['Content', 'FileID', 'Configuration'],
            IgnoreMaxRows: true,
            SkipTotalRowCount: true,
            ResultType: 'simple',
        },
        linkActor,
    );
    if (!verRes.Success || !Array.isArray(verRes.Results)) {
        throw new Error(
            `Failed checking retained artifact versions for "${artifactId}" before deleting stale links: ${
                verRes.ErrorMessage ?? 'RunView failed'
            }`,
        );
    }
    const uuidRe = /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/g;
    for (const row of verRes.Results) {
        if (typeof row?.FileID === 'string' && IsValidUUID(row.FileID.trim())) {
            retained.Add(row.FileID.trim());
        }
        if (typeof row?.Content === 'string' && row.Content.length > 0) {
            const matches = row.Content.match(uuidRe);
            if (matches) {
                for (const id of matches) {
                    retained.Add(id);
                }
            }
        }
        if (typeof row?.Configuration === 'string' && row.Configuration.trim().startsWith('{')) {
            try {
                const parsed: unknown = JSON.parse(row.Configuration);
                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                    const managedList = (parsed as { managedVideoFileIds?: unknown }).managedVideoFileIds;
                    if (Array.isArray(managedList)) {
                        for (const entry of managedList) {
                            if (typeof entry === 'string' && IsValidUUID(entry.trim())) {
                                managed.Add(entry.trim());
                            }
                        }
                    }
                }
            } catch {
                // Ignore malformed Configuration JSON on non-managed versions
            }
        }
    }
    return { Retained: retained, Managed: managed };
}

function resolveGovernedLinkActor(
    contextUser: UserInfo,
    systemUser: UserInfo | null,
    provider: IMetadataProvider,
): UserInfo {
    if (systemUser) {
        return systemUser;
    }
    const linksEntity = provider?.EntityByName?.('MJ: File Entity Record Links');
    const perms = linksEntity ? linksEntity.GetUserPermisions(contextUser) : null;
    if (perms?.CanCreate && perms?.CanDelete) {
        return contextUser;
    }
    throw new Error(
        'Artifact file link synchronization is unavailable: system user is not configured.',
    );
}

async function loadCallerReadableFileIds(
    fileIds: ReadonlyArray<string>,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<UUIDSet> {
    const readable = new UUIDSet();
    if (fileIds.length === 0) {
        return readable;
    }
    const inList = fileIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<{ ID: string }>(
        {
            EntityName: 'MJ: Files',
            ExtraFilter: `ID IN (${inList})`,
            Fields: ['ID'],
            MaxRows: fileIds.length,
            SkipTotalRowCount: true,
            ResultType: 'simple',
        },
        contextUser,
    );
    if (!res.Success || !Array.isArray(res.Results)) {
        throw new Error(
            `Failed verifying caller read access on MJ: Files: ${
                res.ErrorMessage ?? 'RunView returned Success=false'
            }`,
        );
    }
    for (const row of res.Results) {
        if (row?.ID && IsValidUUID(row.ID)) {
            readable.Add(row.ID);
        }
    }
    return readable;
}

function dedupeValidFileIds(ids: ReadonlyArray<string>): string[] {
    const seen = new UUIDSet();
    const out: string[] = [];
    for (const raw of ids) {
        const trimmed = raw?.trim();
        if (trimmed && IsValidUUID(trimmed) && !seen.Has(trimmed)) {
            seen.Add(trimmed);
            out.push(trimmed);
        }
    }
    return out;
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
