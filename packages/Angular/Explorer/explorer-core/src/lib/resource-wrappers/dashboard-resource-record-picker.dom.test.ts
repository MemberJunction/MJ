import { afterEach, describe, expect, it, vi } from 'vitest';
import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { EMPTY, Subject } from 'rxjs';
import { CompositeKey, EntityInfo } from '@memberjunction/core';
import type { IMetadataProvider } from '@memberjunction/core';
import { DashboardEngine } from '@memberjunction/core-entities';
import type { DashboardUserPermissions, MJDashboardEntity, ResourceData } from '@memberjunction/core-entities';
import { DashboardViewerComponent, DashboardViewerModule } from '@memberjunction/ng-dashboard-viewer';
import { CoreDashboardsModule, DashboardEditorComponent } from '@memberjunction/ng-dashboards/core-dashboards.module';
import { ArtifactPermissionService, RealtimeSessionService } from '@memberjunction/ng-conversations';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { DashboardFavoritesService, HomeAppPinService, NavigationService, RecentAccessService } from '@memberjunction/ng-shared';
import { MJButtonDirective, MJConfirmService } from '@memberjunction/ng-ui-components';
import { CreateFakeProvider } from '@memberjunction/ng-test-utils';
import { AngularSplitModule } from 'angular-split';
import { DashboardAddToMenuComponent } from './dashboard-add-to-menu.component';
import { DashboardResource } from './dashboard-resource.component';

@Component({ standalone: true, selector: 'mj-lazy-dashboard-copilot-chat', template: '' })
class CopilotChatStub {
  @Input() Provider: unknown = null;
  @Input() EnvironmentId = '';
  @Input() CurrentUser: unknown = null;
  @Input() Conversation: unknown = null;
  @Input() ConversationId: string | null = null;
  @Input() IsNewConversation = false;
  @Input() PendingMessage: unknown = null;
  @Input() PendingAttachments: unknown = null;
  @Input() AgentId: string | null = null;
  @Input() ApplicationId: string | null = null;
  @Input() AppContext: unknown = null;
  @Output() ConversationCreated = new EventEmitter<unknown>();
  @Output() RealtimeConversationReady = new EventEmitter<unknown>();
  @Output() PendingMessageConsumed = new EventEmitter<void>();
  @Output() NavigationRequest = new EventEmitter<unknown>();
  @Output() OpenEntityRecord = new EventEmitter<unknown>();
}

@Component({ standalone: true, selector: 'mj-loading', template: '' })
class LoadingStub {
  @Input() Text = '';
  @Input() Size = 'auto';
}

describe('H-1 & M-1 full-chain DOM: DashboardResource -> DashboardEditorComponent -> DashboardViewerComponent', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
  });

  it('switches records from URL key A to picked record B, persists Configuration.recordKey, preserves label on host echo, and clears to awaiting state on Back', async () => {
    const dashboardId = '11111111-1111-4111-8111-111111111111';
    const keyA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const keyB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

    const agentEntity = new EntityInfo({
      ID: 'entity-agents',
      Name: 'MJ: AI Agents',
      DisplayName: 'AI Agents',
      Fields: [
        { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
        { Name: 'Name', Type: 'nvarchar', IsNameField: true, DefaultInView: true },
      ],
    });

    const provider = CreateFakeProvider({
      entities: [agentEntity],
      entityByName: (name: string) => (name === 'MJ: AI Agents' ? agentEntity : undefined),
      runViewResults: () => [{ ID: keyA, Name: 'Alpha Agent' }],
      currentUser: { ID: 'user-1', Name: 'Test User', Email: 'test@example.com' },
    }) as IMetadataProvider;

    const dashboardEntity = {
      ID: dashboardId,
      Name: 'AI Agent 360',
      Description: 'Record dashboard',
      Type: 'Config',
      CategoryID: null,
      UserID: 'user-1',
      UIConfigDetails: JSON.stringify({
        BoundEntityName: 'MJ: AI Agents',
        layoutMode: 'card-grid',
        cardGrid: { columns: 12, gapPx: 16, placements: [] },
        Properties: [{ Name: 'ID', Type: 'uuid', IsRequired: true }],
      }),
    } as unknown as MJDashboardEntity;

    const perms: DashboardUserPermissions = {
      DashboardID: dashboardId,
      CanRead: true,
      CanEdit: true,
      CanDelete: true,
      CanShare: true,
      IsOwner: true,
      PermissionSource: 'owner',
    };

    const fakeEngine = {
      Config: vi.fn(async () => {}),
      Dashboards: [dashboardEntity],
      DashboardCategories: [],
      DashboardPartTypes: [],
      IsPermissionConstrained: false,
      DataChange$: EMPTY,
      GetDashboardPermissions: vi.fn(() => perms),
      CanUserReadDashboard: vi.fn(() => true),
      GetAccessibleDashboards: vi.fn(() => [dashboardEntity]),
    };
    vi.spyOn(DashboardEngine, 'GetProviderInstance').mockReturnValue(fakeEngine as unknown as DashboardEngine);
    vi.spyOn(DashboardEngine, 'Instance', 'get').mockReturnValue(fakeEngine as unknown as DashboardEngine);

    const updateTabRecordKeySpy = vi.fn();
    const queryParamChanged$ = new Subject<{ TabId: string; Params: Record<string, string>; Force?: boolean }>();
    const fakeNav = {
      QueryParamChanged$: queryParamChanged$.asObservable(),
      IsTabShowingResource: vi.fn(() => true),
      ObserveTabQueryParams: vi.fn(() => EMPTY),
      AppContextSnapshot$: EMPTY,
      SetAgentClientTools: vi.fn(),
      GetCurrentTabId: vi.fn(() => 'tab-chain-1'),
      OpenDashboard: vi.fn(),
      OpenEntityRecord: vi.fn(),
      OpenQuery: vi.fn(),
      OpenNavItemByName: vi.fn(),
      UpdateDashboardTabRecordKey: updateTabRecordKeySpy,
      TakeDashboardEditModeRequest: vi.fn(() => false),
      DashboardEditModeRequested$: new Subject<string>().asObservable(),
      DashboardRecordKeyRequested$: new Subject<{ TabId: string; DashboardId: string; RecordKey: string | null }>().asObservable(),
      ResourceReattached$: new Subject<unknown>().asObservable(),
      AppContextChanged$: EMPTY,
      AgentContextUpdated$: new Subject<unknown>(),
      NotifyResourceDetached: vi.fn(),
      ForgetResource: vi.fn(),
      SetAgentContext: vi.fn(),
      RegisterAgentTools: vi.fn(),
    };

    await TestBed.configureTestingModule({
      declarations: [DashboardResource, DashboardAddToMenuComponent],
      imports: [
        CommonModule,
        AngularSplitModule,
        CoreDashboardsModule,
        DashboardViewerModule,
        MJButtonDirective,
        CopilotChatStub,
        LoadingStub,
      ],
      providers: [
        { provide: NavigationService, useValue: fakeNav },
        { provide: RecentAccessService, useValue: { LogAccess: vi.fn(async () => {}) } },
        {
          provide: HomeAppPinService,
          useValue: {
            Pins$: EMPTY,
            LoadPins: vi.fn(async () => []),
            IsPinned: vi.fn(() => false),
            CaptureThumbnail: vi.fn(async () => null),
          },
        },
        {
          provide: DashboardFavoritesService,
          useValue: {
            Changed$: EMPTY,
            Favorites$: EMPTY,
            IsFavorite: vi.fn(() => false),
            ToggleFavorite: vi.fn(async () => false),
            EnsureLoaded: vi.fn(async () => {}),
          },
        },
        { provide: RealtimeSessionService, useValue: { IsConnected: false, State$: EMPTY } },
        { provide: ArtifactPermissionService, useValue: { CanEditArtifact: vi.fn(async () => true) } },
        { provide: MJConfirmService, useValue: { Confirm: vi.fn(async () => true) } },
        { provide: MJNotificationService, useValue: { CreateSimpleNotification: vi.fn() } },
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(DashboardResource);
    const resource = fixture.componentInstance;
    const updateQueryParamsSpy = vi.fn();
    let currentParams: Record<string, string> = { recordKey: keyA };
    (resource as unknown as { GetQueryParams: () => Record<string, string> }).GetQueryParams = () => currentParams;
    (resource as unknown as { UpdateQueryParams: (p: Record<string, string | null>) => void }).UpdateQueryParams = (p) => {
      updateQueryParamsSpy(p);
      const next = { ...currentParams };
      for (const [k, v] of Object.entries(p)) {
        if (v === null) delete next[k];
        else next[k] = v;
      }
      currentParams = next;
    };
    (resource as unknown as { getTabId: () => string }).getTabId = () => 'tab-chain-1';

    resource.Provider = provider;
    const tabData = {
      ResourceRecordID: dashboardId,
      Configuration: { dashboardId, recordId: dashboardId, recordKey: keyA, queryParams: { recordKey: keyA } },
    } as unknown as ResourceData;
    resource.Data = tabData;
    fixture.detectChanges();

    // Wait for DashboardResource -> DashboardEditorComponent -> DashboardViewerComponent to load
    let viewer: DashboardViewerComponent | null = null;
    for (let i = 0; i < 20 && !viewer; i++) {
      await Promise.resolve();
      await new Promise(r => setTimeout(r, 5));
      fixture.detectChanges();
      const dbg = fixture.debugElement.query(By.directive(DashboardViewerComponent));
      if (dbg) viewer = dbg.componentInstance as DashboardViewerComponent;
    }
    expect(viewer).not.toBeNull();
    const editorDbg = fixture.debugElement.query(By.directive(DashboardEditorComponent));
    expect(editorDbg).not.toBeNull();
    const editor = editorDbg.componentInstance as DashboardEditorComponent;

    // Initial state: URL key A is bound and full-page picker remains visible
    expect(resource.BoundRecordKey).toBe(keyA);
    expect(editor.BoundRecordKey).toBe(keyA);
    expect(viewer!.ShowBoundRecordPicker).toBe(true);
    expect(viewer!.ShowAwaitingBoundRecordState).toBe(false);
    const initialVals = (viewer as unknown as { computeEffectiveHostPropertyValues(): Record<string, unknown> }).computeEffectiveHostPropertyValues();
    expect(initialVals['ID']).toBe(keyA);
    // Low-1: host key without BoundRecord resolves human display name instead of staying a raw UUID
    expect(viewer!.PickedBoundRecordLabel).toBe('Alpha Agent');

    // Step 1: User picks record B in the viewer generic Entity Record Picker
    viewer!.SelectBoundRecordOption({
      Key: new CompositeKey([{ FieldName: 'ID', Value: keyB }]),
      KeySegment: keyB,
      Label: 'Beta Agent',
      Subtitle: 'Active',
      RawRecord: { ID: keyB, Name: 'Beta Agent' },
    });
    fixture.detectChanges();
    await Promise.resolve();
    fixture.detectChanges();

    // H-1: Viewer property values MUST reflect B (not A), and host echo preserves Beta Agent label
    const pickedVals = (viewer as unknown as { computeEffectiveHostPropertyValues(): Record<string, unknown> }).computeEffectiveHostPropertyValues();
    expect(pickedVals['ID']).toBe(keyB);
    expect(pickedVals['@record.Name']).toBe('Beta Agent');
    expect(viewer!.PickedBoundRecordLabel).toBe('Beta Agent');
    expect(resource.BoundRecordKey).toBe(keyB);
    expect(editor.BoundRecordKey).toBe(keyB);
    expect(tabData.Configuration['recordKey']).toBe(keyB);
    expect(updateQueryParamsSpy).toHaveBeenCalledWith({ recordKey: keyB });
    expect(updateTabRecordKeySpy).toHaveBeenCalledWith('tab-chain-1', keyB);

    // M-1: Re-setting Data (simulating workspace restore / re-render) keeps B instead of reverting to A
    resource.Data = tabData;
    fixture.detectChanges();
    expect(resource.BoundRecordKey).toBe(keyB);

    // Step 2: Browser Back via NavigationService.QueryParamChanged$ clears ?recordKey -> viewer transitions to awaiting state
    queryParamChanged$.next({ TabId: 'tab-chain-1', Params: {}, Force: true });
    fixture.detectChanges();
    await Promise.resolve();
    fixture.detectChanges();

    expect(resource.BoundRecordKey).toBeNull();
    expect(editor.BoundRecordKey).toBeNull();
    expect(viewer!.BoundRecordKey).toBeNull();
    expect(viewer!.ShowAwaitingBoundRecordState).toBe(true);
    expect(tabData.Configuration['recordKey']).toBeUndefined();
    expect(updateTabRecordKeySpy).toHaveBeenCalledWith('tab-chain-1', null);

    // Step 3: Switching to a different dashboard in the same tab ignores AND clears stale URL ?recordKey=
    currentParams = { recordKey: keyB };
    resource.Data = {
      ResourceRecordID: '22222222-2222-4222-8222-222222222222',
      Configuration: { queryParams: {} },
    } as unknown as ResourceData;
    fixture.detectChanges();
    expect(resource.BoundRecordKey).toBeNull();
    expect(currentParams['recordKey']).toBeUndefined();
  });
});
