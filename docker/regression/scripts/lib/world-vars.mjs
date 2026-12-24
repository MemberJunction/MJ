#!/usr/bin/env node
/**
 * Zero-dependency helper for substituting `{{world.<dotted.path>}}` tokens in
 * Docker regression goals, startUrls, suite names, test metadata directories,
 * and script strings from a `world-manifest.json` file.
 *
 * Lives under `docker/regression/scripts/lib/` so it is both bind-mounted into
 * the test-runner container via `./scripts:/app/docker/regression/scripts:ro`
 * and copied into standalone images by `Dockerfile.test-runner`.
 *
 * Contract:
 *   - When no manifest is provided (null/undefined and WORLD_MANIFEST_PATH unset),
 *     inputs pass through untouched.
 *   - When a manifest IS provided, unknown `{{world.*}}` keys fail closed (throw / exit 1).
 *
 * CLI usage:
 *   node docker/regression/scripts/lib/world-vars.mjs --world-manifest <path> --validate
 *   node docker/regression/scripts/lib/world-vars.mjs --world-manifest <path> --input "http://localhost:4200?id={{world.records.mj.queries.smoke}}"
 *   node docker/regression/scripts/lib/world-vars.mjs --world-manifest <path> --file ./goal.json
 *   node docker/regression/scripts/lib/world-vars.mjs --world-manifest <path> --dir ./metadata-optional/regression-test --out-dir /tmp/reg-substituted
 */
import { closeSync, cpSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const PLACEHOLDER_RE = /\{\{\s*world\.([A-Za-z0-9_.-]+)\s*\}\}/g;
const TEXT_EXTENSIONS = new Set(['.json', '.mjs', '.cjs', '.js', '.ts', '.md', '.txt']);

function isPlainObject(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getCaseInsensitive(obj, key) {
    if (Object.prototype.hasOwnProperty.call(obj, key)) {
        return obj[key];
    }
    const lower = key.toLowerCase();
    const match = Object.keys(obj).find((k) => k.toLowerCase() === lower);
    return match !== undefined ? obj[match] : undefined;
}

function resolveFromFlatMap(map, segments) {
    const full = segments.join('.');
    const prefixed = `world.${full}`;
    if (Object.prototype.hasOwnProperty.call(map, prefixed)) {
        return { found: true, value: map[prefixed] };
    }
    if (Object.prototype.hasOwnProperty.call(map, full)) {
        return { found: true, value: map[full] };
    }
    for (let len = segments.length - 1; len >= 1; len -= 1) {
        const candidate = segments.slice(0, len).join('.');
        const prefixedCandidate = `world.${candidate}`;
        const key = Object.prototype.hasOwnProperty.call(map, prefixedCandidate)
            ? prefixedCandidate
            : Object.prototype.hasOwnProperty.call(map, candidate)
                ? candidate
                : undefined;
        if (key !== undefined) {
            let current = map[key];
            for (const prop of segments.slice(len)) {
                if (!isPlainObject(current)) {
                    return { found: false, value: undefined };
                }
                current = getCaseInsensitive(current, prop);
            }
            return { found: current !== undefined, value: current };
        }
    }
    return { found: false, value: undefined };
}

function resolveWorldPath(dottedPath, manifest) {
    const segments = dottedPath.split('.').filter(Boolean);
    if (segments.length === 0) {
        return undefined;
    }
    const head = segments[0].toLowerCase();
    const rest = segments.slice(1);
    const identities = getCaseInsensitive(manifest, 'Identities');
    const records = getCaseInsensitive(manifest, 'Records');
    const layer = getCaseInsensitive(manifest, 'Layer');

    if (head === 'identities' && isPlainObject(identities) && rest.length > 0) {
        const hit = resolveFromFlatMap(identities, rest);
        if (!hit.found) {
            return undefined;
        }
        return isPlainObject(hit.value) ? getCaseInsensitive(hit.value, 'UserId') : hit.value;
    }
    if (head === 'records' && isPlainObject(records) && rest.length > 0) {
        const hit = resolveFromFlatMap(records, rest);
        if (!hit.found) {
            return undefined;
        }
        return isPlainObject(hit.value) ? getCaseInsensitive(hit.value, 'Id') : hit.value;
    }
    if (head === 'layer' && isPlainObject(layer) && rest.length > 0) {
        let current = layer;
        for (const seg of rest) {
            if (!isPlainObject(current)) {
                return undefined;
            }
            current = getCaseInsensitive(current, seg);
        }
        return current;
    }
    if (head === 'schemaversion' && rest.length === 0) {
        return getCaseInsensitive(manifest, 'SchemaVersion');
    }
    if (head === 'generatedat' && rest.length === 0) {
        return getCaseInsensitive(manifest, 'GeneratedAt');
    }
    return undefined;
}

/**
 * Reads and minimally validates a world-manifest.json file.
 */
export function loadWorldManifest(manifestPath) {
    const raw = readFileSync(manifestPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!isPlainObject(parsed)) {
        throw new Error(`Invalid world manifest at '${manifestPath}': expected JSON object`);
    }
    const version = getCaseInsensitive(parsed, 'SchemaVersion');
    if (version !== 1) {
        throw new Error(`Invalid world manifest at '${manifestPath}': expected schemaVersion 1, got ${String(version)}`);
    }
    return parsed;
}

/**
 * Substitutes `{{world.*}}` placeholders in strings, arrays, or plain objects.
 * Passes input through untouched when `manifest` is null/undefined.
 * Throws (fails closed) on unknown keys when `manifest` is provided.
 */
export function substituteWorldVars(input, manifest) {
    if (!manifest) {
        return input;
    }
    if (typeof input === 'string') {
        return input.replace(PLACEHOLDER_RE, (_raw, dottedPath) => {
            const value = resolveWorldPath(dottedPath, manifest);
            if (value === undefined || value === null) {
                throw new Error(`Unresolved world manifest variable '{{world.${dottedPath}}}'`);
            }
            return typeof value === 'object' ? JSON.stringify(value) : String(value);
        });
    }
    if (Array.isArray(input)) {
        return input.map((item) => substituteWorldVars(item, manifest));
    }
    if (isPlainObject(input)) {
        const out = {};
        for (const [k, v] of Object.entries(input)) {
            out[k] = substituteWorldVars(v, manifest);
        }
        return out;
    }
    return input;
}

function substituteTextContent(raw, ext, manifest) {
    PLACEHOLDER_RE.lastIndex = 0;
    if (!PLACEHOLDER_RE.test(raw)) {
        PLACEHOLDER_RE.lastIndex = 0;
        return { content: raw, changed: false };
    }
    PLACEHOLDER_RE.lastIndex = 0;
    if (ext === '.json') {
        const parsed = JSON.parse(raw);
        const replaced = substituteWorldVars(parsed, manifest);
        return { content: `${JSON.stringify(replaced, null, 2)}\n`, changed: true };
    }
    return { content: substituteWorldVars(raw, manifest), changed: true };
}

/**
 * Recursively copies `srcDir` into `outDir` and substitutes `{{world.*}}` tokens
 * in text and JSON files without mutating `srcDir`. JSON files are parsed and
 * re-serialized so substituted characters are always properly JSON-escaped.
 */
export function substituteWorldVarsInDir(srcDir, outDir, manifest) {
    mkdirSync(outDir, { recursive: true });
    if (!manifest) {
        cpSync(srcDir, outDir, { recursive: true });
        return { filesProcessed: 0, filesSubstituted: 0 };
    }
    let filesProcessed = 0;
    let filesSubstituted = 0;
    for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
        const name = entry.name;
        const srcPath = join(srcDir, name);
        const destPath = join(outDir, name);
        if (entry.isDirectory()) {
            const child = substituteWorldVarsInDir(srcPath, destPath, manifest);
            filesProcessed += child.filesProcessed;
            filesSubstituted += child.filesSubstituted;
            continue;
        }
        if (!entry.isFile() && !entry.isSymbolicLink()) {
            continue;
        }
        const ext = extname(name).toLowerCase();
        const fd = openSync(srcPath, 'r');
        let isDir = false;
        try {
            const st = fstatSync(fd);
            if (st.isDirectory()) {
                isDir = true;
            } else if (st.isFile()) {
                filesProcessed += 1;
                if (!TEXT_EXTENSIONS.has(ext)) {
                    writeFileSync(destPath, readFileSync(fd), { mode: st.mode });
                } else {
                    const raw = readFileSync(fd, 'utf8');
                    const substituted = substituteTextContent(raw, ext, manifest);
                    writeFileSync(destPath, substituted.content, 'utf8');
                    if (substituted.changed) {
                        filesSubstituted += 1;
                    }
                }
            }
        } finally {
            closeSync(fd);
        }
        if (isDir) {
            const child = substituteWorldVarsInDir(srcPath, destPath, manifest);
            filesProcessed += child.filesProcessed;
            filesSubstituted += child.filesSubstituted;
        }
    }
    return { filesProcessed, filesSubstituted };
}

/**
 * Resolves `WORLD_MANIFEST_PATH` (or explicit `manifestPath`) from `env` and
 * substitutes `{{world.*}}` placeholders when set.
 */
export function substituteWorldVarsFromEnv(input, env = process.env, explicitPath = undefined) {
    const manifestPath = explicitPath || env.WORLD_MANIFEST_PATH;
    if (!manifestPath) {
        return input;
    }
    const manifest = loadWorldManifest(manifestPath);
    return substituteWorldVars(input, manifest);
}

function parseArgs(argv) {
    const opts = { validate: false };
    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        if (arg === '--world-manifest') {
            opts.manifestPath = argv[++i];
        } else if (arg === '--input') {
            opts.input = argv[++i];
        } else if (arg === '--file') {
            opts.file = argv[++i];
        } else if (arg === '--dir') {
            opts.dir = argv[++i];
        } else if (arg === '--out-dir') {
            opts.outDir = argv[++i];
        } else if (arg === '--validate') {
            opts.validate = true;
        } else {
            throw new Error(`Unknown argument: ${arg}`);
        }
    }
    return opts;
}

function runCli() {
    const opts = parseArgs(process.argv.slice(2));
    const manifestPath = opts.manifestPath || process.env.WORLD_MANIFEST_PATH;
    if (opts.validate) {
        if (!manifestPath) {
            process.exit(0);
        }
        loadWorldManifest(manifestPath);
        process.exit(0);
    }
    const manifest = manifestPath ? loadWorldManifest(manifestPath) : null;
    if (opts.dir) {
        if (!opts.outDir) {
            throw new Error('--dir requires --out-dir <path>');
        }
        const summary = substituteWorldVarsInDir(opts.dir, opts.outDir, manifest);
        process.stdout.write(`${JSON.stringify(summary)}\n`);
        return;
    }
    if (opts.file) {
        const content = readFileSync(opts.file, 'utf8');
        process.stdout.write(substituteWorldVars(content, manifest));
        return;
    }
    if (opts.input !== undefined) {
        process.stdout.write(substituteWorldVars(opts.input, manifest));
        return;
    }
    throw new Error('Specify --validate, --input <string>, --file <path>, or --dir <src> --out-dir <dest>');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
    try {
        runCli();
    } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exit(1);
    }
}
