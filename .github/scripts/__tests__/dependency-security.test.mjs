import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    GOVERNED_PACKAGES,
    MAX_EXCEPTION_DAYS,
    InputError,
    applyExceptions,
    buildAuditReport,
    diffLockfiles,
    fixVersionFor,
    groupByPackage,
    hasReleaseAgeWait,
    isGoverned,
    judgeLockfileDiff,
    loadExceptions,
    parseAuditReport,
    parseNpmLockPackages,
    parsePnpmLockPackages,
    renderAuditMarkdown,
    renderDiffMarkdown,
    splitPackageKey,
    validateExceptions,
} from '../dependency-security.mjs';
import { readWorkflow } from './lib/workflow.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = resolve(HERE, '..', 'dependency-security.mjs');
const REPO_ROOT = resolve(HERE, '..', '..', '..');
const TODAY = '2026-11-30';

// ─── fixtures ────────────────────────────────────────────────────────────────────────────────

function pnpmAdvisory(overrides = {}) {
    return {
        id: 1001,
        github_advisory_id: 'GHSA-8hc4-vh64-cxmj',
        url: 'https://github.com/advisories/GHSA-8hc4-vh64-cxmj',
        module_name: 'axios',
        severity: 'high',
        title: 'Server-Side Request Forgery in axios',
        vulnerable_versions: '>=1.3.2 <=1.7.3',
        patched_versions: '>=1.7.4',
        cves: ['CVE-2024-39338'],
        findings: [{ version: '1.6.5', paths: ['packages__MobileApp>axios'] }],
        ...overrides,
    };
}

function pnpmReport(advisories, totalDependencies = 3975) {
    const map = Object.fromEntries(advisories.map((a, i) => [String(i + 1), a]));
    return { actions: [], advisories: map, muted: [], metadata: { vulnerabilities: {}, totalDependencies } };
}

const NPM_REPORT = {
    auditReportVersion: 2,
    vulnerabilities: {
        '@angular/common': {
            name: '@angular/common',
            severity: 'high',
            isDirect: true,
            via: [
                {
                    source: 1123499,
                    name: '@angular/common',
                    dependency: '@angular/common',
                    title: 'DoS via OOM in Date Formatting',
                    url: 'https://github.com/advisories/GHSA-48r7-hpm6-gfxm',
                    severity: 'high',
                    range: '>=21.0.0-next.0 <21.2.17',
                },
            ],
            effects: [],
            nodes: ['node_modules/@angular/common'],
            fixAvailable: { name: '@angular/common', version: '21.2.26', isSemVerMajor: false },
        },
        '@angular/localize': {
            name: '@angular/localize',
            severity: 'low',
            isDirect: true,
            via: ['@babel/core'],
            effects: [],
            nodes: ['node_modules/@angular/localize'],
            fixAvailable: true,
        },
    },
    metadata: { vulnerabilities: {}, dependencies: { prod: 2328, dev: 727, total: 3301 } },
};

function exception(overrides = {}) {
    return {
        advisory: 'GHSA-8hc4-vh64-cxmj',
        package: 'axios',
        reason: 'Only the mobile app bundles this axios, and it never follows relative URLs.',
        owner: 'rkihm-BC',
        expires: '2027-01-31',
        ...overrides,
    };
}

const PNPM_LOCK_BASE = `lockfileVersion: '9.0'

settings:
  autoInstallPeers: true

importers:

  .:
    dependencies:
      axios:
        specifier: ^1.6.0
        version: 1.6.5

packages:

  '@memberjunction/global@6.2.1':
    resolution: {integrity: sha512-x}

  axios@1.6.5:
    resolution: {integrity: sha512-y}

  'left-pad@1.3.0':
    resolution: {integrity: sha512-z}

snapshots:

  axios@1.6.5(debug@4.3.4):
    dependencies:
      follow-redirects: 1.15.6
`;

// ─── audit parsing ───────────────────────────────────────────────────────────────────────────

describe('parseAuditReport', () => {
    it('reads a pnpm audit into one advisory per entry, with GitHub-spelled ids', () => {
        const parsed = parseAuditReport(pnpmReport([pnpmAdvisory({ github_advisory_id: 'GHSA-8HC4-VH64-CXMJ' })]));
        expect(parsed.format).toBe('pnpm');
        expect(parsed.dependencies).toBe(3975);
        expect(parsed.advisories).toHaveLength(1);
        expect(parsed.advisories[0]).toMatchObject({
            package: 'axios',
            severity: 'high',
            ghsa: 'GHSA-8hc4-vh64-cxmj',
            cves: ['CVE-2024-39338'],
            versions: ['1.6.5'],
            patchedRange: '>=1.7.4',
        });
    });

    it('reads an npm audit, counting only advisories that sit on the package itself', () => {
        const parsed = parseAuditReport(NPM_REPORT);
        expect(parsed.format).toBe('npm');
        expect(parsed.dependencies).toBe(2328);
        expect(parsed.advisories.map((a) => a.package)).toEqual(['@angular/common']);
        expect(parsed.advisories[0].fix).toBe('@angular/common@21.2.26');
        expect(parsed.advisories[0].ghsa).toBe('GHSA-48r7-hpm6-gfxm');
    });

    it('refuses an audit that did not run instead of reporting it clean', () => {
        expect(() => parseAuditReport({ error: { code: 'ENOTFOUND', summary: 'registry unreachable' } })).toThrow(InputError);
        expect(() => parseAuditReport({ error: { summary: 'registry unreachable' } })).toThrow(/did not run: registry unreachable/);
    });

    it('refuses output that is not an audit, and a scan that covered nothing', () => {
        expect(() => parseAuditReport(null)).toThrow(InputError);
        expect(() => parseAuditReport([])).toThrow(InputError);
        expect(() => parseAuditReport({ hello: 'world' })).toThrow(/neither/);
        expect(() => parseAuditReport(pnpmReport([], 0))).toThrow(/0 dependencies/);
        expect(() => parseAuditReport({ advisories: {}, metadata: {} })).toThrow(/no dependency count/);
    });

    it('accepts a clean scan that did cover dependencies', () => {
        expect(parseAuditReport(pnpmReport([])).advisories).toEqual([]);
    });

    it('treats an unknown severity as info rather than crashing the report', () => {
        const parsed = parseAuditReport(pnpmReport([pnpmAdvisory({ severity: 'unknown' })]));
        expect(parsed.advisories[0].severity).toBe('info');
    });
});

describe('groupByPackage', () => {
    it('folds many advisories into one row per package at the highest severity, worst first', () => {
        const parsed = parseAuditReport(
            pnpmReport([
                pnpmAdvisory(),
                pnpmAdvisory({ id: 1002, github_advisory_id: 'GHSA-jr5f-v2jv-69x6', severity: 'critical', patched_versions: '>=1.8.2', findings: [{ version: '1.7.0', paths: ['a>axios'] }] }),
                pnpmAdvisory({ id: 1003, module_name: 'tar', github_advisory_id: 'GHSA-83g3-92jg-28cx', severity: 'moderate', patched_versions: '>=7.5.8', findings: [] }),
            ]),
        );
        const rows = groupByPackage(parsed.advisories);
        expect(rows.map((r) => [r.package, r.severity])).toEqual([
            ['axios', 'critical'],
            ['tar', 'moderate'],
        ]);
        expect(rows[0].advisories).toHaveLength(2);
        expect(rows[0].versions).toEqual(['1.6.5', '1.7.0']);
        expect(rows[0].fixVersion).toBe('1.8.2');
    });

    it('marks governed packages, which move through their pinning model', () => {
        const rows = groupByPackage(parseAuditReport(NPM_REPORT).advisories);
        expect(rows[0].governed).toBe(true);
    });
});

describe('fixVersionFor', () => {
    it('picks the highest floor, which clears every advisory', () => {
        expect(fixVersionFor(['>=5.2.0', '>=6.2.4', '>=5.3.1'])).toBe('6.2.4');
        expect(fixVersionFor(['>=1.10.0', '>=1.9.3'])).toBe('1.10.0');
    });

    it('gives up rather than guess when a range is not a plain floor', () => {
        expect(fixVersionFor(['<1.0.0 || >=2.0.0'])).toBeNull();
        expect(fixVersionFor(['>=1.0.0', 'none'])).toBeNull();
        expect(fixVersionFor([])).toBeNull();
    });
});

// ─── exceptions ──────────────────────────────────────────────────────────────────────────────

describe('validateExceptions', () => {
    it('accepts a complete exception inside the window', () => {
        const { valid, problems } = validateExceptions([exception()], TODAY);
        expect(problems).toEqual([]);
        expect(valid).toHaveLength(1);
    });

    it('accepts a CVE id and lasts through its expiry day', () => {
        const { problems } = validateExceptions([exception({ advisory: 'CVE-2024-39338', expires: TODAY })], TODAY);
        expect(problems).toEqual([]);
    });

    it('rejects an expired exception, so the risk is decided again', () => {
        const { valid, problems } = validateExceptions([exception({ expires: '2026-11-29' })], TODAY);
        expect(valid).toEqual([]);
        expect(problems[0]).toMatch(/expired on 2026-11-29/);
    });

    it(`rejects an exception more than ${MAX_EXCEPTION_DAYS} days out`, () => {
        const { problems } = validateExceptions([exception({ expires: '2027-12-31' })], TODAY);
        expect(problems[0]).toMatch(/more than 180 days/);
    });

    it('names every missing field', () => {
        const { problems } = validateExceptions([{ advisory: 'nope', expires: 'soon' }], TODAY);
        expect(problems[0]).toMatch(/GHSA or CVE/);
        expect(problems[0]).toMatch(/"package"/);
        expect(problems[0]).toMatch(/"reason"/);
        expect(problems[0]).toMatch(/GitHub login/);
        expect(problems[0]).toMatch(/YYYY-MM-DD/);
    });

    it('rejects an impossible date and a repeated exception', () => {
        expect(validateExceptions([exception({ expires: '2026-13-45' })], TODAY).problems[0]).toMatch(/YYYY-MM-DD/);
        const repeated = validateExceptions([exception(), exception({ advisory: 'GHSA-8HC4-VH64-CXMJ' })], TODAY);
        expect(repeated.problems).toHaveLength(1);
        expect(repeated.problems[0]).toMatch(/repeats/);
    });
});

describe('applyExceptions', () => {
    const advisories = parseAuditReport(pnpmReport([pnpmAdvisory(), pnpmAdvisory({ id: 2, module_name: 'tar', github_advisory_id: 'GHSA-83g3-92jg-28cx', cves: [] })])).advisories;

    it('moves a matching advisory to accepted and reports exceptions that match nothing', () => {
        const stale = exception({ advisory: 'GHSA-xxxx-xxxx-xxxx', package: 'gone' });
        const result = applyExceptions(advisories, [exception(), stale]);
        expect(result.open.map((a) => a.package)).toEqual(['tar']);
        expect(result.accepted.map((a) => a.advisory.package)).toEqual(['axios']);
        expect(result.unused).toEqual([stale]);
    });

    it('matches by CVE as well as GHSA, but never across packages', () => {
        expect(applyExceptions(advisories, [exception({ advisory: 'CVE-2024-39338' })]).accepted).toHaveLength(1);
        expect(applyExceptions(advisories, [exception({ package: 'tar' })]).accepted).toHaveLength(0);
    });
});

describe('loadExceptions', () => {
    let dir;
    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), 'dep-sec-'));
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    it('treats a missing file as no exceptions, and says so', () => {
        const result = loadExceptions(join(dir, 'missing.json'));
        expect(result.exceptions).toEqual([]);
        expect(result.note).toMatch(/No exceptions file/);
    });

    it('refuses a file that is not JSON or has no exceptions array', () => {
        writeFileSync(join(dir, 'bad.json'), '{ nope');
        expect(() => loadExceptions(join(dir, 'bad.json'))).toThrow(InputError);
        writeFileSync(join(dir, 'shape.json'), '{"items": []}');
        expect(() => loadExceptions(join(dir, 'shape.json'))).toThrow(/"exceptions" array/);
    });
});

// ─── the report ──────────────────────────────────────────────────────────────────────────────

describe('buildAuditReport', () => {
    const audit = parseAuditReport(pnpmReport([pnpmAdvisory(), pnpmAdvisory({ id: 2, module_name: 'shell-quote', github_advisory_id: 'GHSA-w7jw-789q-3m8p', severity: 'critical', cves: [] })]));

    it('reports and passes by default, so an existing backlog does not turn every run red', () => {
        const report = buildAuditReport({ audit, exceptions: [], today: TODAY, failOn: 'none' });
        expect(report.failures).toEqual([]);
        expect(report.packages.map((p) => p.package)).toEqual(['shell-quote', 'axios']);
    });

    it('fails at the threshold, counting only advisories nobody accepted', () => {
        expect(buildAuditReport({ audit, exceptions: [], today: TODAY, failOn: 'high' }).failures[0]).toMatch(/2 open advisories at high or above, in 2 packages/);
        const accepted = buildAuditReport({ audit, exceptions: [exception()], today: TODAY, failOn: 'high' });
        expect(accepted.failures[0]).toMatch(/1 open advisories at high or above, in 1 packages/);
        expect(buildAuditReport({ audit, exceptions: [], today: TODAY, failOn: 'critical' }).failures).toHaveLength(1);
    });

    it('fails on an expired exception even with no threshold', () => {
        const report = buildAuditReport({ audit, exceptions: [exception({ expires: '2026-01-01' })], today: TODAY, failOn: 'none' });
        expect(report.failures[0]).toMatch(/expired/);
        expect(report.accepted).toEqual([]);
    });
});

describe('renderAuditMarkdown', () => {
    it('leads with the counts table and puts critical and high in the open', () => {
        const audit = parseAuditReport(pnpmReport([pnpmAdvisory({ title: 'a | b' }), pnpmAdvisory({ id: 2, module_name: 'minimist', severity: 'low', github_advisory_id: 'GHSA-vh95-rmgr-6w4m', cves: [], findings: [{ version: '1.2.0', paths: ['x|y>minimist'] }] })]));
        const md = renderAuditMarkdown(buildAuditReport({ audit, exceptions: [exception()], today: TODAY, failOn: 'none' }));
        expect(md).toMatch(/^## Dependency security report/);
        expect(md).toMatch(/\| low \| 1 \| 1 \|/);
        expect(md).toMatch(/<summary>Moderate and low \(1 packages\)<\/summary>/);
        expect(md).toMatch(/x\\\|y>minimist/);
        expect(md).toMatch(/\| GHSA-8hc4-vh64-cxmj \| `axios` \| @rkihm-BC \| 2027-01-31 \|/);
    });

    it('cuts long tables and points at the JSON report', () => {
        const many = Array.from({ length: 85 }, (_, i) => pnpmAdvisory({ id: i, module_name: `pkg-${String(i).padStart(3, '0')}`, cves: [] }));
        const md = renderAuditMarkdown(buildAuditReport({ audit: parseAuditReport(pnpmReport(many)), exceptions: [], today: TODAY, failOn: 'none' }));
        expect(md).toMatch(/…and 5 more packages in the JSON report/);
    });
});

// ─── lockfiles ───────────────────────────────────────────────────────────────────────────────

describe('splitPackageKey', () => {
    it('splits plain, scoped, peer-suffixed and v6 keys', () => {
        expect(splitPackageKey('axios@1.6.5')).toEqual({ name: 'axios', version: '1.6.5' });
        expect(splitPackageKey('@memberjunction/global@6.2.1')).toEqual({ name: '@memberjunction/global', version: '6.2.1' });
        expect(splitPackageKey('axios@1.6.5(debug@4.3.4)')).toEqual({ name: 'axios', version: '1.6.5' });
        expect(splitPackageKey('/@scope/x@2.0.0')).toEqual({ name: '@scope/x', version: '2.0.0' });
        expect(splitPackageKey('@scope-only')).toBeNull();
    });
});

describe('parsePnpmLockPackages', () => {
    it('reads the packages section only, quoted and unquoted keys alike', () => {
        const packages = parsePnpmLockPackages(PNPM_LOCK_BASE);
        expect([...packages.keys()].sort()).toEqual(['@memberjunction/global', 'axios', 'left-pad']);
        expect(packages.has('follow-redirects')).toBe(false);
    });

    it('refuses a file with no packages section', () => {
        expect(() => parsePnpmLockPackages('lockfileVersion: 9.0\n')).toThrow(InputError);
    });
});

describe('parseNpmLockPackages', () => {
    it('reads nested node_modules entries and skips workspace links', () => {
        const lock = JSON.stringify({
            lockfileVersion: 3,
            packages: {
                '': { name: 'root' },
                'node_modules/axios': { version: '1.6.5' },
                'node_modules/a/node_modules/axios': { version: '0.27.2' },
                'node_modules/my-workspace': { link: true, resolved: 'packages/x' },
                'packages/x': { version: '1.0.0' },
            },
        });
        const packages = parseNpmLockPackages(lock);
        expect([...packages.get('axios')].sort()).toEqual(['0.27.2', '1.6.5']);
        expect(packages.has('my-workspace')).toBe(false);
        expect(packages.size).toBe(1);
    });

    it('refuses a v1 lockfile and invalid JSON', () => {
        expect(() => parseNpmLockPackages(JSON.stringify({ lockfileVersion: 1, dependencies: {} }))).toThrow(/npm 7/);
        expect(() => parseNpmLockPackages('{')).toThrow(InputError);
    });
});

describe('diffLockfiles and judgeLockfileDiff', () => {
    const base = parsePnpmLockPackages(PNPM_LOCK_BASE);

    it('passes a refresh that only moves versions of known, ungoverned packages', () => {
        const head = parsePnpmLockPackages(PNPM_LOCK_BASE.replaceAll('axios@1.6.5', 'axios@1.7.4'));
        const diff = diffLockfiles(base, head);
        expect(diff).toMatchObject({ changed: 1, added: [], removed: [], governedChanged: [] });
        expect(judgeLockfileDiff(diff, { releaseAgeWait: true }).pass).toBe(true);
    });

    it('holds a refresh that moves a governed package', () => {
        const head = parsePnpmLockPackages(PNPM_LOCK_BASE.replace('@memberjunction/global@6.2.1', '@memberjunction/global@6.3.0'));
        const diff = diffLockfiles(base, head);
        expect(diff.governedChanged).toEqual([{ name: '@memberjunction/global', from: ['6.2.1'], to: ['6.3.0'] }]);
        const verdict = judgeLockfileDiff(diff, { releaseAgeWait: true });
        expect(verdict.pass).toBe(false);
        expect(verdict.reasons[0]).toMatch(/governed/);
    });

    it('holds a refresh that adds a package name, and treats a new governed name as governed', () => {
        const head = parsePnpmLockPackages(
            PNPM_LOCK_BASE.replace("  'left-pad@1.3.0':", "  flatmap-stream@0.1.1:\n    resolution: {integrity: sha512-q}\n\n  '@angular/core@21.2.22':\n    resolution: {integrity: sha512-r}\n\n  'left-pad@1.3.0':"),
        );
        const diff = diffLockfiles(base, head);
        expect(diff.added.map((a) => a.name)).toEqual(['@angular/core', 'flatmap-stream']);
        expect(diff.governedChanged.map((g) => g.name)).toEqual(['@angular/core']);
        expect(judgeLockfileDiff(diff, { releaseAgeWait: true }).reasons).toHaveLength(2);
    });

    it('holds any change in a repository with no release-age wait, but not an empty one', () => {
        const head = parsePnpmLockPackages(PNPM_LOCK_BASE.replaceAll('axios@1.6.5', 'axios@1.7.4'));
        expect(judgeLockfileDiff(diffLockfiles(base, head), { releaseAgeWait: false }).reasons[0]).toMatch(/no release-age wait/);
        expect(judgeLockfileDiff(diffLockfiles(base, base), { releaseAgeWait: false }).pass).toBe(true);
        expect(judgeLockfileDiff(diffLockfiles(base, head), {}).pass).toBe(true);
    });

    it('lets a reviewed PR pass and says it was overridden', () => {
        const head = parsePnpmLockPackages(PNPM_LOCK_BASE.replace('@memberjunction/global@6.2.1', '@memberjunction/global@6.3.0'));
        const verdict = judgeLockfileDiff(diffLockfiles(base, head), { allowReviewed: true });
        expect(verdict).toMatchObject({ pass: true, overridden: true });
        expect(renderDiffMarkdown('pnpm-lock.yaml', diffLockfiles(base, head), verdict)).toMatch(/Passed by review/);
    });

    it('reports removed names', () => {
        const head = parsePnpmLockPackages(PNPM_LOCK_BASE.replace("  'left-pad@1.3.0':\n    resolution: {integrity: sha512-z}\n", ''));
        expect(diffLockfiles(base, head).removed).toEqual([{ name: 'left-pad' }]);
    });
});

describe('hasReleaseAgeWait', () => {
    it('reads pnpm and npm settings, and ignores a zero or a bare exclude list', () => {
        expect(hasReleaseAgeWait('minimumReleaseAge: 4320\n', 'pnpm-workspace.yaml')).toBe(true);
        expect(hasReleaseAgeWait('minimumReleaseAge: 0\n', 'pnpm-workspace.yaml')).toBe(false);
        expect(hasReleaseAgeWait("minimumReleaseAgeExclude:\n  - '@x/*'\n", 'pnpm-workspace.yaml')).toBe(false);
        expect(hasReleaseAgeWait('min-release-age=3\n', '/repo/.npmrc')).toBe(true);
        expect(hasReleaseAgeWait('save-exact=true\n', '/repo/.npmrc')).toBe(false);
    });
});

describe('isGoverned', () => {
    it('matches scope prefixes and exact names only', () => {
        expect(isGoverned('@mj-biz-apps/common-entities')).toBe(true);
        expect(isGoverned('rxjs')).toBe(true);
        expect(isGoverned('rxjs-compat')).toBe(false);
        expect(isGoverned('@angular-eslint/builder')).toBe(false);
    });
});

// ─── the CLI ─────────────────────────────────────────────────────────────────────────────────

describe('the CLI', () => {
    let dir;
    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), 'dep-sec-cli-'));
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    function run(args) {
        return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
    }

    it('writes the report and exits 0 under the default threshold', () => {
        writeFileSync(join(dir, 'audit.json'), JSON.stringify(pnpmReport([pnpmAdvisory()])));
        const result = run(['audit', '--input', join(dir, 'audit.json'), '--markdown', join(dir, 'r.md'), '--json', join(dir, 'r.json'), '--today', TODAY]);
        expect(result.status).toBe(0);
        expect(readFileSync(join(dir, 'r.md'), 'utf8')).toMatch(/Dependency security report/);
        expect(JSON.parse(readFileSync(join(dir, 'r.json'), 'utf8')).packages[0].package).toBe('axios');
    });

    it('exits 1 at the threshold and 2 for an audit that did not run', () => {
        writeFileSync(join(dir, 'audit.json'), JSON.stringify(pnpmReport([pnpmAdvisory()])));
        expect(run(['audit', '--input', join(dir, 'audit.json'), '--fail-on', 'high', '--markdown', join(dir, 'r.md')]).status).toBe(1);
        writeFileSync(join(dir, 'broken.json'), 'ERR_PNPM_AUDIT_BAD_RESPONSE');
        const broken = run(['audit', '--input', join(dir, 'broken.json')]);
        expect(broken.status).toBe(2);
        expect(broken.stderr).toMatch(/not JSON/);
        expect(existsSync(join(dir, 'r2.md'))).toBe(false);
    });

    it('exits 2 for a missing input, an unknown threshold, and an unknown command', () => {
        expect(run(['audit', '--input', join(dir, 'nope.json')]).status).toBe(2);
        writeFileSync(join(dir, 'audit.json'), JSON.stringify(pnpmReport([])));
        expect(run(['audit', '--input', join(dir, 'audit.json'), '--fail-on', 'severe']).status).toBe(2);
        expect(run(['scan']).status).toBe(2);
        expect(run(['audit', '--input']).status).toBe(2);
    });

    it('gates a lockfile change, reading the release-age setting from the workspace file', () => {
        writeFileSync(join(dir, 'base.yaml'), PNPM_LOCK_BASE);
        writeFileSync(join(dir, 'head.yaml'), PNPM_LOCK_BASE.replaceAll('axios@1.6.5', 'axios@1.7.4'));
        writeFileSync(join(dir, 'pnpm-workspace.yaml'), 'minimumReleaseAge: 4320\n');
        const args = ['lockfile-diff', '--base', join(dir, 'base.yaml'), '--head', join(dir, 'head.yaml'), '--name', 'pnpm-lock.yaml', '--markdown', join(dir, 'g.md')];
        expect(run([...args, '--release-age-config', join(dir, 'pnpm-workspace.yaml')]).status).toBe(0);
        const missing = run([...args, '--release-age-config', join(dir, 'absent.yaml')]);
        expect(missing.status).toBe(1);
        expect(missing.stderr).toMatch(/no release-age wait/);
        expect(run([...args, '--release-age-config', join(dir, 'absent.yaml'), '--allow-reviewed']).status).toBe(0);
    });
});

// ─── against this repository ─────────────────────────────────────────────────────────────────

describe('dependency security in this repository', () => {
    const preset = JSON.parse(readFileSync(join(REPO_ROOT, 'renovate', 'default.json'), 'utf8'));

    it("keeps Renovate's governed packages equal to the gate's", () => {
        const rule = preset.packageRules.find((r) => String(r.description).startsWith('Governed packages'));
        expect(rule, 'renovate/default.json must keep its "Governed packages" rule').toBeDefined();
        expect(rule.enabled).toBe(false);
        const fromRenovate = rule.matchPackageNames.map((p) => (p.endsWith('/**') ? p.slice(0, -2) : p)).sort();
        expect(fromRenovate).toEqual([...GOVERNED_PACKAGES].sort());
    });

    it("waits as long in pnpm as Renovate does, and exempts the same scopes", () => {
        const workspace = readFileSync(join(REPO_ROOT, 'pnpm-workspace.yaml'), 'utf8');
        const minutes = Number(workspace.match(/^minimumReleaseAge:\s*(\d+)/m)?.[1]);
        const days = Number(String(preset.minimumReleaseAge).match(/^(\d+) days$/)?.[1]);
        expect(minutes).toBe(days * 24 * 60);
        const excluded = [...workspace.matchAll(/^ {2}- '(@[^']+)\/\*'$/gm)].map((m) => `${m[1]}/`);
        for (const scope of excluded) expect(GOVERNED_PACKAGES).toContain(scope);
    });

    it('does not rewrite the whole lockfile in every update', () => {
        // `pnpmDedupe` runs `pnpm dedupe` after each update. On this lockfile that moved about
        // 2,300 lines in every pull request, whatever the pull request was for: unrelated packages
        // changed version, the build broke, and the gate judged far more than the one fix.
        expect(preset.postUpdateOptions ?? []).not.toContain('pnpmDedupe');
    });

    it('opens the weekly batch in one run and rebuilds a pull request only when it must', () => {
        // Renovate's default of 2 new pull requests an hour needed an hourly run to open the batch.
        expect(preset.prHourlyLimit).toBeGreaterThanOrEqual(preset.prConcurrentLimit);
        // Under the default, every run rebuilt every open pull request once the base branch had
        // moved, and each rebuild runs the full CI suite. A pull request that merges itself is the
        // exception: it has to be current with the base branch to merge.
        expect(preset.rebaseWhen).toBe('conflicted');
        const selfMerging = preset.packageRules.filter((rule) => rule.automerge === true);
        expect(selfMerging.length).toBeGreaterThan(0);
        for (const rule of selfMerging) expect(rule.rebaseWhen, rule.description).toBe('behind-base-branch');
        // A rule's rebaseWhen stays set for every later rule that matches the same update, and
        // Renovate applies vulnerabilityAlerts last of all. Each of those that turns automerge off
        // must also put rebaseWhen back, or its pull requests are rebuilt on every run.
        expect(preset.vulnerabilityAlerts.automerge).toBe(false);
        expect(preset.vulnerabilityAlerts.rebaseWhen).toBe('conflicted');
        const firstSelfMerging = preset.packageRules.findIndex((rule) => rule.automerge === true);
        const laterHeld = preset.packageRules.slice(firstSelfMerging + 1).filter((rule) => rule.automerge === false);
        expect(laterHeld.length).toBeGreaterThan(0);
        for (const rule of laterHeld) expect(rule.rebaseWhen, rule.description).toBe('conflicted');
        // One run in four hours, plus a single second pass on Monday inside the opening window.
        const workflow = readFileSync(join(REPO_ROOT, '.github', 'workflows', 'renovate.yml'), 'utf8');
        const schedule = [...workflow.matchAll(/^ {4}- cron: '([^']+)'$/gm)].map((match) => match[1]);
        expect(schedule).toEqual(['17 */4 * * *', '17 10 * * 1']);
    });

    it("has an exceptions file the weekly report accepts", () => {
        const { exceptions } = loadExceptions(join(REPO_ROOT, '.github', 'dependency-exceptions.json'));
        expect(validateExceptions(exceptions, new Date().toISOString().slice(0, 10)).problems).toEqual([]);
    });

    it('extends the shared preset from its own renovate.json', () => {
        const config = JSON.parse(readFileSync(join(REPO_ROOT, 'renovate.json'), 'utf8'));
        expect(config.extends).toContain('local>MemberJunction/MJ//renovate/default');
    });

    it('lets Renovate update an npm lockfile only where npm waits for release age', () => {
        // Every package-lock.json here sits outside the pnpm workspace, so the wait in
        // pnpm-workspace.yaml does not reach it. Renovate must either skip the directory or find
        // `min-release-age` in an .npmrc beside the lockfile; otherwise the gate holds every
        // pull request that touches it.
        const config = JSON.parse(readFileSync(join(REPO_ROOT, 'renovate.json'), 'utf8'));
        const escape = (text) => text.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*');
        const ignored = config.ignorePaths.map(
            (glob) => new RegExp(`^${glob.split('**/').map((part) => part.split('**').map(escape).join('.*')).join('(?:.*/)?')}$`),
        );
        const listed = spawnSync('git', ['ls-files', '--', '*package-lock.json'], { cwd: REPO_ROOT, encoding: 'utf8' });
        expect(listed.status, listed.stderr).toBe(0);
        const updated = listed.stdout.split('\n').filter((file) => /(^|\/)package-lock\.json$/.test(file) && !ignored.some((re) => re.test(file)));
        expect(updated).toEqual(['docs-site/package-lock.json']);
        for (const lock of updated) {
            const npmrc = join(REPO_ROOT, dirname(lock), '.npmrc');
            expect(existsSync(npmrc) && hasReleaseAgeWait(readFileSync(npmrc, 'utf8'), npmrc), `${lock} needs min-release-age in an .npmrc beside it`).toBe(true);
        }
        // npm before 11.10 ignores `min-release-age`, so the gate would pass on a wait nobody enforced.
        // The constraint is one exact version, never a range: to resolve a range Renovate downloads
        // every release of the npm package, that request timed out on the runner, and Renovate ends
        // the whole run on a registry error. It installs an exact version as written.
        const npm = /^(\d+)\.(\d+)\.(\d+)$/.exec(config.constraints?.npm ?? '');
        expect(npm, 'constraints.npm must be an exact version such as 11.21.3').not.toBeNull();
        const [major, minor] = [Number(npm[1]), Number(npm[2])];
        expect(major > 11 || (major === 11 && minor >= 10), 'constraints.npm must be 11.10.0 or later').toBe(true);
        // Renovate's renovate-config manager reads every tool constraint in renovate.json as a
        // dependency and looks it up in the tool's registry. For npm that is a 26 MB document whose
        // download timed out on the runner and ended every run, exact version or not. The lookup
        // has to stay off.
        const lookupOff = (config.packageRules ?? []).find(
            (rule) => rule.enabled === false && rule.matchManagers?.includes('renovate-config'),
        );
        expect(lookupOff, 'renovate.json must turn off the renovate-config lookup of tool constraints').toBeDefined();
        expect(lookupOff.matchManagers).toEqual(['renovate-config']);
        expect(lookupOff.matchDepTypes).toEqual(['tool-constraint']);
        expect(Object.keys(lookupOff).filter((key) => key.startsWith('match')).sort()).toEqual(['matchDepTypes', 'matchManagers']);
        // Nothing raises an exact version on its own, so a custom manager reads this line and
        // takes new versions from npm/cli's GitHub releases. Its pattern has to keep matching the
        // file as it is written, or the version silently stops being tracked.
        const tracker = (config.customManagers ?? []).find((manager) => manager.packageNameTemplate === 'npm/cli');
        expect(tracker, 'renovate.json needs the custom manager that tracks npm/cli').toBeDefined();
        expect(tracker.datasourceTemplate).toBe('github-releases');
        expect(tracker.managerFilePatterns).toEqual(['/^renovate\\.json$/']);
        const text = readFileSync(join(REPO_ROOT, 'renovate.json'), 'utf8');
        const found = tracker.matchStrings.map((pattern) => new RegExp(pattern).exec(text)).find(Boolean);
        expect(found?.groups?.currentValue).toBe(config.constraints.npm);
        // Another tool's constraint placed before npm must not hide it, or be taken for it.
        const reordered = '"constraints": {\n    "node": "22.11.0",\n    "npm": "11.21.3"\n  }';
        expect(new RegExp(tracker.matchStrings[0]).exec(reordered)?.groups?.currentValue).toBe('11.21.3');
        // A person approves every npm version, and only a non-major one is labelled Tier 1: a major
        // one keeps the shared policy's Tier 2 label, which a label set for all update types here
        // would overwrite, because this file's rules apply after the policy's.
        const npmRules = (config.packageRules ?? []).filter((rule) => rule.matchDepNames?.includes('npm'));
        for (const rule of npmRules) expect(rule.matchManagers, rule.description).toEqual(['custom.regex']);
        const always = npmRules.filter((rule) => !rule.matchUpdateTypes);
        expect(always.some((rule) => rule.automerge === false && rule.rebaseWhen === 'conflicted')).toBe(true);
        for (const rule of always) expect(rule.labels, rule.description).toBeUndefined();
        const labelled = npmRules.filter((rule) => rule.labels);
        expect(labelled.map((rule) => rule.labels)).toEqual([['dependencies', 'deps:tier-1']]);
        expect(labelled[0].matchUpdateTypes).toEqual(['minor', 'patch']);
        for (const rule of npmRules) expect(rule.automerge, rule.description).not.toBe(true);
        // npm/cli also tags its sub-packages and pre-releases; only vX.Y.Z is an npm release.
        const version = new RegExp(tracker.extractVersionTemplate);
        expect(version.exec('v11.21.3')?.groups?.version).toBe('11.21.3');
        for (const tag of ['arborist-v9.1.6', 'libnpmexec-v10.3.5', 'v12.0.0-pre.1']) expect(version.test(tag), tag).toBe(false);
    });

    it('gives npm registry requests more than the default minute, and still stops a run on a registry error', () => {
        // Renovate ends the whole repository run when a request to registry.npmjs.org fails, and
        // its default request timeout is 60 seconds. On the runner the release list of a large
        // package took longer than that in about one run in three.
        const config = JSON.parse(readFileSync(join(REPO_ROOT, 'renovate.json'), 'utf8'));
        const rules = (config.hostRules ?? []).filter((rule) => rule.matchHost === 'registry.npmjs.org');
        expect(rules.map((rule) => rule.timeout)).toEqual([180000]);
        // The run must still stop on a registry error. With abortOnError false a failed lookup
        // reads as "no update", and Renovate closes the open pull request for that package.
        for (const rule of config.hostRules ?? []) expect(rule.abortOnError, rule.matchHost).not.toBe(false);
    });

    it("keeps only Renovate's package cache between runs, and saves it even after a failed run", () => {
        const workflow = readFileSync(join(REPO_ROOT, '.github', 'workflows', 'renovate.yml'), 'utf8');
        const steps = workflow.slice(workflow.indexOf('\n    steps:\n')).split(/\n {6}- name: /).slice(1);
        const named = (name) => steps.findIndex((step) => step.startsWith(`${name}\n`));
        const bucket = named("Name this week's package cache");
        const restore = named("Restore Renovate's package cache");
        const handOver = named('Hand the cache folder to the Renovate container');
        const run = named('Run Renovate');
        const takeBack = named('Take the cache folder back');
        const save = named("Save Renovate's package cache");
        expect([bucket, restore, handOver, run, takeBack, save].every((index) => index >= 0), 'all six steps exist').toBe(true);
        expect([bucket, restore, handOver, run, takeBack, save]).toEqual([0, 1, 2, 3, 4, 5].map((offset) => bucket + offset));
        // Only the package cache: the rest of /tmp/renovate holds the clone, .npmrc files and
        // package manager stores, which must not reach a cache other workflows can read.
        const folder = '/tmp/renovate/cache/renovate/renovate-cache-v1';
        const paths = [...workflow.matchAll(/^ {10}path: (.+)$/gm)].map((match) => match[1]);
        expect(paths).toEqual([folder, folder]);
        expect(steps[restore]).toContain('uses: actions/cache/restore@');
        expect(steps[save]).toContain('uses: actions/cache/save@');
        // The Renovate image runs as user 12021 and gets /tmp from the runner.
        expect(steps[handOver]).toContain('sudo chown -R 12021:0 /tmp/renovate');
        expect(steps[takeBack]).toContain(`sudo chown -R "$(id -u):$(id -g)" ${folder}`);
        // The folder does not exist when a step before the hand-over failed.
        expect(steps[takeBack]).toContain(`if [ -d ${folder} ]; then`);
        // A cache key cannot be overwritten, so every run saves under its own key and restores
        // the newest earlier one by prefix. The save runs after a failed Renovate step too: what
        // that run did fetch spares the next one.
        //
        // The prefix carries the ISO week, and the restore falls back only within it. Each run
        // hands its whole folder to the next, so without a reset whatever a killed run left
        // behind would be carried forward for good. A fallback to the bare
        // "renovate-package-cache-v1-" prefix would reach last week's cache and undo the reset.
        expect(steps[bucket]).toContain('id: package-cache');
        expect(steps[bucket]).toContain('echo "prefix=renovate-package-cache-v1-$(date -u +%G-W%V)-" >> "$GITHUB_OUTPUT"');
        const key = 'key: ${{ steps.package-cache.outputs.prefix }}${{ github.run_id }}-${{ github.run_attempt }}';
        expect(steps[restore]).toContain(key);
        expect(steps[save]).toContain(key);
        expect(steps[restore]).toMatch(/restore-keys: \|\n {12}\$\{\{ steps\.package-cache\.outputs\.prefix \}\}\n/);
        expect(steps[restore].match(/renovate-package-cache/g)).toBeNull();
        expect(steps[save]).not.toContain('restore-keys');
        const condition = 'if: ${{ !cancelled() }}';
        expect(steps[takeBack]).toContain(condition);
        expect(steps[save]).toContain(condition);
        // A cache problem must never stop Renovate from running, or turn a good run red.
        expect(steps[restore]).toContain('continue-on-error: true');
        expect(steps[takeBack]).toContain('continue-on-error: true');
        expect(steps[save]).toContain('continue-on-error: true');
    });

    it('runs the tool from both workflows, by the path that exists', () => {
        for (const name of ['dependency-security.yml', 'dependency-pr-gate.yml']) {
            const text = readFileSync(join(REPO_ROOT, '.github', 'workflows', name), 'utf8');
            expect(text).toContain('sparse-checkout: .github/scripts/dependency-security.mjs');
            expect(text).toContain('.mj-dependency-security/.github/scripts/dependency-security.mjs');
            expect(text).toMatch(/workflow_call:/);
        }
    });

    it('triggers test.yml on an edit to the tool alone', () => {
        const pathsBlock = readWorkflow().match(/<<'PATHS'\n([\s\S]*?)\n\s*PATHS\n/);
        expect(pathsBlock, "test.yml's changes job must keep its <<'PATHS' list").not.toBeNull();
        const paths = pathsBlock[1].split('\n').map((l) => l.trim());
        for (const path of ['.github/scripts/dependency-security.mjs', 'renovate/**', 'renovate.json', '.github/dependency-exceptions.json', 'pnpm-workspace.yaml']) {
            expect(paths).toContain(path);
        }
    });
});
