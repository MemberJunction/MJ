import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    ERR_WORK_ACTIVITY_CROSS_USER_DENIED,
    ERR_WORK_ACTIVITY_OWNER_REQUIRED,
    type MJUserConnectedAccountEntity,
    type MJUserWorkSurfacePreferenceEntity,
    type MJWorkActivityEntity,
    type MJWorkSurfaceTypeEntity,
    USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME,
    USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
    WORK_ACTIVITY_ENTITY_NAME,
    WORK_SURFACE_TYPE_ENTITY_NAME,
    WORK_SURFACE_TYPE_IDS,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import {
    DefaultWorkActivityStore,
    DefaultWorkSurfaceOAuthResolver,
    EvaluateWorkSurfaceExclusion,
    GoogleCalendarSurface,
    MicrosoftCalendarSurface,
    MicrosoftMailSurface,
    RunWorkActivityAttentionPass,
    SlackSurface,
    TeamsChatSurface,
    type IWorkActivityStore,
    type IWorkSurfaceOAuthResolver,
    type IWorkSurfaceSummarizer,
    type ObservedWorkSurfaceItem,
} from '../work-surfaces';

const SYSTEM_ID = '99999999-9999-4999-8999-999999999999';
const ALICE_ID = '22222222-2222-4222-8222-222222222222';
const BOB_ID = '33333333-3333-4333-8333-333333333333';
const ACCT_ID = '55555555-5555-4555-8555-555555555555';

function makeUser(id: string, email: string, type: UserInfo['Type'] = 'User'): UserInfo {
    return {
        ID: id,
        Email: email,
        Name: email.split('@')[0],
        Type: type,
        IsActive: true,
        UserRoles: [],
    } as UserInfo;
}

function makeSurfaceType(
    overrides?: Partial<MJWorkSurfaceTypeEntity>
): MJWorkSurfaceTypeEntity {
    return {
        ID: WORK_SURFACE_TYPE_IDS.MICROSOFT_MAIL,
        Code: 'MicrosoftMail',
        Name: 'Microsoft 365 Mail',
        Category: 'Mail',
        ConnectedAccountProvider: 'Microsoft 365',
        DriverClass: 'MicrosoftMailSurface',
        SupportsChannelSelection: false,
        SupportsDirectMessages: false,
        SupportsPushNotifications: true,
        IsEnabledForOrg: true,
        DefaultDailyCostCapUSD: 1.0,
        IsActive: true,
        ...overrides,
    } as MJWorkSurfaceTypeEntity;
}

function makePreference(
    overrides?: Partial<MJUserWorkSurfacePreferenceEntity>
): MJUserWorkSurfacePreferenceEntity {
    return {
        ID: 'pref-1',
        UserID: ALICE_ID,
        WorkSurfaceTypeID: WORK_SURFACE_TYPE_IDS.MICROSOFT_MAIL,
        UserConnectedAccountID: ACCT_ID,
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

function makeInMemoryStore(): IWorkActivityStore & {
    Rows: Array<{ Key: string; Summary: string; Item: ObservedWorkSurfaceItem }>;
} {
    const rows: Array<{ Key: string; Summary: string; Item: ObservedWorkSurfaceItem }> = [];
    return {
        Rows: rows,
        ExistsByExternalKey: vi.fn(async (_o, _s, k) => rows.some((r) => r.Key === k)),
        IsPreferenceStillEnabled: vi.fn(async () => true),
        InsertActivity: vi.fn(async (input) => {
            rows.push({ Key: input.Item.ExternalItemKey, Summary: input.Summary, Item: input.Item });
            return `act-${rows.length}`;
        }),
    };
}

describe('Work Surfaces Hardening (F9, F11, F13)', () => {
    const fetchMock = vi.fn();
    const originalFetch = globalThis.fetch;

    beforeEach(() => {
        fetchMock.mockReset();
        globalThis.fetch = fetchMock as typeof fetch;
    });

    afterEach(() => {
        vi.restoreAllMocks();
        globalThis.fetch = originalFetch;
    });

    describe('F9: Owner-scoped attention pass reads and cross-user isolation', () => {
        it('DefaultWorkSurfaceOAuthResolver loads UserConnectedAccount as ownerUser, enforces type + binding gates, and only uses System for type/binding/token vault reads', async () => {
            const alice = makeUser(ALICE_ID, 'alice@company.com');
            const sysUser = makeUser(SYSTEM_ID, 'system@company.com', 'Owner');
            vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(sysUser);

            const msTypeId = '48AB30EF-A276-4296-A6CB-2FDE7DADFA85';
            const agentId = '77777777-7777-4777-8777-777777777777';
            const observedCalls: Array<{ entityName: string; contextUserId: string | undefined }> = [];
            const mockProvider = {
                EntityByName: vi.fn((name: string) =>
                    name === 'MJ: AI Agents' ? { ID: 'ent-agents', Name: 'MJ: AI Agents' } : undefined
                ),
                RunView: vi.fn(
                    async (params: { EntityName: string }, contextUser?: UserInfo) => {
                        observedCalls.push({
                            entityName: params.EntityName,
                            contextUserId: contextUser?.ID,
                        });
                        if (params.EntityName === USER_CONNECTED_ACCOUNT_ENTITY_NAME) {
                            return {
                                Success: true,
                                Results: [
                                    {
                                        ID: ACCT_ID,
                                        UserID: ALICE_ID,
                                        TypeID: msTypeId,
                                        Type: 'Microsoft 365',
                                        Status: 'Connected',
                                        ExpiresAt: new Date(Date.now() + 3600_000),
                                    } as MJUserConnectedAccountEntity,
                                ],
                            };
                        }
                        if (params.EntityName === USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME) {
                            return {
                                Success: true,
                                Results: [
                                    {
                                        ID: msTypeId,
                                        Name: 'Microsoft 365',
                                        Code: 'microsoft365',
                                        Status: 'Active',
                                        IsEnabledForOrg: true,
                                    },
                                ],
                            };
                        }
                        if (params.EntityName === USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME) {
                            return {
                                Success: true,
                                Results: [
                                    {
                                        ID: 'bind-f9-1',
                                        UserConnectedAccountID: ACCT_ID,
                                        UserID: ALICE_ID,
                                        TargetEntityID: 'ent-agents',
                                        TargetEntity: 'MJ: AI Agents',
                                        TargetRecordID: agentId,
                                        IsEnabled: true,
                                        AllowedScopesJSON: null,
                                    },
                                ],
                            };
                        }
                        if (params.EntityName === USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME) {
                            return {
                                Success: true,
                                Results: [
                                    {
                                        ID: 'tok-1',
                                        UserConnectedAccountID: ACCT_ID,
                                        EncryptedTokenJSON: JSON.stringify({ access_token: 'tok-abc' }),
                                    },
                                ],
                            };
                        }
                        return { Success: true, Results: [] };
                    }
                ),
            } as unknown as IMetadataProvider;

            const resolver = new DefaultWorkSurfaceOAuthResolver(mockProvider);
            // Fail-closed when no AgentId/ApplicationId binding context is provided
            const deniedWithoutBindingCtx = await resolver.ResolveForPreference(
                makePreference(),
                makeSurfaceType(),
                alice
            );
            expect(deniedWithoutBindingCtx).toBeNull();

            observedCalls.length = 0;
            const ctx = await resolver.ResolveForPreference(
                makePreference(),
                makeSurfaceType(),
                alice,
                { AgentId: agentId }
            );

            expect(ctx?.AccessToken).toBe('tok-abc');
            expect(observedCalls).toEqual([
                { entityName: USER_CONNECTED_ACCOUNT_ENTITY_NAME, contextUserId: ALICE_ID },
                { entityName: USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME, contextUserId: SYSTEM_ID },
                { entityName: USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME, contextUserId: SYSTEM_ID },
                { entityName: USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME, contextUserId: SYSTEM_ID },
            ]);
        });

        it('DefaultWorkActivityStore runs dedupe/preference reads as ownerUser and refuses cross-user writes', async () => {
            const alice = makeUser(ALICE_ID, 'alice@company.com');
            const sysUser = makeUser(SYSTEM_ID, 'system@company.com', 'Owner');
            vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(sysUser);

            const readUsers: Array<{ entity: string; userId: string | undefined }> = [];
            const saveSpy = vi.fn(async () => true);
            const mockProvider = {
                RunView: vi.fn(
                    async (params: { EntityName: string }, contextUser?: UserInfo) => {
                        readUsers.push({ entity: params.EntityName, userId: contextUser?.ID });
                        return { Success: true, TotalRowCount: 0, Results: [] };
                    }
                ),
                GetEntityObject: vi.fn(async () => ({
                    ID: 'new-act-1',
                    Save: saveSpy,
                })),
            } as unknown as IMetadataProvider;

            const store = new DefaultWorkActivityStore(mockProvider, alice);
            await store.ExistsByExternalKey(ALICE_ID, WORK_SURFACE_TYPE_IDS.MICROSOFT_MAIL, 'msg-1');
            await store.IsPreferenceStillEnabled('pref-1');

            expect(readUsers).toEqual([
                { entity: WORK_ACTIVITY_ENTITY_NAME, userId: ALICE_ID },
                { entity: USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME, userId: ALICE_ID },
            ]);

            // Cross-user read or write under Alice's store MUST be refused fail-closed with exact error code (SF6)
            await expect(
                store.ExistsByExternalKey(BOB_ID, WORK_SURFACE_TYPE_IDS.MICROSOFT_MAIL, 'msg-bob')
            ).rejects.toThrow(ERR_WORK_ACTIVITY_CROSS_USER_DENIED);
            await expect(
                store.InsertActivity({
                    OwnerUserID: BOB_ID,
                    WorkSurfaceTypeID: WORK_SURFACE_TYPE_IDS.MICROSOFT_MAIL,
                    UserConnectedAccountID: ACCT_ID,
                    Item: {
                        ExternalItemKey: 'msg-bob',
                        ActivityKind: 'Email',
                        OccurredAt: new Date(),
                    },
                    Summary: 'Should not write',
                })
            ).rejects.toThrow(ERR_WORK_ACTIVITY_CROSS_USER_DENIED);
            expect(saveSpy).not.toHaveBeenCalled();

            // Positive control (SF6): Alice inserting her own row succeeds
            const aliceActId = await store.InsertActivity({
                OwnerUserID: ALICE_ID,
                WorkSurfaceTypeID: WORK_SURFACE_TYPE_IDS.MICROSOFT_MAIL,
                UserConnectedAccountID: ACCT_ID,
                Item: {
                    ExternalItemKey: 'msg-alice-own',
                    ActivityKind: 'Email',
                    OccurredAt: new Date(),
                },
                Summary: 'Alice own summary',
            });
            expect(aliceActId).toBe('new-act-1');
            expect(saveSpy).toHaveBeenCalledTimes(1);

            // Minor: ExistsByExternalKey throws fail-closed when query returns Success: false
            const failingProvider = {
                RunView: vi.fn(async () => ({ Success: false, ErrorMessage: 'DB offline', Results: [] })),
            } as unknown as IMetadataProvider;
            await expect(
                new DefaultWorkActivityStore(failingProvider, alice).ExistsByExternalKey(
                    ALICE_ID,
                    WORK_SURFACE_TYPE_IDS.MICROSOFT_MAIL,
                    'msg-err'
                )
            ).rejects.toThrow('ExistsByExternalKey query failed');
        });

        it('RunWorkActivityAttentionPass refuses to evaluate or update a WorkActivity row owned by another user', async () => {
            const alice = makeUser(ALICE_ID, 'alice@company.com');
            const sysUser = makeUser(SYSTEM_ID, 'system@company.com', 'Owner');
            vi.spyOn(UserCache.Instance, 'Users', 'get').mockReturnValue([alice, sysUser]);
            vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(sysUser);

            const surface = makeSurfaceType();
            const pref = makePreference();
            const bobActivitySave = vi.fn(async () => true);
            const bobActivity = {
                ID: 'act-bob-1',
                OwnerUserID: BOB_ID, // owned by Bob, NOT Alice!
                WorkSurfaceTypeID: surface.ID,
                ActivityKind: 'Email',
                SubjectOrTitle: 'Bob private email',
                Summary: 'Bob summary',
                OccurredAt: new Date('2026-12-05T10:30:00Z'),
                AttentionStatus: 'Pending',
                Save: bobActivitySave,
                Load: vi.fn(async () => true),
            } as unknown as MJWorkActivityEntity;

            const mockProvider = {
                Entities: [{ ID: 'ent-wa-1', Name: WORK_ACTIVITY_ENTITY_NAME }],
                RunView: vi.fn(async (params: { EntityName: string }) => {
                    if (params.EntityName === WORK_SURFACE_TYPE_ENTITY_NAME) {
                        return { Success: true, Results: [surface] };
                    }
                    if (params.EntityName === USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME) {
                        return { Success: true, Results: [pref] };
                    }
                    if (params.EntityName === WORK_ACTIVITY_ENTITY_NAME) {
                        return { Success: true, Results: [bobActivity] };
                    }
                    return { Success: true, Results: [] };
                }),
                GetEntityObject: vi.fn(async () => bobActivity),
            } as unknown as IMetadataProvider;

            const posterMock = vi.fn(async () => 'detail-should-not-post');
            const pass = await RunWorkActivityAttentionPass(sysUser, {
                UserIDs: [ALICE_ID],
                Provider: mockProvider,
                AgentID: '77777777-7777-4777-8777-777777777777',
                Now: new Date('2026-12-05T11:00:00Z'),
                SyncOptions: {
                    OAuthResolver: { ResolveForPreference: vi.fn(async () => null) },
                },
                HomeThreadPoster: { PostObservedAwarenessNote: posterMock },
            });

            expect(pass.ActivitiesEvaluated).toBe(0);
            expect(pass.ActivitiesSurfaced).toBe(0);
            expect(posterMock).not.toHaveBeenCalled();
            expect(bobActivitySave).not.toHaveBeenCalled();
        });
    });

    describe('F11: Default sensitivity exclusions (confidential, personal, private)', () => {
        it('excludes Microsoft Graph confidential and personal mail & calendar items by default with empty ExclusionsJSON', async () => {
            const alice = makeUser(ALICE_ID, 'alice@company.com');
            const mailSurface = makeSurfaceType();
            const pref = makePreference({ ExclusionsJSON: null });
            const oauthResolver: IWorkSurfaceOAuthResolver = {
                ResolveForPreference: vi.fn(async () => ({
                    ConnectedAccount: {
                        ID: ACCT_ID,
                        UserID: ALICE_ID,
                        TypeID: '48AB30EF-A276-4296-A6CB-2FDE7DADFA85',
                        Type: 'Microsoft 365',
                        Status: 'Connected',
                    } as MJUserConnectedAccountEntity,
                    AccessToken: 'ms-tok',
                })),
            };
            const store = makeInMemoryStore();
            const summarizer: IWorkSurfaceSummarizer = {
                Summarize: vi.fn(async (item) => ({
                    Summary: `Summary: ${item.SubjectOrTitle}`,
                    CostUSD: 0.01,
                })),
            };

            fetchMock.mockResolvedValueOnce(
                new Response(
                    JSON.stringify({
                        value: [
                            {
                                id: 'msg-conf',
                                subject: 'M&A Deal Terms',
                                sensitivity: 'confidential',
                                receivedDateTime: '2026-12-05T10:00:00Z',
                            },
                            {
                                id: 'msg-pers',
                                subject: 'Personal Medical Note',
                                sensitivity: 'personal',
                                receivedDateTime: '2026-12-05T10:01:00Z',
                            },
                            {
                                id: 'msg-priv',
                                subject: 'Private HR',
                                sensitivity: 'private',
                                receivedDateTime: '2026-12-05T10:02:00Z',
                            },
                            {
                                id: 'msg-norm',
                                subject: 'Q4 Launch Checklist',
                                sensitivity: 'normal',
                                receivedDateTime: '2026-12-05T10:03:00Z',
                            },
                        ],
                        '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/me/messages/delta?$deltatoken=d1',
                    }),
                    { status: 200 }
                )
            );

            const mailRes = await new MicrosoftMailSurface().SyncForUserPreference(
                mailSurface,
                pref,
                alice,
                {
                    OAuthResolver: oauthResolver,
                    ActivityStore: store,
                    Summarizer: summarizer,
                    Now: new Date('2026-12-05T11:00:00Z'),
                }
            );

            expect(mailRes.ItemsExcluded).toBe(3);
            expect(mailRes.ItemsRecorded).toBe(1);
            expect(store.Rows.map((r) => r.Key)).toEqual(['msg-norm']);
            expect(summarizer.Summarize).toHaveBeenCalledTimes(1);

            // Direct EvaluateWorkSurfaceExclusion check for Graph calendar confidential/personal and Google Calendar confidential
            const calSurface = makeSurfaceType({
                ID: WORK_SURFACE_TYPE_IDS.MICROSOFT_CALENDAR,
                Code: 'MicrosoftCalendar',
                Category: 'Calendar',
            });
            expect(
                EvaluateWorkSurfaceExclusion(
                    {
                        ExternalItemKey: 'ev-conf',
                        ActivityKind: 'Calendar Event',
                        OccurredAt: new Date(),
                        SensitivityLabel: 'confidential',
                    },
                    calSurface,
                    makePreference({ ExclusionsJSON: null })
                )
            ).toBe('sensitivity_label:confidential');

            expect(
                EvaluateWorkSurfaceExclusion(
                    {
                        ExternalItemKey: 'ev-pers',
                        ActivityKind: 'Calendar Event',
                        OccurredAt: new Date(),
                        SensitivityLabel: 'Personal',
                    },
                    calSurface,
                    makePreference({ ExclusionsJSON: null })
                )
            ).toBe('sensitivity_label:personal');

            // Verify Google Calendar confidential visibility is also excluded by default
            const gcalSurface = makeSurfaceType({
                ID: WORK_SURFACE_TYPE_IDS.GOOGLE_CALENDAR,
                Code: 'GoogleCalendar',
                Category: 'Calendar',
                ConnectedAccountProvider: 'Google',
                DriverClass: 'GoogleCalendarSurface',
            });
            const gcalStore = makeInMemoryStore();
            fetchMock.mockResolvedValueOnce(
                new Response(
                    JSON.stringify({
                        items: [
                            {
                                id: 'gev-conf',
                                summary: 'Confidential Board Prep',
                                visibility: 'confidential',
                                start: { dateTime: '2026-12-05T12:00:00Z' },
                            },
                            {
                                id: 'gev-pub',
                                summary: 'Team Standup',
                                visibility: 'default',
                                start: { dateTime: '2026-12-05T12:30:00Z' },
                            },
                        ],
                        nextSyncToken: 'st-1',
                    }),
                    { status: 200 }
                )
            );
            const gcalRes = await new GoogleCalendarSurface().SyncForUserPreference(
                gcalSurface,
                makePreference({ WorkSurfaceTypeID: gcalSurface.ID, ExclusionsJSON: null }),
                alice,
                { OAuthResolver: oauthResolver, ActivityStore: gcalStore, Now: new Date('2026-12-05T11:00:00Z') }
            );
            expect(gcalRes.ItemsExcluded).toBe(1);
            expect(gcalStore.Rows.map((r) => r.Key)).toEqual(['gev-pub']);

            // Verify Microsoft Calendar driver excludes confidential and personal events
            const msCalStore = makeInMemoryStore();
            fetchMock.mockResolvedValueOnce(
                new Response(
                    JSON.stringify({
                        value: [
                            {
                                id: 'mev-conf',
                                subject: 'Confidential Legal Review',
                                sensitivity: 'confidential',
                                start: { dateTime: '2026-12-05T12:00:00Z' },
                            },
                            {
                                id: 'mev-pers',
                                subject: 'Dentist',
                                sensitivity: 'personal',
                                start: { dateTime: '2026-12-05T12:15:00Z' },
                            },
                            {
                                id: 'mev-norm',
                                subject: 'Sprint Demo',
                                sensitivity: 'normal',
                                start: { dateTime: '2026-12-05T12:30:00Z' },
                            },
                        ],
                    }),
                    { status: 200 }
                )
            );
            const msCalRes = await new MicrosoftCalendarSurface().SyncForUserPreference(
                calSurface,
                makePreference({ WorkSurfaceTypeID: calSurface.ID, ExclusionsJSON: null }),
                alice,
                { OAuthResolver: oauthResolver, ActivityStore: msCalStore, Now: new Date('2026-12-05T11:00:00Z') }
            );
            expect(msCalRes.ItemsExcluded).toBe(2);
            expect(msCalStore.Rows.map((r) => r.Key)).toEqual(['mev-norm']);
        });
    });

    describe('F13: DM ID refusal in SelectedChannelsJSON, upstream error trimming, and user ID stripping', () => {
        it('refuses Slack D... and Teams 19:...@unq.gbl.spaces DM IDs in SelectedChannelsJSON fail-closed', async () => {
            const alice = makeUser(ALICE_ID, 'alice@company.com');
            const oauthResolver: IWorkSurfaceOAuthResolver = {
                ResolveForPreference: vi.fn(async () => ({
                    ConnectedAccount: {
                        ID: ACCT_ID,
                        UserID: ALICE_ID,
                        TypeID: '3C2094E2-B58C-4940-87B3-05647B33D019',
                        Type: 'Slack',
                        Status: 'Connected',
                    } as MJUserConnectedAccountEntity,
                    AccessToken: 'tok',
                })),
            };

            const slackSurface = makeSurfaceType({
                ID: WORK_SURFACE_TYPE_IDS.SLACK,
                Code: 'Slack',
                Category: 'Chat',
                ConnectedAccountProvider: 'Slack',
                DriverClass: 'SlackSurface',
                SupportsChannelSelection: true,
                SupportsDirectMessages: true,
            });
            const slackPref = makePreference({
                WorkSurfaceTypeID: slackSurface.ID,
                IncludeDirectMessages: false,
                SelectedChannelsJSON: JSON.stringify([{ id: 'D01234567', name: 'dm-sneak' }]),
            });
            const slackRes = await new SlackSurface().SyncForUserPreference(
                slackSurface,
                slackPref,
                alice,
                { OAuthResolver: oauthResolver, ActivityStore: makeInMemoryStore() }
            );
            expect(slackRes.ItemsFetched).toBe(0);
            expect(fetchMock).not.toHaveBeenCalled();

            const teamsSurface = makeSurfaceType({
                ID: WORK_SURFACE_TYPE_IDS.TEAMS_CHAT,
                Code: 'TeamsChat',
                Category: 'Chat',
                ConnectedAccountProvider: 'Microsoft 365',
                DriverClass: 'TeamsChatSurface',
                SupportsChannelSelection: true,
                SupportsDirectMessages: true,
            });
            const teamsPref = makePreference({
                WorkSurfaceTypeID: teamsSurface.ID,
                IncludeDirectMessages: false,
                SelectedChannelsJSON: JSON.stringify([
                    { id: '19:alice_bob@unq.gbl.spaces', name: 'dm-bare' },
                    { id: 'team-1::19:alice_bob@unq.gbl.spaces', name: 'dm-wrapped' },
                    { id: 'team-1::19:groupchat@thread.v2', name: 'group-dm-wrapped' },
                ]),
            });
            const teamsRes = await new TeamsChatSurface().SyncForUserPreference(
                teamsSurface,
                teamsPref,
                alice,
                { OAuthResolver: oauthResolver, ActivityStore: makeInMemoryStore() }
            );
            expect(teamsRes.ItemsFetched).toBe(0);
            expect(fetchMock).not.toHaveBeenCalled();
        });

        it('trims raw upstream HTTP error bodies and strips user IDs from attention pass failure details', async () => {
            const alice = makeUser(ALICE_ID, 'alice@company.com');
            const sysUser = makeUser(SYSTEM_ID, 'system@company.com', 'Owner');
            vi.spyOn(UserCache.Instance, 'Users', 'get').mockReturnValue([alice, sysUser]);
            vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(sysUser);

            const surface = makeSurfaceType();
            const pref = makePreference();
            const sensitiveUpstreamBody =
                '<html><body>UPSTREAM_BODY_MARKER alice@company.com stacktrace at internal.graph.local ' +
                'x'.repeat(400) +
                '</body></html>';

            fetchMock.mockResolvedValueOnce(new Response(sensitiveUpstreamBody, { status: 502 }));

            const mockProvider = {
                Entities: [{ ID: 'ent-wa-1', Name: WORK_ACTIVITY_ENTITY_NAME }],
                RunView: vi.fn(async (params: { EntityName: string }) => {
                    if (params.EntityName === WORK_SURFACE_TYPE_ENTITY_NAME) {
                        return { Success: true, Results: [surface] };
                    }
                    if (params.EntityName === USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME) {
                        return { Success: true, Results: [pref] };
                    }
                    return { Success: true, Results: [] };
                }),
            } as unknown as IMetadataProvider;

            const pass = await RunWorkActivityAttentionPass(sysUser, {
                UserIDs: [ALICE_ID],
                Provider: mockProvider,
                AgentID: '77777777-7777-4777-8777-777777777777',
                Now: new Date('2026-12-05T11:00:00Z'),
                SyncOptions: {
                    OAuthResolver: {
                        ResolveForPreference: vi.fn(async () => ({
                            ConnectedAccount: {
                                ID: ACCT_ID,
                                UserID: ALICE_ID,
                                TypeID: '48AB30EF-A276-4296-A6CB-2FDE7DADFA85',
                                Type: 'Microsoft 365',
                                Status: 'Connected',
                            } as MJUserConnectedAccountEntity,
                            AccessToken: 'ms-tok',
                        })),
                    },
                },
            });

            expect(pass.Failures.length).toBeGreaterThan(0);
            const joined = pass.Failures.join(' | ');
            expect(joined).not.toContain(ALICE_ID);
            expect(joined).not.toContain('UPSTREAM_BODY_MARKER');
            expect(joined).not.toContain('alice@company.com');
            expect(pref.LastError ?? '').not.toContain('UPSTREAM_BODY_MARKER');
            expect((pref.LastError ?? '').length).toBeLessThanOrEqual(200);
        });

        it('enforces an aggregate per-user daily USD cost cap across multiple followed surfaces', async () => {
            const alice = makeUser(ALICE_ID, 'alice@company.com');
            const sysUser = makeUser(SYSTEM_ID, 'system@company.com', 'Owner');
            vi.spyOn(UserCache.Instance, 'Users', 'get').mockReturnValue([alice, sysUser]);
            vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(sysUser);

            const mailSurface = makeSurfaceType({
                ID: WORK_SURFACE_TYPE_IDS.MICROSOFT_MAIL,
                Code: 'MicrosoftMail',
                DriverClass: 'MicrosoftMailSurface',
                DefaultDailyCostCapUSD: 1.0,
            });
            const calSurface = makeSurfaceType({
                ID: WORK_SURFACE_TYPE_IDS.MICROSOFT_CALENDAR,
                Code: 'MicrosoftCalendar',
                Name: 'Microsoft 365 Calendar',
                Category: 'Calendar',
                DriverClass: 'MicrosoftCalendarSurface',
                DefaultDailyCostCapUSD: 1.0,
            });
            const mailPref = makePreference({
                ID: 'pref-mail',
                WorkSurfaceTypeID: mailSurface.ID,
                DailyCostCapUSD: 1.0,
                DailySpendUSD: 0,
            });
            const calPref = makePreference({
                ID: 'pref-cal',
                WorkSurfaceTypeID: calSurface.ID,
                DailyCostCapUSD: 1.0,
                DailySpendUSD: 0,
            });

            // Mail returns 1 item costing $0.05 (exhausting MaxDailyCostPerUserUSD = 0.05); Calendar must NOT fetch or summarize!
            fetchMock.mockResolvedValueOnce(
                new Response(
                    JSON.stringify({
                        value: [
                            {
                                id: 'msg-1',
                                subject: 'Hello',
                                receivedDateTime: '2026-12-05T10:00:00Z',
                            },
                        ],
                    }),
                    { status: 200 }
                )
            );

            const store = makeInMemoryStore();
            const summarizer: IWorkSurfaceSummarizer = {
                Summarize: vi.fn(async () => ({ Summary: 'Short summary', CostUSD: 0.05 })),
            };

            const mockProvider = {
                Entities: [{ ID: 'ent-wa-1', Name: WORK_ACTIVITY_ENTITY_NAME }],
                RunView: vi.fn(async (params: { EntityName: string }) => {
                    if (params.EntityName === WORK_SURFACE_TYPE_ENTITY_NAME) {
                        return { Success: true, Results: [mailSurface, calSurface] };
                    }
                    if (params.EntityName === USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME) {
                        return { Success: true, Results: [mailPref, calPref] };
                    }
                    return { Success: true, Results: [] };
                }),
            } as unknown as IMetadataProvider;

            const pass = await RunWorkActivityAttentionPass(sysUser, {
                UserIDs: [ALICE_ID],
                MaxDailyCostPerUserUSD: 0.05,
                Provider: mockProvider,
                AgentID: '77777777-7777-4777-8777-777777777777',
                Now: new Date('2026-12-05T11:00:00Z'),
                SyncOptions: {
                    OAuthResolver: {
                        ResolveForPreference: vi.fn(async () => ({
                            ConnectedAccount: {
                                ID: ACCT_ID,
                                UserID: ALICE_ID,
                                TypeID: '48AB30EF-A276-4296-A6CB-2FDE7DADFA85',
                                Type: 'Microsoft 365',
                                Status: 'Connected',
                            } as MJUserConnectedAccountEntity,
                            AccessToken: 'ms-tok',
                        })),
                    },
                    ActivityStore: store,
                    Summarizer: summarizer,
                },
            });

            expect(pass.SurfacesSynced).toBe(2); // Mail synced + Calendar halted with CostCapReached
            expect(store.Rows).toHaveLength(1);
            expect(fetchMock).toHaveBeenCalledTimes(1); // Calendar surface never even fetched once user cap reached!
            expect(summarizer.Summarize).toHaveBeenCalledTimes(1);
        });

        it('B1: persists sync bookkeeping via System when SyncForUserPreference is called without explicit Provider option', async () => {
            const alice = makeUser(ALICE_ID, 'alice@company.com');
            const sysUser = makeUser(SYSTEM_ID, 'system@company.com', 'Owner');
            vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(sysUser);

            const persistedSysState: { cursor?: string | null; spend?: number } = {};
            const dbProvider = {
                ProviderType: 'Database',
                GetEntityObject: vi.fn(async (_name: string, actor?: UserInfo) => {
                    expect(actor?.ID).toBe(SYSTEM_ID);
                    const sysPref = {
                        ID: 'pref-1',
                        UserID: ALICE_ID,
                        DailySpendUSD: 0,
                        DailySpendDate: null as Date | null,
                        SyncCursor: null as string | null,
                        LastSyncedAt: null as Date | null,
                        LastError: null as string | null,
                        Load: vi.fn(async () => true),
                        Save: vi.fn(async () => {
                            persistedSysState.cursor = sysPref.SyncCursor;
                            persistedSysState.spend = sysPref.DailySpendUSD;
                            return true;
                        }),
                    };
                    return sysPref;
                }),
            } as unknown as IMetadataProvider;

            const surface = makeSurfaceType();
            const ownerSaveMock = vi.fn(async () => false); // Server guard rejects owner writing SyncCursor/DailySpendUSD
            const pref = makePreference({
                ProviderToUse: dbProvider as unknown as MJUserWorkSurfacePreferenceEntity['ProviderToUse'],
                ContextCurrentUser: alice,
                Save: ownerSaveMock,
            });

            fetchMock.mockResolvedValueOnce(
                new Response(
                    JSON.stringify({
                        value: [
                            { id: 'msg-b1', subject: 'Budget update', receivedDateTime: '2026-12-05T10:00:00Z' },
                        ],
                        '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/delta?token=next-b1',
                    }),
                    { status: 200 }
                )
            );

            const store = makeInMemoryStore();
            const res = await new MicrosoftMailSurface().SyncForUserPreference(surface, pref, alice, {
                OAuthResolver: {
                    ResolveForPreference: vi.fn(async () => ({
                        ConnectedAccount: {
                            ID: ACCT_ID,
                            UserID: ALICE_ID,
                            TypeID: '48AB30EF-A276-4296-A6CB-2FDE7DADFA85',
                            Type: 'Microsoft 365',
                            Status: 'Connected',
                        } as MJUserConnectedAccountEntity,
                        AccessToken: 'ms-tok',
                    })),
                },
                ActivityStore: store,
                Summarizer: { Summarize: vi.fn(async () => ({ Summary: 'Short', CostUSD: 0.02 })) },
                Now: new Date('2026-12-05T11:00:00Z'),
            });

            expect(res.Status).toBe('Synced');
            expect(ownerSaveMock).not.toHaveBeenCalled();
            expect(persistedSysState.cursor).toBe('https://graph.microsoft.com/v1.0/delta?token=next-b1');
            expect(persistedSysState.spend).toBe(0.02);
        });

        it('I1: re-reads live preference snapshot before recording so concurrent scope narrowing blocks in-flight inserts', async () => {
            const alice = makeUser(ALICE_ID, 'alice@company.com');
            const surface = makeSurfaceType();
            const pref = makePreference({ ExclusionsJSON: null });

            fetchMock.mockResolvedValueOnce(
                new Response(
                    JSON.stringify({
                        value: [
                            {
                                id: 'msg-now-excluded',
                                subject: 'Sensitive HR update',
                                from: { emailAddress: { address: 'hr@company.com', name: 'HR' } },
                                receivedDateTime: '2026-12-05T10:00:00Z',
                            },
                        ],
                    }),
                    { status: 200 }
                )
            );

            const baseStore = makeInMemoryStore();
            const storeWithLiveSnapshot: IWorkActivityStore = {
                ...baseStore,
                ReloadPreferenceSnapshot: vi.fn(async () => ({
                    IsEnabled: true,
                    IncludeDirectMessages: false,
                    SelectedChannelsJSON: null,
                    ExclusionsJSON: JSON.stringify({ senders: ['hr@company.com'] }),
                })),
            };

            const res = await new MicrosoftMailSurface().SyncForUserPreference(surface, pref, alice, {
                OAuthResolver: {
                    ResolveForPreference: vi.fn(async () => ({
                        ConnectedAccount: {
                            ID: ACCT_ID,
                            UserID: ALICE_ID,
                            TypeID: '48AB30EF-A276-4296-A6CB-2FDE7DADFA85',
                            Type: 'Microsoft 365',
                            Status: 'Connected',
                        } as MJUserConnectedAccountEntity,
                        AccessToken: 'ms-tok',
                    })),
                },
                ActivityStore: storeWithLiveSnapshot,
                Now: new Date('2026-12-05T11:00:00Z'),
            });

            expect(res.Status).toBe('Synced');
            expect(res.ItemsRecorded).toBe(0);
            expect(res.ItemsExcluded).toBe(1);
            expect(baseStore.Rows).toHaveLength(0);
        });

        it('I3: SlackSurface checks conversations.info and skips group DMs (is_mpim) and 1:1 DMs (is_im) placed in SelectedChannelsJSON', async () => {
            const alice = makeUser(ALICE_ID, 'alice@company.com');
            const slackSurface = makeSurfaceType({
                ID: WORK_SURFACE_TYPE_IDS.SLACK,
                Code: 'Slack',
                Name: 'Slack',
                Category: 'Chat',
                ConnectedAccountProvider: 'Slack',
                DriverClass: 'SlackSurface',
                SupportsChannelSelection: true,
                SupportsDirectMessages: true,
            });
            const slackPref = makePreference({
                WorkSurfaceTypeID: slackSurface.ID,
                IncludeDirectMessages: false,
                SelectedChannelsJSON: JSON.stringify([
                    { id: 'G_MPIM_123', name: 'group-dm' },
                    { id: 'C_IM_456', name: 'disguised-im' },
                ]),
            });

            fetchMock
                .mockResolvedValueOnce(
                    new Response(
                        JSON.stringify({ ok: true, channel: { id: 'C_IM_456', is_im: true, is_mpim: false } }),
                        { status: 200 }
                    )
                )
                .mockResolvedValueOnce(
                    new Response(
                        JSON.stringify({ ok: true, channel: { id: 'G_MPIM_123', is_im: false, is_mpim: true } }),
                        { status: 200 }
                    )
                );

            const store = makeInMemoryStore();
            const res = await new SlackSurface().SyncForUserPreference(slackSurface, slackPref, alice, {
                OAuthResolver: {
                    ResolveForPreference: vi.fn(async () => ({
                        ConnectedAccount: {
                            ID: ACCT_ID,
                            UserID: ALICE_ID,
                            TypeID: '3C2094E2-B58C-4940-87B3-05647B33D019',
                            Type: 'Slack',
                            Status: 'Connected',
                            ExternalAccountID: 'U_ALICE',
                        } as MJUserConnectedAccountEntity,
                        AccessToken: 'xoxp-tok',
                    })),
                },
                ActivityStore: store,
                Now: new Date('2026-12-05T11:00:00Z'),
            });

            expect(res.Status).toBe('Synced');
            expect(res.ItemsRecorded).toBe(0);
            const calledUrls = fetchMock.mock.calls.map((c) => String(c[0]));
            expect(calledUrls.every((u) => u.includes('conversations.info'))).toBe(true);
            expect(calledUrls.some((u) => u.includes('conversations.history'))).toBe(false);
        });

        it('I8: DefaultWorkActivityStore fails closed with ERR_WORK_ACTIVITY_OWNER_REQUIRED when constructed without a valid ownerUser', () => {
            expect(
                () => new DefaultWorkActivityStore(undefined, { ID: '' } as UserInfo)
            ).toThrow(ERR_WORK_ACTIVITY_OWNER_REQUIRED);
        });
    });
});
