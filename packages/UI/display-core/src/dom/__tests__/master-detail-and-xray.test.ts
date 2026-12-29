// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import type { IDatasetSchema } from '../../index.js';
import {
  InstallLayerXRay,
  IsLayerXRayActive,
  LAYER_XRAY_ATTR,
  LAYER_XRAY_UI_LAYER_ATTR,
  LAYER_XRAY_UI_NAME_ATTR,
  MJChartController,
  MJGridController,
} from '../index.js';

const SAMPLE_SCHEMA: IDatasetSchema = {
  Name: 'Organizations',
  DisplayName: 'Organizations',
  KeyFields: ['ID'],
  Fields: [
    { Name: 'ID', DisplayName: 'ID', DataType: 'string', IsPrimaryKey: true },
    { Name: 'Name', DisplayName: 'Name', DataType: 'string', SemanticRole: 'title' },
    { Name: 'Status', DisplayName: 'Status', DataType: 'string', SemanticRole: 'status' },
  ],
};

const SAMPLE_RECORDS = [
  { ID: 'org-1', Name: 'Acme Corp', Status: 'Active' },
  { ID: 'org-2', Name: 'Globex Inc', Status: 'Pending' },
];

describe('Feature 1: AG Grid column filters default OFF', () => {
  it('sets filter: false by default on all column defs and enables when showColumnFilters is true', () => {
    const defaultGrid = new MJGridController({
      Records: SAMPLE_RECORDS,
      Schema: SAMPLE_SCHEMA,
      UseSemanticTable: true,
    });
    const defaultOpts = defaultGrid.BuildAgGridCompatibleOptions();
    expect(defaultOpts.columnDefs.length).toBeGreaterThan(0);
    expect(defaultOpts.columnDefs.every((col) => col.filter === false)).toBe(true);

    const optInGrid = new MJGridController({
      Records: SAMPLE_RECORDS,
      Schema: SAMPLE_SCHEMA,
      Config: { showColumnFilters: true },
      UseSemanticTable: true,
    });
    const optInOpts = optInGrid.BuildAgGridCompatibleOptions();
    expect(optInOpts.columnDefs.every((col) => col.filter === true)).toBe(true);
  });
});

describe('Feature 2: MJGridController depth, capped auto-expand, & master-detail attributes', () => {
  it('stamps data-mj-depth and non-mangled L1 attributes and honors detailHeight fallback', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);

    const grid = new MJGridController({
      Container: container,
      Records: SAMPLE_RECORDS,
      Schema: SAMPLE_SCHEMA,
      Depth: 1,
      Config: {
        masterDetail: {
          enabled: true,
          detailHeight: 310,
          defaultExpandedKeys: ['org-1'],
        },
      },
      UseSemanticTable: true,
    });

    const opts = grid.BuildAgGridCompatibleOptions();
    expect(opts.getRowHeight({ data: { __mjDetailForKey: 'org-1' } })).toBe(310);

    const detailPanel = container.querySelector('[data-mj-detail-for="org-1"] .mj-grid-detail-panel');
    expect(detailPanel).not.toBeNull();
    expect(detailPanel?.getAttribute('data-mj-depth')).toBe('2');

    // Passive L1 annotation stamped by BaseDisplayController using stable modality name
    const root = grid.RootElement;
    expect(root?.getAttribute(LAYER_XRAY_UI_LAYER_ATTR)).toBe('L1');
    expect(root?.getAttribute(LAYER_XRAY_UI_NAME_ATTR)).toBe('MJGridController');

    grid.Destroy();
    container.remove();
  });

  it('caps defaultExpandedDepth auto-expansion to first 10 rows even when records arrive asynchronously', () => {
    const manyRows = Array.from({ length: 25 }, (_, i) => ({
      ID: `org-${i + 1}`,
      Name: `Org ${i + 1}`,
      Status: 'Active',
    }));
    const grid = new MJGridController({
      Records: [],
      Schema: SAMPLE_SCHEMA,
      Config: {
        masterDetail: {
          enabled: true,
          defaultExpandedDepth: 3,
        },
      },
      UseSemanticTable: true,
    });
    expect(grid.ExpandedKeys).toHaveLength(0);

    // Late-arriving rows trigger capped auto-expand (first 10 only)
    grid.Update({ Records: manyRows });
    expect(grid.ExpandedKeys).toHaveLength(10);
    expect(grid.ExpandedKeys[0]).toBe('org-1');
    expect(grid.ExpandedKeys[9]).toBe('org-10');
  });
});

describe('Feature 3: Runtime Visual L0-L5 Layer X-Ray DEV controller', () => {
  afterEach(() => {
    const win = window as Window & { __mjLayerXRayHandle?: { Destroy(): void } };
    win.__mjLayerXRayHandle?.Destroy();
    document.documentElement.removeAttribute(LAYER_XRAY_ATTR);
    document.body.innerHTML = '';
    window.history.replaceState({}, '', '/');
  });

  it('toggles via Ctrl+Shift+L outside editors, ignores Ctrl+Shift+L inside inputs/Monaco, and cleans up HUD', () => {
    const hostEl = document.createElement('div');
    hostEl.setAttribute(LAYER_XRAY_UI_LAYER_ATTR, 'L1');
    hostEl.setAttribute(LAYER_XRAY_UI_NAME_ATTR, 'MJGridController');
    document.body.appendChild(hostEl);

    const handle = InstallLayerXRay({ Document: document, Window: window });
    expect(handle.IsActive()).toBe(false);
    expect(IsLayerXRayActive(document)).toBe(false);
    expect(document.querySelector('[data-mj-xray-hud="true"]')).toBeNull();

    // Ctrl+Shift+L inside an input or Monaco editor must NOT hijack the shortcut
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'L', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
    expect(handle.IsActive()).toBe(false);

    // Toggle on via Ctrl+Shift+L on window
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'L', ctrlKey: true, shiftKey: true, cancelable: true }));
    expect(handle.IsActive()).toBe(true);
    expect(document.documentElement.getAttribute(LAYER_XRAY_ATTR)).toBe('true');
    const hud = document.querySelector('[data-mj-xray-hud="true"]');
    expect(hud).not.toBeNull();
    expect(hud?.querySelector('[data-mj-xray-count="l1"]')?.textContent).toBe('1');

    // Toggle individual layer visibility checkbox
    const l1Checkbox = hud?.querySelector<HTMLInputElement>('[data-mj-xray-toggle="l1"]');
    expect(l1Checkbox?.checked).toBe(true);
    l1Checkbox!.checked = false;
    l1Checkbox!.dispatchEvent(new Event('change'));
    expect(document.documentElement.getAttribute('data-mj-xray-hide-l1')).toBe('true');

    // Toggle off via global helper — cleans up HUD and hide attributes
    const win = window as Window & { __mjToggleLayerXRay?: (force?: boolean) => boolean };
    expect(win.__mjToggleLayerXRay?.(false)).toBe(false);
    expect(document.querySelector('[data-mj-xray-hud="true"]')).toBeNull();
    expect(document.documentElement.hasAttribute(LAYER_XRAY_ATTR)).toBe(false);
    expect(document.documentElement.hasAttribute('data-mj-xray-hide-l1')).toBe(false);

    handle.Destroy();
  });

  it('auto-activates on boot when ?mjLayerXRay=1 query param is present', () => {
    window.history.replaceState({}, '', '/?mjLayerXRay=1');
    const handle = InstallLayerXRay({ Document: document, Window: window });
    expect(handle.IsActive()).toBe(true);
    expect(document.documentElement.getAttribute(LAYER_XRAY_ATTR)).toBe('true');
    expect(document.querySelector('[data-mj-xray-hud="true"]')).not.toBeNull();
    handle.Destroy();
  });
});

describe('Feature 4: Master-Detail draggable resize splitter & bounded Chart sizing', () => {
  it('renders an accessible bottom resize splitter, supports drag/keyboard/dblclick reset, and emits OnDetailHeightChanged', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const changes: Array<number | null> = [];
    const afterEvents: Array<number | null> = [];

    const grid = new MJGridController({
      Container: container,
      Records: SAMPLE_RECORDS,
      Schema: SAMPLE_SCHEMA,
      RowExpandable: true,
      UseSemanticTable: true,
      DetailRowHeightPx: 440,
      OnDetailHeightChanged: (h) => changes.push(h),
    });
    grid.On('AfterDetailHeightChange', (ev) => afterEvents.push(ev.HeightPx));
    grid.ExpandRow('org-1');

    const shell = container.querySelector('.mj-grid-shell');
    expect(shell?.getAttribute('data-master-detail')).toBe('true');

    const panel = container.querySelector<HTMLElement>('.mj-grid-detail-panel');
    expect(panel?.classList.contains('is-user-sized')).toBe(true);
    expect(panel?.style.getPropertyValue('--mj-detail-user-height')).toBe('440px');

    const handle = container.querySelector<HTMLElement>('[data-mj-detail-resize-handle="true"]');
    expect(handle).not.toBeNull();
    expect(handle?.getAttribute('role')).toBe('separator');
    expect(handle?.getAttribute('aria-orientation')).toBe('horizontal');
    expect(handle?.getAttribute('aria-valuenow')).toBe('440');

    // Keyboard ArrowDown (+24px) & ArrowUp (-24px)
    handle!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    expect(grid.DetailRowHeightPx).toBe(464);
    expect(changes[changes.length - 1]).toBe(464);
    expect(afterEvents[afterEvents.length - 1]).toBe(464);

    // Mouse drag resize down by +60px (464 -> 524)
    handle!.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientY: 100, bubbles: true, cancelable: true }));
    window.dispatchEvent(new MouseEvent('mousemove', { clientY: 160 }));
    window.dispatchEvent(new MouseEvent('mouseup', { clientY: 160 }));
    expect(grid.DetailRowHeightPx).toBe(524);
    expect(changes[changes.length - 1]).toBe(524);

    // Clamp to minimum 180px
    grid.SetDetailRowHeight(50, true);
    expect(grid.DetailRowHeightPx).toBe(180);

    // Clamp to maximum 900px
    grid.SetDetailRowHeight(2000, true);
    expect(grid.DetailRowHeightPx).toBe(900);

    // Double-click resets back to auto-fit (null)
    handle!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
    expect(grid.DetailRowHeightPx).toBeNull();
    expect(changes[changes.length - 1]).toBeNull();
    expect(panel?.classList.contains('is-user-sized')).toBe(false);

    grid.Destroy();
  });

  it('bounds MJChartController viewBox height cleanly without growing across repeated refreshes', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const chart = new MJChartController({
      Container: container,
      ChartVariant: 'combo',
      Records: [
        { Cat: 'A', Rev: 100, Qty: 2 },
        { Cat: 'B', Rev: 250, Qty: 5 },
      ],
      Config: {
        chartType: 'combo',
        categoryField: 'Cat',
        valueField: 'Rev',
        secondaryValueField: 'Qty',
        legendPosition: 'bottom',
      },
    });
    const svg1 = container.querySelector('svg.mj-chart-svg');
    const vb1 = svg1?.getAttribute('viewBox');
    expect(vb1).toBeTruthy();

    chart.Refresh();
    const svg2 = container.querySelector('svg.mj-chart-svg');
    expect(svg2?.getAttribute('viewBox')).toBe(vb1);
    chart.Destroy();
  });

  it('renders color-coded category slice legend items for Pie and Donut charts and fires SelectPoint on click', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const selected: string[] = [];

    const chart = new MJChartController({
      Container: container,
      ChartVariant: 'pie',
      Records: [
        { Segment: 'Enthusiast', Count: 120 },
        { Segment: 'Retailer', Count: 644 },
        { Segment: 'Producer', Count: 85 },
        { Segment: 'Supplier', Count: 42 },
      ],
      Config: {
        chartType: 'pie',
        categoryField: 'Segment',
        valueField: 'Count',
        legendPosition: 'bottom',
      },
    });
    chart.On('AfterChartPointSelect', (ev) => selected.push(ev.Category));

    const legendBtns = Array.from(container.querySelectorAll<HTMLButtonElement>('[data-mj-chart-legend="true"] .mj-chart-legend-btn'));
    expect(legendBtns.map((b) => b.textContent?.trim())).toEqual(['Enthusiast', 'Producer', 'Retailer', 'Supplier']);
    expect(legendBtns.some((b) => b.textContent?.trim() === 'Value')).toBe(false);

    legendBtns.find((b) => b.textContent?.trim() === 'Retailer')!.click();
    expect(selected).toEqual(['Retailer']);
    chart.Destroy();
  });

  it('promotes readable non-GUID columns when an entity schema has fewer than 3 DefaultVisible fields', () => {
    const sparseSchema: IDatasetSchema = {
      Name: 'MoreCheese: Member Profiles',
      KeyFields: ['ID'],
      Fields: [
        { Name: 'ID', DisplayName: 'ID', DataType: 'uuid', IsKey: true, Sequence: 1, Capabilities: { DefaultVisible: false } },
        { Name: 'MemberNumber', DisplayName: 'Member Number', DataType: 'string', SemanticRole: 'title', Sequence: 2, Capabilities: { DefaultVisible: false } },
        { Name: 'PersonID', DisplayName: 'Person ID', DataType: 'uuid', IsLinkable: true, DisplayValueField: 'Person', Sequence: 3, Capabilities: { DefaultVisible: false } },
        { Name: 'OrganizationID', DisplayName: 'Organization ID', DataType: 'uuid', IsLinkable: true, DisplayValueField: 'Organization', Sequence: 4, Capabilities: { DefaultVisible: false } },
        { Name: 'Segment', DisplayName: 'Segment', DataType: 'string', Sequence: 5, Capabilities: { DefaultVisible: false } },
        { Name: 'Region', DisplayName: 'Region', DataType: 'string', Sequence: 6, Capabilities: { DefaultVisible: false } },
        { Name: 'RenewalStatus', DisplayName: 'Renewal Status', DataType: 'string', Sequence: 7, Capabilities: { DefaultVisible: true } },
        { Name: 'Person', DisplayName: 'Person', DataType: 'string', Sequence: 20, Capabilities: { DefaultVisible: false } },
        { Name: 'Organization', DisplayName: 'Organization', DataType: 'string', Sequence: 21, Capabilities: { DefaultVisible: false } },
      ],
    };

    const grid = new MJGridController({
      Records: [{ ID: '1', MemberNumber: 'MC-001', Person: 'Henri Dubois', Organization: 'Fromagerie', Segment: 'Retailer', Region: 'EU', RenewalStatus: null }],
      Schema: sparseSchema,
      UseSemanticTable: true,
    });
    const colNames = grid.BuildAgGridCompatibleOptions().columnDefs.map((c) => c.field);
    expect(colNames.length).toBeGreaterThanOrEqual(6);
    expect(colNames).toContain('MemberNumber');
    expect(colNames).toContain('Person');
    expect(colNames).toContain('Organization');
    expect(colNames).toContain('Segment');
    expect(colNames).toContain('Region');
    expect(colNames).not.toContain('PersonID');
    expect(colNames).not.toContain('OrganizationID');
    expect(colNames).not.toContain('ID');
  });

  it('hides row checkboxes at rest, exposes Select/Done toggle on root grids, and disables multi-select on nested sub-grids', () => {
    const schema: IDatasetSchema = {
      Name: 'People',
      KeyFields: ['ID'],
      Fields: [
        { Name: 'ID', DisplayName: 'ID', DataType: 'uuid', IsKey: true, Sequence: 1, Capabilities: { DefaultVisible: false } },
        { Name: 'Name', DisplayName: 'Name', DataType: 'string', Sequence: 2, Capabilities: { DefaultVisible: true } },
      ],
    };
    const records = [
      { ID: '1', Name: 'Henri Dubois' },
      { ID: '2', Name: 'Jarek Dubois' },
      { ID: '3', Name: 'Claire Dubois' },
    ];

    // Root grid (Depth 0): AllowMultiSelect defaults to true, checkboxes hidden at rest
    const rootHost = document.createElement('div');
    document.body.appendChild(rootHost);
    const modeEvents: boolean[] = [];
    const rootGrid = new MJGridController({
      Container: rootHost,
      AriaLabel: 'People grid',
      UseSemanticTable: true,
      Records: records,
      Schema: schema,
      OnMultiSelectActiveChanged: (active) => modeEvents.push(active),
    });

    expect(rootGrid.AllowMultiSelect).toBe(true);
    expect(rootGrid.MultiSelectActive).toBe(false);
    expect(rootHost.querySelectorAll('[data-mj-row-checkbox]').length).toBe(0);

    const toggle = rootHost.querySelector<HTMLButtonElement>('[data-mj-grid-select-toggle="true"]')!;
    expect(toggle).not.toBeNull();
    expect(toggle.textContent).toBe('Select');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');

    // Enter Select mode -> checkboxes appear & multi-row selection works cleanly
    toggle.click();
    expect(rootGrid.MultiSelectActive).toBe(true);
    expect(modeEvents).toEqual([true]);
    const checkboxes = rootHost.querySelectorAll<HTMLInputElement>('[data-mj-row-checkbox]');
    expect(checkboxes.length).toBe(3);
    for (const cb of Array.from(checkboxes)) {
      cb.checked = true;
      cb.dispatchEvent(new Event('change', { bubbles: true }));
    }
    expect(rootGrid.SelectedKeys).toEqual(['1', '2', '3']);

    // Exit Select mode via Done -> clears selection and hides checkboxes
    const doneBtn = rootHost.querySelector<HTMLButtonElement>('[data-mj-grid-select-toggle="true"]')!;
    expect(doneBtn.textContent).toBe('Done');
    doneBtn.click();
    expect(rootGrid.MultiSelectActive).toBe(false);
    expect(rootGrid.SelectedKeys).toEqual([]);
    expect(rootHost.querySelectorAll('[data-mj-row-checkbox]').length).toBe(0);
    expect(modeEvents).toEqual([true, false]);
    rootGrid.Destroy();
    rootHost.remove();

    // Nested Master-Detail sub-grid (Depth 1): AllowMultiSelect defaults to false, no Select toggle or checkboxes
    const nestedHost = document.createElement('div');
    document.body.appendChild(nestedHost);
    const nestedGrid = new MJGridController({
      Container: nestedHost,
      AriaLabel: 'Nested orders grid',
      UseSemanticTable: true,
      Depth: 1,
      Records: records,
      Schema: schema,
    });
    expect(nestedGrid.AllowMultiSelect).toBe(false);
    expect(nestedGrid.MultiSelectActive).toBe(false);
    expect(nestedHost.querySelector('[data-mj-grid-select-toggle="true"]')).toBeNull();
    nestedGrid.SetMultiSelectActive(true, true);
    expect(nestedGrid.MultiSelectActive).toBe(false);
    expect(nestedHost.querySelectorAll('[data-mj-row-checkbox]').length).toBe(0);
    nestedGrid.Destroy();
    nestedHost.remove();

    // Explicit AllowMultiSelect: false on root grid omits Select toggle completely
    const optOutHost = document.createElement('div');
    document.body.appendChild(optOutHost);
    const optOutGrid = new MJGridController({
      Container: optOutHost,
      AriaLabel: 'Readonly grid',
      UseSemanticTable: true,
      AllowMultiSelect: false,
      Records: records,
      Schema: schema,
    });
    expect(optOutGrid.AllowMultiSelect).toBe(false);
    expect(optOutHost.querySelector('[data-mj-grid-select-toggle="true"]')).toBeNull();
    optOutGrid.Destroy();
    optOutHost.remove();
  });
});
