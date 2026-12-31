import '@angular/compiler';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MJGlobal } from '@memberjunction/global';
import { BaseDashboardPart, DiscoverCompiledWidgets } from '@memberjunction/ng-dashboard-viewer';
import {
    LoadSystemHealthWidget,
    SYSTEM_HEALTH_WIDGET_CLASS,
    SystemHealthWidgetComponent,
} from '../system-health-widget.component';

const here = dirname(fileURLToPath(import.meta.url));
const diagDir = resolve(here, '..');
const dashboardsSrcDir = resolve(diagDir, '..');

function readRelative(relPath: string): string {
    return readFileSync(resolve(dashboardsSrcDir, relPath), 'utf8');
}

describe('Admin, SystemDiagnostics & HealthObservatory Primitives & SystemHealthWidgetComponent (Wave S5 Slice 3)', () => {
    it('registers SystemHealthWidgetComponent under BaseDashboardPart in ClassFactory with SupportedSurfaces [home, dashboard, tray]', () => {
        LoadSystemHealthWidget();

        const reg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseDashboardPart, SYSTEM_HEALTH_WIDGET_CLASS);
        expect(reg).toBeDefined();
        expect(reg?.SubClass).toBe(SystemHealthWidgetComponent);

        const discovered = DiscoverCompiledWidgets(BaseDashboardPart);
        const match = discovered.find(w => w.CompiledWidgetClassName === SYSTEM_HEALTH_WIDGET_CLASS);
        expect(match).toBeDefined();
        expect(match?.Title).toBe('System Health & Diagnostics');
        expect(match?.SupportedSurfaces).toEqual(['home', 'dashboard', 'tray']);
        expect(match?.DefaultSizeClass).toBe('md');
        expect(match?.DefaultColSpan).toBe(6);
        expect(match?.DefaultRowSpan).toBe(2);
        expect(match?.Properties?.map(p => p.name)).toEqual(['showCacheStats', 'maxSignals']);
        expect(match?.SettingsSchema?.properties).toHaveProperty('showCacheStats');
        expect(match?.SettingsSchema?.properties).toHaveProperty('maxSignals');
    });

    it('exports and retains SystemHealthWidgetComponent via core-dashboards.module.ts without modifying public-api.ts', () => {
        const coreModuleSource = readRelative('core-dashboards.module.ts');
        expect(coreModuleSource).toContain("from '@memberjunction/ui-primitives-core/angular'");
        expect(coreModuleSource).toContain('MJSurfaceComponent');
        expect(coreModuleSource).toContain('MJCardComponent');
        expect(coreModuleSource).toContain('MJStatTileComponent');
        expect(coreModuleSource).toContain('MJMetricComponent');
        expect(coreModuleSource).toContain('MJBadgeComponent');
        expect(coreModuleSource).toContain('MJRowComponent');
        expect(coreModuleSource).toContain('SystemHealthWidgetComponent');
        expect(coreModuleSource).toContain('LoadSystemHealthWidget()');

        const publicApiSource = readRelative('public-api.ts');
        expect(publicApiSource).toContain("export * from './core-dashboards.module'");
    });

    it('composes verified UI primitives across Admin, SystemDiagnostics, HealthObservatory, and SystemHealthWidget', () => {
        const widgetHtml = readRelative('SystemDiagnostics/system-health-widget.component.html');
        expect(widgetHtml).toContain('<mj-surface');
        expect(widgetHtml).toContain('<mj-stat-tile');
        expect(widgetHtml).toContain('<mj-card');
        expect(widgetHtml).toContain('<mj-metric');
        expect(widgetHtml).toContain('<mj-badge');
        expect(widgetHtml).toContain('<mj-row');
        expect(widgetHtml).toContain('<mj-icon');

        const adminHtml = readRelative('Admin/admin-container.component.html');
        expect(adminHtml).toContain('<mj-page-header');
        expect(adminHtml).toContain('<mj-left-nav');
        expect(adminHtml).toContain('<mj-surface');

        const diagTs = readRelative('SystemDiagnostics/system-diagnostics.component.ts');
        expect(diagTs).toContain('<mj-surface');
        expect(diagTs).toContain('<mj-stat-tile');
        expect(diagTs).toContain('<mj-card');
        expect(diagTs).toContain('<mj-metric');
        expect(diagTs).toContain('<mj-badge');
        expect(diagTs).toContain('<mj-row');

        const observatoryHtml = readRelative('HealthObservatory/health-observatory.component.html');
        expect(observatoryHtml).toContain('<mj-surface');
        expect(observatoryHtml).toContain('<mj-card');
        expect(observatoryHtml).toContain('<mj-badge');
        expect(observatoryHtml).toContain("'GREEN'");
        expect(observatoryHtml).toContain("'RED'");
        expect(observatoryHtml).not.toContain("'Green'");
    });

    it('enforces strict typing, zero localStorage, and semantic --mj-* tokens in SystemHealthWidget', () => {
        const widgetTs = readRelative('SystemDiagnostics/system-health-widget.component.ts');
        expect(widgetTs).not.toMatch(/:\s*any\b|\bas\s+any\b/);
        expect(widgetTs).not.toMatch(/\.Get\s*\(|\.Set\s*\(/);
        expect(widgetTs).not.toMatch(/\blocalStorage\b|\bsessionStorage\b/);

        const widgetCss = readRelative('SystemDiagnostics/system-health-widget.component.css');
        expect(widgetCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
        expect(widgetCss).not.toMatch(/\brgba?\s*\(|\bhsla?\s*\(/);
        expect(widgetCss).toContain('--mj-');
    });
});
