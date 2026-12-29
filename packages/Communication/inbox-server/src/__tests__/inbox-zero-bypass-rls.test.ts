import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    BaseEntity,
    DatabaseProviderBase,
    EntityInfo,
    EntityPermissionInfo,
    EntityPermissionType,
    GetServerSecurityPredicates,
    RunView,
    UserInfo,
    type IMetadataProvider,
    type RunViewParams,
    type RunViewResult,
} from '@memberjunction/core';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EntitySearchProvider } from '@memberjunction/search-engine';
import {
    CanPrincipalReadPrivateInboxRecord,
    EnforceInboxZeroBypassDirectLoad,
    INBOX_ZERO_BYPASS_RLS_ENTITIES,
    InboxZeroBypassPostRunViewHook,
    InboxZeroBypassPreRunViewHook,
    RegisterInboxZeroBypassRlsGuard,
} from '@memberjunction/core-entities-server';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../../../..');

const ALICE_ID = 'AAAAAAAA-1111-4111-8111-000000000001';
const BOB_ID = 'BBBBBBBB-2222-4222-8222-000000000002';
const SYSTEM_ID = '00000000-0000-4000-8000-000000000001';
const ACCT_ALICE_ID = 'AC000001-0000-4000-8000-000000000001';
const ACCT_BOB_ID = 'AC000002-0000-4000-8000-000000000002';
const ACCT_ORG_SHARED_ID = 'AC000003-0000-4000-8000-000000000003';

const UI_ROLE_ID = '11111111-0000-4000-8000-000000000001';
const DEV_ROLE_ID = '11111111-0000-4000-8000-000000000002';
const INT_ROLE_ID = '11111111-0000-4000-8000-000000000003';
const ROGUE_ROLE_ID = '11111111-0000-4000-8000-000000000099';

interface EntityPermSeedRecord {
    fields: {
        EntityID: string;
        RoleID: string;
        CanRead: boolean;
        ReadRLSFilterID?: string | null;
    };
}

interface EntitySeedRecord {
    fields: {
        Name: string;
        AllowUserSearchAPI?: boolean;
    };
    relatedEntities?: {
        'MJ: Entity Fields'?: Array<{
            fields: {
                Name: string;
                IncludeInUserSearchAPI?: boolean;
                IsNameField?: boolean;
            };
        }>;
    };
}

function makeUser(
    provider: IMetadataProvider,
    id: string,
    name: string,
    type: 'User' | 'Owner',
    roles: Array<{ RoleID: string; Role: string }>,
): UserInfo {
    return new UserInfo(provider, {
        ID: id,
        Name: name,
        Email: `${name.toLowerCase().replace(/\s+/g, '.')}@icf-example.org`,
        Type: type,
        IsActive: true,
        UserRoles: roles,
    });
}

describe('Zero-Bypass Inbox RLS + Scoped Universal Search', () => {
    beforeEach(() => {
        RegisterInboxZeroBypassRlsGuard();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('declares strict non-null ReadRLSFilterID on EVERY role for all private Inbox entities in metadata', () => {
        const permRecords = JSON.parse(
            readFileSync(path.join(REPO_ROOT, 'metadata/entity-permissions/.inbox-entity-permissions.json'), 'utf8'),
        ) as EntityPermSeedRecord[];

        const privateTargets = new Set([
            '@lookup:MJ: Entities.Name=MJ: Inbox Messages',
            '@lookup:MJ: Entities.Name=MJ: Inbox Threads',
            '@lookup:MJ: Entities.Name=MJ: Inbox Accounts',
            '@lookup:MJ: Entities.Name=MJ: Inbox Entity Links',
            '@lookup:MJ: Entities.Name=MJ: Inbox Rules',
            '@lookup:MJ: Entities.Name=MJ: Inbox Categories',
            '@lookup:MJ: Entities.Name=MJ: Inbox Governance Policies',
        ]);

        const matched = permRecords.filter((r) => privateTargets.has(r.fields.EntityID));
        const nonSystem = matched.filter((r) => r.fields.RoleID !== '@lookup:MJ: Roles.Name=System');
        expect(nonSystem.length).toBe(privateTargets.size * 3); // UI + Developer + Integration per entity

        for (const rec of nonSystem) {
            expect(
                rec.fields.ReadRLSFilterID,
                `Role ${rec.fields.RoleID} on ${rec.fields.EntityID} MUST bind a non-null ReadRLSFilterID`,
            ).toBeTruthy();
        }
    });

    it('keeps AllowUserSearchAPI = true AND enables IncludeInUserSearchAPI fields on the 4 searchable Inbox entities', () => {
        const entityRecords = JSON.parse(
            readFileSync(path.join(REPO_ROOT, 'metadata/entities/.inbox-entities.json'), 'utf8'),
        ) as EntitySeedRecord[];

        for (const targetName of INBOX_ZERO_BYPASS_RLS_ENTITIES) {
            const record = entityRecords.find((e) => e.fields.Name === targetName);
            expect(record, `Missing entity metadata entry for ${targetName}`).toBeDefined();
            expect(record?.fields.AllowUserSearchAPI).toBe(true);
            const searchFields = (record?.relatedEntities?.['MJ: Entity Fields'] ?? []).filter(
                (f) => f.fields.IncludeInUserSearchAPI === true,
            );
            expect(
                searchFields.length,
                `Expected IncludeInUserSearchAPI fields for ${targetName} so ⌘K Universal Search queries user's own Inbox`,
            ).toBeGreaterThan(0);
        }
    });

    it('proves EntityInfo.UserExemptFromRowLevelSecurity is FALSE for UI, Developer, Integration, and Owner users', () => {
        const msgEntity = new EntityInfo({
            ID: 'ent-msg',
            Name: 'MJ: Inbox Messages',
            BaseTable: 'InboxMessage',
            BaseView: 'vwInboxMessages',
            AllowUserSearchAPI: true,
        });
        const rlsFilterId = 'F1111111-1111-4111-8111-111111111111';
        msgEntity.Permissions.push(
            new EntityPermissionInfo({ EntityID: 'ent-msg', RoleID: UI_ROLE_ID, CanRead: true, ReadRLSFilterID: rlsFilterId }),
            new EntityPermissionInfo({ EntityID: 'ent-msg', RoleID: DEV_ROLE_ID, CanRead: false, ReadRLSFilterID: rlsFilterId }),
            new EntityPermissionInfo({ EntityID: 'ent-msg', RoleID: INT_ROLE_ID, CanRead: false, ReadRLSFilterID: rlsFilterId }),
        );
        const dummyProvider = { Entities: [msgEntity] } as unknown as IMetadataProvider;

        const ownerWithAllRoles = makeUser(dummyProvider, ALICE_ID, 'Alice Owner', 'Owner', [
            { RoleID: UI_ROLE_ID, Role: 'UI' },
            { RoleID: DEV_ROLE_ID, Role: 'Developer' },
            { RoleID: INT_ROLE_ID, Role: 'Integration' },
        ]);
        const devUser = makeUser(dummyProvider, BOB_ID, 'Bob Dev', 'User', [
            { RoleID: DEV_ROLE_ID, Role: 'Developer' },
        ]);

        expect(msgEntity.UserExemptFromRowLevelSecurity(ownerWithAllRoles, EntityPermissionType.Read)).toBe(false);
        expect(msgEntity.UserExemptFromRowLevelSecurity(devUser, EntityPermissionType.Read)).toBe(false);
    });

    it('attaches unbypassable SQL owner predicate in PreRunView even for Owner/Developer/Integration while exempting SystemUser', async () => {
        const accountsEnt = new EntityInfo({
            ID: 'ent-acct',
            Name: 'MJ: Inbox Accounts',
            SchemaName: '__mj',
            BaseTable: 'InboxAccount',
            BaseView: 'vwInboxAccounts',
        });
        const msgsEnt = new EntityInfo({
            ID: 'ent-msg',
            Name: 'MJ: Inbox Messages',
            SchemaName: '__mj',
            BaseTable: 'InboxMessage',
            BaseView: 'vwInboxMessages',
        });

        const fakeDbProvider = Object.create(DatabaseProviderBase.prototype) as DatabaseProviderBase;
        Object.defineProperty(fakeDbProvider, 'Entities', { value: [accountsEnt, msgsEnt], configurable: true });
        fakeDbProvider.EntityByName = (name: string) =>
            [accountsEnt, msgsEnt].find((e) => e.Name.toLowerCase() === name.toLowerCase());
        fakeDbProvider.QuoteIdentifier = (id: string) => `[${id}]`;

        const sysUser = makeUser(fakeDbProvider, SYSTEM_ID, 'System', 'Owner', []);
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(sysUser);

        const aliceOwner = makeUser(fakeDbProvider, ALICE_ID, 'Alice Owner', 'Owner', [
            { RoleID: UI_ROLE_ID, Role: 'UI' },
            { RoleID: DEV_ROLE_ID, Role: 'Developer' },
            { RoleID: INT_ROLE_ID, Role: 'Integration' },
            { RoleID: ROGUE_ROLE_ID, Role: 'RogueUnfilteredRole' },
        ]);

        const baseParams: RunViewParams = { EntityName: 'MJ: Inbox Messages', ExtraFilter: '1=1' };
        const ownerHooked = await InboxZeroBypassPreRunViewHook(baseParams, aliceOwner, fakeDbProvider);
        const ownerPredicates = GetServerSecurityPredicates(ownerHooked).join(' AND ');
        expect(ownerPredicates).toContain(`[OwnerUserID] = '${ALICE_ID}'`);
        expect(ownerPredicates).toContain(`'Org Shared'`);

        // System user bypasses the human-isolation hook for background sync.
        const sysHooked = await InboxZeroBypassPreRunViewHook(baseParams, sysUser, fakeDbProvider);
        expect(sysHooked).toBe(baseParams);
        expect(GetServerSecurityPredicates(sysHooked)).toEqual([]);
    });

    it('blocks cross-user and Org Shared rows in PostRunView even when a rogue role omits RLS or query projects only Fields: ["ID"]', async () => {
        const accountsEnt = new EntityInfo({ ID: 'ent-acct', Name: 'MJ: Inbox Accounts', BaseTable: 'InboxAccount', BaseView: 'vwInboxAccounts' });
        const msgsEnt = new EntityInfo({ ID: 'ent-msg', Name: 'MJ: Inbox Messages', BaseTable: 'InboxMessage', BaseView: 'vwInboxMessages' });

        const allMessages = [
            { ID: 'msg-alice-1', OwnerUserID: ALICE_ID, AccountID: ACCT_ALICE_ID, Subject: 'ICF Q4 Budget Plan' },
            { ID: 'msg-bob-1', OwnerUserID: BOB_ID, AccountID: ACCT_BOB_ID, Subject: 'ICF Q4 Budget Secret' },
            { ID: 'msg-org-1', OwnerUserID: ALICE_ID, AccountID: ACCT_ORG_SHARED_ID, Subject: 'ICF Shared Support Queue' },
        ];

        const mockProvider = {
            Entities: [accountsEnt, msgsEnt],
            EntityByName: (name: string) => [accountsEnt, msgsEnt].find((e) => e.Name.toLowerCase() === name.toLowerCase()),
            RunView: vi.fn(async (params: RunViewParams) => {
                if (params.EntityName === 'MJ: Inbox Accounts') {
                    return {
                        Success: true,
                        Results: [{ ID: ACCT_ORG_SHARED_ID, AccountScope: 'Org Shared' }],
                        RowCount: 1,
                        TotalRowCount: 1,
                        ExecutionTime: 1,
                        ErrorMessage: '',
                    };
                }
                if (params.EntityName === 'MJ: Inbox Messages') {
                    return {
                        Success: true,
                        Results: allMessages,
                        RowCount: allMessages.length,
                        TotalRowCount: allMessages.length,
                        ExecutionTime: 1,
                        ErrorMessage: '',
                    };
                }
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' };
            }),
        } as unknown as IMetadataProvider;

        const sysUser = makeUser(mockProvider, SYSTEM_ID, 'System', 'Owner', []);
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(sysUser);

        const aliceOwner = makeUser(mockProvider, ALICE_ID, 'Alice Owner', 'Owner', [
            { RoleID: ROGUE_ROLE_ID, Role: 'RogueUnfilteredRole' },
        ]);

        // Projected query omitting OwnerUserID (like SearchEngine.admitOwnRows):
        const idOnlyParams: RunViewParams = { EntityName: 'MJ: Inbox Messages', Fields: ['ID'] };
        await InboxZeroBypassPreRunViewHook(idOnlyParams, aliceOwner, mockProvider);
        const rawResult: RunViewResult = {
            Success: true,
            Results: [{ ID: 'msg-alice-1' }, { ID: 'msg-bob-1' }, { ID: 'msg-org-1' }],
            RowCount: 3,
            TotalRowCount: 3,
            ExecutionTime: 1,
            ErrorMessage: '',
            UserViewRunID: '',
        };
        const guarded = await InboxZeroBypassPostRunViewHook(idOnlyParams, rawResult, aliceOwner, mockProvider);
        expect(guarded.Results.map((r: { ID: string }) => r.ID)).toEqual(['msg-alice-1']);
        expect(guarded.RowCount).toBe(1);
    });

    it('enforces direct InnerLoad fail-closed clearing when Owner/Developer tries to load another user private Inbox record', async () => {
        const provider = {
            Entities: [],
            EntityByName: () => undefined,
        } as unknown as IMetadataProvider;

        const sysUser = makeUser(provider, SYSTEM_ID, 'System', 'Owner', []);
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(sysUser);
        const aliceOwner = makeUser(provider, ALICE_ID, 'Alice Owner', 'Owner', [
            { RoleID: DEV_ROLE_ID, Role: 'Developer' },
        ]);

        const fakeFieldOwner = { Name: 'OwnerUserID', Value: BOB_ID, NotLoaded: false, ResetForInPlaceHydration: vi.fn(() => { fakeFieldOwner.Value = ''; }) };
        const fakeFieldBody = { Name: 'BodyPlainText', Value: 'Bob confidential DM', NotLoaded: false, ResetForInPlaceHydration: vi.fn(() => { fakeFieldBody.Value = ''; }) };
        const fakeEntity = Object.create(BaseEntity.prototype) as BaseEntity;
        Object.defineProperties(fakeEntity, {
            ContextCurrentUser: { value: aliceOwner, configurable: true },
            ProviderToUse: { value: provider, configurable: true },
            Fields: { value: [fakeFieldOwner, fakeFieldBody], configurable: true },
            GetFieldByName: {
                value: (n: string) => (n === 'OwnerUserID' ? fakeFieldOwner : n === 'BodyPlainText' ? fakeFieldBody : undefined),
                configurable: true,
            },
        });

        const loaded = await EnforceInboxZeroBypassDirectLoad(fakeEntity, 'MJ: Inbox Messages', async () => true);
        expect(loaded).toBe(false);
        expect(fakeFieldBody.Value).toBe(''); // Cleared fail-closed!

        // Direct record check succeeds for Bob's own record.
        const bob = makeUser(provider, BOB_ID, 'Bob', 'User', [{ RoleID: UI_ROLE_ID, Role: 'UI' }]);
        expect(
            await CanPrincipalReadPrivateInboxRecord('MJ: Inbox Messages', { ID: 'm-1', OwnerUserID: BOB_ID }, bob, provider),
        ).toBe(true);
        expect(
            await CanPrincipalReadPrivateInboxRecord('MJ: Inbox Messages', { ID: 'm-1', OwnerUserID: BOB_ID }, aliceOwner, provider),
        ).toBe(false);
    });

    it('allows users to search THEIR OWN Inbox messages inside EntitySearchProvider (⌘K Universal Search) with zero cross-user leakage', async () => {
        const msgEntity = new EntityInfo({
            ID: 'ent-msg',
            Name: 'MJ: Inbox Messages',
            BaseTable: 'InboxMessage',
            BaseView: 'vwInboxMessages',
            AllowUserSearchAPI: true,
            Fields: [
                { ID: 'f1', Name: 'ID', IsPrimaryKey: true, IncludeInUserSearchAPI: false, IsNameField: false },
                { ID: 'f2', Name: 'Subject', IsPrimaryKey: false, IncludeInUserSearchAPI: true, IsNameField: true },
                { ID: 'f3', Name: 'BodyPlainText', IsPrimaryKey: false, IncludeInUserSearchAPI: true, IsNameField: false },
                { ID: 'f4', Name: 'OwnerUserID', IsPrimaryKey: false, IncludeInUserSearchAPI: false, IsNameField: false },
                { ID: 'f5', Name: 'AccountID', IsPrimaryKey: false, IncludeInUserSearchAPI: false, IsNameField: false },
            ],
        });
        const rlsFilterId = 'F1111111-1111-4111-8111-111111111111';
        msgEntity.Permissions.push(
            new EntityPermissionInfo({ EntityID: 'ent-msg', RoleID: UI_ROLE_ID, CanRead: true, ReadRLSFilterID: rlsFilterId }),
        );

        const dataset = [
            { ID: 'msg-alice', Subject: 'ICF Grant Renewal', BodyPlainText: 'Alice private grant note', OwnerUserID: ALICE_ID, AccountID: ACCT_ALICE_ID },
            { ID: 'msg-bob', Subject: 'ICF Grant Renewal', BodyPlainText: 'Bob private grant note', OwnerUserID: BOB_ID, AccountID: ACCT_BOB_ID },
        ];

        const accountsEnt = new EntityInfo({
            ID: 'ent-acct',
            Name: 'MJ: Inbox Accounts',
            BaseTable: 'InboxAccount',
            BaseView: 'vwInboxAccounts',
        });
        const provider = {
            Entities: [msgEntity, accountsEnt],
            EntityByName: (name: string) =>
                name === 'MJ: Inbox Messages' ? msgEntity : name === 'MJ: Inbox Accounts' ? accountsEnt : undefined,
            RunView: vi.fn(async () => ({ Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' })),
        } as unknown as IMetadataProvider;

        const sysUser = makeUser(provider, SYSTEM_ID, 'System', 'Owner', []);
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(sysUser);

        // Wire RunView.prototype.RunView to execute both zero-bypass hooks over the full unfiltered dataset,
        // proving that even if SQL returned every row, PostRunView guarantees zero cross-user leakage in ⌘K search!
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async function (
            params: RunViewParams,
            contextUser?: UserInfo,
        ): Promise<RunViewResult> {
            if (params.EntityName === 'MJ: Inbox Accounts') {
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '', UserViewRunID: '' };
            }
            const preParams = await InboxZeroBypassPreRunViewHook(params, contextUser, provider);
            const raw: RunViewResult = {
                Success: true,
                Results: dataset,
                RowCount: dataset.length,
                TotalRowCount: dataset.length,
                ExecutionTime: 1,
                ErrorMessage: '',
                UserViewRunID: '',
            };
            return InboxZeroBypassPostRunViewHook(preParams, raw, contextUser, provider);
        });

        const aliceOwner = makeUser(provider, ALICE_ID, 'Alice Owner', 'Owner', [
            { RoleID: UI_ROLE_ID, Role: 'UI' },
            { RoleID: DEV_ROLE_ID, Role: 'Developer' },
            { RoleID: INT_ROLE_ID, Role: 'Integration' },
        ]);
        const bobUser = makeUser(provider, BOB_ID, 'Bob User', 'User', [
            { RoleID: UI_ROLE_ID, Role: 'UI' },
        ]);

        const searchProvider = new EntitySearchProvider();
        searchProvider.Provider = provider;
        const aliceHits = await searchProvider.Search('ICF Grant Renewal', 10, {}, aliceOwner);
        expect(aliceHits.map((h) => h.RecordID)).toEqual(['msg-alice']);

        const bobHits = await searchProvider.Search('ICF Grant Renewal', 10, {}, bobUser);
        expect(bobHits.map((h) => h.RecordID)).toEqual(['msg-bob']);
    });

    it('C1/C2/H3/H4: fails closed on lookup errors & missing contextUser, resists reused RunViewParams poisoning, and blocks unique body tokens across Owner/Dev/Integration', async () => {
        const accountsEnt = new EntityInfo({ ID: 'ent-acct', Name: 'MJ: Inbox Accounts', SchemaName: '__mj', BaseTable: 'InboxAccount', BaseView: 'vwInboxAccounts' });
        const msgsEnt = new EntityInfo({
            ID: 'ent-msg',
            Name: 'MJ: Inbox Messages',
            SchemaName: '__mj',
            BaseTable: 'InboxMessage',
            BaseView: 'vwInboxMessages',
            AllowUserSearchAPI: true,
            Fields: [
                { ID: 'f1', Name: 'ID', IsPrimaryKey: true, IncludeInUserSearchAPI: false, IsNameField: false },
                { ID: 'f2', Name: 'Subject', IsPrimaryKey: false, IncludeInUserSearchAPI: true, IsNameField: true },
                { ID: 'f3', Name: 'BodyPlainText', IsPrimaryKey: false, IncludeInUserSearchAPI: true, IsNameField: false },
                { ID: 'f4', Name: 'OwnerUserID', IsPrimaryKey: false, IncludeInUserSearchAPI: false, IsNameField: false },
                { ID: 'f5', Name: 'AccountID', IsPrimaryKey: false, IncludeInUserSearchAPI: false, IsNameField: false },
            ],
        });
        const failingProvider = {
            Entities: [accountsEnt, msgsEnt],
            EntityByName: (name: string) => [accountsEnt, msgsEnt].find((e) => e.Name.toLowerCase() === name.toLowerCase()),
            RunView: vi.fn(async () => ({ Success: false, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: 'DB down' })),
        } as unknown as IMetadataProvider;

        const sysUser = makeUser(failingProvider, SYSTEM_ID, 'System', 'Owner', []);
        const alice = makeUser(failingProvider, ALICE_ID, 'Alice', 'User', [{ RoleID: UI_ROLE_ID, Role: 'UI' }]);
        const bobOwner = makeUser(failingProvider, BOB_ID, 'Bob Owner', 'Owner', [
            { RoleID: UI_ROLE_ID, Role: 'UI' },
            { RoleID: DEV_ROLE_ID, Role: 'Developer' },
            { RoleID: INT_ROLE_ID, Role: 'Integration' },
        ]);

        // C1: When ownership lookup fails (DB error or missing SystemUser), PostRunView MUST fail closed (empty results).
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(sysUser);
        const idParams: RunViewParams = { EntityName: 'MJ: Inbox Messages', Fields: ['ID'] };
        const rawIds: RunViewResult = {
            Success: true,
            Results: [{ ID: 'msg-alice-secret' }],
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 1,
            ErrorMessage: '',
            UserViewRunID: '',
        };
        const failedLookupRes = await InboxZeroBypassPostRunViewHook(idParams, rawIds, bobOwner, failingProvider);
        expect(failedLookupRes.Results).toEqual([]);

        // C1: Missing SystemUser during Org-Shared check on Message with AccountID fails closed.
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(undefined);
        const deniedDirect = await CanPrincipalReadPrivateInboxRecord(
            'MJ: Inbox Messages',
            { ID: 'm-1', OwnerUserID: ALICE_ID, AccountID: ACCT_ALICE_ID },
            alice,
            failingProvider,
        );
        expect(deniedDirect).toBe(false);

        // C2: Missing contextUser fails closed across PreRunView, PostRunView, and DirectLoad.
        const fakeDbProvider = Object.create(DatabaseProviderBase.prototype) as DatabaseProviderBase;
        Object.defineProperty(fakeDbProvider, 'Entities', { value: [accountsEnt, msgsEnt], configurable: true });
        fakeDbProvider.EntityByName = (name: string) => [accountsEnt, msgsEnt].find((e) => e.Name.toLowerCase() === name.toLowerCase());
        fakeDbProvider.QuoteIdentifier = (id: string) => `[${id}]`;

        const noUserPre = await InboxZeroBypassPreRunViewHook({ EntityName: 'MJ: Inbox Messages' }, undefined, fakeDbProvider);
        expect(GetServerSecurityPredicates(noUserPre)).toContain('(1 = 0)');
        const noUserPost = await InboxZeroBypassPostRunViewHook(
            { EntityName: 'MJ: Inbox Messages' },
            { Success: true, Results: [{ ID: 'msg-1', OwnerUserID: ALICE_ID }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 1, ErrorMessage: '', UserViewRunID: '' },
            undefined,
            failingProvider,
        );
        expect(noUserPost.Results).toEqual([]);

        const noActorEntity = Object.create(BaseEntity.prototype) as BaseEntity;
        const secretField = { Name: 'BodyPlainText', Value: 'Sensitive', NotLoaded: false, ResetForInPlaceHydration: vi.fn(() => { secretField.Value = ''; }) };
        Object.defineProperties(noActorEntity, {
            ContextCurrentUser: { value: undefined, configurable: true },
            Fields: { value: [secretField], configurable: true },
        });
        expect(await EnforceInboxZeroBypassDirectLoad(noActorEntity, 'MJ: Inbox Messages', async () => true)).toBe(false);
        expect(secretField.Value).toBe('');

        // H3: Shared RunViewParams object reused between Alice (SQL) and Bob (post-hook) NEVER reuses Alice's SqlPredicateApplied or identity!
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(sysUser);
        const sharedParams: RunViewParams = { EntityName: 'MJ: Inbox Messages' };
        await InboxZeroBypassPreRunViewHook(sharedParams, alice, fakeDbProvider);
        const bobReuseResult = await InboxZeroBypassPostRunViewHook(
            sharedParams,
            {
                Success: true,
                Results: [{ ID: 'msg-alice-secret', OwnerUserID: ALICE_ID, BodyPlainText: 'ICF-SECRET-BODY-TOKEN-9942' }],
                RowCount: 1,
                TotalRowCount: 1,
                ExecutionTime: 1,
                ErrorMessage: '',
                UserViewRunID: '',
            },
            bobOwner,
            failingProvider,
        );
        expect(bobReuseResult.Results).toEqual([]);

        // H4: Unique secret token in Alice's BodyPlainText searched by Bob (Owner+Dev+Integration) via EntitySearchProvider returns ZERO hits!
        const okProvider = {
            Entities: [accountsEnt, msgsEnt],
            EntityByName: (name: string) => [accountsEnt, msgsEnt].find((e) => e.Name.toLowerCase() === name.toLowerCase()),
            RunView: vi.fn(async () => ({ Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' })),
        } as unknown as IMetadataProvider;
        const secretRows = [
            { ID: 'msg-alice-secret', Subject: 'Board Prep', BodyPlainText: 'Unique token ICF-SECRET-BODY-TOKEN-9942', OwnerUserID: ALICE_ID, AccountID: ACCT_ALICE_ID },
        ];
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async function (params: RunViewParams, ctxUser?: UserInfo): Promise<RunViewResult> {
            if (params.EntityName === 'MJ: Inbox Accounts') {
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '', UserViewRunID: '' };
            }
            const pre = await InboxZeroBypassPreRunViewHook(params, ctxUser, okProvider);
            const raw: RunViewResult = {
                Success: true,
                Results: secretRows,
                RowCount: secretRows.length,
                TotalRowCount: secretRows.length,
                ExecutionTime: 1,
                ErrorMessage: '',
                UserViewRunID: '',
            };
            return InboxZeroBypassPostRunViewHook(pre, raw, ctxUser, okProvider);
        });
        const sp = new EntitySearchProvider();
        sp.Provider = okProvider;
        const bobSecretHits = await sp.Search('ICF-SECRET-BODY-TOKEN-9942', 10, {}, bobOwner);
        expect(bobSecretHits).toEqual([]);
        const aliceSecretHits = await sp.Search('ICF-SECRET-BODY-TOKEN-9942', 10, {}, alice);
        expect(aliceSecretHits.map((h) => h.RecordID)).toEqual(['msg-alice-secret']);
    });
});
