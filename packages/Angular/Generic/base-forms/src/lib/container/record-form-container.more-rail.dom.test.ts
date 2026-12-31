import { AgentComponentDirectory } from '@memberjunction/ui-primitives-core/angular';
import { VisibleFieldCaptions } from './record-form-agent';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { Subject } from 'rxjs';
import { EntityInfo, type BaseEntity, type IMetadataProvider } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { renderComponentFixture, query } from '@memberjunction/ng-test-utils';
import { MjRecordFormContainerComponent } from './record-form-container.component';
import { FormChromeCoordinator } from '../chrome/form-chrome-coordinator.service';
import { DETAILS_SECTION_KEY, MORE_SECTION_KEY, type FormChromeSpec } from '../chrome/form-chrome';
import { FORM_CHROME_RAIL_WIDTH_DEFAULT } from '../chrome/form-chrome-rail-pref';
import type { BaseFormComponent } from '../base-form-component';
import type { FormPanelSlot } from '../panel-slot/base-form-panel';
import type { FormContext, FormWidthMode } from '../types/form-types';

@Component({ standalone: true, selector: 'mj-form-toolbar', template: '' })
class ToolbarStub {
  @Input() Provider: unknown; @Input() Record: unknown; @Input() EditMode = false; @Input() UserCanEdit = false; @Input() UserCanDelete = false;
  @Input() IsFavorite = false; @Input() FavoriteInitDone = false; @Input() IsDirty = false; @Input() DirtyFieldNames: unknown;
  @Input() ListCount = 0; @Input() TagCount = 0; @Input() LinksOpen = false; @Input() LinkCount = 0; @Input() CommentsOpen = false; @Input() CommentCount = 0; @Input() ConflictCount = 0; @Input() AttachmentCount = 0; @Input() AttachmentsAvailable = false; @Input() IsAttachmentsPanelOpen = false; @Input() VersionCount = 0; @Input() EntityInfo: unknown; @Input() Config: unknown;
  @Input() IsSaving = false; @Input() IsRefreshing = false; @Input() VisibleSectionCount = 0; @Input() TotalSectionCount = 0; @Input() ExpandedSectionCount = 0;
  @Input() SearchFilter = ''; @Input() ShowEmptyFields = false; @Input() WidthMode = ''; @Input() HasCustomSectionOrder = false;
  @Input() HideEmptySections = true; @Input() HideableEmptyCount = 0; @Input() ShowManageForm = false;
  @Input() Variants: unknown; @Input() CurrentVariantID: unknown; @Input() FormModeSwitch: unknown;
  @Input() RegisteredItems: unknown; @Input() ItemOverrides: unknown; @Input() FormComponent: unknown;
  @Input() ChromeLayout = 'accordion';
  @Output() FilterChange = new EventEmitter<string>();
  @Output() ManageFormRequested = new EventEmitter<void>();
  @Output() HideEmptySectionsChange = new EventEmitter<boolean>();
  @Output() ResetViewRequested = new EventEmitter<void>();
}
@Component({ standalone: true, selector: 'mj-section-manager', template: '' })
class SectionManagerStub {
  @Input() Sections: unknown; @Input() SectionOrder: unknown; @Input() MoreSectionKeys: unknown; @Input() LockedMoreKeys: unknown; @Input() Visible = false;
}
@Component({ standalone: true, selector: 'mj-panel-manager', template: '' })
class PanelManagerStub {
  @Input() Visible = false; @Input() Entity: unknown; @Input() Compiled: unknown; @Input() StockGrids: unknown; @Input() FullCustomForm = false;
  @Input() TitleByKey: unknown; @Input() Related: unknown; @Input() Provider: unknown; @Input() Variants: unknown; @Input() CurrentFormID: unknown; @Input() RecordKey: unknown;
}
@Component({ standalone: true, selector: 'mj-form-panel-slot', template: '' })
class PanelSlotStub {
  @Input() Entity = ''; @Input() Slot: FormPanelSlot = 'after-fields'; @Input() Record: BaseEntity | null = null; @Input() FormComponent: BaseFormComponent | null = null; @Input() FormContext: FormContext | null | undefined;
}
@Component({ standalone: true, selector: 'mj-empty-state', template: '' })
class EmptyStateStub { @Input() Message = ''; @Input() Variant = ''; @Input() Title = ''; @Input() ActionText = ''; @Input() ActionIcon = ''; @Input() ActionVariant = ''; }
@Component({ standalone: true, selector: 'mj-isa-related-panel', template: '' })
class IsaPanelStub { @Input() Record: unknown; @Input() EditMode = false; @Input() Collapsed = false; }
@Component({ standalone: true, selector: 'mj-record-changes', template: '' })
class RecordChangesStub { @Input() record: unknown; @Input() AllowRestore = false; @Input() PreviewedChangeID: unknown = null; }
@Component({ standalone: true, selector: 'mj-record-tags', template: '' })
class RecordTagsStub { @Input() Record: unknown; @Input() WidthPx = 0; }
@Component({ standalone: true, selector: 'mj-record-links', template: '' })
class RecordLinksStub { @Input() Provider: unknown; @Input() Record: unknown; @Input() Mode = 'drawer'; @Input() IsOpen = false; }
@Component({ standalone: true, selector: 'mj-record-comments', template: '' })
class RecordCommentsStub { @Input() Provider: unknown; @Input() Record: unknown; @Input() Mode = 'drawer'; @Input() IsOpen = false; @Input() WidthPx = 0; }
@Component({ standalone: true, selector: 'mj-record-attachments', template: '' })
class RecordAttachmentsStub { @Input() Record: unknown; @Input() Visible = false; }
@Component({ standalone: true, selector: 'mj-list-management-dialog', template: '' })
class ListMgmtStub { @Input() visible = false; @Input() config: unknown; }
@Component({ standalone: true, selector: 'mj-form-contributions', template: '' })
class FormContributionsStub { @Input() Record: unknown; @Input() FormComponent: unknown; @Input() FormContext: unknown; @Input() BakedSectionKeys: unknown; @Input() ShowRelatedEntities = true; }
@Component({ standalone: true, selector: 'mj-bottom-sheet', template: '@if (Visible) { <ng-content></ng-content> }' })
class BottomSheetStub { @Input() Visible = false; @Input() Title = ''; @Output() VisibleChange = new EventEmitter<boolean>(); }

const STUBS = [
  BottomSheetStub, ToolbarStub, SectionManagerStub, PanelManagerStub, PanelSlotStub,
  EmptyStateStub, IsaPanelStub, RecordChangesStub, RecordTagsStub, RecordLinksStub,
  RecordCommentsStub, RecordAttachmentsStub, ListMgmtStub, FormContributionsStub,
];

interface MountOptions {
  entityName?: string;
  counts?: Record<string, number>;
  searchFilter?: string;
  moreExpanded?: boolean;
  includeTopLevelRelated?: boolean;
  includeSystemMetadata?: boolean;
  savedSettings?: Map<string, string>;
}

function buildPeopleFixtureData(entityName = 'MJ_BizApps_Common: People', includeTopLevelRelated = false, includeSystemMetadata = true) {
  const relatedSpecs = [
    { id: '10000000-0000-0000-0000-000000000001', name: 'MJ_BizApps_ContactCenter: Caller Credentials', schema: 'MJ_BizApps_ContactCenter', icon: 'fa-solid fa-key' },
    { id: '10000000-0000-0000-0000-000000000002', name: 'MJ_BizApps_ContactCenter: Human Agents', schema: 'MJ_BizApps_ContactCenter', icon: 'fa-solid fa-headset' },
    { id: '10000000-0000-0000-0000-000000000003', name: 'MJ_BizApps_Marketplace: Inquiries', schema: 'MJ_BizApps_Marketplace', icon: 'fa-solid fa-circle-question' },
    { id: '10000000-0000-0000-0000-000000000004', name: 'MJ_BizApps_Marketplace: Inquiry Messages', schema: 'MJ_BizApps_Marketplace', icon: 'fa-solid fa-comments' },
    { id: '10000000-0000-0000-0000-000000000005', name: 'MJ_BizApps_Marketplace: Listing Outcomes', schema: 'MJ_BizApps_Marketplace', icon: 'fa-solid fa-flag-checkered' },
    { id: '10000000-0000-0000-0000-000000000006', name: 'MJ_BizApps_Tasks: Meeting Agenda Items', schema: 'MJ_BizApps_Tasks', icon: 'fa-solid fa-list-ol' },
    { id: '10000000-0000-0000-0000-000000000007', name: 'MJ_BizApps_Tasks: Task Check Ins', schema: 'MJ_BizApps_Tasks', icon: 'fa-solid fa-check-double' },
    { id: '10000000-0000-0000-0000-000000000008', name: 'MJ_BizApps_Sales: Orders', schema: 'MJ_BizApps_Sales', icon: 'fa-solid fa-receipt' },
  ];

  const relatedEntities = relatedSpecs.map((s) => new EntityInfo({
    ID: s.id,
    Name: s.name,
    DisplayName: s.name,
    SchemaName: s.schema,
    Icon: s.icon,
  }));

  const peopleEntity = new EntityInfo({
    ID: '20000000-0000-0000-0000-000000000001',
    Name: entityName,
    SchemaName: 'MJ_BizApps_Common',
    RelatedEntities: relatedSpecs.map((s, idx) => ({
      ID: `30000000-0000-0000-0000-00000000000${idx + 1}`,
      RelatedEntityID: s.id,
      RelatedEntity: s.name,
      RelatedEntityJoinField: 'PersonID',
      DisplayInForm: true,
    })),
  });

  const provider = {
    Entities: [peopleEntity, ...relatedEntities],
    EntityByID: (id: string) => [peopleEntity, ...relatedEntities].find((e) => e.ID.toLowerCase() === id.toLowerCase()),
    EntityByName: (name: string) => [peopleEntity, ...relatedEntities].find((e) => e.Name.toLowerCase() === name.toLowerCase()),
  } as unknown as IMetadataProvider;

  const moreKeys = [
    ...(includeSystemMetadata ? ['systemMetadata'] : []),
    'activitySyncExclusions',
    'deal-team',
    'mJBizAppsContactCenterCallerCredentials',
    'mJBizAppsContactCenterHumanAgents',
    'mJBizAppsMarketplaceInquiries',
    'mJBizAppsMarketplaceInquiryMessages',
    'mJBizAppsMarketplaceListingOutcomes',
    'mJBizAppsTasksMeetingAgendaItems',
    'mJBizAppsTasksTaskCheckIns',
  ];

  const groups: FormChromeSpec['Groups'] = [
    ...(includeTopLevelRelated
      ? [
        { Key: 'overview', Title: 'Overview', Icon: 'fa-solid fa-sparkles', SectionKeys: ['overview'], IsMore: false, IsLead: true },
        { Key: DETAILS_SECTION_KEY, Title: 'Details', Icon: 'fa-solid fa-id-card', SectionKeys: ['identity'], IsMore: false },
        { Key: 'mJBizAppsSalesOrders', Title: 'Orders', Icon: 'fa-solid fa-receipt', SectionKeys: ['mJBizAppsSalesOrders'], IsMore: false },
      ]
      : [
        { Key: DETAILS_SECTION_KEY, Title: 'Details', Icon: 'fa-solid fa-id-card', SectionKeys: ['identity'], IsMore: false },
      ]),
    { Key: MORE_SECTION_KEY, Title: 'More', Icon: 'fa-solid fa-folder', SectionKeys: moreKeys, IsMore: true },
  ];

  const relatedRoles = new Map<string, 'Primary' | 'More'>();
  if (includeTopLevelRelated) {
    relatedRoles.set('mJBizAppsSalesOrders', 'Primary');
  }

  const spec: FormChromeSpec = {
    Layout: 'left-nav',
    Groups: groups,
    RelatedRoles: relatedRoles,
    MoreSectionKeys: moreKeys,
  };

  return { peopleEntity, provider, spec, moreKeys };
}

describe('MjRecordFormContainerComponent (DOM) — Unified Rail Filter, Whole-Rail Hide Empty, & Reset View', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function mountPeopleMoreRail(opts: MountOptions = {}) {
    const settings = opts.savedSettings ?? new Map<string, string>();
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockImplementation((key: string) => settings.get(key));
    vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation((key: string, value: string) => {
      settings.set(key, value);
    });

    const { peopleEntity, provider, spec } = buildPeopleFixtureData(
      opts.entityName,
      opts.includeTopLevelRelated ?? false,
      opts.includeSystemMetadata ?? true,
    );
    const counts = opts.counts ?? {};
    const record = { EntityInfo: peopleEntity, IsSaved: true } as unknown as BaseEntity;
    let widthMode: FormWidthMode = 'centered';
    let customOrder = false;
    const resetOrderSpy = vi.fn(() => { customOrder = false; });
    const setWidthSpy = vi.fn((mode: FormWidthMode) => { widthMode = mode; });

    const form = {
      record,
      EntityInfo: peopleEntity,
      searchFilter: opts.searchFilter ?? '',
      formContext: {},
      RecordReady: new Subject<void>(),
      RecordRefreshed: new Subject<unknown>(),
      hasCustomSectionOrder: () => customOrder,
      resetSectionOrder: resetOrderSpy,
      getFormWidthMode: () => widthMode,
      setFormWidthMode: setWidthSpy,
      onFilterChange: (term: string) => { form.searchFilter = term; },
      GetSectionRowCount: (key: string) => counts[key],
      PeekSectionRowCount: (key: string) => counts[key],
    } as unknown as BaseFormComponent & { setCustomOrder: (v: boolean) => void };
    form.setCustomOrder = (v: boolean) => { customOrder = v; };

    const fixture = renderComponentFixture(MjRecordFormContainerComponent, {
      imports: STUBS,
      declarations: [MjRecordFormContainerComponent],
      inputs: {
        Record: record,
        EntityInfo: peopleEntity,
        Provider: provider,
        FormComponent: form,
      },
      setup: (_instance, ref) => {
        const chrome = ref.injector.get(FormChromeCoordinator);
        chrome.Apply(spec);
        if (opts.moreExpanded !== undefined) {
          chrome.MoreExpanded = opts.moreExpanded;
        }
      },
    });

    // Simulate slot-mounted Deal team panel and baked Activity Sync Exclusions + System Metadata in live DOM
    const column = query(fixture, '.mj-forms-all-panels') as HTMLElement;
    const addDomPanel = (key: string, name: string, icon: string, variant: string) => {
      const panel = document.createElement('mj-collapsible-panel');
      panel.setAttribute('data-section-key', key);
      panel.setAttribute('data-section-name', name);
      panel.setAttribute('data-icon', icon);
      panel.setAttribute('data-variant', variant);
      column.appendChild(panel);
    };
    addDomPanel('deal-team', 'Deal team', 'fa-solid fa-users', 'related-entity');
    addDomPanel('activitySyncExclusions', 'Activity Sync Exclusions', 'fa-solid fa-ban', 'related-entity');
    if (opts.includeSystemMetadata !== false) {
      addDomPanel('systemMetadata', 'System Metadata', 'fa-solid fa-database', 'default');
    }
    if (opts.includeTopLevelRelated) {
      addDomPanel('overview', 'Overview', 'fa-solid fa-sparkles', 'default');
      addDomPanel('mJBizAppsSalesOrders', 'Orders', 'fa-solid fa-receipt', 'related-entity');
    }

    fixture.componentInstance.OnChromeRailExpand();
    fixture.detectChanges();
    return { fixture, settings, form, resetOrderSpy, setWidthSpy };
  }

  const toolbarOf = (f: ReturnType<typeof mountPeopleMoreRail>['fixture']): ToolbarStub =>
    f.debugElement.query(By.directive(ToolbarStub)).componentInstance as ToolbarStub;

  const firstClassLabels = (f: ReturnType<typeof mountPeopleMoreRail>['fixture']): string[] =>
    Array.from(f.nativeElement.querySelectorAll('.mj-forms-chrome-rail-item:not(.is-more-folder):not(.is-more-child) .mj-forms-chrome-rail-label'))
      .map((el) => (el as HTMLElement).textContent?.trim() ?? '');

  const moreLabels = (f: ReturnType<typeof mountPeopleMoreRail>['fixture']): string[] =>
    Array.from(f.nativeElement.querySelectorAll('.mj-forms-chrome-rail-item.is-more-child .mj-forms-chrome-rail-label'))
      .map((el) => (el as HTMLElement).textContent?.trim() ?? '');

  const groupHeaders = (f: ReturnType<typeof mountPeopleMoreRail>['fixture']): string[] =>
    Array.from(f.nativeElement.querySelectorAll('.mj-forms-chrome-rail-more-group-header'))
      .map((el) => (el as HTMLElement).textContent?.trim() ?? '');

  it('offers only visible rail targets and honors cancelled section activation through the agent directory', async () => {
    const { fixture } = mountPeopleMoreRail({
      includeTopLevelRelated: true, moreExpanded: false,
      counts: { mJBizAppsSalesOrders: 0, mJBizAppsMarketplaceInquiries: 2 }
    });
    const directory = fixture.debugElement.injector.get(AgentComponentDirectory);
    const result = await directory.Dispatch({ operation: 'describe' });
    const entries = result.Data?.Components;
    if (!Array.isArray(entries)) throw new Error('Missing directory');
    const component: string = entries.find(entry => entry.Type === 'recordForm')?.ID;
    expect(component).toBeTruthy();
    const show = (key: string) => directory.Dispatch({ operation: 'execute', action: 'showSection', component, parameters: { key } });
    expect((await show('mJBizAppsSalesOrders')).Success).toBe(false);
    const veto = fixture.componentInstance.BeforeSectionActivate.subscribe(event => { event.Cancel = true; });
    expect((await show('mJBizAppsMarketplaceInquiries')).Success).toBe(false);
    veto.unsubscribe();
    expect((await show('mJBizAppsMarketplaceInquiries')).Success).toBe(true);
    expect(fixture.componentInstance.ChromeActiveGroupKey).toBe('mJBizAppsMarketplaceInquiries');
    expect(fixture.componentInstance.EffectiveMoreExpanded).toBe(true);
    const search = await directory.Dispatch({ operation: 'execute', action: 'search', component, parameters: { text: 'Caller' } });
    expect(search.Success).toBe(true);
    expect(fixture.componentInstance.EffectiveSearchFilter).toBe('Caller');
    expect((await show('mJBizAppsMarketplaceInquiries')).Success).toBe(false);
  });

  it('projects authorized captions only from rendered labels in the current form', () => {
    const host = document.createElement('mj-record-form-container');
    host.innerHTML = `
      <mj-form-field data-field-name="Name"><label class="mj-forms-field-label">private text</label></mj-form-field>
      <mj-form-field data-field-name="Denied"><label class="mj-forms-field-label">private text</label></mj-form-field>
      <mj-form-field data-field-name="Hidden" hidden><label class="mj-forms-field-label"></label></mj-form-field>
      <mj-form-field data-field-name="Sensitive" data-mj-sensitive><label class="mj-forms-field-label"></label></mj-form-field>
      <mj-record-form-container><mj-form-field data-field-name="Nested"><label class="mj-forms-field-label"></label></mj-form-field></mj-record-form-container>`;
    host.querySelectorAll('label').forEach(label => {
      Object.defineProperty(label, 'getClientRects', { value: () => [new DOMRect()] });
      Object.defineProperty(label, 'checkVisibility', { value: () => true });
    });
    const permitted = vi.fn((name: string) => name === 'Denied' ? null : name);
    expect(VisibleFieldCaptions(host, permitted)).toEqual(['Name']);
    expect(permitted).toHaveBeenCalledTimes(2);
  });

  it('defaults HideEmptySections to true, hides 0-count sections across both top-level and More, and exposes zero-height header eye icon', () => {
    const { fixture: f } = mountPeopleMoreRail({
      includeTopLevelRelated: true,
      moreExpanded: true,
      counts: {
        overview: 0, // pure lead/field panel — never hidden
        identity: 0, // Details — never hidden
        mJBizAppsSalesOrders: 0, // top-level related entity with 0 rows — hidden!
        'deal-team': 4,
        mJBizAppsMarketplaceInquiries: 2,
        activitySyncExclusions: 0,
        mJBizAppsContactCenterCallerCredentials: 0,
        mJBizAppsContactCenterHumanAgents: 0,
        mJBizAppsMarketplaceInquiryMessages: 0,
        mJBizAppsMarketplaceListingOutcomes: 0,
        mJBizAppsTasksMeetingAgendaItems: 0,
        mJBizAppsTasksTaskCheckIns: 0,
      },
    });

    // Zero duplicate inline search box inside More
    expect(f.nativeElement.querySelector('.mj-forms-chrome-rail-more-controls')).toBeNull();
    expect(f.nativeElement.querySelector('.mj-forms-chrome-rail-more-filter-input')).toBeNull();

    // Default HideEmptySections is true: top-level Orders (0) and 7 empty More items are hidden (8 total)
    expect(f.componentInstance.HideEmptySections).toBe(true);
    expect(f.componentInstance.TotalHideableEmptyCount).toBe(8);
    expect(firstClassLabels(f)).toEqual(['Overview', 'Details']);
    expect(moreLabels(f)).toEqual(['Deal team', 'Inquiries', 'System Metadata']);

    // Toolbar receives synced inputs
    const tb = toolbarOf(f);
    expect(tb.HideEmptySections).toBe(true);
    expect(tb.HideableEmptyCount).toBe(8);

    // Zero-height eye icon sits in .mj-forms-chrome-rail-toolbar
    const eyeBtn = f.nativeElement.querySelector('.mj-forms-chrome-rail-toolbar .mj-forms-chrome-rail-hide-empty') as HTMLButtonElement;
    expect(eyeBtn).not.toBeNull();
    expect(eyeBtn.textContent?.trim()).toBe('');
    expect(eyeBtn.getAttribute('title')).toBe('Show 8 empty sections');
    expect(eyeBtn.getAttribute('aria-label')).toBe('Show 8 empty sections');
    expect(eyeBtn.getAttribute('aria-pressed')).toBe('true');
    expect(eyeBtn.classList.contains('is-hiding')).toBe(true);
    expect(eyeBtn.querySelector('i')?.classList.contains('fa-eye')).toBe(true);

    // Click eye icon to show all empty sections across the entire rail
    eyeBtn.click();
    f.detectChanges();
    expect(f.componentInstance.HideEmptySections).toBe(false);
    expect(firstClassLabels(f)).toEqual(['Overview', 'Details', 'Orders']);
    expect(moreLabels(f)).toEqual([
      'Deal team',
      'Inquiries',
      'Caller Credentials',
      'Human Agents',
      'Inquiry Messages',
      'Listing Outcomes',
      'Meeting Agenda Items',
      'Task Check Ins',
      'Activity Sync Exclusions',
      'System Metadata',
    ]);
    expect(groupHeaders(f)).toEqual([
      'With Records',
      'Contact Center',
      'Marketplace',
      'Tasks',
      'Other',
    ]);
    expect(eyeBtn.getAttribute('title')).toBe('Hide 8 empty sections');
    expect(eyeBtn.getAttribute('aria-label')).toBe('Hide 8 empty sections');
    expect(eyeBtn.getAttribute('aria-pressed')).toBe('false');
    expect(eyeBtn.querySelector('i')?.classList.contains('fa-eye-slash')).toBe(true);

    // Rich tooltips, count badges, and muted empty styling
    const callerRow = f.nativeElement.querySelector('[data-rail-key="mJBizAppsContactCenterCallerCredentials"]') as HTMLElement;
    expect(callerRow.getAttribute('title')).toBe('Contact Center · Caller Credentials');
    expect(callerRow.classList.contains('is-empty')).toBe(true);

    const ordersRow = f.nativeElement.querySelector('[data-rail-key="mJBizAppsSalesOrders"]') as HTMLElement;
    expect(ordersRow.classList.contains('is-empty')).toBe(true);

    const dealTeamRow = f.nativeElement.querySelector('[data-rail-key="deal-team"]') as HTMLElement;
    expect(dealTeamRow.classList.contains('is-empty')).toBe(false);
    expect(dealTeamRow.querySelector('.mj-forms-chrome-rail-count')?.textContent?.trim()).toBe('4');
  });

  it('hides the More folder cleanly when all More items are empty and hidden, and reveals them on eye toggle or search', () => {
    const { fixture: f } = mountPeopleMoreRail({
      includeSystemMetadata: false,
      moreExpanded: false,
      counts: {
        'deal-team': 0,
        activitySyncExclusions: 0,
        mJBizAppsContactCenterCallerCredentials: 0,
        mJBizAppsContactCenterHumanAgents: 0,
        mJBizAppsMarketplaceInquiries: 0,
        mJBizAppsMarketplaceInquiryMessages: 0,
        mJBizAppsMarketplaceListingOutcomes: 0,
        mJBizAppsTasksMeetingAgendaItems: 0,
        mJBizAppsTasksTaskCheckIns: 0,
      },
    });

    // All 9 More items are 0-count -> More folder is hidden cleanly
    expect(f.componentInstance.ChromeMoreFolder).toBeNull();
    expect(f.nativeElement.querySelector('.mj-forms-chrome-rail-item.is-more-folder')).toBeNull();

    // Searching surfaces matching empty More items AND auto-expands More without mutating MoreExpanded
    f.componentInstance.OnFilterChange('Contact Center');
    f.detectChanges();
    expect(f.componentInstance.MoreExpanded).toBe(false);
    expect(f.componentInstance.EffectiveMoreExpanded).toBe(true);
    expect(moreLabels(f)).toEqual(['Caller Credentials', 'Human Agents']);

    // Clearing filter returns More folder to hidden state and keeps MoreExpanded false
    f.componentInstance.OnFilterChange('');
    f.detectChanges();
    expect(f.componentInstance.MoreExpanded).toBe(false);
    expect(f.componentInstance.ChromeMoreFolder).toBeNull();

    // Toggling the eye icon reveals the More folder
    const eyeBtn = f.nativeElement.querySelector('.mj-forms-chrome-rail-hide-empty') as HTMLButtonElement;
    eyeBtn.click();
    f.detectChanges();
    expect(f.componentInstance.ChromeMoreFolder).not.toBeNull();
    expect(f.nativeElement.querySelector('.mj-forms-chrome-rail-item.is-more-folder')).not.toBeNull();
  });

  it('renders an active-filter chip below the rail toolbar, supports smart search-through-empty, and shows No matching sections without vanishing the rail', () => {
    const { fixture: f } = mountPeopleMoreRail({
      includeTopLevelRelated: true,
      moreExpanded: false,
      counts: {
        mJBizAppsSalesOrders: 0,
        'deal-team': 2,
        mJBizAppsContactCenterCallerCredentials: 0,
        mJBizAppsContactCenterHumanAgents: 0,
      },
    });

    // Initially no filter chip
    expect(f.nativeElement.querySelector('.mj-forms-chrome-rail-filter-chip')).toBeNull();
    expect(f.componentInstance.HideEmptySections).toBe(true);

    // Search via View -> Search sections... matches 0-count top-level Orders AND 0-count More items
    toolbarOf(f).FilterChange.emit('Orders');
    f.detectChanges();
    expect(firstClassLabels(f)).toEqual(['Orders']);
    const chip = f.nativeElement.querySelector('.mj-forms-chrome-rail-filter-chip') as HTMLElement;
    expect(chip).not.toBeNull();
    expect(chip.querySelector('.mj-forms-chrome-rail-filter-chip-text')?.textContent?.trim()).toBe('Orders');

    // Search matching More items auto-expands More WITHOUT mutating MoreExpanded
    f.componentInstance.OnFilterChange('Contact Center');
    f.detectChanges();
    expect(f.componentInstance.MoreExpanded).toBe(false);
    expect(f.componentInstance.EffectiveMoreExpanded).toBe(true);
    expect(moreLabels(f)).toEqual(['Caller Credentials', 'Human Agents']);

    // Non-matching filter keeps the rail visible and renders compact No matching sections with Clear
    f.componentInstance.OnFilterChange('zzzz-no-match');
    f.detectChanges();
    expect(f.nativeElement.querySelector('.mj-forms-chrome-rail')).not.toBeNull();
    const emptyState = f.nativeElement.querySelector('.mj-forms-chrome-rail-empty-state') as HTMLElement;
    expect(emptyState).not.toBeNull();
    expect(emptyState.textContent).toContain('No matching sections');

    // Clicking Clear restores the rail and removes the chip
    (emptyState.querySelector('.mj-forms-chrome-rail-empty-clear') as HTMLButtonElement).click();
    f.detectChanges();
    expect(f.componentInstance.EffectiveSearchFilter).toBe('');
    expect(f.nativeElement.querySelector('.mj-forms-chrome-rail-filter-chip')).toBeNull();
    expect(f.componentInstance.MoreExpanded).toBe(false);
  });

  it('uses singular tooltip and aria-label for 1 empty section', () => {
    const { fixture: f1 } = mountPeopleMoreRail({
      counts: {
        'deal-team': 3,
        activitySyncExclusions: 1,
        mJBizAppsContactCenterCallerCredentials: 1,
        mJBizAppsContactCenterHumanAgents: 2,
        mJBizAppsMarketplaceInquiries: 1,
        mJBizAppsMarketplaceInquiryMessages: 1,
        mJBizAppsMarketplaceListingOutcomes: 1,
        mJBizAppsTasksMeetingAgendaItems: 1,
        mJBizAppsTasksTaskCheckIns: 0,
      },
    });
    const eyeBtn = f1.nativeElement.querySelector('.mj-forms-chrome-rail-hide-empty') as HTMLButtonElement;
    expect(eyeBtn).not.toBeNull();
    expect(eyeBtn.getAttribute('title')).toBe('Show 1 empty section');
    expect(eyeBtn.getAttribute('aria-label')).toBe('Show 1 empty section');
    eyeBtn.click();
    f1.detectChanges();
    expect(eyeBtn.getAttribute('title')).toBe('Hide 1 empty section');
    expect(eyeBtn.getAttribute('aria-label')).toBe('Hide 1 empty section');
  });

  it('omits the rail-header eye button when TotalHideableEmptyCount is 0', () => {
    const { fixture: f0 } = mountPeopleMoreRail({
      counts: {
        'deal-team': 3,
        activitySyncExclusions: 1,
        mJBizAppsContactCenterCallerCredentials: 1,
        mJBizAppsContactCenterHumanAgents: 2,
        mJBizAppsMarketplaceInquiries: 1,
        mJBizAppsMarketplaceInquiryMessages: 1,
        mJBizAppsMarketplaceListingOutcomes: 1,
        mJBizAppsTasksMeetingAgendaItems: 1,
        mJBizAppsTasksTaskCheckIns: 1,
      },
    });
    expect(f0.nativeElement.querySelector('.mj-forms-chrome-rail-hide-empty')).toBeNull();
  });

  it('never hides the currently active 0-count section', () => {
    const { fixture: f } = mountPeopleMoreRail({
      moreExpanded: true,
      counts: {
        'deal-team': 3,
        mJBizAppsContactCenterCallerCredentials: 0,
        mJBizAppsContactCenterHumanAgents: 0,
      },
    });

    f.componentInstance.OnChromeGroupActivate('mJBizAppsContactCenterCallerCredentials');
    f.detectChanges();
    expect(moreLabels(f)).toContain('Caller Credentials');
    expect(moreLabels(f)).not.toContain('Human Agents');
  });

  it('resets all per-entity chrome & layout preferences on Reset view to defaults', () => {
    const { fixture: f, settings, form, resetOrderSpy, setWidthSpy } = mountPeopleMoreRail({
      includeTopLevelRelated: true,
      counts: { mJBizAppsSalesOrders: 0, 'deal-team': 2 },
    });

    // Customize every preference
    f.componentInstance.ChromeRailWidthPx = 310;
    f.componentInstance.OnChromeRailPinToggle(); // unpinned
    f.componentInstance.OnMoreFolderToggle(); // moreExpanded = true
    f.componentInstance.OnHideEmptySectionsChange(false); // hideEmpty = false
    f.componentInstance.OnFilterChange('Orders');
    f.componentInstance.OnWidthModeChange('full-width');
    form.setCustomOrder(true);
    f.detectChanges();

    // Trigger Reset view to defaults from toolbar
    toolbarOf(f).ResetViewRequested.emit();
    f.detectChanges();

    expect(f.componentInstance.ChromeRailWidthPx).toBe(FORM_CHROME_RAIL_WIDTH_DEFAULT);
    expect(f.componentInstance.ChromeRailPinned).toBe(true);
    expect(f.componentInstance.ChromeRailCollapsed).toBe(false);
    expect(f.componentInstance.MoreExpanded).toBe(false);
    expect(f.componentInstance.HideEmptySections).toBe(true);
    expect(f.componentInstance.EffectiveSearchFilter).toBe('');
    expect(f.componentInstance.EffectiveWidthMode).toBe('centered');
    expect(resetOrderSpy).toHaveBeenCalled();
    expect(setWidthSpy).toHaveBeenLastCalledWith('centered');

    const prefix = 'mj.formChrome.mj_bizapps_common: people.';
    expect(settings.get(`${prefix}railWidth`)).toBe(String(FORM_CHROME_RAIL_WIDTH_DEFAULT));
    expect(settings.get(`${prefix}railPinned`)).toBe('1');
    expect(settings.get(`${prefix}moreExpanded`)).toBe('0');
    expect(settings.get(`${prefix}hideEmpty`)).toBe('1');
    expect(settings.get(`${prefix}railFilter`)).toBe('');
  });

  it('isolates persisted railFilter and hideEmpty per entity between Entity A and Entity B', () => {
    const sharedSettings = new Map<string, string>();
    const { fixture: fA } = mountPeopleMoreRail({
      entityName: 'Entity A',
      savedSettings: sharedSettings,
      counts: { 'deal-team': 1, mJBizAppsContactCenterCallerCredentials: 0 },
    });
    fA.componentInstance.OnHideEmptySectionsChange(false);
    fA.componentInstance.OnFilterChange('Caller');
    fA.detectChanges();
    fA.destroy();
    TestBed.resetTestingModule();

    // Mount Entity B with the same UserInfoEngine store — should see defaults, NOT Entity A's settings
    const { fixture: fB } = mountPeopleMoreRail({
      entityName: 'Entity B',
      savedSettings: sharedSettings,
      counts: { 'deal-team': 1, mJBizAppsContactCenterCallerCredentials: 0 },
    });
    expect(fB.componentInstance.HideEmptySections).toBe(true);
    expect(fB.componentInstance.EffectiveSearchFilter).toBe('');
    fB.destroy();
    TestBed.resetTestingModule();

    // Re-mounting Entity A restores Entity A's persisted filter and hideEmpty = false
    const { fixture: fA2 } = mountPeopleMoreRail({
      entityName: 'Entity A',
      savedSettings: sharedSettings,
      counts: { 'deal-team': 1, mJBizAppsContactCenterCallerCredentials: 0 },
    });
    expect(fA2.componentInstance.HideEmptySections).toBe(false);
    expect(fA2.componentInstance.EffectiveSearchFilter).toBe('Caller');
  });

  it('resolves human display names in SectionManagerItems and matches toolbar search by domain/title', () => {
    const { fixture: f } = mountPeopleMoreRail({ counts: { 'deal-team': 1 }, searchFilter: 'Caller Credentials' });
    const names = f.componentInstance.SectionManagerItems.map((s) => s.SectionName);
    expect(names).toContain('Deal team');
    expect(names).toContain('Caller Credentials');
    expect(names).toContain('Inquiry Messages');
    expect(names.some((n) => n.includes('mJBizApps') || n === 'deal-team')).toBe(false);

    // Toolbar search matches unbaked stock grid by resolved display name
    expect(f.componentInstance.ChromeMoreItems.map((i) => i.Title)).toEqual(['Caller Credentials']);
  });
});
