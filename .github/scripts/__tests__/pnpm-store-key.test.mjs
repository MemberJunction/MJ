import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { storeKey } from '../../actions/mj-setup/store-key.mjs';

const pin = 'pnpm@10.33.0';
const importers = `importers:

  .:
    dependencies:
      example:
        specifier: workspace:*
        version: link:packages/example

`;
const lock = `lockfileVersion: '9.0'

settings:
  autoInstallPeers: true

overrides:
  lib: 1.0.0

patchedDependencies:
  lib@1.0.0:
    hash: abc
    path: patches/lib.patch

${importers}packages:

  lib@1.0.0:
    resolution: {integrity: sha512-xyz}

snapshots:

  lib@1.0.0: {}
`;

describe('pnpm store key', () => {
    it.each(['\n', '\r\n'])('ignores workspace importer changes with %j line endings', newline => {
        const original = lock.replaceAll('\n', newline);
        const edited = original.replace('link:packages/example', 'link:packages/renamed');
        expect(storeKey(edited, pin)).toBe(storeKey(original, pin));
    });

    it.each(['autoInstallPeers', 'lib: 1.0.0', 'hash: abc', 'patches/lib.patch', 'sha512-xyz', 'lib@1.0.0: {}'])(
        'keeps changes to %s', token => {
            expect(storeKey(lock.replace(token, token + 'x'), pin)).not.toBe(storeKey(lock, pin));
        });

    it('separates package manager pins', () => {
        expect(storeKey(lock, 'pnpm@10.34.0')).not.toBe(storeKey(lock, pin));
    });

    it.each([
        lock.replace("'9.0'", "'10.0'"),
        lock.replace(importers, ''),
        lock.replace(importers, importers.repeat(2)),
        lock.replace('packages:', 'catalogs:\n  custom: {}\npackages:'),
        lock.replace('packages:', '  packages:'),
        lock.replace('snapshots:', 'unknown:'),
        lock.replace('  .:', ' .:'),
        lock.replace('importers:', 'importers: {}'),
    ])('falls back to every lockfile byte for unsupported layout %#', input => {
        const full = createHash('sha256').update(pin + '\0' + input).digest('hex');
        expect(storeKey(input, pin)).toBe(full);
    });

    it('keeps the platform fallback, mandatory frozen install and PR write exclusion', () => {
        const action = readFileSync(new URL('../../actions/mj-setup/action.yml', import.meta.url), 'utf8');
        const prefix = 'pnpm-store-v1-${{ runner.os }}-${{ runner.arch }}-';
        expect(action).toContain('node "$GITHUB_ACTION_PATH/store-key.mjs"');
        expect(action).toContain('key: ' + prefix + 'content-${{ steps.pnpm-store.outputs.digest }}');
        expect(action).toContain('restore-keys: |\n          ' + prefix + '\n');
        expect(action).toMatch(/- name: Install dependencies\n +if: inputs.install == 'true'\n[\s\S]*?pnpm install --frozen-lockfile\n/);
        expect(action).toMatch(/- name: Save the pnpm store\n +if: .*github.event_name != 'pull_request'/);
    });
});
