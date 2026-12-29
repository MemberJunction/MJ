/**
 * AttachmentUploadResolver.test.ts — proves UI-role users can upload non-inline
 * attachments ONLY to their own conversation detail or a record they may edit,
 * with server-side MIME/size enforcement and zero reliance on `UI` having
 * `CanCreate` on `MJ: Files` or `MJ: File Entity Record Links`.
 */
import 'reflect-metadata';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    systemUser: { ID: '00000000-0000-4000-8000-000000000099', Name: 'System' },
    signUpload: vi.fn(() => ({ Token: 'signed-upload-jwt', ExpiresAt: new Date(Date.now() + 60_000) })),
    consumeUpload: vi.fn(),
    uploadFile: vi.fn(),
    resolveStorageAccount: vi.fn(),
    engineConfig: vi.fn(async () => undefined),
    userCanAccessAccount: vi.fn(async () => true),
    runView: vi.fn(),
    getSystemUser: vi.fn(),
    savedRecords: [] as Array<{ entityName: string; user: object; fields: Record<string, unknown> }>,
}));

vi.mock('type-graphql', () => {
    const noop = () => () => undefined;
    return {
        Arg: noop,
        Ctx: noop,
        Field: noop,
        InputType: noop,
        Int: Number,
        Mutation: noop,
        ObjectType: noop,
        Resolver: noop,
    };
});

vi.mock('../apiRoot.js', () => ({
    ApiRoute: (routePath: string) => (routePath.startsWith('/') ? routePath : `/${routePath}`),
}));

vi.mock('../auth/scopeLimitedAccess.js', () => ({
    RefuseScopeLimitedPrincipals: () => () => undefined,
}));

vi.mock('../rest/MediaAccessKeys.js', () => ({
    MediaAccessKeyManager: {
        Instance: {
            SignUpload: mocks.signUpload,
        },
    },
}));

vi.mock('../rest/UploadTokenManager.js', () => ({
    UploadTokenManager: {
        Instance: {
            MaxFileSizeBytes: 100 * 1024 * 1024,
            Consume: mocks.consumeUpload,
        },
    },
}));

vi.mock('@memberjunction/storage', () => ({
    FileStorageEngine: {
        Instance: {
            Config: mocks.engineConfig,
            ResolveStorageAccount: mocks.resolveStorageAccount,
            UploadFile: mocks.uploadFile,
        },
    },
    StorageAccessEvaluator: {
        Instance: {
            UserCanAccessAccount: mocks.userCanAccessAccount,
        },
    },
}));

vi.mock('@memberjunction/core', async () => {
    const actual = await vi.importActual<typeof import('@memberjunction/core')>('@memberjunction/core');
    return {
        ...actual,
        WellKnownUserSource: {
            Instance: {
                GetSystemUser: mocks.getSystemUser,
            },
        },
        RunView: {
            FromMetadataProvider: () => ({
                RunView: mocks.runView,
            }),
        },
    };
});

import { EntityPermissionType, type UserInfo } from '@memberjunction/core';
import {
    AttachmentUploadResolver,
    DEFAULT_MAX_SCOPED_ATTACHMENT_BYTES,
    ValidateScopedAttachmentMetadata,
} from '../resolvers/AttachmentUploadResolver.js';
import type { AppContext } from '../types.js';

const UI_USER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222';
const CONV_ID = '33333333-3333-4333-8333-333333333333';
const DETAIL_MINE = '44444444-4444-4444-8444-444444444444';
const DETAIL_OTHER = '55555555-5555-4555-8555-555555555555';
const ACCOUNT_ID = '66666666-6666-4666-8666-666666666666';
const FILE_ID = '77777777-7777-4777-8777-777777777777';
const MODALITY_FILE_ID = '88888888-8888-4888-8888-888888888888';

const uiUser = {
    ID: UI_USER_ID,
    Name: 'UI End User',
    UserRoles: [{ RoleName: 'UI', RoleID: 'role-ui' }],
} as unknown as UserInfo;

function buildMockProvider(options?: {
    detailUserById?: Record<string, string | null>;
    conversationUserId?: string | null;
    contactsCanUpdate?: boolean;
    attachmentCanCreate?: boolean;
    updateRlsClause?: string;
    getEffectiveRowFilterSpy?: ReturnType<typeof vi.fn>;
}) {
    const detailUsers = options?.detailUserById ?? {
        [DETAIL_MINE]: UI_USER_ID,
        [DETAIL_OTHER]: OTHER_USER_ID,
    };
    const entities: Record<string, object> = {
        'MJ: Conversation Detail Attachments': {
            ID: 'ent-cda',
            Name: 'MJ: Conversation Detail Attachments',
            GetUserPermisions: () => ({
                CanRead: true,
                CanCreate: options?.attachmentCanCreate ?? true,
                CanUpdate: true,
                CanDelete: true,
            }),
        },
        'MJ: Files': {
            ID: 'ent-files',
            Name: 'MJ: Files',
            // Explicitly proves UI user has CanCreate = false!
            GetUserPermisions: () => ({ CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false }),
        },
        'MJ: File Entity Record Links': {
            ID: 'ent-links',
            Name: 'MJ: File Entity Record Links',
            // Explicitly proves UI user has CanCreate = false!
            GetUserPermisions: () => ({ CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false }),
        },
        Contacts: {
            ID: 'ent-contacts',
            Name: 'Contacts',
            FirstPrimaryKey: { Name: 'ID' },
            PrimaryKeys: [{ Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' }],
            Fields: [
                { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier', NeedsQuotes: true },
                { Name: 'ParentID', IsPrimaryKey: false, Type: 'uniqueidentifier', NeedsQuotes: true },
            ],
            GetUserPermisions: () => ({
                CanRead: true,
                CanCreate: false,
                CanUpdate: options?.contactsCanUpdate ?? true,
                CanDelete: false,
            }),
            GetEffectiveRowFilterWhereClause: (user: UserInfo, type: EntityPermissionType, returnPrefix: string) => {
                options?.getEffectiveRowFilterSpy?.(user, type, returnPrefix);
                const raw = options?.updateRlsClause ?? '';
                if (!raw) return '';
                return returnPrefix && returnPrefix.length > 0 ? `${returnPrefix} ${raw}` : raw;
            },
        },
        OrgMembers: {
            ID: 'ent-org-members',
            Name: 'OrgMembers',
            FirstPrimaryKey: { Name: 'OrgID' },
            PrimaryKeys: [
                { Name: 'OrgID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
                { Name: 'MemberID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
            ],
            Fields: [
                { Name: 'OrgID', IsPrimaryKey: true, Type: 'uniqueidentifier', NeedsQuotes: true },
                { Name: 'MemberID', IsPrimaryKey: true, Type: 'uniqueidentifier', NeedsQuotes: true },
            ],
            GetUserPermisions: () => ({
                CanRead: true,
                CanCreate: false,
                CanUpdate: true,
                CanDelete: false,
            }),
            GetEffectiveRowFilterWhereClause: (user: UserInfo, type: EntityPermissionType, returnPrefix: string) => {
                options?.getEffectiveRowFilterSpy?.(user, type, returnPrefix);
                const raw = options?.updateRlsClause ?? '';
                if (!raw) return '';
                return returnPrefix && returnPrefix.length > 0 ? `${returnPrefix} ${raw}` : raw;
            },
        },
    };

    return {
        EntityByName: (name: string) => entities[name] ?? null,
        GetEntityObject: async (entityName: string, user: UserInfo) => {
            if (entityName === 'MJ: Conversation Details') {
                const obj = {
                    ID: '',
                    UserID: null as string | null,
                    ConversationID: CONV_ID,
                    Load: async (id: string) => {
                        if (!(id in detailUsers)) return false;
                        obj.ID = id;
                        obj.UserID = detailUsers[id];
                        return true;
                    },
                };
                return obj;
            }
            if (entityName === 'MJ: Conversations') {
                const obj = {
                    ID: '',
                    UserID: options?.conversationUserId ?? UI_USER_ID,
                    Load: async (id: string) => {
                        if (id !== CONV_ID) return false;
                        obj.ID = id;
                        return true;
                    },
                };
                return obj;
            }
            if (entityName === 'MJ: Conversation Detail Attachments' || entityName === 'MJ: File Entity Record Links') {
                // Enforce the real permission rule: UI user CANNOT directly save File Entity Record Links!
                if (entityName === 'MJ: File Entity Record Links' && user.ID !== mocks.systemUser.ID) {
                    throw new Error('Permission denied: UI cannot create MJ: File Entity Record Links directly.');
                }
                const fields: Record<string, unknown> = {};
                const row: Record<string, unknown> = {
                    ID: `saved-${mocks.savedRecords.length + 1}`,
                    NewRecord: () => undefined,
                    Save: async () => {
                        mocks.savedRecords.push({ entityName, user, fields: { ...fields } });
                        return true;
                    },
                };
                return new Proxy(row, {
                    set(target, prop, value) {
                        if (typeof prop === 'string') {
                            fields[prop] = value;
                            target[prop] = value;
                        }
                        return true;
                    },
                });
            }
            throw new Error(`Unexpected GetEntityObject: ${entityName}`);
        },
    };
}

function makeContext(user: UserInfo | undefined, provider: object): AppContext {
    return {
        userPayload: user ? { userRecord: user } : undefined,
        providers: [
            { type: 'Read-Write', provider },
            { type: 'Read-Only', provider },
        ],
        dataSource: provider,
    } as unknown as AppContext;
}

describe('AttachmentUploadResolver (F-2)', () => {
    const resolver = new AttachmentUploadResolver();

    beforeEach(() => {
        vi.clearAllMocks();
        mocks.savedRecords.length = 0;
        mocks.getSystemUser.mockResolvedValue(mocks.systemUser);
        mocks.resolveStorageAccount.mockReturnValue({ account: { ID: ACCOUNT_ID } });
        mocks.userCanAccessAccount.mockResolvedValue(true);
        mocks.uploadFile.mockResolvedValue({ FileID: FILE_ID });
        mocks.runView.mockResolvedValue({
            Success: true,
            Results: [{ ID: MODALITY_FILE_ID, Name: 'File' }],
        });
    });

    it('validates MIME allowlist and size ceiling server-side', () => {
        expect(ValidateScopedAttachmentMetadata('doc.pdf', 'application/pdf; charset=binary', 1024)).toMatchObject({
            Valid: true,
            MimeType: 'application/pdf',
        });
        expect(ValidateScopedAttachmentMetadata('evil.html', 'text/html', 100).Valid).toBe(false);
        expect(ValidateScopedAttachmentMetadata('pic.svg', 'image/svg+xml', 100).Valid).toBe(false);
        expect(ValidateScopedAttachmentMetadata('huge.pdf', 'application/pdf', DEFAULT_MAX_SCOPED_ATTACHMENT_BYTES + 1).Valid).toBe(false);
    });

    it('unblocks UI-role user uploading a > 1 MB attachment to their own conversation detail', async () => {
        const provider = buildMockProvider();
        const twoMb = 2 * 1024 * 1024;
        const mint = await resolver.CreateScopedAttachmentUploadToken(
            {
                FileName: 'report.pdf',
                MimeType: 'application/pdf',
                SizeBytes: twoMb,
                ConversationDetailID: DETAIL_MINE,
            },
            makeContext(uiUser, provider),
        );
        expect(mint).toEqual({
            Success: true,
            Token: 'signed-upload-jwt',
            Url: '/media/upload-stage',
        });
        expect(mocks.signUpload).toHaveBeenCalledWith(UI_USER_ID, undefined, twoMb);

        mocks.consumeUpload.mockReturnValue({
            buffer: Buffer.alloc(twoMb, 1),
            fileName: 'report.pdf',
            mimeType: 'application/pdf',
            contentLength: twoMb,
        });

        const finalized = await resolver.FinalizeScopedAttachmentUpload(
            {
                UploadToken: 'upt_123',
                FileName: 'report.pdf',
                MimeType: 'application/pdf',
                ConversationDetailID: DETAIL_MINE,
            },
            makeContext(uiUser, provider),
        );
        expect(finalized).toEqual({
            Success: true,
            FileID: FILE_ID,
            AttachmentID: 'saved-1',
            MimeType: 'application/pdf',
            SizeBytes: twoMb,
        });
        // Proves privileged MJ: Files upload executed as systemUser AFTER ownership check.
        expect(mocks.uploadFile).toHaveBeenCalledWith(
            expect.objectContaining({
                contextUser: mocks.systemUser,
                storageAccountId: ACCOUNT_ID,
                mimeType: 'application/pdf',
            }),
        );
        expect(mocks.savedRecords).toHaveLength(1);
        expect(mocks.savedRecords[0].entityName).toBe('MJ: Conversation Detail Attachments');
        expect(mocks.savedRecords[0].fields.FileID).toBe(FILE_ID);
        expect(mocks.savedRecords[0].fields.InlineData).toBeNull();
    });

    it('denies UI-role user attaching to another user conversation detail', async () => {
        const provider = buildMockProvider();
        const result = await resolver.CreateScopedAttachmentUploadToken(
            {
                FileName: 'report.pdf',
                MimeType: 'application/pdf',
                SizeBytes: 2048,
                ConversationDetailID: DETAIL_OTHER,
            },
            makeContext(uiUser, provider),
        );
        expect(result.Success).toBe(false);
        expect(mocks.signUpload).not.toHaveBeenCalled();
    });

    it('unblocks UI-role user attaching to an editable entity record and creates link as systemUser', async () => {
        const provider = buildMockProvider({ contactsCanUpdate: true });
        mocks.runView.mockResolvedValue({ Success: true, Results: [{ ID: 'contact-1' }] });
        mocks.consumeUpload.mockReturnValue({
            buffer: Buffer.alloc(1_500_000, 2),
            fileName: 'contract.pdf',
            mimeType: 'application/pdf',
            contentLength: 1_500_000,
        });

        const finalized = await resolver.FinalizeScopedAttachmentUpload(
            {
                UploadToken: 'upt_rec',
                FileName: 'contract.pdf',
                MimeType: 'application/pdf',
                EntityName: 'Contacts',
                RecordID: '11111111-1111-4111-8111-222222222222',
            },
            makeContext(uiUser, provider),
        );
        expect(finalized).toEqual({
            Success: true,
            FileID: FILE_ID,
            LinkID: 'saved-1',
            MimeType: 'application/pdf',
            SizeBytes: 1_500_000,
        });
        expect(mocks.savedRecords[0].entityName).toBe('MJ: File Entity Record Links');
        expect(mocks.savedRecords[0].user).toBe(mocks.systemUser);
        expect(mocks.savedRecords[0].fields.EntityID).toBe('ent-contacts');
    });

    it('denies UI-role user targeting an entity record they cannot edit', async () => {
        const provider = buildMockProvider({ contactsCanUpdate: false });
        const result = await resolver.CreateScopedAttachmentUploadToken(
            {
                FileName: 'contract.pdf',
                MimeType: 'application/pdf',
                SizeBytes: 2048,
                EntityName: 'Contacts',
                RecordID: '11111111-1111-4111-8111-222222222222',
            },
            makeContext(uiUser, provider),
        );
        expect(result.Success).toBe(false);
        expect(mocks.signUpload).not.toHaveBeenCalled();
    });

    it('enforces actual staged buffer size ceiling on finalize even if mint metadata lied', async () => {
        const provider = buildMockProvider();
        mocks.consumeUpload.mockReturnValue({
            buffer: Buffer.alloc(DEFAULT_MAX_SCOPED_ATTACHMENT_BYTES + 1, 0),
            fileName: 'huge.pdf',
            mimeType: 'application/pdf',
            contentLength: DEFAULT_MAX_SCOPED_ATTACHMENT_BYTES + 1,
        });
        const result = await resolver.FinalizeScopedAttachmentUpload(
            {
                UploadToken: 'upt_huge',
                FileName: 'huge.pdf',
                MimeType: 'application/pdf',
                ConversationDetailID: DETAIL_MINE,
            },
            makeContext(uiUser, provider),
        );
        expect(result.Success).toBe(false);
        expect(mocks.uploadFile).not.toHaveBeenCalled();
    });

    it('refuses direct targeting of MJ: Files and MJ: File Entity Record Links and fails closed without system user', async () => {
        const provider = buildMockProvider();
        const blocked = await resolver.CreateScopedAttachmentUploadToken(
            {
                FileName: 'a.pdf',
                MimeType: 'application/pdf',
                SizeBytes: 100,
                EntityName: 'MJ: Files',
                RecordID: FILE_ID,
            },
            makeContext(uiUser, provider),
        );
        expect(blocked.Success).toBe(false);

        mocks.getSystemUser.mockResolvedValue(null);
        const noSys = await resolver.CreateScopedAttachmentUploadToken(
            {
                FileName: 'a.pdf',
                MimeType: 'application/pdf',
                SizeBytes: 100,
                ConversationDetailID: DETAIL_MINE,
            },
            makeContext(uiUser, provider),
        );
        expect(noSys.Success).toBe(false);
    });

    it('denies upload when StorageAccessEvaluator denies write access to the default storage account', async () => {
        const provider = buildMockProvider();
        mocks.userCanAccessAccount.mockResolvedValue(false);
        const result = await resolver.CreateScopedAttachmentUploadToken(
            {
                FileName: 'a.pdf',
                MimeType: 'application/pdf',
                SizeBytes: 100,
                ConversationDetailID: DETAIL_MINE,
            },
            makeContext(uiUser, provider),
        );
        expect(result.Success).toBe(false);
        expect(mocks.signUpload).not.toHaveBeenCalled();
    });

    it('rejects non-PK record segment (ParentID|<victim>) to prevent record-attachment auth bypass (F-6)', async () => {
        const provider = buildMockProvider();
        const victimId = '99999999-9999-4999-8999-999999999999';

        const mint = await resolver.CreateScopedAttachmentUploadToken(
            {
                FileName: 'contract.pdf',
                MimeType: 'application/pdf',
                SizeBytes: 2048,
                EntityName: 'Contacts',
                RecordID: `ParentID|${victimId}`,
            },
            makeContext(uiUser, provider),
        );
        expect(mint.Success).toBe(false);
        expect(mint.ErrorMessage).toContain('Invalid primary key');
        expect(mocks.runView).not.toHaveBeenCalled();
        expect(mocks.signUpload).not.toHaveBeenCalled();

        mocks.consumeUpload.mockReturnValue({
            buffer: Buffer.alloc(1024, 1),
            fileName: 'contract.pdf',
            mimeType: 'application/pdf',
            contentLength: 1024,
        });
        const finalized = await resolver.FinalizeScopedAttachmentUpload(
            {
                UploadToken: 'upt_bypass',
                FileName: 'contract.pdf',
                MimeType: 'application/pdf',
                EntityName: 'Contacts',
                RecordID: `ParentID|${victimId}`,
            },
            makeContext(uiUser, provider),
        );
        expect(finalized.Success).toBe(false);
        expect(mocks.consumeUpload).not.toHaveBeenCalled();
        expect(mocks.uploadFile).not.toHaveBeenCalled();
    });

    it('rejects duplicate PKs and partial composite keys, and builds stored RecordID from authorized row (F-6)', async () => {
        const provider = buildMockProvider();

        // Duplicate PK column in composite-key entity
        const dup = await resolver.CreateScopedAttachmentUploadToken(
            {
                FileName: 'doc.pdf',
                MimeType: 'application/pdf',
                SizeBytes: 1024,
                EntityName: 'OrgMembers',
                RecordID: 'OrgID|org-1||OrgID|org-2',
            },
            makeContext(uiUser, provider),
        );
        expect(dup.Success).toBe(false);
        expect(mocks.runView).not.toHaveBeenCalled();

        // Partial composite key (missing MemberID)
        const partial = await resolver.CreateScopedAttachmentUploadToken(
            {
                FileName: 'doc.pdf',
                MimeType: 'application/pdf',
                SizeBytes: 1024,
                EntityName: 'OrgMembers',
                RecordID: 'OrgID|org-1',
            },
            makeContext(uiUser, provider),
        );
        expect(partial.Success).toBe(false);
        expect(mocks.runView).not.toHaveBeenCalled();

        // Valid composite key (case-insensitive input order reversed): stored RecordID comes from authorized row
        mocks.runView.mockResolvedValue({
            Success: true,
            Results: [{ OrgID: 'ORG-CANONICAL-1', MemberID: 'MEM-CANONICAL-2' }],
        });
        mocks.consumeUpload.mockReturnValue({
            buffer: Buffer.alloc(1024, 2),
            fileName: 'doc.pdf',
            mimeType: 'application/pdf',
            contentLength: 1024,
        });

        const okMint = await resolver.CreateScopedAttachmentUploadToken(
            {
                FileName: 'doc.pdf',
                MimeType: 'application/pdf',
                SizeBytes: 1024,
                EntityName: 'OrgMembers',
                RecordID: 'memberid|mem-canonical-2||orgid|org-canonical-1',
            },
            makeContext(uiUser, provider),
        );
        expect(okMint.Success).toBe(true);
        expect(mocks.runView).toHaveBeenCalledWith(
            expect.objectContaining({
                EntityName: 'OrgMembers',
                Fields: ['OrgID', 'MemberID'],
                ExtraFilter: "OrgID='org-canonical-1' AND MemberID='mem-canonical-2'",
            }),
            uiUser,
        );

        const okFin = await resolver.FinalizeScopedAttachmentUpload(
            {
                UploadToken: 'upt_comp',
                FileName: 'doc.pdf',
                MimeType: 'application/pdf',
                EntityName: 'OrgMembers',
                RecordID: 'memberid|mem-canonical-2||orgid|org-canonical-1',
            },
            makeContext(uiUser, provider),
        );
        expect(okFin.Success).toBe(true);
        expect(mocks.savedRecords[0].fields.RecordID).toBe('OrgID|ORG-CANONICAL-1||MemberID|MEM-CANONICAL-2');
    });

    it('uses GetEffectiveRowFilterWhereClause with empty prefix and valid SQL wrapping (F-7)', async () => {
        const filterSpy = vi.fn();
        const provider = buildMockProvider({
            updateRlsClause: "OwnerID = '11111111-1111-4111-8111-111111111111'",
            getEffectiveRowFilterSpy: filterSpy,
        });
        const contactId = '11111111-1111-4111-8111-222222222222';
        mocks.runView.mockResolvedValue({
            Success: true,
            Results: [{ ID: contactId }],
        });

        const result = await resolver.CreateScopedAttachmentUploadToken(
            {
                FileName: 'contract.pdf',
                MimeType: 'application/pdf',
                SizeBytes: 4096,
                EntityName: 'Contacts',
                RecordID: contactId,
            },
            makeContext(uiUser, provider),
        );

        expect(result.Success).toBe(true);
        expect(filterSpy).toHaveBeenCalledWith(uiUser, EntityPermissionType.Update, '');
        expect(mocks.runView).toHaveBeenCalledWith(
            expect.objectContaining({
                EntityName: 'Contacts',
                Fields: ['ID'],
                ExtraFilter: `(ID='${contactId}') AND (OwnerID = '11111111-1111-4111-8111-111111111111')`,
            }),
            uiUser,
        );
        expect(mocks.signUpload).toHaveBeenCalledWith(UI_USER_ID, undefined, 4096);
    });
});
