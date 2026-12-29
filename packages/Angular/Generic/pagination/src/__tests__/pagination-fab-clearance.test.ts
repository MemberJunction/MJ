import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const cssPath = join(dirname(fileURLToPath(import.meta.url)), '../lib/pagination.component.css');

/**
 * L1 contract: `<mj-pagination>` keeps a compact default end inset and exposes
 * `--mj-pagination-padding-right` so an L3 host (Data Explorer) can clear the
 * floating chat FAB without pushing that gap into modals and embedded grids.
 */
describe('mj-pagination FAB clearance contract', () => {
    it('defaults the end padding to --mj-space-3 and lets hosts override it', () => {
        const css = readFileSync(cssPath, 'utf8');
        expect(css).toContain('padding-inline-end: var(--mj-pagination-padding-right, var(--mj-space-3));');
        expect(css).toContain('padding-inline-start: var(--mj-space-3);');
        expect(css).toContain('padding-block: var(--mj-space-1-5);');
        expect(css).toMatch(/\.pagination\s*\{[^}]*flex-wrap:\s*wrap;/s);
        expect(css).toMatch(/\.pager-controls\s*\{[^}]*flex-wrap:\s*wrap;/s);
        expect(css).toContain('flex-shrink: 0;');
        expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
        expect(css).not.toMatch(/\brgba?\s*\(/i);
    });
});
