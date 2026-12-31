import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    EntityFieldInfo,
    EntityFieldTSType,
    EntityInfo,
    IMetadataProvider,
    IsPostRunViewProtectedEntity,
    RunView,
    RunViewParams,
    RunViewResult,
    UserInfo,
} from '@memberjunction/core';
import {
    ResourcePermissionEngine,
    type MJConversationEntity,
} from '@memberjunction/core-entities';
import {
    ConversationPostRunViewHook,
    EnsureConversationReadSecurityHooksRegistered,
    UserCanReadConversation,
    UserCanWriteConversation,
} from '../custom/ConversationReadSecurityHook';
import { AnchoredConversationPostRunViewHook } from '../custom/AnchoredConversationReadSecurityHook';
import {
    InspectAndStampRestrictedFieldsForComment,
    RegisterRestrictedFieldLLMClassifier,
} from '../custom/RestrictedFieldCommentClassifier';
import { MJConversationEntityServer } from '../custom/MJConversationEntityServer.server';
import { MJConversationDetailEntityServer } from '../custom/MJConversationDetailEntityServer.server';
import { MJConversationSkillEntityServer } from '../custom/MJConversationChildEntityServers.server';

function makeUser(id: string, name: string, roles: string[] = ['UI'], provider?: IMetadataProvider): UserInfo {
    return new UserInfo(provider, {
        ID: id,
        Name: name,
        Email: `${id}@example.com`,
        Type: 'User',
        IsActive: true,
        UserRoles: roles.map((r, i) => ({
            UserID: id,
            RoleID: `role-${i}-${r.toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
            Role: r,
        })),
    });
}

const USER_A_ID = '11111111-1111-4111-8111-111111111111';
const USER_B_ID = '22222222-2222-4222-8222-222222222222';
const USER_C_ID = '33333333-3333-4333-8333-333333333333';
const USER_S_ID = '44444444-4444-4444-8444-444444444444';
const CONV_A_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CONV_B_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const DETAIL_A_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const DETAIL_B_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

function makeProvider(extra?: Partial<IMetadataProvider>): IMetadataProvider {
    return {
        ProviderType: 'Database',
        Entities: [],
        AuditLogTypes: [
            { ID: 'audit-type-support-read', Name: 'Conversation Support Read' },
        ],
        EntityByName: (name: string) => ({ ID: `ent-${name}`, Name: name } as EntityInfo),
        ...extra,
    } as unknown as IMetadataProvider;
}

describe('Conversation read authorization hardening (hooks, children, counts, fail-closed, anchored writes, support audit)', () => {
    const userA = makeUser(USER_A_ID, 'User A', ['UI']);
    const userB = makeUser(USER_B_ID, 'User B', ['UI']);
    const userC = makeUser(USER_C_ID, 'User C', ['UI']);
    const userS = makeUser(USER_S_ID, 'Support Reviewer', ['Support & Compliance']);

    beforeEach(() => {
        EnsureConversationReadSecurityHooksRegistered();
        RegisterRestrictedFieldLLMClassifier(null);
        vi.spyOn(ResourcePermissionEngine, 'GetProviderInstance').mockReturnValue({
            Config: vi.fn().mockResolvedValue(true),
            Permissions: [],
        } as unknown as ResourcePermissionEngine);
    });

    afterEach(() => {
        RegisterRestrictedFieldLLMClassifier(null);
        vi.restoreAllMocks();
    });

    it('registers all conversation child entities as PostRunView-protected', () => {
        const expectedProtected = [
            'MJ: Conversations',
            'MJ: Comments',
            'MJ: Field Suggestions',
            'MJ: Agent Channels',
            'MJ: Conversation Details',
            'MJ: Conversation Detail Attachments',
            'MJ: Conversation Detail Artifacts',
            'MJ: Conversation Detail Ratings',
            'MJ: Conversation Artifacts',
            'MJ: Conversation Branches',
            'MJ: Conversation Skills',
        ];
        for (const entityName of expectedProtected) {
            expect(IsPostRunViewProtectedEntity(entityName), `${entityName} must be PostRunView-protected`).toBe(true);
        }
    });

    it('filters MJ: Conversation Details for ordinary (non-anchored) conversations by parent conversation access', async () => {
        const provider = makeProvider();
        const testUserB = makeUser(USER_B_ID, 'User B', ['UI'], provider);

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockImplementation(async (params: RunViewParams) => {
                if (params.EntityName === 'MJ: Conversations') {
                    return {
                        Success: true,
                        Results: [
                            { ID: CONV_A_ID, UserID: USER_A_ID, AnchorType: null, ParentID: null },
                            { ID: CONV_B_ID, UserID: USER_B_ID, AnchorType: null, ParentID: null },
                        ],
                    };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);

        const params: RunViewParams = { EntityName: 'MJ: Conversation Details', ResultType: 'simple' };
        const rawResult: RunViewResult = {
            Success: true,
            Results: [
                { ID: DETAIL_A_ID, ConversationID: CONV_A_ID, Message: 'Private message from A' },
                { ID: DETAIL_B_ID, ConversationID: CONV_B_ID, Message: 'Own message from B' },
            ],
            RowCount: 2,
            TotalRowCount: 2,
            UserViewObject: null,
            ExecutionTime: 1,
            ErrorMessage: '',
        };

        const filtered = await ConversationPostRunViewHook(params, rawResult, testUserB, provider);
        expect(filtered.Results).toHaveLength(1);
        expect((filtered.Results[0] as { ID: string }).ID).toBe(DETAIL_B_ID);
        expect(filtered.TotalRowCount).toBe(1);
    });

    it('filters grandchild MJ: Conversation Detail Attachments via Detail -> Conversation access', async () => {
        const provider = makeProvider();
        const testUserB = makeUser(USER_B_ID, 'User B', ['UI'], provider);

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockImplementation(async (params: RunViewParams) => {
                if (params.EntityName === 'MJ: Conversation Details') {
                    return {
                        Success: true,
                        Results: [
                            { ID: DETAIL_A_ID, ConversationID: CONV_A_ID },
                            { ID: DETAIL_B_ID, ConversationID: CONV_B_ID },
                        ],
                    };
                }
                if (params.EntityName === 'MJ: Conversations') {
                    return {
                        Success: true,
                        Results: [
                            { ID: CONV_A_ID, UserID: USER_A_ID, AnchorType: null, ParentID: null },
                            { ID: CONV_B_ID, UserID: USER_B_ID, AnchorType: null, ParentID: null },
                        ],
                    };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);

        const params: RunViewParams = { EntityName: 'MJ: Conversation Detail Attachments', ResultType: 'simple' };
        const rawResult: RunViewResult = {
            Success: true,
            Results: [
                { ID: 'att-a', ConversationDetailID: DETAIL_A_ID, FileName: 'secret.pdf' },
                { ID: 'att-b', ConversationDetailID: DETAIL_B_ID, FileName: 'mine.pdf' },
            ],
            RowCount: 2,
            TotalRowCount: 2,
            UserViewObject: null,
            ExecutionTime: 1,
            ErrorMessage: '',
        };

        const filtered = await ConversationPostRunViewHook(params, rawResult, testUserB, provider);
        expect(filtered.Results).toHaveLength(1);
        expect((filtered.Results[0] as { ID: string }).ID).toBe('att-b');
    });

    it('does not leak unfiltered TotalRowCount on empty/count_only results or paged reads', async () => {
        const provider = makeProvider();
        const testUserB = makeUser(USER_B_ID, 'User B', ['UI'], provider);

        // Direct count_only result with empty Results and TotalRowCount: 42 must NOT return 42
        const countParams: RunViewParams = {
            EntityName: 'MJ: Conversations',
            ResultType: 'count_only',
            ExtraFilter: `UserID='${USER_A_ID}'`,
        };
        const countRaw: RunViewResult = {
            Success: true,
            Results: [],
            RowCount: 0,
            TotalRowCount: 42,
            UserViewObject: null,
            ExecutionTime: 1,
            ErrorMessage: '',
        };
        const countOut = await ConversationPostRunViewHook(countParams, countRaw, testUserB, provider);
        expect(countOut.TotalRowCount).toBe(0);

        // Paged read (MaxRows: 1) with hidden rows beyond the page must not leak TotalRowCount > kept rows
        const pagedParams: RunViewParams = {
            EntityName: 'MJ: Conversations',
            ResultType: 'simple',
            MaxRows: 1,
        };
        const pagedRaw: RunViewResult = {
            Success: true,
            Results: [
                {
                    ID: CONV_B_ID,
                    UserID: USER_B_ID,
                    ParentID: null,
                    RootParentID: null,
                    ProjectID: null,
                    AdditionalData: null,
                    AnchorType: null,
                    LinkedEntityID: null,
                    LinkedRecordID: null,
                    AnchorKey: null,
                    AnchorMetadata: null,
                    TypeID: null,
                    ExternalID: null,
                },
            ],
            RowCount: 1,
            TotalRowCount: 50,
            UserViewObject: null,
            ExecutionTime: 1,
            ErrorMessage: '',
        };
        const pagedOut = await ConversationPostRunViewHook(pagedParams, pagedRaw, testUserB, provider);
        expect(pagedOut.TotalRowCount).toBeLessThanOrEqual(pagedOut.Results.length);
    });

    it('AnchoredConversationPostRunViewHook fails closed when an internal RunView throws', async () => {
        const provider = makeProvider();
        const testUserB = makeUser(USER_B_ID, 'User B', ['UI'], provider);

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockRejectedValue(new Error('Simulated DB error')),
        } as unknown as RunView);

        const params: RunViewParams = { EntityName: 'MJ: Conversation Details', ResultType: 'simple' };
        const rawResult: RunViewResult = {
            Success: true,
            Results: [{ ID: DETAIL_A_ID, ConversationID: CONV_A_ID, Message: 'Anchored restricted comment' }],
            RowCount: 1,
            TotalRowCount: 1,
            UserViewObject: null,
            ExecutionTime: 1,
            ErrorMessage: '',
        };

        const filtered = await AnchoredConversationPostRunViewHook(params, rawResult, testUserB);
        expect(filtered.Results).toEqual([]);
        expect(filtered.RowCount).toBe(0);
        expect(filtered.TotalRowCount).toBe(0);
    });

    it('fails closed when a registered restricted-field classifier throws or stamping save fails', async () => {
        const fields = [
            { Name: 'ID', DisplayName: 'ID', DisplayNameOrName: 'ID', IsPrimaryKey: true, HasFieldPermissions: false, TSType: EntityFieldTSType.String },
            { Name: 'Salary', DisplayName: 'Salary', DisplayNameOrName: 'Salary', IsPrimaryKey: false, HasFieldPermissions: true, TSType: EntityFieldTSType.Number },
        ] as unknown as EntityFieldInfo[];

        const entity = {
            ID: 'entity-emp',
            Name: 'Employees',
            DisplayNameOrName: 'Employees',
            PrimaryKeys: [fields[0]],
            FirstPrimaryKey: fields[0],
            Fields: fields,
            FieldLevelSecurityApplies: true,
            AllowRecordComments: true,
            CanUserComment: vi.fn().mockReturnValue(true),
            GetDeniedReadFields: vi.fn().mockReturnValue(new Set<string>()),
            // No declared column here, so the effective read set is the FLS set, as on EntityInfo.
            EffectiveReadFieldSecurityApplies: true,
            GetEffectiveDeniedReadFields: vi.fn().mockReturnValue(new Set<string>()),
            IsReadRestrictable: (f: EntityFieldInfo) => f.HasFieldPermissions,
        } as unknown as EntityInfo;

        const provider = makeProvider({
            Entities: [entity],
            EntityByID: (id: string) => (id === 'entity-emp' ? entity : undefined),
        });

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockResolvedValue({ Success: true, Results: [{ ID: 'emp-1', Salary: 200000 }] }),
        } as unknown as RunView);

        const conv = {
            ID: CONV_A_ID,
            IsSaved: true,
            LinkedEntityID: 'entity-emp',
            LinkedRecordID: 'emp-1',
            AnchorType: 'Record',
            AnchorKey: null,
            AnchorMetadata: null,
            AnchorMetadataObject: { anchorDisplayName: 'Employee' },
            Save: vi.fn().mockResolvedValue(true),
        } as unknown as MJConversationEntity;

        // 1. Throwing classifier must fail closed
        RegisterRestrictedFieldLLMClassifier(async () => {
            throw new Error('Classifier outage');
        });

        const detail = Object.create(MJConversationDetailEntityServer.prototype) as MJConversationDetailEntityServer;
        Object.defineProperty(detail, 'ProviderToUse', { value: provider, configurable: true });
        Object.defineProperty(detail, 'ContextCurrentUser', { value: userA, configurable: true });
        Object.defineProperty(detail, 'IsSaved', { value: false, configurable: true });
        Object.defineProperty(detail, 'ConversationID', { value: CONV_A_ID, configurable: true });
        Object.defineProperty(detail, 'Message', { value: 'Their pay is well above band.', configurable: true });
        provider.GetEntityObject = vi.fn().mockResolvedValue({
            ...conv,
            Load: vi.fn().mockResolvedValue(true),
        });

        const refusal = await detail.CheckAndStampAnchoredRestrictedFields();
        expect(refusal).not.toBeNull();

        // 2. Failed stamp Conversation.Save() must also fail closed
        RegisterRestrictedFieldLLMClassifier(null);
        const failingConv = {
            ...conv,
            Save: vi.fn().mockResolvedValue(false),
            LatestResult: { CompleteMessage: 'DB write failed' },
        } as unknown as MJConversationEntity;

        const stampRes = await InspectAndStampRestrictedFieldsForComment({
            Provider: provider,
            ContextUser: userA,
            Conversation: failingConv,
            EntityInfo: entity,
            MessageText: 'Their Salary is 200,000.',
            SkipLLMStage: true,
        });
        expect(stampRes.Allowed).toBe(false);
    });

    it('refuses a non-author reader-commenter rewriting another user anchored thread or removing restrictedFields', async () => {
        const fields = [
            { Name: 'ID', DisplayName: 'ID', DisplayNameOrName: 'ID', IsPrimaryKey: true, HasFieldPermissions: false, TSType: EntityFieldTSType.String },
            { Name: 'Salary', DisplayName: 'Salary', DisplayNameOrName: 'Salary', IsPrimaryKey: false, HasFieldPermissions: true, TSType: EntityFieldTSType.Number },
        ] as unknown as EntityFieldInfo[];

        const entity = {
            ID: 'entity-emp',
            Name: 'Employees',
            DisplayNameOrName: 'Employees',
            PrimaryKeys: [fields[0]],
            FirstPrimaryKey: fields[0],
            Fields: fields,
            FieldLevelSecurityApplies: true,
            AllowRecordComments: true,
            CanUserComment: vi.fn().mockReturnValue(true),
            GetUserPermisions: vi.fn().mockReturnValue({ CanRead: true }),
            GetDeniedReadFields: vi.fn().mockReturnValue(new Set<string>()),
            // No declared column here, so the effective read set is the FLS set, as on EntityInfo.
            EffectiveReadFieldSecurityApplies: true,
            GetEffectiveDeniedReadFields: vi.fn().mockReturnValue(new Set<string>()),
            IsReadRestrictable: (f: EntityFieldInfo) => f.HasFieldPermissions,
        } as unknown as EntityInfo;

        const provider = makeProvider({
            Entities: [entity],
            EntityByID: (id: string) => (id === 'entity-emp' ? entity : undefined),
        });

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockResolvedValue({ Success: true, Results: [{ ID: 'emp-1' }] }),
        } as unknown as RunView);

        const conv = Object.create(MJConversationEntityServer.prototype) as MJConversationEntityServer;
        const oldMeta = JSON.stringify({ anchorDisplayName: 'Emp', restrictedFields: ['Salary'] });
        const newMeta = JSON.stringify({ anchorDisplayName: 'Emp' });

        Object.defineProperty(conv, 'ProviderToUse', { value: provider, configurable: true });
        Object.defineProperty(conv, 'ContextCurrentUser', { value: userC, configurable: true });
        Object.defineProperty(conv, 'IsSaved', { value: true, configurable: true });
        Object.defineProperty(conv, 'ID', { value: CONV_A_ID, configurable: true });
        Object.defineProperty(conv, 'UserID', { value: USER_A_ID, configurable: true });
        Object.defineProperty(conv, 'TypeID', { value: 'type-comment', configurable: true });
        Object.defineProperty(conv, 'AnchorType', { value: 'Record', configurable: true });
        Object.defineProperty(conv, 'LinkedEntityID', { value: 'entity-emp', configurable: true });
        Object.defineProperty(conv, 'LinkedRecordID', { value: 'emp-1', configurable: true });
        Object.defineProperty(conv, 'AnchorMetadata', { value: newMeta, configurable: true });
        Object.defineProperty(conv, 'AnchorMetadataObject', { value: { anchorDisplayName: 'Emp' }, configurable: true });
        vi.spyOn(conv, 'RegisterResultHistoryEntry').mockImplementation(() => {});

        const fieldMap = new Map<string, { Dirty: boolean; OldValue: unknown; Value: unknown }>([
            ['UserID', { Dirty: false, OldValue: USER_A_ID, Value: USER_A_ID }],
            ['AnchorMetadata', { Dirty: true, OldValue: oldMeta, Value: newMeta }],
        ]);
        vi.spyOn(conv, 'GetFieldByName').mockImplementation((name: string) => (fieldMap.get(name) ?? null) as never);

        const saved = await conv.Save();
        expect(saved).toBe(false);
    });

    it('permits Support & Compliance role read on another user conversation and writes an MJ: Audit Logs record', async () => {
        const auditSaved: Array<Record<string, unknown>> = [];
        const provider = makeProvider({
            GetEntityObject: vi.fn().mockImplementation(async (entityName: string) => {
                if (entityName === 'MJ: Audit Logs') {
                    const row: Record<string, unknown> = {
                        NewRecord: vi.fn(),
                        Save: vi.fn().mockImplementation(async () => {
                            auditSaved.push({ ...row });
                            return true;
                        }),
                    };
                    return row;
                }
                throw new Error(`Unexpected entity: ${entityName}`);
            }),
        });

        const allowed = await UserCanReadConversation(provider, userS, {
            ID: CONV_A_ID,
            UserID: USER_A_ID,
            AnchorType: null,
            ParentID: null,
        });
        expect(allowed).toBe(true);
        expect(auditSaved).toHaveLength(1);
        expect(auditSaved[0]['RecordID']).toBe(CONV_A_ID);
        expect(auditSaved[0]['UserID']).toBe(USER_S_ID);
    });

    it('enforces verified MagicLinkScope even when anonymous guests share the same UserID', async () => {
        const provider = makeProvider();
        const sharedAnonId = '55555555-5555-4555-8555-555555555555';
        const guestA = makeUser(sharedAnonId, 'Anon', ['Widget Guest']);
        guestA.IsMagicLinkAnonymous = true;
        guestA.MagicLinkScope = { ResourceID: 'scope-a' };

        const guestB = makeUser(sharedAnonId, 'Anon', ['Widget Guest']);
        guestB.IsMagicLinkAnonymous = true;
        guestB.MagicLinkScope = { ResourceID: 'scope-b' };

        const unscoped = makeUser(sharedAnonId, 'Anon', ['Widget Guest']);
        unscoped.IsMagicLinkAnonymous = true;

        const scopedAnonUi = makeUser(sharedAnonId, 'AnonUI', ['UI']);
        scopedAnonUi.IsMagicLinkAnonymous = true;
        scopedAnonUi.MagicLinkScope = { ResourceID: 'scope-ui' };

        // Mirrors BuildMagicLinkSessionUser / makeWidgetGuest shape where only RoleName (not Role) is set
        const roleNameWidgetGuest = new UserInfo(provider, {
            ID: sharedAnonId,
            Name: 'Anon',
            Email: 'anonymous@magic-link.local',
            Type: 'User',
            IsActive: true,
            UserRoles: [{ UserID: sharedAnonId, RoleID: '4B790B85-FEBA-4AA2-ACE4-E4A70EB9C292', RoleName: 'Widget Guest' }],
        });
        roleNameWidgetGuest.IsMagicLinkAnonymous = true;
        roleNameWidgetGuest.MagicLinkScope = { ResourceID: 'scope-a' };

        const roleNameAnonUi = new UserInfo(provider, {
            ID: sharedAnonId,
            Name: 'AnonUI',
            Email: 'anonymous@magic-link.local',
            Type: 'User',
            IsActive: true,
            UserRoles: [{ UserID: sharedAnonId, RoleID: 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E', RoleName: 'UI' }],
        });
        roleNameAnonUi.IsMagicLinkAnonymous = true;
        roleNameAnonUi.MagicLinkScope = { ResourceID: 'scope-ui' };

        const sharedAnonConv = {
            ID: CONV_A_ID,
            UserID: sharedAnonId,
            AnchorType: null,
            ParentID: null,
            ExternalID: 'scope-a',
        };
        const unstampedAnonConv = {
            ID: CONV_B_ID,
            UserID: sharedAnonId,
            AnchorType: null,
            ParentID: null,
            ExternalID: null,
        };

        await expect(UserCanReadConversation(provider, guestA, sharedAnonConv)).resolves.toBe(true);
        await expect(UserCanReadConversation(provider, guestB, sharedAnonConv)).resolves.toBe(false);
        await expect(UserCanReadConversation(provider, unscoped, sharedAnonConv)).resolves.toBe(false);
        await expect(UserCanWriteConversation(provider, guestA, sharedAnonConv)).resolves.toBe(true);
        await expect(UserCanWriteConversation(provider, guestB, sharedAnonConv)).resolves.toBe(false);
        await expect(UserCanWriteConversation(provider, unscoped, sharedAnonConv)).resolves.toBe(false);

        // Unstamped anonymous conversation denied for Widget Guest (both Role and RoleName shapes), permitted for scoped anon holding UI
        await expect(UserCanReadConversation(provider, guestA, unstampedAnonConv)).resolves.toBe(false);
        await expect(UserCanReadConversation(provider, roleNameWidgetGuest, unstampedAnonConv)).resolves.toBe(false);
        await expect(UserCanWriteConversation(provider, roleNameWidgetGuest, unstampedAnonConv)).resolves.toBe(false);
        await expect(UserCanReadConversation(provider, scopedAnonUi, unstampedAnonConv)).resolves.toBe(true);
        await expect(UserCanWriteConversation(provider, scopedAnonUi, unstampedAnonConv)).resolves.toBe(true);
        await expect(UserCanReadConversation(provider, roleNameAnonUi, unstampedAnonConv)).resolves.toBe(true);
        await expect(UserCanWriteConversation(provider, roleNameAnonUi, unstampedAnonConv)).resolves.toBe(true);
    });

    it('denies View-only shares, Public folders, and Support & Compliance on UserCanWriteConversation while allowing Owner and Edit grants', async () => {
        const provider = makeProvider();
        const dualSupportUser = makeUser(USER_S_ID, 'SupportUI', ['UI', 'Support & Compliance']);
        const projId = '77777777-7777-4777-8777-777777777777';

        const viewPerm = {
            ResourceTypeID: '81D4BC3D-9FEB-EF11-B01A-286B35C04427',
            ResourceRecordID: CONV_A_ID,
            Type: 'User',
            UserID: USER_B_ID,
            Status: 'Approved',
            PermissionLevel: 'View',
            StartSharingAt: null,
            EndSharingAt: null,
        };
        const editPerm = {
            ...viewPerm,
            UserID: USER_C_ID,
            PermissionLevel: 'Edit',
        };
        vi.spyOn(ResourcePermissionEngine, 'GetProviderInstance').mockReturnValue({
            Config: vi.fn().mockResolvedValue(undefined),
            Permissions: [viewPerm, editPerm],
        } as unknown as ResourcePermissionEngine);

        const convInPublicFolder = {
            ID: CONV_A_ID,
            UserID: USER_A_ID,
            ProjectID: projId,
            AdditionalData: JSON.stringify({ inheritFolderAccess: true }),
            AnchorType: null,
            ParentID: null,
        };

        await expect(UserCanWriteConversation(provider, userA, convInPublicFolder)).resolves.toBe(true);
        await expect(UserCanWriteConversation(provider, userC, convInPublicFolder)).resolves.toBe(true);
        await expect(UserCanWriteConversation(provider, userB, convInPublicFolder)).resolves.toBe(false);
        await expect(UserCanWriteConversation(provider, dualSupportUser, convInPublicFolder)).resolves.toBe(false);
    });

    it('blocks reparenting, transaction variables, invalid IDs, and hydration throws in MJConversationSkillEntityServer.Save', async () => {
        const provider = makeProvider();
        const skillId = '66666666-6666-4666-8666-666666666666';

        const makeSkill = (opts: {
            user: UserInfo;
            isSaved: boolean;
            id: string;
            convId: string;
            txVarField?: string;
        }): MJConversationSkillEntityServer => {
            const skill = Object.create(MJConversationSkillEntityServer.prototype) as MJConversationSkillEntityServer;
            Object.defineProperty(skill, 'ProviderToUse', { value: provider, configurable: true });
            Object.defineProperty(skill, 'ContextCurrentUser', { value: opts.user, configurable: true });
            Object.defineProperty(skill, 'IsSaved', { value: opts.isSaved, configurable: true });
            Object.defineProperty(skill, 'ID', { value: opts.id, configurable: true });
            Object.defineProperty(skill, 'ConversationID', { value: opts.convId, configurable: true });
            if (opts.txVarField) {
                Object.defineProperty(skill, 'TransactionGroup', {
                    value: { Variables: [{ EntityObject: skill, Type: 'Use', FieldName: opts.txVarField }] },
                    configurable: true,
                });
            }
            vi.spyOn(skill, 'RegisterResultHistoryEntry').mockImplementation(() => {});
            return skill;
        };

        // 1. TransactionGroup 'Use' variable on ConversationID is refused
        const txSkill = makeSkill({ user: userA, isSaved: false, id: skillId, convId: CONV_A_ID, txVarField: 'ConversationID' });
        await expect(txSkill.Save()).resolves.toBe(false);

        // 2. Saved row with missing/non-UUID ID fails closed
        const badIdSkill = makeSkill({ user: userA, isSaved: true, id: 'not-a-uuid', convId: CONV_A_ID });
        await expect(badIdSkill.Save()).resolves.toBe(false);

        // 3. Reparenting saved row from CONV_A_ID to CONV_B_ID is refused even if actor owns both
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockImplementation(async (params: RunViewParams) => {
                if (params.EntityName === 'MJ: Conversation Skills') {
                    return { Success: true, Results: [{ ID: skillId, ConversationID: CONV_A_ID }] };
                }
                return {
                    Success: true,
                    Results: [
                        { ID: CONV_A_ID, UserID: USER_A_ID, AnchorType: null, ParentID: null },
                        { ID: CONV_B_ID, UserID: USER_A_ID, AnchorType: null, ParentID: null },
                    ],
                };
            }),
        } as unknown as RunView);
        const reparentSkill = makeSkill({ user: userA, isSaved: true, id: skillId, convId: CONV_B_ID });
        await expect(reparentSkill.Save()).resolves.toBe(false);

        // 4. Hydration throw fails closed (returns false rather than throwing unhandled error)
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockRejectedValue(new Error('DB transient failure')),
        } as unknown as RunView);
        const throwingSkill = makeSkill({ user: userA, isSaved: true, id: skillId, convId: CONV_A_ID });
        await expect(throwingSkill.Save()).resolves.toBe(false);
    });
});
