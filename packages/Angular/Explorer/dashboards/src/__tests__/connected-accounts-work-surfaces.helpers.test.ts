import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider } from '@memberjunction/core';
import type {
    MJUserConnectedAccountEntity,
    MJUserWorkSurfacePreferenceEntity,
    MJWorkSurfaceTypeEntity,
} from '@memberjunction/core-entities';
import {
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
    describe('BuildAccountWorkSurfaceItems (1:M provider mapping)', () => {
        const allSurfaces = makeAllSeededSurfaceTypes();

        it('maps Microsoft 365 to 3 surfaces sorted Mail -> Calendar -> Chat', () => {
            const acct = makeAccount({ ID: M365_ACCT_ID, Type: 'Microsoft 365' });
            const items = BuildAccountWorkSurfaceItems(acct, makeCatalogType({}), allSurfaces, []);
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
            const items = BuildAccountWorkSurfaceItems(acct, type, allSurfaces, []);
            expect(items.map((s) => s.Code)).toEqual(['Gmail', 'GoogleCalendar', 'GoogleChat']);
            expect(items[2].NeedsDirectMessageScopeUpdate).toBe(true);
            expect(items[2].MissingDirectMessageScopes).toEqual(['chat.messages.readonly']);
        });

        it('maps Slack to 1 surface (Slack) with DM support', () => {
            const acct = makeAccount({
                ID: SLACK_ACCT_ID,
                Type: 'Slack',
                GrantedScopes: 'channels:read,channels:history,users:read',
            });
            const type = makeCatalogType({ Name: 'Slack', Code: 'slack' });
            const items = BuildAccountWorkSurfaceItems(acct, type, allSurfaces, []);
            expect(items.map((s) => s.Code)).toEqual(['Slack']);
            expect(items[0].SupportsDirectMessages).toBe(true);
            expect(items[0].MissingDirectMessageScopes).toEqual(['im:history', 'mpim:history']);
        });

        it('returns 0 surfaces for providers with no matching WorkSurfaceType rows (e.g. GitHub)', () => {
            const acct = makeAccount({ ID: GITHUB_ACCT_ID, Type: 'GitHub', GrantedScopes: null });
            const type = makeCatalogType({ Name: 'GitHub', Code: 'github', AuthFlow: 'Personal Access Token' });
            expect(BuildAccountWorkSurfaceItems(acct, type, allSurfaces, [])).toEqual([]);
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

        it('handles case-insensitive UUID matching and detects preference bound to another account', () => {
            const pref = {
                ID: 'pref-1',
                UserID: 'user-1',
                WorkSurfaceTypeID: 'c4100001-8a2b-4e91-9d31-000000000006', // lowercase UUID
                UserConnectedAccountID: M365_ACCT_ID.toLowerCase(),
                IsEnabled: true,
                IncludeDirectMessages: true,
                DailyCostCapUSD: 0.75,
                DailySpendUSD: 0.12,
                ExclusionsJSON: JSON.stringify({ senders: ['a@b.com'], domains: ['spam.test'] }),
                SelectedChannelsJSON: JSON.stringify([{ id: '19:abc@thread.tacv2', name: 'General' }]),
                AdminOptedInByUser: 'Org Admin',
                AdminOptedInAt: new Date('2026-12-01T12:00:00Z'),
                UserOptedOutAt: null,
            } as MJUserWorkSurfacePreferenceEntity;

            const onOwnerAcct = BuildAccountWorkSurfaceItems(
                makeAccount({ ID: M365_ACCT_ID.toUpperCase() }),
                makeCatalogType({}),
                allSurfaces,
                [pref]
            );
            const teamsOwner = onOwnerAcct.find((s) => s.Code === 'TeamsChat');
            expect(teamsOwner?.IsEnabled).toBe(true);
            expect(teamsOwner?.IsActiveOnOtherAccount).toBe(false);
            expect(teamsOwner?.IncludeDirectMessages).toBe(true);
            expect(teamsOwner?.DailyCostCapUSD).toBe(0.75);
            expect(teamsOwner?.ExclusionsCount).toBe(2);
            expect(teamsOwner?.SelectedChannelsCount).toBe(1);
            expect(teamsOwner?.AdminOptedInByName).toBe('Org Admin');

            const onOtherAcct = BuildAccountWorkSurfaceItems(
                makeAccount({ ID: M365_ACCT_2_ID }),
                makeCatalogType({}),
                allSurfaces,
                [pref]
            );
            const teamsOther = onOtherAcct.find((s) => s.Code === 'TeamsChat');
            expect(teamsOther?.IsEnabled).toBe(false);
            expect(teamsOther?.IsActiveOnOtherAccount).toBe(true);
            expect(teamsOther?.IncludeDirectMessages).toBe(false);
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

        it('detects missing vs granted im:history/mpim:history for Slack', () => {
            const slack = {
                SupportsDirectMessages: true,
                Code: 'Slack',
                ConnectedAccountProvider: 'Slack' as const,
            };
            expect(DetectMissingDirectMessageScopes(slack, 'channels:read,channels:history')).toEqual([
                'im:history',
                'mpim:history',
            ]);
            expect(DetectMissingDirectMessageScopes(slack, 'channels:read,im:history')).toEqual([]);
            expect(DetectMissingDirectMessageScopes(slack, 'channels:read mpim:history')).toEqual([]);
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

        it('falls back to availableScopes metadata for future chat providers', () => {
            const futureChat = {
                SupportsDirectMessages: true,
                Code: 'FutureChat',
                ConnectedAccountProvider: null,
            };
            const availableScopes = [
                { scope: 'channels:read', label: 'Channels', description: 'Read channels' },
                { scope: 'dm:read', label: 'Direct Messages', description: 'Read direct messages' },
            ];
            expect(DetectMissingDirectMessageScopes(futureChat, 'channels:read', availableScopes)).toEqual([
                'dm:read',
            ]);
            expect(DetectMissingDirectMessageScopes(futureChat, 'channels:read dm:read', availableScopes)).toEqual([]);
        });
    });

    describe('ValidateDailyCostCapInput & formatting helpers', () => {
        it('accepts valid non-negative numbers within ceiling and rejects invalid/above-ceiling values', () => {
            expect(ValidateDailyCostCapInput('0.50', { MaxCapUSD: 1.0, IsOrgAdmin: false })).toEqual({
                Valid: true,
                Value: 0.5,
            });
            expect(ValidateDailyCostCapInput('0', { MaxCapUSD: 1.0, IsOrgAdmin: false })).toEqual({
                Valid: true,
                Value: 0,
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

    describe('SaveWorkSurfacePreferenceToggle & SaveWorkSurfaceDailyCostCap', () => {
        it('creates a new preference row linked to UserConnectedAccountID with IncludeDirectMessages=false by default', async () => {
            const createdEntity = {
                UserID: '',
                WorkSurfaceTypeID: '',
                UserConnectedAccountID: null as string | null,
                IsEnabled: false,
                IncludeDirectMessages: false,
                DailyCostCapUSD: 0,
                Save: vi.fn(async () => true),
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

        it('throws LatestResult.CompleteMessage when Save() returns false (never silent)', async () => {
            const failingEntity = {
                UserID: 'user-1',
                WorkSurfaceTypeID: 'C4100001-8A2B-4E91-9D31-000000000006',
                UserConnectedAccountID: M365_ACCT_ID,
                IsEnabled: true,
                IncludeDirectMessages: false,
                DailyCostCapUSD: 1,
                Save: vi.fn(async () => false),
                LatestResult: { CompleteMessage: 'DailyCostCapUSD exceeds org ceiling', Message: 'Failed' },
            } as unknown as MJUserWorkSurfacePreferenceEntity;

            const md = {
                CurrentUser: { ID: 'user-1', Name: 'Amith', Email: 'amith@bluecypress.io', Type: 'User' },
                GetEntityObject: vi.fn(),
            } as unknown as IMetadataProvider;

            const surface = BuildAccountWorkSurfaceItems(
                makeAccount({}),
                makeCatalogType({}),
                makeAllSeededSurfaceTypes(),
                [failingEntity]
            ).find((s) => s.Code === 'TeamsChat')!;

            await expect(
                SaveWorkSurfaceDailyCostCap(md, {
                    Account: makeAccount({ ID: M365_ACCT_ID }),
                    Surface: surface,
                    DailyCostCapUSD: 5,
                })
            ).rejects.toThrow('DailyCostCapUSD exceeds org ceiling');
        });
    });
});
