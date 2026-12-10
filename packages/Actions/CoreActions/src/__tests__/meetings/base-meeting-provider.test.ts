import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RunView, type RunViewResult, type UserInfo } from '@memberjunction/core';
import {
    MEETING_PROVIDER_IDS,
    type MJActionEntity,
    type MJMeetingProviderEntity,
} from '@memberjunction/core-entities';
import { MJGlobal } from '@memberjunction/global';
import {
    BaseMeetingProvider,
    ClearZoomMeetingTokenCache,
    CreatePlatformMeeting,
    DeletePlatformMeeting,
    MeetingProviderOperationError,
    ResolveMeetingProviderDriver,
    UpdatePlatformMeeting,
    ZoomMeetingProvider,
    type IMeetingCredentialResolver,
    type ResolvedMeetingCredential,
} from '@memberjunction/meeting-providers';
import { CreatePlatformMeetingAction } from '../../custom/meetings';

function makeUser(
    id: string,
    email: string,
    name: string,
    type: UserInfo['Type'] = 'User'
): UserInfo {
    return {
        ID: id,
        Email: email,
        Name: name,
        Type: type,
        UserRoles: [],
    } as UserInfo;
}

function makeZoomProvider(overrides?: Partial<MJMeetingProviderEntity>): MJMeetingProviderEntity {
    return {
        ID: MEETING_PROVIDER_IDS.ZOOM,
        Code: 'Zoom',
        Name: 'Zoom',
        ConnectedAccountProvider: 'Zoom',
        OrgCredentialID: 'org-zoom-cred-1',
        MeetingDriverClass: 'ZoomMeetingProvider',
        TranscriptDriverClass: 'ZoomTranscriptSource',
        DefaultConfiguration: JSON.stringify({
            apiBaseUrl: 'https://api.zoom.us/v2',
            joinBeforeHost: true,
            waitingRoom: false,
        }),
        IsActive: true,
        ...overrides,
    } as MJMeetingProviderEntity;
}

function makeStaticResolver(
    credential: ResolvedMeetingCredential | null
): IMeetingCredentialResolver {
    return {
        ResolveForProvider: vi.fn(async () => credential),
    };
}

function makeActionEntity(): MJActionEntity {
    return {
        ID: 'B25E8D32-7F9C-4B42-8C23-215F9A3D0001',
        Name: 'Create Platform Meeting',
        DriverClass: 'Create Platform Meeting',
    } as MJActionEntity;
}

describe('BaseMeetingProvider & ZoomMeetingProvider (Wave 8)', () => {
    const fetchMock = vi.fn();
    const originalFetch = globalThis.fetch;

    beforeEach(() => {
        ClearZoomMeetingTokenCache();
        fetchMock.mockReset();
        globalThis.fetch = fetchMock as typeof fetch;
    });

    afterEach(() => {
        vi.restoreAllMocks();
        globalThis.fetch = originalFetch;
    });

    it('registers ZoomMeetingProvider in ClassFactory under BaseMeetingProvider', () => {
        const driver = ResolveMeetingProviderDriver('ZoomMeetingProvider');
        expect(driver).toBeInstanceOf(ZoomMeetingProvider);
        expect(driver).toBeInstanceOf(BaseMeetingProvider);
        expect(driver?.DriverKey).toBe('ZoomMeetingProvider');
        expect(driver?.ProviderDisplayName).toBe('Zoom');
    });

    it('creates a Zoom meeting using per-user OAuth (/users/me/meetings) when UserOAuth is resolved', async () => {
        const provider = makeZoomProvider();
        const user = makeUser('user-1', 'alice@example.com', 'Alice');
        const resolver = makeStaticResolver({
            Mode: 'UserOAuth',
            Provider: provider,
            UserAccessToken: 'user-zoom-access-token',
        });

        fetchMock.mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    id: 98765432101,
                    join_url: 'https://us02web.zoom.us/j/98765432101?pwd=abc',
                    start_url: 'https://us02web.zoom.us/s/98765432101?zak=xyz',
                    host_email: 'alice@example.com',
                    settings: {
                        global_dial_in_numbers: [
                            { country_name: 'US', number: '+1 555 0100' },
                        ],
                    },
                }),
                { status: 201, headers: { 'Content-Type': 'application/json' } }
            )
        );

        const driver = new ZoomMeetingProvider();
        expect(await driver.IsConfigured(provider, user, { CredentialResolver: resolver })).toBe(true);

        const result = await driver.CreateMeeting(
            provider,
            {
                Title: 'Weekly Product Sync',
                StartsAt: new Date('2026-12-10T15:00:00.000Z'),
                EndsAt: new Date('2026-12-10T15:45:00.000Z'),
                TimeZone: 'America/Chicago',
                Description: 'Review roadmap milestones',
            },
            user,
            { CredentialResolver: resolver }
        );

        expect(result.JoinURL).toBe('https://us02web.zoom.us/j/98765432101?pwd=abc');
        expect(result.ProviderMeetingID).toBe('98765432101');
        expect(result.DialInDetails).toBe('US: +1 555 0100');
        expect(result.MeetingProviderID).toBe(MEETING_PROVIDER_IDS.ZOOM);
        expect(result.CredentialMode).toBe('UserOAuth');
        expect(result.HostEmail).toBe('alice@example.com');

        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe('https://api.zoom.us/v2/users/me/meetings');
        expect(init.method).toBe('POST');
        expect((init.headers as Record<string, string>).Authorization).toBe(
            'Bearer user-zoom-access-token'
        );
        const parsedBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        expect(parsedBody.topic).toBe('Weekly Product Sync');
        expect(parsedBody.duration).toBe(45);
        expect(parsedBody.timezone).toBe('America/Chicago');
    });

    it('creates a Zoom meeting using OrgCredential (S2S OAuth) with the organizer as host and caches the token', async () => {
        const provider = makeZoomProvider();
        const user = makeUser('user-2', 'organizer@company.com', 'Organizer');
        const resolver = makeStaticResolver({
            Mode: 'OrgCredential',
            Provider: provider,
            OrgCredentialValues: {
                account_id: 'acct-123',
                client_id: 'client-456',
                client_secret: 'secret-789',
            },
        });

        fetchMock
            .mockResolvedValueOnce(
                new Response(
                    JSON.stringify({
                        access_token: 's2s-token-1',
                        token_type: 'bearer',
                        expires_in: 3600,
                    }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } }
                )
            )
            .mockResolvedValueOnce(
                new Response(
                    JSON.stringify({
                        id: '11223344556',
                        join_url: 'https://us02web.zoom.us/j/11223344556',
                    }),
                    { status: 201, headers: { 'Content-Type': 'application/json' } }
                )
            )
            // Ownership check GET before PATCH
            .mockResolvedValueOnce(
                new Response(
                    JSON.stringify({ id: '11223344556', host_email: 'organizer@company.com' }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } }
                )
            )
            .mockResolvedValueOnce(new Response(null, { status: 204 }))
            // Ownership check GET before DELETE
            .mockResolvedValueOnce(
                new Response(
                    JSON.stringify({ id: '11223344556', host_email: 'organizer@company.com' }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } }
                )
            )
            .mockResolvedValueOnce(new Response(null, { status: 404 }));

        const driver = new ZoomMeetingProvider();
        const created = await driver.CreateMeeting(
            provider,
            {
                Title: 'Architecture Review',
                StartsAt: new Date('2026-12-11T16:00:00.000Z'),
                EndsAt: new Date('2026-12-11T17:00:00.000Z'),
                Attendees: [{ Email: 'guest@company.com', FullName: 'Guest' }],
            },
            user,
            { CredentialResolver: resolver }
        );

        expect(created.CredentialMode).toBe('OrgCredential');
        expect(created.ProviderMeetingID).toBe('11223344556');
        expect(created.HostEmail).toBe('organizer@company.com');

        const [tokenUrl] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(tokenUrl).toContain('https://zoom.us/oauth/token?grant_type=account_credentials&account_id=acct-123');
        const [createUrl, createInit] = fetchMock.mock.calls[1] as [string, RequestInit];
        expect(createUrl).toBe('https://api.zoom.us/v2/users/organizer%40company.com/meetings');
        const createBody = JSON.parse(String(createInit.body)) as {
            settings?: { meeting_invitees?: Array<{ email: string }> };
        };
        expect(createBody.settings?.meeting_invitees).toEqual([{ email: 'guest@company.com' }]);

        // UpdateMeeting verifies host ownership and reuses cached S2S token (no second token call)
        await driver.UpdateMeeting(
            provider,
            '11223344556',
            {
                Title: 'Architecture Review (Moved)',
                StartsAt: new Date('2026-12-12T16:00:00.000Z'),
                EndsAt: new Date('2026-12-12T17:00:00.000Z'),
                TimeZone: 'UTC',
            },
            user,
            { CredentialResolver: resolver }
        );
        const [getForPatchUrl, getForPatchInit] = fetchMock.mock.calls[2] as [string, RequestInit];
        expect(getForPatchUrl).toBe('https://api.zoom.us/v2/meetings/11223344556');
        expect(getForPatchInit.method).toBe('GET');
        const [patchUrl, patchInit] = fetchMock.mock.calls[3] as [string, RequestInit];
        expect(patchUrl).toBe('https://api.zoom.us/v2/meetings/11223344556');
        expect(patchInit.method).toBe('PATCH');

        // DeleteMeeting verifies host ownership, treats 404 as idempotent success, and reuses cached token
        await driver.DeleteMeeting(provider, '11223344556', user, { CredentialResolver: resolver });
        const [getForDeleteUrl, getForDeleteInit] = fetchMock.mock.calls[4] as [string, RequestInit];
        expect(getForDeleteUrl).toBe('https://api.zoom.us/v2/meetings/11223344556');
        expect(getForDeleteInit.method).toBe('GET');
        const [deleteUrl, deleteInit] = fetchMock.mock.calls[5] as [string, RequestInit];
        expect(deleteUrl).toBe('https://api.zoom.us/v2/meetings/11223344556');
        expect(deleteInit.method).toBe('DELETE');
        expect(fetchMock).toHaveBeenCalledTimes(6);
    });

    it('rejects host impersonation when a non-Owner specifies a different HostEmail or has a blank Email under OrgCredential (ADV-2)', async () => {
        const provider = makeZoomProvider();
        const regularUser = makeUser('user-3', 'bob@company.com', 'Bob', 'User');
        const blankEmailUser = makeUser('user-3b', '   ', 'NoEmail', 'User');
        const resolver = makeStaticResolver({
            Mode: 'OrgCredential',
            Provider: provider,
            OrgCredentialValues: {
                account_id: 'acct-123',
                client_id: 'client-456',
                client_secret: 'secret-789',
            },
        });

        const driver = new ZoomMeetingProvider();
        await expect(
            driver.CreateMeeting(
                provider,
                {
                    Title: 'Spoofed Meeting',
                    StartsAt: new Date('2026-12-11T16:00:00.000Z'),
                    EndsAt: new Date('2026-12-11T16:30:00.000Z'),
                    HostEmail: 'ceo@company.com',
                },
                regularUser,
                { CredentialResolver: resolver }
            )
        ).rejects.toMatchObject({
            Code: 'NOT_AUTHORIZED',
        });

        // Blank-email non-Owner must fail closed even when supplying HostEmail
        await expect(
            driver.CreateMeeting(
                provider,
                {
                    Title: 'Blank Email Spoofed Meeting',
                    StartsAt: new Date('2026-12-11T16:00:00.000Z'),
                    EndsAt: new Date('2026-12-11T16:30:00.000Z'),
                    HostEmail: 'ceo@company.com',
                },
                blankEmailUser,
                { CredentialResolver: resolver }
            )
        ).rejects.toMatchObject({
            Code: 'NOT_AUTHORIZED',
        });

        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('blocks non-host UpdateMeeting and DeleteMeeting under OrgCredential to prevent account-wide IDOR (ADV-1)', async () => {
        const provider = makeZoomProvider();
        const attacker = makeUser('user-attacker', 'attacker@company.com', 'Attacker', 'User');
        const resolver = makeStaticResolver({
            Mode: 'OrgCredential',
            Provider: provider,
            OrgCredentialValues: {
                account_id: 'acct-idor',
                client_id: 'client-idor',
                client_secret: 'secret-idor',
            },
        });

        fetchMock
            .mockResolvedValueOnce(
                new Response(
                    JSON.stringify({ access_token: 's2s-tok', token_type: 'bearer', expires_in: 3600 }),
                    { status: 200 }
                )
            )
            // GET /meetings/999 for UpdateMeeting returns victim's email
            .mockResolvedValueOnce(
                new Response(
                    JSON.stringify({ id: '999', host_email: 'victim@company.com' }),
                    { status: 200 }
                )
            )
            // GET /meetings/999 for DeleteMeeting returns victim's email
            .mockResolvedValueOnce(
                new Response(
                    JSON.stringify({ id: '999', host_email: 'victim@company.com' }),
                    { status: 200 }
                )
            );

        const driver = new ZoomMeetingProvider();
        await expect(
            driver.UpdateMeeting(
                provider,
                '999',
                {
                    Title: 'Hijacked',
                    StartsAt: new Date('2026-12-12T10:00:00.000Z'),
                    EndsAt: new Date('2026-12-12T10:30:00.000Z'),
                },
                attacker,
                { CredentialResolver: resolver }
            )
        ).rejects.toMatchObject({ Code: 'NOT_AUTHORIZED' });

        await expect(
            driver.DeleteMeeting(provider, '999', attacker, { CredentialResolver: resolver })
        ).rejects.toMatchObject({ Code: 'NOT_AUTHORIZED' });

        // Only token + two GET ownership checks occurred; zero PATCH or DELETE calls sent!
        expect(fetchMock).toHaveBeenCalledTimes(3);
        const methods = fetchMock.mock.calls.map((c) => (c[1] as RequestInit).method);
        expect(methods).toEqual(['POST', 'GET', 'GET']);
    });

    it('retries transient 429 and 503-with-Retry-After on create, but does not retry ambiguous 502 (ADV-3)', async () => {
        const provider = makeZoomProvider();
        const user = makeUser('user-4', 'carol@company.com', 'Carol');
        const resolver = makeStaticResolver({
            Mode: 'UserOAuth',
            Provider: provider,
            UserAccessToken: 'tok-carol',
        });
        const sleeps: number[] = [];

        fetchMock
            .mockResolvedValueOnce(
                new Response('Rate limited', { status: 429, headers: { 'Retry-After': '0' } })
            )
            .mockResolvedValueOnce(
                new Response('Service unavailable', { status: 503, headers: { 'Retry-After': '0' } })
            )
            .mockResolvedValueOnce(
                new Response(
                    JSON.stringify({
                        id: 55566677788,
                        join_url: 'https://us02web.zoom.us/j/55566677788',
                    }),
                    { status: 201 }
                )
            );

        const driver = new ZoomMeetingProvider();
        const created = await driver.CreateMeeting(
            provider,
            {
                Title: 'Retry Test',
                StartsAt: new Date('2026-12-11T18:00:00.000Z'),
                EndsAt: new Date('2026-12-11T18:30:00.000Z'),
            },
            user,
            {
                CredentialResolver: resolver,
                Retry: {
                    MaxAttempts: 3,
                    InitialDelayMs: 50,
                    MaxDelayMs: 500,
                    SleepFn: async (ms: number) => {
                        sleeps.push(ms);
                    },
                },
            }
        );

        expect(created.ProviderMeetingID).toBe('55566677788');
        expect(fetchMock).toHaveBeenCalledTimes(3);
        expect(sleeps).toEqual([]);

        // Non-idempotent create POST must NOT retry ambiguous 502 gateway errors
        fetchMock.mockReset();
        fetchMock.mockResolvedValueOnce(new Response('Bad gateway', { status: 502 }));
        await expect(
            driver.CreateMeeting(
                provider,
                {
                    Title: 'No Retry On 502',
                    StartsAt: new Date('2026-12-11T18:00:00.000Z'),
                    EndsAt: new Date('2026-12-11T18:30:00.000Z'),
                },
                user,
                { CredentialResolver: resolver, Retry: { MaxAttempts: 3, SleepFn: async () => undefined } }
            )
        ).rejects.toMatchObject({ Code: 'PROVIDER_ERROR', Retryable: false });
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('uses zoomgov.com OAuth token host when apiBaseUrl targets Zoom for Government (ADV-5) and rejects missing S2S host (ADV-4)', async () => {
        const govProvider = makeZoomProvider({
            DefaultConfiguration: JSON.stringify({ apiBaseUrl: 'https://api.zoomgov.com/v2' }),
        });
        const ownerWithEmail = makeUser('owner-gov', 'admin@agency.gov', 'Admin', 'Owner');
        const ownerWithoutEmail = makeUser('owner-no-email', '', 'System', 'Owner');
        const resolver = makeStaticResolver({
            Mode: 'OrgCredential',
            Provider: govProvider,
            OrgCredentialValues: {
                account_id: 'gov-acct',
                client_id: 'gov-client',
                client_secret: 'gov-secret',
            },
        });

        fetchMock
            .mockResolvedValueOnce(
                new Response(
                    JSON.stringify({ access_token: 'gov-tok', token_type: 'bearer', expires_in: 3600 }),
                    { status: 200 }
                )
            )
            .mockResolvedValueOnce(
                new Response(
                    JSON.stringify({ id: 333444555, join_url: 'https://agency.zoomgov.com/j/333444555' }),
                    { status: 201 }
                )
            );

        const driver = new ZoomMeetingProvider();
        const govMeeting = await driver.CreateMeeting(
            govProvider,
            {
                Title: 'Gov Sync',
                StartsAt: new Date('2026-12-11T18:00:00.000Z'),
                EndsAt: new Date('2026-12-11T18:30:00.000Z'),
            },
            ownerWithEmail,
            { CredentialResolver: resolver }
        );
        expect(govMeeting.JoinURL).toBe('https://agency.zoomgov.com/j/333444555');
        const [govTokenUrl] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(govTokenUrl).toContain('https://zoomgov.com/oauth/token?');

        // S2S token without organizer email or configured host_user throws NOT_CONFIGURED (never /users/me)
        await expect(
            driver.CreateMeeting(
                govProvider,
                {
                    Title: 'No Host S2S',
                    StartsAt: new Date('2026-12-11T18:00:00.000Z'),
                    EndsAt: new Date('2026-12-11T18:30:00.000Z'),
                },
                ownerWithoutEmail,
                { CredentialResolver: resolver }
            )
        ).rejects.toMatchObject({ Code: 'NOT_CONFIGURED' });
    });

    it('refuses untrusted Zoom apiBaseUrl hosts to protect Bearer credentials', async () => {
        const evilProvider = makeZoomProvider({
            DefaultConfiguration: JSON.stringify({ apiBaseUrl: 'https://evil.example.com/v2' }),
        });
        const user = makeUser('user-5', 'dave@company.com', 'Dave');
        const resolver = makeStaticResolver({
            Mode: 'UserOAuth',
            Provider: evilProvider,
            UserAccessToken: 'secret-tok',
        });

        const driver = new ZoomMeetingProvider();
        await expect(
            driver.CreateMeeting(
                evilProvider,
                {
                    Title: 'SSRF Test',
                    StartsAt: new Date('2026-12-11T18:00:00.000Z'),
                    EndsAt: new Date('2026-12-11T18:30:00.000Z'),
                },
                user,
                { CredentialResolver: resolver }
            )
        ).rejects.toMatchObject({
            Code: 'PROVIDER_ERROR',
        });
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('validates input dates and returns NOT_CONFIGURED when no credentials exist', async () => {
        const provider = makeZoomProvider();
        const user = makeUser('user-6', 'erin@company.com', 'Erin');
        const driver = new ZoomMeetingProvider();

        await expect(
            driver.CreateMeeting(
                provider,
                {
                    Title: 'Backwards Meeting',
                    StartsAt: new Date('2026-12-11T19:00:00.000Z'),
                    EndsAt: new Date('2026-12-11T18:00:00.000Z'),
                },
                user,
                { CredentialResolver: makeStaticResolver(null) }
            )
        ).rejects.toMatchObject({ Code: 'INVALID_INPUT' });

        await expect(
            driver.CreateMeeting(
                provider,
                {
                    Title: 'Bad TimeZone Meeting',
                    StartsAt: new Date('2026-12-11T18:00:00.000Z'),
                    EndsAt: new Date('2026-12-11T19:00:00.000Z'),
                    TimeZone: 'Mars/Phobos',
                },
                user,
                { CredentialResolver: makeStaticResolver(null) }
            )
        ).rejects.toMatchObject({ Code: 'INVALID_INPUT' });

        await expect(
            driver.CreateMeeting(
                provider,
                {
                    Title: 'Unconfigured Meeting',
                    StartsAt: new Date('2026-12-11T18:00:00.000Z'),
                    EndsAt: new Date('2026-12-11T19:00:00.000Z'),
                },
                user,
                { CredentialResolver: makeStaticResolver(null) }
            )
        ).rejects.toMatchObject({ Code: 'NOT_CONFIGURED' });
    });

    it('supports top-level CreatePlatformMeeting / UpdatePlatformMeeting / DeletePlatformMeeting with zero Tasks dependency', async () => {
        const provider = makeZoomProvider();
        const user = makeUser('user-7', 'frank@company.com', 'Frank');
        const resolver = makeStaticResolver({
            Mode: 'UserOAuth',
            Provider: provider,
            UserAccessToken: 'tok-frank',
        });

        vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue({
            Success: true,
            Results: [provider],
        } as RunViewResult<MJMeetingProviderEntity>);

        fetchMock
            .mockResolvedValueOnce(
                new Response(
                    JSON.stringify({
                        id: 77788899900,
                        join_url: 'https://us02web.zoom.us/j/77788899900',
                    }),
                    { status: 201 }
                )
            )
            .mockResolvedValueOnce(new Response(null, { status: 204 }))
            .mockResolvedValueOnce(new Response(null, { status: 204 }));

        const created = await CreatePlatformMeeting(
            { MeetingProviderCode: 'Zoom' },
            {
                Title: 'Standalone Core Meeting',
                StartsAt: new Date('2026-12-15T14:00:00.000Z'),
                EndsAt: new Date('2026-12-15T14:30:00.000Z'),
            },
            user,
            { CredentialResolver: resolver }
        );
        expect(created.JoinURL).toBe('https://us02web.zoom.us/j/77788899900');

        await UpdatePlatformMeeting(
            { MeetingProviderID: MEETING_PROVIDER_IDS.ZOOM },
            created.ProviderMeetingID,
            {
                Title: 'Standalone Core Meeting (Updated)',
                StartsAt: new Date('2026-12-15T15:00:00.000Z'),
                EndsAt: new Date('2026-12-15T15:30:00.000Z'),
            },
            user,
            { CredentialResolver: resolver }
        );

        await DeletePlatformMeeting(
            { MeetingProviderCode: 'Zoom' },
            created.ProviderMeetingID,
            user,
            { CredentialResolver: resolver }
        );
        expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it('runs thin Create Platform Meeting action cleanly and maps outputs & errors', async () => {
        const provider = makeZoomProvider();
        const user = makeUser('user-8', 'grace@company.com', 'Grace');

        vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue({
            Success: true,
            Results: [provider],
        } as RunViewResult<MJMeetingProviderEntity>);

        const createSpy = vi
            .spyOn(ZoomMeetingProvider.prototype, 'CreateMeeting')
            .mockResolvedValueOnce({
                JoinURL: 'https://us02web.zoom.us/j/44455566677',
                ProviderMeetingID: '44455566677',
                DialInDetails: 'US: +1 555 0199',
                StartURL: null,
                MeetingProviderID: MEETING_PROVIDER_IDS.ZOOM,
                CredentialMode: 'UserOAuth',
                HostEmail: 'grace@company.com',
            })
            .mockRejectedValueOnce(
                new MeetingProviderOperationError('NOT_CONFIGURED', 'Missing Zoom credentials')
            );

        const action = MJGlobal.Instance.ClassFactory.CreateInstance<CreatePlatformMeetingAction>(
            CreatePlatformMeetingAction,
            undefined
        ) ?? new CreatePlatformMeetingAction();

        const ok = await action.Run({
            Action: makeActionEntity(),
            ContextUser: user,
            Filters: [],
            Params: [
                { Name: 'MeetingProviderCode', Value: 'Zoom', Type: 'Input' },
                { Name: 'Title', Value: 'Action Scheduled Call', Type: 'Input' },
                { Name: 'StartsAt', Value: '2026-12-16T10:00:00.000Z', Type: 'Input' },
                { Name: 'EndsAt', Value: '2026-12-16T10:30:00.000Z', Type: 'Input' },
            ],
        });

        expect(ok.Success).toBe(true);
        expect(ok.ResultCode).toBe('SUCCESS');
        expect(ok.Params?.find((p) => p.Name === 'JoinURL')?.Value).toBe(
            'https://us02web.zoom.us/j/44455566677'
        );
        expect(ok.Params?.find((p) => p.Name === 'ProviderMeetingID')?.Value).toBe('44455566677');
        expect(ok.Params?.find((p) => p.Name === 'CredentialMode')?.Value).toBe('UserOAuth');

        const notConfigured = await action.Run({
            Action: makeActionEntity(),
            ContextUser: user,
            Filters: [],
            Params: [
                { Name: 'MeetingProviderCode', Value: 'Zoom', Type: 'Input' },
                { Name: 'Title', Value: 'Action Scheduled Call', Type: 'Input' },
                { Name: 'StartsAt', Value: '2026-12-16T10:00:00.000Z', Type: 'Input' },
                { Name: 'EndsAt', Value: '2026-12-16T10:30:00.000Z', Type: 'Input' },
            ],
        });

        expect(notConfigured.Success).toBe(false);
        expect(notConfigured.ResultCode).toBe('NOT_CONFIGURED');
        expect(createSpy).toHaveBeenCalledTimes(2);
    });

    it('F26: omits StartURL when an Owner creates a meeting on behalf of another host, and sanitizes upstream provider error bodies', async () => {
        const provider = makeZoomProvider();
        const owner = makeUser('owner-1', 'admin@company.com', 'Admin Owner', 'Owner');
        const resolver = makeStaticResolver({
            Mode: 'OrgCredential',
            Provider: provider,
            OrgCredentialValues: {
                account_id: 'acct-f26',
                client_id: 'client-f26',
                client_secret: 'secret-f26',
            },
        });

        fetchMock
            .mockResolvedValueOnce(
                new Response(JSON.stringify({ access_token: 'tok-f26', expires_in: 3600 }), { status: 200 })
            )
            .mockResolvedValueOnce(
                new Response(
                    JSON.stringify({
                        id: 222333444,
                        join_url: 'https://us02web.zoom.us/j/222333444',
                        start_url: 'https://us02web.zoom.us/s/222333444?zak=SUPER_SECRET_HOST_ZAK',
                        host_email: 'ceo@company.com',
                    }),
                    { status: 201 }
                )
            );

        const driver = new ZoomMeetingProvider();
        const delegated = await driver.CreateMeeting(
            provider,
            {
                Title: 'Delegated Executive Call',
                StartsAt: new Date('2026-12-12T10:00:00.000Z'),
                EndsAt: new Date('2026-12-12T10:30:00.000Z'),
                HostEmail: 'ceo@company.com',
            },
            owner,
            { CredentialResolver: resolver }
        );
        expect(delegated.HostEmail).toBe('ceo@company.com');
        expect(delegated.StartURL).toBeNull();

        // Provider error body must NOT be echoed to callers
        fetchMock.mockResolvedValueOnce(
            new Response('{"secret_internal_error":"LEAKED_UPSTREAM_DETAILS_999"}', { status: 400 })
        );
        await expect(
            driver.CreateMeeting(
                provider,
                {
                    Title: 'Error Leak Check',
                    StartsAt: new Date('2026-12-12T11:00:00.000Z'),
                    EndsAt: new Date('2026-12-12T11:30:00.000Z'),
                    HostEmail: 'admin@company.com',
                },
                owner,
                { CredentialResolver: resolver }
            )
        ).rejects.toSatisfy((err: Error) => {
            expect(err.message).toContain('400');
            expect(err.message).not.toContain('LEAKED_UPSTREAM_DETAILS_999');
            return true;
        });
    });
});
