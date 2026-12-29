import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    BaseEntity,
    CompositeKey,
    EntityInfo,
    EntityUserPermissionInfo,
    UserInfo,
    type IMetadataProvider,
} from '@memberjunction/core';

const {
    mockStorageEngine,
    mockStorageEvaluator,
    mockArtifactPermEngine,
    mockWellKnownUserSource,
    mockRunTreeRegistry,
    mockRunView,
    mockLogError,
    mockDriverDeleteObject,
} = vi.hoisted(() => ({
    mockDriverDeleteObject: vi.fn().mockResolvedValue(true),
    mockStorageEngine: {
        Config: vi.fn().mockResolvedValue(undefined),
        HasStorageAccounts: true,
        Accounts: [{ ID: 'CCCCCCCC-CCCC-4CCC-8CCC-CCCCCCCCCCCC', ProviderID: '91919191-9191-4919-8919-919191919191' }] as Array<{ ID: string; ProviderID: string }>,
        ResolveStorageAccount: vi.fn(),
        RefreshAfterMiss: vi.fn().mockResolvedValue(undefined),
        UploadFile: vi.fn(),
        ResolveFileObject: vi.fn(),
        GetDriver: vi.fn(),
    },
    mockStorageEvaluator: {
        UserCanAccessAccount: vi.fn(),
    },
    mockArtifactPermEngine: {
        ResolvePermissions: vi.fn(),
    },
    mockWellKnownUserSource: {
        GetSystemUser: vi.fn(),
        IsSystemUser: vi.fn().mockReturnValue(false),
    },
    mockRunTreeRegistry: {
        Find: vi.fn().mockReturnValue(undefined),
    },
    mockRunView: vi.fn(),
    mockLogError: vi.fn(),
}));

vi.mock('@memberjunction/ai-agents', () => ({
    ActiveAgentRunTreeRegistry: {
        get Instance() {
            return mockRunTreeRegistry;
        },
    },
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    class MockRunView {
        public Provider?: unknown;
        constructor(provider?: unknown) {
            this.Provider = provider;
        }
        public static FromMetadataProvider(provider?: unknown) {
            return new MockRunView(provider);
        }
        public RunView = mockRunView;
    }
    return {
        ...actual,
        RunView: MockRunView,
        LogError: mockLogError,
        WellKnownUserSource: {
            get Instance() {
                return mockWellKnownUserSource;
            },
        },
    };
});

vi.mock('@memberjunction/core-entities', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core-entities')>();
    return {
        ...actual,
        ArtifactPermissionEngine: {
            get Instance() {
                return mockArtifactPermEngine;
            },
        },
    };
});

vi.mock('@memberjunction/storage', () => ({
    FileStorageEngine: {
        get Instance() {
            return mockStorageEngine;
        },
    },
    StorageAccessEvaluator: {
        get Instance() {
            return mockStorageEvaluator;
        },
    },
}));

import { IsTerminalStorageError, StoreFile, SyncArtifactFileLinks, VerifyDurableStorageAvailable } from '../storage.js';

const ARTIFACTS_ENTITY_ID = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD';
const AGENT_RUNS_ENTITY_ID = '11111111-1111-4111-8111-111111111111';
const FILES_ENTITY_ID = '29248F34-2837-EF11-86D4-6045BDEE16E6';
const LINKS_ENTITY_ID = '22222222-2222-4222-8222-222222222222';
const ARTIFACT_ID = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';
const AGENT_RUN_ID = 'BBBBBBBB-BBBB-4BBB-8BBB-BBBBBBBBBBBB';
const ACCOUNT_ID = 'CCCCCCCC-CCCC-4CCC-8CCC-CCCCCCCCCCCC';
const SECONDARY_ACCOUNT_ID = 'C2C2C2C2-C2C2-4C2C-8C2C-C2C2C2C2C2C2';
const PROVIDER_ID = '91919191-9191-4919-8919-919191919191';
const FILE_ID_MP4 = 'DDDDDDDD-DDDD-4DDD-8DDD-DDDDDDDDDDDD';
const FILE_ID_POSTER = 'EEEEEEEE-EEEE-4EEE-8EEE-EEEEEEEEEEEE';
const FILE_ID_CAPTIONS = 'FFFFFFFF-FFFF-4FFF-8FFF-FFFFFFFFFFFF';
const FILE_ID_OLD_MP4 = '12121212-1212-4121-8121-121212121212';
const FILE_ID_USER_PDF = '34343434-3434-4343-8343-343434343434';

const UI_USER = new UserInfo(null, {
    ID: '10101010-1010-4101-8101-101010101010',
    Name: 'UI Author',
    Email: 'ui-author@example.com',
});

const OTHER_USER = new UserInfo(null, {
    ID: '20202020-2020-4202-8202-202020202020',
    Name: 'Other User',
    Email: 'other@example.com',
});

const SYSTEM_USER = new UserInfo(null, {
    ID: '30303030-3030-4303-8303-303030303030',
    Name: 'System',
    Email: 'system@example.com',
    Type: 'Owner',
});

interface SavedLinkRecord {
    ID: string;
    FileID: string;
    EntityID: string;
    RecordID: string;
    CreatedAsUserID: string;
    Deleted: boolean;
}

function createMockEntity<T extends BaseEntity>(props: Record<string, unknown>): T {
    return Object.defineProperties(
        Object.create(BaseEntity.prototype),
        Object.getOwnPropertyDescriptors(props),
    );
}

function createMockProvider(options?: {
    uiCanCreateArtifacts?: boolean;
    uiCanCreateFiles?: boolean;
    uiCanCreateLinks?: boolean;
    linkSaveSucceeds?: boolean;
    failSecondLinkSave?: boolean;
    failFileDeleteInCompensation?: boolean;
    initialLinks?: SavedLinkRecord[];
}) {
    const savedLinks: SavedLinkRecord[] = [...(options?.initialLinks ?? [])];
    const deletedFileIds: string[] = [];
    let linkSeq = 0;

    const entityPerms = (
        entityName: string,
        user: UserInfo,
    ): { CanRead: boolean; CanCreate: boolean; CanUpdate: boolean; CanDelete: boolean } => {
        if (user.ID === SYSTEM_USER.ID) {
            return { CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true };
        }
        switch (entityName) {
            case 'MJ: Artifacts':
                return {
                    CanRead: true,
                    CanCreate: options?.uiCanCreateArtifacts ?? true,
                    CanUpdate: true,
                    CanDelete: true,
                };
            case 'MJ: Files':
                return {
                    CanRead: true,
                    CanCreate: options?.uiCanCreateFiles ?? false,
                    CanUpdate: false,
                    CanDelete: false,
                };
            case 'MJ: File Entity Record Links':
                return {
                    CanRead: true,
                    CanCreate: options?.uiCanCreateLinks ?? false,
                    CanUpdate: false,
                    CanDelete: false,
                };
            default:
                return { CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false };
        }
    };

    class StubEntityInfo extends EntityInfo {
        constructor(id: string, name: string) {
            super({ ID: id, Name: name });
        }
        public override GetUserPermisions(user: UserInfo): EntityUserPermissionInfo {
            const p = new EntityUserPermissionInfo();
            const resolved = entityPerms(this.Name, user);
            p.Entity = this;
            p.User = user;
            p.CanRead = resolved.CanRead;
            p.CanCreate = resolved.CanCreate;
            p.CanUpdate = resolved.CanUpdate;
            p.CanDelete = resolved.CanDelete;
            return p;
        }
    }

    const entities: EntityInfo[] = [
        new StubEntityInfo(ARTIFACTS_ENTITY_ID, 'MJ: Artifacts'),
        new StubEntityInfo(AGENT_RUNS_ENTITY_ID, 'MJ: AI Agent Runs'),
        new StubEntityInfo(FILES_ENTITY_ID, 'MJ: Files'),
        new StubEntityInfo(LINKS_ENTITY_ID, 'MJ: File Entity Record Links'),
    ];

    async function mockGetEntityObject<T extends BaseEntity>(
        entityName: string,
        contextUser?: UserInfo,
    ): Promise<T>;
    async function mockGetEntityObject<T extends BaseEntity>(
        entityName: string,
        loadKey: CompositeKey,
        contextUser?: UserInfo,
    ): Promise<T>;
    async function mockGetEntityObject<T extends BaseEntity>(
        entityName: string,
        keyOrUser?: CompositeKey | UserInfo,
        maybeUser?: UserInfo,
    ): Promise<T> {
        const contextUser = keyOrUser instanceof CompositeKey ? maybeUser : keyOrUser;
        if (entityName === 'MJ: Files') {
            let loadedId = '';
            return createMockEntity<T>({
                LatestResult: { CompleteMessage: 'Simulated file delete failure' },
                Load: vi.fn(async (id: string) => {
                    loadedId = id;
                    return true;
                }),
                Delete: vi.fn(async () => {
                    if (options?.failFileDeleteInCompensation) {
                        return false;
                    }
                    deletedFileIds.push(loadedId);
                    return true;
                }),
            });
        }
        if (entityName !== 'MJ: File Entity Record Links') {
            throw new Error(`Unexpected entity object request: ${entityName}`);
        }
        const perms = entityPerms(entityName, contextUser ?? UI_USER);
        const currentSeq = ++linkSeq;
        const record: SavedLinkRecord = {
            ID: `link-${currentSeq}`,
            FileID: '',
            EntityID: '',
            RecordID: '',
            CreatedAsUserID: contextUser?.ID ?? '',
            Deleted: false,
        };
        return createMockEntity<T>({
            get ID() {
                return record.ID;
            },
            get FileID() {
                return record.FileID;
            },
            set FileID(v: string) {
                record.FileID = v;
            },
            get EntityID() {
                return record.EntityID;
            },
            set EntityID(v: string) {
                record.EntityID = v;
            },
            get RecordID() {
                return record.RecordID;
            },
            set RecordID(v: string) {
                record.RecordID = v;
            },
            NewRecord: vi.fn(),
            LatestResult: { CompleteMessage: 'Permission denied on MJ: File Entity Record Links' },
            Save: vi.fn(async () => {
                if (
                    !perms.CanCreate ||
                    options?.linkSaveSucceeds === false ||
                    (options?.failSecondLinkSave && currentSeq === 2)
                ) {
                    return false;
                }
                savedLinks.push(record);
                return true;
            }),
            Delete: vi.fn(async () => {
                record.Deleted = true;
                return true;
            }),
        });
    }

    const provider: Pick<IMetadataProvider, 'Entities' | 'EntityByName' | 'GetEntityObject'> = {
        Entities: entities,
        EntityByName: vi.fn((name: string) =>
            entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
        ),
        GetEntityObject: mockGetEntityObject,
    };

    return {
        provider: provider as IMetadataProvider,
        savedLinks,
        deletedFileIds,
    };
}

describe('VideoStudio storage — governed UI-role uploads & MJ: File Entity Record Links', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockStorageEngine.Config.mockResolvedValue(undefined);
        mockStorageEngine.HasStorageAccounts = true;
        mockStorageEngine.Accounts = [{ ID: ACCOUNT_ID, ProviderID: PROVIDER_ID }];
        mockStorageEngine.ResolveStorageAccount.mockReturnValue({
            account: { ID: ACCOUNT_ID, Name: 'Default Storage' },
            provider: { ID: PROVIDER_ID, Name: 'Local', IsActive: true },
        });
        mockStorageEngine.RefreshAfterMiss.mockResolvedValue(undefined);
        mockStorageEngine.UploadFile.mockResolvedValue({
            FileID: FILE_ID_MP4,
            StoragePath: 'artifacts/2026-12-28/video-16x9.mp4',
        });
        mockStorageEngine.GetDriver.mockResolvedValue({
            DeleteObject: mockDriverDeleteObject,
        });
        mockStorageEvaluator.UserCanAccessAccount.mockResolvedValue(true);
        mockArtifactPermEngine.ResolvePermissions.mockResolvedValue({
            CanRead: true,
            CanEdit: true,
            CanShare: true,
            CanDelete: true,
            Source: 'Owner',
        });
        mockWellKnownUserSource.GetSystemUser.mockResolvedValue(SYSTEM_USER);
        mockWellKnownUserSource.IsSystemUser.mockImplementation(
            (u?: UserInfo) => u?.ID === SYSTEM_USER.ID,
        );
        mockRunTreeRegistry.Find.mockReturnValue(undefined);
        mockRunView.mockResolvedValue({ Success: true, Results: [] });
    });

    it('allows a non-admin UI-role user to upload a >2 MiB MP4 via governed system user with verified auth order and exact bytes (M12)', async () => {
        const { provider, savedLinks } = createMockProvider({
            uiCanCreateFiles: false,
            uiCanCreateLinks: false,
        });
        const threeMbMp4 = Buffer.alloc(3 * 1024 * 1024, 0x24);

        const fileId = await StoreFile({
            Content: threeMbMp4,
            FileName: 'video-16x9.mp4',
            MimeType: 'video/mp4',
            Description: 'Rendered MP4 (16:9)',
            ContextUser: UI_USER,
            ArtifactID: ARTIFACT_ID,
            Provider: provider,
        });

        expect(fileId).toBe(FILE_ID_MP4);
        // 1. Both Write AND Read storage account authorization ran BEFORE UploadFile
        expect(mockStorageEvaluator.UserCanAccessAccount).toHaveBeenNthCalledWith(
            1,
            ACCOUNT_ID,
            UI_USER,
            'Write',
            provider,
        );
        expect(mockStorageEvaluator.UserCanAccessAccount).toHaveBeenNthCalledWith(
            2,
            ACCOUNT_ID,
            UI_USER,
            'Read',
            provider,
        );
        expect(mockArtifactPermEngine.ResolvePermissions).toHaveBeenCalledWith(
            provider,
            ARTIFACT_ID,
            UI_USER,
        );
        // Verify strict invocation ordering: auth checks preceded UploadFile
        const authOrder = mockArtifactPermEngine.ResolvePermissions.mock.invocationCallOrder[0];
        const uploadOrder = mockStorageEngine.UploadFile.mock.invocationCallOrder[0];
        expect(authOrder).toBeLessThan(uploadOrder);

        // 2. UploadFile executed as system user with exact 3 MiB buffer
        expect(mockStorageEngine.UploadFile).toHaveBeenCalledTimes(1);
        const uploadArg = mockStorageEngine.UploadFile.mock.calls[0][0];
        expect(uploadArg.contextUser).toBe(SYSTEM_USER);
        expect(uploadArg.storageAccountId).toBe(ACCOUNT_ID);
        expect(Buffer.isBuffer(uploadArg.content)).toBe(true);
        expect(uploadArg.content.byteLength).toBe(3 * 1024 * 1024);
        expect(uploadArg.content.equals(threeMbMp4)).toBe(true);

        // 3. MJ: File Entity Record Links row written for MJ: Artifacts as system user
        expect(savedLinks).toHaveLength(1);
        expect(savedLinks[0]).toMatchObject({
            FileID: FILE_ID_MP4,
            EntityID: ARTIFACTS_ENTITY_ID,
            RecordID: ARTIFACT_ID,
            CreatedAsUserID: SYSTEM_USER.ID,
        });
    });

    it('rejects fail-closed BEFORE uploading when caller lacks Read or Write access to the storage account (H5)', async () => {
        const { provider, savedLinks } = createMockProvider();
        mockStorageEvaluator.UserCanAccessAccount
            .mockResolvedValueOnce(true) // Write granted
            .mockResolvedValueOnce(false); // Read denied!

        await expect(
            StoreFile({
                Content: Buffer.from('mp4-bytes'),
                FileName: 'video-16x9.mp4',
                MimeType: 'video/mp4',
                ContextUser: UI_USER,
                ArtifactID: ARTIFACT_ID,
                Provider: provider,
            }),
        ).rejects.toThrow(/read access/i);

        expect(mockStorageEngine.UploadFile).not.toHaveBeenCalled();
        expect(savedLinks).toHaveLength(0);
    });

    it('rejects ambiguous non-primary storage account sharing a provider so playback never resolves wrong account (H5)', async () => {
        const { provider } = createMockProvider();
        mockStorageEngine.ResolveStorageAccount.mockReturnValue({
            account: { ID: SECONDARY_ACCOUNT_ID, Name: 'Secondary Account' },
            provider: { ID: PROVIDER_ID, Name: 'S3', IsActive: true },
        });
        mockStorageEngine.Accounts = [
            { ID: ACCOUNT_ID, ProviderID: PROVIDER_ID },
            { ID: SECONDARY_ACCOUNT_ID, ProviderID: PROVIDER_ID },
        ];

        await expect(
            StoreFile({
                Content: Buffer.from('mp4-bytes'),
                FileName: 'video-16x9.mp4',
                MimeType: 'video/mp4',
                ContextUser: UI_USER,
                StorageAccountID: SECONDARY_ACCOUNT_ID,
                ArtifactID: ARTIFACT_ID,
                Provider: provider,
            }),
        ).rejects.toThrow(/Ambiguous storage account/i);

        expect(mockStorageEngine.UploadFile).not.toHaveBeenCalled();
    });

    it('rejects fail-closed BEFORE uploading when caller lacks CanEdit on target ArtifactID', async () => {
        const { provider, savedLinks } = createMockProvider();
        mockArtifactPermEngine.ResolvePermissions.mockResolvedValueOnce({
            CanRead: true,
            CanEdit: false,
            CanShare: false,
            CanDelete: false,
            Source: 'Shared',
        });

        await expect(
            StoreFile({
                Content: Buffer.from('mp4-bytes'),
                FileName: 'video-16x9.mp4',
                MimeType: 'video/mp4',
                ContextUser: UI_USER,
                ArtifactID: ARTIFACT_ID,
                Provider: provider,
            }),
        ).rejects.toThrow(/Edit permission/i);

        expect(mockStorageEngine.UploadFile).not.toHaveBeenCalled();
        expect(savedLinks).toHaveLength(0);
    });

    it('awaits AgentRunPersistenceCoordinator.WaitForRunInsert and verifies run UserID ownership before linking (M1)', async () => {
        const { provider, savedLinks } = createMockProvider();
        const waitForRunInsert = vi.fn().mockResolvedValue(undefined);
        mockRunTreeRegistry.Find.mockReturnValue({ WaitForRunInsert: waitForRunInsert });

        // Owned run succeeds
        mockRunView
            .mockResolvedValueOnce({ Success: true, Results: [{ ID: AGENT_RUN_ID, UserID: UI_USER.ID }] })
            .mockResolvedValueOnce({ Success: true, Results: [] }); // existing link check

        const fileId = await StoreFile({
            Content: Buffer.from('audio-stem'),
            FileName: 'narration-line-1.mp3',
            MimeType: 'audio/mpeg',
            ContextUser: UI_USER,
            AgentRunID: AGENT_RUN_ID,
            Provider: provider,
        });

        expect(fileId).toBe(FILE_ID_MP4);
        expect(waitForRunInsert).toHaveBeenCalledWith(AGENT_RUN_ID);
        expect(savedLinks).toHaveLength(1);
        expect(savedLinks[0]).toMatchObject({
            FileID: FILE_ID_MP4,
            EntityID: AGENT_RUNS_ENTITY_ID,
            RecordID: AGENT_RUN_ID,
        });

        // Visible run owned by DIFFERENT user is rejected fail-closed!
        mockRunView.mockResolvedValueOnce({
            Success: true,
            Results: [{ ID: AGENT_RUN_ID, UserID: OTHER_USER.ID }],
        });
        await expect(
            StoreFile({
                Content: Buffer.from('audio-stem'),
                FileName: 'narration-line-2.mp3',
                MimeType: 'audio/mpeg',
                ContextUser: UI_USER,
                AgentRunID: AGENT_RUN_ID,
                Provider: provider,
            }),
        ).rejects.toThrow(/does not own agent run/i);
    });

    it('compensates newly created links, MJ: Files row, and storage object when post-upload linking fails (M3)', async () => {
        const { provider, savedLinks, deletedFileIds } = createMockProvider({
            failSecondLinkSave: true,
        });
        mockRunView
            .mockResolvedValueOnce({ Success: true, Results: [{ ID: AGENT_RUN_ID, UserID: UI_USER.ID }] }) // run ownership
            .mockResolvedValueOnce({ Success: true, Results: [] }) // artifact link check -> none (save #1 succeeds)
            .mockResolvedValueOnce({ Success: true, Results: [] }) // agent run link check -> none (save #2 fails)
            .mockResolvedValueOnce({ Success: true, Results: [] }); // recheck confirms NOT a duplicate race

        await expect(
            StoreFile({
                Content: Buffer.from('mp4-bytes'),
                FileName: 'video-16x9.mp4',
                MimeType: 'video/mp4',
                ContextUser: UI_USER,
                ArtifactID: ARTIFACT_ID,
                AgentRunID: AGENT_RUN_ID,
                Provider: provider,
            }),
        ).rejects.toThrow(/Failed to create MJ: File Entity Record Links/i);

        // First link was compensated, MJ: Files row deleted, and storage object deleted!
        expect(savedLinks).toHaveLength(1);
        expect(savedLinks[0].Deleted).toBe(true);
        expect(deletedFileIds).toEqual([FILE_ID_MP4]);
        expect(mockDriverDeleteObject).toHaveBeenCalledWith('artifacts/2026-12-28/video-16x9.mp4');

        // When MJ: Files Delete() returns false, storage object MUST NOT be deleted (M3)
        mockDriverDeleteObject.mockClear();
        const failFileDel = createMockProvider({
            failSecondLinkSave: true,
            failFileDeleteInCompensation: true,
        });
        mockRunView
            .mockResolvedValueOnce({ Success: true, Results: [{ ID: AGENT_RUN_ID, UserID: UI_USER.ID }] })
            .mockResolvedValueOnce({ Success: true, Results: [] })
            .mockResolvedValueOnce({ Success: true, Results: [] })
            .mockResolvedValueOnce({ Success: true, Results: [] });
        await expect(
            StoreFile({
                Content: Buffer.from('mp4-bytes'),
                FileName: 'video-16x9.mp4',
                MimeType: 'video/mp4',
                ContextUser: UI_USER,
                ArtifactID: ARTIFACT_ID,
                AgentRunID: AGENT_RUN_ID,
                Provider: failFileDel.provider,
            }),
        ).rejects.toThrow(/Failed to create MJ: File Entity Record Links/i);
        expect(mockDriverDeleteObject).not.toHaveBeenCalled();
    });

    it('rejects inactive storage provider fallback even when ResolveStorageAccount returns an account (M2)', async () => {
        const { provider } = createMockProvider();
        mockStorageEngine.ResolveStorageAccount.mockReturnValueOnce({
            account: { ID: ACCOUNT_ID, Name: 'Inactive S3 Account' },
            provider: { ID: PROVIDER_ID, Name: 'S3', IsActive: false },
        });

        await expect(
            StoreFile({
                Content: Buffer.from('mp4-bytes'),
                FileName: 'video-16x9.mp4',
                MimeType: 'video/mp4',
                ContextUser: UI_USER,
                ArtifactID: ARTIFACT_ID,
                Provider: provider,
            }),
        ).rejects.toThrow(/is inactive/i);
        expect(mockStorageEngine.UploadFile).not.toHaveBeenCalled();
    });

    it('returns undefined ONLY on a verified zero-account installation and throws when accounts exist with inactive providers or system user is unconfigured (M2)', async () => {
        const { provider } = createMockProvider();
        mockStorageEngine.HasStorageAccounts = false;
        mockStorageEngine.Accounts = [];
        mockStorageEngine.ResolveStorageAccount.mockReturnValue(null);

        const verifiedZero = await StoreFile({
            Content: Buffer.from('mp4-bytes'),
            FileName: 'video-16x9.mp4',
            MimeType: 'video/mp4',
            ContextUser: UI_USER,
            Provider: provider,
        });
        expect(verifiedZero).toBeUndefined();

        // Accounts exist (inactive provider) -> MUST throw instead of returning undefined!
        mockStorageEngine.Accounts = [{ ID: ACCOUNT_ID, ProviderID: PROVIDER_ID }];
        await expect(
            StoreFile({
                Content: Buffer.from('mp4-bytes'),
                FileName: 'video-16x9.mp4',
                MimeType: 'video/mp4',
                ContextUser: UI_USER,
                Provider: provider,
            }),
        ).rejects.toThrow(/no active file storage provider/i);

        // No system user -> cannot authoritatively verify zero accounts -> MUST throw!
        mockStorageEngine.Accounts = [];
        mockWellKnownUserSource.GetSystemUser.mockResolvedValueOnce(null);
        await expect(
            StoreFile({
                Content: Buffer.from('mp4-bytes'),
                FileName: 'video-16x9.mp4',
                MimeType: 'video/mp4',
                ContextUser: UI_USER,
                Provider: provider,
            }),
        ).rejects.toThrow(/system user/i);
    });

    it('does NOT swallow upload errors — logs clearly and propagates actionable failure', async () => {
        const { provider } = createMockProvider();
        mockStorageEngine.UploadFile.mockRejectedValueOnce(new Error('S3 PutObject 503 SlowDown'));

        await expect(
            StoreFile({
                Content: Buffer.from('mp4-bytes'),
                FileName: 'video-16x9.mp4',
                MimeType: 'video/mp4',
                ContextUser: UI_USER,
                ArtifactID: ARTIFACT_ID,
                Provider: provider,
            }),
        ).rejects.toThrow(/S3 PutObject 503 SlowDown/);

        expect(mockLogError).toHaveBeenCalledWith(expect.stringContaining('video-16x9.mp4'));
        expect(mockLogError).toHaveBeenCalledWith(expect.stringContaining('S3 PutObject 503 SlowDown'));
    });

    it('SyncArtifactFileLinks checks retained artifact versions before removing stale links and rejects IDOR fail-closed (H3 + M11)', async () => {
        const { provider, savedLinks } = createMockProvider();
        const oldMp4Entity = {
            ID: 'existing-old-mp4',
            FileID: FILE_ID_OLD_MP4,
            EntityID: ARTIFACTS_ENTITY_ID,
            RecordID: ARTIFACT_ID,
            Delete: vi.fn().mockResolvedValue(true),
            LatestResult: { CompleteMessage: '' },
        };
        const posterEntity = {
            ID: 'existing-poster',
            FileID: FILE_ID_POSTER,
            EntityID: ARTIFACTS_ENTITY_ID,
            RecordID: ARTIFACT_ID,
            Delete: vi.fn().mockResolvedValue(true),
            LatestResult: { CompleteMessage: '' },
        };
        const unrelatedPdfEntity = {
            ID: 'existing-pdf',
            FileID: FILE_ID_USER_PDF,
            EntityID: ARTIFACTS_ENTITY_ID,
            RecordID: ARTIFACT_ID,
            Delete: vi.fn().mockResolvedValue(true),
            LatestResult: { CompleteMessage: '' },
        };

        mockRunView
            .mockResolvedValueOnce({
                Success: true,
                Results: [oldMp4Entity, posterEntity, unrelatedPdfEntity],
            }) // existing links
            .mockResolvedValueOnce({ Success: true, Results: [] }) // MP4 link check
            .mockResolvedValueOnce({ Success: true, Results: [] }) // Captions link check
            .mockResolvedValueOnce({
                Success: true,
                Results: [
                    {
                        Content: null,
                        FileID: null,
                        Configuration: JSON.stringify({ managedVideoFileIds: [FILE_ID_OLD_MP4, FILE_ID_POSTER] }),
                    },
                ],
            }); // retained + managed provenance check (FILE_ID_USER_PDF is NOT managed!)

        const outcome = await SyncArtifactFileLinks({
            ArtifactID: ARTIFACT_ID,
            FileIDs: [FILE_ID_MP4, FILE_ID_POSTER, FILE_ID_CAPTIONS],
            PreviousFileIDs: [FILE_ID_OLD_MP4, FILE_ID_POSTER, FILE_ID_USER_PDF],
            ContextUser: SYSTEM_USER,
            Provider: provider,
        });

        expect(outcome.LinkedFileIDs).toEqual([FILE_ID_MP4, FILE_ID_CAPTIONS]);
        expect(savedLinks.map((l) => l.FileID)).toEqual([FILE_ID_MP4, FILE_ID_CAPTIONS]);
        // Only managed FILE_ID_OLD_MP4 removed; unmanaged FILE_ID_USER_PDF preserved even though listed in PreviousFileIDs!
        expect(outcome.RemovedFileIDs).toEqual([FILE_ID_OLD_MP4]);
        expect(oldMp4Entity.Delete).toHaveBeenCalledTimes(1);
        expect(posterEntity.Delete).not.toHaveBeenCalled();
        expect(unrelatedPdfEntity.Delete).not.toHaveBeenCalled();

        // Unauthorized caller rejected fail-closed
        mockArtifactPermEngine.ResolvePermissions.mockResolvedValueOnce({
            CanRead: true,
            CanEdit: false,
            CanShare: false,
            CanDelete: false,
            Source: 'Shared',
        });
        await expect(
            SyncArtifactFileLinks({
                ArtifactID: ARTIFACT_ID,
                FileIDs: [FILE_ID_MP4],
                ContextUser: UI_USER,
                Provider: provider,
            }),
        ).rejects.toThrow(/Edit permission/i);
    });

    it('recognizes ambiguous and missing storage account errors as terminal and compensates partial SyncArtifactFileLinks inserts on failure (Round 10 M6 + M9)', async () => {
        // R10-M6: All fatal configuration/authorization errors from resolveTargetStorageAccountId are terminal.
        expect(
            IsTerminalStorageError(
                'Ambiguous storage account "acc-2": provider "prov-1" has multiple storage accounts and playback resolves to primary account "acc-1".',
            ),
        ).toBe(true);
        expect(
            IsTerminalStorageError(
                'Storage account "acc-missing" was not found for Video Studio file upload.',
            ),
        ).toBe(true);
        expect(
            IsTerminalStorageError(
                'File storage accounts exist, but no active file storage provider resolved for Video Studio upload.',
            ),
        ).toBe(true);
        expect(
            IsTerminalStorageError(
                'Video Studio file storage configuration could not be authoritatively verified because the MJ system user is not configured.',
            ),
        ).toBe(true);
        expect(IsTerminalStorageError('Transient S3 timeout')).toBe(false);

        // R10-M9: Partial insert failure inside SyncArtifactFileLinks deletes earlier created links before re-throwing.
        const { provider, savedLinks } = createMockProvider({ failSecondLinkSave: true });
        mockRunView
            .mockResolvedValueOnce({ Success: true, Results: [] }) // existing links
            .mockResolvedValueOnce({ Success: true, Results: [] }) // FILE_ID_MP4 check
            .mockResolvedValueOnce({ Success: true, Results: [] }) // FILE_ID_POSTER check (save #2 fails)
            .mockResolvedValueOnce({ Success: true, Results: [] }); // duplicate-race recheck -> none

        await expect(
            SyncArtifactFileLinks({
                ArtifactID: ARTIFACT_ID,
                FileIDs: [FILE_ID_MP4, FILE_ID_POSTER],
                ContextUser: SYSTEM_USER,
                Provider: provider,
            }),
        ).rejects.toThrow(/Failed to create MJ: File Entity Record Links/i);

        expect(savedLinks).toHaveLength(1);
        expect(savedLinks[0].FileID).toBe(FILE_ID_MP4);
        expect(savedLinks[0].Deleted).toBe(true);
    });

    it('validates artifact/agent-run authorization in VerifyDurableStorageAvailable and fails closed when retention lookup throws during SyncArtifactFileLinks compensation (Round 12 M9 + M10)', async () => {
        // R12-M9: Even with Read/Write on storage account, VerifyDurableStorageAvailable MUST reject
        // when caller lacks CanCreate on MJ: Artifacts or does not own AgentRunID!
        const { provider: noCreateProvider } = createMockProvider({ uiCanCreateArtifacts: false });
        const noCreateRes = await VerifyDurableStorageAvailable({
            StorageAccountID: ACCOUNT_ID,
            ContextUser: UI_USER,
            Provider: noCreateProvider,
        });
        expect(noCreateRes.Available).toBe(false);
        expect(noCreateRes.Reason).toMatch(/create Video Production artifacts/i);

        const { provider: okProvider } = createMockProvider();
        mockRunView.mockResolvedValueOnce({
            Success: true,
            Results: [{ ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', UserID: 'other-user-id' }],
        });
        const foreignRunRes = await VerifyDurableStorageAvailable({
            StorageAccountID: ACCOUNT_ID,
            ContextUser: UI_USER,
            Provider: okProvider,
            AgentRunID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        });
        expect(foreignRunRes.Available).toBe(false);
        expect(foreignRunRes.Reason).toMatch(/does not own agent run/i);

        // R12-M10: When retention lookup throws during compensation after a partial SyncArtifactFileLinks
        // failure, compensation MUST fail closed and NOT delete newly created links!
        const { provider: compProvider, savedLinks } = createMockProvider({ failSecondLinkSave: true });
        mockRunView
            .mockResolvedValueOnce({ Success: true, Results: [] }) // existing links
            .mockResolvedValueOnce({ Success: true, Results: [] }) // FILE_ID_MP4 check
            .mockResolvedValueOnce({ Success: true, Results: [] }) // FILE_ID_POSTER check (save #2 fails)
            .mockResolvedValueOnce({ Success: true, Results: [] }) // duplicate-race recheck
            .mockRejectedValueOnce(new Error('DB unreachable during retention verification')); // compensation lookup fails

        await expect(
            SyncArtifactFileLinks({
                ArtifactID: ARTIFACT_ID,
                FileIDs: [FILE_ID_MP4, FILE_ID_POSTER],
                ContextUser: SYSTEM_USER,
                Provider: compProvider,
            }),
        ).rejects.toThrow(/Failed to create MJ: File Entity Record Links/i);

        expect(savedLinks).toHaveLength(1);
        expect(savedLinks[0].FileID).toBe(FILE_ID_MP4);
        // Fail-closed: link MUST NOT be deleted when retention verification failed!
        expect(savedLinks[0].Deleted).toBe(false);
    });
});
