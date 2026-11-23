/**
 * Manifest dependency walk: Open App package roles, and refusing to write a partial lazy config.
 *
 * - A server package that depends on its app's client package only to locate an asset
 *   (`forms-server` -> `forms-ng`) must not pull the client package's Angular classes into a server
 *   manifest (MJAPI crashed at boot on them).
 * - An app whose dependencies are not installed must not get a near-empty lazy config written over
 *   the committed one (Explorer could then lazy-load no dashboard at all).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
    ClearManifestASTCache,
    FindUnresolvedAppDependencies,
    GenerateClassRegistrationsManifest,
    WalkDependencyTreeForTest,
} from '../Manifest/GenerateClassRegistrationsManifest';
import { OpenAppRoleIndex, ReadMjAppJsonRoles } from '../Manifest/open-app-package-roles';

let tempDir: string;

beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-manifest-roles-'));
    ClearManifestASTCache();
});

afterEach(() => {
    ClearManifestASTCache();
    fs.rmSync(tempDir, { recursive: true, force: true });
});

function writeJson(filePath: string, value: object): void {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(value), 'utf-8');
}

/** A package directory with a package.json. */
function pkg(dir: string, name: string, dependencies: Record<string, string> = {}): string {
    writeJson(path.join(dir, 'package.json'), { name, version: '1.0.0', dependencies });
    return dir;
}

/** Symlinks `target` into `<fromDir>/node_modules/<name>`, the way a workspace install links it. */
function link(fromDir: string, name: string, target: string): void {
    const linkPath = path.join(fromDir, 'node_modules', name);
    fs.mkdirSync(path.dirname(linkPath), { recursive: true });
    fs.symlinkSync(target, linkPath, 'dir');
}

/**
 * bizapps-forms/ (mj-app.json: server forms-server, client forms-ng, shared forms-entities)
 *   packages/Server   -> forms-ng (asset lookup), forms-entities
 *   packages/Angular  (forms-ng)
 *   packages/Entities (forms-entities)
 * host/  -> forms-server (a server host) or forms-ng (a client host)
 */
function formsRepo(withMjAppJson: boolean): { server: string; angular: string; entities: string } {
    const repo = path.join(tempDir, 'bizapps-forms');
    const server = pkg(path.join(repo, 'packages', 'Server'), '@mj-biz-apps/forms-server', {
        '@mj-biz-apps/forms-ng': '1.0.0',
        '@mj-biz-apps/forms-entities': '1.0.0',
    });
    const angular = pkg(path.join(repo, 'packages', 'Angular'), '@mj-biz-apps/forms-ng');
    const entities = pkg(path.join(repo, 'packages', 'Entities'), '@mj-biz-apps/forms-entities');
    link(server, '@mj-biz-apps/forms-ng', angular);
    link(server, '@mj-biz-apps/forms-entities', entities);
    if (withMjAppJson) {
        writeJson(path.join(repo, 'mj-app.json'), {
            name: 'mj-bizapps-forms',
            packages: {
                server: [{ name: '@mj-biz-apps/forms-server', role: 'bootstrap' }],
                client: [{ name: '@mj-biz-apps/forms-ng', role: 'bootstrap' }],
                shared: [{ name: '@mj-biz-apps/forms-entities', role: 'library' }],
            },
        });
    }
    return { server, angular, entities };
}

function host(name: string, dependsOn: Record<string, string>): string {
    const dir = pkg(path.join(tempDir, 'host', name), name, Object.fromEntries(Object.keys(dependsOn).map((n) => [n, '1.0.0'])));
    for (const [depName, target] of Object.entries(dependsOn)) link(dir, depName, target);
    return dir;
}

describe('manifest walk honours Open App package roles', () => {
    it("does not follow a server package's dependency on its app's client-only package (mj-app.json)", () => {
        const forms = formsRepo(true);
        const mjapi = host('mjapi', { '@mj-biz-apps/forms-server': forms.server });
        const logs: string[] = [];
        const tree = WalkDependencyTreeForTest(mjapi, (m) => logs.push(m));

        expect(tree.has('@mj-biz-apps/forms-server')).toBe(true);
        expect(tree.has('@mj-biz-apps/forms-entities')).toBe(true); // shared: still followed
        expect(tree.has('@mj-biz-apps/forms-ng')).toBe(false);
        expect(logs.some((l) => l.includes('Not following @mj-biz-apps/forms-server -> @mj-biz-apps/forms-ng'))).toBe(true);
    });

    it('uses the roles the caller passes (mj.config dynamicPackages) when no mj-app.json ships with the packages', () => {
        const forms = formsRepo(false);
        const mjapi = host('mjapi', { '@mj-biz-apps/forms-server': forms.server });

        expect(WalkDependencyTreeForTest(mjapi).has('@mj-biz-apps/forms-ng')).toBe(true); // no roles known: followed
        const tree = WalkDependencyTreeForTest(mjapi, undefined, [], true, {
            Server: ['@mj-biz-apps/forms-server'],
            Client: ['@mj-biz-apps/forms-ng'],
        });
        expect(tree.has('@mj-biz-apps/forms-ng')).toBe(false);
    });

    it('still scans the client package for a client host that depends on it', () => {
        const forms = formsRepo(true);
        const explorer = host('explorer', { '@mj-biz-apps/forms-ng': forms.angular });
        expect(WalkDependencyTreeForTest(explorer).has('@mj-biz-apps/forms-ng')).toBe(true);
    });
});

describe('OpenAppRoleIndex', () => {
    it('treats a package declared both client and server (or shared) as not client-only', () => {
        const roles = new OpenAppRoleIndex({ Server: ['s', 'both'], Client: ['c', 'both', 'sh'], Shared: ['sh'] });
        expect(roles.IsServerToClientEdge('s', 'c')).toBe(true);
        expect(roles.IsServerToClientEdge('s', 'both')).toBe(false);
        expect(roles.IsServerToClientEdge('s', 'sh')).toBe(false);
        expect(roles.IsServerToClientEdge('c', 'c')).toBe(false);
    });

    it('reads an unreadable or absent mj-app.json as no roles', () => {
        expect(ReadMjAppJsonRoles(path.join(tempDir, 'missing.json'))).toBeNull();
        fs.writeFileSync(path.join(tempDir, 'mj-app.json'), '{ not json');
        expect(ReadMjAppJsonRoles(path.join(tempDir, 'mj-app.json'))).toBeNull();
    });
});

describe('lazy config is never written from an incomplete dependency tree', () => {
    it('FindUnresolvedAppDependencies lists declared dependencies that are not installed', () => {
        const installed = pkg(path.join(tempDir, 'lib-a'), 'lib-a');
        const app = pkg(path.join(tempDir, 'app'), 'app', { 'lib-a': '1.0.0', 'lib-b': '1.0.0' });
        link(app, 'lib-a', installed);
        expect(FindUnresolvedAppDependencies(app, false)).toEqual(['lib-b']);
    });

    it('fails and leaves the existing lazy config untouched when the app cannot resolve its dependencies', async () => {
        // An app with no node_modules at all — MJExplorer after `mj dev workspace --drop`.
        const app = pkg(path.join(tempDir, 'MJExplorer'), 'mj_explorer', { '@memberjunction/ng-dashboards': '1.0.0' });
        const lazyConfigPath = path.join(tempDir, 'explorer-core', 'src', 'generated', 'lazy-feature-config.ts');
        const committed = '// committed lazy config with ~150 entries\n';
        fs.mkdirSync(path.dirname(lazyConfigPath), { recursive: true });
        fs.writeFileSync(lazyConfigPath, committed, 'utf-8');

        const result = await GenerateClassRegistrationsManifest({
            outputPath: path.join(tempDir, 'manifest.ts'),
            appDir: app,
            verbose: false,
            excludePackages: ['@memberjunction'],
            syncDependencies: false,
            lazyConfigPath,
            useDiskCache: false,
        });

        expect(result.success).toBe(false);
        expect(result.LazyConfigChanged).toBe(false);
        expect(result.errors.join('\n')).toMatch(/@memberjunction\/ng-dashboards/);
        expect(result.errors.join('\n')).toMatch(/left unchanged/);
        expect(fs.readFileSync(lazyConfigPath, 'utf-8')).toBe(committed);
    });
});
