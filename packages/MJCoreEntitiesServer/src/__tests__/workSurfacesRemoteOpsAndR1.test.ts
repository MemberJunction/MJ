import { afterEach, describe, expect, it, vi } from 'vitest';
import { type IMetadataProvider, RunView, type UserInfo } from '@memberjunction/core';
import {
    ERR_ADMIN_CANNOT_MODIFY_USER_PRIVACY_SCOPE,
    ERR_ADMIN_CANNOT_PRESELECT_CHANNELS,
    ERR_PREFERENCE_DELETE_DENIED,
    ERR_USER_OPTED_OUT_STICKY,
    ERR_USER_OPTED_OUT_STICKY_DELETE,
    OBSERVED_WORK_ACTIVITY_SOURCE_TYPE_ID,
    USER_CONNECTED_ACCOUNT_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
    USER_WORK_SURFACE_PREFERENCE_ENTITY_ID,
    USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
    WORK_ACTIVITY_ENTITY_NAME,
    WORK_SURFACE_ADMIN_OPT_IN_AUDIT_LOG_TYPE_ID,
    WORK_SURFACE_TYPE_ENTITY_NAME,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { RegisterConnectedAccountProviderRevoker } from '../custom/MJUserConnectedAccountEntityServer.server';
import {
    MJUserWorkSurfacePreferenceEntityServer,
    PurgeWorkSurfacesForConnectedAccount,
    ValidateUserWorkSurfacePreferenceClientMutation,
} from '../custom/MJUserWorkSurfacePreferenceEntityServer.server';
import {
    WorkSurfaceAdminSetOptInServerOperation,
    WorkSurfaceDisconnectConnectedAccountServerOperation,
    WorkSurfaceDisconnectPreferenceServerOperation,
} from '../custom/workSurfaceRemoteOperations';

const SYSTEM_USER_ID = '11111111-1111-4111-8111-111111111111';
const ALICE_ID = '22222222-2222-4222-8222-222222222222';
const BOB_ID = '33333333-3333-4333-8333-333333333333';
const ADMIN_ID = '44444444-4444-4444-8444-444444444444';
const SURFACE_TYPE_ID = 'C4100001-8A2B-4E91-9D31-000000000001';

function makeUser(id: string, type: UserInfo['Type']): UserInfo {
    return {
        ID: id,
        Email: `${id.slice(0, 4)}@company.com`,
        Name: id.slice(0, 6),
        Type: type,
        IsActive: true,
        UserRoles: [],
    } as UserInfo;
}

function makePrefEntityInstance(props: Record<string, unknown>): MJUserWorkSurfacePreferenceEntityServer &
    Record<string, unknown> {
    const entity = Object.create(
        MJUserWorkSurfacePreferenceEntityServer.prototype
    ) as MJUserWorkSurfacePreferenceEntityServer & Record<string, unknown>;
    for (const [k, v] of Object.entries(props)) {
        Object.defineProperty(entity, k, {
            value: v,
            writable: true,
            configurable: true,
            enumerable: true,
        });
    }
    return entity;
}

describe('Work Surfaces Remote Operations, B3 Opt-Out Survival & SF1/SF2 Guards', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('B2 & SF1: exercises all 5 R1 conditions and disconnect through WorkSurface Remote Operations', async () => {
        const sysUser = makeUser(SYSTEM_USER_ID, 'Owner');
        const adminUser = makeUser(ADMIN_ID, 'Owner');
        const aliceUser = makeUser(ALICE_ID, 'User');
        const bobUser = makeUser(BOB_ID, 'User');
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(sysUser);

        const savedAuditLogs: Array<Record<string, unknown>> = [];
        const storedPref: Record<string, unknown> = {
            ID: 'pref-ro-1',
            UserID: ALICE_ID,
            WorkSurfaceTypeID: SURFACE_TYPE_ID,
            UserConnectedAccountID: null,
            IsEnabled: false,
            IncludeDirectMessages: false,
            DailyCostCapUSD: 1.0,
            ExclusionsJSON: null,
            SelectedChannelsJSON: null,
            SubscriptionID: null,
            SyncCursor: null,
            AdminOptedInByUserID: null,
            AdminOptedInAt: null,
            UserOptedOutAt: null,
            Load: vi.fn(async () => true),
            Save: vi.fn(async () => true),
        };
        let prefExists = false;

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (params: { EntityName: string; ResultType?: string }) => {
                if (params.EntityName === USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME) {
                    return { Success: true, Results: prefExists ? [storedPref] : [] };
                }
                if (params.ResultType === 'count_only') {
                    return { Success: true, TotalRowCount: 0, Results: [] };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);

        const mockProvider = {
            ProviderType: 'Database',
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === WORK_SURFACE_TYPE_ENTITY_NAME) {
                    return {
                        ID: SURFACE_TYPE_ID,
                        Name: 'Microsoft 365 Mail',
                        IsActive: true,
                        IsEnabledForOrg: true,
                        ConnectedAccountProvider: null,
                        DefaultDailyCostCapUSD: 1.0,
                        Load: vi.fn(async () => true),
                    };
                }
                if (entityName === 'MJ: Audit Logs') {
                    const audit: Record<string, unknown> = {
                        ID: 'audit-ro-1',
                        NewRecord: vi.fn(),
                        Save: vi.fn(async () => {
                            savedAuditLogs.push({ ...audit });
                            return true;
                        }),
                    };
                    return audit;
                }
                return storedPref;
            }),
        } as unknown as IMetadataProvider;

        const adminOp = new WorkSurfaceAdminSetOptInServerOperation();
        const disconnectOp = new WorkSurfaceDisconnectPreferenceServerOperation();

        // 1. Non-admin caller (Bob) is refused at Remote Operation Authorize()
        const nonAdminRes = await adminOp.ExecuteServer(
            { TargetUserID: ALICE_ID, WorkSurfaceTypeID: SURFACE_TYPE_ID, IsEnabled: true },
            { provider: mockProvider, user: bobUser, emitProgress: () => undefined }
        );
        expect(nonAdminRes.Success).toBe(false);
        expect(nonAdminRes.ResultCode).toBe('FORBIDDEN');

        // 2. SF1: Admin cannot pre-select channels when creating another user's preference row
        const preselectRes = await adminOp.ExecuteServer(
            {
                TargetUserID: ALICE_ID,
                WorkSurfaceTypeID: SURFACE_TYPE_ID,
                IsEnabled: true,
                SelectedChannelsJSON: JSON.stringify([{ id: 'C_ENG', name: 'eng' }]),
            },
            { provider: mockProvider, user: adminUser, emitProgress: () => undefined }
        );
        expect(preselectRes.Success).toBe(true);
        expect(preselectRes.Output?.Success).toBe(false);
        expect(preselectRes.Output?.ErrorCode).toBe(ERR_ADMIN_CANNOT_PRESELECT_CHANNELS);

        // 3. R1 #1 & #3: Admin opt-in succeeds with empty SelectedChannelsJSON, stamps WHO/WHEN, writes durable audit log
        const optInRes = await adminOp.ExecuteServer(
            { TargetUserID: ALICE_ID, WorkSurfaceTypeID: SURFACE_TYPE_ID, IsEnabled: true },
            { provider: mockProvider, user: adminUser, emitProgress: () => undefined }
        );
        expect(optInRes.Success).toBe(true);
        expect(optInRes.Output?.Success).toBe(true);
        expect(optInRes.Output?.AuditLogID).toBe('audit-ro-1');
        expect(storedPref.AdminOptedInByUserID).toBe(ADMIN_ID);
        expect(storedPref.AdminOptedInAt).toBeInstanceOf(Date);
        expect(savedAuditLogs).toHaveLength(1);
        expect(savedAuditLogs[0]?.AuditLogTypeID).toBe(WORK_SURFACE_ADMIN_OPT_IN_AUDIT_LOG_TYPE_ID);
        expect(savedAuditLogs[0]?.EntityID).toBe(USER_WORK_SURFACE_PREFERENCE_ENTITY_ID);
        prefExists = true;

        // 4. SF2 anti-oracle: non-self admin cannot supply ExclusionsJSON or SelectedChannelsJSON on an
        // existing row — identical error code regardless of whether the guess matches Alice's private data!
        storedPref.ExclusionsJSON = JSON.stringify({ senders: ['therapist@clinic.org'] });
        storedPref.SelectedChannelsJSON = JSON.stringify([{ id: 'C_SECRET', name: 'secret' }]);
        const matchingGuessRes = await adminOp.ExecuteServer(
            {
                TargetUserID: ALICE_ID,
                WorkSurfaceTypeID: SURFACE_TYPE_ID,
                ExclusionsJSON: JSON.stringify({ senders: ['therapist@clinic.org'] }),
            },
            { provider: mockProvider, user: adminUser, emitProgress: () => undefined }
        );
        const nonMatchingGuessRes = await adminOp.ExecuteServer(
            {
                TargetUserID: ALICE_ID,
                WorkSurfaceTypeID: SURFACE_TYPE_ID,
                ExclusionsJSON: JSON.stringify({ senders: ['nobody@example.com'] }),
            },
            { provider: mockProvider, user: adminUser, emitProgress: () => undefined }
        );
        const channelProbeRes = await adminOp.ExecuteServer(
            {
                TargetUserID: ALICE_ID,
                WorkSurfaceTypeID: SURFACE_TYPE_ID,
                SelectedChannelsJSON: JSON.stringify([{ id: 'C_SECRET', name: 'secret' }]),
            },
            { provider: mockProvider, user: adminUser, emitProgress: () => undefined }
        );
        expect(matchingGuessRes.Output?.ErrorCode).toBe(ERR_ADMIN_CANNOT_MODIFY_USER_PRIVACY_SCOPE);
        expect(nonMatchingGuessRes.Output?.ErrorCode).toBe(ERR_ADMIN_CANNOT_MODIFY_USER_PRIVACY_SCOPE);
        expect(channelProbeRes.Output?.ErrorCode).toBe(ERR_ADMIN_CANNOT_MODIFY_USER_PRIVACY_SCOPE);
        expect(matchingGuessRes.Output?.ErrorMessage).toBe(nonMatchingGuessRes.Output?.ErrorMessage);

        // 4b. Non-owner (including admin) cannot invoke DisconnectPreference directly (must use AdminSetOptIn)
        const adminDisconnectRefused = await disconnectOp.ExecuteServer(
            { PreferenceID: 'pref-ro-1', DeleteHomeThreadNotes: true },
            { provider: mockProvider, user: adminUser, emitProgress: () => undefined }
        );
        expect(adminDisconnectRefused.Success).toBe(true);
        expect(adminDisconnectRefused.Output?.Success).toBe(false);
        expect(adminDisconnectRefused.Output?.ErrorMessage).toBe(
            'Work surface preference not found or access denied.'
        );

        // 5. Alice disconnects via Remote Operation -> keeps notes by default, stamps UserOptedOutAt, reports RemainingActivities=0
        const aliceDiscRes = await disconnectOp.ExecuteServer(
            { PreferenceID: 'pref-ro-1', DeleteHomeThreadNotes: false },
            { provider: mockProvider, user: aliceUser, emitProgress: () => undefined }
        );
        expect(aliceDiscRes.Success).toBe(true);
        expect(aliceDiscRes.Output?.Success).toBe(true);
        expect(aliceDiscRes.Output?.RemainingActivities).toBe(0);
        expect(storedPref.IsEnabled).toBe(false);
        expect(storedPref.UserOptedOutAt).toBeInstanceOf(Date);

        // 6. R1 #2: Admin attempting to re-enable over Alice's opt-out is refused with ERR_USER_OPTED_OUT_STICKY
        const reEnableRes = await adminOp.ExecuteServer(
            { TargetUserID: ALICE_ID, WorkSurfaceTypeID: SURFACE_TYPE_ID, IsEnabled: true },
            { provider: mockProvider, user: adminUser, emitProgress: () => undefined }
        );
        expect(reEnableRes.Success).toBe(true);
        expect(reEnableRes.Output?.Success).toBe(false);
        expect(reEnableRes.Output?.ErrorCode).toBe(ERR_USER_OPTED_OUT_STICKY);

        // 7. DisconnectConnectedAccount Remote Operation rejects non-owner caller
        const acctOp = new WorkSurfaceDisconnectConnectedAccountServerOperation();
        const acctMockProvider = {
            GetEntityObject: vi.fn(async () => ({
                ID: 'acct-1',
                UserID: ALICE_ID,
                Status: 'Connected',
                Load: vi.fn(async () => true),
                Save: vi.fn(async () => true),
            })),
        } as unknown as IMetadataProvider;
        const bobAcctDisc = await acctOp.ExecuteServer(
            { ConnectedAccountID: 'acct-1' },
            { provider: acctMockProvider, user: bobUser, emitProgress: () => undefined }
        );
        expect(bobAcctDisc.Success).toBe(true);
        expect(bobAcctDisc.Output?.Success).toBe(false);
        expect(bobAcctDisc.Output?.ErrorMessage).toBe('Connected account not found or access denied.');
    });

    it('B3: sticky user opt-out survives deletion (admin delete refused, owner delete refused while UserOptedOutAt is set, allowed when null)', async () => {
        const sysUser = makeUser(SYSTEM_USER_ID, 'Owner');
        const adminUser = makeUser(ADMIN_ID, 'Owner');
        const aliceUser = makeUser(ALICE_ID, 'User');
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(sysUser);
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (params: { ResultType?: string }) =>
                params.ResultType === 'count_only'
                    ? { Success: true, TotalRowCount: 0, Results: [] }
                    : { Success: true, Results: [] }
            ),
        } as unknown as RunView);
        const baseDeleteSpy = vi
            .spyOn(Object.getPrototypeOf(MJUserWorkSurfacePreferenceEntityServer.prototype), 'Delete')
            .mockResolvedValue(true);

        const dbProvider = { ProviderType: 'Database' } as unknown as IMetadataProvider;

        // 1. Admin (Owner) attempting to delete Alice's preference row -> REFUSED with ERR_PREFERENCE_DELETE_DENIED
        const adminRecorded: Array<{ Message?: string }> = [];
        const adminTarget = makePrefEntityInstance({
            ID: 'pref-b3-1',
            IsSaved: true,
            UserID: ALICE_ID,
            WorkSurfaceTypeID: SURFACE_TYPE_ID,
            SubscriptionID: null,
            UserOptedOutAt: new Date('2026-12-06T12:00:00Z'),
            ContextCurrentUser: adminUser,
            ProviderToUse: dbProvider,
            RegisterResultHistoryEntry: (r: { Message?: string }) => adminRecorded.push(r),
        });
        expect(await adminTarget.Delete()).toBe(false);
        expect(adminRecorded[0]?.Message).toContain(ERR_PREFERENCE_DELETE_DENIED);

        // 2. Owner attempting to delete row while UserOptedOutAt is set -> REFUSED with ERR_USER_OPTED_OUT_STICKY_DELETE
        const ownerOptedOutRecorded: Array<{ Message?: string }> = [];
        const ownerOptedOut = makePrefEntityInstance({
            ID: 'pref-b3-2',
            IsSaved: true,
            UserID: ALICE_ID,
            WorkSurfaceTypeID: SURFACE_TYPE_ID,
            SubscriptionID: null,
            UserOptedOutAt: new Date('2026-12-06T12:00:00Z'),
            ContextCurrentUser: aliceUser,
            ProviderToUse: dbProvider,
            RegisterResultHistoryEntry: (r: { Message?: string }) => ownerOptedOutRecorded.push(r),
        });
        expect(await ownerOptedOut.Delete()).toBe(false);
        expect(ownerOptedOutRecorded[0]?.Message).toContain(ERR_USER_OPTED_OUT_STICKY_DELETE);
        expect(baseDeleteSpy).not.toHaveBeenCalled();

        // 3. Positive control: Owner deleting a preference with NO sticky opt-out (UserOptedOutAt = null) succeeds
        const ownerNotOptedOut = makePrefEntityInstance({
            ID: 'pref-b3-3',
            IsSaved: true,
            UserID: ALICE_ID,
            WorkSurfaceTypeID: SURFACE_TYPE_ID,
            SubscriptionID: null,
            UserOptedOutAt: null,
            ContextCurrentUser: aliceUser,
            ProviderToUse: dbProvider,
            RegisterResultHistoryEntry: vi.fn(),
        });
        expect(await ownerNotOptedOut.Delete()).toBe(true);
        expect(baseDeleteSpy).toHaveBeenCalledTimes(1);
    });

    it('B3: system-initiated account disconnect disables preference WITHOUT stamping UserOptedOutAt, while owner disconnect DOES stamp it', async () => {
        const sysUser = makeUser(SYSTEM_USER_ID, 'Owner');
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(sysUser);

        const makeMockPref = () => ({
            ID: 'pref-acct-1',
            UserID: ALICE_ID,
            WorkSurfaceTypeID: SURFACE_TYPE_ID,
            UserConnectedAccountID: 'acct-1',
            IsEnabled: true,
            IncludeDirectMessages: true,
            SubscriptionID: null,
            SyncCursor: 'cur-1',
            AdminOptedInByUserID: ADMIN_ID,
            AdminOptedInAt: new Date(),
            UserOptedOutAt: null as Date | null,
            Save: vi.fn(async () => true),
        });

        const sysPref = makeMockPref();
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (params: { EntityName: string; ResultType?: string }) => {
                if (params.EntityName === USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME) {
                    return { Success: true, Results: [sysPref] };
                }
                if (params.ResultType === 'count_only') {
                    return { Success: true, TotalRowCount: 0, Results: [] };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);

        const provider = {} as IMetadataProvider;
        // System-initiated disconnect (MarkUserOptedOut omitted / false): MUST NOT stamp UserOptedOutAt
        const sysPurged = await PurgeWorkSurfacesForConnectedAccount(provider, 'acct-1', ALICE_ID);
        expect(sysPurged.DisabledPreferences).toBe(1);
        expect(sysPurged.RemainingActivities).toBe(0);
        expect(sysPref.IsEnabled).toBe(false);
        expect(sysPref.UserOptedOutAt).toBeNull();

        // Owner-initiated disconnect (MarkUserOptedOut: true): DOES stamp UserOptedOutAt
        const ownerPref = makeMockPref();
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (params: { EntityName: string; ResultType?: string }) => {
                if (params.EntityName === USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME) {
                    return { Success: true, Results: [ownerPref] };
                }
                if (params.ResultType === 'count_only') {
                    return { Success: true, TotalRowCount: 0, Results: [] };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);
        const ownerPurged = await PurgeWorkSurfacesForConnectedAccount(provider, 'acct-1', ALICE_ID, {
            MarkUserOptedOut: true,
        });
        expect(ownerPurged.DisabledPreferences).toBe(1);
        expect(ownerPref.UserOptedOutAt).toBeInstanceOf(Date);
    });

    it('SF2: MJUserWorkSurfacePreferenceEntityServer.InnerLoad blocks Owner reading another user\'s exclusions while allowing the owner', async () => {
        const sysUser = makeUser(SYSTEM_USER_ID, 'Owner');
        const adminUser = makeUser(ADMIN_ID, 'Owner');
        const aliceUser = makeUser(ALICE_ID, 'User');
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(sysUser);
        vi.spyOn(Object.getPrototypeOf(MJUserWorkSurfacePreferenceEntityServer.prototype), 'InnerLoad')
            .mockResolvedValue(true);

        const newRecordSpy = vi.fn();
        const adminEntity = makePrefEntityInstance({
            UserID: ALICE_ID,
            ExclusionsJSON: JSON.stringify({ senders: ['therapist@clinic.org'] }),
            ContextCurrentUser: adminUser,
            NewRecord: newRecordSpy,
        });
        expect(await adminEntity.InnerLoad({ KeyValuePairs: [] } as never)).toBe(false);
        expect(newRecordSpy).toHaveBeenCalledTimes(1);

        // Positive control: Alice loads her own preference
        const aliceEntity = makePrefEntityInstance({
            UserID: ALICE_ID,
            ExclusionsJSON: JSON.stringify({ senders: ['therapist@clinic.org'] }),
            ContextCurrentUser: aliceUser,
            NewRecord: vi.fn(),
        });
        expect(await aliceEntity.InnerLoad({ KeyValuePairs: [] } as never)).toBe(true);
    });

    it('SF1: ValidateUserWorkSurfacePreferenceClientMutation refuses admin creating row with non-empty SelectedChannelsJSON', () => {
        const refusal = ValidateUserWorkSurfacePreferenceClientMutation({
            isSaved: false,
            isSystemUser: false,
            isAdminUser: true,
            contextUserId: ADMIN_ID,
            preSaveUserId: ALICE_ID,
            currentUserId: ALICE_ID,
            workSurfaceTypeDirty: false,
            isEnabled: true,
            dailyCostCapUSD: 1.0,
            selectedChannelsJSON: JSON.stringify([{ id: 'C_GENERAL', name: 'general' }]),
            serverManagedFieldStates: [],
        });
        expect(refusal).toContain(ERR_ADMIN_CANNOT_PRESELECT_CHANNELS);

        // Positive control: admin creating row with null/empty SelectedChannelsJSON succeeds
        const allowed = ValidateUserWorkSurfacePreferenceClientMutation({
            isSaved: false,
            isSystemUser: false,
            isAdminUser: true,
            contextUserId: ADMIN_ID,
            preSaveUserId: ALICE_ID,
            currentUserId: ALICE_ID,
            workSurfaceTypeDirty: false,
            isEnabled: true,
            dailyCostCapUSD: 1.0,
            selectedChannelsJSON: null,
            serverManagedFieldStates: [],
        });
        expect(allowed).toBeNull();
    });

    it('N2 + R4 + B3: WorkSurface.DisconnectConnectedAccount delegates to DisconnectUserConnectedAccounts, revokes before purge, keeps Home Thread notes by default, and respects owner vs System UserOptedOutAt', async () => {
        const sysUser = makeUser(SYSTEM_USER_ID, 'Owner');
        const aliceUser = makeUser(ALICE_ID, 'User');
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(sysUser);

        const runScenario = async (opts: {
            actor: UserInfo;
            deleteHomeThreadNotes: boolean;
        }) => {
            const callOrder: string[] = [];
            let tokenPurged = false;
            let activityPurged = false;
            let noteDeleted = false;

            const acct = {
                ID: 'acct-n2-1',
                UserID: ALICE_ID,
                TypeID: '48AB30EF-A276-4296-A6CB-2FDE7DADFA85',
                Type: 'Google',
                Status: 'Connected' as string,
                DisconnectedAt: null as Date | null,
                LastError: null as string | null,
                Save: vi.fn(async () => {
                    callOrder.push('account.save');
                    return true;
                }),
            };
            const tokenRow = {
                ID: 'tok-n2-1',
                UserConnectedAccountID: acct.ID,
                EncryptedTokenJSON: JSON.stringify({ access_token: 'ya29.test', refresh_token: '1//refresh' }),
                Delete: vi.fn(async () => {
                    callOrder.push('token.delete');
                    tokenPurged = true;
                    return true;
                }),
            };
            const prefRow = {
                ID: 'pref-n2-1',
                UserID: ALICE_ID,
                WorkSurfaceTypeID: SURFACE_TYPE_ID,
                UserConnectedAccountID: acct.ID as string | null,
                IsEnabled: true,
                IncludeDirectMessages: true,
                SubscriptionID: 'sub-n2-1' as string | null,
                SyncCursor: 'cur-1' as string | null,
                AdminOptedInByUserID: null as string | null,
                AdminOptedInAt: null as Date | null,
                UserOptedOutAt: null as Date | null,
                Save: vi.fn(async () => {
                    callOrder.push('pref.save');
                    return true;
                }),
            };
            const actRow = {
                ID: 'act-n2-1',
                OwnerUserID: ALICE_ID,
                WorkSurfaceTypeID: SURFACE_TYPE_ID,
                UserConnectedAccountID: acct.ID,
                ConversationDetailID: 'detail-n2-1',
                Delete: vi.fn(async () => {
                    callOrder.push('activity.delete');
                    activityPurged = true;
                    return true;
                }),
            };
            const subObj = {
                ID: 'sub-n2-1',
                Load: vi.fn(async () => true),
                Delete: vi.fn(async () => {
                    callOrder.push('subscription.delete');
                    return true;
                }),
            };
            const noteObj = {
                ID: 'detail-n2-1',
                ConversationID: 'conv-n2-1',
                UserID: ALICE_ID,
                SourceTypeID: OBSERVED_WORK_ACTIVITY_SOURCE_TYPE_ID,
                Load: vi.fn(async () => true),
                Delete: vi.fn(async () => {
                    callOrder.push('note.delete');
                    noteDeleted = true;
                    return true;
                }),
            };
            const convObj = {
                ID: 'conv-n2-1',
                UserID: ALICE_ID,
                Load: vi.fn(async () => true),
            };

            RegisterConnectedAccountProviderRevoker(async ({ Provider, Tokens }) => {
                expect(Provider).toBe('Google');
                expect(Tokens).toHaveLength(1);
                callOrder.push('provider.revoke');
            });

            vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
                RunView: vi.fn(async (params: { EntityName: string; ResultType?: string }) => {
                    if (params.EntityName === USER_CONNECTED_ACCOUNT_ENTITY_NAME) {
                        return { Success: true, Results: [acct] };
                    }
                    if (params.EntityName === USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME) {
                        if (params.ResultType === 'count_only') {
                            return { Success: true, TotalRowCount: tokenPurged ? 0 : 1, Results: [] };
                        }
                        return { Success: true, Results: tokenPurged ? [] : [tokenRow] };
                    }
                    if (params.EntityName === USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME) {
                        return { Success: true, Results: [prefRow] };
                    }
                    if (params.EntityName === WORK_ACTIVITY_ENTITY_NAME) {
                        if (params.ResultType === 'count_only') {
                            return { Success: true, TotalRowCount: activityPurged ? 0 : 1, Results: [] };
                        }
                        return { Success: true, Results: activityPurged ? [] : [actRow] };
                    }
                    return { Success: true, TotalRowCount: 0, Results: [] };
                }),
            } as unknown as RunView);

            const provider = {
                ProviderType: 'Database',
                GetEntityObject: vi.fn(async (entityName: string) => {
                    if (entityName === 'MJ: Communication Subscriptions') {
                        return subObj;
                    }
                    if (entityName === 'MJ: Conversation Details') {
                        return noteObj;
                    }
                    if (entityName === 'MJ: Conversations') {
                        return convObj;
                    }
                    throw new Error(`Unexpected entity ${entityName}`);
                }),
            } as unknown as IMetadataProvider;

            try {
                const op = new WorkSurfaceDisconnectConnectedAccountServerOperation();
                const res = await op.ExecuteServer(
                    {
                        ConnectedAccountID: acct.ID,
                        DeleteHomeThreadNotes: opts.deleteHomeThreadNotes,
                    },
                    { provider, user: opts.actor, emitProgress: () => undefined }
                );
                return { res, callOrder, prefRow, acct, noteDeleted };
            } finally {
                RegisterConnectedAccountProviderRevoker(null);
            }
        };

        // 1. Owner disconnect with R4 default (DeleteHomeThreadNotes = false):
        // revokes at provider BEFORE deleting tokens/activities/subscriptions, keeps Home Thread note, stamps UserOptedOutAt
        const r4Default = await runScenario({ actor: aliceUser, deleteHomeThreadNotes: false });
        expect(r4Default.res.Success).toBe(true);
        expect(r4Default.res.Output?.Success).toBe(true);
        expect(r4Default.res.Output?.DisabledPreferences).toBe(1);
        expect(r4Default.res.Output?.DeletedActivities).toBe(1);
        expect(r4Default.res.Output?.RemainingActivities).toBe(0);
        expect(r4Default.res.Output?.SubscriptionsRemoved).toBe(1);
        expect(r4Default.res.Output?.DeletedHomeThreadNotes).toBe(0);
        expect(r4Default.noteDeleted).toBe(false);
        expect(r4Default.prefRow.UserOptedOutAt).toBeInstanceOf(Date);
        expect(r4Default.acct.Status).toBe('Disconnected');
        expect(r4Default.callOrder.indexOf('provider.revoke')).toBe(0);
        expect(r4Default.callOrder.indexOf('provider.revoke')).toBeLessThan(r4Default.callOrder.indexOf('token.delete'));
        expect(r4Default.callOrder.indexOf('token.delete')).toBeLessThan(r4Default.callOrder.indexOf('activity.delete'));
        expect(r4Default.callOrder.indexOf('subscription.delete')).toBeGreaterThan(r4Default.callOrder.indexOf('provider.revoke'));

        // 2. Owner disconnect with explicit DeleteHomeThreadNotes = true: deletes Home Thread note too
        const r4DeleteNotes = await runScenario({ actor: aliceUser, deleteHomeThreadNotes: true });
        expect(r4DeleteNotes.res.Success).toBe(true);
        expect(r4DeleteNotes.res.Output?.DeletedHomeThreadNotes).toBe(1);
        expect(r4DeleteNotes.noteDeleted).toBe(true);

        // 3. B3 System-initiated disconnect: never stamps UserOptedOutAt
        const sysDisconnect = await runScenario({ actor: sysUser, deleteHomeThreadNotes: false });
        expect(sysDisconnect.res.Success).toBe(true);
        expect(sysDisconnect.res.Output?.Success).toBe(true);
        expect(sysDisconnect.prefRow.UserOptedOutAt).toBeNull();
    });
});
