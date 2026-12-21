import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RunView, type RunViewResult, type UserInfo } from '@memberjunction/core';
import {
    MEETING_PROVIDER_IDS,
    type MJMeetingProviderAccountEntity,
    type MJMeetingProviderEntity,
} from '@memberjunction/core-entities';
import { CredentialEngine } from '@memberjunction/credentials';
import { UserCache } from '@memberjunction/generic-database-provider';
import {
    DefaultMeetingCredentialResolver,
    MeetingProviderEngine,
    MEETING_PROVIDER_ACCOUNT_ENTITY_NAME,
} from '../index.js';

function makeUser(id: string, email: string): UserInfo {
    return { ID: id, Email: email, Name: email } as UserInfo;
}

function makeProvider(overrides: Partial<MJMeetingProviderEntity> = {}): MJMeetingProviderEntity {
    return {
        ID: MEETING_PROVIDER_IDS.ZOOM,
        Code: 'Zoom',
        Name: 'Zoom',
        ConnectedAccountProvider: 'Zoom',
        OrgCredentialID: 'LEGACY-ORG-CRED-0001',
        TranscriptDriverClass: 'ZoomTranscriptSource',
        IsActive: true,
        ...overrides,
    } as MJMeetingProviderEntity;
}

function makeAccount(
    overrides: Partial<MJMeetingProviderAccountEntity> = {}
): MJMeetingProviderAccountEntity {
    return {
        ID: '11111111-1111-4111-8111-111111111111',
        MeetingProviderID: MEETING_PROVIDER_IDS.ZOOM,
        CredentialID: 'ACCT-CRED-DEFAULT-0001',
        Name: 'Corporate Zoom',
        Status: 'Active',
        IsDefault: true,
        DefaultStorageAccountID: '22222222-2222-4222-8222-222222222222',
        DefaultBaseDirectory: 'meetings/zoom',
        Configuration: JSON.stringify({
            DefaultMediaSelection: 'audio',
            DirectoryMode: 'per-meeting',
            AppendDate: true,
        }),
        ...overrides,
    } as MJMeetingProviderAccountEntity;
}

describe('MeetingProviderEngine', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('resolves providers and accounts with case-insensitive UUID and name/code lookups', () => {
        const engine = MeetingProviderEngine.Instance;
        const zoomProvider = makeProvider({ ID: MEETING_PROVIDER_IDS.ZOOM.toUpperCase(), Code: 'Zoom' });
        const teamsProvider = makeProvider({
            ID: MEETING_PROVIDER_IDS.MICROSOFT_TEAMS.toLowerCase(),
            Code: 'Teams',
            Name: 'Microsoft Teams',
        });
        const defaultZoom = makeAccount({
            ID: 'AAAAAAAA-1111-4111-8111-111111111111',
            MeetingProviderID: MEETING_PROVIDER_IDS.ZOOM.toLowerCase(),
            Name: 'Corporate Zoom',
            Status: 'Active',
            IsDefault: true,
        });
        const secondaryZoom = makeAccount({
            ID: 'BBBBBBBB-1111-4111-8111-111111111111',
            MeetingProviderID: MEETING_PROVIDER_IDS.ZOOM.toUpperCase(),
            Name: 'EMEA Zoom',
            Status: 'Active',
            IsDefault: false,
        });
        const inactiveZoom = makeAccount({
            ID: 'CCCCCCCC-1111-4111-8111-111111111111',
            MeetingProviderID: MEETING_PROVIDER_IDS.ZOOM.toUpperCase(),
            Name: 'Retired Zoom',
            Status: 'Inactive',
            IsDefault: true,
        });

        vi.spyOn(engine, 'Providers', 'get').mockReturnValue([zoomProvider, teamsProvider]);
        vi.spyOn(engine, 'Accounts', 'get').mockReturnValue([defaultZoom, secondaryZoom, inactiveZoom]);

        expect(engine.GetProviderByID(MEETING_PROVIDER_IDS.ZOOM.toLowerCase())?.Code).toBe('Zoom');
        expect(engine.GetProviderByCode('  teams  ')?.Name).toBe('Microsoft Teams');
        expect(engine.GetAccountByID('aaaaaaaa-1111-4111-8111-111111111111')?.Name).toBe('Corporate Zoom');
        expect(engine.GetAccountByName('emea zoom')?.ID).toBe(secondaryZoom.ID);

        const active = engine.GetActiveAccountsForProvider(MEETING_PROVIDER_IDS.ZOOM);
        expect(active).toHaveLength(2);
        expect(active.map((a) => a.Name)).toEqual(['Corporate Zoom', 'EMEA Zoom']);

        expect(engine.GetDefaultAccountForProvider(MEETING_PROVIDER_IDS.ZOOM)?.ID).toBe(defaultZoom.ID);
        expect(engine.GetDefaultAccountForProvider(MEETING_PROVIDER_IDS.MICROSOFT_TEAMS)).toBeUndefined();

        const parsedCfg = engine.ParseAccountConfiguration(defaultZoom);
        expect(parsedCfg.DefaultMediaSelection).toBe('audio');
        expect(parsedCfg.DirectoryMode).toBe('per-meeting');
        expect(engine.ParseAccountConfiguration({ Configuration: 'not-json' })).toEqual({});
    });
});

describe('DefaultMeetingCredentialResolver 4-tier precedence', () => {
    const systemUser = makeUser('SYS-0001', 'system@mj.local');
    const caller = makeUser('USER-0001', 'alice@corp.example');

    beforeEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(systemUser);
        vi.spyOn(CredentialEngine.Instance, 'Config').mockResolvedValue();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('Tier 2: prefers explicit MeetingProviderAccountID over default account and legacy OrgCredentialID', async () => {
        const explicitAccount = makeAccount({
            ID: 'DDDDDDDD-1111-4111-8111-111111111111',
            CredentialID: 'CRED-EXPLICIT-01',
            IsDefault: false,
            Status: 'Active',
        });

        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params) => {
            if (params.EntityName === 'MJ: User Connected Accounts') {
                return { Success: true, Results: [] } as unknown as RunViewResult;
            }
            if (params.EntityName === MEETING_PROVIDER_ACCOUNT_ENTITY_NAME) {
                return { Success: true, Results: [explicitAccount] } as unknown as RunViewResult;
            }
            return { Success: true, Results: [] } as unknown as RunViewResult;
        });

        const getCredSpy = vi
            .spyOn(CredentialEngine.Instance, 'GetCredential')
            .mockImplementation(async (_name, opts) => ({
                values: { resolvedFrom: opts?.credentialId ?? 'none' },
            }) as never);

        const resolver = new DefaultMeetingCredentialResolver();
        const resolved = await resolver.ResolveForProvider(makeProvider(), caller, {
            MeetingProviderAccountID: explicitAccount.ID,
        });

        expect(resolved?.Mode).toBe('OrgCredential');
        expect(resolved?.ProviderAccount?.ID).toBe(explicitAccount.ID);
        expect(resolved?.OrgCredentialValues?.resolvedFrom).toBe('CRED-EXPLICIT-01');
        expect(getCredSpy).toHaveBeenCalledWith(
            '',
            expect.objectContaining({ credentialId: 'CRED-EXPLICIT-01' })
        );
    });

    it('Tier 2 fails closed when explicit MeetingProviderAccountID belongs to another provider or is inactive', async () => {
        const wrongProviderAccount = makeAccount({
            ID: 'EEEEEEEE-1111-4111-8111-111111111111',
            MeetingProviderID: MEETING_PROVIDER_IDS.MICROSOFT_TEAMS,
            CredentialID: 'CRED-TEAMS-01',
        });

        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params) => {
            if (params.EntityName === MEETING_PROVIDER_ACCOUNT_ENTITY_NAME) {
                return { Success: true, Results: [wrongProviderAccount] } as unknown as RunViewResult;
            }
            return { Success: true, Results: [] } as unknown as RunViewResult;
        });

        const getCredSpy = vi.spyOn(CredentialEngine.Instance, 'GetCredential');

        const resolver = new DefaultMeetingCredentialResolver();
        const resolved = await resolver.ResolveForProvider(makeProvider(), caller, {
            MeetingProviderAccountID: wrongProviderAccount.ID,
        });

        expect(resolved).toBeNull();
        expect(getCredSpy).not.toHaveBeenCalled();
    });

    it('Tier 3: resolves default active MeetingProviderAccount before legacy MeetingProvider.OrgCredentialID', async () => {
        const defaultAccount = makeAccount({
            ID: 'FFFFFFFF-1111-4111-8111-111111111111',
            CredentialID: 'CRED-DEFAULT-ACCOUNT',
            Status: 'Active',
            IsDefault: true,
        });

        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params) => {
            if (params.EntityName === MEETING_PROVIDER_ACCOUNT_ENTITY_NAME) {
                return { Success: true, Results: [defaultAccount] } as unknown as RunViewResult;
            }
            return { Success: true, Results: [] } as unknown as RunViewResult;
        });

        vi.spyOn(CredentialEngine.Instance, 'GetCredential').mockImplementation(async (_name, opts) => ({
            values: { resolvedFrom: opts?.credentialId ?? 'none' },
        }) as never);

        const resolver = new DefaultMeetingCredentialResolver();
        const resolved = await resolver.ResolveForProvider(makeProvider(), caller);

        expect(resolved?.Mode).toBe('OrgCredential');
        expect(resolved?.ProviderAccount?.ID).toBe(defaultAccount.ID);
        expect(resolved?.OrgCredentialValues?.resolvedFrom).toBe('CRED-DEFAULT-ACCOUNT');
    });

    it('Tier 4: falls back to legacy MeetingProvider.OrgCredentialID when no default account exists', async () => {
        vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue({
            Success: true,
            Results: [],
        } as unknown as RunViewResult);

        vi.spyOn(CredentialEngine.Instance, 'GetCredential').mockImplementation(async (_name, opts) => ({
            values: { resolvedFrom: opts?.credentialId ?? 'none' },
        }) as never);

        const resolver = new DefaultMeetingCredentialResolver();
        const resolved = await resolver.ResolveForProvider(makeProvider(), caller);

        expect(resolved?.Mode).toBe('OrgCredential');
        expect(resolved?.ProviderAccount).toBeUndefined();
        expect(resolved?.OrgCredentialValues?.resolvedFrom).toBe('LEGACY-ORG-CRED-0001');
    });
});
