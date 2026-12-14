import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const studioDir = resolve(here, '..');
const dashboardsSrcDir = resolve(studioDir, '..');

function readRelative(relPath: string): string {
    return readFileSync(resolve(dashboardsSrcDir, relPath), 'utf8');
}

describe('ComponentStudio & KnowledgeHub UI Primitives Adoption (Wave S5 Slice 3)', () => {
    it('imports @memberjunction/ui-primitives-core/angular inside component-studio-dashboards.module.ts', () => {
        const moduleSrc = readRelative('component-studio-dashboards.module.ts');
        expect(moduleSrc).toContain("from '@memberjunction/ui-primitives-core/angular'");
        expect(moduleSrc).toContain('MJSurfaceComponent');
        expect(moduleSrc).toContain('MJCardComponent');
        expect(moduleSrc).toContain('MJStatTileComponent');
        expect(moduleSrc).toContain('MJMetricComponent');
        expect(moduleSrc).toContain('MJBadgeComponent');
        expect(moduleSrc).toContain('MJRowComponent');
        expect(moduleSrc).toContain('MJIconComponent');
    });

    it('renders verified <mj-card> and <mj-badge> primitives inside ComponentStudio browser & workspace chrome', () => {
        const browserHtml = readRelative('ComponentStudio/components/browser/component-browser.component.html');
        expect(browserHtml).toContain('<mj-card');
        expect(browserHtml).toContain('<mj-badge');
        expect(browserHtml).not.toMatch(/\[class\]="/);

        const studioHtml = readRelative('ComponentStudio/component-studio-dashboard.component.html');
        expect(studioHtml).toContain('<mj-badge');
    });

    it('renders verified <mj-surface>, <mj-card>, <mj-row>, and <mj-badge> primitives across KnowledgeHub dashboards', () => {
        const analyticsHtml = readRelative('KnowledgeHub/components/analytics/analytics-resource.component.html');
        expect(analyticsHtml).toContain('<mj-surface');
        expect(analyticsHtml).toContain('<mj-card');
        expect(analyticsHtml).toContain('<mj-badge');

        const configHtml = readRelative('KnowledgeHub/components/config/knowledge-config-resource.component.html');
        expect(configHtml).toContain('<mj-card');
        expect(configHtml).toContain('<mj-row');
        expect(configHtml).toContain('<mj-badge');

        const fpHtml = readRelative('KnowledgeHub/components/feature-pipelines/feature-pipelines-resource.component.html');
        expect(fpHtml).toContain('<mj-card');
        expect(fpHtml).toContain('<mj-badge');
    });
});
