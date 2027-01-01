import { Component, OnDestroy, OnInit, ViewChild, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { UserInfo } from '@memberjunction/core';
import { MJEnvironmentEntityExtended, ResourceData } from '@memberjunction/core-entities';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import type { NavigationRequest } from '@memberjunction/ng-artifacts';
import { ApplicationManager, BaseApplication } from '@memberjunction/ng-base-application';
import {
  LibraryExternalRouteParams,
  LibraryHostNavigationEvent,
  LibraryNavigatorSection,
  LibrarySurfaceMode,
  LibraryWorkspaceComponent,
  LibraryWorkspaceState,
} from '@memberjunction/ng-conversations';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import {
  BuildLibraryAgentClientTools,
  BuildLibraryAgentContext,
} from './library-agent-context';

/**
 * Top-level Explorer resource surface for the **Library** application (`DriverClass: 'LibraryResource'`).
 *
 * Wraps the Router-free `<mj-library-workspace>` widget from `@memberjunction/ng-conversations`
 * and wires Explorer shell concerns:
 * - Bidirectional URL query parameter synchronization (`mode`, `tab`, `section`, `collectionId`,
 *   `driveId`, `folder`, `artifactId`, `version`, `canvas`, `q`)
 * - Tab title updates (`NotifyDisplayNameChanged`)
 * - Shell load lifecycle (`NotifyLoadComplete`)
 * - Bounded agent context + interactive client tools (`SetAgentContext` / `SetAgentClientTools`)
 * - Outbound navigation to Entity Records and Chat Conversations (`NavigationService`)
 */
@RegisterClass(BaseResourceComponent, 'LibraryResource')
@Component({
  standalone: false,
  selector: 'mj-library-resource',
  template: `
    @if (CurrentUser) {
      <mj-library-workspace
        #workspace
        [Provider]="ProviderToUse"
        [CurrentUser]="CurrentUser"
        [EnvironmentId]="EnvironmentId"
        [InitialMode]="DefaultSurfaceMode"
        [InitialSection]="DefaultNavigatorSection"
        [InitialDriveMode]="StartInDriveMode"
        (StateChange)="OnWorkspaceStateChange($event)"
        (HostNavigate)="OnHostNavigate($event)"
        (LoadComplete)="OnWorkspaceLoadComplete()"
      ></mj-library-workspace>
    }
  `,
  styles: [
    `
      :host {
        display: flex;
        flex-direction: column;
        width: 100%;
        height: 100%;
        min-height: 0;
        min-width: 0;
      }
    `,
  ],
})
export class LibraryResource extends BaseResourceComponent implements OnInit, OnDestroy {
  @ViewChild('workspace') public Workspace?: LibraryWorkspaceComponent;

  public CurrentUser: UserInfo | null = null;
  public DefaultSurfaceMode: LibrarySurfaceMode | null = null;
  public DefaultNavigatorSection: LibraryNavigatorSection | null = null;
  public StartInDriveMode = false;

  private latestState: LibraryWorkspaceState | null = null;
  private pendingRouteParams: LibraryExternalRouteParams | null = null;
  private isApplyingExternalParams = false;
  private hasNotifiedLoadComplete = false;
  private hasHydratedOnce = false;

  private readonly appManager = inject(ApplicationManager);

  public override ngOnInit(): void {
    super.ngOnInit();
    this.CurrentUser = this.ProviderToUse.CurrentUser;
    this.captureInitialRouteParams();
    this.registerAgentTools();
  }

  public override ngOnDestroy(): void {
    super.ngOnDestroy();
  }

  public get EnvironmentId(): string {
    const cfgEnv = this.Data?.Configuration?.['environmentId'];
    return typeof cfgEnv === 'string' && cfgEnv.length > 0
      ? cfgEnv
      : MJEnvironmentEntityExtended.DefaultEnvironmentID;
  }

  public OnWorkspaceLoadComplete(): void {
    if (this.pendingRouteParams && this.Workspace) {
      const paramsToApply = this.pendingRouteParams;
      this.pendingRouteParams = null;
      this.isApplyingExternalParams = true;
      try {
        this.Workspace.ApplyExternalRouteState(paramsToApply);
      } finally {
        this.isApplyingExternalParams = false;
      }
    }
    this.hasHydratedOnce = true;
    if (!this.hasNotifiedLoadComplete) {
      this.hasNotifiedLoadComplete = true;
      this.NotifyLoadComplete();
    }
  }

  public OnWorkspaceStateChange(state: LibraryWorkspaceState): void {
    this.latestState = state;
    this.navigationService.SetAgentContext(this, BuildLibraryAgentContext(state));
    this.updateTabDisplayName(state);

    if (!this.isApplyingExternalParams && this.hasHydratedOnce && !this.pendingRouteParams) {
      this.pushStateToUrl(state);
    }
  }

  public async OnHostNavigate(event: LibraryHostNavigationEvent): Promise<void> {
    if (event.Kind === 'entity-record' && event.EntityName && event.CompositeKey) {
      this.navigationService.OpenEntityRecord(event.EntityName, event.CompositeKey);
      return;
    }

    if (event.Kind === 'conversation' && event.ConversationId) {
      await this.openConversationInChatApp(
        event.ConversationId,
        event.ArtifactId,
        event.VersionNumber,
      );
      return;
    }

    if (event.Kind === 'navigation-request' && event.NavigationRequest) {
      await this.OnNavigationRequest(event.NavigationRequest);
    }
  }

  /**
   * Handles cross-app and artifact navigation requests bubbled from embedded artifact viewer plugins
   * inside Library (e.g., "Open in Media Studio" / "Produce / Iterate in Media Studio").
   *
   * When targeting another application, routes through `NavigationService.SwitchToApp` so the shell
   * activates the destination app and applies query params synchronously before any cached resource
   * reattaches. If the destination app is an authorized active system app not yet added to the
   * user's app bar (e.g., `DefaultForNewUser = false`), adopts it for the session first while
   * strictly enforcing role and org-level access checks via `ApplicationManager.CheckAppAccess`.
   */
  public async OnNavigationRequest(event: NavigationRequest): Promise<void> {
    if (event.ArtifactID) {
      this.navigationService.OpenArtifact(event.ArtifactID, event.ArtifactName);
      return;
    }

    const appId = event.appName ? await this.resolveAppId(event.appName) : undefined;
    if (appId) {
      this.ensureAuthorizedAppAvailableForSession(appId, event.appName);
    }

    const activeAppId = this.appManager.GetActiveApp?.()?.ID;
    const isCrossApp = Boolean(appId && (!activeAppId || !UUIDsEqual(appId, activeAppId)));
    const isAppRootNav = Boolean(
      appId &&
        (!event.navItemName ||
          this.normalizeNavToken(event.navItemName) === this.normalizeNavToken(event.appName)),
    );

    if (appId && isAppRootNav) {
      await this.navigationService.SwitchToApp(appId, undefined, event.queryParams);
      return;
    }

    const resolvedNavName =
      appId && event.navItemName
        ? ((await this.resolveNavItemLabelInApp(appId, event.navItemName)) ?? event.navItemName)
        : event.navItemName;

    if (appId && isCrossApp) {
      await this.navigationService.SwitchToApp(appId, resolvedNavName || undefined, event.queryParams);
      return;
    }

    let canceled = false;
    const cancelSub = this.navigationService.BeforeNavigate$?.subscribe((navEvent) => {
      if (
        navEvent.Cancel &&
        navEvent.Target.Kind === 'nav-item-by-name' &&
        (!appId || UUIDsEqual(navEvent.Target.AppId, appId)) &&
        navEvent.Target.NavItemName === resolvedNavName
      ) {
        canceled = true;
      }
    });

    let tabId: string | null;
    try {
      tabId = await this.navigationService.OpenNavItemByName(resolvedNavName, undefined, appId, {
        queryParams: event.queryParams,
      });
    } finally {
      cancelSub?.unsubscribe();
    }

    if (!tabId && !canceled && appId) {
      await this.navigationService.SwitchToApp(appId, resolvedNavName || undefined, event.queryParams);
    }
  }

  protected override OnQueryParamsChanged(
    params: Record<string, string>,
    _source: 'popstate' | 'deeplink',
  ): void {
    const mapped: LibraryExternalRouteParams = {
      mode: params['mode'] ?? null,
      tab: params['tab'] ?? null,
      section: params['section'] ?? null,
      scope: params['scope'] ?? null,
      projectId: params['projectId'] ?? null,
      collectionId: params['collectionId'] ?? null,
      driveId: params['driveId'] ?? null,
      folder: params['folder'] ?? null,
      artifactId: params['artifactId'] ?? null,
      version: params['version'] ?? params['versionNumber'] ?? null,
      canvas: params['canvas'] ?? null,
      pageId: params['pageId'] ?? null,
      elementId: params['elementId'] ?? null,
      q: params['q'] ?? '',
    };

    if (!this.Workspace) {
      this.pendingRouteParams = mapped;
      return;
    }

    this.isApplyingExternalParams = true;
    try {
      this.Workspace.ApplyExternalRouteState(mapped);
    } finally {
      this.isApplyingExternalParams = false;
    }
  }

  public override async GetResourceDisplayName(data: ResourceData): Promise<string> {
    return data?.Name || 'Library';
  }

  public override async GetResourceIconClass(_data: ResourceData): Promise<string> {
    return 'fa-solid fa-book-open';
  }

  private captureInitialRouteParams(): void {
    const query = this.GetQueryParams();
    const cfg = this.Data?.Configuration ?? {};

    const pickStr = (key: string): string | null => {
      const qVal = query[key];
      if (typeof qVal === 'string' && qVal.length > 0) return qVal;
      const cVal = cfg[key];
      return typeof cVal === 'string' && cVal.length > 0 ? cVal : null;
    };

    const initialVersion =
      query['version'] ??
      query['versionNumber'] ??
      (typeof cfg['version'] === 'number' || typeof cfg['version'] === 'string'
        ? String(cfg['version'])
        : typeof cfg['versionNumber'] === 'number' || typeof cfg['versionNumber'] === 'string'
          ? String(cfg['versionNumber'])
          : null);

    const mapped: LibraryExternalRouteParams = {
      mode: pickStr('mode'),
      tab: pickStr('tab'),
      section: pickStr('section'),
      scope: pickStr('scope'),
      projectId: pickStr('projectId'),
      collectionId: pickStr('collectionId'),
      driveId: pickStr('driveId'),
      folder: pickStr('folder'),
      artifactId: pickStr('artifactId'),
      version: initialVersion,
      canvas: pickStr('canvas'),
      pageId: pickStr('pageId'),
      elementId: pickStr('elementId'),
      q: pickStr('q'),
    };

    const hasAnyParam = Object.values(mapped).some((v) => v !== null && v !== undefined && v !== '');
    if (hasAnyParam) {
      this.pendingRouteParams = mapped;
    }
  }

  private pushStateToUrl(state: LibraryWorkspaceState): void {
    const defaultMode: LibrarySurfaceMode = this.DefaultSurfaceMode ?? 'hub';
    const defaultSection: LibraryNavigatorSection = this.DefaultNavigatorSection ?? 'all';
    const nextParams: Record<string, string | null> = {
      mode: state.Mode !== defaultMode ? state.Mode : null,
      tab: state.Mode === 'hub' && state.HubTab !== 'overview' ? state.HubTab : null,
      section:
        state.Mode === 'navigator' &&
        state.NavigatorSection !== defaultSection &&
        state.NavigatorSection !== 'collection' &&
        state.NavigatorSection !== 'drive'
          ? state.NavigatorSection
          : null,
      collectionId:
        (state.Mode === 'hub' || state.NavigatorSection === 'collection') && state.CollectionId
          ? state.CollectionId
          : null,
      projectId: state.ProjectId || null,
      driveId: state.DriveId || null,
      folder: state.DriveId && state.DriveFolderPrefix ? state.DriveFolderPrefix : null,
      artifactId: state.ActiveArtifactId || null,
      version:
        state.ActiveArtifactId && state.ActiveVersionNumber
          ? String(state.ActiveVersionNumber)
          : null,
      canvas: state.ActiveArtifactId && state.IsFullCanvasOpen ? '1' : null,
      pageId: state.ActiveArtifactId && state.ActivePageId ? state.ActivePageId : null,
      elementId: state.ActiveArtifactId && state.ActiveElementId ? state.ActiveElementId : null,
      q: state.SearchQuery.trim() ? state.SearchQuery.trim() : null,
    };

    this.UpdateQueryParams(nextParams);
  }

  private updateTabDisplayName(state: LibraryWorkspaceState): void {
    if (state.ActiveArtifactName) {
      this.NotifyDisplayNameChanged(state.ActiveArtifactName);
      return;
    }
    if (state.ProjectName) {
      this.NotifyDisplayNameChanged(state.ProjectName);
      return;
    }
    if (state.CollectionName) {
      this.NotifyDisplayNameChanged(state.CollectionName);
      return;
    }
    if (state.DriveName) {
      this.NotifyDisplayNameChanged(state.DriveName);
      return;
    }
    this.NotifyDisplayNameChanged('Library');
  }

  private registerAgentTools(): void {
    const tools = BuildLibraryAgentClientTools({
      GetState: () => this.latestState,
      SwitchMode: (mode) => this.Workspace?.SwitchSurfaceMode(mode),
      SwitchHubTab: (tab) => this.Workspace?.SwitchHubTab(tab),
      OpenCollectionById: (collectionId) => this.Workspace?.OpenCollectionById(collectionId),
      OpenArtifactById: (artifactId, splitView) =>
        this.Workspace?.OpenArtifactStudio(artifactId, {
          forceNavigatorSplit: splitView,
          fullCanvas: !splitView,
        }),
      SetSearchQuery: (query) => this.Workspace?.SetSearchQuery(query),
      SetCategoryFilter: (category) => this.Workspace?.SetCategoryFilter(category),
      OpenConnectedDrive: (accountId, folderPrefix) =>
        this.Workspace?.OpenConnectedDrive(accountId, folderPrefix),
    });

    this.navigationService.SetAgentClientTools(this, tools);
  }

  private normalizeNavToken(value: string | null | undefined): string {
    return String(value ?? '')
      .toLowerCase()
      .replace(/[-_]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private async resolveAppId(appName: string): Promise<string | undefined> {
    const target = this.normalizeNavToken(appName);
    if (!target) {
      return undefined;
    }

    const providerApps = this.ProviderToUse?.Applications ?? [];
    const fromProvider = providerApps.find((a) => this.normalizeNavToken(a.Name) === target);
    if (fromProvider?.ID) {
      return fromProvider.ID;
    }

    const managedApps: BaseApplication[] = await firstValueFrom(
      this.appManager.Applications,
    ).catch(() => []);
    const fromManager = managedApps.find((a) => this.normalizeNavToken(a.Name) === target);
    return fromManager?.ID;
  }

  private ensureAuthorizedAppAvailableForSession(appId: string, appName?: string): void {
    if (this.appManager.GetAppById?.(appId)) {
      return;
    }
    const providerApp = (this.ProviderToUse?.Applications ?? []).find((a) =>
      UUIDsEqual(a.ID, appId),
    );
    const lookupKey = providerApp?.Path || providerApp?.Name || appName;
    if (!lookupKey || typeof this.appManager.CheckAppAccess !== 'function') {
      return;
    }
    const access = this.appManager.CheckAppAccess(lookupKey);
    if (
      access &&
      (access.status === 'not_installed' || access.status === 'disabled') &&
      access.canInstall === true
    ) {
      this.appManager.AdoptSessionApplication?.(appId);
    }
  }

  private async resolveNavItemLabelInApp(
    appId: string,
    navItemName: string,
  ): Promise<string | undefined> {
    const target = this.normalizeNavToken(navItemName);
    if (!target) {
      return undefined;
    }
    const directApp = this.appManager.GetAppById?.(appId);
    const app =
      directApp ??
      (await firstValueFrom(this.appManager.Applications).catch(() => [])).find((a) =>
        UUIDsEqual(a.ID, appId),
      );
    if (!app) {
      return undefined;
    }
    const navItems = await app.GetNavItems();
    const match = navItems.find(
      (item) =>
        (item.Status ?? 'Active') === 'Active' && this.normalizeNavToken(item.Label) === target,
    );
    return match?.Label;
  }

  private async openConversationInChatApp(
    conversationId: string,
    artifactId?: string,
    versionNumber?: number,
  ): Promise<void> {
    const queryParams: Record<string, string> = { conversationId };
    if (artifactId) {
      queryParams['artifactId'] = artifactId;
    }
    if (versionNumber !== undefined) {
      queryParams['versionNumber'] = String(versionNumber);
    }

    const apps: BaseApplication[] = await firstValueFrom(this.appManager.Applications).catch(
      () => [],
    );
    for (const app of apps) {
      const navItems = await app.GetNavItems();
      const convNav = navItems.find(
        (item) =>
          (item.DriverClass === 'ChatConversationsResource' || item.Label === 'Conversations') &&
          (item.Status ?? 'Active') === 'Active',
      );
      if (convNav) {
        await this.navigationService.SwitchToApp(app.ID, convNav.Label, queryParams);
        return;
      }
    }

    await this.navigationService.OpenNavItemByName(
      'Conversations',
      { conversationId, artifactId, versionNumber },
      undefined,
      { queryParams },
    );
  }
}

/**
 * Unregistered Connected-Drives resource wrapper kept solely for NgModule and generated
 * manifest symbol compatibility. `FileBrowserResource` is owned by `@memberjunction/ng-file-storage`.
 * @deprecated Use {@link LibraryResource} (`?tab=drives` / `?driveId=...`) or `FileBrowserResource`.
 */
@Component({
  standalone: false,
  selector: 'mj-library-drive-resource',
  template: `
    @if (CurrentUser) {
      <mj-library-workspace
        #workspace
        [Provider]="ProviderToUse"
        [CurrentUser]="CurrentUser"
        [EnvironmentId]="EnvironmentId"
        [InitialDriveMode]="true"
        (StateChange)="OnWorkspaceStateChange($event)"
        (HostNavigate)="OnHostNavigate($event)"
        (LoadComplete)="OnWorkspaceLoadComplete()"
      ></mj-library-workspace>
    }
  `,
  styles: [
    `
      :host {
        display: flex;
        flex-direction: column;
        width: 100%;
        height: 100%;
        min-height: 0;
        min-width: 0;
      }
    `,
  ],
})
export class LibraryDriveResource extends LibraryResource {
  public constructor() {
    super();
    this.StartInDriveMode = true;
  }
}
