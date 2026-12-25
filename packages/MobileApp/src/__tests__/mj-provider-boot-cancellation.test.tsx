/**
 * @fileoverview Regression tests for `MJProviderRoot` boot cancellation (`F-1`), hard-update
 * gate preservation during `resetToDefaultServer` sign-out (`F-2`), and `+not-found.tsx`
 * query-string forwarding to plugin deep-link handlers (`F-3`).
 */

import { createRequire } from 'node:module';
import type React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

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

const mocks = vi.hoisted(() => ({
    setupGraphQLClient: vi.fn(),
    flushPendingCommit: vi.fn(),
    unregisterDeviceToken: vi.fn(),
    clearAuth0Tokens: vi.fn(async () => undefined),
    clearMsalTokens: vi.fn(async () => undefined),
    loadAuth0Tokens: vi.fn(async () => null),
    loadMsalTokens: vi.fn(async () => null),
    secureStoreGet: vi.fn(async () => null as string | null),
    secureStoreSet: vi.fn(async () => undefined),
    secureStoreDelete: vi.fn(async () => undefined),
    persistedOverride: null as string | null,
    clearPersistedOverride: vi.fn(),
    savePersistedOverride: vi.fn(),
    pathname: '/query-probe/item-1',
    searchParams: {} as Record<string, string | string[] | undefined>,
    enabledModules: undefined as readonly string[] | undefined,
    capturedRawUrl: '' as string,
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
                        capabilities: {
                            enabledModules: mocks.enabledModules,
                        },
                    },
                },
            };
        },
    },
}));

vi.mock('expo-router', () => ({
    Redirect: () => null,
    router: { replace: vi.fn(), push: vi.fn(), back: vi.fn() },
    usePathname: () => mocks.pathname,
    useGlobalSearchParams: () => mocks.searchParams,
}));

vi.mock('@memberjunction/graphql-dataprovider', () => {
    class MockGraphQLDataProvider {
        public CurrentUser = { ID: 'user-b', Name: 'Workspace B User' };
        public ClearLocalCache = vi.fn(async () => undefined);
        public CloseWebSocket = vi.fn();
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
    ConversationsRuntime: { Instance: { Reset: vi.fn() } },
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

vi.mock('@/auth/auth0', () => ({
    ClearAuth0Tokens: mocks.clearAuth0Tokens,
    DoesAuth0TokenMatchServer: () => false,
    GetValidAuth0IdToken: vi.fn(async () => ''),
    IsAuth0Expired: () => false,
    LoadAuth0Tokens: mocks.loadAuth0Tokens,
    PersistAuth0Tokens: vi.fn(async () => undefined),
}));

vi.mock('@/auth/msal', () => ({
    ClearStoredTokens: mocks.clearMsalTokens,
    DoesMsalTokenMatchServer: () => false,
    GetValidIdToken: vi.fn(async () => ''),
    IsExpired: () => false,
    LoadStoredTokens: mocks.loadMsalTokens,
}));

vi.mock('@/data/services/notifications', () => ({
    UnregisterDeviceToken: mocks.unregisterDeviceToken,
}));

vi.mock('@/data/preferences', () => ({
    ClearUserScopedPreferences: vi.fn(async () => undefined),
    GetLastPreferenceOwnerUserId: () => null,
    HydratePreferencesFromUserSettings: vi.fn(async () => undefined),
}));

vi.mock('@/data/offline-queue', () => ({
    Clear: vi.fn(async () => undefined),
}));

vi.mock('@/data/mention-display', () => ({
    ResetMentionCaches: vi.fn(),
}));

vi.mock('@/data/services/attachment-storage', () => ({
    ResetModalityCache: vi.fn(),
    AttachCapturedFileToMessage: vi.fn(),
    AttachFileIdToMessage: vi.fn(),
    LinkFileToRecord: vi.fn(),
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

vi.mock('@/inbox/inbox-store', () => ({
    MobileInboxStore: {
        Instance: {
            FlushPendingCommit: mocks.flushPendingCommit,
            Reset: vi.fn(),
        },
    },
}));

vi.mock('@/components/home/approvals-store', () => ({
    MobileApprovalsStore: {
        Instance: {
            Reset: vi.fn(),
        },
    },
}));

import { RegisterClass } from '@memberjunction/global';
import {
    BaseMobileModulePlugin,
    type MobileDeepLinkHandler,
} from '@/host/BaseMobileModulePlugin';
import { MJProviderRoot, UseMJ } from '@/providers/mj-provider';
import { SerializeStoredDevToken } from '@/auth/dev-token-store';
import NotFoundScreen from '../../app/+not-found';

type MJContextSnapshot = ReturnType<typeof UseMJ>;

@RegisterClass(BaseMobileModulePlugin, 'QueryStringProbePlugin')
class QueryStringProbePlugin extends BaseMobileModulePlugin {
    public get ModuleKey(): string {
        return 'QueryStringProbePlugin';
    }
    public get DisplayName(): string {
        return 'Query Probe';
    }
    public get ApplicationSlug(): string {
        return 'query-probe';
    }
    public override get EnabledByDefault(): boolean {
        return false;
    }
    public override get DeepLinkHandlers(): readonly MobileDeepLinkHandler[] {
        return [
            {
                Pattern: 'query-probe/:itemId',
                ResolveRoute: (params, rawUrl) => {
                    mocks.capturedRawUrl = rawUrl;
                    return {
                        Route: '/plugin/[slug]',
                        Params: { slug: 'query-probe', itemId: params['itemId'] ?? '' },
                    };
                },
            },
        ];
    }
}

beforeEach(() => {
    expect(QueryStringProbePlugin).toBeDefined();
    mocks.setupGraphQLClient.mockReset();
    mocks.flushPendingCommit.mockReset().mockResolvedValue(undefined);
    mocks.unregisterDeviceToken.mockReset().mockResolvedValue(undefined);
    mocks.clearPersistedOverride.mockReset();
    mocks.savePersistedOverride.mockReset();
    mocks.loadAuth0Tokens.mockReset().mockResolvedValue(null);
    mocks.loadMsalTokens.mockReset().mockResolvedValue(null);
    mocks.secureStoreGet.mockReset().mockResolvedValue(null);
    mocks.persistedOverride = null;
    mocks.pathname = '/query-probe/item-1';
    mocks.searchParams = {};
    mocks.enabledModules = undefined;
    mocks.capturedRawUrl = '';
    vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) => {
            const url = String(input);
            if (url.includes('workspace-b') && url.includes('/client-version-policy')) {
                return new Response(
                    JSON.stringify({
                        minSupportedVersion: '9.0.0',
                        recommendedVersion: '9.0.0',
                        updateUrl: null,
                        releaseNotesUrl: null,
                        forceUpdate: true,
                        message: 'Upgrade required on Workspace B',
                    }),
                    { status: 200, headers: { 'content-type': 'application/json' } },
                );
            }
            if (url.includes('/auth/providers')) {
                return new Response(JSON.stringify({ providers: [] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                });
            }
            return new Response(JSON.stringify({}), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            });
        }),
    );
});

describe('MJProviderRoot bootWith cancellation guard & Tier 1 reset ordering (F-1, F-2)', () => {
    it('cancels an in-flight bootWith when resetToDefaultServer runs and keeps forceUpdateRequired up until signOut completes', async () => {
        // Persist Workspace B override + stored dev token bound to Workspace B
        mocks.persistedOverride = 'https://api.workspace-b.example.org';
        mocks.secureStoreGet.mockResolvedValue(
            SerializeStoredDevToken('token-for-b', 'https://api.workspace-b.example.org/graphql'),
        );

        let resolveBootSetup!: () => void;
        mocks.setupGraphQLClient.mockImplementation(
            () =>
                new Promise<void>((resolve) => {
                    resolveBootSetup = resolve;
                }),
        );

        let resolveFlush!: () => void;
        mocks.flushPendingCommit.mockImplementation(
            () =>
                new Promise<void>((resolve) => {
                    resolveFlush = resolve;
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
            await Promise.resolve();
            await Promise.resolve();
            await Promise.resolve();
        });

        // Workspace B policy forced update while setupGraphQLClient is still pending
        expect(mocks.setupGraphQLClient).toHaveBeenCalledTimes(1);
        expect(stateRef.current?.hasSwitchedServer).toBe(true);
        expect(stateRef.current?.forceUpdateRequired).toBe(true);
        expect(stateRef.current?.status).toBe('loading');

        // Start resetToDefaultServer -> blocks inside signOut's FlushPendingCommit
        let resetPromise!: Promise<void>;
        await TestRenderer.act(async () => {
            resetPromise = stateRef.current!.resetToDefaultServer();
            await Promise.resolve();
        });

        // F-2: While signOut is still flushing, hard-update gate remains raised and status stays 'loading'
        expect(stateRef.current?.forceUpdateRequired).toBe(true);
        expect(stateRef.current?.status).toBe('loading');

        // Complete signOut + reset
        await TestRenderer.act(async () => {
            resolveFlush();
            await resetPromise;
            await Promise.resolve();
        });

        expect(stateRef.current?.status).toBe('no-token');
        expect(stateRef.current?.forceUpdateRequired).toBe(false);
        expect(stateRef.current?.hasSwitchedServer).toBe(false);
        expect(stateRef.current?.activeServerUrl).toContain('api.default.example.org');

        // F-1: Now the stale Workspace B setupGraphQLClient finally resolves -> MUST NOT override status or activeServerUrl!
        await TestRenderer.act(async () => {
            resolveBootSetup();
            await Promise.resolve();
            await Promise.resolve();
            await Promise.resolve();
        });

        expect(stateRef.current?.status).toBe('no-token');
        expect(stateRef.current?.authMethod).toBeNull();
        expect(stateRef.current?.activeServerUrl).toContain('api.default.example.org');
        expect(stateRef.current?.activeServerUrl).not.toContain('workspace-b');

        await TestRenderer.act(async () => {
            renderer.unmount();
        });
    });

    it('also suppresses stale bootWith errors when setupGraphQLClient rejects after signOut', async () => {
        mocks.persistedOverride = 'https://api.workspace-b.example.org';
        mocks.secureStoreGet.mockResolvedValue(
            SerializeStoredDevToken('token-for-b', 'https://api.workspace-b.example.org/graphql'),
        );

        let rejectBootSetup!: (err: Error) => void;
        mocks.setupGraphQLClient.mockImplementation(
            () =>
                new Promise<void>((_resolve, reject) => {
                    rejectBootSetup = reject;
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
            await Promise.resolve();
            await Promise.resolve();
            await Promise.resolve();
        });

        await TestRenderer.act(async () => {
            await stateRef.current!.signOut();
        });
        expect(stateRef.current?.status).toBe('no-token');

        // Stale rejection MUST be ignored rather than flipping login screen to status='error'
        await TestRenderer.act(async () => {
            rejectBootSetup(new Error('stale network error'));
            await Promise.resolve();
            await Promise.resolve();
        });

        expect(stateRef.current?.status).toBe('no-token');
        expect(stateRef.current?.error).toBeNull();

        await TestRenderer.act(async () => {
            renderer.unmount();
        });
    });
});

describe('+not-found.tsx query-string forwarding for web plugin deep links (F-3)', () => {
    it('reconstructs query parameters from useGlobalSearchParams before invoking plugin ResolveRoute', async () => {
        mocks.enabledModules = ['QueryStringProbePlugin'];
        mocks.pathname = '/query-probe/item-42';
        mocks.searchParams = { tab: 'details', ref: 'email' };

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(<NotFoundScreen />);
        });
        expect(mocks.capturedRawUrl).toBe('/query-probe/item-42?tab=details&ref=email');
        await TestRenderer.act(async () => {
            renderer.unmount();
        });
    });
});
