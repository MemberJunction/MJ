import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('pnpm-lock.yaml workspace importers', () => {
    const lock = readFileSync(resolve(__dirname, '../../../../pnpm-lock.yaml'), 'utf8');

    it.each(['packages/PublicPagesCore:', 'packages/Angular/Generic/pages:'])('records importer %s', (importer) => {
        expect(lock).toContain(`\n  ${importer}\n`);
    });

    it('links @memberjunction/public-pages-core into its consumers', () => {
        for (const importer of ['packages/MJServer', 'packages/Angular/Explorer/public-host', 'packages/Angular/Generic/pages', 'packages/Angular/Explorer/dashboards']) {
            const start = lock.indexOf(`\n  ${importer}:\n`);
            expect(start, importer).toBeGreaterThan(0);
            const section = lock.slice(start, lock.indexOf('\n\n', start));
            expect(section, importer).toContain("'@memberjunction/public-pages-core':");
        }
    });
});
