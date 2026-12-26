import {
    LogError,
    Metadata,
    RunView,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import { EscapeSQLString } from '@memberjunction/global';
import type {
    MJFileEntity,
    MJMeetingProviderAccountEntity,
} from '@memberjunction/core-entities';
import {
    FileStorageBase,
    FileStorageEngine,
    StorageAccessEvaluator,
} from '@memberjunction/storage';
import {
    BaseTranscriptSource,
    LoadActiveMeetingProvider,
    ResolveTranscriptSourceDriver,
    TranscriptAuthorizationError,
    type AuthorizedRecordingSession,
    type TranscriptMeetingRequest,
    type TranscriptRetrievalOptions,
} from './base-transcript-source.js';
import {
    BuildRecordingStoragePathsForBatch,
    NormalizeBaseDirectory,
    type ResolvedRecordingPath,
} from './meeting-recording-naming.js';
import {
    MatchesMediaSelection,
    type FailedMeetingRecordingItem,
    type MeetingRecordingDescriptor,
    type MeetingRecordingStorageOptions,
    type MeetingRecordingSyncResult,
    type SkippedMeetingRecordingItem,
    type SyncedMeetingRecordingItem,
} from './meeting-recording-types.js';
import { MeetingProviderEngine } from '../engine/meeting-provider-engine.js';

const FILES_ENTITY_NAME = 'MJ: Files' as const;

/** Resolved target MJStorage account & initialized driver ready for uploads. */
export interface ResolvedRecordingStorageTarget {
    AccountID: string;
    AccountName: string;
    ProviderID: string;
    Driver: FileStorageBase;
}

/** Input passed when registering an uploaded recording in `MJ: Files`. */
export interface RegisterSyncedRecordingFileInput {
    FileName: string;
    StoragePath: string;
    MimeType: string;
    ProviderID: string;
    Description?: string;
    ContextUser: UserInfo;
    MetadataProvider?: IMetadataProvider;
}

/**
 * Storage adapter seam for `MeetingRecordingSyncService` (injectable for deterministic unit tests).
 */
export interface IMeetingRecordingStorageAdapter {
    ResolveTarget(
        options: Pick<MeetingRecordingStorageOptions, 'StorageAccountID' | 'StorageAccountName'>,
        contextUser: UserInfo,
        metadataProvider?: IMetadataProvider
    ): Promise<ResolvedRecordingStorageTarget>;

    AssertPathWritable(
        target: ResolvedRecordingStorageTarget,
        storagePath: string,
        contextUser: UserInfo,
        metadataProvider?: IMetadataProvider
    ): Promise<void>;

    RegisterMJFile(input: RegisterSyncedRecordingFileInput): Promise<string | null>;

    /** Looks up an existing `MJ: Files` row for `(providerID, storagePath)`, returning its ID or `null`. */
    FindExistingMJFile?(
        providerID: string,
        storagePath: string,
        contextUser: UserInfo,
        metadataProvider?: IMetadataProvider
    ): Promise<string | null>;
}

/**
 * Default MJStorage adapter using `FileStorageEngine` + `StorageAccessEvaluator` (`Write` account
 * gate + tracked-file readability check) and `MJ: Files` entity registration.
 */
export class DefaultMeetingRecordingStorageAdapter implements IMeetingRecordingStorageAdapter {
    public async ResolveTarget(
        options: Pick<MeetingRecordingStorageOptions, 'StorageAccountID' | 'StorageAccountName'>,
        contextUser: UserInfo,
        metadataProvider?: IMetadataProvider
    ): Promise<ResolvedRecordingStorageTarget> {
        const accountIdInput = options.StorageAccountID?.trim() || null;
        const accountNameInput = options.StorageAccountName?.trim() || null;
        if (!accountIdInput && !accountNameInput) {
            throw new Error(
                'Either StorageAccountID, StorageAccountName, or MeetingProviderAccount.DefaultStorageAccountID is required to sync meeting recordings.'
            );
        }

        await FileStorageEngine.Instance.Config(false, contextUser, metadataProvider);

        let accountId = accountIdInput;
        if (!accountId && accountNameInput) {
            const byName = FileStorageEngine.Instance.GetAccountByName(accountNameInput);
            accountId = byName?.ID ?? null;
        }

        const resolved = accountId ? FileStorageEngine.Instance.GetAccountWithProvider(accountId) : null;
        if (!accountId || !resolved) {
            throw new Error(
                `Target MJStorage account '${accountIdInput ?? accountNameInput}' was not found or is unavailable.`
            );
        }

        // Enforce per-call Write permission on the target MJStorage account before initializing its driver.
        await StorageAccessEvaluator.Instance.AssertAccountAccess(
            resolved.account.ID,
            contextUser,
            'Write',
            metadataProvider
        );

        const driver = await FileStorageEngine.Instance.GetDriver(resolved.account.ID, contextUser);
        return {
            AccountID: resolved.account.ID,
            AccountName: resolved.account.Name,
            ProviderID: resolved.provider.ID,
            Driver: driver,
        };
    }

    public async AssertPathWritable(
        target: ResolvedRecordingStorageTarget,
        storagePath: string,
        contextUser: UserInfo,
        metadataProvider?: IMetadataProvider
    ): Promise<void> {
        await StorageAccessEvaluator.Instance.AssertTrackedObjectsReadable(
            target.ProviderID,
            [storagePath],
            contextUser,
            metadataProvider,
            target.Driver
        );
    }

    public async RegisterMJFile(input: RegisterSyncedRecordingFileInput): Promise<string | null> {
        const md = input.MetadataProvider ?? Metadata.Provider;
        const fileEntity = await md.GetEntityObject<MJFileEntity>(FILES_ENTITY_NAME, input.ContextUser);
        fileEntity.NewRecord();
        fileEntity.Name = input.FileName;
        fileEntity.ContentType = input.MimeType;
        fileEntity.ProviderID = input.ProviderID;
        fileEntity.ProviderKey = input.StoragePath;
        fileEntity.Status = 'Uploaded';
        if (input.Description) {
            fileEntity.Description = input.Description;
        }

        const saved = await fileEntity.Save();
        if (!saved) {
            const msg = fileEntity.LatestResult?.CompleteMessage ?? 'unknown error';
            LogError(`DefaultMeetingRecordingStorageAdapter: failed to save MJ: Files row: ${msg}`);
            throw new Error(`Failed to register MJ: Files record for '${input.StoragePath}': ${msg}`);
        }
        return fileEntity.ID;
    }

    public async FindExistingMJFile(
        providerID: string,
        storagePath: string,
        contextUser: UserInfo,
        metadataProvider?: IMetadataProvider
    ): Promise<string | null> {
        const rv = metadataProvider ? RunView.FromMetadataProvider(metadataProvider) : new RunView();
        const result = await rv.RunView<{ ID: string }>(
            {
                EntityName: FILES_ENTITY_NAME,
                ExtraFilter: `ProviderID = '${EscapeSQLString(providerID)}' AND ProviderKey = '${EscapeSQLString(storagePath)}'`,
                Fields: ['ID'],
                MaxRows: 1,
                ResultType: 'simple',
            },
            contextUser
        );
        if (!result.Success || !result.Results || result.Results.length === 0) {
            return null;
        }
        return result.Results[0].ID ?? null;
    }
}

/** Options accepted by {@link MeetingRecordingSyncService.SyncRecordings} and {@link SyncMeetingRecordings}. */
export interface MeetingRecordingSyncOptions {
    Storage: MeetingRecordingStorageOptions;
    Retrieval?: TranscriptRetrievalOptions;
    StorageAdapter?: IMeetingRecordingStorageAdapter;
    MetadataProvider?: IMetadataProvider;
    /** Optional explicit driver override (used by callers that already instantiated a driver, or unit tests). */
    SourceDriver?: BaseTranscriptSource;
    /** Optional pre-authorized session reused from an immediately preceding transcript retrieval. */
    PreAuthorizedSession?: AuthorizedRecordingSession;
}

/**
 * Merges `MJ: Meeting Provider Accounts` defaults (`DefaultStorageAccountID`, `DefaultBaseDirectory`,
 * and parsed `Configuration` JSON) underneath explicit caller-provided {@link MeetingRecordingStorageOptions}.
 */
export function MergeRecordingStorageOptionsWithAccount(
    explicitOptions: MeetingRecordingStorageOptions,
    account: MJMeetingProviderAccountEntity | null | undefined
): MeetingRecordingStorageOptions {
    if (!account) {
        return explicitOptions;
    }

    const accountConfig = MeetingProviderEngine.Instance.ParseAccountConfiguration(account);
    return {
        MediaSelection:
            explicitOptions.MediaSelection ?? accountConfig.DefaultMediaSelection ?? 'none',
        StorageAccountID:
            explicitOptions.StorageAccountID?.trim() ||
            (!explicitOptions.StorageAccountName?.trim() ? account.DefaultStorageAccountID ?? undefined : undefined),
        StorageAccountName: explicitOptions.StorageAccountName?.trim() || undefined,
        BaseDirectory:
            explicitOptions.BaseDirectory !== undefined
                ? explicitOptions.BaseDirectory
                : account.DefaultBaseDirectory ?? undefined,
        CreateMeetingDirectory:
            explicitOptions.CreateMeetingDirectory ?? accountConfig.CreateMeetingDirectory,
        DirectoryMode: explicitOptions.DirectoryMode ?? accountConfig.DirectoryMode,
        SubdirectoryTemplate:
            explicitOptions.SubdirectoryTemplate ?? accountConfig.SubdirectoryTemplate,
        FileNameTemplate: explicitOptions.FileNameTemplate ?? accountConfig.FileNameTemplate,
        AudioFileNameTemplate:
            explicitOptions.AudioFileNameTemplate ?? accountConfig.AudioFileNameTemplate,
        VideoFileNameTemplate:
            explicitOptions.VideoFileNameTemplate ?? accountConfig.VideoFileNameTemplate,
        TranscriptFileNameTemplate:
            explicitOptions.TranscriptFileNameTemplate ?? accountConfig.TranscriptFileNameTemplate,
        AppendDate: explicitOptions.AppendDate ?? accountConfig.AppendDate,
        DateFormat: explicitOptions.DateFormat ?? accountConfig.DateFormat,
        RegisterMJFile: explicitOptions.RegisterMJFile ?? accountConfig.RegisterMJFile,
        SkipExisting: explicitOptions.SkipExisting ?? accountConfig.SkipExisting,
        MaxFileSizeBytes: explicitOptions.MaxFileSizeBytes ?? accountConfig.MaxFileSizeBytes,
    };
}

/**
 * Orchestrates downloading cloud audio/video recordings from a meeting platform into MJStorage
 * with deterministic path/naming templates, `SkipExisting` idempotency, SSRF/size-cap enforcement,
 * and optional `MJ: Files` registration.
 */
export class MeetingRecordingSyncService {
    private readonly storageAdapter: IMeetingRecordingStorageAdapter;

    constructor(storageAdapter: IMeetingRecordingStorageAdapter = new DefaultMeetingRecordingStorageAdapter()) {
        this.storageAdapter = storageAdapter;
    }

    public async SyncRecordings(
        request: TranscriptMeetingRequest,
        contextUser: UserInfo,
        options: MeetingRecordingSyncOptions
    ): Promise<MeetingRecordingSyncResult> {
        if (!contextUser || !contextUser.ID?.trim()) {
            throw new TranscriptAuthorizationError(
                'Authenticated contextUser is required to sync meeting recordings.'
            );
        }

        const effectiveAdapter = options.StorageAdapter ?? this.storageAdapter;
        const metadataProvider = options.MetadataProvider ?? options.Retrieval?.MetadataProvider;

        if (options.Storage.MediaSelection === 'none') {
            return this.buildEmptyResult(
                'Skipped',
                null,
                null,
                null,
                NormalizeBaseDirectory(options.Storage.BaseDirectory),
                'Recording sync skipped because MediaSelection is "none".'
            );
        }

        // 1. Resolve driver + authorized session (enforcing per-user OAuth precedence & OrgCredential attendee gate)
        const resolvedDriver = await this.resolveDriverAndSession(
            request,
            contextUser,
            options,
            metadataProvider
        );
        if ('EarlyResult' in resolvedDriver) {
            return resolvedDriver.EarlyResult;
        }

        const { Driver, Session, ProviderAccount } = resolvedDriver;

        // 2. Merge account-level storage defaults underneath explicit call options
        const mergedStorage = MergeRecordingStorageOptionsWithAccount(options.Storage, ProviderAccount);
        const normalizedBaseDir = NormalizeBaseDirectory(mergedStorage.BaseDirectory);

        if (mergedStorage.MediaSelection === 'none') {
            return this.buildEmptyResult(
                'Skipped',
                Session.MeetingProviderID,
                ProviderAccount?.ID ?? null,
                Session.CredentialMode,
                normalizedBaseDir,
                'Recording sync skipped because MediaSelection is "none".'
            );
        }

        // 3. Fetch recording catalog and filter by MediaSelection
        const catalog = await Driver.FetchRecordingCatalog(
            request,
            Session.Credential,
            contextUser,
            Session.PinnedInstance
        );
        const matching = catalog.filter((item) =>
            MatchesMediaSelection(item.MediaKind, mergedStorage.MediaSelection)
        );

        if (matching.length === 0) {
            return this.buildEmptyResult(
                'NoMatchingRecordings',
                Session.MeetingProviderID,
                ProviderAccount?.ID ?? null,
                Session.CredentialMode,
                normalizedBaseDir,
                `No recordings matched MediaSelection='${mergedStorage.MediaSelection}' on '${Driver.ProviderDisplayName}'.`
            );
        }

        // 4. Resolve and authorize target MJStorage account
        const storageTarget = await effectiveAdapter.ResolveTarget(
            mergedStorage,
            contextUser,
            metadataProvider
        );

        // 5. Build deterministic, collision-free storage paths for the batch
        const resolvedPaths = BuildRecordingStoragePathsForBatch(
            matching,
            {
                Title: Session.PinnedInstance?.Title ?? request.Title ?? `${Driver.ProviderDisplayName} Meeting`,
                Provider: Driver.ProviderDisplayName,
                MeetingID: Session.PinnedInstance?.InstanceID ?? request.ExternalMeetingID ?? null,
                FallbackDate: request.StartsAt ?? new Date(),
            },
            mergedStorage
        );

        // 6. Transfer each matching recording
        const transferResult = await this.transferBatch({
            Descriptors: matching,
            ResolvedPaths: resolvedPaths,
            SourceDriver: Driver,
            Session,
            StorageTarget: storageTarget,
            StorageAdapter: effectiveAdapter,
            StorageOptions: mergedStorage,
            ContextUser: contextUser,
            MetadataProvider: metadataProvider,
        });

        const status = this.computeFinalStatus(
            transferResult.Synced.length,
            transferResult.Skipped.length,
            transferResult.Failed.length
        );

        return {
            Status: status,
            MeetingProviderID: Session.MeetingProviderID,
            MeetingProviderAccountID: ProviderAccount?.ID ?? null,
            CredentialMode: Session.CredentialMode,
            StorageAccountID: storageTarget.AccountID,
            StorageAccountName: storageTarget.AccountName,
            BaseDirectory: normalizedBaseDir,
            Synced: transferResult.Synced,
            Skipped: transferResult.Skipped,
            Failed: transferResult.Failed,
            TotalBytesUploaded: transferResult.TotalBytesUploaded,
            Message: this.buildSummaryMessage(
                Driver.ProviderDisplayName,
                transferResult.Synced.length,
                transferResult.Skipped.length,
                transferResult.Failed.length
            ),
        };
    }

    private async resolveDriverAndSession(
        request: TranscriptMeetingRequest,
        contextUser: UserInfo,
        options: MeetingRecordingSyncOptions,
        metadataProvider?: IMetadataProvider
    ): Promise<
        | { EarlyResult: MeetingRecordingSyncResult }
        | {
              Driver: BaseTranscriptSource;
              Session: AuthorizedRecordingSession;
              ProviderAccount: MJMeetingProviderAccountEntity | null;
          }
    > {
        const normalizedBaseDir = NormalizeBaseDirectory(options.Storage.BaseDirectory);
        let driver = options.SourceDriver ?? null;
        let providerEntity = null;

        if (!driver) {
            providerEntity = await LoadActiveMeetingProvider(request, contextUser, metadataProvider);
            if (!providerEntity) {
                return {
                    EarlyResult: this.buildEmptyResult(
                        'UnsupportedProvider',
                        null,
                        null,
                        null,
                        normalizedBaseDir,
                        'Could not resolve an active MJ: Meeting Providers record from JoinUrl, MeetingProviderCode, or MeetingProviderID.'
                    ),
                };
            }

            const driverKey = providerEntity.TranscriptDriverClass?.trim() || null;
            if (!driverKey) {
                return {
                    EarlyResult: this.buildEmptyResult(
                        'UnsupportedProvider',
                        providerEntity.ID,
                        null,
                        null,
                        normalizedBaseDir,
                        `Meeting provider '${providerEntity.Name}' does not have a TranscriptDriverClass configured.`
                    ),
                };
            }

            driver = ResolveTranscriptSourceDriver(driverKey);
            if (!driver) {
                return {
                    EarlyResult: this.buildEmptyResult(
                        'UnsupportedProvider',
                        providerEntity.ID,
                        null,
                        null,
                        normalizedBaseDir,
                        `Transcript/recording driver '${driverKey}' for provider '${providerEntity.Name}' is not registered.`
                    ),
                };
            }
        }

        const session =
            options.PreAuthorizedSession ??
            (await driver.ResolveAuthorizedRecordingSession(request, providerEntity, contextUser, {
                ...(options.Retrieval ?? {}),
                MetadataProvider: metadataProvider,
                MeetingProviderAccountID:
                    options.Retrieval?.MeetingProviderAccountID ?? request.MeetingProviderAccountID,
            }));

        if (session.Status !== 'Authorized') {
            return {
                EarlyResult: this.buildEmptyResult(
                    session.Status,
                    session.MeetingProviderID,
                    null,
                    session.CredentialMode,
                    normalizedBaseDir,
                    session.Message
                ),
            };
        }

        const providerAccount = await this.resolveProviderAccountForDefaults(
            session,
            request,
            contextUser,
            metadataProvider
        );

        return {
            Driver: driver,
            Session: session,
            ProviderAccount: providerAccount,
        };
    }

    private async resolveProviderAccountForDefaults(
        session: AuthorizedRecordingSession,
        request: TranscriptMeetingRequest,
        contextUser: UserInfo,
        metadataProvider?: IMetadataProvider
    ): Promise<MJMeetingProviderAccountEntity | null> {
        if (session.Credential?.ProviderAccount) {
            return session.Credential.ProviderAccount;
        }
        const explicitId = request.MeetingProviderAccountID?.trim() || null;
        const providerId = session.MeetingProviderID;
        if (!explicitId && !providerId) {
            return null;
        }
        try {
            await MeetingProviderEngine.Instance.Config(false, contextUser, metadataProvider);
            if (explicitId) {
                const found = MeetingProviderEngine.Instance.GetAccountByID(explicitId);
                return found && found.Status === 'Active' ? found : null;
            }
            return MeetingProviderEngine.Instance.GetDefaultAccountForProvider(providerId) ?? null;
        } catch {
            // Engine defaults are strictly optional when explicit options are supplied.
            return null;
        }
    }

    private async transferBatch(params: {
        Descriptors: readonly MeetingRecordingDescriptor[];
        ResolvedPaths: readonly ResolvedRecordingPath[];
        SourceDriver: BaseTranscriptSource;
        Session: AuthorizedRecordingSession;
        StorageTarget: ResolvedRecordingStorageTarget;
        StorageAdapter: IMeetingRecordingStorageAdapter;
        StorageOptions: MeetingRecordingStorageOptions;
        ContextUser: UserInfo;
        MetadataProvider?: IMetadataProvider;
    }): Promise<{
        Synced: SyncedMeetingRecordingItem[];
        Skipped: SkippedMeetingRecordingItem[];
        Failed: FailedMeetingRecordingItem[];
        TotalBytesUploaded: number;
    }> {
        const synced: SyncedMeetingRecordingItem[] = [];
        const skipped: SkippedMeetingRecordingItem[] = [];
        const failed: FailedMeetingRecordingItem[] = [];
        let totalBytesUploaded = 0;

        const skipExisting = params.StorageOptions.SkipExisting !== false;
        const registerMJFile = params.StorageOptions.RegisterMJFile !== false;

        for (let i = 0; i < params.Descriptors.length; i++) {
            const descriptor = params.Descriptors[i];
            const resolvedPath = params.ResolvedPaths[i];
            try {
                if (skipExisting) {
                    const exists = await params.StorageTarget.Driver.ObjectExists(resolvedPath.FullPath);
                    if (exists) {
                        if (registerMJFile && typeof params.StorageAdapter.FindExistingMJFile === 'function') {
                            const existingFileId = await params.StorageAdapter.FindExistingMJFile(
                                params.StorageTarget.ProviderID,
                                resolvedPath.FullPath,
                                params.ContextUser,
                                params.MetadataProvider
                            );
                            if (!existingFileId) {
                                await params.StorageAdapter.AssertPathWritable(
                                    params.StorageTarget,
                                    resolvedPath.FullPath,
                                    params.ContextUser,
                                    params.MetadataProvider
                                );
                                const repairedFileId = await params.StorageAdapter.RegisterMJFile({
                                    FileName: resolvedPath.FileName,
                                    StoragePath: resolvedPath.FullPath,
                                    MimeType: descriptor.MimeType,
                                    ProviderID: params.StorageTarget.ProviderID,
                                    Description: `${params.SourceDriver.ProviderDisplayName} meeting ${descriptor.MediaKind} recording (${descriptor.RecordingType})`,
                                    ContextUser: params.ContextUser,
                                    MetadataProvider: params.MetadataProvider,
                                });
                                synced.push({
                                    ProviderRecordingID: descriptor.ProviderRecordingID,
                                    MediaKind: descriptor.MediaKind,
                                    RecordingType: descriptor.RecordingType,
                                    StoragePath: resolvedPath.FullPath,
                                    FileName: resolvedPath.FileName,
                                    MimeType: descriptor.MimeType,
                                    SizeBytes: descriptor.SizeBytes ?? 0,
                                    MJFileID: repairedFileId,
                                    RecordingStart: descriptor.RecordingStart,
                                    RecordingEnd: descriptor.RecordingEnd,
                                    DurationMs: descriptor.DurationMs,
                                });
                                continue;
                            }
                        }
                        skipped.push({
                            ProviderRecordingID: descriptor.ProviderRecordingID,
                            MediaKind: descriptor.MediaKind,
                            RecordingType: descriptor.RecordingType,
                            StoragePath: resolvedPath.FullPath,
                            Reason: 'AlreadyExists',
                        });
                        continue;
                    }
                }

                await params.StorageAdapter.AssertPathWritable(
                    params.StorageTarget,
                    resolvedPath.FullPath,
                    params.ContextUser,
                    params.MetadataProvider
                );

                const downloaded = await params.SourceDriver.DownloadRecordingContent(
                    descriptor,
                    params.Session.Credential,
                    params.ContextUser,
                    params.StorageOptions.MaxFileSizeBytes
                );

                // An object already at the path is not this run's to delete when registration fails.
                const objectExisted =
                    registerMJFile && (await params.StorageTarget.Driver.ObjectExists(resolvedPath.FullPath));

                const uploaded = await params.StorageTarget.Driver.PutObject(
                    resolvedPath.FullPath,
                    downloaded.Buffer,
                    downloaded.MimeType,
                    {
                        meetingProvider: params.SourceDriver.ProviderDisplayName,
                        providerRecordingId: descriptor.ProviderRecordingID,
                        mediaKind: descriptor.MediaKind,
                        recordingType: descriptor.RecordingType,
                    }
                );
                if (!uploaded) {
                    throw new Error(
                        `Storage driver PutObject returned false for '${resolvedPath.FullPath}'.`
                    );
                }

                let mjFileId: string | null = null;
                if (registerMJFile) {
                    try {
                        mjFileId = await params.StorageAdapter.RegisterMJFile({
                            FileName: resolvedPath.FileName,
                            StoragePath: resolvedPath.FullPath,
                            MimeType: downloaded.MimeType,
                            ProviderID: params.StorageTarget.ProviderID,
                            Description: `${params.SourceDriver.ProviderDisplayName} meeting ${descriptor.MediaKind} recording (${descriptor.RecordingType})`,
                            ContextUser: params.ContextUser,
                            MetadataProvider: params.MetadataProvider,
                        });
                    } catch (registerErr) {
                        if (!objectExisted && typeof params.StorageTarget.Driver.DeleteObject === 'function') {
                            try {
                                await params.StorageTarget.Driver.DeleteObject(resolvedPath.FullPath);
                            } catch (cleanupErr) {
                                LogError(
                                    `MeetingRecordingSyncService: compensating DeleteObject failed for '${resolvedPath.FullPath}': ${cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr)}`
                                );
                            }
                        }
                        throw registerErr;
                    }
                }

                totalBytesUploaded += downloaded.SizeBytes;
                synced.push({
                    ProviderRecordingID: descriptor.ProviderRecordingID,
                    MediaKind: descriptor.MediaKind,
                    RecordingType: descriptor.RecordingType,
                    StoragePath: resolvedPath.FullPath,
                    FileName: resolvedPath.FileName,
                    MimeType: downloaded.MimeType,
                    SizeBytes: downloaded.SizeBytes,
                    MJFileID: mjFileId,
                    RecordingStart: descriptor.RecordingStart,
                    RecordingEnd: descriptor.RecordingEnd,
                    DurationMs: descriptor.DurationMs,
                });
            } catch (error) {
                failed.push({
                    ProviderRecordingID: descriptor.ProviderRecordingID,
                    MediaKind: descriptor.MediaKind,
                    RecordingType: descriptor.RecordingType,
                    StoragePath: resolvedPath.FullPath,
                    ErrorMessage: error instanceof Error ? error.message : String(error),
                });
            }
        }

        return {
            Synced: synced,
            Skipped: skipped,
            Failed: failed,
            TotalBytesUploaded: totalBytesUploaded,
        };
    }

    private computeFinalStatus(
        syncedCount: number,
        skippedCount: number,
        failedCount: number
    ): MeetingRecordingSyncResult['Status'] {
        if (failedCount === 0) {
            return 'Synced';
        }
        return syncedCount > 0 || skippedCount > 0 ? 'PartialSuccess' : 'PartialSuccess';
    }

    private buildSummaryMessage(
        providerName: string,
        syncedCount: number,
        skippedCount: number,
        failedCount: number
    ): string {
        return `Synced ${syncedCount} recording(s), skipped ${skippedCount}, failed ${failedCount} from '${providerName}'.`;
    }

    private buildEmptyResult(
        status: MeetingRecordingSyncResult['Status'],
        meetingProviderId: string | null,
        meetingProviderAccountId: string | null,
        credentialMode: MeetingRecordingSyncResult['CredentialMode'],
        baseDirectory: string,
        message: string
    ): MeetingRecordingSyncResult {
        return {
            Status: status,
            MeetingProviderID: meetingProviderId,
            MeetingProviderAccountID: meetingProviderAccountId,
            CredentialMode: credentialMode,
            StorageAccountID: null,
            StorageAccountName: null,
            BaseDirectory: baseDirectory,
            Synced: [],
            Skipped: [],
            Failed: [],
            TotalBytesUploaded: 0,
            Message: message,
        };
    }
}

/**
 * High-level service entrypoint for syncing meeting cloud recordings into MJStorage.
 */
export async function SyncMeetingRecordings(
    request: TranscriptMeetingRequest,
    contextUser: UserInfo,
    options: MeetingRecordingSyncOptions
): Promise<MeetingRecordingSyncResult> {
    const service = new MeetingRecordingSyncService(options.StorageAdapter);
    return service.SyncRecordings(request, contextUser, options);
}
