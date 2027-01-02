import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
    DesktopBridgeAuthSession,
    DesktopBridgeAuthSessionChangedEvent,
    DesktopBridgePkceStartRequest,
    DesktopBridgeUpdateSnapshot,
    DesktopWorkspaceSummary,
} from '@memberjunction/ng-auth-services';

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
    const deepLinkSubject = createSimpleSubject<string>();
    const mainNavigateSubject = createSimpleSubject<{
        Route: 'chat' | 'dashboards' | 'explorer';
        ChatConversationId?: string;
        DashboardId?: string;
        EntityName?: string;
        RecordKey?: string;
        AppSlug?: string;
        VoiceSessionActive?: boolean;
        PromptText?: string;
        AgentId?: string;
        AgentName?: string;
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
    let mockAgents: Array<{ ID: string; Name: string; Status?: string }> = [
        { ID: 'agent-ops', Name: 'Northstar Ops', Status: 'Active' },
        { ID: 'agent-fin', Name: 'Acme Finance', Status: 'Active' },
        { ID: 'agent-old', Name: 'Legacy Disabled', Status: 'Disabled' },
    ];
    type MockNotificationFixture = {
        ID: string;
        Title: string | null;
        Message: string | null;
        Unread: boolean;
        ResourceType?: string | null;
        NotificationType?: string | null;
        ResourceRecordID?: string | null;
        ResourceConfiguration?: string | null;
        SourceInboxMessageID?: string | null;
        __mj_CreatedAt?: Date;
    };
    const defaultMockNotifications: MockNotificationFixture[] = [
        {
            ID: 'notif-1',
            Title: 'Approval Needed',
            Message: 'PO-402 requires sign-off',
            Unread: true,
            ResourceType: 'MJ: Approvals',
            NotificationType: 'Approval',
            ResourceRecordID: 'app-402',
            __mj_CreatedAt: new Date('2026-12-17T12:00:00Z'),
        },
        {
            ID: 'notif-2',
            Title: 'Report Ready',
            Message: 'Monthly forecast completed',
            Unread: false,
            ResourceType: 'MJ: Conversations',
            NotificationType: 'System',
            ResourceRecordID: 'conv-88',
            __mj_CreatedAt: new Date('2026-12-17T11:00:00Z'),
        },
    ];
    let mockNotifications: MockNotificationFixture[] = [...defaultMockNotifications];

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
            get Agents() {
                return mockAgents;
            },
            get UserNotifications() {
                return mockNotifications;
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

    const applyUpdateSpy = vi.fn(async () => true);
    const notifyRouteChangedSpy = vi.fn(
        async (_route: string, _params?: Record<string, string | number | boolean | null>) => true
    );
    const openExternalUrlSpy = vi.fn(async (_url: string) => true);
    let savedWorkspaces: DesktopWorkspaceSummary[] = [];
    const switchWorkspaceSpy = vi.fn(async (_workspaceId?: string) => true);
    const removeWorkspaceSpy = vi.fn(async (workspaceId: string) => {
        const before = savedWorkspaces.length;
        savedWorkspaces = savedWorkspaces.filter((w) => w.Id !== workspaceId);
        return savedWorkspaces.length < before;
    });
    const connectWorkspaceSpy = vi.fn(
        async (
            url: string
        ): Promise<{ Success: boolean; Error?: string; Workspace?: DesktopWorkspaceSummary }> => {
            const entry: DesktopWorkspaceSummary = {
                Id: 'ws-connected',
                Name: 'Acme Connected',
                ExplorerUrl: url,
                ApiUrl: `${url.replace(/\/+$/, '')}/graphql`,
                IsActive: true,
            };
            savedWorkspaces = [entry, ...savedWorkspaces.filter((w) => w.Id !== entry.Id)];
            return { Success: true, Workspace: entry };
        }
    );

    const bridgeService: {
        IsElectron: boolean;
        Platform: 'darwin';
        BridgeVersion: string;
        Bridge?: { Shell?: { ConnectWorkspace?: typeof connectWorkspaceSpy } } | null;
        UpdateSnapshot$: ReturnType<typeof updateSnapshotSubject.asObservable>;
        AuthSessionChanged$: ReturnType<typeof authSessionChangedSubject.asObservable>;
        DeepLink$: ReturnType<typeof deepLinkSubject.asObservable>;
        Navigate$: ReturnType<typeof mainNavigateSubject.asObservable>;
        HasAuthSession: () => Promise<boolean>;
        GetAuthSession: () => Promise<DesktopBridgeAuthSession | null>;
        SaveAuthSession: (session: DesktopBridgeAuthSession) => Promise<boolean>;
        ClearAuthSession: () => Promise<boolean>;
        StartPkceLogin: (req: DesktopBridgePkceStartRequest) => Promise<boolean>;
        GetUpdateSnapshot: () => Promise<{ status: 'idle'; currentVersion: string }>;
        GetWindowState: () => Promise<{ IsMaximized: boolean; IsFullScreen: boolean; Platform: 'darwin' }>;
        MinimizeWindow: () => Promise<boolean>;
        ToggleMaximizeWindow: () => Promise<boolean>;
        CloseWindow: () => Promise<boolean>;
        ApplyUpdate: typeof applyUpdateSpy;
        TearOffDashboard: () => Promise<boolean>;
        OpenExternalUrl: typeof openExternalUrlSpy;
        NavigateMain: typeof notifyRouteChangedSpy;
        ListWorkspaces: () => Promise<DesktopWorkspaceSummary[]>;
        SwitchWorkspace: typeof switchWorkspaceSpy;
        RemoveWorkspace: typeof removeWorkspaceSpy;
        ConnectWorkspace?: typeof connectWorkspaceSpy;
    } = {
        IsElectron: true,
        Platform: 'darwin' as const,
        BridgeVersion: '1.0.0',
        Bridge: null,
        UpdateSnapshot$: updateSnapshotSubject.asObservable(),
        AuthSessionChanged$: authSessionChangedSubject.asObservable(),
        DeepLink$: deepLinkSubject.asObservable(),
        Navigate$: mainNavigateSubject.asObservable(),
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
        ApplyUpdate: applyUpdateSpy,
        TearOffDashboard: async () => true,
        OpenExternalUrl: openExternalUrlSpy,
        NavigateMain: notifyRouteChangedSpy,
        ListWorkspaces: async () => [...savedWorkspaces],
        SwitchWorkspace: switchWorkspaceSpy,
        RemoveWorkspace: removeWorkspaceSpy,
        ConnectWorkspace: connectWorkspaceSpy,
    };

    return {
        updateSnapshotSubject,
        authSessionChangedSubject,
        deepLinkSubject,
        mainNavigateSubject,
        getStoredSession: () => storedSession,
        setStoredSession: (s: DesktopBridgeAuthSession | null) => {
            storedSession = s;
        },
        setSavedWorkspaces: (list: DesktopWorkspaceSummary[]) => {
            savedWorkspaces = [...list];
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
        setMockNotifications: (list?: MockNotificationFixture[]) => {
            mockNotifications = list ? [...list] : [...defaultMockNotifications];
        },
        MockPermissionConstrainedError,
        createEngineFactory,
        bridgeService,
        applyUpdateSpy,
        notifyRouteChangedSpy,
        openExternalUrlSpy,
        switchWorkspaceSpy,
        removeWorkspaceSpy,
        connectWorkspaceSpy,
    };
});

vi.mock('@angular/core', () => ({
    Injectable: () => (target: unknown) => target,
    inject: () => mocks.bridgeService,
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
    MJUserNotificationEntity: class {},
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
        mocks.applyUpdateSpy.mockClear();
        mocks.notifyRouteChangedSpy.mockClear();
        mocks.openExternalUrlSpy.mockClear();
        mocks.switchWorkspaceSpy.mockClear();
        mocks.removeWorkspaceSpy.mockClear();
        mocks.connectWorkspaceSpy.mockClear();
        mocks.bridgeService.IsElectron = true;
        mocks.bridgeService.Bridge = null;
        mocks.bridgeService.ConnectWorkspace = mocks.connectWorkspaceSpy;
        mocks.setSavedWorkspaces([]);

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
        mocks.deepLinkSubject.next('mj://dashboard/dash-readonly?tearOff=true');
        expect(svc.Snapshot.ActiveSection).toBe('explorer');
        expect(svc.Snapshot.SelectedEntityName).toBe('CustomOrders');

        svc.ngOnDestroy();
    });

    it('propagates 1-click voice call target agent into DesktopShellViewState so LiveKit mounts in agent mode (P1-2)', async () => {
        const service = new DesktopShellStateService();
        await service.Initialize();

        mocks.mainNavigateSubject.next({
            Route: 'chat',
            VoiceSessionActive: true,
            AgentId: 'agent-ops',
            AgentName: 'Northstar Ops',
        });

        expect(service.Snapshot.ActiveSection).toBe('livekit');
        expect(service.Snapshot.VoiceSessionRequested).toBe(true);
        expect(service.Snapshot.VoiceSessionRequestNonce).toBe(1);
        expect(service.Snapshot.SelectedAgentId).toBe('agent-ops');
        expect(service.Snapshot.ActiveVoiceAgentId).toBe('agent-ops');
        expect(service.Snapshot.ActiveVoiceAgentName).toBe('Northstar Ops');
        // While unauthenticated, Connect screen surfaces sign-in guidance
        expect(service.Snapshot.StatusMessage).toMatch(/Sign in.*Northstar Ops/i);

        service.ClearVoiceSessionRequest();
        expect(service.Snapshot.VoiceSessionRequested).toBe(false);
        service.ngOnDestroy();
    });

    it('hydrates AvailableAgents + RecentNotifications from engines and delivers Quick Summon prompts to Chat composer (P1-3)', async () => {
        const service = new DesktopShellStateService();
        await service.Initialize();
        await service.SignInWithBearerToken('https://api.northstar.example/graphql', 'tok-user-a');

        // Active agents hydrated and sorted alphabetically; disabled agents excluded
        expect(service.Snapshot.AvailableAgents).toEqual([
            { Id: 'agent-fin', Name: 'Acme Finance' },
            { Id: 'agent-ops', Name: 'Northstar Ops' },
        ]);
        expect(service.Snapshot.SelectedAgentId).toBe('agent-fin');
        expect(service.Snapshot.SelectedAgentName).toBe('Acme Finance');

        // Recent notifications + unread count hydrated from UserInfoEngine
        expect(service.Snapshot.UnreadNotificationCount).toBe(1);
        expect(service.Snapshot.RecentNotifications).toHaveLength(2);
        expect(service.Snapshot.RecentNotifications[0]).toMatchObject({
            Id: 'notif-1',
            Kind: 'approval',
            Title: 'Approval Needed',
            EntityName: 'MJ: Approvals',
            RecordKey: 'app-402',
        });
        expect(service.Snapshot.RecentNotifications[1]).toMatchObject({
            Id: 'notif-2',
            Kind: 'notification',
            ConversationId: 'conv-88',
        });

        // Quick Summon prompt routes to fresh Chat conversation and populates PendingComposerDraft
        mocks.mainNavigateSubject.next({
            Route: 'chat',
            PromptText: 'Summarize Q4 pipeline health',
            AgentId: 'agent-ops',
            AgentName: 'Northstar Ops',
        });
        expect(service.Snapshot.ActiveSection).toBe('chat');
        expect(service.Snapshot.SelectedConversationId).toBeNull();
        expect(service.Snapshot.SelectedAgentId).toBe('agent-ops');
        expect(service.Snapshot.PendingComposerDraft).toBe('@Northstar Ops Summarize Q4 pipeline health');

        service.ClearPendingComposerDraft();
        expect(service.Snapshot.PendingComposerDraft).toBeNull();

        // SignOut clears companion agents, notifications, and staged drafts
        await service.SignOut();
        expect(service.Snapshot.AvailableAgents).toEqual([]);
        expect(service.Snapshot.RecentNotifications).toEqual([]);
        expect(service.Snapshot.UnreadNotificationCount).toBe(0);
        service.ngOnDestroy();
    });

    it('syncs active Angular dashboard/chat/entity/app routes to main before ApplyDesktopUpdate triggers quitAndInstall', async () => {
        const callOrder: string[] = [];
        mocks.notifyRouteChangedSpy.mockImplementation(async () => {
            callOrder.push('NotifyRouteChanged');
            return true;
        });
        mocks.applyUpdateSpy.mockImplementation(async () => {
            callOrder.push('ApplyUpdate');
            return true;
        });

        const service = new DesktopShellStateService();
        await service.Initialize();

        service.SelectDashboard('dash-revenue-q4');
        expect(mocks.notifyRouteChangedSpy).toHaveBeenCalledWith(
            'dashboards',
            expect.objectContaining({ DashboardId: 'dash-revenue-q4' })
        );

        callOrder.length = 0;
        await service.ApplyDesktopUpdate();
        expect(mocks.notifyRouteChangedSpy).toHaveBeenLastCalledWith(
            'dashboards',
            expect.objectContaining({ DashboardId: 'dash-revenue-q4' })
        );
        expect(mocks.applyUpdateSpy).toHaveBeenCalledTimes(1);
        expect(callOrder).toEqual(['NotifyRouteChanged', 'ApplyUpdate']);

        // Verify conversation, entity/record, and app-slug navigation also sync to main
        service.SelectConversation('conv-q4-ops');
        expect(mocks.notifyRouteChangedSpy).toHaveBeenLastCalledWith('chat', { ChatConversationId: 'conv-q4-ops' });

        service.SelectEntity('CustomOrders', 'ORD-101');
        expect(mocks.notifyRouteChangedSpy).toHaveBeenLastCalledWith('explorer', {
            EntityName: 'CustomOrders',
            RecordKey: 'ORD-101',
        });

        service.SelectSection('app', 'crm');
        expect(mocks.notifyRouteChangedSpy).toHaveBeenLastCalledWith('explorer', { AppSlug: 'crm' });

        // Main-originated deep links must NOT echo back to NotifyRouteChanged
        mocks.notifyRouteChangedSpy.mockClear();
        mocks.deepLinkSubject.next('mj://chat/conv-from-main');
        expect(mocks.notifyRouteChangedSpy).not.toHaveBeenCalled();

        service.ngOnDestroy();
    });

    it('rejects unsafe external URL schemes before forwarding to browser fallback in OpenExternalUrl', async () => {
        const service = new DesktopShellStateService();
        expect(await service.OpenExternalUrl('javascript:alert(1)')).toBe(false);
        expect(await service.OpenExternalUrl('file:///etc/passwd')).toBe(false);
        expect(await service.OpenExternalUrl('smb://internal-host/share')).toBe(false);
        expect(await service.OpenExternalUrl('cmd://exec?c=whoami')).toBe(false);
        expect(await service.OpenExternalUrl('http://untrusted.example/phish')).toBe(false);
        expect(mocks.openExternalUrlSpy).not.toHaveBeenCalled();

        expect(await service.OpenExternalUrl('https://memberjunction.org/releases')).toBe(true);
        expect(await service.OpenExternalUrl('http://localhost:4000/docs')).toBe(true);
        expect(await service.OpenExternalUrl('msteams:/l/message/19:gen/100?groupId=t1')).toBe(true);
        expect(await service.OpenExternalUrl('slack://channel?team=T1&id=C1')).toBe(true);
        expect(await service.OpenExternalUrl('ms-outlook://emails/message?id=AAMk1')).toBe(true);
        expect(await service.OpenExternalUrl('googlegmail:///mail/u/0/#all/18f0abc')).toBe(true);
        expect(await service.OpenExternalUrl('gchat://room/AAAA1')).toBe(true);
        expect(mocks.openExternalUrlSpy).toHaveBeenCalledTimes(7);
        service.ngOnDestroy();
    });

    it('enforces allowServerSwitching: false across SetServerUrl, DiscoverServer, SignIn, and session restore, and passes branded PKCE scheme', async () => {
        const brandedConfig = {
            schemaVersion: '1.0' as const,
            slug: 'acme-member-hub',
            displayName: 'Acme Member Hub',
            productName: 'Acme Member Hub',
            brandKitId: null,
            distributionTier: 'client-store' as const,
            api: {
                defaultServerUrl: 'https://api.acme-assoc.org',
                allowServerSwitching: false,
                authDiscoveryMode: 'catalog' as const,
            },
            identity: {
                urlScheme: 'acmemembers',
                associatedDomains: ['app.acme-assoc.org'],
            },
            themeFallback: {
                primary: '#0F2A44',
                accent: '#E86F3A',
                fontFamily: "'Inter', system-ui, sans-serif",
                fontFamilyMono: "'JetBrains Mono', monospace",
            },
            logos: {
                lightMarkURL: 'https://cdn.acme-assoc.org/logo-light.svg',
            },
            capabilities: {
                tabs: ['home', 'chats', 'apps', 'you'],
                desktopControlEnabled: false,
                realtimeVoiceEnabled: true,
            },
            openApps: [],
        };

        // Simulate app://mj-shell/brand-config.json fetch and a foreign restored safeStorage session
        const origFetch = globalThis.fetch;
        const origWindow = globalThis.window;
        const styleElMock: { id: string; textContent: string | null } = { id: '', textContent: null };
        const attrs = new Map<string, string>();
        const origDoc = globalThis.document;

        globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
            const url = String(input);
            if (url === 'app://mj-shell/brand-config.json') {
                return new Response(JSON.stringify(brandedConfig), { status: 200 });
            }
            throw new Error(`Unexpected fetch to ${url}`);
        }) as unknown as typeof fetch;

        Reflect.set(globalThis, 'window', {
            location: { protocol: 'app:', hash: '' },
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
        });
        Reflect.set(globalThis, 'document', {
            title: '',
            documentElement: {
                setAttribute: (k: string, v: string) => attrs.set(k, v),
            },
            head: {
                appendChild: () => undefined,
            },
            getElementById: () => null,
            createElement: () => styleElMock,
        });

        mocks.setStoredSession({
            AccessToken: 'foreign-session-token',
            ExpiresAtEpochMs: Date.now() + 600_000,
            Provider: 'oidc',
            ServerUrl: 'https://evil-tenant.example/graphql',
        });

        const service = new DesktopShellStateService();
        try {
            await service.Initialize();

            // Foreign safeStorage session must be rejected when allowServerSwitching is false
            expect(service.Snapshot.ConnectionStatus).toBe('disconnected');
            expect(service.Snapshot.ServerUrl).toBe('https://api.acme-assoc.org');
            expect(service.Snapshot.ErrorMessage).toMatch(/Server switching is disabled/i);
            expect(mocks.setupGraphqlCalls).toHaveLength(0);

            // Fallback theme emits fontFamily, fontFamilyMono, and logo overlay CSS
            expect(styleElMock.textContent).toContain("'Inter', system-ui, sans-serif");
            expect(styleElMock.textContent).toContain("'JetBrains Mono', monospace");
            expect(styleElMock.textContent).toContain('https://cdn.acme-assoc.org/logo-light.svg');
            expect(attrs.get('data-theme-overlay')).toBe('acme-member-hub');

            // SetServerUrl, DiscoverServer, SignInWithLocalDev, SignInWithBearerToken all reject foreign URLs
            service.SetServerUrl('https://other.example/graphql');
            expect(service.Snapshot.ServerUrl).toBe('https://api.acme-assoc.org');
            expect(service.Snapshot.ErrorMessage).toMatch(/Server switching is disabled/i);

            await service.DiscoverServer('https://other.example/graphql');
            expect(service.Snapshot.ErrorMessage).toMatch(/Server switching is disabled/i);

            expect(await service.SignInWithLocalDev('http://localhost:4000/graphql')).toBe(false);
            expect(await service.SignInWithBearerToken('https://other.example/graphql', 'tok')).toBe(false);
            expect(mocks.setupGraphqlCalls).toHaveLength(0);

            // External PKCE login uses pinned server URL and branded acmemembers://auth/callback redirect
            await service.LaunchExternalProviderLogin({
                name: 'AcmeSSO',
                displayName: 'Acme SSO',
                type: 'oidc',
                clientId: 'acme-client',
                issuer: 'https://idp.acme-assoc.org',
            });
            expect(mocks.startedPkceRequests[0]).toMatchObject({
                ServerUrl: 'https://api.acme-assoc.org',
                RedirectUri: 'acmemembers://auth/callback',
            });
        } finally {
            service.ngOnDestroy();
            globalThis.fetch = origFetch;
            Reflect.set(globalThis, 'window', origWindow);
            Reflect.set(globalThis, 'document', origDoc);
        }
    });

    it('hydrates remote /auth/login-screen?appSlug= and /client-version-policy, enforces hard update, and honors desktopControlEnabled=false', async () => {
        const origFetch = globalThis.fetch;
        const origWindow = Reflect.get(globalThis, 'window');
        const origDoc = Reflect.get(globalThis, 'document');
        const attrs = new Map<string, string>();
        const styleElMock = { id: '', textContent: '' };
        const fetchedUrls: string[] = [];

        Reflect.set(globalThis, 'window', {
            location: { protocol: 'app:', hash: '' },
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
        });
        Reflect.set(globalThis, 'document', {
            title: '',
            documentElement: {
                setAttribute: (k: string, v: string) => attrs.set(k, v),
            },
            head: { appendChild: () => undefined },
            getElementById: () => null,
            createElement: () => styleElMock,
        });

        globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
            fetchedUrls.push(url);
            if (url === 'app://mj-shell/brand-config.json') {
                return new Response(
                    JSON.stringify({
                        schemaVersion: '1.0',
                        slug: 'acme-member-hub',
                        displayName: 'Acme Member Hub',
                        productName: 'Acme Member Hub',
                        brandKitId: null,
                        distributionTier: 'client-store',
                        api: {
                            defaultServerUrl: 'https://api.acme-assoc.org/graphql',
                            allowServerSwitching: false,
                            authDiscoveryMode: 'catalog',
                        },
                        identity: { urlScheme: 'acmemembers', associatedDomains: [] },
                        themeFallback: { primary: '#0F2A44', accent: '#E86F3A', radius: 10 },
                        logos: {},
                        capabilities: {
                            tabs: ['home', 'chats'],
                            desktopControlEnabled: false,
                            realtimeVoiceEnabled: true,
                        },
                        openApps: [],
                    }),
                    { status: 200, headers: { 'content-type': 'application/json' } }
                );
            }
            if (url.includes('/auth/login-screen')) {
                return new Response(
                    JSON.stringify({
                        ThemeName: 'Acme Live Theme',
                        DisplayName: 'Acme Member Hub Live',
                        Design: null,
                        Seeds: { primary: '#1E3A8A', accent: '#F59E0B', radius: 12 },
                        Logos: { lightMarkURL: 'https://cdn.acme-assoc.org/live-light.svg' },
                        AuthProviders: [],
                    }),
                    { status: 200, headers: { 'content-type': 'application/json' } }
                );
            }
            if (url.includes('/client-version-policy')) {
                return new Response(
                    JSON.stringify({
                        minSupportedVersion: '6.5.0',
                        recommendedVersion: '6.6.0',
                        updateUrl: 'https://downloads.acme-assoc.org/desktop/latest',
                        releaseNotesUrl: 'https://releases.acme-assoc.org/v6.5',
                        forceUpdate: true,
                        message: 'Upgrade to v6.5.0+ required.',
                    }),
                    { status: 200, headers: { 'content-type': 'application/json' } }
                );
            }
            return new Response(JSON.stringify({ providers: [] }), { status: 200 });
        }) as unknown as typeof fetch;

        const service = new DesktopShellStateService();
        try {
            await service.Initialize();
            await service.HydrateRuntimeBrandAndVersionPolicy('https://api.acme-assoc.org/graphql');

            expect(service.Snapshot.DesktopControlEnabled).toBe(false);
            expect(service.Snapshot.EffectiveDisplayName).toBe('Acme Member Hub Live');
            expect(service.Snapshot.EffectiveLogos.lightMarkURL).toBe('https://cdn.acme-assoc.org/live-light.svg');
            expect(service.Snapshot.ForceUpdateRequired).toBe(true);
            expect(service.Snapshot.ClientVersionPolicy?.minSupportedVersion).toBe('6.5.0');
            expect(styleElMock.textContent).toContain('[data-theme-overlay="acme-member-hub"]');
            expect(styleElMock.textContent).toContain('https://cdn.acme-assoc.org/live-light.svg');
            expect(fetchedUrls.some((u) => u.includes('/auth/login-screen?appSlug=acme-member-hub'))).toBe(true);
            expect(fetchedUrls.some((u) => u.includes('/client-version-policy?'))).toBe(true);
        } finally {
            service.ngOnDestroy();
            globalThis.fetch = origFetch;
            Reflect.set(globalThis, 'window', origWindow);
            Reflect.set(globalThis, 'document', origDoc);
        }
    });

    it('ignores stale out-of-order HydrateRuntimeBrandAndVersionPolicy responses so a slow localhost timeout cannot clear ForceUpdateRequired (P1-2)', async () => {
        const origFetch = globalThis.fetch;
        const rejectSlowLocalhost: Array<(err: Error) => void> = [];

        globalThis.fetch = vi.fn((input: string | URL | Request) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
            if (url.startsWith('http://localhost:4000/')) {
                return new Promise<Response>((_resolve, reject) => {
                    rejectSlowLocalhost.push(reject);
                });
            }
            if (url.includes('/auth/login-screen')) {
                return Promise.resolve(
                    new Response(
                        JSON.stringify({
                            ThemeName: 'Acme Live',
                            DisplayName: 'Acme Member Hub',
                            Design: null,
                            Seeds: { primary: '#1E3A8A' },
                            Logos: {},
                            AuthProviders: [],
                        }),
                        { status: 200 }
                    )
                );
            }
            return Promise.resolve(
                new Response(
                    JSON.stringify({
                        minSupportedVersion: '99.0.0',
                        recommendedVersion: '99.1.0',
                        updateUrl: 'https://downloads.acme-assoc.org/desktop',
                        releaseNotesUrl: null,
                        forceUpdate: true,
                        message: 'Mandatory upgrade.',
                    }),
                    { status: 200 }
                )
            );
        }) as unknown as typeof fetch;

        const service = new DesktopShellStateService();
        try {
            const staleBootPromise = service.HydrateRuntimeBrandAndVersionPolicy('http://localhost:4000/graphql');
            service.SetServerUrl('https://api.acme-assoc.org/graphql');
            await service.HydrateRuntimeBrandAndVersionPolicy('https://api.acme-assoc.org/graphql');

            expect(service.Snapshot.ForceUpdateRequired).toBe(true);
            expect(service.Snapshot.EffectiveDisplayName).toBe('Acme Member Hub');

            for (const rejectSlow of rejectSlowLocalhost) {
                rejectSlow(new Error('ETIMEDOUT'));
            }
            await staleBootPromise;

            expect(service.Snapshot.ForceUpdateRequired).toBe(true);
            expect(service.Snapshot.EffectiveDisplayName).toBe('Acme Member Hub');
        } finally {
            service.ngOnDestroy();
            globalThis.fetch = origFetch;
        }
    });

    it('preserves ForceUpdateRequired and hydrated branding on transient same-server offline refresh and does not probe localhost before session restore (P1-2)', async () => {
        const origFetch = globalThis.fetch;
        const seenUrls: string[] = [];
        let failNetwork = false;

        globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
            seenUrls.push(url);
            if (failNetwork) {
                throw new Error('ETIMEDOUT');
            }
            if (url.includes('/auth/login-screen')) {
                return new Response(
                    JSON.stringify({
                        ThemeName: 'Northstar Live',
                        DisplayName: 'Northstar Desktop',
                        Design: null,
                        Seeds: { primary: '#0B6E4F' },
                        Logos: { lightMarkURL: 'https://cdn.northstar.example/mark.svg' },
                        AuthProviders: [],
                    }),
                    { status: 200 }
                );
            }
            return new Response(
                JSON.stringify({
                    minSupportedVersion: '99.0.0',
                    recommendedVersion: '99.1.0',
                    updateUrl: 'https://downloads.northstar.example/desktop',
                    releaseNotesUrl: null,
                    forceUpdate: true,
                    message: 'Upgrade required.',
                }),
                { status: 200 }
            );
        }) as unknown as typeof fetch;

        mocks.setStoredSession({
            AccessToken: 'restored-remote-token',
            ExpiresAtEpochMs: Date.now() + 600_000,
            Provider: 'oidc',
            ServerUrl: 'https://api.northstar.example/graphql',
        });

        const service = new DesktopShellStateService();
        try {
            await service.Initialize();
            await service.HydrateRuntimeBrandAndVersionPolicy('https://api.northstar.example/graphql');

            // Restored remote session never probed throwaway localhost:4000
            expect(seenUrls.some((u) => u.startsWith('http://localhost:4000/'))).toBe(false);
            expect(service.Snapshot.ForceUpdateRequired).toBe(true);
            expect(service.Snapshot.EffectiveDisplayName).toBe('Northstar Desktop');
            expect(service.Snapshot.EffectiveLogos.lightMarkURL).toBe('https://cdn.northstar.example/mark.svg');

            // Transient offline refresh against the same server must NOT clear ForceUpdateRequired or branding
            failNetwork = true;
            await service.HydrateRuntimeBrandAndVersionPolicy('https://api.northstar.example/graphql');
            expect(service.Snapshot.ForceUpdateRequired).toBe(true);
            expect(service.Snapshot.EffectiveDisplayName).toBe('Northstar Desktop');
            expect(service.Snapshot.EffectiveLogos.lightMarkURL).toBe('https://cdn.northstar.example/mark.svg');

            // Switching to a different server clears the old server's hard-update gate
            service.SetServerUrl('https://api.other-tenant.example/graphql');
            expect(service.Snapshot.ForceUpdateRequired).toBe(false);
            expect(service.Snapshot.ClientVersionPolicy).toBeNull();
        } finally {
            service.ngOnDestroy();
            globalThis.fetch = origFetch;
        }
    });

    it('loads SavedWorkspaces on Initialize and supports SwitchWorkspace and RemoveWorkspace', async () => {
        mocks.setSavedWorkspaces([
            {
                Id: 'ws-acme',
                Name: 'Acme Production',
                ExplorerUrl: 'https://app.acme.example',
                ApiUrl: 'https://api.acme.example/graphql',
                IsActive: true,
            },
            {
                Id: 'ws-staging',
                Name: 'Acme Staging',
                ExplorerUrl: 'https://staging.acme.example',
                ApiUrl: 'https://api-staging.acme.example/graphql',
                IsActive: false,
            },
        ]);

        const service = new DesktopShellStateService();
        try {
            await service.Initialize();
            expect(service.Snapshot.SavedWorkspaces).toHaveLength(2);
            expect(service.Snapshot.SavedWorkspaces[0]?.Name).toBe('Acme Production');

            expect(await service.SwitchWorkspace('ws-staging')).toBe(true);
            expect(mocks.switchWorkspaceSpy).toHaveBeenCalledWith('ws-staging');

            expect(await service.RemoveWorkspace('ws-staging')).toBe(true);
            expect(mocks.removeWorkspaceSpy).toHaveBeenCalledWith('ws-staging');
            expect(service.Snapshot.SavedWorkspaces).toHaveLength(1);
            expect(service.Snapshot.SavedWorkspaces[0]?.Id).toBe('ws-acme');
        } finally {
            service.ngOnDestroy();
        }
    });

    it('tracks IsWorkspacePickerMode on #/workspaces and #/connect even when already connected, and updates on hashchange (H3)', async () => {
        const listeners = new Map<string, Set<() => void>>();
        const mockLocation = { hash: '#/workspaces?mode=manage' };
        vi.stubGlobal('window', {
            location: mockLocation,
            addEventListener: (event: string, fn: () => void) => {
                if (!listeners.has(event)) {
                    listeners.set(event, new Set());
                }
                listeners.get(event)!.add(fn);
            },
            removeEventListener: (event: string, fn: () => void) => {
                listeners.get(event)?.delete(fn);
            },
            matchMedia: () => ({ matches: false }),
        });

        mocks.setStoredSession({
            AccessToken: 'restored-keychain-token',
            ExpiresAtEpochMs: Date.now() + 600_000,
            Provider: 'oidc',
            ServerUrl: 'https://api.northstar.example/graphql',
        });

        const service = new DesktopShellStateService();
        try {
            expect(service.Snapshot.IsWorkspacePickerMode).toBe(true);
            await service.Initialize();

            // Restored keychain session transitioned to connected, yet workspace picker mode stays true
            expect(service.Snapshot.ConnectionStatus).toBe('connected');
            expect(service.Snapshot.IsWorkspacePickerMode).toBe(true);

            // Navigating hash to #/chat exits workspace picker mode
            mockLocation.hash = '#/chat';
            for (const fn of listeners.get('hashchange') ?? []) {
                fn();
            }
            expect(service.Snapshot.IsWorkspacePickerMode).toBe(false);

            // Navigating hash to #/connect re-enters workspace picker mode
            mockLocation.hash = '#/connect';
            for (const fn of listeners.get('hashchange') ?? []) {
                fn();
            }
            expect(service.Snapshot.IsWorkspacePickerMode).toBe(true);

            // Empty hash clears workspace picker mode
            mockLocation.hash = '';
            for (const fn of listeners.get('hashchange') ?? []) {
                fn();
            }
            expect(service.Snapshot.IsWorkspacePickerMode).toBe(false);

            // OpenWorkspacePicker routes back into picker mode and sets hash
            service.OpenWorkspacePicker();
            expect(service.Snapshot.IsWorkspacePickerMode).toBe(true);
            expect(mockLocation.hash).toBe('#/workspaces');
        } finally {
            service.ngOnDestroy();
        }
    });

    it('connects and persists workspaces via ConnectWorkspace with validation, refresh, and error handling (H3)', async () => {
        const service = new DesktopShellStateService();
        try {
            await service.Initialize();

            // Blank URL fails validation without calling bridge
            const emptyRes = await service.ConnectWorkspace('   ');
            expect(emptyRes.Success).toBe(false);
            expect(emptyRes.Error).toMatch(/Enter a workspace/i);
            expect(service.Snapshot.ErrorMessage).toMatch(/Enter a workspace/i);
            expect(mocks.connectWorkspaceSpy).not.toHaveBeenCalled();

            // Valid URL calls desktop bridge, refreshes SavedWorkspaces, and sets status message
            const okRes = await service.ConnectWorkspace('  https://app.acme.example  ');
            expect(okRes).toEqual({ Success: true });
            expect(mocks.connectWorkspaceSpy).toHaveBeenCalledWith('https://app.acme.example');
            expect(service.Snapshot.SavedWorkspaces).toHaveLength(1);
            expect(service.Snapshot.SavedWorkspaces[0]?.ExplorerUrl).toBe('https://app.acme.example');
            expect(service.Snapshot.StatusMessage).toMatch(/Acme Connected/i);
            expect(service.Snapshot.ErrorMessage).toBeNull();
            expect(service.Snapshot.IsConnectingWorkspace).toBe(false);

            // Bridge failure response sets ErrorMessage cleanly and preserves connected session if signed in
            await service.SignInWithBearerToken('https://api.northstar.example/graphql', 'tok-connected');
            expect(service.Snapshot.ConnectionStatus).toBe('connected');
            mocks.connectWorkspaceSpy.mockResolvedValueOnce({
                Success: false,
                Error: 'Origin blocked by policy',
            });
            const failRes = await service.ConnectWorkspace('https://blocked.example');
            expect(failRes).toEqual({ Success: false, Error: 'Origin blocked by policy' });
            expect(service.Snapshot.ErrorMessage).toBe('Origin blocked by policy');
            expect(service.Snapshot.StatusMessage).toBeNull();
            expect(service.Snapshot.ConnectionStatus).toBe('connected');

            // Thrown bridge error surfaces cleanly
            mocks.connectWorkspaceSpy.mockRejectedValueOnce(new Error('IPC timeout'));
            const throwRes = await service.ConnectWorkspace('https://timeout.example');
            expect(throwRes.Success).toBe(false);
            expect(throwRes.Error).toMatch(/IPC timeout/);
            expect(service.Snapshot.ErrorMessage).toMatch(/IPC timeout/);

            // Fallback to raw window.mjDesktopBridge.Shell.ConnectWorkspace when service wrapper is absent
            const shellConnectSpy = vi.fn(async () => ({
                Success: true,
                Workspace: {
                    Id: 'ws-shell-direct',
                    Name: 'Shell Direct Workspace',
                    ExplorerUrl: 'https://shell.acme.example',
                },
            }));
            mocks.bridgeService.ConnectWorkspace = undefined;
            mocks.bridgeService.Bridge = { Shell: { ConnectWorkspace: shellConnectSpy } };
            const shellRes = await service.ConnectWorkspace('https://shell.acme.example');
            expect(shellRes).toEqual({ Success: true });
            expect(shellConnectSpy).toHaveBeenCalledWith('https://shell.acme.example');

            // Older host without ConnectWorkspace returns informative fallback error
            mocks.bridgeService.Bridge = null;
            const unsupportedRes = await service.ConnectWorkspace('https://older-host.example');
            expect(unsupportedRes.Success).toBe(false);
            expect(unsupportedRes.Error).toMatch(/does not support direct workspace connection/i);
            expect(service.Snapshot.ErrorMessage).toMatch(/does not support direct workspace connection/i);

            // Browser preview mode returns informative fallback error
            mocks.bridgeService.IsElectron = false;
            const browserRes = await service.ConnectWorkspace('https://preview.example');
            expect(browserRes.Success).toBe(false);
            expect(browserRes.Error).toMatch(/browser preview mode/i);
            expect(service.Snapshot.ErrorMessage).toMatch(/browser preview mode/i);
        } finally {
            service.ngOnDestroy();
        }
    });

    it('maps bundled record comment anchors using configured Entity (never literal Records) and preserves SourceInboxMessageID routing', async () => {
        mocks.setMockNotifications([
            {
                ID: 'notif-rec-anchor',
                Title: 'Comment on Acme',
                Message: 'Check margin',
                ResourceType: 'Records',
                ResourceRecordID: 'acc-9',
                ResourceConfiguration: JSON.stringify({
                    Entity: 'Accounts',
                    conversationId: 'conv-c1',
                    conversationDetailId: 'msg-c2',
                }),
                Unread: true,
                __mj_CreatedAt: new Date('2026-10-15T12:00:00.000Z'),
            },
            {
                ID: 'notif-inbox-msg',
                Title: 'Email from Alice',
                Message: 'Contract update',
                ResourceType: null,
                ResourceRecordID: null,
                SourceInboxMessageID: 'inbox-msg-55',
                Unread: true,
                __mj_CreatedAt: new Date('2026-10-15T11:55:00.000Z'),
            },
            {
                ID: 'notif-inbox-thread',
                Title: 'Reply in thread',
                Message: 'See attached',
                ResourceType: null,
                ResourceRecordID: null,
                SourceInboxMessageID: 'inbox-msg-66',
                ResourceConfiguration: JSON.stringify({ threadId: 'inbox-thr-12' }),
                Unread: true,
                __mj_CreatedAt: new Date('2026-10-15T11:50:00.000Z'),
            },
        ]);

        const service = new DesktopShellStateService();
        try {
            await service.Initialize();
            await service.SignInWithBearerToken('https://api.northstar.example/graphql', 'tok-user-a');

            expect(service.Snapshot.RecentNotifications[0]).toMatchObject({
                Id: 'notif-rec-anchor',
                EntityName: 'Accounts',
                RecordKey: 'acc-9',
                ResourceTypeName: 'Records',
                ResourceRecordId: 'acc-9',
            });
            expect(service.Snapshot.RecentNotifications[0]?.EntityName).not.toBe('Records');

            expect(service.Snapshot.RecentNotifications[1]).toMatchObject({
                Id: 'notif-inbox-msg',
                EntityName: 'MJ: Inbox Messages',
                RecordKey: 'inbox-msg-55',
            });
            expect(service.Snapshot.RecentNotifications[1]?.InboxThreadKey).toBeUndefined();

            expect(service.Snapshot.RecentNotifications[2]).toMatchObject({
                Id: 'notif-inbox-thread',
                InboxThreadKey: 'inbox-thr-12',
                MessageId: 'inbox-msg-66',
            });
        } finally {
            mocks.setMockNotifications();
            service.ngOnDestroy();
        }
    });
});
