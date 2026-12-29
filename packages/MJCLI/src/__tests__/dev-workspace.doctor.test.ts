/**
 * Tests for the workspace health check (src/lib/dev-workspace/doctor.ts).
 * Collection runs against temp fixtures; store-name parsing and rendering are
 * pure. The pnpm version is injected — no spawns, and doctor writes nothing.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { BuildSentinel, BuildWorkspaceYaml } from '../lib/dev-workspace/build.js';
import { OutputDirOf, ResolveEntryFile } from '../lib/dev-workspace/build-output.js';
import {
  CollectDoctorReport,
  CollectSingletonCensus,
  DoctorHasFailures,
  FindWorkspaceGlobDrift,
  ParseStoreEntry,
  RenderDoctor,
  SINGLETON_PACKAGES,
} from '../lib/dev-workspace/doctor.js';
import type { DoctorCheck, DoctorReport } from '../lib/dev-workspace/doctor.js';
import { CreateFixtureParent, RemoveFixture } from './dev-workspace-fixture.js';

let parent: string | null = null;

afterEach(() => {
  if (parent !== null) RemoveFixture(parent);
  parent = null;
});

/** Creates `<parent>/node_modules/.pnpm/<entry>` for each virtual-store entry name. */
function writeStore(parentDir: string, entryNames: readonly string[]): void {
  const storeDir = path.join(parentDir, 'node_modules', '.pnpm');
  mkdirSync(storeDir, { recursive: true });
  for (const entryName of entryNames) {
    mkdirSync(path.join(storeDir, entryName), { recursive: true });
  }
}

/** Writes the four generated files, the sentinel and a lockfile for the given members. */
function writeGeneratedWorkspace(parentDir: string, members: readonly string[]): void {
  const yaml = BuildWorkspaceYaml(members.map((Name) => ({ Name, WorkspaceGlobs: ['packages/*'] })));
  writeFileSync(path.join(parentDir, 'pnpm-workspace.yaml'), yaml, 'utf8');
  writeFileSync(path.join(parentDir, '.npmrc'), 'node-linker=isolated\n', 'utf8');
  writeFileSync(path.join(parentDir, 'package.json'), JSON.stringify({ packageManager: 'pnpm@10.33.0' }), 'utf8');
  writeFileSync(path.join(parentDir, 'turbo.json'), '{}', 'utf8');
  writeFileSync(path.join(parentDir, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n', 'utf8');
  writeFileSync(path.join(parentDir, '.mj-dev-workspace.json'), BuildSentinel(['package.json'], [...members]), 'utf8');
}

/** The named check, or a failure that names what was actually collected. */
function checkNamed(report: DoctorReport, name: string): DoctorCheck {
  const found = report.Checks.find((check) => check.Name === name);
  if (found === undefined) {
    throw new Error(`no check named '${name}'; got: ${report.Checks.map((c) => c.Name).join(', ')}`);
  }
  return found;
}

describe('ParseStoreEntry', () => {
  it('reads an unscoped entry', () => {
    expect(ParseStoreEntry('rxjs@7.8.1')).toEqual({ Name: 'rxjs', Version: '7.8.1' });
  });

  it('decodes the + scope separator', () => {
    expect(ParseStoreEntry('@angular+core@21.1.3')).toEqual({ Name: '@angular/core', Version: '21.1.3' });
  });

  it('strips a peer suffix that itself contains @ — the last-@ parse would be wrong here', () => {
    const entry = '@angular+common@21.1.3(@angular+core@21.1.3)(rxjs@7.8.1)';
    expect(ParseStoreEntry(entry)).toEqual({ Name: '@angular/common', Version: '21.1.3' });

    // proof the naive rule the parser deliberately avoids really does break:
    const naiveVersion = entry.slice(entry.lastIndexOf('@') + 1);
    expect(naiveVersion).not.toBe('21.1.3');
  });

  it('strips an underscore peer suffix (semver forbids _, so a real version survives)', () => {
    expect(ParseStoreEntry('rxjs@7.8.1_typescript@5.9.2')).toEqual({ Name: 'rxjs', Version: '7.8.1' });
  });

  it('reads the shape pnpm 10.33 actually writes — copied verbatim from a real store', () => {
    // `ls node_modules/.pnpm | grep @angular+core` in this repo's own install:
    const entry = '@angular+core@21.1.3_@angular+compiler@21.1.3_rxjs@7.8.2_zone.js@0.16.0';
    expect(ParseStoreEntry(entry)).toEqual({ Name: '@angular/core', Version: '21.1.3' });

    // the last-@ rule would report a DIFFERENT package's version as @angular/core's:
    expect(entry.slice(entry.lastIndexOf('@') + 1)).toBe('0.16.0');
  });

  it('keeps an underscore that belongs to the package name', () => {
    expect(ParseStoreEntry('some_pkg@1.0.0')).toEqual({ Name: 'some_pkg', Version: '1.0.0' });
  });

  it('keeps a prerelease version intact', () => {
    expect(ParseStoreEntry('zone.js@0.15.1-next.0')).toEqual({ Name: 'zone.js', Version: '0.15.1-next.0' });
  });

  it('returns null for the store\'s own node_modules directory', () => {
    expect(ParseStoreEntry('node_modules')).toBeNull();
  });

  it('returns null for file:/link: entries, whose version segment is not a version', () => {
    expect(ParseStoreEntry('file+..+bizapps-common@file+..+bizapps-common')).toBeNull();
  });

  it('returns null for a scoped name with no version', () => {
    expect(ParseStoreEntry('@memberjunction+global')).toBeNull();
  });
});

describe('CollectSingletonCensus', () => {
  it('reports no store when the parent has never been installed', () => {
    parent = CreateFixtureParent({ 'bizapps-x': { RootPackageJson: { name: 'x' }, MjAppJson: true } });
    const census = CollectSingletonCensus(parent);
    expect(census.StorePresent).toBe(false);
    expect(census.Packages).toEqual([]);
  });

  it('finds exactly one version of each singleton in a healthy store', () => {
    parent = CreateFixtureParent({ 'bizapps-x': { RootPackageJson: { name: 'x' }, MjAppJson: true } });
    writeStore(parent, [
      '@angular+core@21.1.3_@angular+compiler@21.1.3_rxjs@7.8.1_zone.js@0.15.1', // pnpm 10 underscore form
      '@angular+common@21.1.3(@angular+core@21.1.3)(rxjs@7.8.1)', // parenthesised form
      'rxjs@7.8.1',
      'zone.js@0.15.1',
      '@memberjunction+global@6.1.0',
      'lodash@4.17.21',
      'node_modules',
    ]);
    const census = CollectSingletonCensus(parent);
    expect(census.StorePresent).toBe(true);
    expect(census.Packages).toEqual([
      { Package: '@angular/core', Versions: ['21.1.3'] },
      { Package: '@angular/common', Versions: ['21.1.3'] },
      { Package: 'rxjs', Versions: ['7.8.1'] },
      { Package: 'zone.js', Versions: ['0.15.1'] },
      { Package: '@memberjunction/global', Versions: ['6.1.0'] },
    ]);
    expect(census.UnparsedEntryCount).toBe(1); // node_modules
  });

  it('counts distinct versions of a duplicated singleton, sorted', () => {
    parent = CreateFixtureParent({ 'bizapps-x': { RootPackageJson: { name: 'x' }, MjAppJson: true } });
    writeStore(parent, ['rxjs@7.8.1', 'rxjs@6.6.7', 'rxjs@7.8.1(typescript@5.9.2)']);
    const census = CollectSingletonCensus(parent);
    expect(census.Packages).toEqual([{ Package: 'rxjs', Versions: ['6.6.7', '7.8.1'] }]);
  });

  it('ignores files in the store directory — only directory names are package resolutions', () => {
    parent = CreateFixtureParent({ 'bizapps-x': { RootPackageJson: { name: 'x' }, MjAppJson: true } });
    writeStore(parent, ['rxjs@7.8.1']);
    writeFileSync(path.join(parent, 'node_modules', '.pnpm', 'rxjs@9.9.9'), 'not a package', 'utf8');
    expect(CollectSingletonCensus(parent).Packages).toEqual([{ Package: 'rxjs', Versions: ['7.8.1'] }]);
  });

  it('rejects a relative parent path', () => {
    expect(() => CollectSingletonCensus('relative/dir')).toThrow(/absolute/);
  });
});

describe('open app client packages check', () => {
  /** A member declaring one client bootstrap package, which it also provides. */
  const caliberFixture = {
    'bizapps-caliber': {
      RootPackageJson: { name: 'caliber' },
      MjAppJson: { packages: { client: [{ name: '@mj-biz-apps/caliber-ng', role: 'bootstrap' }] } },
      Packages: { Angular: { name: '@mj-biz-apps/caliber-ng' } },
    },
  };

  it('fails when a declared client bootstrap package is not linked at the parent', () => {
    parent = CreateFixtureParent(caliberFixture);
    writeGeneratedWorkspace(parent, ['bizapps-caliber']);
    mkdirSync(path.join(parent, 'node_modules'), { recursive: true }); // installed, but this package missing
    const check = checkNamed(CollectDoctorReport(parent, '10.33.0', 'flag'), 'open app client packages');
    expect(check.Severity).toBe('fail');
    expect(check.Detail).toContain('@mj-biz-apps/caliber-ng');
  });

  // `--no-install` is a first-class, advertised flag. The two sibling checks reading this same
  // precondition de-escalate it on purpose — checkInstallArtifacts warns ("absence is incomplete,
  // not broken") and checkOneCopyCensus skips — so escalating it to a hard failure here would
  // report an ordinary `--no-install` run as a broken manifest and exit non-zero (#4401 review, F4).
  it('skips on a generated parent that has not been installed yet', () => {
    parent = CreateFixtureParent(caliberFixture);
    writeGeneratedWorkspace(parent, ['bizapps-caliber']);

    const report = CollectDoctorReport(parent, '10.33.0', 'flag');
    expect(checkNamed(report, 'open app client packages').Severity).toBe('skip');
    expect(DoctorHasFailures(report)).toBe(false);
  });

  it('passes once the package is linked at the parent', () => {
    parent = CreateFixtureParent(caliberFixture);
    writeGeneratedWorkspace(parent, ['bizapps-caliber']);
    mkdirSync(path.join(parent, 'node_modules', '@mj-biz-apps', 'caliber-ng'), { recursive: true });
    expect(checkNamed(CollectDoctorReport(parent, '10.33.0', 'flag'), 'open app client packages').Severity).toBe('pass');
  });

  it('skips when a member declares no client bootstrap package', () => {
    parent = CreateFixtureParent({ 'bizapps-x': { RootPackageJson: { name: 'x' }, MjAppJson: true } });
    writeGeneratedWorkspace(parent, ['bizapps-x']);
    expect(checkNamed(CollectDoctorReport(parent, '10.33.0', 'flag'), 'open app client packages').Severity).toBe('skip');
  });

  // doctor is the tool you reach for when something is ALREADY wrong, so one unreadable
  // mj-app.json must not cost you the other nine checks — the one-copy census and standalone-install
  // detection have nothing to do with that file. `generate` still refuses, because it writes a
  // manifest and must not do so from a declaration it could not read (rkihm-BC re-approval note).
  it('reports an unreadable member mj-app.json as a failed check, not an abort', () => {
    parent = CreateFixtureParent({
      'bizapps-caliber': {
        RootPackageJson: { name: 'caliber' },
        Files: { 'mj-app.json': '{ now broken' },
        Packages: { Angular: { name: '@mj-biz-apps/caliber-ng' } },
      },
    });
    writeGeneratedWorkspace(parent, ['bizapps-caliber']);
    mkdirSync(path.join(parent, 'node_modules'), { recursive: true });

    const report = CollectDoctorReport(parent, '10.33.0', 'flag');
    const check = checkNamed(report, 'open app client packages');
    expect(check.Severity).toBe('fail');
    expect(check.Detail).toContain('bizapps-caliber');
    expect(DoctorHasFailures(report)).toBe(true);
    // the point of the fix: every other check still ran
    expect(report.Checks).toHaveLength(13);
    expect(checkNamed(report, 'member dirs').Severity).toBe('pass');
    expect(checkNamed(report, 'workspace globs').Severity).toBe('pass');
    expect(checkNamed(report, 'sentinel').Severity).toBe('pass');
  });

  it('still censuses the readable members when another member is unreadable', () => {
    parent = CreateFixtureParent({
      'bizapps-caliber': {
        RootPackageJson: { name: 'caliber' },
        MjAppJson: { packages: { client: [{ name: '@mj-biz-apps/caliber-ng', role: 'bootstrap' }] } },
        Packages: { Angular: { name: '@mj-biz-apps/caliber-ng' } },
      },
      'bizapps-rotten': { RootPackageJson: { name: 'rotten' }, Files: { 'mj-app.json': '{ broken' } },
    });
    writeGeneratedWorkspace(parent, ['bizapps-caliber', 'bizapps-rotten']);
    mkdirSync(path.join(parent, 'node_modules', '@mj-biz-apps', 'caliber-ng'), { recursive: true });

    const check = checkNamed(CollectDoctorReport(parent, '10.33.0', 'flag'), 'open app client packages');
    expect(check.Severity).toBe('fail');
    expect(check.Detail).toContain('bizapps-rotten');
    // caliber-ng IS linked, so the readable half was still judged rather than abandoned
    expect(check.Detail).toContain('@mj-biz-apps/caliber-ng');
  });

  // A parent that was never generated has no member list to judge against, and checkGeneratedFiles
  // / checkSentinel already fail loudly there — so this check stays quiet instead of adding noise.
  it('skips on a parent that was never generated', () => {
    parent = CreateFixtureParent(caliberFixture);
    expect(checkNamed(CollectDoctorReport(parent, '10.33.0', 'flag'), 'open app client packages').Severity).toBe('skip');
  });

  // A candidate repo that is NOT a workspace member can never be linked at the parent — that is
  // what excluding it MEANS — so judging it is a guaranteed false failure. The real workspace has
  // nine such repos, and the `candidates` check one line above already reports them as the
  // expected state (WORKSPACE.md §8: "8 passed, 1 warned, 0 failed").
  it('ignores a candidate repo that is not a workspace member', () => {
    parent = CreateFixtureParent({
      ...caliberFixture,
      'bizapps-orders': {
        RootPackageJson: { name: 'orders' },
        MjAppJson: { packages: { client: [{ name: '@mj-biz-apps/orders-ng', role: 'bootstrap' }] } },
        Packages: { Angular: { name: '@mj-biz-apps/orders-ng' } },
      },
    });
    writeGeneratedWorkspace(parent, ['bizapps-caliber']); // orders is deliberately excluded
    mkdirSync(path.join(parent, 'node_modules', '@mj-biz-apps', 'caliber-ng'), { recursive: true });

    const check = checkNamed(CollectDoctorReport(parent, '10.33.0', 'flag'), 'open app client packages');
    expect(check.Severity).toBe('pass');
    expect(check.Detail).not.toContain('orders-ng');
  });
});

describe('build output check', () => {
  const OLD = new Date('2026-01-01T00:00:00Z');
  const NEW = new Date('2026-01-02T00:00:00Z');

  /** A member with one buildable package at `packages/Core`, plus whatever extra files a case needs. */
  function buildableFixture(pkg: Record<string, unknown>, files: Record<string, string>) {
    return {
      'bizapps-x': {
        RootPackageJson: { name: 'x' },
        MjAppJson: true,
        Packages: { Core: { name: '@mj-biz-apps/x-core', scripts: { build: 'tsc' }, ...pkg } },
        Files: files,
      },
    };
  }

  /** Sets one fixture file's modification time. */
  function touch(parentDir: string, repoRelPath: string, when: Date): void {
    utimesSync(path.join(parentDir, 'bizapps-x', repoRelPath), when, when);
  }

  /** A generated, installed workspace over the given fixture — the state the check judges. */
  function installedWorkspace(spec: ReturnType<typeof buildableFixture>): string {
    const dir = CreateFixtureParent(spec);
    writeGeneratedWorkspace(dir, ['bizapps-x']);
    mkdirSync(path.join(dir, 'node_modules'), { recursive: true });
    return dir;
  }

  it('FAILS when a buildable package has no output, and names the rebuild command', () => {
    parent = installedWorkspace(buildableFixture({ main: 'dist/index.js' }, { 'packages/Core/src/index.ts': '' }));
    const report = CollectDoctorReport(parent, '10.33.0', 'flag');
    const check = checkNamed(report, 'build output');
    expect(check.Severity).toBe('fail');
    expect(check.Detail).toContain('@mj-biz-apps/x-core (bizapps-x/packages/Core)');
    expect(check.Detail).toContain('pnpm --filter @mj-biz-apps/x-core run build');
    expect(DoctorHasFailures(report)).toBe(true);
  });

  it('FAILS when the output folder exists but the declared entry file does not', () => {
    parent = installedWorkspace(buildableFixture({ main: 'dist/index.js' }, { 'packages/Core/src/index.ts': '', 'packages/Core/dist/other.js': '' }));
    expect(checkNamed(CollectDoctorReport(parent, '10.33.0', 'flag'), 'build output').Severity).toBe('fail');
  });

  it('WARNS, without failing doctor, when a source file is newer than the output', () => {
    parent = installedWorkspace(buildableFixture({ main: 'dist/index.js' }, { 'packages/Core/src/index.ts': '', 'packages/Core/dist/index.js': '' }));
    touch(parent, 'packages/Core/dist/index.js', OLD);
    touch(parent, 'packages/Core/src/index.ts', NEW);

    const report = CollectDoctorReport(parent, '10.33.0', 'flag');
    const check = checkNamed(report, 'build output');
    expect(check.Severity).toBe('warn');
    expect(check.Detail).toContain('older than their source: @mj-biz-apps/x-core');
    expect(DoctorHasFailures(report)).toBe(false);
  });

  it('passes when the output is at least as new as every source file', () => {
    parent = installedWorkspace(buildableFixture({ main: 'dist/index.js' }, { 'packages/Core/src/index.ts': '', 'packages/Core/dist/index.js': '' }));
    touch(parent, 'packages/Core/src/index.ts', OLD);
    touch(parent, 'packages/Core/dist/index.js', NEW);
    expect(checkNamed(CollectDoctorReport(parent, '10.33.0', 'flag'), 'build output').Severity).toBe('pass');
  });

  it('does not call the output stale when only a test file is newer', () => {
    parent = installedWorkspace(
      buildableFixture(
        { main: 'dist/index.js' },
        {
          'packages/Core/src/index.ts': '',
          'packages/Core/src/index.test.ts': '',
          'packages/Core/src/__tests__/helper.ts': '',
          'packages/Core/dist/index.js': '',
        },
      ),
    );
    touch(parent, 'packages/Core/src/index.ts', OLD);
    touch(parent, 'packages/Core/dist/index.js', OLD);
    touch(parent, 'packages/Core/src/index.test.ts', NEW);
    touch(parent, 'packages/Core/src/__tests__/helper.ts', NEW);
    expect(checkNamed(CollectDoctorReport(parent, '10.33.0', 'flag'), 'build output').Severity).toBe('pass');
  });

  it('reads the output folder from package.json rather than assuming dist/', () => {
    parent = installedWorkspace(
      buildableFixture({ main: './build/esm/index.js' }, { 'packages/Core/src/index.ts': '', 'packages/Core/build/esm/index.js': '' }),
    );
    touch(parent, 'packages/Core/src/index.ts', OLD);
    touch(parent, 'packages/Core/build/esm/index.js', NEW);
    expect(checkNamed(CollectDoctorReport(parent, '10.33.0', 'flag'), 'build output').Severity).toBe('pass');
  });

  it('falls back to dist/ when the package declares no entry point', () => {
    parent = installedWorkspace(buildableFixture({}, { 'packages/Core/src/index.ts': '' }));
    expect(checkNamed(CollectDoctorReport(parent, '10.33.0', 'flag'), 'build output').Detail).toContain('not built');
  });

  it('skips a package with no src/ folder — there is no source to compare', () => {
    parent = installedWorkspace(buildableFixture({ main: 'dist/index.js' }, { 'packages/Core/README.md': '' }));
    expect(checkNamed(CollectDoctorReport(parent, '10.33.0', 'flag'), 'build output').Severity).toBe('skip');
  });

  it('skips a package with no build script', () => {
    parent = installedWorkspace(buildableFixture({ scripts: {} }, { 'packages/Core/src/index.ts': '' }));
    expect(checkNamed(CollectDoctorReport(parent, '10.33.0', 'flag'), 'build output').Severity).toBe('skip');
  });

  it('skips before pnpm install has run at the parent', () => {
    parent = CreateFixtureParent(buildableFixture({ main: 'dist/index.js' }, { 'packages/Core/src/index.ts': '' }));
    writeGeneratedWorkspace(parent, ['bizapps-x']);
    const report = CollectDoctorReport(parent, '10.33.0', 'flag');
    expect(checkNamed(report, 'build output').Severity).toBe('skip');
    expect(DoctorHasFailures(report)).toBe(false);
  });

  it('ignores a candidate repo that is not a workspace member', () => {
    parent = CreateFixtureParent({
      ...buildableFixture({ main: 'dist/index.js' }, { 'packages/Core/src/index.ts': '' }),
      'bizapps-y': { RootPackageJson: { name: 'y' }, MjAppJson: true },
    });
    writeGeneratedWorkspace(parent, ['bizapps-y']); // bizapps-x, the unbuilt one, is deliberately excluded
    mkdirSync(path.join(parent, 'node_modules'), { recursive: true });
    expect(checkNamed(CollectDoctorReport(parent, '10.33.0', 'flag'), 'build output').Severity).toBe('skip');
  });
});

describe('ResolveEntryFile / OutputDirOf', () => {
  it('prefers main, then module, then the exports root', () => {
    expect(ResolveEntryFile({ main: 'dist/a.js', module: 'esm/b.js' })).toBe(path.normalize('dist/a.js'));
    expect(ResolveEntryFile({ module: 'esm/b.js' })).toBe(path.normalize('esm/b.js'));
    expect(ResolveEntryFile({ exports: { '.': { import: './lib/c.js' } } })).toBe(path.normalize('lib/c.js'));
    expect(ResolveEntryFile({ exports: './lib/d.js' })).toBe(path.normalize('lib/d.js'));
  });

  it('returns null for no entry, or an exports shape it does not read', () => {
    expect(ResolveEntryFile({})).toBeNull();
    expect(ResolveEntryFile({ exports: ['./a.js'] })).toBeNull();
  });

  it('takes the first path segment as the output folder', () => {
    expect(OutputDirOf(path.normalize('dist/esm/index.js'))).toBe('dist');
  });

  it('has no output folder for an entry at the package root or inside src/', () => {
    expect(OutputDirOf('index.js')).toBeNull();
    expect(OutputDirOf(path.normalize('src/index.ts'))).toBeNull();
  });
});

describe('CollectDoctorReport', () => {
  it('passes every check on a generated, installed, single-copy workspace', () => {
    parent = CreateFixtureParent({ 'bizapps-x': { RootPackageJson: { name: 'x' }, MjAppJson: true } });
    writeGeneratedWorkspace(parent, ['bizapps-x']);
    writeStore(parent, ['@angular+core@21.1.3', 'rxjs@7.8.1']);

    const report = CollectDoctorReport(parent, '10.33.0', 'flag');
    expect(DoctorHasFailures(report)).toBe(false);
    expect(checkNamed(report, 'one-copy census').Severity).toBe('pass');
    expect(checkNamed(report, 'workspace files').Severity).toBe('pass');
    expect(checkNamed(report, 'sentinel').Severity).toBe('pass');
    expect(checkNamed(report, 'pnpm version').Severity).toBe('pass');
    expect(checkNamed(report, 'member dirs').Severity).toBe('pass');
    expect(checkNamed(report, 'candidates').Severity).toBe('pass');
    expect(checkNamed(report, 'standalone installs').Severity).toBe('pass');
  });

  it('FAILS the census and names both versions when two rxjs copies are installed', () => {
    parent = CreateFixtureParent({ 'bizapps-x': { RootPackageJson: { name: 'x' }, MjAppJson: true } });
    writeGeneratedWorkspace(parent, ['bizapps-x']);
    writeStore(parent, ['rxjs@7.8.1', 'rxjs@6.6.7']);

    const report = CollectDoctorReport(parent, '10.33.0', 'flag');
    const census = checkNamed(report, 'one-copy census');
    expect(census.Severity).toBe('fail');
    expect(census.Detail).toContain('rxjs (6.6.7, 7.8.1)');
    expect(census.Detail).toContain('mj dev workspace --force');
    expect(DoctorHasFailures(report)).toBe(true);
  });

  it('FAILS on a member carrying a standalone install, and names the fix', () => {
    parent = CreateFixtureParent({
      'bizapps-forked': { RootPackageJson: { name: 'forked' }, MjAppJson: true },
      'bizapps-npm': { RootPackageJson: { name: 'npmish' }, MjAppJson: true },
    });
    writeGeneratedWorkspace(parent, ['bizapps-forked', 'bizapps-npm']);
    writeStore(parent, ['rxjs@7.8.1']);
    mkdirSync(path.join(parent, 'bizapps-forked', 'node_modules', '.pnpm'), { recursive: true });
    mkdirSync(path.join(parent, 'bizapps-npm', 'node_modules'), { recursive: true });
    writeFileSync(path.join(parent, 'bizapps-npm', 'node_modules', '.package-lock.json'), '{}', 'utf8');

    const report = CollectDoctorReport(parent, '10.33.0', 'flag');
    const standalone = checkNamed(report, 'standalone installs');
    expect(standalone.Severity).toBe('fail');
    expect(standalone.Detail).toContain('bizapps-forked');
    expect(standalone.Detail).toContain('bizapps-npm');
    expect(standalone.Detail).toContain('--clean-members');
    expect(DoctorHasFailures(report)).toBe(true);
  });

  it('does NOT call a plain member node_modules a standalone install (the parent install creates those)', () => {
    parent = CreateFixtureParent({ 'bizapps-linked': { RootPackageJson: { name: 'linked' }, MjAppJson: true } });
    writeGeneratedWorkspace(parent, ['bizapps-linked']);
    writeStore(parent, ['rxjs@7.8.1']);
    mkdirSync(path.join(parent, 'bizapps-linked', 'node_modules', '@memberjunction'), { recursive: true });

    const report = CollectDoctorReport(parent, '10.33.0', 'flag');
    expect(checkNamed(report, 'standalone installs').Severity).toBe('pass');
    expect(DoctorHasFailures(report)).toBe(false);
  });

  it('FAILS when a workspace member has no directory on disk', () => {
    parent = CreateFixtureParent({ 'bizapps-x': { RootPackageJson: { name: 'x' }, MjAppJson: true } });
    writeGeneratedWorkspace(parent, ['bizapps-x', 'ghost-repo']);
    writeStore(parent, ['rxjs@7.8.1']);

    const report = CollectDoctorReport(parent, '10.33.0', 'flag');
    const members = checkNamed(report, 'member dirs');
    expect(members.Severity).toBe('fail');
    expect(members.Detail).toContain('ghost-repo');
    expect(DoctorHasFailures(report)).toBe(true);
  });

  it('WARNS about a detected repo that is not a workspace member', () => {
    parent = CreateFixtureParent({
      'bizapps-x': { RootPackageJson: { name: 'x' }, MjAppJson: true },
      'bizapps-y': { RootPackageJson: { name: 'y' }, MjAppJson: true },
    });
    writeGeneratedWorkspace(parent, ['bizapps-x']);
    writeStore(parent, ['rxjs@7.8.1']);

    const report = CollectDoctorReport(parent, '10.33.0', 'flag');
    const candidates = checkNamed(report, 'candidates');
    expect(candidates.Severity).toBe('warn');
    expect(candidates.Detail).toContain('bizapps-y');
    expect(DoctorHasFailures(report)).toBe(false); // a narrower workspace is not a broken one
  });

  it('on a bare parent: files FAIL, install WARNs, and the census SKIPs rather than passing', () => {
    parent = CreateFixtureParent({ 'bizapps-x': { RootPackageJson: { name: 'x' }, MjAppJson: true } });

    const report = CollectDoctorReport(parent, '10.33.0', 'default');
    expect(checkNamed(report, 'workspace files').Severity).toBe('fail');
    expect(checkNamed(report, 'workspace files').Detail).toContain('mj dev workspace --dir');
    expect(checkNamed(report, 'install').Severity).toBe('warn');
    expect(checkNamed(report, 'sentinel').Severity).toBe('warn');
    expect(checkNamed(report, 'pnpm version').Severity).toBe('skip');
    expect(checkNamed(report, 'member dirs').Severity).toBe('skip');
    expect(checkNamed(report, 'one-copy census').Severity).toBe('skip');
    expect(DoctorHasFailures(report)).toBe(true);
  });

  it('SKIPs the census when the store holds none of the single-copy packages', () => {
    parent = CreateFixtureParent({ 'bizapps-x': { RootPackageJson: { name: 'x' }, MjAppJson: true } });
    writeGeneratedWorkspace(parent, ['bizapps-x']);
    writeStore(parent, ['lodash@4.17.21', 'chalk@5.6.2']);

    const census = checkNamed(CollectDoctorReport(parent, '10.33.0', 'flag'), 'one-copy census');
    expect(census.Severity).toBe('skip');
  });

  it('FAILS when the parent directory is itself a git repo root', () => {
    parent = CreateFixtureParent({ 'bizapps-x': { RootPackageJson: { name: 'x' }, MjAppJson: true } });
    mkdirSync(path.join(parent, '.git'), { recursive: true });

    const report = CollectDoctorReport(parent, '10.33.0', 'flag');
    expect(checkNamed(report, 'parent directory').Severity).toBe('fail');
    expect(DoctorHasFailures(report)).toBe(true);
  });

  it('WARNS on a pnpm pin/active mismatch without failing the run', () => {
    parent = CreateFixtureParent({ 'bizapps-x': { RootPackageJson: { name: 'x' }, MjAppJson: true } });
    writeGeneratedWorkspace(parent, ['bizapps-x']);
    writeStore(parent, ['rxjs@7.8.1']);

    const report = CollectDoctorReport(parent, '9.15.0', 'flag');
    const pnpmCheck = checkNamed(report, 'pnpm version');
    expect(pnpmCheck.Severity).toBe('warn');
    expect(pnpmCheck.Detail).toContain('MISMATCH');
    expect(DoctorHasFailures(report)).toBe(false);
  });

  it('FAILS when the parent pnpm-workspace.yaml is missing nested globs declared by a member', () => {
    parent = CreateFixtureParent({
      MJ: {
        RootPackageJson: { name: 'memberjunction-workspace', packageManager: 'pnpm@10.33.0' },
        PnpmWorkspaceYaml: [
          'packages:',
          "  - 'packages/*'",
          "  - 'packages/AI/*'",
          "  - 'packages/AI/RealtimeBridge/Providers/*'",
          "  - 'packages/WorkQueue/*'",
          "  - 'packages/OpenApp/*'",
          '',
        ].join('\n'),
      },
    });
    // Simulate a stale pre-#3795 parent workspace that only emitted MJ/packages/*
    writeGeneratedWorkspace(parent, ['MJ']);
    writeStore(parent, ['rxjs@7.8.1']);

    const report = CollectDoctorReport(parent, '10.33.0', 'flag');
    const globsCheck = checkNamed(report, 'workspace globs');
    expect(globsCheck.Severity).toBe('fail');
    expect(globsCheck.Detail).toContain('MJ (missing 4:');
    expect(globsCheck.Detail).toContain('MJ/packages/AI/*');
    expect(globsCheck.Detail).toContain('MJ/packages/WorkQueue/*');
    expect(globsCheck.Detail).toContain('mj dev workspace --force');
    expect(DoctorHasFailures(report)).toBe(true);
  });

  it('PASSES workspace globs when all member nested globs and negations are present in the parent', () => {
    parent = CreateFixtureParent({
      MJ: {
        RootPackageJson: { name: 'memberjunction-workspace', packageManager: 'pnpm@10.33.0' },
        PnpmWorkspaceYaml: [
          'packages:',
          "  - 'packages/*'",
          "  - 'packages/AI/*'",
          "  - 'packages/WorkQueue/*'",
          "  - '!**/dist/**'",
          '',
        ].join('\n'),
      },
    });
    writeGeneratedWorkspace(parent, ['MJ']);
    const fullYaml = BuildWorkspaceYaml([
      { Name: 'MJ', WorkspaceGlobs: ['packages/*', 'packages/AI/*', 'packages/WorkQueue/*', '!**/dist/**'] },
    ]);
    writeFileSync(path.join(parent, 'pnpm-workspace.yaml'), fullYaml, 'utf8');
    writeStore(parent, ['rxjs@7.8.1']);

    const report = CollectDoctorReport(parent, '10.33.0', 'flag');
    expect(checkNamed(report, 'workspace globs').Severity).toBe('pass');
    expect(DoctorHasFailures(report)).toBe(false);
  });

  it('FAILS when a removed member exclusion survives in the generated parent pnpm-workspace.yaml', () => {
    parent = CreateFixtureParent({
      MJ: {
        RootPackageJson: { name: 'memberjunction-workspace', packageManager: 'pnpm@10.33.0' },
        PnpmWorkspaceYaml: ['packages:', "  - 'packages/*'", "  - 'packages/AI/*'", ''].join('\n'),
        Packages: {
          Core: { name: '@memberjunction/core' },
          'AI/foo': { name: '@memberjunction/ai-foo' },
        },
      },
    });
    writeGeneratedWorkspace(parent, ['MJ']);
    // Parent still carries a stale negation that the member previously declared and then removed.
    const staleParentYaml = BuildWorkspaceYaml([
      { Name: 'MJ', WorkspaceGlobs: ['packages/*', 'packages/AI/*', '!packages/AI/**'] },
    ]);
    writeFileSync(path.join(parent, 'pnpm-workspace.yaml'), staleParentYaml, 'utf8');
    writeStore(parent, ['rxjs@7.8.1']);

    const report = CollectDoctorReport(parent, '10.33.0', 'flag');
    const globsCheck = checkNamed(report, 'workspace globs');
    expect(globsCheck.Severity).toBe('fail');
    expect(globsCheck.Detail).toContain('MJ/packages/AI/foo');
    expect(globsCheck.Detail).toContain('!MJ/packages/AI/**');
    expect(globsCheck.Detail).toContain('mj dev workspace --force');
    expect(DoctorHasFailures(report)).toBe(true);
  });

  it('FAILS when a removed specific-package exclusion survives in the parent pnpm-workspace.yaml', () => {
    parent = CreateFixtureParent({
      MJ: {
        RootPackageJson: { name: 'memberjunction-workspace', packageManager: 'pnpm@10.33.0' },
        PnpmWorkspaceYaml: ['packages:', "  - 'packages/*'", "  - 'packages/AI/*'", ''].join('\n'),
        Packages: {
          Core: { name: '@memberjunction/core' },
          'AI/foo': { name: '@memberjunction/ai-foo' },
        },
      },
    });
    writeGeneratedWorkspace(parent, ['MJ']);
    const staleParentYaml = BuildWorkspaceYaml([
      { Name: 'MJ', WorkspaceGlobs: ['packages/*', 'packages/AI/*', '!packages/AI/foo'] },
    ]);
    writeFileSync(path.join(parent, 'pnpm-workspace.yaml'), staleParentYaml, 'utf8');
    writeStore(parent, ['rxjs@7.8.1']);

    const report = CollectDoctorReport(parent, '10.33.0', 'flag');
    const globsCheck = checkNamed(report, 'workspace globs');
    expect(globsCheck.Severity).toBe('fail');
    expect(globsCheck.Detail).toContain('MJ/packages/AI/foo');
    expect(globsCheck.Detail).toContain('!MJ/packages/AI/foo');
    expect(DoctorHasFailures(report)).toBe(true);
  });

  it('PASSES workspace globs on an equivalent hand-written parent using recursive globs or ./ and trailing /', () => {
    parent = CreateFixtureParent({
      MJ: {
        RootPackageJson: { name: 'memberjunction-workspace', packageManager: 'pnpm@10.33.0' },
        PnpmWorkspaceYaml: [
          'packages:',
          "  - 'packages/*'",
          "  - 'packages/AI/*'",
          "  - 'packages/WorkQueue/*'",
          "  - '!**/dist/**'",
          '',
        ].join('\n'),
        Packages: {
          Core: { name: '@memberjunction/core' },
          'AI/foo': { name: '@memberjunction/ai-foo' },
        },
      },
    });
    writeGeneratedWorkspace(parent, ['MJ']);
    writeFileSync(
      path.join(parent, 'pnpm-workspace.yaml'),
      ['packages:', "  - 'MJ'", "  - './MJ/packages/**/'", "  - '!**/dist/**'", ''].join('\n'),
      'utf8'
    );
    writeStore(parent, ['rxjs@7.8.1']);

    const report = CollectDoctorReport(parent, '10.33.0', 'flag');
    expect(checkNamed(report, 'workspace globs').Severity).toBe('pass');
    expect(DoctorHasFailures(report)).toBe(false);
  });

  it('FAILS with an accurate negation message when the parent drops a member negation', () => {
    parent = CreateFixtureParent({
      MJ: {
        RootPackageJson: { name: 'memberjunction-workspace', packageManager: 'pnpm@10.33.0' },
        PnpmWorkspaceYaml: ['packages:', "  - 'packages/*'", "  - '!**/dist/**'", ''].join('\n'),
      },
    });
    writeGeneratedWorkspace(parent, ['MJ']);
    writeStore(parent, ['rxjs@7.8.1']);

    const report = CollectDoctorReport(parent, '10.33.0', 'flag');
    const globsCheck = checkNamed(report, 'workspace globs');
    expect(globsCheck.Severity).toBe('fail');
    expect(globsCheck.Detail).toContain('!MJ/**/dist/**');
    expect(globsCheck.Detail).toContain('excluded directories');
    expect(globsCheck.Detail).not.toContain('fall back to registry installs');
    expect(DoctorHasFailures(report)).toBe(true);
  });

  it('summarizes more than five missing globs with an `and N more` suffix and checks every member', () => {
    parent = CreateFixtureParent({
      'bizapps-a': {
        RootPackageJson: { name: 'a' },
        MjAppJson: true,
        PnpmWorkspaceYaml: ['packages:', "  - 'packages/*'", ''].join('\n'),
      },
      MJ: {
        RootPackageJson: { name: 'memberjunction-workspace', packageManager: 'pnpm@10.33.0' },
        PnpmWorkspaceYaml: [
          'packages:',
          "  - 'packages/*'",
          "  - 'packages/AI/*'",
          "  - 'packages/WorkQueue/*'",
          "  - 'packages/OpenApp/*'",
          "  - 'packages/Actions/*'",
          "  - 'packages/Lists/*'",
          "  - 'packages/Rubrics/*'",
          "  - 'packages/Scheduling/*'",
          '',
        ].join('\n'),
      },
    });
    writeGeneratedWorkspace(parent, ['bizapps-a', 'MJ']);
    writeStore(parent, ['rxjs@7.8.1']);

    const report = CollectDoctorReport(parent, '10.33.0', 'flag');
    const globsCheck = checkNamed(report, 'workspace globs');
    expect(globsCheck.Severity).toBe('fail');
    expect(globsCheck.Detail).toContain('MJ (missing 7:');
    expect(globsCheck.Detail).toContain(', and 2 more)');
    expect(globsCheck.Detail).not.toContain('bizapps-a');
  });

  it('rejects a relative parent path', () => {
    expect(() => CollectDoctorReport('relative/dir', null, 'default')).toThrow(/absolute/);
  });
});

describe('FindWorkspaceGlobDrift', () => {
  it('returns empty when every expected member glob and negation is present', () => {
    const parentGlobs = ['MJ', 'MJ/packages/*', 'MJ/packages/AI/*', '!MJ/**/dist/**'];
    const drift = FindWorkspaceGlobDrift(parentGlobs, [
      { Name: 'MJ', WorkspaceGlobs: ['packages/*', 'packages/AI/*', '!**/dist/**'] },
    ]);
    expect(drift).toEqual([]);
  });

  it('reports every missing prefixed glob per member, including drift on the second member', () => {
    const parentGlobs = ['bizapps-x', 'bizapps-x/packages/*', 'MJ', 'MJ/packages/*'];
    const drift = FindWorkspaceGlobDrift(parentGlobs, [
      { Name: 'bizapps-x', WorkspaceGlobs: ['packages/*'] },
      { Name: 'MJ', WorkspaceGlobs: ['packages/*', 'packages/AI/*', 'packages/OpenApp/*'] },
    ]);
    expect(drift).toEqual([
      {
        Member: 'MJ',
        Missing: ['MJ/packages/AI/*', 'MJ/packages/OpenApp/*'],
        MissingNegations: [],
        BlockingNegations: [],
      },
    ]);
  });

  it('detects a stale parent negation that excludes a member package even when expected positive globs exist', () => {
    const parentGlobs = ['MJ', 'MJ/packages/*', 'MJ/packages/AI/*', '!MJ/packages/AI/**'];
    const drift = FindWorkspaceGlobDrift(parentGlobs, [
      {
        Name: 'MJ',
        WorkspaceGlobs: ['packages/*', 'packages/AI/*'],
        Packages: [{ RelPath: 'packages/Core' }, { RelPath: 'packages/AI/foo' }],
      },
    ]);
    expect(drift).toEqual([
      {
        Member: 'MJ',
        Missing: ['MJ/packages/AI/foo'],
        MissingNegations: [],
        BlockingNegations: ['!MJ/packages/AI/**'],
      },
    ]);
  });

  it('detects a stale parent negation shadowing an expected positive glob even without concrete packages', () => {
    const parentGlobs = ['MJ', 'MJ/packages/*', 'MJ/packages/AI/*', '!MJ/packages/AI/**'];
    const drift = FindWorkspaceGlobDrift(parentGlobs, [
      { Name: 'MJ', WorkspaceGlobs: ['packages/*', 'packages/AI/*'] },
    ]);
    expect(drift).toEqual([
      {
        Member: 'MJ',
        Missing: ['MJ/packages/AI/*'],
        MissingNegations: [],
        BlockingNegations: ['!MJ/packages/AI/**'],
      },
    ]);
  });

  it('allows equivalent broader positive globs, ./ prefixes, trailing slashes, and parent-wide negations', () => {
    const parentGlobs = ['MJ', './MJ/packages/**/', '!**/dist/**'];
    const drift = FindWorkspaceGlobDrift(parentGlobs, [
      {
        Name: 'MJ',
        WorkspaceGlobs: ['packages/*', 'packages/AI/*', 'packages/WorkQueue/*', '!**/dist/**'],
        Packages: [{ RelPath: 'packages/Core' }, { RelPath: 'packages/AI/foo' }],
      },
    ]);
    expect(drift).toEqual([]);
  });

  it('reports a missing member negation', () => {
    const parentGlobs = ['MJ', 'MJ/packages/*'];
    const drift = FindWorkspaceGlobDrift(parentGlobs, [
      { Name: 'MJ', WorkspaceGlobs: ['packages/*', '!**/dist/**'] },
    ]);
    expect(drift).toEqual([
      {
        Member: 'MJ',
        Missing: [],
        MissingNegations: ['!MJ/**/dist/**'],
        BlockingNegations: [],
      },
    ]);
  });
});

/** A report literal the render tests mutate per-case. */
function baseReport(): DoctorReport {
  return {
    ParentDir: '/the/parent',
    DirSource: 'flag',
    Census: { StorePresent: true, Packages: [{ Package: 'rxjs', Versions: ['7.8.1'] }], UnparsedEntryCount: 0 },
    Checks: [
      { Name: 'workspace files', Severity: 'pass', Detail: 'all 4 generated files present' },
      { Name: 'install', Severity: 'warn', Detail: 'missing pnpm-lock.yaml — run `pnpm install`' },
      { Name: 'pnpm version', Severity: 'skip', Detail: 'no pnpm pin at the parent' },
    ],
  };
}

describe('RenderDoctor', () => {
  it('prints one tagged line per check, with the check name and detail', () => {
    const out = RenderDoctor(baseReport());
    expect(out).toContain('[PASS] workspace files: all 4 generated files present');
    expect(out).toContain('[WARN] install:');
    expect(out).toContain('[SKIP] pnpm version:');
  });

  it('heads the report with the parent and how --dir was resolved', () => {
    const out = RenderDoctor(baseReport());
    expect(out).toContain('Workspace doctor: /the/parent');
    expect(out).toContain('resolved from: --dir flag');
  });

  it('summarises the counts and says there were no failures', () => {
    const out = RenderDoctor(baseReport());
    expect(out).toContain('1 passed, 1 warned, 0 failed, 1 skipped');
    expect(out).toContain('no failures');
  });

  it('tags a failure and states that doctor exits non-zero', () => {
    const report = baseReport();
    report.Checks.push({ Name: 'one-copy census', Severity: 'fail', Detail: 'rxjs (6.6.7, 7.8.1)' });
    const out = RenderDoctor(report);
    expect(out).toContain('[FAIL] one-copy census: rxjs (6.6.7, 7.8.1)');
    expect(out).toContain('1 failed');
    expect(out).toContain('doctor exits non-zero');
  });
});

describe('SINGLETON_PACKAGES', () => {
  it('covers the packages whose second copy is a second runtime', () => {
    expect(SINGLETON_PACKAGES).toEqual([
      '@angular/core',
      '@angular/common',
      '@angular/compiler',
      'rxjs',
      'zone.js',
      '@memberjunction/core',
      '@memberjunction/global',
    ]);
  });
});
