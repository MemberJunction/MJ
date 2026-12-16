import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { graph, verify, checkRun, filters } from '../ci-build-split.mjs';

const common = { taskId: 'core#build', hash: 'a'.repeat(16), dependencies: [] };
const app = { taskId: 'app#build', hash: 'b'.repeat(16), dependencies: [common.taskId] };
const hit = { ...app, execution: { exitCode: 0 }, cache: { status: 'HIT', source: 'LOCAL' } };
const workflow = readFileSync(new URL('../../workflows/ci-cold-build-trial.yml', import.meta.url), 'utf8');

describe('cold build comparison', () => {
    it('keeps the original build scope and uses complementary package filters', () => {
        const { scripts } = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url)));
        expect(scripts.build).toBe('pnpm run build:stream');
        expect(scripts['build:stream']).toContain('--filter="' + filters.full[0] + '"');
        expect(filters.server).toEqual([...filters.full, ...filters.angular.map(s => '!' + s)]);
    });

    it('keeps only executable task identities and edges, excluding environment data', () => {
        expect(graph([{ ...app, env: { TEST: 'hidden' } }, { command: '<NONEXISTENT>' }])).toEqual([app]);
        expect(() => graph([app, app])).toThrow();
        expect(() => graph([{ ...app, hash: '../outside' }])).toThrow();
        expect(() => graph([])).toThrow();
    });

    it('accepts shared dependencies but rejects omissions, extras, or changed hashes and edges on either worker', () => {
        const full = [common, app];
        expect(() => verify(full, [common], full)).not.toThrow();
        expect(() => verify(full, [common])).toThrow();
        expect(() => verify([common], full)).toThrow();
        expect(() => verify(full, [{ ...common, hash: app.hash }], full)).toThrow();
        expect(() => verify(full, full, [{ ...app, dependencies: [] }])).toThrow();
    });

    it('requires successful cold builds and a fully local replay', () => {
        const miss = { ...hit, cache: { status: 'MISS' } };
        expect(checkRun([hit], true)).toEqual([app]);
        expect(checkRun([miss], false)).toEqual([app]);
        expect(() => checkRun([hit], false)).toThrow();
        expect(() => checkRun([miss], true)).toThrow();
        expect(() => checkRun([{ ...hit, cache: { status: 'HIT', source: 'REMOTE' } }], true)).toThrow();
        expect(() => checkRun([{ ...hit, execution: { exitCode: 1 } }], true)).toThrow();
    });

    it('starts aggregation after the two workers independently of the control and limits transfer to this attempt', () => {
        expect(workflow).toContain('leg: [angular, server]');
        expect(workflow).toContain('aggregate:\n    needs: cold\n');
        expect(workflow).toContain('TURBO_CACHE: local:rw');
        expect(workflow.match(/head.repo.full_name == github.repository/g)).toHaveLength(2);
        expect(workflow.match(/github.run_attempt/g)).toHaveLength(3);
        expect(workflow.match(/git diff --exit-code HEAD/g)).toHaveLength(2);
        expect(workflow).not.toMatch(/run-id:|secrets\.|continue-on-error:|: write/);
    });
});
