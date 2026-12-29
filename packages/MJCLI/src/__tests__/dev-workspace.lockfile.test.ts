/**
 * Tests for committed-lockfile reading and override-pin derivation
 * (src/lib/dev-workspace/lockfile.ts). Joining N repos discards N committed
 * lockfiles — 945 packages re-floated in the field (#3795) — so the generator
 * pins the parent to what the members' lockfiles already resolved: pure file
 * derivation, no network, every skip carried to output.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  CompareResolvedVersions,
  DeriveLockfilePins,
  IsResolvedVersion,
  MajorOf,
  ParseNpmLockfile,
  ParsePnpmLockfile,
  ReadMemberLockfile,
  SatisfiesSemverRange,
} from '../lib/dev-workspace/lockfile.js';
import type { MemberLockfile } from '../lib/dev-workspace/types.js';
import { CreateFixtureParent, RemoveFixture } from './dev-workspace-fixture.js';

let parent: string | null = null;

afterEach(() => {
  if (parent !== null) RemoveFixture(parent);
  parent = null;
});

/** A minimal pnpm-lock.yaml v9 with one root and one nested importer. */
const PNPM_LOCK = [
  "lockfileVersion: '9.0'",
  '',
  'importers:',
  '',
  '  .:',
  '    dependencies:',
  '      chalk:',
  '        specifier: ^5.3.0',
  '        version: 5.6.2',
  '    devDependencies:',
  "      '@types/node':",
  '        specifier: 24.10.11',
  '        version: 24.10.11',
  '  packages/CLI:',
  '    dependencies:',
  "      '@oclif/core':",
  '        specifier: ^4.0.0',
  '        version: 4.5.4(zod@3.24.1)',
  "      '@memberjunction/core':",
  '        specifier: workspace:*',
  '        version: link:../MJCore',
  '      fstream:',
  '        specifier: npm:tar-fs@^3.0.4',
  '        version: tar-fs@3.1.1',
  '',
  'packages:',
  '',
  "  '@types/node@24.10.11':",
  '    resolution: {integrity: sha512-aaa}',
  '',
  "  '@types/express@4.17.25':",
  '    resolution: {integrity: sha512-bbb}',
  '',
  '  chalk@5.6.2:',
  '    resolution: {integrity: sha512-ccc}',
  '',
] .join('\n');

describe('ParsePnpmLockfile', () => {
  it('reads the resolved version of every direct importer dependency, peer-suffix stripped', () => {
    const lock = ParsePnpmLockfile(PNPM_LOCK) as MemberLockfile;
    expect(lock.Kind).toBe('pnpm');
    // each entry carries the importer that declares it (#4129) — `.` for the repo root
    expect(lock.Direct).toEqual([
      { Name: 'chalk', Version: '5.6.2', Importer: '.' },
      { Name: '@types/node', Version: '24.10.11', Importer: '.' },
      { Name: '@oclif/core', Version: '4.5.4', Importer: 'packages/CLI' },
    ]);
  });

  it('skips workspace links and npm-alias resolutions WITH reasons — never silently', () => {
    const lock = ParsePnpmLockfile(PNPM_LOCK) as MemberLockfile;
    expect(lock.Skipped).toHaveLength(2);
    expect(lock.Skipped[0]).toMatchObject({ Name: '@memberjunction/core', Reason: 'workspace-internal link' });
    expect(lock.Skipped[1].Name).toBe('fstream');
    expect(lock.Skipped[1].Reason).toContain('non-semver');
  });

  it('collects every @types/* at ANY depth, with snapshot-derived dependents for parentage', () => {
    const lock = ParsePnpmLockfile(PNPM_LOCK) as MemberLockfile;
    expect(lock.Types).toEqual([
      { Name: '@types/node', Version: '24.10.11', Dependents: [] },
      { Name: '@types/express', Version: '4.17.25', Dependents: [] },
    ]);
  });

  it('derives @types parentage from the snapshots section (family shadow-copy detection)', () => {
    const withSnapshots = [
      "lockfileVersion: '9.0'",
      '',
      'packages:',
      '',
      "  '@types/express@5.1.1':",
      '    resolution: {integrity: sha512-x}',
      '',
      'snapshots:',
      '',
      "  '@memberjunction/server@6.1.0(graphql@16.14.2)':",
      '    dependencies:',
      "      '@types/express': 5.1.1",
      '',
      '  chalk@5.6.2: {}',
      '',
    ].join('\n');
    const lock = ParsePnpmLockfile(withSnapshots) as MemberLockfile;
    expect(lock.Types).toEqual([{ Name: '@types/express', Version: '5.1.1', Dependents: ['@memberjunction/server'] }]);
  });

  it('collects EVERY resolved name@version at any depth (per-major pinning reads these)', () => {
    const lock = ParsePnpmLockfile(PNPM_LOCK) as MemberLockfile;
    expect(lock.Resolutions).toEqual([
      { Name: '@types/node', Version: '24.10.11' },
      { Name: '@types/express', Version: '4.17.25' },
      { Name: 'chalk', Version: '5.6.2' },
    ]);
  });

  it('returns an UNSUPPORTED marker for pnpm lockfileVersion < 9 — never a silent zero', () => {
    const legacy = ParsePnpmLockfile("lockfileVersion: 5.4\n\nimporters:\n\n  .:\n    dependencies:\n      axios: 1.6.8\n");
    expect(legacy).toEqual({ Kind: 'unsupported', File: 'pnpm-lock.yaml', Version: '5.4' });
    expect(ParsePnpmLockfile('importers:\n')).toEqual({ Kind: 'unsupported', File: 'pnpm-lock.yaml', Version: 'unknown' });
  });
});

/** A minimal npm package-lock.json v3 with a root and one workspace importer. */
const NPM_LOCK = JSON.stringify({
  name: 'app',
  lockfileVersion: 3,
  packages: {
    '': { dependencies: { express: '^4.18.0', linked: '^1.0.0' }, devDependencies: { typescript: '5.4.5' } },
    'packages/core': { dependencies: { lodash: '^4.17.21' } },
    'node_modules/express': { version: '4.19.2' },
    'node_modules/typescript': { version: '5.4.5' },
    'node_modules/lodash': { version: '4.17.21' },
    'packages/core/node_modules/lodash': { version: '4.17.20' },
    'node_modules/@types/express': { version: '4.17.25' },
    'node_modules/foo/node_modules/@types/qs': { version: '6.9.15' },
    'node_modules/linked': { link: true, resolved: 'packages/core' },
  },
});

describe('ParseNpmLockfile', () => {
  it('resolves each importer direct dep via the nearest-node_modules walk', () => {
    const lock = ParseNpmLockfile(NPM_LOCK) as MemberLockfile;
    expect(lock.Kind).toBe('npm');
    // npm's root importer key is '' — recorded as '.' so both lockfile kinds name the root alike
    expect(lock.Direct).toContainEqual({ Name: 'express', Version: '4.19.2', Importer: '.' });
    expect(lock.Direct).toContainEqual({ Name: 'typescript', Version: '5.4.5', Importer: '.' });
    // packages/core sees ITS nested lodash, not the hoisted one
    expect(lock.Direct).toContainEqual({ Name: 'lodash', Version: '4.17.20', Importer: 'packages/core' });
  });

  it('skips linked workspace entries with a reason, and collects @types (with nesting parentage) + all resolutions', () => {
    const lock = ParseNpmLockfile(NPM_LOCK) as MemberLockfile;
    expect(lock.Skipped).toContainEqual({ Name: 'linked', Version: 'link', Reason: 'workspace-internal link' });
    // hoisted top-level @types: parentage unknown -> []; nested under foo: parent derived from the key path
    expect(lock.Types).toContainEqual({ Name: '@types/express', Version: '4.17.25', Dependents: [] });
    expect(lock.Types).toContainEqual({ Name: '@types/qs', Version: '6.9.15', Dependents: ['foo'] });
    // BOTH committed lodash versions are visible to the key-scoping pass (workspace-nested carries Importer)
    expect(lock.Resolutions).toContainEqual({ Name: 'lodash', Version: '4.17.21' });
    expect(lock.Resolutions).toContainEqual({ Name: 'lodash', Version: '4.17.20', Importer: 'packages/core' });
  });

  it('returns an UNSUPPORTED marker for lockfileVersion 1 — never a silent zero', () => {
    const v1 = JSON.stringify({ name: 'app', lockfileVersion: 1, dependencies: { express: { version: '4.19.2' } } });
    expect(ParseNpmLockfile(v1)).toEqual({ Kind: 'unsupported', File: 'package-lock.json', Version: '1' });
  });

  it('skips git/url specifiers and git resolutions from pinning, with reasons', () => {
    const gitLock = JSON.stringify({
      lockfileVersion: 3,
      packages: {
        '': { dependencies: { 'git-dep': 'github:user/repo#abc', 'url-dep': 'https://example.com/x.tgz', plain: '^1.0.0' } },
        'node_modules/git-dep': { version: '1.2.3', resolved: 'git+https://github.com/user/repo.git#abc' },
        'node_modules/url-dep': { version: '2.0.0', resolved: 'https://example.com/x.tgz' },
        'node_modules/plain': { version: '1.0.5', resolved: 'https://registry.npmjs.org/plain/-/plain-1.0.5.tgz' },
      },
    });
    const lock = ParseNpmLockfile(gitLock) as MemberLockfile;
    expect(lock.Direct).toEqual([{ Name: 'plain', Version: '1.0.5', Importer: '.' }]);
    expect(lock.Skipped).toContainEqual({ Name: 'git-dep', Version: 'github:user/repo#abc', Reason: 'git/url specifier' });
    expect(lock.Skipped).toContainEqual({ Name: 'url-dep', Version: 'https://example.com/x.tgz', Reason: 'git/url specifier' });
    // the git-resolved entry is also excluded from the at-depth resolutions
    expect(lock.Resolutions).not.toContainEqual({ Name: 'git-dep', Version: '1.2.3' });
  });
});

describe('ReadMemberLockfile', () => {
  it('reads pnpm-lock.yaml when present, package-lock.json otherwise, null when neither', () => {
    parent = CreateFixtureParent({
      'with-pnpm': { RootPackageJson: { name: 'a' }, PnpmLock: PNPM_LOCK },
      'with-npm': { RootPackageJson: { name: 'b' }, NpmLock: NPM_LOCK },
      bare: { RootPackageJson: { name: 'c' } },
    });
    expect(ReadMemberLockfile(`${parent}/with-pnpm`)?.Kind).toBe('pnpm');
    expect(ReadMemberLockfile(`${parent}/with-npm`)?.Kind).toBe('npm');
    expect(ReadMemberLockfile(`${parent}/bare`)).toBeNull();
  });

  it('throws (never swallows) on an unparseable package-lock.json, naming the file', () => {
    parent = CreateFixtureParent({ broken: { RootPackageJson: { name: 'x' }, NpmLock: '{not json' } });
    expect(() => ReadMemberLockfile(`${parent}/broken`)).toThrow(/Unparseable package-lock\.json.*broken/);
  });
});

describe('CompareResolvedVersions / helpers', () => {
  it('orders by numeric triple, then release over prerelease, then prerelease tag', () => {
    expect(CompareResolvedVersions('4.19.2', '4.18.9')).toBeGreaterThan(0);
    expect(CompareResolvedVersions('2.0.0', '2.0.0-rc.3')).toBeGreaterThan(0);
    expect(CompareResolvedVersions('2.0.0-beta.3', '2.0.0-rc.3')).toBeLessThan(0);
    expect(CompareResolvedVersions('1.2.3', '1.2.3')).toBe(0);
  });

  it('throws on non-semver input rather than deciding on garbage', () => {
    expect(() => CompareResolvedVersions('workspace:*', '1.0.0')).toThrow(/concrete versions/);
    expect(() => MajorOf('link:../x')).toThrow(/concrete semver/);
    expect(IsResolvedVersion('2.0.0-beta.3')).toBe(true);
    expect(IsResolvedVersion('tar-fs@3.1.1')).toBe(false);
  });
});

/** Shorthand lockfile literal for derivation tests. */
function lock(
  direct: Array<[string, string]>,
  types: Array<[string, string]> = [],
  resolutions: Array<[string, string]> = []
): MemberLockfile {
  return {
    Kind: 'pnpm',
    Direct: direct.map(([Name, Version]) => ({ Name, Version })),
    Types: types.map(([Name, Version]) => ({ Name, Version })),
    Resolutions: resolutions.map(([Name, Version]) => ({ Name, Version })),
    Skipped: [],
  };
}

describe('DeriveLockfilePins', () => {
  // Review probe10: ^resolved let 6 of 7 field-measured breaks through — a caret
  // pin of ^7.29.7 does not stop the @babel 7.29.7 -> 7.29.8 PATCH bump that
  // broke type compat. Pins are EXACT.
  it('pins EXACT versions — plain key when a single committed major exists', () => {
    const { Pins } = DeriveLockfilePins(
      [{ Repo: 'MJ', Lockfile: lock([['@babel/core', '7.29.7'], ['type-graphql', '2.0.0-beta.3']]) }],
      new Set()
    );
    expect(Pins['@babel/core']).toBe('7.29.7');
    expect(Pins['type-graphql']).toBe('2.0.0-beta.3'); // prerelease stays exact too
  });

  // Round-3 authority rule: only DIRECT declarations vote. At-depth majors get no
  // selector (transitives float within their declared ranges, as the member's own
  // CI allows) — but their existence still forces the SELECTOR key shape, so the
  // direct pin can never drag a chalk@2 transitive consumer cross-major (probe4).
  it('pins only directly-declared majors, scoped when other majors exist at depth', () => {
    const { Pins } = DeriveLockfilePins(
      [
        {
          Repo: 'MJ',
          Lockfile: lock(
            [['chalk', '5.6.2']], // the only DIRECT declaration
            [],
            [['chalk', '5.6.2'], ['chalk', '4.1.2'], ['chalk', '2.4.2']] // transitive majors at depth
          ),
        },
      ],
      new Set()
    );
    expect(Pins['chalk@^5']).toBe('5.6.2'); // scoped, because majors 2/4 exist at depth
    expect(Pins['chalk@^4']).toBeUndefined(); // depth-only majors are NOT pinned
    expect(Pins['chalk@^2']).toBeUndefined();
    expect(Pins.chalk).toBeUndefined(); // a plain key would force the depth consumers cross-major
  });

  // The round-2 defect this rule fixes: a newer same-major version committed only
  // AT DEPTH in another member (a graph built against registry family copies —
  // impossible in the generated workspace) must not outvote a direct declaration.
  it('an at-depth resolution in another member is not authority against a direct declaration', () => {
    const { Pins, Conflicts } = DeriveLockfilePins(
      [
        { Repo: 'MJ', Lockfile: lock([['@cerebras/cerebras_cloud_sdk', '1.64.1']]) },
        { Repo: 'bizapps-accounting', Lockfile: lock([], [], [['@cerebras/cerebras_cloud_sdk', '1.91.0']]) },
      ],
      new Set()
    );
    // same major everywhere -> plain key; the direct declaration's version wins outright
    expect(Pins['@cerebras/cerebras_cloud_sdk']).toBe('1.64.1');
    expect(Conflicts).toEqual([]); // the at-depth 1.91.0 never voted, so there is nothing to report
  });

  // #4129: an app shell the workspace drops by design (apps/*) must not decide the workspace's pins.
  // In the field its newer auth wrapper won while MJ's older inner SDK kept its pin — a pair no
  // lockfile ever resolved, and the Explorer build failed.
  it('counts votes only from importers the workspace includes when IncludedImporters is given', () => {
    const appShellLock: MemberLockfile = {
      Kind: 'npm',
      Direct: [
        { Name: '@azure/msal-browser', Version: '5.20.0', Importer: 'apps/MJExplorer' },
        { Name: 'zod', Version: '3.24.1', Importer: 'packages/core' },
      ],
      Types: [],
      Resolutions: [],
      Skipped: [],
    };
    const members = [
      { Repo: 'MJ', Lockfile: { ...lock([]), Direct: [{ Name: '@azure/msal-browser', Version: '5.17.0', Importer: 'packages/Angular/Explorer/auth-services' }] } },
      { Repo: 'bizapps-x', Lockfile: appShellLock, IncludedImporters: new Set(['.', 'packages/core']) },
    ];
    const { Pins, Conflicts } = DeriveLockfilePins(members, new Set());
    expect(Pins['@azure/msal-browser']).toBe('5.17.0'); // the excluded apps/MJExplorer 5.20.0 never voted
    expect(Conflicts).toEqual([]);
    expect(Pins.zod).toBe('3.24.1'); // an included importer still votes
    // without the set (the pre-#4129 behaviour) every importer votes and the shell wins
    const unscoped = DeriveLockfilePins([members[0], { Repo: 'bizapps-x', Lockfile: appShellLock }], new Set());
    expect(unscoped.Pins['@azure/msal-browser']).toBe('5.20.0');
  });

  it('excludes @types parented ONLY by family registry copies; keeps @types with any non-family dependent', () => {
    const family = new Set(['@memberjunction/server']);
    const { Pins } = DeriveLockfilePins(
      [
        { Repo: 'MJ', Lockfile: lock([], [['@types/express-serve-static-core', '4.19.8']]) },
        {
          Repo: 'bizapps-x',
          Lockfile: {
            Kind: 'pnpm',
            Direct: [],
            Types: [
              // exists ONLY beneath a registry copy of a family package — not authority
              { Name: '@types/express-serve-static-core', Version: '4.19.9', Dependents: ['@memberjunction/server'] },
              // has a non-family dependent — legitimate
              { Name: '@types/qs', Version: '6.9.15', Dependents: ['@memberjunction/server', 'express'] },
            ],
            Resolutions: [],
            Skipped: [],
          },
        },
      ],
      family
    );
    expect(Pins['@types/express-serve-static-core']).toBe('4.19.8'); // the shadow-copy 4.19.9 never voted
    expect(Pins['@types/qs']).toBe('6.9.15');
  });

  it('same-major disagreement: highest committed EXACT wins, conflict reported', () => {
    const { Pins, Conflicts } = DeriveLockfilePins(
      [
        { Repo: 'MJ', Lockfile: lock([['express', '4.19.2']]) },
        { Repo: 'bizapps-x', Lockfile: lock([['express', '4.18.9']]) },
      ],
      new Set()
    );
    expect(Pins.express).toBe('4.19.2');
    expect(Conflicts).toHaveLength(1);
    expect(Conflicts[0].Winner).toEqual({ Repo: 'MJ', Version: '4.19.2' });
    expect(Conflicts[0].Losers).toEqual([{ Repo: 'bizapps-x', Version: '4.18.9' }]);
  });

  // The old rule left cross-major names unpinned; per-major selectors make the
  // conflict representable — pin BOTH majors (the field's @types/express 4/5 case).
  it('cross-member cross-major: each major pinned via its own selector', () => {
    const { Pins, Conflicts } = DeriveLockfilePins(
      [
        { Repo: 'MJ', Lockfile: lock([], [['@types/express', '5.1.1']]) },
        { Repo: 'bizapps-x', Lockfile: lock([], [['@types/express', '4.17.25']]) },
      ],
      new Set()
    );
    expect(Pins['@types/express@^5']).toBe('5.1.1');
    expect(Pins['@types/express@^4']).toBe('4.17.25');
    expect(Pins['@types/express']).toBeUndefined();
    expect(Conflicts).toEqual([]); // different majors are not a conflict — both are pinned
  });

  it('excludes family (member-provided) names — workspace:* overrides cover those', () => {
    const { Pins, ExcludedFamilyNames } = DeriveLockfilePins(
      [{ Repo: 'bizapps-x', Lockfile: lock([['@memberjunction/core', '6.1.0'], ['axios', '1.13.6']]) }],
      new Set(['@memberjunction/core'])
    );
    expect(Pins['@memberjunction/core']).toBeUndefined();
    expect(Pins.axios).toBe('1.13.6');
    expect(ExcludedFamilyNames).toEqual(['@memberjunction/core']);
  });

  it('collapses a duplicate @types WITHIN one lockfile to the highest, reported (the @types/mssql disease)', () => {
    const { Pins, Conflicts } = DeriveLockfilePins(
      [{ Repo: 'BCSaaS', Lockfile: lock([], [['@types/mssql', '9.1.8'], ['@types/mssql', '9.1.11']]) }],
      new Set()
    );
    expect(Pins['@types/mssql']).toBe('9.1.11');
    expect(Conflicts).toHaveLength(1);
    expect(Conflicts[0].Losers).toEqual([{ Repo: 'BCSaaS', Version: '9.1.8' }]);
  });

  // Audit invariant: derived pins are ALWAYS exact concrete versions — any
  // caret/tilde in the final overrides must come from member-HOISTED values,
  // never from this derivation.
  it('every derived pin value is an exact concrete version — never a range', () => {
    const { Pins } = DeriveLockfilePins(
      [
        { Repo: 'MJ', Lockfile: lock([['a', '1.2.3'], ['b', '2.0.0-rc.1']], [['@types/c', '3.4.5']], [['a', '1.2.3'], ['a', '2.0.0']]) },
        { Repo: 'x', Lockfile: lock([['a', '2.0.0'], ['b', '2.0.0-rc.2']]) },
      ],
      new Set()
    );
    expect(Object.keys(Pins).length).toBeGreaterThan(0);
    for (const [key, value] of Object.entries(Pins)) {
      expect(IsResolvedVersion(value), `${key} -> ${value}`).toBe(true);
    }
  });

  // PG-BUG-05: MJ's own lockfile directly declares `@graphql-tools/utils` at 11.0.0 while
  // `@graphql-tools/merge@9.2.8` in the SAME lockfile resolved `@graphql-tools/utils@11.2.2`
  // (requiring `isDangerousObjectKey`). Pinning 11.0.0 globally downgrades 11.2.2 and crashes
  // MJAPI boot with ESM SyntaxError. Same-member same-major resolutions must lift the pin.
  it('lifts a voting member pin to the highest same-major resolution inside that same member lockfile (PG-BUG-05)', () => {
    const { Pins } = DeriveLockfilePins(
      [
        {
          Repo: 'MJ',
          Lockfile: lock(
            [['@graphql-tools/utils', '11.0.0']],
            [],
            [
              ['@graphql-tools/utils', '11.0.0'],
              ['@graphql-tools/utils', '11.2.2'],
            ]
          ),
        },
      ],
      new Set(['@memberjunction/server'])
    );
    expect(Pins['@graphql-tools/utils']).toBe('11.2.2');
  });

  it('does not let a family-shadow-copy same-major resolution lift a voting member pin (PG-BUG-05 guard)', () => {
    const family = new Set(['@memberjunction/server']);
    const { Pins } = DeriveLockfilePins(
      [
        {
          Repo: 'MJ',
          Lockfile: {
            Kind: 'pnpm',
            Direct: [{ Name: '@graphql-tools/utils', Version: '11.0.0', Importer: 'packages/MJServer' }],
            Types: [],
            Resolutions: [
              { Name: '@graphql-tools/utils', Version: '11.0.0', Dependents: [] },
              { Name: '@graphql-tools/utils', Version: '11.2.2', Dependents: ['@memberjunction/server'] },
            ],
            Skipped: [],
          },
        },
      ],
      family
    );
    expect(Pins['@graphql-tools/utils']).toBe('11.0.0');
  });

  // H3: 0.x minor bumps are breaking in semver (^0.8.11 does NOT satisfy 0.9.10, and ^0.0.1 does NOT satisfy 0.0.2).
  it('never lifts 0.x across minor lines (0.8.11 stays scoped @^0.8 instead of lifting to 0.9.10) (H3)', () => {
    const { Pins } = DeriveLockfilePins(
      [
        {
          Repo: 'MJ',
          Lockfile: lock(
            [
              ['@xmldom/xmldom', '0.8.11'],
              ['tiny-zero', '0.0.1'],
            ],
            [],
            [
              ['@xmldom/xmldom', '0.8.10'],
              ['@xmldom/xmldom', '0.8.11'],
              ['@xmldom/xmldom', '0.9.10'],
              ['tiny-zero', '0.0.1'],
              ['tiny-zero', '0.0.2'],
            ]
          ),
        },
      ],
      new Set()
    );
    expect(Pins['@xmldom/xmldom@^0.8']).toBe('0.8.11');
    expect(Pins['@xmldom/xmldom@^0.9']).toBeUndefined();
    expect(Pins['@xmldom/xmldom']).toBeUndefined();
    expect(Pins['tiny-zero@0.0.1']).toBe('0.0.1');
    expect(Pins['tiny-zero']).toBeUndefined();
  });

  // M7: pnpm reachability prunes excluded importers, family-rooted transitive subgraphs, and parses aliases + quoted versions.
  it('prunes excluded-importer and transitive family shadow subgraphs in pnpm snapshots (M7)', () => {
    const pnpmLock = [
      "lockfileVersion: '9.0'",
      '',
      'importers:',
      '',
      '  packages/core:',
      '    dependencies:',
      '      lib-a:',
      '        specifier: ^1.0.0',
      '        version: 1.0.0',
      "      '@memberjunction/server':",
      '        specifier: ^6.0.0',
      '        version: 6.1.0',
      '      aliased-b:',
      '        specifier: npm:lib-b@^2.0.0',
      '        version: lib-b@2.0.0',
      '  apps/MJExplorer:',
      '    dependencies:',
      '      lib-a:',
      '        specifier: ^1.0.0',
      '        version: 1.9.0',
      '',
      'packages:',
      '',
      '  lib-a@1.0.0:',
      '    resolution: {integrity: sha512-a}',
      '  lib-a@1.5.0:',
      '    resolution: {integrity: sha512-b}',
      '  lib-a@1.9.0:',
      '    resolution: {integrity: sha512-c}',
      '  lib-b@2.0.0:',
      '    resolution: {integrity: sha512-d}',
      '  lib-b@2.1.0:',
      '    resolution: {integrity: sha512-e}',
      '  helper@1.0.0:',
      '    resolution: {integrity: sha512-f}',
      "  '@memberjunction/server@6.1.0':",
      '    resolution: {integrity: sha512-g}',
      '',
      'snapshots:',
      '',
      '  lib-a@1.0.0: {}',
      '  lib-a@1.5.0: {}',
      '  lib-a@1.9.0: {}',
      '  lib-b@2.0.0:',
      '    dependencies:',
      "      'lib-b-next': 'lib-b@2.1.0'",
      '  lib-b@2.1.0: {}',
      '  helper@1.0.0:',
      '    dependencies:',
      "      lib-a: '1.5.0'",
      "  '@memberjunction/server@6.1.0':",
      '    dependencies:',
      '      helper: 1.0.0',
      '',
    ].join('\n');

    const parsed = ParsePnpmLockfile(pnpmLock) as MemberLockfile;
    const { Pins } = DeriveLockfilePins(
      [
        {
          Repo: 'open-app',
          Lockfile: parsed,
          IncludedImporters: new Set(['packages/core']),
        },
      ],
      new Set(['@memberjunction/server'])
    );
    // 1.9.0 is only reachable from excluded apps/MJExplorer; 1.5.0 is only reachable beneath family @memberjunction/server -> helper!
    expect(Pins['lib-a']).toBe('1.0.0');
  });

  // M8: npm package-lock.json tracks Ancestors & Importer across nested node_modules paths.
  it('excludes npm resolutions nested beneath family packages or excluded workspace importers (M8)', () => {
    const npmLock = JSON.stringify({
      name: 'open-app',
      lockfileVersion: 3,
      packages: {
        '': { dependencies: { '@graphql-tools/utils': '^11.0.0' } },
        'apps/MJExplorer': { dependencies: { '@graphql-tools/utils': '^11.0.0' } },
        'node_modules/@graphql-tools/utils': { version: '11.0.0' },
        'node_modules/@memberjunction/server': { version: '6.1.0' },
        'node_modules/@memberjunction/server/node_modules/helper': { version: '1.0.0' },
        'node_modules/@memberjunction/server/node_modules/helper/node_modules/@graphql-tools/utils': { version: '11.2.2' },
        'apps/MJExplorer/node_modules/@graphql-tools/utils': { version: '11.3.0' },
      },
    });
    const parsed = ParseNpmLockfile(npmLock) as MemberLockfile;
    const nestedFamily = parsed.Resolutions.find((r) => r.Version === '11.2.2');
    expect(nestedFamily?.Ancestors).toEqual(['@memberjunction/server', 'helper']);
    const nestedApp = parsed.Resolutions.find((r) => r.Version === '11.3.0');
    expect(nestedApp?.Importer).toBe('apps/MJExplorer');

    const { Pins } = DeriveLockfilePins(
      [
        {
          Repo: 'open-app',
          Lockfile: parsed,
          IncludedImporters: new Set(['.']),
        },
      ],
      new Set(['@memberjunction/server'])
    );
    // Neither family-descendant 11.2.2 nor excluded-importer 11.3.0 may lift 11.0.0
    expect(Pins['@graphql-tools/utils']).toBe('11.0.0');
  });

  it('compares prerelease numeric identifiers numerically (1.0.0-beta.10 > 1.0.0-beta.2) and isolates pnpm peer variants and npm hoisted excluded-importer deps', () => {
    expect(CompareResolvedVersions('1.0.0-beta.10', '1.0.0-beta.2')).toBeGreaterThan(0);

    // pnpm peer variants: excluded importer `bad` pulls helper@1.0.0(x@1.9.0) -> x@1.9.0;
    // included importer `ok` pulls helper@1.0.0(x@1.0.0) -> x@1.0.0. Must NOT bleed across peer variants.
    const peerPnpm = [
      "lockfileVersion: '9.0'",
      'importers:',
      '  ok:',
      '    dependencies:',
      '      x:',
      '        specifier: 1.0.0',
      '        version: 1.0.0',
      '      helper:',
      '        specifier: 1.0.0',
      '        version: 1.0.0(x@1.0.0)',
      '  bad:',
      '    dependencies:',
      '      helper:',
      '        specifier: 1.0.0',
      '        version: 1.0.0(x@1.9.0)',
      'packages:',
      '  x@1.0.0:',
      '    resolution: {}',
      '  x@1.9.0:',
      '    resolution: {}',
      '  helper@1.0.0:',
      '    resolution: {}',
      'snapshots:',
      '  helper@1.0.0(x@1.0.0):',
      '    dependencies:',
      '      x: 1.0.0',
      '  helper@1.0.0(x@1.9.0):',
      '    dependencies:',
      '      x: 1.9.0',
      '  x@1.0.0: {}',
      '  x@1.9.0: {}',
    ].join('\n');
    const parsedPeer = ParsePnpmLockfile(peerPnpm) as MemberLockfile;
    const peerPins = DeriveLockfilePins(
      [{ Repo: 'app', Lockfile: parsedPeer, IncludedImporters: new Set(['ok']) }],
      new Set(),
    ).Pins;
    expect(peerPins['x']).toBe('1.0.0');

    // npm: excluded importer `bad` uses hoisted `node_modules/x@1.9.0` while included `ok` uses `ok/node_modules/x@1.0.0`
    const npmHoisted = JSON.stringify({
      lockfileVersion: 3,
      packages: {
        ok: { dependencies: { x: '^1' } },
        'ok/node_modules/x': { version: '1.0.0' },
        bad: { dependencies: { x: '^1' } },
        'node_modules/x': { version: '1.9.0' },
      },
    });
    const parsedNpm = ParseNpmLockfile(npmHoisted) as MemberLockfile;
    const npmPins = DeriveLockfilePins(
      [{ Repo: 'app', Lockfile: parsedNpm, IncludedImporters: new Set(['ok']) }],
      new Set(),
    ).Pins;
    expect(npmPins['x']).toBe('1.0.0');
  });

  it('follows npm installed peerDependencies through nearest-ancestor resolution and compares large SemVer prereleases strictly (Astra Round 2 M17/L1)', () => {
    // L1: strict SemVer 2.0.0 validation and arbitrary-precision numeric comparison
    expect(IsResolvedVersion('1.0.0-01')).toBe(false);
    expect(IsResolvedVersion('01.0.0')).toBe(false);
    expect(IsResolvedVersion('1.0.0-0a')).toBe(true);
    expect(CompareResolvedVersions('1.0.0-9007199254740993', '1.0.0-9007199254740992')).toBeGreaterThan(0);

    // M17: npm peerDependencies reachability lifts included consumer's required peer x@1.2.0
    const npmPeer = JSON.stringify({
      lockfileVersion: 3,
      packages: {
        '': { dependencies: { x: '^1.0.0', parent: '^1.0.0' } },
        'node_modules/x': { version: '1.0.0' },
        'node_modules/parent': { version: '1.0.0', dependencies: { plug: '^1.0.0' } },
        'node_modules/parent/node_modules/plug': {
          version: '1.0.0',
          peerDependencies: { x: '^1.2.0', 'missing-opt-peer': '^1.0.0' },
        },
        'node_modules/parent/node_modules/x': { version: '1.2.0', peer: true },
      },
    });
    const parsedNpm = ParseNpmLockfile(npmPeer) as MemberLockfile;
    const npmPins = DeriveLockfilePins(
      [{ Repo: 'app', Lockfile: parsedNpm, IncludedImporters: new Set(['.']) }],
      new Set(),
    ).Pins;
    expect(npmPins['x']).toBe('1.2.0');
  });

  it('retains exact/peer constraints instead of lifting incompatible versions and preserves 0.x patch/peer selectors (Astra Round 3 M29/M30/L2)', () => {
    const otelAndGraphqlYaml = [
      "lockfileVersion: '9.0'",
      'importers:',
      '  packages/Health:',
      '    dependencies:',
      "      '@opentelemetry/api':",
      '        specifier: 1.9.0',
      '        version: 1.9.0',
      "      '@opentelemetry/core':",
      '        specifier: ^1.30.1',
      '        version: 1.30.1',
      '      vitest:',
      '        specifier: ^4.0.0',
      '        version: 4.0.0',
      '  packages/API:',
      '    dependencies:',
      "      '@graphql-tools/utils':",
      '        specifier: ^11.0.0',
      '        version: 11.0.0',
      "      '@graphql-tools/merge':",
      '        specifier: ^9.0.0',
      '        version: 9.0.0',
      'packages:',
      "  '@opentelemetry/api@1.9.0':",
      '    resolution: {integrity: sha512-a}',
      "  '@opentelemetry/api@1.10.0':",
      '    resolution: {integrity: sha512-b}',
      "  '@opentelemetry/core@1.30.1':",
      '    resolution: {integrity: sha512-c}',
      '    peerDependencies:',
      "      '@opentelemetry/api': '>=1.0.0 <1.10.0'",
      "  'vitest@4.0.0':",
      '    resolution: {integrity: sha512-d}',
      "  '@graphql-tools/utils@11.0.0':",
      '    resolution: {integrity: sha512-e}',
      "  '@graphql-tools/utils@11.2.2':",
      '    resolution: {integrity: sha512-f}',
      "  '@graphql-tools/merge@9.0.0':",
      '    resolution: {integrity: sha512-g}',
      'snapshots:',
      "  '@opentelemetry/api@1.9.0': {}",
      "  '@opentelemetry/api@1.10.0': {}",
      "  '@opentelemetry/core@1.30.1': {}",
      "  'vitest@4.0.0':",
      '    optionalDependencies:',
      "      '@opentelemetry/api': 1.10.0",
      "  '@graphql-tools/utils@11.0.0': {}",
      "  '@graphql-tools/utils@11.2.2': {}",
      "  '@graphql-tools/merge@9.0.0':",
      '    dependencies:',
      "      '@graphql-tools/utils': 11.2.2",
    ].join('\n');

    const parsed = ParsePnpmLockfile(otelAndGraphqlYaml) as MemberLockfile;
    const { Pins } = DeriveLockfilePins(
      [{ Repo: 'MJ', Lockfile: parsed, IncludedImporters: new Set(['packages/Health', 'packages/API']) }],
      new Set(),
    );

    // @graphql-tools/utils satisfies ^11.0.0 -> still lifts cleanly to 11.2.2
    expect(Pins['@graphql-tools/utils']).toBe('11.2.2');
    // @opentelemetry/api MUST NOT blindly override Health(1.9.0) & core(<1.10.0) to 1.10.0
    expect(Pins['@opentelemetry/api']).toBeUndefined();
    expect(Pins['@opentelemetry/api@>=1.0.0 <=1.9.0']).toBe('1.9.0');
    expect(Pins['@opentelemetry/api@>=1.10.0 <2.0.0']).toBe('1.10.0');
  });

  // Astra Round 4 M32: standard npm semver prerelease eligibility across the comparator set.
  it('enforces npm semver prerelease eligibility across the full comparator set (Astra Round 4 M32)', () => {
    // Prerelease on a different [major,minor,patch] tuple MUST be rejected even inside caret range
    expect(SatisfiesSemverRange('1.0.1-beta.3', '^1.0.0-beta.1')).toBe(false);
    expect(SatisfiesSemverRange('1.0.0-beta.3', '^1.0.0-beta.1')).toBe(true);
    expect(SatisfiesSemverRange('1.0.0', '^1.0.0-beta.1')).toBe(true);
    expect(SatisfiesSemverRange('1.0.1', '^1.0.0-beta.1')).toBe(true);

    // Prerelease matching ANY comparator's tuple with prerelease tag in the SAME comparator set MUST be accepted
    expect(SatisfiesSemverRange('1.3.0-beta.3', '>=1.3.0-beta.1 <2.0.0')).toBe(true);
    expect(SatisfiesSemverRange('1.3.1-beta.3', '>=1.3.0-beta.1 <2.0.0')).toBe(false);
    expect(SatisfiesSemverRange('2.0.0-alpha.1', '>=1.3.0-beta.1 <2.0.0')).toBe(false);
    expect(SatisfiesSemverRange('2.0.0-alpha.1', '<2.0.0')).toBe(false);
    expect(SatisfiesSemverRange('2.0.0-alpha.2', '>=2.0.0-alpha.1 <2.0.0')).toBe(true);
    expect(SatisfiesSemverRange('2.0.0-alpha.2', '>=2.0.0-alpha.1 ^1.0.0')).toBe(false);

    // Wildcards and empty ranges never match prereleases
    expect(SatisfiesSemverRange('1.0.0-alpha.1', '*')).toBe(false);
    expect(SatisfiesSemverRange('1.0.0-alpha.1', '')).toBe(false);
    expect(SatisfiesSemverRange('1.0.0', '*')).toBe(true);

    // Hyphen ranges and large BigInt prerelease identifiers
    expect(SatisfiesSemverRange('1.2.3-alpha.1', '1.2.3-alpha.1 - 1.2.5')).toBe(true);
    expect(SatisfiesSemverRange('1.2.4-alpha.1', '1.2.3-alpha.1 - 1.2.5')).toBe(false);
    expect(SatisfiesSemverRange('1.2.5-alpha.1', '1.2.3 - 1.2.5-alpha.2')).toBe(true);
    expect(SatisfiesSemverRange('1.0.0-9007199254740993', '>=1.0.0-9007199254740992 <2.0.0')).toBe(true);
    expect(SatisfiesSemverRange('1.0.0-9007199254740991', '>=1.0.0-9007199254740992 <2.0.0')).toBe(false);
    // Strict SemVer rejects invalid leading-zero prerelease without throwing
    expect(SatisfiesSemverRange('1.0.0', '>=1.0.0-01')).toBe(false);

    // End-to-end in DeriveLockfilePins:
    // 1) `^1.0.0-beta.1` MUST NOT lift from 1.0.0-beta.1 to 1.0.1-beta.3
    // 2) `>=1.3.0-beta.1 <2.0.0` MUST lift from 1.3.0-beta.1 to 1.3.0-beta.3
    const preYaml = [
      "lockfileVersion: '9.0'",
      'importers:',
      '  .:',
      '    dependencies:',
      '      pre-caret:',
      '        specifier: ^1.0.0-beta.1',
      '        version: 1.0.0-beta.1',
      '      pre-range:',
      '        specifier: ">=1.3.0-beta.1 <2.0.0"',
      '        version: 1.3.0-beta.1',
      '      other:',
      '        specifier: ^1.0.0',
      '        version: 1.0.0',
      'packages:',
      '  pre-caret@1.0.0-beta.1:',
      '    resolution: {integrity: sha512-a}',
      '  pre-caret@1.0.1-beta.3:',
      '    resolution: {integrity: sha512-b}',
      '  pre-range@1.3.0-beta.1:',
      '    resolution: {integrity: sha512-c}',
      '  pre-range@1.3.0-beta.3:',
      '    resolution: {integrity: sha512-d}',
      '  other@1.0.0:',
      '    resolution: {integrity: sha512-e}',
      'snapshots:',
      '  pre-caret@1.0.0-beta.1: {}',
      '  pre-caret@1.0.1-beta.3: {}',
      '  pre-range@1.3.0-beta.1: {}',
      '  pre-range@1.3.0-beta.3: {}',
      '  other@1.0.0:',
      '    dependencies:',
      '      pre-caret: 1.0.1-beta.3',
      '      pre-range: 1.3.0-beta.3',
    ].join('\n');
    const parsed = ParsePnpmLockfile(preYaml) as MemberLockfile;
    const { Pins } = DeriveLockfilePins([{ Repo: 'MJ', Lockfile: parsed, IncludedImporters: new Set(['.']) }], new Set());
    expect(Pins['pre-caret']).toBeUndefined();
    expect(Pins['pre-caret@>=1.0.0-beta.1 <=1.0.0-beta.1']).toBe('1.0.0-beta.1');
    expect(Pins['pre-caret@>=1.0.1-beta.3 <2.0.0']).toBe('1.0.1-beta.3');
    expect(Pins['pre-range']).toBe('1.3.0-beta.3');
  });

  // Astra Round 4 M33: direct exact 1.0.0 + blocked transitive 1.1.0 & 1.2.0 must NOT emit a
  // higher-range override forcing an exact 1.1.0 consumer to 1.2.0.
  it('does not collapse incompatible blocked transitive resolutions into a higher-range override (Astra Round 4 M33)', () => {
    // 1) npm lockfile where consumer-a declares EXACT 1.1.0 and consumer-b declares ^1.2.0
    const npmIncompatible = JSON.stringify({
      lockfileVersion: 3,
      packages: {
        '': { dependencies: { foo: '1.0.0', 'consumer-a': '1.0.0', 'consumer-b': '1.0.0' } },
        'node_modules/foo': { version: '1.0.0' },
        'node_modules/consumer-a': { version: '1.0.0', dependencies: { foo: '1.1.0' } },
        'node_modules/consumer-a/node_modules/foo': { version: '1.1.0' },
        'node_modules/consumer-b': { version: '1.0.0', dependencies: { foo: '^1.2.0' } },
        'node_modules/consumer-b/node_modules/foo': { version: '1.2.0' },
      },
    });
    const parsedIncompat = ParseNpmLockfile(npmIncompatible) as MemberLockfile;
    const incompatPins = DeriveLockfilePins([{ Repo: 'app', Lockfile: parsedIncompat, IncludedImporters: new Set(['.']) }], new Set()).Pins;
    expect(incompatPins['foo']).toBeUndefined();
    expect(incompatPins['foo@>=1.0.0 <=1.0.0']).toBe('1.0.0');
    expect(incompatPins['foo@>=1.1.0 <2.0.0']).toBeUndefined();

    // 2) pnpm lockfile where transitive declared ranges are unavailable for 1.1.0 vs 1.2.0
    const pnpmMultiBlocked = [
      "lockfileVersion: '9.0'",
      'importers:',
      '  .:',
      '    dependencies:',
      '      foo:',
      '        specifier: 1.0.0',
      '        version: 1.0.0',
      '      consumer-a:',
      '        specifier: 1.0.0',
      '        version: 1.0.0',
      '      consumer-b:',
      '        specifier: 1.0.0',
      '        version: 1.0.0',
      'packages:',
      '  foo@1.0.0:',
      '    resolution: {}',
      '  foo@1.1.0:',
      '    resolution: {}',
      '  foo@1.2.0:',
      '    resolution: {}',
      '  consumer-a@1.0.0:',
      '    resolution: {}',
      '  consumer-b@1.0.0:',
      '    resolution: {}',
      'snapshots:',
      '  foo@1.0.0: {}',
      '  foo@1.1.0: {}',
      '  foo@1.2.0: {}',
      '  consumer-a@1.0.0:',
      '    dependencies:',
      '      foo: 1.1.0',
      '  consumer-b@1.0.0:',
      '    dependencies:',
      '      foo: 1.2.0',
    ].join('\n');
    const parsedPnpm = ParsePnpmLockfile(pnpmMultiBlocked) as MemberLockfile;
    const pnpmPins = DeriveLockfilePins([{ Repo: 'app', Lockfile: parsedPnpm, IncludedImporters: new Set(['.']) }], new Set()).Pins;
    expect(pnpmPins['foo']).toBeUndefined();
    expect(pnpmPins['foo@>=1.0.0 <=1.0.0']).toBe('1.0.0');
    expect(pnpmPins['foo@>=1.1.0 <2.0.0']).toBeUndefined();

    // 3) npm lockfile where ALL blocked consumers declare compatible ranges (^1.1.0 and ^1.2.0):
    // 1.2.0 provably satisfies every blocked consumer, so the higher-range override IS safe.
    const npmCompatible = JSON.stringify({
      lockfileVersion: 3,
      packages: {
        '': { dependencies: { foo: '1.0.0', 'consumer-a': '1.0.0', 'consumer-b': '1.0.0' } },
        'node_modules/foo': { version: '1.0.0' },
        'node_modules/consumer-a': { version: '1.0.0', dependencies: { foo: '^1.1.0' } },
        'node_modules/consumer-a/node_modules/foo': { version: '1.1.0' },
        'node_modules/consumer-b': { version: '1.0.0', dependencies: { foo: '^1.2.0' } },
        'node_modules/consumer-b/node_modules/foo': { version: '1.2.0' },
      },
    });
    const parsedCompat = ParseNpmLockfile(npmCompatible) as MemberLockfile;
    const compatPins = DeriveLockfilePins([{ Repo: 'app', Lockfile: parsedCompat, IncludedImporters: new Set(['.']) }], new Set()).Pins;
    expect(compatPins['foo']).toBeUndefined();
    expect(compatPins['foo@>=1.0.0 <=1.0.0']).toBe('1.0.0');
    expect(compatPins['foo@>=1.1.0 <2.0.0']).toBe('1.2.0');

    // 4) npm lockfile with caret direct (^1.0.0 -> 1.0.0) and exact transitives 1.2.0 listed before 1.1.0:
    // must NOT jump over exact 1.1.0 to emit a global 1.2.0 override.
    const npmReverseOrder = JSON.stringify({
      lockfileVersion: 3,
      packages: {
        '': { dependencies: { foo: '^1.0.0', 'consumer-b': '1.0.0', 'consumer-a': '1.0.0' } },
        'node_modules/foo': { version: '1.0.0' },
        'node_modules/consumer-b': { version: '1.0.0', dependencies: { foo: '1.2.0' } },
        'node_modules/consumer-b/node_modules/foo': { version: '1.2.0' },
        'node_modules/consumer-a': { version: '1.0.0', dependencies: { foo: '1.1.0' } },
        'node_modules/consumer-a/node_modules/foo': { version: '1.1.0' },
      },
    });
    const parsedReverse = ParseNpmLockfile(npmReverseOrder) as MemberLockfile;
    const reversePins = DeriveLockfilePins([{ Repo: 'app', Lockfile: parsedReverse, IncludedImporters: new Set(['.']) }], new Set()).Pins;
    expect(reversePins['foo']).toBeUndefined();
    expect(reversePins['foo@>=1.0.0 <=1.1.0']).toBe('1.1.0');
    expect(reversePins['foo@>=1.2.0 <2.0.0']).toBe('1.2.0');
  });

  // Round 5 Med #13: lower split selector must end at `<=${winner}` (not `<${splitAt}`) so a consumer
  // requiring a minimum above the pinned version (e.g. `@opentelemetry/core` requiring `^1.29.0` when
  // `packages/Health` pins `1.28.0` and higher transitives are `1.39.0`/`1.44.0`) never matches the
  // lower override and gets pulled below its declared minimum.
  it('caps lower split selector at <=winner so higher-minimum consumers are never pulled down (Round 5 Med #13)', () => {
    const otelSemconvYaml = [
      "lockfileVersion: '9.0'",
      'importers:',
      '  packages/Health:',
      '    dependencies:',
      "      '@opentelemetry/semantic-conventions':",
      '        specifier: 1.28.0',
      '        version: 1.28.0',
      "      '@opentelemetry/core':",
      '        specifier: ^2.0.0',
      '        version: 2.0.0',
      "      '@google-cloud/pubsub':",
      '        specifier: ^5.0.0',
      '        version: 5.0.0',
      'packages:',
      "  '@opentelemetry/semantic-conventions@1.28.0':",
      '    resolution: {}',
      "  '@opentelemetry/semantic-conventions@1.39.0':",
      '    resolution: {}',
      "  '@opentelemetry/semantic-conventions@1.44.0':",
      '    resolution: {}',
      "  '@opentelemetry/core@2.0.0':",
      '    resolution: {}',
      "  '@google-cloud/pubsub@5.0.0':",
      '    resolution: {}',
      'snapshots:',
      "  '@opentelemetry/semantic-conventions@1.28.0': {}",
      "  '@opentelemetry/semantic-conventions@1.39.0': {}",
      "  '@opentelemetry/semantic-conventions@1.44.0': {}",
      "  '@opentelemetry/core@2.0.0':",
      '    dependencies:',
      "      '@opentelemetry/semantic-conventions': 1.44.0",
      "  '@google-cloud/pubsub@5.0.0':",
      '    dependencies:',
      "      '@opentelemetry/semantic-conventions': 1.39.0",
    ].join('\n');

    const parsed = ParsePnpmLockfile(otelSemconvYaml) as MemberLockfile;
    const { Pins } = DeriveLockfilePins(
      [{ Repo: 'MJ', Lockfile: parsed, IncludedImporters: new Set(['packages/Health']) }],
      new Set(),
    );
    expect(Pins['@opentelemetry/semantic-conventions']).toBeUndefined();
    expect(Pins['@opentelemetry/semantic-conventions@>=1.0.0 <1.39.0']).toBeUndefined();
    expect(Pins['@opentelemetry/semantic-conventions@>=1.0.0 <=1.28.0']).toBe('1.28.0');
    // Verify a ^1.29.0 consumer never intersects the lower selector while 1.28.0 does
    expect(SatisfiesSemverRange('1.28.0', '>=1.0.0 <=1.28.0')).toBe(true);
    expect(SatisfiesSemverRange('1.29.0', '>=1.0.0 <=1.28.0')).toBe(false);

    // Also verify npm lockfile mirroring `@opentelemetry/core` declaring `^1.29.0` with a single higher resolution `1.37.0`
    const npmSemconv = JSON.stringify({
      lockfileVersion: 3,
      packages: {
        '': { dependencies: { '@opentelemetry/semantic-conventions': '1.28.0', '@opentelemetry/core': '^2.0.0' } },
        'node_modules/@opentelemetry/semantic-conventions': { version: '1.28.0' },
        'node_modules/@opentelemetry/core': {
          version: '2.0.0',
          dependencies: { '@opentelemetry/semantic-conventions': '^1.29.0' },
        },
        'node_modules/@opentelemetry/core/node_modules/@opentelemetry/semantic-conventions': { version: '1.37.0' },
      },
    });
    const parsedNpm = ParseNpmLockfile(npmSemconv) as MemberLockfile;
    const npmPins = DeriveLockfilePins([{ Repo: 'MJ', Lockfile: parsedNpm, IncludedImporters: new Set(['.']) }], new Set()).Pins;
    expect(npmPins['@opentelemetry/semantic-conventions@>=1.0.0 <=1.28.0']).toBe('1.28.0');
    expect(npmPins['@opentelemetry/semantic-conventions@>=1.37.0 <2.0.0']).toBe('1.37.0');
    expect(npmPins['@opentelemetry/semantic-conventions@>=1.0.0 <1.37.0']).toBeUndefined();
  });

  // Round 5 Low #19: when a higher direct pin would exceed a lower consumer's declared upper bound
  // (e.g. `~1.2.0`, `<1.5.0`, or exact `4.11.1`), emit scoped selector(s) instead of lifting that
  // consumer past its upper bound.
  it('emits scoped selectors instead of lifting a consumer past its declared upper bound (Round 5 Low #19)', () => {
    // 1) Direct ^1.5.0 (1.5.0) alongside transitive consumer declaring ~1.2.0 (1.2.3):
    //    must NOT emit unscoped `foo: 1.5.0` which would force the ~1.2.0 consumer past 1.3.0.
    const npmLowerBounded = JSON.stringify({
      lockfileVersion: 3,
      packages: {
        '': { dependencies: { foo: '^1.5.0', 'old-consumer': '^1.0.0' } },
        'node_modules/foo': { version: '1.5.0' },
        'node_modules/old-consumer': { version: '1.0.0', dependencies: { foo: '~1.2.0' } },
        'node_modules/old-consumer/node_modules/foo': { version: '1.2.3' },
      },
    });
    const lowerBoundedPins = DeriveLockfilePins(
      [{ Repo: 'app', Lockfile: ParseNpmLockfile(npmLowerBounded) as MemberLockfile, IncludedImporters: new Set(['.']) }],
      new Set(),
    ).Pins;
    expect(lowerBoundedPins['foo']).toBeUndefined();
    expect(lowerBoundedPins['foo@^1']).toBeUndefined();
    expect(lowerBoundedPins['foo@>=1.5.0 <2.0.0']).toBe('1.5.0');

    // 2) Round 6 High #1: directly declared versions across repos MUST unify into ONE pin with
    //    the conflict reported (NEVER install two @angular/core or two type-graphql runtimes
    //    side-by-side), even when `@angular/common@21.1.3` declares an exact peer `@angular/core: 21.1.3`.
    const mjAngularLock = [
      "lockfileVersion: '9.0'",
      'importers:',
      '  packages/Angular/Explorer/core:',
      '    dependencies:',
      "      '@angular/core':",
      '        specifier: ^21.2.22',
      '        version: 21.2.22',
      "      '@angular/common':",
      '        specifier: ^21.2.22',
      '        version: 21.2.22(@angular/core@21.2.22)',
      'packages:',
      "  '@angular/core@21.2.22':",
      '    resolution: {}',
      "  '@angular/common@21.2.22':",
      '    resolution: {}',
      '    peerDependencies:',
      "      '@angular/core': 21.2.22",
      'snapshots:',
      "  '@angular/core@21.2.22': {}",
      "  '@angular/common@21.2.22(@angular/core@21.2.22)':",
      '    dependencies:',
      "      '@angular/core': 21.2.22",
    ].join('\n');
    const bizappsAngularLock = [
      "lockfileVersion: '9.0'",
      'importers:',
      '  packages/bizapps-ui:',
      '    dependencies:',
      "      '@angular/core':",
      '        specifier: ^21.1.3',
      '        version: 21.1.3',
      "      '@angular/common':",
      '        specifier: ^21.1.3',
      '        version: 21.1.3(@angular/core@21.1.3)',
      'packages:',
      "  '@angular/core@21.1.3':",
      '    resolution: {}',
      "  '@angular/common@21.1.3':",
      '    resolution: {}',
      '    peerDependencies:',
      "      '@angular/core': 21.1.3",
      'snapshots:',
      "  '@angular/core@21.1.3': {}",
      "  '@angular/common@21.1.3(@angular/core@21.1.3)':",
      '    dependencies:',
      "      '@angular/core': 21.1.3",
    ].join('\n');
    const angularResult = DeriveLockfilePins(
      [
        { Repo: 'MJ', Lockfile: ParsePnpmLockfile(mjAngularLock) as MemberLockfile, IncludedImporters: new Set(['packages/Angular/Explorer/core']) },
        { Repo: 'bizapps-common', Lockfile: ParsePnpmLockfile(bizappsAngularLock) as MemberLockfile, IncludedImporters: new Set(['packages/bizapps-ui']) },
      ],
      new Set(),
    );
    const angularCorePinKeys = Object.keys(angularResult.Pins).filter((k) => k === '@angular/core' || k.startsWith('@angular/core@'));
    expect(angularCorePinKeys).toEqual(['@angular/core']);
    expect(angularResult.Pins['@angular/core']).toBe('21.2.22');
    const angularConflict = angularResult.Conflicts.find((c) => c.Package === '@angular/core');
    expect(angularConflict).toBeDefined();
    expect(angularConflict?.Winner).toEqual({ Repo: 'MJ', Version: '21.2.22' });
    expect(angularConflict?.Losers).toEqual([{ Repo: 'bizapps-common', Version: '21.1.3' }]);

    // Also verify prerelease direct versions across two repos (e.g. `type-graphql` beta.3 vs beta.6)
    // converge to ONE pin with conflict reported so GraphQL schema metadata is never split.
    const tgRepoA = JSON.stringify({
      lockfileVersion: 3,
      packages: {
        '': { dependencies: { 'type-graphql': '2.0.0-beta.3' } },
        'node_modules/type-graphql': { version: '2.0.0-beta.3' },
      },
    });
    const tgRepoB = JSON.stringify({
      lockfileVersion: 3,
      packages: {
        '': { dependencies: { 'type-graphql': '2.0.0-beta.6' } },
        'node_modules/type-graphql': { version: '2.0.0-beta.6' },
      },
    });
    const tgResult = DeriveLockfilePins(
      [
        { Repo: 'AppA', Lockfile: ParseNpmLockfile(tgRepoA) as MemberLockfile, IncludedImporters: new Set(['.']) },
        { Repo: 'MJ', Lockfile: ParseNpmLockfile(tgRepoB) as MemberLockfile, IncludedImporters: new Set(['.']) },
      ],
      new Set(),
    );
    const tgPinKeys = Object.keys(tgResult.Pins).filter((k) => k === 'type-graphql' || k.startsWith('type-graphql@'));
    expect(tgPinKeys).toEqual(['type-graphql']);
    expect(tgResult.Pins['type-graphql']).toBe('2.0.0-beta.6');
    expect(tgResult.Conflicts.some((c) => c.Package === 'type-graphql' && c.Winner.Version === '2.0.0-beta.6')).toBe(true);

    // 3) Direct ^1.5.0 (1.5.0) alongside a reachable pnpm peer range `<1.5.0` resolved at 1.2.0:
    //    must scope the 1.5.0 override so the `<1.5.0` peer consumer is not lifted past its upper bound.
    const pnpmPeerUpperBound = [
      "lockfileVersion: '9.0'",
      'importers:',
      '  packages/app:',
      '    dependencies:',
      '      foo:',
      '        specifier: ^1.5.0',
      '        version: 1.5.0',
      '      plugin:',
      '        specifier: ^1.0.0',
      '        version: 1.0.0(foo@1.2.0)',
      'packages:',
      '  foo@1.2.0:',
      '    resolution: {}',
      '  foo@1.5.0:',
      '    resolution: {}',
      '  plugin@1.0.0:',
      '    resolution: {}',
      '    peerDependencies:',
      "      foo: '<1.5.0'",
      'snapshots:',
      '  foo@1.2.0: {}',
      '  foo@1.5.0: {}',
      '  plugin@1.0.0(foo@1.2.0):',
      '    dependencies:',
      '      foo: 1.2.0',
    ].join('\n');
    const peerUpperPins = DeriveLockfilePins(
      [{ Repo: 'MJ', Lockfile: ParsePnpmLockfile(pnpmPeerUpperBound) as MemberLockfile, IncludedImporters: new Set(['packages/app']) }],
      new Set(),
    ).Pins;
    expect(peerUpperPins['foo']).toBeUndefined();
    expect(peerUpperPins['foo@>=1.5.0 <2.0.0']).toBe('1.5.0');

    // 4) Cross-member intermediate upper bound: Member A directly declares ^1.0.0 (1.0.0) with a
    //    higher same-member transitive 1.5.0, while Member B transitively depends on ~1.2.0 (1.2.0).
    //    Must NOT lift Member A's pin to unscoped 1.5.0 past Member B's ~1.2.0 upper bound.
    const memberALock = JSON.stringify({
      lockfileVersion: 3,
      packages: {
        '': { dependencies: { foo: '^1.0.0', newer: '^1.0.0' } },
        'node_modules/foo': { version: '1.0.0' },
        'node_modules/newer': { version: '1.0.0', dependencies: { foo: '^1.5.0' } },
        'node_modules/newer/node_modules/foo': { version: '1.5.0' },
      },
    });
    const memberBLock = JSON.stringify({
      lockfileVersion: 3,
      packages: {
        '': { dependencies: { legacy: '^1.0.0' } },
        'node_modules/legacy': { version: '1.0.0', dependencies: { foo: '~1.2.0' } },
        'node_modules/legacy/node_modules/foo': { version: '1.2.0' },
      },
    });
    const crossMemberPins = DeriveLockfilePins(
      [
        { Repo: 'A', Lockfile: ParseNpmLockfile(memberALock) as MemberLockfile, IncludedImporters: new Set(['.']) },
        { Repo: 'B', Lockfile: ParseNpmLockfile(memberBLock) as MemberLockfile, IncludedImporters: new Set(['.']) },
      ],
      new Set(),
    ).Pins;
    expect(crossMemberPins['foo']).toBeUndefined();
    expect(crossMemberPins['foo@>=1.0.0 <=1.0.0']).toBe('1.0.0');
    expect(crossMemberPins['foo@>=1.5.0 <2.0.0']).toBe('1.5.0');
  });
});
