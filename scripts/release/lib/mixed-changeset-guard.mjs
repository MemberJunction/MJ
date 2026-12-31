#!/usr/bin/env node
/**
 * Deterministic Mixed-Changeset & Line Bump-Level Guard (#8482).
 *
 * Catches two high-blast-radius changeset hazards BEFORE `changeset version` runs:
 *   1. Mixed ignored + publishable changesets (#8482): When `.changeset/config.json` lists
 *      `"ignore": ["mj_*"]` and a single changeset names both an ignored package (e.g.
 *      `mj_explorer`) and a publishable package (`@memberjunction/*`), `@changesets/assemble-release-plan`
 *      throws `Found mixed changeset`, failing `publish.yml` after merge.
 *   2. Stray `minor` / `major` bump leakage onto patch-only / LTS lines (or unapproved `major`
 *      bumps on any line), plus conflicting duplicate package entries in a single changeset.
 *
 * Pure Node.js stdlib — executable standalone or imported by `release-train.mjs` and CI workflows.
 */

import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const VALID_BUMPS = new Set(['patch', 'minor', 'major']);

export function globToRegExp(pattern) {
    const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
    return new RegExp(`^${escaped}$`);
}

export function parseChangesetFrontmatter(content) {
    const lines = content.split(/\r?\n/);
    const parseErrors = [];
    const entries = [];

    if (lines[0]?.trim() !== '---') {
        return { entries, parseErrors: ['missing opening "---" frontmatter delimiter'] };
    }
    let closingIndex = -1;
    for (let i = 1; i < lines.length; i++) {
        if (lines[i].trim() === '---') {
            closingIndex = i;
            break;
        }
    }
    if (closingIndex === -1) {
        return { entries, parseErrors: ['missing closing "---" frontmatter delimiter'] };
    }

    for (let i = 1; i < closingIndex; i++) {
        const raw = lines[i].trim();
        if (raw === '' || raw.startsWith('#')) continue;
        const m = /^['"]?([^'":\s]+)['"]?\s*:\s*([a-zA-Z]+)\s*(?:#.*)?$/.exec(raw);
        if (!m) {
            parseErrors.push(`line ${i + 1}: unparseable frontmatter entry "${raw}"`);
            continue;
        }
        entries.push({ pkg: m[1], level: m[2].toLowerCase(), line: i + 1 });
    }
    return { entries, parseErrors };
}

export function isPatchOnlyLine(line) {
    return typeof line === 'string' && /(?:^|\/)lts\/[^/]+$/.test(line.trim());
}

export function checkMixedChangesets({
    repoRoot,
    line = 'next',
    allowMajor = false,
    allowMinorOnPatchLine = false,
    onlyFiles = null,
    ignoreConsumedInPreJson = true,
}) {
    const changesetDir = join(repoRoot, '.changeset');
    const configPath = join(changesetDir, 'config.json');
    const prePath = join(changesetDir, 'pre.json');

    let ignoredPatterns = [];
    if (existsSync(configPath)) {
        const cfg = JSON.parse(readFileSync(configPath, 'utf8'));
        if (Array.isArray(cfg.ignore)) {
            ignoredPatterns = cfg.ignore.filter((p) => typeof p === 'string' && p.length > 0);
        }
    }
    const ignoredMatchers = ignoredPatterns.map(globToRegExp);
    const isIgnored = (pkg) => ignoredMatchers.some((rx) => rx.test(pkg));

    let consumedNames = new Set();
    if (ignoreConsumedInPreJson && existsSync(prePath)) {
        try {
            const pre = JSON.parse(readFileSync(prePath, 'utf8'));
            if (pre.mode === 'pre' && Array.isArray(pre.changesets)) {
                consumedNames = new Set(pre.changesets);
            }
        } catch {
            // Fall through and check all changesets if pre.json is unreadable
        }
    }

    const patchOnly = isPatchOnlyLine(line);
    const violations = [];
    const summary = { patch: 0, minor: 0, major: 0 };

    if (!existsSync(changesetDir)) {
        return { ok: true, checkedFiles: 0, ignoredPatterns, isPatchOnly: patchOnly, violations, summary };
    }

    let mdFiles;
    if (Array.isArray(onlyFiles)) {
        mdFiles = onlyFiles
            .map((f) => f.replace(/^\.changeset\//, ''))
            .filter((f) => f.endsWith('.md') && f !== 'README.md');
    } else {
        mdFiles = readdirSync(changesetDir)
            .filter((f) => f.endsWith('.md') && f !== 'README.md')
            .sort();
    }

    let checkedFiles = 0;
    for (const fileName of mdFiles) {
        const id = fileName.replace(/\.md$/, '');
        if (consumedNames.has(id)) continue;

        const fullPath = join(changesetDir, fileName);
        if (!existsSync(fullPath)) continue;
        checkedFiles++;

        const relPath = `.changeset/${fileName}`;
        const content = readFileSync(fullPath, 'utf8');
        const { entries, parseErrors } = parseChangesetFrontmatter(content);

        for (const err of parseErrors) {
            violations.push({ file: relPath, code: 'MALFORMED_FRONTMATTER', message: err });
        }

        const ignoredEntries = [];
        const publishableEntries = [];
        const seenPkgLevels = new Map();

        for (const entry of entries) {
            if (!VALID_BUMPS.has(entry.level)) {
                violations.push({
                    file: relPath,
                    code: 'INVALID_BUMP_LEVEL',
                    message: `"${entry.pkg}": "${entry.level}" is not one of patch|minor|major (line ${entry.line})`,
                });
                continue;
            }

            const prevLevel = seenPkgLevels.get(entry.pkg);
            if (prevLevel !== undefined) {
                violations.push({
                    file: relPath,
                    code: 'DUPLICATE_PACKAGE_ENTRY',
                    message: `"${entry.pkg}" declared multiple times (${prevLevel} and ${entry.level}) in one changeset`,
                });
            } else {
                seenPkgLevels.set(entry.pkg, entry.level);
            }

            if (isIgnored(entry.pkg)) {
                ignoredEntries.push(entry);
            } else {
                publishableEntries.push(entry);
            }

            if (entry.level === 'major' && !allowMajor) {
                violations.push({
                    file: relPath,
                    code: 'UNAPPROVED_MAJOR_BUMP',
                    message: `"${entry.pkg}": major bump requires explicit approval`,
                });
            }

            if (patchOnly && !allowMinorOnPatchLine && entry.level === 'minor') {
                violations.push({
                    file: relPath,
                    code: 'STRAY_MINOR_ON_PATCH_LINE',
                    message: `"${entry.pkg}": minor bump is forbidden on patch-only line "${line}" (must be patch)`,
                });
            }

            if (entry.level in summary) {
                summary[entry.level]++;
            }
        }

        if (ignoredEntries.length > 0 && publishableEntries.length > 0) {
            violations.push({
                file: relPath,
                code: 'MIXED_IGNORED_AND_PUBLISHABLE',
                message:
                    `Found mixed changeset (#8482): combines ignored package(s) [${ignoredEntries.map((e) => e.pkg).join(', ')}] ` +
                    `with publishable package(s) [${publishableEntries.slice(0, 3).map((e) => e.pkg).join(', ')}${publishableEntries.length > 3 ? ', ...' : ''}]. ` +
                    `Remove ignored packages matching .changeset/config.json "ignore" (${ignoredPatterns.join(', ')}) so \`changeset version\` does not crash.`,
            });
        } else if (ignoredEntries.length > 0) {
            violations.push({
                file: relPath,
                code: 'IGNORED_PACKAGE_ONLY',
                message:
                    `Changeset targets only ignored package(s) [${ignoredEntries.map((e) => e.pkg).join(', ')}] matching ` +
                    `.changeset/config.json "ignore" (${ignoredPatterns.join(', ')}). Remove or target a publishable package.`,
            });
        }
    }

    return {
        ok: violations.length === 0,
        checkedFiles,
        ignoredPatterns,
        isPatchOnly: patchOnly,
        violations,
        summary,
    };
}

function parseArgs(argv) {
    const opts = {
        repoRoot: process.cwd(),
        line: 'next',
        allowMajor: false,
        all: false,
        json: false,
        files: null,
    };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--repo-root') opts.repoRoot = argv[++i];
        else if (a === '--line') opts.line = argv[++i];
        else if (a === '--allow-major') opts.allowMajor = true;
        else if (a === '--all') opts.all = true;
        else if (a === '--json') opts.json = true;
        else if (a === '--files') {
            const rawFiles = argv[++i] ?? '';
            opts.files = rawFiles.split(',').map((s) => s.trim()).filter(Boolean);
        } else {
            throw new Error(`unknown argument "${a}"`);
        }
    }
    return opts;
}

const isEntrypoint = (() => {
    if (!process.argv[1]) return false;
    try {
        return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
    } catch {
        return import.meta.url === pathToFileURL(process.argv[1]).href;
    }
})();
if (isEntrypoint) {
    try {
        const opts = parseArgs(process.argv.slice(2));
        const res = checkMixedChangesets({
            repoRoot: opts.repoRoot,
            line: opts.line,
            allowMajor: opts.allowMajor,
            onlyFiles: opts.files,
            ignoreConsumedInPreJson: !opts.all,
        });
        if (opts.json) {
            console.log(JSON.stringify(res, null, 2));
        } else if (res.ok) {
            console.log(
                `✅ Mixed-changeset guard passed (${res.checkedFiles} active changeset(s) checked for line "${opts.line}"; ` +
                    `patch=${res.summary.patch}, minor=${res.summary.minor}, major=${res.summary.major}).`
            );
        } else {
            console.error(`❌ Mixed-changeset guard failed (${res.violations.length} violation(s) on line "${opts.line}"):`);
            for (const v of res.violations) {
                console.error(`::error file=${v.file}::[${v.code}] ${v.message}`);
            }
        }
        process.exit(res.ok ? 0 : 1);
    } catch (err) {
        console.error(`::error::mixed-changeset-guard: ${err.message}`);
        process.exit(2);
    }
}
