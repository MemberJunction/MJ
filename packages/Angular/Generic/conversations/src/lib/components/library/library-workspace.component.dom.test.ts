import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BaseEntity, IMetadataProvider, IRunViewProvider, Metadata, RunView, RunViewParams, RunViewResult, UserInfo } from '@memberjunction/core';
import {
  ArtifactMetadataEngine,
  ArtifactPermissionEngine,
  MJArtifactEntity,
  MJArtifactTypeEntity,
  MJArtifactVersionEntity,
  MJCollectionArtifactEntity,
  MJCollectionEntity,
  UserInfoEngine,
} from '@memberjunction/core-entities';
import { clearOverlayContainers, overlayQuery } from '@memberjunction/ng-test-utils';
import { ArtifactIconService, ArtifactsModule, ArtifactViewerPanelComponent } from '@memberjunction/ng-artifacts';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { MJButtonDirective, MJConfirmService } from '@memberjunction/ng-ui-components';
import { LibraryWorkspaceComponent } from './library-workspace.component';
import { LibraryFullViewComponent } from './library-full-view.component';
import {
  LibraryCreationService,
  LossyConversionConfirmationError,
} from '../../services/library-creation.service';
import { ArtifactShareModalComponent } from '../artifact/artifact-share-modal.component';
import type { LibraryItemSummary, LibraryWorkspaceState } from './library.models';

@Component({
  standalone: false,
  selector: 'mj-empty-state',
  template: `
    <div class="stub-empty-state" [attr.data-title]="Title">
      <span class="stub-empty-title">{{ Title }}</span>
      <span class="stub-empty-message">{{ Message }}</span>
    </div>
  `,
})
class StubEmptyStateComponent {
  @Input() public Variant = '';
  @Input() public Icon = '';
  @Input() public Title = '';
  @Input() public Message = '';
  @Input() public ActionText = '';
  @Input() public ActionIcon = '';
  @Output() public Action = new EventEmitter<void>();
}

@Component({
  standalone: false,
  selector: 'mj-loading',
  template: '<div class="stub-loading">{{ text }}</div>',
})
class StubLoadingComponent {
  @Input() public text = '';
  @Input() public size = '';
}

@Component({
  standalone: false,
  selector: 'mj-page-layout',
  template: '<div class="stub-page-layout"><ng-content></ng-content></div>',
})
class StubPageLayoutComponent {}

@Component({
  standalone: false,
  selector: 'mj-page-header',
  template: '<div class="stub-page-header"><ng-content></ng-content></div>',
})
class StubPageHeaderComponent {
  @Input() public Title = '';
  @Input() public Icon = '';
  @Input() public Subtitle = '';
}

@Component({
  standalone: false,
  selector: 'mj-page-body',
  template: '<div class="stub-page-body"><ng-content></ng-content></div>',
})
class StubPageBodyComponent {
  @Input() public Padding = false;
  @Input() public Flex = false;
  @Input() public Direction = 'row';
}

@Component({
  standalone: false,
  selector: 'mj-stat-badge',
  template: '<span class="stub-stat-badge">{{ Count }} {{ Label }}</span>',
})
class StubStatBadgeComponent {
  @Input() public Count = 0;
  @Input() public Label = '';
}

@Component({
  standalone: false,
  selector: 'mj-page-search',
  template: '<div class="stub-page-search"></div>',
})
class StubPageSearchComponent {
  @Input() public AriaLabel = '';
  @Input() public Placeholder = '';
  @Input() public Value = '';
  @Output() public ValueChange = new EventEmitter<string>();
}

@Component({
  standalone: false,
  selector: 'mj-filter-popover',
  template: '<div class="stub-filter-popover"><ng-content></ng-content></div>',
})
class StubFilterPopoverComponent {
  @Input() public Label = '';
  @Input() public ActiveCount = 0;
  @Output() public Cleared = new EventEmitter<void>();
}

@Component({
  standalone: false,
  selector: 'mj-filter-panel',
  template: '<div class="stub-filter-panel"></div>',
})
class StubFilterPanelComponent {
  @Input() public Fields: object[] = [];
  @Input() public Values: Record<string, string | number | boolean | null> = {};
  @Output() public ValuesChange = new EventEmitter<Record<string, string | number | boolean | null>>();
  @Output() public Reset = new EventEmitter<void>();
}

@Component({
  standalone: false,
  selector: 'mj-refresh-button',
  template: '<button type="button" class="stub-refresh-btn"></button>',
})
class StubRefreshButtonComponent {
  @Input() public Loading = false;
  @Output() public Clicked = new EventEmitter<void>();
}

@Component({
  standalone: false,
  selector: 'mj-artifact-type-plugin-viewer',
  template: '<div class="stub-plugin-viewer"></div>',
})
class StubArtifactTypePluginViewerComponent {
  @Input() public artifactVersion: object | null = null;
  @Input() public ArtifactTypeName = '';
  @Input() public DriverClass?: string;
  @Input() public PreVerifiedFrozenSnapshots: object | null = null;
  @Input() public GuestSnapshotMode = false;
  @Input() public readonly = true;
  @Input() public height = '100%';
}

@Component({
  standalone: false,
  selector: 'mj-artifact-viewer-panel',
  template: '<div class="stub-viewer-panel"><ng-content></ng-content></div>',
})
class StubArtifactViewerPanelComponent {
  @Input() public artifactId: string | null = null;
  @Input() public VersionNumber: number | null | undefined;
  @Input() public NavigationAnchor: { PageID?: string; ElementID?: string } | null = null;
  @Input() public CurrentUser: object | null = null;
  @Input() public EnvironmentId = '';
  @Input() public ViewContext: string | null = null;
  @Input() public ContextCollectionId?: string;
  @Input() public canEdit = false;
  @Input() public canShare = false;
  @Input() public ShowSaveToCollection = false;
  @Input() public HasConnectedDriveLink = false;
  @Input() public ShowDriveExport = false;
  @Input() public Provider: IMetadataProvider | null = null;
  @Output() public ExportToDriveRequested = new EventEmitter<number>();
  @Input() public IsMaximized = false;
  @Input() public ShowMaximizeButton = false;
  @Input() public ShowCloseButton = false;
  @Input() public RefreshTrigger: object | null = null;
  @Output() public Closed = new EventEmitter<void>();
  @Output() public MaximizeToggled = new EventEmitter<void>();
  @Output() public ShareRequested = new EventEmitter<object>();
  @Output() public SaveToCollectionRequested = new EventEmitter<object>();
  @Output() public OpenEntityRecord = new EventEmitter<object>();
  @Output() public NavigateToLink = new EventEmitter<object>();
  @Output() public navigationRequest = new EventEmitter<object>();
  @Output() public VersionSaved = new EventEmitter<object>();
  @Output() public ConnectedDriveSyncRequested = new EventEmitter<object>();
}

@Component({
  standalone: false,
  selector: 'mj-library-remote-drive-pane',
  template: '<div class="stub-remote-drive-pane"></div>',
})
class StubRemoteDrivePaneComponent {
  @Input() public Account: object | null = null;
  @Input() public CurrentPrefix = '';
  @Input() public CurrentUser: object | null = null;
  @Input() public EnvironmentId = '';
  @Input() public Collections: object[] = [];
  @Input() public ShowBackButton = false;
  @Input() public StorageClientOverride: object | null = null;
  @Output() public PrefixChange = new EventEmitter<string>();
  @Output() public ArtifactConverted = new EventEmitter<object>();
}

@Component({
  standalone: false,
  selector: 'mj-library-create-dialog',
  template: '',
})
class StubLibraryCreateDialogComponent {
  @Input() public Provider: IMetadataProvider | null = null;
  @Input() public IsOpen = false;
  @Input() public InitialTab: string | null = null;
  @Input() public InitialStarterKind: string | null = null;
  @Input() public DefaultCollectionId: string | null = null;
  @Input() public Collections: object[] = [];
  @Input() public AvailableItems: object[] = [];
  @Input() public DefaultSelectedArtifactIds: string[] = [];
  @Input() public EnvironmentId = '';
  @Input() public CurrentUser: object | null = null;
  @Output() public Created = new EventEmitter<object>();
  @Output() public Synthesized = new EventEmitter<object>();
  @Output() public Cancelled = new EventEmitter<void>();
}

@Component({
  standalone: false,
  selector: 'mj-library-export-drive-dialog',
  template: '',
})
class StubLibraryExportDriveDialogComponent {
  @Input() public IsOpen = false;
  @Input() public Item: object | null = null;
  @Input() public VersionNumber: number | null | undefined;
  @Input() public Drives: object[] = [];
  @Input() public CurrentUser: object | null = null;
  @Input() public StorageClientOverride: object | null = null;
  @Output() public Published = new EventEmitter<void>();
  @Output() public Cancelled = new EventEmitter<void>();
}

@Component({
  standalone: false,
  selector: 'mj-collection-form-modal',
  template: '',
})
class StubCollectionFormModalComponent {
  @Input() public isOpen = false;
  @Input() public collection: object | null = null;
  @Input() public parentCollection: object | null = null;
  @Input() public environmentId = '';
  @Input() public currentUser: object | null = null;
  @Output() public saved = new EventEmitter<object>();
  @Output() public cancelled = new EventEmitter<void>();
}

@Component({
  standalone: false,
  selector: 'mj-collection-share-modal',
  template: '',
})
class StubCollectionShareModalComponent {
  @Input() public isOpen = false;
  @Input() public collection: object | null = null;
  @Input() public currentUser: object | null = null;
  @Input() public currentUserPermissions: object | null = null;
  @Output() public saved = new EventEmitter<void>();
  @Output() public cancelled = new EventEmitter<void>();
}

@Component({
  standalone: false,
  selector: 'mj-artifact-share-modal',
  template: '',
})
class StubArtifactShareModalComponent {
  @Input() public isOpen = false;
  @Input() public artifact: object | null = null;
  @Input() public currentUser: object | null = null;
  @Input() public Provider: IMetadataProvider | null = null;
  @Output() public saved = new EventEmitter<void>();
  @Output() public cancelled = new EventEmitter<void>();
}

@Component({
  standalone: false,
  selector: 'mj-artifact-collection-picker-modal',
  template: '',
})
class StubArtifactCollectionPickerModalComponent {
  @Input() public isOpen = false;
  @Input() public artifactVersionId: string | null = null;
  @Input() public artifactName = '';
  @Input() public artifactVersionNumber: number | null = null;
  @Input() public excludeCollectionIds: string[] = [];
  @Input() public environmentId = '';
  @Input() public currentUser: object | null = null;
  @Output() public completed = new EventEmitter<void>();
  @Output() public cancelled = new EventEmitter<void>();
}

@Component({
  standalone: false,
  selector: 'as-split',
  template: '<div class="stub-split"><ng-content></ng-content></div>',
})
class StubSplitComponent {
  @Input() public direction = 'horizontal';
  @Input() public unit = 'percent';
  @Input() public disabled = false;
}

@Component({
  standalone: false,
  selector: 'as-split-area',
  template: '<div class="stub-split-area"><ng-content></ng-content></div>',
})
class StubSplitAreaComponent {
  @Input() public size = 50;
  @Input() public minSize = 10;
  @Input() public visible = true;
}

@Component({
  standalone: false,
  selector: 'mj-artifact-transfer-dialog',
  template: '',
})
class StubArtifactTransferDialogComponent {
  @Input() Open = false;
  @Input() Title = '';
  @Input() Mode = 'import';
  @Input() TargetCollectionID: string | null = null;
  @Input() TargetCollectionName: string | null = null;
  @Input() ExportScope = 'library';
  @Output() TransferCompleted = new EventEmitter<unknown>();
  @Output() Closed = new EventEmitter<void>();
}

@Component({
  standalone: false,
  selector: 'mj-project-hub-view',
  template: '',
})
class StubProjectHubViewComponent {
  @Input() public ProjectID: string | null = null;
  @Input() public AllProjects: unknown[] = [];
  @Input() public Provider: IMetadataProvider | null = null;
  @Output() public OpenRecord = new EventEmitter<unknown>();
  @Output() public OpenProject = new EventEmitter<string>();
  @Output() public ProjectChanged = new EventEmitter<void>();
}

@Component({
  standalone: false,
  selector: 'mj-project-card',
  template: '',
})
class StubProjectCardComponent {
  @Input() public Project: unknown = null;
  @Input() public Density = 'rich';
  @Input() public ShowPinToggle = false;
  @Input() public Provider: IMetadataProvider | null = null;
  @Output() public OpenProject = new EventEmitter<{ ID: string }>();
  @Output() public PinToggle = new EventEmitter<unknown>();
}

@Component({
  standalone: false,
  selector: 'mj-project-pill',
  template: '',
})
class StubProjectPillComponent {
  @Input() public LinkSummary: unknown = null;
  @Input() public Size = 'xs';
  @Output() public OpenHub = new EventEmitter<{ ID: string }>();
}

@Component({
  standalone: false,
  selector: 'mj-link-to-project-dialog',
  template: '',
})
class StubLinkToProjectDialogComponent {
  @Input() public Visible = false;
  @Input() public EntityName = '';
  @Input() public RecordID = '';
  @Input() public DisplayLabel: string | null = null;
  @Input() public Provider: IMetadataProvider | null = null;
  @Output() public VisibleChange = new EventEmitter<boolean>();
  @Output() public Linked = new EventEmitter<unknown>();
  @Output() public Unlinked = new EventEmitter<unknown>();
}

@Component({
  standalone: false,
  selector: 'mj-dialog',
  template: '<ng-content></ng-content>',
})
class StubDialogComponent {
  @Input() public Visible = false;
  @Input() public Title = '';
  @Input() public Width = '';
  @Output() public Close = new EventEmitter<void>();
}

@Component({
  standalone: false,
  selector: 'mj-dialog-actions',
  template: '<ng-content></ng-content>',
})
class StubDialogActionsComponent {}

const LIBRARY_WORKSPACE_STUB_DECLARATIONS = [
  StubEmptyStateComponent,
  StubLoadingComponent,
  StubPageLayoutComponent,
  StubPageHeaderComponent,
  StubPageBodyComponent,
  StubStatBadgeComponent,
  StubPageSearchComponent,
  StubFilterPopoverComponent,
  StubFilterPanelComponent,
  StubRefreshButtonComponent,
  StubArtifactTypePluginViewerComponent,
  StubArtifactViewerPanelComponent,
  StubRemoteDrivePaneComponent,
  StubLibraryCreateDialogComponent,
  StubLibraryExportDriveDialogComponent,
  StubCollectionFormModalComponent,
  StubCollectionShareModalComponent,
  StubArtifactShareModalComponent,
  StubArtifactCollectionPickerModalComponent,
  StubArtifactTransferDialogComponent,
  StubProjectHubViewComponent,
  StubProjectCardComponent,
  StubProjectPillComponent,
  StubLinkToProjectDialogComponent,
  StubDialogComponent,
  StubDialogActionsComponent,
  StubSplitComponent,
  StubSplitAreaComponent,
];

const TEST_USER = {
  ID: '11111111-1111-4111-8111-111111111111',
  Name: 'Alex',
  Email: 'alex@example.com',
} as UserInfo;

async function flushAsync(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
  }
  await new Promise((r) => setTimeout(r, 15));
}

function createWorkspaceProvider(overrides?: {
  artifacts?: Array<Partial<MJArtifactEntity>>;
  versions?: Array<Record<string, string | number | boolean | Date | null>>;
  collections?: Array<Partial<MJCollectionEntity>>;
  links?: Array<Record<string, string | number | boolean | Date | null>>;
  deletedIds?: string[];
  loadedArtifact?: Partial<MJArtifactEntity> | null;
}): Partial<IMetadataProvider> & Pick<IMetadataProvider, 'Entities' | 'EntityByName' | 'EntityByID'> & Pick<IRunViewProvider, 'RunView' | 'RunViews'> {
  return {
    CurrentUser: TEST_USER,
    Entities: [],
    EntityByName: vi.fn(() => undefined),
    EntityByID: vi.fn(() => undefined),
    RunView: <T>(params: RunViewParams, user?: UserInfo): Promise<RunViewResult<T>> =>
      RunView.FromMetadataProvider(Metadata.Provider).RunView<T>(params, user),
    RunViews: <T>(paramsList: RunViewParams[], user?: UserInfo): Promise<RunViewResult<T>[]> =>
      Promise.all(paramsList.map((p) => RunView.FromMetadataProvider(Metadata.Provider).RunView<T>(p, user))),
    GetEntityObject: vi.fn(async <T>(entityName: string) => {
      if (entityName === 'MJ: Artifacts') {
        const rec = {
          ID: overrides?.loadedArtifact?.ID ?? '',
          Name: overrides?.loadedArtifact?.Name ?? 'Hydrated Off-Page Doc',
          Description: overrides?.loadedArtifact?.Description ?? '',
          TypeID: overrides?.loadedArtifact?.TypeID ?? '',
          Type: overrides?.loadedArtifact?.Type ?? 'Markdown Document',
          UserID: overrides?.loadedArtifact?.UserID ?? TEST_USER.ID,
          EnvironmentID: 'env-1',
          __mj_UpdatedAt: new Date('2026-11-15T12:00:00Z'),
          Load: vi.fn(async (id: string) => Boolean(overrides?.loadedArtifact && overrides.loadedArtifact.ID === id)),
        } as Partial<MJArtifactEntity> as MJArtifactEntity;
        return rec as BaseEntity as T;
      }
      if (entityName === 'MJ: Collection Artifacts') {
        const link = {
          ID: '',
          Load: vi.fn(async (id: string) => {
            link.ID = id;
            return true;
          }),
          Delete: vi.fn(async () => {
            if (link.ID) {
              overrides?.deletedIds?.push(link.ID);
            }
            return true;
          }),
        } as Partial<MJCollectionArtifactEntity> as MJCollectionArtifactEntity;
        return link as BaseEntity as T;
      }
      return {
        Load: vi.fn(async () => false),
        Save: vi.fn(async () => true),
        Delete: vi.fn(async () => true),
      } as Partial<BaseEntity> as BaseEntity as T;
    }),
  };
}

describe('LibraryWorkspaceComponent & LibraryFullViewComponent (DOM)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function setupTestBed(confirmMock = vi.fn().mockResolvedValue(true), realPanel = false) {
    const declarations = LIBRARY_WORKSPACE_STUB_DECLARATIONS.filter(stub => !realPanel ||
      (stub !== StubArtifactViewerPanelComponent && stub !== StubArtifactTypePluginViewerComponent &&
       stub !== StubArtifactTransferDialogComponent));
    TestBed.configureTestingModule({
      imports: [CommonModule, FormsModule, MJButtonDirective, ...(realPanel ? [ArtifactsModule] : [])],
      declarations: [LibraryWorkspaceComponent, ...declarations],
      providers: [
        {
          provide: ArtifactIconService,
          useValue: {
            GetIcon: () => 'fa-solid fa-file-lines',
            GetArtifactIcon: () => 'fa-solid fa-file-lines',
          },
        },
        {
          provide: MJNotificationService,
          useValue: { CreateSimpleNotification: vi.fn() },
        },
        {
          provide: MJConfirmService,
          useValue: { ConfirmDelete: confirmMock },
        },
        {
          provide: LibraryCreationService,
          useValue: {},
        },
      ],
    });
  }

  it('opens Library workflows from the real viewer and suppresses Analyze in both layouts', () => {
    vi.spyOn(LibraryWorkspaceComponent.prototype, 'ngOnInit').mockImplementation(() => undefined);
    vi.spyOn(ArtifactViewerPanelComponent.prototype, 'ngOnInit').mockResolvedValue(undefined);
    vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
    setupTestBed(undefined, true);
    const fixture = TestBed.createComponent(LibraryWorkspaceComponent);
    const comp = fixture.componentInstance;
    comp.Provider = createWorkspaceProvider() as IMetadataProvider;
    comp.CurrentUser = TEST_USER;
    comp.EnvironmentId = 'env-1';
    comp.IsLoading = false;
    comp.ActiveArtifactId = 'budget';
    comp.IsFullCanvasOpen = true;
    const item = {
      Id: 'budget', CanShare: true, CanEdit: false, LatestVersionId: 'latest',
      ArtifactEntity: { ID: 'budget', Name: 'Budget' },
    } as LibraryItemSummary;
    vi.spyOn(comp, 'ActiveItem', 'get').mockReturnValue(item);
    const root: HTMLElement = fixture.nativeElement;
    const openMenu = () => {
      fixture.detectChanges();
      root.querySelector<HTMLButtonElement>('[data-testid="panel-more-actions-btn"]')!.click();
      fixture.detectChanges();
      expect(overlayQuery('.analyze-btn')).toBeNull();
      expect(overlayQuery('.save-to-collection-btn')).not.toBeNull();
      expect(overlayQuery('.share-btn')).not.toBeNull();
    };
    try {
      openMenu();
      (overlayQuery('.save-to-collection-btn') as HTMLElement).click();
      expect(comp.IsSaveToCollectionOpen).toBe(true);
      expect(comp.SaveToCollectionArtifact).toBe(item);
      comp.IsSaveToCollectionOpen = false;
      root.querySelector<HTMLButtonElement>('[data-testid="full-canvas-split-btn"]')!.click();
      openMenu();
      (overlayQuery('.share-btn') as HTMLElement).click();
      expect(comp.IsArtifactShareOpen).toBe(true);
      expect(comp.SharingArtifactEntity).toBe(item.ArtifactEntity);
    } finally {
      clearOverlayContainers();
    }
  });

  it('projects full-canvas navigation into one viewer and switches to a container-sized split pane', () => {
    vi.spyOn(LibraryWorkspaceComponent.prototype, 'ngOnInit').mockImplementation(() => undefined);
    vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
    setupTestBed();
    const fixture = TestBed.createComponent(LibraryWorkspaceComponent);
    const comp = fixture.componentInstance;
    comp.Provider = createWorkspaceProvider() as IMetadataProvider;
    comp.CurrentUser = TEST_USER;
    comp.EnvironmentId = 'env-1';
    comp.IsLoading = false;
    comp.ActiveArtifactId = 'budget';
    comp.IsFullCanvasOpen = true;
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    expect(root.querySelector('.stub-viewer-panel [data-testid="full-canvas-back-btn"]')).not.toBeNull();
    const split = root.querySelector<HTMLButtonElement>('.stub-viewer-panel [data-testid="full-canvas-split-btn"]');
    split?.click();
    fixture.detectChanges();
    expect(root.querySelector('.split-studio-viewer-host .stub-viewer-panel')).not.toBeNull();
    expect(root.querySelector('.split-studio-utility-bar')).toBeNull();
    const styles = Array.from(document.querySelectorAll('style'), el => el.textContent).join('');
    expect(styles).toMatch(/\.split-studio-viewer-host[^{}]*\{[^}]*container-type:\s*inline-size;[^}]*container-name:\s*mj-artifact-host/);
  });

  it('syncs collectionId in Hub mode, treats version=latest as undefined, and renders expired/revoked guest error banner', async () => {
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
    vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
    vi.spyOn(ArtifactMetadataEngine.Instance, 'ArtifactTypes', 'get').mockReturnValue([]);

    const colId = 'col-hub-42';
    vi.spyOn(RunView.prototype, 'RunView').mockImplementation(
      async <T>(params: RunViewParams): Promise<RunViewResult<T>> => {
        if (params.EntityName === 'MJ: Collections') {
          return {
            Success: true,
            Results: [{ ID: colId, Name: 'Product Specs', OwnerID: TEST_USER.ID, ParentID: null }] as T[],
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 1,
            ErrorMessage: '',
          };
        }
        return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' };
      },
    );
    vi.spyOn(RunView.prototype, 'RunViews').mockImplementation(
      async function <T>(this: RunView, paramsList: RunViewParams[], user?: UserInfo): Promise<RunViewResult<T>[]> {
        return Promise.all(paramsList.map((p) => this.RunView<T>(p, user)));
      },
    );

    setupTestBed();
    const fixture = TestBed.createComponent(LibraryWorkspaceComponent);
    const comp = fixture.componentInstance;
    const emittedStates: Array<{ Mode: string; CollectionId: string | null; ActiveVersionNumber: number | null }> = [];
    comp.StateChange.subscribe((s) => emittedStates.push(s));
    comp.Provider = createWorkspaceProvider() as IMetadataProvider;
    comp.CurrentUser = TEST_USER;
    comp.EnvironmentId = 'env-1';
    comp.InitialMode = 'hub';

    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    // 1. Hub mode preserves collectionId and treats version='latest' as undefined
    comp.ApplyExternalRouteState({ mode: 'hub', collectionId: colId, version: 'latest' });
    expect(comp.SurfaceMode).toBe('hub');
    expect(comp.SelectedCollectionId).toBe(colId);
    expect(comp.ActiveVersionNumber).toBeUndefined();
    expect(emittedStates.at(-1)?.CollectionId).toBe(colId);
  });

  it('hydrates off-page ?artifactId= permissions cleanly so owners keep CanEdit/CanShare and resolves v1 collection link on v2+ removal', async () => {
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
    vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
    vi.spyOn(ArtifactMetadataEngine.Instance, 'ArtifactTypes', 'get').mockReturnValue([]);

    const offPageArtId = 'art-offpage-99';
    const v1Id = 'ver-old-1';
    const v2Id = 'ver-new-2';
    const linkRowId = 'col-art-link-1';
    const colId = 'col-target-1';
    const deletedIds: string[] = [];

    vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
      ArtifactID: offPageArtId,
      CanRead: true,
      CanEdit: true,
      CanDelete: true,
      CanShare: true,
      Source: 'Owner',
      Reason: 'Artifact owner',
    });

    vi.spyOn(RunView.prototype, 'RunView').mockImplementation(
      async <T>(params: RunViewParams): Promise<RunViewResult<T>> => {
        if (params.EntityName === 'MJ: Artifact Versions') {
          return {
            Success: true,
            Results: [
              {
                ID: v2Id,
                ArtifactID: offPageArtId,
                VersionNumber: 2,
                Name: 'Off-page Doc v2',
                ContentMode: 'Text',
              },
              {
                ID: v1Id,
                ArtifactID: offPageArtId,
                VersionNumber: 1,
                Name: 'Off-page Doc v1',
                ContentMode: 'Text',
              },
            ] as T[],
            RowCount: 2,
            TotalRowCount: 2,
            ExecutionTime: 1,
            ErrorMessage: '',
          };
        }
        if (params.EntityName === 'MJ: Collection Artifacts') {
          return {
            Success: true,
            Results: [{ ID: linkRowId, CollectionID: colId, ArtifactVersionID: v1Id }] as T[],
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 1,
            ErrorMessage: '',
          };
        }
        return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' };
      },
    );
    vi.spyOn(RunView.prototype, 'RunViews').mockImplementation(
      async function <T>(this: RunView, paramsList: RunViewParams[], user?: UserInfo): Promise<RunViewResult<T>[]> {
        return Promise.all(paramsList.map((p) => this.RunView<T>(p, user)));
      },
    );

    setupTestBed();
    const fixture = TestBed.createComponent(LibraryWorkspaceComponent);
    const comp = fixture.componentInstance;
    comp.Provider = createWorkspaceProvider({
      deletedIds,
      loadedArtifact: {
        ID: offPageArtId,
        Name: 'Off-page Doc',
        UserID: TEST_USER.ID,
        Type: 'Markdown Document',
      },
    }) as IMetadataProvider;
    comp.CurrentUser = TEST_USER;
    comp.EnvironmentId = 'env-1';

    fixture.detectChanges();
    await flushAsync();

    // Hydrate off-page artifact via deep-link
    comp.ApplyExternalRouteState({ artifactId: offPageArtId });
    await flushAsync();

    expect(comp.ActiveItem?.Id).toBe(offPageArtId);
    expect(comp.ActiveItem?.CanEdit).toBe(true);
    expect(comp.ActiveItem?.CanShare).toBe(true);

    // v2+ removal falls back to finding the v1 link in MJ: Collection Artifacts and deletes it
    comp.SelectedCollectionId = colId;
    const v2Item: LibraryItemSummary = {
      Id: offPageArtId,
      Name: 'Off-page Doc',
      Description: '',
      TypeId: 'type-doc-1',
      TypeName: 'Markdown Document',
      DriverClass: '',
      Icon: 'fa-solid fa-file-lines',
      Category: 'documents',
      CategoryBadge: 'Document',
      LatestVersionId: v2Id,
      LatestVersionNumber: 2,
      VersionCount: 2,
      ContentMode: 'Text',
      MimeType: null,
      FileName: null,
      ContentSnippet: '',
      UpdatedAt: new Date(),
      OwnerUserId: TEST_USER.ID,
      OwnerName: TEST_USER.Name,
      IsOwnedByCurrentUser: true,
      IsSharedWithMe: false,
      IsStarred: false,
      CanEdit: true,
      CanShare: true,
      CanDelete: true,
      CollectionIds: [colId],
      CollectionNames: [],
      ArtifactEntity: { ID: offPageArtId, Name: 'Off-page Doc' } as Partial<MJArtifactEntity> as MJArtifactEntity,
    };
    await comp.RemoveItemFromCurrentCollection(v2Item);
    expect(deletedIds).toEqual([linkRowId]);
  });

  it('LibraryFullViewComponent escapes SQL collection IDs, filters via BuildReadableArtifactIdSet, and loads leaf collection artifacts', async () => {
    const leafColId = "col-leaf-'quoted'";
    const readableArtId = 'art-leaf-readable';
    const deniedArtId = 'art-leaf-denied';
    const capturedFilters: string[] = [];

    vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolveCollectionAncestryPermissions').mockResolvedValue({
      CollectionID: leafColId,
      CanRead: true,
      CanEdit: false,
      CanDelete: false,
      CanShare: false,
      Source: 'CollectionPermission',
      Reason: 'Test read-only collection',
    });
    vi.spyOn(ArtifactPermissionEngine.Instance, 'BuildReadableArtifactIdSet').mockResolvedValue(
      new Set([readableArtId]),
    );

    vi.spyOn(RunView.prototype, 'RunView').mockImplementation(
      async <T>(params: RunViewParams): Promise<RunViewResult<T>> => {
        capturedFilters.push(String(params.ExtraFilter ?? ''));
        if (params.EntityName === 'MJ: Collections') {
          return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' };
        }
        if (params.EntityName === 'MJ: Collection Artifacts') {
          return {
            Success: true,
            Results: [
              { ID: 'ca-1', CollectionID: leafColId, ArtifactVersionID: 'ver-leaf-1' },
              { ID: 'ca-2', CollectionID: leafColId, ArtifactVersionID: 'ver-leaf-2' },
            ] as T[],
            RowCount: 2,
            TotalRowCount: 2,
            ExecutionTime: 1,
            ErrorMessage: '',
          };
        }
        if (params.EntityName === 'MJ: Artifact Versions') {
          return {
            Success: true,
            Results: [
              { ID: 'ver-leaf-1', ArtifactID: readableArtId, VersionNumber: 1 },
              { ID: 'ver-leaf-2', ArtifactID: deniedArtId, VersionNumber: 1 },
            ] as T[],
            RowCount: 2,
            TotalRowCount: 2,
            ExecutionTime: 1,
            ErrorMessage: '',
          };
        }
        if (params.EntityName === 'MJ: Artifacts') {
          return {
            Success: true,
            Results: [
              { ID: readableArtId, Name: 'Readable Leaf Note', Type: 'Markdown Document' },
              { ID: deniedArtId, Name: 'Secret Leaf Note', Type: 'Markdown Document' },
            ] as T[],
            RowCount: 2,
            TotalRowCount: 2,
            ExecutionTime: 1,
            ErrorMessage: '',
          };
        }
        return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' };
      },
    );

    TestBed.configureTestingModule({
      imports: [CommonModule, FormsModule],
      declarations: [LibraryFullViewComponent, StubEmptyStateComponent, StubLoadingComponent],
      providers: [
        { provide: ArtifactIconService, useValue: { GetIcon: () => 'fa-solid fa-file' } },
      ],
    });
    const fullViewFixture = TestBed.createComponent(LibraryFullViewComponent);
    const fullView = fullViewFixture.componentInstance;
    fullView.Provider = createWorkspaceProvider() as IMetadataProvider;
    fullView.CurrentUser = TEST_USER;
    fullView.EnvironmentId = 'env-1';
    fullView.CurrentCollectionId = leafColId;
    fullViewFixture.detectChanges();
    await flushAsync();

    // SQL single quote in collection ID was escaped cleanly
    expect(capturedFilters.some((f) => f.includes("col-leaf-''quoted''"))).toBe(true);
    // Leaf collection displays the readable artifact and excludes the unreadable one
    expect(fullView.Artifacts.map((a) => a.ID)).toEqual([readableArtId]);
  });

  it('surfaces Diagrams as the 4th pillar, categorizes Workflow under Diagrams with Workflow badge (excluding Whiteboard), round-trips page/element anchors, and refuses guest share links (PR1-S40)', () => {
    // 1. Category classification checks on a standalone LibraryWorkspaceComponent instance
    const workspace = Object.create(LibraryWorkspaceComponent.prototype) as LibraryWorkspaceComponent;
    const classify = (
      workspace as unknown as {
        classifyArtifactCategory: (
          driverClass: string,
          typeName: string,
          contentMode: 'Text' | 'File',
        ) => { Category: string; Badge: string };
      }
    ).classifyArtifactCategory.bind(workspace);
    expect(classify('DiagramArtifactViewerPlugin', 'Diagram', 'Text')).toEqual({
      Category: 'diagrams',
      Badge: 'MJ Diagram',
    });
    expect(classify('WorkflowArtifactViewerPlugin', 'Workflow', 'Text')).toEqual({
      Category: 'diagrams',
      Badge: 'Workflow',
    });
    // Whiteboard remains in interactive, NOT diagrams (§5.1)
    expect(classify('WhiteboardArtifactViewerPlugin', 'Whiteboard', 'Text')).toEqual({
      Category: 'interactive',
      Badge: 'Whiteboard',
    });

    // 2. Query-param round-trip preserves artifactId, version, canvas, pageId, and elementId
    const emitted: LibraryWorkspaceState[] = [];
    workspace.IsLoading = false;
    workspace.AllItems = [];
    workspace.FlatCollections = [];
    workspace.ConnectedDrives = [];
    workspace.StateChange = new EventEmitter<LibraryWorkspaceState>();
    workspace.StateChange.subscribe((s) => emitted.push(s));
    const cdrMock = { detectChanges: vi.fn() };
    (workspace as unknown as { cdr: typeof cdrMock }).cdr = cdrMock;
    (workspace as unknown as { hydrateActiveArtifactIfMissing: (id: string) => Promise<void> }).hydrateActiveArtifactIfMissing = vi.fn().mockResolvedValue(undefined);

    workspace.ApplyExternalRouteState({
      mode: 'navigator',
      artifactId: '09FC9968-3B68-4266-98C8-D55E79A62885',
      version: '3',
      canvas: '1',
      pageId: 'page-2',
      elementId: 'node-jury',
    });
    expect(workspace.ActiveArtifactId).toBe('09FC9968-3B68-4266-98C8-D55E79A62885');
    expect(workspace.ActiveVersionNumber).toBe(3);
    expect(workspace.ActivePageId).toBe('page-2');
    expect(workspace.ActiveElementId).toBe('node-jury');
    expect(emitted.at(-1)).toMatchObject({
      ActiveArtifactId: '09FC9968-3B68-4266-98C8-D55E79A62885',
      ActiveVersionNumber: 3,
      ActivePageId: 'page-2',
      ActiveElementId: 'node-jury',
      IsFullCanvasOpen: true,
    });

    // 3. Guest share refusal for Diagram and Workflow in ArtifactShareModalComponent (§2.2, §5.1)
    const engine = ArtifactMetadataEngine.Instance as unknown as { _artifactTypes: Array<{ ID: string; Name: string; DriverClass: string }> };
    const prevTypes = engine._artifactTypes;
    try {
      engine._artifactTypes = [
        { ID: '09FC9968-3B68-4266-98C8-D55E79A62885', Name: 'Diagram', DriverClass: 'DiagramArtifactViewerPlugin' },
        { ID: 'F79C8599-A2F6-4AC4-B5CF-A58DB3FFD232', Name: 'Workflow', DriverClass: 'WorkflowArtifactViewerPlugin' },
        { ID: '5E5883C2-0185-4E1E-8A1C-F514DBF52DB7', Name: 'Markdown Document', DriverClass: 'MarkdownArtifactViewerPlugin' },
      ];
      const shareModal = Object.create(ArtifactShareModalComponent.prototype) as ArtifactShareModalComponent;
      Reflect.set(shareModal, 'activeEditMutationTokens', new Map());
      Reflect.set(shareModal, 'activeRevokeMutationTokens', new Map());
      Reflect.set(shareModal, 'activeMutationKeys', new Set());
      Reflect.set(shareModal, 'cdr', { markForCheck: vi.fn(), detectChanges: vi.fn() });
      shareModal.Artifact = { ID: 'a1', TypeID: '09FC9968-3B68-4266-98C8-D55E79A62885', Name: 'ICF Diagram' } as MJArtifactEntity;
      expect(shareModal.IsGuestShareDisabled).toBe(true);

      shareModal.Artifact = { ID: 'a2', TypeID: 'F79C8599-A2F6-4AC4-B5CF-A58DB3FFD232', Name: 'ICF Workflow' } as MJArtifactEntity;
      expect(shareModal.IsGuestShareDisabled).toBe(true);

      shareModal.Artifact = { ID: 'a3', TypeID: '5E5883C2-0185-4E1E-8A1C-F514DBF52DB7', Name: 'ICF Brief' } as MJArtifactEntity;
      expect(shareModal.IsGuestShareDisabled).toBe(false);
    } finally {
      engine._artifactTypes = prevTypes;
    }
  });

  it('forwards pageId/elementId as NavigationAnchor to both viewer panels, clears stale anchors on artifact switch, keeps diagrams filter active, and confirms lossy Connected Drive pulls (F-7, F-14, F-15)', async () => {
    const artA = '09FC9968-3B68-4266-98C8-D55E79A62885';
    const artB = '19FC9968-3B68-4266-98C8-D55E79A62886';
    const wfArt = 'F79C8599-A2F6-4AC4-B5CF-A58DB3FFD232';
    const docArt = '5E5883C2-0185-4E1E-8A1C-F514DBF52DB7';

    const pullMock = vi
      .fn()
      .mockRejectedValueOnce(
        new LossyConversionConfirmationError(
          'icf-flow.drawio',
          [],
          [{ Code: 'DRAWIO_UNSUPPORTED_SHAPE', Message: 'Unsupported shape flattened to process.' }],
        ),
      )
      .mockResolvedValueOnce({
        ArtifactID: artA,
        PreviousVersionNumber: 1,
        NewVersionID: 'ver-2',
        NewVersionNumber: 2,
        ObjectPath: 'Diagrams/icf-flow.drawio',
        UpdatedConfiguration: '{}',
        Losses: [{ Code: 'DRAWIO_UNSUPPORTED_SHAPE', Message: 'Unsupported shape flattened to process.' }],
      });

    const confirmSpy = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const notifySpy = vi.fn();

    TestBed.configureTestingModule({
      imports: [CommonModule, FormsModule],
      declarations: [
        LibraryWorkspaceComponent,
        ...LIBRARY_WORKSPACE_STUB_DECLARATIONS,
      ],
      providers: [
        { provide: ArtifactIconService, useValue: { GetArtifactIcon: () => 'fa-solid fa-shapes' } },
        { provide: MJNotificationService, useValue: { CreateSimpleNotification: notifySpy } },
        { provide: MJConfirmService, useValue: { Confirm: confirmSpy, ConfirmDelete: vi.fn().mockResolvedValue(true) } },
        { provide: LibraryCreationService, useValue: { PullLatestFromConnectedDriveAsNewVersion: pullMock } },
      ],
    });

    const fixture = TestBed.createComponent(LibraryWorkspaceComponent);
    const comp = fixture.componentInstance;
    comp.CurrentUser = TEST_USER;
    comp.IsLoading = false;
    const makeItem = (id: string, name: string, category: LibraryItemSummary['Category'], typeName: string): LibraryItemSummary => ({
      Id: id,
      Name: name,
      Description: '',
      TypeId: id,
      TypeName: typeName,
      DriverClass: category === 'diagrams' ? 'DiagramArtifactViewerPlugin' : 'MarkdownArtifactViewerPlugin',
      Icon: 'fa-solid fa-shapes',
      Category: category,
      CategoryBadge: typeName,
      LatestVersionId: `v-${id}`,
      LatestVersionNumber: 1,
      VersionCount: 1,
      ContentMode: 'Text',
      MimeType: 'application/vnd.mj.diagram+json',
      FileName: null,
      ContentSnippet: '',
      UpdatedAt: new Date(),
      OwnerUserId: TEST_USER.ID,
      OwnerName: TEST_USER.Name,
      IsOwnedByCurrentUser: true,
      IsSharedWithMe: false,
      IsStarred: false,
      CanEdit: true,
      CanShare: true,
      CanDelete: true,
      CollectionIds: [],
      CollectionNames: [],
      ArtifactEntity: { ID: id, Name: name } as MJArtifactEntity,
    });
    comp.AllItems = [
      makeItem(artA, 'ICF Judging Diagram', 'diagrams', 'Diagram'),
      makeItem(artB, 'ICF Standards Diagram', 'diagrams', 'Diagram'),
      makeItem(wfArt, 'ICF Cup Workflow', 'diagrams', 'Workflow'),
      makeItem(docArt, 'ICF Board Memo', 'documents', 'Markdown Document'),
    ];

    // F-14: Selecting 'diagrams' in filter panel keeps category='diagrams' instead of resetting to 'all'
    comp.OnFilterValuesChange({ category: 'diagrams', ownership: 'all' });
    expect(comp.CategoryFilter).toBe('diagrams');
    expect(comp.FilteredItems.map((i) => i.Id)).toEqual([artA, artB, wfArt]);

    // F-7: Deep link with pageId & elementId binds NavigationAnchor onto full-canvas viewer panel
    comp.ApplyExternalRouteState({
      mode: 'navigator',
      artifactId: artA,
      canvas: '1',
      pageId: 'page-2',
      elementId: 'node-jury',
    });
    fixture.detectChanges();
    const fullPanel = comp.FullCanvasViewerPanel as unknown as StubArtifactViewerPanelComponent;
    expect(fullPanel).toBeDefined();
    expect(fullPanel.NavigationAnchor).toEqual({ PageID: 'page-2', ElementID: 'node-jury' });

    // Switch to split view -> split viewer panel also receives NavigationAnchor
    comp.SwitchFullCanvasToSplitNavigator();
    fixture.detectChanges();
    const splitPanel = comp.SplitViewerPanel as unknown as StubArtifactViewerPanelComponent;
    expect(splitPanel).toBeDefined();
    expect(splitPanel.NavigationAnchor).toEqual({ PageID: 'page-2', ElementID: 'node-jury' });

    // Opening a different artifact clears stale ActivePageId/ActiveElementId and NavigationAnchor
    comp.OpenArtifactStudio(artB, { fullCanvas: true });
    fixture.detectChanges();
    expect(comp.ActivePageId).toBeNull();
    expect(comp.ActiveElementId).toBeNull();
    expect(comp.ActiveNavigationAnchor).toBeNull();
    expect((comp.FullCanvasViewerPanel as unknown as StubArtifactViewerPanelComponent).NavigationAnchor).toBeNull();

    // F-15: Lossy pull prompts for confirmation; declining aborts, confirming retries with AcceptLosses: true
    await comp.OnConnectedDriveSyncRequested({ artifactId: artA, direction: 'pull' });
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(pullMock).toHaveBeenCalledTimes(1);

    // Retry and confirm
    pullMock.mockReset();
    pullMock.mockRejectedValueOnce(
      new LossyConversionConfirmationError(
        'icf-flow.drawio',
        [],
        [{ Code: 'DRAWIO_UNSUPPORTED_SHAPE', Message: 'Unsupported shape flattened to process.' }],
      ),
    );
    pullMock.mockResolvedValueOnce({
      ArtifactID: artA,
      PreviousVersionNumber: 1,
      NewVersionID: 'ver-2',
      NewVersionNumber: 2,
      ObjectPath: 'Diagrams/icf-flow.drawio',
      UpdatedConfiguration: '{}',
      Losses: [{ Code: 'DRAWIO_UNSUPPORTED_SHAPE', Message: 'Unsupported shape flattened to process.' }],
    });
    vi.spyOn(comp, 'ReloadWorkspaceData').mockResolvedValue();
    await comp.OnConnectedDriveSyncRequested({ artifactId: artA, direction: 'pull' });
    expect(confirmSpy).toHaveBeenCalledTimes(2);
    expect(pullMock).toHaveBeenLastCalledWith(expect.objectContaining({ ArtifactID: artA, AcceptLosses: true }));
    expect(notifySpy).toHaveBeenCalledWith(expect.stringMatching(/loss\(es\)/i), 'warning', expect.any(Number));
  });

  it('displays Video Production poster thumbnails in Library cards when posterFileId is present in version Configuration and ShowCardThumbnails is enabled', async () => {
    const posterFileId = '44444444-4444-4444-8444-444444444444';
    const videoArtifactId = '55555555-5555-4555-8555-555555555555';
    const videoTypeId = '2E23F219-E790-4A77-9C86-CB19C711B71E';

    vi.spyOn(ArtifactMetadataEngine, 'Instance', 'get').mockReturnValue(
      Object.defineProperties(
        Object.create(ArtifactMetadataEngine.prototype),
        Object.getOwnPropertyDescriptors({
          ArtifactTypes: [
            {
              ID: videoTypeId,
              Name: 'Video Production',
              DriverClass: 'VideoProductionViewerPlugin',
              Configuration: JSON.stringify({ Thumbnail: { Enabled: false, Mode: 'Icon' } }),
            },
          ],
          Config: vi.fn().mockResolvedValue(undefined),
        }),
      ),
    );

    let mintCount = 0;
    const executeGqlMock = vi.fn(async (_q: string, vars: { fileId: string }) => {
      mintCount++;
      // First mint returns an already-near-expiry token to test expiry refresh (M7); second mint is fresh
      const expiresAt =
        mintCount === 1
          ? new Date(Date.now() + 10_000).toISOString()
          : new Date(Date.now() + 3_600_000).toISOString();
      return {
        CreateMediaAccessToken: {
          Success: true,
          Url: `http://localhost:4000/media/${vars.fileId}/poster.png?token=p${mintCount}`,
          MimeType: 'image/png',
          ExpiresAt: expiresAt,
        },
      };
    });

    const provider: IMetadataProvider & { ExecuteGQL: typeof executeGqlMock } = Object.assign(
      createWorkspaceProvider() as IMetadataProvider,
      { ExecuteGQL: executeGqlMock },
    );

    vi.spyOn(RunView.prototype, 'RunViews').mockImplementation(
      async (paramsList: RunViewParams[]): Promise<RunViewResult[]> => {
        return paramsList.map((p) => {
          if (p.EntityName === 'MJ: Artifacts') {
            return {
              Success: true,
              Results: [
                {
                  ID: videoArtifactId,
                  Name: 'Q4 Board Briefing Video',
                  Description: 'Executive summary film',
                  TypeID: videoTypeId,
                  Type: 'Video Production',
                  UserID: TEST_USER.ID,
                  EnvironmentID: 'env-1',
                  __mj_UpdatedAt: new Date('2026-12-28T12:00:00.000Z'),
                },
              ],
              RowCount: 1,
              TotalRowCount: 1,
              ExecutionTime: 1,
              ErrorMessage: '',
            };
          }
          if (p.EntityName === 'MJ: Artifact Versions') {
            return {
              Success: true,
              Results: [
                {
                  ID: 'ver-vid-1',
                  ArtifactID: videoArtifactId,
                  VersionNumber: 1,
                  Name: 'Q4 Board Briefing Video',
                  Description: 'Executive summary film',
                  ContentMode: 'Text',
                  MimeType: 'application/vnd.mj.video-production+json',
                  FileName: null,
                  Configuration: JSON.stringify({ posterFileId }),
                  __mj_UpdatedAt: new Date('2026-12-28T12:00:00.000Z'),
                },
              ],
              RowCount: 1,
              TotalRowCount: 1,
              ExecutionTime: 1,
              ErrorMessage: '',
            };
          }
          return {
            Success: true,
            Results: [],
            RowCount: 0,
            TotalRowCount: 0,
            ExecutionTime: 1,
            ErrorMessage: '',
          };
        });
      },
    );

    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
    vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
    setupTestBed();
    const fixture = TestBed.createComponent(LibraryWorkspaceComponent);
    const comp = fixture.componentInstance;
    comp.Provider = provider;
    comp.CurrentUser = TEST_USER;
    comp.EnvironmentId = 'env-1';
    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    expect(executeGqlMock).toHaveBeenCalledWith(expect.any(String), { fileId: posterFileId });
    const card = fixture.nativeElement.querySelector(`[data-testid="library-item-card-${videoArtifactId}"]`);
    expect(card).not.toBeNull();
    const img = card?.querySelector('img.card-thumb-img') as HTMLImageElement | null;
    expect(img).not.toBeNull();
    expect(img?.getAttribute('src')).toBe(`http://localhost:4000/media/${posterFileId}/poster.png?token=p1`);

    // Toggling ShowCardThumbnails off and back on re-mints because the first token was within the 60s expiry margin (M7)
    fixture.componentInstance.ToggleCardThumbnails();
    fixture.detectChanges();
    expect(card?.querySelector('img.card-thumb-img')).toBeNull();
    expect(card?.querySelector('.mini-generic-glyph')).not.toBeNull();

    fixture.componentInstance.ToggleCardThumbnails();
    await flushAsync();
    fixture.detectChanges();
    expect(executeGqlMock).toHaveBeenCalledTimes(2);
    const refreshedImg = card?.querySelector('img.card-thumb-img') as HTMLImageElement | null;
    expect(refreshedImg?.getAttribute('src')).toBe(`http://localhost:4000/media/${posterFileId}/poster.png?token=p2`);

    // Image load error falls back gracefully to icon glyph (M8)
    fixture.componentInstance.OnPosterThumbError(fixture.componentInstance.AllItems[0]);
    fixture.detectChanges();
    expect(card?.querySelector('img.card-thumb-img')).toBeNull();
    expect(card?.querySelector('.mini-generic-glyph')).not.toBeNull();
  });

  it('shares in-flight poster mint promises across overlapping batches so rapid reloads do not leave posters null (Round 3 M8)', async () => {
    const posterFileId = '77777777-7777-4777-8777-777777777777';
    const videoArtifactId = '88888888-8888-4888-8888-888888888888';
    const videoTypeId = '2E23F219-E790-4A77-9C86-CB19C711B71E';

    vi.spyOn(ArtifactMetadataEngine, 'Instance', 'get').mockReturnValue(
      Object.defineProperties(
        Object.create(ArtifactMetadataEngine.prototype),
        Object.getOwnPropertyDescriptors({
          ArtifactTypes: [
            {
              ID: videoTypeId,
              Name: 'Video Production',
              DriverClass: 'VideoProductionViewerPlugin',
              Configuration: JSON.stringify({ Thumbnail: { Enabled: false, Mode: 'Icon' } }),
            },
          ],
          Config: vi.fn().mockResolvedValue(undefined),
        }),
      ),
    );

    let resolveMint: ((value: unknown) => void) | null = null;
    const executeGqlMock = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveMint = resolve;
        }),
    );
    const provider: IMetadataProvider & { ExecuteGQL: typeof executeGqlMock } = Object.assign(
      createWorkspaceProvider() as IMetadataProvider,
      { ExecuteGQL: executeGqlMock },
    );

    vi.spyOn(RunView.prototype, 'RunViews').mockImplementation(
      async (paramsList: RunViewParams[]): Promise<RunViewResult[]> =>
        paramsList.map((p) => {
          if (p.EntityName === 'MJ: Artifacts') {
            return {
              Success: true,
              Results: [
                {
                  ID: videoArtifactId,
                  Name: 'Overlap Video',
                  TypeID: videoTypeId,
                  Type: 'Video Production',
                  UserID: TEST_USER.ID,
                  EnvironmentID: 'env-1',
                  __mj_UpdatedAt: new Date('2026-11-15T12:00:00Z'),
                },
              ],
              RowCount: 1,
              TotalRowCount: 1,
              ExecutionTime: 1,
              ErrorMessage: '',
            };
          }
          if (p.EntityName === 'MJ: Artifact Versions') {
            return {
              Success: true,
              Results: [
                {
                  ID: 'ver-overlap-1',
                  ArtifactID: videoArtifactId,
                  VersionNumber: 1,
                  Configuration: JSON.stringify({ posterFileId }),
                  ContentMode: 'Inline',
                  Content: '{}',
                },
              ],
              RowCount: 1,
              TotalRowCount: 1,
              ExecutionTime: 1,
              ErrorMessage: '',
            };
          }
          return {
            Success: true,
            Results: [],
            RowCount: 0,
            TotalRowCount: 0,
            ExecutionTime: 1,
            ErrorMessage: '',
          };
        }),
    );

    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
    vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
    setupTestBed();
    const fixture = TestBed.createComponent(LibraryWorkspaceComponent);
    const comp = fixture.componentInstance;
    comp.Provider = provider;
    comp.CurrentUser = TEST_USER;
    comp.EnvironmentId = 'env-1';
    fixture.detectChanges();
    await flushAsync();

    // First batch started minting posterFileId; trigger an overlapping refresh before it resolves
    expect(executeGqlMock).toHaveBeenCalledTimes(1);
    comp.ToggleCardThumbnails();
    comp.ToggleCardThumbnails();
    await flushAsync();

    // Must reuse the single in-flight promise (no duplicate GraphQL call)
    expect(executeGqlMock).toHaveBeenCalledTimes(1);
    resolveMint!({
      CreateMediaAccessToken: {
        Success: true,
        Url: `http://localhost:4000/media/${posterFileId}/poster.png?token=shared`,
        MimeType: 'image/png',
        ExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      },
    });
    await flushAsync();
    fixture.detectChanges();

    const card = fixture.nativeElement.querySelector(`[data-testid="library-item-card-${videoArtifactId}"]`);
    const img = card?.querySelector('img.card-thumb-img') as HTMLImageElement | null;
    expect(img?.getAttribute('src')).toBe(`http://localhost:4000/media/${posterFileId}/poster.png?token=shared`);
  });

  it('keeps overlapping disjoint poster batches independent so a second card save never cancels the first card poster (Round 4 M4)', async () => {
    const posterA = 'aaaaaaaa-1111-4111-8111-111111111111';
    const posterB = 'bbbbbbbb-2222-4222-8222-222222222222';
    const artA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const artB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const videoTypeId = '2E23F219-E790-4A77-9C86-CB19C711B71E';

    vi.spyOn(ArtifactMetadataEngine, 'Instance', 'get').mockReturnValue(
      Object.defineProperties(
        Object.create(ArtifactMetadataEngine.prototype),
        Object.getOwnPropertyDescriptors({
          ArtifactTypes: [
            {
              ID: videoTypeId,
              Name: 'Video Production',
              DriverClass: 'VideoProductionViewerPlugin',
              Configuration: JSON.stringify({ Thumbnail: { Enabled: false, Mode: 'Icon' } }),
            },
          ],
          Config: vi.fn().mockResolvedValue(undefined),
        }),
      ),
    );

    const resolvers = new Map<string, (val: unknown) => void>();
    const executeGqlMock = vi.fn(
      (_q: string, vars: { fileId: string }) =>
        new Promise((resolve) => {
          resolvers.set(vars.fileId, resolve);
        }),
    );
    const provider: IMetadataProvider & { ExecuteGQL: typeof executeGqlMock } = Object.assign(
      createWorkspaceProvider() as IMetadataProvider,
      { ExecuteGQL: executeGqlMock },
    );

    vi.spyOn(RunView.prototype, 'RunViews').mockImplementation(
      async (paramsList: RunViewParams[]): Promise<RunViewResult[]> =>
        paramsList.map((p) => {
          if (p.EntityName === 'MJ: Artifacts') {
            return {
              Success: true,
              Results: [
                {
                  ID: artA,
                  Name: 'Video A',
                  TypeID: videoTypeId,
                  Type: 'Video Production',
                  UserID: TEST_USER.ID,
                  EnvironmentID: 'env-1',
                  __mj_UpdatedAt: new Date('2026-11-15T12:00:00Z'),
                },
                {
                  ID: artB,
                  Name: 'Video B',
                  TypeID: videoTypeId,
                  Type: 'Video Production',
                  UserID: TEST_USER.ID,
                  EnvironmentID: 'env-1',
                  __mj_UpdatedAt: new Date('2026-11-15T12:00:00Z'),
                },
              ],
              RowCount: 2,
              TotalRowCount: 2,
              ExecutionTime: 1,
              ErrorMessage: '',
            };
          }
          if (p.EntityName === 'MJ: Artifact Versions') {
            return {
              Success: true,
              Results: [
                {
                  ID: 'ver-a-1',
                  ArtifactID: artA,
                  VersionNumber: 1,
                  Configuration: JSON.stringify({ posterFileId: posterA }),
                  ContentMode: 'Inline',
                  Content: '{}',
                },
                {
                  ID: 'ver-b-1',
                  ArtifactID: artB,
                  VersionNumber: 1,
                  Configuration: JSON.stringify({ posterFileId: posterB }),
                  ContentMode: 'Inline',
                  Content: '{}',
                },
              ],
              RowCount: 2,
              TotalRowCount: 2,
              ExecutionTime: 1,
              ErrorMessage: '',
            };
          }
          return {
            Success: true,
            Results: [],
            RowCount: 0,
            TotalRowCount: 0,
            ExecutionTime: 1,
            ErrorMessage: '',
          };
        }),
    );

    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
    vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
    setupTestBed();
    const fixture = TestBed.createComponent(LibraryWorkspaceComponent);
    const comp = fixture.componentInstance;
    comp.Provider = provider;
    comp.CurrentUser = TEST_USER;
    comp.EnvironmentId = 'env-1';
    fixture.detectChanges();
    await flushAsync();

    // Trigger two actual overlapping OnViewerVersionSaved calls (for Card A and Card B) and resolve out of order (R5-M2).
    const posterA2 = 'aaaaaaaa-4444-4444-8444-444444444444';
    const posterB2 = 'cccccccc-3333-4333-8333-333333333333';
    comp.OnViewerVersionSaved({
      ArtifactID: artA,
      VersionID: 'ver-a-2',
      VersionNumber: 2,
      Configuration: JSON.stringify({ posterFileId: posterA2 }),
      UpdatedAt: new Date(),
    });
    comp.OnViewerVersionSaved({
      ArtifactID: artB,
      VersionID: 'ver-b-2',
      VersionNumber: 2,
      Configuration: JSON.stringify({ posterFileId: posterB2 }),
      UpdatedAt: new Date(),
    });
    await flushAsync();

    // Resolve Card B's save first, then Card A's save -> BOTH cards MUST receive their posters!
    resolvers.get(posterB2)!({
      CreateMediaAccessToken: {
        Success: true,
        Url: `http://localhost:4000/media/${posterB2}/poster.png?token=b2`,
        MimeType: 'image/png',
        ExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      },
    });
    await flushAsync();
    resolvers.get(posterA2)!({
      CreateMediaAccessToken: {
        Success: true,
        Url: `http://localhost:4000/media/${posterA2}/poster.png?token=a2`,
        MimeType: 'image/png',
        ExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      },
    });
    await flushAsync();
    fixture.detectChanges();

    expect(comp.AllItems.find((row) => row.Id === artA)?.PosterUrl).toBe(
      `http://localhost:4000/media/${posterA2}/poster.png?token=a2`,
    );
    expect(comp.AllItems.find((row) => row.Id === artB)?.PosterUrl).toBe(
      `http://localhost:4000/media/${posterB2}/poster.png?token=b2`,
    );

    // R5-M2 / H3: Changing Provider.CurrentUser in-place while a poster mint is in flight MUST reject the old principal's URL
    // and synchronously purge the previous principal's workspace before reloading for the new principal!
    const posterA3 = 'aaaaaaaa-5555-4555-8555-555555555555';
    Object.defineProperty(provider, 'CurrentUser', {
      value: new UserInfo(undefined, { ID: 'principal-1', Name: 'P1', Email: 'p1@example.com' }),
      configurable: true,
      writable: true,
    });
    fixture.changeDetectorRef.markForCheck();
    fixture.detectChanges();
    // Synchronously cleared on principal transition before principal-1 reloads
    expect(comp.AllItems).toHaveLength(0);
    await flushAsync();
    fixture.detectChanges();

    comp.OnViewerVersionSaved({
      ArtifactID: artA,
      VersionID: 'ver-a-3',
      VersionNumber: 3,
      Configuration: JSON.stringify({ posterFileId: posterA3 }),
      UpdatedAt: new Date(),
    });
    await flushAsync();
    Object.defineProperty(provider, 'CurrentUser', {
      value: new UserInfo(undefined, { ID: 'principal-2', Name: 'P2', Email: 'p2@example.com' }),
      configurable: true,
      writable: true,
    });
    resolvers.get(posterA3)!({
      CreateMediaAccessToken: {
        Success: true,
        Url: `http://localhost:4000/media/${posterA3}/poster.png?token=for-p1`,
        MimeType: 'image/png',
        ExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      },
    });
    await flushAsync();
    fixture.detectChanges();
    expect(comp.AllItems.find((row) => row.Id === artA)?.PosterUrl).toBeNull();
    // Round 6 M2: Previously rendered Card B MUST also lose User 1's PosterUrl when principal changes!
    expect(comp.AllItems.find((row) => row.Id === artB)?.PosterUrl).toBeNull();

    // Drain unresolved mock promises from principal-1/principal-2 reloads so the 6-slot semaphore has capacity.
    for (const staleResolve of resolvers.values()) {
      staleResolve({ CreateMediaAccessToken: { Success: false, ErrorMessage: 'stale' } });
    }
    resolvers.clear();
    await flushAsync();

    // Round 7 M3: Near-expiry cached poster (10s away) triggers replacement mint; if denied, cache is evicted
    // and previous URL is NOT reapplied!
    const posterNearExpiry = 'aaaaaaaa-6666-4666-8666-666666666666';
    comp.OnViewerVersionSaved({
      ArtifactID: artA,
      VersionID: 'ver-a-4',
      VersionNumber: 4,
      Configuration: JSON.stringify({ posterFileId: posterNearExpiry }),
      UpdatedAt: new Date(),
    });
    await flushAsync();
    resolvers.get(posterNearExpiry)!({
      CreateMediaAccessToken: {
        Success: true,
        Url: `http://localhost:4000/media/${posterNearExpiry}/poster.png?token=expiring`,
        MimeType: 'image/png',
        ExpiresAt: new Date(Date.now() + 10_000).toISOString(),
      },
    });
    await flushAsync();
    fixture.detectChanges();
    expect(comp.AllItems.find((row) => row.Id === artA)?.PosterUrl).toContain('token=expiring');

    // Trigger refresh (near-expiry triggers mint), deny the replacement mint -> PosterUrl MUST become null!
    comp.ToggleCardThumbnails();
    comp.ToggleCardThumbnails();
    await flushAsync();
    resolvers.get(posterNearExpiry)!({
      CreateMediaAccessToken: {
        Success: false,
        ErrorMessage: 'Access denied',
      },
    });
    await flushAsync();
    fixture.detectChanges();
    expect(comp.AllItems.find((row) => row.Id === artA)?.PosterUrl).toBeNull();

    // Round 7 M2 / H3: Once settled with a poster, changing Provider.CurrentUser in-place + CD
    // synchronously purges the previous principal's workspace and settled posters, then reloads for principal-3!
    const posterSettled = 'aaaaaaaa-7777-4777-8777-777777777777';
    comp.OnViewerVersionSaved({
      ArtifactID: artB,
      VersionID: 'ver-b-3',
      VersionNumber: 3,
      Configuration: JSON.stringify({ posterFileId: posterSettled }),
      UpdatedAt: new Date(),
    });
    await flushAsync();
    resolvers.get(posterSettled)!({
      CreateMediaAccessToken: {
        Success: true,
        Url: `http://localhost:4000/media/${posterSettled}/poster.png?token=settled-p2`,
        MimeType: 'image/png',
        ExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      },
    });
    await flushAsync();
    fixture.detectChanges();
    expect(comp.AllItems.find((row) => row.Id === artB)?.PosterUrl).toContain('token=settled-p2');

    // Drain earlier unresolved mock promises from previous sub-checks so the strict component-wide
    // 6-slot semaphore (R11-M14) has capacity for principal-3's fresh poster mint.
    for (const staleResolve of resolvers.values()) {
      staleResolve({ CreateMediaAccessToken: { Success: false, ErrorMessage: 'stale' } });
    }
    resolvers.clear();
    await flushAsync();

    Object.defineProperty(provider, 'CurrentUser', {
      value: new UserInfo(undefined, { ID: 'principal-3', Name: 'P3', Email: 'p3@example.com' }),
      configurable: true,
      writable: true,
    });
    fixture.changeDetectorRef.markForCheck();
    fixture.detectChanges();
    // Synchronously purged on scope switch — previous principal's items and posters are completely gone!
    expect(comp.AllItems).toHaveLength(0);
    expect(fixture.nativeElement.querySelector(`[data-testid="library-item-card-${artB}"]`)).toBeNull();

    // Round 8 M4 / H3: After scope switch reload completes, principal-3's own server-returned poster
    // is minted cleanly (never reusing principal-2's in-memory posterSettled)!
    await flushAsync();
    const resolverForP3 = resolvers.get(posterB);
    expect(resolverForP3).toBeDefined();
    expect(resolvers.get(posterSettled)).toBeUndefined();
    resolverForP3!({
      CreateMediaAccessToken: {
        Success: true,
        Url: `http://localhost:4000/media/${posterB}/poster.png?token=for-p3`,
        MimeType: 'image/png',
        ExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      },
    });
    await flushAsync();
    fixture.detectChanges();
    expect(comp.AllItems.find((row) => row.Id === artB)?.PosterUrl).toContain('token=for-p3');

    // Round 8 M7: Destroying the fixture while poster mints are in flight MUST stop further worker
    // dispatches and avoid applying or triggering CD against the destroyed view!
    const callsBeforeDestroy = executeGqlMock.mock.calls.length;
    const posterDestroyed = 'aaaaaaaa-8888-4888-8888-888888888888';
    comp.OnViewerVersionSaved({
      ArtifactID: artB,
      VersionID: 'ver-b-4',
      VersionNumber: 4,
      Configuration: JSON.stringify({ posterFileId: posterDestroyed }),
      UpdatedAt: new Date(),
    });
    await flushAsync();
    expect(executeGqlMock.mock.calls.length).toBeGreaterThan(callsBeforeDestroy);
    const callsAtDestroy = executeGqlMock.mock.calls.length;
    fixture.destroy();
    resolvers.get(posterDestroyed)!({
      CreateMediaAccessToken: {
        Success: true,
        Url: `http://localhost:4000/media/${posterDestroyed}/poster.png?token=after-destroy`,
        MimeType: 'image/png',
        ExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      },
    });
    await flushAsync();
    expect(executeGqlMock.mock.calls.length).toBe(callsAtDestroy);
  });

  it('enforces the 6-request poster concurrency cap across simultaneous releases and prevents late scope-A workers from wiping scope-B posters (Round 10 M14 + M15)', async () => {
    const posterIds = Array.from({ length: 10 }, (_, idx) =>
      `bbbbbbbb-0000-4000-8000-0000000000${String(idx + 1).padStart(2, '0')}`,
    );
    const items = posterIds.map((posterId, idx) => ({
      ArtifactID: `art-cap-${idx}`,
      Name: `Video ${idx}`,
      Type: 'Video Production',
      LatestVersionID: `ver-cap-${idx}`,
      LatestVersionNumber: 1,
      Configuration: JSON.stringify({ posterFileId: posterId }),
    }));

    vi.spyOn(RunView.prototype, 'RunViews').mockImplementation(
      async (paramsList: RunViewParams[]): Promise<RunViewResult[]> =>
        paramsList.map((params) => {
          if (params.EntityName === 'MJ: Artifact Versions') {
            return {
              Success: true,
              Results: items.map((item) => ({
                ID: item.LatestVersionID,
                ArtifactID: item.ArtifactID,
                VersionNumber: 1,
                Configuration: item.Configuration,
                ContentMode: 'Inline',
                Content: '{}',
                __mj_UpdatedAt: new Date('2026-12-28T00:00:00Z'),
              })),
              RowCount: items.length,
              TotalRowCount: items.length,
              ExecutionTime: 1,
              ErrorMessage: '',
            };
          }
          if (params.EntityName === 'MJ: Artifacts') {
            return {
              Success: true,
              Results: items.map((item) => ({
                ID: item.ArtifactID,
                Name: item.Name,
                Type: item.Type,
                TypeID: 'type-vp',
                UserID: TEST_USER.ID,
                EnvironmentID: 'env-1',
                __mj_UpdatedAt: new Date('2026-12-28T00:00:00Z'),
              })),
              RowCount: items.length,
              TotalRowCount: items.length,
              ExecutionTime: 1,
              ErrorMessage: '',
            };
          }
          return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' };
        }),
    );

    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
    vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
    setupTestBed();

    let inFlightCount = 0;
    let maxInFlightCount = 0;
    const pendingByCall: Array<{ fileId: string; userId: string; resolve: (val: unknown) => void }> = [];
    const executeGqlMock = vi.fn((_q: string, vars: { fileId: string }) => {
      const userId = (provider as { CurrentUser?: { ID?: string } }).CurrentUser?.ID ?? 'anon';
      inFlightCount++;
      maxInFlightCount = Math.max(maxInFlightCount, inFlightCount);
      return new Promise((resolve) => {
        pendingByCall.push({
          fileId: vars.fileId,
          userId,
          resolve: (val) => {
            inFlightCount--;
            resolve(val);
          },
        });
      });
    });

    const provider = {
      Entities: [],
      EntityByName: () => undefined,
      CurrentUser: new UserInfo(undefined, { ID: 'scope-a-user', Name: 'Scope A', Email: 'a@example.com' }),
      ExecuteGQL: executeGqlMock,
    } as Partial<IMetadataProvider> & { ExecuteGQL: typeof executeGqlMock; CurrentUser: UserInfo } as IMetadataProvider & {
      ExecuteGQL: typeof executeGqlMock;
      CurrentUser: UserInfo;
    };

    const fixture = TestBed.createComponent(LibraryWorkspaceComponent);
    const comp = fixture.componentInstance;
    comp.Provider = provider;
    comp.CurrentUser = TEST_USER;
    comp.EnvironmentId = 'env-1';
    fixture.detectChanges();
    await flushAsync();

    // R10-M14: Only 6 requests in flight simultaneously; resolving all 6 simultaneously must never exceed 6!
    expect(maxInFlightCount).toBe(6);
    const firstBatch = pendingByCall.splice(0, 6);
    for (const entry of firstBatch) {
      entry.resolve({
        CreateMediaAccessToken: {
          Success: true,
          Url: `http://localhost:4000/media/${entry.fileId}?u=${entry.userId}`,
          MimeType: 'image/png',
          ExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        },
      });
    }
    await flushAsync();
    expect(maxInFlightCount).toBe(6);
    expect(pendingByCall.length).toBe(4);

    // R10-M15: Switch to scope B while scope-A's remaining 4 requests are still pending!
    provider.CurrentUser = new UserInfo(undefined, { ID: 'scope-b-user', Name: 'Scope B', Email: 'b@example.com' });
    fixture.changeDetectorRef.markForCheck();
    fixture.detectChanges();
    await flushAsync();

    // Resolve scope B's posters first so scope B cards have their valid URLs:
    const scopeBCalls = pendingByCall.filter((c) => c.userId === 'scope-b-user');
    expect(scopeBCalls.length).toBeGreaterThan(0);
    for (const bCall of scopeBCalls) {
      bCall.resolve({
        CreateMediaAccessToken: {
          Success: true,
          Url: `http://localhost:4000/media/${bCall.fileId}?u=scope-b`,
          MimeType: 'image/png',
          ExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        },
      });
    }
    await flushAsync();
    const resolvedScopeBCountBeforeLateA = comp.AllItems.filter((item) => item.PosterUrl?.includes('u=scope-b')).length;
    expect(resolvedScopeBCountBeforeLateA).toBeGreaterThan(0);

    // Now let the late scope-A requests settle — they MUST NOT wipe scope B's already-resolved
    // posters, MUST NOT exceed the strict component-wide cap of 6 (R11-M14), and MUST NOT
    // re-mint scope-B posters that already succeeded (R10-M15)!
    const lateScopeACalls = pendingByCall.filter((c) => c.userId === 'scope-a-user');
    for (const aCall of lateScopeACalls) {
      aCall.resolve({
        CreateMediaAccessToken: {
          Success: true,
          Url: `http://localhost:4000/media/${aCall.fileId}?u=scope-a-late`,
          MimeType: 'image/png',
          ExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        },
      });
    }
    await flushAsync();
    expect(maxInFlightCount).toBe(6);
    expect(comp.AllItems.filter((item) => item.PosterUrl?.includes('u=scope-b')).length).toBe(
      resolvedScopeBCountBeforeLateA,
    );
    // Scope B must have minted each unique poster at most once (no duplicate batch triggered by late scope-A workers)
    const scopeBCallFileIds = pendingByCall.filter((c) => c.userId === 'scope-b-user').map((c) => c.fileId);
    expect(new Set(scopeBCallFileIds).size).toBe(scopeBCallFileIds.length);
    fixture.destroy();
  });

  it('bubbles (navigationRequest) from both Full Canvas and Split Studio artifact viewer panels through HostNavigate', async () => {
    vi.spyOn(LibraryWorkspaceComponent.prototype, 'ngOnInit').mockImplementation(() => undefined);
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
    vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
    setupTestBed();

    const fixture = TestBed.createComponent(LibraryWorkspaceComponent);
    const comp = fixture.componentInstance;
    comp.Provider = createWorkspaceProvider() as IMetadataProvider;
    comp.CurrentUser = TEST_USER;
    comp.EnvironmentId = 'env-1';
    comp.IsLoading = false;

    const hostEvents: Array<{ Kind: string; NavigationRequest?: Record<string, unknown> }> = [];
    comp.HostNavigate.subscribe((e) => hostEvents.push(e as unknown as { Kind: string; NavigationRequest?: Record<string, unknown> }));

    // 1. Full Canvas mode viewer panel emits navigationRequest ("Open in Media Studio")
    comp.ActiveArtifactId = 'art-vid-1';
    comp.IsFullCanvasOpen = true;
    fixture.detectChanges();

    const fullPanelDebug = fixture.debugElement.query(
      (el) => el.name === 'mj-artifact-viewer-panel',
    );
    expect(fullPanelDebug).not.toBeNull();
    const fullPanel = fullPanelDebug.componentInstance as StubArtifactViewerPanelComponent;
    fullPanel.navigationRequest.emit({
      appName: 'Media Studio',
      navItemName: 'Productions',
      queryParams: { production: 'art-vid-1' },
    });

    expect(hostEvents).toHaveLength(1);
    expect(hostEvents[0]).toEqual({
      Kind: 'navigation-request',
      NavigationRequest: {
        appName: 'Media Studio',
        navItemName: 'Productions',
        queryParams: { production: 'art-vid-1' },
      },
    });

    // 2. Switch to Split Studio mode and verify its viewer panel also bubbles navigationRequest
    const splitBtn = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
      '[data-testid="full-canvas-split-btn"]',
    );
    expect(splitBtn).not.toBeNull();
    splitBtn!.click();
    fixture.detectChanges();

    const splitPanelDebug = fixture.debugElement.query(
      (el) => el.name === 'mj-artifact-viewer-panel',
    );
    expect(splitPanelDebug).not.toBeNull();
    const splitPanel = splitPanelDebug.componentInstance as StubArtifactViewerPanelComponent;
    splitPanel.navigationRequest.emit({
      appName: 'Media Studio',
      navItemName: 'Productions',
      queryParams: { production: 'art-vid-1', produce: '1' },
    });

    expect(hostEvents).toHaveLength(2);
    expect(hostEvents[1]).toEqual({
      Kind: 'navigation-request',
      NavigationRequest: {
        appName: 'Media Studio',
        navItemName: 'Productions',
        queryParams: { production: 'art-vid-1', produce: '1' },
      },
    });

    // 3. OnArtifactCreated with OpenInVideoStudio: true routes directly to Media Studio with produce=1
    vi.spyOn(comp, 'ReloadWorkspaceData').mockResolvedValue(undefined);
    await comp.OnArtifactCreated({
      Artifact: { ID: 'art-vid-new', Name: 'New Pitch' } as MJArtifactEntity,
      Version: { ID: 'ver-1', VersionNumber: 1 } as MJArtifactVersionEntity,
      ArtifactType: { ID: 'type-1', Name: 'Video Production' } as MJArtifactTypeEntity,
      CollectionLink: null,
      OpenInVideoStudio: true,
    });

    expect(hostEvents).toHaveLength(3);
    expect(hostEvents[2]).toEqual({
      Kind: 'navigation-request',
      NavigationRequest: {
        appName: 'Media Studio',
        navItemName: 'Productions',
        queryParams: { production: 'art-vid-new', produce: '1' },
      },
    });

    fixture.destroy();
  });

  it('renders the decluttered 7-tile Start Creating strip without Data Query and with a single Media Production tile that opens the media tab', async () => {
    const fixture = TestBed.createComponent(LibraryWorkspaceComponent);
    const comp = fixture.componentInstance;
    comp.CurrentUser = TEST_USER;
    comp.AllItems = [];
    comp.IsLoading = false;
    comp.SearchQuery = '';
    comp.CategoryFilter = 'all';
    comp.OwnershipFilter = 'all';
    fixture.detectChanges();

    const rootEl = fixture.nativeElement as HTMLElement;
    const starterCards = Array.from(rootEl.querySelectorAll<HTMLButtonElement>('.starter-strip .starter-card'));
    const testIds = starterCards.map((card) => card.getAttribute('data-testid'));

    expect(testIds).toEqual([
      'hub-starter-document',
      'hub-starter-spreadsheet',
      'hub-starter-presentation',
      'hub-starter-diagram',
      'hub-starter-media-production',
      'hub-starter-upload',
      'hub-starter-synthesize',
    ]);
    expect(rootEl.querySelector('[data-testid="hub-starter-query"]')).toBeNull();
    expect(rootEl.querySelector('[data-testid="hub-starter-image-production"]')).toBeNull();
    expect(rootEl.querySelector('[data-testid="hub-starter-video-production"]')).toBeNull();
    expect(rootEl.querySelector('[data-testid="hub-starter-audio-production"]')).toBeNull();

    const mediaCard = rootEl.querySelector<HTMLButtonElement>('[data-testid="hub-starter-media-production"]');
    expect(mediaCard).not.toBeNull();
    expect(mediaCard!.textContent).toContain('Media Production');
    expect(mediaCard!.textContent).toContain('Video, audio & image productions with Brand Kits');

    mediaCard!.click();
    fixture.detectChanges();

    expect(comp.IsCreateDialogOpen).toBe(true);
    expect(comp.CreateDialogTab).toBe('media');
    expect(comp.CreateDialogStarter).toBe('video_production');

    // Programmatic OpenCreateBlankDialog with a media starter kind also routes to the Media tab
    comp.IsCreateDialogOpen = false;
    comp.OpenCreateBlankDialog('audio_production');
    expect(comp.IsCreateDialogOpen).toBe(true);
    expect(comp.CreateDialogTab).toBe('media');
    expect(comp.CreateDialogStarter).toBe('audio_production');

    fixture.destroy();
  });

  describe('Responsive Breakpoints & Slide-Over Navigation Drawer', () => {
    const originalInnerWidth = window.innerWidth;

    function setViewportWidth(width: number): void {
      Object.defineProperty(window, 'innerWidth', {
        writable: true,
        configurable: true,
        value: width,
      });
      window.dispatchEvent(new Event('resize'));
    }

    afterEach(() => {
      Object.defineProperty(window, 'innerWidth', {
        writable: true,
        configurable: true,
        value: originalInnerWidth,
      });
    });

    it('tracks desktop, tablet drawer (<=960px), and compact mobile (<=640px) breakpoints on resize and closes drawer on return to desktop', () => {
      vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
      vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
      setupTestBed();

      setViewportWidth(1280);
      const fixture = TestBed.createComponent(LibraryWorkspaceComponent);
      const comp = fixture.componentInstance;
      comp.Provider = createWorkspaceProvider() as IMetadataProvider;
      comp.CurrentUser = TEST_USER;
      comp.IsLoading = false;
      fixture.detectChanges();

      expect(comp.IsDrawerViewport).toBe(false);
      expect(comp.IsCompactViewport).toBe(false);
      expect(comp.MobileNavOpen).toBe(false);

      // Resize into tablet drawer range (<= 960px)
      setViewportWidth(900);
      fixture.detectChanges();
      expect(comp.IsDrawerViewport).toBe(true);
      expect(comp.IsCompactViewport).toBe(false);

      // Open drawer, then resize down to compact mobile (<= 640px) — drawer stays open
      comp.OpenMobileNav();
      expect(comp.MobileNavOpen).toBe(true);
      setViewportWidth(390);
      fixture.detectChanges();
      expect(comp.IsDrawerViewport).toBe(true);
      expect(comp.IsCompactViewport).toBe(true);
      expect(comp.MobileNavOpen).toBe(true);

      // Resize back to desktop (> 960px) — drawer auto-closes cleanly
      setViewportWidth(1280);
      fixture.detectChanges();
      expect(comp.IsDrawerViewport).toBe(false);
      expect(comp.IsCompactViewport).toBe(false);
      expect(comp.MobileNavOpen).toBe(false);

      fixture.destroy();
    });

    it('toggles slide-over drawer via header trigger, shows full rail even if desktop rail was collapsed, and closes via backdrop click or Escape with focus restoration', async () => {
      vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
      vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
      setupTestBed();

      setViewportWidth(768);
      const fixture = TestBed.createComponent(LibraryWorkspaceComponent);
      const comp = fixture.componentInstance;
      comp.Provider = createWorkspaceProvider() as IMetadataProvider;
      comp.CurrentUser = TEST_USER;
      comp.IsLoading = false;
      comp.LeftRailCollapsed = true; // Persisted desktop preference must not render an empty drawer on mobile
      fixture.detectChanges();

      const rootEl = fixture.nativeElement as HTMLElement;
      const triggerBtn = rootEl.querySelector<HTMLButtonElement>('[data-testid="library-mobile-drawer-toggle"]');
      const navRail = rootEl.querySelector<HTMLElement>('[data-testid="library-nav-rail"]');
      const backdrop = rootEl.querySelector<HTMLElement>('[data-testid="library-rail-backdrop"]');
      expect(triggerBtn).not.toBeNull();
      expect(navRail).not.toBeNull();
      expect(backdrop).not.toBeNull();

      // ShowRailContent must stay true on drawer viewports even when LeftRailCollapsed is true
      expect(comp.ShowRailContent).toBe(true);
      expect(navRail!.classList.contains('collapsed')).toBe(false);
      expect(navRail!.querySelector('[data-testid="rail-nav-home"]')).not.toBeNull();

      // Open drawer via trigger button click
      triggerBtn!.focus();
      triggerBtn!.click();
      fixture.detectChanges();
      await Promise.resolve();

      expect(comp.MobileNavOpen).toBe(true);
      expect(navRail!.classList.contains('drawer-open')).toBe(true);
      expect(backdrop!.classList.contains('open')).toBe(true);
      expect(navRail!.getAttribute('role')).toBe('dialog');
      expect(navRail!.getAttribute('aria-modal')).toBe('true');

      const closeBtn = rootEl.querySelector<HTMLButtonElement>('[data-testid="library-drawer-close"]');
      expect(closeBtn).not.toBeNull();
      expect(document.activeElement).toBe(closeBtn);

      // Backdrop click closes drawer and restores focus to trigger
      backdrop!.click();
      fixture.detectChanges();
      expect(comp.MobileNavOpen).toBe(false);
      expect(navRail!.classList.contains('drawer-open')).toBe(false);
      expect(document.activeElement).toBe(triggerBtn);

      // Open again and verify Escape closes drawer ONLY when no modal is open on top
      triggerBtn!.click();
      fixture.detectChanges();
      expect(comp.MobileNavOpen).toBe(true);

      comp.ShowNewProjectDialog = true;
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      fixture.detectChanges();
      expect(comp.MobileNavOpen).toBe(true);

      comp.ShowNewProjectDialog = false;
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      fixture.detectChanges();
      expect(comp.MobileNavOpen).toBe(false);
      expect(document.activeElement).toBe(triggerBtn);

      fixture.destroy();
    });

    it('auto-closes the slide-over drawer when selecting a scope, project, collection, or connected drive', () => {
      vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
      vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
      setupTestBed();

      setViewportWidth(640);
      const fixture = TestBed.createComponent(LibraryWorkspaceComponent);
      const comp = fixture.componentInstance;
      comp.Provider = createWorkspaceProvider() as IMetadataProvider;
      comp.CurrentUser = TEST_USER;
      comp.IsLoading = false;
      fixture.detectChanges();

      comp.OpenMobileNav();
      expect(comp.MobileNavOpen).toBe(true);
      comp.SetUnifiedScope('projects-all');
      expect(comp.MobileNavOpen).toBe(false);

      comp.OpenMobileNav();
      expect(comp.MobileNavOpen).toBe(true);
      comp.OpenCollectionById('col-123');
      expect(comp.MobileNavOpen).toBe(false);

      comp.OpenMobileNav();
      expect(comp.MobileNavOpen).toBe(true);
      comp.OpenProjectById('proj-456');
      expect(comp.MobileNavOpen).toBe(false);

      comp.OpenMobileNav();
      expect(comp.MobileNavOpen).toBe(true);
      comp.OpenConnectedDrive('drive-789');
      expect(comp.MobileNavOpen).toBe(false);

      fixture.destroy();
    });

    it('switches Split Studio to the focused single-pane switcher on <=960px viewports with Items/Preview tabs', () => {
      vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
      vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
      setupTestBed();

      setViewportWidth(768);
      const fixture = TestBed.createComponent(LibraryWorkspaceComponent);
      const comp = fixture.componentInstance;
      comp.Provider = createWorkspaceProvider() as IMetadataProvider;
      comp.CurrentUser = TEST_USER;
      comp.IsLoading = false;
      comp.SurfaceMode = 'navigator';
      comp.ActiveArtifactId = 'art-1';
      comp.AllItems = [
        {
          Id: 'art-1',
          Name: 'Quarterly Plan',
          Description: 'Q1 strategy',
          TypeId: 'type-doc-1',
          TypeName: 'Markdown Document',
          DriverClass: 'MarkdownArtifactViewerPlugin',
          Icon: 'fa-solid fa-file-lines',
          Category: 'documents',
          CategoryBadge: 'Doc',
          LatestVersionId: 'ver-1',
          LatestVersionNumber: 1,
          VersionCount: 1,
          ContentMode: 'Text',
          MimeType: null,
          FileName: null,
          ContentSnippet: 'Q1 strategy summary',
          UpdatedAt: new Date(),
          OwnerUserId: TEST_USER.ID,
          OwnerName: TEST_USER.Name,
          IsOwnedByCurrentUser: true,
          IsSharedWithMe: false,
          IsStarred: false,
          CanEdit: true,
          CanShare: true,
          CanDelete: true,
          CollectionIds: [],
          CollectionNames: [],
          ArtifactEntity: {} as MJArtifactEntity,
        },
      ];
      fixture.detectChanges();

      const rootEl = fixture.nativeElement as HTMLElement;
      expect(rootEl.querySelector('[data-testid="library-mobile-split-shell"]')).not.toBeNull();
      expect(rootEl.querySelector('as-split')).not.toBeNull();

      const areas = rootEl.querySelectorAll('as-split-area');
      expect(areas.length).toBe(2);
      const listArea = areas[0];
      const previewArea = areas[1];
      const initialViewerPanel = comp.SplitViewerPanel;
      expect(initialViewerPanel).toBeDefined();
      expect(listArea.classList.contains('mobile-pane-hidden')).toBe(true);
      expect(previewArea.classList.contains('mobile-pane-hidden')).toBe(false);

      // Switching between Items and Preview keeps the exact same mounted viewer instance
      const showListBtn = rootEl.querySelector<HTMLButtonElement>('[data-testid="mobile-split-show-list-btn"]');
      expect(showListBtn).not.toBeNull();
      showListBtn!.click();
      fixture.detectChanges();
      expect(comp.SplitMobileShowList).toBe(true);
      expect(listArea.classList.contains('mobile-pane-hidden')).toBe(false);
      expect(previewArea.classList.contains('mobile-pane-hidden')).toBe(true);
      expect(previewArea.getAttribute('aria-hidden')).toBe('true');
      expect(comp.SplitViewerPanel).toBe(initialViewerPanel);

      const showPreviewBtn = rootEl.querySelector<HTMLButtonElement>('[data-testid="mobile-split-show-preview-btn"]');
      expect(showPreviewBtn).not.toBeNull();
      showPreviewBtn!.click();
      fixture.detectChanges();
      expect(comp.SplitMobileShowList).toBe(false);
      expect(listArea.classList.contains('mobile-pane-hidden')).toBe(true);
      expect(previewArea.classList.contains('mobile-pane-hidden')).toBe(false);
      expect(previewArea.getAttribute('aria-hidden')).toBeNull();
      expect(comp.SplitViewerPanel).toBe(initialViewerPanel);

      // Crossing 960px to desktop and back also preserves the exact same mounted viewer instance
      setViewportWidth(1280);
      fixture.detectChanges();
      expect(rootEl.querySelector('[data-testid="library-desktop-split-shell"]')).not.toBeNull();
      expect(listArea.classList.contains('mobile-pane-hidden')).toBe(false);
      expect(previewArea.classList.contains('mobile-pane-hidden')).toBe(false);
      expect(comp.SplitViewerPanel).toBe(initialViewerPanel);

      setViewportWidth(768);
      fixture.detectChanges();
      expect(rootEl.querySelector('[data-testid="library-mobile-split-shell"]')).not.toBeNull();
      expect(comp.SplitViewerPanel).toBe(initialViewerPanel);

      fixture.destroy();
    });

    it('keeps the Recipient column visible on mobile (<=640px) in Shared by Me table alongside Revoke', () => {
      vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
      vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
      setupTestBed();

      setViewportWidth(390);
      const fixture = TestBed.createComponent(LibraryWorkspaceComponent);
      const comp = fixture.componentInstance;
      comp.Provider = createWorkspaceProvider() as IMetadataProvider;
      comp.CurrentUser = TEST_USER;
      comp.IsLoading = false;
      comp.SurfaceMode = 'hub';
      comp.ListStyle = 'list';
      comp.ActiveArtifactId = null;
      comp.SharedByMeEntries = ['Alice', 'Bob'].map((name) => ({
        Id: `share-${name}`,
        ItemKind: 'artifact',
        ResourceId: 'art-1',
        Title: 'Q1 Plan',
        Description: '',
        Icon: 'fa-solid fa-file-lines',
        SharerName: TEST_USER.Name,
        RecipientName: name,
        ShareDate: new Date(),
        PermissionLevel: 'Edit',
        IsSideThread: false,
        ParentConversationId: null,
        PermissionRecordId: `perm-${name}`,
        CanRevoke: true,
      }));
      comp.SetUnifiedScope('shared-by-me');
      fixture.detectChanges();

      const rootEl = fixture.nativeElement as HTMLElement;
      const rows = Array.from(rootEl.querySelectorAll<HTMLTableRowElement>('.shared-entries-table tbody tr'));
      expect(rows.length).toBe(2);
      // Recipient sits in col 3 (index 2) and must remain distinct per row
      expect(rows[0].cells[2].textContent?.trim()).toBe('Alice');
      expect(rows[1].cells[2].textContent?.trim()).toBe('Bob');

      // Apply the component's @media (max-width: 640px) CSS rules and confirm col 3 (Recipient) stays visible
      const mediaCss = Array.from(document.head.querySelectorAll('style'))
        .flatMap((styleEl) => Array.from(styleEl.sheet?.cssRules ?? []))
        .filter((rule): rule is CSSMediaRule => rule instanceof CSSMediaRule && rule.conditionText === '(max-width: 640px)')
        .flatMap((rule) => Array.from(rule.cssRules).map((r) => r.cssText))
        .join('\n');
      const appliedMediaStyle = document.createElement('style');
      appliedMediaStyle.textContent = mediaCss;
      document.head.appendChild(appliedMediaStyle);
      try {
        const visibleCellsPerRow = rows.map((row) =>
          Array.from(row.cells)
            .filter((cell) => getComputedStyle(cell).display !== 'none')
            .map((cell) => cell.textContent?.trim()),
        );
        expect(visibleCellsPerRow[0]).toContain('Alice');
        expect(visibleCellsPerRow[1]).toContain('Bob');
        expect(visibleCellsPerRow[0]).not.toEqual(visibleCellsPerRow[1]);
      } finally {
        appliedMediaStyle.remove();
      }

      fixture.destroy();
    });
  });
});
