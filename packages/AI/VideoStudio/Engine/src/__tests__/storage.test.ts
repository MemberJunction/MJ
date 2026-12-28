import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    EntityInfo,
    EntityPermissionType,
    IMetadataProvider,
    IRunViewProvider,
    RunViewParams,
    RunViewResult,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    ArtifactPermissionEngine,
    MJFileEntity,
    MJFileStorageAccountEntity,
    MJFileStorageProviderEntity,
} from '@memberjunction/core-entities';
import { FileStorageBase, FileStorageEngine, StorageAccessEvaluator } from '@memberjunction/storage';
import {
    LinkStoredFileToEntityRecord,
    StoreFile,
} from '../storage.js';

const SYSTEM_USER_ID = '00000000-0000-4000-8000-000000000001';
const CLAIRE_USER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222';
const ARTIFACT_ENTITY_ID = 'f48d2341-8667-40bb-bca8-87d7f80e16cd';
const RENDITION_ENTITY_ID = '81e9ff8b-4569-43c5-adc9-55c24988feb5';
const CONVERSATION_DETAIL_ENTITY_ID = 'b46e1990-487d-45d6-b91e-a77d58ed0229';
const FILE_LINK_ENTITY_ID = '11111111-2222-4333-8444-555555555555';
const ARTIFACT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const RENDITION_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
const CONVERSATION_DETAIL_ID = 'dddddddd-1111-4111-8111-111111111111';
const FILE_ID = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';
const EXISTING_LINK_ID = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1';
const CREATED_LINK_ID = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd2';
const ACCOUNT_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1';

function makeUser(id: string, email: string): UserInfo {
    const user = new UserInfo();
    user.ID = id;
    user.Email = email;
    user.Name = email;
    user.IsActive = true;
    return user;
}

interface MockEntityInfoOptions {
    canRead?: boolean;
    canCreate?: boolean;
    canUpdate?: boolean;
    canDelete?: boolean;
    baseView?: string;
    schemaName?: string;
    rowFilterHandler?: (user: UserInfo, type: EntityPermissionType, returnPrefix: string) => string;
}

function makeEntityInfo(
    id: string,
    name: string,
    canUpdateOrOpts: boolean | MockEntityInfoOptions = false,
): EntityInfo {
    const opts: MockEntityInfoOptions =
        typeof canUpdateOrOpts === 'boolean' ? { canUpdate: canUpdateOrOpts } : canUpdateOrOpts;
    return {
        ID: id,
        Name: name,
        BaseView: opts.baseView,
        SchemaName: opts.schemaName ?? '__mj',
        PrimaryKeys: [{ Name: 'ID', IsPrimaryKey: true }],
        FirstPrimaryKey: { Name: 'ID', IsPrimaryKey: true },
        GetUserPermisions: () => ({
            CanRead: opts.canRead ?? true,
            CanCreate: opts.canCreate ?? false,
            CanUpdate: opts.canUpdate ?? false,
            CanDelete: opts.canDelete ?? false,
        }),
        GetEffectiveRowFilterWhereClause: (user: UserInfo, type: EntityPermissionType, returnPrefix: string) =>
            opts.rowFilterHandler ? opts.rowFilterHandler(user, type, returnPrefix) : '',
    } as unknown as EntityInfo;
}

interface SavedLinkCapture {
    FileID?: string;
    EntityID?: string;
    RecordID?: string;
    User?: UserInfo;
}

interface DeletedFileCapture {
    FileID: string;
    User?: UserInfo;
}

function createMockProvider(options: {
    entities: EntityInfo[];
    runViewHandler: (params: RunViewParams, contextUser?: UserInfo) => Promise<RunViewResult>;
    savedLinks: SavedLinkCapture[];
    saveLinkResult?: boolean;
    deletedFiles?: DeletedFileCapture[];
    deleteFileHandler?: (fileId: string, contextUser?: UserInfo) => Promise<boolean>;
    rewriteRowFilter?: (
        clause: string,
        entityInfo: EntityInfo,
        targetRelationName: string,
        targetSchemaName?: string,
        contextUser?: UserInfo,
    ) => string;
}): IMetadataProvider & IRunViewProvider {
    const byName = new Map<string, EntityInfo>();
    for (const entity of options.entities) {
        byName.set(entity.Name.toLowerCase(), entity);
    }
    const providerObj: Record<string, unknown> = {
        ProviderType: 'Database',
        Entities: options.entities,
        EntityByName: (name: string) => byName.get(name.trim().toLowerCase()),
        RunView: (async <T>(params: RunViewParams, contextUser?: UserInfo): Promise<RunViewResult<T>> => {
            return (await options.runViewHandler(params, contextUser)) as RunViewResult<T>;
        }) as IRunViewProvider['RunView'],
        GetEntityObject: async <T>(entityName: string, contextUser?: UserInfo): Promise<T> => {
            if (entityName === 'MJ: Files') {
                let loadedId = '';
                const fileRecord: Record<string, unknown> = {
                    ID: '',
                    Load: async (id: string) => {
                        loadedId = id;
                        fileRecord.ID = id;
                        return true;
                    },
                    LatestResult: { Success: true, CompleteMessage: 'mock file delete error' },
                    Delete: async () => {
                        const ok = options.deleteFileHandler
                            ? await options.deleteFileHandler(loadedId, contextUser)
                            : true;
                        if (ok) {
                            options.deletedFiles?.push({ FileID: loadedId, User: contextUser });
                        }
                        return ok;
                    },
                };
                return fileRecord as unknown as T;
            }
            if (entityName !== 'MJ: File Entity Record Links') {
                throw new Error(`Unexpected GetEntityObject('${entityName}')`);
            }
            const record: Record<string, unknown> = {
                ID: CREATED_LINK_ID,
                FileID: '',
                EntityID: '',
                RecordID: '',
                NewRecord: () => undefined,
                LatestResult: { Success: options.saveLinkResult ?? true, CompleteMessage: 'mock save error' },
                Save: async () => {
                    if (options.saveLinkResult === false) {
                        return false;
                    }
                    options.savedLinks.push({
                        FileID: String(record.FileID),
                        EntityID: String(record.EntityID),
                        RecordID: String(record.RecordID),
                        User: contextUser,
                    });
                    return true;
                },
            };
            return record as unknown as T;
        },
    };
    if (options.rewriteRowFilter) {
        providerObj.RewriteRowFilterForTargetRelation = options.rewriteRowFilter;
    }
    return providerObj as unknown as IMetadataProvider & IRunViewProvider;
}

describe('VideoStudio storage: LinkStoredFileToEntityRecord & trusted system upload', () => {
    const systemUser = makeUser(SYSTEM_USER_ID, 'system@icf.example');
    const claireUiOnly = makeUser(CLAIRE_USER_ID, 'claire.dubois@icf.example');
    const otherUser = makeUser(OTHER_USER_ID, 'viewer@icf.example');
    const artifactEntityInfo = makeEntityInfo(ARTIFACT_ENTITY_ID, 'MJ: Artifacts', false);
    const renditionEntityInfo = makeEntityInfo(RENDITION_ENTITY_ID, 'MJ: Artifact Renditions', false);
    const PROVIDER_ID = 'ffffffff-ffff-4fff-8fff-fffffffffff1';

    beforeEach(() => {
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);
        vi.spyOn(FileStorageEngine.Instance, 'ResolveFileObject').mockResolvedValue({
            Account: { ID: ACCOUNT_ID } as unknown as MJFileStorageAccountEntity,
            Driver: {} as unknown as never,
            ObjectKey: 'media/icf-briefing.mp4',
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe('LinkStoredFileToEntityRecord', () => {
        it('links a stored media file to an MJ: Artifacts record when caller has CanEdit and can read the file', async () => {
            vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
                ArtifactID: ARTIFACT_ID,
                CanRead: true,
                CanEdit: true,
                CanDelete: false,
                CanShare: false,
                Source: 'Owner',
                Reason: 'Owner',
            });

            const savedLinks: SavedLinkCapture[] = [];
            const provider = createMockProvider({
                entities: [artifactEntityInfo, renditionEntityInfo],
                savedLinks,
                runViewHandler: async (params) => {
                    if (params.EntityName === 'MJ: Files') {
                        return {
                            Success: true,
                            Results: [{ ProviderID: PROVIDER_ID, ProviderKey: 'media/icf-briefing.mp4', Name: 'icf-briefing.mp4' }],
                        } as RunViewResult;
                    }
                    return { Success: true, Results: [] } as RunViewResult;
                },
            });

            const linkId = await LinkStoredFileToEntityRecord({
                FileID: FILE_ID,
                EntityName: 'MJ: Artifacts',
                RecordID: ARTIFACT_ID,
                ContextUser: claireUiOnly,
                Provider: provider,
                UseTrustedSystemUser: true,
            });

            expect(linkId).toBe(CREATED_LINK_ID);
            expect(savedLinks).toHaveLength(1);
            expect(savedLinks[0]).toEqual({
                FileID: FILE_ID,
                EntityID: ARTIFACT_ENTITY_ID,
                RecordID: ARTIFACT_ID,
                User: systemUser,
            });
        });

        it('links a sidecar file to an MJ: Artifact Renditions record when caller is RequestedByUserID and can read the file', async () => {
            const savedLinks: SavedLinkCapture[] = [];
            const provider = createMockProvider({
                entities: [artifactEntityInfo, renditionEntityInfo],
                savedLinks,
                runViewHandler: async (params) => {
                    if (params.EntityName === 'MJ: Files') {
                        return {
                            Success: true,
                            Results: [{ ProviderID: PROVIDER_ID, ProviderKey: 'media/captions.vtt', Name: 'captions.vtt' }],
                        } as RunViewResult;
                    }
                    if (params.EntityName === 'MJ: Artifact Renditions') {
                        return {
                            Success: true,
                            Results: [
                                {
                                    ID: RENDITION_ID,
                                    RequestedByUserID: CLAIRE_USER_ID,
                                    SourceArtifactVersionID: ARTIFACT_ID,
                                },
                            ],
                        } as RunViewResult;
                    }
                    return { Success: true, Results: [] } as RunViewResult;
                },
            });

            const linkId = await LinkStoredFileToEntityRecord({
                FileID: FILE_ID,
                EntityName: 'MJ: Artifact Renditions',
                RecordID: RENDITION_ID,
                ContextUser: claireUiOnly,
                Provider: provider,
                UseTrustedSystemUser: true,
            });

            expect(linkId).toBe(CREATED_LINK_ID);
            expect(savedLinks[0].EntityID).toBe(RENDITION_ENTITY_ID);
            expect(savedLinks[0].RecordID).toBe(RENDITION_ID);
        });

        it('links a sidecar file to an MJ: Artifact Renditions record when a non-requester UI editor reaches the parent artifact via collection, containment, or delegate access (F-3)', async () => {
            const SOURCE_VERSION_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2';
            const OUTPUT_VERSION_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3';
            const OUTPUT_ARTIFACT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';

            vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockImplementation(
                async (_prov, targetArtifactId) => ({
                    ArtifactID: targetArtifactId,
                    CanRead: true,
                    CanEdit: targetArtifactId === ARTIFACT_ID || targetArtifactId === OUTPUT_ARTIFACT_ID,
                    CanDelete: false,
                    CanShare: false,
                    Source: 'Collection',
                    Reason: 'Shared collection editor access',
                }),
            );

            // Case 1: Non-requester editor with access via SourceArtifactVersionID (collection/containment/delegate)
            const savedLinksSource: SavedLinkCapture[] = [];
            const sourceProvider = createMockProvider({
                entities: [artifactEntityInfo, renditionEntityInfo],
                savedLinks: savedLinksSource,
                runViewHandler: async (params) => {
                    if (params.EntityName === 'MJ: Files') {
                        return {
                            Success: true,
                            Results: [{ ProviderID: PROVIDER_ID, ProviderKey: 'media/poster.jpg', Name: 'poster.jpg' }],
                        } as RunViewResult;
                    }
                    if (params.EntityName === 'MJ: Artifact Renditions') {
                        return {
                            Success: true,
                            Results: [
                                {
                                    ID: RENDITION_ID,
                                    RequestedByUserID: OTHER_USER_ID,
                                    SourceArtifactVersionID: SOURCE_VERSION_ID,
                                    OutputArtifactVersionID: null,
                                },
                            ],
                        } as RunViewResult;
                    }
                    if (params.EntityName === 'MJ: Artifact Versions') {
                        return {
                            Success: true,
                            Results: [{ ID: SOURCE_VERSION_ID, ArtifactID: ARTIFACT_ID }],
                        } as RunViewResult;
                    }
                    return { Success: true, Results: [] } as RunViewResult;
                },
            });

            const linkSource = await LinkStoredFileToEntityRecord({
                FileID: FILE_ID,
                EntityName: 'MJ: Artifact Renditions',
                RecordID: RENDITION_ID,
                ContextUser: claireUiOnly,
                Provider: sourceProvider,
                UseTrustedSystemUser: true,
            });
            expect(linkSource).toBe(CREATED_LINK_ID);
            expect(savedLinksSource).toHaveLength(1);

            // Case 2: Non-requester editor with edit access only via OutputArtifactVersionID
            const savedLinksOutput: SavedLinkCapture[] = [];
            const outputProvider = createMockProvider({
                entities: [artifactEntityInfo, renditionEntityInfo],
                savedLinks: savedLinksOutput,
                runViewHandler: async (params) => {
                    if (params.EntityName === 'MJ: Files') {
                        return {
                            Success: true,
                            Results: [{ ProviderID: PROVIDER_ID, ProviderKey: 'media/captions.vtt', Name: 'captions.vtt' }],
                        } as RunViewResult;
                    }
                    if (params.EntityName === 'MJ: Artifact Renditions') {
                        return {
                            Success: true,
                            Results: [
                                {
                                    ID: RENDITION_ID,
                                    RequestedByUserID: OTHER_USER_ID,
                                    SourceArtifactVersionID: SOURCE_VERSION_ID,
                                    OutputArtifactVersionID: OUTPUT_VERSION_ID,
                                },
                            ],
                        } as RunViewResult;
                    }
                    if (params.EntityName === 'MJ: Artifact Versions') {
                        if (params.ExtraFilter?.includes(OUTPUT_VERSION_ID)) {
                            return {
                                Success: true,
                                Results: [{ ID: OUTPUT_VERSION_ID, ArtifactID: OUTPUT_ARTIFACT_ID }],
                            } as RunViewResult;
                        }
                        return { Success: true, Results: [] } as RunViewResult;
                    }
                    return { Success: true, Results: [] } as RunViewResult;
                },
            });

            const linkOutput = await LinkStoredFileToEntityRecord({
                FileID: FILE_ID,
                EntityName: 'MJ: Artifact Renditions',
                RecordID: RENDITION_ID,
                ContextUser: claireUiOnly,
                Provider: outputProvider,
                UseTrustedSystemUser: true,
            });
            expect(linkOutput).toBe(CREATED_LINK_ID);
            expect(savedLinksOutput).toHaveLength(1);
        });

        it('returns existing link ID idempotently without creating duplicate links', async () => {
            vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
                ArtifactID: ARTIFACT_ID,
                CanRead: true,
                CanEdit: true,
                CanDelete: false,
                CanShare: false,
                Source: 'Owner',
                Reason: 'Owner',
            });

            const savedLinks: SavedLinkCapture[] = [];
            const provider = createMockProvider({
                entities: [artifactEntityInfo],
                savedLinks,
                runViewHandler: async (params) => {
                    if (params.EntityName === 'MJ: Files') {
                        return {
                            Success: true,
                            Results: [{ ProviderID: PROVIDER_ID, ProviderKey: 'media/icf-briefing.mp4', Name: 'icf-briefing.mp4' }],
                        } as RunViewResult;
                    }
                    if (params.EntityName === 'MJ: File Entity Record Links') {
                        return { Success: true, Results: [{ ID: EXISTING_LINK_ID }] } as RunViewResult;
                    }
                    return { Success: true, Results: [] } as RunViewResult;
                },
            });

            const linkId = await LinkStoredFileToEntityRecord({
                FileID: FILE_ID,
                EntityName: 'MJ: Artifacts',
                RecordID: ARTIFACT_ID,
                ContextUser: claireUiOnly,
                Provider: provider,
            });

            expect(linkId).toBe(EXISTING_LINK_ID);
            expect(savedLinks).toHaveLength(0);
        });

        it('refuses linking an unreadable FileID even when caller has CanEdit on the artifact and UseTrustedSystemUser is true', async () => {
            vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
                ArtifactID: ARTIFACT_ID,
                CanRead: true,
                CanEdit: true,
                CanDelete: false,
                CanShare: false,
                Source: 'Owner',
                Reason: 'Owner',
            });

            const victimFileId = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc9';
            const savedLinks: SavedLinkCapture[] = [];
            const runViewUsers: Array<{ entity: string; userId?: string }> = [];
            const provider = createMockProvider({
                entities: [artifactEntityInfo],
                savedLinks,
                runViewHandler: async (params, contextUser) => {
                    runViewUsers.push({ entity: params.EntityName ?? '', userId: contextUser?.ID });
                    // MJ: Files RLS hides another user's file from Claire
                    return { Success: true, Results: [] } as RunViewResult;
                },
            });

            await expect(
                LinkStoredFileToEntityRecord({
                    FileID: victimFileId,
                    EntityName: 'MJ: Artifacts',
                    RecordID: ARTIFACT_ID,
                    ContextUser: claireUiOnly,
                    Provider: provider,
                    UseTrustedSystemUser: true,
                }),
            ).rejects.toThrow(/read access/i);

            expect(savedLinks).toHaveLength(0);
            expect(runViewUsers).toContainEqual({ entity: 'MJ: Files', userId: CLAIRE_USER_ID });
        });

        it('fails closed when MJ: Files row resolves but FileStorageEngine.ResolveFileObject refuses Read access', async () => {
            vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
                ArtifactID: ARTIFACT_ID,
                CanRead: true,
                CanEdit: true,
                CanDelete: false,
                CanShare: false,
                Source: 'Owner',
                Reason: 'Owner',
            });
            vi.spyOn(FileStorageEngine.Instance, 'ResolveFileObject').mockRejectedValue(
                new Error('Storage account read denied'),
            );

            const savedLinks: SavedLinkCapture[] = [];
            const provider = createMockProvider({
                entities: [artifactEntityInfo],
                savedLinks,
                runViewHandler: async (params) => {
                    if (params.EntityName === 'MJ: Files') {
                        return {
                            Success: true,
                            Results: [{ ProviderID: PROVIDER_ID, ProviderKey: 'private/secret.mp4', Name: 'secret.mp4' }],
                        } as RunViewResult;
                    }
                    return { Success: true, Results: [] } as RunViewResult;
                },
            });

            await expect(
                LinkStoredFileToEntityRecord({
                    FileID: FILE_ID,
                    EntityName: 'MJ: Artifacts',
                    RecordID: ARTIFACT_ID,
                    ContextUser: claireUiOnly,
                    Provider: provider,
                    UseTrustedSystemUser: true,
                }),
            ).rejects.toThrow(/Storage account read denied/i);

            expect(savedLinks).toHaveLength(0);

            vi.spyOn(FileStorageEngine.Instance, 'ResolveFileObject').mockResolvedValue(null);
            await expect(
                LinkStoredFileToEntityRecord({
                    FileID: FILE_ID,
                    EntityName: 'MJ: Artifacts',
                    RecordID: ARTIFACT_ID,
                    ContextUser: claireUiOnly,
                    Provider: provider,
                    UseTrustedSystemUser: true,
                }),
            ).rejects.toThrow(/could not be verified/i);
            expect(savedLinks).toHaveLength(0);
        });

        it('refuses unauthorized callers and blocked target entities', async () => {
            vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
                ArtifactID: ARTIFACT_ID,
                CanRead: true,
                CanEdit: false,
                CanDelete: false,
                CanShare: false,
                Source: 'ArtifactPermission',
                Reason: 'Read only',
            });

            const savedLinks: SavedLinkCapture[] = [];
            const provider = createMockProvider({
                entities: [artifactEntityInfo],
                savedLinks,
                runViewHandler: async () => ({ Success: true, Results: [] }) as RunViewResult,
            });

            await expect(
                LinkStoredFileToEntityRecord({
                    FileID: FILE_ID,
                    EntityName: 'MJ: Artifacts',
                    RecordID: ARTIFACT_ID,
                    ContextUser: otherUser,
                    Provider: provider,
                    UseTrustedSystemUser: true,
                }),
            ).rejects.toThrow(/edit permission/i);

            await expect(
                LinkStoredFileToEntityRecord({
                    FileID: FILE_ID,
                    EntityName: 'MJ: Files',
                    RecordID: FILE_ID,
                    ContextUser: claireUiOnly,
                    Provider: provider,
                }),
            ).rejects.toThrow(/cannot be targeted/i);
        });
    });

    describe('StoreFile with trusted system-user upload for >2 MiB media', () => {
        it('authorizes UI-only caller, uploads >2 MiB buffer as system user, and links MJ: File Entity Record Links', async () => {
            vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
                ArtifactID: ARTIFACT_ID,
                CanRead: true,
                CanEdit: true,
                CanDelete: false,
                CanShare: false,
                Source: 'Owner',
                Reason: 'Owner',
            });
            vi.spyOn(FileStorageEngine.Instance, 'Config').mockResolvedValue(undefined);
            vi.spyOn(FileStorageEngine.Instance, 'HasStorageAccounts', 'get').mockReturnValue(true);
            vi.spyOn(FileStorageEngine.Instance, 'ResolveStorageAccount').mockReturnValue({
                account: { ID: ACCOUNT_ID } as unknown as MJFileStorageAccountEntity,
                provider: { ID: 'prov-1' } as unknown as MJFileStorageProviderEntity,
            });
            const assertAccountSpy = vi
                .spyOn(StorageAccessEvaluator.Instance, 'AssertAccountAccess')
                .mockResolvedValue(undefined);
            const uploadSpy = vi.spyOn(FileStorageEngine.Instance, 'UploadFile').mockResolvedValue({
                FileID: FILE_ID,
                File: {} as unknown as MJFileEntity,
                StoragePath: 'artifacts/2026-12-28/icf-briefing.mp4',
            });

            const savedLinks: SavedLinkCapture[] = [];
            const provider = createMockProvider({
                entities: [artifactEntityInfo, renditionEntityInfo],
                savedLinks,
                runViewHandler: async () => ({ Success: true, Results: [] }) as RunViewResult,
            });

            // 3 MiB payload (>2 MiB inline base64 cap) uploaded by UI-only user Claire Dubois
            const threeMiBPayload = Buffer.alloc(3 * 1024 * 1024, 0x2a);
            const storedFileId = await StoreFile({
                Content: threeMiBPayload,
                FileName: 'icf-briefing-16x9.mp4',
                MimeType: 'video/mp4',
                Description: 'ICF quarterly media briefing MP4',
                ContextUser: claireUiOnly,
                Provider: provider,
                OwningEntityName: 'MJ: Artifacts',
                OwningRecordID: ARTIFACT_ID,
                UseTrustedSystemUpload: true,
            });

            expect(storedFileId).toBe(FILE_ID);
            expect(assertAccountSpy).toHaveBeenCalledWith(ACCOUNT_ID, claireUiOnly, 'Write', provider);
            expect(uploadSpy).toHaveBeenCalledWith(
                expect.objectContaining({
                    fileName: 'icf-briefing-16x9.mp4',
                    mimeType: 'video/mp4',
                    contextUser: systemUser,
                    storageAccountId: ACCOUNT_ID,
                }),
            );
            expect(savedLinks).toHaveLength(1);
            expect(savedLinks[0]).toEqual({
                FileID: FILE_ID,
                EntityID: ARTIFACT_ENTITY_ID,
                RecordID: ARTIFACT_ID,
                User: systemUser,
            });
        });

        it('refuses trusted system upload without calling UploadFile when caller lacks owning-record edit permission', async () => {
            vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
                ArtifactID: ARTIFACT_ID,
                CanRead: true,
                CanEdit: false,
                CanDelete: false,
                CanShare: false,
                Source: 'ArtifactPermission',
                Reason: 'Read only',
            });
            const uploadSpy = vi.spyOn(FileStorageEngine.Instance, 'UploadFile');

            const provider = createMockProvider({
                entities: [artifactEntityInfo],
                savedLinks: [],
                runViewHandler: async () => ({ Success: true, Results: [] }) as RunViewResult,
            });

            const storedFileId = await StoreFile({
                Content: Buffer.alloc(3 * 1024 * 1024, 0x11),
                FileName: 'blocked.mp4',
                MimeType: 'video/mp4',
                ContextUser: otherUser,
                Provider: provider,
                OwningEntityName: 'MJ: Artifacts',
                OwningRecordID: ARTIFACT_ID,
                UseTrustedSystemUpload: true,
            });

            expect(storedFileId).toBeUndefined();
            expect(uploadSpy).not.toHaveBeenCalled();
        });

        it('refuses trusted system upload when OwningEntityName or OwningRecordID is omitted', async () => {
            const uploadSpy = vi.spyOn(FileStorageEngine.Instance, 'UploadFile');
            const provider = createMockProvider({
                entities: [artifactEntityInfo],
                savedLinks: [],
                runViewHandler: async () => ({ Success: true, Results: [] }) as RunViewResult,
            });

            const storedFileId = await StoreFile({
                Content: Buffer.alloc(3 * 1024 * 1024, 0x11),
                FileName: 'unscoped.mp4',
                MimeType: 'video/mp4',
                ContextUser: claireUiOnly,
                Provider: provider,
                UseTrustedSystemUpload: true,
            });

            expect(storedFileId).toBeUndefined();
            expect(uploadSpy).not.toHaveBeenCalled();
        });

        it('refuses trusted system upload when StorageAccessEvaluator denies storage account Write access', async () => {
            vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
                ArtifactID: ARTIFACT_ID,
                CanRead: true,
                CanEdit: true,
                CanDelete: false,
                CanShare: false,
                Source: 'Owner',
                Reason: 'Owner',
            });
            vi.spyOn(FileStorageEngine.Instance, 'Config').mockResolvedValue(undefined);
            vi.spyOn(FileStorageEngine.Instance, 'HasStorageAccounts', 'get').mockReturnValue(true);
            vi.spyOn(FileStorageEngine.Instance, 'ResolveStorageAccount').mockReturnValue({
                account: { ID: ACCOUNT_ID } as unknown as MJFileStorageAccountEntity,
                provider: { ID: 'prov-1' } as unknown as MJFileStorageProviderEntity,
            });
            vi.spyOn(StorageAccessEvaluator.Instance, 'AssertAccountAccess').mockRejectedValue(
                new Error('Storage account write access denied'),
            );
            const uploadSpy = vi.spyOn(FileStorageEngine.Instance, 'UploadFile');

            const provider = createMockProvider({
                entities: [artifactEntityInfo],
                savedLinks: [],
                runViewHandler: async () => ({ Success: true, Results: [] }) as RunViewResult,
            });

            const storedFileId = await StoreFile({
                Content: Buffer.alloc(3 * 1024 * 1024, 0x11),
                FileName: 'denied-account.mp4',
                MimeType: 'video/mp4',
                ContextUser: claireUiOnly,
                Provider: provider,
                OwningEntityName: 'MJ: Artifacts',
                OwningRecordID: ARTIFACT_ID,
                UseTrustedSystemUpload: true,
            });

            expect(storedFileId).toBeUndefined();
            expect(uploadSpy).not.toHaveBeenCalled();
        });

        it('verifies owning-record authorization BEFORE uploading on the standard (non-trusted) path to avoid orphaned storage objects', async () => {
            vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
                ArtifactID: ARTIFACT_ID,
                CanRead: true,
                CanEdit: false,
                CanDelete: false,
                CanShare: false,
                Source: 'ArtifactPermission',
                Reason: 'Read only',
            });
            const uploadSpy = vi.spyOn(FileStorageEngine.Instance, 'UploadFile');

            const provider = createMockProvider({
                entities: [artifactEntityInfo],
                savedLinks: [],
                runViewHandler: async () => ({ Success: true, Results: [] }) as RunViewResult,
            });

            const unauthorized = await StoreFile({
                Content: Buffer.from('preview-bytes'),
                FileName: 'poster.png',
                MimeType: 'image/png',
                ContextUser: otherUser,
                Provider: provider,
                OwningEntityName: 'MJ: Artifacts',
                OwningRecordID: ARTIFACT_ID,
            });
            expect(unauthorized).toBeUndefined();
            expect(uploadSpy).not.toHaveBeenCalled();

            // Partial owner binding (OwningEntityName without OwningRecordID) also refuses without uploading
            const partial = await StoreFile({
                Content: Buffer.from('preview-bytes'),
                FileName: 'poster.png',
                MimeType: 'image/png',
                ContextUser: claireUiOnly,
                Provider: provider,
                OwningEntityName: 'MJ: Artifacts',
            });
            expect(partial).toBeUndefined();
            expect(uploadSpy).not.toHaveBeenCalled();
        });

        it('enforces Update RLS filter on non-artifact owners so a readable-but-not-updatable row cannot be linked or uploaded (F-2)', async () => {
            const updateFilterClause = `[UserID] = '${CLAIRE_USER_ID}'`;
            const rowFilterSpy = vi.fn((_user: UserInfo, type: EntityPermissionType) =>
                type === EntityPermissionType.Update ? updateFilterClause : '',
            );
            const conversationDetailEntityInfo = makeEntityInfo(
                CONVERSATION_DETAIL_ENTITY_ID,
                'MJ: Conversation Details',
                {
                    canRead: true,
                    canUpdate: true,
                    rowFilterHandler: rowFilterSpy,
                },
            );

            // Simulate another user's ConversationDetail row that Claire can READ (in a shared
            // conversation) but CANNOT UPDATE because the Update RLS filter restricts to her own UserID.
            const observedFilters: string[] = [];
            const savedLinks: SavedLinkCapture[] = [];
            const provider = createMockProvider({
                entities: [conversationDetailEntityInfo],
                savedLinks,
                runViewHandler: async (params) => {
                    if (params.EntityName === 'MJ: Conversation Details') {
                        const filter = String(params.ExtraFilter ?? '');
                        observedFilters.push(filter);
                        // If the Update RLS clause is applied, the other user's row does NOT match.
                        if (filter.includes(updateFilterClause)) {
                            return { Success: true, Results: [] } as RunViewResult;
                        }
                        // Without the Update RLS filter, the row would have been readable!
                        return { Success: true, Results: [{ ID: CONVERSATION_DETAIL_ID }] } as RunViewResult;
                    }
                    return { Success: true, Results: [] } as RunViewResult;
                },
            });

            await expect(
                LinkStoredFileToEntityRecord({
                    FileID: FILE_ID,
                    EntityName: 'MJ: Conversation Details',
                    RecordID: CONVERSATION_DETAIL_ID,
                    ContextUser: claireUiOnly,
                    Provider: provider,
                    UseTrustedSystemUser: true,
                }),
            ).rejects.toThrow(/cannot update target record/i);

            expect(rowFilterSpy).toHaveBeenCalledWith(claireUiOnly, EntityPermissionType.Update, '');
            expect(observedFilters).toHaveLength(1);
            expect(observedFilters[0]).toBe(`(ID='${CONVERSATION_DETAIL_ID}') AND (${updateFilterClause})`);
            expect(savedLinks).toHaveLength(0);

            // Trusted StoreFile must also refuse BEFORE uploading
            const uploadSpy = vi.spyOn(FileStorageEngine.Instance, 'UploadFile');
            const storedFileId = await StoreFile({
                Content: Buffer.alloc(3 * 1024 * 1024, 0x3b),
                FileName: 'shared-thread-attachment.mp4',
                MimeType: 'video/mp4',
                ContextUser: claireUiOnly,
                Provider: provider,
                OwningEntityName: 'MJ: Conversation Details',
                OwningRecordID: CONVERSATION_DETAIL_ID,
                UseTrustedSystemUpload: true,
            });
            expect(storedFileId).toBeUndefined();
            expect(uploadSpy).not.toHaveBeenCalled();
            expect(savedLinks).toHaveLength(0);
        });

        it('allows trusted linking on a non-artifact owner when the row satisfies Update RLS and rewrites target relation when supported (F-2)', async () => {
            const rawUpdateClause = `[ConversationDetail].[UserID] = '${CLAIRE_USER_ID}'`;
            const rewrittenUpdateClause = `[vwConversationDetails].[UserID] = '${CLAIRE_USER_ID}'`;
            const conversationDetailEntityInfo = makeEntityInfo(
                CONVERSATION_DETAIL_ENTITY_ID,
                'MJ: Conversation Details',
                {
                    canRead: true,
                    canUpdate: true,
                    baseView: 'vwConversationDetails',
                    schemaName: '__mj',
                    rowFilterHandler: (_u, type) => (type === EntityPermissionType.Update ? rawUpdateClause : ''),
                },
            );
            const rewriteSpy = vi.fn(() => rewrittenUpdateClause);
            const observedFilters: string[] = [];
            const savedLinks: SavedLinkCapture[] = [];

            const provider = createMockProvider({
                entities: [conversationDetailEntityInfo],
                savedLinks,
                rewriteRowFilter: rewriteSpy,
                runViewHandler: async (params) => {
                    if (params.EntityName === 'MJ: Files') {
                        return {
                            Success: true,
                            Results: [{ ProviderID: PROVIDER_ID, ProviderKey: 'media/clip.mp4', Name: 'clip.mp4' }],
                        } as RunViewResult;
                    }
                    if (params.EntityName === 'MJ: Conversation Details') {
                        observedFilters.push(String(params.ExtraFilter ?? ''));
                        return { Success: true, Results: [{ ID: CONVERSATION_DETAIL_ID }] } as RunViewResult;
                    }
                    return { Success: true, Results: [] } as RunViewResult;
                },
            });

            const linkId = await LinkStoredFileToEntityRecord({
                FileID: FILE_ID,
                EntityName: 'MJ: Conversation Details',
                RecordID: CONVERSATION_DETAIL_ID,
                ContextUser: claireUiOnly,
                Provider: provider,
                UseTrustedSystemUser: true,
            });

            expect(linkId).toBe(CREATED_LINK_ID);
            expect(rewriteSpy).toHaveBeenCalledWith(
                rawUpdateClause,
                conversationDetailEntityInfo,
                'vwConversationDetails',
                '__mj',
                claireUiOnly,
            );
            expect(observedFilters).toEqual([`(ID='${CONVERSATION_DETAIL_ID}') AND (${rewrittenUpdateClause})`]);
            expect(savedLinks).toHaveLength(1);
        });

        it('fails fast when Update RLS evaluates to (1=0) on a non-artifact owner (F-2)', async () => {
            const conversationDetailEntityInfo = makeEntityInfo(
                CONVERSATION_DETAIL_ENTITY_ID,
                'MJ: Conversation Details',
                {
                    canRead: true,
                    canUpdate: true,
                    rowFilterHandler: (_u, type) => (type === EntityPermissionType.Update ? '(1=0)' : ''),
                },
            );
            const runViewSpy = vi.fn(async () => ({ Success: true, Results: [{ ID: CONVERSATION_DETAIL_ID }] }) as RunViewResult);
            const provider = createMockProvider({
                entities: [conversationDetailEntityInfo],
                savedLinks: [],
                runViewHandler: runViewSpy,
            });

            await expect(
                LinkStoredFileToEntityRecord({
                    FileID: FILE_ID,
                    EntityName: 'MJ: Conversation Details',
                    RecordID: CONVERSATION_DETAIL_ID,
                    ContextUser: claireUiOnly,
                    Provider: provider,
                    UseTrustedSystemUser: true,
                }),
            ).rejects.toThrow(/denied update access/i);

            expect(runViewSpy).not.toHaveBeenCalled();
        });

        it('checks CanCreate on MJ: File Entity Record Links BEFORE uploading on the standard path (F-3)', async () => {
            vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
                ArtifactID: ARTIFACT_ID,
                CanRead: true,
                CanEdit: true,
                CanDelete: false,
                CanShare: false,
                Source: 'Owner',
                Reason: 'Owner',
            });
            const uploadSpy = vi.spyOn(FileStorageEngine.Instance, 'UploadFile');

            // Caller can create Files and edit the Artifact, but lacks CanCreate on MJ: File Entity Record Links
            const fileLinkNoCreate = makeEntityInfo(FILE_LINK_ENTITY_ID, 'MJ: File Entity Record Links', {
                canRead: true,
                canCreate: false,
            });
            const provider = createMockProvider({
                entities: [artifactEntityInfo, fileLinkNoCreate],
                savedLinks: [],
                runViewHandler: async () => ({ Success: true, Results: [] }) as RunViewResult,
            });

            const result = await StoreFile({
                Content: Buffer.from('poster-bytes'),
                FileName: 'icf-poster.png',
                MimeType: 'image/png',
                ContextUser: claireUiOnly,
                Provider: provider,
                OwningEntityName: 'MJ: Artifacts',
                OwningRecordID: ARTIFACT_ID,
            });

            expect(result).toBeUndefined();
            expect(uploadSpy).not.toHaveBeenCalled();
        });

        it('deletes the uploaded storage object and MJ: Files row when linking fails on the trusted path (F-3)', async () => {
            vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
                ArtifactID: ARTIFACT_ID,
                CanRead: true,
                CanEdit: true,
                CanDelete: false,
                CanShare: false,
                Source: 'Owner',
                Reason: 'Owner',
            });
            vi.spyOn(FileStorageEngine.Instance, 'Config').mockResolvedValue(undefined);
            vi.spyOn(FileStorageEngine.Instance, 'HasStorageAccounts', 'get').mockReturnValue(true);
            vi.spyOn(FileStorageEngine.Instance, 'ResolveStorageAccount').mockReturnValue({
                account: { ID: ACCOUNT_ID } as unknown as MJFileStorageAccountEntity,
                provider: { ID: PROVIDER_ID } as unknown as MJFileStorageProviderEntity,
            });
            vi.spyOn(StorageAccessEvaluator.Instance, 'AssertAccountAccess').mockResolvedValue(undefined);

            const storagePath = 'artifacts/2026-12-28/icf-rollback.mp4';
            vi.spyOn(FileStorageEngine.Instance, 'UploadFile').mockResolvedValue({
                FileID: FILE_ID,
                StoragePath: storagePath,
                Account: { ID: ACCOUNT_ID } as unknown as MJFileStorageAccountEntity,
                Provider: { ID: PROVIDER_ID } as unknown as MJFileStorageProviderEntity,
            });
            const deleteObjectSpy = vi.fn(async () => true);
            const getDriverSpy = vi
                .spyOn(FileStorageEngine.Instance, 'GetDriver')
                .mockResolvedValue({ DeleteObject: deleteObjectSpy } as unknown as FileStorageBase);

            const deletedFiles: DeletedFileCapture[] = [];
            const provider = createMockProvider({
                entities: [artifactEntityInfo],
                savedLinks: [],
                saveLinkResult: false, // Link save fails after upload succeeds
                deletedFiles,
                runViewHandler: async () => ({ Success: true, Results: [] }) as RunViewResult,
            });

            const storedFileId = await StoreFile({
                Content: Buffer.alloc(3 * 1024 * 1024, 0x4c),
                FileName: 'icf-rollback.mp4',
                MimeType: 'video/mp4',
                ContextUser: claireUiOnly,
                Provider: provider,
                OwningEntityName: 'MJ: Artifacts',
                OwningRecordID: ARTIFACT_ID,
                UseTrustedSystemUpload: true,
            });

            expect(storedFileId).toBeUndefined();
            expect(getDriverSpy).toHaveBeenCalledWith(ACCOUNT_ID, systemUser);
            expect(deleteObjectSpy).toHaveBeenCalledWith(storagePath);
            expect(deletedFiles).toEqual([{ FileID: FILE_ID, User: systemUser }]);
        });

        it('deletes the uploaded storage object and falls back to system user to remove MJ: Files row when linking fails on the standard path (F-3)', async () => {
            vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
                ArtifactID: ARTIFACT_ID,
                CanRead: true,
                CanEdit: true,
                CanDelete: false,
                CanShare: false,
                Source: 'Owner',
                Reason: 'Owner',
            });
            vi.spyOn(FileStorageEngine.Instance, 'Config').mockResolvedValue(undefined);
            vi.spyOn(FileStorageEngine.Instance, 'HasStorageAccounts', 'get').mockReturnValue(true);

            const storagePath = 'artifacts/2026-12-28/icf-standard-rollback.png';
            vi.spyOn(FileStorageEngine.Instance, 'UploadFile').mockResolvedValue({
                FileID: FILE_ID,
                StoragePath: storagePath,
                Account: { ID: ACCOUNT_ID } as unknown as MJFileStorageAccountEntity,
                Provider: { ID: PROVIDER_ID } as unknown as MJFileStorageProviderEntity,
            });
            const deleteObjectSpy = vi.fn(async () => true);
            vi.spyOn(FileStorageEngine.Instance, 'GetDriver').mockResolvedValue({
                DeleteObject: deleteObjectSpy,
            } as unknown as FileStorageBase);

            const fileLinkCanCreate = makeEntityInfo(FILE_LINK_ENTITY_ID, 'MJ: File Entity Record Links', {
                canRead: true,
                canCreate: true,
            });
            const deletedFiles: DeletedFileCapture[] = [];
            const provider = createMockProvider({
                entities: [artifactEntityInfo, fileLinkCanCreate],
                savedLinks: [],
                saveLinkResult: false, // Link save fails after upload succeeds
                deletedFiles,
                // Simulate caller lacking CanDelete on MJ: Files, so rollback falls back to systemUser
                deleteFileHandler: async (_fileId, user) => user?.ID === SYSTEM_USER_ID,
                runViewHandler: async () => ({ Success: true, Results: [] }) as RunViewResult,
            });

            const storedFileId = await StoreFile({
                Content: Buffer.from('poster-bytes'),
                FileName: 'icf-standard-rollback.png',
                MimeType: 'image/png',
                ContextUser: claireUiOnly,
                Provider: provider,
                OwningEntityName: 'MJ: Artifacts',
                OwningRecordID: ARTIFACT_ID,
            });

            expect(storedFileId).toBeUndefined();
            expect(deleteObjectSpy).toHaveBeenCalledWith(storagePath);
            expect(deletedFiles).toEqual([{ FileID: FILE_ID, User: systemUser }]);
        });

        it('enforces Update RLS filter when a role has CanUpdate on MJ: Artifact Renditions (F-2)', async () => {
            const updateClause = `[RequestedByUserID] = '${CLAIRE_USER_ID}'`;
            const gatedRenditionEntity = makeEntityInfo(RENDITION_ENTITY_ID, 'MJ: Artifact Renditions', {
                canRead: true,
                canUpdate: true,
                rowFilterHandler: (_u, type) => (type === EntityPermissionType.Update ? updateClause : ''),
            });
            vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
                ArtifactID: ARTIFACT_ID,
                CanRead: true,
                CanEdit: false,
                CanDelete: false,
                CanShare: false,
                Source: 'ArtifactPermission',
                Reason: 'Read only',
            });

            const savedLinks: SavedLinkCapture[] = [];
            const provider = createMockProvider({
                entities: [artifactEntityInfo, gatedRenditionEntity],
                savedLinks,
                runViewHandler: async (params) => {
                    if (params.EntityName === 'MJ: Artifact Renditions') {
                        const filter = String(params.ExtraFilter ?? '');
                        if (filter.includes(updateClause)) {
                            return { Success: true, Results: [] } as RunViewResult;
                        }
                        return {
                            Success: true,
                            Results: [
                                {
                                    ID: RENDITION_ID,
                                    RequestedByUserID: OTHER_USER_ID,
                                    SourceArtifactVersionID: ARTIFACT_ID,
                                    OutputArtifactVersionID: null,
                                },
                            ],
                        } as RunViewResult;
                    }
                    return { Success: true, Results: [] } as RunViewResult;
                },
            });

            await expect(
                LinkStoredFileToEntityRecord({
                    FileID: FILE_ID,
                    EntityName: 'MJ: Artifact Renditions',
                    RecordID: RENDITION_ID,
                    ContextUser: claireUiOnly,
                    Provider: provider,
                    UseTrustedSystemUser: true,
                }),
            ).rejects.toThrow(/not authorized/i);
            expect(savedLinks).toHaveLength(0);
        });

        it('succeeds on the standard path when caller has owning-record edit access and CanCreate on MJ: File Entity Record Links (F-3)', async () => {
            vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
                ArtifactID: ARTIFACT_ID,
                CanRead: true,
                CanEdit: true,
                CanDelete: false,
                CanShare: false,
                Source: 'Owner',
                Reason: 'Owner',
            });
            vi.spyOn(FileStorageEngine.Instance, 'Config').mockResolvedValue(undefined);
            vi.spyOn(FileStorageEngine.Instance, 'HasStorageAccounts', 'get').mockReturnValue(true);
            vi.spyOn(FileStorageEngine.Instance, 'UploadFile').mockResolvedValue({
                FileID: FILE_ID,
                StoragePath: 'artifacts/2026-12-28/icf-standard-ok.png',
                Account: { ID: ACCOUNT_ID } as unknown as MJFileStorageAccountEntity,
                Provider: { ID: PROVIDER_ID } as unknown as MJFileStorageProviderEntity,
            });

            const fileLinkCanCreate = makeEntityInfo(FILE_LINK_ENTITY_ID, 'MJ: File Entity Record Links', {
                canRead: true,
                canCreate: true,
            });
            const savedLinks: SavedLinkCapture[] = [];
            const provider = createMockProvider({
                entities: [artifactEntityInfo, fileLinkCanCreate],
                savedLinks,
                runViewHandler: async () => ({ Success: true, Results: [] }) as RunViewResult,
            });

            const storedFileId = await StoreFile({
                Content: Buffer.from('poster-bytes'),
                FileName: 'icf-standard-ok.png',
                MimeType: 'image/png',
                ContextUser: claireUiOnly,
                Provider: provider,
                OwningEntityName: 'MJ: Artifacts',
                OwningRecordID: ARTIFACT_ID,
            });

            expect(storedFileId).toBe(FILE_ID);
            expect(savedLinks).toEqual([
                {
                    FileID: FILE_ID,
                    EntityID: ARTIFACT_ENTITY_ID,
                    RecordID: ARTIFACT_ID,
                    User: claireUiOnly,
                },
            ]);
        });
    });

    describe('Restricted rendition FileID reuse guard on LinkStoredFileToEntityRecord (F-2)', () => {
        const SHARED_ARTIFACT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
        const BOB_USER_ID = '33333333-3333-4333-8333-333333333333';
        const SOURCE_VERSION_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb9';
        const FORBID_WIDENING_POLICY = JSON.stringify({
            RestrictedFields: [{ EntityName: 'ICF: Compensation Records', Fields: ['Salary'] }],
            PublisherPolicy: { AllowWidening: false },
        });

        it('blocks trusted LinkStoredFileToEntityRecord from linking a restricted rendition FileID onto an already-shared artifact (F-2 repro)', async () => {
            vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
                ArtifactID: SHARED_ARTIFACT_ID,
                CanRead: true,
                CanEdit: true,
                CanDelete: false,
                CanShare: false,
                Source: 'Owner',
                Reason: 'Owner',
            });

            const savedLinks: SavedLinkCapture[] = [];
            const provider = createMockProvider({
                entities: [artifactEntityInfo, renditionEntityInfo],
                savedLinks,
                runViewHandler: async (params) => {
                    const filter = String(params.ExtraFilter ?? '');
                    if (params.EntityName === 'MJ: Files') {
                        return {
                            Success: true,
                            Results: [{ ProviderID: PROVIDER_ID, ProviderKey: 'media/restricted.mp4', Name: 'restricted.mp4' }],
                        } as RunViewResult;
                    }
                    if (params.EntityName === 'MJ: Artifact Renditions' && filter.includes(FILE_ID)) {
                        return {
                            Success: true,
                            Results: [
                                {
                                    ID: RENDITION_ID,
                                    SourceArtifactVersionID: SOURCE_VERSION_ID,
                                    OutputArtifactVersionID: null,
                                    FileID: FILE_ID,
                                    ContainsRestrictedData: true,
                                    DataPolicyJSON: FORBID_WIDENING_POLICY,
                                },
                            ],
                        } as RunViewResult;
                    }
                    if (params.EntityName === 'MJ: Artifacts' && filter.includes(SHARED_ARTIFACT_ID)) {
                        return {
                            Success: true,
                            Results: [
                                {
                                    ID: SHARED_ARTIFACT_ID,
                                    UserID: CLAIRE_USER_ID,
                                    DelegateEntityID: null,
                                    DelegateRecordID: null,
                                },
                            ],
                        } as RunViewResult;
                    }
                    if (params.EntityName === 'MJ: Artifact Permissions' && filter.includes(SHARED_ARTIFACT_ID)) {
                        return {
                            Success: true,
                            Results: [
                                { UserID: BOB_USER_ID, CanRead: true, CanEdit: false, CanDelete: false, CanShare: false },
                            ],
                        } as RunViewResult;
                    }
                    return { Success: true, Results: [] } as RunViewResult;
                },
            });

            await expect(
                LinkStoredFileToEntityRecord({
                    FileID: FILE_ID,
                    EntityName: 'MJ: Artifacts',
                    RecordID: SHARED_ARTIFACT_ID,
                    ContextUser: claireUiOnly,
                    Provider: provider,
                    UseTrustedSystemUser: true,
                }),
            ).rejects.toThrow(/forbids referencing or widening/i);

            expect(savedLinks).toHaveLength(0);

            // Direct (non-trusted) LinkStoredFileToEntityRecord is also blocked before Save
            await expect(
                LinkStoredFileToEntityRecord({
                    FileID: FILE_ID,
                    EntityName: 'MJ: Artifacts',
                    RecordID: SHARED_ARTIFACT_ID,
                    ContextUser: claireUiOnly,
                    Provider: provider,
                    UseTrustedSystemUser: false,
                }),
            ).rejects.toThrow(/forbids referencing or widening/i);

            expect(savedLinks).toHaveLength(0);
        });

        it('blocks linking a restricted sidecar file (e.g. captions.vtt) onto an already-shared artifact and fails closed on non-artifact entities (F-2 + F-3)', async () => {
            const CAPTIONS_FILE_ID = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc7';
            vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
                ArtifactID: SHARED_ARTIFACT_ID,
                CanRead: true,
                CanEdit: true,
                CanDelete: false,
                CanShare: false,
                Source: 'Owner',
                Reason: 'Owner',
            });

            const fileLinkMeta = makeEntityInfo(FILE_LINK_ENTITY_ID, 'MJ: File Entity Record Links', {
                canRead: true,
                canCreate: true,
            });
            const conversationDetailMeta = makeEntityInfo(
                CONVERSATION_DETAIL_ENTITY_ID,
                'MJ: Conversation Details',
                { canRead: true, canUpdate: true },
            );

            const savedLinks: SavedLinkCapture[] = [];
            const provider = createMockProvider({
                entities: [artifactEntityInfo, renditionEntityInfo, fileLinkMeta, conversationDetailMeta],
                savedLinks,
                runViewHandler: async (params) => {
                    const filter = String(params.ExtraFilter ?? '');
                    if (params.EntityName === 'MJ: Files') {
                        return {
                            Success: true,
                            Results: [{ ProviderID: PROVIDER_ID, ProviderKey: 'media/captions.vtt', Name: 'captions.vtt' }],
                        } as RunViewResult;
                    }
                    if (params.EntityName === 'MJ: Conversation Details') {
                        return { Success: true, Results: [{ ID: CONVERSATION_DETAIL_ID }] } as RunViewResult;
                    }
                    if (
                        params.EntityName === 'MJ: File Entity Record Links' &&
                        filter.includes(RENDITION_ENTITY_ID) &&
                        filter.includes(CAPTIONS_FILE_ID)
                    ) {
                        return {
                            Success: true,
                            Results: [
                                { FileID: CAPTIONS_FILE_ID, RecordUUID: RENDITION_ID, RecordID: RENDITION_ID },
                            ],
                        } as RunViewResult;
                    }
                    if (params.EntityName === 'MJ: Artifact Renditions' && filter.includes(RENDITION_ID)) {
                        return {
                            Success: true,
                            Results: [
                                {
                                    ID: RENDITION_ID,
                                    SourceArtifactVersionID: SOURCE_VERSION_ID,
                                    OutputArtifactVersionID: null,
                                    FileID: FILE_ID,
                                    ContainsRestrictedData: true,
                                    DataPolicyJSON: FORBID_WIDENING_POLICY,
                                },
                            ],
                        } as RunViewResult;
                    }
                    if (params.EntityName === 'MJ: Artifacts' && filter.includes(SHARED_ARTIFACT_ID)) {
                        return {
                            Success: true,
                            Results: [
                                {
                                    ID: SHARED_ARTIFACT_ID,
                                    UserID: CLAIRE_USER_ID,
                                    DelegateEntityID: null,
                                    DelegateRecordID: null,
                                },
                            ],
                        } as RunViewResult;
                    }
                    if (params.EntityName === 'MJ: Artifact Permissions' && filter.includes(SHARED_ARTIFACT_ID)) {
                        return {
                            Success: true,
                            Results: [
                                { UserID: BOB_USER_ID, CanRead: true, CanEdit: false, CanDelete: false, CanShare: false },
                            ],
                        } as RunViewResult;
                    }
                    return { Success: true, Results: [] } as RunViewResult;
                },
            });

            // Linking restricted sidecar captions.vtt to already-shared artifact -> blocked!
            await expect(
                LinkStoredFileToEntityRecord({
                    FileID: CAPTIONS_FILE_ID,
                    EntityName: 'MJ: Artifacts',
                    RecordID: SHARED_ARTIFACT_ID,
                    ContextUser: claireUiOnly,
                    Provider: provider,
                    UseTrustedSystemUser: true,
                }),
            ).rejects.toThrow(/forbids referencing or widening/i);

            // Linking restricted sidecar captions.vtt to a non-artifact entity -> fails closed!
            await expect(
                LinkStoredFileToEntityRecord({
                    FileID: CAPTIONS_FILE_ID,
                    EntityName: 'MJ: Conversation Details',
                    RecordID: CONVERSATION_DETAIL_ID,
                    ContextUser: claireUiOnly,
                    Provider: provider,
                    UseTrustedSystemUser: true,
                }),
            ).rejects.toThrow(/audience cannot be verified/i);

            expect(savedLinks).toHaveLength(0);
        });
    });
});
