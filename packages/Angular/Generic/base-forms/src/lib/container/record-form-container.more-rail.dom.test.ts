import { describe, it, expect, vi } from 'vitest';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { Subject } from 'rxjs';
import { EntityInfo, type BaseEntity, type IMetadataProvider } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { renderComponentFixture, query } from '@memberjunction/ng-test-utils';
import { MjRecordFormContainerComponent } from './record-form-container.component';
import { FormChromeCoordinator } from '../chrome/form-chrome-coordinator.service';
import { DETAILS_SECTION_KEY, MORE_SECTION_KEY, type FormChromeSpec } from '../chrome/form-chrome';
import type { BaseFormComponent } from '../base-form-component';
import type { FormPanelSlot } from '../panel-slot/base-form-panel';
import type { FormContext } from '../types/form-types';

@Component({ standalone: true, selector: 'mj-form-toolbar', template: '' })
class ToolbarStub {
  @Input() Record: unknown; @Input() EditMode = false; @Input() UserCanEdit = false; @Input() UserCanDelete = false;
  @Input() IsFavorite = false; @Input() FavoriteInitDone = false; @Input() IsDirty = false; @Input() DirtyFieldNames: unknown;
  @Input() ListCount = 0; @Input() TagCount = 0; @Input() LinksOpen = false; @Input() LinkCount = 0; @Input() CommentsOpen = false; @Input() CommentCount = 0; @Input() ConflictCount = 0; @Input() AttachmentCount = 0; @Input() AttachmentsAvailable = false; @Input() IsAttachmentsPanelOpen = false; @Input() VersionCount = 0; @Input() EntityInfo: unknown; @Input() Config: unknown;
  @Input() IsSaving = false; @Input() IsRefreshing = false; @Input() VisibleSectionCount = 0; @Input() TotalSectionCount = 0; @Input() ExpandedSectionCount = 0;
  @Input() SearchFilter = ''; @Input() ShowEmptyFields = false; @Input() WidthMode = ''; @Input() HasCustomSectionOrder = false;
  @Input() Variants: unknown; @Input() CurrentVariantID: unknown; @Input() FormModeSwitch: unknown;
  @Input() RegisteredItems: unknown; @Input() ItemOverrides: unknown; @Input() FormComponent: unknown;
  @Input() ChromeLayout = 'accordion';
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

function buildPeopleFixtureData() {
  const relatedSpecs = [
    { id: '10000000-0000-0000-0000-000000000001', name: 'MJ_BizApps_ContactCenter: Caller Credentials', schema: 'MJ_BizApps_ContactCenter', icon: 'fa-solid fa-key' },
    { id: '10000000-0000-0000-0000-000000000002', name: 'MJ_BizApps_ContactCenter: Human Agents', schema: 'MJ_BizApps_ContactCenter', icon: 'fa-solid fa-headset' },
    { id: '10000000-0000-0000-0000-000000000003', name: 'MJ_BizApps_Marketplace: Inquiries', schema: 'MJ_BizApps_Marketplace', icon: 'fa-solid fa-circle-question' },
    { id: '10000000-0000-0000-0000-000000000004', name: 'MJ_BizApps_Marketplace: Inquiry Messages', schema: 'MJ_BizApps_Marketplace', icon: 'fa-solid fa-comments' },
    { id: '10000000-0000-0000-0000-000000000005', name: 'MJ_BizApps_Marketplace: Listing Outcomes', schema: 'MJ_BizApps_Marketplace', icon: 'fa-solid fa-flag-checkered' },
    { id: '10000000-0000-0000-0000-000000000006', name: 'MJ_BizApps_Tasks: Meeting Agenda Items', schema: 'MJ_BizApps_Tasks', icon: 'fa-solid fa-list-ol' },
    { id: '10000000-0000-0000-0000-000000000007', name: 'MJ_BizApps_Tasks: Task Check Ins', schema: 'MJ_BizApps_Tasks', icon: 'fa-solid fa-check-double' },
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
    Name: 'MJ_BizApps_Common: People',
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
    'systemMetadata',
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

  const spec: FormChromeSpec = {
    Layout: 'left-nav',
    Groups: [
      { Key: DETAILS_SECTION_KEY, Title: 'Details', Icon: 'fa-solid fa-id-card', SectionKeys: ['identity'], IsMore: false },
      { Key: MORE_SECTION_KEY, Title: 'More', Icon: 'fa-solid fa-folder', SectionKeys: moreKeys, IsMore: true },
    ],
    RelatedRoles: new Map(),
    MoreSectionKeys: moreKeys,
  };

  return { peopleEntity, provider, spec, moreKeys };
}

describe('MjRecordFormContainerComponent (DOM) — Left-Rail More UX', () => {
  function mountPeopleMoreRail(counts: Record<string, number> = {}, searchFilter = '') {
    vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
    const { peopleEntity, provider, spec } = buildPeopleFixtureData();
    const record = { EntityInfo: peopleEntity, IsSaved: true } as unknown as BaseEntity;
    const form = {
      record,
      EntityInfo: peopleEntity,
      searchFilter,
      formContext: {},
      RecordReady: new Subject<void>(),
      RecordRefreshed: new Subject<unknown>(),
      hasCustomSectionOrder: () => false,
      GetSectionRowCount: (key: string) => counts[key],
      PeekSectionRowCount: (key: string) => counts[key],
    } as unknown as BaseFormComponent;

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
        chrome.MoreExpanded = true;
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
    addDomPanel('systemMetadata', 'System Metadata', 'fa-solid fa-database', 'default');

    fixture.componentInstance.OnChromeRailExpand();
    fixture.detectChanges();
    return fixture;
  }

  const moreLabels = (f: ReturnType<typeof mountPeopleMoreRail>): string[] =>
    Array.from(f.nativeElement.querySelectorAll('.mj-forms-chrome-rail-item.is-more-child .mj-forms-chrome-rail-label'))
      .map((el) => (el as HTMLElement).textContent?.trim() ?? '');

  const groupHeaders = (f: ReturnType<typeof mountPeopleMoreRail>): string[] =>
    Array.from(f.nativeElement.querySelectorAll('.mj-forms-chrome-rail-more-group-header'))
      .map((el) => (el as HTMLElement).textContent?.trim() ?? '');

  it('resolves human display names, tooltips, icons, populated-first band, domain headers, and bottom-pinned System Metadata', () => {
    const f = mountPeopleMoreRail({
      'deal-team': 4,
      mJBizAppsMarketplaceInquiries: 2,
      activitySyncExclusions: 0,
      mJBizAppsContactCenterCallerCredentials: 0,
      mJBizAppsContactCenterHumanAgents: 0,
      mJBizAppsMarketplaceInquiryMessages: 0,
      mJBizAppsMarketplaceListingOutcomes: 0,
      mJBizAppsTasksMeetingAgendaItems: 0,
      mJBizAppsTasksTaskCheckIns: 0,
    });

    const labels = moreLabels(f);
    // Zero raw internal keys anywhere in the More rail
    expect(labels.some((l) => l.includes('mJBizApps') || l === 'deal-team')).toBe(false);
    expect(labels).toEqual([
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

    // Hairline divider sits directly before System Metadata
    const divider = f.nativeElement.querySelector('.mj-forms-chrome-rail-more-divider');
    expect(divider).not.toBeNull();

    // Rich tooltips, count badges, and empty de-emphasis class
    const callerRow = f.nativeElement.querySelector('[data-rail-key="mJBizAppsContactCenterCallerCredentials"]') as HTMLElement;
    expect(callerRow.getAttribute('title')).toBe('Contact Center · Caller Credentials');
    expect(callerRow.classList.contains('is-empty')).toBe(true);
    expect(callerRow.querySelector('.mj-forms-chrome-rail-count')).toBeNull();

    const dealTeamRow = f.nativeElement.querySelector('[data-rail-key="deal-team"]') as HTMLElement;
    expect(dealTeamRow.classList.contains('is-empty')).toBe(false);
    expect(dealTeamRow.querySelector('.mj-forms-chrome-rail-count')?.textContent?.trim()).toBe('4');
    expect(dealTeamRow.querySelector('i.fa-users')).not.toBeNull();

    const sysMetaRow = f.nativeElement.querySelector('[data-rail-key="systemMetadata"]') as HTMLElement;
    expect(sysMetaRow.classList.contains('is-always-more')).toBe(true);
    expect(sysMetaRow.classList.contains('is-empty')).toBe(false);
  });

  it('filters More items inline by title or domain without collapsing More, and supports Clear', () => {
    const f = mountPeopleMoreRail({
      'deal-team': 2,
      mJBizAppsContactCenterCallerCredentials: 0,
      mJBizAppsContactCenterHumanAgents: 0,
    });

    const input = f.nativeElement.querySelector('.mj-forms-chrome-rail-more-filter-input') as HTMLInputElement;
    expect(input).not.toBeNull();

    input.click();
    expect(f.componentInstance.MoreExpanded).toBe(true);

    input.value = 'Contact Center';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    f.detectChanges();
    expect(moreLabels(f)).toEqual(['Caller Credentials', 'Human Agents']);

    // Clear button restores full list
    const clearBtn = f.nativeElement.querySelector('.mj-forms-chrome-rail-more-filter-clear') as HTMLButtonElement;
    expect(clearBtn).not.toBeNull();
    clearBtn.click();
    f.detectChanges();
    expect(f.componentInstance.MoreFilterText).toBe('');
    expect(moreLabels(f).length).toBe(10);

    // Non-matching filter renders empty state with Clear button
    input.value = 'zzzz-no-match';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    f.detectChanges();
    expect(moreLabels(f)).toEqual([]);
    const emptyState = f.nativeElement.querySelector('.mj-forms-chrome-rail-more-empty-state') as HTMLElement;
    expect(emptyState?.textContent).toContain('No matching sections');

    (emptyState.querySelector('.mj-forms-chrome-rail-more-empty-clear') as HTMLButtonElement).click();
    f.detectChanges();
    expect(moreLabels(f).length).toBe(10);
  });

  it('renders a compact icon-only Hide/Show empty toggle alongside the filter input and preserves populated, active, and System Metadata items', () => {
    const f = mountPeopleMoreRail({
      'deal-team': 3,
      activitySyncExclusions: 0,
      mJBizAppsContactCenterCallerCredentials: 0,
      mJBizAppsContactCenterHumanAgents: 0,
      mJBizAppsMarketplaceInquiries: 0,
      mJBizAppsMarketplaceInquiryMessages: 0,
      mJBizAppsMarketplaceListingOutcomes: 0,
      mJBizAppsTasksMeetingAgendaItems: 0,
      mJBizAppsTasksTaskCheckIns: 0,
    });

    // Activate one 0-count item to verify it is never hidden
    f.componentInstance.OnChromeGroupActivate('mJBizAppsContactCenterCallerCredentials');
    f.detectChanges();

    const controls = f.nativeElement.querySelector('.mj-forms-chrome-rail-more-controls') as HTMLElement;
    expect(controls).not.toBeNull();
    const filterInput = controls.querySelector('.mj-forms-chrome-rail-more-filter-input') as HTMLInputElement;
    const toggle = controls.querySelector('.mj-forms-chrome-rail-more-empty-toggle') as HTMLButtonElement;
    expect(filterInput).not.toBeNull();
    expect(toggle).not.toBeNull();

    // Icon-only button: no visible text content
    expect(toggle.textContent?.trim()).toBe('');
    expect(toggle.getAttribute('title')).toBe('Hide 7 empty sections');
    expect(toggle.getAttribute('aria-label')).toBe('Hide 7 empty sections');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(toggle.classList.contains('is-hiding')).toBe(false);
    expect(toggle.querySelector('i')?.classList.contains('fa-eye-slash')).toBe(true);
    expect(toggle.querySelector('i')?.classList.contains('fa-eye')).toBe(false);

    toggle.click();
    f.detectChanges();
    expect(toggle.textContent?.trim()).toBe('');
    expect(toggle.getAttribute('title')).toBe('Show 7 empty sections');
    expect(toggle.getAttribute('aria-label')).toBe('Show 7 empty sections');
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(toggle.classList.contains('is-hiding')).toBe(true);
    expect(toggle.querySelector('i')?.classList.contains('fa-eye')).toBe(true);
    expect(toggle.querySelector('i')?.classList.contains('fa-eye-slash')).toBe(false);
    expect(moreLabels(f)).toEqual(['Deal team', 'Caller Credentials', 'System Metadata']);

    toggle.click();
    f.detectChanges();
    expect(toggle.getAttribute('title')).toBe('Hide 7 empty sections');
    expect(toggle.getAttribute('aria-label')).toBe('Hide 7 empty sections');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(toggle.classList.contains('is-hiding')).toBe(false);
    expect(toggle.querySelector('i')?.classList.contains('fa-eye-slash')).toBe(true);
    expect(moreLabels(f).length).toBe(10);
  });

  it('uses singular tooltip and aria-label when exactly 1 empty section can be hidden', () => {
    const f = mountPeopleMoreRail({
      'deal-team': 3,
      activitySyncExclusions: 1,
      mJBizAppsContactCenterCallerCredentials: 1,
      mJBizAppsContactCenterHumanAgents: 2,
      mJBizAppsMarketplaceInquiries: 1,
      mJBizAppsMarketplaceInquiryMessages: 1,
      mJBizAppsMarketplaceListingOutcomes: 1,
      mJBizAppsTasksMeetingAgendaItems: 1,
      mJBizAppsTasksTaskCheckIns: 0,
    });

    const toggle = f.nativeElement.querySelector('.mj-forms-chrome-rail-more-empty-toggle') as HTMLButtonElement;
    expect(toggle).not.toBeNull();
    expect(toggle.textContent?.trim()).toBe('');
    expect(toggle.getAttribute('title')).toBe('Hide 1 empty section');
    expect(toggle.getAttribute('aria-label')).toBe('Hide 1 empty section');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');

    toggle.click();
    f.detectChanges();
    expect(toggle.getAttribute('title')).toBe('Show 1 empty section');
    expect(toggle.getAttribute('aria-label')).toBe('Show 1 empty section');
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
  });

  it('omits the empty-toggle icon button when EmptyCount is 0 while keeping the filter input', () => {
    const f = mountPeopleMoreRail({
      'deal-team': 3,
      activitySyncExclusions: 1,
      mJBizAppsContactCenterCallerCredentials: 1,
      mJBizAppsContactCenterHumanAgents: 2,
      mJBizAppsMarketplaceInquiries: 1,
      mJBizAppsMarketplaceInquiryMessages: 1,
      mJBizAppsMarketplaceListingOutcomes: 1,
      mJBizAppsTasksMeetingAgendaItems: 1,
      mJBizAppsTasksTaskCheckIns: 1,
    });

    const controls = f.nativeElement.querySelector('.mj-forms-chrome-rail-more-controls') as HTMLElement;
    expect(controls).not.toBeNull();
    expect(controls.querySelector('.mj-forms-chrome-rail-more-filter-input')).not.toBeNull();
    expect(controls.querySelector('.mj-forms-chrome-rail-more-empty-toggle')).toBeNull();
  });

  it('resolves human display names in SectionManagerItems and matches toolbar search by domain/title', () => {
    const f = mountPeopleMoreRail({ 'deal-team': 1 }, 'Caller Credentials');
    const names = f.componentInstance.SectionManagerItems.map((s) => s.SectionName);
    expect(names).toContain('Deal team');
    expect(names).toContain('Caller Credentials');
    expect(names).toContain('Inquiry Messages');
    expect(names.some((n) => n.includes('mJBizApps') || n === 'deal-team')).toBe(false);

    // Toolbar search matches unbaked stock grid by resolved display name
    expect(f.componentInstance.ChromeMoreItems.map((i) => i.Title)).toEqual(['Caller Credentials']);
  });
});
