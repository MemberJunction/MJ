import '@angular/compiler';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MJGlobal } from '@memberjunction/global';
import { BaseDashboardPart, DiscoverCompiledWidgets } from '@memberjunction/ng-dashboard-viewer';
import {
  DATA_EXPLORER_ENTITIES_WIDGET_CLASS,
  DataExplorerDashboardsModule,
  DataExplorerEntitiesWidgetComponent,
  LoadDataExplorerDashboardsWidgets,
  LoadDataExplorerEntitiesWidget,
} from '../../data-explorer-dashboards.module';

const DATA_EXPLORER_DIR = path.resolve(__dirname, '..');

function readDataExplorerFile(relativePath: string): string {
  return fs.readFileSync(path.join(DATA_EXPLORER_DIR, relativePath), 'utf8');
}

describe('DataExplorer Core Ops Primitives & DataExplorerEntitiesWidget', () => {
  it('registers DataExplorerEntitiesWidgetComponent under BaseDashboardPart and exports retention hooks from DataExplorerDashboardsModule', () => {
    expect(DataExplorerDashboardsModule).toBeDefined();
    LoadDataExplorerEntitiesWidget();
    LoadDataExplorerDashboardsWidgets();

    const registration = MJGlobal.Instance.ClassFactory.GetRegistration(
      BaseDashboardPart,
      DATA_EXPLORER_ENTITIES_WIDGET_CLASS,
    );
    expect(registration).toBeDefined();
    expect(registration?.SubClass).toBe(DataExplorerEntitiesWidgetComponent);

    const discovered = DiscoverCompiledWidgets(BaseDashboardPart);
    const match = discovered.find(d => d.CompiledWidgetClassName === DATA_EXPLORER_ENTITIES_WIDGET_CLASS);
    expect(match).toBeDefined();
    expect(match?.Title).toBe('Data Explorer Entities');
    expect(match?.SupportedSurfaces).toEqual(['home', 'dashboard']);
  });

  it('exposes complete static WidgetDiscoveryMetadata with home/dashboard surfaces and maxEntities schema', () => {
    const meta = DataExplorerEntitiesWidgetComponent.WidgetDiscoveryMetadata;
    expect(meta.CompiledWidgetClassName).toBe('DataExplorerEntitiesWidget');
    expect(meta.SupportedSurfaces).toEqual(['home', 'dashboard']);
    expect(meta.Icon).toBe('fa-solid fa-database');
    expect(meta.Properties?.some(p => p.name === 'maxEntities')).toBe(true);
    expect(meta.SettingsSchema?.properties?.['maxEntities']).toBeDefined();
  });

  it('uses ui-primitives-core elements across DataExplorerDashboardComponent and DataExplorerEntitiesWidgetComponent', () => {
    const dashboardHtml = readDataExplorerFile('data-explorer-dashboard.component.html');
    const dashboardTs = readDataExplorerFile('data-explorer-dashboard.component.ts');
    const widgetHtml = readDataExplorerFile('components/data-explorer-entities-widget.component.html');

    for (const tag of ['<mj-surface', '<mj-card', '<mj-badge', '<mj-row']) {
      expect(dashboardHtml).toContain(tag);
      expect(widgetHtml).toContain(tag);
    }
    expect(widgetHtml).toContain('<mj-stat-tile');

    expect(dashboardTs).toMatch(/extends Base(Dashboard|ResourceComponent)/);
    expect(dashboardTs).toContain('NotifyLoadComplete()');
  });

  it('enforces semantic --mj-* CSS tokens and strict zero-any / zero-.Get() TypeScript rules', () => {
    const widgetCss = readDataExplorerFile('components/data-explorer-entities-widget.component.css');
    const widgetTs = readDataExplorerFile('components/data-explorer-entities-widget.component.ts');

    expect(widgetCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(widgetCss).not.toMatch(/\brgba?\s*\(/i);
    expect(widgetCss).not.toMatch(/\bhsla?\s*\(/i);
    expect(widgetCss).toContain('var(--mj-');

    expect(widgetTs).not.toMatch(/:\s*any\b/);
    expect(widgetTs).not.toMatch(/\bas\s+any\b/);
    expect(widgetTs).not.toMatch(/\.\s*(Get|Set)\s*\(/);
    expect(widgetTs).not.toMatch(/\blocalStorage\b/);
  });
});
