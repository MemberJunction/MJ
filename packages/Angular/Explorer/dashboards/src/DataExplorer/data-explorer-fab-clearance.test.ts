import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));

/**
 * Data Explorer (L3) is the host that raises `--mj-pagination-padding-right`.
 * The record drawer already sits under the floating chat FAB, so the desktop
 * inset applies only while that drawer is closed. At <=768px the split stacks
 * and the bubble is smaller, so every pager — drawer open or closed — uses the
 * narrow footprint.
 */
describe('Data Explorer chat FAB pager clearance', () => {
    const css = readFileSync(join(here, 'data-explorer-dashboard.component.css'), 'utf8');
    const html = readFileSync(join(here, 'data-explorer-dashboard.component.html'), 'utf8');

    it('marks the entity canvas only when the record detail drawer is actually visible', () => {
        expect(html).toContain('[class.dx-record-detail-open]="State.detailPanelOpen && SelectedRecord !== null"');
    });

    it('clears the desktop bubble only while the drawer is closed', () => {
        expect(css).toContain('.content-body:not(.dx-record-detail-open)');
        expect(css).toContain(
            'var(--mj-space-6) + var(--mj-space-14) + var(--mj-space-2) + env(safe-area-inset-right, 0px)',
        );
    });

    it('uses the smaller bubble footprint at the 768px stack breakpoint for both drawer states', () => {
        expect(css).toContain('@media (max-width: 768px)');
        expect(css).toContain('.content-body.dx-record-detail-open');
        expect(css).toContain(
            'var(--mj-space-3) + var(--mj-space-11) + var(--mj-space-2) + env(safe-area-inset-right, 0px)',
        );
    });

    it('keeps the clearance rules on semantic spacing tokens', () => {
        const desktop = css.slice(css.indexOf('Floating chat FAB clearance'), css.indexOf('Consolidated Context Strip'));
        const mobileStart = css.indexOf('smaller bubble wins');
        const mobile = css.slice(mobileStart, css.indexOf('.content-header,', mobileStart));
        expect(desktop.length).toBeGreaterThan(0);
        expect(mobile.length).toBeGreaterThan(0);
        const added = `${desktop}\n${mobile}`;
        expect(added).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
        expect(added).not.toMatch(/\brgba?\s*\(/i);
        expect(added).not.toMatch(/\b(?:white|black)\b/);
    });
});
