// Runs before dependencies exist. Only recognize the layout emitted by pnpm
// for this workspace. Other layouts still get a full-lockfile store key.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function storeKey(lockfile, packageManager) {
    const hash = createHash('sha256').update(packageManager).update('\0');
    const headers = [...lockfile.matchAll(/^[^ \r\n].*$/gm)];
    const layout = headers.map(match => match[0]).join('\n');
    const known = /^lockfileVersion: '9\.0'\nsettings:\n(?:overrides:\n)?(?:patchedDependencies:\n)?importers:\npackages:\nsnapshots:$/;
    if (headers[0]?.index === 0 && known.test(layout)) {
        const start = headers.at(-3).index;
        const end = headers.at(-2).index;
        // Only drop a populated workspace importer map. Keep all package
        // resolutions, patches, settings and snapshots byte for byte.
        if (/^importers:\r?\n(?:\r?\n)?  \.:/.test(lockfile.slice(start, end))) {
            return hash.update('v9\0').update(lockfile.slice(0, start)).update(lockfile.slice(end)).digest('hex');
        }
    }
    return hash.update(lockfile).digest('hex');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    const { packageManager } = JSON.parse(readFileSync('package.json', 'utf8'));
    console.log(storeKey(readFileSync('pnpm-lock.yaml', 'utf8'), packageManager));
}
