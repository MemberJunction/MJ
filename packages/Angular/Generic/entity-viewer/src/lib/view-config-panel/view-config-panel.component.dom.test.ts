import { Component } from '@angular/core';
import { By } from '@angular/platform-browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EntityFieldInfo, EntityInfo } from '@memberjunction/core';
import type { MJUserViewEntityExtended, MJViewTypeEntity } from '@memberjunction/core-entities';
import { MJGlobal } from '@memberjunction/global';
import type { ViewTypeConfiguration } from '@memberjunction/viewing-core';
import { capture, createFakeProvider, query, queryAll, renderComponentFixture } from '@memberjunction/ng-test-utils';
import { EntityViewerModule } from '../../module';
import {
  BaseViewConfigTabPlugin,
  BaseViewCustomPropSheet,
  ChartViewType,
  GridViewType,
  type IViewTypeDescriptor,
  ViewTypeEngine,
} from '../view-types';
import { ViewWorkspaceComponent } from '../view-workspace/view-workspace.component';
import { AggregateSetupDialogComponent } from '../aggregate-setup-dialog/aggregate-setup-dialog.component';
import { ViewConfigPanelComponent, type ViewSaveEvent } from './view-config-panel.component';

const GRID_VT_ID = '964FF5F8-E907-42F8-97F7-ED9988FAB5F2';
const CHART_VT_ID = '01F114F2-FABF-4873-B278-93CD1C6C45FB';
const GEO_VT_ID = 'ECC439A3-2042-4B01-80B0-C64D267684BA';
const CUSTOM_VT_ID = 'FBB362C5-05EE-4CE8-875B-037806392CDD';

@Component({
  standalone: true,
  selector: 'mj-mock-geo-layers-tab',
  template: `
    <div data-testid="mock-geo-layers-plugin">
      <span data-testid="geo-plugin-entity">{{ Entity?.Name }}</span>
      <span data-testid="geo-plugin-layer">{{ Config['layer'] || 'default' }}</span>
      <span data-testid="geo-plugin-color">{{ Config['color'] || 'none' }}</span>
      <button type="button" data-testid="geo-plugin-emit-btn" (click)="EmitLayerChange()">Switch Layer</button>
      <button type="button" data-testid="geo-plugin-color-btn" (click)="EmitColorChange()">Switch Color</button>
    </div>
  `,
})
class MockGeoLayersTabComponent extends BaseViewConfigTabPlugin {
  EmitLayerChange(): void {
    this.ConfigChange.emit({ ...this.Config, layer: 'satellite' });
  }
  EmitColorChange(): void {
    this.ConfigChange.emit({ ...this.Config, color: 'blue' });
  }
}

@Component({
  standalone: true,
  selector: 'mj-mock-custom-takeover',
  template: `
    <div data-testid="mock-custom-takeover-body">
      <span data-testid="takeover-entity">{{ Entity?.Name }}</span>
      <span data-testid="takeover-view">{{ ViewEntity?.Name }}</span>
      <span data-testid="takeover-theme">{{ Config['theme'] || 'standard' }}</span>
      <button type="button" data-testid="takeover-mutate-btn" (click)="Mutate()">Mutate</button>
      <button type="button" data-testid="takeover-save-btn" (click)="SaveRequested.emit()">Save Takeover</button>
      <button type="button" data-testid="takeover-close-btn" (click)="CloseRequested.emit()">Close Takeover</button>
    </div>
  `,
})
class MockCustomTakeoverComponent extends BaseViewCustomPropSheet {
  Mutate(): void {
    this.ConfigChange.emit({ ...this.Config, theme: 'executive' });
  }
}

function makeEntity(): EntityInfo {
  const entity = new EntityInfo({
    ID: '11111111-1111-1111-1111-111111111111',
    Name: 'Deals',
    DisplayName: 'Deals',
    BaseView: 'vwDeals',
    Fields: [
      {
        ID: 'f-id',
        EntityID: '11111111-1111-1111-1111-111111111111',
        Sequence: 1,
        Name: 'ID',
        DisplayName: 'ID',
        Entity: 'Deals',
        Type: 'uniqueidentifier',
        IsPrimaryKey: true,
        DefaultInView: false,
      },
      {
        ID: 'f-name',
        EntityID: '11111111-1111-1111-1111-111111111111',
        Sequence: 2,
        Name: 'Name',
        DisplayName: 'Deal Name',
        Entity: 'Deals',
        Type: 'nvarchar',
        DefaultInView: true,
        IsNameField: true,
      },
      {
        ID: 'f-stage',
        EntityID: '11111111-1111-1111-1111-111111111111',
        Sequence: 3,
        Name: 'Stage',
        DisplayName: 'Stage',
        Entity: 'Deals',
        Type: 'nvarchar',
        DefaultInView: true,
      },
      {
        ID: 'f-amount',
        EntityID: '11111111-1111-1111-1111-111111111111',
        Sequence: 4,
        Name: 'Amount',
        DisplayName: 'Amount',
        Entity: 'Deals',
        Type: 'money',
        DefaultInView: true,
      },
    ] as unknown as EntityFieldInfo[],
  });
  Object.defineProperty(entity, 'GetEffectiveDeniedReadFields', {
    value: () => new Set<string>(),
    configurable: true,
  });
  return entity;
}

function makeViewTypeRow(init: {
  ID: string;
  Name: string;
  DisplayName: string;
  Description: string;
  DriverClass: string;
  PropertySheetDriverClass?: string | null;
  Icon: string;
  Configuration: ViewTypeConfiguration;
  Descriptor: IViewTypeDescriptor;
}): { ViewType: MJViewTypeEntity; Descriptor: IViewTypeDescriptor } {
  const viewType = {
    ID: init.ID,
    Name: init.Name,
    DisplayName: init.DisplayName,
    Description: init.Description,
    DriverClass: init.DriverClass,
    PropertySheetDriverClass: init.PropertySheetDriverClass ?? null,
    Icon: init.Icon,
    IsActive: true,
    SupportsConfiguration: true,
    Configuration: JSON.stringify(init.Configuration),
    ConfigurationObject: init.Configuration,
  } as unknown as MJViewTypeEntity;
  return { ViewType: viewType, Descriptor: init.Descriptor };
}

function makeGridRow(): { ViewType: MJViewTypeEntity; Descriptor: IViewTypeDescriptor } {
  return makeViewTypeRow({
    ID: GRID_VT_ID,
    Name: 'Grid',
    DisplayName: 'Grid',
    Description: 'Classic tabular view with sorting, filtering, and inline editing.',
    DriverClass: 'GridViewType',
    Icon: 'fa-solid fa-table',
    Configuration: {
      PropertySheetMode: 'unified',
      PropSheetTabs: ['view-type', 'columns', 'filters', 'sorting', 'aggregates', 'sharing', 'properties'],
      DefaultPropSheetTab: 'columns',
      RequiresVisibleColumns: true,
      SupportsSorting: true,
      SupportsAggregates: true,
      SupportsDrillDown: false,
    },
    Descriptor: new GridViewType(),
  });
}

function makeChartRow(): { ViewType: MJViewTypeEntity; Descriptor: IViewTypeDescriptor } {
  return makeViewTypeRow({
    ID: CHART_VT_ID,
    Name: 'Chart',
    DisplayName: 'Chart',
    Description: 'Aggregates entity records into interactive charts.',
    DriverClass: 'ChartViewType',
    PropertySheetDriverClass: 'ChartViewPropSheet',
    Icon: 'fa-solid fa-chart-column',
    Configuration: {
      PropertySheetMode: 'unified',
      PropSheetTabs: ['view-type', 'type-settings', 'filters', 'sharing', 'properties'],
      DefaultPropSheetTab: 'type-settings',
      TypeSettingsTabLabel: 'Chart Studio',
      TypeSettingsTabIcon: 'fa-solid fa-chart-column',
      RequiresVisibleColumns: false,
      SupportsSorting: false,
      SupportsAggregates: false,
      SupportsDrillDown: true,
    },
    Descriptor: new ChartViewType(),
  });
}

interface TestSavedViewOverrides extends Omit<Partial<MJUserViewEntityExtended>, 'Columns' | 'ViewSortInfo'> {
  Columns?: Array<{ Name: string; hidden: boolean; orderIndex: number }>;
  ViewSortInfo?: Array<{ field: string; direction: string }>;
}

function makeSavedView(overrides: TestSavedViewOverrides = {}): MJUserViewEntityExtended {
  return {
    ID: 'view-1',
    Name: 'Deals View',
    Description: 'Pipeline breakdown',
    IsShared: false,
    IsDefault: false,
    UserCanEdit: true,
    UserCanDelete: true,
    ViewTypeID: GRID_VT_ID,
    Columns: [
      { Name: 'Name', hidden: false, orderIndex: 0 },
      { Name: 'Stage', hidden: false, orderIndex: 1 },
      { Name: 'Amount', hidden: false, orderIndex: 2 },
    ],
    ViewSortInfo: [],
    DisplayStateObject: null,
    ParsedDisplayState: null,
    PropertiesObject: null,
    ...overrides,
  } as unknown as MJUserViewEntityExtended;
}

describe('ViewConfigPanelComponent — the totals dialog', () => {
  it('is told which fields the current user may not read', () => {
    const entity = makeEntity();
    vi.spyOn(entity, 'GetEffectiveDeniedReadFields').mockReturnValue(new Set(['amount']));
    const fixture = renderComponentFixture(ViewConfigPanelComponent, {
      imports: [EntityViewerModule],
      inputs: { Provider: createFakeProvider(), Entity: entity, IsOpen: true },
    });
    const dialog: AggregateSetupDialogComponent = fixture.debugElement.query(By.directive(AggregateSetupDialogComponent)).componentInstance;

    expect([...dialog.DeniedFields]).toEqual(['amount']);
  });
});

describe('ViewConfigPanelComponent (DOM)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('mounts closed panel cleanly and emits Close when cancelled', () => {
    const fixture = renderComponentFixture(ViewConfigPanelComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.IsOpen = false;
        c.Entity = null;
      },
    });
    const closed = capture(fixture.componentInstance.Close);
    fixture.componentInstance.Close.emit();
    expect(closed.length).toBe(1);
  });

  it('Chart ViewType (RequiresVisibleColumns=false): activates Chart Studio, hides grid-only tabs, mounts ChartViewPropSheetComponent, and allows saving with 0 visible columns', () => {
    const rows = [makeGridRow(), makeChartRow()];
    vi.spyOn(ViewTypeEngine.Instance, 'GetAvailableViewTypeRows').mockReturnValue(rows);

    const chartView = makeSavedView({
      Name: 'Revenue by Stage',
      ViewTypeID: CHART_VT_ID,
      // Explicitly hide every column to simulate a Chart view with 0 visible grid columns
      Columns: [
        { Name: 'Name', hidden: true, orderIndex: 0 },
        { Name: 'Stage', hidden: true, orderIndex: 1 },
        { Name: 'Amount', hidden: true, orderIndex: 2 },
      ],
    });

    const fixture = renderComponentFixture(ViewConfigPanelComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Provider: createFakeProvider(),
        Entity: makeEntity(),
        ViewEntity: chartView,
        ActiveViewTypeID: CHART_VT_ID,
        ViewTypeConfigs: [{ viewTypeId: CHART_VT_ID, config: { chartType: 'bar', categoryField: 'Stage' } }],
        IsOpen: true,
      },
    });

    const comp = fixture.componentInstance;

    // 1. Default tab activates 'type-settings' with label 'Chart Studio'
    expect(comp.ActiveTab).toBe('type-settings');
    const railTabs = queryAll(fixture, '.rail-nav-btn');
    const tabTestIds = railTabs.map((el) => el.getAttribute('data-testid'));
    expect(tabTestIds).toEqual([
      'rail-tab-view-type',
      'rail-tab-type-settings',
      'rail-tab-filters',
      'rail-tab-sharing',
      'rail-tab-properties',
    ]);
    expect(query(fixture, '[data-testid="rail-tab-type-settings"]')?.textContent).toContain('Chart Studio');
    expect(query(fixture, '[data-testid="rail-tab-columns"]')).toBeNull();
    expect(query(fixture, '[data-testid="rail-tab-sorting"]')).toBeNull();
    expect(query(fixture, '[data-testid="rail-tab-aggregates"]')).toBeNull();

    // 2. Dynamically mounts ChartViewPropSheetComponent inside #typeSettingsHost
    expect(query(fixture, '[data-testid="type-settings-host"] mj-chart-view-prop-sheet')).not.toBeNull();

    // 3. Allows saving with 0 visible grid columns (ZERO "At least one column must be visible" error!)
    expect(comp.VisibleColumns).toHaveLength(0);
    expect(comp.ValidationErrors).toEqual([]);
    expect(comp.IsValid).toBe(true);
    expect(comp.CanSave).toBe(true);
    expect(query(fixture, '.view-config-validation-pos')).toBeNull();

    // 4. Editing Chart Studio updates DraftViewTypeConfigs and emits on Save
    const donutTile = query(fixture, '[data-testid="chart-gallery-tile-donut"]') as HTMLButtonElement | null;
    expect(donutTile).not.toBeNull();
    donutTile!.click();
    fixture.detectChanges();

    const saved = capture<ViewSaveEvent>(comp.Save);
    comp.OnSave();
    expect(saved).toHaveLength(1);
    expect(saved[0].ViewTypeID).toBe(CHART_VT_ID);
    const chartEntry = saved[0].ViewTypeConfigs?.find((e) => e.viewTypeId === CHART_VT_ID);
    expect(chartEntry?.config['chartType']).toBe('donut');
  });

  it('Grid ViewType (RequiresVisibleColumns=true): activates Columns tab, shows all 7 tabs in exact order, and enforces VisibleColumns.length > 0', () => {
    const rows = [makeGridRow(), makeChartRow()];
    vi.spyOn(ViewTypeEngine.Instance, 'GetAvailableViewTypeRows').mockReturnValue(rows);

    const gridView = makeSavedView({
      Name: 'All Deals Grid',
      ViewTypeID: GRID_VT_ID,
    });

    const fixture = renderComponentFixture(ViewConfigPanelComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Provider: createFakeProvider(),
        Entity: makeEntity(),
        ViewEntity: gridView,
        ActiveViewTypeID: GRID_VT_ID,
        IsOpen: true,
      },
    });

    const comp = fixture.componentInstance;

    expect(comp.ActiveTab).toBe('columns');
    const railTabs = queryAll(fixture, '.rail-nav-btn').map((el) => el.getAttribute('data-testid'));
    expect(railTabs).toEqual([
      'rail-tab-view-type',
      'rail-tab-columns',
      'rail-tab-type-settings',
      'rail-tab-filters',
      'rail-tab-sorting',
      'rail-tab-aggregates',
      'rail-tab-sharing',
      'rail-tab-properties',
    ]);
    expect(comp.CanSave).toBe(true);

    // Hide all visible columns -> validation fails with "At least one column must be visible"
    for (const col of [...comp.VisibleColumns]) {
      comp.ToggleColumnVisibility(col);
    }
    fixture.detectChanges();

    expect(comp.VisibleColumns).toHaveLength(0);
    expect(comp.ValidationErrors).toContain('At least one column must be visible');
    expect(comp.IsValid).toBe(false);
    expect(comp.CanSave).toBe(false);
    expect(query(fixture, '.view-config-validation-pos')).not.toBeNull();
  });

  it('preserves all Grid columns, sort items, aggregates, and Chart config non-destructively across Grid <-> Chart switches', () => {
    const rows = [makeGridRow(), makeChartRow()];
    vi.spyOn(ViewTypeEngine.Instance, 'GetAvailableViewTypeRows').mockReturnValue(rows);

    const gridView = makeSavedView({
      Name: 'Pipeline Overview',
      ViewTypeID: GRID_VT_ID,
      ViewSortInfo: [{ field: 'Amount', direction: 'Desc' }],
    });

    const fixture = renderComponentFixture(ViewConfigPanelComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Provider: createFakeProvider(),
        Entity: makeEntity(),
        ViewEntity: gridView,
        ActiveViewTypeID: GRID_VT_ID,
        CurrentGridState: {
          columnSettings: [
            { ID: 'f-name', Name: 'Name', DisplayName: 'Deal Name', hidden: false, orderIndex: 0 },
            { ID: 'f-amount', Name: 'Amount', DisplayName: 'Amount', hidden: false, orderIndex: 1 },
          ],
          sortSettings: [{ field: 'Amount', dir: 'desc' }],
          aggregates: {
            expressions: [
              {
                id: 'agg-1',
                expression: 'SUM(Amount)',
                label: 'Total Pipeline',
                displayType: 'card',
                enabled: true,
                order: 0,
              },
            ],
          },
        },
        ViewTypeConfigs: [{ viewTypeId: CHART_VT_ID, config: { chartType: 'pie', categoryField: 'Stage' } }],
        IsOpen: true,
      },
    });

    const comp = fixture.componentInstance;
    expect(comp.VisibleColumns.map((c) => c.fieldName)).toEqual(['Name', 'Amount']);
    expect(comp.SortItems).toEqual([{ field: 'Amount', direction: 'desc' }]);
    expect(comp.Aggregates).toHaveLength(1);

    // Open View Type tab and switch Grid -> Chart
    comp.SetActiveTab('view-type');
    fixture.detectChanges();
    expect(query(fixture, '[data-testid="view-type-selector-grid"]')).not.toBeNull();

    const chartCard = query(fixture, '[data-testid="view-type-card-ChartViewType"]') as HTMLButtonElement;
    chartCard.click();
    fixture.detectChanges();

    expect(comp.SelectedViewTypeID).toBe(CHART_VT_ID);
    expect(comp.ActiveTab).toBe('view-type'); // Stays on view-type while browsing options
    expect(query(fixture, '[data-testid="rail-tab-columns"]')).toBeNull();
    expect(query(fixture, '[data-testid="rail-tab-type-settings"]')?.textContent).toContain('Chart Studio');

    // Open Chart Studio, confirm pre-seeded config, mutate chartType -> line
    comp.SetActiveTab('type-settings');
    fixture.detectChanges();
    expect(comp.ActiveViewTypeConfig['chartType']).toBe('pie');
    const lineTile = query(fixture, '[data-testid="chart-gallery-tile-line"]') as HTMLButtonElement;
    lineTile.click();
    fixture.detectChanges();
    expect(comp.ActiveViewTypeConfig['chartType']).toBe('line');

    // Switch back Chart -> Grid
    comp.SetActiveTab('view-type');
    fixture.detectChanges();
    const gridCard = query(fixture, '[data-testid="view-type-card-GridViewType"]') as HTMLButtonElement;
    gridCard.click();
    fixture.detectChanges();

    expect(comp.SelectedViewTypeID).toBe(GRID_VT_ID);
    // Every Grid column, sort, aggregate, AND the edited Chart config remain 100% preserved!
    expect(comp.VisibleColumns.map((c) => c.fieldName)).toEqual(['Name', 'Amount']);
    expect(comp.SortItems).toEqual([{ field: 'Amount', direction: 'desc' }]);
    expect(comp.Aggregates).toHaveLength(1);
    expect(comp.Aggregates[0].label).toBe('Total Pipeline');
    const preservedChart = comp.DraftViewTypeConfigs.find((e) => e.viewTypeId === CHART_VT_ID);
    expect(preservedChart?.config['chartType']).toBe('line');
  });

  it('Mode C (Per-Tab Plugin Component): renders custom tab entry in rail and dynamically mounts registered DriverClass component', () => {
    const geoRow = makeViewTypeRow({
      ID: GEO_VT_ID,
      Name: 'Map',
      DisplayName: 'Map',
      Description: 'Interactive geospatial map.',
      DriverClass: 'MapViewType',
      Icon: 'fa-solid fa-map-location-dot',
      Configuration: {
        PropertySheetMode: 'unified',
        PropSheetTabs: [
          'view-type',
          { Key: 'geo-layers', Label: 'Geo Layers', Icon: 'fa-solid fa-layer-group', DriverClass: 'MockGeoLayersTabDriver' },
          'filters',
          'sharing',
          'properties',
        ],
        DefaultPropSheetTab: 'view-type',
        RequiresVisibleColumns: false,
      },
      Descriptor: new GridViewType(),
    });
    vi.spyOn(ViewTypeEngine.Instance, 'GetAvailableViewTypeRows').mockReturnValue([geoRow]);
    vi.spyOn(MJGlobal.Instance.ClassFactory, 'GetAllRegistrations').mockImplementation((baseClass, key) => {
      if (baseClass === BaseViewConfigTabPlugin && key === 'MockGeoLayersTabDriver') {
        return [{ SubClass: MockGeoLayersTabComponent }] as ReturnType<typeof MJGlobal.Instance.ClassFactory.GetAllRegistrations>;
      }
      return [];
    });

    const fixture = renderComponentFixture(ViewConfigPanelComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Provider: createFakeProvider(),
        Entity: makeEntity(),
        ViewEntity: makeSavedView({ Name: 'Territory Map', ViewTypeID: GEO_VT_ID }),
        ActiveViewTypeID: GEO_VT_ID,
        ViewTypeConfigs: [{ viewTypeId: GEO_VT_ID, config: { layer: 'streets' } }],
        IsOpen: true,
      },
    });

    const comp = fixture.componentInstance;
    const customTabBtn = query(fixture, '[data-testid="rail-tab-geo-layers"]') as HTMLButtonElement | null;
    expect(customTabBtn).not.toBeNull();
    expect(customTabBtn!.textContent).toContain('Geo Layers');

    // Click custom tab -> mounts MockGeoLayersTabComponent dynamically
    customTabBtn!.click();
    fixture.detectChanges();

    expect(comp.ActiveTab).toBe('geo-layers');
    expect(query(fixture, '[data-testid="custom-tab-host-geo-layers"] [data-testid="mock-geo-layers-plugin"]')).not.toBeNull();
    expect(query(fixture, '[data-testid="geo-plugin-entity"]')?.textContent?.trim()).toBe('Deals');
    expect(query(fixture, '[data-testid="geo-plugin-layer"]')?.textContent?.trim()).toBe('streets');

    // Plugin emitting ConfigChange updates DraftViewTypeConfigs
    const emitBtn = query(fixture, '[data-testid="geo-plugin-emit-btn"]') as HTMLButtonElement;
    emitBtn.click();
    fixture.detectChanges();
    expect(comp.ActiveViewTypeConfig['layer']).toBe('satellite');
  });

  it('Mode A (Full Custom Takeover): renders custom takeover component directly instead of left-rail tabs and wires ConfigChange/SaveRequested/CloseRequested', () => {
    const customRow = makeViewTypeRow({
      ID: CUSTOM_VT_ID,
      Name: 'CustomStudio',
      DisplayName: 'Custom Studio',
      Description: 'Full-dialog custom property sheet takeover.',
      DriverClass: 'CustomStudioViewType',
      PropertySheetDriverClass: 'MockCustomTakeoverDriver',
      Icon: 'fa-solid fa-wand-magic-sparkles',
      Configuration: {
        PropertySheetMode: 'custom',
        RequiresVisibleColumns: false,
      },
      Descriptor: new GridViewType(),
    });
    vi.spyOn(ViewTypeEngine.Instance, 'GetAvailableViewTypeRows').mockReturnValue([customRow]);
    vi.spyOn(MJGlobal.Instance.ClassFactory, 'GetAllRegistrations').mockImplementation((baseClass, key) => {
      if (baseClass === BaseViewCustomPropSheet && key === 'MockCustomTakeoverDriver') {
        return [{ SubClass: MockCustomTakeoverComponent }] as ReturnType<typeof MJGlobal.Instance.ClassFactory.GetAllRegistrations>;
      }
      return [];
    });

    const fixture = renderComponentFixture(ViewConfigPanelComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Provider: createFakeProvider(),
        Entity: makeEntity(),
        ViewEntity: makeSavedView({ Name: 'Executive Studio', ViewTypeID: CUSTOM_VT_ID }),
        ActiveViewTypeID: CUSTOM_VT_ID,
        ViewTypeConfigs: [{ viewTypeId: CUSTOM_VT_ID, config: { theme: 'classic' } }],
        IsOpen: true,
      },
    });

    const comp = fixture.componentInstance;

    // Standard left-rail tabs MUST NOT render; custom takeover MUST render
    expect(comp.IsCustomTakeoverMode).toBe(true);
    expect(query(fixture, '.studio-rail')).toBeNull();
    expect(query(fixture, '[data-testid="custom-propsheet-takeover"]')).not.toBeNull();
    expect(query(fixture, '[data-testid="mock-custom-takeover-body"]')).not.toBeNull();
    expect(query(fixture, '[data-testid="takeover-entity"]')?.textContent?.trim()).toBe('Deals');
    expect(query(fixture, '[data-testid="takeover-view"]')?.textContent?.trim()).toBe('Executive Studio');
    expect(query(fixture, '[data-testid="takeover-theme"]')?.textContent?.trim()).toBe('classic');

    // Mutate config and trigger SaveRequested + CloseRequested from takeover component
    const saved = capture<ViewSaveEvent>(comp.Save);
    const closed = capture(comp.Close);

    (query(fixture, '[data-testid="takeover-mutate-btn"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(comp.ActiveViewTypeConfig['theme']).toBe('executive');

    (query(fixture, '[data-testid="takeover-save-btn"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(saved).toHaveLength(1);
    expect(saved[0].ViewTypeID).toBe(CUSTOM_VT_ID);
    expect(saved[0].ViewTypeConfigs?.find((e) => e.viewTypeId === CUSTOM_VT_ID)?.config['theme']).toBe('executive');

    (query(fixture, '[data-testid="takeover-close-btn"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(closed).toHaveLength(1);

    // Also verify closing via Angular setInput destroys the mounted takeover component cleanly
    fixture.componentRef.setInput('IsOpen', false);
    fixture.detectChanges();
    expect(query(fixture, '[data-testid="mock-custom-takeover-body"]')).toBeNull();
  });

  it('ViewWorkspaceComponent round-trip: passes ActiveViewTypeID & ViewTypeConfigs to ViewConfigPanel and persists ViewTypeID + non-destructive merged ViewTypeConfigs on Save', async () => {
    const rows = [makeGridRow(), makeChartRow()];
    vi.spyOn(ViewTypeEngine.Instance, 'GetAvailableViewTypeRows').mockReturnValue(rows);

    const savedView = makeSavedView({
      Name: 'Quarterly Pipeline',
      ViewTypeID: GRID_VT_ID,
      DisplayStateObject: {
        defaultMode: 'grid',
        viewTypeConfigs: [
          { viewTypeId: GEO_VT_ID, config: { renderMode: 'cluster' } },
          { viewTypeId: CHART_VT_ID, config: { chartType: 'bar', categoryField: 'Stage' } },
        ],
      },
    });
    const saveSpy = vi.fn().mockResolvedValue(true);
    Object.defineProperty(savedView, 'Save', { value: saveSpy, configurable: true });

    const fixture = renderComponentFixture(ViewWorkspaceComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Provider: createFakeProvider(),
        Entity: makeEntity(),
        SelectedView: savedView,
        AutoSaveView: true,
      },
    });

    const workspace = fixture.componentInstance;
    workspace.OnConfigureViewRequested();
    fixture.detectChanges();

    // Workspace passes ActiveViewTypeID and merged ViewTypeConfigs into ViewConfigPanel
    expect(workspace.ActiveViewTypeID).toBe(GRID_VT_ID);
    expect(workspace.ActiveViewTypeConfigs.find((e) => e.viewTypeId === GEO_VT_ID)?.config['renderMode']).toBe('cluster');
    expect(workspace.ActiveViewTypeConfigs.find((e) => e.viewTypeId === CHART_VT_ID)?.config['chartType']).toBe('bar');

    // Simulate Save event from ViewConfigPanel switching view to Chart and updating Chart config
    const saveResult = await workspace.OnSaveView({
      Name: 'Quarterly Pipeline',
      Description: 'Pipeline breakdown',
      IsShared: false,
      SaveAsNew: false,
      Columns: [],
      SortField: null,
      SortDirection: 'asc',
      SortItems: [],
      SmartFilterEnabled: false,
      SmartFilterPrompt: '',
      FilterState: null,
      AggregatesConfig: null,
      ViewTypeID: CHART_VT_ID,
      ViewTypeConfigs: [
        { viewTypeId: CHART_VT_ID, config: { chartType: 'donut', categoryField: 'Stage' } },
      ],
    });

    expect(saveResult).toBe(true);
    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(savedView.ViewTypeID).toBe(CHART_VT_ID);
    // Updated Chart config persisted AND unrelated Geo config preserved non-destructively!
    const persistedConfigs = savedView.DisplayStateObject?.viewTypeConfigs ?? [];
    expect(persistedConfigs.find((e) => e.viewTypeId === CHART_VT_ID)?.config['chartType']).toBe('donut');
    expect(persistedConfigs.find((e) => e.viewTypeId === GEO_VT_ID)?.config['renderMode']).toBe('cluster');
  });

  it('P1-3: disables Save Default Layout button and blocks SaveDefaults emission when Grid has 0 visible columns', () => {
    vi.spyOn(ViewTypeEngine.Instance, 'GetAvailableViewTypeRows').mockReturnValue([makeGridRow()]);

    const fixture = renderComponentFixture(ViewConfigPanelComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Provider: createFakeProvider(),
        Entity: makeEntity(),
        ViewEntity: null,
        ActiveViewTypeID: GRID_VT_ID,
        IsOpen: true,
      },
    });
    const comp = fixture.componentInstance;
    const defaultsEmitted = capture<ViewSaveEvent>(comp.SaveDefaults);

    // Hide all visible columns via the real toggle handler -> VisibleColumns === 0 on Grid
    for (const col of [...comp.VisibleColumns]) {
      comp.ToggleColumnVisibility(col);
    }

    expect(comp.VisibleColumns).toHaveLength(0);
    expect(comp.CanSave).toBe(false);

    const saveDefaultsBtn = query(fixture, '.footer-btn.save-btn.primary') as HTMLButtonElement | null;
    expect(saveDefaultsBtn).not.toBeNull();
    expect(saveDefaultsBtn!.textContent).toContain('Save Default Layout');
    expect(saveDefaultsBtn!.disabled).toBe(true);

    // Even direct programmatic call must respect CanSave validation
    comp.OnSaveDefaults();
    expect(defaultsEmitted).toHaveLength(0);
  });

  it('P1-4a: resyncs Config immediately into mounted dynamic custom tab plugin so sequential edits retain prior keys', () => {
    const geoRow = makeViewTypeRow({
      ID: GEO_VT_ID,
      Name: 'Geo',
      DisplayName: 'Geo Map',
      Description: 'Custom tab plugin resync test',
      DriverClass: 'GeoViewType',
      Icon: 'fa-solid fa-map-location-dot',
      Configuration: {
        PropertySheetMode: 'unified',
        PropSheetTabs: [
          'view-type',
          { Key: 'geo-layers', Label: 'Geo Layers', Icon: 'fa-solid fa-layer-group', DriverClass: 'MockGeoLayersTabDriver' },
        ],
        DefaultPropSheetTab: 'geo-layers',
        RequiresVisibleColumns: false,
      },
      Descriptor: new GridViewType(),
    });

    vi.spyOn(ViewTypeEngine.Instance, 'GetAvailableViewTypeRows').mockReturnValue([geoRow]);
    vi.spyOn(MJGlobal.Instance.ClassFactory, 'GetAllRegistrations').mockImplementation((baseClass, key) => {
      if (baseClass === BaseViewConfigTabPlugin && key === 'MockGeoLayersTabDriver') {
        return [{ SubClass: MockGeoLayersTabComponent }] as ReturnType<typeof MJGlobal.Instance.ClassFactory.GetAllRegistrations>;
      }
      return [];
    });

    const pluginFixture = renderComponentFixture(ViewConfigPanelComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Provider: createFakeProvider(),
        Entity: makeEntity(),
        ActiveViewTypeID: GEO_VT_ID,
        ViewTypeConfigs: [{ viewTypeId: GEO_VT_ID, config: { layer: 'streets' } }],
        IsOpen: true,
      },
    });
    const pluginComp = pluginFixture.componentInstance;

    // Emit layer: 'satellite' -> mounted plugin immediately reflects 'satellite'
    (query(pluginFixture, '[data-testid="geo-plugin-emit-btn"]') as HTMLButtonElement).click();
    pluginFixture.detectChanges();
    expect(query(pluginFixture, '[data-testid="geo-plugin-layer"]')?.textContent?.trim()).toBe('satellite');

    // Emit color: 'blue' -> plugin spreads its resynced Config so BOTH layer AND color are preserved!
    (query(pluginFixture, '[data-testid="geo-plugin-color-btn"]') as HTMLButtonElement).click();
    pluginFixture.detectChanges();
    expect(query(pluginFixture, '[data-testid="geo-plugin-layer"]')?.textContent?.trim()).toBe('satellite');
    expect(query(pluginFixture, '[data-testid="geo-plugin-color"]')?.textContent?.trim()).toBe('blue');
    expect(pluginComp.ActiveViewTypeConfig['layer']).toBe('satellite');
    expect(pluginComp.ActiveViewTypeConfig['color']).toBe('blue');
  });

  it('P1-4b: resyncs Config immediately into mounted custom takeover and blocks SaveRequested when CanEdit is false', () => {
    const customRow = makeViewTypeRow({
      ID: CUSTOM_VT_ID,
      Name: 'CustomStudio',
      DisplayName: 'Custom Studio',
      Description: 'Full-dialog custom property sheet takeover.',
      DriverClass: 'CustomStudioViewType',
      PropertySheetDriverClass: 'MockCustomTakeoverDriver',
      Icon: 'fa-solid fa-wand-magic-sparkles',
      Configuration: {
        PropertySheetMode: 'custom',
        RequiresVisibleColumns: false,
      },
      Descriptor: new GridViewType(),
    });

    vi.spyOn(ViewTypeEngine.Instance, 'GetAvailableViewTypeRows').mockReturnValue([customRow]);
    vi.spyOn(MJGlobal.Instance.ClassFactory, 'GetAllRegistrations').mockImplementation((baseClass, key) => {
      if (baseClass === BaseViewCustomPropSheet && key === 'MockCustomTakeoverDriver') {
        return [{ SubClass: MockCustomTakeoverComponent }] as ReturnType<typeof MJGlobal.Instance.ClassFactory.GetAllRegistrations>;
      }
      return [];
    });

    const readOnlyView = makeSavedView({
      Name: 'Read-Only Executive',
      ViewTypeID: CUSTOM_VT_ID,
      UserCanEdit: false,
    });
    const takeoverFixture = renderComponentFixture(ViewConfigPanelComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Provider: createFakeProvider(),
        Entity: makeEntity(),
        ViewEntity: readOnlyView,
        ActiveViewTypeID: CUSTOM_VT_ID,
        ViewTypeConfigs: [{ viewTypeId: CUSTOM_VT_ID, config: { theme: 'classic' } }],
        IsOpen: true,
      },
    });
    const takeoverComp = takeoverFixture.componentInstance;
    const saved = capture<ViewSaveEvent>(takeoverComp.Save);
    const savedDefaults = capture<ViewSaveEvent>(takeoverComp.SaveDefaults);

    expect(takeoverComp.CanEdit).toBe(false);
    (query(takeoverFixture, '[data-testid="takeover-mutate-btn"]') as HTMLButtonElement).click();
    takeoverFixture.detectChanges();
    expect(query(takeoverFixture, '[data-testid="takeover-theme"]')?.textContent?.trim()).toBe('executive');

    (query(takeoverFixture, '[data-testid="takeover-save-btn"]') as HTMLButtonElement).click();
    takeoverFixture.detectChanges();
    expect(saved).toHaveLength(0);
    expect(savedDefaults).toHaveLength(0);
  });
});
