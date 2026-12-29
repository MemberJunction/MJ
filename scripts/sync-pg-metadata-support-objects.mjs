#!/usr/bin/env node
/**
 * Keeps the generated section of the PostgreSQL R__RefreshMetadata equal to CodeGen's
 * metadata support objects (`BuildMetadataSupportObjectsSQL` in @memberjunction/codegen-lib).
 *
 *   node scripts/sync-pg-metadata-support-objects.mjs           rewrite the section
 *   node scripts/sync-pg-metadata-support-objects.mjs --check   exit 1 if it is out of date
 *
 * Uses built CodeGenLib (`packages/CodeGenLib/dist`) when available, or falls back to
 * `packages/CodeGenLib/src/Database/providers/postgresql/metadataSupportObjects.ts` when run
 * with `node --import tsx` so PR source guards can check it without building CodeGenLib.
 *
 * WHY. The support objects (the vwSQLColumnsAndEntityFields introspection view and the field-sync
 * routines) used to reach a database only when `mj codegen` ran. A PostgreSQL install brought up
 * by `mj migrate` alone — the supported production path — kept the v5.46 baseline copies forever,
 * so fixes such as #6511 never reached it and R__RefreshMetadata could not run the field sync that
 * CodeGen's own migration SQL relies on (#6570). R__RefreshMetadata now installs them on every
 * migrate. They used to ship by hand in migrations, and drifted ("a sync-by-convention dependency
 * that failed in practice", metadataSupportObjects.ts); this script replaces the convention with a
 * gate: the PG migrations workflow runs --check, so the two cannot differ on `next`.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, relative } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TARGET = join(ROOT, 'migrations-pg/v5/R__RefreshMetadata.pg-only.sql');
const GENERATOR = join(ROOT, 'packages/CodeGenLib/dist/Database/providers/postgresql/metadataSupportObjects.js');
const GENERATOR_SOURCE = join(ROOT, 'packages/CodeGenLib/src/Database/providers/postgresql/metadataSupportObjects.ts');
const BEGIN_MARKER = '-- >>> BEGIN GENERATED: CodeGen metadata support objects (scripts/sync-pg-metadata-support-objects.mjs) — do not edit by hand';
const END_MARKER = '-- <<< END GENERATED: CodeGen metadata support objects';
// The core schema is written as the literal __mj, as CodeGen emits it and as every migrations-pg/v6 file does.
const CORE_SCHEMA = '__mj';

/** Returns the section body CodeGen would install, with a trailing newline. */
async function buildSection() {
    const target = existsSync(GENERATOR) ? GENERATOR : existsSync(GENERATOR_SOURCE) ? GENERATOR_SOURCE : null;
    if (!target) {
        throw new Error(`${relative(ROOT, GENERATOR)} not found. Build CodeGenLib first: cd packages/CodeGenLib && pnpm run build`);
    }
    const { BuildMetadataSupportObjectsSQL } = await import(pathToFileURL(target).href);
    if (typeof BuildMetadataSupportObjectsSQL !== 'function') {
        throw new Error(`${relative(ROOT, target)} does not export BuildMetadataSupportObjectsSQL`);
    }
    return `${BuildMetadataSupportObjectsSQL(CORE_SCHEMA).trim()}\n`;
}

/** Splits the target into [before, section, after] around the markers, or throws naming the problem. */
function splitTarget(text) {
    const start = text.indexOf(BEGIN_MARKER);
    const end = text.indexOf(END_MARKER);
    if (start < 0 || end < 0 || end < start) {
        throw new Error(`${relative(ROOT, TARGET)} must contain the markers, in order:\n  ${BEGIN_MARKER}\n  ${END_MARKER}`);
    }
    const bodyStart = start + BEGIN_MARKER.length + 1; // skip the marker line's newline
    return [text.slice(0, bodyStart), text.slice(bodyStart, end), text.slice(end)];
}

/** Accepts no argument or `--check` alone; anything else is refused, so a mistyped flag never rewrites the file. */
function parseArgs(argv) {
    const unknown = argv.filter((a) => a !== '--check');
    if (unknown.length > 0) {
        throw new Error(`Unknown argument(s): ${unknown.join(' ')}. Usage: node scripts/sync-pg-metadata-support-objects.mjs [--check]`);
    }
    return { check: argv.includes('--check') };
}

async function main() {
    const { check } = parseArgs(process.argv.slice(2));
    const current = readFileSync(TARGET, 'utf8');
    const [before, section, after] = splitTarget(current);
    const expected = await buildSection();
    if (section === expected) {
        console.log(`${relative(ROOT, TARGET)}: generated section matches CodeGenLib.`);
        return;
    }
    if (check) {
        console.error(`::error file=${relative(ROOT, TARGET)}::The generated metadata support objects section differs from ` +
            `CodeGenLib's BuildMetadataSupportObjectsSQL. Run: node scripts/sync-pg-metadata-support-objects.mjs`);
        process.exitCode = 1;
        return;
    }
    writeFileSync(TARGET, before + expected + after);
    console.log(`${relative(ROOT, TARGET)}: generated section rewritten from CodeGenLib.`);
}

main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
});
