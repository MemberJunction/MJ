import { describe, expect, it } from 'vitest';
import { collect, compare, measure, report } from '../ci-performance.mjs';

const stamp = seconds => new Date(Date.UTC(2026, 11, 15) + seconds * 1000).toISOString();
const window = (start, end) => ({ started_at: stamp(start), completed_at: stamp(end), conclusion: 'success' });
const run = id => ({
    id, created_at: stamp(0), updated_at: stamp(600), event: 'push',
    head_branch: 'next', run_attempt: 1, conclusion: 'success',
});
const job = (name, start, end, phase = 'Run unit tests') => ({
    name, ...window(start, end), steps: [{ name: phase, ...window(start + 20, end - 5) }],
});
const page = (...jobs) => ({ total_count: jobs.length, jobs });
const workers = [
    job('Unit tests (shard 1/2)', 100, 400),
    job('Unit tests (shard 2/2)', 105, 575),
];

describe('Actions job measurements', () => {
    it('sums overlapping runners but measures wall time once and uses the slowest test step', () => {
        const sample = measure(run(7), page(...workers, { name: 'Other', conclusion: 'skipped' }));
        expect(sample.metrics).toEqual({
            'Workflow elapsed': 600, 'Runner time': 770, 'Slowest unit test step': 445,
        });
        expect(measure(run(8), page(...workers.slice().reverse())).shape).toBe(sample.shape);
    });

    it('distinguishes the ordered client, parallel SQL Server workers and PostgreSQL', () => {
        const stage = 'Run integration tier (mj test)';
        const jobs = [
            job('SQL Server deterministic (1)', 100, 300, stage),
            job('SQL Server deterministic (2)', 100, 320, stage),
            job('SQL Server deterministic (client)', 100, 350, stage),
            job('Integration (PostgreSQL, deterministic)', 100, 450, stage),
        ];
        expect(measure(run(1), page(...jobs)).metrics).toMatchObject({
            'Slowest SQL Server test step': 195, 'SQL client tests': 225, 'PostgreSQL tests': 325,
        });
        jobs[1].steps[0].conclusion = 'skipped';
        expect(measure(run(1), page(...jobs)).metrics).not.toHaveProperty('Slowest SQL Server test step');
    });

    it('rejects an incomplete page or clock error and excludes failed and empty runs', () => {
        expect(() => measure(run(1), { ...page(...workers), total_count: 101 })).toThrow(/Incomplete/);
        expect(() => measure(run(1), page(job('Build', 200, 1)))).toThrow(/timestamps/);
        expect(() => measure({ ...run(1), updated_at: null }, page(...workers))).toThrow(/timestamps/);
        expect(measure(run(1), page({ ...workers[0], conclusion: 'failure' }))).toBeNull();
        expect(measure(run(1), page())).toBeNull();
    });
});

describe('Comparable workflow history', () => {
    it('keeps the newest active job layout, skips duplicates, reruns, other events and non-green runs', async () => {
        const runs = [
            { ...run(15), run_attempt: 2 }, { ...run(14), head_branch: 'lts/6' },
            { ...run(13), event: 'pull_request' }, { ...run(12), conclusion: 'failure' },
            run(11), run(11), run(10), ...Array.from({ length: 9 }, (_, i) => run(9 - i)),
        ];
        const calls = [];
        const samples = await collect('test.yml', path => {
            calls.push(path);
            if (path.startsWith('workflows/')) return { workflow_runs: runs };
            if (path.startsWith('runs/10/')) return page(...workers, job('Extra job', 0, 60));
            return page(...workers);
        });
        expect(samples.map(s => s.id)).toEqual([11, 9, 8, 7, 6, 5, 4, 3]);
        expect(calls).toHaveLength(10);
        expect(calls[0]).toContain('branch=next&event=push&status=success');
        expect(calls[1]).toMatch(/^runs\/11\/attempts\/1\/jobs/);
        expect(report('Unit', samples.slice(0, 7), 'https://example.org').markdown).toContain('7 of 8');
    });

    const observed = times => times.map((seconds, i) => ({
        id: 20 - i, metrics: { 'Workflow elapsed': seconds, 'Runner time': seconds },
    }));

    it('flags sustained changes only when both absolute and relative thresholds are exceeded', () => {
        const points = observed([600, 1, 605, 500, 400, 500, 510, 900]);
        const { markdown, flags } = report('Unit', points, 'https://example.org');
        expect(flags).toEqual(['Workflow elapsed']);
        expect(markdown).toContain('**Review +100s**');
        expect(markdown).toContain('https://example.org/actions/runs/20');
        expect(compare(observed([2000, 500, 500, 500, 500, 500, 500, 500])).some(r => r.flag)).toBe(false);
        expect(compare(observed([80, 80, 80, 50, 50, 50, 50, 50])).some(r => r.flag)).toBe(false);
        expect(compare(observed([1100, 1100, 1100, 1000, 1000, 1000, 1000, 1000])).some(r => r.flag)).toBe(false);
        expect(compare(observed([900, 900, 900, 600, 600, 600, 600, 600])).every(r => r.flag)).toBe(true);
    });

    it('withholds a metric missing from a single run without losing the other comparisons', () => {
        const points = observed([900, 900, 900, 500, 500, 500, 500, 500]);
        delete points[6].metrics['Runner time'];
        expect(compare(points).map(row => row.label)).toEqual(['Workflow elapsed']);
        expect(compare(points.slice(1))).toEqual([]);
    });
});
