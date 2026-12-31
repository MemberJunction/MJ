import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { DependencyPhase } from '../phases/DependencyPhase.js';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const pin = DependencyPhase['HOISTED_PACKAGES'].find(item => item.Name === 'nunjucks');

function* manifests(directory: string): Generator<string> {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (entry.isDirectory() && entry.name !== 'node_modules') yield* manifests(path);
        if (entry.isFile() && entry.name === 'package.json') yield path;
    }
}

it('pins every workspace declaration to the installer version', () => {
    expect(pin).toMatchObject({ VersionSource: 'Pinned', Version: '3.2.4' });
    const pinnedVersion = pin?.VersionSource === 'Pinned' ? pin.Version : undefined;
    let declarations = 0;
    for (const path of manifests(join(root, 'packages'))) {
        const manifest: Record<string, Record<string, string>> = JSON.parse(readFileSync(path, 'utf8'));
        for (const section of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
            const version = manifest[section]?.nunjucks;
            if (version === undefined) continue;
            expect(version, path).toBe(pinnedVersion);
            declarations++;
        }
    }
    expect(declarations).toBeGreaterThan(0);
});

it('resolves only the pinned version in the workspace lockfile', () => {
    const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')) as { packages: Record<string, { version?: string }> };
    const versions = Object.entries(lock.packages)
        .filter(([path]) => path === 'node_modules/nunjucks' || path.endsWith('/node_modules/nunjucks'))
        .map(([, entry]) => entry.version);
    expect([...new Set(versions)]).toEqual(['3.2.4']);
});
