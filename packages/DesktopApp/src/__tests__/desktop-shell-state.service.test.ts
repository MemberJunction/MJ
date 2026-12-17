import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
    DesktopBridgeAuthSession,
    DesktopBridgeAuthSessionChangedEvent,
    DesktopBridgePkceStartRequest,
    DesktopBridgeUpdateSnapshot,
} from '@memberjunction/ng-auth-services';
import type { ParsedExplorerDesktopDeepLink } from '@memberjunction/ng-explorer-core';

// Shared mock state hoisted for Vitest module mocks
const mocks = vi.hoisted(() => {
    const createSimpleSubject = <T>() => {
        const listeners = new Set<(value: T) => void>();
        return {
            next: (value: T) => {
                for (const listener of Array.from(listeners)) {
                    listener(value);
                }
            },
            asObservable: () => ({
                subscribe: (listener: (value: T) => void) => {
                    listeners.add(listener);
                    return {
                        unsubscribe: () => {
                            listeners.delete(listener);
                        },
                    };
                },
            }),
        };
    };

    const updateSnapshotSubject = createSimpleSubject<DesktopBridgeUpdateSnapshot>();
    const authSessionChangedSubject = createSimpleSubject<DesktopBridgeAuthSessionChangedEvent>();
    const deepLinkIntentSubject = createSimpleSubject<ParsedExplorerDesktopDeepLink>();
    const mainNavigateSubject = createSimpleSubject<{
        Route: 'chat' | 'dashboards' | 'explorer';
        DashboardId?: string;
        EntityName?: string;
        RecordKey?: string;
    }>();

    let storedSession: DesktopBridgeAuthSession | null = null;
    const savedSessions: DesktopBridgeAuthSession[] = [];
    const startedPkceRequests: DesktopBridgePkceStartRequest[] = [];
    const setupGraphqlCalls: Array<{ Token: string; Url: string; WsUrl: string }> = [];
    const configCalls: Array<{ Engine: string; ForceRefresh: boolean; UserId: string; ProviderId: string }> = [];
    const releasedShardProviders: object[] = [];
    const deletedIndexedDbs: string[] = [];

    let nextUserId = 'user-a';
    let nextUserEmail = 'alice@northstar.example';
    let nextProviderId = 'provider-1';
    let dashboardThrowPermissionConstrained = false;
    let editableDashboardIds = new Set<string>(['dash-editable']);

    class MockPermissionConstrainedError extends Error {
        constructor(message = 'Permission constrained') {
            super(message);
            this.name = 'PermissionConstrainedError';
        }
    }

    const createEngineFactory = (engineName: string) => ({
        GetProviderInstance: (provider: { Id?: string }) => ({
            Config: async (forceRefresh: boolean, user: { ID: string } | null) => {
                configCalls.push({
                    Engine: engineName,
                    ForceRefresh: forceRefresh,
                    UserId: user?.ID ?? '',
                    ProviderId: provider?.Id ?? '',
                });
            },
            get Dashboards() {
                if (dashboardThrowPermissionConstrained) {
                    throw new MockPermissionConstrainedError('No read access to MJ: Dashboards');
                }
                return [
                    { ID: 'dash-editable', Name: 'Editable Ops' },
                    { ID: 'dash-readonly', Name: 'Readonly Ops' },
                ];
            },
            get DashboardCategories() {
                if (dashboardThrowPermissionConstrained) {
                    throw new MockPermissionConstrainedError('No read access to MJ: Dashboard Categories');
                }
                return [{ ID: 'cat-1', Name: 'Operations' }];
            },
            GetDashboardPermissions: (dashboardId: string, _userId: string) => ({
                DashboardID: dashboardId,
                CanRead: true,
                CanEdit: editableDashboardIds.has(dashboardId),
                CanDelete: false,
                CanShare: false,
                IsOwner: false,
                PermissionSource: editableDashboardIds.has(dashboardId) ? 'direct' : 'none',
            }),
        }),
    });

    const bridgeService = {
        IsElectron: true,
        Platform: 'darwin' as const,
        BridgeVersion: '1.0.0',
        UpdateSnapshot$: updateSnapshotSubject.asObservable(),
        AuthSessionChanged$: authSessionChangedSubject.asObservable(),
        HasAuthSession: async () => storedSession !== null,
        GetAuthSession: async () => storedSession,
        SaveAuthSession: async (session: DesktopBridgeAuthSession) => {
            storedSession = session;
            savedSessions.push(session);
            return true;
        },
        ClearAuthSession: async () => {
            storedSession = null;
            return true;
        },
        StartPkceLogin: async (req: DesktopBridgePkceStartRequest) => {
            startedPkceRequests.push(req);
            return true;
        },
        GetUpdateSnapshot: async () => ({ status: 'idle' as const, currentVersion: '6.3.0-edge.5' }),
        GetWindowState: async () => ({ IsMaximized: false, IsFullScreen: false, Platform: 'darwin' as const }),
        MinimizeWindow: async () => true,
        ToggleMaximizeWindow: async () => true,
        CloseWindow: async () => true,
        ApplyUpdate: async () => true,
    };

    const desktopIntegrationService = {
        DeepLinkIntent$: deepLinkIntentSubject.asObservable(),
        MainNavigate$: mainNavigateSubject.asObservable(),
        TearOffDashboard: async () => true,
        OpenExternalUrl: async () => true,
    };

    return {
        updateSnapshotSubject,
        authSessionChangedSubject,
        deepLinkIntentSubject,
        mainNavigateSubject,
        getStoredSession: () => storedSession,
        setStoredSession: (s: DesktopBridgeAuthSession | null) => {
            storedSession = s;
        },
        savedSessions,
        startedPkceRequests,
        setupGraphqlCalls,
        configCalls,
        releasedShardProviders,
        deletedIndexedDbs,
        setNextSessionContext: (userId: string, email: string, providerId: string) => {
            nextUserId = userId;
            nextUserEmail = email;
            nextProviderId = providerId;
        },
        getNextSessionContext: () => ({ nextUserId, nextUserEmail, nextProviderId }),
        setDashboardPermissionConstrained: (flag: boolean) => {
            dashboardThrowPermissionConstrained = flag;
        },
        setEditableDashboardIds: (ids: string[]) => {
            editableDashboardIds = new Set(ids);
        },
        MockPermissionConstrainedError,
        createEngineFactory,
        bridgeService,
        desktopIntegrationService,
    };
});

vi.mock('@angular/core', () => ({
    Injectable: () => (target: unknown) => target,
    inject: (token: { name?: string }) =>
        token?.name === 'DesktopShellIntegrationService' ? mocks.desktopIntegrationService : mocks.bridgeService,
}));

vi.mock('@memberjunction/core', () => {
    class MockCompositeKey {
        public KeyValuePairs: Array<{ FieldName: string; Value: string }>;
        constructor(pairs: Array<{ FieldName: string; Value: string }>) {
            this.KeyValuePairs = pairs;
        }
        public ToConcatenatedString(): string {
            return this.KeyValuePairs.map((p) => `${p.FieldName}|${p.Value}`).join('||');
        }
        public static FromURLSegment(
            entityInfo: { FirstPrimaryKey: { Name: string } },
            rawSegment: string
        ): MockCompositeKey {
            if (rawSegment.includes('|')) {
                const pairs = rawSegment.split('||').map((part) => {
                    const [field, ...rest] = part.split('|');
                    return { FieldName: field, Value: rest.join('|') };
                });
                return new MockCompositeKey(pairs);
            }
            return new MockCompositeKey([{ FieldName: entityInfo.FirstPrimaryKey.Name, Value: rawSegment }]);
        }
    }

    return {
        CompositeKey: MockCompositeKey,
        EntityInfo: class {},
        PermissionConstrainedError: mocks.MockPermissionConstrainedError,
        RunView: {
            FromMetadataProvider: () => ({
                RunView: async () => ({ Success: true, Results: [] }),
            }),
        },
        SetProvider: () => undefined,
        UserInfo: class {},
    };
});

vi.mock('@memberjunction/core-entities', () => ({
    UserInfoEngine: mocks.createEngineFactory('UserInfoEngine'),
    ArtifactMetadataEngine: mocks.createEngineFactory('ArtifactMetadataEngine'),
    ConversationEngine: mocks.createEngineFactory('ConversationEngine'),
    DashboardEngine: mocks.createEngineFactory('DashboardEngine'),
    MJEnvironmentEntityExtended: { DefaultEnvironmentID: 'env-default' },
    MJApplicationEntity: class {},
    MJArtifactEntity: class {},
    MJConversationEntity: class {},
    MJDashboardCategoryEntity: class {},
    MJDashboardEntity: class {},
}));

vi.mock('@memberjunction/ai-engine-base', () => ({
    AIEngineBase: mocks.createEngineFactory('AIEngineBase'),
}));

vi.mock('@memberjunction/graphql-dataprovider', () => ({
    GraphQLDataProvider: class {},
    GraphQLProviderConfigData: class {
        public Token: string;
        public URL: string;
        public WSURL: string;
        constructor(token: string, url: string, wsUrl: string) {
            this.Token = token;
            this.URL = url;
            this.WSURL = wsUrl;
        }
    },
    SetupGraphQLClient: async (cfg: { Token: string; URL: string; WSURL: string }) => {
        mocks.setupGraphqlCalls.push({ Token: cfg.Token, Url: cfg.URL, WsUrl: cfg.WSURL });
        const { nextUserId, nextUserEmail, nextProviderId } = mocks.getNextSessionContext();
        const customEntity = {
            ID: 'ent-custom-1',
            Name: 'CustomOrders',
            FirstPrimaryKey: { Name: 'OrderCode' },
        };
        const entities = [customEntity];
        return {
            Id: nextProviderId,
            CurrentUser: { ID: nextUserId, Email: nextUserEmail, Name: nextUserId },
            Entities: entities,
            EntityByName: (name: string) =>
                entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
        };
    },
}));

vi.mock('@memberjunction/ng-auth-services', () => ({
    AuthProviderCatalog: { Fetch: async () => [] },
    DesktopBridgeService: class DesktopBridgeService {},
    LoginScreenLoader: { Fetch: async () => null },
}));

vi.mock('@memberjunction/ng-explorer-core', () => ({
    DesktopShellIntegrationService: class DesktopShellIntegrationService {},
}));

vi.mock('@memberjunction/realtime-runtime', () => ({
    ReleaseRecordingShardsAtLogout: async (provider: object) => {
        mocks.releasedShardProviders.push(provider);
        return { Delivered: 0, TimedOut: false };
    },
}));

import { DesktopShellStateService } from '../../renderer-app/app/desktop-shell-state.service.js';

describe('DesktopShellStateService (P1-1, P1-2, P1-4, P2-2 renderer regressions)', () => {
    beforeEach(() => {
        mocks.setStoredSession(null);
        mocks.savedSessions.length = 0;
        mocks.startedPkceRequests.length = 0;
        mocks.setupGraphqlCalls.length = 0;
        mocks.configCalls.length = 0;
        mocks.releasedShardProviders.length = 0;
        mocks.deletedIndexedDbs.length = 0;
        mocks.setNextSessionContext('user-a', 'alice@northstar.example', 'provider-a');
        mocks.setDashboardPermissionConstrained(false);
        mocks.setEditableDashboardIds(['dash-editable']);

        vi.stubGlobal('window', {
            location: { hash: '' },
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
            matchMedia: () => ({ matches: false }),
        });
        vi.stubGlobal('indexedDB', {
            deleteDatabase: (name: string) => {
                mocks.deletedIndexedDbs.push(name);
                const req: { onsuccess?: () => void } = {};
                queueMicrotask(() => req.onsuccess?.());
                return req;
            },
        });
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('persists ServerUrl in safeStorage and restores remote HTTPS sessions in tear-off windows without leaking tokens to localhost:4000 (P1-1)', async () => {
        const svc1 = new DesktopShellStateService();
        const connected = await svc1.SignInWithBearerToken(
            'https://api.northstar.example/graphql',
            'bearer-prod-secret'
        );
        expect(connected).toBe(true);
        expect(mocks.savedSessions[0]?.ServerUrl).toBe('https://api.northstar.example/graphql');
        expect(mocks.setupGraphqlCalls[0]?.Url).toBe('https://api.northstar.example/graphql');
        svc1.ngOnDestroy();

        // Simulate opening a tear-off window (fresh DesktopShellStateService instance on #/tearoff/dashboard/dash-editable)
        vi.stubGlobal('window', {
            location: { hash: '#/tearoff/dashboard/dash-editable' },
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
            matchMedia: () => ({ matches: false }),
        });

        const tearOffSvc = new DesktopShellStateService();
        await tearOffSvc.Initialize();

        expect(tearOffSvc.Snapshot.ServerUrl).toBe('https://api.northstar.example/graphql');
        expect(mocks.setupGraphqlCalls[1]?.Url).toBe('https://api.northstar.example/graphql');
        expect(mocks.setupGraphqlCalls[1]?.WsUrl).toBe('wss://api.northstar.example/graphql');
        expect(mocks.setupGraphqlCalls.every((c) => !c.Url.includes('localhost:4000'))).toBe(true);
        tearOffSvc.ngOnDestroy();
    });

    it('refuses to send a restored HTTPS keychain token over cleartext HTTP (P1-1)', async () => {
        mocks.setStoredSession({
            AccessToken: 'https-only-token',
            ExpiresAtEpochMs: Date.now() + 60_000,
            Provider: 'entra',
            ServerUrl: 'https://api.northstar.example/graphql',
        });

        const svc = new DesktopShellStateService();
        await svc.Initialize();
        mocks.setupGraphqlCalls.length = 0;

        // AuthSessionChanged event attempting to downgrade an HTTPS session to cleartext http://localhost:4000 must fail closed
        mocks.authSessionChangedSubject.next({
            Authenticated: true,
            ServerUrl: 'http://localhost:4000/graphql',
            Provider: 'entra',
        });
        await new Promise((r) => setTimeout(r, 10));

        expect(mocks.setupGraphqlCalls).toHaveLength(0);
        expect(svc.Snapshot.ConnectionStatus).toBe('disconnected');
        expect(svc.Snapshot.ErrorMessage).toMatch(/downgrade HTTPS/i);
        svc.ngOnDestroy();
    });

    it('routes external SSO login through main-process PKCE IPC and transitions on AuthSessionChanged$ (P1-2)', async () => {
        const svc = new DesktopShellStateService();
        svc.SetServerUrl('https://api.northstar.example/graphql');
        await svc.Initialize();

        await svc.LaunchExternalProviderLogin({
            name: 'MicrosoftEntra',
            driverClass: 'MSALAuthProvider',
            displayName: 'Microsoft Entra ID',
            sequence: 1,
            isDefault: true,
            clientId: 'entra-desktop-client',
            issuer: 'https://login.microsoftonline.com/tenant-1/v2.0',
            scopes: ['openid', 'profile', 'email'],
        });

        expect(mocks.startedPkceRequests).toEqual([
            {
                ClientId: 'entra-desktop-client',
                ServerUrl: 'https://api.northstar.example/graphql',
                Provider: 'entra',
                Issuer: 'https://login.microsoftonline.com/tenant-1/v2.0',
                Scope: 'openid profile email',
            },
        ]);

        // Main process completes mj://auth/callback exchange, writes safeStorage, and emits AuthSessionChanged$
        mocks.setStoredSession({
            AccessToken: 'pkce-fresh-token',
            ExpiresAtEpochMs: Date.now() + 3_600_000,
            Provider: 'entra',
            ServerUrl: 'https://api.northstar.example/graphql',
        });
        mocks.authSessionChangedSubject.next({
            Authenticated: true,
            ServerUrl: 'https://api.northstar.example/graphql',
            Provider: 'entra',
        });
        await new Promise((r) => setTimeout(r, 10));

        expect(svc.Snapshot.ConnectionStatus).toBe('connected');
        expect(mocks.setupGraphqlCalls[0]?.Token).toBe('pkce-fresh-token');
        expect(mocks.setupGraphqlCalls[0]?.Url).toBe('https://api.northstar.example/graphql');
        svc.ngOnDestroy();
    });

    it('clears IndexedDB + flushes recording shards on SignOut, forces Config(true) on SignIn, guards PermissionConstrainedError, and derives CanEdit (P1-4)', async () => {
        const svc = new DesktopShellStateService();
        await svc.SignInWithBearerToken('https://api.northstar.example/graphql', 'tok-user-a');

        // All 5 engines hydrated via GetProviderInstance(...).Config(true, ...)
        expect(mocks.configCalls.filter((c) => c.UserId === 'user-a' && c.ForceRefresh === true)).toHaveLength(5);
        expect(svc.Snapshot.SelectedDashboardId).toBe('dash-editable');
        expect(svc.Snapshot.SelectedDashboardCanEdit).toBe(true);
        expect(svc.CanEditDashboard('dash-editable')).toBe(true);
        expect(svc.CanEditDashboard('dash-readonly')).toBe(false);

        // Selecting a read-only dashboard updates SelectedDashboardCanEdit to false
        svc.SelectDashboard('dash-readonly');
        expect(svc.Snapshot.SelectedDashboardCanEdit).toBe(false);

        // SignOut flushes recording shards, clears safeStorage, and deletes MJ_Metadata IndexedDB
        await svc.SignOut();
        expect(mocks.releasedShardProviders).toHaveLength(1);
        expect(mocks.getStoredSession()).toBeNull();
        expect(mocks.deletedIndexedDbs).toContain('MJ_Metadata');
        expect(svc.Snapshot.SelectedDashboardCanEdit).toBe(false);

        // SignIn as restricted User B where DashboardEngine throws PermissionConstrainedError
        mocks.setNextSessionContext('user-b', 'bob@northstar.example', 'provider-b');
        mocks.setDashboardPermissionConstrained(true);
        const connectedB = await svc.SignInWithBearerToken('https://api.northstar.example/graphql', 'tok-user-b');
        expect(connectedB).toBe(true);
        expect(svc.Snapshot.ConnectionStatus).toBe('connected');
        expect(svc.Snapshot.Dashboards).toEqual([]);
        expect(svc.Snapshot.DashboardCategories).toEqual([]);
        expect(svc.Snapshot.SelectedDashboardCanEdit).toBe(false);
        expect(mocks.configCalls.filter((c) => c.UserId === 'user-b' && c.ForceRefresh === true)).toHaveLength(5);
        svc.ngOnDestroy();
    });

    it('normalizes non-ID entity primary keys via CompositeKey.FromURLSegment and ignores tearOff=true deep links in main window (P2-2)', async () => {
        const svc = new DesktopShellStateService();
        await svc.Initialize();
        await svc.SignInWithBearerToken('https://api.northstar.example/graphql', 'tok-user-a');

        svc.SelectEntity('CustomOrders', 'ORD-991');
        expect(svc.Snapshot.SelectedEntityName).toBe('CustomOrders');
        expect(svc.Snapshot.SelectedRecordId).toBe('OrderCode|ORD-991');

        // Incoming tearOff=true dashboard deep link does NOT alter main window active section
        mocks.deepLinkIntentSubject.next({ Kind: 'dashboard', DashboardId: 'dash-readonly', TearOff: true });
        expect(svc.Snapshot.ActiveSection).toBe('explorer');
        expect(svc.Snapshot.SelectedEntityName).toBe('CustomOrders');

        svc.ngOnDestroy();
    });
});
