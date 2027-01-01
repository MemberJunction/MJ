import { describe, it, expect } from 'vitest';
import { Component, Input, Output, EventEmitter } from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  MJAccordionPanelComponent, MJAccordionTitleDirective,
  MJEmptyStateComponent, MJButtonDirective,
} from '@memberjunction/ng-ui-components';
import { renderComponentFixture, query, queryAll, text, capture, createFakeProvider } from '@memberjunction/ng-test-utils';
import { NavigationPanelComponent } from './navigation-panel.component';
import type { AppEntityGroup, FavoriteItem, RecentItem } from '../../models/explorer-state.interface';
import type { SavedViewCardModel } from '../../views-library/user-views-library.helper';
import type { EntityInfo } from '@memberjunction/core';
import { UUIDMap, UUIDSet } from '@memberjunction/global';

/**
 * DOM coverage for <mj-explorer-navigation-panel> (module-declared). The favorites/recent sections
 * are pure functions of the `favorites`/`recentItems` @Inputs (via the favoriteEntities /
 * favoriteRecords / filteredRecentItems getters); the collapse toggle and section headers just emit.
 * The entity tree loads via provider-backed configs, so `mj-tree` is STUBBED (a lightweight
 * standalone with matching selector + inputs/outputs) — we don't exercise it. The accordion body
 * uses eager <ng-content>, so section content renders regardless of Expanded. Rendering a fav/recent
 * item calls the icon getters, which read `ProviderToUse.Entities`, so we pass a fake `Provider`
 * (empty entity set → getters fall back to their default icon). Click-driven emissions re-render
 * fine; collapse is toggled via the `collapsed` @Input.
 */

@Component({ standalone: true, selector: 'mj-tree', template: '<div class="tree-stub"></div>' })
class TreeStub {
  @Input() BranchConfig: unknown; @Input() LeafConfig: unknown; @Input() SelectionMode = '';
  @Input() SelectableTypes = ''; @Input() SelectedIDs: string[] = []; @Input() ShowIcons = false;
  @Input() ShowExpandCollapseAll = false; @Input() AnimateExpandCollapse = false;
  @Input() EmptyMessage = ''; @Input() EmptyIcon = '';
  @Output() SelectionChange = new EventEmitter<unknown>();
}

const fav = (over: Partial<FavoriteItem> = {}): FavoriteItem =>
  ({ type: 'entity', entityName: 'Accounts', displayName: 'Accounts', ...over }) as FavoriteItem;

const recent = (over: Partial<RecentItem> = {}): RecentItem =>
  ({ entityName: 'Accounts', compositeKeyString: 'ID|1', displayName: 'Acme', timestamp: new Date(), ...over }) as RecentItem;

const render = (inputs: Record<string, unknown> = {}) =>
  renderComponentFixture(NavigationPanelComponent, {
    imports: [FormsModule, MJAccordionPanelComponent, MJAccordionTitleDirective, MJEmptyStateComponent, MJButtonDirective, TreeStub],
    declarations: [NavigationPanelComponent],
    inputs: { entities: [], favorites: [], recentItems: [], collapsed: false, Provider: createFakeProvider({ entities: [] }), ...inputs },
  });

describe('NavigationPanelComponent (DOM)', () => {
  it('shows the expanded panel content (not collapsed icons) when not collapsed', () => {
    const fixture = render({ collapsed: false });
    expect(query(fixture, '.panel-content')).not.toBeNull();
    expect(query(fixture, '.collapsed-icons')).toBeNull();
  });

  it('shows only the collapsed icon rail when collapsed', () => {
    const fixture = render({ collapsed: true });
    expect(query(fixture, '.collapsed-icons')).not.toBeNull();
    expect(query(fixture, '.panel-content')).toBeNull();
  });

  it('renders empty-states for favorites and recent when both are empty', () => {
    const fixture = render({ favorites: [], recentItems: [] });
    // Both the favorites and recent sections fall back to an empty-state.
    expect(queryAll(fixture, 'mj-empty-state').length).toBeGreaterThanOrEqual(2);
    expect(queryAll(fixture, '.nav-item').length).toBe(0);
  });

  it('renders a nav item per favorite and per recent item with its display name', () => {
    const fixture = render({
      favorites: [fav({ displayName: 'Accounts' }), fav({ type: 'record', entityName: 'Contacts', compositeKeyString: 'ID|9', displayName: 'Jane Doe' })],
      recentItems: [recent({ displayName: 'Acme Corp' })],
    });
    const labels = queryAll(fixture, '.nav-item-label').map((e) => e.textContent?.trim());
    expect(labels).toContain('Accounts');
    expect(labels).toContain('Jane Doe');
    expect(labels).toContain('Acme Corp');
  });

  it('shows the entities count badge reflecting the entities input', () => {
    // The badge only counts entities; keep the one field we do supply type-checked against
    // EntityInfo and seam-cast once at the binding site (`entities` is `EntityInfo[]`).
    const entities = [{ Name: 'A' }, { Name: 'B' }, { Name: 'C' }] satisfies Array<Pick<EntityInfo, 'Name'>> as unknown as EntityInfo[];
    const fixture = render({ entities });
    expect(fixture.nativeElement.textContent).toContain('3');
    expect(query(fixture, 'mj-tree')).not.toBeNull();
  });

  it('emits toggleCollapse when the collapse toggle is clicked', () => {
    const fixture = render({ collapsed: false });
    const emits = capture(fixture.componentInstance.toggleCollapse);
    (query(fixture, '.collapse-toggle') as HTMLButtonElement).click();
    expect(emits.length).toBe(1);
  });

  it('emits expandAndFocus with the section when a collapsed icon is clicked', () => {
    const fixture = render({ collapsed: true });
    const emits = capture<'favorites' | 'recent' | 'entities'>(fixture.componentInstance.expandAndFocus);
    (query(fixture, '.collapsed-icons .icon-btn') as HTMLButtonElement).click();
    expect(emits).toEqual(['favorites']);
  });

  it('emits selectRecord when a recent item is clicked', () => {
    const fixture = render({ recentItems: [recent({ entityName: 'Accounts', compositeKeyString: 'ID|42', displayName: 'Acme' })] });
    const emits = capture<{ entityName: string; recordId: string }>(fixture.componentInstance.selectRecord);
    (query(fixture, '.nav-item') as HTMLElement).click();
    expect(emits.length).toBe(1);
    expect(emits[0].entityName).toBe('Accounts');
  });

  it('renders Command Studio workspace nav, pinned views, rail mode switcher, and filters entities instantaneously', () => {
    const accounts = {
      ID: 'e0000000-0000-4000-8000-000000000001',
      Name: 'Accounts',
      DisplayNameOrName: 'Accounts',
      SchemaName: 'crm',
      Icon: 'fa-solid fa-building',
    } as unknown as EntityInfo;
    const contacts = {
      ID: 'e0000000-0000-4000-8000-000000000002',
      Name: 'Contacts',
      DisplayNameOrName: 'Contacts',
      SchemaName: 'crm',
      Icon: 'fa-solid fa-user',
    } as unknown as EntityInfo;
    const appGroup: AppEntityGroup = {
      applicationId: 'a0000000-0000-4000-8000-000000000001',
      applicationName: 'CRM',
      applicationIcon: 'fa-solid fa-briefcase',
      applicationColor: null,
      entities: [accounts, contacts],
      isExpanded: true,
    };
    const pinnedView = {
      ID: 'v0000000-0000-4000-8000-000000000001',
      Name: 'Top Accounts',
      EntityID: accounts.ID,
      EntityName: 'Accounts',
      EntityDisplayName: 'Accounts',
      ViewTypeKind: 'grid',
      ViewTypeLabel: 'Grid',
      ViewTypeIcon: 'fa-solid fa-table',
    } as unknown as SavedViewCardModel;

    const viewCounts = new UUIDMap<number>();
    viewCounts.Set(accounts.ID, 3);
    const favIds = new UUIDSet([accounts.ID]);

    const fixture = render({
      ShowWorkspaceNav: true,
      entities: [accounts, contacts],
      appEntityGroups: [appGroup],
      PinnedViews: [pinnedView],
      EntityViewCounts: viewCounts,
      FavoriteEntityIds: favIds,
      SharedViewsCount: 2,
      RailMode: 'apps',
    });

    // Workspace shortcuts + Pinned view item rendered
    expect(query(fixture, '[data-testid="rail-overview-btn"]')).not.toBeNull();
    expect(query(fixture, '[data-testid="rail-favorites-views-btn"]')).not.toBeNull();
    expect(query(fixture, '[data-testid="rail-shared-views-btn"]')).not.toBeNull();
    expect(fixture.nativeElement.textContent).toContain('Top Accounts');

    // Clicking Overview emits OverviewSelected
    const overviewEmits = capture(fixture.componentInstance.OverviewSelected);
    (query(fixture, '[data-testid="rail-overview-btn"]') as HTMLElement).click();
    expect(overviewEmits.length).toBe(1);

    // Clicking Pinned Views shortcut emits ViewsLibraryRequested('favorites')
    const viewsLibEmits = capture(fixture.componentInstance.ViewsLibraryRequested);
    (query(fixture, '[data-testid="rail-favorites-views-btn"]') as HTMLElement).click();
    expect(viewsLibEmits).toEqual(['favorites']);

    // Clicking mode button emits RailModeChanged
    const modeEmits = capture(fixture.componentInstance.RailModeChanged);
    fixture.componentInstance.SelectRailMode('flat');
    expect(modeEmits).toEqual(['flat']);

    // Instant rail search filters entity list
    fixture.componentInstance.EntitySearchTerm = 'cont';
    fixture.detectChanges();
    expect(fixture.componentInstance.FilteredRailEntities.map((e) => e.Name)).toEqual(['Contacts']);
    expect(fixture.componentInstance.FilteredRailAppGroups[0].entities.map((e) => e.Name)).toEqual(['Contacts']);

    // ActiveOverviewScope highlights the active workspace shortcut in the rail
    fixture.componentRef.setInput('ActiveOverviewScope', 'shared');
    fixture.detectChanges();
    expect(query(fixture, '[data-testid="rail-shared-views-btn"]')?.classList.contains('active')).toBe(true);
    expect(query(fixture, '[data-testid="rail-overview-btn"]')?.classList.contains('active')).toBe(false);
    expect(query(fixture, '[data-testid="rail-favorites-views-btn"]')?.classList.contains('active')).toBe(false);

    fixture.componentRef.setInput('ActiveOverviewScope', 'favorites');
    fixture.detectChanges();
    expect(query(fixture, '[data-testid="rail-favorites-views-btn"]')?.classList.contains('active')).toBe(true);
    expect(query(fixture, '[data-testid="rail-shared-views-btn"]')?.classList.contains('active')).toBe(false);

    fixture.componentRef.setInput('ActiveOverviewScope', 'all');
    fixture.detectChanges();
    expect(query(fixture, '[data-testid="rail-overview-btn"]')?.classList.contains('active')).toBe(true);
  });

  describe('Rail application group tree collapse/expand', () => {
    const makeEntity = (id: string, name: string): EntityInfo =>
      ({
        ID: id,
        Name: name,
        DisplayNameOrName: name,
        SchemaName: 'dbo',
        Icon: 'fa-solid fa-table',
      }) as unknown as EntityInfo;

    const makeGroup = (id: string, name: string, entities: EntityInfo[], isExpanded: boolean): AppEntityGroup => ({
      applicationId: id,
      applicationName: name,
      applicationIcon: 'fa-solid fa-folder',
      applicationColor: null,
      entities,
      isExpanded,
    });

    it('collapses and re-expands a pre-expanded group when parent controls state via AppGroupToggled', () => {
      const accounts = makeEntity('e0000000-0000-4000-8000-000000000001', 'Accounts');
      const crmGroup = makeGroup('a0000000-0000-4000-8000-000000000001', 'CRM', [accounts], true);

      const fixture = render({
        ShowWorkspaceNav: true,
        entities: [accounts],
        appEntityGroups: [crmGroup],
        RailMode: 'apps',
      });

      // Simulate parent DataExplorerDashboardComponent.ToggleAppGroup binding
      const emittedIds: string[] = [];
      const sub = fixture.componentInstance.AppGroupToggled.subscribe((groupId: string) => {
        emittedIds.push(groupId);
        if (crmGroup.applicationId === groupId) {
          crmGroup.isExpanded = !crmGroup.isExpanded;
        }
      });

      try {
        // Initially expanded: child entity list is visible
        expect(fixture.componentInstance.IsRailAppGroupExpanded(crmGroup)).toBe(true);
        expect(queryAll(fixture, '.nav-app-group-entities').length).toBe(1);

        // Click 1: collapses the pre-expanded group (previously stayed stuck open due to phase-lock)
        (query(fixture, '.nav-app-group-header') as HTMLElement).click();
        fixture.detectChanges();
        expect(emittedIds).toEqual([crmGroup.applicationId]);
        expect(crmGroup.isExpanded).toBe(false);
        expect(fixture.componentInstance.IsRailAppGroupExpanded(crmGroup)).toBe(false);
        expect(queryAll(fixture, '.nav-app-group-entities').length).toBe(0);

        // Click 2: re-expands the group
        (query(fixture, '.nav-app-group-header') as HTMLElement).click();
        fixture.detectChanges();
        expect(emittedIds).toEqual([crmGroup.applicationId, crmGroup.applicationId]);
        expect(crmGroup.isExpanded).toBe(true);
        expect(fixture.componentInstance.IsRailAppGroupExpanded(crmGroup)).toBe(true);
        expect(queryAll(fixture, '.nav-app-group-entities').length).toBe(1);
      } finally {
        sub.unsubscribe();
      }
    });

    it('collapses and re-expands a pre-expanded group in standalone mode without an AppGroupToggled listener', () => {
      const accounts = makeEntity('e0000000-0000-4000-8000-000000000001', 'Accounts');
      const crmGroup = makeGroup('a0000000-0000-4000-8000-000000000001', 'CRM', [accounts], true);

      const fixture = render({
        ShowWorkspaceNav: true,
        entities: [accounts],
        appEntityGroups: [crmGroup],
        RailMode: 'apps',
      });

      expect(fixture.componentInstance.AppGroupToggled.observed).toBe(false);
      expect(fixture.componentInstance.IsRailAppGroupExpanded(crmGroup)).toBe(true);
      expect(queryAll(fixture, '.nav-app-group-entities').length).toBe(1);

      // Click 1: collapses locally
      (query(fixture, '.nav-app-group-header') as HTMLElement).click();
      fixture.detectChanges();
      expect(fixture.componentInstance.IsRailAppGroupExpanded(crmGroup)).toBe(false);
      expect(queryAll(fixture, '.nav-app-group-entities').length).toBe(0);

      // Click 2: re-expands locally
      (query(fixture, '.nav-app-group-header') as HTMLElement).click();
      fixture.detectChanges();
      expect(fixture.componentInstance.IsRailAppGroupExpanded(crmGroup)).toBe(true);
      expect(queryAll(fixture, '.nav-app-group-entities').length).toBe(1);
    });

    it('ToggleAllRailAppGroups collapses when 1 of 3 groups is expanded, then expands all 3 on next click', () => {
      const e1 = makeEntity('e0000000-0000-4000-8000-000000000001', 'Accounts');
      const e2 = makeEntity('e0000000-0000-4000-8000-000000000002', 'Invoices');
      const e3 = makeEntity('e0000000-0000-4000-8000-000000000003', 'Users');
      const groups: AppEntityGroup[] = [
        makeGroup('a0000000-0000-4000-8000-000000000001', 'CRM', [e1], true),
        makeGroup('a0000000-0000-4000-8000-000000000002', 'Finance', [e2], false),
        makeGroup('a0000000-0000-4000-8000-000000000003', 'Admin', [e3], false),
      ];

      const fixture = render({
        ShowWorkspaceNav: true,
        entities: [e1, e2, e3],
        appEntityGroups: groups,
        RailMode: 'apps',
      });

      const sub = fixture.componentInstance.AppGroupToggled.subscribe((groupId: string) => {
        const match = groups.find((g) => g.applicationId === groupId);
        if (match) {
          match.isExpanded = !match.isExpanded;
        }
      });

      try {
        const toggleAllBtn = query(fixture, '.rail-mode-row button[mjButton]') as HTMLButtonElement;
        expect(toggleAllBtn).not.toBeNull();
        expect(toggleAllBtn.getAttribute('aria-label')).toBe('Collapse all applications');
        expect(queryAll(fixture, '.nav-app-group-entities').length).toBe(1);

        // First click: collapses the single open group -> 0 expanded
        toggleAllBtn.click();
        fixture.detectChanges();
        expect(groups.map((g) => g.isExpanded)).toEqual([false, false, false]);
        expect(queryAll(fixture, '.nav-app-group-entities').length).toBe(0);
        expect(toggleAllBtn.getAttribute('aria-label')).toBe('Expand all applications');

        // Second click: expands all 3 groups -> 3 expanded
        toggleAllBtn.click();
        fixture.detectChanges();
        expect(groups.map((g) => g.isExpanded)).toEqual([true, true, true]);
        expect(queryAll(fixture, '.nav-app-group-entities').length).toBe(3);
        expect(toggleAllBtn.getAttribute('aria-label')).toBe('Collapse all applications');
      } finally {
        sub.unsubscribe();
      }
    });
  });

  describe('Accessibility semantics and keyboard independence', () => {
    const makeEntity = (id: string, name: string): EntityInfo =>
      ({
        ID: id,
        Name: name,
        DisplayNameOrName: name,
        SchemaName: 'crm',
        Icon: 'fa-solid fa-table',
      }) as unknown as EntityInfo;

    it('renders rail entity rows with sibling select and star buttons (no nested role="button") and accurate ARIA states', () => {
      const accounts = makeEntity('e0000000-0000-4000-8000-000000000001', 'Accounts');
      const contacts = makeEntity('e0000000-0000-4000-8000-000000000002', 'Contacts');
      const crmGroup: AppEntityGroup = {
        applicationId: 'a0000000-0000-4000-8000-000000000001',
        applicationName: 'CRM',
        applicationIcon: 'fa-solid fa-briefcase',
        applicationColor: null,
        entities: [accounts, contacts],
        isExpanded: true,
      };
      const favIds = new UUIDSet([accounts.ID]);

      const fixture = render({
        ShowWorkspaceNav: true,
        entities: [accounts, contacts],
        appEntityGroups: [crmGroup],
        selectedEntityName: 'Accounts',
        FavoriteEntityIds: favIds,
        RailMode: 'apps',
      });

      // Rail mode buttons expose aria-pressed
      expect(query(fixture, '[data-testid="rail-mode-apps"]')?.getAttribute('aria-pressed')).toBe('true');
      expect(query(fixture, '[data-testid="rail-mode-favs"]')?.getAttribute('aria-pressed')).toBe('false');
      expect(query(fixture, '[data-testid="rail-mode-flat"]')?.getAttribute('aria-pressed')).toBe('false');

      // Workspace shortcuts are native buttons
      expect(query(fixture, '[data-testid="rail-overview-btn"]')?.tagName).toBe('BUTTON');
      expect(query(fixture, '[data-testid="rail-favorites-views-btn"]')?.tagName).toBe('BUTTON');
      expect(query(fixture, '[data-testid="rail-shared-views-btn"]')?.tagName).toBe('BUTTON');

      // Group header is a native button with aria-expanded
      const groupHeader = query(fixture, '.nav-app-group-header') as HTMLButtonElement;
      expect(groupHeader.tagName).toBe('BUTTON');
      expect(groupHeader.getAttribute('aria-expanded')).toBe('true');

      // Entity rows have NO role="button" or tabindex on the wrapper; select and star are sibling buttons
      const rows = queryAll(fixture, '[data-testid="rail-entity-row"]');
      expect(rows).toHaveLength(2);
      const firstRow = rows[0];
      expect(firstRow.getAttribute('role')).toBeNull();
      expect(firstRow.getAttribute('tabindex')).toBeNull();

      const selectBtn = firstRow.querySelector('[data-testid="rail-entity-select-btn"]') as HTMLButtonElement;
      const starBtn = firstRow.querySelector('[data-testid="rail-entity-star-btn"]') as HTMLButtonElement;
      expect(selectBtn.tagName).toBe('BUTTON');
      expect(starBtn.tagName).toBe('BUTTON');
      expect(selectBtn.contains(starBtn)).toBe(false);
      expect(selectBtn.getAttribute('aria-current')).toBe('page');
      expect(starBtn.getAttribute('aria-pressed')).toBe('true');
      expect(starBtn.getAttribute('aria-label')).toBe('Favorite Accounts');

      // Clicking or pressing Enter on the star button does NOT trigger entity selection
      const selectedEmits = capture(fixture.componentInstance.entitySelected);
      const favoriteEmits = capture(fixture.componentInstance.EntityFavoriteToggled);
      starBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      starBtn.click();
      expect(favoriteEmits).toHaveLength(1);
      expect(selectedEmits).toHaveLength(0);

      // Clicking the select button triggers entity selection cleanly
      selectBtn.click();
      expect(selectedEmits).toHaveLength(1);

      // Switching to flat (A-Z) mode updates aria-pressed and preserves sibling button structure
      (query(fixture, '[data-testid="rail-mode-flat"]') as HTMLButtonElement).click();
      fixture.detectChanges();
      expect(query(fixture, '[data-testid="rail-mode-flat"]')?.getAttribute('aria-pressed')).toBe('true');
      expect(query(fixture, '[data-testid="rail-mode-apps"]')?.getAttribute('aria-pressed')).toBe('false');
      const flatRow = query(fixture, '[data-testid="rail-entity-row"]')!;
      expect(flatRow.getAttribute('role')).toBeNull();
      expect(flatRow.querySelector('[data-testid="rail-entity-select-btn"]')?.tagName).toBe('BUTTON');
      expect(flatRow.querySelector('[data-testid="rail-entity-star-btn"]')?.tagName).toBe('BUTTON');
      expect(flatRow.querySelector('[data-testid="rail-entity-star-btn"]')?.getAttribute('aria-label')).toMatch(/^Favorite /);
    });

    it('provides aria-label attributes on collapsed rail icon buttons and rail search input', () => {
      const fixture = render({ ShowWorkspaceNav: true, collapsed: false });
      expect(query(fixture, '[data-testid="rail-entity-search"]')?.getAttribute('aria-label')).toBe(
        'Filter 0 entities or views'
      );

      fixture.componentRef.setInput('collapsed', true);
      fixture.detectChanges();
      const iconBtns = queryAll(fixture, '.collapsed-icons .icon-btn');
      expect(iconBtns.length).toBeGreaterThan(0);
      expect(iconBtns.every((btn) => Boolean(btn.getAttribute('aria-label')))).toBe(true);
    });
  });
});
