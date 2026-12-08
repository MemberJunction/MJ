import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import {
    IsDirectMessageChannelId,
    ResolveRequiredScopesForWorkSurface,
    type MJUserConnectedAccountEntity,
    type MJUserWorkSurfacePreferenceEntity,
    type MJWorkSurfaceTypeEntity,
    WORK_SURFACE_TYPE_IDS,
} from '@memberjunction/core-entities';
import {
    BaseWorkSurfaceSource,
    ChannelMembershipTruncatedError,
    GoogleChatSurface,
    IsSafeTeamsPathSegment,
    IsVerifiedNonDmGoogleChatSpace,
    NormalizeGoogleChatSpaceName,
    ParseGoogleChatMessageKey,
    ParseTeamsChannelRef,
    ResolveWorkSurfaceDriver,
    TeamsChatSurface,
    type IWorkActivityStore,
    type IWorkSurfaceOAuthResolver,
    type ObservedWorkSurfaceItem,
} from '../work-surfaces';

const ALICE_ID = '22222222-2222-4222-8222-222222222222';
const ACCT_GOOGLE_ID = '66666666-6666-4666-8666-666666666669';

function makeUser(): UserInfo {
    return {
        ID: ALICE_ID,
        Email: 'alice@company.com',
        Name: 'Alice',
        Type: 'User',
        IsActive: true,
        UserRoles: [],
    } as UserInfo;
}

function makeGoogleChatSurfaceType(): MJWorkSurfaceTypeEntity {
    return {
        ID: WORK_SURFACE_TYPE_IDS.GOOGLE_CHAT,
        Code: 'GoogleChat',
        Name: 'Google Chat',
        Category: 'Chat',
        ConnectedAccountProvider: 'Google',
        DriverClass: 'GoogleChatSurface',
        SupportsChannelSelection: true,
        SupportsDirectMessages: true,
        SupportsPushNotifications: false,
        IsEnabledForOrg: true,
        DefaultDailyCostCapUSD: 1.0,
        IsActive: true,
    } as MJWorkSurfaceTypeEntity;
}

function makePreference(
    overrides?: Partial<MJUserWorkSurfacePreferenceEntity>
): MJUserWorkSurfacePreferenceEntity {
    return {
        ID: `pref-${WORK_SURFACE_TYPE_IDS.GOOGLE_CHAT}`,
        UserID: ALICE_ID,
        WorkSurfaceTypeID: WORK_SURFACE_TYPE_IDS.GOOGLE_CHAT,
        UserConnectedAccountID: ACCT_GOOGLE_ID,
        IsEnabled: true,
        IncludeDirectMessages: false,
        SelectedChannelsJSON: null,
        ExclusionsJSON: null,
        DailyCostCapUSD: 1.0,
        DailySpendUSD: 0,
        DailySpendDate: null,
        SyncCursor: null,
        SubscriptionID: null,
        LastSyncedAt: null,
        LastError: null,
        Save: vi.fn(async () => true),
        ...overrides,
    } as MJUserWorkSurfacePreferenceEntity;
}

function makeOAuthResolver(): IWorkSurfaceOAuthResolver {
    return {
        ResolveForPreference: vi.fn(async () => ({
            ConnectedAccount: {
                ID: ACCT_GOOGLE_ID,
                UserID: ALICE_ID,
                TypeID: '152F51CD-B915-4F9A-8294-38B677A2BCBD',
                Type: 'Google',
                Status: 'Connected',
                ExternalAccountID: '1000012345',
            } as MJUserConnectedAccountEntity,
            AccessToken: 'ya29.test-google-token',
        })),
    };
}

function makeStore(): IWorkActivityStore & {
    Rows: Array<{ Key: string; Summary: string; Item: ObservedWorkSurfaceItem }>;
} {
    const rows: Array<{ Key: string; Summary: string; Item: ObservedWorkSurfaceItem }> = [];
    return {
        Rows: rows,
        ExistsByExternalKey: vi.fn(async (_o, _s, k) => rows.some((r) => r.Key === k)),
        IsPreferenceStillEnabled: vi.fn(async () => true),
        InsertActivity: vi.fn(async (input) => {
            rows.push({
                Key: input.Item.ExternalItemKey,
                Summary: input.Summary,
                Item: input.Item,
            });
            return `act-${rows.length}`;
        }),
    };
}

function jsonResponse(payload: unknown, status = 200): Response {
    return new Response(JSON.stringify(payload), {
        status,
        headers: { 'Content-Type': 'application/json' },
    });
}

describe('GoogleChatSurface (BaseWorkSurfaceSource)', () => {
    const fetchMock = vi.fn();
    const originalFetch = globalThis.fetch;

    beforeEach(() => {
        vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-08T12:00:00Z'));
        fetchMock.mockReset();
        globalThis.fetch = fetchMock as typeof fetch;
    });

    afterEach(() => {
        vi.restoreAllMocks();
        globalThis.fetch = originalFetch;
    });

    it('registers GoogleChatSurface, maps required scopes, and validates space/message keys safely', () => {
        expect(ResolveWorkSurfaceDriver('GoogleChatSurface')).toBeInstanceOf(GoogleChatSurface);
        expect(ResolveWorkSurfaceDriver('GoogleChatSurface')).toBeInstanceOf(BaseWorkSurfaceSource);

        expect(ResolveRequiredScopesForWorkSurface('GoogleChat')).toEqual([
            'https://www.googleapis.com/auth/chat.spaces.readonly',
            'https://www.googleapis.com/auth/chat.messages.readonly',
        ]);

        expect(NormalizeGoogleChatSpaceName('spaces/AAAABBBB')).toBe('spaces/AAAABBBB');
        expect(NormalizeGoogleChatSpaceName('D12345')).toBe('spaces/D12345');
        expect(NormalizeGoogleChatSpaceName('spaces/../secret')).toBeNull();
        expect(NormalizeGoogleChatSpaceName('spaces/a/b')).toBeNull();
        expect(NormalizeGoogleChatSpaceName('')).toBeNull();

        expect(ParseGoogleChatMessageKey('spaces/AAA/messages/msg-1.1')).toEqual({
            SpaceName: 'spaces/AAA',
            SpaceID: 'AAA',
            MessageID: 'msg-1.1',
            FullName: 'spaces/AAA/messages/msg-1.1',
        });
        expect(ParseGoogleChatMessageKey('spaces/../messages/m1')).toBeNull();

        // Google Chat spaces whose token begins with 'D' are NOT misclassified as Slack DMs
        expect(IsDirectMessageChannelId('spaces/D12345')).toBe(false);
        expect(IsDirectMessageChannelId('dm:spaces/D12345')).toBe(true);
    });

    it('fails closed with zero API calls when no spaces are selected and IncludeDirectMessages is false', async () => {
        const res = await new GoogleChatSurface().SyncForUserPreference(
            makeGoogleChatSurfaceType(),
            makePreference({ SelectedChannelsJSON: null, IncludeDirectMessages: false }),
            makeUser(),
            { OAuthResolver: makeOAuthResolver(), ActivityStore: makeStore(), Now: new Date('2026-12-08T12:00:00Z') }
        );

        expect(res.Status).toBe('Synced');
        expect(res.ItemsFetched).toBe(0);
        expect(res.ItemsRecorded).toBe(0);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('syncs opted-in spaces, detects mentions, skips DM spaces placed in SelectedChannelsJSON, and stores summary-only records', async () => {
        const pref = makePreference({
            SelectedChannelsJSON: JSON.stringify([
                { id: 'spaces/AAA_ENG', name: 'Engineering' },
                { id: 'spaces/DDD_SECRET_DM', name: 'Hidden DM' },
            ]),
            IncludeDirectMessages: false,
        });
        const store = makeStore();

        fetchMock.mockImplementation(async (rawUrl: string | URL) => {
            const url = String(rawUrl);
            if (url === 'https://chat.googleapis.com/v1/spaces/AAA_ENG') {
                return jsonResponse({ name: 'spaces/AAA_ENG', spaceType: 'SPACE', displayName: 'Engineering' });
            }
            if (url === 'https://chat.googleapis.com/v1/spaces/DDD_SECRET_DM') {
                return jsonResponse({ name: 'spaces/DDD_SECRET_DM', spaceType: 'DIRECT_MESSAGE' });
            }
            if (url.startsWith('https://chat.googleapis.com/v1/spaces/AAA_ENG/messages?')) {
                return jsonResponse({
                    messages: [
                        {
                            name: 'spaces/AAA_ENG/messages/m1',
                            createTime: '2026-12-08T11:30:00Z',
                            text: 'SECRET RAW BODY THAT MUST NEVER APPEAR IN WORK ACTIVITY SUMMARY: please wire $500k immediately',
                            sender: { name: 'users/999', displayName: 'Bob' },
                            thread: { name: 'spaces/AAA_ENG/threads/t1' },
                            annotations: [
                                { type: 'USER_MENTION', userMention: { user: { name: 'users/1000012345' } } },
                            ],
                        },
                        {
                            name: 'spaces/AAA_ENG/messages/m2',
                            createTime: '2026-12-08T11:31:00Z',
                            deleteTime: '2026-12-08T11:32:00Z',
                            text: 'deleted message',
                        },
                    ],
                });
            }
            throw new Error(`Unexpected URL: ${url}`);
        });

        const res = await new GoogleChatSurface().SyncForUserPreference(
            makeGoogleChatSurfaceType(),
            pref,
            makeUser(),
            { OAuthResolver: makeOAuthResolver(), ActivityStore: store, Now: new Date('2026-12-08T12:00:00Z') }
        );

        expect(res.Status).toBe('Synced');
        expect(res.ItemsRecorded).toBe(1);
        expect(store.Rows).toHaveLength(1);
        expect(store.Rows[0].Key).toBe('spaces/AAA_ENG/messages/m1');
        expect(store.Rows[0].Item.ActivityKind).toBe('Mention');
        // R2: raw message body MUST NOT be persisted in WorkActivity.Summary
        expect(store.Rows[0].Summary).not.toContain('SECRET RAW BODY');
        expect(store.Rows[0].Summary).not.toContain('$500k');
        expect(pref.SyncCursor).toBe('gchat-v1:2026-12-08T12:00:00.000Z');
        // Never fetched messages for the DM space smuggled into SelectedChannelsJSON
        expect(fetchMock.mock.calls.some(([u]) => String(u).includes('spaces/DDD_SECRET_DM/messages'))).toBe(false);
    });

    it('polls DM and group chat spaces only when IncludeDirectMessages is true', async () => {
        const pref = makePreference({
            SelectedChannelsJSON: null,
            IncludeDirectMessages: true,
        });
        const store = makeStore();

        fetchMock.mockImplementation(async (rawUrl: string | URL) => {
            const url = String(rawUrl);
            if (url.startsWith('https://chat.googleapis.com/v1/spaces?')) {
                return jsonResponse({
                    spaces: [
                        { name: 'spaces/SPACE_1', spaceType: 'SPACE', displayName: 'General' },
                        { name: 'spaces/DM_1', spaceType: 'DIRECT_MESSAGE', displayName: 'Alice & Bob' },
                    ],
                });
            }
            if (url.startsWith('https://chat.googleapis.com/v1/spaces/DM_1/messages?')) {
                return jsonResponse({
                    messages: [
                        {
                            name: 'spaces/DM_1/messages/dm-msg-1',
                            createTime: '2026-12-08T11:45:00Z',
                            text: 'Quick private note',
                            sender: { name: 'users/555', displayName: 'Bob' },
                        },
                    ],
                });
            }
            throw new Error(`Unexpected URL: ${url}`);
        });

        const res = await new GoogleChatSurface().SyncForUserPreference(
            makeGoogleChatSurfaceType(),
            pref,
            makeUser(),
            { OAuthResolver: makeOAuthResolver(), ActivityStore: store, Now: new Date('2026-12-08T12:00:00Z') }
        );

        expect(res.Status).toBe('Synced');
        expect(res.ItemsRecorded).toBe(1);
        expect(store.Rows[0].Item.ActivityKind).toBe('Direct Message');
        expect(store.Rows[0].Item.IsDirectMessage).toBe(true);
    });

    it('freezes passEnd across bounded drain cursors and isolates permanent vs transient errors', async () => {
        const pref = makePreference({
            SelectedChannelsJSON: JSON.stringify([
                { id: 'spaces/A_BROKEN_404', name: 'Deleted' },
                { id: 'spaces/B_HEALTHY', name: 'Healthy' },
                { id: 'spaces/C_THROTTLED', name: 'Throttled' },
            ]),
        });
        const store = makeStore();

        fetchMock.mockImplementation(async (rawUrl: string | URL) => {
            const url = String(rawUrl);
            if (url === 'https://chat.googleapis.com/v1/spaces/A_BROKEN_404') {
                return jsonResponse({ error: { status: 'NOT_FOUND' } }, 404);
            }
            if (url === 'https://chat.googleapis.com/v1/spaces/B_HEALTHY') {
                return jsonResponse({ name: 'spaces/B_HEALTHY', spaceType: 'SPACE', displayName: 'Healthy' });
            }
            if (url.startsWith('https://chat.googleapis.com/v1/spaces/B_HEALTHY/messages?')) {
                return jsonResponse({
                    messages: [
                        {
                            name: 'spaces/B_HEALTHY/messages/m1',
                            createTime: '2026-12-08T11:20:00Z',
                            text: 'All good',
                            sender: { name: 'users/22', displayName: 'Dana' },
                        },
                    ],
                });
            }
            if (url === 'https://chat.googleapis.com/v1/spaces/C_THROTTLED') {
                return jsonResponse({ error: { status: 'RESOURCE_EXHAUSTED' } }, 429);
            }
            throw new Error(`Unexpected URL: ${url}`);
        });

        const res = await new GoogleChatSurface().SyncForUserPreference(
            makeGoogleChatSurfaceType(),
            pref,
            makeUser(),
            { OAuthResolver: makeOAuthResolver(), ActivityStore: store, Now: new Date('2026-12-08T12:00:00Z') }
        );

        // 404 skipped permanently, healthy space recorded, 429 checkpointed at C_THROTTLED with frozen passEnd
        expect(res.Status).toBe('Synced');
        expect(res.ItemsRecorded).toBe(1);
        expect(pref.SyncCursor).toContain('|drain:2026-12-08T12:00:00.000Z|c%3Aspaces%2FC_THROTTLED|');
        expect((pref.SyncCursor ?? '').length).toBeLessThan(1000);
    });

    it('ListChannelMemberIdentities returns full roster and fails closed on pagination truncation or blank space', async () => {
        const surface = new GoogleChatSurface();
        const oauth = {
            ConnectedAccount: { ID: ACCT_GOOGLE_ID } as MJUserConnectedAccountEntity,
            AccessToken: 'ya29.test-token',
        };

        await expect(surface.ListChannelMemberIdentities(oauth, '')).rejects.toThrow();

        fetchMock.mockResolvedValueOnce(
            jsonResponse({
                memberships: [
                    { name: 'spaces/AAA/members/1', member: { name: 'users/1', displayName: 'Alice', type: 'HUMAN' } },
                    { name: 'spaces/AAA/members/2', member: { name: 'users/2', displayName: 'DeployBot', type: 'BOT' } },
                ],
            })
        );
        const members = await surface.ListChannelMemberIdentities(oauth, 'spaces/AAA');
        expect(members).toEqual([
            { PlatformUserID: 'users/1', Email: null, DisplayName: 'Alice', IsBot: false },
            { PlatformUserID: 'users/2', Email: null, DisplayName: 'DeployBot', IsBot: true },
        ]);

        // Exceeding MAX_CHANNEL_MEMBER_PAGES must throw ChannelMembershipTruncatedError fail-closed
        fetchMock.mockImplementation(async () =>
            jsonResponse({
                memberships: [{ name: 'spaces/BIG/members/x', member: { name: 'users/x', type: 'HUMAN' } }],
                nextPageToken: 'still-more-pages',
            })
        );
        await expect(surface.ListChannelMemberIdentities(oauth, 'spaces/BIG')).rejects.toBeInstanceOf(
            ChannelMembershipTruncatedError
        );
    });

    it('VerifyNotification enforces constant-time token check and extracts Pub/Sub message keys', async () => {
        const surface = new GoogleChatSurface();
        const pubsubData = Buffer.from(
            JSON.stringify({ message: { name: 'spaces/AAA/messages/msg99' } }),
            'utf8'
        ).toString('base64');
        const body = JSON.stringify({ subscription: 'sub-1', message: { data: pubsubData } });

        const missingSecret = await surface.VerifyNotification({ 'x-mj-googlechat-token': 'abc' }, body, '');
        expect(missingSecret.Valid).toBe(false);

        const wrongToken = await surface.VerifyNotification({ 'x-mj-googlechat-token': 'wrong' }, body, 'secret-123');
        expect(wrongToken.Valid).toBe(false);

        const ok = await surface.VerifyNotification({ 'X-MJ-GoogleChat-Token': 'secret-123' }, body, 'secret-123');
        expect(ok.Valid).toBe(true);
        expect(ok.ExternalItemKeys).toEqual(['spaces/AAA/messages/msg99']);
        expect(ok.SubscriptionExternalID).toBe('sub-1');
    });

    it('rejects missing or SPACE_TYPE_UNSPECIFIED spaces fail-closed and honors live spaces.get displayName exclusions', async () => {
        expect(IsVerifiedNonDmGoogleChatSpace(undefined)).toBe(false);
        expect(IsVerifiedNonDmGoogleChatSpace({})).toBe(false);
        expect(IsVerifiedNonDmGoogleChatSpace({ spaceType: 'SPACE_TYPE_UNSPECIFIED' })).toBe(false);
        expect(IsVerifiedNonDmGoogleChatSpace({ spaceType: 'DIRECT_MESSAGE' })).toBe(false);
        expect(IsVerifiedNonDmGoogleChatSpace({ spaceType: 'GROUP_CHAT' })).toBe(false);
        expect(IsVerifiedNonDmGoogleChatSpace({ spaceType: 'SPACE', singleUserBotDm: true })).toBe(false);
        expect(IsVerifiedNonDmGoogleChatSpace({ spaceType: 'SPACE' })).toBe(true);
        expect(IsVerifiedNonDmGoogleChatSpace({ type: 'ROOM' })).toBe(true);

        // SelectedChannelsJSON omits name, but spaces.get returns displayName matching ExclusionsJSON.channels
        const pref = makePreference({
            SelectedChannelsJSON: JSON.stringify([
                { id: 'spaces/AAA_EXCLUDED_BY_NAME' },
                { id: 'spaces/AAA_UNSPECIFIED' },
            ]),
            ExclusionsJSON: JSON.stringify({ channels: ['Executive Compensation'] }),
            IncludeDirectMessages: false,
        });
        const store = makeStore();

        fetchMock.mockImplementation(async (rawUrl: string | URL) => {
            const url = String(rawUrl);
            if (url === 'https://chat.googleapis.com/v1/spaces/AAA_EXCLUDED_BY_NAME') {
                return jsonResponse({
                    name: 'spaces/AAA_EXCLUDED_BY_NAME',
                    spaceType: 'SPACE',
                    displayName: 'Executive Compensation',
                });
            }
            if (url === 'https://chat.googleapis.com/v1/spaces/AAA_UNSPECIFIED') {
                return jsonResponse({
                    name: 'spaces/AAA_UNSPECIFIED',
                    spaceType: 'SPACE_TYPE_UNSPECIFIED',
                    displayName: 'Unknown Space',
                });
            }
            throw new Error(`Must not fetch messages for excluded or unverified space: ${url}`);
        });

        const res = await new GoogleChatSurface().SyncForUserPreference(
            makeGoogleChatSurfaceType(),
            pref,
            makeUser(),
            { OAuthResolver: makeOAuthResolver(), ActivityStore: store, Now: new Date('2026-12-08T12:00:00Z') }
        );

        expect(res.Status).toBe('Synced');
        expect(res.ItemsRecorded).toBe(0);
        expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/messages'))).toBe(false);

        // FetchItem treats missing/unspecified spaceType fail-closed as IsDirectMessage = true
        fetchMock.mockResolvedValueOnce(
            jsonResponse({
                name: 'spaces/AAA/messages/m1',
                createTime: '2026-12-08T11:00:00Z',
                text: 'hello',
                space: { name: 'spaces/AAA' },
            })
        );
        const fetched = await new GoogleChatSurface().FetchItemOnDemand(
            makeGoogleChatSurfaceType(),
            makePreference(),
            'spaces/AAA/messages/m1',
            makeUser(),
            { OAuthResolver: makeOAuthResolver() }
        );
        expect(fetched?.IsDirectMessage).toBe(true);
    });

    it('rejects path-traversal segments in TeamsChatSurface ParseTeamsChannelRef and FetchItem', async () => {
        expect(IsSafeTeamsPathSegment('..')).toBe(false);
        expect(IsSafeTeamsPathSegment('.')).toBe(false);
        expect(IsSafeTeamsPathSegment('team..1')).toBe(false);
        expect(IsSafeTeamsPathSegment('a/b')).toBe(false);
        expect(ParseTeamsChannelRef('team1::..')).toBeNull();
        expect(ParseTeamsChannelRef('..::chan1')).toBeNull();
        expect(ParseTeamsChannelRef('..::..')).toBeNull();
        expect(ParseTeamsChannelRef('team1/..')).toBeNull();

        const teams = new TeamsChatSurface();
        const oauth = {
            ConnectedAccount: { ID: ACCT_GOOGLE_ID } as MJUserConnectedAccountEntity,
            AccessToken: 'tok',
        };
        const chatTraversal = await teams['FetchItem'](oauth, 'chat:..:m1', makeUser());
        expect(chatTraversal).toBeNull();
        const chanTraversal = await teams['FetchItem'](oauth, 'channel:team1::..:m1', makeUser());
        expect(chanTraversal).toBeNull();
        expect(fetchMock).not.toHaveBeenCalled();
    });
});
