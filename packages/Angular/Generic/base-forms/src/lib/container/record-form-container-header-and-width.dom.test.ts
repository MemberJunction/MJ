import { describe, it, expect, vi, afterEach } from 'vitest';
import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, ElementRef, EventEmitter, Injector, Input, Output, runInInjectionContext } from '@angular/core';
import { By } from '@angular/platform-browser';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  BaseEntity,
  EntityInfo,
  ProviderBase,
  UserInfo,
  type CompositeKey,
  type IMetadataProvider,
  type RunViewParams,
} from '@memberjunction/core';
import { ClassRegistration, RegisterClassEx } from '@memberjunction/global';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { renderComponentFixture, query } from '@memberjunction/ng-test-utils';
import { MjRecordFormContainerComponent } from './record-form-container.component';
import { FormPanelSlotComponent } from '../panel-slot/form-panel-slot.component';
import { BaseFormPanel, type FormPanelSlot } from '../panel-slot/base-form-panel';
import { MjCollapsiblePanelComponent } from '../panel/collapsible-panel.component';
import { BaseFormComponent } from '../base-form-component';
import { DETAILS_SECTION_KEY } from '../chrome/form-chrome';
import { FormStateService } from '../form-state.service';
import type { FormContext, FormModeSwitch, FormWidthMode } from '../types/form-types';
import type { FormToolbarConfig } from '../types/toolbar-config';
import type { FormToolbarItemConfig } from '../types/form-toolbar-item';
import type { SectionManagerItem } from '../section-manager/section-manager.component';
import type {
  FormPanelCompiledRow,
  FormPanelStockGridRow,
} from '../panel-manager/form-panel-inventory';
import type { FormPlacementRelated } from '../apply/form-placement';
import type { FormRecordRefreshCoordinator } from '../form-record-refresh.coordinator';
import { FormSectionIndicatorCoordinator } from '../section-indicators/form-section-indicator-coordinator.service';
import type { CollectFormContributionOptions, CollectFormContributionRegistrations } from '../panel-slot/collect-form-contribution-registrations';
import type { FormContributionRegistration } from '../panel-slot/form-contribution';

const HEADER_ENTITY = 'HeaderAndWidthProbe';

@Component({
  standalone: true,
  selector: 'mj-test-header-banner',
  template: `<div class="test-header-banner">Header for {{ Record?.EntityInfo?.Name }}</div>`,
})
@RegisterClassEx(BaseFormPanel, {
  key: 'TestHeaderBannerPanel',
  priority: 10,
  metadata: {
    entity: HEADER_ENTITY,
    slot: 'header',
    contributionKey: 'testHeaderBanner',
    presentation: 'panel',
  },
})
class TestHeaderBannerPanel extends BaseFormPanel {}
void TestHeaderBannerPanel;

@Component({
  standalone: true,
  selector: 'mj-test-overview-panel',
  template: `
    <div class="mj-forms-panel" data-bare-section-key="overview" data-bare-title="Overview">
      <div class="test-overview-body">Overview Summary</div>
    </div>
  `,
})
@RegisterClassEx(BaseFormPanel, {
  key: 'TestOverviewLeadPanel',
  priority: 10,
  metadata: {
    entity: HEADER_ENTITY,
    slot: 'before-fields',
    contributionKey: 'overview',
    inclusion: 'Primary',
    sortKey: 100,
    presentation: 'panel',
  },
})
class TestOverviewLeadPanel extends BaseFormPanel {}
void TestOverviewLeadPanel;

const collector = vi.hoisted(() => ({
  registrations: [] as FormContributionRegistration[],
  enabled: false,
}));

vi.mock('../panel-slot/collect-form-contribution-registrations', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../panel-slot/collect-form-contribution-registrations')>();
  return {
    ...actual,
    CollectFormContributionRegistrations: (
      entity: EntityInfo | null | undefined,
      provider: IMetadataProvider | null | undefined,
      options?: CollectFormContributionOptions,
    ) => {
      if (collector.enabled && entity?.Name === HEADER_ENTITY) {
        return collector.registrations;
      }
      return actual.CollectFormContributionRegistrations(entity, provider, options);
    },
  };
});

interface VariantOption {
  ID: string;
  Label: string;
  Scope?: 'User' | 'Role' | 'Global';
  Status?: 'Active' | 'Pending' | 'Inactive';
}

interface ListMgmtStubConfig {
  mode: string;
  entityId: string;
  entityName: string;
  recordIds: string[];
  allowCreate: boolean;
}

@Component({ standalone: true, selector: 'mj-form-toolbar', template: '' })
class ToolbarStub {
  @Input() Provider: IMetadataProvider | null = null; @Input() Record: BaseEntity | null = null; @Input() EditMode = false; @Input() UserCanEdit = false; @Input() UserCanDelete = false;
  @Input() IsFavorite = false; @Input() FavoriteInitDone = false; @Input() IsDirty = false; @Input() DirtyFieldNames: string[] = [];
  @Input() ListCount = 0; @Input() TagCount = 0; @Input() LinksOpen = false; @Input() LinkCount = 0; @Input() CommentsOpen = false; @Input() CommentCount = 0; @Input() ConflictCount = 0; @Input() AttachmentCount = 0; @Input() AttachmentsAvailable = false; @Input() IsAttachmentsPanelOpen = false; @Input() VersionCount = 0; @Input() EntityInfo: EntityInfo | null = null; @Input() Config: FormToolbarConfig | null = null;
  @Input() IsSaving = false; @Input() IsRefreshing = false; @Input() VisibleSectionCount = 0; @Input() TotalSectionCount = 0; @Input() ExpandedSectionCount = 0;
  @Input() SearchFilter = ''; @Input() ShowEmptyFields = false; @Input() WidthMode: FormWidthMode = 'centered'; @Input() HasCustomSectionOrder = false;
  @Input() HideEmptySections = true; @Input() HideableEmptyCount = 0; @Input() ShowManageForm = false;
  @Input() Variants: VariantOption[] = []; @Input() CurrentVariantID: string | null = null; @Input() FormModeSwitch: FormModeSwitch | null = null;
  @Input() RegisteredItems: FormToolbarItemConfig[] = []; @Input() ItemOverrides: ReadonlyMap<string, Partial<FormToolbarItemConfig>> | null = null; @Input() FormComponent: BaseFormComponent | null = null;
  @Input() ChromeLayout = 'accordion';
  @Output() WidthModeChange = new EventEmitter<FormWidthMode>();
  @Output() ManageFormRequested = new EventEmitter<void>();
  @Output() HideEmptySectionsChange = new EventEmitter<boolean>();
  @Output() ResetViewRequested = new EventEmitter<void>();
}
@Component({ standalone: true, selector: 'mj-section-manager', template: '' })
class SectionManagerStub {
  @Input() Sections: SectionManagerItem[] = []; @Input() SectionOrder: string[] = []; @Input() MoreSectionKeys: string[] = [];
  @Input() LockedMoreKeys: string[] = []; @Input() Visible = false;
}
@Component({ standalone: true, selector: 'mj-panel-manager', template: '' })
class PanelManagerStub {
  @Input() Visible = false; @Input() Entity: EntityInfo | null = null; @Input() Compiled: readonly FormPanelCompiledRow[] = []; @Input() StockGrids: readonly FormPanelStockGridRow[] = [];
  @Input() FullCustomForm = false; @Input() TitleByKey: ReadonlyMap<string, string> = new Map(); @Input() Related: readonly FormPlacementRelated[] = []; @Input() Provider: IMetadataProvider | null = null;
  @Input() Variants: ReadonlyArray<{ ID: string; Label: string }> = []; @Input() CurrentFormID: string | null = null; @Input() RecordKey: CompositeKey | null = null;
}
@Component({ standalone: true, selector: 'mj-empty-state', template: '' })
class EmptyStateStub { @Input() Message = ''; }
@Component({ standalone: true, selector: 'mj-isa-related-panel', template: '' })
class IsaPanelStub { @Input() Record: BaseEntity | null = null; @Input() EditMode = false; @Input() Collapsed = false; }
@Component({ standalone: true, selector: 'mj-record-changes', template: '' })
class RecordChangesStub { @Input() record: BaseEntity | null = null; @Input() AllowRestore = false; @Input() PreviewedChangeID: string | null = null; }
@Component({ standalone: true, selector: 'mj-record-tags', template: '' })
class RecordTagsStub { @Input() Record: BaseEntity | null = null; @Input() WidthPx = 0; }
@Component({ standalone: true, selector: 'mj-record-links', template: '' })
class RecordLinksStub { @Input() Provider: IMetadataProvider | null = null; @Input() Record: BaseEntity | null = null; @Input() Mode = 'drawer'; @Input() IsOpen = false; }
@Component({ standalone: true, selector: 'mj-record-comments', template: '' })
class RecordCommentsStub { @Input() Provider: IMetadataProvider | null = null; @Input() Record: BaseEntity | null = null; @Input() Mode = 'drawer'; @Input() IsOpen = false; @Input() Coordinator: FormRecordRefreshCoordinator | null = null; @Input() WidthPx = 0; }
@Component({ standalone: true, selector: 'mj-record-attachments', template: '' })
class RecordAttachmentsStub { @Input() Record: BaseEntity | null = null; @Input() Visible = false; }
@Component({ standalone: true, selector: 'mj-list-management-dialog', template: '' })
class ListMgmtStub { @Input() visible = false; @Input() config: ListMgmtStubConfig | null = null; }
@Component({ standalone: true, selector: 'mj-form-contributions', template: '' })
class FormContributionsStub { @Input() Record: BaseEntity | null = null; @Input() FormComponent: BaseFormComponent | null = null; @Input() FormContext: FormContext | null | undefined; @Input() BakedSectionKeys: string[] = []; @Input() ShowRelatedEntities = true; }
@Component({ standalone: true, selector: 'mj-bottom-sheet', template: '@if (Visible) { <ng-content></ng-content> }' })
class BottomSheetStub { @Input() Visible = false; @Input() Title = ''; @Output() VisibleChange = new EventEmitter<boolean>(); @Output() Closed = new EventEmitter<void>(); }
@Component({ standalone: true, selector: 'mj-form-field-panel-slot', template: '' })
class FieldPanelSlotStub {
  @Input() Entity = ''; @Input() FieldNames: readonly string[] = []; @Input() SectionKey = '';
  @Input() Position: 'start' | 'end' = 'start'; @Input() Record: BaseEntity | null = null; @Input() FormComponent: BaseFormComponent | null = null; @Input() FormContext: FormContext | null | undefined;
}

const STUBS = [
  ToolbarStub,
  SectionManagerStub,
  PanelManagerStub,
  EmptyStateStub,
  IsaPanelStub,
  RecordChangesStub,
  RecordTagsStub,
  RecordLinksStub,
  RecordCommentsStub,
  RecordAttachmentsStub,
  ListMgmtStub,
  FormContributionsStub,
  BottomSheetStub,
  FieldPanelSlotStub,
];

@Component({
  standalone: false,
  template: `
    <mj-record-form-container [Record]="Record" [EntityInfo]="Entity" [FormComponent]="FormComp" [Provider]="Provider">
      <mj-form-panel-slot
        [Entity]="Entity.Name"
        Slot="before-fields"
        [Record]="Record"
        [FormComponent]="FormComp!"
        [FormContext]="FormComp?.formContext">
      </mj-form-panel-slot>
      <mj-collapsible-panel SectionKey="identity" SectionName="Identity" Icon="fa-solid fa-id-card" [Form]="FormComp">
        <div class="test-details-body">Details Fields</div>
      </mj-collapsible-panel>
    </mj-record-form-container>
  `,
})
class ContainerHostComponent {
  @Input() Record!: BaseEntity;
  @Input() Entity!: EntityInfo;
  @Input() FormComp: BaseFormComponent | null = null;
  @Input() Provider: IMetadataProvider | null = null;
}

class ConcreteTestForm extends BaseFormComponent {
  public record!: BaseEntity;
  public testFormContext: FormContext = { sectionFilter: '', showEmptyFields: false, showValidation: false, validationErrors: [] };

  public override get UserCanEdit(): boolean {
    return true;
  }
  public override get UserCanDelete(): boolean {
    return false;
  }
  public override get IsFavorite(): boolean {
    return false;
  }
  public override get RegisteredToolbarItems(): BaseFormComponent['RegisteredToolbarItems'] {
    return [];
  }
  public override get ToolbarItemOverrides(): BaseFormComponent['ToolbarItemOverrides'] {
    return new Map();
  }
  public override get formContext(): FormContext {
    return this.testFormContext;
  }
}

class TestHeaderEntity extends BaseEntity {
  private savedFlag = false;

  public SetSavedFlag(saved: boolean): void {
    this.savedFlag = saved;
  }

  public override get IsSaved(): boolean {
    return this.savedFlag;
  }
}

function createEntityInfo(defaultWidthMode?: 'centered' | 'full-width'): EntityInfo {
  return new EntityInfo({
    ID: 'eeeeeeee-0000-0000-0000-000000000001',
    Name: HEADER_ENTITY,
    SchemaName: 'crm',
    Status: 'Active',
    BaseTable: HEADER_ENTITY,
    BaseView: `vw${HEADER_ENTITY}`,
    RelatedEntities: [],
    ChildEntities: [],
    Fields: [
      { ID: 'f1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true, AllowUpdateAPI: false },
    ],
    Configuration: defaultWidthMode
      ? JSON.stringify({ UI: { Form: { DefaultWidthMode: defaultWidthMode } } })
      : null,
  });
}

function createMockProvider(): IMetadataProvider {
  const user = new UserInfo(undefined, { ID: 'user-test-1', Name: 'Test User' });
  const provider = Object.create(ProviderBase.prototype) as IMetadataProvider;
  Object.defineProperties(provider, {
    Entities: { value: [], configurable: true },
    CurrentUser: { value: user, configurable: true },
    EntityByName: { value: () => undefined, configurable: true },
    EntityByID: { value: () => undefined, configurable: true },
    RunView: {
      value: async () => ({ Success: true, Results: [], TotalRowCount: 0, RowCount: 0, UserViewRunID: '', ErrorMessage: '', ExecutionTime: 0 }),
      configurable: true,
    },
    RunViews: {
      value: async (params: RunViewParams[]) => params.map(() => ({ Success: true, Results: [], TotalRowCount: 0, RowCount: 0, UserViewRunID: '', ErrorMessage: '', ExecutionTime: 0 })),
      configurable: true,
    },
  });
  return provider;
}

function createFormStub(
  entity: EntityInfo,
  isSaved: boolean,
  formStateService: FormStateService,
  defaultWidthMode: FormWidthMode = 'centered',
  provider: IMetadataProvider = createMockProvider(),
): BaseFormComponent {
  formStateService.Provider = provider;
  const record = new TestHeaderEntity(entity);
  record.SetSavedFlag(isSaved);
  if (isSaved) {
    record.SetMany({ ID: '11111111-1111-1111-1111-111111111111' }, true, true);
  }
  const injector = Injector.create({
    providers: [
      { provide: ElementRef, useValue: new ElementRef(document.createElement('div')) },
      { provide: ChangeDetectorRef, useValue: { markForCheck: () => undefined, detectChanges: () => undefined } },
      { provide: FormStateService, useValue: formStateService },
    ],
  });
  const form = runInInjectionContext(injector, () => new ConcreteTestForm());
  form.record = record;
  form.DefaultWidthMode = defaultWidthMode;
  form.Config = null;
  form.EditMode = !isSaved;
  form.FavoriteInitDone = true;
  form.IsRefreshing = false;
  form.Variants = [];
  form.CurrentVariantID = null;
  form.testFormContext = { sectionFilter: '', showEmptyFields: false, showValidation: false, validationErrors: [] };
  return form;
}

describe('MjRecordFormContainerComponent — Header Slot, DefaultWidthMode & Initial Group Focus (DOM)', () => {
  afterEach(() => {
    collector.enabled = false;
    collector.registrations = [];
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function setupMockedContributions(): void {
    collector.enabled = true;
    collector.registrations = [
      {
        Priority: 10,
        Source: 'class',
        Title: 'Header Banner',
        Presentation: 'panel',
        Metadata: {
          entity: HEADER_ENTITY,
          slot: 'header',
          contributionKey: 'testHeaderBanner',
          presentation: 'panel',
        },
        Registration: Object.assign(new ClassRegistration(), { SubClass: TestHeaderBannerPanel, Priority: 10 }),
      },
      {
        Priority: 10,
        Source: 'class',
        Title: 'Overview',
        Presentation: 'panel',
        Metadata: {
          entity: HEADER_ENTITY,
          slot: 'before-fields',
          contributionKey: 'overview',
          inclusion: 'Primary',
          sortKey: 100,
          presentation: 'panel',
        },
        Registration: Object.assign(new ClassRegistration(), { SubClass: TestOverviewLeadPanel, Priority: 10 }),
      },
    ];
  }

  it('mounts slot: "header" above .mj-forms-layout-row inside .mj-forms-panels-container, excludes it from rail, and keeps it visible across rail switches', async () => {
    vi.useFakeTimers();
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
    vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
    setupMockedContributions();

    const entity = createEntityInfo();
    const provider = createMockProvider();
    const formStateService = new FormStateService();
    const form = createFormStub(entity, true, formStateService, 'centered', provider);

    const f = renderComponentFixture(ContainerHostComponent, {
      imports: [CommonModule, TestHeaderBannerPanel, TestOverviewLeadPanel, ...STUBS],
      declarations: [ContainerHostComponent, FormPanelSlotComponent, MjRecordFormContainerComponent, MjCollapsiblePanelComponent],
      providers: [FormSectionIndicatorCoordinator],
      inputs: { Record: form.record, Entity: entity, FormComp: form, Provider: provider },
    });

    await vi.advanceTimersByTimeAsync(20);
    f.detectChanges();

    const panelsContainer = query(f, '.mj-forms-panels-container') as HTMLElement;
    const headerSlot = panelsContainer.querySelector(':scope > mj-form-panel-slot[data-form-slot="header"]') as HTMLElement | null;
    const layoutRow = panelsContainer.querySelector(':scope > .mj-forms-layout-row') as HTMLElement | null;

    expect(headerSlot).not.toBeNull();
    expect(layoutRow).not.toBeNull();
    // Header slot precedes .mj-forms-layout-row in DOM order inside .mj-forms-panels-container
    const position = headerSlot!.compareDocumentPosition(layoutRow!);
    expect(position & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // Header banner actually rendered inside header slot
    const banner = headerSlot!.querySelector('.test-header-banner') as HTMLElement | null;
    expect(banner).not.toBeNull();
    expect(banner!.textContent).toContain(HEADER_ENTITY);

    // Header slot is never added as a left-nav rail tab
    const railItems = Array.from(f.nativeElement.querySelectorAll('.mj-forms-chrome-rail-item')) as HTMLElement[];
    const railKeys = railItems.map((el) => el.getAttribute('data-rail-key'));
    expect(railKeys).toEqual(['overview', DETAILS_SECTION_KEY]);
    expect(railKeys).not.toContain('testHeaderBanner');

    // Saved record opens on Overview (Lead)
    const containerInstance = f.debugElement.query(By.directive(MjRecordFormContainerComponent)).componentInstance as MjRecordFormContainerComponent;
    expect(containerInstance.ChromeActiveGroupKey).toBe('overview');

    // Switch rail tab to Details — header banner remains visible and un-hidden
    containerInstance.OnChromeGroupActivate(DETAILS_SECTION_KEY);
    f.detectChanges();
    expect(containerInstance.ChromeActiveGroupKey).toBe(DETAILS_SECTION_KEY);
    expect(banner!.classList.contains('mj-chrome-hidden')).toBe(false);
    expect(banner!.style.display).not.toBe('none');
  });

  it('opens an unsaved new record on DETAILS_SECTION_KEY when the first group is Lead (Overview) and no UnsavedLeadGroupKey is set', async () => {
    vi.useFakeTimers();
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
    vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
    setupMockedContributions();

    const entity = createEntityInfo();
    const provider = createMockProvider();
    const formStateService = new FormStateService();
    const form = createFormStub(entity, false, formStateService, 'centered', provider);

    const f = renderComponentFixture(ContainerHostComponent, {
      imports: [CommonModule, TestHeaderBannerPanel, TestOverviewLeadPanel, ...STUBS],
      declarations: [ContainerHostComponent, FormPanelSlotComponent, MjRecordFormContainerComponent, MjCollapsiblePanelComponent],
      providers: [FormSectionIndicatorCoordinator],
      inputs: { Record: form.record, Entity: entity, FormComp: form, Provider: provider },
    });

    await vi.advanceTimersByTimeAsync(20);
    f.detectChanges();

    const containerInstance = f.debugElement.query(By.directive(MjRecordFormContainerComponent)).componentInstance as MjRecordFormContainerComponent;
    expect(containerInstance.ChromeLayout).toBe('left-nav');
    expect(containerInstance.ChromeActiveGroupKey).toBe(DETAILS_SECTION_KEY);
  });

  it('honors EntityInfo.ConfigurationObject.UI.Form.DefaultWidthMode and BaseFormComponent.DefaultWidthMode, while preserving toolbar toggle overrides', async () => {
    vi.useFakeTimers();
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
    const setSettingSpy = vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);

    // 1. EntityInfo metadata DefaultWidthMode: 'full-width' wins when no user override exists
    const entityFullWidth = createEntityInfo('full-width');
    const provider1 = createMockProvider();
    const stateService1 = new FormStateService();
    const form1 = createFormStub(entityFullWidth, true, stateService1, 'centered', provider1);

    const f1 = renderComponentFixture(ContainerHostComponent, {
      imports: [CommonModule, TestHeaderBannerPanel, TestOverviewLeadPanel, ...STUBS],
      declarations: [ContainerHostComponent, FormPanelSlotComponent, MjRecordFormContainerComponent, MjCollapsiblePanelComponent],
      providers: [FormSectionIndicatorCoordinator, { provide: FormStateService, useValue: stateService1 }],
      inputs: { Record: form1.record, Entity: entityFullWidth, FormComp: form1, Provider: provider1 },
    });
    await vi.advanceTimersByTimeAsync(20);
    f1.detectChanges();

    expect((query(f1, '.mj-forms-panels-container') as HTMLElement).classList.contains('mj-forms-panels--full-width')).toBe(true);
    const toolbar1 = f1.debugElement.query(By.directive(ToolbarStub)).componentInstance as ToolbarStub;
    expect(toolbar1.WidthMode).toBe('full-width');

    // User toggles toolbar back to 'centered' -> persists via UserInfoEngine and overrides entity default
    toolbar1.WidthModeChange.emit('centered');
    f1.detectChanges();
    expect((query(f1, '.mj-forms-panels-container') as HTMLElement).classList.contains('mj-forms-panels--full-width')).toBe(false);
    expect(toolbar1.WidthMode).toBe('centered');
    expect(setSettingSpy).toHaveBeenCalled();
  });

  it('falls back to BaseFormComponent.DefaultWidthMode when EntityInfo omits DefaultWidthMode', async () => {
    vi.useFakeTimers();
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
    vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);

    const entityOmitted = createEntityInfo(undefined);
    const provider2 = createMockProvider();
    const stateService2 = new FormStateService();
    const form2 = createFormStub(entityOmitted, true, stateService2, 'full-width', provider2);

    const f2 = renderComponentFixture(ContainerHostComponent, {
      imports: [CommonModule, TestHeaderBannerPanel, TestOverviewLeadPanel, ...STUBS],
      declarations: [ContainerHostComponent, FormPanelSlotComponent, MjRecordFormContainerComponent, MjCollapsiblePanelComponent],
      providers: [FormSectionIndicatorCoordinator, { provide: FormStateService, useValue: stateService2 }],
      inputs: { Record: form2.record, Entity: entityOmitted, FormComp: form2, Provider: provider2 },
    });
    await vi.advanceTimersByTimeAsync(20);
    f2.detectChanges();
    expect((query(f2, '.mj-forms-panels-container') as HTMLElement).classList.contains('mj-forms-panels--full-width')).toBe(true);
  });

  it('uses zero localStorage calls and zero hardcoded colors in container CSS', () => {
    const css = readFileSync(resolve(__dirname, 'record-form-container.component.css'), 'utf8');
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/\bhsl\s*\(/i);
    const ts = readFileSync(resolve(__dirname, 'record-form-container.component.ts'), 'utf8');
    expect(ts).not.toContain('localStorage');
    expect(ts).not.toContain('sessionStorage');
  });
});
