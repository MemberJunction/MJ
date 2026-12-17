import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { restore, stage, seedNext } from '../pr-build-cache.mjs';

const [base, warm, stale, first, post, other] = 'abcdef'.split('').map(c => c.repeat(16));
const archive = h => h + '.tar.zst';
const meta = h => h + '-meta.json';
const names = (...hashes) => hashes.flatMap(h => [archive(h), meta(h)]).sort();
const build = (hash, status = 'MISS') => ({
    hash, task: 'build', taskId: 'pkg#build', execution: { exitCode: 0 },
    cache: status === 'HIT' ? { status, source: 'LOCAL' } : { status },
});

function pair(dir, hash, data = 'archive', duration = 20) {
    writeFileSync(join(dir, archive(hash)), data);
    const metadata = JSON.stringify({ hash, duration });
    writeFileSync(join(dir, meta(hash)), metadata);
    if (dir.endsWith('pr-build-cache')) {
        writeFileSync(join(dir, hash + '.sha256'), createHash('sha256').update(metadata).update(data).digest('hex'));
    }
}

describe('same-PR build cache', () => {
    let root, paths;
    beforeEach(() => {
        root = mkdtempSync(join(tmpdir(), 'pr-build-'));
        paths = {
            dir: join(root, 'pr-build-cache'), cache: join(root, 'cache'), runs: join(root, 'runs'),
            seed: join(root, 'restored-builds.txt'), imported: join(root, 'imported.json'),
        };
        for (const dir of [paths.dir, paths.cache, paths.runs]) mkdirSync(dir);
        writeFileSync(paths.seed, archive(base) + '\n');
    });
    afterEach(() => rmSync(root, { recursive: true, force: true }));
    const summary = (phase, ...tasks) => writeFileSync(join(paths.runs, phase + '.json'), JSON.stringify({ tasks }));

    it('never replaces either half of a seed pair and ignores broken or unexpected restored files', () => {
        const { cache, dir } = paths;
        pair(cache, base, 'trusted');
        pair(dir, base, 'duplicate');
        pair(dir, warm);
        pair(dir, stale);
        writeFileSync(join(dir, meta(stale)), JSON.stringify({ hash: warm, duration: 1 }));
        writeFileSync(join(dir, archive(first)), 'missing metadata');
        pair(dir, post);
        writeFileSync(join(cache, meta(post)), 'trusted');
        symlinkSync(join(dir, archive(warm)), join(dir, archive(other)));
        writeFileSync(join(dir, meta(other)), JSON.stringify({ hash: other, duration: 10 }));
        pair(dir, 'bogus');
        restore(paths);
        expect(readdirSync(cache).sort()).toEqual([...names(base, warm), meta(post)].sort());
        expect(readFileSync(join(cache, archive(base)), 'utf8')).toBe('trusted');
    });

    it('rejects a damaged archive or missing checksum without losing intact hits', () => {
        for (const hash of [first, warm, post]) pair(paths.cache, hash);
        summary('main', build(first), build(warm), build(post));
        expect(stage(paths).save).toBe(true);
        writeFileSync(join(paths.dir, archive(first)), 'truncated');
        rmSync(join(paths.dir, post + '.sha256'));
        const empty = join(root, 'empty');
        restore({ ...paths, cache: empty });
        expect(readdirSync(empty).sort()).toEqual(names(warm));
    });

    it('skips a linked or overlong digest without losing the other builds', () => {
        for (const hash of [first, warm, post]) pair(paths.dir, hash);
        // All three entries have different metadata hashes, so a linked
        // checksum must point at the original value to exercise this path.
        const file = join(paths.dir, first + '.sha256');
        const outside = join(root, 'original');
        writeFileSync(outside, readFileSync(file));
        rmSync(file);
        symlinkSync(outside, file);
        writeFileSync(join(paths.dir, post + '.sha256'), '0'.repeat(65));
        restore(paths);
        expect(readdirSync(paths.cache).sort()).toEqual(names(warm));
    });

    it('combines active local hits and both build phases, dropping inactive imports before handoff', () => {
        const { dir, cache } = paths;
        pair(cache, base);
        pair(dir, warm);
        pair(dir, stale);
        writeFileSync(join(dir, 'junk'), 'unused');
        restore(paths);
        for (const hash of [first, post, other]) pair(cache, hash);
        summary('main', build(base, 'HIT'), build(warm, 'HIT'), build(first), { ...build(other), task: 'test' });
        summary('post', build(first, 'HIT'), build(post), { ...build(other), execution: { exitCode: 1 } });
        expect(stage(paths)).toMatchObject({ save: true, reused: 1, available: 3, selected: 3 });
        expect(readdirSync(dir).sort()).toEqual([
            ...names(warm, first, post), ...[warm, first, post].map(h => h + '.sha256'),
        ].sort());
        expect(readdirSync(cache).sort()).toEqual(names(base, warm, first, post, other));
        expect(readFileSync(paths.seed, 'utf8')).toBe(archive(base) + '\n');
    });

    it('skips immutable uploads when all selected entries were restored', () => {
        pair(paths.dir, warm);
        pair(paths.dir, stale);
        restore(paths);
        summary('main', build(warm, 'HIT'));
        expect(stage(paths)).toMatchObject({ save: false, reused: 1 });
        expect(existsSync(paths.dir)).toBe(false);
    });

    it('starts without a prior restore and budgets both files by compile time per byte', () => {
        rmSync(paths.dir, { recursive: true });
        pair(paths.cache, warm, 'archive', 10);
        pair(paths.cache, first, 'archive', 20);
        pair(paths.cache, post, 'x'.repeat(200), 9999);
        const bytes = 64 + names(first).reduce((sum, file) => sum + readFileSync(join(paths.cache, file)).length, 0);
        summary('main', build(warm), build(first), build(post));
        expect(stage(paths, bytes)).toMatchObject({ save: true, bytes, selected: 1 });
        expect(readdirSync(paths.dir).sort()).toEqual([...names(first), first + '.sha256'].sort());
    });

    it.each(['same', 'changed', 'damaged'])('handles a %s working set after hitting the cap', scenario => {
        const { dir, cache } = paths;
        pair(cache, first, 'archive', 30);
        pair(cache, post, 'archive', 10);
        summary('main', build(first), build(post));
        const cap = names(first).reduce((sum, file) => sum + readFileSync(join(cache, file)).length, 128);
        expect(stage(paths, cap)).toMatchObject({ save: true, selected: 1, bytes: cap });
        expect(existsSync(join(dir, archive(first)))).toBe(true);

        rmSync(cache, { recursive: true });
        if (scenario === 'damaged') rmSync(join(dir, archive(first)));
        restore(paths);
        if (scenario === 'damaged') pair(cache, first);
        // A newly measured duration reverses the ranking on the second run.
        const second = scenario === 'changed' ? other : post;
        pair(cache, second, 'archive', 90);
        summary('main', build(first, scenario === 'damaged' ? 'MISS' : 'HIT'), build(second));
        expect(stage(paths, cap).save).toBe(scenario !== 'same');
    });

    it('publishes both build phases and remote hits, excluding superseded archives and tests', () => {
        for (const hash of [first, warm, base, post, stale, other]) pair(paths.cache, hash);
        summary('main', build(first), build(base, 'HIT'), { ...build(warm), cache: { status: 'HIT', source: 'REMOTE' } });
        summary('post', build(first, 'HIT'), build(post), { ...build(other), task: 'test' });
        expect(seedNext(paths)).toEqual([first, warm, base, post].map(archive).sort());
        expect(readdirSync(paths.cache).sort()).toEqual(names(first, warm, base, post));
    });

    it('keeps the fallback intact if the current seed is empty or cannot fit an entry', () => {
        pair(paths.cache, base);
        expect(() => seedNext(paths)).toThrow(/No usable/);
        summary('main', build(base));
        expect(() => seedNext(paths, 1)).toThrow(/No usable/);
        expect(readdirSync(paths.cache).sort()).toEqual(names(base));
    });

    it('does not promote malformed, partial, skipped or non-build artifacts', () => {
        pair(paths.cache, warm);
        writeFileSync(join(paths.cache, meta(warm)), 'invalid');
        writeFileSync(join(paths.cache, archive(first)), 'partial');
        pair(paths.cache, post);
        pair(paths.cache, other);
        summary('main', build(warm), build(first), build(post, 'BYPASS'), { ...build(other), task: 'test:types' }, build('../bad'));
        expect(stage(paths)).toMatchObject({ save: false, available: 0 });
    });
});
