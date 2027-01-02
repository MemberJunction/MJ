/**
 * @fileoverview Regression tests for CS3 Cycle 3 Finding F-1:
 * `MJProviderRoot.signOut()` and `resetToDefaultServer()` must keep an established
 * session's `refreshTokenFunction` working throughout authenticated teardown
 * (`MobileInboxStore.Instance.FlushPendingCommit()` and `UnregisterDeviceToken()`) so an
 * expired `idToken` can refresh before tokens are cleared, while immediately revoking
 * refresh once sign-out clears credentials and keeping in-flight boot cancellation intact.
 */

import { createRequire } from 'node:module';
import type React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface TestRendererInstance {
    readonly unmount: () => void;
}
interface TestRendererModule {
    readonly create: (element: React.ReactElement) => TestRendererInstance;
    readonly act: (cb: () => void | Promise<void>) => Promise<void>;
}

const localReq = createRequire(import.meta.url);
const expoRouterReq = createRequire(localReq.resolve('expo-router/package.json'));
const tlrnReq = createRequire(expoRouterReq.resolve('@testing-library/react-native/package.json'));
const TestRenderer = tlrnReq('react-test-renderer') as TestRendererModule;

interface CapturedProviderConfig {
    readonly Token: string;
    readonly Url: string;
    readonly WsUrl: string;
    readonly RefreshFn: () => Promise<string>;
}

const mocks = vi.hoisted(() => ({
    setupGraphQLClient: vi.fn(),
    unregisterDeviceToken: vi.fn(),
    clearAuth0Tokens: vi.fn(async () => undefined),
    clearMsalTokens: vi.fn(async () => undefined),
    loadAuth0Tokens: vi.fn(async () => null as Record<string, unknown> | null),
    loadMsalTokens: vi.fn(async () => null as Record<string, unknown> | null),
    isAuth0Expired: vi.fn(() => false),
    isMsalExpired: vi.fn(() => false),
    getValidAuth0IdToken: vi.fn(async () => ''),
    getValidMsalIdToken: vi.fn(async () => ''),
    persistAuth0Tokens: vi.fn(async () => undefined),
    secureStoreGet: vi.fn(async () => null as string | null),
    secureStoreSet: vi.fn(async () => undefined),
    secureStoreDelete: vi.fn(async () => undefined),
    persistedOverride: null as string | null,
    clearPersistedOverride: vi.fn(),
    savePersistedOverride: vi.fn(),
    loadInboxThreadsFromMJ: vi.fn(),
}));

vi.mock('react-native-svg', () => ({
    default: 'Svg',
    Svg: 'Svg',
    Circle: 'Circle',
    Path: 'Path',
    Polyline: 'Polyline',
    Rect: 'Rect',
}));

vi.mock('react-native-safe-area-context', () => ({
    SafeAreaView: 'SafeAreaView',
}));

vi.mock('expo-secure-store', () => ({
    getItemAsync: mocks.secureStoreGet,
    setItemAsync: mocks.secureStoreSet,
    deleteItemAsync: mocks.secureStoreDelete,
}));

vi.mock('expo-auth-session', () => ({
    AuthRequest: vi.fn(),
    exchangeCodeAsync: vi.fn(),
    makeRedirectUri: vi.fn(() => 'memberjunction://auth'),
    refreshAsync: vi.fn(),
    ResponseType: { Code: 'code' },
}));

vi.mock('expo-constants', () => ({
    default: {
        get expoConfig() {
            return {
                version: '1.0.0',
                extra: {
                    mjBrand: {
                        slug: 'mj-container',
                        displayName: 'MemberJunction',
                        api: {
                            defaultServerUrl: 'https://api.default.example.org',
                            allowServerSwitching: true,
                        },
                    },
                },
            };
        },
    },
}));

vi.mock('@memberjunction/graphql-dataprovider', () => {
    class MockGraphQLDataProvider {
        public CurrentUser = { ID: 'user-1', Name: 'Alex Member' };
        public CancelPendingMetadataStorageSave = vi.fn();
        public ScheduleSaveLocalMetadataToStorage = vi.fn();
        public disposeWebSocketResources = vi.fn();
        public ResetCacheSequenceState = vi.fn();
        public ExecuteGQL = vi.fn(async () => ({}));
    }
    class MockGraphQLProviderConfigData {
        constructor(
            public readonly Token: string,
            public readonly Url: string,
            public readonly WsUrl: string,
            public readonly RefreshFn: () => Promise<string>,
        ) {}
    }
    return {
        GraphQLDataProvider: MockGraphQLDataProvider,
        GraphQLProviderConfigData: MockGraphQLProviderConfigData,
        setupGraphQLClient: mocks.setupGraphQLClient,
    };
});

vi.mock('@memberjunction/conversations-runtime', () => ({
    ConversationsRuntime: { Instance: { Dispose: vi.fn() } },
    MentionAutocomplete: { Instance: { initialize: vi.fn(async () => undefined), getAvailableAgents: () => [] } },
}));

vi.mock('@/brand/tier1-server-persistence', () => ({
    LoadPersistedTier1ServerOverride: () => mocks.persistedOverride,
    SavePersistedTier1ServerOverride: mocks.savePersistedOverride,
    ClearPersistedTier1ServerOverride: () => {
        mocks.persistedOverride = null;
        mocks.clearPersistedOverride();
    },
}));

vi.mock('@/auth/auth0', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/auth/auth0')>();
    return {
        ...actual,
        ClearAuth0Tokens: mocks.clearAuth0Tokens,
        GetValidAuth0IdToken: mocks.getValidAuth0IdToken,
        IsAuth0Expired: mocks.isAuth0Expired,
        LoadAuth0Tokens: mocks.loadAuth0Tokens,
        PersistAuth0Tokens: mocks.persistAuth0Tokens,
    };
});

vi.mock('@/auth/msal', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/auth/msal')>();
    return {
        ...actual,
        ClearStoredTokens: mocks.clearMsalTokens,
        GetValidIdToken: mocks.getValidMsalIdToken,
        IsExpired: mocks.isMsalExpired,
        LoadStoredTokens: mocks.loadMsalTokens,
    };
});

vi.mock('@/data/services/notifications', () => ({
    UnregisterDeviceToken: mocks.unregisterDeviceToken,
}));

vi.mock('@/data/services/inbox', () => ({
    LoadInboxThreadsFromMJ: mocks.loadInboxThreadsFromMJ,
    LoadInboxThreadByIdFromMJ: vi.fn(async () => ({ Status: 'not_found', Thread: null })),
    CommitInboxTriageActionToMJ: vi.fn(async () => undefined),
}));

vi.mock('@/data/preferences', () => ({
    ClearUserScopedPreferences: vi.fn(),
    GetLastPreferenceOwnerUserId: () => null,
    HydratePreferencesFromUserSettings: vi.fn(async () => undefined),
}));

vi.mock('@/data/offline-queue', () => ({
    Clear: vi.fn(),
}));

vi.mock('@/data/mention-display', () => ({
    ResetMentionCaches: vi.fn(),
}));

vi.mock('@/data/services/attachment-storage', () => ({
    ResetModalityCache: vi.fn(),
}));

vi.mock('@/data/services/attachment-upload-service', () => ({
    CreateMobileAttachmentUploadService: vi.fn(() => ({})),
    ResolveAttachmentApiBaseUrl: vi.fn(() => 'https://api.default.example.org'),
}));

vi.mock('@/telemetry/boot-telemetry', () => ({
    SetTelemetryAuthTokenProvider: vi.fn(),
}));

vi.mock('@/telemetry/crash-telemetry', () => ({
    CrashTelemetry: { Instance: { SetUser: vi.fn() } },
}));

vi.mock('@/components/home/approvals-store', () => ({
    MobileApprovalsStore: { Instance: { Reset: vi.fn() } },
}));

import { ClearFreshLoginRequired, IsFreshLoginRequired } from '@/auth/fresh-login';
import { ConsumePendingChatHandoff, SetPendingChatHandoff } from '@/data/pending-chat-handoff';
import { MobileInboxStore } from '@/inbox/inbox-store';
import { GetMobileLocalStorageProvider, MJProviderRoot, UseMJ } from '@/providers/mj-provider';

type MJContextSnapshot = ReturnType<typeof UseMJ>;

async function flushMicrotasks(): Promise<void> {
    for (let i = 0; i < 6; i += 1) {
        await Promise.resolve();
    }
}

async function armPendingInboxAction(
    commitHandler: (threadKey: string, kind: 'archive' | 'snooze' | 'delete') => Promise<void>,
): Promise<void> {
    MobileInboxStore.Instance.Reset();
    mocks.loadInboxThreadsFromMJ.mockResolvedValueOnce({
        Available: true,
        Error: null,
        Threads: [
            {
                ThreadKey: 'notif-1',
                Subject: 'Keynote update',
                Preview: 'Updated run-of-show',
                SenderName: 'Jordan',
                Channel: 'email',
                Unread: true,
                Shared: false,
                External: false,
                ReceivedAt: '2026-12-25T10:00:00Z',
                LinkedEntities: [],
            },
        ],
    });
    await MobileInboxStore.Instance.Refresh();
    MobileInboxStore.Instance.SetCommitHandler(commitHandler);
    MobileInboxStore.Instance.ApplyTriage('notif-1', 'archive');
}

beforeEach(() => {
    MobileInboxStore.Instance.Reset();
    MobileInboxStore.Instance.SetCommitHandler(null);
    mocks.setupGraphQLClient.mockReset().mockResolvedValue(undefined);
    mocks.unregisterDeviceToken.mockReset().mockResolvedValue(true);
    mocks.clearAuth0Tokens.mockReset().mockResolvedValue(undefined);
    mocks.clearMsalTokens.mockReset().mockResolvedValue(undefined);
    mocks.loadAuth0Tokens.mockReset().mockResolvedValue(null);
    mocks.loadMsalTokens.mockReset().mockResolvedValue(null);
    mocks.isAuth0Expired.mockReset().mockReturnValue(false);
    mocks.isMsalExpired.mockReset().mockReturnValue(false);
    mocks.getValidAuth0IdToken.mockReset().mockResolvedValue('');
    mocks.getValidMsalIdToken.mockReset().mockResolvedValue('');
    mocks.persistAuth0Tokens.mockReset().mockResolvedValue(undefined);
    mocks.secureStoreGet.mockReset().mockResolvedValue(null);
    mocks.persistedOverride = null;
    mocks.clearPersistedOverride.mockReset();
    mocks.savePersistedOverride.mockReset();
    mocks.loadInboxThreadsFromMJ.mockReset().mockResolvedValue({
        Available: true,
        Error: null,
        Threads: [],
    });
    vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response(JSON.stringify({}), { status: 200, headers: { 'content-type': 'application/json' } })),
    );
});

afterEach(() => {
    MobileInboxStore.Instance.Reset();
    MobileInboxStore.Instance.SetCommitHandler(null);
});

describe('MJProviderRoot sign-out token refresh during authenticated cleanup (Cycle 3 F-1)', () => {
    it('keeps Auth0 RefreshFn working inside inbox commit handler and UnregisterDeviceToken during signOut(), then returns "" after sign-out completes', async () => {
        mocks.loadAuth0Tokens.mockResolvedValue({
            idToken: 'initial-auth0-token',
            accessToken: 'initial-auth0-access',
            refreshToken: 'auth0-refresh-1',
            expiresAt: Date.now() + 3600_000,
            domain: 'default.us.auth0.com',
            clientId: 'client-default',
            serverUrl: 'https://api.default.example.org',
        });
        mocks.getValidAuth0IdToken.mockResolvedValue('refreshed-auth0-signout-token');

        const stateRef: { current: MJContextSnapshot | null } = { current: null };
        function Probe() {
            stateRef.current = UseMJ();
            return null;
        }

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                <MJProviderRoot>
                    <Probe />
                </MJProviderRoot>,
            );
            await flushMicrotasks();
        });

        expect(stateRef.current?.status).toBe('ready');
        const config = mocks.setupGraphQLClient.mock.calls[0]?.[0] as CapturedProviderConfig;
        expect(config).toBeDefined();
        const capturedRefreshFn = config.RefreshFn;

        const callOrder: string[] = [];
        let inboxCommitToken = '';
        let unregisterToken = '';

        await armPendingInboxAction(async () => {
            callOrder.push('inbox-commit');
            inboxCommitToken = await capturedRefreshFn();
        });

        mocks.unregisterDeviceToken.mockImplementation(async () => {
            callOrder.push('unregister-device');
            unregisterToken = await capturedRefreshFn();
            return true;
        });

        mocks.clearAuth0Tokens.mockImplementation(async () => {
            callOrder.push('clear-auth0');
        });

        await TestRenderer.act(async () => {
            await stateRef.current!.signOut();
            await flushMicrotasks();
        });

        expect(stateRef.current?.status).toBe('no-token');
        expect(inboxCommitToken).toBe('refreshed-auth0-signout-token');
        expect(unregisterToken).toBe('refreshed-auth0-signout-token');
        expect(callOrder).toEqual(['inbox-commit', 'unregister-device', 'clear-auth0']);

        // Once signOut has cleared credentials, the old RefreshFn must immediately return ''.
        const callsBeforePostSignOut = mocks.getValidAuth0IdToken.mock.calls.length;
        const postSignOutToken = await capturedRefreshFn();
        expect(postSignOutToken).toBe('');
        expect(mocks.getValidAuth0IdToken.mock.calls.length).toBe(callsBeforePostSignOut);

        await TestRenderer.act(async () => {
            renderer.unmount();
        });
    });

    it('keeps Workspace B Auth0 RefreshFn working inside inbox commit handler and UnregisterDeviceToken during resetToDefaultServer() even after coordinator resets to default URL, then returns "" after sign-out completes', async () => {
        mocks.persistedOverride = 'https://api.workspace-b.example.org';
        mocks.loadAuth0Tokens.mockResolvedValue({
            idToken: 'initial-workspace-b-token',
            accessToken: 'initial-workspace-b-access',
            refreshToken: 'auth0-refresh-b',
            expiresAt: Date.now() + 3600_000,
            domain: 'b.us.auth0.com',
            clientId: 'client-b',
            serverUrl: 'https://api.workspace-b.example.org',
        });
        mocks.getValidAuth0IdToken.mockResolvedValue('refreshed-workspace-b-token');

        const stateRef: { current: MJContextSnapshot | null } = { current: null };
        function Probe() {
            stateRef.current = UseMJ();
            return null;
        }

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                <MJProviderRoot>
                    <Probe />
                </MJProviderRoot>,
            );
            await flushMicrotasks();
        });

        expect(stateRef.current?.status).toBe('ready');
        expect(stateRef.current?.activeServerUrl).toContain('api.workspace-b.example.org');
        const config = mocks.setupGraphQLClient.mock.calls[0]?.[0] as CapturedProviderConfig;
        expect(config.Url).toContain('api.workspace-b.example.org');
        const capturedRefreshFn = config.RefreshFn;

        let inboxCommitToken = '';
        let unregisterToken = '';

        await armPendingInboxAction(async () => {
            inboxCommitToken = await capturedRefreshFn();
        });

        mocks.unregisterDeviceToken.mockImplementation(async () => {
            unregisterToken = await capturedRefreshFn();
            return true;
        });

        await TestRenderer.act(async () => {
            await stateRef.current!.resetToDefaultServer();
            await flushMicrotasks();
        });

        expect(stateRef.current?.status).toBe('no-token');
        expect(stateRef.current?.activeServerUrl).toContain('api.default.example.org');
        expect(inboxCommitToken).toBe('refreshed-workspace-b-token');
        expect(unregisterToken).toBe('refreshed-workspace-b-token');

        // Once resetToDefaultServer() finishes sign-out, RefreshFn must return ''.
        const postResetToken = await capturedRefreshFn();
        expect(postResetToken).toBe('');

        await TestRenderer.act(async () => {
            renderer.unmount();
        });
    });

    it('keeps Workspace B MSAL RefreshFn working inside inbox commit handler and UnregisterDeviceToken during resetToDefaultServer(), then returns "" after sign-out completes', async () => {
        mocks.persistedOverride = 'https://api.workspace-b.example.org';
        mocks.loadMsalTokens.mockResolvedValue({
            idToken: 'initial-msal-b-token',
            accessToken: 'initial-msal-b-access',
            refreshToken: 'msal-refresh-b',
            expiresAt: Date.now() + 3600_000,
            authority: 'https://login.microsoftonline.com/tenant-b',
            clientId: 'msal-client-b',
            serverUrl: 'https://api.workspace-b.example.org',
        });
        mocks.getValidMsalIdToken.mockResolvedValue('refreshed-msal-workspace-b-token');

        const stateRef: { current: MJContextSnapshot | null } = { current: null };
        function Probe() {
            stateRef.current = UseMJ();
            return null;
        }

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                <MJProviderRoot>
                    <Probe />
                </MJProviderRoot>,
            );
            await flushMicrotasks();
        });

        expect(stateRef.current?.status).toBe('ready');
        const config = mocks.setupGraphQLClient.mock.calls[0]?.[0] as CapturedProviderConfig;
        const capturedRefreshFn = config.RefreshFn;

        let inboxCommitToken = '';
        let unregisterToken = '';

        await armPendingInboxAction(async () => {
            inboxCommitToken = await capturedRefreshFn();
        });

        mocks.unregisterDeviceToken.mockImplementation(async () => {
            unregisterToken = await capturedRefreshFn();
            return true;
        });

        await TestRenderer.act(async () => {
            await stateRef.current!.resetToDefaultServer();
            await flushMicrotasks();
        });

        expect(stateRef.current?.status).toBe('no-token');
        expect(inboxCommitToken).toBe('refreshed-msal-workspace-b-token');
        expect(unregisterToken).toBe('refreshed-msal-workspace-b-token');
        expect(await capturedRefreshFn()).toBe('');

        await TestRenderer.act(async () => {
            renderer.unmount();
        });
    });

    it('keeps MSAL RefreshFn working inside inbox commit handler and UnregisterDeviceToken during signOut(), then returns "" after sign-out completes', async () => {
        mocks.loadMsalTokens.mockResolvedValue({
            idToken: 'initial-msal-default-token',
            accessToken: 'initial-msal-default-access',
            refreshToken: 'msal-refresh-default',
            expiresAt: Date.now() + 3600_000,
            authority: 'https://login.microsoftonline.com/tenant-default',
            clientId: 'msal-client-default',
            serverUrl: 'https://api.default.example.org',
        });
        mocks.getValidMsalIdToken.mockResolvedValue('refreshed-msal-signout-token');

        const stateRef: { current: MJContextSnapshot | null } = { current: null };
        function Probe() {
            stateRef.current = UseMJ();
            return null;
        }

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                <MJProviderRoot>
                    <Probe />
                </MJProviderRoot>,
            );
            await flushMicrotasks();
        });

        expect(stateRef.current?.status).toBe('ready');
        const config = mocks.setupGraphQLClient.mock.calls[0]?.[0] as CapturedProviderConfig;
        const capturedRefreshFn = config.RefreshFn;

        let inboxCommitToken = '';
        let unregisterToken = '';

        await armPendingInboxAction(async () => {
            inboxCommitToken = await capturedRefreshFn();
        });

        mocks.unregisterDeviceToken.mockImplementation(async () => {
            unregisterToken = await capturedRefreshFn();
            return true;
        });

        await TestRenderer.act(async () => {
            await stateRef.current!.signOut();
            await flushMicrotasks();
        });

        expect(stateRef.current?.status).toBe('no-token');
        expect(inboxCommitToken).toBe('refreshed-msal-signout-token');
        expect(unregisterToken).toBe('refreshed-msal-signout-token');
        expect(await capturedRefreshFn()).toBe('');

        await TestRenderer.act(async () => {
            renderer.unmount();
        });
    });

    it('rejects teardown refresh when stored token serverUrl does not match the session booted endpoint', async () => {
        mocks.persistedOverride = 'https://api.workspace-b.example.org';
        mocks.loadAuth0Tokens.mockResolvedValueOnce({
            idToken: 'initial-workspace-b-token',
            accessToken: 'initial-workspace-b-access',
            refreshToken: 'auth0-refresh-b',
            expiresAt: Date.now() + 3600_000,
            domain: 'b.us.auth0.com',
            clientId: 'client-b',
            serverUrl: 'https://api.workspace-b.example.org',
        });
        mocks.getValidAuth0IdToken.mockResolvedValue('wrong-server-token');

        const stateRef: { current: MJContextSnapshot | null } = { current: null };
        function Probe() {
            stateRef.current = UseMJ();
            return null;
        }

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                <MJProviderRoot>
                    <Probe />
                </MJProviderRoot>,
            );
            await flushMicrotasks();
        });

        expect(stateRef.current?.status).toBe('ready');
        const config = mocks.setupGraphQLClient.mock.calls[0]?.[0] as CapturedProviderConfig;
        const capturedRefreshFn = config.RefreshFn;

        // Stored token now belongs to a different workspace server -> RefreshFn must refuse.
        mocks.loadAuth0Tokens.mockResolvedValue({
            idToken: 'other-server-jwt',
            accessToken: 'other-server-access',
            refreshToken: 'other-refresh',
            expiresAt: Date.now() + 3600_000,
            serverUrl: 'https://api.other-tenant.example.org',
        });

        let unregisterToken = 'unset';
        mocks.unregisterDeviceToken.mockImplementation(async () => {
            unregisterToken = await capturedRefreshFn();
            return true;
        });

        await TestRenderer.act(async () => {
            await stateRef.current!.resetToDefaultServer();
            await flushMicrotasks();
        });

        expect(unregisterToken).toBe('');
        expect(mocks.getValidAuth0IdToken).not.toHaveBeenCalled();

        await TestRenderer.act(async () => {
            renderer.unmount();
        });
    });

    it('still blocks RefreshFn immediately when signOut cancels an in-flight boot before it reaches ready', async () => {
        mocks.loadAuth0Tokens.mockResolvedValue({
            idToken: 'inflight-auth0-token',
            accessToken: 'inflight-auth0-access',
            refreshToken: 'auth0-refresh-inflight',
            expiresAt: Date.now() + 3600_000,
            serverUrl: 'https://api.default.example.org',
        });
        mocks.getValidAuth0IdToken.mockResolvedValue('should-not-refresh');

        let resolveBoot!: () => void;
        mocks.setupGraphQLClient.mockImplementation(
            () =>
                new Promise<void>((resolve) => {
                    resolveBoot = resolve;
                }),
        );

        const stateRef: { current: MJContextSnapshot | null } = { current: null };
        function Probe() {
            stateRef.current = UseMJ();
            return null;
        }

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                <MJProviderRoot>
                    <Probe />
                </MJProviderRoot>,
            );
            await flushMicrotasks();
        });

        expect(stateRef.current?.status).toBe('loading');
        const config = mocks.setupGraphQLClient.mock.calls[0]?.[0] as CapturedProviderConfig;
        const capturedRefreshFn = config.RefreshFn;

        let tokenDuringCancelledSignOut = 'unset';
        mocks.unregisterDeviceToken.mockImplementation(async () => {
            tokenDuringCancelledSignOut = await capturedRefreshFn();
            return true;
        });

        await TestRenderer.act(async () => {
            await stateRef.current!.signOut();
            await flushMicrotasks();
        });

        expect(tokenDuringCancelledSignOut).toBe('');
        expect(mocks.getValidAuth0IdToken).not.toHaveBeenCalled();

        // Resolving the cancelled boot must not enter ready.
        await TestRenderer.act(async () => {
            resolveBoot();
            await flushMicrotasks();
        });
        expect(stateRef.current?.status).toBe('no-token');

        await TestRenderer.act(async () => {
            renderer.unmount();
        });
    });

    it('raises fresh-login flag, clears staged chat handoff, wipes MMKV cache, and bounds hung UnregisterDeviceToken on signOut()', async () => {
        ClearFreshLoginRequired();
        const convId = '11111111-2222-3333-4444-555555555555';
        SetPendingChatHandoff(convId, 'Unsent prompt', null);
        await GetMobileLocalStorageProvider().SetItem('cached-key', { value: 42 }, 'DatasetCache');

        // Simulate a hung UnregisterDeviceToken (MJAPI unreachable) so signOut must not wedge.
        mocks.unregisterDeviceToken.mockImplementation(() => new Promise<boolean>(() => undefined));

        const stateRef: { current: MJContextSnapshot | null } = { current: null };
        function Probe() {
            stateRef.current = UseMJ();
            return null;
        }

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                <MJProviderRoot>
                    <Probe />
                </MJProviderRoot>,
            );
            await flushMicrotasks();
        });

        try {
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
            await TestRenderer.act(async () => {
                const signOutPromise = stateRef.current!.signOut();
                await vi.advanceTimersByTimeAsync(3_500);
                await signOutPromise;
            });
        } finally {
            vi.useRealTimers();
        }

        expect(stateRef.current?.status).toBe('no-token');
        expect(IsFreshLoginRequired()).toBe(true);
        expect(ConsumePendingChatHandoff(convId)).toBeNull();
        expect(await GetMobileLocalStorageProvider().GetItem('cached-key', 'DatasetCache')).toBeNull();

        await TestRenderer.act(async () => {
            renderer.unmount();
        });
    });
});
