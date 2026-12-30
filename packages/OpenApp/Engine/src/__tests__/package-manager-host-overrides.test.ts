/**
 * Tests for pinning host @memberjunction/* versions in package-manager overrides
 * during Open App install and upgrade (#4602).
 *
 * Verifies:
 * - Exact host MJ version detection (ignoring workspace:*, catalog:, and semver ranges)
 * - Explicit @memberjunction/<pkg> overrides for pnpm (package.json pnpm.overrides and
 *   pnpm-workspace.yaml overrides), npm (overrides), and yarn (resolutions)
 * - Exclusion of independently-versioned @memberjunction/* packages (e.g., skyway-*)
 * - Preservation of unrelated user-defined overrides
 * - Updating existing @memberjunction/* overrides when the host MJ version changes
 * - Install, upgrade, rollback, and remove flow behavior
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import {
  AddAppPackages,
  RemoveAppPackages,
  DetectHostMjVersion,
  EnsureHostMjOverrides,
  ListPackageStepFiles,
  type PackageManagerOptions,
} from '../install/package-manager.js';

interface HostFixtureOptions {
  RootPkg?: Record<string, unknown>;
  ApiPkg?: Record<string, unknown>;
  ExplorerPkg?: Record<string, unknown>;
  Layout?: 'apps' | 'packages';
  PnpmLock?: string;
  PackageLock?: Record<string, unknown>;
  YarnLock?: string;
  PnpmWorkspaceYaml?: string;
  ExtraFiles?: Record<string, string>;
}

function writeJson(filePath: string, data: unknown): void {
  writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf-8');
}

function readJson<T = Record<string, unknown>>(filePath: string): T {
  return JSON.parse(readFileSync(filePath, 'utf-8')) as T;
}

describe('Host @memberjunction/* override pinning (#4602)', () => {
  let repo: string;

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), 'oa-host-overrides-'));
  });

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true });
  });

  function createHost(opts: HostFixtureOptions = {}): void {
    const layout = opts.Layout ?? 'apps';
    const apiDir = join(repo, layout, 'MJAPI');
    const explorerDir = join(repo, layout, 'MJExplorer');
    mkdirSync(apiDir, { recursive: true });
    mkdirSync(explorerDir, { recursive: true });

    writeJson(
      join(repo, 'package.json'),
      opts.RootPkg ?? {
        name: 'test-host',
        version: '1.0.0',
        packageManager: 'pnpm@10.33.0',
        workspaces: [`${layout}/*`],
      },
    );
    writeJson(
      join(apiDir, 'package.json'),
      opts.ApiPkg ?? {
        name: 'mj_api',
        version: '1.0.0',
        dependencies: {
          '@memberjunction/core': '6.3.0-edge.6',
          '@memberjunction/global': '6.3.0-edge.6',
          '@memberjunction/server': '6.3.0-edge.6',
        },
        optionalDependencies: {
          '@memberjunction/skyway-core': '^0.9.0',
          '@memberjunction/skyway-postgres': '^0.9.0',
        },
      },
    );
    writeJson(
      join(explorerDir, 'package.json'),
      opts.ExplorerPkg ?? {
        name: 'mj_explorer',
        version: '1.0.0',
        dependencies: {
          '@memberjunction/core': '6.3.0-edge.6',
          '@memberjunction/core-entities': '6.3.0-edge.6',
          '@memberjunction/global': '6.3.0-edge.6',
          '@memberjunction/ng-shared': '6.3.0-edge.6',
        },
      },
    );

    if (opts.PnpmLock !== undefined) {
      writeFileSync(join(repo, 'pnpm-lock.yaml'), opts.PnpmLock, 'utf-8');
    }
    if (opts.PackageLock !== undefined) {
      writeJson(join(repo, 'package-lock.json'), opts.PackageLock);
    }
    if (opts.YarnLock !== undefined) {
      writeFileSync(join(repo, 'yarn.lock'), opts.YarnLock, 'utf-8');
    }
    if (opts.PnpmWorkspaceYaml !== undefined) {
      writeFileSync(join(repo, 'pnpm-workspace.yaml'), opts.PnpmWorkspaceYaml, 'utf-8');
    }
    if (opts.ExtraFiles) {
      for (const [rel, content] of Object.entries(opts.ExtraFiles)) {
        const full = join(repo, rel);
        mkdirSync(join(full, '..'), { recursive: true });
        writeFileSync(full, content, 'utf-8');
      }
    }
  }

  function addOpts(overrides: Partial<PackageManagerOptions> = {}): PackageManagerOptions {
    return {
      RepoRoot: repo,
      ServerPackages: [{ name: '@mj-biz-apps/common-server', role: 'bootstrap', startupExport: 'LoadCommon' }],
      ClientPackages: [{ name: '@mj-biz-apps/common-client', role: 'bootstrap', startupExport: 'LoadCommonClient' }],
      SharedPackages: [],
      Version: '7.1.0',
      VersionStrategy: 'exact',
      ...overrides,
    };
  }

  describe('DetectHostMjVersion', () => {
    it('detects exact prerelease version from host workspace package.json files', () => {
      createHost();
      expect(DetectHostMjVersion({ RepoRoot: repo })).toBe('6.3.0-edge.6');
    });

    it('detects exact stable version from root package.json', () => {
      createHost({
        RootPkg: {
          name: 'single-host',
          version: '1.0.0',
          dependencies: {
            '@memberjunction/core': '6.2.8',
            '@memberjunction/global': '6.2.8',
          },
        },
        ApiPkg: { name: 'mj_api', dependencies: {} },
        ExplorerPkg: { name: 'mj_explorer', dependencies: {} },
      });
      expect(DetectHostMjVersion({ RepoRoot: repo })).toBe('6.2.8');
    });

    it('returns null when host uses workspace:* or catalog:', () => {
      createHost({
        ApiPkg: {
          name: 'mj_api',
          dependencies: { '@memberjunction/core': 'workspace:*', '@memberjunction/global': 'workspace:*' },
        },
        ExplorerPkg: {
          name: 'mj_explorer',
          dependencies: { '@memberjunction/core': 'workspace:*' },
        },
      });
      expect(DetectHostMjVersion({ RepoRoot: repo })).toBeNull();

      createHost({
        ApiPkg: {
          name: 'mj_api',
          dependencies: { '@memberjunction/core': 'catalog:' },
        },
        ExplorerPkg: {
          name: 'mj_explorer',
          dependencies: { '@memberjunction/core': 'catalog:' },
        },
      });
      expect(DetectHostMjVersion({ RepoRoot: repo })).toBeNull();
    });

    it('returns null when host uses semver ranges instead of exact versions', () => {
      for (const spec of ['^6.3.0', '~6.2.8', '>=6.3.0-edge.4 <6.4.0', '6.3.x', 'latest']) {
        createHost({
          ApiPkg: { name: 'mj_api', dependencies: { '@memberjunction/core': spec } },
          ExplorerPkg: { name: 'mj_explorer', dependencies: { '@memberjunction/core': spec } },
        });
        expect(DetectHostMjVersion({ RepoRoot: repo })).toBeNull();
      }
    });

    it('returns null when host workspaces disagree on the pinned MJ version', () => {
      createHost({
        ApiPkg: { name: 'mj_api', dependencies: { '@memberjunction/core': '6.3.0-edge.6' } },
        ExplorerPkg: { name: 'mj_explorer', dependencies: { '@memberjunction/core': '6.3.0-edge.5' } },
      });
      expect(DetectHostMjVersion({ RepoRoot: repo })).toBeNull();
    });

    it('returns null inside an mj dev workspace', () => {
      createHost({
        ExtraFiles: {
          '.mj-dev-workspace.json': JSON.stringify({ generatedBy: 'mj dev workspace', members: ['MJ'] }),
        },
      });
      expect(DetectHostMjVersion({ RepoRoot: repo })).toBeNull();
    });

    it('returns null inside the MJ source monorepo itself', () => {
      createHost({
        Layout: 'packages',
        ExtraFiles: {
          'packages/MJCore/package.json': JSON.stringify({ name: '@memberjunction/core', version: '6.3.0-edge.6' }),
        },
      });
      expect(DetectHostMjVersion({ RepoRoot: repo })).toBeNull();
    });
  });

  describe('pnpm overrides', () => {
    it('writes explicit @memberjunction/<pkg> entries into pnpm.overrides while preserving existing user overrides', () => {
      createHost({
        RootPkg: {
          name: 'test-host',
          version: '1.0.0',
          packageManager: 'pnpm@10.33.0',
          workspaces: ['apps/*'],
          pnpm: {
            overrides: {
              lodash: '4.18.1',
              'ws@>=8.0.0 <8.23.0': '8.23.0',
            },
          },
        },
        PnpmLock: [
          "lockfileVersion: '9.0'",
          'packages:',
          "  '@memberjunction/actions-base@6.3.0-edge.6':",
          '    resolution: {integrity: sha512-abc}',
          "  '@memberjunction/core-entities-server@6.3.0-edge.6':",
          '    resolution: {integrity: sha512-def}',
          "  '@memberjunction/skyway-core@0.9.2':",
          '    resolution: {integrity: sha512-ghi}',
          '',
        ].join('\n'),
      });

      const result = AddAppPackages(addOpts());
      expect(result.Success).toBe(true);

      const rootPkg = readJson<{ pnpm?: { overrides?: Record<string, string> } }>(join(repo, 'package.json'));
      const overrides = rootPkg.pnpm?.overrides ?? {};

      // Preserves existing unrelated overrides
      expect(overrides['lodash']).toBe('4.18.1');
      expect(overrides['ws@>=8.0.0 <8.23.0']).toBe('8.23.0');

      // Pins host @memberjunction/* packages from package.json and lockfile
      expect(overrides['@memberjunction/core']).toBe('6.3.0-edge.6');
      expect(overrides['@memberjunction/global']).toBe('6.3.0-edge.6');
      expect(overrides['@memberjunction/server']).toBe('6.3.0-edge.6');
      expect(overrides['@memberjunction/core-entities']).toBe('6.3.0-edge.6');
      expect(overrides['@memberjunction/ng-shared']).toBe('6.3.0-edge.6');
      expect(overrides['@memberjunction/actions-base']).toBe('6.3.0-edge.6');
      expect(overrides['@memberjunction/core-entities-server']).toBe('6.3.0-edge.6');

      // Never writes unsupported wildcard or breaks independently-versioned skyway packages
      expect(overrides['@memberjunction/*']).toBeUndefined();
      expect(overrides['@memberjunction/skyway-core']).toBeUndefined();
      expect(overrides['@memberjunction/skyway-postgres']).toBeUndefined();
    });

    it('updates existing @memberjunction/* overrides when the host version changes while keeping unrelated and 0.x overrides', () => {
      createHost({
        RootPkg: {
          name: 'test-host',
          version: '1.0.0',
          packageManager: 'pnpm@10.33.0',
          workspaces: ['apps/*'],
          pnpm: {
            overrides: {
              lodash: '4.18.1',
              '@memberjunction/core': '6.3.0-edge.6',
              '@memberjunction/global': '6.3.0-edge.6',
              '@memberjunction/actions-base': '6.3.0-edge.6',
              '@memberjunction/skyway-core': '0.9.1',
            },
          },
        },
        ApiPkg: {
          name: 'mj_api',
          dependencies: {
            '@memberjunction/core': '6.3.0-edge.7',
            '@memberjunction/global': '6.3.0-edge.7',
            '@memberjunction/server': '6.3.0-edge.7',
          },
        },
        ExplorerPkg: {
          name: 'mj_explorer',
          dependencies: {
            '@memberjunction/core': '6.3.0-edge.7',
            '@memberjunction/global': '6.3.0-edge.7',
          },
        },
        PnpmLock: "lockfileVersion: '9.0'\n",
      });

      const res = EnsureHostMjOverrides({ RepoRoot: repo });
      expect(res.Changed).toBe(true);
      expect(res.HostVersion).toBe('6.3.0-edge.7');

      const rootPkg = readJson<{ pnpm?: { overrides?: Record<string, string> } }>(join(repo, 'package.json'));
      const overrides = rootPkg.pnpm?.overrides ?? {};
      expect(overrides['@memberjunction/core']).toBe('6.3.0-edge.7');
      expect(overrides['@memberjunction/global']).toBe('6.3.0-edge.7');
      expect(overrides['@memberjunction/server']).toBe('6.3.0-edge.7');
      expect(overrides['@memberjunction/actions-base']).toBe('6.3.0-edge.7');
      expect(overrides['@memberjunction/skyway-core']).toBe('0.9.1');
      expect(overrides['lodash']).toBe('4.18.1');

      // Second call is idempotent
      const second = EnsureHostMjOverrides({ RepoRoot: repo });
      expect(second.Changed).toBe(false);
    });

    it('writes to pnpm-workspace.yaml when pnpm-workspace.yaml already defines overrides (and package.json does not)', () => {
      createHost({
        RootPkg: {
          name: 'test-host',
          version: '1.0.0',
          packageManager: 'pnpm@10.33.0',
          workspaces: ['apps/*'],
        },
        PnpmLock: "lockfileVersion: '9.0'\n",
        PnpmWorkspaceYaml: [
          "packages:",
          "  - 'apps/*'",
          '',
          'overrides:',
          "  'lodash': '4.18.1'",
          "  '@memberjunction/core': '6.3.0-edge.5'",
          '',
          'onlyBuiltDependencies:',
          "  - 'esbuild'",
          '',
        ].join('\n'),
      });

      const res = EnsureHostMjOverrides({ RepoRoot: repo });
      expect(res.Changed).toBe(true);
      expect(res.TargetFile).toBe(join(repo, 'pnpm-workspace.yaml'));

      const yaml = readFileSync(join(repo, 'pnpm-workspace.yaml'), 'utf-8');
      expect(yaml).toContain("'lodash': '4.18.1'");
      expect(yaml).toContain("'@memberjunction/core': '6.3.0-edge.6'");
      expect(yaml).toContain("'@memberjunction/global': '6.3.0-edge.6'");
      expect(yaml).toContain("'@memberjunction/server': '6.3.0-edge.6'");
      expect(yaml).toContain('onlyBuiltDependencies:');
      expect(yaml).toContain("- 'esbuild'");

      // package.json must NOT get a conflicting pnpm.overrides block
      const rootPkg = readJson<{ pnpm?: { overrides?: Record<string, string> } }>(join(repo, 'package.json'));
      expect(rootPkg.pnpm?.overrides).toBeUndefined();
    });

    it('writes to pnpm-workspace.yaml for pnpm >= 11 when pnpm-workspace.yaml exists without package.json pnpm.overrides', () => {
      createHost({
        RootPkg: {
          name: 'test-host',
          version: '1.0.0',
          packageManager: 'pnpm@11.24.0',
          workspaces: ['apps/*'],
        },
        PnpmLock: "lockfileVersion: '9.0'\n",
        PnpmWorkspaceYaml: "packages:\n  - 'apps/*'\n\nlinkWorkspacePackages: true\n",
      });

      const res = EnsureHostMjOverrides({ RepoRoot: repo });
      expect(res.Changed).toBe(true);
      expect(res.TargetFile).toBe(join(repo, 'pnpm-workspace.yaml'));

      const yaml = readFileSync(join(repo, 'pnpm-workspace.yaml'), 'utf-8');
      expect(yaml).toContain('overrides:');
      expect(yaml).toContain("'@memberjunction/core': '6.3.0-edge.6'");
      expect(yaml).toContain("'@memberjunction/global': '6.3.0-edge.6'");
      expect(yaml).toContain('linkWorkspacePackages: true');
    });
  });

  describe('npm and yarn overrides', () => {
    it('writes top-level overrides in package.json for npm hosts while preserving nested user overrides', () => {
      createHost({
        RootPkg: {
          name: 'npm-host',
          version: '1.0.0',
          workspaces: ['apps/*'],
          overrides: {
            foo: { bar: '1.2.3' },
            minimist: '1.2.8',
          },
        },
        PackageLock: {
          lockfileVersion: 3,
          packages: {
            'node_modules/@memberjunction/actions-base': { version: '6.3.0-edge.6' },
            'node_modules/@memberjunction/skyway-core': { version: '0.9.2' },
          },
        },
      });

      const result = AddAppPackages(addOpts({ PackageManager: 'npm' }));
      expect(result.Success).toBe(true);

      const rootPkg = readJson<{ overrides?: Record<string, unknown> }>(join(repo, 'package.json'));
      expect(rootPkg.overrides?.['foo']).toEqual({ bar: '1.2.3' });
      expect(rootPkg.overrides?.['minimist']).toBe('1.2.8');
      expect(rootPkg.overrides?.['@memberjunction/core']).toBe('6.3.0-edge.6');
      expect(rootPkg.overrides?.['@memberjunction/global']).toBe('6.3.0-edge.6');
      expect(rootPkg.overrides?.['@memberjunction/actions-base']).toBe('6.3.0-edge.6');
      expect(rootPkg.overrides?.['@memberjunction/skyway-core']).toBeUndefined();
    });

    it('writes top-level resolutions in package.json for yarn hosts while preserving existing resolutions', () => {
      createHost({
        RootPkg: {
          name: 'yarn-host',
          version: '1.0.0',
          workspaces: ['apps/*'],
          resolutions: {
            lodash: '4.18.1',
          },
        },
        YarnLock: '# yarn lockfile v1\n',
      });

      const result = AddAppPackages(addOpts());
      expect(result.Success).toBe(true);

      const rootPkg = readJson<{ resolutions?: Record<string, string> }>(join(repo, 'package.json'));
      expect(rootPkg.resolutions?.['lodash']).toBe('4.18.1');
      expect(rootPkg.resolutions?.['@memberjunction/core']).toBe('6.3.0-edge.6');
      expect(rootPkg.resolutions?.['@memberjunction/global']).toBe('6.3.0-edge.6');
    });
  });

  describe('non-exact hosts, upgrade flow, rollback, and remove flow', () => {
    it('does not inject overrides when host uses workspace:* or ^range', () => {
      createHost({
        ApiPkg: {
          name: 'mj_api',
          dependencies: { '@memberjunction/core': 'workspace:*', '@memberjunction/global': 'workspace:*' },
        },
        ExplorerPkg: {
          name: 'mj_explorer',
          dependencies: { '@memberjunction/core': 'workspace:*' },
        },
        PnpmLock: "lockfileVersion: '9.0'\n",
      });

      const result = AddAppPackages(addOpts());
      expect(result.Success).toBe(true);
      const rootPkg = readJson<{ pnpm?: unknown; overrides?: unknown }>(join(repo, 'package.json'));
      expect(rootPkg.pnpm).toBeUndefined();
      expect(rootPkg.overrides).toBeUndefined();
    });

    it('updates overrides during upgrade flow (AddAppPackages with PreviousPackages)', () => {
      createHost({
        RootPkg: {
          name: 'test-host',
          version: '1.0.0',
          packageManager: 'pnpm@10.33.0',
          workspaces: ['apps/*'],
          pnpm: {
            overrides: {
              '@memberjunction/core': '6.3.0-edge.5',
              '@memberjunction/global': '6.3.0-edge.5',
            },
          },
        },
        ApiPkg: {
          name: 'mj_api',
          dependencies: {
            '@memberjunction/core': '6.3.0-edge.6',
            '@memberjunction/global': '6.3.0-edge.6',
            '@mj-biz-apps/common-server': '7.0.0',
            '@mj-biz-apps/common-dropped': '7.0.0',
          },
        },
        PnpmLock: "lockfileVersion: '9.0'\n",
      });

      const result = AddAppPackages(
        addOpts({
          Version: '7.1.0',
          PreviousPackages: {
            Server: [
              { name: '@mj-biz-apps/common-server', role: 'bootstrap', startupExport: 'LoadCommon' },
              { name: '@mj-biz-apps/common-dropped', role: 'library' },
            ],
            Client: [{ name: '@mj-biz-apps/common-client', role: 'bootstrap', startupExport: 'LoadCommonClient' }],
            Shared: [],
          },
        }),
      );

      expect(result.Success).toBe(true);
      expect(result.Removed).toContain('@mj-biz-apps/common-dropped');

      const rootPkg = readJson<{ pnpm?: { overrides?: Record<string, string> } }>(join(repo, 'package.json'));
      expect(rootPkg.pnpm?.overrides?.['@memberjunction/core']).toBe('6.3.0-edge.6');
      expect(rootPkg.pnpm?.overrides?.['@memberjunction/global']).toBe('6.3.0-edge.6');
    });

    it('leaves host MJ overrides intact during RemoveAppPackages', () => {
      createHost({
        PnpmLock: "lockfileVersion: '9.0'\n",
      });

      expect(AddAppPackages(addOpts()).Success).toBe(true);
      const beforeRemove = readJson<{ pnpm?: { overrides?: Record<string, string> } }>(join(repo, 'package.json'));
      expect(beforeRemove.pnpm?.overrides?.['@memberjunction/core']).toBe('6.3.0-edge.6');

      const removeResult = RemoveAppPackages(addOpts());
      expect(removeResult.Success).toBe(true);

      const afterRemove = readJson<{ pnpm?: { overrides?: Record<string, string> } }>(join(repo, 'package.json'));
      expect(afterRemove.pnpm?.overrides).toEqual(beforeRemove.pnpm?.overrides);
    });

    it('includes pnpm-workspace.yaml in ListPackageStepFiles so upgrade rollback can restore it', () => {
      createHost({
        PnpmLock: "lockfileVersion: '9.0'\n",
        PnpmWorkspaceYaml: "packages:\n  - 'apps/*'\n",
      });

      const files = ListPackageStepFiles({ RepoRoot: repo, PackageManager: 'pnpm' });
      expect(files).toContain(join(repo, 'package.json'));
      expect(files).toContain(join(repo, 'pnpm-workspace.yaml'));
    });

    it('returns HostOverrides metadata on AddAppPackages when pins are written', () => {
      createHost({
        PnpmLock: "lockfileVersion: '9.0'\n",
      });

      const result = AddAppPackages(addOpts());
      expect(result.Success).toBe(true);
      expect(result.HostOverrides?.Changed).toBe(true);
      expect(result.HostOverrides?.HostVersion).toBe('6.3.0-edge.6');
      expect(result.HostOverrides?.TargetFile).toBe(join(repo, 'package.json'));
      expect(result.HostOverrides?.PinnedPackages).toContain('@memberjunction/core');
    });
  });

  describe('Blocking #2: safe pnpm-workspace.yaml editing', () => {
    it('preserves 4-space indentation in existing overrides blocks', () => {
      createHost({
        RootPkg: {
          name: 'test-host',
          version: '1.0.0',
          packageManager: 'pnpm@11.24.0',
          workspaces: ['apps/*'],
        },
        PnpmLock: "lockfileVersion: '9.0'\n",
        PnpmWorkspaceYaml: [
          'packages:',
          "    - 'apps/*'",
          '',
          'overrides:',
          "    'lodash': '4.18.1'",
          "    '@memberjunction/core': '6.3.0-edge.5'",
          '',
        ].join('\n'),
      });

      const res = EnsureHostMjOverrides({ RepoRoot: repo });
      expect(res.Changed).toBe(true);
      expect(res.TargetFile).toBe(join(repo, 'pnpm-workspace.yaml'));

      const yaml = readFileSync(join(repo, 'pnpm-workspace.yaml'), 'utf-8');
      expect(yaml).toContain("    'lodash': '4.18.1'");
      expect(yaml).toContain("    '@memberjunction/core': '6.3.0-edge.6'");
      expect(yaml).toContain("    '@memberjunction/global': '6.3.0-edge.6'");
      expect(yaml).toContain("    '@memberjunction/server': '6.3.0-edge.6'");
      // Must NOT introduce 2-space indented entries inside a 4-space block
      expect(yaml).not.toMatch(/^  '@memberjunction\//m);
    });

    it('handles empty flow mapping overrides: {} without adding a duplicate overrides key', () => {
      createHost({
        RootPkg: {
          name: 'test-host',
          version: '1.0.0',
          packageManager: 'pnpm@11.24.0',
          workspaces: ['apps/*'],
        },
        PnpmLock: "lockfileVersion: '9.0'\n",
        PnpmWorkspaceYaml: "packages:\n  - 'apps/*'\n\noverrides: {} # empty map\n",
      });

      const res = EnsureHostMjOverrides({ RepoRoot: repo });
      expect(res.Changed).toBe(true);
      expect(res.TargetFile).toBe(join(repo, 'pnpm-workspace.yaml'));

      const yaml = readFileSync(join(repo, 'pnpm-workspace.yaml'), 'utf-8');
      expect((yaml.match(/^(?:overrides|'overrides'|"overrides")\s*:/gm) ?? []).length).toBe(1);
      expect(yaml).toContain('# empty map');
      expect(yaml).not.toContain('overrides: {}');
      expect(yaml).toContain("  '@memberjunction/core': '6.3.0-edge.6'");
      expect(yaml).toContain("  '@memberjunction/global': '6.3.0-edge.6'");
    });

    it('handles inline flow mapping overrides: {a: 1} without adding a duplicate overrides key', () => {
      createHost({
        RootPkg: {
          name: 'test-host',
          version: '1.0.0',
          packageManager: 'pnpm@11.24.0',
          workspaces: ['apps/*'],
        },
        PnpmLock: "lockfileVersion: '9.0'\n",
        PnpmWorkspaceYaml: "packages:\n  - 'apps/*'\n\noverrides: { a: 1, '@memberjunction/core': '6.3.0-edge.5' }\n",
      });

      const res = EnsureHostMjOverrides({ RepoRoot: repo });
      expect(res.Changed).toBe(true);
      expect(res.TargetFile).toBe(join(repo, 'pnpm-workspace.yaml'));

      const yaml = readFileSync(join(repo, 'pnpm-workspace.yaml'), 'utf-8');
      expect((yaml.match(/^(?:overrides|'overrides'|"overrides")\s*:/gm) ?? []).length).toBe(1);
      expect(yaml).toContain('  a: 1');
      expect(yaml).toContain("  '@memberjunction/core': '6.3.0-edge.6'");
      expect(yaml).toContain("  '@memberjunction/global': '6.3.0-edge.6'");
    });

    it('recognizes quoted overrides keys without adding a second overrides key', () => {
      for (const quotedKey of ["'overrides'", '"overrides"']) {
        createHost({
          RootPkg: {
            name: 'test-host',
            version: '1.0.0',
            packageManager: 'pnpm@11.24.0',
            workspaces: ['apps/*'],
          },
          PnpmLock: "lockfileVersion: '9.0'\n",
          PnpmWorkspaceYaml: `packages:\n  - 'apps/*'\n\n${quotedKey}:\n  lodash: '4.18.1'\n`,
        });

        const res = EnsureHostMjOverrides({ RepoRoot: repo });
        expect(res.Changed).toBe(true);
        const yaml = readFileSync(join(repo, 'pnpm-workspace.yaml'), 'utf-8');
        expect((yaml.match(/^(?:overrides|'overrides'|"overrides")\s*:/gm) ?? []).length).toBe(1);
        expect(yaml).toContain(`${quotedKey}:`);
        expect(yaml).toContain("  '@memberjunction/core': '6.3.0-edge.6'");
      }
    });

    it('handles YAML anchor on overrides header without adding a second overrides key', () => {
      createHost({
        RootPkg: {
          name: 'test-host',
          version: '1.0.0',
          packageManager: 'pnpm@11.24.0',
          workspaces: ['apps/*'],
        },
        PnpmLock: "lockfileVersion: '9.0'\n",
        PnpmWorkspaceYaml: "packages:\n  - 'apps/*'\n\noverrides: &ov\n  lodash: '4.18.1'\n",
      });

      const res = EnsureHostMjOverrides({ RepoRoot: repo });
      expect(res.Changed).toBe(true);
      const yaml = readFileSync(join(repo, 'pnpm-workspace.yaml'), 'utf-8');
      expect((yaml.match(/^(?:overrides|'overrides'|"overrides")\s*:/gm) ?? []).length).toBe(1);
      expect(yaml).toContain('overrides: &ov');
      expect(yaml).toContain("  lodash: '4.18.1'");
      expect(yaml).toContain("  '@memberjunction/core': '6.3.0-edge.6'");
    });

    it('refuses cleanly with a warning and leaves file untouched on unparseable overrides shapes', () => {
      const shapes = [
        "packages:\n  - 'apps/*'\n\nshared: &ov\n  lodash: '4.18.1'\noverrides: *ov\n",
        "packages:\n  - 'apps/*'\n\noverrides: {\n  lodash: '4.18.1'\n}\n",
        "packages:\n  - 'apps/*'\n\noverrides:\n  nested:\n    foo: '1.0.0'\n",
      ];

      for (const originalYaml of shapes) {
        createHost({
          RootPkg: {
            name: 'test-host',
            version: '1.0.0',
            packageManager: 'pnpm@11.24.0',
            workspaces: ['apps/*'],
          },
          PnpmLock: "lockfileVersion: '9.0'\n",
          PnpmWorkspaceYaml: originalYaml,
        });

        const res = EnsureHostMjOverrides({ RepoRoot: repo });
        expect(res.Changed).toBe(false);
        expect(res.Warnings.length).toBeGreaterThan(0);
        expect(res.Warnings[0]).toContain('pnpm-workspace.yaml');
        expect(readFileSync(join(repo, 'pnpm-workspace.yaml'), 'utf-8')).toBe(originalYaml);
      }
    });
  });

  describe('Blocking #3: pnpm 11 always writes overrides to pnpm-workspace.yaml', () => {
    const originalPath = process.env.PATH;

    afterEach(() => {
      process.env.PATH = originalPath;
    });

    function withFakePnpmVersion(version: string): string {
      const binDir = mkdtempSync(join(tmpdir(), 'fake-pnpm-bin-'));
      const scriptPath = join(binDir, 'pnpm');
      writeFileSync(scriptPath, `#!/bin/sh\necho "${version}"\n`, 'utf-8');
      chmodSync(scriptPath, 0o755);
      process.env.PATH = `${binDir}${delimiter}${originalPath ?? ''}`;
      return binDir;
    }

    it('writes to pnpm-workspace.yaml on pnpm 11 even when root package.json still has legacy pnpm.overrides', () => {
      createHost({
        RootPkg: {
          name: 'test-host',
          version: '1.0.0',
          packageManager: 'pnpm@11.24.0',
          workspaces: ['apps/*'],
          pnpm: {
            overrides: {
              lodash: '4.18.1',
            },
          },
        },
        PnpmLock: "lockfileVersion: '9.0'\n",
        PnpmWorkspaceYaml: "packages:\n  - 'apps/*'\n",
      });

      const res = EnsureHostMjOverrides({ RepoRoot: repo });
      expect(res.Changed).toBe(true);
      expect(res.TargetFile).toBe(join(repo, 'pnpm-workspace.yaml'));

      const yaml = readFileSync(join(repo, 'pnpm-workspace.yaml'), 'utf-8');
      expect(yaml).toContain('overrides:');
      expect(yaml).toContain("'@memberjunction/core': '6.3.0-edge.6'");

      const rootPkg = readJson<{ pnpm?: { overrides?: Record<string, string> } }>(join(repo, 'package.json'));
      expect(rootPkg.pnpm?.overrides).toEqual({ lodash: '4.18.1' });
    });

    it('creates pnpm-workspace.yaml on pnpm 11 when it does not exist yet', () => {
      createHost({
        RootPkg: {
          name: 'test-host',
          version: '1.0.0',
          packageManager: 'pnpm@11.24.0',
          workspaces: ['apps/*'],
          pnpm: {
            overrides: { lodash: '4.18.1' },
          },
        },
        PnpmLock: "lockfileVersion: '9.0'\n",
      });

      const res = EnsureHostMjOverrides({ RepoRoot: repo });
      expect(res.Changed).toBe(true);
      expect(res.TargetFile).toBe(join(repo, 'pnpm-workspace.yaml'));
      const yaml = readFileSync(join(repo, 'pnpm-workspace.yaml'), 'utf-8');
      expect(yaml).toContain('overrides:');
      expect(yaml).toContain("'@memberjunction/core': '6.3.0-edge.6'");
    });

    it('falls back to pnpm --version when root package.json has no packageManager field (pnpm 11 -> yaml)', () => {
      const binDir = withFakePnpmVersion('11.24.0');
      try {
        createHost({
          RootPkg: {
            name: 'test-host',
            version: '1.0.0',
            workspaces: ['apps/*'],
          },
          PnpmLock: "lockfileVersion: '9.0'\n",
          PnpmWorkspaceYaml: "packages:\n  - 'apps/*'\n",
        });

        const res = EnsureHostMjOverrides({ RepoRoot: repo });
        expect(res.Changed).toBe(true);
        expect(res.TargetFile).toBe(join(repo, 'pnpm-workspace.yaml'));
        const yaml = readFileSync(join(repo, 'pnpm-workspace.yaml'), 'utf-8');
        expect(yaml).toContain("'@memberjunction/core': '6.3.0-edge.6'");
      } finally {
        rmSync(binDir, { recursive: true, force: true });
      }
    });

    it('falls back to pnpm --version when root package.json has no packageManager field (pnpm 10 -> package.json)', () => {
      const binDir = withFakePnpmVersion('10.33.0');
      try {
        createHost({
          RootPkg: {
            name: 'test-host',
            version: '1.0.0',
            workspaces: ['apps/*'],
          },
          PnpmLock: "lockfileVersion: '9.0'\n",
          PnpmWorkspaceYaml: "packages:\n  - 'apps/*'\n",
        });

        const res = EnsureHostMjOverrides({ RepoRoot: repo });
        expect(res.Changed).toBe(true);
        expect(res.TargetFile).toBe(join(repo, 'package.json'));
        const rootPkg = readJson<{ pnpm?: { overrides?: Record<string, string> } }>(join(repo, 'package.json'));
        expect(rootPkg.pnpm?.overrides?.['@memberjunction/core']).toBe('6.3.0-edge.6');
      } finally {
        rmSync(binDir, { recursive: true, force: true });
      }
    });
  });

  describe('Blocking #4: preserve host-authored non-exact @memberjunction/* overrides', () => {
    it('preserves link:, npm:, range, and object overrides in package.json and emits clear warnings', () => {
      createHost({
        RootPkg: {
          name: 'test-host',
          version: '1.0.0',
          packageManager: 'pnpm@10.33.0',
          workspaces: ['apps/*'],
          pnpm: {
            overrides: {
              '@memberjunction/core': 'link:../MJ/packages/MJCore',
              '@memberjunction/global': 'npm:@fork/mj-global@6.3.0',
              '@memberjunction/server': '^6.3.0',
            },
          },
        },
        PnpmLock: "lockfileVersion: '9.0'\n",
      });

      const res = EnsureHostMjOverrides({ RepoRoot: repo });
      expect(res.Changed).toBe(true); // core-entities & ng-shared are still pinned
      expect(res.Warnings).toHaveLength(3);
      expect(res.Warnings.some((w) => w.includes('@memberjunction/core') && w.includes('link:../MJ/packages/MJCore'))).toBe(true);
      expect(res.Warnings.some((w) => w.includes('@memberjunction/global') && w.includes('npm:@fork/mj-global@6.3.0'))).toBe(true);
      expect(res.Warnings.some((w) => w.includes('@memberjunction/server') && w.includes('^6.3.0'))).toBe(true);

      const rootPkg = readJson<{ pnpm?: { overrides?: Record<string, string> } }>(join(repo, 'package.json'));
      expect(rootPkg.pnpm?.overrides?.['@memberjunction/core']).toBe('link:../MJ/packages/MJCore');
      expect(rootPkg.pnpm?.overrides?.['@memberjunction/global']).toBe('npm:@fork/mj-global@6.3.0');
      expect(rootPkg.pnpm?.overrides?.['@memberjunction/server']).toBe('^6.3.0');
      expect(rootPkg.pnpm?.overrides?.['@memberjunction/core-entities']).toBe('6.3.0-edge.6');
      expect(rootPkg.pnpm?.overrides?.['@memberjunction/ng-shared']).toBe('6.3.0-edge.6');
    });

    it('preserves link:, npm:, and range overrides in pnpm-workspace.yaml and emits clear warnings', () => {
      createHost({
        RootPkg: {
          name: 'test-host',
          version: '1.0.0',
          packageManager: 'pnpm@11.24.0',
          workspaces: ['apps/*'],
        },
        PnpmLock: "lockfileVersion: '9.0'\n",
        PnpmWorkspaceYaml: [
          'packages:',
          "  - 'apps/*'",
          '',
          'overrides:',
          "  '@memberjunction/core': 'link:../MJ/packages/MJCore'",
          "  '@memberjunction/global': 'npm:@fork/mj-global@6.3.0'",
          "  '@memberjunction/server': '^6.3.0'",
          '',
        ].join('\n'),
      });

      const res = EnsureHostMjOverrides({ RepoRoot: repo });
      expect(res.Changed).toBe(true);
      expect(res.Warnings).toHaveLength(3);
      expect(res.Warnings.some((w) => w.includes('@memberjunction/core') && w.includes('link:../MJ/packages/MJCore'))).toBe(true);
      expect(res.Warnings.some((w) => w.includes('@memberjunction/global') && w.includes('npm:@fork/mj-global@6.3.0'))).toBe(true);
      expect(res.Warnings.some((w) => w.includes('@memberjunction/server') && w.includes('^6.3.0'))).toBe(true);

      const yaml = readFileSync(join(repo, 'pnpm-workspace.yaml'), 'utf-8');
      expect(yaml).toContain("'@memberjunction/core': 'link:../MJ/packages/MJCore'");
      expect(yaml).toContain("'@memberjunction/global': 'npm:@fork/mj-global@6.3.0'");
      expect(yaml).toContain("'@memberjunction/server': '^6.3.0'");
      expect(yaml).toContain("'@memberjunction/core-entities': '6.3.0-edge.6'");
      expect(yaml).toContain("'@memberjunction/ng-shared': '6.3.0-edge.6'");
    });
  });

  describe('Blocking #5: npm skips pinning packages root package.json declares with a different spec', () => {
    it('skips pinning on npm when root devDependencies declares a range while a workspace declares exact host version', () => {
      createHost({
        RootPkg: {
          name: 'npm-host',
          version: '1.0.0',
          workspaces: ['apps/*'],
          devDependencies: {
            '@memberjunction/core': '^6.3.0',
            '@memberjunction/cli': '^6.3.0',
          },
        },
        ApiPkg: {
          name: 'mj_api',
          dependencies: {
            '@memberjunction/core': '6.3.0-edge.6',
            '@memberjunction/global': '6.3.0-edge.6',
            '@memberjunction/server': '6.3.0-edge.6',
            '@memberjunction/cli': '6.3.0-edge.6',
          },
        },
        PackageLock: {
          lockfileVersion: 3,
          packages: {
            'node_modules/@memberjunction/core': { version: '6.3.0-edge.6' },
            'node_modules/@memberjunction/cli': { version: '6.3.0-edge.6' },
          },
        },
      });

      const res = EnsureHostMjOverrides({ RepoRoot: repo, PackageManager: 'npm' });
      expect(res.Changed).toBe(true);
      expect(res.PackageManager).toBe('npm');
      expect(res.Warnings.some((w) => w.includes('@memberjunction/core') && w.includes('EOVERRIDE'))).toBe(true);
      expect(res.Warnings.some((w) => w.includes('@memberjunction/cli') && w.includes('EOVERRIDE'))).toBe(true);

      const rootPkg = readJson<{ overrides?: Record<string, string> }>(join(repo, 'package.json'));
      expect(rootPkg.overrides?.['@memberjunction/core']).toBeUndefined();
      expect(rootPkg.overrides?.['@memberjunction/cli']).toBeUndefined();
      expect(rootPkg.overrides?.['@memberjunction/global']).toBe('6.3.0-edge.6');
      expect(rootPkg.overrides?.['@memberjunction/server']).toBe('6.3.0-edge.6');
    });

    it('skips pinning on npm when root optionalDependencies or peerDependencies declares a different spec', () => {
      createHost({
        RootPkg: {
          name: 'npm-host',
          version: '1.0.0',
          workspaces: ['apps/*'],
          optionalDependencies: {
            '@memberjunction/server': '^6.3.0',
          },
          peerDependencies: {
            '@memberjunction/ng-shared': '>=6.0.0',
          },
        },
        PackageLock: { lockfileVersion: 3, packages: {} },
      });

      const res = EnsureHostMjOverrides({ RepoRoot: repo, PackageManager: 'npm' });
      expect(res.Changed).toBe(true);

      const rootPkg = readJson<{ overrides?: Record<string, string> }>(join(repo, 'package.json'));
      expect(rootPkg.overrides?.['@memberjunction/server']).toBeUndefined();
      expect(rootPkg.overrides?.['@memberjunction/ng-shared']).toBeUndefined();
      expect(rootPkg.overrides?.['@memberjunction/core']).toBe('6.3.0-edge.6');
      expect(rootPkg.overrides?.['@memberjunction/global']).toBe('6.3.0-edge.6');
    });
  });
});
