// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import type { IDatasetSchema } from '../../index.js';
import {
  InstallLayerXRay,
  IsLayerXRayActive,
  LAYER_XRAY_ATTR,
  LAYER_XRAY_UI_LAYER_ATTR,
  LAYER_XRAY_UI_NAME_ATTR,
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
