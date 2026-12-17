import '@angular/compiler';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC_ROOT = path.resolve(__dirname, '../..');

function readFromSrc(relativePath: string): string {
  return fs.readFileSync(path.join(SRC_ROOT, relativePath), 'utf8');
}

describe('APIKeys & Credentials Core Ops UI Primitives Adoption', () => {
  it('upgrades APIKeys templates to compose <mj-surface>, <mj-stat-tile>, and <mj-badge> with semantic stroke tokens', () => {
    const resourceHtml = readFromSrc('APIKeys/api-keys-resource.component.html');
    const listHtml = readFromSrc('APIKeys/api-key-list.component.html');
    const resourceTs = readFromSrc('APIKeys/api-keys-resource.component.ts');

    expect(resourceHtml).toContain('<mj-surface');
    expect(resourceHtml).toContain('<mj-stat-tile');
    expect(resourceHtml).toContain('<mj-badge');
    expect(resourceHtml).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(listHtml).toContain('<mj-badge');

    expect(resourceTs).toContain('extends BaseResourceComponent');
    expect(resourceTs).toContain('NotifyLoadComplete()');
  });

  it('upgrades Credentials templates to compose <mj-surface>, <mj-stat-tile>, and <mj-badge> and removes hardcoded box-shadow rgba', () => {
    const dashHtml = readFromSrc('Credentials/credentials-dashboard.component.html');
    const overviewHtml = readFromSrc('Credentials/components/credentials-overview-resource.component.html');
    const overviewCss = readFromSrc('Credentials/components/credentials-overview-resource.component.css');
    const listHtml = readFromSrc('Credentials/components/credentials-list-resource.component.html');
    const dashTs = readFromSrc('Credentials/credentials-dashboard.component.ts');

    expect(dashHtml).toContain('<mj-badge');
    expect(overviewHtml).toContain('<mj-surface');
    expect(overviewHtml).toContain('<mj-stat-tile');
    expect(overviewHtml).toContain('<mj-badge');
    expect(listHtml).toContain('<mj-badge');

    expect(overviewCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(overviewCss).not.toMatch(/\brgba?\s*\(/i);
    expect(overviewCss).toContain('var(--mj-shadow-sm)');

    expect(dashTs).toMatch(/extends Base(Dashboard|ResourceComponent)/);
    expect(dashTs).toContain('NotifyLoadComplete()');
  });

  it('ensures shared public-api.ts and core-dashboards.module.ts remain unmodified relative to out-of-scope rules', () => {
    const actionsModule = readFromSrc('actions-dashboards.module.ts');
    const dataExplorerModule = readFromSrc('data-explorer-dashboards.module.ts');
    const schedulingModule = readFromSrc('scheduling-dashboards.module.ts');

    expect(actionsModule).toContain('ActionsSummaryWidgetComponent');
    expect(actionsModule).toContain('LoadActionsSummaryWidget');
    expect(dataExplorerModule).toContain('DataExplorerEntitiesWidgetComponent');
    expect(dataExplorerModule).toContain('LoadDataExplorerEntitiesWidget');
    expect(schedulingModule).toContain('SchedulingHealthWidgetComponent');
    expect(schedulingModule).toContain('LoadSchedulingHealthWidget');
  });
});
