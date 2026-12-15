// This is a scheduling hint only. Every consumer still runs the real Turbo build.
import { appendFileSync, copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// At 6.5–9.5 minutes per ~237-task cold build, a quarter of the graph
// amortizes the extra checkout, install and artifact transfer across five workers.
export function shouldShare(tasks, seedKey, indexKey, index) {
    if (!tasks.length || tasks.some(t => !/^[0-9a-f]{16}$/.test(t.hash))) return false;
    if (!seedKey) return true;
    // The seed can advance or be evicted independently of its index.
    if (indexKey !== seedKey.replace(/^turbo-v1-/, 'turbo-index-v1-')) return false;
    const archives = index.trim().split('\n');
    if (!archives.every(name => /^[0-9a-f]{16}\.tar\.zst$/.test(name))) return false;
    const cached = new Set(archives);
    const misses = tasks.filter(t => !cached.has(t.hash + '.tar.zst')).length;
    console.log(`Expected integration build misses: ${misses}/${tasks.length}`);
    return misses >= tasks.length / 4;
}

// Ship just this invocation's compressed entries. The accumulated seed also
// contains unrelated packages and previous versions of the same tasks.
export function stage(tasks, cache, dest) {
    mkdirSync(dest);
    if (!tasks.length) throw new Error('No build tasks to share');
    for (const { hash } of tasks) {
        if (!/^[0-9a-f]{16}$/.test(hash)) throw new Error('Invalid Turbo hash');
        for (const suffix of ['-meta.json', '.tar.zst']) {
            copyFileSync(join(cache, hash + suffix), join(dest, hash + suffix));
        }
    }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    const { tasks } = JSON.parse(readFileSync(process.argv[3], 'utf8'));
    const { SEED_KEY, INDEX_KEY, GITHUB_OUTPUT, RUNNER_TEMP, TURBO_CACHE_DIR } = process.env;
    if (process.argv[2] === 'plan') {
        const index = INDEX_KEY ? readFileSync('.turbo/seed-hashes.txt', 'utf8') : '';
        appendFileSync(GITHUB_OUTPUT, `share=${shouldShare(tasks, SEED_KEY, INDEX_KEY, index)}\n`);
    } else if (process.argv[2] === 'stage') {
        stage(tasks, TURBO_CACHE_DIR, join(RUNNER_TEMP, 'integration-build'));
    } else throw new Error('Expected plan or stage');
}
