#!/usr/bin/env node
/**
 * dependency-security.mjs — the weekly dependency-security report and the Renovate PR gate.
 *
 * WHY THIS EXISTS: `pnpm audit` on MJ reports hundreds of advisories, and nobody can act on
 * that number. Measured 2026-11-29: 451 advisories, but they come from about 54 distinct
 * packages at high or critical, and a fix is per PACKAGE, not per advisory (one advisory per
 * dependency path is the usual multiplier). This script turns a raw audit into the list a
 * person can work through in an hour, and holds accepted risks to an owner and an expiry so
 * the list does not quietly fill with things everyone has stopped reading.
 *
 * It also gates Renovate's pull requests. Renovate merges its own lockfile and dev-dependency
 * PRs when every check is green (see renovate/default.json). Two things in a lockfile change
 * must stop that and wait for a person:
 *   1. A governed package moved: @memberjunction/*, @mj-biz-apps/*, Angular, and the rest of
 *      GOVERNED_PACKAGES. Those versions move through each repo's pinning model (bump-pins,
 *      the mj-upgrade skill, the Angular platform pin), never as a side effect of a refresh.
 *      In an Open App a lockfile refresh can float `@memberjunction/*` inside its caret range,
 *      which is an MJ upgrade nobody asked for.
 *   2. A package name appears that was not in the lockfile before. A new transitive dependency
 *      is how a bad release reaches a project without changing a version anyone reviews:
 *      event-stream 3.3.6 (2018) shipped its payload by adding `flatmap-stream`.
 *   3. The package manager holds new resolutions to no release-age wait. Renovate waits three
 *      days before proposing a version, but only for the dependency it updates; the versions a
 *      refresh resolves underneath are held back only by pnpm's `minimumReleaseAge` or npm's
 *      `min-release-age`. Compromised releases are usually pulled from the registry within days.
 *
 * Usage:
 *   node .github/scripts/dependency-security.mjs audit --input <audit.json>
 *        [--exceptions .github/dependency-exceptions.json] [--fail-on none|low|moderate|high|critical]
 *        [--markdown <out.md>] [--json <out.json>] [--today YYYY-MM-DD]
 *   node .github/scripts/dependency-security.mjs lockfile-diff --base <file> --head <file>
 *        [--name <lockfile name, for the format>] [--release-age-config <pnpm-workspace.yaml|.npmrc>]
 *        [--allow-reviewed]
 *        [--markdown <out.md>] [--json <out.json>]
 *
 *   `audit` reads the JSON of `pnpm audit --json` or `npm audit --json` (either format).
 *
 * Exit codes:
 *   0  nothing to stop on
 *   1  policy: an advisory at or above --fail-on, an exception that is expired or malformed,
 *      a governed package that moved, or a new package name
 *   2  the input could not be read. A scan that did not run is never reported as clean: an
 *      audit that failed (registry down, wrong directory) prints an error object instead of
 *      advisories, and treating that as "no advisories" is the failure this exit code exists for.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const SEVERITIES = ['info', 'low', 'moderate', 'high', 'critical'];

/**
 * Packages whose versions are set by a pinning model, not by Renovate. Prefix entries end in
 * `/`; the rest are exact names. renovate/default.json disables the same set (the packageRule
 * whose description starts "Governed packages"); a test keeps the two lists equal, so change
 * both together.
 */
export const GOVERNED_PACKAGES = [
    '@memberjunction/',
    '@mj-biz-apps/',
    '@bluecypress/',
    '@askskip/',
    '@angular/',
    '@angular-devkit/',
    '@schematics/angular',
    'rxjs',
    'zone.js',
];

/** An accepted risk that lasts longer than this is a decision to stop looking, not an exception. */
export const MAX_EXCEPTION_DAYS = 180;

/** GitHub caps an issue body at 65,536 characters; past this many rows a table is cut and the JSON report has the rest. */
export const MAX_TABLE_ROWS = 80;

const GHSA_PATTERN = /GHSA(-[23456789cfghjmpqrvwx]{4}){3}/i;
const CVE_PATTERN = /^CVE-\d{4}-\d{4,}$/i;
const GITHUB_LOGIN_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Raised when an input cannot be trusted to describe the project. Maps to exit code 2. */
export class InputError extends Error {}

export function severityRank(severity) {
    const rank = SEVERITIES.indexOf(String(severity).toLowerCase());
    return rank === -1 ? 0 : rank;
}

/** GitHub's own spelling: `GHSA-` and a lowercase suffix. */
function canonicalAdvisoryId(id) {
    const text = String(id ?? '');
    return GHSA_PATTERN.test(text) ? `GHSA${text.match(GHSA_PATTERN)[0].slice(4).toLowerCase()}` : text.toUpperCase();
}

function ghsaFrom(...candidates) {
    for (const candidate of candidates) {
        const match = typeof candidate === 'string' ? candidate.match(GHSA_PATTERN) : null;
        if (match) return canonicalAdvisoryId(match[0]);
    }
    return null;
}

function normalizeSeverity(severity) {
    const value = String(severity ?? '').toLowerCase();
    return SEVERITIES.includes(value) ? value : 'info';
}

function compareVersions(a, b) {
    const pa = a.split('.').map(Number);
    const pb = b.split('.').map(Number);
    for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
    return 0;
}

/**
 * The one version that clears every advisory on a package: the highest `>=X.Y.Z` floor. Null
 * when any range is not that simple shape, in which case the report lists the ranges instead.
 */
export function fixVersionFor(patchedRanges) {
    const floors = [];
    for (const range of patchedRanges) {
        const match = String(range).trim().match(/^>=\s*(\d+\.\d+\.\d+)$/);
        if (!match) return null;
        floors.push(match[1]);
    }
    return floors.length ? floors.sort(compareVersions).at(-1) : null;
}

function unique(values) {
    return [...new Set(values.filter((v) => v !== undefined && v !== null && v !== ''))];
}

// ─── audit input ─────────────────────────────────────────────────────────────────────────────

/**
 * Normalizes a pnpm or npm audit report into one advisory list. Throws InputError when the
 * report is not one, so a failed scan can never be read as a clean one.
 */
export function parseAuditReport(report) {
    if (!report || typeof report !== 'object' || Array.isArray(report)) {
        throw new InputError('The audit output is not a JSON object.');
    }
    if (report.error) {
        const summary = report.error.summary || report.error.message || report.error.code || JSON.stringify(report.error);
        throw new InputError(`The audit did not run: ${summary}`);
    }
    if (report.advisories && typeof report.advisories === 'object') {
        return { format: 'pnpm', dependencies: pnpmDependencyCount(report), advisories: parsePnpmAdvisories(report) };
    }
    if (report.vulnerabilities && typeof report.vulnerabilities === 'object' && report.auditReportVersion) {
        return { format: 'npm', dependencies: npmDependencyCount(report), advisories: parseNpmAdvisories(report) };
    }
    throw new InputError('The audit output has neither `advisories` (pnpm) nor `vulnerabilities` (npm).');
}

function pnpmDependencyCount(report) {
    const total = report.metadata?.totalDependencies ?? report.metadata?.dependencies;
    return requireScannedSomething(total);
}

function npmDependencyCount(report) {
    const deps = report.metadata?.dependencies;
    const total = typeof deps === 'object' ? (deps.prod ?? deps.total) : deps;
    return requireScannedSomething(total);
}

function requireScannedSomething(total) {
    if (typeof total !== 'number') {
        throw new InputError('The audit output has no dependency count, so it cannot show the scan covered anything.');
    }
    if (total === 0) {
        throw new InputError('The audit scanned 0 dependencies. That is a wrong directory or an empty lockfile, not a clean project.');
    }
    return total;
}

function parsePnpmAdvisories(report) {
    return Object.values(report.advisories).map((adv) => {
        const findings = Array.isArray(adv.findings) ? adv.findings : [];
        return {
            source: String(adv.id ?? ''),
            ghsa: ghsaFrom(adv.github_advisory_id, adv.url),
            cves: Array.isArray(adv.cves) ? adv.cves.map(canonicalAdvisoryId) : [],
            package: adv.module_name,
            severity: normalizeSeverity(adv.severity),
            title: adv.title ?? '',
            url: adv.url ?? '',
            vulnerableRange: adv.vulnerable_versions ?? '',
            patchedRange: adv.patched_versions ?? '',
            versions: unique(findings.map((f) => f.version)),
            paths: unique(findings.flatMap((f) => (Array.isArray(f.paths) ? f.paths : []))),
            fix: null,
        };
    });
}

function parseNpmAdvisories(report) {
    const seen = new Map();
    for (const entry of Object.values(report.vulnerabilities)) {
        const via = Array.isArray(entry.via) ? entry.via : [];
        // A `via` OBJECT is an advisory on this package. A `via` STRING only says the package is
        // affected through a dependency, which that dependency's own entry already reports.
        for (const adv of via) {
            if (!adv || typeof adv !== 'object' || adv.name !== entry.name) continue;
            const key = `${adv.name}|${adv.source}`;
            if (seen.has(key)) continue;
            seen.set(key, {
                source: String(adv.source ?? ''),
                ghsa: ghsaFrom(adv.url),
                cves: [],
                package: adv.name,
                severity: normalizeSeverity(adv.severity),
                title: adv.title ?? '',
                url: adv.url ?? '',
                vulnerableRange: adv.range ?? '',
                patchedRange: '',
                versions: [],
                paths: unique(Array.isArray(entry.nodes) ? entry.nodes : []),
                fix: describeNpmFix(entry.fixAvailable),
            });
        }
    }
    return [...seen.values()];
}

function describeNpmFix(fixAvailable) {
    if (fixAvailable === true) return 'available';
    if (fixAvailable === false || fixAvailable === undefined) return 'none';
    if (fixAvailable && typeof fixAvailable === 'object') {
        return `${fixAvailable.name}@${fixAvailable.version}${fixAvailable.isSemVerMajor ? ' (major)' : ''}`;
    }
    return 'none';
}

/** One row per package: the highest severity, every advisory, every installed version. */
export function groupByPackage(advisories) {
    const byPackage = new Map();
    for (const adv of advisories) {
        const row = byPackage.get(adv.package) ?? { package: adv.package, severity: 'info', advisories: [], versions: [], paths: [], fixes: [] };
        if (severityRank(adv.severity) > severityRank(row.severity)) row.severity = adv.severity;
        row.advisories.push(adv);
        row.versions = unique([...row.versions, ...adv.versions]);
        row.paths = unique([...row.paths, ...adv.paths]);
        row.fixes = unique([...row.fixes, adv.patchedRange || adv.fix]);
        byPackage.set(adv.package, row);
    }
    for (const row of byPackage.values()) {
        row.fixVersion = fixVersionFor(row.fixes);
        row.governed = isGoverned(row.package);
    }
    return [...byPackage.values()].sort(
        (a, b) => severityRank(b.severity) - severityRank(a.severity) || a.package.localeCompare(b.package),
    );
}

// ─── exceptions ──────────────────────────────────────────────────────────────────────────────

/** Reads the exceptions file. A missing file means no exceptions, which is the normal starting state. */
export function loadExceptions(path) {
    if (!path || !existsSync(path)) return { exceptions: [], note: path ? `No exceptions file at ${path}.` : null };
    let parsed;
    try {
        parsed = JSON.parse(readFileSync(path, 'utf8'));
    } catch (error) {
        throw new InputError(`${path} is not valid JSON: ${error.message}`);
    }
    if (!Array.isArray(parsed?.exceptions)) throw new InputError(`${path} must hold an "exceptions" array.`);
    return { exceptions: parsed.exceptions, note: null };
}

/** Checks every exception and returns the usable ones plus a problem line for each one that is not. */
export function validateExceptions(exceptions, today) {
    const todayMs = parseDate(today);
    const valid = [];
    const problems = [];
    const keys = new Set();
    exceptions.forEach((exception, index) => {
        const label = `Exception ${index + 1}${exception?.advisory ? ` (${exception.advisory})` : ''}`;
        const issues = exceptionIssues(exception, todayMs);
        const key = `${canonicalAdvisoryId(exception?.advisory)}|${exception?.package}`;
        if (keys.has(key)) issues.push('repeats an earlier exception for the same advisory and package');
        keys.add(key);
        if (issues.length) problems.push(`${label} ${issues.join('; ')}.`);
        else valid.push(exception);
    });
    return { valid, problems };
}

function exceptionIssues(exception, todayMs) {
    if (!exception || typeof exception !== 'object') return ['is not an object'];
    const issues = [];
    const advisory = String(exception.advisory ?? '');
    if (!GHSA_PATTERN.test(advisory) && !CVE_PATTERN.test(advisory)) issues.push('needs "advisory" as a GHSA or CVE id');
    if (!exception.package || typeof exception.package !== 'string') issues.push('needs "package"');
    if (!exception.reason || String(exception.reason).trim().length < 10) issues.push('needs a "reason" a reviewer can check');
    if (!GITHUB_LOGIN_PATTERN.test(String(exception.owner ?? ''))) issues.push('needs "owner" as a GitHub login');
    if (!DATE_PATTERN.test(String(exception.expires ?? '')) || Number.isNaN(parseDate(exception.expires, false))) {
        issues.push('needs "expires" as YYYY-MM-DD');
    } else {
        const days = (parseDate(exception.expires) - todayMs) / DAY_MS;
        if (days < 0) issues.push(`expired on ${exception.expires}: fix it, or renew it with a new reason`);
        if (days > MAX_EXCEPTION_DAYS) issues.push(`expires more than ${MAX_EXCEPTION_DAYS} days out`);
    }
    return issues;
}

function parseDate(value, strict = true) {
    const ms = Date.parse(`${value}T00:00:00Z`);
    if (strict && Number.isNaN(ms)) throw new InputError(`Not a date: ${value}`);
    return ms;
}

/** Splits advisories into open and accepted, and reports exceptions that no longer match anything. */
export function applyExceptions(advisories, exceptions) {
    const used = new Set();
    const open = [];
    const accepted = [];
    for (const adv of advisories) {
        const index = exceptions.findIndex((e) => exceptionMatches(e, adv));
        if (index === -1) {
            open.push(adv);
            continue;
        }
        used.add(index);
        accepted.push({ advisory: adv, exception: exceptions[index] });
    }
    const unused = exceptions.filter((_, index) => !used.has(index));
    return { open, accepted, unused };
}

function exceptionMatches(exception, adv) {
    if (exception.package !== adv.package) return false;
    const id = canonicalAdvisoryId(exception.advisory);
    return id === adv.ghsa || adv.cves.includes(id);
}

// ─── audit report ────────────────────────────────────────────────────────────────────────────

/** Builds the report: open advisories grouped by package, accepted ones, and the policy result. */
export function buildAuditReport({ audit, exceptions, exceptionNote, today, failOn }) {
    const { valid, problems } = validateExceptions(exceptions, today);
    const { open, accepted, unused } = applyExceptions(audit.advisories, valid);
    const threshold = failOn === 'none' ? Infinity : severityRank(failOn);
    const overThreshold = open.filter((adv) => severityRank(adv.severity) >= threshold);
    const failures = [...problems];
    if (overThreshold.length) {
        const packages = unique(overThreshold.map((a) => a.package));
        failures.push(`${overThreshold.length} open advisories at ${failOn} or above, in ${packages.length} packages.`);
    }
    return {
        format: audit.format,
        dependencies: audit.dependencies,
        failOn,
        packages: groupByPackage(open),
        accepted,
        unused,
        notes: [exceptionNote, ...unused.map((e) => `Exception for ${e.advisory} on ${e.package} matches nothing any more; remove it.`)].filter(Boolean),
        failures,
    };
}

function countBySeverity(rows) {
    const counts = Object.fromEntries(SEVERITIES.map((s) => [s, { packages: 0, advisories: 0 }]));
    for (const row of rows) counts[row.severity].packages += 1;
    for (const row of rows) for (const adv of row.advisories) counts[adv.severity].advisories += 1;
    return counts;
}

function cell(value) {
    return String(value ?? '').replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function npmPackageUrl(name) {
    const path = String(name)
        .split('/')
        .map((part) => encodeURIComponent(part).replace(/[()]/g, (c) => `%${c.charCodeAt(0).toString(16)}`))
        .join('/');
    return `https://www.npmjs.com/package/${path}`;
}

function advisoryLinks(row) {
    return row.advisories
        .map((a) => (a.url ? `[${a.ghsa ?? a.source}](${a.url})` : (a.ghsa ?? a.source)))
        .join(', ');
}

function fixedIn(row) {
    if (row.fixVersion) return `>=${row.fixVersion}`;
    return row.fixes.join(', ') || '—';
}

function packageTable(rows) {
    const lines = ['| Package | Severity | Advisories | Installed | Fixed in | Example path |', '|---|---|---|---|---|---|'];
    for (const row of rows.slice(0, MAX_TABLE_ROWS)) {
        lines.push(
            `| \`${cell(row.package)}\`${row.governed ? ' (governed)' : ''} | ${row.severity} | ${advisoryLinks(row)} | ${cell(row.versions.join(', ') || '—')} | ${cell(fixedIn(row))} | ${cell(row.paths[0] ?? '—')} |`,
        );
    }
    if (rows.length > MAX_TABLE_ROWS) lines.push(`\n…and ${rows.length - MAX_TABLE_ROWS} more packages in the JSON report.`);
    return lines.join('\n');
}

export function renderAuditMarkdown(report) {
    const counts = countBySeverity(report.packages);
    const urgent = report.packages.filter((r) => severityRank(r.severity) >= severityRank('high'));
    const rest = report.packages.filter((r) => severityRank(r.severity) < severityRank('high'));
    const out = ['## Dependency security report', ''];
    out.push(`Scanned ${report.dependencies} production dependencies (\`${report.format} audit\`). Fail threshold: \`${report.failOn}\`.`, '');
    out.push('| Severity | Packages | Advisories |', '|---|---|---|');
    for (const severity of [...SEVERITIES].reverse().filter((s) => s !== 'info')) {
        out.push(`| ${severity} | ${counts[severity].packages} | ${counts[severity].advisories} |`);
    }
    out.push('', 'One package with many advisories is usually one fix. Work the tables top down. "Fixed in" is the lowest version that clears every advisory on the package. A *governed* package moves through its pinning model (bump-pins, the mj-upgrade skill, the Angular platform pin), not a lockfile refresh.', '');
    if (report.failures.length) out.push('### Needs action', '', ...report.failures.map((f) => `- ${f}`), '');
    out.push('### Critical and high', '', urgent.length ? packageTable(urgent) : '_None._', '');
    if (rest.length) out.push(`<details><summary>Moderate and low (${rest.length} packages)</summary>`, '', packageTable(rest), '', '</details>', '');
    out.push('### Accepted risks', '');
    if (report.accepted.length) {
        out.push('| Advisory | Package | Owner | Expires | Reason |', '|---|---|---|---|---|');
        for (const { advisory, exception } of report.accepted) {
            out.push(`| ${advisory.ghsa ?? exception.advisory} | \`${cell(advisory.package)}\` | @${cell(exception.owner)} | ${exception.expires} | ${cell(exception.reason)} |`);
        }
    } else {
        out.push('_None._');
    }
    if (report.notes.length) out.push('', ...report.notes.map((n) => `> ${n}`));
    return `${out.join('\n')}\n`;
}

// ─── lockfiles ───────────────────────────────────────────────────────────────────────────────

/** Splits a lockfile key such as `@scope/name@1.2.3(peer@1)` into name and version. */
export function splitPackageKey(key) {
    const clean = key.replace(/^\//, '');
    const at = clean.startsWith('@') ? clean.indexOf('@', 1) : clean.indexOf('@');
    if (at <= 0) return null;
    return { name: clean.slice(0, at), version: clean.slice(at + 1).replace(/\(.*$/, '') };
}

function addVersion(map, name, version) {
    const versions = map.get(name) ?? new Set();
    versions.add(version);
    map.set(name, versions);
}

/** Reads the `packages:` section of a pnpm lockfile (v6 or v9) into name → set of versions. */
export function parsePnpmLockPackages(text) {
    const lines = text.split(/\r?\n/);
    const start = lines.findIndex((line) => /^packages:\s*$/.test(line));
    if (start === -1) throw new InputError('No `packages:` section; this is not a pnpm lockfile.');
    const packages = new Map();
    for (let i = start + 1; i < lines.length; i++) {
        const line = lines[i];
        if (/^\S/.test(line)) break;
        const match = line.match(/^ {2}(?:'([^']+)'|"([^"]+)"|([^\s'"].*?)):\s*$/);
        if (!match) continue;
        const parts = splitPackageKey(match[1] ?? match[2] ?? match[3]);
        if (parts) addVersion(packages, parts.name, parts.version);
    }
    return packages;
}

/** Reads an npm lockfile (v2 or v3) into name → set of versions. */
export function parseNpmLockPackages(text) {
    let lock;
    try {
        lock = JSON.parse(text);
    } catch (error) {
        throw new InputError(`Not valid JSON: ${error.message}`);
    }
    if (!lock.packages || typeof lock.packages !== 'object') {
        throw new InputError('No `packages` map; an npm lockfile v1 must be regenerated with npm 7 or later.');
    }
    const packages = new Map();
    const marker = 'node_modules/';
    for (const [path, entry] of Object.entries(lock.packages)) {
        const at = path.lastIndexOf(marker);
        if (at === -1 || entry?.link || !entry?.version) continue;
        addVersion(packages, path.slice(at + marker.length), entry.version);
    }
    return packages;
}

export function parseLockfile(text, name) {
    const isNpm = /\.json$/i.test(name) || (!/\.ya?ml$/i.test(name) && text.trimStart().startsWith('{'));
    return isNpm ? parseNpmLockPackages(text) : parsePnpmLockPackages(text);
}

export function isGoverned(name, governed = GOVERNED_PACKAGES) {
    return governed.some((entry) => (entry.endsWith('/') ? name.startsWith(entry) : name === entry));
}

function sameVersions(a, b) {
    return a.size === b.size && [...a].every((v) => b.has(v));
}

/** Compares two parsed lockfiles. */
export function diffLockfiles(base, head, governed = GOVERNED_PACKAGES) {
    const added = [];
    const removed = [];
    const governedChanged = [];
    let changed = 0;
    for (const [name, versions] of head) {
        const before = base.get(name);
        if (!before) {
            added.push({ name, versions: [...versions].sort() });
            continue;
        }
        if (sameVersions(before, versions)) continue;
        changed += 1;
        if (isGoverned(name, governed)) governedChanged.push({ name, from: [...before].sort(), to: [...versions].sort() });
    }
    for (const name of base.keys()) if (!head.has(name)) removed.push({ name });
    for (const entry of added) if (isGoverned(entry.name, governed)) governedChanged.push({ name: entry.name, from: [], to: entry.versions });
    return {
        added: added.sort((a, b) => a.name.localeCompare(b.name)),
        removed: removed.sort((a, b) => a.name.localeCompare(b.name)),
        governedChanged: governedChanged.sort((a, b) => a.name.localeCompare(b.name)),
        changed,
    };
}

/**
 * Whether the repository's package manager holds every NEW resolution to a release-age wait:
 * pnpm's `minimumReleaseAge` in pnpm-workspace.yaml, or npm's `min-release-age` in .npmrc.
 * Renovate's own `minimumReleaseAge` covers only the dependency it is updating; the versions a
 * lockfile refresh pulls in underneath it are held back only by the package manager.
 */
export function hasReleaseAgeWait(text, fileName) {
    if (/\.npmrc$/.test(fileName)) return /^\s*min-release-age\s*=\s*[1-9]\d*/m.test(text);
    return /^minimumReleaseAge:\s*[1-9]\d*/m.test(text);
}

/**
 * The gate's verdict. `releaseAgeWait` is true or false when the caller checked the package
 * manager's config, undefined when it did not. A person who has looked adds the
 * `deps:reviewed` label (--allow-reviewed).
 */
export function judgeLockfileDiff(diff, { allowReviewed = false, releaseAgeWait } = {}) {
    const reasons = [];
    if (diff.governedChanged.length) reasons.push(`${diff.governedChanged.length} governed packages moved; they change through the pinning model, not a refresh.`);
    if (diff.added.length) reasons.push(`${diff.added.length} package names are new to the lockfile; check who publishes them.`);
    if (releaseAgeWait === false && diff.changed + diff.added.length > 0) {
        reasons.push('This repository sets no release-age wait for its package manager, so this change can resolve a version published minutes ago. Add `minimumReleaseAge: 4320` to pnpm-workspace.yaml (pnpm) or `min-release-age=3` to .npmrc (npm).');
    }
    return { pass: reasons.length === 0 || allowReviewed, reasons, overridden: allowReviewed && reasons.length > 0 };
}

export function renderDiffMarkdown(name, diff, verdict) {
    const out = [`## Dependency PR gate: \`${name}\``, ''];
    if (verdict.overridden) out.push('**Passed by review.** The `deps:reviewed` label is on this PR, so the findings below were accepted by a person.', '');
    else if (verdict.pass) out.push('**Passed.** Only versions of packages already in the lockfile changed, and no governed package moved.', '');
    else out.push('**Needs a person.** Renovate will not merge this on its own. Review the findings below, then merge it, or add the `deps:reviewed` label to let it merge.', '', ...verdict.reasons.map((r) => `- ${r}`), '');
    out.push('| | Count |', '|---|---|');
    out.push(`| Packages whose resolved versions changed | ${diff.changed} |`);
    out.push(`| New package names | ${diff.added.length} |`);
    out.push(`| Package names no longer present | ${diff.removed.length} |`);
    out.push(`| Governed packages that moved | ${diff.governedChanged.length} |`, '');
    if (diff.governedChanged.length) {
        out.push('### Governed packages that moved', '', '| Package | Before | After |', '|---|---|---|');
        for (const g of diff.governedChanged.slice(0, MAX_TABLE_ROWS)) out.push(`| \`${cell(g.name)}\` | ${cell(g.from.join(', ') || '—')} | ${cell(g.to.join(', '))} |`);
        out.push('');
    }
    if (diff.added.length) {
        out.push('### New package names', '', '| Package | Version |', '|---|---|');
        for (const a of diff.added.slice(0, MAX_TABLE_ROWS)) out.push(`| [\`${cell(a.name)}\`](${npmPackageUrl(a.name)}) | ${cell(a.versions.join(', '))} |`);
        out.push('');
    }
    return `${out.join('\n')}\n`;
}

// ─── CLI ─────────────────────────────────────────────────────────────────────────────────────

const BOOLEAN_FLAGS = new Set(['allow-reviewed']);

export function parseArgs(argv) {
    const [command, ...rest] = argv;
    const options = {};
    for (let i = 0; i < rest.length; i++) {
        const arg = rest[i];
        if (!arg.startsWith('--')) throw new InputError(`Unexpected argument: ${arg}`);
        const key = arg.slice(2);
        if (BOOLEAN_FLAGS.has(key)) {
            options[key] = true;
            continue;
        }
        const value = rest[i + 1];
        if (value === undefined || value.startsWith('--')) throw new InputError(`--${key} needs a value.`);
        options[key] = value;
        i += 1;
    }
    return { command, options };
}

function readRequired(options, key) {
    if (!options[key]) throw new InputError(`--${key} is required.`);
    const path = resolve(options[key]);
    if (!existsSync(path)) throw new InputError(`${options[key]} does not exist.`);
    return readFileSync(path, 'utf8');
}

function writeOutputs(options, markdown, data) {
    if (options.markdown) writeFileSync(options.markdown, markdown);
    if (options.json) writeFileSync(options.json, `${JSON.stringify(data, null, 2)}\n`);
    if (!options.markdown) process.stdout.write(markdown);
}

function runAudit(options) {
    const failOn = (options['fail-on'] ?? 'none').toLowerCase();
    if (failOn !== 'none' && !SEVERITIES.includes(failOn)) throw new InputError(`--fail-on must be none or one of ${SEVERITIES.join(', ')}.`);
    let raw;
    try {
        raw = JSON.parse(readRequired(options, 'input'));
    } catch (error) {
        throw error instanceof InputError ? error : new InputError(`The audit output is not JSON: ${error.message}`);
    }
    const audit = parseAuditReport(raw);
    const { exceptions, note } = loadExceptions(options.exceptions);
    const today = options.today ?? new Date().toISOString().slice(0, 10);
    const report = buildAuditReport({ audit, exceptions, exceptionNote: note, today, failOn });
    writeOutputs(options, renderAuditMarkdown(report), report);
    for (const failure of report.failures) console.error(`dependency-security: ${failure}`);
    return report.failures.length ? 1 : 0;
}

function releaseAgeWaitFrom(configPath) {
    if (!configPath) return undefined;
    const path = resolve(configPath);
    return existsSync(path) && hasReleaseAgeWait(readFileSync(path, 'utf8'), path);
}

function runLockfileDiff(options) {
    const name = options.name ?? basename(options.head ?? '');
    const base = parseLockfile(readRequired(options, 'base'), name);
    const head = parseLockfile(readRequired(options, 'head'), name);
    const diff = diffLockfiles(base, head);
    const verdict = judgeLockfileDiff(diff, {
        allowReviewed: Boolean(options['allow-reviewed']),
        releaseAgeWait: releaseAgeWaitFrom(options['release-age-config']),
    });
    writeOutputs(options, renderDiffMarkdown(name, diff, verdict), { name, ...diff, verdict });
    for (const reason of verdict.pass ? [] : verdict.reasons) console.error(`dependency-security: ${reason}`);
    return verdict.pass ? 0 : 1;
}

export function main(argv) {
    try {
        const { command, options } = parseArgs(argv);
        if (command === 'audit') return runAudit(options);
        if (command === 'lockfile-diff') return runLockfileDiff(options);
        throw new InputError('Usage: dependency-security.mjs <audit|lockfile-diff> [options]. See the header of this file.');
    } catch (error) {
        if (!(error instanceof InputError)) throw error;
        console.error(`dependency-security: ${error.message}`);
        return 2;
    }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
    process.exitCode = main(process.argv.slice(2));
}
