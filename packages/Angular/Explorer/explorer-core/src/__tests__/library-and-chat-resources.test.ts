import { BehaviorSubject, Subject } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

const registeredClasses = vi.hoisted(
  () => [] as Array<{ baseClass: unknown; key?: string; priority?: number }>,
);

vi.mock('@angular/core', () => ({
  Component: () => (target: Function) => target,
  ViewChild: () => () => undefined,
  HostListener: () => () => undefined,
  ChangeDetectorRef: class {},
  ViewEncapsulation: { None: 0 },
  inject: vi.fn(() => undefined),
}));

vi.mock('@memberjunction/global', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/global')>();
  return {
    ...actual,
    RegisterClass:
      (baseClass: unknown, key?: string, priority?: number) => (target: Function) => {
        registeredClasses.push({ baseClass, key, priority });
        return target;
      },
  };
});

vi.mock('@memberjunction/ng-shared', () => ({
  BaseResourceComponent: class {
    public Data: Record<string, unknown> | null = null;
    protected navigationService: Record<string, unknown> = {};
    public ngOnInit(): void {}
    public ngOnDestroy(): void {}
    public GetQueryParams(): Record<string, string> {
      return {};
    }
    public UpdateQueryParams(_params: Record<string, string | null>): void {}
    public NotifyLoadComplete(): void {}
    public NotifyDisplayNameChanged(_name: string): void {}
  },
  NavigationService: class {},
}));

vi.mock('@memberjunction/ng-base-application', () => ({
  ApplicationManager: class {},
  BaseApplication: class {},
}));

vi.mock('@memberjunction/ng-auth-services', () => ({ MJAuthBase: class {} }));

vi.mock('@memberjunction/ng-conversations', () => ({
  LibraryPrefetchService: class {},
  ConversationChatAreaComponent: class {},
  ConversationListComponent: class {},
  ConversationStreamingService: class {},
  ActiveTasksService: class {},
  UICommandHandlerService: class {},
  ConversationBridgeService: class {},
  MentionAutocompleteService: { Instance: {} },
  TasksFullViewComponent: class {},
  LibraryWorkspaceComponent: class {},
  BuildAgentBackedTaskExtraFilter: vi.fn(
    (_provider?: unknown, user?: { ID?: string } | null) =>
      user?.ID
        ? `ParentID IS NULL AND UserID = '${user.ID}' AND ([AgentRunID] IS NOT NULL OR [AgentID] IS NOT NULL OR [ConversationDetailID] IS NOT NULL OR [ID] IN (SELECT [ParentID] FROM [__mj].[vwTasks] WHERE ([AgentRunID] IS NOT NULL OR [AgentID] IS NOT NULL OR [ConversationDetailID] IS NOT NULL) AND [ParentID] IS NOT NULL))`
        : '1 = 0',
  ),
  BuildAgentActivityTasksFilter: vi.fn(
    async (_provider: unknown, user: { ID: string }, opts?: { includeAllUsers?: boolean }) =>
      opts?.includeAllUsers
        ? "ParentID IS NULL AND ([AgentRunID] IS NOT NULL OR [AgentID] IS NOT NULL OR [ConversationDetailID] IS NOT NULL OR [ID] IN (SELECT [ParentID] FROM [__mj].[vwTasks] WHERE ([AgentRunID] IS NOT NULL OR [AgentID] IS NOT NULL OR [ConversationDetailID] IS NOT NULL) AND [ParentID] IS NOT NULL))"
        : `(ParentID IS NULL AND UserID = '${user.ID}') AND ([AgentRunID] IS NOT NULL OR [AgentID] IS NOT NULL OR [ConversationDetailID] IS NOT NULL OR [ID] IN (SELECT [ParentID] FROM [__mj].[vwTasks] WHERE ([AgentRunID] IS NOT NULL OR [AgentID] IS NOT NULL OR [ConversationDetailID] IS NOT NULL) AND [ParentID] IS NOT NULL))`,
  ),
}));

vi.mock('@memberjunction/ng-composer', () => ({}));
vi.mock('@memberjunction/ai-core-plus', () => ({}));
vi.mock('@memberjunction/ng-notifications', () => ({
  MJNotificationService: { Instance: { CreateSimpleNotification: vi.fn() } },
}));
vi.mock('@memberjunction/ng-artifacts', () => ({
  AnalyzeArtifactService: class {},
  InteractiveFormApplyService: class {},
}));
vi.mock('@memberjunction/ai-engine-base', () => ({ AIEngineBase: { Instance: {} } }));

import type { ApplicationInfo, EntityInfo, IMetadataProvider, UserInfo } from '@memberjunction/core';
import { ArtifactPermissionEngine } from '@memberjunction/core-entities';
import type { LibraryExternalRouteParams, LibraryWorkspaceState, SearchResult } from '@memberjunction/ng-conversations';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { ArtifactResource } from '../lib/resource-wrappers/artifact-resource.component';
import { ChatCollectionsResource } from '../lib/resource-wrappers/chat-collections-resource.component';
import { ChatConversationsResource } from '../lib/resource-wrappers/chat-conversations-resource.component';
import { ChatTasksResource } from '../lib/resource-wrappers/chat-tasks-resource.component';
import { FileBrowserResource } from '../lib/resource-wrappers/file-browser-resource.component';
import { LibraryDriveResource, LibraryResource } from '../lib/resource-wrappers/library-resource.component';

function createMockResourceProvider(
  overrides: Partial<IMetadataProvider> & { ExecuteGQL?: ReturnType<typeof vi.fn> },
): IMetadataProvider {
  return overrides as Partial<IMetadataProvider> as IMetadataProvider;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('LibraryResource, ChatCollectionsResource & FileBrowserResource isolation', () => {
  it('registers LibraryResource, ChatCollectionsResource, and FileBrowserResource as distinct L3 registrations', () => {
    expect(LibraryDriveResource).toBeDefined();
    expect(FileBrowserResource).toBeDefined();
    const keys = registeredClasses
      .filter((r) => r.baseClass === BaseResourceComponent)
      .map((r) => r.key);
    expect(keys).toContain('LibraryResource');
    expect(keys).toContain('ChatCollectionsResource');
    expect(keys).toContain('FileBrowserResource');
  });

  it('defaults ChatCollectionsResource to navigator mode on the collections section', () => {
    const collectionsRes = new ChatCollectionsResource();
    expect(collectionsRes.DefaultSurfaceMode).toBe('navigator');
    expect(collectionsRes.DefaultNavigatorSection).toBe('collections');
  });

  it('does not clobber incoming URL query params on cold mount before OnWorkspaceLoadComplete hydrates', () => {
    const resource = new LibraryResource();
    const pushedParams: Array<Record<string, string | null>> = [];
    const appliedExternal: unknown[] = [];

    Object.assign(resource as object, {
      navigationService: {
        SetAgentContext: vi.fn(),
        SetAgentClientTools: vi.fn(),
      },
      GetQueryParams: () => ({ collectionId: 'col-99', artifactId: 'art-77' }),
      UpdateQueryParams: (p: Record<string, string | null>) => pushedParams.push(p),
      Workspace: {
        ApplyExternalRouteState: (p: unknown) => appliedExternal.push(p),
      },
    });
    Object.defineProperty(resource, 'ProviderToUse', {
      configurable: true,
      get: () => createMockResourceProvider({ CurrentUser: { ID: 'u-1', Name: 'Tester' } as UserInfo }),
    });

    resource.ngOnInit();

    const preHydrationState: LibraryWorkspaceState = {
      Mode: 'navigator',
      HubTab: 'overview',
      NavigatorSection: 'all',
      CollectionId: null,
      CollectionName: null,
      DriveId: null,
      DriveName: null,
      DriveFolderPrefix: '',
      ActiveArtifactId: null,
      ActiveArtifactName: null,
      ActiveVersionNumber: null,
      IsFullCanvasOpen: false,
      SearchQuery: '',
      CategoryFilter: 'all',
      OwnershipFilter: 'all',
      VisibleItems: [],
      Collections: [],
      ConnectedDrives: [],
    };

    // Emitting state before OnWorkspaceLoadComplete must NOT push empty query params to URL
    resource.OnWorkspaceStateChange(preHydrationState);
    expect(pushedParams).toHaveLength(0);

    // Completing load applies pending route params first, then enables URL sync
    resource.OnWorkspaceLoadComplete();
    expect(appliedExternal).toHaveLength(1);
    expect(appliedExternal[0]).toMatchObject({
      collectionId: 'col-99',
      artifactId: 'art-77',
    });

    resource.OnWorkspaceStateChange({
      ...preHydrationState,
      NavigatorSection: 'collection',
      CollectionId: 'col-99',
      ActiveArtifactId: 'art-77',
      ActiveVersionNumber: 2,
    });
    expect(pushedParams).toHaveLength(1);
    expect(pushedParams[0]).toMatchObject({
      collectionId: 'col-99',
      artifactId: 'art-77',
      version: '2',
    });
  });
});

describe('ChatTasksResource (Agent Activity) filter & cold-mount URL handling', () => {
  it('defaults to the current user and their conversations while passing ScopeMode=all-users when toggled', async () => {
    const resource = Object.create(ChatTasksResource.prototype) as ChatTasksResource;
    Object.assign(resource as object, {
      CurrentUser: { ID: 'u-42' } as UserInfo,
      TasksView: { ScopeMode: 'mine' },
    });
    Object.defineProperty(resource, 'ProviderToUse', {
      configurable: true,
      get: () =>
        ({
          EntityByName: (name: string) =>
            name === 'MJ: Tasks'
              ? ({ SchemaName: '__mj', BaseView: 'vwTasks' } as EntityInfo)
              : undefined,
        }) as Partial<IMetadataProvider> as IMetadataProvider,
    });

    expect(resource.AgentActivityBaseFilter).toContain("UserID = 'u-42'");

    const resolved = await resource.ResolveAgentActivityFilter();
    expect(resolved).toContain("UserID = 'u-42'");
    expect(resolved).toContain('[AgentRunID] IS NOT NULL');
    expect(resolved).not.toContain('vwAIAgentRunSteps');

    Object.assign(resource as object, {
      TasksView: { ScopeMode: 'all-users' },
    });
    const resolvedAll = await resource.ResolveAgentActivityFilter();
    expect(resolvedAll).not.toContain("UserID = 'u-42'");
  });

  it('does not rewrite query params on cold mount when taskId is absent or already in URL', () => {
    const resource = Object.create(ChatTasksResource.prototype) as ChatTasksResource;
    const updateSpy = vi.fn();
    Object.assign(resource as object, {
      Data: { Configuration: {} },
      GetQueryParams: () => ({ taskId: 'task-url-1' }),
      UpdateQueryParams: updateSpy,
      NotifyLoadComplete: vi.fn(),
    });
    Object.defineProperty(resource, 'ProviderToUse', {
      configurable: true,
      get: () => createMockResourceProvider({ CurrentUser: { ID: 'u-42' } as UserInfo }),
    });

    resource.ngOnInit();
    expect(resource.activeTaskId).toBe('task-url-1');
    expect(updateSpy).not.toHaveBeenCalled();
  });
});

describe('ChatConversationsResource — DriverClass-based routing across appManager.Applications', () => {
  it('routes collection links and task search hits by DriverClass even when apps use custom names', async () => {
    const resource = Object.create(ChatConversationsResource.prototype) as ChatConversationsResource;
    const switchToApp = vi.fn(async () => undefined);
    const customApps = [
      {
        ID: 'app-custom-workspace',
        Name: 'Assistant Workspace',
        GetNavItems: async () => [
          { Label: 'Threads', DriverClass: 'ChatConversationsResource', Status: 'Active' },
          { Label: 'Workflow Runs', DriverClass: 'ChatTasksResource', Status: 'Active' },
        ],
      },
      {
        ID: 'app-custom-docs',
        Name: 'Knowledge Studio',
        GetNavItems: async () => [
          { Label: 'Studio Home', DriverClass: 'LibraryResource', Status: 'Active' },
        ],
      },
    ];

    Object.assign(resource as object, {
      IsSearchPanelOpen: true,
      navigationService: {
        SwitchToApp: switchToApp,
        OpenNavItemByName: vi.fn(async () => null),
        AppManager: {
          GetAllApps: () => customApps,
          Applications: new BehaviorSubject(customApps),
        },
      },
    });

    // Collection link resolves to Knowledge Studio (LibraryResource) when ChatCollectionsResource isn't in Chat
    resource.OnArtifactLinkClicked({
      type: 'collection',
      id: 'col-55',
      artifactId: 'art-88',
      versionNumber: 4,
    });
    await new Promise((r) => setTimeout(r, 10));

    expect(switchToApp).toHaveBeenCalledWith('app-custom-docs', 'Studio Home', {
      collectionId: 'col-55',
      artifactId: 'art-88',
      version: '4',
    });

    switchToApp.mockClear();

    // Task search result resolves to Assistant Workspace -> Workflow Runs via ChatTasksResource
    const taskHit: SearchResult = {
      id: 'task-99',
      type: 'task',
      title: 'Quarterly Forecast DAG',
      preview: 'Completed 4 steps',
      createdAt: new Date('2026-11-09T00:00:00Z'),
      relevanceScore: 10,
    };
    resource.OnSearchResultSelected(taskHit);
    await new Promise((r) => setTimeout(r, 10));

    expect(switchToApp).toHaveBeenCalledWith('app-custom-workspace', 'Workflow Runs', {
      taskId: 'task-99',
    });
  });
});

describe('Artifact navigation requests from artifact viewers', () => {
  it('opens the requested artifact in its own tab from the conversations resource', async () => {
    const resource = Object.create(ChatConversationsResource.prototype) as ChatConversationsResource;
    const openArtifact = vi.fn(() => 'tab-9');
    const openNavItem = vi.fn(async () => null);
    Object.assign(resource as object, { navigationService: { OpenArtifact: openArtifact, OpenNavItemByName: openNavItem } });

    await resource.OnNavigationRequest({ navItemName: '', ArtifactID: 'art-9', ArtifactName: 'Sales — Live Sheet' });

    expect(openArtifact).toHaveBeenCalledWith('art-9', 'Sales — Live Sheet');
    expect(openNavItem).not.toHaveBeenCalled();
  });

  it('opens the requested artifact in its own tab from an artifact tab', async () => {
    const resource = Object.create(ArtifactResource.prototype) as ArtifactResource;
    const openArtifact = vi.fn(() => 'tab-9');
    const openNavItem = vi.fn(async () => null);
    Object.assign(resource as object, { navigationService: { OpenArtifact: openArtifact, OpenNavItemByName: openNavItem } });

    await resource.OnNavigationRequest({ navItemName: '', ArtifactID: 'art-9', ArtifactName: 'Sales — Live Sheet' });

    expect(openArtifact).toHaveBeenCalledWith('art-9', 'Sales — Live Sheet');
    expect(openNavItem).not.toHaveBeenCalled();
  });

  it('does not fall back to SwitchToApp when BeforeNavigate$ cancels OpenNavItemByName', async () => {
    const resource = Object.create(ChatConversationsResource.prototype) as ChatConversationsResource;
    const switchToApp = vi.fn(async () => true);
    const beforeNavigate$ = new Subject<{ Target: { Kind: string; AppId?: string; NavItemName?: string }; Cancel: boolean }>();
    const openNavItemByName = vi.fn(async (navItemName: string, _cfg: Record<string, unknown> | undefined, appId?: string) => {
      const event = {
        Target: { Kind: 'nav-item-by-name', AppId: appId, NavItemName: navItemName },
        Cancel: false,
      };
      beforeNavigate$.next(event);
      return event.Cancel ? null : 'tab-1';
    });
    const sub = beforeNavigate$.subscribe((event) => {
      event.Cancel = true;
    });
    Object.assign(resource as object, {
      resolveAppId: () => 'app-chat',
      resolveNavItemLabelInApp: () => 'Library',
      navigationService: {
        BeforeNavigate$: beforeNavigate$.asObservable(),
        OpenNavItemByName: openNavItemByName,
        SwitchToApp: switchToApp,
      },
    });

    await resource.OnNavigationRequest({ appName: 'Chat', navItemName: 'Library', queryParams: { collectionId: 'col-1' } });
    sub.unsubscribe();

    expect(openNavItemByName).toHaveBeenCalledTimes(1);
    expect(switchToApp).not.toHaveBeenCalled();
  });

  it('routes LibraryResource HostNavigate navigation-request events to Media Studio (including adopting authorized uninstalled apps), same-app nav items, and standalone artifacts', async () => {
    const resource = Object.create(LibraryResource.prototype) as LibraryResource;
    const openArtifact = vi.fn(() => 'tab-art-1');
    const openNavItemByName = vi.fn<() => Promise<string | null>>(async () => 'tab-lib-1');
    const switchToApp = vi.fn(async () => true);

    const installedApps = new Map<string, { ID: string; Name: string; GetNavItems: () => Promise<Array<{ Label: string; Status: string }>> }>([
      [
        'app-library',
        {
          ID: 'app-library',
          Name: 'Library',
          GetNavItems: async () => [{ Label: 'Library', Status: 'Active' }, { Label: 'Collections', Status: 'Active' }],
        },
      ],
    ]);
    const mediaStudioApp = {
      ID: 'app-media-studio',
      Name: 'Media Studio',
      GetNavItems: async () => [{ Label: 'Productions', Status: 'Active' }],
    };
    const apps$ = new BehaviorSubject([...installedApps.values()]);
    const checkAppAccess = vi.fn((key: string) => {
      if (key === 'media-studio' || key === 'Media Studio') {
        return {
          status: 'not_installed' as const,
          message: 'Not installed',
          appName: 'Media Studio',
          appId: 'app-media-studio',
          canInstall: true,
        };
      }
      return {
        status: 'not_authorized' as const,
        message: 'Forbidden',
        appName: key,
        appId: 'app-admin-secret',
        canInstall: false,
      };
    });
    const adoptSessionApplication = vi.fn((id: string) => {
      if (id === 'app-media-studio') {
        installedApps.set(mediaStudioApp.ID, mediaStudioApp);
        apps$.next([...installedApps.values()]);
        return true;
      }
      return false;
    });

    Object.assign(resource as object, {
      appManager: {
        Applications: apps$,
        GetActiveApp: () => installedApps.get('app-library') ?? null,
        GetAppById: (id: string) => installedApps.get(id),
        CheckAppAccess: checkAppAccess,
        AdoptSessionApplication: adoptSessionApplication,
      },
      navigationService: {
        OpenArtifact: openArtifact,
        OpenNavItemByName: openNavItemByName,
        SwitchToApp: switchToApp,
      },
    });
    Object.defineProperty(resource, 'ProviderToUse', {
      configurable: true,
      get: () =>
        createMockResourceProvider({
          CurrentUser: { ID: 'u-1', Name: 'Tester' } as UserInfo,
          Applications: [
            { ID: 'app-library', Name: 'Library', Path: 'library' },
            { ID: 'app-media-studio', Name: 'Media Studio', Path: 'media-studio' },
            { ID: 'app-admin-secret', Name: 'Admin Secret', Path: 'admin-secret' },
          ] as ApplicationInfo[],
        }),
    });

    // 1. Cross-app nav to an authorized uninstalled app adopts it for the session and calls SwitchToApp
    await resource.OnHostNavigate({
      Kind: 'navigation-request',
      NavigationRequest: {
        appName: 'Media Studio',
        navItemName: 'Productions',
        queryParams: { production: 'art-vid-42', produce: '1' },
      },
    });

    expect(checkAppAccess).toHaveBeenCalledWith('media-studio');
    expect(adoptSessionApplication).toHaveBeenCalledWith('app-media-studio');
    expect(switchToApp).toHaveBeenCalledWith('app-media-studio', 'Productions', {
      production: 'art-vid-42',
      produce: '1',
    });
    expect(openNavItemByName).not.toHaveBeenCalled();

    // 2. Unauthorized app is NEVER adopted
    adoptSessionApplication.mockClear();
    switchToApp.mockClear();
    await resource.OnNavigationRequest({
      appName: 'Admin Secret',
      navItemName: 'Console',
      queryParams: {},
    });
    expect(adoptSessionApplication).not.toHaveBeenCalled();

    // 3. Direct ArtifactID navigation request
    await resource.OnHostNavigate({
      Kind: 'navigation-request',
      NavigationRequest: {
        navItemName: '',
        ArtifactID: 'art-99',
        ArtifactName: 'ICF Brand Overview',
      },
    });
    expect(openArtifact).toHaveBeenCalledWith('art-99', 'ICF Brand Overview');

    // 4. Same-app navigation uses OpenNavItemByName (with SwitchToApp fallback when null)
    switchToApp.mockClear();
    await resource.OnNavigationRequest({
      appName: 'Library',
      navItemName: 'Collections',
      queryParams: { collectionId: 'col-1' },
    });
    expect(openNavItemByName).toHaveBeenCalledWith(
      'Collections',
      undefined,
      'app-library',
      { queryParams: { collectionId: 'col-1' } },
    );
    expect(switchToApp).not.toHaveBeenCalled();

    openNavItemByName.mockResolvedValueOnce(null);
    await resource.OnNavigationRequest({
      appName: 'Library',
      navItemName: 'Collections',
      queryParams: { collectionId: 'col-fallback' },
    });
    expect(switchToApp).toHaveBeenCalledWith('app-library', 'Collections', {
      collectionId: 'col-fallback',
    });
  });
});

describe('ArtifactResource — viewer-scoped permission resolution', () => {
  it('consults server ResolveArtifactUserPermissions via ExecuteGQL first and falls back to ArtifactPermissionEngine', async () => {
    const resolveSpy = vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
      ArtifactID: 'art-readonly-1',
      CanRead: true,
      CanEdit: false,
      CanDelete: false,
      CanShare: true,
      Source: 'ArtifactPermission',
      Reason: 'Granted via direct artifact permission',
    });

    const executeGqlSpy = vi.fn(async () => ({
      ResolveArtifactUserPermissions: {
        ArtifactID: 'art-server-delegate-1',
        CanRead: true,
        CanEdit: true,
        CanDelete: false,
        CanShare: true,
        Source: 'ServerDelegate',
        Reason: 'Granted by server delegate',
      },
    }));

    const gqlResource = new ArtifactResource();
    Object.assign(gqlResource as object, {
      Data: { ResourceRecordID: 'art-server-delegate-1', Configuration: {} },
      NotifyLoadComplete: vi.fn(),
    });
    Object.defineProperty(gqlResource, 'ProviderToUse', {
      configurable: true,
      get: () =>
        createMockResourceProvider({
          CurrentUser: { ID: 'u-editor', Name: 'Editor' } as UserInfo,
          ExecuteGQL: executeGqlSpy,
        }),
    });

    gqlResource.ngOnInit();
    await new Promise((r) => setTimeout(r, 10));

    expect(executeGqlSpy).toHaveBeenCalledWith(
      expect.stringContaining('ResolveArtifactUserPermissions'),
      { artifactId: 'art-server-delegate-1' },
    );
    expect(gqlResource.CanEdit).toBe(true);
    expect(gqlResource.CanShare).toBe(true);
    expect(resolveSpy).not.toHaveBeenCalled();

    // Fallback when ExecuteGQL is not present on ProviderToUse
    const resource = new ArtifactResource();
    expect(resource.CanEdit).toBe(false);
    expect(resource.CanShare).toBe(false);

    Object.assign(resource as object, {
      Data: { ResourceRecordID: 'art-readonly-1', Configuration: {} },
      NotifyLoadComplete: vi.fn(),
    });
    Object.defineProperty(resource, 'ProviderToUse', {
      configurable: true,
      get: () =>
        createMockResourceProvider({
          CurrentUser: { ID: 'u-reader', Name: 'Reader' } as UserInfo,
        }),
    });

    resource.ngOnInit();
    await new Promise((r) => setTimeout(r, 10));

    expect(resolveSpy).toHaveBeenCalledWith(
      expect.anything(),
      'art-readonly-1',
      expect.objectContaining({ ID: 'u-reader' }),
    );
    expect(resource.CanEdit).toBe(false);
    expect(resource.CanShare).toBe(true);
  });

  it('treats version=latest as undefined VersionNumber and forwards queryParams on OnNavigationRequest', async () => {
    const openNavItemSpy = vi.fn(async () => 'tab-1');
    const latestRes = new ArtifactResource();
    Object.assign(latestRes as object, {
      Data: { ResourceRecordID: '', Configuration: { version: 'latest' } },
      GetQueryParams: () => ({ version: 'latest' }),
      NotifyLoadComplete: vi.fn(),
      navigationService: {
        OpenNavItemByName: openNavItemSpy,
        OpenEntityRecord: vi.fn(),
        AppContextSnapshot$: { value: null },
      },
    });
    Object.defineProperty(latestRes, 'ProviderToUse', {
      configurable: true,
      get: () =>
        createMockResourceProvider({
          CurrentUser: { ID: 'u-1', Name: 'Tester' } as UserInfo,
          Applications: [{ ID: 'app-chat', Name: 'Chat' }] as ApplicationInfo[],
        }),
    });

    latestRes.ngOnInit();
    expect(latestRes.VersionNumber).toBeUndefined();

    await latestRes.OnNavigationRequest({
      appName: 'Chat',
      navItemName: 'Library',
      queryParams: { collectionId: 'col-1', artifactId: 'art-1' },
    });
    expect(openNavItemSpy).toHaveBeenCalledWith(
      'Library',
      undefined,
      'app-chat',
      { queryParams: { collectionId: 'col-1', artifactId: 'art-1' } },
    );

    const pinnedRes = new ArtifactResource();
    Object.assign(pinnedRes as object, {
      Data: { ResourceRecordID: '', Configuration: {} },
      GetQueryParams: () => ({ version: '3' }),
      NotifyLoadComplete: vi.fn(),
    });
    Object.defineProperty(pinnedRes, 'ProviderToUse', {
      configurable: true,
      get: () => createMockResourceProvider({ CurrentUser: { ID: 'u-1', Name: 'Tester' } as UserInfo }),
    });
    pinnedRes.ngOnInit();
    expect(pinnedRes.VersionNumber).toBe(3);
  });
});
