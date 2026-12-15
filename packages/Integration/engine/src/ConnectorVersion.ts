import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const requireFromHere = createRequire(import.meta.url);
const versionCache = new Map<string, string | null>();

function readPackageJSON(path: string): { name?: string; version?: string } | null {
    try {
        return JSON.parse(readFileSync(path, 'utf8')) as { name?: string; version?: string };
    } catch {
        return null;
    }
}

/** Walks up from the resolved entry file to the package.json whose name is the package. */
function findVersion(packageName: string, entryFile: string): string | null {
    let dir = dirname(entryFile);
    while (dir !== dirname(dir)) {
        const candidate = join(dir, 'package.json');
        if (existsSync(candidate)) {
            const json = readPackageJSON(candidate);
            if (json?.name === packageName && typeof json.version === 'string') return json.version;
        }
        dir = dirname(dir);
    }
    return null;
}

/** The installed version of a package, or null when it cannot be read. Cached per package. */
export function ResolvePackageVersion(packageName: string): string | null {
    if (versionCache.has(packageName)) return versionCache.get(packageName) ?? null;
    let version: string | null = null;
    try {
        version = findVersion(packageName, requireFromHere.resolve(packageName));
    } catch {
        version = null;
    }
    versionCache.set(packageName, version);
    return version;
}

/** The version of a connector. A connector with no import path ships inside MJ and has the MJ version. */
export function ResolveConnectorVersion(importPath: string | null, mjVersion: string | null): string | null {
    if (!importPath) return mjVersion;
    return ResolvePackageVersion(importPath);
}
