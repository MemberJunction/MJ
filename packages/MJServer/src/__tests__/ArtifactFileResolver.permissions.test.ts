import 'reflect-metadata';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IMetadataProvider, RunViewParams, RunViewResult, UserInfo } from '@memberjunction/core';
import { MJArtifactVersionEntity, MJFileEntity } from '@memberjunction/core-entities';

const { getAccountsByProviderID, getDriver, createDownloadUrl } = vi.hoisted(() => ({
    getAccountsByProviderID: vi.fn(),
    getDriver: vi.fn(),
    createDownloadUrl: vi.fn(async (key: string) => `https://signed.example/${key}`),
}));

vi.mock('type-graphql', () => {
    const noopDecorator = () => () => undefined;
    return {
        Resolver: noopDecorator,
        Query: noopDecorator,
        Arg: noopDecorator,
        Ctx: noopDecorator,
    };
});

vi.mock('../generic/ResolverBase.js', () => ({
    ResolverBase: class {
        protected GetUserFromPayload(payload?: { userRecord?: UserInfo }): UserInfo | undefined {
            return payload?.userRecord;
        }
    },
}));

vi.mock('@memberjunction/storage', () => ({
    FileStorageEngine: {
        Instance: {
            Config: vi.fn(async () => undefined),
            GetAccountsByProviderID: getAccountsByProviderID,
            GetDriver: getDriver,
            // The storage gate (account + tracked-file checks) is covered in FileResolver.storageAccess.test.ts;
            // here it resolves the provider's first account the way the real engine does when access is granted.
            ResolveFileObject: vi.fn(async (file: { ProviderID: string; ProviderKey: string | null; Name: string }) => {
                const accounts = getAccountsByProviderID(file.ProviderID) as Array<{ ID: string }>;
                if (accounts.length === 0) return null;
                const driver = await getDriver(accounts[0].ID);
                return { Account: accounts[0], Driver: driver, ObjectKey: file.ProviderKey || file.Name };
            }),
        },
    },
}));

import {
    ArtifactFileResolver,
    ARTIFACT_FILE_ACCESS_DENIED_MESSAGE,
} from '../resolvers/ArtifactFileResolver.js';
import type { AppContext } from '../types.js';

const ARTIFACT_OWNED = '11111111-1111-4111-8111-111111111111';
const ARTIFACT_COLLECTION_SHARED = '22222222-2222-4222-8222-222222222222';
const ARTIFACT_PRIVATE = '33333333-3333-4333-8333-333333333333';
const ARTIFACT_DIRECT_SHARED = '44444444-4444-4444-8444-444444444444';
const VERSION_OWNED = 'aaaa1111-1111-4111-8111-111111111111';
const VERSION_SHARED = 'aaaa2222-2222-4222-8222-222222222222';
const VERSION_PRIVATE = 'aaaa3333-3333-4333-8333-333333333333';
const VERSION_DIRECT = 'aaaa4444-4444-4444-8444-444444444444';
const COLLECTION_TEAM = 'cccc2222-2222-4222-8222-222222222222';
const FILE_ID = 'ffff1111-1111-4111-8111-111111111111';
const OWNER_USER_ID = '00000001-0000-4000-8000-000000000001';
const COLLEAGUE_USER_ID = '00000002-0000-4000-8000-000000000002';
const OUTSIDER_USER_ID = '00000003-0000-4000-8000-000000000003';
const COLLECTION_OWNER_USER_ID = '00000004-0000-4000-8000-000000000004';
const GRANTEE_USER_ID = '00000005-0000-4000-8000-000000000005';

function createTestUser(id: string, name: string): UserInfo {
    const u = new UserInfo();
    u.ID = id;
    u.Name = name;
    u.Email = `${name.toLowerCase()}@example.com`;
    return u;
}

interface FakeVersionRow {
    ID: string;
    ArtifactID: string;
    ContentMode: MJArtifactVersionEntity['ContentMode'];
    FileID: string | null;
}

const VERSIONS: Record<string, FakeVersionRow> = {
    [VERSION_OWNED]: { ID: VERSION_OWNED, ArtifactID: ARTIFACT_OWNED, ContentMode: 'File', FileID: FILE_ID },
    [VERSION_SHARED]: { ID: VERSION_SHARED, ArtifactID: ARTIFACT_COLLECTION_SHARED, ContentMode: 'File', FileID: FILE_ID },
    [VERSION_PRIVATE]: { ID: VERSION_PRIVATE, ArtifactID: ARTIFACT_PRIVATE, ContentMode: 'File', FileID: FILE_ID },
    [VERSION_DIRECT]: { ID: VERSION_DIRECT, ArtifactID: ARTIFACT_DIRECT_SHARED, ContentMode: 'File', FileID: FILE_ID },
};

const ARTIFACT_IDS = [ARTIFACT_OWNED, ARTIFACT_COLLECTION_SHARED, ARTIFACT_PRIVATE, ARTIFACT_DIRECT_SHARED];

type Row = Record<string, string | boolean | null>;

function ok(rows: Row[]): RunViewResult<Row> {
    return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 1, ErrorMessage: '', UserViewRunID: '' };
}

/** Answers the RunView lookups the resolver makes; `failEntity` makes that entity's lookup fail. */
function answerRunView(params: RunViewParams, failEntity?: string): RunViewResult<Row> {
    if (params.EntityName === failEntity) {
        return { ...ok([]), Success: false, ErrorMessage: 'lookup failed' };
    }
    const filter = (params.ExtraFilter ?? '').toLowerCase();
    switch (params.EntityName) {
        case 'MJ: Artifacts': {
            const id = ARTIFACT_IDS.find((a) => filter.includes(a.toLowerCase()));
            return ok(id ? [{ ID: id, UserID: OWNER_USER_ID }] : []);
        }
        case 'MJ: Artifact Permissions':
            if (filter.includes(ARTIFACT_DIRECT_SHARED.toLowerCase()) && filter.includes(GRANTEE_USER_ID.toLowerCase())) {
                return ok([{ CanRead: true, CanEdit: false, CanDelete: false, CanShare: false }]);
            }
            return ok([]);
        case 'MJ: Artifact Versions':
            return ok(Object.values(VERSIONS).filter((v) => filter.includes(v.ArtifactID.toLowerCase())).map((v) => ({ ID: v.ID })));
        case 'MJ: Collection Artifacts':
            return ok(filter.includes(VERSION_SHARED.toLowerCase()) ? [{ CollectionID: COLLECTION_TEAM }] : []);
        case 'MJ: Collections':
            return ok(filter.includes(COLLECTION_TEAM.toLowerCase()) ? [{ ID: COLLECTION_TEAM, OwnerID: COLLECTION_OWNER_USER_ID }] : []);
        case 'MJ: Collection Permissions':
            if (filter.includes(COLLECTION_TEAM.toLowerCase()) && filter.includes(COLLEAGUE_USER_ID.toLowerCase())) {
                return ok([{ CanRead: true, CanEdit: false, CanDelete: false, CanShare: false }]);
            }
            return ok([]);
        default:
            return ok([]);
    }
}

function createFakeProvider(failEntity?: string): {
    provider: IMetadataProvider;
    fileLoadSpy: ReturnType<typeof vi.fn>;
} {
    const fileLoadSpy = vi.fn(async (_id: string) => true);
    const runView = vi.fn(async (params: RunViewParams) => answerRunView(params, failEntity));
    const runViews = vi.fn(async (list: RunViewParams[]) => list.map((params) => answerRunView(params, failEntity)));

    const getEntityObject = vi.fn(async (entityName: string) => {
        if (entityName === 'MJ: Artifact Versions') {
            const versionStub: Pick<MJArtifactVersionEntity, 'ID' | 'ArtifactID' | 'ContentMode' | 'FileID'> & {
                Load: (id: string) => Promise<boolean>;
            } = {
                ID: '',
                ArtifactID: '',
                ContentMode: 'Text',
                FileID: null,
                Load: async (id: string): Promise<boolean> => {
                    const found = VERSIONS[id];
                    if (!found) {
                        return false;
                    }
                    Object.assign(versionStub, found);
                    return true;
                },
            };
            return versionStub;
        }
        const fileStub: Pick<MJFileEntity, 'ID' | 'Name' | 'ProviderID' | 'ProviderKey'> & {
            Load: (id: string) => Promise<boolean>;
        } = {
            ID: FILE_ID,
            Name: 'report.pdf',
            ProviderID: 'prov-1',
            ProviderKey: 'artifacts/2026-11-09/report.pdf',
            Load: fileLoadSpy,
        };
        return fileStub;
    });

    const providerStub = {
        Entities: [],
        RunView: runView,
        RunViews: runViews,
        GetEntityObject: getEntityObject,
    };

    return { provider: providerStub as unknown as IMetadataProvider, fileLoadSpy };
}

function createContext(provider: IMetadataProvider, user?: UserInfo): AppContext {
    const partial: Partial<AppContext> = {
        providers: [{ provider: provider as AppContext['providers'][number]['provider'], type: 'Read-Write' }],
        userPayload: {
            email: user?.Email ?? '',
            sessionId: 'sess-1',
            userRecord: user,
        },
    };
    return partial as AppContext;
}

describe('ArtifactFileResolver — artifact read gate before the signed URL is built', () => {
    const resolver = new ArtifactFileResolver();
    const owner = createTestUser(OWNER_USER_ID, 'Owner');
    const colleague = createTestUser(COLLEAGUE_USER_ID, 'Colleague');
    const outsider = createTestUser(OUTSIDER_USER_ID, 'Outsider');
    const collectionOwner = createTestUser(COLLECTION_OWNER_USER_ID, 'CollectionOwner');
    const grantee = createTestUser(GRANTEE_USER_ID, 'Grantee');

    beforeEach(() => {
        vi.clearAllMocks();
        getAccountsByProviderID.mockReturnValue([{ ID: 'acct-1' }]);
        getDriver.mockResolvedValue({ CreatePreAuthDownloadUrl: createDownloadUrl });
    });

    it('refuses unauthenticated requests before touching any entity', async () => {
        const { provider, fileLoadSpy } = createFakeProvider();
        await expect(resolver.ArtifactFileDownloadUrl(VERSION_OWNED, createContext(provider))).rejects.toThrow('Unauthorized');
        expect(fileLoadSpy).not.toHaveBeenCalled();
        expect(getDriver).not.toHaveBeenCalled();
    });

    it('refuses a caller without read access on the artifact before loading MJ: Files', async () => {
        const { provider, fileLoadSpy } = createFakeProvider();
        await expect(
            resolver.ArtifactFileDownloadUrl(VERSION_PRIVATE, createContext(provider, outsider)),
        ).rejects.toThrow(ARTIFACT_FILE_ACCESS_DENIED_MESSAGE);
        expect(fileLoadSpy).not.toHaveBeenCalled();
        expect(getDriver).not.toHaveBeenCalled();
        expect(createDownloadUrl).not.toHaveBeenCalled();
    });

    it('refuses a collection-shared artifact to a caller with no grant on that collection', async () => {
        const { provider } = createFakeProvider();
        await expect(
            resolver.ArtifactFileDownloadUrl(VERSION_SHARED, createContext(provider, outsider)),
        ).rejects.toThrow(ARTIFACT_FILE_ACCESS_DENIED_MESSAGE);
        expect(createDownloadUrl).not.toHaveBeenCalled();
    });

    it('refuses magic-link principals', async () => {
        const { provider } = createFakeProvider();
        const linkUser = createTestUser(OWNER_USER_ID, 'Owner');
        linkUser.IsMagicLinkAnonymous = true;
        await expect(
            resolver.ArtifactFileDownloadUrl(VERSION_OWNED, createContext(provider, linkUser)),
        ).rejects.toThrow(ARTIFACT_FILE_ACCESS_DENIED_MESSAGE);
        expect(createDownloadUrl).not.toHaveBeenCalled();
    });

    it('refuses when a permission lookup fails', async () => {
        const { provider } = createFakeProvider('MJ: Collection Permissions');
        await expect(
            resolver.ArtifactFileDownloadUrl(VERSION_SHARED, createContext(provider, colleague)),
        ).rejects.toThrow(ARTIFACT_FILE_ACCESS_DENIED_MESSAGE);
        expect(createDownloadUrl).not.toHaveBeenCalled();
    });

    it('allows the artifact owner', async () => {
        const { provider } = createFakeProvider();
        const url = await resolver.ArtifactFileDownloadUrl(VERSION_OWNED, createContext(provider, owner));
        expect(url).toBe('https://signed.example/artifacts/2026-11-09/report.pdf');
        expect(getDriver).toHaveBeenCalledTimes(1);
    });

    it('allows a user with a direct Artifact Permissions read grant', async () => {
        const { provider } = createFakeProvider();
        const url = await resolver.ArtifactFileDownloadUrl(VERSION_DIRECT, createContext(provider, grantee));
        expect(url).toBe('https://signed.example/artifacts/2026-11-09/report.pdf');
    });

    it('allows a user granted read via Collection Permissions', async () => {
        const { provider } = createFakeProvider();
        const url = await resolver.ArtifactFileDownloadUrl(VERSION_SHARED, createContext(provider, colleague));
        expect(url).toBe('https://signed.example/artifacts/2026-11-09/report.pdf');
    });

    it('allows the owner of a collection that holds the artifact', async () => {
        const { provider } = createFakeProvider();
        const url = await resolver.ArtifactFileDownloadUrl(VERSION_SHARED, createContext(provider, collectionOwner));
        expect(url).toBe('https://signed.example/artifacts/2026-11-09/report.pdf');
    });

    it('still propagates storage errors when the caller can read the artifact', async () => {
        const { provider } = createFakeProvider();
        getAccountsByProviderID.mockReturnValueOnce([]);
        await expect(
            resolver.ArtifactFileDownloadUrl(VERSION_OWNED, createContext(provider, owner)),
        ).rejects.toThrow('No FileStorageAccount found for ProviderID prov-1');
        expect(createDownloadUrl).not.toHaveBeenCalled();
    });
});
