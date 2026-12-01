import '@angular/compiler';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MJGlobal } from '@memberjunction/global';
import { BaseDashboardPart, DiscoverCompiledWidgets } from '@memberjunction/ng-dashboard-viewer';
import {
  ACTIONS_SUMMARY_WIDGET_CLASS,
  ActionsDashboardsModule,
  ActionsSummaryWidgetComponent,
  LoadActionsDashboardsWidgets,
  LoadActionsSummaryWidget,
} from '../../actions-dashboards.module';

const ACTIONS_DIR = path.resolve(__dirname, '..');

function readActionsFile(relativePath: string): string {
  return fs.readFileSync(path.join(ACTIONS_DIR, relativePath), 'utf8');
}

describe('Actions Core Ops Primitives & ActionsSummaryWidget', () => {
  it('registers ActionsSummaryWidgetComponent under BaseDashboardPart and exports retention hooks from ActionsDashboardsModule', () => {
    expect(ActionsDashboardsModule).toBeDefined();
    LoadActionsSummaryWidget();
    LoadActionsDashboardsWidgets();

    const registration = MJGlobal.Instance.ClassFactory.GetRegistration(
      BaseDashboardPart,
      ACTIONS_SUMMARY_WIDGET_CLASS,
    );
    expect(registration).toBeDefined();
    expect(registration?.SubClass).toBe(ActionsSummaryWidgetComponent);

    const discovered = DiscoverCompiledWidgets(BaseDashboardPart);
    const match = discovered.find(d => d.CompiledWidgetClassName === ACTIONS_SUMMARY_WIDGET_CLASS);
    expect(match).toBeDefined();
    expect(match?.Title).toBe('Actions Summary');
    expect(match?.SupportedSurfaces).toEqual(['home', 'dashboard', 'desktop-widget']);
  });

  it('exposes complete static WidgetDiscoveryMetadata with desktop-widget surface and maxItems schema', () => {
    const meta = ActionsSummaryWidgetComponent.WidgetDiscoveryMetadata;
    expect(meta.CompiledWidgetClassName).toBe('ActionsSummaryWidget');
    expect(meta.SupportedSurfaces).toEqual(['home', 'dashboard', 'desktop-widget']);
    expect(meta.Icon).toBe('fa-solid fa-bolt');
    expect(meta.DefaultColSpan).toBeGreaterThan(0);
    expect(meta.DefaultRowSpan).toBeGreaterThan(0);
    expect(meta.Properties?.some(p => p.name === 'maxItems')).toBe(true);
    expect(meta.SettingsSchema?.properties?.['maxItems']).toBeDefined();
  });

  it('uses ui-primitives-core elements across ActionsOverviewComponent, ExecutionMonitoringComponent, and ActionsSummaryWidgetComponent templates', () => {
    const overviewHtml = readActionsFile('components/actions-overview.component.html');
    const monitoringHtml = readActionsFile('components/execution-monitoring.component.html');
    const widgetHtml = readActionsFile('components/actions-summary-widget.component.html');

    for (const tag of ['<mj-surface', '<mj-stat-tile', '<mj-card', '<mj-badge', '<mj-row']) {
      expect(overviewHtml).toContain(tag);
      expect(widgetHtml).toContain(tag);
    }
    for (const tag of ['<mj-surface', '<mj-stat-tile', '<mj-card', '<mj-badge']) {
      expect(monitoringHtml).toContain(tag);
    }
  });

  it('uses semantic --mj-* CSS tokens without hardcoded color literals or forbidden patterns', () => {
    const widgetCss = readActionsFile('components/actions-summary-widget.component.css');
    const widgetTs = readActionsFile('components/actions-summary-widget.component.ts');
    const overviewTs = readActionsFile('components/actions-overview.component.ts');
    const monitoringTs = readActionsFile('components/execution-monitoring.component.ts');

    expect(widgetCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(widgetCss).not.toMatch(/\brgba?\s*\(/i);
    expect(widgetCss).not.toMatch(/\bhsla?\s*\(/i);
    expect(widgetCss).toContain('var(--mj-');

    expect(widgetTs).not.toMatch(/:\s*any\b/);
    expect(widgetTs).not.toMatch(/\bas\s+any\b/);
    expect(widgetTs).not.toMatch(/\.\s*(Get|Set)\s*\(/);
    expect(widgetTs).not.toMatch(/\blocalStorage\b/);

    expect(overviewTs).toContain('extends BaseResourceComponent');
    expect(overviewTs).toContain('NotifyLoadComplete()');
    expect(monitoringTs).toContain('extends BaseResourceComponent');
    expect(monitoringTs).toContain('NotifyLoadComplete()');
  });
});
