import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, RunViewResult } from '@memberjunction/core';
import {
    type MJUserConnectedAccountEntity,
    type MJUserWorkSurfacePreferenceEntity,
    type MJWorkSurfaceTypeEntity,
    USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
    WORK_SURFACE_TYPE_ENTITY_NAME,
} from '@memberjunction/core-entities';
import {
    LoadConnectedAccountsDashboardData,
    SaveWorkSurfaceDailyCostCap,
    SaveWorkSurfacePreferenceToggle,
} from '../ConnectedAccounts/connected-accounts-api';
import type { ConnectedAccountTypeCatalogItem } from '../ConnectedAccounts/connected-accounts-helpers';
import {
    BuildAccountWorkSurfaceItems,
    BuildWorkSurfaceBusyKey,
    CountWorkSurfaceExclusions,
    CountWorkSurfaceSelectedChannels,
    DetectMissingDirectMessageScopes,
    DoesWorkSurfaceMatchAccount,
    FormatWorkSurfaceCurrency,
    FormatWorkSurfaceProvenanceDate,
    ResolveWorkSurfaceIconClass,
    ValidateDailyCostCapInput,
} from '../ConnectedAccounts/connected-accounts-work-surfaces.helpers';

const M365_ACCT_ID = '11111111-1111-4111-8111-111111111111';
const M365_ACCT_2_ID = '11111111-1111-4111-8111-111111111112';
const GOOGLE_ACCT_ID = '22222222-2222-4222-8222-222222222222';
const SLACK_ACCT_ID = '33333333-3333-4333-8333-333333333333';
const GITHUB_ACCT_ID = '44444444-4444-4444-8444-444444444444';

function makeSurfaceType(overrides: Partial<MJWorkSurfaceTypeEntity>): MJWorkSurfaceTypeEntity {
    return {
        ID: 'C4100001-8A2B-4E91-9D31-000000000001',
        Code: 'MicrosoftMail',
        Name: 'Microsoft 365 Mail',
        Category: 'Mail',
        ConnectedAccountProvider: 'Microsoft 365',
        DriverClass: 'MicrosoftMailSurface',
        SupportsChannelSelection: false,
        SupportsDirectMessages: false,
        SupportsPushNotifications: true,
        IsEnabledForOrg: true,
        DefaultDailyCostCapUSD: 1,
        IconClass: 'fa-solid fa-envelope',
        Description: 'Mail surface',
        IsActive: true,
        ...overrides,
    } as MJWorkSurfaceTypeEntity;
}

function makeAllSeededSurfaceTypes(): MJWorkSurfaceTypeEntity[] {
    return [
        makeSurfaceType({
            ID: 'C4100001-8A2B-4E91-9D31-000000000006',
            Code: 'TeamsChat',
            Name: 'Microsoft Teams Chat',
            Category: 'Chat',
            ConnectedAccountProvider: 'Microsoft 365',
            SupportsChannelSelection: true,
            SupportsDirectMessages: true,
            IconClass: 'fa-brands fa-microsoft',
        }),
        makeSurfaceType({
            ID: 'C4100001-8A2B-4E91-9D31-000000000003',
            Code: 'MicrosoftCalendar',
            Name: 'Microsoft 365 Calendar',
            Category: 'Calendar',
            ConnectedAccountProvider: 'Microsoft 365',
            DefaultDailyCostCapUSD: 0.5,
            IconClass: 'fa-solid fa-calendar-days',
        }),
        makeSurfaceType({
            ID: 'C4100001-8A2B-4E91-9D31-000000000001',
            Code: 'MicrosoftMail',
            Name: 'Microsoft 365 Mail',
            Category: 'Mail',
            ConnectedAccountProvider: 'Microsoft 365',
            IconClass: 'fa-solid fa-envelope',
        }),
        makeSurfaceType({
            ID: 'C4100001-8A2B-4E91-9D31-000000000002',
            Code: 'Gmail',
            Name: 'Gmail',
            Category: 'Mail',
            ConnectedAccountProvider: 'Google',
            IconClass: 'fa-brands fa-google',
        }),
        makeSurfaceType({
            ID: 'C4100001-8A2B-4E91-9D31-000000000004',
            Code: 'GoogleCalendar',
            Name: 'Google Calendar',
            Category: 'Calendar',
            ConnectedAccountProvider: 'Google',
            DefaultDailyCostCapUSD: 0.5,
            IconClass: 'fa-regular fa-calendar',
        }),
        makeSurfaceType({
            ID: 'FDF5905C-26F1-4773-9D05-CAFF3459C6D7',
            Code: 'GoogleChat',
            Name: 'Google Chat',
            Category: 'Chat',
            ConnectedAccountProvider: 'Google',
            SupportsChannelSelection: true,
            SupportsDirectMessages: true,
            IconClass: 'fa-brands fa-google',
        }),
        makeSurfaceType({
            ID: 'C4100001-8A2B-4E91-9D31-000000000005',
            Code: 'Slack',
            Name: 'Slack',
            Category: 'Chat',
            ConnectedAccountProvider: 'Slack',
            SupportsChannelSelection: true,
            SupportsDirectMessages: true,
            IconClass: 'fa-brands fa-slack',
        }),
    ];
}

function makeAccount(overrides: Partial<MJUserConnectedAccountEntity>): MJUserConnectedAccountEntity {
    return {
        ID: M365_ACCT_ID,
        TypeID: '48AB30EF-A276-4296-A6CB-2FDE7DADFA85',
        Type: 'Microsoft 365',
        Status: 'Connected',
        ExternalEmail: 'amith@bluecypress.io',
        GrantedScopes: 'openid profile email offline_access User.Read Mail.ReadWrite Calendars.ReadWrite',
        ...overrides,
    } as MJUserConnectedAccountEntity;
}

function makeCatalogType(overrides: Partial<ConnectedAccountTypeCatalogItem>): ConnectedAccountTypeCatalogItem {
    return {
        TypeId: '48AB30EF-A276-4296-A6CB-2FDE7DADFA85',
        Name: 'Microsoft 365',
        Code: 'microsoft365',
        Category: 'Productivity',
        Description: null,
        IconClass: 'fa-brands fa-microsoft',
        LogoURL: null,
        AuthFlow: 'OAuth2 PKCE',
        AllowMultiplePerUser: false,
        EnabledForOrg: true,
        Configured: true,
        Available: true,
        FieldSchema: null,
        AvailableScopes: [],
        Status: 'Active',
        SetupHint: null,
        ...overrides,
    };
}

describe('connected-accounts-work-surfaces.helpers', () => {
    describe('BuildAccountWorkSurfaceItems (1:M provider mapping & multi-account ownership)', () => {
        const allSurfaces = makeAllSeededSurfaceTypes();

        it('maps Microsoft 365 to 3 surfaces sorted Mail -> Calendar -> Chat', () => {
            const acct = makeAccount({ ID: M365_ACCT_ID, Type: 'Microsoft 365' });
            const items = BuildAccountWorkSurfaceItems(acct, makeCatalogType({}), allSurfaces, [], [acct]);
            expect(items.map((s) => s.Code)).toEqual(['MicrosoftMail', 'MicrosoftCalendar', 'TeamsChat']);
            expect(items[0].SupportsDirectMessages).toBe(false);
            expect(items[1].SupportsDirectMessages).toBe(false);
            expect(items[2].SupportsDirectMessages).toBe(true);
            expect(items[2].IncludeDirectMessages).toBe(false);
        });

        it('maps Google to 3 surfaces (Gmail, Google Calendar, Google Chat)', () => {
            const acct = makeAccount({
                ID: GOOGLE_ACCT_ID,
                Type: 'Google',
                GrantedScopes: 'openid email https://www.googleapis.com/auth/gmail.readonly',
            });
            const type = makeCatalogType({ Name: 'Google', Code: 'google' });
            const items = BuildAccountWorkSurfaceItems(acct, type, allSurfaces, [], [acct]);
            expect(items.map((s) => s.Code)).toEqual(['Gmail', 'GoogleCalendar', 'GoogleChat']);
            expect(items[2].NeedsDirectMessageScopeUpdate).toBe(true);
            expect(items[2].MissingDirectMessageScopes).toEqual(['chat.messages.readonly']);
        });

        it('maps Slack to 1 surface (Slack) with all 4 required DM scopes reported when missing', () => {
            const acct = makeAccount({
                ID: SLACK_ACCT_ID,
                Type: 'Slack',
                GrantedScopes: 'channels:read,channels:history,users:read',
            });
            const type = makeCatalogType({ Name: 'Slack', Code: 'slack' });
            const items = BuildAccountWorkSurfaceItems(acct, type, allSurfaces, [], [acct]);
            expect(items.map((s) => s.Code)).toEqual(['Slack']);
            expect(items[0].SupportsDirectMessages).toBe(true);
            expect(items[0].MissingDirectMessageScopes).toEqual([
                'im:read',
                'im:history',
                'mpim:read',
                'mpim:history',
            ]);
        });

        it('returns 0 surfaces for providers with no matching WorkSurfaceType rows (e.g. GitHub)', () => {
            const acct = makeAccount({ ID: GITHUB_ACCT_ID, Type: 'GitHub', GrantedScopes: null });
            const type = makeCatalogType({ Name: 'GitHub', Code: 'github', AuthFlow: 'Personal Access Token' });
            expect(BuildAccountWorkSurfaceItems(acct, type, allSurfaces, [], [acct])).toEqual([]);
        });

        it('returns 0 surfaces for disconnected or org-disabled accounts', () => {
            const disconnected = makeAccount({ Status: 'Expired' });
            expect(BuildAccountWorkSurfaceItems(disconnected, makeCatalogType({}), allSurfaces, [])).toEqual([]);

            const activeAcct = makeAccount({ Status: 'Connected' });
            expect(
                BuildAccountWorkSurfaceItems(
                    activeAcct,
                    makeCatalogType({ EnabledForOrg: false }),
                    allSurfaces,
                    []
                )
            ).toEqual([]);
        });

        it('multi-account case 1: active pref bound to Account A does NOT leak cap, exclusions, provenance, or LastError onto Account B', () => {
            const acctA = makeAccount({ ID: M365_ACCT_ID.toUpperCase(), Label: 'Work Primary', Status: 'Connected' });
            const acctB = makeAccount({ ID: M365_ACCT_2_ID, Label: 'Secondary M365', Status: 'Connected' });
            const pref = {
                ID: 'pref-1',
                UserID: 'user-1',
                WorkSurfaceTypeID: 'c4100001-8a2b-4e91-9d31-000000000006', // lowercase UUID
                UserConnectedAccountID: M365_ACCT_ID.toLowerCase(),
                IsEnabled: true,
                IncludeDirectMessages: true,
                DailyCostCapUSD: 0.42,
                DailySpendUSD: 0.12,
                ExclusionsJSON: JSON.stringify({ senders: ['a@b.com'], domains: ['spam.test'] }),
                SelectedChannelsJSON: JSON.stringify([{ id: '19:abc@thread.tacv2', name: 'General' }]),
                AdminOptedInByUser: 'Org Admin',
                AdminOptedInAt: new Date('2026-12-01T12:00:00Z'),
                UserOptedOutAt: null,
                LastSyncedAt: new Date('2026-12-08T10:00:00Z'),
                LastError: 'Graph throttled on Account A',
            } as MJUserWorkSurfacePreferenceEntity;

            const onOwner = BuildAccountWorkSurfaceItems(
                acctA,
                makeCatalogType({}),
                allSurfaces,
                [pref],
                [acctA, acctB]
            ).find((s) => s.Code === 'TeamsChat')!;
            expect(onOwner.IsBoundToThisAccount).toBe(true);
            expect(onOwner.IsEnabled).toBe(true);
            expect(onOwner.IsActiveOnOtherAccount).toBe(false);
            expect(onOwner.IncludeDirectMessages).toBe(true);
            expect(onOwner.DailyCostCapUSD).toBe(0.42);
            expect(onOwner.ExclusionsCount).toBe(2);
            expect(onOwner.SelectedChannelsCount).toBe(1);
            expect(onOwner.AdminOptedInByName).toBe('Org Admin');
            expect(onOwner.LastError).toBe('Graph throttled on Account A');

            const onOther = BuildAccountWorkSurfaceItems(
                acctB,
                makeCatalogType({}),
                allSurfaces,
                [pref],
                [acctA, acctB]
            ).find((s) => s.Code === 'TeamsChat')!;
            expect(onOther.IsBoundToThisAccount).toBe(false);
            expect(onOther.IsEnabled).toBe(false);
            expect(onOther.IsActiveOnOtherAccount).toBe(true);
            expect(onOther.BoundOtherAccountLabel).toBe('Work Primary');
            expect(onOther.IncludeDirectMessages).toBe(false);
            // Must NOT leak Account A's settings, counts, provenance, or sync errors
            expect(onOther.DailyCostCapUSD).toBe(1); // clean surface default
            expect(onOther.DailySpendUSD).toBe(0);
            expect(onOther.ExclusionsCount).toBe(0);
            expect(onOther.SelectedChannelsCount).toBe(0);
            expect(onOther.AdminOptedInByName).toBeNull();
            expect(onOther.AdminOptedInAt).toBeNull();
            expect(onOther.UserOptedOutAt).toBeNull();
            expect(onOther.LastSyncedAt).toBeNull();
            expect(onOther.LastError).toBeNull();
        });

        it('multi-account case 2: unbound enabled preference (UserConnectedAccountID=null) renders as Unassigned (not On on every account)', () => {
            const acctA = makeAccount({ ID: M365_ACCT_ID, Status: 'Connected' });
            const acctB = makeAccount({ ID: M365_ACCT_2_ID, Status: 'Connected' });
            const unboundPref = {
                ID: 'pref-unbound',
                UserID: 'user-1',
                WorkSurfaceTypeID: 'C4100001-8A2B-4E91-9D31-000000000001',
                UserConnectedAccountID: null,
                IsEnabled: true,
                IncludeDirectMessages: false,
                DailyCostCapUSD: 0.25,
                LastError: 'Missing account link',
            } as MJUserWorkSurfacePreferenceEntity;

            const itemA = BuildAccountWorkSurfaceItems(
                acctA,
                makeCatalogType({}),
                allSurfaces,
                [unboundPref],
                [acctA, acctB]
            ).find((s) => s.Code === 'MicrosoftMail')!;
            const itemB = BuildAccountWorkSurfaceItems(
                acctB,
                makeCatalogType({}),
                allSurfaces,
                [unboundPref],
                [acctA, acctB]
            ).find((s) => s.Code === 'MicrosoftMail')!;

            for (const item of [itemA, itemB]) {
                expect(item.IsBoundToThisAccount).toBe(false);
                expect(item.IsEnabled).toBe(false);
                expect(item.IsUnboundEnabled).toBe(true);
                expect(item.IsActiveOnOtherAccount).toBe(false);
                expect(item.DailyCostCapUSD).toBe(1);
                expect(item.LastError).toBeNull();
            }
        });

        it('multi-account case 3: preference bound to an Expired/Error Account A does NOT deadlock Account B (claimable recovery)', () => {
            const expiredAcctA = makeAccount({
                ID: M365_ACCT_ID,
                Label: 'Old Expired M365',
                Status: 'Expired',
            });
            const healthyAcctB = makeAccount({
                ID: M365_ACCT_2_ID,
                Label: 'Fresh M365',
                Status: 'Connected',
            });
            const prefOnExpired = {
                ID: 'pref-exp',
                UserID: 'user-1',
                WorkSurfaceTypeID: 'C4100001-8A2B-4E91-9D31-000000000001',
                UserConnectedAccountID: M365_ACCT_ID,
                IsEnabled: true,
                IncludeDirectMessages: false,
                DailyCostCapUSD: 0.8,
                LastError: 'Expired token on Old Expired M365',
            } as MJUserWorkSurfacePreferenceEntity;

            const itemB = BuildAccountWorkSurfaceItems(
                healthyAcctB,
                makeCatalogType({}),
                allSurfaces,
                [prefOnExpired],
                [expiredAcctA, healthyAcctB]
            ).find((s) => s.Code === 'MicrosoftMail')!;

            expect(itemB.IsBoundToThisAccount).toBe(false);
            expect(itemB.IsEnabled).toBe(false);
            expect(itemB.IsActiveOnOtherAccount).toBe(false); // NOT locked out!
            expect(itemB.IsBoundToInactiveOtherAccount).toBe(true);
            expect(itemB.BoundOtherAccountLabel).toBe('Old Expired M365');
            expect(itemB.LastError).toBeNull();
        });

        it('excludes surfaces that are inactive or not enabled for org', () => {
            const disabledSurface = makeSurfaceType({ IsEnabledForOrg: false });
            const inactiveSurface = makeSurfaceType({ IsActive: false });
            expect(DoesWorkSurfaceMatchAccount(disabledSurface, makeAccount({}), makeCatalogType({}))).toBe(false);
            expect(DoesWorkSurfaceMatchAccount(inactiveSurface, makeAccount({}), makeCatalogType({}))).toBe(false);
        });
    });

    describe('DetectMissingDirectMessageScopes', () => {
        it('returns empty for non-DM surfaces or when GrantedScopes is absent', () => {
            expect(
                DetectMissingDirectMessageScopes(
                    { SupportsDirectMessages: false, Code: 'MicrosoftMail', ConnectedAccountProvider: 'Microsoft 365' },
                    'User.Read Mail.ReadWrite'
                )
            ).toEqual([]);
            expect(
                DetectMissingDirectMessageScopes(
                    { SupportsDirectMessages: true, Code: 'TeamsChat', ConnectedAccountProvider: 'Microsoft 365' },
                    null
                )
            ).toEqual([]);
        });

        it('detects missing vs granted Chat.Read for Microsoft Teams Chat', () => {
            const teams = {
                SupportsDirectMessages: true,
                Code: 'TeamsChat',
                ConnectedAccountProvider: 'Microsoft 365' as const,
            };
            expect(DetectMissingDirectMessageScopes(teams, 'User.Read Mail.ReadWrite')).toEqual(['Chat.Read']);
            expect(DetectMissingDirectMessageScopes(teams, 'User.Read Chat.Read')).toEqual([]);
            expect(DetectMissingDirectMessageScopes(teams, 'User.Read Chat.ReadWrite')).toEqual([]);
        });

        it('detects every missing Slack DM scope across im:read, im:history, mpim:read, and mpim:history', () => {
            const slack = {
                SupportsDirectMessages: true,
                Code: 'Slack',
                ConnectedAccountProvider: 'Slack' as const,
            };
            expect(DetectMissingDirectMessageScopes(slack, 'channels:read,channels:history')).toEqual([
                'im:read',
                'im:history',
                'mpim:read',
                'mpim:history',
            ]);
            expect(DetectMissingDirectMessageScopes(slack, 'channels:read,im:read,im:history')).toEqual([
                'mpim:read',
                'mpim:history',
            ]);
            expect(DetectMissingDirectMessageScopes(slack, 'im:history mpim:history')).toEqual([
                'im:read',
                'mpim:read',
            ]);
            expect(
                DetectMissingDirectMessageScopes(slack, 'channels:read im:read im:history mpim:read mpim:history')
            ).toEqual([]);
        });

        it('detects missing vs granted chat.messages.readonly for Google Chat (full URL and short token)', () => {
            const gchat = {
                SupportsDirectMessages: true,
                Code: 'GoogleChat',
                ConnectedAccountProvider: 'Google' as const,
            };
            expect(
                DetectMissingDirectMessageScopes(gchat, 'https://www.googleapis.com/auth/gmail.readonly')
            ).toEqual(['chat.messages.readonly']);
            expect(
                DetectMissingDirectMessageScopes(
                    gchat,
                    'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/chat.messages.readonly'
                )
            ).toEqual([]);
        });

        it('uses word-boundary fallback for future chat providers without false positives on admin/readmail/command', () => {
            const futureChat = {
                SupportsDirectMessages: true,
                Code: 'FutureChat',
                ConnectedAccountProvider: null,
            };
            const nonDmCatalog = [
                { scope: 'admin:read', label: 'Admin access', description: 'Workspace administration' },
                { scope: 'readmail', label: 'Read Mail', description: 'Run mail commands' },
                { scope: 'command:exec', label: 'Commands', description: 'Execute slash commands' },
            ];
            expect(DetectMissingDirectMessageScopes(futureChat, 'channels:read', nonDmCatalog)).toEqual([]);

            const dmCatalog = [
                ...nonDmCatalog,
                { scope: 'dm:read', label: 'Read DMs', description: 'Read direct messages' },
            ];
            expect(DetectMissingDirectMessageScopes(futureChat, 'channels:read', dmCatalog)).toEqual(['dm:read']);
            expect(DetectMissingDirectMessageScopes(futureChat, 'channels:read dm:read', dmCatalog)).toEqual([]);
        });
    });

    describe('ValidateDailyCostCapInput & formatting helpers', () => {
        it('accepts valid non-negative numbers within ceiling and safely rejects null, undefined, negative, and above-ceiling values', () => {
            expect(ValidateDailyCostCapInput('0.50', { MaxCapUSD: 1.0, IsOrgAdmin: false })).toEqual({
                Valid: true,
                Value: 0.5,
            });
            expect(ValidateDailyCostCapInput(0.75, { MaxCapUSD: 1.0, IsOrgAdmin: false })).toEqual({
                Valid: true,
                Value: 0.75,
            });
            expect(ValidateDailyCostCapInput('0', { MaxCapUSD: 1.0, IsOrgAdmin: false })).toEqual({
                Valid: true,
                Value: 0,
            });
            expect(ValidateDailyCostCapInput(null, { MaxCapUSD: 1.0, IsOrgAdmin: false })).toEqual({
                Valid: false,
                ErrorMessage: 'Enter a daily cost cap (for example, 1.00).',
            });
            expect(ValidateDailyCostCapInput(undefined, { MaxCapUSD: 1.0, IsOrgAdmin: false })).toEqual({
                Valid: false,
                ErrorMessage: 'Enter a daily cost cap (for example, 1.00).',
            });
            expect(ValidateDailyCostCapInput('-1', { MaxCapUSD: 1.0, IsOrgAdmin: false }).Valid).toBe(false);
            expect(ValidateDailyCostCapInput('', { MaxCapUSD: 1.0, IsOrgAdmin: false }).Valid).toBe(false);
            expect(ValidateDailyCostCapInput('2.50', { MaxCapUSD: 1.0, IsOrgAdmin: false }).Valid).toBe(false);
            // Owner admin can set above default ceiling
            expect(ValidateDailyCostCapInput('2.50', { MaxCapUSD: 1.0, IsOrgAdmin: true })).toEqual({
                Valid: true,
                Value: 2.5,
            });
            // Non-admin lowering an existing admin-granted above-ceiling cap is permitted
            expect(
                ValidateDailyCostCapInput('1.75', { MaxCapUSD: 1.0, PreviousCapUSD: 2.5, IsOrgAdmin: false })
            ).toEqual({
                Valid: true,
                Value: 1.75,
            });
        });

        it('counts exclusions, channels, icons, currency, dates, and busy keys safely', () => {
            expect(
                CountWorkSurfaceExclusions(
                    JSON.stringify({ senders: ['a@b.com'], domains: ['x.com', 'y.com'], folders: ['Archive'] })
                )
            ).toBe(4);
            expect(CountWorkSurfaceExclusions('invalid-json')).toBe(0);
            expect(
                CountWorkSurfaceSelectedChannels(
                    JSON.stringify([{ id: 'C1', name: 'general' }, { id: '' }, { id: 'C2' }])
                )
            ).toBe(2);
            expect(ResolveWorkSurfaceIconClass({ IconClass: null, Category: 'Chat' })).toBe('fa-solid fa-comments');
            expect(ResolveWorkSurfaceIconClass({ IconClass: 'invalid" onclick=1', Category: 'Mail' })).toBe(
                'fa-solid fa-envelope'
            );
            expect(FormatWorkSurfaceCurrency(1.5)).toBe('$1.50');
            expect(FormatWorkSurfaceProvenanceDate('2026-12-08T12:00:00Z')).toContain('2026');
            expect(FormatWorkSurfaceProvenanceDate('not-a-date')).toBeNull();
            expect(BuildWorkSurfaceBusyKey('ABC', 'DEF')).toBe('ws:abc:def');
        });
    });

    describe('SaveWorkSurfacePreferenceToggle, SaveWorkSurfaceDailyCostCap & LoadConnectedAccountsDashboardData', () => {
        it('creates a new preference row linked to UserConnectedAccountID with IncludeDirectMessages=false by default', async () => {
            const createdEntity = {
                UserID: '',
                WorkSurfaceTypeID: '',
                UserConnectedAccountID: null as string | null,
                IsEnabled: false,
                IncludeDirectMessages: false,
                DailyCostCapUSD: 0,
                Save: vi.fn(async () => true),
                Revert: vi.fn(),
                LatestResult: null,
            } as unknown as MJUserWorkSurfacePreferenceEntity;

            const md = {
                CurrentUser: { ID: 'user-1', Name: 'Amith', Email: 'amith@bluecypress.io', Type: 'User' },
                GetEntityObject: vi.fn(async () => createdEntity),
            } as unknown as IMetadataProvider;

            const surface = BuildAccountWorkSurfaceItems(
                makeAccount({}),
                makeCatalogType({}),
                makeAllSeededSurfaceTypes(),
                []
            ).find((s) => s.Code === 'TeamsChat')!;

            await SaveWorkSurfacePreferenceToggle(md, {
                Account: makeAccount({ ID: M365_ACCT_ID }),
                Surface: surface,
                IsEnabled: true,
            });

            expect(createdEntity.UserID).toBe('user-1');
            expect(createdEntity.WorkSurfaceTypeID).toBe(surface.SurfaceTypeId);
            expect(createdEntity.UserConnectedAccountID).toBe(M365_ACCT_ID);
            expect(createdEntity.IsEnabled).toBe(true);
            expect(createdEntity.IncludeDirectMessages).toBe(false);
            expect(createdEntity.DailyCostCapUSD).toBe(1);
            expect(createdEntity.Save).toHaveBeenCalledTimes(1);
            expect(createdEntity.Revert).not.toHaveBeenCalled();
        });

        it('enables both IsEnabled and IncludeDirectMessages in one Save() when owner toggles DMs on for a DM-capable surface', async () => {
            const createdEntity = {
                UserID: '',
                WorkSurfaceTypeID: '',
                UserConnectedAccountID: null as string | null,
                IsEnabled: false,
                IncludeDirectMessages: false,
                DailyCostCapUSD: 0,
                Save: vi.fn(async () => true),
                Revert: vi.fn(),
                LatestResult: null,
            } as unknown as MJUserWorkSurfacePreferenceEntity;

            const md = {
                CurrentUser: { ID: 'user-1', Name: 'Amith', Email: 'amith@bluecypress.io', Type: 'User' },
                GetEntityObject: vi.fn(async () => createdEntity),
            } as unknown as IMetadataProvider;

            const surface = BuildAccountWorkSurfaceItems(
                makeAccount({}),
                makeCatalogType({}),
                makeAllSeededSurfaceTypes(),
                []
            ).find((s) => s.Code === 'TeamsChat')!;

            await SaveWorkSurfacePreferenceToggle(md, {
                Account: makeAccount({ ID: M365_ACCT_ID }),
                Surface: surface,
                IsEnabled: true,
                IncludeDirectMessages: true,
            });

            expect(createdEntity.IsEnabled).toBe(true);
            expect(createdEntity.IncludeDirectMessages).toBe(true);
            expect(createdEntity.Save).toHaveBeenCalledTimes(1);
        });

        it('multi-account case 4: SaveWorkSurfaceDailyCostCap refuses cross-account mutation and SaveWorkSurfacePreferenceToggle claims inactive-account pref cleanly', async () => {
            const acctA = makeAccount({ ID: M365_ACCT_ID, Status: 'Connected' });
            const acctB = makeAccount({ ID: M365_ACCT_2_ID, Status: 'Connected' });
            const existingOnA = {
                ID: 'pref-on-a',
                UserID: 'user-1',
                WorkSurfaceTypeID: 'C4100001-8A2B-4E91-9D31-000000000006',
                UserConnectedAccountID: M365_ACCT_ID,
                IsEnabled: true,
                IncludeDirectMessages: false,
                DailyCostCapUSD: 1,
                Save: vi.fn(async () => true),
                Revert: vi.fn(),
            } as unknown as MJUserWorkSurfacePreferenceEntity;

            const md = {
                CurrentUser: { ID: 'user-1', Name: 'Amith', Email: 'amith@bluecypress.io', Type: 'User' },
                GetEntityObject: vi.fn(),
            } as unknown as IMetadataProvider;

            const surfaceOnB = BuildAccountWorkSurfaceItems(
                acctB,
                makeCatalogType({}),
                makeAllSeededSurfaceTypes(),
                [existingOnA],
                [acctA, acctB]
            ).find((s) => s.Code === 'TeamsChat')!;

            await expect(
                SaveWorkSurfaceDailyCostCap(md, {
                    Account: acctB,
                    Surface: surfaceOnB,
                    DailyCostCapUSD: 0.5,
                })
            ).rejects.toThrow(/another connected account/i);
            expect(existingOnA.Save).not.toHaveBeenCalled();

            // When Account A expires, Account B can claim the preference by toggling on
            const expiredA = makeAccount({ ID: M365_ACCT_ID, Status: 'Expired' });
            const claimableOnB = BuildAccountWorkSurfaceItems(
                acctB,
                makeCatalogType({}),
                makeAllSeededSurfaceTypes(),
                [existingOnA],
                [expiredA, acctB]
            ).find((s) => s.Code === 'TeamsChat')!;

            await SaveWorkSurfacePreferenceToggle(md, {
                Account: acctB,
                Surface: claimableOnB,
                IsEnabled: true,
            });
            expect(existingOnA.UserConnectedAccountID).toBe(M365_ACCT_2_ID);
            expect(existingOnA.IsEnabled).toBe(true);
            expect(existingOnA.Save).toHaveBeenCalledTimes(1);
        });

        it('calls pref.Revert() on existing rows when Save() returns false OR throws in both toggle and daily-cap saves', async () => {
            const revertToggle = vi.fn();
            const failingToggleEntity = {
                ID: 'pref-toggle-fail',
                UserID: 'user-1',
                WorkSurfaceTypeID: 'C4100001-8A2B-4E91-9D31-000000000006',
                UserConnectedAccountID: M365_ACCT_ID,
                IsEnabled: false,
                IncludeDirectMessages: false,
                DailyCostCapUSD: 1,
                Save: vi.fn(async () => false),
                Revert: revertToggle,
                LatestResult: { CompleteMessage: 'Org gate rejected enable', Message: 'Failed' },
            } as unknown as MJUserWorkSurfacePreferenceEntity;

            const revertCap = vi.fn();
            const throwingCapEntity = {
                ID: 'pref-cap-throw',
                UserID: 'user-1',
                WorkSurfaceTypeID: 'C4100001-8A2B-4E91-9D31-000000000006',
                UserConnectedAccountID: M365_ACCT_ID,
                IsEnabled: true,
                IncludeDirectMessages: false,
                DailyCostCapUSD: 1,
                Save: vi.fn(async () => {
                    throw new Error('Network timeout saving cap');
                }),
                Revert: revertCap,
                LatestResult: null,
            } as unknown as MJUserWorkSurfacePreferenceEntity;

            const md = {
                CurrentUser: { ID: 'user-1', Name: 'Amith', Email: 'amith@bluecypress.io', Type: 'User' },
                GetEntityObject: vi.fn(),
            } as unknown as IMetadataProvider;

            const acct = makeAccount({ ID: M365_ACCT_ID });
            const toggleSurface = BuildAccountWorkSurfaceItems(
                acct,
                makeCatalogType({}),
                makeAllSeededSurfaceTypes(),
                [failingToggleEntity],
                [acct]
            ).find((s) => s.Code === 'TeamsChat')!;

            await expect(
                SaveWorkSurfacePreferenceToggle(md, {
                    Account: acct,
                    Surface: toggleSurface,
                    IsEnabled: true,
                })
            ).rejects.toThrow('Org gate rejected enable');
            expect(revertToggle).toHaveBeenCalledTimes(1);

            const capSurface = BuildAccountWorkSurfaceItems(
                acct,
                makeCatalogType({}),
                makeAllSeededSurfaceTypes(),
                [throwingCapEntity],
                [acct]
            ).find((s) => s.Code === 'TeamsChat')!;

            await expect(
                SaveWorkSurfaceDailyCostCap(md, {
                    Account: acct,
                    Surface: capSurface,
                    DailyCostCapUSD: 0.5,
                })
            ).rejects.toThrow('Network timeout saving cap');
            expect(revertCap).toHaveBeenCalledTimes(1);
        });

        it('throws a clear error instead of returning [] when RunViews fails for work surface types or preferences', async () => {
            const makeProvider = (failEntity: string): IMetadataProvider => {
                const runViews = vi.fn(
                    async (paramsList: Array<{ EntityName?: string }>): Promise<RunViewResult[]> =>
                        paramsList.map((p) => {
                            if (p.EntityName === failEntity) {
                                return {
                                    Success: false,
                                    Results: [],
                                    RowCount: 0,
                                    TotalRowCount: 0,
                                    ExecutionTime: 1,
                                    ErrorMessage: `Permission denied on ${failEntity}`,
                                    UserViewRunID: '',
                                };
                            }
                            return {
                                Success: true,
                                Results: [],
                                RowCount: 0,
                                TotalRowCount: 0,
                                ExecutionTime: 1,
                                ErrorMessage: '',
                                UserViewRunID: '',
                            };
                        })
                );
                return {
                    CurrentUser: { ID: 'user-1', Name: 'Amith', Email: 'amith@bluecypress.io', Type: 'User' },
                    EntityByName: () => undefined,
                    RunViews: runViews,
                    RunView: vi.fn(),
                } as unknown as IMetadataProvider;
            };

            await expect(
                LoadConnectedAccountsDashboardData(makeProvider(WORK_SURFACE_TYPE_ENTITY_NAME))
            ).rejects.toThrow(`Failed to load work surface types: Permission denied on ${WORK_SURFACE_TYPE_ENTITY_NAME}`);

            await expect(
                LoadConnectedAccountsDashboardData(makeProvider(USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME))
            ).rejects.toThrow(
                `Failed to load work surface preferences: Permission denied on ${USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME}`
            );
        });
    });
});
