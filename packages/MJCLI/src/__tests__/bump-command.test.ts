/**
 * Tests for `mj bump` updating `@memberjunction/*` versions in both `package.json`
 * and `pnpm-workspace.yaml` `overrides:` blocks (#8418).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import Bump from '../commands/bump/index.js';
import { BumpPnpmWorkspaceOverrides } from '../lib/bump-pnpm-workspace-overrides.js';

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

describe('mj bump with pnpm-workspace.yaml overrides', () => {
  let repo: string;
  let originalCwd: string;

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), 'mj-bump-yaml-'));
    originalCwd = process.cwd();
    process.chdir(repo);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(repo, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  function writeJson(relPath: string, data: unknown): void {
    const full = join(repo, relPath);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, JSON.stringify(data, null, 2) + '\n', 'utf-8');
  }

  function writeText(relPath: string, text: string): void {
    const full = join(repo, relPath);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, text, 'utf-8');
  }

  it('updates exact @memberjunction/* pins in pnpm-workspace.yaml alongside package.json when running mj bump -r -t', async () => {
    writeJson('package.json', {
      name: 'host-repo',
      version: '1.0.0',
      packageManager: 'pnpm@11.24.0',
    });
    writeJson('apps/MJAPI/package.json', {
      name: 'mj_api',
      dependencies: {
        '@memberjunction/core': '6.3.0-edge.6',
        '@memberjunction/global': '6.3.0-edge.6',
      },
    });
    writeText(
      'pnpm-workspace.yaml',
      [
        'packages:',
        "  - 'apps/*'",
        '',
        '# Keep comments',
        'overrides:',
        "  'lodash': '4.18.1'",
        "  '@memberjunction/core': '6.3.0-edge.6'",
        "  '@memberjunction/global': '6.3.0-edge.6'",
        "  '@memberjunction/skyway-core': '0.9.1'",
        "  'foo>@memberjunction/core': '6.3.0-edge.6'",
        "  '@memberjunction/server': 'link:../MJ/packages/MJServer'",
        "  '@memberjunction/core-entities': 'npm:@fork/mj-core-entities@6.3.0'",
        "  '@memberjunction/actions-base': '^6.3.0'",
        '',
      ].join('\n'),
    );

    vi.spyOn(Bump.prototype, 'log').mockImplementation(() => undefined);
    await Bump.run(['-r', '-t', '6.3.0-edge.7'], packageRoot);

    const apiPkg = JSON.parse(readFileSync(join(repo, 'apps/MJAPI/package.json'), 'utf-8')) as {
      dependencies: Record<string, string>;
    };
    expect(apiPkg.dependencies['@memberjunction/core']).toBe('6.3.0-edge.7');
    expect(apiPkg.dependencies['@memberjunction/global']).toBe('6.3.0-edge.7');

    const yaml = readFileSync(join(repo, 'pnpm-workspace.yaml'), 'utf-8');
    expect(yaml).toContain('# Keep comments');
    expect(yaml).toContain("'@memberjunction/core': '6.3.0-edge.7'");
    expect(yaml).toContain("'@memberjunction/global': '6.3.0-edge.7'");
    // Unrelated, 0.x independently-versioned, selector keys, and non-exact host overrides are preserved
    expect(yaml).toContain("'lodash': '4.18.1'");
    expect(yaml).toContain("'@memberjunction/skyway-core': '0.9.1'");
    expect(yaml).toContain("'foo>@memberjunction/core': '6.3.0-edge.6'");
    expect(yaml).toContain("'@memberjunction/server': 'link:../MJ/packages/MJServer'");
    expect(yaml).toContain("'@memberjunction/core-entities': 'npm:@fork/mj-core-entities@6.3.0'");
    expect(yaml).toContain("'@memberjunction/actions-base': '^6.3.0'");
  }, 30_000);

  it('preserves 4-space indentation, quoted overrides key, inline flow map, and header anchors in pnpm-workspace.yaml', async () => {
    writeJson('package.json', { name: 'host-repo', version: '1.0.0' });
    writeJson('apps/sub1/package.json', { name: 'sub1', dependencies: { '@memberjunction/core': '6.3.0-edge.6' } });
    writeText(
      'pnpm-workspace.yaml',
      [
        'packages:',
        "    - 'apps/*'",
        '',
        "'overrides':",
        "    '@memberjunction/core': '6.3.0-edge.6'",
        "    'lodash': '4.18.1'",
        '',
      ].join('\n'),
    );
    writeText(
      'apps/sub1/pnpm-workspace.yaml',
      "overrides: { '@memberjunction/core': '6.3.0-edge.6', lodash: '4.18.1' }\n",
    );

    vi.spyOn(Bump.prototype, 'log').mockImplementation(() => undefined);
    await Bump.run(['-r', '-t', '6.3.0-edge.7'], packageRoot);

    const rootYaml = readFileSync(join(repo, 'pnpm-workspace.yaml'), 'utf-8');
    expect(rootYaml).toContain("'overrides':\n    '@memberjunction/core': '6.3.0-edge.7'\n    'lodash': '4.18.1'");

    const subYaml = readFileSync(join(repo, 'apps/sub1/pnpm-workspace.yaml'), 'utf-8');
    expect(subYaml).toContain('6.3.0-edge.7');
    expect(subYaml).toContain('lodash');
    expect(subYaml).not.toContain('6.3.0-edge.6');
  }, 30_000);

  it('does not write pnpm-workspace.yaml during --dry run and deduplicates directory output in --quiet mode', async () => {
    writeJson('package.json', {
      name: 'host-repo',
      dependencies: { '@memberjunction/core': '6.3.0-edge.6' },
    });
    const originalYaml = "packages:\n  - 'apps/*'\noverrides:\n  '@memberjunction/core': '6.3.0-edge.6'\n";
    writeText('pnpm-workspace.yaml', originalYaml);

    const dryLogs: string[] = [];
    vi.spyOn(Bump.prototype, 'log').mockImplementation((msg?: string) => {
      if (msg !== undefined) dryLogs.push(msg);
    });
    await Bump.run(['-d', '-t', '6.3.0-edge.7'], packageRoot);
    expect(readFileSync(join(repo, 'pnpm-workspace.yaml'), 'utf-8')).toBe(originalYaml);

    const quietLogs: string[] = [];
    vi.spyOn(Bump.prototype, 'log').mockImplementation((msg?: string) => {
      if (msg !== undefined) quietLogs.push(msg);
    });
    await Bump.run(['-q', '-t', '6.3.0-edge.7'], packageRoot);
    expect(readFileSync(join(repo, 'pnpm-workspace.yaml'), 'utf-8')).toContain("'@memberjunction/core': '6.3.0-edge.7'");
    expect(quietLogs.filter((l) => l === '.')).toHaveLength(1);
  }, 30_000);

  it('warns without corrupting pnpm-workspace.yaml when overrides uses an unparseable shape', async () => {
    writeJson('package.json', {
      name: 'host-repo',
      dependencies: { '@memberjunction/core': '6.3.0-edge.6' },
    });
    const originalYaml = "shared: &ov\n  '@memberjunction/core': '6.3.0-edge.6'\noverrides: *ov\n";
    writeText('pnpm-workspace.yaml', originalYaml);

    const warns: string[] = [];
    vi.spyOn(Bump.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Bump.prototype, 'warn').mockImplementation((msg: string | Error) => {
      warns.push(String(msg));
      return msg;
    });
    await Bump.run(['-t', '6.3.0-edge.7'], packageRoot);

    expect(readFileSync(join(repo, 'pnpm-workspace.yaml'), 'utf-8')).toBe(originalYaml);
    expect(warns.some((w) => w.includes('pnpm-workspace.yaml'))).toBe(true);
  }, 30_000);

  it('prints follow-up npm update command when updating @memberjunction/* entries in root package.json overrides', async () => {
    writeJson('package.json', {
      name: 'npm-host',
      version: '1.0.0',
      workspaces: ['apps/*'],
      overrides: {
        minimist: '1.2.8',
        '@memberjunction/core': '6.3.0-edge.6',
        '@memberjunction/global': '6.3.0-edge.6',
      },
    });
    writeJson('apps/MJAPI/package.json', {
      name: 'mj_api',
      dependencies: {
        '@memberjunction/core': '6.3.0-edge.6',
        '@memberjunction/global': '6.3.0-edge.6',
      },
    });

    const logs: string[] = [];
    vi.spyOn(Bump.prototype, 'log').mockImplementation((msg?: string) => {
      if (msg !== undefined) logs.push(msg);
    });
    await Bump.run(['-r', '-t', '6.3.0-edge.7'], packageRoot);

    const rootPkg = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf-8')) as {
      overrides: Record<string, string>;
    };
    expect(rootPkg.overrides['@memberjunction/core']).toBe('6.3.0-edge.7');
    expect(rootPkg.overrides['@memberjunction/global']).toBe('6.3.0-edge.7');
    expect(rootPkg.overrides['minimist']).toBe('1.2.8');

    const combined = logs.join('\n');
    expect(combined).toContain('npm update @memberjunction/core @memberjunction/global');
  }, 30_000);

  it('preserves non-exact, selector, object, and 0.x overrides in package.json overrides/resolutions/pnpm.overrides', async () => {
    writeJson('package.json', {
      name: 'host-repo',
      version: '1.0.0',
      overrides: {
        '@memberjunction/core': '6.3.0-edge.6',
        '@memberjunction/server': 'link:../MJ/packages/MJServer',
        '@memberjunction/core-entities': 'npm:@fork/mj-core-entities@6.3.0',
        '@memberjunction/actions-base': '^6.3.0',
        '@memberjunction/core@<6': '6.3.0-edge.6',
        'foo>@memberjunction/core': '6.3.0-edge.6',
        '@memberjunction/skyway-core': '0.9.1',
        '@memberjunction/ng-shared': { '.': '6.3.0-edge.6' },
      },
      pnpm: {
        overrides: {
          '@memberjunction/global': '6.3.0-edge.6',
          '@memberjunction/server': 'npm:@fork/server@6.3.0',
          '@memberjunction/skyway-postgres': '0.9.1',
        },
      },
      resolutions: {
        '@memberjunction/sql-dialect': '6.3.0-edge.6',
        '@memberjunction/actions-base': '^6.3.0',
      },
    });

    vi.spyOn(Bump.prototype, 'log').mockImplementation(() => undefined);
    await Bump.run(['-t', '6.3.0-edge.7'], packageRoot);

    const rootPkg = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf-8')) as {
      overrides: Record<string, unknown>;
      pnpm: { overrides: Record<string, unknown> };
      resolutions: Record<string, unknown>;
    };
    // Exact MJ release-line pins ARE bumped
    expect(rootPkg.overrides['@memberjunction/core']).toBe('6.3.0-edge.7');
    expect(rootPkg.pnpm.overrides['@memberjunction/global']).toBe('6.3.0-edge.7');
    expect(rootPkg.resolutions['@memberjunction/sql-dialect']).toBe('6.3.0-edge.7');

    // Non-exact, selector, nested object, and 0.x overrides ARE preserved
    expect(rootPkg.overrides['@memberjunction/server']).toBe('link:../MJ/packages/MJServer');
    expect(rootPkg.overrides['@memberjunction/core-entities']).toBe('npm:@fork/mj-core-entities@6.3.0');
    expect(rootPkg.overrides['@memberjunction/actions-base']).toBe('^6.3.0');
    expect(rootPkg.overrides['@memberjunction/core@<6']).toBe('6.3.0-edge.6');
    expect(rootPkg.overrides['foo>@memberjunction/core']).toBe('6.3.0-edge.6');
    expect(rootPkg.overrides['@memberjunction/skyway-core']).toBe('0.9.1');
    expect(rootPkg.overrides['@memberjunction/ng-shared']).toEqual({ '.': '6.3.0-edge.6' });
    expect(rootPkg.pnpm.overrides['@memberjunction/server']).toBe('npm:@fork/server@6.3.0');
    expect(rootPkg.pnpm.overrides['@memberjunction/skyway-postgres']).toBe('0.9.1');
    expect(rootPkg.resolutions['@memberjunction/actions-base']).toBe('^6.3.0');
  }, 30_000);

  it('ignores nested node_modules directories when running mj bump -r', async () => {
    writeJson('package.json', { name: 'host-repo', version: '1.0.0' });
    writeJson('apps/MJAPI/package.json', {
      name: 'mj_api',
      dependencies: { '@memberjunction/core': '6.3.0-edge.6' },
    });
    const nestedPkgPath = 'apps/MJAPI/node_modules/@memberjunction/core/package.json';
    writeJson(nestedPkgPath, {
      name: '@memberjunction/core',
      version: '6.3.0-edge.6',
      dependencies: { '@memberjunction/global': '6.3.0-edge.6' },
    });

    vi.spyOn(Bump.prototype, 'log').mockImplementation(() => undefined);
    await Bump.run(['-r', '-t', '6.3.0-edge.7'], packageRoot);

    const apiPkg = JSON.parse(readFileSync(join(repo, 'apps/MJAPI/package.json'), 'utf-8')) as {
      dependencies: Record<string, string>;
    };
    expect(apiPkg.dependencies['@memberjunction/core']).toBe('6.3.0-edge.7');

    const nestedPkg = JSON.parse(readFileSync(join(repo, nestedPkgPath), 'utf-8')) as {
      dependencies: Record<string, string>;
    };
    expect(nestedPkg.dependencies['@memberjunction/global']).toBe('6.3.0-edge.6');
  }, 30_000);

  it('still emits stderr warnings for unparseable pnpm-workspace.yaml when --quiet is set', async () => {
    writeJson('package.json', {
      name: 'host-repo',
      dependencies: { '@memberjunction/core': '6.3.0-edge.6' },
    });
    const originalYaml = "shared: &ov\n  '@memberjunction/core': '6.3.0-edge.6'\noverrides: *ov\n";
    writeText('pnpm-workspace.yaml', originalYaml);

    const stdoutLogs: string[] = [];
    const warns: string[] = [];
    vi.spyOn(Bump.prototype, 'log').mockImplementation((msg?: string) => {
      if (msg !== undefined) stdoutLogs.push(msg);
    });
    vi.spyOn(Bump.prototype, 'warn').mockImplementation((msg: string | Error) => {
      warns.push(String(msg));
      return msg;
    });

    await Bump.run(['-q', '-t', '6.3.0-edge.7'], packageRoot);

    expect(stdoutLogs).toEqual(['.']);
    expect(warns.some((w) => w.includes('pnpm-workspace.yaml'))).toBe(true);
    expect(readFileSync(join(repo, 'pnpm-workspace.yaml'), 'utf-8')).toBe(originalYaml);
  }, 30_000);
});

describe('BumpPnpmWorkspaceOverrides edge cases', () => {
  it('preserves CRLF line endings, inline comments, quote styles, and header anchors', () => {
    const input = [
      'packages:',
      "  - 'apps/*'",
      'overrides: &ov # keep anchor',
      '  "@memberjunction/core": "6.3.0-edge.6" # core pin',
      "  '@memberjunction/global': '6.3.0-edge.6'",
      '  lodash: 4.18.1',
    ].join('\r\n');

    const res = BumpPnpmWorkspaceOverrides(input, '6.3.0-edge.7');
    expect(res.Changed).toBe(true);
    expect(res.UpdatedCount).toBe(2);
    expect(res.Warnings).toEqual([]);
    expect(res.Content).toBe(
      [
        'packages:',
        "  - 'apps/*'",
        'overrides: &ov # keep anchor',
        '  "@memberjunction/core": "6.3.0-edge.7" # core pin',
        "  '@memberjunction/global': '6.3.0-edge.7'",
        '  lodash: 4.18.1',
      ].join('\r\n'),
    );
  });

  it('leaves empty overrides: {} and already-matching pins untouched', () => {
    expect(BumpPnpmWorkspaceOverrides("overrides: {}\n", '6.3.0-edge.7').Changed).toBe(false);
    expect(
      BumpPnpmWorkspaceOverrides("overrides:\n  '@memberjunction/core': '6.3.0-edge.7'\n", '6.3.0-edge.7').Changed,
    ).toBe(false);
  });

  it('refuses cleanly with a warning on duplicate overrides keys, nested maps, and tab indentation', () => {
    const cases = [
      "overrides:\n  '@memberjunction/core': '6.3.0-edge.6'\noverrides:\n  lodash: '4.18.1'\n",
      "overrides:\n  nested:\n    foo: '1.0.0'\n",
      "overrides:\n\t'@memberjunction/core': '6.3.0-edge.6'\n",
    ];
    for (const content of cases) {
      const res = BumpPnpmWorkspaceOverrides(content, '6.3.0-edge.7');
      expect(res.Changed).toBe(false);
      expect(res.Content).toBe(content);
      expect(res.Warnings.length).toBeGreaterThan(0);
    }
  });
});
