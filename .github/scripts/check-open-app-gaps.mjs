#!/usr/bin/env node
/**
 * Open App gap check: finds what the source of each Open App calls or imports from MJ that this
 * MJ does not have. It gives a warning for the app teams; it does not block a change in MJ.
 *
 *   - a migration calls an MJ procedure that does not exist, gives it a parameter it does not
 *     have, or does not give a parameter that has no default;
 *   - app code imports a name that the MJ package does not export.
 *
 * Usage:
 *   node .github/scripts/check-open-app-gaps.mjs --apps-dir <folder> --surface <mj-surface.json>
 *        [--root <repoRoot>] [--out <folder>]
 *
 * `--apps-dir` holds one folder for each app, with its `mj-app.json` at the top. `--surface` is
 * the file that docker/regression/scripts/mj-surface.cjs writes from a database of this MJ.
 * Writes gaps.json and gaps.md to `--out` (default: the current folder).
 * Exit: 0 the check ran (with or without gaps), 2 an input is missing.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { DeclaresType, GapsMarkdown, ImportGaps, NamedImports, ProcedureCallGaps, ProcedureCalls, ProcedureParams } from './lib/open-app-gaps.mjs';

const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SKIPPED_DIRS = new Set(['node_modules', 'dist', '__tests__', '.git']);
const MANIFEST = 'mj-app.json';

/** Every file under `dir` whose name passes `accept`, without the skipped folders. */
function filesUnder(dir, accept, found = []) {
    if (!existsSync(dir)) return found;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
            if (!SKIPPED_DIRS.has(entry.name)) filesUnder(path, accept, found);
        } else if (accept(entry.name)) {
            found.push(path);
        }
    }
    return found;
}

const isAppCode = (name) => /\.tsx?$/.test(name) && !/\.(test|spec|d)\.tsx?$/.test(name);
const isMigration = (name) => name.toLowerCase().endsWith('.sql');

/** The `src` folder of each `@memberjunction/*` workspace package, by package name. */
function packageSourceDirs(root) {
    const manifests = execFileSync('git', ['-C', root, 'ls-files', 'packages/**/package.json'], { encoding: 'utf8' }).split('\n').filter(Boolean);
    const dirs = new Map();
    for (const manifest of manifests) {
        const name = JSON.parse(readFileSync(join(root, manifest), 'utf8')).name;
        if (typeof name === 'string' && name.startsWith('@memberjunction/')) dirs.set(name, join(root, dirname(manifest), 'src'));
    }
    return dirs;
}

/** Adds the joined source text of each imported package that is in the workspace to `sources`. */
function loadSources(imports, dirs, sources) {
    for (const { Package } of imports) {
        if (dirs.has(Package) && !Object.hasOwn(sources, Package)) {
            sources[Package] = filesUnder(dirs.get(Package), isAppCode).map((file) => readFileSync(file, 'utf8')).join('\n');
        }
    }
}

/** The gaps of one app folder, each with the app, its version and the file. */
function gapsOfApp(appDir, manifest, surface, dirs, sources, isTypeName) {
    const tag = (file, gaps) => gaps.map((gap) => ({ App: manifest.name, Version: manifest.version, ...gap, File: relative(appDir, file) }));
    const fromMigrations = filesUnder(join(appDir, 'migrations'), isMigration)
        .flatMap((file) => tag(file, ProcedureCallGaps(ProcedureCalls(readFileSync(file, 'utf8')), surface)));
    const fromCode = filesUnder(appDir, isAppCode).flatMap((file) => {
        const imports = NamedImports(readFileSync(file, 'utf8'));
        loadSources(imports, dirs, sources);
        return tag(file, ImportGaps(imports, sources, isTypeName));
    });
    const firstOfEach = new Map();
    for (const gap of [...fromMigrations, ...fromCode]) {
        const key = `${gap.Rule}|${gap.Object}|${gap.Detail}`;
        if (!firstOfEach.has(key)) firstOfEach.set(key, gap);
    }
    return [...firstOfEach.values()];
}

function main() {
    const { values } = parseArgs({ options: { 'apps-dir': { type: 'string' }, surface: { type: 'string' }, root: { type: 'string' }, out: { type: 'string' } } });
    const root = values.root ? resolve(values.root) : DEFAULT_ROOT;
    if (!values['apps-dir'] || !existsSync(values['apps-dir']) || !values.surface || !existsSync(values.surface)) {
        console.error('check-open-app-gaps: give --apps-dir <folder> and --surface <mj-surface.json>');
        process.exit(2);
    }
    const raw = JSON.parse(readFileSync(values.surface, 'utf8'));
    const surface = { Procedures: Object.fromEntries(Object.entries(raw.Procedures).map(([name, definition]) => [name, ProcedureParams(definition)])) };
    const dirs = packageSourceDirs(root);
    const sources = {};
    let allSources;
    // Reads every MJ package one time, and only when a value import is missing.
    const isTypeName = (name) => {
        allSources ??= [...dirs.values()].map((dir) => filesUnder(dir, isAppCode).map((file) => readFileSync(file, 'utf8')).join('\n')).join('\n');
        return DeclaresType(allSources, name);
    };
    const report = { MJVersion: raw.MJVersion, Commit: execFileSync('git', ['-C', root, 'rev-parse', '--short=10', 'HEAD'], { encoding: 'utf8' }).trim(), Apps: [], Gaps: [] };
    for (const entry of readdirSync(values['apps-dir'], { withFileTypes: true })) {
        const appDir = join(values['apps-dir'], entry.name);
        if (!entry.isDirectory() || !existsSync(join(appDir, MANIFEST))) continue;
        const manifest = JSON.parse(readFileSync(join(appDir, MANIFEST), 'utf8'));
        report.Apps.push(manifest.name);
        report.Gaps.push(...gapsOfApp(appDir, manifest, surface, dirs, sources, isTypeName));
    }
    const out = resolve(values.out ?? '.');
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'gaps.json'), `${JSON.stringify(report, null, 2)}\n`);
    writeFileSync(join(out, 'gaps.md'), GapsMarkdown(report));
    console.log(`check-open-app-gaps: ${report.Gaps.length} gaps in ${new Set(report.Gaps.map((g) => g.App)).size} of ${report.Apps.length} apps (MJ ${report.MJVersion}). Report: ${join(out, 'gaps.md')}`);
}

main();
