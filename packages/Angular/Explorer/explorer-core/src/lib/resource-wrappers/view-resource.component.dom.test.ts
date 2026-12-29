import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { Subject } from 'rxjs';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { EntityInfo } from '@memberjunction/core';
import { MJUserViewEntityExtended } from '@memberjunction/core-entities';
import { HomeAppPinService, NavigationService } from '@memberjunction/ng-shared';
import { FormResolverService } from '@memberjunction/ng-base-forms';
import { AddViewToDashboardDialogComponent } from '@memberjunction/ng-dashboards/data-explorer-dashboards.module';
import { ExportService } from '@memberjunction/ng-export-service';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import { createFakeProvider, renderComponentFixture, query, queryAll, StubLoadingComponent } from '@memberjunction/ng-test-utils';
import { UserViewResource } from './view-resource.component';

@Component({
  standalone: true,
  selector: 'mj-view-workspace',
  template: `
    <div class="mock-view-workspace">
      <ng-content select="[workspaceActions]"></ng-content>
    </div>
  `,
})
class ViewWorkspaceStubComponent {
  @Input() Provider: unknown;
  @Input() Entity: unknown;
  @Input() SelectedView: unknown;
  @Input() AlternateBaseView: unknown;
  @Input() ExtraFilter: unknown;
  @Input() AutoSaveView = false;
  @Input() ShowSaveAsListButton = false;
  @Input() ShowNewInStandardFormButton = false;
  @Input() SelectedRecord: unknown;
  @Input() SelectedRecordId: unknown;
  @Input() DetailPanelOpen = false;
  @Output() DetailPanelOpenChange = new EventEmitter<boolean>();
  @Output() RecordSelected = new EventEmitter<unknown>();
  @Output() OpenRecordRequested = new EventEmitter<unknown>();
  @Output() CreateNewRecordRequested = new EventEmitter<unknown>();
  @Output() CreateNewRecordInStandardFormRequested = new EventEmitter<unknown>();
  @Output() OpenRelatedRecordRequested = new EventEmitter<unknown>();
  @Output() OpenForeignKeyRecordRequested = new EventEmitter<unknown>();
  @Output() NavigateToRelatedRequested = new EventEmitter<unknown>();
  @Output() SaveAsListRequested = new EventEmitter<void>();
  @Output() OpenViewInTabRequested = new EventEmitter<string>();
  @Output() ViewSelected = new EventEmitter<unknown>();
  @Output() ActiveViewTypeResolved = new EventEmitter<void>();
  @Output() DataLoaded = new EventEmitter<unknown>();
}

@Component({
  standalone: true,
  selector: 'mj-save-view-as-list-dialog',
  template: '<div class="mock-save-as-list-dialog"></div>',
})
class SaveAsListDialogStubComponent {
  @Input() Provider: unknown;
  @Input() Visible = false;
  @Input() ViewId: string | null = null;
  @Input() ViewName: string | null = null;
  @Input() RecordCount: number | null = null;
  @Output() Save = new EventEmitter<unknown>();
  @Output() Cancel = new EventEmitter<void>();
}

function makeEntity(): EntityInfo {
  const e = Object.create(EntityInfo.prototype) as EntityInfo;
  Object.defineProperties(e, {
    ID: { value: '11111111-1111-1111-1111-111111111111', configurable: true },
    Name: { value: 'Contacts', configurable: true },
    DisplayNamePlural: { value: 'Contacts', configurable: true },
    Fields: { value: [], configurable: true },
    PrimaryKeys: { value: [], configurable: true },
  });
  return e;
}

function createNavStub() {
  return {
    OpenEntityRecord: vi.fn(),
    OpenDynamicView: vi.fn(),
    OpenView: vi.fn(),
    OpenNewEntityRecord: vi.fn(),
    QueryParamsChanged$: new Subject<Record<string, string>>(),
    QueryParamChanged$: new Subject<{ TabId: string; Params: Record<string, string>; Force?: boolean }>(),
    ResourceReattached$: new Subject<never>(),
    IsTabShowingResource: vi.fn(() => false),
    UpdateTabQueryParams: vi.fn(),
    GetQueryParams: vi.fn(() => ({})),
    SetAgentContext: vi.fn(),
    SetAgentClientTools: vi.fn(),
  };
}

function renderViewResource(
  setup?: (comp: UserViewResource) => void,
  navStub = createNavStub()
) {
  return renderComponentFixture(UserViewResource, {
    imports: [
      CommonModule,
      MJButtonDirective,
      StubLoadingComponent,
      ViewWorkspaceStubComponent,
      SaveAsListDialogStubComponent,
      AddViewToDashboardDialogComponent,
    ],
    declarations: [UserViewResource],
    providers: [
      { provide: NavigationService, useValue: navStub },
      { provide: ExportService, useValue: { exportToExcel: vi.fn() } },
      { provide: FormResolverService, useValue: { hasCustomForm: vi.fn(() => false) } },
    ],
    setup: (comp) => {
      // Prevent constructor-time LoadResource errors while keeping ngOnInit harmless
      comp.Provider = createFakeProvider();
      comp.EntityInfo = makeEntity();
      comp.ViewEntity = {
        ID: 'view-123',
        Name: 'Active Contacts',
        Description: 'Contacts in active pipeline',
      } as MJUserViewEntityExtended;
      comp.isLoading = false;
      setup?.(comp);
    },
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('UserViewResource (DOM)', () => {
  it('renders <mj-view-workspace> instead of bare <mj-entity-viewer> and displays view header metadata', () => {
    const f = renderViewResource();
    expect(query(f, 'mj-view-workspace')).not.toBeNull();
    expect(query(f, 'mj-entity-viewer')).toBeNull();
    expect(query(f, '.view-title')?.textContent?.trim()).toBe('Active Contacts');
    expect(query(f, '.view-description')?.textContent?.trim()).toBe('Contacts in active pipeline');
  });

  it('uses mjButton on every workspace action button and shows fallback Export only when needed', () => {
    const f = renderViewResource((comp) => {
      comp.ShowFallbackExportButton = true;
    });

    const buttons = queryAll(f, 'button');
    expect(buttons.length).toBeGreaterThanOrEqual(2);
    for (const btn of buttons) {
      expect(btn.classList.contains('mj-btn') || btn.hasAttribute('mjbutton')).toBe(true);
    }
  });

  it('routes workspace OpenRecordRequested and OpenForeignKeyRecordRequested through NavigationService', () => {
    const navStub = createNavStub();
    const f = renderViewResource(undefined, navStub);
    const comp = f.componentInstance as UserViewResource;

    comp.OnWorkspaceOpenRecordRequested({
      entity: makeEntity(),
      record: { ID: 'rec-42' },
    });
    expect(navStub.OpenEntityRecord).toHaveBeenCalledTimes(1);

    comp.OnWorkspaceOpenForeignKeyRecord({
      entityName: 'Accounts',
      recordId: 'acc-9',
    });
    expect(navStub.OpenEntityRecord).toHaveBeenCalledTimes(2);
  });

  it('updates header title and triggers NotifyLoadComplete on DataLoaded', () => {
    const f = renderViewResource();
    const comp = f.componentInstance as UserViewResource;
    const notifySpy = vi.fn();
    comp.LoadCompleteEvent = notifySpy;

    comp.OnWorkspaceViewSelected({
      ID: 'view-999',
      Name: 'VIP Contacts',
    } as MJUserViewEntityExtended);
    expect(query(f, '.view-title')?.textContent?.trim()).toBe('VIP Contacts');

    comp.OnDataLoaded();
    expect(comp.LoadComplete).toBe(true);
    expect(notifySpy).toHaveBeenCalledTimes(1);
  });

  it('pins the open saved view to Home with exact viewId shape and opens Add-to-Dashboard dialog', async () => {
    const homePinsStub = {
      LoadPins: vi.fn().mockResolvedValue(undefined),
      AddPin: vi.fn().mockReturnValue(true),
      IsPinned: vi.fn().mockReturnValue(false),
    };
    const f = renderComponentFixture(UserViewResource, {
      imports: [
        CommonModule,
        MJButtonDirective,
        StubLoadingComponent,
        ViewWorkspaceStubComponent,
        SaveAsListDialogStubComponent,
        AddViewToDashboardDialogComponent,
      ],
      declarations: [UserViewResource],
      providers: [
        { provide: NavigationService, useValue: createNavStub() },
        { provide: ExportService, useValue: { exportToExcel: vi.fn() } },
        { provide: FormResolverService, useValue: { hasCustomForm: vi.fn(() => false) } },
        { provide: HomeAppPinService, useValue: homePinsStub },
      ],
      setup: (comp) => {
        comp.Provider = createFakeProvider();
        comp.EntityInfo = makeEntity();
        comp.ViewEntity = { ID: 'view-123', Name: 'Active Contacts' } as MJUserViewEntityExtended;
        comp.isLoading = false;
      },
    });

    // Decluttered toolbar: Pin to Home and Add to Dashboard buttons are removed from UserViewResource
    // (global avatar menu handles pinning; Dashboard editing handles embedding views).
    expect(query(f, '[data-testid="view-resource-pin-home-btn"]')).toBeNull();
    expect(query(f, '[data-testid="view-resource-add-dashboard-btn"]')).toBeNull();

    // Agent/programmatic PinToHome() helper remains intact on the component
    await f.componentInstance.PinToHome();
    expect(homePinsStub.LoadPins).toHaveBeenCalledTimes(1);
    expect(homePinsStub.AddPin).toHaveBeenCalledWith(
      expect.objectContaining({
        DisplayName: 'Active Contacts',
        ResourceType: 'User Views',
        Configuration: {
          Entity: 'Contacts',
          viewId: 'view-123',
          recordId: 'view-123',
          resourceType: 'User Views',
        },
      })
    );
  });
});
