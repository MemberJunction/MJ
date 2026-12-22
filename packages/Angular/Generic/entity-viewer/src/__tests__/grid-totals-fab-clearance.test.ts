import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const rendererPath = join(
    dirname(fileURLToPath(import.meta.url)),
    '../lib/view-types/renderers/grid-view-renderer.component.ts',
);

/**
 * The sticky totals bar sits under the pager on a full-bleed Data Explorer grid.
 * It reads the same host inset `<mj-pagination>` does, and keeps 12px when no
 * host sets `--mj-pagination-padding-right`.
 */
describe('grid totals footer FAB clearance', () => {
    it('reuses --mj-pagination-padding-right with a --mj-space-3 fallback', () => {
        const src = readFileSync(rendererPath, 'utf8');
        expect(src).toContain('padding-inline-end: var(--mj-pagination-padding-right, var(--mj-space-3));');
    });
});
