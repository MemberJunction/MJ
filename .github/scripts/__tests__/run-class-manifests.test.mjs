import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import { runManifests } from '../../../scripts/run-class-manifests.mjs';

const scripts = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')).scripts;
const ordered = [
    'server-bootstrap', 'server-bootstrap-lite', 'ng-bootstrap', 'ng-bootstrap-lite',
    'api', 'explorer', 'a2a-server', 'mcp-server', 'codegen-api',
].map(name => 'mj:manifest:' + name);

describe('class manifest scheduler', () => {
    it('runs every root manifest once in serial order by default', async () => {
        const events = [];
        await runManifests(undefined, async name => {
            events.push(name);
            await setImmediate();
            events.push(name);
        });
        expect(events).toEqual(ordered.flatMap(name => [name, name]));
        expect(Object.keys(scripts).filter(key => key.startsWith('mj:manifest:')).sort()).toEqual([...ordered].sort());
        expect(scripts['mj:manifest']).toBe('node scripts/run-class-manifests.mjs');
    });

    it('bounds parallelism and waits for all bootstrap outputs before consumers', async () => {
        let active = 0;
        let peak = 0;
        const completed = [];
        await runManifests('3', async name => {
            if (!name.includes('bootstrap')) expect(completed).toEqual(expect.arrayContaining(ordered.slice(0, 4)));
            peak = Math.max(++active, peak);
            await setImmediate();
            completed.push(name);
            active--;
        });
        expect(peak).toBe(3);
        expect(completed.sort()).toEqual([...ordered].sort());
    });

    it('propagates failure after in-flight writers finish and starts no further commands', async () => {
        const failure = new Error('manifest failed');
        const started = [];
        const finished = [];
        await expect(runManifests('3', async name => {
            started.push(name);
            if (name === ordered[1]) throw failure;
            await setImmediate();
            finished.push(name);
        })).rejects.toBe(failure);
        expect(started).toEqual(ordered.slice(0, 3));
        expect(finished).toEqual([ordered[0], ordered[2]]);
    });

    it.each(['0', '-1', '2.5', 'abc'])('rejects invalid concurrency %s', async value => {
        await expect(runManifests(value, () => {})).rejects.toThrow('positive integer');
    });
});
