import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ComponentFixture } from '@angular/core/testing';
import { RunView, type EntityInfo, type IMetadataProvider, type RunViewParams, type UserInfo } from '@memberjunction/core';
import { QueryEngine, ResourcePermissionEngine } from '@memberjunction/core-entities';
import { RenderComponentFixture, Query, QueryAll } from '@memberjunction/ng-test-utils';
import {
  ViewQueryPickerComponent,
  type ViewQueryPickerSelectionEvent,
} from '../lib/view-query-picker/view-query-picker.component';
import type {
  ViewQueryQueryInput,
  ViewQueryUserViewInput,
  ViewQueryViewTypeInput,
} from '../lib/view-query-picker/view-query-discovery.helper';

const RESTRICTED_USER_ID = '10000000-0000-0000-0000-000000000001';
const OTHER_USER_ID = '20000000-0000-0000-0000-000000000002';
const USER_VIEWS_RT_ID = '30000000-0000-0000-0000-000000000003';

describe('ViewQueryPickerComponent (DOM, WCAG 2.1 AA, Restricted-User Exclusion)', () => {
  const restrictedUser = { ID: RESTRICTED_USER_ID, Name: 'Restricted User', UserRoles: [] } as unknown as UserInfo;

  const mockProvider = {
    CurrentUser: restrictedUser,
    EntityByID: (id: string) =>
      ({
        ID: id,
        Name: id === 'ent-secret' ? 'SecretPayroll' : 'Orders',
        GetUserPermisions: () => ({ CanRead: id !== 'ent-secret' }),
      }) as unknown as EntityInfo,
    EntityByName: (name: string) =>
      ({
        ID: name === 'SecretPayroll' ? 'ent-secret' : 'ent-orders',
        Name: name,
        GetUserPermisions: () => ({ CanRead: name !== 'SecretPayroll' }),
      }) as unknown as EntityInfo,
    SearchEntity: vi.fn(async () => [
      // Vector search leaks unauthorized view — MUST still be excluded in DOM!
      { entityRecordDocumentId: 'doc-unauth', recordId: 'v-shared-no-perm', score: 0.99, matchType: 'semantic', components: { semantic: 0.99 } },
      { entityRecordDocumentId: 'doc-ok', recordId: 'v-owned-donut', score: 0.92, matchType: 'semantic', components: { semantic: 0.92 } },
    ]),
  } as unknown as IMetadataProvider;

  const viewTypes: ViewQueryViewTypeInput[] = [
    {
      ID: 'vt-chart',
      Name: 'Chart',
      DisplayName: 'Chart',
      Configuration: {
        PreviewMotifs: [
          { MatchField: 'chartType', MatchValue: 'donut', SubtypeLabel: 'Donut', PreviewSvg: '<svg viewBox="0 0 160 56"></svg>' },
        ],
      },
    },
    { ID: 'vt-gantt', Name: 'Gantt', DisplayName: 'Gantt' },
    {
      ID: 'vt-map',
      Name: 'Map',
      DisplayName: 'Map',
      Configuration: {
        PreviewMotifs: [
          { MatchField: 'renderMode', MatchValue: 'choropleth', SubtypeLabel: 'Choropleth', PreviewSvg: '<svg viewBox="0 0 160 56"></svg>' },
        ],
      },
    },
  ];

  const views: ViewQueryUserViewInput[] = [
    {
      ID: 'v-owned-donut',
      Name: 'My Donut Revenue',
      UserID: RESTRICTED_USER_ID,
      EntityID: 'ent-orders',
      Entity: 'Orders',
      Category: 'Sales',
      ViewTypeID: 'vt-chart',
      IsShared: false,
      DisplayState: JSON.stringify({ viewTypeConfigs: [{ viewTypeId: 'vt-chart', config: { chartType: 'donut' } }] }),
    },
    {
      ID: 'v-shared-allowed',
      Name: 'Shared Regional Map',
      UserID: OTHER_USER_ID,
      EntityID: 'ent-orders',
      Entity: 'Orders',
      Category: 'Geo',
      ViewTypeID: 'vt-map',
      IsShared: true,
      DisplayState: JSON.stringify({ viewTypeConfigs: [{ viewTypeId: 'vt-map', config: { renderMode: 'choropleth' } }] }),
    },
    {
      ID: 'v-unshared-other',
      Name: 'Forbidden Unshared View',
      UserID: OTHER_USER_ID,
      EntityID: 'ent-orders',
      Entity: 'Orders',
      ViewTypeID: 'vt-gantt',
      IsShared: false,
    },
    {
      ID: 'v-shared-no-perm',
      Name: 'Forbidden Shared No Perm',
      UserID: OTHER_USER_ID,
      EntityID: 'ent-orders',
      Entity: 'Orders',
      ViewTypeID: 'vt-gantt',
      IsShared: true,
    },
    {
      ID: 'v-noread-entity',
      Name: 'Forbidden No Read Entity',
      UserID: RESTRICTED_USER_ID,
      EntityID: 'ent-secret',
      Entity: 'SecretPayroll',
      ViewTypeID: 'vt-gantt',
      IsShared: false,
    },
  ];

  const queries: ViewQueryQueryInput[] = [
    {
      ID: 'q-approved-gantt',
      Name: 'Approved Delivery Plan',
      Status: 'Approved',
      Category: 'Ops',
      ViewTypeID: 'vt-gantt',
      UserHasRunPermissions: () => true,
    },
    {
      ID: 'q-pending-hidden',
      Name: 'Forbidden Pending Query',
      Status: 'Pending',
      Category: 'Ops',
      ViewTypeID: 'vt-gantt',
      UserHasRunPermissions: () => true,
    },
  ];

  beforeEach(() => {
    vi.spyOn(ResourcePermissionEngine, 'GetProviderInstance').mockReturnValue({
      ResourceTypeIdByName: (name: string | null | undefined) =>
        name?.trim().toLowerCase() === 'user views' ? USER_VIEWS_RT_ID : null,
      ResourceTypes: [{ ID: USER_VIEWS_RT_ID, Name: 'User Views', Entity: 'MJ: User Views' }],
      GetUserResourcePermissionLevel: (_rtId: string, recordId: string) =>
        recordId === 'v-shared-allowed' ? 'View' : null,
      Config: vi.fn(async () => undefined),
    } as unknown as ResourcePermissionEngine);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  function render(extraInputs: Record<string, unknown> = {}): ComponentFixture<ViewQueryPickerComponent> {
    return RenderComponentFixture(ViewQueryPickerComponent, {
      imports: [CommonModule, FormsModule],
      declarations: [ViewQueryPickerComponent],
      inputs: {
        Provider: mockProvider,
        CurrentUserOverride: restrictedUser,
        UserViewsSource: views,
        QueriesSource: queries,
        ViewTypesSource: viewTypes,
        AlwaysOpen: true,
        ...extraInputs,
      },
      autoDetect: true,
    });
  }

  it('excludes unshared, shared-without-ResourcePermission, no-Read-entity views and non-approved queries from rendered DOM listbox', () => {
    const f = render();
    const listboxText = Query(f, '[data-testid="vqp-listbox"]')?.textContent ?? '';

    expect(listboxText).toContain('My Donut Revenue');
    expect(listboxText).toContain('Shared Regional Map');
    expect(listboxText).toContain('Approved Delivery Plan');

    expect(listboxText).not.toContain('Forbidden Unshared View');
    expect(listboxText).not.toContain('Forbidden Shared No Perm');
    expect(listboxText).not.toContain('Forbidden No Read Entity');
    expect(listboxText).not.toContain('Forbidden Pending Query');

    // Preview motif badges for Chart · Donut, Map · Choropleth, Gantt
    expect(Query(f, '[data-testid="vqp-motif-v-owned-donut"]')?.textContent?.trim()).toBe('Chart · Donut');
    expect(Query(f, '[data-testid="vqp-motif-v-shared-allowed"]')?.textContent?.trim()).toBe('Map · Choropleth');
    expect(Query(f, '[data-testid="vqp-motif-q-approved-gantt"]')?.textContent?.trim()).toBe('Gantt');
  });

  it('provides full WCAG 2.1 AA combobox/listbox/option ARIA roles, keyboard navigation, and polite live-region announcements', () => {
    const emitted: ViewQueryPickerSelectionEvent[] = [];
    const f = render();
    f.componentInstance.ItemSelected.subscribe((e) => emitted.push(e));

    const input = Query(f, '[data-testid="vqp-search-input"]') as HTMLInputElement;
    const listbox = Query(f, '[data-testid="vqp-listbox"]') as HTMLElement;
    const live = Query(f, '[data-testid="vqp-live-region"]') as HTMLElement;

    expect(input.getAttribute('role')).toBe('combobox');
    expect(input.getAttribute('aria-expanded')).toBe('true');
    expect(input.getAttribute('aria-controls')).toBe(listbox.id);
    expect(listbox.getAttribute('role')).toBe('listbox');
    expect(live.getAttribute('role')).toBe('status');
    expect(live.getAttribute('aria-live')).toBe('polite');
    expect(live.textContent).toContain('3 results available');

    const options = QueryAll(f, '[role="option"]');
    expect(options).toHaveLength(3);

    // ArrowDown -> first option active -> aria-activedescendant updates
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    f.detectChanges();
    expect(input.getAttribute('aria-activedescendant')).toBe(options[0].id);

    // Enter selects active option
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    f.detectChanges();
    expect(emitted).toHaveLength(1);
    expect(emitted[0].Id).toBe('v-owned-donut');

    // ViewType filter lists all 13 built-in ViewTypes
    const vtSelect = Query(f, '[data-testid="vqp-filter-viewtype"]') as HTMLSelectElement;
    expect(vtSelect.options.length).toBe(14); // "All View Types" + 13 ViewTypes
  });

  it('runs debounced hybrid semantic search without leaking forbidden vector results', async () => {
    vi.useFakeTimers();
    const f = render();
    const input = Query(f, '[data-testid="vqp-search-input"]') as HTMLInputElement;

    input.value = 'donut';
    input.dispatchEvent(new Event('input'));
    f.detectChanges();

    await vi.advanceTimersByTimeAsync(250);
    f.detectChanges();

    const text = Query(f, '[data-testid="vqp-listbox"]')?.textContent ?? '';
    expect(text).toContain('My Donut Revenue');
    expect(text).not.toContain('Forbidden Shared No Perm');
    expect(f.componentInstance.UsedRemoteSemantic).toBe(true);
  });

  it('keeps the panel open when tabbing from the input to filters with AlwaysOpen=false, and closes on focusout or click outside', () => {
    const f = render({ AlwaysOpen: false });
    const input = Query(f, '[data-testid="vqp-search-input"]') as HTMLInputElement;

    // Closed initially
    expect(Query(f, '[data-testid="vqp-panel"]')).toBeNull();
    expect(input.getAttribute('aria-expanded')).toBe('false');

    // Focusing the input opens the panel
    input.dispatchEvent(new FocusEvent('focus'));
    f.detectChanges();
    expect(Query(f, '[data-testid="vqp-panel"]')).not.toBeNull();
    expect(input.getAttribute('aria-expanded')).toBe('true');

    // Tabbing from the input to an internal filter keeps the panel open
    const filterSelect = Query(f, '[data-testid="vqp-filter-viewtype"]') as HTMLSelectElement;
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    input.dispatchEvent(new FocusEvent('focusout', { relatedTarget: filterSelect, bubbles: true }));
    f.detectChanges();
    expect(f.componentInstance.IsOpen).toBe(true);
    expect(Query(f, '[data-testid="vqp-panel"]')).not.toBeNull();

    // Moving focus to an element outside the host closes the panel
    const outsideButton = document.createElement('button');
    document.body.appendChild(outsideButton);
    try {
      filterSelect.dispatchEvent(new FocusEvent('focusout', { relatedTarget: outsideButton, bubbles: true }));
      f.detectChanges();
      expect(f.componentInstance.IsOpen).toBe(false);
      expect(Query(f, '[data-testid="vqp-panel"]')).toBeNull();

      // Re-open, then click outside (mousedown on document body/outside element) closes the panel
      input.dispatchEvent(new FocusEvent('focus'));
      f.detectChanges();
      expect(f.componentInstance.IsOpen).toBe(true);

      outsideButton.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      f.detectChanges();
      expect(f.componentInstance.IsOpen).toBe(false);
      expect(Query(f, '[data-testid="vqp-panel"]')).toBeNull();
    } finally {
      outsideButton.remove();
    }
  });

  it('keeps the panel open when pressing non-focusable panel content or a scope chip (AlwaysOpen=false) and activates the chip', () => {
    const f = render({ AlwaysOpen: false });
    const input = Query(f, '[data-testid="vqp-search-input"]') as HTMLInputElement;

    // Open panel via focus
    input.dispatchEvent(new FocusEvent('focus'));
    f.detectChanges();
    const panel = Query(f, '[data-testid="vqp-panel"]') as HTMLElement;
    expect(panel).not.toBeNull();
    expect(panel.getAttribute('tabindex')).toBe('-1');

    // Pressing non-focusable panel padding/content focuses the panel (tabindex="-1"), keeping it open
    panel.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    input.dispatchEvent(new FocusEvent('focusout', { relatedTarget: panel, bubbles: true }));
    f.detectChanges();
    expect(f.componentInstance.IsOpen).toBe(true);
    expect(Query(f, '[data-testid="vqp-panel"]')).not.toBeNull();

    // Pressing a scope chip prevents input blur via mousedown.preventDefault(), keeps panel open, and activates the chip
    const myViewsChip = Query(f, '[data-testid="vqp-scope-my-views"]') as HTMLButtonElement;
    const mousedownEv = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    myViewsChip.dispatchEvent(mousedownEv);
    expect(mousedownEv.defaultPrevented).toBe(true);
    myViewsChip.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    f.detectChanges();

    expect(f.componentInstance.IsOpen).toBe(true);
    expect(Query(f, '[data-testid="vqp-panel"]')).not.toBeNull();
    expect(f.componentInstance.ScopeFilter).toBe('my-views');
    expect(myViewsChip.getAttribute('aria-pressed')).toBe('true');

    const listboxText = Query(f, '[data-testid="vqp-listbox"]')?.textContent ?? '';
    expect(listboxText).toContain('My Donut Revenue');
    expect(listboxText).not.toContain('Shared Regional Map');
  });

  it('pushes owned/shared ExtraFilter server-side on Reload() without a silent 500-row cap on MJ: User Views', async () => {
    const userWithQuote = { ID: "10000000-0000-0000-0000-00000000'001", Name: 'Quoted User', UserRoles: [] } as unknown as UserInfo;
    const runViewsSpy = vi.fn(async (params: RunViewParams[]) => params.map(() => ({ Success: true, Results: [] })));
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunViews: runViewsSpy,
    } as unknown as RunView);
    vi.spyOn(QueryEngine, 'GetProviderInstance').mockReturnValue({
      Queries: [],
      Config: vi.fn(async () => undefined),
    } as unknown as QueryEngine);

    const f = RenderComponentFixture(ViewQueryPickerComponent, {
      imports: [CommonModule, FormsModule],
      declarations: [ViewQueryPickerComponent],
      inputs: {
        Provider: mockProvider,
        CurrentUserOverride: userWithQuote,
        AlwaysOpen: true,
      },
      autoDetect: true,
    });
    await f.whenStable();
    await f.componentInstance.Reload();

    const lastCall = runViewsSpy.mock.calls[runViewsSpy.mock.calls.length - 1][0];
    const viewsReq = lastCall.find((r) => r.EntityName === 'MJ: User Views');
    expect(viewsReq).toBeDefined();
    expect(viewsReq?.ExtraFilter).toBe("UserID = '10000000-0000-0000-0000-00000000''001' OR IsShared = 1");
    expect(viewsReq?.MaxRows).toBeUndefined();

    // Mode='queries' skips MJ: User Views and MJ: User View Categories completely
    f.componentInstance.Mode = 'queries';
    await f.componentInstance.Reload();
    const queriesOnlyCall = runViewsSpy.mock.calls[runViewsSpy.mock.calls.length - 1][0];
    expect(queriesOnlyCall.find((r) => r.EntityName === 'MJ: User Views')).toBeUndefined();
    expect(queriesOnlyCall.find((r) => r.EntityName === 'MJ: User View Categories')).toBeUndefined();
    expect(queriesOnlyCall.find((r) => r.EntityName === 'MJ: Query Categories')).toBeDefined();
  });

  it('preserves semantic-only hits from the last hybrid search when scope or facet filters change', async () => {
    vi.useFakeTimers();
    const semanticProvider = {
      ...mockProvider,
      SearchEntity: vi.fn(async (params: { entityName: string }) => {
        if (params.entityName === 'MJ: User Views') {
          return [
            // Semantic-only hit for "territory" (does not lexically match "Shared Regional Map")
            { entityRecordDocumentId: 'doc-sem', recordId: 'v-shared-allowed', score: 0.94, matchType: 'semantic', components: { semantic: 0.94 } },
          ];
        }
        return [];
      }),
    } as unknown as IMetadataProvider;

    const f = render({ Provider: semanticProvider });
    const input = Query(f, '[data-testid="vqp-search-input"]') as HTMLInputElement;

    input.value = 'territory';
    input.dispatchEvent(new Event('input'));
    f.detectChanges();

    await vi.advanceTimersByTimeAsync(250);
    f.detectChanges();

    expect(f.componentInstance.UsedRemoteSemantic).toBe(true);
    expect(Query(f, '[data-testid="vqp-listbox"]')?.textContent).toContain('Shared Regional Map');

    // Applying scope filter keeps the semantic-only hit
    f.componentInstance.SelectScope('shared-views');
    f.detectChanges();
    expect(Query(f, '[data-testid="vqp-listbox"]')?.textContent).toContain('Shared Regional Map');

    // Applying a matching facet filter also keeps the semantic-only hit
    f.componentInstance.OnViewTypeFilterChange('Map');
    f.detectChanges();
    expect(Query(f, '[data-testid="vqp-listbox"]')?.textContent).toContain('Shared Regional Map');

    // Applying a non-matching scope filter hides it
    f.componentInstance.SelectScope('my-views');
    f.detectChanges();
    expect(f.componentInstance.DisplayedItems).toHaveLength(0);

    // Switching back to a matching scope restores the semantic-only hit from the cached hybrid result
    f.componentInstance.SelectScope('shared-views');
    f.detectChanges();
    expect(Query(f, '[data-testid="vqp-listbox"]')?.textContent).toContain('Shared Regional Map');
    expect(f.componentInstance.DisplayedItems[0].MatchType).toBe('semantic');
  });

  it('F-8a: ignores stale Reload() results when Mode flips mid-flight', async () => {
    let resolveStaleViews!: (res: Array<{ Success: boolean; Results: unknown[] }>) => void;
    const staleViewsPromise = new Promise<Array<{ Success: boolean; Results: unknown[] }>>((resolve) => {
      resolveStaleViews = resolve;
    });
    const freshQueriesResult = [
      { Success: true, Results: [{ ID: 'vt-grid', Name: 'Grid', DisplayName: 'Grid' }] },
      { Success: true, Results: [] },
    ];
    let callCount = 0;
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunViews: vi.fn(async () => {
        callCount++;
        return callCount === 1 ? staleViewsPromise : freshQueriesResult;
      }),
    } as unknown as RunView);
    vi.spyOn(QueryEngine, 'GetProviderInstance').mockReturnValue({
      Queries: [
        {
          ID: 'q-fresh',
          Name: 'Fresh Approved Query',
          Status: 'Approved',
          UserHasRunPermissions: () => true,
        },
      ],
      Config: vi.fn(async () => undefined),
    } as unknown as QueryEngine);

    const f = RenderComponentFixture(ViewQueryPickerComponent, {
      imports: [CommonModule, FormsModule],
      declarations: [ViewQueryPickerComponent],
      inputs: {
        Provider: mockProvider,
        CurrentUserOverride: restrictedUser,
        Mode: 'views',
        AlwaysOpen: true,
      },
      autoDetect: false,
    });
    f.detectChanges();
    // Kick off stale views reload (call #1 — pending)
    const staleReload = f.componentInstance.Reload();
    await Promise.resolve();

    // Flip Mode to 'queries' (call #2 — resolves immediately with q-fresh)
    f.componentInstance.Mode = 'queries';
    await new Promise((r) => setTimeout(r, 0));
    expect(f.componentInstance.AuthorizedItems.map((i) => i.Id)).toEqual(['q-fresh']);
    expect(f.componentInstance.IsLoading).toBe(false);

    // Now resolve the stale views reload with a view item — MUST be ignored
    resolveStaleViews([
      { Success: true, Results: [{ ID: 'vt-grid', Name: 'Grid', DisplayName: 'Grid' }] },
      {
        Success: true,
        Results: [
          {
            ID: 'v-stale',
            Name: 'Stale View',
            UserID: RESTRICTED_USER_ID,
            EntityID: 'ent-orders',
            Entity: 'Orders',
            ViewTypeID: 'vt-grid',
            IsShared: false,
          },
        ],
      },
      { Success: true, Results: [] },
    ]);
    await staleReload;

    expect(f.componentInstance.AuthorizedItems.map((i) => i.Id)).toEqual(['q-fresh']);
    expect(f.componentInstance.IsLoading).toBe(false);
    expect(f.componentInstance.LoadError).toBeNull();
  });

  it('F-8b: sets LoadError when RunViews returns viewsRes.Success === false', async () => {
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunViews: vi.fn(async (params: RunViewParams[]) =>
        params.map((p) =>
          p.EntityName === 'MJ: User Views'
            ? { Success: false, Results: [], ErrorMessage: 'Views query failed' }
            : { Success: true, Results: [] },
        ),
      ),
    } as unknown as RunView);
    vi.spyOn(QueryEngine, 'GetProviderInstance').mockReturnValue({
      Queries: [],
      Config: vi.fn(async () => undefined),
    } as unknown as QueryEngine);

    const f = RenderComponentFixture(ViewQueryPickerComponent, {
      imports: [CommonModule, FormsModule],
      declarations: [ViewQueryPickerComponent],
      inputs: {
        Provider: mockProvider,
        CurrentUserOverride: restrictedUser,
        Mode: 'views',
        AlwaysOpen: true,
      },
      autoDetect: false,
    });
    f.detectChanges();
    await f.componentInstance.Reload();

    expect(f.componentInstance.LoadError).toBe('Views query failed');
    expect(f.componentInstance.AuthorizedItems).toEqual([]);
    expect(f.componentInstance.DisplayedItems).toEqual([]);
    expect(f.componentInstance.IsLoading).toBe(false);
  });
});
