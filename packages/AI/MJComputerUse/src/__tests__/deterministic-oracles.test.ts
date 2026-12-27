import { describe, it, expect } from 'vitest';
import { NoConsoleErrorsOracle } from '../test-driver/oracles/NoConsoleErrorsOracle.js';
import { DomAssertOracle } from '../test-driver/oracles/DomAssertOracle.js';
import type { OracleInput } from '@memberjunction/testing-engine';

// Minimal OracleInput — the deterministic oracles only read actualOutput.
function input(actualOutput: Record<string, unknown>): OracleInput {
    return { actualOutput } as unknown as OracleInput;
}

describe('NoConsoleErrorsOracle', () => {
    const oracle = new NoConsoleErrorsOracle();

    it('passes when there are no diagnostics', async () => {
        const r = await oracle.evaluate(input({ browserDiagnostics: [] }), {});
        expect(r.passed).toBe(true);
    });

    it('passes when actualOutput has no diagnostics field at all', async () => {
        const r = await oracle.evaluate(input({}), {});
        expect(r.passed).toBe(true);
    });

    const warning = { type: 'console', level: 'warning', message: 'REDUNDANT DATA LOADING' };

    it('ignores console warnings by default without attributing them to the ignore list', async () => {
        const r = await oracle.evaluate(input({ browserDiagnostics: [warning] }), {});
        expect(r.passed).toBe(true);
        expect(r.message).not.toContain('ignore list');
    });

    it('fails on console warnings only with explicit opt-in and still honors exclusions', async () => {
        const observed = input({ browserDiagnostics: [warning] });
        const strict = await oracle.evaluate(observed, { failOnWarning: true });
        expect(strict.passed).toBe(false);
        expect(strict.message).toContain('console/warning: REDUNDANT DATA LOADING');
        expect((await oracle.evaluate(observed, { failOnWarning: false })).passed).toBe(true);
        expect((await oracle.evaluate(observed, { failOnWarning: true, ignore: ['REDUNDANT'] })).passed).toBe(true);
    });

    it.each([
        { type: 'console', level: 'error', message: 'console failure' },
        { type: 'console', message: 'unspecified level' },
        { type: 'pageerror', message: 'uncaught exception' },
        { type: 'requestfailed', message: 'network error' },
        { type: 'crash', message: 'renderer crashed' },
    ])('reports $message even when mixed with a warning', async diagnostic => {
        const r = await oracle.evaluate(input({ browserDiagnostics: [warning, diagnostic] }), {});
        expect(r.passed).toBe(false);
        expect(r.details).toEqual({ count: 1, events: [diagnostic] });
        expect(r.message).not.toContain(warning.message);
    });

    it('fails on a console error / failed request', async () => {
        const r = await oracle.evaluate(input({
            browserDiagnostics: [
                { type: 'console', level: 'error', message: 'ChunkLoadError: Loading chunk 5 failed' },
                { type: 'requestfailed', message: 'POST /graphql net::ERR_ABORTED', url: 'http://x/graphql' },
            ],
        }), {});
        expect(r.passed).toBe(false);
        expect(r.message).toContain('2 browser error');
    });

    it('excludes diagnostics matching the ignore list', async () => {
        const r = await oracle.evaluate(input({
            browserDiagnostics: [{ type: 'requestfailed', message: 'GET /favicon.ico 404', url: '/favicon.ico' }],
        }), { ignore: ['favicon'] });
        expect(r.passed).toBe(true);
    });
});

describe('DomAssertOracle', () => {
    const oracle = new DomAssertOracle();
    const elements = [
        { role: 'button', name: 'Save Record', selector: 'xpath=/x' },
        { role: 'button', name: 'Delete', selector: 'xpath=/y' },
        { role: 'row', name: 'Alice', selector: 'xpath=/r1' },
        { role: 'row', name: 'Bob', selector: 'xpath=/r2' },
    ];

    it('passes when a role+name match exists', async () => {
        const r = await oracle.evaluate(input({ interactiveElements: elements }), { role: 'button', name: 'save' });
        expect(r.passed).toBe(true);
    });

    it('honors minCount (e.g. grid rows)', async () => {
        expect((await oracle.evaluate(input({ interactiveElements: elements }), { role: 'row', minCount: 2 })).passed).toBe(true);
        expect((await oracle.evaluate(input({ interactiveElements: elements }), { role: 'row', minCount: 3 })).passed).toBe(false);
    });

    it('fails clearly when no elements were recorded (grounding off)', async () => {
        const r = await oracle.evaluate(input({}), { role: 'button' });
        expect(r.passed).toBe(false);
        expect(r.message).toContain('elementGrounding');
    });

    it('requires at least one of role/name', async () => {
        const r = await oracle.evaluate(input({ interactiveElements: elements }), {});
        expect(r.passed).toBe(false);
    });
});
