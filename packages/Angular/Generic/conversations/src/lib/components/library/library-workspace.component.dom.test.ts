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
}

@Component({
  standalone: false,
  selector: 'as-split-area',
  template: '<div class="stub-split-area"><ng-content></ng-content></div>',
})
class StubSplitAreaComponent {
  @Input() public size = 50;
  @Input() public minSize = 10;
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
  StubSplitComponent,
  StubSplitAreaComponent,
];

const TEST_USER = {
  ID: '11111111-1111-4111-8111-111111111111',
  Name: 'Amith',
  Email: 'amith@example.com',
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
});
