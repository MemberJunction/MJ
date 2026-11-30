import '@angular/compiler';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MJGlobal } from '@memberjunction/global';
import { BaseDashboardPart, DiscoverCompiledWidgets } from '@memberjunction/ng-dashboard-viewer';
import {
  LoadSchedulingDashboardsWidgets,
  LoadSchedulingHealthWidget,
  SCHEDULING_HEALTH_WIDGET_CLASS,
  SchedulingDashboardsModule,
  SchedulingHealthWidgetComponent,
} from '../../scheduling-dashboards.module';

const SRC_ROOT = path.resolve(__dirname, '../..');

function readFromSrc(relativePath: string): string {
  return fs.readFileSync(path.join(SRC_ROOT, relativePath), 'utf8');
}

describe('Scheduling, WorkQueue & Testing Core Ops Primitives + SchedulingHealthWidget', () => {
  it('registers SchedulingHealthWidgetComponent under BaseDashboardPart and exports retention hooks from SchedulingDashboardsModule', () => {
    expect(SchedulingDashboardsModule).toBeDefined();
    LoadSchedulingHealthWidget();
    LoadSchedulingDashboardsWidgets();

    const registration = MJGlobal.Instance.ClassFactory.GetRegistration(
      BaseDashboardPart,
      SCHEDULING_HEALTH_WIDGET_CLASS,
    );
    expect(registration).toBeDefined();
    expect(registration?.SubClass).toBe(SchedulingHealthWidgetComponent);

    const discovered = DiscoverCompiledWidgets(BaseDashboardPart);
    const match = discovered.find(d => d.CompiledWidgetClassName === SCHEDULING_HEALTH_WIDGET_CLASS);
    expect(match).toBeDefined();
    expect(match?.Title).toBe('Scheduling Health');
    expect(match?.SupportedSurfaces).toEqual(['home', 'dashboard', 'tray']);
  });

  it('exposes complete static WidgetDiscoveryMetadata with tray surface and maxRuns schema', () => {
    const meta = SchedulingHealthWidgetComponent.WidgetDiscoveryMetadata;
    expect(meta.CompiledWidgetClassName).toBe('SchedulingHealthWidget');
    expect(meta.SupportedSurfaces).toEqual(['home', 'dashboard', 'tray']);
    expect(meta.Icon).toBe('fa-solid fa-calendar-check');
    expect(meta.Properties?.some(p => p.name === 'maxRuns')).toBe(true);
    expect(meta.SettingsSchema?.properties?.['maxRuns']).toBeDefined();
  });

  it('renders ui-primitives-core elements across Scheduling, WorkQueue, and Testing dashboards', () => {
    const schedOverview = readFromSrc('Scheduling/components/scheduling-overview.component.html');
    const schedJobs = readFromSrc('Scheduling/components/scheduling-jobs.component.html');
    const schedActivity = readFromSrc('Scheduling/components/scheduling-activity.component.html');
    const schedWidget = readFromSrc('Scheduling/components/scheduling-health-widget.component.html');

    for (const tag of ['<mj-surface', '<mj-stat-tile', '<mj-card', '<mj-badge', '<mj-row']) {
      expect(schedOverview).toContain(tag);
      expect(schedWidget).toContain(tag);
    }
    expect(schedJobs).toContain('<mj-card');
    expect(schedJobs).toContain('<mj-badge');
    expect(schedActivity).toContain('<mj-card');
    expect(schedActivity).toContain('<mj-badge');

    const wqOverview = readFromSrc('WorkQueue/components/work-queue-overview.component.html');
    const wqDeadLetters = readFromSrc('WorkQueue/components/work-queue-dead-letters.component.html');
    const wqPartitions = readFromSrc('WorkQueue/components/work-queue-partitions.component.html');
    expect(wqOverview).toContain('<mj-surface');
    expect(wqOverview).toContain('<mj-stat-tile');
    expect(wqOverview).toContain('<mj-card');
    expect(wqOverview).toContain('<mj-badge');
    expect(wqDeadLetters).toContain('<mj-badge');
    expect(wqPartitions).toContain('<mj-badge');

    const testDash = readFromSrc('Testing/components/testing-dashboard-tab.component.ts');
    const testRuns = readFromSrc('Testing/components/testing-runs.component.ts');
    const testReview = readFromSrc('Testing/components/testing-review.component.ts');
    const testAnalytics = readFromSrc('Testing/components/testing-analytics.component.ts');
    expect(testDash).toContain('<mj-surface');
    expect(testDash).toContain('<mj-stat-tile');
    expect(testDash).toContain('<mj-card');
    expect(testDash).toContain('<mj-badge');
    expect(testRuns).toContain('<mj-stat-tile');
    expect(testReview).toContain('<mj-stat-tile');
    expect(testAnalytics).toContain('<mj-card');
    expect(testAnalytics).toContain('<mj-badge');
  });

  it('preserves BaseResourceComponent / NotifyLoadComplete and semantic CSS tokens with zero any', () => {
    const widgetCss = readFromSrc('Scheduling/components/scheduling-health-widget.component.css');
    const widgetTs = readFromSrc('Scheduling/components/scheduling-health-widget.component.ts');
    const wqOverviewTs = readFromSrc('WorkQueue/components/work-queue-overview.component.ts');

    expect(widgetCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(widgetCss).not.toMatch(/\brgba?\s*\(/i);
    expect(widgetCss).toContain('var(--mj-');

    for (const src of [widgetTs, wqOverviewTs]) {
      expect(src).not.toMatch(/:\s*any\b/);
      expect(src).not.toMatch(/\bas\s+any\b/);
      expect(src).not.toMatch(/\.\s*(Get|Set)\s*\(/);
      expect(src).not.toMatch(/\blocalStorage\b/);
    }

    for (const resourceFile of [
      'Scheduling/scheduling-dashboard.component.ts',
      'Testing/testing-dashboard.component.ts',
    ]) {
      const content = readFromSrc(resourceFile);
      expect(content).toMatch(/extends Base(Dashboard|ResourceComponent)/);
      expect(content).toContain('NotifyLoadComplete()');
    }

    const workQueueDash = readFromSrc('WorkQueue/work-queue-dashboard.component.ts');
    expect(workQueueDash).toContain('extends BaseDashboard');
  });
});
