/**
 * Pure L1 Vanilla DOM Multi-Tab Drilldown Pane Controller (`MJDrilldownTabsPaneController`).
 * Renders the color-matched multi-tab strip, "Open as Grid Filter" & "Close all" controls,
 * and an embedded `MJGridController` displaying the active tab's filtered rows.
 */

import type {
  HydratedDrilldownTab,
  PersistedDrilldownTab,
} from '../engines/drilldown-tabs.engine.js';
import type { DisplayRecord, IDatasetSchema } from '../types/dataset-schema.js';
import { CreateHtmlElement } from './dom-a11y.js';
import { MJGridController } from './grid.controller.js';

/** Options for {@link MJDrilldownTabsPaneController}. */
export interface MJDrilldownTabsPaneOptions {
  Container: HTMLElement;
  Tabs?: readonly HydratedDrilldownTab[];
  ActiveTabId?: string | null;
  Schema?: IDatasetSchema | null;
  KeyField?: string;
  DeniedFields?: readonly string[];
  TestIdPrefix?: string;
  OnTabSelect?: (tabId: string) => void;
  OnTabClose?: (tabId: string) => void;
  OnCloseAll?: () => void;
  OnOpenAsGridFilter?: (tab: PersistedDrilldownTab) => void;
  OnRowSelect?: (record: DisplayRecord, rowKey: string) => void;
  OnRowOpen?: (record: DisplayRecord, rowKey: string) => void;
  /** Optional CTA rendered in the drilldown header for unconfigured aggregated queries ("Connect a Detail View or Query ->"). */
  OnConnectTarget?: (() => void) | null;
  /** Label for the optional connect-target CTA button. */
  ConnectTargetLabel?: string;
  /** Optional action button for opening a target-bound View or Query in a full tab. */
  OnOpenFullTarget?: (tab: PersistedDrilldownTab) => void;
  /** Label for the optional open-full-target button. */
  OpenFullTargetLabel?: string;
  /** When true, suppresses the built-in in-memory L1 grid so a host (e.g. L2A target-bound viewer) can render the tab body. */
  HideBuiltInGrid?: boolean;
}

/** Pure L1 multi-tab drilldown pane embedding an L1 `MJGridController`. */
export class MJDrilldownTabsPaneController {
  private readonly container: HTMLElement;
  private tabs: readonly HydratedDrilldownTab[];
  private activeTabId: string | null;
  private schema: IDatasetSchema | null;
  private keyField: string;
  private deniedFields: readonly string[];
  private testIdPrefix: string;
  private onTabSelect?: (tabId: string) => void;
  private onTabClose?: (tabId: string) => void;
  private onCloseAll?: () => void;
  private onOpenAsGridFilter?: (tab: PersistedDrilldownTab) => void;
  private onRowSelect?: (record: DisplayRecord, rowKey: string) => void;
  private onRowOpen?: (record: DisplayRecord, rowKey: string) => void;
  private onConnectTarget?: () => void;
  private connectTargetLabel: string;
  private onOpenFullTarget?: (tab: PersistedDrilldownTab) => void;
  private openFullTargetLabel: string;
  private hideBuiltInGrid: boolean;

  private panelEl: HTMLElement | null = null;
  private tabStripEl: HTMLElement | null = null;
  private actionsEl: HTMLElement | null = null;
  private gridHostEl: HTMLElement | null = null;
  private gridController: MJGridController | null = null;
  private destroyed = false;

  constructor(options: MJDrilldownTabsPaneOptions) {
    this.container = options.Container;
    this.tabs = options.Tabs ?? [];
    this.activeTabId = options.ActiveTabId ?? null;
    this.schema = options.Schema ?? null;
    this.keyField = options.KeyField ?? 'ID';
    this.deniedFields = options.DeniedFields ?? [];
    this.testIdPrefix = options.TestIdPrefix ?? 'drilldown';
    this.onTabSelect = options.OnTabSelect;
    this.onTabClose = options.OnTabClose;
    this.onCloseAll = options.OnCloseAll;
    this.onOpenAsGridFilter = options.OnOpenAsGridFilter;
    this.onRowSelect = options.OnRowSelect;
    this.onRowOpen = options.OnRowOpen;
    this.onConnectTarget = options.OnConnectTarget ?? undefined;
    this.connectTargetLabel = options.ConnectTargetLabel ?? 'Connect a Detail View or Query →';
    this.onOpenFullTarget = options.OnOpenFullTarget ?? undefined;
    this.openFullTargetLabel = options.OpenFullTargetLabel ?? 'Open Full View';
    this.hideBuiltInGrid = Boolean(options.HideBuiltInGrid);
    this.render();
  }

  public Update(patch: Partial<Omit<MJDrilldownTabsPaneOptions, 'Container'>>): void {
    if (this.destroyed) return;
    if (patch.Tabs !== undefined) this.tabs = patch.Tabs;
    if (patch.ActiveTabId !== undefined) this.activeTabId = patch.ActiveTabId;
    if (patch.Schema !== undefined) this.schema = patch.Schema ?? null;
    if (patch.KeyField !== undefined) this.keyField = patch.KeyField;
    if (patch.DeniedFields !== undefined) this.deniedFields = patch.DeniedFields;
    if (patch.TestIdPrefix !== undefined) this.testIdPrefix = patch.TestIdPrefix;
    if (patch.OnTabSelect !== undefined) this.onTabSelect = patch.OnTabSelect;
    if (patch.OnTabClose !== undefined) this.onTabClose = patch.OnTabClose;
    if (patch.OnCloseAll !== undefined) this.onCloseAll = patch.OnCloseAll;
    if (patch.OnOpenAsGridFilter !== undefined) this.onOpenAsGridFilter = patch.OnOpenAsGridFilter;
    if (patch.OnRowSelect !== undefined) this.onRowSelect = patch.OnRowSelect;
    if (patch.OnRowOpen !== undefined) this.onRowOpen = patch.OnRowOpen;
    if ('OnConnectTarget' in patch) this.onConnectTarget = patch.OnConnectTarget ?? undefined;
    if (patch.ConnectTargetLabel !== undefined) this.connectTargetLabel = patch.ConnectTargetLabel;
    if ('OnOpenFullTarget' in patch) this.onOpenFullTarget = patch.OnOpenFullTarget ?? undefined;
    if (patch.OpenFullTargetLabel !== undefined) this.openFullTargetLabel = patch.OpenFullTargetLabel;
    if (patch.HideBuiltInGrid !== undefined) this.hideBuiltInGrid = Boolean(patch.HideBuiltInGrid);
    this.render();
  }

  public Destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.gridController) {
      this.gridController.Destroy();
      this.gridController = null;
    }
    this.container.textContent = '';
    this.panelEl = null;
    this.tabStripEl = null;
    this.actionsEl = null;
    this.gridHostEl = null;
  }

  private resolveActiveEntry(): HydratedDrilldownTab | null {
    if (this.tabs.length === 0) return null;
    if (this.activeTabId) {
      const match = this.tabs.find((t) => t.Tab.id === this.activeTabId);
      if (match) return match;
    }
    return this.tabs[0] ?? null;
  }

  private render(): void {
    const doc = this.container.ownerDocument;
    if (!this.panelEl || !this.container.contains(this.panelEl)) {
      this.container.textContent = '';
      const panel = CreateHtmlElement(doc, 'div', {
        class: 'mj-drilldown-tabs-panel',
        'data-testid': `${this.testIdPrefix}-drilldown-panel`,
      });
      const header = CreateHtmlElement(doc, 'div', { class: 'mj-drilldown-tabs-header' });
      const strip = CreateHtmlElement(doc, 'div', {
        class: 'mj-drilldown-tab-strip',
        role: 'tablist',
        'aria-label': 'Drill-down tabs',
      });
      const actions = CreateHtmlElement(doc, 'div', { class: 'mj-drilldown-tabs-actions' });
      header.appendChild(strip);
      header.appendChild(actions);

      const gridWrap = CreateHtmlElement(doc, 'div', { class: 'mj-drilldown-grid-wrap' });
      const gridHost = CreateHtmlElement(doc, 'div', { class: 'mj-drilldown-grid-host' });
      gridWrap.appendChild(gridHost);

      panel.appendChild(header);
      panel.appendChild(gridWrap);
      this.container.appendChild(panel);

      this.panelEl = panel;
      this.tabStripEl = strip;
      this.actionsEl = actions;
      this.gridHostEl = gridHost;
    }

    const active = this.resolveActiveEntry();
    this.renderTabStrip(doc, active);
    this.renderActions(doc, active);
    this.syncGrid(active);
  }

  private renderTabStrip(doc: Document, active: HydratedDrilldownTab | null): void {
    if (!this.tabStripEl) return;
    this.tabStripEl.textContent = '';

    for (const entry of this.tabs) {
      const isActive = active?.Tab.id === entry.Tab.id;
      const tabEl = CreateHtmlElement(doc, 'div', {
        class: `mj-drilldown-tab${isActive ? ' mj-drilldown-tab--active' : ''}`,
        role: 'tab',
        tabindex: isActive ? '0' : '-1',
        'aria-selected': String(isActive),
        'data-testid': 'drilldown-tab',
        'data-tab-id': entry.Tab.id,
        title: `${entry.Tab.label} (${entry.Records.length})`,
      });
      if (entry.Tab.accentColor) {
        tabEl.style.setProperty('--drilldown-tab-accent', entry.Tab.accentColor);
      }

      const swatch = CreateHtmlElement(doc, 'span', {
        class: 'mj-drilldown-tab-swatch',
        'aria-hidden': 'true',
      });
      swatch.style.backgroundColor = entry.Tab.accentColor ?? 'var(--mj-brand-primary)';
      tabEl.appendChild(swatch);

      tabEl.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-drilldown-tab-label' }, entry.Tab.label));
      tabEl.appendChild(
        CreateHtmlElement(doc, 'span', { class: 'mj-drilldown-tab-count' }, `(${entry.Records.length})`),
      );

      const closeBtn = CreateHtmlElement(doc, 'button', {
        type: 'button',
        class: 'mj-drilldown-tab-close',
        'aria-label': `Close ${entry.Tab.label}`,
        'data-testid': 'drilldown-tab-close',
      }, '×');
      closeBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.onTabClose?.(entry.Tab.id);
      });
      tabEl.appendChild(closeBtn);

      tabEl.addEventListener('click', () => {
        this.onTabSelect?.(entry.Tab.id);
      });
      tabEl.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          this.onTabSelect?.(entry.Tab.id);
        }
      });

      this.tabStripEl.appendChild(tabEl);
    }
  }

  private renderActions(doc: Document, active: HydratedDrilldownTab | null): void {
    if (!this.actionsEl) return;
    this.actionsEl.textContent = '';

    if (active && this.onConnectTarget) {
      const connectBtn = CreateHtmlElement(doc, 'button', {
        type: 'button',
        class: 'mj-drilldown-action-btn mj-drilldown-action-btn--primary',
        'data-testid': `${this.testIdPrefix}-drilldown-connect-target-btn`,
      });
      connectBtn.appendChild(CreateHtmlElement(doc, 'i', { class: 'fa-solid fa-link', 'aria-hidden': 'true' }));
      connectBtn.appendChild(CreateHtmlElement(doc, 'span', undefined, this.connectTargetLabel));
      connectBtn.addEventListener('click', () => {
        this.onConnectTarget?.();
      });
      this.actionsEl.appendChild(connectBtn);
    }

    if (active && this.onOpenFullTarget) {
      const openFullBtn = CreateHtmlElement(doc, 'button', {
        type: 'button',
        class: 'mj-drilldown-action-btn mj-drilldown-action-btn--primary',
        'data-testid': `${this.testIdPrefix}-drilldown-open-full-target-btn`,
      });
      openFullBtn.appendChild(CreateHtmlElement(doc, 'i', { class: 'fa-solid fa-arrow-up-right-from-square', 'aria-hidden': 'true' }));
      openFullBtn.appendChild(CreateHtmlElement(doc, 'span', undefined, this.openFullTargetLabel));
      openFullBtn.addEventListener('click', () => {
        this.onOpenFullTarget?.(active.Tab);
      });
      this.actionsEl.appendChild(openFullBtn);
    }

    if (active && !this.hideBuiltInGrid) {
      const openGridBtn = CreateHtmlElement(doc, 'button', {
        type: 'button',
        class: 'mj-drilldown-action-btn',
        'data-testid': `${this.testIdPrefix}-drilldown-open-grid-btn`,
      });
      openGridBtn.appendChild(CreateHtmlElement(doc, 'i', { class: 'fa-solid fa-table', 'aria-hidden': 'true' }));
      openGridBtn.appendChild(CreateHtmlElement(doc, 'span', undefined, 'Open as Grid Filter'));
      openGridBtn.addEventListener('click', () => {
        this.onOpenAsGridFilter?.(active.Tab);
      });
      this.actionsEl.appendChild(openGridBtn);
    }

    const closeAllLabel = this.tabs.length > 1 ? 'Close all drill-down tabs' : 'Close drilldown';
    const closeAllBtn = CreateHtmlElement(doc, 'button', {
      type: 'button',
      class: 'mj-drilldown-action-btn mj-drilldown-action-btn--icon',
      'aria-label': closeAllLabel,
      title: closeAllLabel,
      'data-testid': `${this.testIdPrefix}-drilldown-close-btn`,
    }, '×');
    closeAllBtn.addEventListener('click', () => {
      this.onCloseAll?.();
    });
    this.actionsEl.appendChild(closeAllBtn);
  }

  private syncGrid(active: HydratedDrilldownTab | null): void {
    if (!this.gridHostEl) return;
    if (this.hideBuiltInGrid) {
      if (this.gridController) {
        this.gridController.Destroy();
        this.gridController = null;
      }
      this.gridHostEl.style.display = 'none';
      return;
    }
    this.gridHostEl.style.display = '';
    const rows = active ? active.Records : [];
    if (!this.gridController) {
      const ctrl = new MJGridController({
        Container: this.gridHostEl,
        Records: rows,
        Schema: this.schema,
        KeyField: this.keyField,
        DeniedFields: this.deniedFields,
        Config: {
          density: 'compact',
          showToolbar: false,
          showTotalsFooter: false,
          enableInlineEdit: false,
        },
        AriaLabel: active ? `Drilldown records for ${active.Tab.label}` : 'Drilldown records',
        EmptyMessage: 'No matching records.',
      });
      ctrl.On('AfterRowSelect', (ev) => {
        const rec = ctrl.Records.find((r, i) => String(r[this.keyField] ?? i) === ev.RowKey) ?? {};
        this.onRowSelect?.(rec, ev.RowKey);
      });
      ctrl.On('AfterItemActivate', (ev) => {
        this.onRowOpen?.(ev.Record ?? {}, ev.ItemKey);
      });
      this.gridController = ctrl;
      return;
    }

    this.gridController.Update({
      Records: rows,
      Schema: this.schema,
      KeyField: this.keyField,
      DeniedFields: this.deniedFields,
      AriaLabel: active ? `Drilldown records for ${active.Tab.label}` : 'Drilldown records',
    });
  }
}
