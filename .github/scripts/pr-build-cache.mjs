// Turbo always resolves every task by its own hash. The shared next seed and
// private PR delta carry build archives only, never run summaries or tests.
import {
    appendFileSync, closeSync, constants, copyFileSync, existsSync, fstatSync, lstatSync, mkdirSync, openSync,
    readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// In the 41-pair replay 96 MiB retained >99% of modeled repeat hits.
// Bound the total separately in next's cleanup job (see docs/performance/ci).
const CAP = 96 * 1024 * 1024;
// Retain the previous upper bound on a full next seed. Current builds are
// much smaller. Limit the PR delta separately as many can coexist.
const SEED_CAP = 3072 * 1024 * 1024;
const HASH = /^[0-9a-f]{16}$/;
const suffixes = ['-meta.json', '.tar.zst'];
const readJson = file => JSON.parse(readFileSync(file, 'utf8'));

function pair(dir, hash, cap = CAP) {
    try {
        const [meta, archive] = suffixes.map(s => lstatSync(join(dir, hash + s)));
        if (!meta.isFile() || !archive.isFile() || !archive.size || meta.size + archive.size > cap) return;
        const data = readJson(join(dir, hash + '-meta.json'));
        if (data.hash !== hash || !Number.isSafeInteger(data.duration) || data.duration < 0) return;
        return { hash, bytes: meta.size + archive.size, duration: data.duration };
    } catch {
        // Missing companion, unreadable file or malformed metadata. Build cold.
    }
}

// Check for accidental corruption in transit. The isolation boundary is
// the PR ref, not this digest (which travels with the archive).
const digestSize = 64;
// Read the same file we checked, even if a cache entry disappears during
// restoration. Missing or invalid digests should only cost that entry.
function readDigest(file) {
    let fd;
    try {
        fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        const stat = fstatSync(fd);
        if (stat.isFile() && stat.size === digestSize) return readFileSync(fd, 'utf8');
    } catch {
        return undefined;
    } finally {
        if (fd !== undefined) closeSync(fd);
    }
}

function digest(dir, hash) {
    const sha = createHash('sha256');
    for (const suffix of suffixes) sha.update(readFileSync(join(dir, hash + suffix)));
    return sha.digest('hex');
}

function copyPair(src, dest, hash) {
    const copied = [];
    try {
        for (const suffix of suffixes) {
            const file = hash + suffix;
            copyFileSync(join(src, file), join(dest, file), constants.COPYFILE_EXCL);
            copied.push(join(dest, file));
        }
    } catch (error) {
        for (const file of copied) rmSync(file, { force: true });
        throw error;
    }
}

export function restore({ dir, cache, imported }) {
    const hashes = [];
    let bytes = 0;
    if (lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
        mkdirSync(cache, { recursive: true });
        for (const file of readdirSync(dir)) {
            const hash = /^([0-9a-f]{16})\.tar\.zst$/.exec(file)?.[1];
            if (!hash || suffixes.some(s => lstatSync(join(cache, hash + s), { throwIfNoEntry: false }))) continue;
            const entry = pair(dir, hash);
            if (!entry || bytes + entry.bytes + digestSize > CAP) continue;
            const checksum = readDigest(join(dir, hash + '.sha256'));
            if (!checksum || checksum !== digest(dir, hash)) continue;
            copyPair(dir, cache, hash);
            hashes.push(hash);
            bytes += entry.bytes + digestSize;
        }
    }
    writeFileSync(imported, JSON.stringify(hashes));
    console.log(`PR build cache imported ${hashes.length} entries (${bytes} bytes).`);
}

// Full builds run Turbo twice around manifest generation. The second phase
// can both replay a first-phase miss and produce another hash for the same
// package. The planner's later dry run cannot tell us which hashes ran.
function buildHashes(runs) {
    const hashes = new Map();
    for (const file of readdirSync(runs).filter(f => f.endsWith('.json')).sort()) {
        for (const task of readJson(join(runs, file)).tasks) {
            const { hash, cache } = task;
            if (task.task !== 'build' || task.execution?.exitCode !== 0 ||
                typeof hash !== 'string' || !HASH.test(hash)) continue;
            if (cache?.status === 'MISS') hashes.set(hash, false);
            if (cache?.status === 'HIT' && !hashes.has(hash)) hashes.set(hash, cache.source === 'LOCAL');
        }
    }
    return hashes;
}

function select(entries, cap) {
    // Turbo's metadata records the original compile time even on a warm hit.
    // Prefer the largest expected savings per byte, with stable tie-breaking.
    entries.sort((a, b) => b.duration / b.bytes - a.duration / a.bytes || a.hash.localeCompare(b.hash));
    const selected = [];
    let bytes = 0;
    for (const entry of entries) {
        if (bytes + entry.bytes > cap) continue;
        selected.push(entry.hash);
        bytes += entry.bytes;
    }
    return { selected, bytes };
}

// On overflow, recompiling the few tasks that did not fit can change their
// measured cost. Avoid rotating a nearly identical archive just because of
// timing noise. Include the restored set so missing entries get repaired.
function selectionDigest(entries, hashes, cap) {
    const active = entries.map(entry => entry.hash).sort();
    return createHash('sha256').update(JSON.stringify([cap, active, [...hashes].sort()])).digest('hex');
}

// Backstops run the full graph. Publish both phases as soon as the manifest
// gates pass. The shard planner runs later and must not be a prerequisite.
export function seedNext({ cache, runs }, cap = SEED_CAP) {
    const entries = [...buildHashes(runs).keys()].map(hash => pair(cache, hash, cap)).filter(Boolean);
    const { selected, bytes } = select(entries, cap);
    if (!selected.length) throw new Error('No usable build entries. Preserve the previous next seed.');
    const keep = new Set(selected.flatMap(hash => suffixes.map(s => hash + s)));
    // Only remove recognized Turbo files, never an unrelated file or directory.
    for (const file of readdirSync(cache)) {
        if (/^[a-f0-9]{16}(?:-meta\.json|\.tar\.zst)$/.test(file) && !keep.has(file)) {
            rmSync(join(cache, file), { force: true });
        }
    }
    console.log(`Next build seed includes ${selected.length} entries (${bytes} bytes).`);
    return selected.map(hash => hash + '.tar.zst').sort();
}

export function stage({ dir, cache, imported, seed, runs }, cap = CAP) {
    const trusted = new Set(readFileSync(seed, 'utf8').split('\n'));
    const prior = new Set(existsSync(imported) ? readJson(imported) : []);
    const current = buildHashes(runs);
    // The planner only compacts the trusted snapshot. Drop inactive PR hashes
    // here so the run-scoped handoff doesn't carry them to every test shard.
    for (const hash of prior) {
        if (typeof hash !== 'string' || !HASH.test(hash) || current.has(hash) || trusted.has(hash + '.tar.zst')) continue;
        for (const suffix of suffixes) rmSync(join(cache, hash + suffix), { force: true });
    }

    const entries = [...current.keys()].filter(hash => !trusted.has(hash + '.tar.zst'))
        .map(hash => pair(cache, hash)).filter(Boolean)
        .map(entry => ({ ...entry, bytes: entry.bytes + digestSize }));
    const { selected, bytes } = select(entries, cap);
    const isReused = hash => prior.has(hash) && current.get(hash);
    const reused = entries.filter(e => isReused(e.hash)).length;
    const stamp = join(dir, 'selection.sha256');
    const overflow = selected.length < entries.length;
    const unchanged = overflow && prior.size > 0 && reused === prior.size &&
        readDigest(stamp) === selectionDigest(entries, prior, cap);
    const save = !unchanged && selected.some(hash => !isReused(hash));
    let stagedBytes = bytes;
    rmSync(dir, { recursive: true, force: true });
    if (save) {
        mkdirSync(dir);
        if (overflow && bytes + digestSize <= cap) {
            writeFileSync(stamp, selectionDigest(entries, selected, cap));
            stagedBytes += digestSize;
        }
        for (const hash of selected) {
            copyPair(cache, dir, hash);
            writeFileSync(join(dir, hash + '.sha256'), digest(cache, hash));
        }
    }
    return { save, reused, available: entries.length, selected: selected.length, bytes: stagedBytes };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    const { RUNNER_TEMP, TURBO_CACHE_DIR, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY } = process.env;
    const paths = {
        dir: join(RUNNER_TEMP, 'pr-build-cache'), imported: join(RUNNER_TEMP, 'pr-build-imported.json'),
        seed: join(RUNNER_TEMP, 'restored-builds.txt'), cache: TURBO_CACHE_DIR, runs: '.turbo/runs',
    };
    if (process.argv[2] === 'restore') {
        restore(paths);
    } else if (process.argv[2] === 'stage') {
        const { save, reused, available, selected, bytes } = stage(paths);
        const message = `PR build cache reused ${reused} of ${available} non-seed build hashes. ` +
            (save ? `Staged ${selected} entries (${(bytes / 1048576).toFixed(1)} MiB).` : 'No new entries to save.');
        console.log(message);
        if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, message + '\n');
        appendFileSync(GITHUB_OUTPUT, `save=${save}\n`);
    } else if (process.argv[2] === 'seed') {
        writeFileSync('.turbo/seed-hashes.txt', seedNext(paths).join('\n') + '\n');
        appendFileSync(GITHUB_OUTPUT, 'ready=true\n');
    } else throw new Error('Expected restore, stage or seed');
}
