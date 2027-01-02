/**
 * Consolidated security hardening unit tests for Wave E3 (`packages/MJCoreEntitiesServer`):
 * - H1: `DisconnectUserConnectedAccounts` cross-user & mismatched `TypeID` refusal even as `systemUser`
 * - F-13: `MJUserConnectedAccountBindingEntityServer` impersonation rejection on read/save/delete
 * - F-02: `VerifyCallerCanReadFile` across `MJArtifactVersionEntityServer`,
 *         `MJConversationDetailAttachmentEntityServer`, `MJConversationEntityServer` (`RecordingFileID` server-managed),
 *         `MJFileEntityRecordLinkEntityServer`, and `MJAIAgentRunMediaEntityServer`
 * - F-03: `MJAIAgentSessionEntityServer` `ConversationID` / `LastSessionID` validation
 * - F-09: `MJAIAgentSessionBridgeEntityServer` session ownership on read/save/delete + `RunView` hook
 * - F-10: `MJUserRoutineRecipientEntityServer` parent-routine ownership on save/delete
 * - M12: `MJUserRoutineEntityServer` Agent `CanRun` permission + ancestor `BaseAgentID` enforcement
 * - F-28: `RecordChangesReadSecurityHook` `TargetEntityRequiresRowVerification` for `APIKeyRowFilters` & `targetWithinActor`
 * - F-43: `MJConversationDetailArtifactEntityServer` & `MJConversationArtifactEntityServer` `Save()` checks
 * - L10: `MJConversationEntityServer` target `ProjectID` owner/Edit verification on create & move
 * - F-41: `MJProjectRecordLinkEntityServer` read masking of `DisplayLabel` & `Notes` for unreadable targets
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    ANONYMOUS_USER_ID,
    BaseEntity,
    BaseEntityResult,
    CompositeKey,
    DatabaseProviderBase,
    EntityFieldInfo,
    EntityInfo,
    EntityPermissionInfo,
    EntityPermissionType,
    GetDataHooks,
    GetEntitySingleRecordReadChecker,
    GetServerSecurityPredicates,
    type IMetadataProvider,
    ImpersonationEntityPolicy,
    RunView,
    type RunViewParams,
    UserInfo,
    UserRoleInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    ArtifactPermissionEngine,
    MJAIAgentNoteEntity,
    MJArtifactVersionEntity,
    MJConversationArtifactEntity,
    MJConversationDetailArtifactEntity,
    MJConversationDetailAttachmentEntity,
    MJConversationEntity,
    MJFileEntityRecordLinkEntity,
    MJAIAgentRunMediaEntity,
    MJAIAgentSessionBridgeEntity,
    MJAIAgentSessionEntity,
    MJProjectRecordLinkEntity,
    MJUserConnectedAccountBindingEntity,
    MJUserRoutineEntity,
    MJUserRoutineRecipientEntity,
    PROJECTS_RESOURCE_TYPE_ID,
    ResourcePermissionEngine,
    USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_TYPE_IDS,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { UUIDsEqual } from '@memberjunction/global';
import {
    EvaluateAIAgentNoteRows,
    IsAIAgentNoteSecurityExemptUser,
} from '../custom/AIAgentNoteReadSecurityHook';
import { MJAIAgentNoteEntityServer } from '../custom/MJAIAgentNoteEntityServer.server';
import {
    DisconnectUserConnectedAccounts,
    RegisterConnectedAccountProviderRevoker,
} from '../custom/MJUserConnectedAccountEntityServer.server';
import {
    MJUserConnectedAccountBindingEntityServer,
    RegisterUserConnectedAccountBindingReadSecurityHook,
} from '../custom/MJUserConnectedAccountBindingEntityServer.server';
import { VerifyCallerCanReadFile } from '../custom/fileAccessGuard';
import { MJArtifactVersionEntityServer } from '../custom/MJArtifactVersionEntityServer.server';
import { MJConversationDetailAttachmentEntityServer } from '../custom/MJConversationDetailAttachmentEntityServer.server';
import { MJConversationEntityServer } from '../custom/MJConversationEntityServer.server';
import { MJFileEntityRecordLinkEntityServer } from '../custom/MJFileEntityRecordLinkEntityServer.server';
import { MJAIAgentRunMediaEntityServer } from '../custom/MJAIAgentRunMediaEntityServer.server';
import { MJAIAgentSessionEntityServer } from '../custom/MJAIAgentSessionEntityServer.server';
import {
    CheckSingleAIAgentSessionBridgeReadAccess,
    EvaluateAIAgentSessionBridgeRows,
    MJAIAgentSessionBridgeEntityServer,
} from '../custom/MJAIAgentSessionBridgeEntityServer.server';
import { MJUserRoutineRecipientEntityServer } from '../custom/MJUserRoutineRecipientEntityServer.server';
import { MJUserRoutineEntityServer } from '../custom/MJUserRoutineEntityServer.server';
import {
    EvaluateRecordChangeTargetAccess,
    IsRecordChangeReadSecurityExemptUser,
    TargetEntityRequiresRowVerification,
} from '../custom/RecordChangesReadSecurityHook';
import {
    MJConversationArtifactEntityServer,
    MJConversationDetailArtifactEntityServer,
} from '../custom/MJConversationChildEntityServers.server';
import {
    CheckSingleProjectRecordLinkReadAccess,
    DoesProjectRecordLinkQueryProbeMaskedColumns,
    EnforceProjectRecordLinkDirectLoadMasking,
    EvaluateProjectRecordLinkRows,
    IsProjectRecordLinkReadExemptUser,
    MJProjectRecordLinkEntityServer,
    ProjectRecordLinkPostRunViewHook,
    ProjectRecordLinkPreRunViewHook,
} from '../custom/MJProjectRecordLinkEntityServer.server';

const SYSTEM_ID = '00000000-0000-4000-8000-000000000001';
const USER_A_ID = '11111111-1111-4111-8111-111111111111';
const USER_B_ID = '22222222-2222-4222-8222-222222222222';
const OWNER_ID = '33333333-3333-4333-8333-333333333333';
const ROLE_UI_ID = '44444444-4444-4444-8444-444444444441';
const ROLE_DEV_ID = '44444444-4444-4444-8444-444444444442';

const FILE_VICTIM_ID = '55555555-5555-4555-8555-555555555551';
const FILE_OWN_ID = '55555555-5555-4555-8555-555555555552';
const ACCOUNT_A_ID = '66666666-6666-4666-8666-666666666661';
const ARTIFACT_A_ID = '77777777-7777-4777-8777-777777777771';
const ARTIFACT_B_ID = '77777777-7777-4777-8777-777777777772';
const VERSION_A_ID = '77777777-7777-4777-8777-777777777781';
const VERSION_B_ID = '77777777-7777-4777-8777-777777777782';
const CONV_A_ID = '88888888-8888-4888-8888-888888888881';
const CONV_B_ID = '88888888-8888-4888-8888-888888888882';
const SESS_A_ID = '99999999-9999-4999-8999-999999999991';
const SESS_B_ID = '99999999-9999-4999-8999-999999999992';
const ROUTINE_A_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const ROUTINE_B_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const AGENT_ROOT_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
const AGENT_CHILD_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2';
const PROJ_A_ID = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';
const PROJ_B_ID = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc2';
const ENT_PUBLIC_ID = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1';
const ENT_SECRET_ID = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd2';
const REC_VISIBLE_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1';
const REC_HIDDEN_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee2';

function makeUser(
    id: string,
    type: 'User' | 'Owner' = 'User',
    roles: Array<{ id: string; name: string }> = [{ id: ROLE_UI_ID, name: 'UI' }]
): UserInfo {
    return new UserInfo(null, {
        ID: id,
        Name: id,
        Email: `${id}@example.com`,
        Type: type,
        IsActive: true,
        UserRoles: roles.map((r) => new UserRoleInfo({ UserID: id, RoleID: r.id, Role: r.name })),
    });
}

function setupSystemUser(systemUser: UserInfo) {
    vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(systemUser);
    vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);
    vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation(
        (u) => Boolean(u && UUIDsEqual(u.ID, systemUser.ID))
    );
}

afterEach(() => {
    ImpersonationEntityPolicy.Instance.Clear();
    RegisterConnectedAccountProviderRevoker(null);
    vi.restoreAllMocks();
});

// ═════════════════════════════════════════════════════════════════════════════
// 1. H1 — Cross-user & mismatched-TypeID connected account disconnect
// ═════════════════════════════════════════════════════════════════════════════
describe('H1: DisconnectUserConnectedAccounts ownership and TypeID enforcement', () => {
    it('refuses cross-user disconnect and mismatched TypeID even when actingUser is systemUser', async () => {
        const systemUser = makeUser(SYSTEM_ID, 'Owner');
        setupSystemUser(systemUser);

        const revokerSpy = vi.fn(async () => undefined);
        RegisterConnectedAccountProviderRevoker(revokerSpy);

        const accountSaveSpy = vi.fn(async () => true);
        const tokenDeleteSpy = vi.fn(async () => true);
        const userAAccount = {
            ID: ACCOUNT_A_ID,
            UserID: USER_A_ID,
            TypeID: USER_CONNECTED_ACCOUNT_TYPE_IDS.GOOGLE,
            Type: 'Google',
            Status: 'Connected',
            DisconnectedAt: null as Date | null,
            LastError: null as string | null,
            Save: accountSaveSpy,
        };

        const capturedFilters: string[] = [];
        const provider = {
            ProviderType: 'Database',
            RunView: vi.fn(async (params: RunViewParams) => {
                capturedFilters.push(`${params.EntityName}:${String(params.ExtraFilter ?? '')}`);
                if (params.EntityName === USER_CONNECTED_ACCOUNT_ENTITY_NAME) {
                    // Deliberately return userAAccount even if ExtraFilter has UserID/TypeID
                    // to verify BOTH SQL filter construction AND post-load defense-in-depth!
                    return { Success: true, TotalRowCount: 1, Results: [userAAccount] };
                }
                if (params.EntityName === USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME) {
                    return { Success: true, TotalRowCount: 0, Results: [] };
                }
                return { Success: true, TotalRowCount: 0, Results: [] };
            }),
        } as unknown as IMetadataProvider;

        // 1. Cross-user disconnect by systemUser on behalf of User B targeting User A's account -> REFUSED!
        const crossUserRes = await DisconnectUserConnectedAccounts(provider, systemUser, {
            UserID: USER_B_ID,
            ConnectedAccountID: ACCOUNT_A_ID,
        });
        expect(crossUserRes.Success).toBe(false);
        expect(crossUserRes.DisconnectedCount).toBe(0);
        expect(crossUserRes.ErrorMessage).toMatch(/not found or access denied/i);
        expect(capturedFilters[0]).toContain(`UserID='${USER_B_ID}'`);
        expect(revokerSpy).not.toHaveBeenCalled();
        expect(accountSaveSpy).not.toHaveBeenCalled();
        expect(tokenDeleteSpy).not.toHaveBeenCalled();

        // 2. Mismatched TypeID alongside ConnectedAccountID -> REFUSED!
        capturedFilters.length = 0;
        const badTypeRes = await DisconnectUserConnectedAccounts(provider, systemUser, {
            UserID: USER_A_ID,
            ConnectedAccountID: ACCOUNT_A_ID,
            TypeID: USER_CONNECTED_ACCOUNT_TYPE_IDS.SLACK,
        });
        expect(badTypeRes.Success).toBe(false);
        expect(badTypeRes.DisconnectedCount).toBe(0);
        expect(capturedFilters[0]).toContain(`UserID='${USER_A_ID}'`);
        expect(capturedFilters[0]).toContain(`TypeID='${USER_CONNECTED_ACCOUNT_TYPE_IDS.SLACK}'`);
        expect(revokerSpy).not.toHaveBeenCalled();
        expect(accountSaveSpy).not.toHaveBeenCalled();

        // 3. TargetAccount with cross-user UserID or mismatched TypeID -> REFUSED!
        const crossTargetRes = await DisconnectUserConnectedAccounts(provider, systemUser, {
            UserID: USER_B_ID,
            TargetAccount: userAAccount as unknown as Parameters<typeof DisconnectUserConnectedAccounts>[2]['TargetAccount'],
        });
        expect(crossTargetRes.Success).toBe(false);

        const badTargetTypeRes = await DisconnectUserConnectedAccounts(provider, systemUser, {
            UserID: USER_A_ID,
            TypeID: USER_CONNECTED_ACCOUNT_TYPE_IDS.SLACK,
            TargetAccount: userAAccount as unknown as Parameters<typeof DisconnectUserConnectedAccounts>[2]['TargetAccount'],
        });
        expect(badTargetTypeRes.Success).toBe(false);

        // 4. Matching UserID + ConnectedAccountID + TypeID -> ALLOWED!
        const validRes = await DisconnectUserConnectedAccounts(provider, systemUser, {
            UserID: USER_A_ID,
            ConnectedAccountID: ACCOUNT_A_ID,
            TypeID: USER_CONNECTED_ACCOUNT_TYPE_IDS.GOOGLE,
        });
        expect(validRes.Success).toBe(true);
        expect(validRes.DisconnectedCount).toBe(1);
        expect(accountSaveSpy).toHaveBeenCalledTimes(1);
    });
});

// ═════════════════════════════════════════════════════════════════════════════
// 2. F-13 — Connected Account Bindings impersonation rejection
// ═════════════════════════════════════════════════════════════════════════════
describe('F-13: MJUserConnectedAccountBindingEntityServer rejects impersonated sessions', () => {
    it('blocks PreRunView, single-record read checker, InnerLoad, Save, and Delete for impersonated users', async () => {
        const systemUser = makeUser(SYSTEM_ID, 'Owner');
        setupSystemUser(systemUser);
        RegisterUserConnectedAccountBindingReadSecurityHook();

        const targetUser = makeUser(USER_A_ID, 'User');
        targetUser.ImpersonationContext = {
            ActorUserID: OWNER_ID,
            TargetUserID: USER_A_ID,
            APIKeyID: '11111111-2222-4333-8444-555555555555',
            ScopeMode: 'target',
        };

        const policyImpersonatedUser = makeUser(USER_B_ID, 'User');
        ImpersonationEntityPolicy.Instance.Register({
            IsImpersonated: (u) => UUIDsEqual(u.ID, USER_B_ID),
            IsForbiddenEntity: () => false,
        });

        const preHooks = GetDataHooks('PreRunView');
        const singleChecker = GetEntitySingleRecordReadChecker(USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME);
        expect(singleChecker).not.toBeNull();

        for (const impUser of [targetUser, policyImpersonatedUser]) {
            // 1. PreRunView pushes 1 = 0
            let params: RunViewParams = { EntityName: USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME };
            for (const hook of preHooks) {
                params = await hook(params, impUser);
            }
            expect(GetServerSecurityPredicates(params)).toContain('1 = 0');

            // 2. Single-record checker denies even own binding row
            const singleAllowed = await singleChecker!(
                {} as IMetadataProvider,
                impUser,
                USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME,
                { ID: 'b-1', UserID: impUser.ID }
            );
            expect(singleAllowed).toBe(false);

            // 3. InnerLoad resets record and returns false
            vi.spyOn(MJUserConnectedAccountBindingEntity.prototype, 'InnerLoad').mockResolvedValueOnce(true);
            const loadEntity = Object.create(
                MJUserConnectedAccountBindingEntityServer.prototype
            ) as MJUserConnectedAccountBindingEntityServer;
            let resetCalled = false;
            Object.defineProperties(loadEntity, {
                UserID: { value: impUser.ID, configurable: true },
                ContextCurrentUser: { value: impUser, configurable: true },
                NewRecord: { value: () => { resetCalled = true; }, configurable: true },
            });
            expect(await loadEntity.InnerLoad(CompositeKey.FromID('b-1'))).toBe(false);
            expect(resetCalled).toBe(true);

            // 4. Save() and Delete() reject without calling super
            const superSave = vi.spyOn(MJUserConnectedAccountBindingEntity.prototype, 'Save').mockResolvedValue(true);
            const superDelete = vi.spyOn(MJUserConnectedAccountBindingEntity.prototype, 'Delete').mockResolvedValue(true);
            const writeEntity = Object.create(
                MJUserConnectedAccountBindingEntityServer.prototype
            ) as MJUserConnectedAccountBindingEntityServer;
            const history: BaseEntityResult[] = [];
            Object.defineProperties(writeEntity, {
                IsSaved: { value: false, writable: true, configurable: true },
                UserID: { value: impUser.ID, writable: true, configurable: true },
                ContextCurrentUser: { value: impUser, configurable: true },
                ProviderToUse: { value: { ProviderType: 'Database' }, configurable: true },
                RegisterResultHistoryEntry: { value: (r: BaseEntityResult) => history.push(r), configurable: true },
            });
            expect(await writeEntity.Save()).toBe(false);
            expect(history[history.length - 1]?.Message).toMatch(/Impersonated sessions/i);
            expect(await writeEntity.Delete()).toBe(false);
            expect(history[history.length - 1]?.Message).toMatch(/Impersonated sessions/i);
            expect(superSave).not.toHaveBeenCalled();
            expect(superDelete).not.toHaveBeenCalled();
        }
    });
});

// ═════════════════════════════════════════════════════════════════════════════
// 3. F-02 — Arbitrary Private MJ: Files Exfiltration Prevention (all 4+ servers)
// ═════════════════════════════════════════════════════════════════════════════
describe('F-02: VerifyCallerCanReadFile & file-binding entity servers', () => {
    function buildFileCheckProvider(readableFileIdsForUserB: ReadonlySet<string>): IMetadataProvider {
        const entities = [
            new EntityInfo({ ID: 'e-files', Name: 'MJ: Files', Fields: [new EntityFieldInfo({ Name: 'ID', IsPrimaryKey: true })] }),
            new EntityInfo({ ID: 'e-proj', Name: 'MJ: Projects', Fields: [new EntityFieldInfo({ Name: 'ID', IsPrimaryKey: true })] }),
        ];
        const provider = {
            ProviderType: 'Database',
            Entities: entities,
            EntityByID: (id: string) => entities.find((e) => UUIDsEqual(e.ID, id)),
            EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
            RunView: vi.fn(async (params: RunViewParams, user?: UserInfo) => {
                const filter = String(params.ExtraFilter ?? '');
                if (params.EntityName === 'MJ: Files') {
                    if (user && UUIDsEqual(user.ID, USER_B_ID)) {
                        for (const fid of readableFileIdsForUserB) {
                            if (filter.includes(fid)) {
                                return { Success: true, Results: [{ ID: fid }], RowCount: 1, TotalRowCount: 1 };
                            }
                        }
                        return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0 };
                    }
                    return { Success: true, Results: [{ ID: FILE_OWN_ID }], RowCount: 1, TotalRowCount: 1 };
                }
                if (params.EntityName === 'MJ: Artifacts') {
                    return { Success: true, Results: [{ ID: ARTIFACT_B_ID, UserID: USER_B_ID, Type: 'Document', TypeID: 't-doc' }], RowCount: 1, TotalRowCount: 1 };
                }
                if (params.EntityName === 'MJ: Artifact Versions') {
                    if (filter.includes(VERSION_B_ID)) {
                        return { Success: true, Results: [{ ID: VERSION_B_ID, ArtifactID: ARTIFACT_B_ID }], RowCount: 1, TotalRowCount: 1 };
                    }
                    if (filter.includes(VERSION_A_ID)) {
                        return { Success: true, Results: [{ ID: VERSION_A_ID, ArtifactID: ARTIFACT_A_ID }], RowCount: 1, TotalRowCount: 1 };
                    }
                }
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0 };
            }),
        };
        return provider as unknown as IMetadataProvider;
    }

    it('VerifyCallerCanReadFile rejects unreadable files and allows readable files or systemUser', async () => {
        const systemUser = makeUser(SYSTEM_ID, 'Owner');
        const userB = makeUser(USER_B_ID, 'User');
        setupSystemUser(systemUser);
        const provider = buildFileCheckProvider(new Set([FILE_OWN_ID]));

        expect((await VerifyCallerCanReadFile(provider, FILE_VICTIM_ID, userB)).Allowed).toBe(false);
        expect((await VerifyCallerCanReadFile(provider, FILE_OWN_ID, userB)).Allowed).toBe(true);
        expect((await VerifyCallerCanReadFile(provider, FILE_VICTIM_ID, systemUser)).Allowed).toBe(true);
        expect((await VerifyCallerCanReadFile(provider, 'not-a-uuid', userB)).Allowed).toBe(false);
        expect((await VerifyCallerCanReadFile(provider, FILE_OWN_ID, null)).Allowed).toBe(false);
    });

    it('enforces live MJ: Files read access on MJArtifactVersionEntityServer, MJConversationDetailAttachmentEntityServer, MJFileEntityRecordLinkEntityServer, MJAIAgentRunMediaEntityServer, and blocks non-system RecordingFileID on MJConversationEntityServer', async () => {
        const systemUser = makeUser(SYSTEM_ID, 'Owner');
        const userB = makeUser(USER_B_ID, 'User');
        setupSystemUser(systemUser);
        const provider = buildFileCheckProvider(new Set([FILE_OWN_ID]));

        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
            ArtifactID: ARTIFACT_B_ID,
            CanRead: true,
            CanEdit: true,
            CanDelete: true,
            CanShare: true,
            Source: 'Owner',
            Reason: 'Owner',
        });

        // 1. MJArtifactVersionEntityServer
        const avSuperSave = vi.spyOn(MJArtifactVersionEntity.prototype, 'Save').mockResolvedValue(true);
        const makeArtifactVersion = (actor: UserInfo, fileId: string) => {
            const ent = Object.create(MJArtifactVersionEntityServer.prototype) as MJArtifactVersionEntityServer;
            const hist: BaseEntityResult[] = [];
            Object.defineProperties(ent, {
                ResultHistory: { value: hist, writable: true, configurable: true },
                IsSaved: { value: false, writable: true, configurable: true },
                ArtifactID: { value: ARTIFACT_B_ID, writable: true, configurable: true },
                VersionNumber: { value: 1, writable: true, configurable: true },
                ContentMode: { value: 'File', writable: true, configurable: true },
                FileID: { value: fileId, writable: true, configurable: true },
                Content: { value: '', writable: true, configurable: true },
                Configuration: { value: null, writable: true, configurable: true },
                ContextCurrentUser: { value: actor, writable: true, configurable: true },
                ProviderToUse: { value: provider, configurable: true },
                GetFieldByName: { value: () => ({ Dirty: true, OldValue: null }), configurable: true },
                RegisterResultHistoryEntry: { value: (r: BaseEntityResult) => hist.push(r), configurable: true },
            });
            return { ent, hist };
        };
        const avVictim = makeArtifactVersion(userB, FILE_VICTIM_ID);
        expect(await avVictim.ent.Save()).toBe(false);
        expect(avVictim.hist[0]?.Message).toMatch(/does not have read access/i);

        const avOwn = makeArtifactVersion(userB, FILE_OWN_ID);
        expect(await avOwn.ent.Save()).toBe(true);
        const avSys = makeArtifactVersion(systemUser, FILE_VICTIM_ID);
        expect(await avSys.ent.Save()).toBe(true);
        expect(avSuperSave).toHaveBeenCalledTimes(2);

        // 2. MJConversationDetailAttachmentEntityServer
        const attSuperSave = vi.spyOn(MJConversationDetailAttachmentEntity.prototype, 'Save').mockResolvedValue(true);
        const makeAttachment = (actor: UserInfo, fileId: string) => {
            const ent = Object.create(
                MJConversationDetailAttachmentEntityServer.prototype
            ) as MJConversationDetailAttachmentEntityServer;
            const hist: BaseEntityResult[] = [];
            Object.defineProperties(ent, {
                _resultHistory: { value: hist, writable: true, configurable: true },
                ResultHistory: { get: () => hist, configurable: true },
                IsSaved: { value: false, writable: true, configurable: true },
                ID: { value: '10000000-0000-4000-8000-000000000010', writable: true, configurable: true },
                ConversationDetailID: { value: '10000000-0000-4000-8000-000000000011', writable: true, configurable: true },
                ArtifactVersionID: { value: VERSION_B_ID, writable: true, configurable: true },
                FileID: { value: fileId, writable: true, configurable: true },
                ContextCurrentUser: { value: actor, writable: true, configurable: true },
                ProviderToUse: { value: provider, configurable: true },
                GetFieldByName: { value: () => ({ Dirty: true, OldValue: null }), configurable: true },
            });
            return { ent, hist };
        };
        expect(await makeAttachment(userB, FILE_VICTIM_ID).ent.Save()).toBe(false);
        expect(await makeAttachment(userB, FILE_OWN_ID).ent.Save()).toBe(true);
        expect(await makeAttachment(systemUser, FILE_VICTIM_ID).ent.Save()).toBe(true);
        expect(attSuperSave).toHaveBeenCalledTimes(2);

        // 3. MJFileEntityRecordLinkEntityServer
        const linkSuperSave = vi.spyOn(MJFileEntityRecordLinkEntity.prototype, 'Save').mockResolvedValue(true);
        const makeFileLink = (actor: UserInfo, fileId: string) => {
            const ent = Object.create(MJFileEntityRecordLinkEntityServer.prototype) as MJFileEntityRecordLinkEntityServer;
            const hist: BaseEntityResult[] = [];
            Object.defineProperties(ent, {
                _resultHistory: { value: hist, writable: true, configurable: true },
                ResultHistory: { get: () => hist, configurable: true },
                IsSaved: { value: false, writable: true, configurable: true },
                ID: { value: '10000000-0000-4000-8000-000000000020', writable: true, configurable: true },
                FileID: { value: fileId, writable: true, configurable: true },
                EntityID: { value: 'e-proj', writable: true, configurable: true },
                RecordID: { value: PROJ_B_ID, writable: true, configurable: true },
                RecordUUID: { value: PROJ_B_ID, writable: true, configurable: true },
                Entity: { value: 'MJ: Projects', writable: true, configurable: true },
                ContextCurrentUser: { value: actor, writable: true, configurable: true },
                ProviderToUse: { value: provider, configurable: true },
                GetFieldByName: { value: () => ({ Dirty: true, OldValue: undefined }), configurable: true },
            });
            return { ent, hist };
        };
        expect(await makeFileLink(userB, FILE_VICTIM_ID).ent.Save()).toBe(false);
        expect(await makeFileLink(userB, FILE_OWN_ID).ent.Save()).toBe(true);
        expect(await makeFileLink(systemUser, FILE_VICTIM_ID).ent.Save()).toBe(true);
        expect(linkSuperSave).toHaveBeenCalledTimes(2);

        // 4. MJAIAgentRunMediaEntityServer
        const mediaSuperSave = vi.spyOn(MJAIAgentRunMediaEntity.prototype, 'Save').mockResolvedValue(true);
        const makeRunMedia = (actor: UserInfo, fileId: string) => {
            const ent = Object.create(MJAIAgentRunMediaEntityServer.prototype) as MJAIAgentRunMediaEntityServer;
            const hist: BaseEntityResult[] = [];
            Object.defineProperties(ent, {
                _resultHistory: { value: hist, writable: true, configurable: true },
                ResultHistory: { get: () => hist, configurable: true },
                IsSaved: { value: false, writable: true, configurable: true },
                ID: { value: '10000000-0000-4000-8000-000000000030', writable: true, configurable: true },
                AgentRunID: { value: '10000000-0000-4000-8000-000000000031', writable: true, configurable: true },
                FileID: { value: fileId, writable: true, configurable: true },
                ContextCurrentUser: { value: actor, writable: true, configurable: true },
                ProviderToUse: { value: provider, configurable: true },
                GetFieldByName: { value: () => ({ Dirty: true, OldValue: null }), configurable: true },
            });
            return { ent, hist };
        };
        expect(await makeRunMedia(userB, FILE_VICTIM_ID).ent.Save()).toBe(false);
        expect(await makeRunMedia(userB, FILE_OWN_ID).ent.Save()).toBe(true);
        expect(await makeRunMedia(systemUser, FILE_VICTIM_ID).ent.Save()).toBe(true);
        expect(mediaSuperSave).toHaveBeenCalledTimes(2);

        // 5. MJConversationEntityServer — RecordingFileID is server-managed (blocks ALL non-system writes, allows systemUser)
        const convSuperSave = vi.spyOn(MJConversationEntity.prototype, 'Save').mockResolvedValue(true);
        const makeConv = (actor: UserInfo, recordingFileId: string | null, isSaved: boolean, oldRecordingFileId: string | null = null) => {
            const ent = Object.create(MJConversationEntityServer.prototype) as MJConversationEntityServer;
            const hist: BaseEntityResult[] = [];
            Object.defineProperties(ent, {
                _resultHistory: { value: hist, writable: true, configurable: true },
                ResultHistory: { get: () => hist, configurable: true },
                IsSaved: { value: isSaved, writable: true, configurable: true },
                ID: { value: CONV_B_ID, writable: true, configurable: true },
                UserID: { value: USER_B_ID, writable: true, configurable: true },
                TypeID: { value: '10000000-0000-4000-8000-000000000099', writable: true, configurable: true },
                RecordingFileID: { value: recordingFileId, writable: true, configurable: true },
                ContextCurrentUser: { value: actor, writable: true, configurable: true },
                ProviderToUse: { value: provider, configurable: true },
                GetFieldByName: {
                    value: (name: string) =>
                        name === 'RecordingFileID'
                            ? { Name: 'RecordingFileID', Dirty: true, OldValue: oldRecordingFileId, Value: recordingFileId }
                            : name === 'UserID'
                                ? { Name: 'UserID', Dirty: false, OldValue: USER_B_ID, Value: USER_B_ID }
                                : undefined,
                    configurable: true,
                },
            });
            return { ent, hist };
        };
        const convVictim = makeConv(userB, FILE_VICTIM_ID, false);
        expect(await convVictim.ent.Save()).toBe(false);
        expect(convVictim.hist[0]?.Message).toMatch(/server-managed/i);

        // Even userB's own readable file is rejected on RecordingFileID because it is server-managed
        const convOwnFile = makeConv(userB, FILE_OWN_ID, true, null);
        expect(await convOwnFile.ent.Save()).toBe(false);
        expect(convOwnFile.hist[0]?.Message).toMatch(/server-managed/i);

        // systemUser succeeds
        const convSys = makeConv(systemUser, FILE_VICTIM_ID, true, null);
        expect(await convSys.ent.Save()).toBe(true);
        expect(convSuperSave).toHaveBeenCalledTimes(1);
    });
});

// ═════════════════════════════════════════════════════════════════════════════
// 4. F-03 — MJAIAgentSessionEntityServer ConversationID & LastSessionID checks
// ═════════════════════════════════════════════════════════════════════════════
describe('F-03: MJAIAgentSessionEntityServer validates ConversationID & LastSessionID ownership', () => {
    it('blocks non-system users from attaching victim ConversationID or LastSessionID and allows own references or systemUser', async () => {
        const systemUser = makeUser(SYSTEM_ID, 'Owner');
        const userB = makeUser(USER_B_ID, 'User');
        setupSystemUser(systemUser);
        const superSave = vi.spyOn(MJAIAgentSessionEntity.prototype, 'Save').mockResolvedValue(true);
        vi.spyOn(MJAIAgentSessionEntity.prototype, 'ValidateAsync').mockImplementation(async () => ({ Success: true, Errors: [] }));

        const provider = {
            ProviderType: 'Database',
            RunView: vi.fn(async (params: RunViewParams, user?: UserInfo) => {
                const filter = String(params.ExtraFilter ?? '');
                if (params.EntityName === 'MJ: Conversations') {
                    if (filter.includes(CONV_B_ID) && user && UUIDsEqual(user.ID, USER_B_ID)) {
                        return { Success: true, Results: [{ ID: CONV_B_ID, UserID: USER_B_ID }] };
                    }
                    // Simulate victim conversation owned by User A (even if shared/readable, UserID !== USER_B_ID)
                    if (filter.includes(CONV_A_ID)) {
                        return { Success: true, Results: [{ ID: CONV_A_ID, UserID: USER_A_ID }] };
                    }
                    return { Success: true, Results: [] };
                }
                if (params.EntityName === 'MJ: AI Agent Sessions') {
                    if (filter.includes(SESS_B_ID) && user && UUIDsEqual(user.ID, USER_B_ID)) {
                        return { Success: true, Results: [{ ID: SESS_B_ID, UserID: USER_B_ID }] };
                    }
                    if (filter.includes(SESS_A_ID)) {
                        return { Success: true, Results: [{ ID: SESS_A_ID, UserID: USER_A_ID }] };
                    }
                    return { Success: true, Results: [] };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as IMetadataProvider;

        const makeSession = (actor: UserInfo, convId: string | null, lastSessionId: string | null, isSaved = false) => {
            const ent = Object.create(MJAIAgentSessionEntityServer.prototype) as MJAIAgentSessionEntityServer;
            const hist: BaseEntityResult[] = [];
            Object.defineProperties(ent, {
                ID: { value: '99999999-9999-4999-8999-999999999999', writable: true, configurable: true },
                IsSaved: { value: isSaved, writable: true, configurable: true },
                UserID: { value: actor.ID, writable: true, configurable: true },
                ConversationID: { value: convId, writable: true, configurable: true },
                LastSessionID: { value: lastSessionId, writable: true, configurable: true },
                ContextCurrentUser: { value: actor, writable: true, configurable: true },
                ProviderToUse: { value: provider, configurable: true },
                GetFieldByName: { value: () => ({ Dirty: true, OldValue: null }), configurable: true },
                RegisterResultHistoryEntry: { value: (r: BaseEntityResult) => hist.push(r), configurable: true },
            });
            return { ent, hist };
        };

        // Named user B attaching victim User A's ConversationID -> REJECTED!
        const victimConv = makeSession(userB, CONV_A_ID, null);
        expect(await victimConv.ent.Save()).toBe(false);
        expect(victimConv.hist[0]?.Message).toMatch(/conversation that you own/i);
        expect((await victimConv.ent.ValidateAsync()).Success).toBe(false);

        // Named user B chaining victim User A's LastSessionID -> REJECTED!
        const victimLastSess = makeSession(userB, CONV_B_ID, SESS_A_ID);
        expect(await victimLastSess.ent.Save()).toBe(false);
        expect(victimLastSess.hist[0]?.Message).toMatch(/LastSessionID must reference a session that you own/i);

        // Named user B attaching own ConversationID + own LastSessionID -> ALLOWED!
        const ownSession = makeSession(userB, CONV_B_ID, SESS_B_ID);
        expect(await ownSession.ent.Save()).toBe(true);

        // systemUser -> ALLOWED!
        const sysSession = makeSession(systemUser, CONV_A_ID, SESS_A_ID);
        expect(await sysSession.ent.Save()).toBe(true);
        expect(superSave).toHaveBeenCalledTimes(2);
    });
});

// ═════════════════════════════════════════════════════════════════════════════
// 5. F-09 — MJAIAgentSessionBridgeEntityServer session ownership
// ═════════════════════════════════════════════════════════════════════════════
describe('F-09: MJAIAgentSessionBridgeEntityServer enforces parent session ownership', () => {
    it('blocks non-owner reads, saves, deletes, and RunView rows while allowing session owner and System/Owner', async () => {
        const systemUser = makeUser(SYSTEM_ID, 'Owner');
        const ownerUser = makeUser(OWNER_ID, 'Owner');
        const userA = makeUser(USER_A_ID, 'User');
        const userB = makeUser(USER_B_ID, 'User');
        setupSystemUser(systemUser);

        vi.spyOn(MJAIAgentSessionBridgeEntity.prototype, 'InnerLoad').mockResolvedValue(true);
        const superSave = vi.spyOn(MJAIAgentSessionBridgeEntity.prototype, 'Save').mockResolvedValue(true);
        const superDelete = vi.spyOn(MJAIAgentSessionBridgeEntity.prototype, 'Delete').mockResolvedValue(true);

        const provider = {
            ProviderType: 'Database',
            RunViews: vi.fn(async (paramsList: RunViewParams[]) =>
                paramsList.map((params) => {
                    const filter = String(params.ExtraFilter ?? '');
                    const rows: Array<{ ID: string; UserID: string }> = [];
                    if (filter.includes(SESS_A_ID)) rows.push({ ID: SESS_A_ID, UserID: USER_A_ID });
                    if (filter.includes(SESS_B_ID)) rows.push({ ID: SESS_B_ID, UserID: USER_B_ID });
                    return { Success: true, Results: rows };
                })
            ),
            RunView: vi.fn(async () => ({ Success: true, Results: [{ AgentSessionID: SESS_A_ID }] })),
        } as unknown as IMetadataProvider;

        // RunView evaluator drops User A's bridge for User B, keeps User B's own bridge
        const decisions = await EvaluateAIAgentSessionBridgeRows(
            [
                { ID: 'br-a', AgentSessionID: SESS_A_ID, Address: 'https://zoom.us/j/secret-a' },
                { ID: 'br-b', AgentSessionID: SESS_B_ID, Address: 'https://zoom.us/j/own-b' },
            ],
            { EntityName: 'MJ: AI Agent Session Bridges' },
            userB,
            provider
        );
        expect(decisions.map((d) => d.Action)).toEqual(['Drop', 'Keep']);
        expect(await CheckSingleAIAgentSessionBridgeReadAccess(provider, userB, 'MJ: AI Agent Session Bridges', { ID: 'br-a', AgentSessionID: SESS_A_ID })).toBe(false);
        expect(await CheckSingleAIAgentSessionBridgeReadAccess(provider, userA, 'MJ: AI Agent Session Bridges', { ID: 'br-a', AgentSessionID: SESS_A_ID })).toBe(true);

        const makeBridge = (actor: UserInfo, sessionId: string, isSaved = false) => {
            const ent = Object.create(MJAIAgentSessionBridgeEntityServer.prototype) as MJAIAgentSessionBridgeEntityServer;
            const hist: BaseEntityResult[] = [];
            let reset = false;
            Object.defineProperties(ent, {
                ID: { value: '10000000-0000-4000-8000-000000000040', writable: true, configurable: true },
                IsSaved: { value: isSaved, writable: true, configurable: true },
                AgentSessionID: { value: sessionId, writable: true, configurable: true },
                ContextCurrentUser: { value: actor, writable: true, configurable: true },
                ProviderToUse: { value: provider, configurable: true },
                GetFieldByName: { value: () => ({ Dirty: false, OldValue: isSaved ? sessionId : null }), configurable: true },
                RegisterResultHistoryEntry: { value: (r: BaseEntityResult) => hist.push(r), configurable: true },
                NewRecord: { value: () => { reset = true; }, configurable: true },
            });
            return { ent, hist, wasReset: () => reset };
        };

        // User B cannot InnerLoad, Save, or Delete User A's session bridge
        const bLoad = makeBridge(userB, SESS_A_ID, true);
        expect(await bLoad.ent.InnerLoad(CompositeKey.FromID('br-a'))).toBe(false);
        expect(bLoad.wasReset()).toBe(true);

        expect(await makeBridge(userB, SESS_A_ID, false).ent.Save()).toBe(false);
        expect(await makeBridge(userB, SESS_A_ID, true).ent.Delete()).toBe(false);
        expect(superSave).not.toHaveBeenCalled();
        expect(superDelete).not.toHaveBeenCalled();

        // Session owner User A and Owner/System succeed
        expect(await makeBridge(userA, SESS_A_ID, false).ent.Save()).toBe(true);
        expect(await makeBridge(userA, SESS_A_ID, true).ent.Delete()).toBe(true);
        expect(await makeBridge(ownerUser, SESS_A_ID, false).ent.Save()).toBe(true);
        expect(superSave).toHaveBeenCalledTimes(2);
        expect(superDelete).toHaveBeenCalledTimes(1);
    });
});

// ═════════════════════════════════════════════════════════════════════════════
// 6. F-10 & M12 — Routine Recipients parent ownership & Routine Agent CanRun
// ═════════════════════════════════════════════════════════════════════════════
describe('F-10: MJUserRoutineRecipientEntityServer enforces parent routine ownership', () => {
    it('blocks non-owner (including Developer) from adding or removing recipients on another user routine', async () => {
        const systemUser = makeUser(SYSTEM_ID, 'Owner');
        const userA = makeUser(USER_A_ID, 'User');
        const devUserB = makeUser(USER_B_ID, 'User', [{ id: ROLE_DEV_ID, name: 'Developer' }]);
        setupSystemUser(systemUser);

        const superSave = vi.spyOn(MJUserRoutineRecipientEntity.prototype, 'Save').mockResolvedValue(true);
        const superDelete = vi.spyOn(MJUserRoutineRecipientEntity.prototype, 'Delete').mockResolvedValue(true);

        const provider = {
            ProviderType: 'Database',
            RunView: vi.fn(async (params: RunViewParams) => {
                const filter = String(params.ExtraFilter ?? '');
                if (params.EntityName === 'MJ: User Routines') {
                    if (filter.includes(ROUTINE_A_ID)) {
                        return { Success: true, Results: [{ ID: ROUTINE_A_ID, UserID: USER_A_ID }] };
                    }
                    if (filter.includes(ROUTINE_B_ID)) {
                        return { Success: true, Results: [{ ID: ROUTINE_B_ID, UserID: USER_B_ID }] };
                    }
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as IMetadataProvider;

        const makeRecipient = (actor: UserInfo, routineId: string, isSaved = false) => {
            const ent = Object.create(
                MJUserRoutineRecipientEntityServer.prototype
            ) as MJUserRoutineRecipientEntityServer;
            const hist: BaseEntityResult[] = [];
            Object.defineProperties(ent, {
                ID: { value: '10000000-0000-4000-8000-000000000050', writable: true, configurable: true },
                IsSaved: { value: isSaved, writable: true, configurable: true },
                RoutineID: { value: routineId, writable: true, configurable: true },
                UserID: { value: actor.ID, writable: true, configurable: true },
                ContextCurrentUser: { value: actor, writable: true, configurable: true },
                ProviderToUse: { value: provider, configurable: true },
                GetFieldByName: { value: () => ({ Dirty: false, OldValue: isSaved ? routineId : null }), configurable: true },
                RegisterResultHistoryEntry: { value: (r: BaseEntityResult) => hist.push(r), configurable: true },
            });
            return { ent, hist };
        };

        // Developer User B attempting to silently add themselves to Executive User A's routine -> BLOCKED!
        const exfilAttempt = makeRecipient(devUserB, ROUTINE_A_ID, false);
        expect(await exfilAttempt.ent.Save()).toBe(false);
        expect(exfilAttempt.hist[0]?.Message).toMatch(/routines that you own/i);

        // Developer User B attempting to delete User A's recipient -> BLOCKED!
        expect(await makeRecipient(devUserB, ROUTINE_A_ID, true).ent.Delete()).toBe(false);
        expect(superSave).not.toHaveBeenCalled();
        expect(superDelete).not.toHaveBeenCalled();

        // Owner User A adding/removing on their own routine -> ALLOWED!
        expect(await makeRecipient(userA, ROUTINE_A_ID, false).ent.Save()).toBe(true);
        expect(await makeRecipient(userA, ROUTINE_A_ID, true).ent.Delete()).toBe(true);
        expect(superSave).toHaveBeenCalledTimes(1);
        expect(superDelete).toHaveBeenCalledTimes(1);
    });
});

describe('M12: MJUserRoutineEntityServer enforces CanRun on TargetType === Agent', () => {
    it('rejects view-only agent, revoked-ancestor derived agent, and inactive agent; allows runnable active agent', async () => {
        const systemUser = makeUser(SYSTEM_ID, 'Owner');
        const userB = makeUser(USER_B_ID, 'User', [{ id: ROLE_UI_ID, name: 'UI' }]);
        setupSystemUser(systemUser);
        vi.spyOn(MJUserRoutineEntity.prototype, 'ValidateAsync').mockImplementation(async () => ({ Success: true, Errors: [] }));

        let rootCanRun = false;
        let childCanRun = true;
        let childStatus: 'Active' | 'Disabled' = 'Active';

        const provider = Object.create(DatabaseProviderBase.prototype) as DatabaseProviderBase;
        Object.defineProperty(provider, 'ProviderType', { value: 'Database', configurable: true });
        Object.defineProperty(provider, 'RunView', {
            value: vi.fn(async (params: RunViewParams) => {
                const filter = String(params.ExtraFilter ?? '');
                if (params.EntityName === 'MJ: AI Agents') {
                    if (filter.includes(AGENT_CHILD_ID)) {
                        return {
                            Success: true,
                            Results: [{ ID: AGENT_CHILD_ID, OwnerUserID: USER_A_ID, BaseAgentID: AGENT_ROOT_ID, Status: childStatus }],
                        };
                    }
                    if (filter.includes(AGENT_ROOT_ID)) {
                        return {
                            Success: true,
                            Results: [{ ID: AGENT_ROOT_ID, OwnerUserID: USER_A_ID, BaseAgentID: null, Status: 'Active' }],
                        };
                    }
                }
                if (params.EntityName === 'MJ: AI Agent Permissions') {
                    return {
                        Success: true,
                        Results: [
                            { AgentID: AGENT_ROOT_ID, Type: 'Role', RoleID: ROLE_UI_ID, UserID: null, CanView: true, CanRun: rootCanRun, CanEdit: false, CanDelete: false },
                            { AgentID: AGENT_CHILD_ID, Type: 'Role', RoleID: ROLE_UI_ID, UserID: null, CanView: true, CanRun: childCanRun, CanEdit: false, CanDelete: false },
                        ],
                    };
                }
                return { Success: true, Results: [] };
            }),
            configurable: true,
        });

        const makeAgentRoutine = (targetAgentId: string) => {
            const ent = Object.create(MJUserRoutineEntityServer.prototype) as MJUserRoutineEntityServer;
            Object.defineProperties(ent, {
                IsSaved: { value: false, writable: true, configurable: true },
                UserID: { value: USER_B_ID, writable: true, configurable: true },
                TargetType: { value: 'Agent', writable: true, configurable: true },
                TargetID: { value: targetAgentId, writable: true, configurable: true },
                ContextCurrentUser: { value: userB, writable: true, configurable: true },
                ProviderToUse: { value: provider, configurable: true },
                GetFieldByName: { value: () => ({ Dirty: true, OldValue: null }), configurable: true },
            });
            return ent;
        };

        // 1. Root agent is view-only (CanView=true, CanRun=false) -> FAILS!
        const viewOnlyRes = await makeAgentRoutine(AGENT_ROOT_ID).ValidateAsync();
        expect(viewOnlyRes.Success).toBe(false);
        expect(viewOnlyRes.Errors[0]?.Message).toContain('cannot run this agent');

        // 2. Child has CanRun=true, but ancestor root lacks CanRun -> FAILS (ancestor invariant)!
        const ancestorDeniedRes = await makeAgentRoutine(AGENT_CHILD_ID).ValidateAsync();
        expect(ancestorDeniedRes.Success).toBe(false);

        // 3. Grant CanRun on root, but child is Disabled -> FAILS!
        rootCanRun = true;
        childStatus = 'Disabled';
        expect((await makeAgentRoutine(AGENT_CHILD_ID).ValidateAsync()).Success).toBe(false);

        // 4. Active child + CanRun on both root & child -> PASSES!
        childStatus = 'Active';
        expect((await makeAgentRoutine(AGENT_CHILD_ID).ValidateAsync()).Success).toBe(true);
    });
});

// ═════════════════════════════════════════════════════════════════════════════
// 7. F-28 — RecordChangesReadSecurityHook APIKeyRowFilters & targetWithinActor
// ═════════════════════════════════════════════════════════════════════════════
describe('F-28: RecordChangesReadSecurityHook enforces row verification for APIKeyRowFilters and targetWithinActor', () => {
    it('requires row verification for role-exempt and Owner users carrying APIKeyRowFilters or targetWithinActor impersonation', async () => {
        const publicEntity = new EntityInfo({
            ID: ENT_PUBLIC_ID,
            Name: 'MJ: Public Catalog',
            BaseTable: 'PublicCatalog',
            BaseView: 'vwPublicCatalog',
            Fields: [new EntityFieldInfo({ ID: 'f-pub-1', EntityID: ENT_PUBLIC_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 })],
            Permissions: [
                new EntityPermissionInfo({
                    EntityID: ENT_PUBLIC_ID,
                    RoleID: ROLE_UI_ID,
                    Type: 'Allow',
                    CanRead: true,
                    ReadRLSFilterID: null, // role-exempt!
                }),
            ],
        });

        const provider = Object.create(DatabaseProviderBase.prototype) as DatabaseProviderBase;
        Object.defineProperty(provider, 'ProviderType', { value: 'Database', configurable: true });
        Object.defineProperty(provider, 'Entities', { value: [publicEntity], configurable: true });
        Object.defineProperty(provider, 'QuoteIdentifier', { value: (n: string) => `[${n}]`, configurable: true });
        Object.defineProperty(provider, 'EntityByID', {
            value: (id: string) => (UUIDsEqual(id, ENT_PUBLIC_ID) ? publicEntity : undefined),
            configurable: true,
        });

        // Baseline: ordinary role-exempt user without APIKeyRowFilters or targetWithinActor
        const plainExemptUser = makeUser(USER_B_ID, 'User', [{ id: ROLE_UI_ID, name: 'UI' }]);
        expect(TargetEntityRequiresRowVerification(publicEntity, plainExemptUser, true)).toBe(false);

        // 1. Role-exempt user with APIKeyRowFilters bound to ENT_PUBLIC_ID -> MUST require verification!
        const apiKeyUser = makeUser(USER_B_ID, 'User', [{ id: ROLE_UI_ID, name: 'UI' }]);
        apiKeyUser.APIKeyRowFilters = [
            { EntityID: ENT_PUBLIC_ID, PermissionType: EntityPermissionType.Read, FilterID: '44444444-4444-4444-8444-444444444499' },
        ];
        expect(TargetEntityRequiresRowVerification(publicEntity, apiKeyUser, true)).toBe(true);

        // 2. Owner-type user with APIKeyRowFilters -> NOT exempt, MUST verify rows!
        const apiKeyOwner = makeUser(OWNER_ID, 'Owner', [{ id: ROLE_UI_ID, name: 'UI' }]);
        apiKeyOwner.APIKeyRowFilters = [
            { EntityID: ENT_PUBLIC_ID, PermissionType: EntityPermissionType.Read, FilterID: '44444444-4444-4444-8444-444444444499' },
        ];
        expect(IsRecordChangeReadSecurityExemptUser(apiKeyOwner)).toBe(false);
        expect(TargetEntityRequiresRowVerification(publicEntity, apiKeyOwner, true)).toBe(true);

        // 3. Role-exempt / Owner user under targetWithinActor impersonation -> NOT exempt, MUST verify rows!
        const impTargetUser = makeUser(OWNER_ID, 'Owner', [{ id: ROLE_UI_ID, name: 'UI' }]);
        impTargetUser.ImpersonationContext = {
            ActorUserID: USER_B_ID,
            TargetUserID: OWNER_ID,
            APIKeyID: '11111111-2222-4333-8444-555555555556',
            ScopeMode: 'targetWithinActor',
        };
        expect(IsRecordChangeReadSecurityExemptUser(impTargetUser)).toBe(false);
        expect(TargetEntityRequiresRowVerification(publicEntity, impTargetUser, true)).toBe(true);

        // Verify EvaluateRecordChangeTargetAccess actually executes RunViews and drops hidden tenant rows!
        const runViewsSpy = vi.fn(async () => [{ Success: true, Results: [{ ID: REC_VISIBLE_ID }] }]);
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunViews: runViewsSpy } as unknown as RunView);

        const rows = [
            { ID: 'rc-vis', EntityID: ENT_PUBLIC_ID, RecordID: `ID|${REC_VISIBLE_ID}` },
            { ID: 'rc-hid', EntityID: ENT_PUBLIC_ID, RecordID: `ID|${REC_HIDDEN_ID}` },
        ];
        const deniedApiKey = await EvaluateRecordChangeTargetAccess(rows, apiKeyUser, provider);
        expect(deniedApiKey.has(0)).toBe(false);
        expect(deniedApiKey.has(1)).toBe(true);

        const deniedImp = await EvaluateRecordChangeTargetAccess(rows, impTargetUser, provider);
        expect(deniedImp.has(0)).toBe(false);
        expect(deniedImp.has(1)).toBe(true);
        expect(runViewsSpy).toHaveBeenCalledTimes(2);
    });
});

// ═════════════════════════════════════════════════════════════════════════════
// 8. F-43, L10, F-41 — Conversation Artifacts, ProjectID on Create/Move, ProjectRecordLink masking
// ═════════════════════════════════════════════════════════════════════════════
describe('F-43: MJConversationDetailArtifactEntityServer & MJConversationArtifactEntityServer Save() checks', () => {
    it('blocks linking an unreadable ArtifactVersionID and allows readable ArtifactVersionID or systemUser', async () => {
        const systemUser = makeUser(SYSTEM_ID, 'Owner');
        const userB = makeUser(USER_B_ID, 'User');
        setupSystemUser(systemUser);
        const superSave = vi.spyOn(MJConversationDetailArtifactEntity.prototype, 'Save').mockResolvedValue(true);

        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockImplementation(
            async (_provider, artifactId, user) => ({
                ArtifactID: artifactId,
                CanRead: UUIDsEqual(artifactId, ARTIFACT_B_ID) || UUIDsEqual(user.ID, SYSTEM_ID),
                CanEdit: UUIDsEqual(artifactId, ARTIFACT_B_ID),
                CanDelete: false,
                CanShare: false,
                Source: UUIDsEqual(artifactId, ARTIFACT_B_ID) ? 'Owner' : 'Denied',
                Reason: 'test',
            })
        );

        const provider = {
            ProviderType: 'Database',
            RunView: vi.fn(async (params: RunViewParams) => {
                const filter = String(params.ExtraFilter ?? '');
                if (params.EntityName === 'MJ: Artifact Versions') {
                    if (filter.includes(VERSION_A_ID)) return { Success: true, Results: [{ ID: VERSION_A_ID, ArtifactID: ARTIFACT_A_ID }] };
                    if (filter.includes(VERSION_B_ID)) return { Success: true, Results: [{ ID: VERSION_B_ID, ArtifactID: ARTIFACT_B_ID }] };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as IMetadataProvider;

        const makeDetailArt = (actor: UserInfo, versionId: string) => {
            const ent = Object.create(
                MJConversationDetailArtifactEntityServer.prototype
            ) as MJConversationDetailArtifactEntityServer;
            const hist: BaseEntityResult[] = [];
            Object.defineProperties(ent, {
                ID: { value: '10000000-0000-4000-8000-000000000060', writable: true, configurable: true },
                IsSaved: { value: false, writable: true, configurable: true },
                ConversationDetailID: { value: '10000000-0000-4000-8000-000000000061', writable: true, configurable: true },
                ArtifactVersionID: { value: versionId, writable: true, configurable: true },
                ContextCurrentUser: { value: actor, writable: true, configurable: true },
                ProviderToUse: { value: provider, configurable: true },
                GetFieldByName: { value: () => ({ Dirty: true, OldValue: null }), configurable: true },
                RegisterResultHistoryEntry: { value: (r: BaseEntityResult) => hist.push(r), configurable: true },
            });
            return { ent, hist };
        };

        const denied = makeDetailArt(userB, VERSION_A_ID);
        expect(await denied.ent.Save()).toBe(false);
        expect(denied.hist[0]?.Message).toMatch(/do not have read access/i);

        expect(await makeDetailArt(userB, VERSION_B_ID).ent.Save()).toBe(true);
        expect(await makeDetailArt(systemUser, VERSION_A_ID).ent.Save()).toBe(true);
        expect(superSave).toHaveBeenCalledTimes(2);
    });

    it('blocks MJConversationArtifactEntityServer.Save() for unauthorized conversation writers', async () => {
        const systemUser = makeUser(SYSTEM_ID, 'Owner');
        const userB = makeUser(USER_B_ID, 'User');
        setupSystemUser(systemUser);
        const superSave = vi.spyOn(MJConversationArtifactEntity.prototype, 'Save').mockResolvedValue(true);

        const provider = {
            ProviderType: 'Database',
            RunView: vi.fn(async (params: RunViewParams) => {
                const filter = String(params.ExtraFilter ?? '');
                if (params.EntityName === 'MJ: Conversations') {
                    if (filter.includes(CONV_A_ID)) {
                        return { Success: true, Results: [{ ID: CONV_A_ID, UserID: USER_A_ID, ParentID: null, ProjectID: null, AdditionalData: null, AnchorType: null, LinkedEntityID: null, LinkedRecordID: null, AnchorKey: null, AnchorMetadata: null, TypeID: null, ExternalID: null }] };
                    }
                    if (filter.includes(CONV_B_ID)) {
                        return { Success: true, Results: [{ ID: CONV_B_ID, UserID: USER_B_ID, ParentID: null, ProjectID: null, AdditionalData: null, AnchorType: null, LinkedEntityID: null, LinkedRecordID: null, AnchorKey: null, AnchorMetadata: null, TypeID: null, ExternalID: null }] };
                    }
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as IMetadataProvider;

        vi.spyOn(ResourcePermissionEngine, 'GetProviderInstance').mockReturnValue({
            Config: async () => undefined,
            Permissions: [],
        } as unknown as ResourcePermissionEngine);

        const makeConvArt = (actor: UserInfo, convId: string) => {
            const ent = Object.create(MJConversationArtifactEntityServer.prototype) as MJConversationArtifactEntityServer;
            const hist: BaseEntityResult[] = [];
            Object.defineProperties(ent, {
                ID: { value: '10000000-0000-4000-8000-000000000062', writable: true, configurable: true },
                IsSaved: { value: false, writable: true, configurable: true },
                ConversationID: { value: convId, writable: true, configurable: true },
                ContextCurrentUser: { value: actor, writable: true, configurable: true },
                ProviderToUse: { value: provider, configurable: true },
                GetFieldByName: { value: () => null, configurable: true },
                RegisterResultHistoryEntry: { value: (r: BaseEntityResult) => hist.push(r), configurable: true },
            });
            return { ent, hist };
        };

        expect(await makeConvArt(userB, CONV_A_ID).ent.Save()).toBe(false);
        expect(await makeConvArt(userB, CONV_B_ID).ent.Save()).toBe(true);
        expect(superSave).toHaveBeenCalledTimes(1);
    });
});

describe('L10: MJConversationEntityServer enforces target ProjectID ownership or Edit grant on create and move', () => {
    it('rejects assigning a conversation to an unowned/View-only project and allows owned or Edit-shared project', async () => {
        const systemUser = makeUser(SYSTEM_ID, 'Owner');
        const userB = makeUser(USER_B_ID, 'User');
        setupSystemUser(systemUser);
        const superSave = vi.spyOn(MJConversationEntity.prototype, 'Save').mockResolvedValue(true);

        const projectGrants: Array<{
            ResourceTypeID: string;
            ResourceRecordID: string;
            Type: 'User' | 'Role';
            UserID: string | null;
            RoleID: string | null;
            PermissionLevel: 'View' | 'Edit' | 'Owner';
            Status: 'Approved' | 'Revoked';
            StartSharingAt: Date | null;
            EndSharingAt: Date | null;
        }> = [];

        vi.spyOn(ResourcePermissionEngine, 'GetProviderInstance').mockReturnValue({
            Config: async () => undefined,
            get Permissions() {
                return projectGrants;
            },
        } as unknown as ResourcePermissionEngine);

        const provider = {
            ProviderType: 'Database',
            RunView: vi.fn(async (params: RunViewParams) => {
                const filter = String(params.ExtraFilter ?? '');
                if (params.EntityName === 'MJ: Projects') {
                    if (filter.includes(PROJ_A_ID)) return { Success: true, Results: [{ ID: PROJ_A_ID, OwnerUserID: USER_A_ID }] };
                    if (filter.includes(PROJ_B_ID)) return { Success: true, Results: [{ ID: PROJ_B_ID, OwnerUserID: USER_B_ID }] };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as IMetadataProvider;

        const makeConvWithProject = (projectId: string, isSaved: boolean) => {
            const ent = Object.create(MJConversationEntityServer.prototype) as MJConversationEntityServer;
            const hist: BaseEntityResult[] = [];
            Object.defineProperties(ent, {
                ID: { value: CONV_B_ID, writable: true, configurable: true },
                IsSaved: { value: isSaved, writable: true, configurable: true },
                UserID: { value: USER_B_ID, writable: true, configurable: true },
                TypeID: { value: '10000000-0000-4000-8000-000000000099', writable: true, configurable: true },
                ProjectID: { value: projectId, writable: true, configurable: true },
                ContextCurrentUser: { value: userB, writable: true, configurable: true },
                ProviderToUse: { value: provider, configurable: true },
                RunViewProviderToUse: { value: provider, configurable: true },
                GetFieldByName: {
                    value: (name: string) => {
                        if (name === 'ProjectID') return { Name: 'ProjectID', Dirty: true, OldValue: null, Value: projectId };
                        if (name === 'UserID') return { Name: 'UserID', Dirty: false, OldValue: USER_B_ID, Value: USER_B_ID };
                        return undefined;
                    },
                    configurable: true,
                },
                RegisterResultHistoryEntry: { value: (r: BaseEntityResult) => hist.push(r), configurable: true },
            });
            return { ent, hist };
        };

        // 1. User B creates conversation filed into User A's private project -> REJECTED!
        const createInUnowned = makeConvWithProject(PROJ_A_ID, false);
        expect(await createInUnowned.ent.Save()).toBe(false);
        expect(createInUnowned.hist[0]?.Message).toMatch(/own or have Edit permission/i);

        // 2. View-only grant on User A's project -> STILL REJECTED!
        projectGrants.push({
            ResourceTypeID: PROJECTS_RESOURCE_TYPE_ID,
            ResourceRecordID: PROJ_A_ID,
            Type: 'User',
            UserID: USER_B_ID,
            RoleID: null,
            PermissionLevel: 'View',
            Status: 'Approved',
            StartSharingAt: null,
            EndSharingAt: null,
        });
        expect(await makeConvWithProject(PROJ_A_ID, true).ent.Save()).toBe(false);

        // 3. Expired Edit grant -> STILL REJECTED!
        projectGrants[0].PermissionLevel = 'Edit';
        projectGrants[0].EndSharingAt = new Date(Date.now() - 60_000);
        expect(await makeConvWithProject(PROJ_A_ID, false).ent.Save()).toBe(false);

        // 4. Active Edit grant -> ALLOWED!
        projectGrants[0].EndSharingAt = new Date(Date.now() + 60_000);
        expect(await makeConvWithProject(PROJ_A_ID, false).ent.Save()).toBe(true);

        // 5. Own project PROJ_B_ID -> ALLOWED!
        expect(await makeConvWithProject(PROJ_B_ID, true).ent.Save()).toBe(true);
        expect(superSave).toHaveBeenCalledTimes(2);
    });
});

describe('F-41: MJProjectRecordLinkEntityServer masks DisplayLabel & Notes when target record is unreadable', () => {
    it('masks DisplayLabel and Notes in PostRunView, single-record checker, and direct InnerLoad while keeping readable targets intact', async () => {
        const userB = makeUser(USER_B_ID, 'User', [{ id: ROLE_UI_ID, name: 'UI' }]);
        const ownerUser = makeUser(OWNER_ID, 'Owner', [{ id: ROLE_UI_ID, name: 'UI' }]);

        const readableEntity = new EntityInfo({
            ID: ENT_PUBLIC_ID,
            Name: 'MJ: Public Catalog',
            Fields: [new EntityFieldInfo({ ID: 'f1', EntityID: ENT_PUBLIC_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 })],
            Permissions: [new EntityPermissionInfo({ EntityID: ENT_PUBLIC_ID, RoleID: ROLE_UI_ID, Type: 'Allow', CanRead: true })],
        });
        const unreadableEntity = new EntityInfo({
            ID: ENT_SECRET_ID,
            Name: 'MJ: Secret Vault',
            Fields: [new EntityFieldInfo({ ID: 'f2', EntityID: ENT_SECRET_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 })],
            Permissions: [new EntityPermissionInfo({ EntityID: ENT_SECRET_ID, RoleID: ROLE_UI_ID, Type: 'Allow', CanRead: false })],
        });

        const provider = Object.create(DatabaseProviderBase.prototype) as DatabaseProviderBase;
        Object.defineProperty(provider, 'ProviderType', { value: 'Database', configurable: true });
        Object.defineProperty(provider, 'Entities', { value: [readableEntity, unreadableEntity], configurable: true });
        Object.defineProperty(provider, 'QuoteIdentifier', { value: (n: string) => `[${n}]`, configurable: true });
        Object.defineProperty(provider, 'EntityByID', {
            value: (id: string) =>
                UUIDsEqual(id, ENT_PUBLIC_ID) ? readableEntity : UUIDsEqual(id, ENT_SECRET_ID) ? unreadableEntity : undefined,
            configurable: true,
        });

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunViews: vi.fn(async () => [{ Success: true, Results: [{ ID: REC_VISIBLE_ID }] }]),
        } as unknown as RunView);

        const rows = [
            { ID: 'l-vis', EntityID: ENT_PUBLIC_ID, RecordID: REC_VISIBLE_ID, DisplayLabel: 'Visible Title', Notes: 'Visible note' },
            { ID: 'l-rls-hid', EntityID: ENT_PUBLIC_ID, RecordID: REC_HIDDEN_ID, DisplayLabel: 'Secret M&A Deal', Notes: 'Confidential note' },
            { ID: 'l-no-perm', EntityID: ENT_SECRET_ID, RecordID: REC_VISIBLE_ID, DisplayLabel: 'Secret Vault Row', Notes: 'Hidden note' },
        ];

        const decisions = await EvaluateProjectRecordLinkRows(rows, { EntityName: 'MJ: Project Record Links' }, userB, provider);
        expect(decisions[0]).toEqual({ Action: 'Keep' });
        expect(decisions[1]).toEqual({
            Action: 'Transform',
            Row: { ID: 'l-rls-hid', EntityID: ENT_PUBLIC_ID, RecordID: REC_HIDDEN_ID, DisplayLabel: null, Notes: null },
        });
        expect(decisions[2]).toEqual({
            Action: 'Transform',
            Row: { ID: 'l-no-perm', EntityID: ENT_SECRET_ID, RecordID: REC_VISIBLE_ID, DisplayLabel: null, Notes: null },
        });

        // Owner sees unmasked values
        const ownerDecisions = await EvaluateProjectRecordLinkRows(rows, { EntityName: 'MJ: Project Record Links' }, ownerUser, provider);
        expect(ownerDecisions.every((d) => d.Action === 'Keep')).toBe(true);

        // Single-record GraphQL checker masks DisplayLabel & Notes in place
        const singleRecord: Record<string, unknown> = {
            ID: 'l-rls-hid',
            EntityID: ENT_PUBLIC_ID,
            RecordID: REC_HIDDEN_ID,
            DisplayLabel: 'Secret M&A Deal',
            Notes: 'Confidential note',
        };
        expect(await CheckSingleProjectRecordLinkReadAccess(provider, userB, 'MJ: Project Record Links', singleRecord)).toBe(true);
        expect(singleRecord.DisplayLabel).toBeNull();
        expect(singleRecord.Notes).toBeNull();

        // Direct load masks DisplayLabel & Notes on BaseEntity
        const fields = [
            { Name: 'ID', Value: 'l-rls-hid', ResetOldValue: vi.fn() },
            { Name: 'EntityID', Value: ENT_PUBLIC_ID, ResetOldValue: vi.fn() },
            { Name: 'RecordID', Value: REC_HIDDEN_ID, ResetOldValue: vi.fn() },
            { Name: 'DisplayLabel', Value: 'Secret M&A Deal', ResetOldValue: vi.fn() },
            { Name: 'Notes', Value: 'Confidential note', ResetOldValue: vi.fn() },
        ];
        const loadedEntity = Object.create(MJProjectRecordLinkEntityServer.prototype) as MJProjectRecordLinkEntityServer;
        Object.defineProperties(loadedEntity, {
            Fields: { value: fields, configurable: true },
            GetFieldByName: { value: (n: string) => fields.find((f) => f.Name.toLowerCase() === n.toLowerCase()), configurable: true },
        });
        expect(await EnforceProjectRecordLinkDirectLoadMasking(loadedEntity, userB, provider)).toBe(true);
        expect(fields[3].Value).toBeNull();
        expect(fields[4].Value).toBeNull();
    });
});

// ═════════════════════════════════════════════════════════════════════════════
// 9. Workstream 4 Security Review Hardening (P0-6, P1-6, P1-7, P1-8, P2-8)
// ═════════════════════════════════════════════════════════════════════════════
function makeAnonymousUser(scopeId?: string, visitorKey?: string): UserInfo {
    const user = new UserInfo(null, {
        ID: ANONYMOUS_USER_ID,
        Name: 'Anonymous',
        Email: 'anonymous@magic-link.local',
        Type: 'User',
        IsActive: true,
        UserRoles: [{ UserID: ANONYMOUS_USER_ID, RoleID: ROLE_UI_ID, Role: 'Widget Guest' }],
    });
    user.IsMagicLinkAnonymous = true;
    if (scopeId) {
        user.AnonymousVisitorID = scopeId;
    }
    if (visitorKey) {
        user.ReturningVisitorContext = { VisitorKey: visitorKey };
    }
    return user;
}

describe('P0-6: MJConversationEntityServer guards VisitorKey and LastConversationID', () => {
    it('rejects client-authored/mutated VisitorKey and enforces caller ownership + anonymous scope on LastConversationID', async () => {
        const systemUser = makeUser(SYSTEM_ID, 'Owner');
        const ownerUser = makeUser(OWNER_ID, 'Owner');
        const userB = makeUser(USER_B_ID, 'User');
        const guestA = makeAnonymousUser('scope-guest-a', 'vk-guest-a');
        const guestB = makeAnonymousUser('scope-guest-b', 'vk-guest-b');
        const unscopedGuest = makeAnonymousUser();
        setupSystemUser(systemUser);
        const superSave = vi.spyOn(MJConversationEntity.prototype, 'Save').mockResolvedValue(true);
        vi.spyOn(MJConversationEntity.prototype, 'Validate').mockReturnValue({ Success: true, Errors: [] });
        vi.spyOn(MJConversationEntity.prototype, 'ValidateAsync').mockImplementation(async () => ({ Success: true, Errors: [] }));

        const CONV_NULL_OWNER = '88888888-8888-4888-8888-888888888883';
        const CONV_ANON_A = '88888888-8888-4888-8888-888888888884';
        const CONV_ANON_B = '88888888-8888-4888-8888-888888888885';

        const convRows: Record<string, { ID: string; UserID: string | null; ExternalID: string | null; VisitorKey: string | null }> = {
            [CONV_A_ID]: { ID: CONV_A_ID, UserID: USER_A_ID, ExternalID: null, VisitorKey: null },
            [CONV_B_ID]: { ID: CONV_B_ID, UserID: USER_B_ID, ExternalID: null, VisitorKey: null },
            [CONV_NULL_OWNER]: { ID: CONV_NULL_OWNER, UserID: null, ExternalID: null, VisitorKey: null },
            [CONV_ANON_A]: { ID: CONV_ANON_A, UserID: ANONYMOUS_USER_ID, ExternalID: 'scope-guest-a', VisitorKey: 'vk-guest-a' },
            [CONV_ANON_B]: { ID: CONV_ANON_B, UserID: ANONYMOUS_USER_ID, ExternalID: 'scope-guest-b', VisitorKey: 'vk-guest-b' },
        };

        const provider = {
            ProviderType: 'Database',
            RunView: vi.fn(async (params: RunViewParams) => {
                const filter = String(params.ExtraFilter ?? '');
                for (const [id, row] of Object.entries(convRows)) {
                    if (filter.includes(id)) {
                        return { Success: true, Results: [row] };
                    }
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as IMetadataProvider;

        const makeConv = (opts: {
            actor: UserInfo;
            isSaved?: boolean;
            visitorKey?: string | null;
            oldVisitorKey?: string | null;
            lastConvId?: string | null;
            oldLastConvId?: string | null;
            txField?: string;
        }) => {
            const ent = Object.create(MJConversationEntityServer.prototype) as MJConversationEntityServer;
            const hist: BaseEntityResult[] = [];
            Object.defineProperties(ent, {
                ID: { value: '88888888-8888-4888-8888-888888888899', writable: true, configurable: true },
                IsSaved: { value: opts.isSaved ?? false, writable: true, configurable: true },
                UserID: { value: opts.actor.ID, writable: true, configurable: true },
                TypeID: { value: '10000000-0000-4000-8000-000000000099', writable: true, configurable: true },
                VisitorKey: { value: opts.visitorKey ?? null, writable: true, configurable: true },
                LastConversationID: { value: opts.lastConvId ?? null, writable: true, configurable: true },
                ContextCurrentUser: { value: opts.actor, writable: true, configurable: true },
                ProviderToUse: { value: provider, configurable: true },
                RunViewProviderToUse: { value: provider, configurable: true },
                TransactionGroup: {
                    value: opts.txField
                        ? { Variables: [{ EntityObject: ent, Type: 'Use', FieldName: opts.txField }] }
                        : null,
                    configurable: true,
                },
                GetFieldByName: {
                    value: (name: string) => {
                        if (name === 'VisitorKey') {
                            return { Name: 'VisitorKey', Dirty: opts.visitorKey !== opts.oldVisitorKey, OldValue: opts.oldVisitorKey ?? null, Value: opts.visitorKey ?? null };
                        }
                        if (name === 'LastConversationID') {
                            return { Name: 'LastConversationID', Dirty: opts.lastConvId !== opts.oldLastConvId, OldValue: opts.oldLastConvId ?? null, Value: opts.lastConvId ?? null };
                        }
                        if (name === 'UserID') {
                            return { Name: 'UserID', Dirty: false, OldValue: opts.actor.ID, Value: opts.actor.ID };
                        }
                        return undefined;
                    },
                    configurable: true,
                },
                RegisterResultHistoryEntry: { value: (r: BaseEntityResult) => hist.push(r), configurable: true },
            });
            return { ent, hist };
        };

        // 1. Non-system/non-owner client authoring or mutating VisitorKey -> REJECTED in Validate() and Save()
        const clientVkCreate = makeConv({ actor: userB, visitorKey: 'vk-victim' });
        expect(clientVkCreate.ent.Validate().Success).toBe(false);
        expect(await clientVkCreate.ent.Save()).toBe(false);

        const clientVkUpdate = makeConv({ actor: userB, isSaved: true, visitorKey: 'vk-victim', oldVisitorKey: 'vk-orig' });
        expect(clientVkUpdate.ent.Validate().Success).toBe(false);
        expect(await clientVkUpdate.ent.Save()).toBe(false);

        const guestSpoofVk = makeConv({ actor: guestB, visitorKey: 'vk-guest-a' });
        expect(guestSpoofVk.ent.Validate().Success).toBe(false);
        expect(await guestSpoofVk.ent.Save()).toBe(false);

        const txVk = makeConv({ actor: userB, txField: 'VisitorKey' });
        expect(txVk.ent.Validate().Success).toBe(false);
        expect(await txVk.ent.Save()).toBe(false);

        // 2. Named user chaining LastConversationID to victim or null-owner conversation -> REJECTED
        const namedVictimPrior = makeConv({ actor: userB, lastConvId: CONV_A_ID });
        expect((await namedVictimPrior.ent.ValidateAsync()).Success).toBe(false);
        expect(await namedVictimPrior.ent.Save()).toBe(false);

        const namedNullPrior = makeConv({ actor: userB, lastConvId: CONV_NULL_OWNER });
        expect(await namedNullPrior.ent.Save()).toBe(false);

        // 3. Anonymous guest chaining LastConversationID to named user or another guest's conversation or without scope -> REJECTED
        expect(await makeConv({ actor: guestB, lastConvId: CONV_A_ID }).ent.Save()).toBe(false);
        expect(await makeConv({ actor: guestB, lastConvId: CONV_ANON_A }).ent.Save()).toBe(false);
        expect(await makeConv({ actor: unscopedGuest, lastConvId: CONV_ANON_A }).ent.Save()).toBe(false);
        expect(superSave).not.toHaveBeenCalled();

        // 4. Named user chaining own conversation, anonymous guest chaining own scoped conversation, System/Owner setting VisitorKey -> ALLOWED
        expect(await makeConv({ actor: userB, lastConvId: CONV_B_ID }).ent.Save()).toBe(true);
        expect(await makeConv({ actor: guestA, visitorKey: 'vk-guest-a', lastConvId: CONV_ANON_A }).ent.Save()).toBe(true);
        expect(await makeConv({ actor: ownerUser, visitorKey: 'vk-admin', lastConvId: CONV_A_ID }).ent.Save()).toBe(true);
        expect(await makeConv({ actor: systemUser, visitorKey: 'vk-sys', lastConvId: CONV_A_ID }).ent.Save()).toBe(true);
        expect(superSave).toHaveBeenCalledTimes(4);
    });
});

describe('P1-6: AIAgentNoteReadSecurityHook & MJAIAgentNoteEntityServer do not exempt Developer or Integration roles', () => {
    it('denies Developer and Integration role exemption on reads, saves, and deletes while retaining Owner/System', async () => {
        const systemUser = makeUser(SYSTEM_ID, 'Owner');
        const ownerUser = makeUser(OWNER_ID, 'Owner');
        const devUser = makeUser(USER_B_ID, 'User', [{ id: ROLE_DEV_ID, name: 'Developer' }]);
        const integrationUser = makeUser('22222222-2222-4222-8222-222222222223', 'User', [{ id: '44444444-4444-4444-8444-444444444443', name: 'Integration' }]);
        setupSystemUser(systemUser);

        expect(IsAIAgentNoteSecurityExemptUser(devUser)).toBe(false);
        expect(IsAIAgentNoteSecurityExemptUser(integrationUser)).toBe(false);
        expect(IsAIAgentNoteSecurityExemptUser(ownerUser)).toBe(true);
        expect(IsAIAgentNoteSecurityExemptUser(systemUser)).toBe(true);

        const provider = { ProviderType: 'Database', Entities: [] } as unknown as IMetadataProvider;
        const rows = [
            { ID: 'n-a', UserID: USER_A_ID, AgentID: null },
            { ID: 'n-b', UserID: USER_B_ID, AgentID: null },
        ];
        const devDecisions = await EvaluateAIAgentNoteRows(rows, { EntityName: 'MJ: AI Agent Notes' }, devUser, provider);
        expect(devDecisions.map((d) => d.Action)).toEqual(['Drop', 'Keep']);

        const intDecisions = await EvaluateAIAgentNoteRows(rows, { EntityName: 'MJ: AI Agent Notes' }, integrationUser, provider);
        expect(intDecisions.map((d) => d.Action)).toEqual(['Drop', 'Drop']);

        // Developer cannot modify or delete User A's personal note
        vi.spyOn(MJAIAgentNoteEntity.prototype, 'ValidateAsync').mockImplementation(async () => ({ Success: true, Errors: [] }));
        const superDelete = vi.spyOn(MJAIAgentNoteEntity.prototype, 'Delete').mockResolvedValue(true);
        const makeNote = (actor: UserInfo) => {
            const note = Object.create(MJAIAgentNoteEntityServer.prototype) as MJAIAgentNoteEntityServer;
            const hist: BaseEntityResult[] = [];
            Object.defineProperties(note, {
                ID: { value: '10000000-0000-4000-8000-000000000070', writable: true, configurable: true },
                IsSaved: { value: true, writable: true, configurable: true },
                UserID: { value: USER_A_ID, writable: true, configurable: true },
                Status: { value: 'Active', writable: true, configurable: true },
                IsCanonical: { value: false, writable: true, configurable: true },
                OriginProposalID: { value: null, writable: true, configurable: true },
                ContextCurrentUser: { value: actor, writable: true, configurable: true },
                ProviderToUse: { value: provider, configurable: true },
                GetFieldByName: {
                    value: (name: string) =>
                        name === 'UserID'
                            ? { Dirty: false, OldValue: USER_A_ID, NotLoaded: false }
                            : { Dirty: false, OldValue: null, NotLoaded: false },
                    configurable: true,
                },
                RegisterResultHistoryEntry: { value: (r: BaseEntityResult) => hist.push(r), configurable: true },
            });
            return note;
        };

        expect((await makeNote(devUser).ValidateAsync()).Success).toBe(false);
        expect(await makeNote(devUser).Delete()).toBe(false);
        expect((await makeNote(integrationUser).ValidateAsync()).Success).toBe(false);
        expect(await makeNote(integrationUser).Delete()).toBe(false);
        expect(superDelete).not.toHaveBeenCalled();

        expect(await makeNote(ownerUser).Delete()).toBe(true);
        expect(superDelete).toHaveBeenCalledTimes(1);
    });
});

describe('P1-7: Shared-anonymous session/bridge isolation & UserRoutine/Recipient fail-closed sync Validate', () => {
    it('MJAIAgentSessionEntityServer enforces UserID === actor, rejects Conversation.UserID == null, and isolates anonymous guests by ExternalID/VisitorKey', async () => {
        const systemUser = makeUser(SYSTEM_ID, 'Owner');
        const userB = makeUser(USER_B_ID, 'User');
        const guestA = makeAnonymousUser('scope-a', 'vk-a');
        const guestB = makeAnonymousUser('scope-b', 'vk-b');
        const unscopedGuest = makeAnonymousUser();
        setupSystemUser(systemUser);
        const superSave = vi.spyOn(MJAIAgentSessionEntity.prototype, 'Save').mockResolvedValue(true);
        vi.spyOn(MJAIAgentSessionEntity.prototype, 'Validate').mockReturnValue({ Success: true, Errors: [] });
        vi.spyOn(MJAIAgentSessionEntity.prototype, 'ValidateAsync').mockImplementation(async () => ({ Success: true, Errors: [] }));

        const CONV_NULL = '88888888-8888-4888-8888-888888888871';
        const CONV_ANON_A = '88888888-8888-4888-8888-888888888872';
        const CONV_ANON_B = '88888888-8888-4888-8888-888888888873';
        const SESS_ANON_A = '99999999-9999-4999-8999-999999999971';

        const provider = {
            ProviderType: 'Database',
            RunView: vi.fn(async (params: RunViewParams) => {
                const filter = String(params.ExtraFilter ?? '');
                if (params.EntityName === 'MJ: Conversations') {
                    if (filter.includes(CONV_NULL)) return { Success: true, Results: [{ ID: CONV_NULL, UserID: null, ExternalID: null, VisitorKey: null }] };
                    if (filter.includes(CONV_ANON_A)) return { Success: true, Results: [{ ID: CONV_ANON_A, UserID: ANONYMOUS_USER_ID, ExternalID: 'scope-a', VisitorKey: 'vk-a' }] };
                    if (filter.includes(CONV_ANON_B)) return { Success: true, Results: [{ ID: CONV_ANON_B, UserID: ANONYMOUS_USER_ID, ExternalID: 'scope-b', VisitorKey: 'vk-b' }] };
                    if (filter.includes(CONV_B_ID)) return { Success: true, Results: [{ ID: CONV_B_ID, UserID: USER_B_ID, ExternalID: null, VisitorKey: null }] };
                }
                if (params.EntityName === 'MJ: AI Agent Sessions') {
                    if (filter.includes(SESS_ANON_A)) {
                        return { Success: true, Results: [{ ID: SESS_ANON_A, UserID: ANONYMOUS_USER_ID, ConversationID: CONV_ANON_A }] };
                    }
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as IMetadataProvider;

        const makeSession = (actor: UserInfo, userId: string | null, convId: string | null, lastSessionId: string | null = null) => {
            const ent = Object.create(MJAIAgentSessionEntityServer.prototype) as MJAIAgentSessionEntityServer;
            const hist: BaseEntityResult[] = [];
            Object.defineProperties(ent, {
                ID: { value: '99999999-9999-4999-8999-999999999988', writable: true, configurable: true },
                IsSaved: { value: false, writable: true, configurable: true },
                UserID: { value: userId, writable: true, configurable: true },
                ConversationID: { value: convId, writable: true, configurable: true },
                LastSessionID: { value: lastSessionId, writable: true, configurable: true },
                ContextCurrentUser: { value: actor, writable: true, configurable: true },
                ProviderToUse: { value: provider, configurable: true },
                GetFieldByName: { value: () => ({ Dirty: true, OldValue: null }), configurable: true },
                RegisterResultHistoryEntry: { value: (r: BaseEntityResult) => hist.push(r), configurable: true },
            });
            return { ent, hist };
        };

        // 1. User B spoofing UserID = USER_A_ID or null -> REJECTED!
        expect(await makeSession(userB, USER_A_ID, CONV_B_ID).ent.Save()).toBe(false);
        expect(await makeSession(userB, null, CONV_B_ID).ent.Save()).toBe(false);

        // 2. Conversation with UserID == null -> REJECTED (fail closed)!
        expect(await makeSession(userB, USER_B_ID, CONV_NULL).ent.Save()).toBe(false);

        // 3. Anonymous Guest B attempting to attach Anonymous Guest A's conversation or session -> REJECTED!
        expect(await makeSession(guestB, ANONYMOUS_USER_ID, CONV_ANON_A).ent.Save()).toBe(false);
        expect(await makeSession(guestB, ANONYMOUS_USER_ID, CONV_ANON_B, SESS_ANON_A).ent.Save()).toBe(false);
        expect(await makeSession(unscopedGuest, ANONYMOUS_USER_ID, CONV_ANON_A).ent.Save()).toBe(false);
        expect(superSave).not.toHaveBeenCalled();

        // 4. Anonymous Guest A linking own scoped conversation & session -> ALLOWED!
        expect(await makeSession(guestA, ANONYMOUS_USER_ID, CONV_ANON_A, SESS_ANON_A).ent.Save()).toBe(true);
        expect(superSave).toHaveBeenCalledTimes(1);
    });

    it('MJAIAgentSessionBridgeEntityServer isolates anonymous guests by bridged conversation ExternalID/VisitorKey', async () => {
        const systemUser = makeUser(SYSTEM_ID, 'Owner');
        const guestA = makeAnonymousUser('scope-a', 'vk-a');
        const guestB = makeAnonymousUser('scope-b', 'vk-b');
        const unscopedGuest = makeAnonymousUser();
        setupSystemUser(systemUser);

        const CONV_ANON_A = '88888888-8888-4888-8888-888888888861';
        const CONV_ANON_B = '88888888-8888-4888-8888-888888888862';

        const provider = {
            ProviderType: 'Database',
            RunViews: vi.fn(async (paramsList: RunViewParams[]) =>
                paramsList.map((params) => {
                    const filter = String(params.ExtraFilter ?? '');
                    if (params.EntityName === 'MJ: AI Agent Sessions') {
                        const rows: Array<{ ID: string; UserID: string; ConversationID: string }> = [];
                        if (filter.includes(SESS_A_ID)) rows.push({ ID: SESS_A_ID, UserID: ANONYMOUS_USER_ID, ConversationID: CONV_ANON_A });
                        if (filter.includes(SESS_B_ID)) rows.push({ ID: SESS_B_ID, UserID: ANONYMOUS_USER_ID, ConversationID: CONV_ANON_B });
                        return { Success: true, Results: rows };
                    }
                    if (params.EntityName === 'MJ: Conversations') {
                        const rows: Array<{ ID: string; UserID: string; ExternalID: string; VisitorKey: string }> = [];
                        if (filter.includes(CONV_ANON_A)) rows.push({ ID: CONV_ANON_A, UserID: ANONYMOUS_USER_ID, ExternalID: 'scope-a', VisitorKey: 'vk-a' });
                        if (filter.includes(CONV_ANON_B)) rows.push({ ID: CONV_ANON_B, UserID: ANONYMOUS_USER_ID, ExternalID: 'scope-b', VisitorKey: 'vk-b' });
                        return { Success: true, Results: rows };
                    }
                    return { Success: true, Results: [] };
                })
            ),
        } as unknown as IMetadataProvider;

        const bridgeRows = [
            { ID: 'br-anon-a', AgentSessionID: SESS_A_ID },
            { ID: 'br-anon-b', AgentSessionID: SESS_B_ID },
        ];

        // Guest B only sees Guest B's bridge, NOT Guest A's despite shared ANONYMOUS_USER_ID!
        const guestBDecisions = await EvaluateAIAgentSessionBridgeRows(bridgeRows, { EntityName: 'MJ: AI Agent Session Bridges' }, guestB, provider);
        expect(guestBDecisions.map((d) => d.Action)).toEqual(['Drop', 'Keep']);

        // Guest A only sees Guest A's bridge!
        const guestADecisions = await EvaluateAIAgentSessionBridgeRows(bridgeRows, { EntityName: 'MJ: AI Agent Session Bridges' }, guestA, provider);
        expect(guestADecisions.map((d) => d.Action)).toEqual(['Keep', 'Drop']);

        // Unscoped anonymous guest sees NOTHING!
        const unscopedDecisions = await EvaluateAIAgentSessionBridgeRows(bridgeRows, { EntityName: 'MJ: AI Agent Session Bridges' }, unscopedGuest, provider);
        expect(unscopedDecisions.map((d) => d.Action)).toEqual(['Drop', 'Drop']);
    });

    it('MJUserRoutineEntityServer & MJUserRoutineRecipientEntityServer fail closed on null user and block tx variables in sync Validate()', () => {
        const userB = makeUser(USER_B_ID, 'User');
        vi.spyOn(MJUserRoutineEntity.prototype, 'Validate').mockReturnValue({ Success: true, Errors: [] });
        vi.spyOn(MJUserRoutineRecipientEntity.prototype, 'Validate').mockReturnValue({ Success: true, Errors: [] });

        // 1. MJUserRoutineEntityServer: null ContextCurrentUser fails closed in Validate()
        const routineNullUser = Object.create(MJUserRoutineEntityServer.prototype) as MJUserRoutineEntityServer;
        Object.defineProperties(routineNullUser, {
            IsSaved: { value: false, configurable: true },
            UserID: { value: USER_A_ID, configurable: true },
            ScheduleMode: { value: 'OneShot', configurable: true },
            CronExpression: { value: null, configurable: true },
            TargetType: { value: 'Agent', configurable: true },
            TargetID: { value: AGENT_ROOT_ID, configurable: true },
            ContextCurrentUser: { value: null, configurable: true },
            GetFieldByName: { value: () => ({ Dirty: false, OldValue: null }), configurable: true },
        });
        expect(routineNullUser.Validate().Success).toBe(false);

        // 2. MJUserRoutineEntityServer: transaction variable targeting UserID / TargetID blocked in sync Validate()
        for (const fieldName of ['ID', 'UserID', 'TargetType', 'TargetID']) {
            const routineTx = Object.create(MJUserRoutineEntityServer.prototype) as MJUserRoutineEntityServer;
            Object.defineProperties(routineTx, {
                IsSaved: { value: false, configurable: true },
                UserID: { value: USER_B_ID, configurable: true },
                ScheduleMode: { value: 'OneShot', configurable: true },
                CronExpression: { value: null, configurable: true },
                TargetType: { value: 'Agent', configurable: true },
                TargetID: { value: AGENT_ROOT_ID, configurable: true },
                ContextCurrentUser: { value: userB, configurable: true },
                TransactionGroup: {
                    value: { Variables: [{ EntityObject: routineTx, Type: 'Use', FieldName: fieldName }] },
                    configurable: true,
                },
                GetFieldByName: { value: () => ({ Dirty: false, OldValue: USER_B_ID }), configurable: true },
            });
            expect(routineTx.Validate().Success).toBe(false);
        }

        // 3. MJUserRoutineRecipientEntityServer: null user on Database provider + tx vars in sync Validate()
        const recipNullUser = Object.create(MJUserRoutineRecipientEntityServer.prototype) as MJUserRoutineRecipientEntityServer;
        Object.defineProperties(recipNullUser, {
            IsSaved: { value: false, configurable: true },
            RoutineID: { value: ROUTINE_B_ID, configurable: true },
            UserID: { value: USER_B_ID, configurable: true },
            Email: { value: null, configurable: true },
            ContextCurrentUser: { value: null, configurable: true },
            ProviderToUse: { value: { ProviderType: 'Database' }, configurable: true },
            GetFieldByName: { value: () => null, configurable: true },
        });
        expect(recipNullUser.Validate().Success).toBe(false);

        for (const fieldName of ['ID', 'RoutineID', 'UserID', 'Email']) {
            const recipTx = Object.create(MJUserRoutineRecipientEntityServer.prototype) as MJUserRoutineRecipientEntityServer;
            Object.defineProperties(recipTx, {
                IsSaved: { value: false, configurable: true },
                RoutineID: { value: ROUTINE_B_ID, configurable: true },
                UserID: { value: USER_B_ID, configurable: true },
                Email: { value: null, configurable: true },
                ContextCurrentUser: { value: userB, configurable: true },
                ProviderToUse: { value: { ProviderType: 'Database' }, configurable: true },
                TransactionGroup: {
                    value: { Variables: [{ EntityObject: recipTx, Type: 'Use', FieldName: fieldName }] },
                    configurable: true,
                },
                GetFieldByName: { value: () => null, configurable: true },
            });
            expect(recipTx.Validate().Success).toBe(false);
        }
    });
});

describe('P1-8: ProjectRecordLinkPreRunViewHook blocks blind filter/sort/search/count oracles & session-restricted Owners', () => {
    it('pushes 1 = 0 when ExtraFilter, OrderBy, or UserSearchString probes DisplayLabel/Notes and does not exempt restricted Owners', async () => {
        const userB = makeUser(USER_B_ID, 'User', [{ id: ROLE_UI_ID, name: 'UI' }]);
        const ownerUser = makeUser(OWNER_ID, 'Owner', [{ id: ROLE_UI_ID, name: 'UI' }]);
        const restrictedOwner = makeUser(OWNER_ID, 'Owner', [{ id: ROLE_UI_ID, name: 'UI' }]);
        restrictedOwner.APIKeyRowFilters = [
            { EntityID: ENT_PUBLIC_ID, PermissionType: EntityPermissionType.Read, FilterID: '44444444-4444-4444-8444-444444444499' },
        ];

        expect(IsProjectRecordLinkReadExemptUser(ownerUser)).toBe(true);
        expect(IsProjectRecordLinkReadExemptUser(restrictedOwner)).toBe(false);
        expect(IsProjectRecordLinkReadExemptUser(userB)).toBe(false);

        // Safe query on ProjectID + SortOrder is NOT blocked
        const safeParams: RunViewParams = {
            EntityName: 'MJ: Project Record Links',
            ExtraFilter: `ProjectID = '${PROJ_B_ID}'`,
            OrderBy: 'IsPinned DESC, SortOrder ASC',
            ResultType: 'simple',
        };
        expect(DoesProjectRecordLinkQueryProbeMaskedColumns(safeParams)).toBe(false);
        const safePre = await ProjectRecordLinkPreRunViewHook(safeParams, userB);
        expect(GetServerSecurityPredicates(safePre)).toEqual([]);

        // Blind oracles via ExtraFilter, OrderBy, UserSearchString, and count_only -> BLOCKED with 1 = 0
        const probes: RunViewParams[] = [
            { EntityName: 'MJ: Project Record Links', ExtraFilter: "DisplayLabel LIKE 'M&A%'", ResultType: 'count_only' },
            { EntityName: 'MJ: Project Record Links', ExtraFilter: "[Notes] LIKE '%confidential%'", ResultType: 'simple' },
            { EntityName: 'MJ: Project Record Links', OrderBy: 'DisplayLabel ASC', ResultType: 'simple' },
            { EntityName: 'MJ: Project Record Links', UserSearchString: 'Secret Deal', ResultType: 'simple' },
        ];
        for (const probe of probes) {
            expect(DoesProjectRecordLinkQueryProbeMaskedColumns(probe)).toBe(true);
            const preUser = await ProjectRecordLinkPreRunViewHook(probe, userB);
            expect(GetServerSecurityPredicates(preUser)).toContain('1 = 0');

            // Restricted Owner is ALSO blocked!
            const preRestrictedOwner = await ProjectRecordLinkPreRunViewHook(probe, restrictedOwner);
            expect(GetServerSecurityPredicates(preRestrictedOwner)).toContain('1 = 0');

            // Defense in depth in PostRunView returns 0 rows / 0 count
            const post = await ProjectRecordLinkPostRunViewHook(
                probe,
                { Success: true, Results: [{ ID: 'l1', DisplayLabel: 'M&A' }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 1, ErrorMessage: '', UserViewRunID: '' },
                userB
            );
            expect(post.Results).toEqual([]);
            expect(post.TotalRowCount).toBe(0);

            // Unrestricted Owner is allowed
            const preOwner = await ProjectRecordLinkPreRunViewHook(probe, ownerUser);
            expect(GetServerSecurityPredicates(preOwner)).toEqual([]);
        }
    });

    it('P1-6: invokes both PreRunView blind-oracle guard and PostRunView masking hook for ViewID-only, ViewName-only, and ViewEntity.EntityID-only RunView calls', async () => {
        const userB = makeUser(USER_B_ID, 'User', [{ id: ROLE_UI_ID, name: 'UI' }]);
        const ownerUser = makeUser(OWNER_ID, 'Owner', [{ id: ROLE_UI_ID, name: 'UI' }]);

        const ENT_PROJ_LINKS_ID = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd9';
        const ENT_CONTACTS_ID = 'dddddddd-dddd-4ddd-8ddd-ddddddddddda';
        const VIEW_PROJ_LINKS_ID = 'ffffffff-ffff-4fff-8fff-fffffffffff1';
        const VIEW_CONTACTS_ID = 'ffffffff-ffff-4fff-8fff-fffffffffff2';

        const projLinksEntity = new EntityInfo({
            ID: ENT_PROJ_LINKS_ID,
            Name: 'MJ: Project Record Links',
            BaseTable: 'ProjectRecordLink',
            BaseView: 'vwProjectRecordLinks',
            Fields: [new EntityFieldInfo({ ID: 'f-pl-id', EntityID: ENT_PROJ_LINKS_ID, Name: 'ID', IsPrimaryKey: true, Sequence: 1 })],
        });
        const contactsEntity = new EntityInfo({
            ID: ENT_CONTACTS_ID,
            Name: 'Contacts',
            BaseTable: 'Contact',
            BaseView: 'vwContacts',
            Fields: [new EntityFieldInfo({ ID: 'f-c-id', EntityID: ENT_CONTACTS_ID, Name: 'ID', IsPrimaryKey: true, Sequence: 1 })],
        });
        const entities = [projLinksEntity, contactsEntity];

        const provider = {
            ProviderType: 'Database',
            Entities: entities,
            EntityByID: (id: string) => entities.find((e) => UUIDsEqual(e.ID, id)),
            EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
            RunView: vi.fn(async (params: RunViewParams) => {
                if (params.EntityName === 'MJ: User Views') {
                    const filter = String(params.ExtraFilter ?? '');
                    if (filter.includes(VIEW_PROJ_LINKS_ID) || filter.includes('All Project Record Links')) {
                        return { Success: true, Results: [{ ID: VIEW_PROJ_LINKS_ID, Entity: 'MJ: Project Record Links' }] };
                    }
                    if (filter.includes(VIEW_CONTACTS_ID) || filter.includes('All Contacts')) {
                        return { Success: true, Results: [{ ID: VIEW_CONTACTS_ID, Entity: 'Contacts' }] };
                    }
                    return { Success: true, Results: [] };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as IMetadataProvider;

        const viewOnlyProbes: RunViewParams[] = [
            { ViewID: VIEW_PROJ_LINKS_ID, ResultType: 'simple' },
            { ViewName: 'All Project Record Links', ResultType: 'simple' },
            { ViewEntity: { EntityID: ENT_PROJ_LINKS_ID } as RunViewParams['ViewEntity'], ResultType: 'simple' },
        ];

        for (const probe of viewOnlyProbes) {
            // PreRunView must resolve MJ: Project Record Links and attach 1 = 0
            const pre = await ProjectRecordLinkPreRunViewHook(probe, userB, provider);
            expect(GetServerSecurityPredicates(pre)).toContain('1 = 0');

            // PostRunView must resolve MJ: Project Record Links and empty unmasked rows
            const post = await ProjectRecordLinkPostRunViewHook(
                probe,
                {
                    Success: true,
                    Results: [
                        {
                            ID: 'l-leak',
                            EntityID: ENT_PUBLIC_ID,
                            RecordID: REC_HIDDEN_ID,
                            DisplayLabel: 'Secret M&A Deal',
                            Notes: 'Board eyes only',
                        },
                    ],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 1,
                    ErrorMessage: '',
                    UserViewRunID: '',
                },
                userB,
                provider
            );
            expect(post.Results).toEqual([]);
            expect(post.RowCount).toBe(0);
            expect(post.TotalRowCount).toBe(0);

            // Unrestricted Owner remains exempt
            const preOwner = await ProjectRecordLinkPreRunViewHook(probe, ownerUser, provider);
            expect(GetServerSecurityPredicates(preOwner)).toEqual([]);
        }

        // Unrelated ViewID (Contacts) is NOT blocked by ProjectRecordLink hooks
        const unrelatedProbe: RunViewParams = { ViewID: VIEW_CONTACTS_ID, ResultType: 'simple' };
        const unrelatedPre = await ProjectRecordLinkPreRunViewHook(unrelatedProbe, userB, provider);
        expect(GetServerSecurityPredicates(unrelatedPre)).toEqual([]);
        const unrelatedPost = await ProjectRecordLinkPostRunViewHook(
            unrelatedProbe,
            {
                Success: true,
                Results: [{ ID: 'c-1', Name: 'Jane' }],
                RowCount: 1,
                TotalRowCount: 1,
                ExecutionTime: 1,
                ErrorMessage: '',
                UserViewRunID: '',
            },
            userB,
            provider
        );
        expect(unrelatedPost.Results).toEqual([{ ID: 'c-1', Name: 'Jane' }]);

        // Mismatched EntityName vs ViewID fails closed by throwing
        await expect(
            ProjectRecordLinkPreRunViewHook(
                { EntityName: 'Contacts', ViewID: VIEW_PROJ_LINKS_ID, ResultType: 'simple' },
                userB,
                provider
            )
        ).rejects.toThrow(/does not match view entity/i);
    });
});

describe('P2-8: Version-level CanReadArtifactVersion & MJConversationDetailAttachmentEntityServer ArtifactVersionID check', () => {
    it('blocks delegated version-level denials on both MJConversationDetailArtifactEntityServer and MJConversationDetailAttachmentEntityServer', async () => {
        const systemUser = makeUser(SYSTEM_ID, 'Owner');
        const userB = makeUser(USER_B_ID, 'User');
        setupSystemUser(systemUser);
        const detailArtSuperSave = vi.spyOn(MJConversationDetailArtifactEntity.prototype, 'Save').mockResolvedValue(true);
        const attachSuperSave = vi.spyOn(MJConversationDetailAttachmentEntity.prototype, 'Save').mockResolvedValue(true);

        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
            ArtifactID: ARTIFACT_B_ID,
            CanRead: true,
            CanEdit: false,
            CanDelete: false,
            CanShare: false,
            Source: 'Delegate',
            Reason: 'Delegate',
        });
        vi.spyOn(ArtifactPermissionEngine.Instance, 'CanReadArtifactVersion').mockImplementation(
            async (_provider, _artId, versionId) => UUIDsEqual(versionId, VERSION_B_ID)
        );

        const provider = {
            ProviderType: 'Database',
            RunView: vi.fn(async (params: RunViewParams) => {
                const filter = String(params.ExtraFilter ?? '');
                if (params.EntityName === 'MJ: Artifact Versions') {
                    if (filter.includes(VERSION_A_ID)) return { Success: true, Results: [{ ID: VERSION_A_ID, ArtifactID: ARTIFACT_B_ID }] };
                    if (filter.includes(VERSION_B_ID)) return { Success: true, Results: [{ ID: VERSION_B_ID, ArtifactID: ARTIFACT_B_ID }] };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as IMetadataProvider;

        // 1. MJConversationDetailArtifactEntityServer rejects VERSION_A_ID when CanReadArtifactVersion returns false
        const detailArtDenied = Object.create(MJConversationDetailArtifactEntityServer.prototype) as MJConversationDetailArtifactEntityServer;
        const dHist: BaseEntityResult[] = [];
        Object.defineProperties(detailArtDenied, {
            ID: { value: '10000000-0000-4000-8000-000000000081', writable: true, configurable: true },
            IsSaved: { value: false, writable: true, configurable: true },
            ConversationDetailID: { value: '10000000-0000-4000-8000-000000000082', writable: true, configurable: true },
            ArtifactVersionID: { value: VERSION_A_ID, writable: true, configurable: true },
            ContextCurrentUser: { value: userB, writable: true, configurable: true },
            ProviderToUse: { value: provider, configurable: true },
            GetFieldByName: { value: () => ({ Dirty: true, OldValue: null }), configurable: true },
            RegisterResultHistoryEntry: { value: (r: BaseEntityResult) => dHist.push(r), configurable: true },
        });
        expect(await detailArtDenied.Save()).toBe(false);
        expect(dHist[0]?.Message).toMatch(/artifact version/i);
        expect(detailArtSuperSave).not.toHaveBeenCalled();

        // 2. MJConversationDetailAttachmentEntityServer rejects client-supplied VERSION_A_ID, allows VERSION_B_ID
        const makeAtt = (versionId: string) => {
            const att = Object.create(MJConversationDetailAttachmentEntityServer.prototype) as MJConversationDetailAttachmentEntityServer;
            const hist: BaseEntityResult[] = [];
            Object.defineProperties(att, {
                _resultHistory: { value: hist, writable: true, configurable: true },
                ResultHistory: { get: () => hist, configurable: true },
                IsSaved: { value: false, writable: true, configurable: true },
                ID: { value: '10000000-0000-4000-8000-000000000083', writable: true, configurable: true },
                ConversationDetailID: { value: '10000000-0000-4000-8000-000000000084', writable: true, configurable: true },
                ArtifactVersionID: { value: versionId, writable: true, configurable: true },
                FileID: { value: null, writable: true, configurable: true },
                ContextCurrentUser: { value: userB, writable: true, configurable: true },
                ProviderToUse: { value: provider, configurable: true },
                GetFieldByName: { value: () => ({ Dirty: true, OldValue: null }), configurable: true },
            });
            return { att, hist };
        };

        const attDenied = makeAtt(VERSION_A_ID);
        expect(await attDenied.att.Save()).toBe(false);
        expect(attDenied.hist[0]?.Message).toMatch(/artifact version/i);
        expect(attachSuperSave).not.toHaveBeenCalled();

        expect(await makeAtt(VERSION_B_ID).att.Save()).toBe(true);
        expect(attachSuperSave).toHaveBeenCalledTimes(1);
    });
});
